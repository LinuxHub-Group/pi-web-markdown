//! Lazy listings and independent, on-disk name filtering for the active library.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Serialize;
use tokio::sync::{oneshot, Semaphore};

use super::{
    api_error, clean_path, library_required, same_entry, ServerState, TreeEntry, SKIP_DIRS,
};

// Limit the depth of both the walk and the nested JSON (including its drop).
// Bound pathological responses by memory, not by a number of files. Never
// publish a truncated directory as if it were complete.
const MAX_DEPTH: usize = 128;
const ENTRY_BYTES: usize = 128 * 1024 * 1024;
static SCANS: Semaphore = Semaphore::const_new(2);

#[derive(Serialize)]
struct Listing<'a> {
    root: &'a Path,
    entries: Vec<TreeEntry>,
}

enum Request {
    Directory(String),
    Names(String),
    First,
}

enum Error {
    Forbidden,
    Missing,
    NotDirectory,
    TooDeep,
    TooLarge,
    Cancelled,
    Failed,
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::NotFound => Self::Missing,
            io::ErrorKind::PermissionDenied => Self::Forbidden,
            io::ErrorKind::NotADirectory => Self::NotDirectory,
            _ => Self::Failed,
        }
    }
}

impl Error {
    fn response(self) -> Response {
        use StatusCode as S;
        match self {
            Self::Forbidden => api_error(S::FORBIDDEN, "forbidden", "Forbidden"),
            Self::Missing => api_error(S::NOT_FOUND, "not_found", "Folder not found"),
            Self::NotDirectory => api_error(S::BAD_REQUEST, "invalid_path", "Not a folder"),
            Self::TooDeep => api_error(S::PAYLOAD_TOO_LARGE, "too_deep", "Folder tree too deep"),
            Self::TooLarge => api_error(S::PAYLOAD_TOO_LARGE, "too_large", "Listing too large"),
            Self::Cancelled => api_error(S::CONFLICT, "root_changed", "Folder changed"),
            Self::Failed => api_error(S::INTERNAL_SERVER_ERROR, "failed", "Cannot read folder"),
        }
    }
}

fn visible(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['\\', '\0'])
}

fn allowed_dir(name: &str) -> bool {
    // Validate before PathBuf::push: neither drive-relative prefixes nor ADS
    // are tree components. Reject aliases of ignored folders on Windows too.
    if !visible(name)
        || name.contains(':')
        || SKIP_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
    {
        return false;
    }
    #[cfg(windows)]
    {
        let stem = name.split('.').next().unwrap().trim_end_matches(' ');
        if name.ends_with([' ', '.'])
            || matches!(stem.to_ascii_uppercase().as_str(), "CONIN$" | "CONOUT$")
            || (stem.is_ascii() || stem.contains(['¹', '²', '³']))
                && !super::is_valid_entry_name(&stem.replace(['¹', '²', '³'], "1"))
        {
            return false;
        }
    }
    true
}

#[cfg(windows)]
fn hidden_or_link(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_REPARSE_POINT (includes junctions).
    meta.file_attributes() & (0x2 | 0x400) != 0
}

fn check_dir(path: &Path) -> Result<(), Error> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    if hidden_or_link(&meta) {
        return Err(Error::Forbidden);
    }
    if meta.is_symlink() || clean_path(fs::canonicalize(path)?) != path {
        return Err(Error::Forbidden);
    }
    if !meta.is_dir() {
        return Err(Error::NotDirectory);
    }
    Ok(())
}

fn number(bytes: &[u8]) -> (&[u8], &[u8]) {
    let len = bytes.iter().take_while(|c| c.is_ascii_digit()).count();
    let zeros = bytes.iter().take_while(|&&c| c == b'0').count();
    (&bytes[zeros..len], &bytes[len..])
}

// Compare already folded names. Compare numeric runs as integers without
// allocating per comparison, parsing unbounded integers or discarding inner 0s.
fn compare_names(mut a: &[u8], mut b: &[u8]) -> Ordering {
    while !a.is_empty() && !b.is_empty() {
        if a[0].is_ascii_digit() && b[0].is_ascii_digit() {
            let (x, rest_a) = number(a);
            let (y, rest_b) = number(b);
            let order = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
            if order != Ordering::Equal {
                return order;
            }
            (a, b) = (rest_a, rest_b);
        } else if a[0] == b[0] {
            (a, b) = (&a[1..], &b[1..]);
        } else {
            return a[0].cmp(&b[0]);
        }
    }
    a.len().cmp(&b.len())
}

fn priority(name: &str) -> u8 {
    if name.eq_ignore_ascii_case("README.md") {
        return 0;
    }
    if let Some((stem, ext)) = name.rsplit_once('.') {
        if super::is_markdown_ext(&ext.to_ascii_lowercase()) {
            return if stem.eq_ignore_ascii_case("README") {
                1
            } else {
                2
            };
        }
    }
    3
}

struct Scan<'a> {
    cancelled: &'a dyn Fn() -> bool,
    remaining: usize,
}

impl Scan<'_> {
    fn check(&self) -> Result<(), Error> {
        if (self.cancelled)() {
            return Err(Error::Cancelled);
        }
        Ok(())
    }

    // None lists one level; Some("") includes the entire subtree. Only the
    // matching branch is accumulated for a nonempty name/path query.
    fn list(
        &mut self,
        abs: &Path,
        rel: &str,
        query: Option<&str>,
        depth: usize,
    ) -> Result<Vec<TreeEntry>, Error> {
        self.check()?;
        if depth > MAX_DEPTH {
            return Err(Error::TooDeep);
        }
        check_dir(abs)?;
        let reader = fs::read_dir(abs)?;
        // Recheck the whole canonical path after opening the iterator, in case
        // a parent was replaced between enumeration and descent.
        check_dir(abs)?;
        let mut entries = Vec::new();
        for item in reader {
            self.check()?;
            let item = item?;
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if !visible(&name) {
                continue;
            }
            let Ok(kind) = item.file_type() else { continue };
            if !(kind.is_file() || kind.is_dir() && allowed_dir(&name)) {
                continue;
            }
            // On Windows this is cached directory enumeration data, not a stat.
            #[cfg(windows)]
            if !item.metadata().is_ok_and(|m| !hidden_or_link(&m)) {
                continue;
            }
            let path = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            let key = name.to_lowercase();
            let mut children = None;
            if let Some(q) = query {
                let matched = key.contains(q);
                if kind.is_dir() {
                    let child_query = if matched { "" } else { q };
                    let nested = match self.list(&item.path(), &path, Some(child_query), depth + 1)
                    {
                        Ok(nested) => nested,
                        // A branch can disappear, become a link or be inaccessible.
                        Err(Error::Missing | Error::Forbidden | Error::NotDirectory) => continue,
                        Err(other) => return Err(other),
                    };
                    if !matched && nested.is_empty() {
                        continue;
                    }
                    children = Some(nested);
                } else if !matched && !path.to_lowercase().contains(q) {
                    continue;
                }
            }
            self.remaining = self
                .remaining
                .checked_sub(size_of::<(String, TreeEntry)>() + key.len() + name.len() + path.len())
                .ok_or(Error::TooLarge)?;
            entries.push((
                key,
                TreeEntry {
                    name,
                    path,
                    kind: if kind.is_dir() { "dir" } else { "file" },
                    size: None,
                    children,
                },
            ));
        }
        self.check()?;
        entries.sort_unstable_by(|(ka, a), (kb, b)| {
            (a.kind == "dir")
                .cmp(&(b.kind == "dir"))
                .then_with(|| compare_names(ka.as_bytes(), kb.as_bytes()))
                .then_with(|| a.name.cmp(&b.name))
        });
        self.check()?;
        Ok(entries.into_iter().map(|(_, e)| e).collect())
    }

    // Startup: stop at the first nonempty folder in tree order, without
    // descending into its children or materializing unrelated subtrees.
    fn first(&mut self, abs: &Path, rel: &str, depth: usize) -> Result<Vec<TreeEntry>, Error> {
        let budget = self.remaining;
        let mut entries = self.list(abs, rel, None, depth)?;
        if let Some((index, _)) = entries
            .iter()
            .take_while(|e| e.kind == "file")
            .enumerate()
            .min_by_key(|(_, e)| priority(&e.name))
        {
            return Ok(vec![entries.swap_remove(index)]);
        }
        for dir in entries {
            match self.first(&abs.join(dir.name), &dir.path, depth + 1) {
                Ok(found) if found.is_empty() => continue,
                Err(Error::Missing | Error::Forbidden | Error::NotDirectory) => continue,
                result => return result,
            }
        }
        self.remaining = budget;
        Ok(Vec::new())
    }

    fn run(&mut self, root: &Path, request: Request) -> Result<Vec<TreeEntry>, Error> {
        let path = match request {
            Request::Names(query) => return self.list(root, "", Some(&query), 0),
            Request::First => return self.first(root, "", 0),
            Request::Directory(path) => path,
        };
        let mut abs = root.to_path_buf();
        if !path.is_empty() {
            for (depth, name) in path.split('/').enumerate() {
                self.check()?;
                if depth >= MAX_DEPTH {
                    return Err(Error::TooDeep);
                }
                if !allowed_dir(name) {
                    return Err(Error::Forbidden);
                }
                check_dir(&abs)?;
                abs.push(name);
            }
        }
        self.list(&abs, &path, None, 0)
    }
}

async fn listing(state: Arc<ServerState>, expected: Option<&String>, request: Request) -> Response {
    if !state.library_open() {
        return library_required();
    }
    let Some(expected) = expected.map(Path::new).filter(|p| p.is_absolute()) else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "invalid_path",
            "Expected an absolute root",
        );
    };
    let root = state.root();
    if !same_entry(&root, expected) {
        return Error::Cancelled.response();
    }
    // Like full-text search, keep the permit in the blocking worker and stop
    // between entries when the HTTP request goes away or the library changes.
    let permit = SCANS.acquire().await.unwrap();
    let (tx, rx) = oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let cancelled = || tx.is_closed() || *state.root.read().unwrap() != root;
        let mut scan = Scan {
            cancelled: &cancelled,
            remaining: ENTRY_BYTES,
        };
        let response = match scan.run(&root, request) {
            Ok(entries) => (
                [(header::CACHE_CONTROL, "no-store")],
                Json(Listing {
                    root: &root,
                    entries,
                }),
            )
                .into_response(),
            Err(err) => err.response(),
        };
        let response = if cancelled() {
            Error::Cancelled.response()
        } else {
            response
        };
        let _ = tx.send(response);
    });
    rx.await.unwrap_or_else(|_| Error::Failed.response())
}

pub(super) async fn api_directory(
    State(state): State<Arc<ServerState>>,
    Query(mut params): Query<HashMap<String, String>>,
) -> Response {
    let path = params.remove("path").unwrap_or_default();
    listing(state, params.get("root"), Request::Directory(path)).await
}

pub(super) async fn api_names(
    State(state): State<Arc<ServerState>>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let query = params.get("q").map_or("", |q| q.trim()).to_lowercase();
    let request = if query.is_empty() && params.get("first").is_some_and(|v| v == "true") {
        Request::First
    } else {
        Request::Names(query)
    };
    listing(state, params.get("root"), request).await
}
