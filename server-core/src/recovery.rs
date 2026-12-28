//! Blocking operations. The caller authorizes canonical paths and serializes mutations.
//! Backups live outside the library. Cross-volume trash publishes a verified copy
//! before retiring the original. Restore always makes a new copy.

mod cross_volume;

pub(super) mod purge;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Error, ErrorKind, Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const HISTORY_BYTES: u64 = 256 * 1024 * 1024;
const HISTORY_MS: u64 = 30 * 24 * 60 * 60 * 1000;
pub(super) const TRASH_BYTES: u64 = 1024 * 1024 * 1024;
pub(super) const MAX_RECORDS: usize = 1024; // per root, independently for history and trash
const MAX_INFO: u64 = 64 * 1024;

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Kind {
    History,
    Trash,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) id: String,
    kind: Kind,
    pub(super) path: String,
    time: u64,
    size: u64,
    is_dir: bool,
}

pub(super) fn version(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn denied() -> Error {
    Error::new(ErrorKind::PermissionDenied, "unsafe recovery path")
}

// Never follow a symlink, Windows junction or other reparse point, including in
// private storage. Only regular files and directories may become payloads.
fn inspect(path: &Path) -> io::Result<Metadata> {
    let m = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err(denied());
        }
    }
    if !m.is_file() && !m.is_dir() {
        return Err(denied());
    }
    Ok(m)
}

fn mkdir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    fs::create_dir(path)
}

fn directory(path: &Path, create: bool) -> io::Result<()> {
    if !path.is_absolute() {
        return Err(denied());
    }
    let mut current = PathBuf::new();
    for c in path.components() {
        if matches!(c, Component::ParentDir | Component::CurDir) {
            return Err(denied());
        }
        current.push(c);
        if matches!(c, Component::Prefix(_)) {
            continue;
        }
        match inspect(&current) {
            Ok(m) if m.is_dir() => (),
            Ok(_) => return Err(denied()),
            Err(e) if create && e.kind() == ErrorKind::NotFound => mkdir(&current)?,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn basename(name: &str) -> bool {
    #[cfg(windows)]
    {
        // A DOS device can masquerade as a filename even with an extension.
        let stem = name
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|s| s.chars().count() == 1 && "0123456789¹²³".contains(s))
        {
            return false;
        }
    }
    !name.is_empty() && !name.contains(['/', '\\', ':', '\0']) && !name.ends_with(['.', ' '])
}

fn relative(root: &Path, real: &Path) -> io::Result<String> {
    let path = real.strip_prefix(root).map_err(|_| denied())?;
    let path = path.to_str().ok_or_else(denied)?;
    #[cfg(windows)]
    let path = path.replace('\\', "/");
    if !path.split('/').all(basename) {
        return Err(denied());
    }
    directory(real.parent().ok_or_else(denied)?, false)?;
    Ok(path.to_owned())
}

fn data_dir() -> io::Result<PathBuf> {
    if let Some(dir) = env::var_os("PI_MD_DATA_DIR") {
        return Ok(dir.into());
    }
    #[cfg(windows)]
    let base = env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(windows))]
    let base = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".local/share")));
    Ok(base.ok_or_else(denied)?.join("local.pi.webmarkdown"))
}

fn store(root: &Path) -> io::Result<PathBuf> {
    directory(root, false)?;
    let root = fs::canonicalize(root)?;
    let base = data_dir()?.join("recovery-v1");
    // Resolve the existing prefix before creating anything: an override inside a
    // notebook must not make the recovery records accessible as notebook files.
    let prefix = base.ancestors().find(|p| p.exists()).ok_or_else(denied)?;
    directory(prefix, false)?;
    let base = fs::canonicalize(prefix)?.join(base.strip_prefix(prefix).map_err(|_| denied())?);
    if base.starts_with(&root) || root.starts_with(&base) {
        return Err(denied());
    }
    let path = base.join(version(root.as_os_str().as_encoded_bytes()));
    directory(&path, true)?;
    Ok(path)
}

fn new_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.write(true).create_new(true).open(path)
}

fn sync_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn record(db: &Path, id: &str) -> io::Result<Entry> {
    if id.len() != 65
        || !id.starts_with(['h', 't'])
        || !id.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
    {
        return Err(denied());
    }
    let dir = db.join(id);
    if !inspect(&dir)?.is_dir() {
        return Err(denied());
    }
    let info = dir.join("entry.json");
    let m = inspect(&info)?;
    if !m.is_file() || m.len() > MAX_INFO {
        return Err(denied());
    }
    let entry: Entry = serde_json::from_reader(File::open(info)?.take(MAX_INFO))?;
    let data = inspect(&dir.join("data"))?;
    if entry.id != id
        || !entry.path.split('/').all(basename)
        || (entry.kind == Kind::History) != id.starts_with('h')
        || (entry.kind == Kind::History && entry.is_dir)
        || entry.is_dir != data.is_dir()
        || (!entry.is_dir && data.len() != entry.size)
    {
        return Err(denied());
    }
    Ok(entry)
}

fn records(db: &Path) -> io::Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for item in fs::read_dir(db)? {
        // A crash may leave an incomplete record. Never garbage-collect it.
        if let Ok(entry) = record(db, &item?.file_name().to_string_lossy()) {
            entries.push(entry);
        }
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e.time));
    Ok(entries)
}

pub(super) fn list(root: &Path) -> io::Result<Vec<Entry>> {
    records(&store(root)?)
}

// Prune only complete history records, oldest first, on the next backup.
// For trash, refuse admission instead of silently evicting another deletion.
fn reserve(db: &Path, new: &Entry) -> io::Result<()> {
    let mut old = records(db)?;
    old.retain(|e| e.kind == new.kind);
    let mut bytes = old.iter().fold(new.size, |n, e| n.saturating_add(e.size));
    if new.kind == Kind::Trash {
        if bytes > TRASH_BYTES || old.len() >= MAX_RECORDS {
            return Err(Error::new(ErrorKind::StorageFull, "recovery trash full"));
        }
        return Ok(());
    }
    while let Some(e) = old.last() {
        if new.time.saturating_sub(e.time) <= HISTORY_MS
            && bytes <= HISTORY_BYTES
            && old.len() < MAX_RECORDS
        {
            break;
        }
        let dir = db.join(&e.id);
        if !inspect(&dir)?.is_dir() {
            return Err(denied());
        }
        fs::remove_file(dir.join("data"))?;
        fs::remove_file(dir.join("entry.json"))?;
        fs::remove_dir(dir)?;
        bytes -= e.size;
        old.pop();
    }
    Ok(())
}

fn archive(root: &Path, real: &Path, original: Option<&[u8]>) -> io::Result<String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let path = relative(root, real)?;
    let db = store(root)?;
    let (kind, prefix, size, is_dir) = match original {
        Some(bytes) => (Kind::History, 'h', bytes.len() as u64, false),
        None => (
            Kind::Trash,
            't',
            tree_size(real, 0)?,
            inspect(real)?.is_dir(),
        ),
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    // Also used to name the private source-side quarantine on another volume.
    use std::hash::{BuildHasher, RandomState};
    let nonce = format!(
        "{now:?}:{}:{}:{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed),
        RandomState::new().hash_one(now)
    );
    let id = format!("{prefix}{}", version(nonce.as_bytes()));
    let entry = Entry {
        id,
        kind,
        path,
        time: now.as_millis() as u64,
        size,
        is_dir,
    };
    let info = serde_json::to_vec(&entry)?;
    if info.len() as u64 > MAX_INFO {
        return Err(denied());
    }
    reserve(&db, &entry)?;
    let dir = db.join(&entry.id);
    let mut staging = cross_volume::Staging::default();
    staging.mkdir(&dir)?;
    let copied = (|| {
        let mut f = staging.create(&dir.join("entry.json"))?;
        f.write_all(&info)?;
        f.sync_all()?;
        drop(f);
        let source = if let Some(bytes) = original {
            let pending = dir.join("pending");
            let mut f = staging.create(&pending)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            pending
        } else {
            real.to_owned()
        };
        sync_dir(&dir)?;
        sync_dir(&db)?;
        directory(&dir, false)?;
        relative(root, real)?;
        if inspect(&source)?.is_dir() != is_dir {
            return Err(denied());
        }
        match cross_volume::rename_new(&source, &dir.join("data")) {
            Ok(()) => Ok(None),
            Err(e) if original.is_none() && e.kind() == ErrorKind::CrossesDevices => {
                cross_volume::publish(&source, &dir, &entry, &mut staging).map(Some)
            }
            Err(e) => Err(e),
        }
    })()?;
    // No error after publication may roll back the record, even if the source
    // was concurrently modified or removal only succeeded in part.
    staging.commit();
    let synced = sync_dir(&dir);
    if let Some(copy) = copied {
        synced
            .and_then(|_| copy.retire(root, real, &dir, &entry))
            .map_err(|cause| Error::new(cause.kind(), RetainedTrash { id: entry.id.clone(), cause }))?;
    } else if original.is_some() {
        synced?; // no replacement without a durable backup
    } else if let Some(parent) = real.parent() {
        let _ = sync_dir(parent); // already moved; don't report a failed deletion
    }
    Ok(entry.id)
}

pub(super) fn baseline(root: &Path, real: &Path, expected: &str) -> io::Result<(Vec<u8>, fs::Permissions)> {
    relative(root, real)?;
    let m = inspect(real)?;
    if !m.is_file() || m.permissions().readonly() {
        return Err(denied());
    }
    let limit = super::MAX_TEXT_BYTES as u64;
    if m.len() > limit {
        return Err(ErrorKind::WouldBlock.into());
    }
    let mut bytes = Vec::new();
    // Also check effective write access (e.g. ACLs) without truncating anything.
    OpenOptions::new()
        .read(true)
        .write(true)
        .open(real)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit || version(&bytes) != expected {
        return Err(ErrorKind::WouldBlock.into());
    }
    Ok((bytes, m.permissions()))
}

pub(super) fn save(root: &Path, real: &Path, expected: &str, content: &[u8]) -> io::Result<String> {
    let (original, permissions) = baseline(root, real, expected)?;
    let id = archive(root, real, Some(&original))?;
    drop(original);
    let parent = real.parent().ok_or_else(denied)?;
    directory(parent, false)?;
    let tmp = parent.join(format!(".pi-md-{id}.tmp"));
    let mut file = new_file(&tmp)?;
    let result = (|| {
        file.write_all(content)?;
        file.set_permissions(permissions.clone())?;
        file.sync_all()?;
        drop(file);
        // Not a cross-process CAS: another writer can still race this last check.
        let (_, current) = baseline(root, real, expected)?;
        if current != permissions || !inspect(&tmp)?.is_file() {
            return Err(ErrorKind::WouldBlock.into());
        }
        fs::rename(&tmp, real)
    })();
    if result.is_err() && directory(parent, false).is_ok() {
        let _ = fs::remove_file(&tmp);
    }
    result?;
    let _ = sync_dir(parent);
    Ok(version(content))
}

pub(super) fn save_as(root: &Path, target: &Path, content: &[u8]) -> io::Result<()> {
    relative(root, target)?;
    let mut file = new_file(target)?;
    let result = file.write_all(content).and_then(|_| file.sync_all());
    drop(file);
    if result.is_err() && relative(root, target).is_ok() {
        let _ = fs::remove_file(target);
    }
    result
}

#[derive(Debug)]
struct RetainedTrash {
    id: String,
    cause: Error,
}

impl std::fmt::Display for RetainedTrash {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Trash copy retained ({}): {}", self.id, self.cause)
    }
}

impl std::error::Error for RetainedTrash {}

/// A complete cross-volume payload was published but source retirement failed.
pub(super) fn retained_trash(error: &io::Error) -> Option<&str> {
    let retained = error.get_ref()?.downcast_ref::<RetainedTrash>()?;
    Some(&retained.id)
}

pub(super) fn trash(root: &Path, real: &Path) -> io::Result<()> {
    archive(root, real, None).map(|_| ())
}

fn tree_size(path: &Path, depth: usize) -> io::Result<u64> {
    if depth > 128 {
        return Err(denied());
    }
    let m = inspect(path)?;
    if m.is_file() {
        return Ok(m.len());
    }
    let mut size = 0u64;
    for child in fs::read_dir(path)? {
        size = size.saturating_add(tree_size(&child?.path(), depth + 1)?);
    }
    Ok(size)
}

fn copy_new(source: &Path, target: &Path) -> io::Result<()> {
    directory(source.parent().ok_or_else(denied)?, false)?;
    directory(target.parent().ok_or_else(denied)?, false)?;
    if inspect(source)?.is_dir() {
        mkdir(target)?;
        for child in fs::read_dir(source)? {
            let child = child?;
            copy_new(&child.path(), &target.join(child.file_name()))?;
        }
    } else {
        let mut input = File::open(source)?;
        let mut output = new_file(target)?;
        io::copy(&mut input, &mut output)?;
        output.sync_all()?;
    }
    Ok(())
}

pub(super) fn restore(root: &Path, id: &str, name: Option<&str>) -> io::Result<String> {
    let db = store(root)?;
    let entry = record(&db, id)?;
    let mut path = entry.path;
    if let Some(name) = name {
        if !basename(name) {
            return Err(denied());
        }
        if !entry.is_dir && super::is_md_path(Path::new(&path)) != super::is_md_path(Path::new(name)) {
            return Err(ErrorKind::InvalidInput.into());
        }
        path.truncate(path.rfind('/').map_or(0, |i| i + 1));
        path.push_str(name);
    }
    let source = db.join(id).join("data");
    if tree_size(&source, 0)? != entry.size {
        return Err(denied());
    }
    directory(root, false)?;
    let target = root.join(&path);
    directory(target.parent().ok_or_else(denied)?, true)?;
    // Never rename over an existing destination (including a dangling link).
    // If a copy fails, keep the recovery record and never recursively delete a
    // partially restored directory that may already contain other users' files.
    copy_new(&source, &target)?;
    Ok(path)
}
