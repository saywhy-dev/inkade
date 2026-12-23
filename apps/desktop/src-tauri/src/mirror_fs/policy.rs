//! Path normalization, error mapping, symlink checks, and session-scoped root authorization.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use super::{MirrorFsState, PathKind, MAX_AUTHORIZED_ROOTS, MAX_PICKER_HANDLES};

pub(crate) fn errno_code(error: &io::Error) -> String {
    match error.raw_os_error() {
        Some(2) => "ENOENT".to_string(),
        Some(13) => "EACCES".to_string(),
        Some(17) => "EEXIST".to_string(),
        Some(20) => "ENOTDIR".to_string(),
        Some(28) => "ENOSPC".to_string(),
        _ => match error.kind() {
            io::ErrorKind::NotFound => "ENOENT".to_string(),
            io::ErrorKind::PermissionDenied => "EACCES".to_string(),
            io::ErrorKind::AlreadyExists => "EEXIST".to_string(),
            _ => "EIO".to_string(),
        },
    }
}

pub(crate) fn fs_error(error: &io::Error) -> String {
    format!("{}: {}", errno_code(error), error)
}

pub(crate) fn is_eloop(error: &io::Error) -> bool {
    #[cfg(unix)]
    {
        return error.raw_os_error() == Some(libc::ELOOP);
    }
    #[cfg(not(unix))]
    {
        let _ = error;
        false
    }
}

pub(crate) fn normalize_lexical(path: &Path) -> Result<PathBuf, String> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(Component::RootDir.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return Err("EACCES: mirror path escapes the filesystem root".to_string());
                }
            }
            Component::Normal(segment) => normalized.push(segment),
        }
    }
    Ok(normalized)
}

pub(crate) fn resolve_user_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("EINVAL: empty mirror path".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("EINVAL: mirror path must not contain control characters".to_string());
    }
    #[cfg(unix)]
    if trimmed.contains('\\') {
        return Err("EINVAL: mirror path must not contain backslashes".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err("EINVAL: mirror path must be absolute".to_string());
    }
    if candidate
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("EACCES: mirror path must not contain parent directory traversal".to_string());
    }
    normalize_lexical(&candidate)
}

#[cfg(test)]
pub(crate) fn is_within_any_root(path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

pub(crate) fn validate_non_symlink_directory(path: &Path, label: &str) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|error| fs_error(&error))?;
    if meta.file_type().is_symlink() {
        return Err(format!(
            "EACCES: {label} must not be a symlink: {}",
            path.display()
        ));
    }
    if !meta.is_dir() {
        return Err(format!(
            "ENOTDIR: {label} must be a directory: {}",
            path.display()
        ));
    }
    Ok(())
}

pub(crate) fn verify_canonical_root(root: &Path) -> Result<(), String> {
    validate_non_symlink_directory(root, "authorized mirror root")?;
    let current = fs::canonicalize(root).map_err(|error| fs_error(&error))?;
    if current != root {
        return Err(format!(
            "EACCES: authorized mirror root canonical path changed: {}",
            root.display()
        ));
    }
    Ok(())
}

pub(crate) fn check_regular_file_kind(
    is_symlink: bool,
    is_dir: bool,
    is_file: bool,
    path: &Path,
    label: &str,
) -> Result<(), String> {
    if is_symlink {
        return Err(format!(
            "EACCES: {label} must not be a symlink: {}",
            path.display()
        ));
    }
    if is_dir {
        return Err(format!("EISDIR: {label} is a directory: {}", path.display()));
    }
    if !is_file {
        return Err(format!(
            "EINVAL: {label} is not a regular file: {}",
            path.display()
        ));
    }
    Ok(())
}

pub(crate) fn check_regular_file_metadata(
    meta: &fs::Metadata,
    path: &Path,
    label: &str,
) -> Result<(), String> {
    check_regular_file_kind(
        meta.file_type().is_symlink(),
        meta.is_dir(),
        meta.is_file(),
        path,
        label,
    )
}

pub(crate) fn resolve_authorized_relative_path(
    state: &MirrorFsState,
    raw: &str,
    kind: PathKind,
) -> Result<(PathBuf, PathBuf, Vec<OsString>), String> {
    let trimmed = raw.trim();
    if matches!(kind, PathKind::File) && (trimmed.ends_with('/') || trimmed.ends_with('\\')) {
        return Err("EISDIR: mirror file path must not end with a path separator".to_string());
    }
    let path = resolve_user_path(raw)?;
    let root = {
        let roots = state
            .roots
            .lock()
            .map_err(|_| "EIO: mirror root state is unavailable".to_string())?;
        roots
            .iter()
            .find(|root| path.starts_with(root))
            .cloned()
            .ok_or_else(|| format!("EACCES: mirror path is outside every authorized root: {raw}"))?
    };

    verify_canonical_root(&root)?;

    let relative = path
        .strip_prefix(&root)
        .map_err(|_| format!("EACCES: mirror path is outside every authorized root: {raw}"))?;
    let mut normal_components = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(segment) => normal_components.push(segment.to_os_string()),
            _ => {
                return Err(format!(
                    "EACCES: mirror path contains unsupported segment: {raw}"
                ));
            }
        }
    }

    if matches!(kind, PathKind::File) && normal_components.is_empty() {
        return Err(
            "EISDIR: mirror file path must not target the authorized root directory".to_string(),
        );
    }

    Ok((root, path, normal_components))
}

/// Registers a directory explicitly returned by the OS folder picker and issues an unforgeable
/// session-scoped handle that `mirror_authorize_root` accepts.
pub fn issue_picker_handle(state: &MirrorFsState, raw_path: &str) -> Result<(String, String), String> {
    let path = resolve_user_path(raw_path)?;
    validate_non_symlink_directory(&path, "picked mirror directory")?;
    let canonical = fs::canonicalize(&path).map_err(|error| fs_error(&error))?;
    validate_non_symlink_directory(&canonical, "picked mirror directory")?;

    let mut handles = state
        .picker_handles
        .lock()
        .map_err(|_| "EIO: mirror picker handle state is unavailable".to_string())?;
    if let Some(idx) = handles
        .iter()
        .position(|(_, existing_path)| existing_path == &canonical)
    {
        let entry = handles.remove(idx);
        let existing_handle = entry.0.clone();
        handles.push(entry);
        return Ok((canonical.to_string_lossy().to_string(), existing_handle));
    }
    let handle = format!("mph_{}", crate::sidecar::generate_sidecar_secret()?);
    handles.push((handle.clone(), canonical.clone()));
    while handles.len() > MAX_PICKER_HANDLES {
        handles.remove(0);
    }
    Ok((canonical.to_string_lossy().to_string(), handle))
}

pub(crate) fn authorize_root_with_handle(
    state: &MirrorFsState,
    raw_handle: &str,
) -> Result<String, String> {
    let handle = raw_handle.trim();
    if handle.is_empty() || handle.chars().any(char::is_control) {
        return Err(
            "EACCES: mirror root requires a valid handle from the native directory picker"
                .to_string(),
        );
    }
    let canonical = {
        let mut handles = state
            .picker_handles
            .lock()
            .map_err(|_| "EIO: mirror picker handle state is unavailable".to_string())?;
        let idx = handles
            .iter()
            .position(|(existing, _)| existing == handle)
            .ok_or_else(|| {
                "EACCES: mirror root requires a valid handle from the native directory picker"
                    .to_string()
            })?;
        // Refresh recency so an actively scheduled mirror handle is not evicted by idle picks.
        let entry = handles.remove(idx);
        let path = entry.1.clone();
        handles.push(entry);
        path
    };

    verify_canonical_root(&canonical)?;

    let mut roots = state
        .roots
        .lock()
        .map_err(|_| "EIO: mirror root state is unavailable".to_string())?;
    if let Some(idx) = roots.iter().position(|existing| existing == &canonical) {
        roots.remove(idx);
    }
    roots.push(canonical.clone());
    while roots.len() > MAX_AUTHORIZED_ROOTS {
        roots.remove(0);
    }
    Ok(canonical.to_string_lossy().to_string())
}

/// Revokes all authorized mirror roots and native picker handles for the current session.
pub fn clear_authorized_state(state: &MirrorFsState) -> Result<(), String> {
    let mut roots = state
        .roots
        .lock()
        .map_err(|_| "EIO: mirror root state is unavailable".to_string())?;
    let mut handles = state
        .picker_handles
        .lock()
        .map_err(|_| "EIO: mirror picker handle state is unavailable".to_string())?;
    roots.clear();
    handles.clear();
    Ok(())
}
