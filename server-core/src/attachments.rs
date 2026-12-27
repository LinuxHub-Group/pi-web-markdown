//! Attachment writes run under the same mutation lock as the note save.

use super::{
    clean_path, ext_of_path, is_markdown_ext, is_valid_entry_name, MAX_TEXT_BYTES, MAX_TREE_ENTRIES,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use percent_encoding::percent_decode_str;
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Error, ErrorKind, Read, Seek, Write},
    path::Path,
};

pub(super) const MAX_BYTES: usize = 16 * 1024 * 1024;
pub(super) const MAX_ASSETS: usize = 32;

struct Asset<'a> {
    name: &'a str,
    bytes: Vec<u8>,
    // Keep the actual newly-created file open through commit/rollback. Never
    // add a pre-existing file, even if it contains identical bytes.
    created: Option<File>,
}

fn invalid() -> Error {
    Error::new(ErrorKind::InvalidInput, "Invalid attachment")
}

fn denied() -> Error {
    Error::new(ErrorKind::PermissionDenied, "Unsafe attachment path")
}

pub(super) fn matches_type(name: &str, bytes: &[u8]) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    match ext.to_ascii_lowercase().as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "pdf" => bytes.starts_with(b"%PDF-"),
        _ => false,
    }
}

// Match the relative destination, not a remote URL or a longer filename.
fn referenced(content: &str, name: &str) -> bool {
    let link = format!("assets/{name}");
    content.match_indices(&link).any(|(i, _)| {
        let before = &content[..i];
        let before = before.strip_suffix("./").unwrap_or(before);
        let after = &content[i + link.len()..];
        (before.is_empty() || before.ends_with(['(', '<', ' ', '\t', '\n', '"', '\'']))
            && (after.is_empty()
                || after.starts_with([')', '>', ' ', '\t', '\r', '\n', '"', '\'', '#', '?']))
    })
}

fn decode<'a>(items: &'a [Value], content: &str) -> io::Result<Vec<Asset<'a>>> {
    if items.len() > MAX_ASSETS {
        return Err(invalid());
    }
    let mut names = HashSet::new();
    let mut remaining = MAX_BYTES;
    let mut assets = Vec::with_capacity(items.len());
    for item in items {
        let name = item["name"].as_str().ok_or_else(invalid)?;
        let data = item["data"].as_str().ok_or_else(invalid)?;
        if !is_valid_entry_name(name)
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
            || !names.insert(name.to_ascii_lowercase())
            || !referenced(content, name)
            || data.len() > remaining.div_ceil(3) * 4
        {
            return Err(invalid());
        }
        let bytes = STANDARD.decode(data).map_err(|_| invalid())?;
        remaining = remaining.checked_sub(bytes.len()).ok_or_else(invalid)?;
        if !matches_type(name, &bytes) {
            return Err(invalid());
        }
        assets.push(Asset {
            name,
            bytes,
            created: None,
        });
    }
    Ok(assets)
}

// Paths are built from the authorized real parent and single validated names.
// Recheck parents too: they may have been replaced since authorization.
fn inspect(path: &Path) -> io::Result<Metadata> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            // Includes directory junctions.
            return Err(denied());
        }
    }
    if (!meta.is_file() && !meta.is_dir()) || clean_path(fs::canonicalize(path)?) != path {
        return Err(denied());
    }
    Ok(meta)
}

// On Windows the open handle denies rename/deletion. On Unix, compare with
// the held descriptor before writing bytes and again just before unlinking.
fn check_created(path: &Path, _file: &File) -> io::Result<()> {
    let current = inspect(path)?;
    if !current.is_file() {
        return Err(denied());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let original = _file.metadata()?;
        if current.nlink() != 1
            || (original.dev(), original.ino()) != (current.dev(), current.ino())
        {
            return Err(denied());
        }
    }
    Ok(())
}

fn verify(path: &Path, expected: &[u8]) -> io::Result<()> {
    let meta = inspect(path)?;
    if meta.is_file() && meta.len() == expected.len() as u64 {
        let mut bytes = Vec::with_capacity(expected.len());
        File::open(path)?
            .take(meta.len() + 1)
            .read_to_end(&mut bytes)?;
        if bytes == expected {
            return Ok(());
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

fn publish(dir: &Path, assets: &mut [Asset]) -> io::Result<()> {
    // Reject known collisions and links before publishing any sibling, even
    // when a subsequent reference scan would be unable to prove safe cleanup.
    if !inspect(dir)?.is_dir() {
        return Err(denied());
    }
    let mut pending = Vec::new();
    for asset in assets.iter_mut() {
        let path = dir.join(asset.name);
        match fs::symlink_metadata(&path) {
            Ok(_) => verify(&path, &asset.bytes)?,
            Err(e) if e.kind() == ErrorKind::NotFound => pending.push(asset),
            Err(e) => return Err(e),
        }
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ: prevent replacement while open.
    }
    for asset in pending {
        if !inspect(dir)?.is_dir() {
            return Err(denied());
        }
        let path = dir.join(asset.name);
        match options.open(&path) {
            Ok(file) => {
                let file = asset.created.insert(file);
                check_created(&path, file)?;
                file.write_all(&asset.bytes)?;
                file.sync_all()?;
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => (), // verify identical retry below
            Err(e) => return Err(e),
        }
    }
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    for asset in assets {
        verify(&dir.join(asset.name), &asset.bytes)?;
    }
    Ok(())
}

// Only on failure: conservatively rule out references in *other* notes too.
// A link, unreadable entry or incomplete/budget-limited scan means keep files.
fn unreferenced(root: &Path, assets: &[Asset]) -> io::Result<HashSet<String>> {
    let mut names: HashSet<_> = assets
        .iter()
        .filter(|a| a.created.is_some())
        .map(|a| a.name.to_ascii_lowercase())
        .collect();
    let mut dirs = vec![root.to_owned()];
    let mut entries = MAX_TREE_ENTRIES;
    let mut budget = 64 * 1024 * 1024usize;
    while let Some(dir) = dirs.pop() {
        if names.is_empty() {
            break;
        }
        inspect(&dir)?;
        for entry in fs::read_dir(dir)? {
            entries = entries.checked_sub(1).ok_or_else(denied)?;
            let entry = entry?;
            let path = entry.path();
            if entry.file_type()?.is_file() && !is_markdown_ext(&ext_of_path(&path)) {
                continue;
            }
            if inspect(&path)?.is_dir() {
                dirs.push(path);
                continue;
            }
            let mut text = String::new();
            let limit = budget.min(MAX_TEXT_BYTES);
            File::open(path)?
                .take(limit as u64 + 1)
                .read_to_string(&mut text)?;
            if text.len() > limit {
                return Err(denied());
            }
            budget -= text.len();
            let text = percent_decode_str(&text.replace('\\', ""))
                .decode_utf8_lossy()
                .to_ascii_lowercase();
            names.retain(|name| !text.contains(name));
        }
    }
    Ok(names)
}

fn rollback(root: &Path, dir: &Path, assets: Vec<Asset>) -> io::Result<()> {
    let names = unreferenced(root, &assets)?;
    for asset in assets {
        let Some(mut file) = asset.created else {
            continue;
        };
        if !names.contains(&asset.name.to_ascii_lowercase()) {
            continue;
        }
        let path = dir.join(asset.name);
        // A failed write can leave just a prefix. Never remove a file that was
        // edited, replaced or redirected while the note was being saved.
        let written = file.stream_position()? as usize;
        verify(&path, asset.bytes.get(..written).ok_or_else(denied)?)?;
        check_created(&path, &file)?;
        #[cfg(windows)]
        drop(file);
        fs::remove_file(path)?;
    }
    Ok(())
}

pub(super) fn with_assets<T>(
    root: &Path,
    target: &Path,
    payload: &Value,
    save: impl FnOnce() -> io::Result<T>,
) -> io::Result<T> {
    let Some(items) = payload.get("assets") else {
        return save();
    };
    let items = items.as_array().ok_or_else(invalid)?;
    if items.is_empty() {
        return save();
    }
    let parent = target.parent().ok_or_else(denied)?;
    if payload["root"].as_str().map(Path::new) != Some(root) || !parent.starts_with(root) {
        return Err(denied());
    }
    if !is_markdown_ext(&ext_of_path(target)) {
        return Err(invalid());
    }
    let mut assets = decode(items, payload["content"].as_str().ok_or_else(invalid)?)?;
    if !inspect(parent)?.is_dir() {
        return Err(denied());
    }
    let dir = parent.join("assets");
    match fs::create_dir(&dir) {
        Ok(()) => {
            #[cfg(unix)]
            File::open(parent)?.sync_all()?;
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e),
    }
    let result = publish(&dir, &mut assets).and_then(|_| save());
    if result.is_err() {
        let _ = rollback(root, &dir, assets);
    }
    result
}
