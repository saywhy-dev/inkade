//! Authorized, confined filesystem access for the real desktop Markdown mirror.
//!
//! The renderer can only reach an absolute path that is contained in a root it explicitly
//! authorized for this session. Files are never written or deleted by the Web/browser mirror
//! path; this module is the only host-side directory writer.

use std::ffi::OsStr;
use std::fs;
#[cfg(any(test, not(unix)))]
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

const MAX_PICKER_HANDLES: usize = 32;
const MAX_AUTHORIZED_ROOTS: usize = 16;

#[derive(Default)]
pub struct MirrorFsState {
    roots: Mutex<Vec<PathBuf>>,
    picker_handles: Mutex<Vec<(String, PathBuf)>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PathKind {
    File,
    Directory,
}

fn errno_code(error: &io::Error) -> String {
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

fn fs_error(error: &io::Error) -> String {
    format!("{}: {}", errno_code(error), error)
}

fn normalize_lexical(path: &Path) -> Result<PathBuf, String> {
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

fn resolve_user_path(raw: &str) -> Result<PathBuf, String> {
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
fn is_within_any_root(path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

fn validate_non_symlink_directory(path: &Path, label: &str) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|error| fs_error(&error))?;
    if meta.file_type().is_symlink() {
        return Err(format!("EACCES: {label} must not be a symlink: {}", path.display()));
    }
    if !meta.is_dir() {
        return Err(format!(
            "ENOTDIR: {label} must be a directory: {}",
            path.display()
        ));
    }
    Ok(())
}

fn verify_canonical_root(root: &Path) -> Result<(), String> {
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

fn check_regular_file_kind(is_symlink: bool, is_dir: bool, is_file: bool, path: &Path, label: &str) -> Result<(), String> {
    if is_symlink {
        return Err(format!("EACCES: {label} must not be a symlink: {}", path.display()));
    }
    if is_dir {
        return Err(format!("EISDIR: {label} is a directory: {}", path.display()));
    }
    if !is_file {
        return Err(format!("EINVAL: {label} is not a regular file: {}", path.display()));
    }
    Ok(())
}

fn check_regular_file_metadata(meta: &fs::Metadata, path: &Path, label: &str) -> Result<(), String> {
    check_regular_file_kind(meta.file_type().is_symlink(), meta.is_dir(), meta.is_file(), path, label)
}

fn resolve_authorized_relative_path(
    state: &MirrorFsState,
    raw: &str,
    kind: PathKind,
) -> Result<(PathBuf, PathBuf, Vec<std::ffi::OsString>), String> {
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
        return Err("EISDIR: mirror file path must not target the authorized root directory".to_string());
    }

    Ok((root, path, normal_components))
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

fn authorize_root_with_handle(state: &MirrorFsState, raw_handle: &str) -> Result<String, String> {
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

fn is_eloop(error: &io::Error) -> bool {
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

#[cfg(unix)]
fn os_str_to_cstring(segment: &OsStr) -> Result<std::ffi::CString, String> {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(segment.as_bytes())
        .map_err(|_| "EINVAL: mirror path contains NUL byte".to_string())
}

#[cfg(unix)]
fn is_symlink_at(parent_dir: &fs::File, c_name: &std::ffi::CStr) -> bool {
    use std::os::unix::io::AsRawFd;
    let mut stat_buf: libc::stat = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::fstatat(
            parent_dir.as_raw_fd(),
            c_name.as_ptr(),
            &mut stat_buf,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    rc == 0 && (stat_buf.st_mode & libc::S_IFMT) == libc::S_IFLNK
}

#[cfg(unix)]
fn map_dir_open_error(
    error: io::Error,
    path: &Path,
    label: &str,
    known_symlink: bool,
) -> String {
    if is_eloop(&error) || known_symlink {
        return format!("EACCES: {label} must not be a symlink: {}", path.display());
    }
    if error.raw_os_error() == Some(libc::ENOTDIR) {
        return format!("ENOTDIR: {label} is not a directory: {}", path.display());
    }
    fs_error(&error)
}

#[cfg(unix)]
fn open_root_dirfd(root: &Path) -> Result<fs::File, String> {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::io::FromRawFd;

    let expected_meta = fs::symlink_metadata(root).map_err(|error| fs_error(&error))?;
    if expected_meta.file_type().is_symlink() {
        return Err(format!(
            "EACCES: authorized mirror root must not be a symlink: {}",
            root.display()
        ));
    }
    if !expected_meta.is_dir() {
        return Err(format!(
            "ENOTDIR: authorized mirror root must be a directory: {}",
            root.display()
        ));
    }
    let c_root = os_str_to_cstring(root.as_os_str())?;
    let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let fd = unsafe { libc::open(c_root.as_ptr(), flags) };
    if fd < 0 {
        return Err(map_dir_open_error(
            io::Error::last_os_error(),
            root,
            "authorized mirror root",
            false,
        ));
    }
    let file = unsafe { fs::File::from_raw_fd(fd) };
    let actual_meta = file.metadata().map_err(|error| fs_error(&error))?;
    if !actual_meta.is_dir()
        || actual_meta.dev() != expected_meta.dev()
        || actual_meta.ino() != expected_meta.ino()
    {
        return Err(format!(
            "EACCES: authorized mirror root changed during open: {}",
            root.display()
        ));
    }
    Ok(file)
}

#[cfg(unix)]
fn open_child_dirfd(
    parent_dir: &fs::File,
    segment: &OsStr,
    cursor: &Path,
    create_missing: bool,
) -> Result<Option<fs::File>, String> {
    use std::os::unix::io::{AsRawFd, FromRawFd};

    let c_seg = os_str_to_cstring(segment)?;
    let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let open_once = || unsafe { libc::openat(parent_dir.as_raw_fd(), c_seg.as_ptr(), flags) };

    let mut fd = open_once();
    if fd < 0 {
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ENOENT) {
            if !create_missing {
                return Ok(None);
            }
            let rc = unsafe { libc::mkdirat(parent_dir.as_raw_fd(), c_seg.as_ptr(), 0o755) };
            if rc < 0 {
                let mkdir_err = io::Error::last_os_error();
                if mkdir_err.raw_os_error() != Some(libc::EEXIST) {
                    return Err(fs_error(&mkdir_err));
                }
            }
            fd = open_once();
            if fd < 0 {
                let reopen_err = io::Error::last_os_error();
                let is_link = reopen_err.raw_os_error() == Some(libc::ENOTDIR)
                    && is_symlink_at(parent_dir, &c_seg);
                return Err(map_dir_open_error(
                    reopen_err,
                    cursor,
                    "mirror directory component",
                    is_link,
                ));
            }
        } else {
            let is_link =
                err.raw_os_error() == Some(libc::ENOTDIR) && is_symlink_at(parent_dir, &c_seg);
            return Err(map_dir_open_error(
                err,
                cursor,
                "mirror directory component",
                is_link,
            ));
        }
    }
    Ok(Some(unsafe { fs::File::from_raw_fd(fd) }))
}

#[cfg(unix)]
fn walk_dir_chain_fd(
    root: &Path,
    segments: &[std::ffi::OsString],
    create_missing: bool,
) -> Result<Option<fs::File>, String> {
    let mut current = open_root_dirfd(root)?;
    let mut cursor = root.to_path_buf();
    for segment in segments {
        cursor.push(segment);
        match open_child_dirfd(&current, segment, &cursor, create_missing)? {
            Some(next) => current = next,
            None => return Ok(None),
        }
    }
    Ok(Some(current))
}

#[cfg(unix)]
fn open_regular_file_at(
    parent_dir: &fs::File,
    leaf: &OsStr,
    path: &Path,
    write: bool,
) -> Result<fs::File, String> {
    use std::os::unix::io::{AsRawFd, FromRawFd};

    let c_leaf = os_str_to_cstring(leaf)?;
    // Truncate only after verifying `file.metadata()?.is_file()`.
    // `O_NONBLOCK` ensures a TOCTOU swap to a FIFO fails `is_file()` or returns `ENXIO` without blocking.
    let flags = if write {
        libc::O_WRONLY | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC
    } else {
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC
    };
    let mode: libc::c_uint = if write { 0o666 } else { 0 };
    let fd = unsafe { libc::openat(parent_dir.as_raw_fd(), c_leaf.as_ptr(), flags, mode) };
    if fd < 0 {
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::NotFound {
            return Err("ENOENT".to_string());
        }
        if is_eloop(&error) {
            return Err(format!(
                "EACCES: mirror file target must not be a symlink: {}",
                path.display()
            ));
        }
        if error.raw_os_error() == Some(libc::EISDIR) {
            return Err(format!(
                "EISDIR: mirror file target is a directory: {}",
                path.display()
            ));
        }
        return Err(fs_error(&error));
    }
    let file = unsafe { fs::File::from_raw_fd(fd) };
    let meta = file.metadata().map_err(|error| fs_error(&error))?;
    check_regular_file_metadata(&meta, path, "mirror file target")?;
    Ok(file)
}

#[cfg(unix)]
fn unlink_regular_file_at(parent_dir: &fs::File, leaf: &OsStr, path: &Path) -> Result<(), String> {
    use std::os::unix::io::AsRawFd;

    let c_leaf = os_str_to_cstring(leaf)?;
    let mut stat_buf: libc::stat = unsafe { std::mem::zeroed() };
    let stat_rc = unsafe {
        libc::fstatat(
            parent_dir.as_raw_fd(),
            c_leaf.as_ptr(),
            &mut stat_buf,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if stat_rc < 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOENT) {
            return Ok(());
        }
        return Err(fs_error(&error));
    }
    let file_type = stat_buf.st_mode & libc::S_IFMT;
    check_regular_file_kind(
        file_type == libc::S_IFLNK,
        file_type == libc::S_IFDIR,
        file_type == libc::S_IFREG,
        path,
        "mirror unlink target",
    )?;
    let unlink_rc = unsafe { libc::unlinkat(parent_dir.as_raw_fd(), c_leaf.as_ptr(), 0) };
    if unlink_rc < 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOENT) {
            return Ok(());
        }
        return Err(fs_error(&error));
    }
    Ok(())
}

#[cfg(any(test, not(unix)))]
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

#[cfg(any(test, not(unix)))]
fn open_regular_file_read(path: &Path) -> Result<fs::File, io::Error> {
    open_regular_file_with_mode(path, false)
}

#[cfg(any(test, not(unix)))]
fn open_regular_file_write(path: &Path) -> Result<fs::File, io::Error> {
    open_regular_file_with_mode(path, true)
}

fn mirror_mkdir_inner(state: &MirrorFsState, path: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        let (root, _resolved, segments) =
            resolve_authorized_relative_path(state, path, PathKind::Directory)?;
        let _ = walk_dir_chain_fd(&root, &segments, true)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let (root, resolved) = ensure_authorized_with_kind(state, path, PathKind::Directory)?;
        ensure_directory_chain(&root, &resolved)
    }
}

fn mirror_read_file_inner(state: &MirrorFsState, path: &str) -> Result<Option<String>, String> {
    #[cfg(unix)]
    {
        let (root, resolved, segments) =
            resolve_authorized_relative_path(state, path, PathKind::File)?;
        let (leaf, parent_segments) = segments
            .split_last()
            .ok_or_else(|| "EISDIR: mirror file path must not target root".to_string())?;
        let Some(parent_dir) = walk_dir_chain_fd(&root, parent_segments, false)? else {
            return Ok(None);
        };
        let mut file = match open_regular_file_at(&parent_dir, leaf, &resolved, false) {
            Ok(file) => file,
            Err(err) if err == "ENOENT" => return Ok(None),
            Err(err) => return Err(err),
        };
        let mut content = String::new();
        file.read_to_string(&mut content)
            .map_err(|error| fs_error(&error))?;
        Ok(Some(content))
    }
    #[cfg(not(unix))]
    {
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
}

fn mirror_write_file_inner(
    state: &MirrorFsState,
    path: &str,
    content: &str,
) -> Result<(), String> {
    #[cfg(unix)]
    {
        let (root, resolved, segments) =
            resolve_authorized_relative_path(state, path, PathKind::File)?;
        let (leaf, parent_segments) = segments
            .split_last()
            .ok_or_else(|| "EISDIR: mirror file path must not target root".to_string())?;
        let parent_dir = walk_dir_chain_fd(&root, parent_segments, true)?
            .ok_or_else(|| "EIO: failed opening mirror parent directory".to_string())?;
        let mut file = open_regular_file_at(&parent_dir, leaf, &resolved, true)?;
        file.set_len(0).map_err(|error| fs_error(&error))?;
        file.write_all(content.as_bytes())
            .map_err(|error| fs_error(&error))
    }
    #[cfg(not(unix))]
    {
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
}

fn mirror_unlink_inner(state: &MirrorFsState, path: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        let (root, resolved, segments) =
            resolve_authorized_relative_path(state, path, PathKind::File)?;
        let (leaf, parent_segments) = segments
            .split_last()
            .ok_or_else(|| "EISDIR: mirror file path must not target root".to_string())?;
        let Some(parent_dir) = walk_dir_chain_fd(&root, parent_segments, false)? else {
            return Ok(());
        };
        unlink_regular_file_at(&parent_dir, leaf, &resolved)
    }
    #[cfg(not(unix))]
    {
        let (_root, resolved) = ensure_authorized_with_kind(state, path, PathKind::File)?;
        match fs::remove_file(resolved) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(fs_error(&error)),
        }
    }
}

/// Pins a directory returned by the native folder picker as an authorized mirror root.
#[tauri::command]
pub fn mirror_authorize_root(
    state: tauri::State<'_, MirrorFsState>,
    handle: String,
) -> Result<String, String> {
    authorize_root_with_handle(state.inner(), &handle)
}

/// Clears all session-authorized mirror roots and picker handles (e.g. on logout/account switch).
#[tauri::command]
pub fn mirror_clear_authorized_state(state: tauri::State<'_, MirrorFsState>) -> Result<(), String> {
    clear_authorized_state(state.inner())
}

#[tauri::command]
pub fn mirror_mkdir(state: tauri::State<'_, MirrorFsState>, path: String) -> Result<(), String> {
    mirror_mkdir_inner(state.inner(), &path)
}

#[tauri::command]
pub fn mirror_read_file(
    state: tauri::State<'_, MirrorFsState>,
    path: String,
) -> Result<Option<String>, String> {
    mirror_read_file_inner(state.inner(), &path)
}

#[tauri::command]
pub fn mirror_write_file(
    state: tauri::State<'_, MirrorFsState>,
    path: String,
    content: String,
) -> Result<(), String> {
    mirror_write_file_inner(state.inner(), &path, &content)
}

#[cfg(unix)]
fn verify_regular_file_at(
    parent_dir: &fs::File,
    c_leaf: &std::ffi::CStr,
    path: &Path,
    label: &str,
    allow_missing: bool,
) -> Result<(), String> {
    use std::os::unix::io::AsRawFd;

    let mut stat_buf: libc::stat = unsafe { std::mem::zeroed() };
    let stat_rc = unsafe {
        libc::fstatat(
            parent_dir.as_raw_fd(),
            c_leaf.as_ptr(),
            &mut stat_buf,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if stat_rc < 0 {
        let error = io::Error::last_os_error();
        if allow_missing && error.raw_os_error() == Some(libc::ENOENT) {
            return Ok(());
        }
        return Err(fs_error(&error));
    }
    let file_type = stat_buf.st_mode & libc::S_IFMT;
    check_regular_file_kind(
        file_type == libc::S_IFLNK,
        file_type == libc::S_IFDIR,
        file_type == libc::S_IFREG,
        path,
        label,
    )
}

fn mirror_rename_inner(state: &MirrorFsState, from: &str, to: &str) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::io::AsRawFd;

        let (from_root, from_resolved, from_segments) =
            resolve_authorized_relative_path(state, from, PathKind::File)?;
        let (to_root, to_resolved, to_segments) =
            resolve_authorized_relative_path(state, to, PathKind::File)?;
        if from_root != to_root {
            return Err("EXDEV: mirror rename must stay within the same authorized root".to_string());
        }
        let (from_leaf, from_parent_segments) = from_segments
            .split_last()
            .ok_or_else(|| "EISDIR: mirror rename source must not target root".to_string())?;
        let (to_leaf, to_parent_segments) = to_segments
            .split_last()
            .ok_or_else(|| "EISDIR: mirror rename target must not target root".to_string())?;
        let from_parent = walk_dir_chain_fd(&from_root, from_parent_segments, false)?
            .ok_or_else(|| format!("ENOENT: mirror rename source parent missing: {}", from_resolved.display()))?;
        let to_parent = walk_dir_chain_fd(&to_root, to_parent_segments, true)?
            .ok_or_else(|| "EIO: failed opening mirror rename target parent directory".to_string())?;
        let c_from = os_str_to_cstring(from_leaf)?;
        let c_to = os_str_to_cstring(to_leaf)?;
        verify_regular_file_at(&from_parent, &c_from, &from_resolved, "mirror rename source", false)?;
        verify_regular_file_at(&to_parent, &c_to, &to_resolved, "mirror rename target", true)?;
        let rc = unsafe {
            libc::renameat(
                from_parent.as_raw_fd(),
                c_from.as_ptr(),
                to_parent.as_raw_fd(),
                c_to.as_ptr(),
            )
        };
        if rc != 0 {
            return Err(fs_error(&io::Error::last_os_error()));
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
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
}

#[tauri::command]
pub fn mirror_unlink(state: tauri::State<'_, MirrorFsState>, path: String) -> Result<(), String> {
    mirror_unlink_inner(state.inner(), &path)
}

#[tauri::command]
pub fn mirror_rename(
    state: tauri::State<'_, MirrorFsState>,
    from: String,
    to: String,
) -> Result<(), String> {
    mirror_rename_inner(state.inner(), &from, &to)
}

#[cfg(test)]
mod mirror_fs_tests {
    use super::{
        authorize_root_with_handle, clear_authorized_state, errno_code, is_within_any_root,
        issue_picker_handle, mirror_mkdir_inner, mirror_read_file_inner, mirror_rename_inner,
        mirror_unlink_inner, mirror_write_file_inner, normalize_lexical, open_regular_file_read,
        open_regular_file_write, resolve_user_path, MirrorFsState, MAX_AUTHORIZED_ROOTS,
        MAX_PICKER_HANDLES,
    };
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};

    fn roots() -> Vec<PathBuf> {
        vec![PathBuf::from("/tmp/authorized-mirror")]
    }

    fn unique_temp_dir(label: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "inkade-mirror-fs-{label}-{}-{}",
            std::process::id(),
            crate::sidecar::generate_sidecar_secret().expect("secret generation succeeds")
        ));
        fs::create_dir_all(&base).expect("create test temp dir");
        fs::canonicalize(&base).expect("canonicalize test temp dir")
    }

    fn authorized_fixture(label: &str) -> (PathBuf, PathBuf, PathBuf, MirrorFsState) {
        let base = unique_temp_dir(label);
        let root = base.join("mirror");
        let outside = base.join("outside");
        fs::create_dir_all(&root).expect("create mirror root");
        fs::create_dir_all(&outside).expect("create outside dir");
        let state = MirrorFsState::default();
        let (canonical, handle) =
            issue_picker_handle(&state, root.to_str().unwrap()).expect("issue picker handle");
        let authorized = authorize_root_with_handle(&state, &handle).expect("authorize root");
        assert_eq!(authorized, canonical);
        (base, PathBuf::from(canonical), outside, state)
    }

    #[test]
    fn normalizes_traversal_before_the_root_check() {
        let escaped = normalize_lexical(Path::new("/tmp/authorized-mirror/../outside.md"))
            .expect("lexical normalization must succeed");
        assert_eq!(escaped, PathBuf::from("/tmp/outside.md"));
        assert!(!is_within_any_root(&escaped, &roots()));

        let inside = normalize_lexical(Path::new("/tmp/authorized-mirror/notes/./a.md"))
            .expect("lexical normalization must succeed");
        assert_eq!(inside, PathBuf::from("/tmp/authorized-mirror/notes/a.md"));
        assert!(is_within_any_root(&inside, &roots()));
    }

    #[test]
    fn rejects_empty_paths_and_maps_disk_full_to_enospc() {
        assert!(resolve_user_path("  ").is_err());
        assert!(resolve_user_path("relative/notes/a.md").is_err());
        assert_eq!(
            errno_code(&io::Error::from_raw_os_error(28)),
            "ENOSPC".to_string()
        );
        assert_eq!(
            errno_code(&io::Error::from_raw_os_error(13)),
            "EACCES".to_string()
        );
    }

    #[test]
    fn authorize_root_accepts_only_handles_from_native_picker() {
        let (base, root, _outside, state) = authorized_fixture("picker-handle");
        let raw_root_path = root.to_str().unwrap();

        assert!(authorize_root_with_handle(&state, raw_root_path).is_err());
        assert!(authorize_root_with_handle(&state, "").is_err());
        assert!(authorize_root_with_handle(&state, "mph_forged_handle").is_err());

        let unpicked = base.join("unpicked");
        fs::create_dir_all(&unpicked).unwrap();
        assert!(authorize_root_with_handle(&state, unpicked.to_str().unwrap()).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn allows_regular_file_crud_and_nested_parent_creation_inside_root() {
        let (base, root, _outside, state) = authorized_fixture("file-crud");
        let nested_file = root.join("space-a/sub/note.md");
        let nested_file_str = nested_file.to_str().unwrap();

        assert_eq!(mirror_read_file_inner(&state, nested_file_str).unwrap(), None);
        mirror_write_file_inner(&state, nested_file_str, "# Hello\n").unwrap();
        assert_eq!(
            mirror_read_file_inner(&state, nested_file_str).unwrap(),
            Some("# Hello\n".to_string())
        );

        // File paths cannot be used as directory ancestors or mkdir targets, and dirs cannot be
        // read/written/unlinked as files.
        assert!(mirror_mkdir_inner(&state, nested_file_str).is_err());
        assert!(mirror_write_file_inner(
            &state,
            nested_file.join("child.md").to_str().unwrap(),
            "bad"
        )
        .is_err());
        assert!(mirror_read_file_inner(&state, root.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, root.join("space-a").to_str().unwrap(), "bad").is_err());
        assert!(mirror_unlink_inner(&state, root.join("space-a").to_str().unwrap()).is_err());

        // Traversal, sibling prefix collision, and trailing separators on file ops are rejected.
        let sibling = base.join("mirror-sibling");
        fs::create_dir_all(&sibling).unwrap();
        assert!(mirror_write_file_inner(
            &state,
            sibling.join("evil.md").to_str().unwrap(),
            "bad"
        )
        .is_err());
        assert!(mirror_read_file_inner(
            &state,
            root.join("../outside/secret.md").to_str().unwrap()
        )
        .is_err());
        assert!(mirror_read_file_inner(&state, &format!("{nested_file_str}/")).is_err());

        mirror_unlink_inner(&state, nested_file_str).unwrap();
        assert!(!nested_file.exists());
        mirror_unlink_inner(&state, nested_file_str).unwrap();

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_escaping_dangling_and_internal_symlinks_across_read_write_delete() {
        use std::os::unix::fs::symlink;

        let (base, root, outside, state) = authorized_fixture("symlinks");

        // 0. Picking a symlink directory must be rejected.
        let picked_link = base.join("picked-symlink");
        symlink(&outside, &picked_link).unwrap();
        assert!(issue_picker_handle(&state, picked_link.to_str().unwrap()).is_err());

        // 1. Escaping file symlink
        let outside_secret = outside.join("secret.md");
        fs::write(&outside_secret, "TOP_SECRET").unwrap();
        let escaping_file = root.join("escape-file.md");
        symlink(&outside_secret, &escaping_file).unwrap();
        assert!(mirror_read_file_inner(&state, escaping_file.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, escaping_file.to_str().unwrap(), "PWN").is_err());
        assert!(mirror_unlink_inner(&state, escaping_file.to_str().unwrap()).is_err());
        assert_eq!(fs::read_to_string(&outside_secret).unwrap(), "TOP_SECRET");

        // 2. Escaping directory symlink
        let escaping_dir = root.join("escape-dir");
        symlink(&outside, &escaping_dir).unwrap();
        let through_escape_dir = escaping_dir.join("sub/secret.md");
        assert!(mirror_mkdir_inner(&state, escaping_dir.join("created").to_str().unwrap()).is_err());
        assert!(mirror_read_file_inner(&state, escaping_dir.join("secret.md").to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, through_escape_dir.to_str().unwrap(), "PWN").is_err());
        assert!(mirror_unlink_inner(&state, escaping_dir.join("secret.md").to_str().unwrap()).is_err());
        assert!(!outside.join("created").exists());
        assert!(!outside.join("sub").exists());
        assert_eq!(fs::read_to_string(&outside_secret).unwrap(), "TOP_SECRET");

        // 3. Dangling file symlink (exists() == false must NOT bypass!)
        let dangling_file_target = outside.join("should-never-exist.md");
        let dangling_file = root.join("dangling-file.md");
        symlink(&dangling_file_target, &dangling_file).unwrap();
        assert!(!dangling_file.exists());
        assert!(mirror_read_file_inner(&state, dangling_file.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, dangling_file.to_str().unwrap(), "PWN").is_err());
        assert!(mirror_unlink_inner(&state, dangling_file.to_str().unwrap()).is_err());
        assert!(!dangling_file_target.exists());
        assert!(fs::symlink_metadata(&dangling_file).is_ok());

        // 4. Dangling directory symlink (must fail before parent creation!)
        let dangling_dir_target = outside.join("nonexistent-outside-dir");
        let dangling_dir = root.join("dangling-dir");
        symlink(&dangling_dir_target, &dangling_dir).unwrap();
        assert!(!dangling_dir.exists());
        let through_dangling_dir = dangling_dir.join("deep/note.md");
        assert!(mirror_mkdir_inner(&state, dangling_dir.join("deep").to_str().unwrap()).is_err());
        assert!(mirror_read_file_inner(&state, through_dangling_dir.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, through_dangling_dir.to_str().unwrap(), "PWN").is_err());
        assert!(mirror_unlink_inner(&state, through_dangling_dir.to_str().unwrap()).is_err());
        assert!(!dangling_dir_target.exists());

        // 5. Internal symlink inside the same authorized root is also rejected.
        let real_note = root.join("real.md");
        fs::write(&real_note, "REAL").unwrap();
        let internal_link = root.join("alias.md");
        symlink(&real_note, &internal_link).unwrap();
        assert!(mirror_read_file_inner(&state, internal_link.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, internal_link.to_str().unwrap(), "PWN").is_err());
        assert!(mirror_unlink_inner(&state, internal_link.to_str().unwrap()).is_err());
        assert_eq!(fs::read_to_string(&real_note).unwrap(), "REAL");

        // 6. Traversal through a symlink (`escape-dir/../real.md`) is rejected.
        assert!(mirror_read_file_inner(
            &state,
            root.join("escape-dir/../real.md").to_str().unwrap()
        )
        .is_err());

        // 7. Post-authorization root swap to a symlink is rejected.
        let moved_root = base.join("moved-mirror");
        fs::rename(&root, &moved_root).unwrap();
        symlink(&outside, &root).unwrap();
        assert!(mirror_read_file_inner(&state, root.join("secret.md").to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, root.join("pwn.md").to_str().unwrap(), "PWN").is_err());
        assert!(mirror_unlink_inner(&state, root.join("secret.md").to_str().unwrap()).is_err());
        assert!(mirror_mkdir_inner(&state, root.join("pwn-dir").to_str().unwrap()).is_err());
        assert!(!outside.join("pwn.md").exists());
        assert!(!outside.join("pwn-dir").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn clear_authorized_state_revokes_roots_and_picker_handles() {
        let (base, root, _outside, state) = authorized_fixture("clear-state");
        let (_, handle) =
            issue_picker_handle(&state, root.to_str().unwrap()).expect("re-issue handle");
        let note = root.join("note.md");
        mirror_write_file_inner(&state, note.to_str().unwrap(), "secret").unwrap();

        clear_authorized_state(&state).unwrap();

        assert!(mirror_read_file_inner(&state, note.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, note.to_str().unwrap(), "overwrite").is_err());
        assert!(authorize_root_with_handle(&state, &handle).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn picker_handles_and_roots_enforce_bounded_capacity_and_keep_active_handles_fresh() {
        let base = unique_temp_dir("bounded-capacity");
        let state = MirrorFsState::default();

        // Fill all MAX_PICKER_HANDLES slots, re-pick directory 0 past the cap (must deduplicate
        // by canonical path without evicting other slots), then refresh handle 0 and cross the
        // 32-slot boundary so oldest idle handles are evicted while active handle 0 survives.
        let mut handles = Vec::new();
        for i in 0..MAX_PICKER_HANDLES {
            let dir = base.join(format!("pick-{i}"));
            fs::create_dir_all(&dir).unwrap();
            let (_, handle) = issue_picker_handle(&state, dir.to_str().unwrap()).unwrap();
            handles.push(handle);
        }
        let pick0 = base.join("pick-0");
        for _ in 0..(MAX_PICKER_HANDLES + 5) {
            let (_, repicked) = issue_picker_handle(&state, pick0.to_str().unwrap()).unwrap();
            assert_eq!(repicked, handles[0]);
        }
        assert_eq!(state.picker_handles.lock().unwrap().len(), MAX_PICKER_HANDLES);
        assert!(authorize_root_with_handle(&state, &handles[1]).is_ok());
        // Refresh handle 0 (moves it to MRU) right before issuing 3 new distinct directories.
        assert!(authorize_root_with_handle(&state, &handles[0]).is_ok());
        for i in MAX_PICKER_HANDLES..(MAX_PICKER_HANDLES + 3) {
            let dir = base.join(format!("pick-{i}"));
            fs::create_dir_all(&dir).unwrap();
            let (_, handle) = issue_picker_handle(&state, dir.to_str().unwrap()).unwrap();
            handles.push(handle);
        }
        assert!(handles[0].starts_with("mph_"));
        assert!(authorize_root_with_handle(&state, &handles[0]).is_ok());
        assert!(authorize_root_with_handle(&state, &handles[1]).is_ok());
        assert!(authorize_root_with_handle(&state, &handles[2]).is_err());
        assert!(authorize_root_with_handle(&state, &handles[3]).is_err());
        assert!(authorize_root_with_handle(&state, &handles[4]).is_err());
        assert_eq!(state.picker_handles.lock().unwrap().len(), MAX_PICKER_HANDLES);

        // Authorize MAX_AUTHORIZED_ROOTS + 2 distinct roots; oldest non-refreshed root is evicted.
        let mut roots_and_handles = Vec::new();
        for i in 0..(MAX_AUTHORIZED_ROOTS + 2) {
            let dir = base.join(format!("root-{i}"));
            fs::create_dir_all(&dir).unwrap();
            let (canonical, handle) = issue_picker_handle(&state, dir.to_str().unwrap()).unwrap();
            authorize_root_with_handle(&state, &handle).unwrap();
            roots_and_handles.push((PathBuf::from(canonical), handle));
        }
        assert_eq!(state.roots.lock().unwrap().len(), MAX_AUTHORIZED_ROOTS);
        assert!(mirror_read_file_inner(&state, roots_and_handles[0].0.join("a.md").to_str().unwrap()).is_err());
        assert!(mirror_read_file_inner(&state, roots_and_handles[1].0.join("a.md").to_str().unwrap()).is_err());
        assert_eq!(
            mirror_read_file_inner(&state, roots_and_handles.last().unwrap().0.join("a.md").to_str().unwrap()).unwrap(),
            None
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn open_regular_file_enforces_o_nofollow_and_rejects_fifo_without_blocking() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::symlink;

        let (base, root, outside, state) = authorized_fixture("nofollow-fifo");
        let outside_file = outside.join("secret.md");
        fs::write(&outside_file, "TOP_SECRET").unwrap();

        let link = root.join("link.md");
        symlink(&outside_file, &link).unwrap();
        let read_err = open_regular_file_read(&link).unwrap_err();
        assert_eq!(read_err.raw_os_error(), Some(libc::ELOOP));
        let write_err = open_regular_file_write(&link).unwrap_err();
        assert_eq!(write_err.raw_os_error(), Some(libc::ELOOP));

        let fifo = root.join("pipe.md");
        let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        let rc = unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) };
        assert_eq!(rc, 0, "mkfifo must succeed");

        assert!(open_regular_file_read(&fifo).is_err());
        assert!(open_regular_file_write(&fifo).is_err());
        assert!(mirror_read_file_inner(&state, fifo.to_str().unwrap()).is_err());
        assert!(mirror_write_file_inner(&state, fifo.to_str().unwrap(), "bad").is_err());
        assert!(mirror_unlink_inner(&state, fifo.to_str().unwrap()).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn dirfd_operations_pin_intermediate_dirs_truncate_cleanly_and_unlink_via_unlinkat() {
        use std::ffi::OsStr;
        use std::os::unix::fs::symlink;

        let (base, root, outside, state) = authorized_fixture("dirfd-pin");
        let deep_file = root.join("a/b/c/note.md");
        let deep_str = deep_file.to_str().unwrap();

        // Missing parent directories are benign for read (None) and unlink (Ok).
        assert_eq!(mirror_read_file_inner(&state, deep_str).unwrap(), None);
        mirror_unlink_inner(&state, deep_str).unwrap();

        // Write creates nested chain via mkdirat and shorter overwrite truncates cleanly.
        mirror_write_file_inner(&state, deep_str, "long content 1234567890").unwrap();
        mirror_write_file_inner(&state, deep_str, "short").unwrap();
        assert_eq!(mirror_read_file_inner(&state, deep_str).unwrap(), Some("short".to_string()));

        // Pinning parent dirfd ignores later swap of intermediate directory path to symlink.
        let segs = ["a", "b", "c"].map(std::ffi::OsString::from);
        let pinned_parent = super::walk_dir_chain_fd(&root, &segs, false)
            .unwrap()
            .expect("parent dirfd must exist");
        let real_a = root.join("a");
        let moved_a = base.join("moved-a");
        fs::rename(&real_a, &moved_a).unwrap();
        symlink(&outside, &real_a).unwrap();
        let outside_note = outside.join("note.md");
        fs::write(&outside_note, "OUTSIDE_KEEP").unwrap();

        // Unlink through pinned_parent deletes the moved real file, never the outside symlink target.
        super::unlink_regular_file_at(&pinned_parent, OsStr::new("note.md"), &deep_file).unwrap();
        assert!(!moved_a.join("b/c/note.md").exists());
        assert_eq!(fs::read_to_string(&outside_note).unwrap(), "OUTSIDE_KEEP");

        // Fresh path-entry operations reject the swapped intermediate symlink with EACCES.
        assert!(mirror_read_file_inner(&state, deep_str).unwrap_err().starts_with("EACCES:"));
        assert!(mirror_write_file_inner(&state, deep_str, "pwn").unwrap_err().starts_with("EACCES:"));
        assert!(mirror_unlink_inner(&state, deep_str).unwrap_err().starts_with("EACCES:"));
        assert!(mirror_mkdir_inner(&state, root.join("a/sub").to_str().unwrap())
            .unwrap_err()
            .starts_with("EACCES:"));
        assert_eq!(fs::read_to_string(&outside_note).unwrap(), "OUTSIDE_KEEP");

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn mirror_rename_replaces_regular_files_and_rejects_symlinks_dirs_and_fifos() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::symlink;

        let (base, root, outside, state) = authorized_fixture("rename-safety");
        let tmp_file = root.join("nested/_checkpoint.tmp");
        let target_file = root.join("nested/_checkpoint.json");
        mirror_write_file_inner(&state, tmp_file.to_str().unwrap(), "{\"v\":4}").unwrap();
        mirror_write_file_inner(&state, target_file.to_str().unwrap(), "{\"v\":3}").unwrap();

        mirror_rename_inner(&state, tmp_file.to_str().unwrap(), target_file.to_str().unwrap())
            .unwrap();
        assert!(!tmp_file.exists());
        assert_eq!(
            mirror_read_file_inner(&state, target_file.to_str().unwrap()).unwrap(),
            Some("{\"v\":4}".to_string())
        );

        let subdir = root.join("subdir");
        mirror_mkdir_inner(&state, subdir.to_str().unwrap()).unwrap();
        let src2 = root.join("src2.json");
        mirror_write_file_inner(&state, src2.to_str().unwrap(), "data").unwrap();
        assert!(mirror_rename_inner(&state, subdir.to_str().unwrap(), target_file.to_str().unwrap())
            .unwrap_err()
            .starts_with("EISDIR:"));
        assert!(mirror_rename_inner(&state, src2.to_str().unwrap(), subdir.to_str().unwrap())
            .unwrap_err()
            .starts_with("EISDIR:"));

        let outside_file = outside.join("victim.json");
        fs::write(&outside_file, "SAFE").unwrap();
        let link = root.join("link.json");
        symlink(&outside_file, &link).unwrap();
        assert!(mirror_rename_inner(&state, link.to_str().unwrap(), target_file.to_str().unwrap())
            .unwrap_err()
            .starts_with("EACCES:"));
        assert!(mirror_rename_inner(&state, src2.to_str().unwrap(), link.to_str().unwrap())
            .unwrap_err()
            .starts_with("EACCES:"));

        let fifo = root.join("pipe.json");
        let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
        assert!(mirror_rename_inner(&state, fifo.to_str().unwrap(), target_file.to_str().unwrap())
            .is_err());
        assert!(mirror_rename_inner(&state, src2.to_str().unwrap(), fifo.to_str().unwrap())
            .is_err());
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), "SAFE");

        let _ = fs::remove_dir_all(&base);
    }
}
