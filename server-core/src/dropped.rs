//! Native drag/drop bridge. Only the shell can pass OS-selected paths here.
//! There is deliberately no HTTP endpoint accepting a source path.
use super::attachments::{matches_type, MAX_ASSETS, MAX_BYTES};
use super::{content_type_for, ext_of_path};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{fs, io::Read, path::PathBuf};

pub fn supported(paths: &[PathBuf]) -> bool {
    !paths.is_empty()
        && paths.iter().all(|path| {
            matches!(
                ext_of_path(path).as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "pdf"
            ) && !path.is_dir()
        })
}

pub fn read(paths: &[PathBuf]) -> Option<Vec<Value>> {
    if paths.len() > MAX_ASSETS || !supported(paths) {
        return None;
    }
    let mut remaining = MAX_BYTES;
    let mut files = Vec::new();
    for path in paths {
        let meta = fs::symlink_metadata(path).ok()?;
        if !meta.is_file() || meta.len() > remaining as u64 {
            return None;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
        let name = path.file_name()?.to_str()?;
        let mut bytes = Vec::new();
        fs::File::open(path)
            .ok()?
            .take(remaining as u64 + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        remaining = remaining.checked_sub(bytes.len())?;
        if !matches_type(name, &bytes) {
            return None;
        }
        files.push(
            json!({ "name": name, "type": content_type_for(path), "data": STANDARD.encode(bytes) }),
        );
    }
    Some(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_drop_is_bounded_and_exposes_no_source_path() {
        let dir = std::env::temp_dir().join(format!(
            "pi-md-drop-{}-{:?}",
            std::process::id(),
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("芯片手册.PDF");
        let paths = std::slice::from_ref(&path);
        fs::write(&path, b"%PDF-1.7").unwrap();
        assert_eq!(
            read(paths).unwrap()[0],
            json!({"name": "芯片手册.PDF", "type": "application/pdf", "data": "JVBERi0xLjc="})
        );
        assert!(read(&vec![path.clone(); MAX_ASSETS + 1]).is_none());
        fs::write(&path, b"Not a PDF").unwrap();
        assert!(read(paths).is_none());
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
