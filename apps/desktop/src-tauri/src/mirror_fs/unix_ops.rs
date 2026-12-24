//! Unix `dirfd`-pinned mirror filesystem operations immune to intermediate symlink swaps.

use std::ffi::{CStr, CString, OsStr, OsString};
use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

use super::policy::{
    check_regular_file_kind, check_regular_file_metadata, fs_error, is_eloop,
    resolve_authorized_relative_path,
};
use super::{MirrorFsState, PathKind};

fn os_str_to_cstring(segment: &OsStr) -> Result<CString, String> {
    CString::new(segment.as_bytes()).map_err(|_| "EINVAL: mirror path contains NUL byte".to_string())
}

fn is_symlink_at(parent_dir: &fs::File, c_name: &CStr) -> bool {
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

fn map_dir_open_error(error: io::Error, path: &Path, label: &str, known_symlink: bool) -> String {
    if is_eloop(&error) || known_symlink {
        return format!("EACCES: {label} must not be a symlink: {}", path.display());
    }
    if error.raw_os_error() == Some(libc::ENOTDIR) {
        return format!("ENOTDIR: {label} is not a directory: {}", path.display());
    }
    fs_error(&error)
}

fn open_root_dirfd(root: &Path) -> Result<fs::File, String> {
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

fn open_child_dirfd(
    parent_dir: &fs::File,
    segment: &OsStr,
    cursor: &Path,
    create_missing: bool,
) -> Result<Option<fs::File>, String> {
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

pub(crate) fn walk_dir_chain_fd(
    root: &Path,
    segments: &[OsString],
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

fn open_regular_file_at(
    parent_dir: &fs::File,
    leaf: &OsStr,
    path: &Path,
    write: bool,
) -> Result<fs::File, String> {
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

fn verify_regular_file_at(
    parent_dir: &fs::File,
    c_leaf: &CStr,
    path: &Path,
    label: &str,
    allow_missing: bool,
) -> Result<(), String> {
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

pub(crate) fn unlink_regular_file_at(
    parent_dir: &fs::File,
    leaf: &OsStr,
    path: &Path,
) -> Result<(), String> {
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

pub(crate) fn mirror_mkdir_inner(state: &MirrorFsState, path: &str) -> Result<(), String> {
    let (root, _resolved, segments) =
        resolve_authorized_relative_path(state, path, PathKind::Directory)?;
    let _ = walk_dir_chain_fd(&root, &segments, true)?;
    Ok(())
}

pub(crate) fn mirror_read_file_inner(
    state: &MirrorFsState,
    path: &str,
) -> Result<Option<String>, String> {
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

fn create_temp_file_at(parent_dir: &fs::File) -> Result<(CString, fs::File), String> {
    let pid = std::process::id();
    let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    for _ in 0..16 {
        let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let name = format!(".inkade-tmp-{pid}-{seq}");
        let c_tmp = CString::new(name).map_err(|_| "EINVAL: invalid temp filename".to_string())?;
        let fd = unsafe { libc::openat(parent_dir.as_raw_fd(), c_tmp.as_ptr(), flags, 0o666) };
        if fd >= 0 {
            return Ok((c_tmp, unsafe { fs::File::from_raw_fd(fd) }));
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::EEXIST) {
            return Err(fs_error(&error));
        }
    }
    Err("EEXIST: failed to allocate unique mirror temporary file".to_string())
}

pub(crate) fn mirror_write_file_inner(
    state: &MirrorFsState,
    path: &str,
    content: &str,
) -> Result<(), String> {
    let (root, resolved, segments) =
        resolve_authorized_relative_path(state, path, PathKind::File)?;
    let (leaf, parent_segments) = segments
        .split_last()
        .ok_or_else(|| "EISDIR: mirror file path must not target root".to_string())?;
    let parent_dir = walk_dir_chain_fd(&root, parent_segments, true)?
        .ok_or_else(|| "EIO: failed opening mirror parent directory".to_string())?;
    let c_leaf = os_str_to_cstring(leaf)?;
    verify_regular_file_at(&parent_dir, &c_leaf, &resolved, "mirror file target", true)?;

    let (c_tmp, mut tmp_file) = create_temp_file_at(&parent_dir)?;
    let commit = (|| -> Result<(), String> {
        tmp_file
            .write_all(content.as_bytes())
            .map_err(|error| fs_error(&error))?;
        tmp_file.sync_all().map_err(|error| fs_error(&error))?;
        drop(tmp_file);
        let rc = unsafe {
            libc::renameat(
                parent_dir.as_raw_fd(),
                c_tmp.as_ptr(),
                parent_dir.as_raw_fd(),
                c_leaf.as_ptr(),
            )
        };
        if rc != 0 {
            return Err(fs_error(&io::Error::last_os_error()));
        }
        Ok(())
    })();
    if commit.is_err() {
        unsafe {
            libc::unlinkat(parent_dir.as_raw_fd(), c_tmp.as_ptr(), 0);
        }
    }
    commit
}

pub(crate) fn mirror_unlink_inner(state: &MirrorFsState, path: &str) -> Result<(), String> {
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

pub(crate) fn mirror_rename_inner(
    state: &MirrorFsState,
    from: &str,
    to: &str,
) -> Result<(), String> {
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
    let from_parent = walk_dir_chain_fd(&from_root, from_parent_segments, false)?.ok_or_else(
        || format!("ENOENT: mirror rename source parent missing: {}", from_resolved.display()),
    )?;
    let c_from = os_str_to_cstring(from_leaf)?;
    let c_to = os_str_to_cstring(to_leaf)?;
    verify_regular_file_at(
        &from_parent,
        &c_from,
        &from_resolved,
        "mirror rename source",
        false,
    )?;
    let to_parent = walk_dir_chain_fd(&to_root, to_parent_segments, true)?
        .ok_or_else(|| "EIO: failed opening mirror rename target parent directory".to_string())?;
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
