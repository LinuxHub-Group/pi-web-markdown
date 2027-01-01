//! Local file service and HTTP/SSE routes shared by the browser and desktop hosts.

mod attachments;
mod directory;
pub mod dropped;
mod recovery;
#[cfg(any(windows, test))]
mod reveal;
mod search;
mod text_format;

use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap};
use std::fs::{self as stdfs, OpenOptions};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, OriginalUri, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use futures_util::stream::{self, StreamExt};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::broadcast;
use tokio_util::io::ReaderStream;

/// Only the desktop host embeds resources and can grant extra folders.
enum Host {
    Desktop(fn(&str) -> Option<&'static [u8]>),
    Browser { dist: PathBuf, control_token: Option<String> },
}

const DEFAULT_PORT: u16 = 46753;
const PORT_SCAN_RANGE: u16 = 40;
const SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    ".hg",
    ".svn",
    "$RECYCLE.BIN",
    "System Volume Information",
];
const MAX_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_TREE_ENTRIES: usize = 20000;

// ---------- helpers ----------

fn clean_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

fn canonical_clean(path: &Path) -> PathBuf {
    clean_path(stdfs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()))
}

fn to_posix(path: &Path) -> String {
    to_posix_str(&path.to_string_lossy())
}

fn to_posix_str(text: &str) -> String {
    let text = text.replace('\\', "/");
    if let Some(rest) = text.strip_prefix("//?/UNC/") {
        format!("//{rest}")
    } else if let Some(rest) = text.strip_prefix("//?/") {
        rest.to_string()
    } else {
        text
    }
}

fn root_name_of(root: &Path) -> String {
    root.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

fn comps_equal(a: &Component<'_>, b: &Component<'_>) -> bool {
    #[cfg(windows)]
    {
        a.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

/// Whether `path` is `root` itself or lies below it (case-insensitive on Windows).
fn path_inside(root: &Path, path: &Path) -> bool {
    relative_posix(root, path).is_some()
}

/// Path of `path` relative to `root` in posix form, or `None` when outside.
fn relative_posix(root: &Path, path: &Path) -> Option<String> {
    let root_comps: Vec<Component<'_>> = root.components().collect();
    let path_comps: Vec<Component<'_>> = path.components().collect();
    if path_comps.len() < root_comps.len() {
        return None;
    }
    if !root_comps
        .iter()
        .zip(path_comps.iter())
        .all(|(a, b)| comps_equal(a, b))
    {
        return None;
    }
    let rest: Vec<String> = path_comps[root_comps.len()..]
        .iter()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    Some(rest.join("/"))
}

fn is_abs_like(text: &str) -> bool {
    let bytes = text.as_bytes();
    (bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\'))
        || text.starts_with("//")
        || text.starts_with('/')
        || text.starts_with("\\\\")
}

fn normalize_lexical(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return None;
                }
            }
            Component::Normal(part) => out.push(part),
        }
    }
    Some(out)
}

/// Resolve a client path (relative to root or absolute). Confinement to the
/// allowed folders happens after canonicalization in `canonical_inside`.
fn resolve_candidate(root: &Path, input: &str) -> Option<PathBuf> {
    if input.is_empty() {
        return None;
    }
    let cleaned = input.replace('\\', "/");
    let candidate = if is_abs_like(&cleaned) {
        PathBuf::from(&cleaned)
    } else {
        root.join(&cleaned)
    };
    normalize_lexical(&candidate)
}

fn decode_component(text: &str) -> Option<String> {
    percent_decode_str(text)
        .decode_utf8()
        .ok()
        .map(|value| value.into_owned())
}

fn json_response(status: StatusCode, payload: Value) -> Response {
    let mut response = (status, Json(payload)).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn json_error(status: StatusCode, message: &str) -> Response {
    json_response(status, json!({ "error": message }))
}

fn text_response(status: StatusCode, message: &'static str) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        message,
    )
        .into_response()
}

// ---------- file metadata helpers ----------

fn base_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn ext_of_name(name: &str) -> String {
    let base = name.to_ascii_lowercase();
    match base.rfind('.') {
        Some(index) if index > 0 => base[index + 1..].to_string(),
        _ => base,
    }
}

fn ext_of_path(path: &Path) -> String {
    ext_of_name(&base_name(path))
}

fn language_of(name: &str) -> &'static str {
    let base = name.to_ascii_lowercase();
    if base == "dockerfile" {
        return "dockerfile";
    }
    if base == "makefile" || base == "gnumakefile" {
        return "makefile";
    }
    if base == "cmakelists.txt" {
        return "cmake";
    }
    let ext = match base.rfind('.') {
        Some(index) => base[index + 1..].to_string(),
        None => base,
    };
    match ext.as_str() {
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "jsx",
        "py" => "python",
        "rb" => "ruby",
        "php" => "php",
        "lua" => "lua",
        "pl" => "perl",
        "r" => "r",
        "go" => "go",
        "rs" => "rust",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "swift" => "swift",
        "scala" => "scala",
        "groovy" | "gradle" => "groovy",
        "dart" => "dart",
        "zig" => "zig",
        "c" | "h" => "c",
        "cpp" | "hpp" => "cpp",
        "cs" => "csharp",
        "mm" => "objectivec",
        "ex" | "exs" => "elixir",
        "hs" => "haskell",
        "ml" => "ocaml",
        "clj" => "clojure",
        "nix" => "nix",
        "html" | "htm" => "html",
        "vue" | "svelte" | "astro" => "markup",
        "css" => "css",
        "scss" => "scss",
        "less" => "less",
        "json" | "jsonl" => "json",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "ini" | "cfg" => "ini",
        "properties" => "properties",
        "xml" => "xml",
        "md" | "mdx" => "markdown",
        "tex" => "latex",
        "sh" | "bash" | "zsh" | "fish" => "bash",
        "ps1" | "psm1" => "powershell",
        "bat" | "cmd" => "batch",
        "sql" => "sql",
        "graphql" | "gql" => "graphql",
        "proto" => "protobuf",
        "dockerfile" => "dockerfile",
        "tf" | "hcl" => "hcl",
        "diff" | "patch" => "diff",
        "env" | "gitignore" => "bash",
        "txt" | "log" | "csv" | "tsv" => "text",
        "cmake" => "cmake",
        _ => "text",
    }
}

fn is_markdown_ext(ext: &str) -> bool {
    matches!(ext, "md" | "markdown" | "mdown" | "mkd" | "mdx")
}

fn is_image_ext(ext: &str) -> bool {
    matches!(ext, "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "ico" | "svg")
}

fn is_audio_ext(ext: &str) -> bool {
    matches!(ext, "mp3" | "wav" | "ogg" | "m4a" | "flac")
}

fn is_video_ext(ext: &str) -> bool {
    matches!(ext, "mp4" | "webm" | "mov")
}

fn content_type_for(path: &Path) -> &'static str {
    match ext_of_path(path).as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "pdf" => "application/pdf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn mtime_ms(meta: &stdfs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_probably_binary(buf: &[u8]) -> bool {
    let n = buf.len().min(8000);
    if n == 0 {
        return false;
    }
    let mut suspicious = 0usize;
    for &b in &buf[..n] {
        if b == 0 {
            return true;
        }
        if b < 7 || (b > 13 && b < 32 && b != 27) {
            suspicious += 1;
        }
    }
    suspicious as f64 / n as f64 > 0.3
}

// ---------- tree ----------

#[derive(Serialize)]
struct TreeEntry {
    name: String,
    path: String,
    #[serde(rename = "type")]
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<TreeEntry>>,
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let a: Vec<char> = a.to_lowercase().chars().collect();
    let b: Vec<char> = b.to_lowercase().chars().collect();
    let (mut i, mut j) = (0usize, 0usize);
    while i < a.len() && j < b.len() {
        if a[i].is_ascii_digit() && b[j].is_ascii_digit() {
            let si = i;
            while i < a.len() && a[i].is_ascii_digit() {
                i += 1;
            }
            let sj = j;
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            let na: String = a[si..i].iter().filter(|c| **c != '0').collect();
            let nb: String = b[sj..j].iter().filter(|c| **c != '0').collect();
            match na.len().cmp(&nb.len()).then_with(|| na.cmp(&nb)) {
                Ordering::Equal => {}
                other => return other,
            }
        } else {
            if a[i] != b[j] {
                return a[i].cmp(&b[j]);
            }
            i += 1;
            j += 1;
        }
    }
    a.len().cmp(&b.len())
}

fn walk_tree(abs: &Path, rel: &str, counter: &mut usize) -> Vec<TreeEntry> {
    let Ok(reader) = stdfs::read_dir(abs) else {
        return Vec::new();
    };
    let mut dirs: Vec<TreeEntry> = Vec::new();
    let mut files: Vec<TreeEntry> = Vec::new();
    for entry in reader.flatten() {
        if *counter >= MAX_TREE_ENTRIES {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let child_abs = entry.path();
        let child_rel = if rel.is_empty() {
            name.clone()
        } else {
            format!("{rel}/{name}")
        };
        if file_type.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            *counter += 1;
            let children = walk_tree(&child_abs, &child_rel, counter);
            dirs.push(TreeEntry {
                name,
                path: child_rel,
                kind: "dir",
                size: None,
                children: Some(children),
            });
        } else if file_type.is_file() {
            *counter += 1;
            let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
            files.push(TreeEntry {
                name,
                path: child_rel,
                kind: "file",
                size: Some(size),
                children: None,
            });
        }
    }
    dirs.sort_by(|a, b| natural_cmp(&a.name, &b.name).then_with(|| a.name.cmp(&b.name)));
    files.sort_by(|a, b| natural_cmp(&a.name, &b.name).then_with(|| a.name.cmp(&b.name)));
    dirs.extend(files);
    dirs
}

// ---------- watching ----------

#[derive(Clone, Debug)]
enum WatchMsg {
    Change { paths: Vec<String>, structure: bool },
    Reset,
}

struct WatchHandle {
    _watcher: Option<RecommendedWatcher>,
    stop: Arc<AtomicBool>,
}

pub struct ServerState {
    // Serialize root switches and mutations, including both revision checks.
    mutation: Mutex<()>,
    host: Host,
    // A desktop single-file launch needs its parent for relative links, not
    // a library grant. Only an explicit folder selection promotes that scope.
    library_open: AtomicBool,
    root: RwLock<PathBuf>,
    /// Desktop session grants (previous roots and independently opened folders).
    allowed: RwLock<Vec<PathBuf>>,
    events: broadcast::Sender<WatchMsg>,
    watch: Mutex<Option<WatchHandle>>,
}

impl ServerState {
    fn new(root: PathBuf, host: Host, library_open: bool) -> Arc<Self> {
        let (events, _) = broadcast::channel(64);
        let state = Arc::new(ServerState {
            mutation: Mutex::new(()),
            host,
            library_open: AtomicBool::new(library_open),
            root: RwLock::new(root.clone()),
            allowed: RwLock::new(Vec::new()),
            events,
            watch: Mutex::new(None),
        });
        state.allow_dir(&root);
        *state.watch.lock().unwrap() = Some(state.start_watching());
        state
    }

    fn root(&self) -> PathBuf {
        self.root.read().unwrap().clone()
    }

    fn library_open(&self) -> bool {
        self.library_open.load(AtomicOrdering::Acquire)
    }

    fn allowed_roots(&self) -> Vec<PathBuf> {
        match self.host {
            Host::Browser { .. } => vec![self.root()],
            Host::Desktop(_) => self.allowed.read().unwrap().clone(),
        }
    }

    /// Permit access to files under `dir` (the folder of a file opened on its
    /// own). Kept for the rest of the session so open tabs stay reachable
    /// after the active root changes.
    pub fn allow_dir(&self, dir: &Path) {
        if !matches!(self.host, Host::Desktop(_)) {
            return;
        }
        let real = canonical_clean(dir);
        if !real.is_dir() {
            return;
        }
        let mut allowed = self.allowed.write().unwrap();
        if !allowed.contains(&real) {
            allowed.push(real);
        }
    }

    pub fn set_root(&self, next: &Path) -> Result<(), String> {
        let _guard = self.mutation.lock().unwrap();
        let real = canonical_folder(next)?;
        // Serialize switches, including the watcher handoff and SSE reset.
        let mut watch = self.watch.lock().unwrap();
        if real != self.root() {
            if let Some(handle) = watch.take() {
                handle.stop.store(true, AtomicOrdering::SeqCst);
            }
            self.allow_dir(&real);
            *self.root.write().unwrap() = real;
            *watch = Some(self.start_watching());
            // Old SSE streams belong to the previous folder; closing them makes EventSource reconnect.
            let _ = self.events.send(WatchMsg::Reset);
        }
        self.library_open.store(true, AtomicOrdering::Release);
        Ok(())
    }

    fn start_watching(&self) -> WatchHandle {
        let root = self.root();
        let events = self.events.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<(Vec<String>, bool)>();

        let root_for_cb = root.clone();
        let tx_for_cb = tx.clone();
        let watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
            use notify::{event::ModifyKind, EventKind};
            let Some(event) = result.ok().filter(|e| !e.need_rescan()) else {
                // No reliable path after native queue overflow. Reconcile everything.
                let _ = tx_for_cb.send((vec![String::new()], true));
                return;
            };
            if event.kind.is_access() {
                return;
            }
            let mut changed: Vec<String> = Vec::new();
            for path in &event.paths {
                match relative_posix(&root_for_cb, path) {
                    Some(rel) => {
                        if rel.is_empty() {
                            changed.push(String::new());
                            continue;
                        }
                        let first = rel.split('/').next().unwrap_or("");
                        if first.starts_with('.') || SKIP_DIRS.contains(&first) {
                            continue;
                        }
                        changed.push(rel);
                    }
                    None => changed.push(String::new()),
                }
            }
            if changed.is_empty() && event.paths.is_empty() {
                changed.push(String::new());
            }
            if !changed.is_empty() {
                // ReadDirectoryChangesW folds both writes and Hidden attribute
                // transitions into Modify(Any). Recheck the affected listing in
                // that case, not the whole library. Explicit writes need no list.
                let structure = match event.kind {
                    EventKind::Modify(ModifyKind::Data(_)) => false,
                    EventKind::Modify(ModifyKind::Metadata(_) | ModifyKind::Any) => cfg!(windows),
                    _ => true,
                };
                let _ = tx_for_cb.send((changed, structure));
            }
        });

        let notify_watcher = watcher.ok().and_then(|mut w| {
            if w.watch(&root, RecursiveMode::Recursive).is_ok() {
                Some(w)
            } else {
                None
            }
        });

        if notify_watcher.is_none() {
            // Fall back to a lightweight mtime poll when native watching is unavailable.
            let poll_root = root.clone();
            let poll_tx = tx;
            let poll_stop = stop.clone();
            std::thread::spawn(move || poll_loop(poll_root, poll_tx, poll_stop));
        } else {
            drop(tx);
        }

        let debounce_events = events;
        let debounce_stop = stop.clone();
        std::thread::spawn(move || debounce_loop(rx, debounce_events, debounce_stop));

        WatchHandle {
            _watcher: notify_watcher,
            stop,
        }
    }
}

fn debounce_loop(
    rx: mpsc::Receiver<(Vec<String>, bool)>,
    events: broadcast::Sender<WatchMsg>,
    stop: Arc<AtomicBool>,
) {
    while !stop.load(AtomicOrdering::SeqCst) {
        let (first, mut structure) = match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(paths) => paths,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let mut pending: BTreeSet<String> = first.into_iter().collect();
        let deadline = Instant::now() + Duration::from_millis(180);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            match rx.recv_timeout(remaining) {
                Ok((paths, structural)) => {
                    structure |= structural;
                    if pending.len() <= 1024 {
                        pending.extend(paths);
                    }
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        if stop.load(AtomicOrdering::SeqCst) {
            return;
        }
        let paths = if pending.len() > 1024 || pending.contains("") {
            Vec::new()
        } else {
            pending.into_iter().collect()
        };
        let _ = events.send(WatchMsg::Change { paths, structure });
    }
}

fn poll_loop(root: PathBuf, tx: mpsc::Sender<(Vec<String>, bool)>, stop: Arc<AtomicBool>) {
    // Snapshot one pass instead of re-statting every cached file. Include folders
    // so empty folders, additions and removals survive the polling fallback.
    let mut cache: HashMap<PathBuf, Option<SystemTime>> = HashMap::new();
    let mut initialized = false;
    loop {
        if stop.load(AtomicOrdering::SeqCst) {
            return;
        }
        let mut changed: Vec<String> = Vec::new();
        let mut structure = false;
        let mut next = HashMap::with_capacity(cache.len());
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            if stop.load(AtomicOrdering::Relaxed) {
                return;
            }
            let Ok(reader) = stdfs::read_dir(&dir) else {
                continue;
            };
            for entry in reader.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let abs = entry.path();
                let stamp = if file_type.is_dir() && !SKIP_DIRS.contains(&name.as_str()) {
                    stack.push(abs.clone());
                    None
                } else if file_type.is_file() {
                    let Ok(time) = entry.metadata().and_then(|meta| meta.modified()) else { continue };
                    Some(time)
                } else {
                    continue;
                };
                let previous = cache.remove(&abs);
                if initialized && previous != Some(stamp) && changed.len() <= 1024 {
                    structure |= previous.is_none_or(|old| old.is_some() != stamp.is_some());
                    changed.push(relative_posix(&root, &abs).unwrap_or_default());
                }
                next.insert(abs, stamp);
            }
        }
        for path in cache.keys().take(1025) {
            structure = true;
            changed.push(relative_posix(&root, path).unwrap_or_default());
        }
        cache = next;
        initialized = true;
        if !changed.is_empty() {
            let _ = tx.send((changed, structure));
        }
        let mut slept = 0u64;
        while slept < 1500 && !stop.load(AtomicOrdering::SeqCst) {
            std::thread::sleep(Duration::from_millis(100));
            slept += 100;
        }
    }
}

// ---------- handlers: metadata ----------

fn info_payload(state: &ServerState) -> Value {
    let root = state.root();
    json!({
        "root": root.to_string_lossy(),
        "name": root_name_of(&root),
    })
}

async fn api_info(State(state): State<Arc<ServerState>>) -> Response {
    json_response(StatusCode::OK, info_payload(&state))
}

async fn api_root(
    State(state): State<Arc<ServerState>>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if method != Method::POST {
        return json_error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }
    let Host::Browser { control_token: Some(token), .. } = &state.host else {
        return json_error(StatusCode::FORBIDDEN, "Forbidden");
    };
    if headers.get("x-pi-md-token").map(HeaderValue::as_bytes) != Some(token.as_bytes()) {
        return json_error(StatusCode::FORBIDDEN, "Forbidden");
    }
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        return json_error(StatusCode::BAD_REQUEST, "Invalid JSON");
    };
    let next = payload.get("root").and_then(Value::as_str).unwrap_or("");
    if state.set_root(Path::new(next)).is_err() {
        return json_error(StatusCode::BAD_REQUEST, "Folder not found");
    }
    json_response(StatusCode::OK, info_payload(&state))
}

fn library_required() -> Response {
    api_error(StatusCode::FORBIDDEN, "forbidden", "Open a library first")
}

async fn api_tree(State(state): State<Arc<ServerState>>) -> Response {
    if !state.library_open() { return library_required(); }
    let root = state.root();
    let name = root_name_of(&root);
    let walk_root = root.clone();
    let entries = match tokio::task::spawn_blocking(move || {
        let mut counter = 0usize;
        walk_tree(&walk_root, "", &mut counter)
    })
    .await
    {
        Ok(entries) => entries,
        Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read folder"),
    };
    json_response(
        StatusCode::OK,
        json!({
            "root": root.to_string_lossy(),
            "name": name,
            "entries": entries,
        }),
    )
}

// ---------- handlers: file read/write ----------

fn canonical_inside(allowed: &[PathBuf], root: &Path, input: &str) -> Result<PathBuf, &'static str> {
    let candidate = resolve_candidate(root, input).ok_or("Forbidden")?;
    let real = clean_path(stdfs::canonicalize(&candidate).map_err(|_| "Not found")?);
    if !allowed.iter().any(|dir| path_inside(dir, &real)) {
        return Err("Forbidden");
    }
    Ok(real)
}

// Rendering/search accept more formats. Editing requires an actual extension,
// not the fallback used by ext_of_name for extensionless names such as "md".
fn is_md_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

async fn api_read_file(
    State(state): State<Arc<ServerState>>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let root = state.root();
    let allowed = state.allowed_roots();
    let rel_param = params.get("path").cloned().unwrap_or_default();
    let real = match canonical_inside(&allowed, &root, &rel_param) {
        Ok(real) => real,
        Err(message) => {
            let status = if message == "Forbidden" {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::NOT_FOUND
            };
            return json_error(status, message);
        }
    };
    let meta = match stdfs::metadata(&real) {
        Ok(meta) => meta,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Not found"),
    };
    if !meta.is_file() {
        return json_error(StatusCode::BAD_REQUEST, "Not a file");
    }

    let name = base_name(&real);
    let ext = ext_of_name(&name);
    let size = meta.len();
    let mtime = mtime_ms(&meta);
    let rel = relative_posix(&root, &real).unwrap_or_default();
    let abs = to_posix(&real);
    let dir = real
        .parent()
        .map(to_posix)
        .unwrap_or_else(|| abs.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default());
    let base = json!({
        "path": rel,
        "abs": abs,
        "dir": dir,
        "name": name,
        "size": size,
        "mtime": mtime,
        "language": language_of(&name),
        "editable": false,
    });

    let with_kind = |kind: &str, reason: &str| -> Response {
        let mut payload = base.clone();
        payload["kind"] = json!(kind);
        payload["readOnlyReason"] = json!(reason);
        json_response(StatusCode::OK, payload)
    };

    if is_image_ext(&ext) {
        return with_kind("image", "extension");
    }
    if is_audio_ext(&ext) {
        return with_kind("audio", "extension");
    }
    if is_video_ext(&ext) {
        return with_kind("video", "extension");
    }
    if ext == "pdf" {
        return with_kind("pdf", "extension");
    }
    if size > MAX_TEXT_BYTES as u64 {
        return with_kind("toolarge", "size");
    }
    // Match baseline's effective access check (including ACLs), without
    // creating or truncating anything. Read-only notes still have a preview.
    let is_note = is_md_path(&real);
    let mut writable = is_note && !meta.permissions().readonly();
    let mut file = tokio::fs::OpenOptions::new()
        .read(true)
        .write(writable)
        .open(&real)
        .await;
    if writable && file.is_err() {
        writable = false;
        file = tokio::fs::File::open(&real).await;
    }
    let Ok(file) = file else {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file");
    };
    let mut buf = Vec::with_capacity(size as usize);
    let mut limited = file.take(MAX_TEXT_BYTES as u64 + 1);
    if limited.read_to_end(&mut buf).await.is_err() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file");
    }
    if buf.len() > MAX_TEXT_BYTES {
        return with_kind("toolarge", "size");
    }
    let raw = match text_format::plain_text(&buf) {
        Ok(text) => text,
        Err(reason) => return with_kind("binary", reason),
    };
    let (content, reason) = if !is_note {
        (raw.to_owned(), Some("extension"))
    } else if let Some(note) = text_format::Note::parse(raw) {
        (note.editor_text(), (!writable).then_some("access"))
    } else {
        // Keep the original line endings available for read-only inspection.
        (raw.to_owned(), Some("lineEndings"))
    };
    let mut payload = base;
    payload["kind"] = json!(if is_markdown_ext(&ext) { "markdown" } else { "text" });
    payload["editable"] = json!(reason.is_none());
    if let Some(reason) = reason {
        payload["readOnlyReason"] = json!(reason);
    }
    payload["size"] = json!(buf.len());
    payload["version"] = json!(recovery::version(&buf));
    payload["content"] = Value::String(content);
    json_response(StatusCode::OK, payload)
}

fn version_conflict() -> Response {
    api_error(StatusCode::CONFLICT, "conflict", "The file was changed or removed")
}

fn note_content(payload: &Value) -> Result<&str, Response> {
    let Some(content) = payload.get("content").and_then(Value::as_str) else {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_content", "Missing content"));
    };
    if content.len() > MAX_TEXT_BYTES {
        return Err(json_error(StatusCode::PAYLOAD_TOO_LARGE, "File too large to save"));
    }
    if text_format::plain_text(content.as_bytes()).is_err() {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_content", "Expected plain text"));
    }
    Ok(content)
}

fn invalid_line_endings() -> Response {
    api_error(StatusCode::BAD_REQUEST, "invalid_content", "Use consistent LF or CRLF line endings")
}

fn not_editable() -> Response {
    api_error(
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "not_editable",
        "Only UTF-8 .md text files with consistent LF or CRLF line endings can be edited",
    )
}

fn api_write_file(state: &ServerState, payload: &Value) -> Response {
    let rel = payload.get("path").and_then(Value::as_str).unwrap_or("");
    if rel.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "path and content are required");
    }
    let root = state.root();
    let allowed = state.allowed_roots();
    let version = payload.get("version").and_then(Value::as_str).filter(|v| !v.is_empty());
    let real = match canonical_inside(&allowed, &root, rel) {
        Ok(real) => real,
        Err("Forbidden") => return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"),
        Err(_) if version.is_some() => return version_conflict(),
        Err(_) => return json_error(StatusCode::NOT_FOUND, "Not found"),
    };
    let meta = match stdfs::metadata(&real) {
        Ok(meta) => meta,
        Err(_) => return version_conflict(),
    };
    if !meta.is_file() {
        return json_error(StatusCode::BAD_REQUEST, "Not a file");
    }
    if !is_md_path(&real) {
        return not_editable();
    }
    let content = match note_content(payload) {
        Ok(content) => content,
        Err(response) => return response,
    };
    let Some(expected) = version else {
        return api_error(StatusCode::PRECONDITION_REQUIRED, "version_required", "Reopen the file before saving");
    };
    let in_root = path_inside(&root, &real);
    if payload.get("assets").is_some() && !in_root {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Attachments require a library");
    }
    let scope = if in_root { &root } else { real.parent().unwrap_or(&root) };
    // Derive the format only from a matching snapshot. Check the actual disk
    // bytes before publishing assets or archiving; save() rechecks the version.
    let content = match recovery::baseline(scope, &real, expected) {
        Ok((bytes, _)) => {
            let Some(baseline) = text_format::plain_text(&bytes).ok().and_then(text_format::Note::parse) else {
                return not_editable();
            };
            let Some(edited) = text_format::Note::parse(content) else {
                return invalid_line_endings();
            };
            edited.encode_for(&baseline)
        }
        Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::NotFound) => {
            return version_conflict();
        }
        Err(e) => return recovery_result(Err(e)),
    };
    if content.len() > MAX_TEXT_BYTES {
        return json_error(StatusCode::PAYLOAD_TOO_LARGE, "File too large to save");
    }
    let result = attachments::with_assets(&root, &real, payload, || {
        recovery::save(scope, &real, expected, content.as_bytes())
    });
    match result {
        Ok(version) => json_response(StatusCode::OK, json!({
            "ok": true, "version": version, "size": content.len(),
            "mtime": stdfs::metadata(&real).as_ref().ok().map(mtime_ms),
        })),
        Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::NotFound) => version_conflict(),
        Err(e) if payload.get("assets").is_some() => recovery_result(Err(e)),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", &e.to_string()),
    }
}

// ---------- handlers: create / rename inside the root ----------

fn api_error(status: StatusCode, code: &'static str, message: &str) -> Response {
    json_response(status, json!({ "error": message, "code": code }))
}

fn parse_json_body(headers: &HeaderMap, body: &[u8]) -> Result<Value, Response> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !content_type.starts_with("application/json") {
        return Err(api_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "bad_content_type",
            "Content-Type must be application/json",
        ));
    }
    serde_json::from_slice(body)
        .map_err(|_| api_error(StatusCode::BAD_REQUEST, "invalid_json", "Invalid JSON"))
}

/// A single path segment typed by the user: no hidden names, no Windows
/// reserved characters or device names, no leading/trailing spaces or dots.
fn is_valid_entry_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 255 {
        return false;
    }
    if name == "." || name == ".." || name.starts_with('.') || name.starts_with(' ') {
        return false;
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return false;
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\')
    }) {
        return false;
    }
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0');
    !reserved
}

/// Split a root-relative target path into (parent, name), rejecting traversal.
fn split_new_path(input: &str) -> Result<(String, String), Response> {
    if is_abs_like(input) {
        return Err(api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"));
    }
    let cleaned = input.replace('\\', "/");
    let parts: Vec<&str> = cleaned.split('/').collect();
    if parts.is_empty() || parts.iter().any(|part| part.is_empty() || *part == "." || *part == "..") {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_name", "Invalid name"));
    }
    let name = parts[parts.len() - 1].to_string();
    if !is_valid_entry_name(&name) {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_name", "Invalid name"));
    }
    Ok((parts[..parts.len() - 1].join("/"), name))
}

fn resolve_existing_dir(root: &Path, input: &str) -> Result<PathBuf, Response> {
    let candidate = if input.is_empty() {
        root.to_path_buf()
    } else {
        resolve_candidate(root, input)
            .ok_or_else(|| api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"))?
    };
    let real = clean_path(
        stdfs::canonicalize(&candidate)
            .map_err(|_| api_error(StatusCode::NOT_FOUND, "not_found", "Not found"))?,
    );
    if !path_inside(root, &real) {
        return Err(api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"));
    }
    if !real.is_dir() {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_parent", "Parent is not a folder"));
    }
    Ok(real)
}

fn create_entry(state: &ServerState, payload: &Value, as_dir: bool) -> Response {
    let rel = payload.get("path").and_then(Value::as_str).unwrap_or("");
    if rel.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "path is required");
    }
    let (parent_rel, name) = match split_new_path(rel) {
        Ok(parts) => parts,
        Err(response) => return response,
    };
    let root = state.root();
    let parent = match resolve_existing_dir(&root, &parent_rel) {
        Ok(dir) => dir,
        Err(response) => return response,
    };
    let target = parent.join(&name);
    if !as_dir && !is_md_path(&target) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "Expected a .md filename");
    }
    if target.exists() {
        return api_error(StatusCode::CONFLICT, "exists", "Already exists");
    }
    let result = if as_dir {
        stdfs::create_dir(&target)
    } else {
        OpenOptions::new().write(true).create_new(true).open(&target).map(|_| ())
    };
    if let Err(err) = result {
        return match err.kind() {
            std::io::ErrorKind::AlreadyExists => {
                api_error(StatusCode::CONFLICT, "exists", "Already exists")
            }
            _ => api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", &err.to_string()),
        };
    }
    let out_rel = relative_posix(&root, &canonical_clean(&target))
        .unwrap_or_else(|| if parent_rel.is_empty() { name.clone() } else { format!("{parent_rel}/{name}") });
    json_response(
        StatusCode::OK,
        json!({
            "ok": true,
            "path": out_rel,
            "type": if as_dir { "dir" } else { "file" },
        }),
    )
}

fn same_entry(a: &Path, b: &Path) -> bool {
    let a = to_posix(a);
    let b = to_posix(b);
    if cfg!(windows) {
        a.eq_ignore_ascii_case(&b)
    } else {
        a == b
    }
}

fn api_rename(state: &ServerState, payload: &Value) -> Response {
    let rel = payload.get("path").and_then(Value::as_str).unwrap_or("");
    let name = payload.get("name").and_then(Value::as_str).unwrap_or("");
    if rel.is_empty() || name.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "path and name are required");
    }
    if !is_valid_entry_name(name) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "Invalid name");
    }
    let root = state.root();
    let candidate = match resolve_candidate(&root, rel) {
        Some(path) => path,
        None => return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"),
    };
    let old = match stdfs::canonicalize(&candidate) {
        Ok(path) => clean_path(path),
        Err(_) => return api_error(StatusCode::NOT_FOUND, "not_found", "Not found"),
    };
    if !path_inside(&root, &old) {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden");
    }
    let Some(old_rel) = relative_posix(&root, &old) else {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden");
    };
    if old_rel.is_empty() {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "The root folder cannot be renamed");
    }
    let Some(parent) = old.parent() else {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden");
    };
    let target = parent.join(name);
    if !old.is_dir() && is_md_path(&old) != is_md_path(&target) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "Cannot change .md editability");
    }
    if name == base_name(&old) {
        return json_response(StatusCode::OK, json!({ "ok": true, "from": old_rel, "to": old_rel }));
    }
    if target.exists() {
        let same = stdfs::canonicalize(&target)
            .map(|real| same_entry(&clean_path(real), &old))
            .unwrap_or(false);
        if !same {
            return api_error(StatusCode::CONFLICT, "exists", "Already exists");
        }
    }
    if let Err(err) = stdfs::rename(&old, &target) {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", &err.to_string());
    }
    let new_rel = relative_posix(&root, &target).unwrap_or_else(|| name.to_string());
    json_response(StatusCode::OK, json!({ "ok": true, "from": old_rel, "to": new_rel }))
}

fn api_delete(state: &ServerState, payload: &Value) -> Response {
    let rel = payload.get("path").and_then(Value::as_str).unwrap_or("");
    if rel.is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "invalid_path", "path is required");
    }
    let root = state.root();
    let candidate = match resolve_candidate(&root, rel) {
        Some(path) => path,
        None => return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"),
    };
    let real = match stdfs::canonicalize(&candidate) {
        Ok(path) => clean_path(path),
        Err(_) => return api_error(StatusCode::NOT_FOUND, "not_found", "Not found"),
    };
    if !path_inside(&root, &real) {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden");
    }
    let Some(deleted_rel) = relative_posix(&root, &real) else {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden");
    };
    if deleted_rel.is_empty() {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "The root folder cannot be deleted");
    }
    let meta = match stdfs::metadata(&real) {
        Ok(meta) => meta,
        Err(_) => return api_error(StatusCode::NOT_FOUND, "not_found", "Not found"),
    };
    let is_dir = meta.is_dir();
    if !same_entry(&candidate, &real) {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Cannot trash through a link");
    }
    if let Err(err) = recovery::trash(&root, &real) {
        use std::io::ErrorKind;
        if let Some(id) = recovery::retained_trash(&err) {
            return json_response(StatusCode::CONFLICT, json!({
                "code": "trash_retained", "error": err.to_string(), "recoveryId": id,
            }));
        }
        let (status, code) = match err.kind() {
            ErrorKind::WouldBlock => (StatusCode::CONFLICT, "trash_changed"),
            ErrorKind::StorageFull => (StatusCode::INTERNAL_SERVER_ERROR, "storage_full"),
            _ => (StatusCode::INTERNAL_SERVER_ERROR, "failed"),
        };
        return api_error(status, code, &err.to_string());
    }
    json_response(
        StatusCode::OK,
        json!({ "ok": true, "path": deleted_rel, "type": if is_dir { "dir" } else { "file" } }),
    )
}

// Blocking filesystem work (including fsync and directory archives) must not
// occupy the HTTP runtime or run concurrently with a root switch.
async fn serialized(state: Arc<ServerState>, op: impl FnOnce(&ServerState) -> Response + Send + 'static) -> Response {
    tokio::task::spawn_blocking(move || {
        let _guard = state.mutation.lock().unwrap();
        op(&state)
    }).await.unwrap_or_else(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", "File operation failed"))
}

fn mutation(op: fn(&ServerState, &Value) -> Response) -> axum::routing::MethodRouter<Arc<ServerState>> {
    write_route(op, true)
}

fn write_route(op: fn(&ServerState, &Value) -> Response, folder_only: bool) -> axum::routing::MethodRouter<Arc<ServerState>> {
    post(move |State(state): State<Arc<ServerState>>, headers: HeaderMap, body: Bytes| async move {
        serialized(state, move |state| {
            let payload = match parse_json_body(&headers, &body) {
                Ok(value) => value,
                Err(response) => return response,
            };
            if (folder_only || payload.get("assets").is_some()) && !state.library_open() {
                return library_required();
            }
            if let Some(root) = payload.get("root") {
                if !root.as_str().is_some_and(|dir| same_entry(&state.root(), Path::new(dir))) {
                    return api_error(StatusCode::CONFLICT, "root_changed", "Folder changed");
                }
            }
            op(state, &payload)
        }).await
    })
}

fn recovery_result(result: std::io::Result<String>) -> Response {
    use std::io::ErrorKind;
    match result {
        Ok(path) => json_response(StatusCode::OK, json!({ "ok": true, "path": path })),
        Err(e) => match e.kind() {
            ErrorKind::InvalidInput => api_error(StatusCode::BAD_REQUEST, "invalid_input", "Invalid input"),
            ErrorKind::AlreadyExists => api_error(StatusCode::CONFLICT, "exists", "Already exists"),
            ErrorKind::NotFound => api_error(StatusCode::NOT_FOUND, "not_found", "Not found"),
            ErrorKind::PermissionDenied => api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden"),
            _ => api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", &e.to_string()),
        },
    }
}

async fn api_recovery(State(state): State<Arc<ServerState>>) -> Response {
    serialized(state, |state| {
        let root = state.root();
        match recovery::list(&root) {
            Ok(entries) => json_response(StatusCode::OK, json!({
                "root": root, "entries": entries,
                "trashLimitBytes": recovery::TRASH_BYTES,
                "trashLimitEntries": recovery::MAX_RECORDS,
            })),
            Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, "failed", &e.to_string()),
        }
    }).await
}

// There is deliberately no "delete all" flag. The confirmation is bound to
// the exact library and set of trash records shown to the user.
fn api_purge(state: &ServerState, payload: &Value) -> Response {
    // write_route already checked that the supplied root matches the live root.
    if payload.get("root").is_none() {
        return api_error(StatusCode::BAD_REQUEST, "invalid_path", "Missing library root");
    }
    let Some(ids) = payload["ids"].as_array().filter(|ids| ids.len() <= recovery::MAX_RECORDS) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_input", "Invalid trash selection");
    };
    let Some(ids) = ids.iter().map(|id| id.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>() else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_input", "Invalid trash selection");
    };
    match recovery::purge::purge(&state.root(), &ids) {
        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true, "removed": ids.len() })),
        Err(e) => recovery_result(Err(e)),
    }
}

fn api_restore(state: &ServerState, payload: &Value) -> Response {
    let Some(id) = payload.get("id").and_then(Value::as_str) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_id", "Missing record id");
    };
    let name = payload.get("name").and_then(Value::as_str);
    if payload.get("name").is_some() && !name.is_some_and(is_valid_entry_name) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "Invalid name");
    }
    recovery_result(recovery::restore(&state.root(), id, name))
}

fn api_save_as(state: &ServerState, payload: &Value) -> Response {
    let root = state.root();
    let path = payload.get("path").and_then(Value::as_str).unwrap_or_default();
    let name = payload.get("name").and_then(Value::as_str).unwrap_or_default();
    let content = match note_content(payload) {
        Ok(content) => content,
        Err(response) => return response,
    };
    // A new copy has no verified baseline. Preserve a valid draft's own BOM
    // and line endings, including legacy CRLF drafts from non-.md files.
    if text_format::Note::parse(content).is_none() {
        return invalid_line_endings();
    }
    if !is_valid_entry_name(name) || !is_md_path(Path::new(name)) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_name", "Expected a .md filename");
    }
    // The original file may already be gone. Only resolve its existing parent,
    // never grant folder writes based on an independent desktop file permit.
    let Some(source) = resolve_candidate(&root, path) else {
        return api_error(StatusCode::FORBIDDEN, "forbidden", "Forbidden");
    };
    let Some(parent) = source.parent() else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_parent", "Missing parent");
    };
    let parent = match resolve_existing_dir(&root, &to_posix(parent)) {
        Ok(parent) => parent,
        Err(response) => return response,
    };
    let target = parent.join(name);
    if payload.get("assets").is_some() && stdfs::symlink_metadata(&target).is_ok() {
        return api_error(StatusCode::CONFLICT, "exists", "Already exists");
    }
    recovery_result(attachments::with_assets(&root, &target, payload, || {
        recovery::save_as(&root, &target, content.as_bytes())
    }).map(|_| relative_posix(&root, &target).unwrap()))
}

// ---------- handlers: raw files ----------

#[derive(PartialEq)]
enum RangeOutcome {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}

fn parse_range(value: &str, size: u64) -> RangeOutcome {
    let Some(spec) = value.strip_prefix("bytes=") else {
        return RangeOutcome::Full;
    };
    if spec.contains(',') {
        return RangeOutcome::Full;
    }
    let Some((start_raw, end_raw)) = spec.split_once('-') else {
        return RangeOutcome::Full;
    };
    if !start_raw.bytes().all(|b| b.is_ascii_digit()) || !end_raw.bytes().all(|b| b.is_ascii_digit()) {
        return RangeOutcome::Full;
    }
    if start_raw.is_empty() && end_raw.is_empty() {
        return RangeOutcome::Full;
    }
    if size == 0 {
        return RangeOutcome::Unsatisfiable;
    }
    let (start, end) = if start_raw.is_empty() {
        let suffix = end_raw.parse::<u64>().unwrap_or(0);
        let start = size.saturating_sub(suffix);
        (start, size - 1)
    } else {
        let start = start_raw.parse::<u64>().unwrap_or(0);
        let end = if end_raw.is_empty() {
            size - 1
        } else {
            end_raw.parse::<u64>().unwrap_or(u64::MAX).min(size - 1)
        };
        (start, end)
    };
    if start > end || start >= size {
        RangeOutcome::Unsatisfiable
    } else {
        RangeOutcome::Partial(start, end)
    }
}

async fn api_raw_file(
    State(state): State<Arc<ServerState>>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Response {
    let root = state.root();
    let raw = uri
        .path()
        .strip_prefix("/api/files/")
        .unwrap_or(uri.path());
    let mut segments: Vec<String> = Vec::new();
    for segment in raw.split('/').filter(|part| !part.is_empty()) {
        match decode_component(segment) {
            Some(decoded) => segments.push(decoded),
            None => return text_response(StatusCode::BAD_REQUEST, "Bad path"),
        }
    }
    let joined = segments.join("/");
    let allowed = state.allowed_roots();
    let candidate = match resolve_candidate(&root, &joined) {
        Some(path) => path,
        None => return text_response(StatusCode::FORBIDDEN, "Forbidden"),
    };
    let real = match stdfs::canonicalize(&candidate) {
        Ok(path) => clean_path(path),
        Err(_) => return text_response(StatusCode::NOT_FOUND, "Not found"),
    };
    if !allowed.iter().any(|dir| path_inside(dir, &real)) {
        return text_response(StatusCode::FORBIDDEN, "Forbidden");
    }
    let meta = match stdfs::metadata(&real) {
        Ok(meta) => meta,
        Err(_) => return text_response(StatusCode::NOT_FOUND, "Not found"),
    };
    if !meta.is_file() {
        return text_response(StatusCode::NOT_FOUND, "Not found");
    }
    let size = meta.len();
    let content_type = content_type_for(&real);

    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    let outcome = range_header
        .map(|value| parse_range(value, size))
        .unwrap_or(RangeOutcome::Full);

    match outcome {
        RangeOutcome::Unsatisfiable => {
            let mut response = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            if let Ok(value) = HeaderValue::from_str(&format!("bytes */{size}")) {
                response.headers_mut().insert(header::CONTENT_RANGE, value);
            }
            response
        }
        RangeOutcome::Partial(start, end) => {
            let Ok(mut file) = tokio::fs::File::open(&real).await else {
                return text_response(StatusCode::NOT_FOUND, "Not found");
            };
            if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Read failed");
            }
            let length = end - start + 1;
            let reader = file.take(length);
            let body = Body::from_stream(ReaderStream::new(reader));
            let mut response = Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, content_type)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{size}"),
                )
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, length.to_string())
                .header(header::CACHE_CONTROL, "no-cache")
                .body(body)
                .unwrap();
            response
                .headers_mut()
                .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            response
        }
        RangeOutcome::Full => {
            let Ok(file) = tokio::fs::File::open(&real).await else {
                return text_response(StatusCode::NOT_FOUND, "Not found");
            };
            let body = Body::from_stream(ReaderStream::new(file));
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::CONTENT_LENGTH, size.to_string())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CACHE_CONTROL, "no-cache")
                .body(body)
                .unwrap()
        }
    }
}

// ---------- handlers: static UI ----------

async fn asset(host: &Host, rel: &str) -> Option<Bytes> {
    match host {
        Host::Desktop(lookup) => lookup(rel).map(Bytes::from_static),
        Host::Browser { dist, .. } => {
            let path = tokio::fs::canonicalize(dist.join(rel)).await.ok()?;
            if !path.starts_with(dist) || !tokio::fs::metadata(&path).await.ok()?.is_file() {
                return None;
            }
            tokio::fs::read(path).await.ok().map(Bytes::from)
        }
    }
}

async fn static_handler(
    State(state): State<Arc<ServerState>>,
    OriginalUri(uri): OriginalUri,
    method: Method,
) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return text_response(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }
    let Some(decoded) = decode_component(uri.path()) else {
        return text_response(StatusCode::BAD_REQUEST, "Bad request");
    };
    let mut rel = decoded.trim_start_matches('/').to_string();
    if rel.is_empty() {
        rel = "index.html".to_string();
    }
    if rel.split('/').any(|s| s == ".." || s.contains(':') || s.contains('\\')) {
        return text_response(StatusCode::FORBIDDEN, "Forbidden");
    }
    let mut serve_rel = rel.clone();
    let mut file = asset(&state.host, &serve_rel).await;
    if file.is_none() && Path::new(&serve_rel).extension().is_none() {
        // SPA fallback for routes without a file extension.
        serve_rel = "index.html".to_string();
        file = asset(&state.host, &serve_rel).await;
    }
    let Some(bytes) = file else {
        return text_response(StatusCode::NOT_FOUND, "Not found");
    };
    let cache_control = if serve_rel.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let length = bytes.len();
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type_for(Path::new(&serve_rel)))
        .header(header::CONTENT_LENGTH, length.to_string())
        .header(header::CACHE_CONTROL, cache_control)
        .body(body)
        .unwrap()
}

// ---------- handlers: SSE ----------

async fn api_watch(
    State(state): State<Arc<ServerState>>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, std::convert::Infallible>>> {
    let receiver = state.events.subscribe();
    let initial = stream::once(async { Ok(Event::default().comment("connected")) });
    let updates = stream::unfold(receiver, |mut receiver| async move {
        // A lagged receiver might even have missed a root reset. Close the
        // stream on any receive error to force the full reconnect handshake.
        let Ok(WatchMsg::Change { paths, structure }) = receiver.recv().await else {
            return None;
        };
        let data = json!({ "paths": paths, "structure": structure }).to_string();
        Some((Ok(Event::default().event("change").data(data)), receiver))
    });
    Sse::new(initial.chain(updates)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(25))
            .text("ping"),
    )
}

// ---------- router & startup ----------

async fn api_not_found() -> Response {
    json_error(StatusCode::NOT_FOUND, "Unknown API")
}

fn router(state: Arc<ServerState>) -> Router {
    let mut app = Router::new();
    if matches!(state.host, Host::Browser { .. }) {
        app = app.route("/api/root", any(api_root).layer(DefaultBodyLimit::max(65536)));
    }
    // 16 MiB binary attachments encoded as base64 plus escaped JSON text.
    // Decoded text and binary budgets are enforced independently at save time.
    let save_limit = DefaultBodyLimit::max(48 * 1024 * 1024);
    app.route("/api/info", get(api_info))
        .route("/api/tree", get(api_tree))
        .route("/api/directory", get(directory::api_directory))
        .route("/api/names", get(directory::api_names))
        .route("/api/search", get(search::api_search))
        .route("/api/file", get(api_read_file).merge(write_route(api_write_file, false).layer(save_limit)))
        .route("/api/mkdir", mutation(|s, p| create_entry(s, p, true)))
        .route("/api/create", mutation(|s, p| create_entry(s, p, false)))
        .route("/api/rename", mutation(api_rename))
        .route("/api/delete", mutation(api_delete))
        .route("/api/save-as", mutation(api_save_as).layer(save_limit))
        .route("/api/recovery", get(api_recovery))
        .route("/api/restore", mutation(api_restore))
        .route("/api/purge", mutation(api_purge))
        .route("/api/watch", get(api_watch))
        .route("/api/files/{*rest}", get(api_raw_file))
        .route("/api/{*rest}", any(api_not_found))
        .fallback(any(static_handler))
        .layer(DefaultBodyLimit::max(MAX_TEXT_BYTES + 65536))
        .with_state(state)
}

fn canonical_folder(path: &Path) -> Result<PathBuf, String> {
    stdfs::canonicalize(path)
        .ok()
        .filter(|real| real.is_dir())
        .map(clean_path)
        .ok_or_else(|| format!("Folder not found: {}", path.display()))
}

/// The standalone host reads UI assets at runtime and has no desktop grants.
pub fn browser(
    root: &Path,
    dist: &Path,
    control_token: Option<String>,
) -> Result<(PathBuf, Router), String> {
    let root = canonical_folder(root)?;
    let dist = stdfs::canonicalize(dist)
        .ok()
        .filter(|dir| dir.join("index.html").is_file())
        .ok_or_else(|| "The UI is not built yet. Run npm ci and npm run build".to_string())?;
    let host = Host::Browser { dist, control_token: control_token.filter(|s| !s.is_empty()) };
    let state = ServerState::new(root.clone(), host, true);
    Ok((root, router(state)))
}

fn try_bind(port: u16) -> Option<std::net::TcpListener> {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpListener::bind(addr).ok()
}

/// Start the embedded server for `root`. Tries the stored port, the default
/// range, then an OS-assigned port. Returns the actual port and the shared state.
pub fn start(
    root: PathBuf,
    preferred_port: Option<u16>,
    library_open: bool,
    embedded_asset: fn(&str) -> Option<&'static [u8]>,
) -> Result<(u16, Arc<ServerState>), String> {
    if embedded_asset("index.html").is_none() {
        return Err("界面资源未打包进程序，请运行 npm run pack:desktop 重新构建".to_string());
    }
    let root = canonical_folder(&root)?;
    let mut candidates: Vec<u16> = Vec::new();
    if let Some(stored) = preferred_port {
        if stored == 0 || stored > 1024 {
            candidates.push(stored);
        }
    }
    for port in DEFAULT_PORT..DEFAULT_PORT.saturating_add(PORT_SCAN_RANGE) {
        if !candidates.contains(&port) {
            candidates.push(port);
        }
    }

    candidates.push(0);
    let listener = candidates.into_iter().find_map(try_bind)
        .ok_or_else(|| "无法绑定本地端口".to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("无法监听本地端口：{e}"))?;

    let state = ServerState::new(root, Host::Desktop(embedded_asset), library_open);
    let app_state = state.clone();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| format!("无法启动本地服务运行时：{e}"))?;

    std::thread::Builder::new()
        .name("pi-md-http".to_string())
        .spawn(move || {
            runtime.block_on(async move {
                let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
                    return;
                };
                let app = router(app_state);
                let _ = axum::serve(listener, app).await;
            });
        })
        .map_err(|e| format!("无法启动本地服务线程：{e}"))?;

    Ok((port, state))
}
