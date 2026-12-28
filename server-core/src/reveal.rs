//! Desktop-only selection of an existing library tree entry. Never resolve a
//! client-supplied absolute path or consult the wider session read grants.

use super::{clean_path, is_valid_entry_name, to_posix, Host, ServerState, SKIP_DIRS};
use std::{fs, path::Path};

impl ServerState {
    /// Keep root switches and app mutations serialized through the native call.
    /// The shell supplies the selector; no path is returned to a later task.
    pub fn with_reveal_target(
        &self,
        expected_root: &str,
        relative: &str,
        select: impl FnOnce(&Path) -> bool,
    ) -> bool {
        let Ok(_guard) = self.mutation.try_lock() else {
            return false;
        };
        let root = self.root();
        if !matches!(self.host, Host::Desktop(_))
            || !self.library_open()
            || expected_root.replace('\\', "/") != to_posix(&root)
            || !root.is_absolute()
            || relative.is_empty()
        {
            return false;
        }

        let mut pinned = Vec::new();
        if !inspect(&root, &mut pinned).is_some_and(|m| m.is_dir()) || !unchanged(&root) {
            return false;
        }
        let mut path = root;
        for name in relative.split('/') {
            // Reject empty, dot/hidden, drive, UNC, ADS and backslash components
            // before pushing them: PathBuf::push can replace the entire base.
            if !valid_component(name) {
                return false;
            }
            path.push(name);
            let Some(meta) = inspect(&path, &mut pinned) else {
                return false;
            };
            if meta.is_dir() {
                if SKIP_DIRS.iter().any(|dir| name.eq_ignore_ascii_case(dir)) {
                    return false;
                }
            } else if !meta.is_file()
                || ["lnk", "url", "website"].iter().any(|ext| {
                    path.extension()
                        .is_some_and(|actual| actual.eq_ignore_ascii_case(ext))
                })
            {
                return false;
            }
        }
        unchanged(&path) && select(&path)
    }
}

fn valid_component(name: &str) -> bool {
    if !is_valid_entry_name(name) {
        return false;
    }
    // Win32 also recognizes console aliases, padded device names and the
    // superscript digits in COM¹…LPT³. Never open such a name to inspect it.
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    !matches!(stem.to_ascii_uppercase().as_str(), "CONIN$" | "CONOUT$")
        && is_valid_entry_name(&stem.replace(['¹', '²', '³'], "1"))
}

fn unchanged(path: &Path) -> bool {
    fs::canonicalize(path).is_ok_and(|real| clean_path(real) == path)
}

fn plain_windows_entry(attributes: u32, links: u32) -> bool {
    const DIRECTORY: u32 = 0x10;
    const REPARSE_POINT: u32 = 0x400;
    attributes & REPARSE_POINT == 0 && (attributes & DIRECTORY != 0 || links == 1)
}

#[cfg(windows)]
fn inspect(path: &Path, pinned: &mut Vec<fs::File>) -> Option<fs::Metadata> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut u32) -> i32;
    }
    // Inspect the entry itself, not a junction target. Keep each component
    // open without FILE_SHARE_DELETE until the shell has selected the item.
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .share_mode(3) // FILE_SHARE_READ | FILE_SHARE_WRITE
        .custom_flags(0x02200000) // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
        .open(path)
        .ok()?;
    // BY_HANDLE_FILE_INFORMATION: 13 DWORDs (as in recovery/cross_volume).
    // The std MetadataExt link count accessor is unstable on our MSRV.
    let mut info = [0u32; 13];
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0
        || !plain_windows_entry(info[0], info[10])
    {
        return None;
    }
    let meta = file.metadata().ok()?;
    pinned.push(file);
    Some(meta)
}

// Exercise the policy without a desktop or an Explorer process.
#[cfg(not(windows))]
fn inspect(path: &Path, _: &mut Vec<fs::File>) -> Option<fs::Metadata> {
    let meta = fs::symlink_metadata(path).ok()?;
    #[cfg(unix)]
    if meta.is_file() && std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
        return None;
    }
    Some(meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::PathBuf, sync::Arc, time::SystemTime};

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            use std::sync::atomic::{AtomicUsize, Ordering};
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let seq = NEXT.fetch_add(1, Ordering::Relaxed);
            let id = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir()
                .join(format!("pi-md-reveal-{}-{id}-{seq}", std::process::id()));
            fs::create_dir(&dir).unwrap();
            Self(clean_path(fs::canonicalize(dir).unwrap()))
        }

        fn desktop(&self, open: bool) -> Arc<ServerState> {
            ServerState::new(self.0.clone(), Host::Desktop(|_| None), open)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn deny(state: &ServerState, root: &Path, path: &str) {
        assert!(!state.with_reveal_target(&to_posix(root), path, |p| panic!("selected {p:?}")));
    }

    #[test]
    fn rejects_windows_junction_reparse_and_hard_link_attributes() {
        assert!(plain_windows_entry(0x10, 2));
        assert!(plain_windows_entry(0x20, 1));
        assert!(!plain_windows_entry(0x410, 1));
        assert!(!plain_windows_entry(0x420, 1));
        assert!(!plain_windows_entry(0x20, 2));
    }

    #[test]
    fn selects_exact_tree_entry_and_propagates_failure() {
        let dir = Temp::new();
        let folder = dir.0.join("笔记, 1");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("a & b, 2.md");
        fs::write(&file, "").unwrap();
        let state = dir.desktop(true);
        let root = to_posix(&dir.0);
        assert!(state.with_reveal_target(&root, "笔记, 1", |p| p == folder));
        let mut selected = false;
        assert!(
            !state.with_reveal_target(&root, "笔记, 1/a & b, 2.md", |p| {
                assert!(state.mutation.try_lock().is_err());
                assert_eq!(p, file);
                selected = true;
                false
            })
        );
        assert!(selected);
    }

    #[test]
    fn requires_current_explicit_desktop_library() {
        let dir = Temp::new();
        let other = Temp::new();
        for d in [&dir, &other] {
            fs::write(d.0.join("a.md"), "").unwrap();
        }
        let browser = Host::Browser {
            dist: dir.0.clone(),
            control_token: None,
        };
        deny(
            &ServerState::new(dir.0.clone(), browser, true),
            &dir.0,
            "a.md",
        );
        let state = dir.desktop(false);
        deny(&state, &dir.0, "a.md");
        state.set_root(&dir.0).unwrap();
        assert!(state.with_reveal_target(&to_posix(&dir.0), "a.md", |_| true));
        state.allow_dir(&other.0);
        deny(&state, &other.0, "a.md");
        deny(&state, &dir.0, &to_posix(&other.0.join("a.md")));
        state.set_root(&other.0).unwrap();
        deny(&state, &dir.0, "a.md");
        deny(&state, &other.0, &to_posix(&dir.0.join("a.md")));
    }

    #[test]
    fn rejects_aliases_missing_hidden_and_ignored_entries() {
        for name in ["NUL .md", "CoM¹", "LPT³.txt", "conout$", "CONIN$.log"] {
            assert!(!valid_component(name));
        }
        let dir = Temp::new();
        let file = dir.0.join("a.md");
        fs::write(&file, "").unwrap();
        fs::write(dir.0.join(".hidden"), "").unwrap();
        fs::write(dir.0.join("link.LNK"), "").unwrap();
        fs::create_dir(dir.0.join("node_modules")).unwrap();
        fs::write(dir.0.join("node_modules/a.md"), "").unwrap();
        let state = dir.desktop(true);
        for rel in [
            "",
            ".",
            "..",
            "./a.md",
            "../a.md",
            "a.md/",
            "node_modules/../a.md",
            "missing",
            ".hidden",
            "link.LNK",
            "node_modules",
            "node_modules/a.md",
            "C:/a.md",
            "C:a.md",
            "a.md:stream",
            "//host/share",
            r"\a.md",
            &to_posix(&file),
        ] {
            deny(&state, &dir.0, rel);
        }
        fs::hard_link(&file, dir.0.join("another.md")).unwrap();
        deny(&state, &dir.0, "another.md");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_links_even_to_other_library_entries() {
        use std::os::unix::fs::symlink;
        let dir = Temp::new();
        let other = Temp::new();
        fs::create_dir(dir.0.join("nested")).unwrap();
        fs::write(dir.0.join("nested/a.md"), "").unwrap();
        fs::write(other.0.join("a.md"), "").unwrap();
        symlink("nested/a.md", dir.0.join("file")).unwrap();
        symlink("nested", dir.0.join("folder")).unwrap();
        symlink(&other.0, dir.0.join("outside")).unwrap();
        let state = dir.desktop(true);
        state.allow_dir(&other.0);
        for rel in ["file", "folder", "folder/a.md", "outside/a.md"] {
            deny(&state, &dir.0, rel);
        }
    }
}
