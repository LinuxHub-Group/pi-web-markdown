//! Literal search of on-disk Markdown. Never use the (bounded) UI tree or desktop grants.

use std::collections::HashMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::Path;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use serde::Serialize;
use serde_json::json;
use tokio::sync::{oneshot, Semaphore};

use super::{
    api_error, clean_path, ext_of_name, is_markdown_ext, is_probably_binary, json_response,
    relative_posix, same_entry, ServerState, MAX_TEXT_BYTES, SKIP_DIRS,
};

const MAX_RESULTS: usize = 200;
const MAX_QUERY_CHARS: usize = 256;
static SCANS: Semaphore = Semaphore::const_new(2);

#[derive(Serialize)]
struct Hit {
    path: String,
    line: usize,
    snippet: String,
}

#[derive(Default)]
struct Search {
    results: Vec<Hit>,
    skipped: usize,
    truncated: bool,
}

fn snippet(line: &str, start: usize, len: usize) -> String {
    let before = &line[..start];
    let after = &line[start + len..];
    let left = before.char_indices().rev().nth(23).map_or(0, |(i, _)| i);
    let right = after.char_indices().nth(48).map_or(after.len(), |(i, _)| i);
    let prefix = if left > 0 { "…" } else { "" };
    let suffix = if right < after.len() { "…" } else { "" };
    format!("{prefix}{}{suffix}", &line[left..start + len + right])
}

// Paths come only from read_dir under the canonical root. Reject even in-root
// links, and recheck the entire path in case a parent has been replaced.
fn inspect(path: &Path) -> io::Result<Metadata> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT includes junctions, not just symlinks.
        if meta.file_attributes() & (0x400 | 0x2) != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    if (!meta.is_file() && !meta.is_dir()) || clean_path(fs::canonicalize(path)?) != path {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(meta)
}

fn read_note(path: &Path, meta: &Metadata) -> Option<String> {
    if meta.len() > MAX_TEXT_BYTES as u64 {
        return None;
    }
    // The file may grow between stat and read. Don't use unbounded fs::read.
    let file = File::open(path).ok()?;
    if clean_path(fs::canonicalize(path).ok()?) != path {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_TEXT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > MAX_TEXT_BYTES || is_probably_binary(&bytes) || bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn scan(root: &Path, query: &str, cancelled: impl Fn() -> bool) -> io::Result<Search> {
    // Requests may have waited for a scan permit across a folder switch.
    if cancelled() {
        return Err(io::ErrorKind::Interrupted.into());
    }
    let mut search = Search::default();
    inspect(root)?;
    // Keep just the open iterators on the current branch, not a copy of the tree.
    let mut dirs = vec![fs::read_dir(root)?];
    while let Some(dir) = dirs.last_mut() {
        if cancelled() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let Some(entry) = dir.next() else {
            dirs.pop();
            continue;
        };
        let Ok(entry) = entry else {
            search.skipped += 1;
            continue;
        };
        let Ok(name) = entry.file_name().into_string() else {
            search.skipped += 1;
            continue;
        };
        let Ok(kind) = entry.file_type() else {
            search.skipped += 1;
            continue;
        };
        if kind.is_file() && !is_markdown_ext(&ext_of_name(&name)) {
            continue;
        }
        if name.starts_with('.')
            || name.contains('\\')
            || (kind.is_dir() && SKIP_DIRS.contains(&name.as_str()))
        {
            search.skipped += 1;
            continue;
        }
        let path = entry.path();
        let Ok(meta) = inspect(&path) else {
            search.skipped += 1;
            continue;
        };
        if meta.file_type() != kind {
            search.skipped += 1;
            continue;
        }
        if meta.is_dir() {
            match fs::read_dir(path) {
                Ok(children) => dirs.push(children),
                Err(_) => search.skipped += 1,
            }
            continue;
        }
        let Some(relative) = relative_posix(root, &path) else {
            search.skipped += 1;
            continue;
        };
        let Some(text) = read_note(&path, &meta) else {
            search.skipped += 1;
            continue;
        };
        // The source editor normalizes CRLF, LF and standalone CR to LF.
        let lines = text.lines().flat_map(|line| line.split('\r'));
        for (index, line) in lines.enumerate() {
            if index % 1024 == 0 && cancelled() {
                return Err(io::ErrorKind::Interrupted.into());
            }
            let Some(start) = line.find(query) else {
                continue;
            };
            if search.results.len() == MAX_RESULTS {
                search.truncated = true;
                return Ok(search);
            }
            search.results.push(Hit {
                path: relative.clone(),
                line: index + 1,
                snippet: snippet(line, start, query.len()),
            });
        }
    }
    Ok(search)
}

fn root_changed() -> Response {
    api_error(StatusCode::CONFLICT, "root_changed", "Folder changed")
}

pub(super) async fn api_search(
    State(state): State<Arc<ServerState>>,
    Query(mut params): Query<HashMap<String, String>>,
) -> Response {
    if !state.library_open() {
        return super::library_required();
    }
    let query = params.remove("q").unwrap_or_default();
    if query.trim().is_empty()
        || query.contains(['\r', '\n', '\0'])
        || query.chars().count() > MAX_QUERY_CHARS
    {
        return api_error(
            StatusCode::BAD_REQUEST,
            "invalid_query",
            "Expected a single line of 1–256 characters",
        );
    }
    let root = state.root();
    if params
        .get("root")
        .is_some_and(|expected| !same_entry(&root, Path::new(expected)))
    {
        return root_changed();
    }

    // Dropping a spawn_blocking JoinHandle doesn't stop the worker. A disconnected
    // HTTP client drops this receiver, so the scan can stop between entries.
    let permit = SCANS.acquire().await.unwrap();
    let (tx, rx) = oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let cancelled = || tx.is_closed() || *state.root.read().unwrap() != root;
        let response = match scan(&root, &query, cancelled) {
            Ok(mut search) => {
                search
                    .results
                    .sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)));
                json_response(
                    StatusCode::OK,
                    json!({
                        "root": root.to_string_lossy(), "results": search.results,
                        "skipped": search.skipped, "truncated": search.truncated,
                    }),
                )
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => root_changed(),
            Err(_) => api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "failed",
                "Cannot search folder",
            ),
        };
        let response = if cancelled() {
            root_changed()
        } else {
            response
        };
        let _ = tx.send(response);
    });
    rx.await
        .unwrap_or_else(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", "Search failed"))
}
