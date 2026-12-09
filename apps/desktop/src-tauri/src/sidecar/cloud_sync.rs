use std::path::{Path, PathBuf};

use super::types::CloudSyncVerdict;

fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

/// Resolves symlinks on the deepest existing ancestor and reattaches remaining path segments.
pub fn resolve_path_following_symlinks(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };

    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = abs.as_path();

    while !cursor.exists() {
        let Some(name) = cursor.file_name() else {
            return abs;
        };
        tail.push(name.to_os_string());
        let Some(parent) = cursor.parent() else {
            return abs;
        };
        cursor = parent;
    }

    let base = std::fs::canonicalize(cursor).unwrap_or_else(|_| cursor.to_path_buf());
    let base_clean = PathBuf::from(strip_windows_verbatim_prefix(&base.to_string_lossy()));
    let mut resolved = base_clean;
    for seg in tail.into_iter().rev() {
        resolved.push(seg);
    }
    resolved
}

fn normalize_segments_lowercase(path: &Path) -> Vec<String> {
    let normalized = path.to_string_lossy().replace('\\', "/");
    normalized
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .collect()
}

fn match_cloud_provider_segments(lower_segments: &[String]) -> Option<&'static str> {
    for (idx, seg) in lower_segments.iter().enumerate() {
        let prev = idx
            .checked_sub(1)
            .and_then(|i| lower_segments.get(i))
            .map(String::as_str)
            .unwrap_or("");
        let next = lower_segments
            .get(idx + 1)
            .map(String::as_str)
            .unwrap_or("");

        if (seg == "library" && next == "mobile documents")
            || seg.contains("com~apple~clouddocs")
            || seg == "icloud drive"
        {
            return Some("iCloud");
        }

        if seg == "onedrive"
            || seg.starts_with("onedrive - ")
            || seg.starts_with("onedrive-")
            || (prev == "cloudstorage" && seg.starts_with("onedrive"))
        {
            return Some("OneDrive");
        }

        if seg == "dropbox"
            || seg.starts_with("dropbox (")
            || (prev == "cloudstorage" && seg.starts_with("dropbox"))
        {
            return Some("Dropbox");
        }

        if seg == "google drive"
            || seg == "my drive"
            || seg == "googledrive"
            || seg.starts_with("googledrive-")
            || (prev == "cloudstorage" && seg.starts_with("googledrive"))
        {
            return Some("Google Drive");
        }
    }
    None
}

fn has_syncthing_marker(resolved_path: &Path) -> bool {
    let mut cursor = resolved_path;
    while !cursor.exists() {
        match cursor.parent() {
            Some(parent) => cursor = parent,
            None => return false,
        }
    }

    loop {
        if cursor.join(".stfolder").exists() {
            return true;
        }
        match cursor.parent() {
            Some(parent) if parent != cursor => cursor = parent,
            _ => return false,
        }
    }
}

/// Checks whether a candidate data directory (after resolving symlinks) resides inside
/// iCloud, OneDrive, Dropbox, Google Drive, or Syncthing.
pub fn check_data_dir_cloud_sync_path(path: &Path) -> CloudSyncVerdict {
    let resolved = resolve_path_following_symlinks(path);
    let segments = normalize_segments_lowercase(&resolved);
    let resolved_str = resolved.to_string_lossy().into_owned();

    if let Some(provider) = match_cloud_provider_segments(&segments) {
        return CloudSyncVerdict {
            is_cloud_synced: true,
            provider: Some(provider.to_string()),
            resolved_path: resolved_str,
        };
    }

    if has_syncthing_marker(&resolved) {
        return CloudSyncVerdict {
            is_cloud_synced: true,
            provider: Some("Syncthing".to_string()),
            resolved_path: resolved_str,
        };
    }

    CloudSyncVerdict {
        is_cloud_synced: false,
        provider: None,
        resolved_path: resolved_str,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::generate_sidecar_secret;

    #[test]
    fn cloud_drive_detector_catches_all_providers_and_symlinks() {
        let icloud = check_data_dir_cloud_sync_path(Path::new(
            "/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/Inkade",
        ));
        assert!(icloud.is_cloud_synced);
        assert_eq!(icloud.provider.as_deref(), Some("iCloud"));

        let onedrive = check_data_dir_cloud_sync_path(Path::new(
            "/Users/alice/OneDrive - Contoso/Documents/Inkade",
        ));
        assert!(onedrive.is_cloud_synced);
        assert_eq!(onedrive.provider.as_deref(), Some("OneDrive"));

        let dropbox = check_data_dir_cloud_sync_path(Path::new("/Users/alice/Dropbox/Inkade"));
        assert!(dropbox.is_cloud_synced);
        assert_eq!(dropbox.provider.as_deref(), Some("Dropbox"));

        let gdrive = check_data_dir_cloud_sync_path(Path::new(
            "/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com/My Drive/Inkade",
        ));
        assert!(gdrive.is_cloud_synced);
        assert_eq!(gdrive.provider.as_deref(), Some("Google Drive"));

        let base = std::env::temp_dir().join(format!(
            "inkade-rs-cloud-test-{}-{}",
            std::process::id(),
            generate_sidecar_secret().unwrap()
        ));
        let syncthing_root = base.join("sync-folder");
        std::fs::create_dir_all(syncthing_root.join(".stfolder")).unwrap();
        let syncthing_nested = syncthing_root.join("notes/inkade-data");
        let syncthing_verdict = check_data_dir_cloud_sync_path(&syncthing_nested);
        assert!(syncthing_verdict.is_cloud_synced);
        assert_eq!(syncthing_verdict.provider.as_deref(), Some("Syncthing"));

        let local_safe = base.join("local-only/inkade-data");
        std::fs::create_dir_all(&local_safe).unwrap();
        let safe_verdict = check_data_dir_cloud_sync_path(&local_safe);
        assert!(!safe_verdict.is_cloud_synced);
        assert_eq!(safe_verdict.provider, None);

        #[cfg(unix)]
        {
            let dropbox_target = base.join("Dropbox/vault");
            std::fs::create_dir_all(&dropbox_target).unwrap();
            let symlink_path = base.join("innocent-local-link");
            std::os::unix::fs::symlink(&dropbox_target, &symlink_path).unwrap();
            let sym_verdict = check_data_dir_cloud_sync_path(&symlink_path.join("child"));
            assert!(sym_verdict.is_cloud_synced);
            assert_eq!(sym_verdict.provider.as_deref(), Some("Dropbox"));
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
