//! Authorized, confined filesystem access for the real desktop Markdown mirror.
//!
//! The renderer can only reach an absolute path that is contained in a root it explicitly
//! authorized for this session. Files are never written or deleted by the Web/browser mirror
//! path; this module is the only host-side directory writer.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

#[derive(Default)]
pub struct MirrorFsState {
    roots: Mutex<BTreeSet<PathBuf>>,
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
    let candidate = PathBuf::from(trimmed);
    let absolute = if candidate.is_absolute() {
        candidate
    } else {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "EINVAL: HOME is not set for a relative mirror path".to_string())?;
        home.join(candidate)
    };
    normalize_lexical(&absolute)
}

fn is_within_any_root(path: &Path, roots: &BTreeSet<PathBuf>) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

fn ensure_authorized(state: &MirrorFsState, raw: &str) -> Result<PathBuf, String> {
    let path = resolve_user_path(raw)?;
    let roots = state
        .roots
        .lock()
        .map_err(|_| "EIO: mirror root state is unavailable".to_string())?;
    if is_within_any_root(&path, &roots) {
        Ok(path)
    } else {
        Err(format!(
            "EACCES: mirror path is outside every authorized root: {raw}"
        ))
    }
}

/// Pins a user-chosen directory as the only root this session may mirror into.
#[tauri::command]
pub fn mirror_authorize_root(state: tauri::State<'_, MirrorFsState>, path: String) -> Result<String, String> {
    let resolved = resolve_user_path(&path)?;
    fs::create_dir_all(&resolved).map_err(|error| fs_error(&error))?;
    let canonical = fs::canonicalize(&resolved).map_err(|error| fs_error(&error))?;
    let mut roots = state
        .roots
        .lock()
        .map_err(|_| "EIO: mirror root state is unavailable".to_string())?;
    roots.insert(canonical.clone());
    Ok(canonical.to_string_lossy().to_string())
}

#[tauri::command]
pub fn mirror_mkdir(state: tauri::State<'_, MirrorFsState>, path: String) -> Result<(), String> {
    let resolved = ensure_authorized(state.inner(), &path)?;
    fs::create_dir_all(resolved).map_err(|error| fs_error(&error))
}

#[tauri::command]
pub fn mirror_read_file(
    state: tauri::State<'_, MirrorFsState>,
    path: String,
) -> Result<Option<String>, String> {
    let resolved = ensure_authorized(state.inner(), &path)?;
    match fs::read_to_string(resolved) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(fs_error(&error)),
    }
}

#[tauri::command]
pub fn mirror_write_file(
    state: tauri::State<'_, MirrorFsState>,
    path: String,
    content: String,
) -> Result<(), String> {
    let resolved = ensure_authorized(state.inner(), &path)?;
    if let Some(parent) = resolved.parent() {
        fs::create_dir_all(parent).map_err(|error| fs_error(&error))?;
    }
    fs::write(resolved, content.as_bytes()).map_err(|error| fs_error(&error))
}

#[tauri::command]
pub fn mirror_unlink(state: tauri::State<'_, MirrorFsState>, path: String) -> Result<(), String> {
    let resolved = ensure_authorized(state.inner(), &path)?;
    match fs::remove_file(resolved) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(fs_error(&error)),
    }
}

#[cfg(test)]
mod mirror_fs_tests {
    use super::{errno_code, is_within_any_root, normalize_lexical, resolve_user_path};
    use std::collections::BTreeSet;
    use std::io;
    use std::path::{Path, PathBuf};

    fn roots() -> BTreeSet<PathBuf> {
        let mut roots = BTreeSet::new();
        roots.insert(PathBuf::from("/tmp/authorized-mirror"));
        roots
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
        assert_eq!(
            errno_code(&io::Error::from_raw_os_error(28)),
            "ENOSPC".to_string()
        );
        assert_eq!(
            errno_code(&io::Error::from_raw_os_error(13)),
            "EACCES".to_string()
        );
    }
}
