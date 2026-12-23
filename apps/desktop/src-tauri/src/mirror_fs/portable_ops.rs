//! Portable (non-Unix) mirror filesystem operations and shared regular-file open helpers.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;

use super::policy::check_regular_file_metadata;

#[cfg(not(unix))]
use std::io::{Read, Write};
#[cfg(not(unix))]
use std::path::{Component, PathBuf};
#[cfg(not(unix))]
use super::policy::{
    fs_error, is_eloop, resolve_authorized_relative_path, validate_non_symlink_directory,
    verify_canonical_root,
};
#[cfg(not(unix))]
use super::{MirrorFsState, PathKind};

fn open_regular_file_with_mode(path: &Path, write: bool) -> Result<fs::File, io::Error> {
    let mut options = OpenOptions::new();
    if write {
        options.write(true).create(true).truncate(false);
    } else {
        options.read(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    check_regular_file_metadata(&meta, path, "mirror file target")
        .map_err(|msg| io::Error::new(io::ErrorKind::InvalidInput, msg))?;
    Ok(file)
}

pub(crate) fn open_regular_file_read(path: &Path) -> Result<fs::File, io::Error> {
    open_regular_file_with_mode(path, false)
}

pub(crate) fn open_regular_file_write(path: &Path) -> Result<fs::File, io::Error> {
    open_regular_file_with_mode(path, true)
}

#[cfg(not(unix))]
fn ensure_authorized_with_kind(
    state: &MirrorFsState,
    raw: &str,
    kind: PathKind,
) -> Result<(PathBuf, PathBuf), String> {
    let (root, path, normal_components) = resolve_authorized_relative_path(state, raw, kind)?;
    let mut cursor = root.clone();
    let last_index = normal_components.len().saturating_sub(1);
    for (idx, segment) in normal_components.iter().enumerate() {
        cursor.push(segment);
        let is_leaf = idx == last_index;
        match fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!(
                        "EACCES: mirror path traverses or targets a symlink: {}",
                        cursor.display()
                    ));
                }
                let must_be_dir = matches!(kind, PathKind::Directory) || !is_leaf;
                if must_be_dir && !meta.is_dir() {
                    return Err(format!(
                        "ENOTDIR: mirror path component is not a directory: {}",
                        cursor.display()
                    ));
                }
                if matches!(kind, PathKind::File) && is_leaf {
                    check_regular_file_metadata(&meta, &cursor, "mirror file path")?;
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(error) => return Err(fs_error(&error)),
        }
    }
    Ok((root, path))
}

#[cfg(not(unix))]
fn ensure_directory_chain(root: &Path, dir: &Path) -> Result<(), String> {
    verify_canonical_root(root)?;
    let relative = dir
        .strip_prefix(root)
        .map_err(|_| format!("EACCES: mirror directory escapes root: {}", dir.display()))?;
    let mut cursor = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(segment) = component else {
            return Err(format!(
                "EACCES: mirror directory contains unsupported segment: {}",
                dir.display()
            ));
        };
        cursor.push(segment);
        match fs::symlink_metadata(&cursor) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!(
                        "EACCES: mirror directory traverses a symlink: {}",
                        cursor.display()
                    ));
                }
                if !meta.is_dir() {
                    return Err(format!(
                        "ENOTDIR: mirror directory component is not a directory: {}",
                        cursor.display()
                    ));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if let Err(create_error) = fs::create_dir(&cursor) {
                    if create_error.kind() != io::ErrorKind::AlreadyExists {
                        return Err(fs_error(&create_error));
                    }
                }
                validate_non_symlink_directory(&cursor, "mirror directory")?;
            }
            Err(error) => return Err(fs_error(&error)),
        }
    }
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn mirror_mkdir_inner(state: &MirrorFsState, path: &str) -> Result<(), String> {
    let (root, resolved) = ensure_authorized_with_kind(state, path, PathKind::Directory)?;
    ensure_directory_chain(&root, &resolved)
}

#[cfg(not(unix))]
pub(crate) fn mirror_read_file_inner(
    state: &MirrorFsState,
    path: &str,
) -> Result<Option<String>, String> {
    let (_root, resolved) = ensure_authorized_with_kind(state, path, PathKind::File)?;
    let mut file = match open_regular_file_read(&resolved) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) if is_eloop(&error) => {
            return Err(format!(
                "EACCES: mirror read target must not be a symlink: {}",
                resolved.display()
            ));
        }
        Err(error) => return Err(fs_error(&error)),
    };
    let mut content = String::new();
    file.read_to_string(&mut content)
        .map_err(|error| fs_error(&error))?;
    Ok(Some(content))
}

#[cfg(not(unix))]
pub(crate) fn mirror_write_file_inner(
    state: &MirrorFsState,
    path: &str,
    content: &str,
) -> Result<(), String> {
    let (root, resolved) = ensure_authorized_with_kind(state, path, PathKind::File)?;
    if let Some(parent) = resolved.parent() {
        ensure_directory_chain(&root, parent)?;
    }
    let mut file = match open_regular_file_write(&resolved) {
        Ok(file) => file,
        Err(error) if is_eloop(&error) => {
            return Err(format!(
                "EACCES: mirror write target must not be a symlink: {}",
                resolved.display()
            ));
        }
        Err(error) => return Err(fs_error(&error)),
    };
    file.set_len(0).map_err(|error| fs_error(&error))?;
    file.write_all(content.as_bytes())
        .map_err(|error| fs_error(&error))
}

#[cfg(not(unix))]
pub(crate) fn mirror_unlink_inner(state: &MirrorFsState, path: &str) -> Result<(), String> {
    let (_root, resolved) = ensure_authorized_with_kind(state, path, PathKind::File)?;
    match fs::remove_file(resolved) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(fs_error(&error)),
    }
}

#[cfg(not(unix))]
pub(crate) fn mirror_rename_inner(
    state: &MirrorFsState,
    from: &str,
    to: &str,
) -> Result<(), String> {
    let (from_root, from_resolved) = ensure_authorized_with_kind(state, from, PathKind::File)?;
    let (to_root, to_resolved) = ensure_authorized_with_kind(state, to, PathKind::File)?;
    if from_root != to_root {
        return Err("EXDEV: mirror rename must stay within the same authorized root".to_string());
    }
    if let Some(parent) = to_resolved.parent() {
        ensure_directory_chain(&to_root, parent)?;
    }
    fs::rename(&from_resolved, &to_resolved).map_err(|error| fs_error(&error))
}
