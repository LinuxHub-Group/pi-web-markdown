//! Only EXDEV on the initial move reaches publish(). The commit point is the
//! rename of `pending` to `data`, never the disappearance of the original.
//! A crash before that leaves an unlisted record and an intact source. After
//! commit there is a restorable record, possibly also a visible source-side
//! `pi-md-recover-<record id>/<original name>`. Never resume deletion on restart:
//! that tree may now contain new work.

use super::{basename, denied, directory, inspect, mkdir, new_file, relative, sync_dir, Entry};
use crate::MAX_TREE_ENTRIES;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, Metadata, OpenOptions, Permissions},
    io::{self, Error, ErrorKind, Read, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

fn changed() -> Error {
    Error::new(
        ErrorKind::WouldBlock,
        "cross-volume trash: contents changed",
    )
}

// std::fs::rename may overwrite an existing destination. In particular, a
// check followed by rename is NOT a safe rollback into a live library.
#[cfg(target_os = "linux")]
pub(super) fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    unsafe extern "C" {
        fn renameat2(a: i32, from: *const i8, b: i32, to: *const i8, flags: u32) -> i32;
    }
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // AT_FDCWD, RENAME_NOREPLACE. Both C strings live through the call.
    if unsafe { renameat2(-100, from.as_ptr().cast(), -100, to.as_ptr().cast(), 1) } != 0 {
        return Err(Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (from, to) = (wide(from), wide(to));
    // MOVEFILE_WRITE_THROUGH, neither REPLACE_EXISTING nor COPY_ALLOWED.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 8) } == 0 {
        let error = Error::last_os_error();
        if error.raw_os_error() == Some(17) {
            // ERROR_NOT_SAME_DEVICE
            return Err(Error::new(ErrorKind::CrossesDevices, error));
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(not(any(target_os = "linux", windows)))]
pub(super) fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    // Only the original same-volume move into a new private record on other
    // platforms. No quarantine or rollback without exclusive rename support.
    match fs::symlink_metadata(to) {
        Err(e) if e.kind() == ErrorKind::NotFound => fs::rename(from, to),
        Err(e) => Err(e),
        Ok(_) => Err(ErrorKind::AlreadyExists.into()),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Id(pub(super) u64, u64);

pub(super) fn member_id(path: &Path, metadata: &Metadata) -> io::Result<Id> {
    identity(path, metadata, None)
}

#[cfg(unix)]
fn identity(_: &Path, m: &Metadata, _: Option<&File>) -> io::Result<Id> {
    use std::os::unix::fs::MetadataExt;
    if m.is_file() && m.nlink() != 1 {
        return Err(denied());
    }
    Ok(Id(m.dev(), m.ino()))
}

#[cfg(windows)]
fn identity(path: &Path, _: &Metadata, opened: Option<&File>) -> io::Result<Id> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    // The corresponding std MetadataExt file-index methods are unstable on
    // the crate's MSRV. BY_HANDLE_FILE_INFORMATION consists of 13 DWORDs.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut u32) -> i32;
    }
    let handle;
    let file = match opened {
        Some(file) => file,
        None => {
            handle = OpenOptions::new()
                .access_mode(0)
                .custom_flags(0x02200000) // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
                .open(path)?;
            &handle
        }
    };
    let mut info = [0u32; 13];
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(Error::last_os_error());
    }
    if info[0] & 0x400 != 0 || (info[0] & 0x10 == 0 && info[10] != 1) {
        return Err(denied());
    }
    Ok(Id(
        info[7].into(),
        (u64::from(info[11]) << 32) | u64::from(info[12]),
    ))
}

#[cfg(not(any(unix, windows)))]
fn identity(_: &Path, _: &Metadata, _: Option<&File>) -> io::Result<Id> {
    Err(ErrorKind::Unsupported.into())
}

// Only track successful exclusive creates. On error, remove known objects in
// reverse order; a collision, redirected parent or unknown child is left alone.
#[derive(Default)]
pub(super) struct Staging(Vec<(PathBuf, Id, bool)>);

impl Staging {
    pub(super) fn mkdir(&mut self, path: &Path) -> io::Result<()> {
        mkdir(path)?;
        self.0
            .push((path.into(), identity(path, &inspect(path)?, None)?, true));
        Ok(())
    }

    pub(super) fn create(&mut self, path: &Path) -> io::Result<File> {
        let file = new_file(path)?;
        let id = identity(path, &file.metadata()?, Some(&file))?;
        self.0.push((path.into(), id, false));
        Ok(file)
    }

    pub(super) fn commit(mut self) {
        self.0.clear();
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        for (path, id, dir) in self.0.iter().rev() {
            if directory(path.parent().unwrap(), false).is_err() {
                continue;
            }
            let Ok(meta) = inspect(path) else { continue };
            if meta.is_dir() == *dir && identity(path, &meta, None).ok() == Some(*id) {
                let _ = if *dir {
                    fs::remove_dir(path)
                } else {
                    fs::remove_file(path)
                };
            }
        }
    }
}

#[derive(PartialEq)]
struct Node {
    id: Id,
    permissions: Permissions,
    modified: SystemTime,
    // An empty directory must not compare equal to an empty file.
    len: Option<u64>,
}

// Plain Read/Write cannot preserve NTFS alternate streams or EFS protection.
// Refuse these rather than silently discarding data or publishing plaintext.
#[cfg(windows)]
fn ordinary(path: &Path, m: &Metadata) -> io::Result<()> {
    use std::ffi::c_void;
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    #[repr(C)]
    struct Stream {
        size: i64,
        name: [u16; 296], // MAX_PATH + 36
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FindFirstStreamW(
            path: *const u16,
            level: u32,
            data: *mut Stream,
            flags: u32,
        ) -> *mut c_void;
        fn FindNextStreamW(handle: *mut c_void, data: *mut Stream) -> i32;
        fn FindClose(handle: *mut c_void) -> i32;
    }
    if m.file_attributes() & 0x4000 != 0 {
        return Err(denied());
    }
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut stream = Stream {
        size: 0,
        name: [0; 296],
    };
    // FindStreamInfoStandard writes a WIN32_FIND_STREAM_DATA. Directories may
    // have no streams (EOF); file systems without streams return INVALID_PARAMETER.
    let handle = unsafe { FindFirstStreamW(wide.as_ptr(), 0, &mut stream, 0) };
    if handle as isize == -1 {
        let error = Error::last_os_error();
        return match error.raw_os_error() {
            Some(38 | 87) => Ok(()),
            _ => Err(error),
        };
    }
    let default_only = stream.name[..8]
        .iter()
        .copied()
        .eq("::$DATA\0".encode_utf16());
    let more = unsafe { FindNextStreamW(handle, &mut stream) };
    let end = Error::last_os_error();
    unsafe { FindClose(handle) };
    if !default_only || more != 0 || end.raw_os_error() != Some(38) {
        return Err(denied());
    }
    Ok(())
}

fn node(path: &Path) -> io::Result<Node> {
    directory(path.parent().ok_or_else(denied)?, false)?;
    let m = inspect(path)?;
    #[cfg(windows)]
    ordinary(path, &m)?;
    if m.permissions().readonly() {
        return Err(denied());
    }
    Ok(Node {
        id: identity(path, &m, None)?,
        permissions: m.permissions(),
        modified: m.modified()?,
        len: m.is_file().then_some(m.len()),
    })
}

type Tree = BTreeMap<PathBuf, Node>;

fn at(base: &Path, name: &Path) -> PathBuf {
    if name.as_os_str().is_empty() {
        base.into()
    } else {
        base.join(name)
    }
}

// Device numbers alone cannot rule out a bind mount of an unrelated directory
// on the same filesystem. Refuse the tree rather than unlink through a mount.
#[cfg(target_os = "linux")]
pub(super) fn no_mounts(base: &Path) -> io::Result<()> {
    use std::{io::BufRead, os::unix::ffi::OsStrExt};
    let mut prefix = Vec::new();
    for &b in base.as_os_str().as_bytes() {
        match b {
            b' ' | b'\t' | b'\n' | b'\\' => write!(&mut prefix, "\\{b:03o}")?,
            _ => prefix.push(b),
        }
    }
    let mounts = io::BufReader::new(File::open("/proc/self/mountinfo")?);
    for line in mounts.split(b'\n') {
        let line = line?;
        let path = line.split(|&b| b == b' ').nth(4).ok_or_else(denied)?;
        if path
            .strip_prefix(prefix.as_slice())
            .is_some_and(|tail| tail.is_empty() || tail.starts_with(b"/"))
        {
            return Err(denied());
        }
    }
    Ok(())
}

// Budget all entries (including empty directories and hidden files), and never
// charge a live tree against a previous, smaller quota reservation.
fn inventory(base: &Path, entry: &Entry) -> io::Result<Tree> {
    let safe = |s: &str| {
        basename(s)
            && !s.chars().any(char::is_control)
            && !s.contains(['<', '>', '"', '|', '?', '*'])
    };
    if !entry.path.split('/').all(safe) {
        return Err(denied());
    }
    #[cfg(target_os = "linux")]
    if entry.is_dir {
        no_mounts(base)?;
    }
    let mut tree = Tree::new();
    let mut remaining = entry.size;
    let mut path_budget = 8 * 1024 * 1024usize;
    let mut todo = vec![(PathBuf::new(), 0)];
    while let Some((name, depth)) = todo.pop() {
        let path = at(base, &name);
        let item = node(&path)?;
        if let Some(root) = tree.get(Path::new("")) {
            if item.id.0 != root.id.0 {
                return Err(denied()); // nested volume
            }
        } else if entry.is_dir != item.len.is_none() {
            return Err(changed());
        }
        if let Some(len) = item.len {
            remaining = remaining.checked_sub(len).ok_or_else(changed)?;
        } else {
            for child in fs::read_dir(&path)? {
                let part = child?.file_name();
                let s = part.to_str().ok_or_else(denied)?;
                if depth >= 128 || tree.len() + todo.len() + 1 >= MAX_TREE_ENTRIES || !safe(s) {
                    return Err(denied());
                }
                let child = name.join(part);
                path_budget = path_budget
                    .checked_sub(child.as_os_str().len())
                    .ok_or_else(denied)?;
                todo.push((child, depth + 1));
            }
        }
        if tree.insert(name, item).is_some() {
            return Err(changed());
        }
    }
    if remaining != 0 {
        return Err(changed());
    }
    Ok(tree)
}

// No unbounded read or fs::copy (which would also copy source permissions).
// Check both the opened object and the name, not just size and timestamp.
fn stream(path: &Path, expected: &Node, mut out: impl Write) -> io::Result<[u8; 32]> {
    let len = expected.len.ok_or_else(denied)?;
    if node(path)? != *expected {
        return Err(changed());
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1).custom_flags(0x00200000); // READ, OPEN_REPARSE_POINT
    }
    #[cfg(all(
        target_os = "linux",
        any(target_arch = "x86_64", target_arch = "x86", target_arch = "aarch64")
    ))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Do not follow a swapped link or block forever on a swapped FIFO.
        let nofollow = if cfg!(target_arch = "aarch64") {
            0x8000
        } else {
            0x20000
        };
        opts.custom_flags(nofollow | 0x800); // O_NOFOLLOW | O_NONBLOCK
    }
    let mut input = opts.open(path)?;
    let meta = input.metadata()?;
    if !meta.is_file() || identity(path, &meta, Some(&input))? != expected.id {
        return Err(changed());
    }
    let mut digest = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut remaining = len;
    while remaining > 0 {
        let limit = remaining.min(buf.len() as u64) as usize;
        input.read_exact(&mut buf[..limit])?;
        digest.update(&buf[..limit]);
        out.write_all(&buf[..limit])?;
        remaining -= limit as u64;
    }
    if input.read(&mut buf[..1])? != 0 || node(path)? != *expected {
        return Err(changed());
    }
    Ok(digest.finalize().into())
}

pub(super) struct CopyPlan {
    source: Tree,
    hashes: BTreeMap<PathBuf, [u8; 32]>,
}

pub(super) fn publish(
    real: &Path,
    dir: &Path,
    entry: &Entry,
    staging: &mut Staging,
) -> io::Result<CopyPlan> {
    if !cfg!(any(target_os = "linux", windows)) {
        return Err(ErrorKind::Unsupported.into());
    }
    let pending = dir.join("pending");
    let source = inventory(real, entry)?;
    let mut hashes = BTreeMap::new();
    // Component order puts each directory before all of its descendants.
    for (name, item) in &source {
        let target = at(&pending, name);
        directory(target.parent().ok_or_else(denied)?, false)?;
        if item.len.is_some() {
            let mut file = staging.create(&target)?;
            hashes.insert(name.clone(), stream(&at(real, name), item, &mut file)?);
            file.sync_all()?;
        } else {
            staging.mkdir(&target)?;
        }
    }
    for (name, item) in source.iter().rev() {
        if item.len.is_none() {
            let target = at(&pending, name);
            directory(&target, false)?;
            sync_dir(&target)?;
        }
    }
    // store() may just have created the database and its parents. Persist the
    // directory entries leading to the record as well as the payload itself.
    #[cfg(unix)]
    for parent in dir.ancestors() {
        sync_dir(parent)?;
    }
    let plan = CopyPlan { source, hashes };
    plan.verify(real, entry, true)?;
    plan.verify(&pending, entry, false)?;
    directory(dir, false)?;
    rename_new(&pending, &dir.join("data"))?;
    Ok(plan)
}

impl CopyPlan {
    fn verify(&self, base: &Path, entry: &Entry, original: bool) -> io::Result<()> {
        let current = inventory(base, entry)?;
        if current.len() != self.source.len() {
            return Err(changed());
        }
        for (name, expected) in &self.source {
            let actual = current.get(name).ok_or_else(changed)?;
            if actual.len != expected.len || (original && actual != expected) {
                return Err(changed());
            }
            if actual.len.is_some()
                && stream(&at(base, name), actual, io::sink())? != self.hashes[name]
            {
                return Err(changed());
            }
        }
        Ok(())
    }

    // Delete only verified manifest members, children first. New descendants
    // make remove_dir fail; they are never enumerated for deletion. A process
    // holding an open handle can still race the final check and unlink.
    fn remove(&self, isolated: &Path, started: &mut bool) -> io::Result<()> {
        for (name, item) in self.source.iter().rev() {
            let path = at(isolated, name);
            if item.len.is_some() {
                if stream(&path, item, io::sink())? != self.hashes[name] {
                    return Err(changed());
                }
                fs::remove_file(path)?;
            } else {
                // Removing children changes directory timestamps.
                let actual = node(&path)?;
                if actual.id != item.id
                    || actual.len.is_some()
                    || actual.permissions != item.permissions
                {
                    return Err(changed());
                }
                fs::remove_dir(path)?;
            }
            *started = true;
        }
        Ok(())
    }

    pub(super) fn retire(
        &self,
        root: &Path,
        real: &Path,
        dir: &Path,
        entry: &Entry,
    ) -> io::Result<()> {
        let parent = real.parent().ok_or_else(denied)?;
        let hold = parent.join(format!("pi-md-recover-{}", entry.id));
        let isolated = hold.join(real.file_name().ok_or_else(denied)?);
        relative(root, real)?;
        if node(real)? != self.source[Path::new("")] {
            return Err(changed());
        }
        let mut quarantine = Staging::default();
        quarantine.mkdir(&hold)?;
        directory(&hold, false)?;
        rename_new(real, &isolated)?;
        let mut started = false;
        let result = (|| {
            sync_dir(&hold)?;
            sync_dir(parent)?;
            self.verify(&dir.join("data"), entry, false)?;
            self.verify(&isolated, entry, true)?;
            let saved = super::record(dir.parent().ok_or_else(denied)?, &entry.id)?;
            if saved.path != entry.path || saved.size != entry.size || saved.is_dir != entry.is_dir
            {
                return Err(changed());
            }
            self.remove(&isolated, &mut started)
        })();
        if let Err(e) = result {
            // Only put back a whole original, and only into a vacant name.
            if !started && directory(&hold, false).is_ok() && rename_new(&isolated, real).is_ok() {
                drop(quarantine);
                let _ = sync_dir(parent);
                return Err(e);
            }
            return Err(Error::other(format!(
                "Inspect remaining files at {}: {e}",
                isolated.display()
            )));
        }
        drop(quarantine);
        let _ = sync_dir(parent);
        Ok(())
    }
}

#[cfg(all(test, any(target_os = "linux", windows)))]
mod tests {
    use super::*;
    use crate::recovery::{list, records, restore, store, trash, Kind, TRASH_BYTES};
    use std::{
        env,
        hash::{BuildHasher, RandomState},
        process::Command,
    };

    struct Temp(PathBuf);

    impl Temp {
        fn new(base: &Path) -> io::Result<Self> {
            let path = fs::canonicalize(base)?.join(format!(
                "pi-md-cross-{:016x}",
                RandomState::new().hash_one(SystemTime::now())
            ));
            mkdir(&path)?;
            Ok(Self(path))
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // Never mutate the test runner's environment. Run the public operations in
    // a separate process with private library and application-data directories.
    #[test]
    fn round_trip() -> io::Result<()> {
        const CHILD: &str = "PI_MD_CROSS_VOLUME_TEST_CHILD";
        if env::var_os(CHILD).is_some() {
            // Never accept a pre-existing library path, even from the environment.
            let library = Temp::new(&env::temp_dir())?;
            let root = library.0.clone();
            let folder = root.join("目录");
            let note = folder.join("empty/.hidden");
            let bytes = vec![0x81; 256 * 1024 + 33];
            fs::create_dir_all(folder.join("empty/child"))?;
            fs::create_dir_all(folder.join(".git/.hidden"))?;
            fs::write(folder.join(".git/.hidden/empty"), "")?;
            fs::write(&note, &bytes)?;
            let before = node(&note)?.id;
            trash(&root, &folder)?;
            assert_eq!(fs::read_dir(&root)?.count(), 0);
            let entries = list(&root)?;
            assert_eq!(entries.len(), 1);
            let dir = store(&root)?.join(&entries[0].id);
            let after = node(&dir.join("data/empty/.hidden"))?.id;
            if before.0 == after.0 {
                assert!(before == after, "expected same-volume rename");
            } else {
                eprintln!("tested real EXDEV fallback");
                #[cfg(target_os = "linux")]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let locked = root.join("locked");
                    let source = locked.join("kept");
                    mkdir(&locked)?;
                    fs::write(&source, "kept")?;
                    fs::set_permissions(&locked, Permissions::from_mode(0o500))?;
                    let result = trash(&root, &source);
                    fs::set_permissions(&locked, Permissions::from_mode(0o700))?;
                    if let Err(error) = result {
                        // privileged test runners can bypass mode bits
                        let id = crate::recovery::retained_trash(&error)
                            .expect("published before quarantine");
                        assert_eq!(fs::read(store(&root)?.join(id).join("data"))?, b"kept");
                        assert_eq!(fs::read(&source)?, b"kept");
                        assert!(list(&root)?.iter().any(|r| r.id == id));
                    }
                }
            }
            assert_eq!(fs::read_dir(dir)?.count(), 2);
            restore(&root, &entries[0].id, None)?;
            assert_eq!(fs::read(&note)?, bytes);
            assert!(folder.join("empty/child").is_dir());
            assert_eq!(fs::read(folder.join(".git/.hidden/empty"))?, b"");
            trash(&root, &note)?;
            let file = list(&root)?
                .into_iter()
                .find(|e| e.path.ends_with("/.hidden"))
                .unwrap();
            fs::write(&note, "new")?;
            assert!(restore(&root, &file.id, None).is_err());
            assert_eq!(fs::read(&note)?, b"new");
            restore(&root, &file.id, Some("restored"))?;
            assert_eq!(fs::read(folder.join("empty/restored"))?, bytes);
            #[cfg(target_os = "linux")]
            {
                let huge = root.join("sparse");
                File::create(&huge)?.set_len(TRASH_BYTES + 1)?;
                let error = trash(&root, &huge).unwrap_err();
                assert!(crate::recovery::retained_trash(&error).is_none());
                assert_eq!(inspect(&huge)?.len(), TRASH_BYTES + 1);
            }
            assert_eq!(
                list(&root)?.len(),
                if before.0 == after.0 || !cfg!(target_os = "linux") {
                    2
                } else {
                    3
                }
            );
            return Ok(());
        }
        let run = |data: &Path| -> io::Result<()> {
            let result = Command::new(env::current_exe()?)
                .args([
                    "--exact",
                    "recovery::cross_volume::tests::round_trip",
                    "--nocapture",
                ])
                .env(CHILD, "1")
                .env("PI_MD_DATA_DIR", data)
                .status()?;
            assert!(result.success());
            Ok(())
        };
        let local = Temp::new(&env::temp_dir())?;
        run(&local.0)?;
        #[cfg(target_os = "linux")]
        if let Ok(other) = Temp::new(Path::new("/dev/shm")) {
            run(&other.0)?;
        }
        Ok(())
    }

    // Also exercise every phase directly: no second volume or timing races needed.
    struct Case {
        root: Temp,
        source: PathBuf,
        dir: PathBuf,
        entry: Entry,
    }

    impl Case {
        fn new() -> io::Result<Self> {
            let root = Temp::new(&env::temp_dir())?;
            let source = root.0.join("folder");
            mkdir(&source)?;
            fs::write(source.join("note"), "old")?;
            let entry = Entry {
                id: format!("t{}", "1".repeat(64)),
                kind: Kind::Trash,
                path: "folder".into(),
                time: 0,
                size: 3,
                is_dir: true,
            };
            let dir = root.0.join(&entry.id);
            mkdir(&dir)?;
            fs::write(dir.join("entry.json"), serde_json::to_vec(&entry)?)?;
            Ok(Self {
                root,
                source,
                dir,
                entry,
            })
        }

        fn copy(&self) -> io::Result<CopyPlan> {
            let mut staging = Staging::default();
            let plan = publish(&self.source, &self.dir, &self.entry, &mut staging)?;
            staging.commit();
            Ok(plan)
        }
    }

    #[test]
    fn simulated_move_preserves_hidden_and_empty_directories() -> io::Result<()> {
        let c = Case::new()?;
        fs::create_dir_all(c.source.join(".git/.hidden/empty"))?;
        let plan = c.copy()?;
        plan.retire(&c.root.0, &c.source, &c.dir, &c.entry)?;
        assert!(!c.source.exists());
        assert!(c.dir.join("data/.git/.hidden/empty").is_dir());
        assert_eq!(fs::read(c.dir.join("data/note"))?, b"old");
        assert_eq!(records(&c.root.0)?.len(), 1);
        Ok(())
    }

    #[test]
    fn interrupted_copy_and_collisions() -> io::Result<()> {
        let c = Case::new()?;
        let pending = c.dir.join("pending");
        let mut staging = Staging::default();
        staging.mkdir(&pending)?;
        staging.create(&pending.join("partial"))?.write_all(b"x")?;
        fs::write(pending.join("foreign"), "keep")?;
        assert!(records(&c.root.0)?.is_empty());
        assert!(c.copy().is_err());
        drop(staging);
        assert!(!pending.join("partial").exists());
        assert_eq!(fs::read(pending.join("foreign"))?, b"keep");
        fs::rename(pending, c.dir.join("data"))?;
        assert!(c.copy().is_err());
        assert_eq!(fs::read(c.dir.join("data/foreign"))?, b"keep");
        assert_eq!(fs::read(c.source.join("note"))?, b"old");
        Ok(())
    }

    #[test]
    fn post_publish_changes_are_not_lost() -> io::Result<()> {
        for action in ["same size", "added", "damaged copy", "missing metadata"] {
            let c = Case::new()?;
            let plan = c.copy()?;
            let note = c.source.join("note");
            let data = c.dir.join("data/note");
            match action {
                "same size" => {
                    let time = inspect(&note)?.modified()?;
                    fs::write(&note, "new")?;
                    OpenOptions::new()
                        .write(true)
                        .open(&note)?
                        .set_modified(time)?;
                }
                "added" => fs::write(c.source.join("new"), "")?,
                "damaged copy" => fs::write(&data, "bad")?,
                _ => fs::remove_file(c.dir.join("entry.json"))?,
            }
            assert!(plan.retire(&c.root.0, &c.source, &c.dir, &c.entry).is_err());
            assert_eq!(
                fs::read(&note)?,
                if action == "same size" {
                    b"new"
                } else {
                    b"old"
                }
            );
            assert_eq!(
                fs::read(data)?,
                if action == "damaged copy" {
                    b"bad"
                } else {
                    b"old"
                }
            );
            if action == "added" {
                assert!(c.source.join("new").exists());
            }
        }
        Ok(())
    }

    #[test]
    fn late_writes_and_recreated_original_survive() -> io::Result<()> {
        let c = Case::new()?;
        let plan = c.copy()?;
        let isolated = c.root.0.join("isolated");
        rename_new(&c.source, &isolated)?;
        plan.verify(&isolated, &c.entry, true)?;
        mkdir(&c.source)?;
        assert!(rename_new(&isolated, &c.source).is_err()); // even an empty directory
        fs::write(isolated.join("late"), "keep")?;
        let mut started = false;
        assert!(plan.remove(&isolated, &mut started).is_err());
        assert!(started && c.source.is_dir());
        assert_eq!(fs::read(isolated.join("late"))?, b"keep");
        assert_eq!(fs::read(c.dir.join("data/note"))?, b"old");
        Ok(())
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn rejects_unsafe_or_over_budget_trees() -> io::Result<()> {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let mut c = Case::new()?;
        let outside = c.root.0.join("outside");
        let child = c.source.join("extra");
        fs::write(&outside, "")?;
        symlink(&outside, &child)?;
        assert!(c.copy().is_err());
        fs::remove_file(&child)?;
        let socket = std::os::unix::net::UnixListener::bind(&child)?;
        assert!(c.copy().is_err());
        drop(socket);
        fs::remove_file(&child)?;
        fs::hard_link(&outside, &child)?;
        assert!(c.copy().is_err());
        fs::remove_file(&child)?;
        let note = c.source.join("note");
        fs::set_permissions(&note, Permissions::from_mode(0o400))?;
        assert!(c.copy().is_err());
        fs::set_permissions(&note, Permissions::from_mode(0o600))?;
        c.entry.size = 2;
        assert!(c.copy().is_err());
        c.entry.size = 3;
        fs::write(c.source.join("bad:name"), "")?;
        assert!(c.copy().is_err());
        assert!(records(&c.root.0)?.is_empty());
        assert_eq!(fs::read(note)?, b"old");
        assert!(outside.exists());
        fs::remove_file(c.source.join("bad:name"))?;
        let mut deep = c.source.clone();
        for _ in 0..129 {
            deep.push("d");
            mkdir(&deep)?;
        }
        assert!(c.copy().is_err());
        assert!(deep.is_dir());
        Ok(())
    }
}
