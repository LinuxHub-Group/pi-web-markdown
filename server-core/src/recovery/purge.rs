//! Explicit, current-library trash deletion only. The caller serializes mutations.

use super::{
    cross_volume::{member_id, rename_new, Id},
    denied, directory, inspect, record, store, sync_dir, Kind, MAX_RECORDS, TRASH_BYTES,
};
use std::{
    collections::HashSet,
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(PartialEq)]
struct Member {
    identity: Id,
    // Directory timestamps change while removing children.
    file: Option<(u64, SystemTime)>,
}

fn member(path: &Path) -> io::Result<Member> {
    directory(path.parent().ok_or_else(denied)?, false)?;
    let m = inspect(path)?;
    Ok(Member {
        identity: member_id(path, &m)?,
        file: if m.is_file() {
            Some((m.len(), m.modified()?))
        } else {
            None
        },
    })
}

// Visit only the two known record members, parents before children. Reject
// unrelated siblings in the wrapper rather than moving or deleting them.
fn visit(db: &Path, id: &str, mut add: impl FnMut(PathBuf, Member)) -> io::Result<Member> {
    let dir = db.join(id);
    let wrapper = member(&dir)?;
    let entry = record(db, id)?;
    if entry.kind != Kind::Trash || entry.size > TRASH_BYTES {
        return Err(denied());
    }
    for item in fs::read_dir(&dir)? {
        let name = item?.file_name();
        if name != "entry.json" && name != "data" {
            return Err(denied());
        }
    }
    let info = member(&dir.join("entry.json"))?;
    if wrapper.file.is_some() || info.file.is_none() {
        return Err(denied());
    }
    add("entry.json".into(), info);
    let mut remaining = entry.size;
    let mut todo = vec![(PathBuf::from("data"), 0)];
    while let Some((name, depth)) = todo.pop() {
        let path = dir.join(&name);
        let item = member(&path)?;
        if depth == 0 && item.file.is_none() != entry.is_dir {
            return Err(denied());
        }
        if item.identity.0 != wrapper.identity.0 {
            return Err(denied()); // nested volume
        }
        if let Some((size, _)) = item.file {
            remaining = remaining.checked_sub(size).ok_or_else(denied)?;
        } else {
            for child in fs::read_dir(path)? {
                if depth >= 128 {
                    return Err(denied());
                }
                todo.push((name.join(child?.file_name()), depth + 1));
            }
        }
        add(name, item);
    }
    if remaining != 0 {
        return Err(denied());
    }
    Ok(wrapper)
}

pub(crate) fn purge(root: &Path, ids: &[String]) -> io::Result<()> {
    if ids.is_empty() || ids.len() > MAX_RECORDS {
        return Err(ErrorKind::InvalidInput.into());
    }
    let mut seen = HashSet::new();
    for id in ids {
        // Only accept canonical trash IDs, including on case-insensitive volumes.
        if id.len() != 65
            || !id.starts_with('t')
            || !id
                .bytes()
                .skip(1)
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(denied());
        }
        if !seen.insert(id) {
            return Err(ErrorKind::InvalidInput.into());
        }
    }

    let db = store(root)?;
    #[cfg(target_os = "linux")]
    super::cross_volume::no_mounts(&db)?;
    // Preflight the entire selection, but hold only one deletion manifest at a time.
    for id in ids {
        visit(&db, id, |_, _| {})?;
        match fs::symlink_metadata(db.join(format!(".purging-{id}"))) {
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e),
            Ok(_) => return Err(denied()),
        }
    }
    for id in ids {
        let mut members = Vec::new();
        let wrapper = visit(&db, id, |name, item| members.push((name, item)))?;
        let pending = db.join(format!(".purging-{id}"));
        // Stop advertising the record as restorable *before* unlinking anything.
        // A crash or partial deletion leaves an identifiable, isolated remainder.
        directory(&db, false)?;
        rename_new(&db.join(id), &pending)?;
        sync_dir(&db)?;
        if member(&pending)? != wrapper {
            return Err(denied());
        }
        // Never rediscover files for deletion. New children make remove_dir fail;
        // leave entry.json until all of the confirmed payload has been removed.
        for (name, expected) in members.into_iter().rev() {
            let path = pending.join(name);
            if member(&path)? != expected {
                return Err(denied());
            }
            if expected.file.is_some() {
                fs::remove_file(path)?;
            } else {
                fs::remove_dir(path)?;
            }
        }
        if member(&pending)? != wrapper {
            return Err(denied());
        }
        fs::remove_dir(pending)?;
        sync_dir(&db)?;
    }
    Ok(())
}
