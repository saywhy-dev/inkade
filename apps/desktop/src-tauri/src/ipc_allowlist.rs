//! Pure IPC input allowlists shared by the Tauri commands. Production callers
//! always anchor the data-dir check to `app_local_data_dir()`; tests may inject
//! an equivalent boundary explicitly. No filesystem side effects live here.

use std::path::{Component, Path, PathBuf};

pub(crate) const MAX_ROUTE_BYTES: usize = 2048;
const INKADE_SCHEME_PREFIX: &str = "inkade://";

fn reject_control_chars(raw: &str) -> Result<(), String> {
    if raw.chars().any(|c| c.is_control()) {
        return Err("IPC route input must not contain control characters".to_string());
    }
    Ok(())
}

fn has_backslash(raw: &str) -> bool {
    raw.contains('\\')
}

/// Validates a legitimate application-internal navigation path. Only a single
/// leading `/` is allowed; protocol-relative URLs, external schemes, control
/// characters and backslashes are rejected before the value reaches WebView.
pub fn validate_internal_route_path(raw: &str) -> Result<&str, String> {
    if raw.is_empty() || !raw.starts_with('/') {
        return Err(
            "Navigation path must be an application-internal path starting with '/'".to_string(),
        );
    }
    if raw.starts_with("//") || has_backslash(raw) {
        return Err(
            "Navigation path must not be protocol-relative or contain backslashes".to_string(),
        );
    }
    if raw.len() > MAX_ROUTE_BYTES {
        return Err(format!("Navigation path exceeds {MAX_ROUTE_BYTES} bytes"));
    }
    reject_control_chars(raw)?;
    Ok(raw)
}

fn is_valid_deep_link_host(host: &str) -> bool {
    let mut bytes = host.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return false;
    }
    bytes.all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'_' || b == b'-'
    })
}

/// Validates a notification deep link: either the app's own `inkade://` scheme
/// (with a well-formed non-empty host matching `[a-z0-9][a-z0-9._-]*`) or an
/// application-internal route path.
pub fn validate_deep_link(raw: &str) -> Result<&str, String> {
    if let Some(rest) = raw.strip_prefix(INKADE_SCHEME_PREFIX) {
        if rest.is_empty() || !rest.chars().all(|c| !c.is_control() && c != '\\') {
            return Err("Deep link must have a well-formed inkade:// host".to_string());
        }
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        if !is_valid_deep_link_host(host) {
            return Err("Deep link must have a well-formed inkade:// host".to_string());
        }
    } else {
        validate_internal_route_path(raw)?;
    }
    if raw.len() > MAX_ROUTE_BYTES {
        return Err(format!("Deep link exceeds {MAX_ROUTE_BYTES} bytes"));
    }
    Ok(raw)
}

fn starts_with_component(path: &Path, base: &Path) -> bool {
    let mut path_parts = path.components();
    for base_part in base.components() {
        match path_parts.next() {
            Some(part) if part == base_part => {}
            _ => return false,
        }
    }
    path_parts.next().is_some()
}

fn canonical_boundary(root: &Path) -> Result<PathBuf, String> {
    if !root.is_absolute() {
        return Err("Allowed data root must be an absolute path".to_string());
    }
    if root.exists() {
        return std::fs::canonicalize(root).map_err(|err| {
            format!(
                "Failed to canonicalize allowed data root '{}': {err}",
                root.display()
            )
        });
    }
    // First launch: the app-local data root may not exist yet. Canonicalize the
    // nearest existing ancestor and reattach the missing tail.
    let mut tail: Vec<_> = Vec::new();
    let mut cursor = root;
    while !cursor.exists() {
        let Some(name) = cursor.file_name() else {
            return Err(format!(
                "Failed to resolve allowed data root '{}'",
                root.display()
            ));
        };
        tail.push(name.to_os_string());
        cursor = cursor
            .parent()
            .ok_or_else(|| format!("Failed to resolve allowed data root '{}'", root.display()))?;
    }
    if !cursor.is_dir() {
        return Err("Allowed data root ancestor must be a directory".to_string());
    }
    let mut resolved = std::fs::canonicalize(cursor).map_err(|err| {
        format!(
            "Failed to canonicalize allowed data root '{}': {err}",
            root.display()
        )
    })?;
    for seg in tail.into_iter().rev() {
        resolved.push(seg);
    }
    Ok(resolved)
}

fn canonical_candidate(raw: &str, allow_root: &Path) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("dataDir must not be empty".to_string());
    }
    if trimmed.chars().any(char::is_control) {
        return Err("dataDir must not contain control characters".to_string());
    }
    let path = if Path::new(trimmed).is_absolute() {
        PathBuf::from(trimmed)
    } else {
        allow_root.join(trimmed)
    };
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("dataDir must not traverse parent directories".to_string());
    }

    // Probe with symlink_metadata (no-follow) so dangling symlinks fail closed instead of
    // being treated as missing ordinary directory segments, while existing symlinks resolve
    // and are checked against the canonicalized allow roots.
    let mut tail: Vec<_> = Vec::new();
    let mut cursor = path.as_path();
    loop {
        match std::fs::symlink_metadata(cursor) {
            Ok(meta) if meta.file_type().is_symlink() => {
                if !cursor.exists() {
                    return Err(format!(
                        "dataDir must not traverse a dangling symlink: '{}'",
                        cursor.display()
                    ));
                }
                break;
            }
            Ok(_) => break,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                let Some(name) = cursor.file_name() else {
                    return Err("Invalid dataDir path".to_string());
                };
                tail.push(name.to_os_string());
                cursor = cursor
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty() && p.components().next().is_some())
                    .ok_or_else(|| "Invalid dataDir path".to_string())?;
            }
            Err(err) => {
                return Err(format!(
                    "Failed to inspect dataDir '{}': {err}",
                    cursor.display()
                ));
            }
        }
    }
    if !cursor.is_dir() {
        return Err("dataDir must resolve to a directory".to_string());
    }
    if path.is_absolute() && cursor.components().count() == 0 {
        return Err("Invalid dataDir path".to_string());
    }
    let mut resolved = std::fs::canonicalize(cursor).map_err(|err| {
        format!(
            "Failed to canonicalize dataDir '{}': {err}",
            cursor.display()
        )
    })?;
    for seg in tail.into_iter().rev() {
        let next = resolved.join(&seg);
        match std::fs::symlink_metadata(&next) {
            Ok(_) => {
                if !next.exists() {
                    return Err(format!(
                        "dataDir must not traverse a dangling symlink: '{}'",
                        next.display()
                    ));
                }
                resolved = std::fs::canonicalize(&next).map_err(|err| {
                    format!(
                        "Failed to canonicalize dataDir '{}': {err}",
                        next.display()
                    )
                })?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                resolved = next;
            }
            Err(err) => {
                return Err(format!(
                    "Failed to inspect dataDir '{}': {err}",
                    next.display()
                ));
            }
        }
    }
    Ok(resolved)
}

/// Resolves a user-supplied `dataDir` under the app-local data root (or an
/// explicitly injected equivalent root used by tests/ops), rejecting absolute
/// out-of-tree paths, `..` traversal and symlink escapes to the outside.
pub fn validate_allowed_data_dir_from(
    raw: &str,
    default_root: &Path,
    env_override: Option<PathBuf>,
) -> Result<PathBuf, String> {
    let default_root = canonical_boundary(default_root)?;
    let env_root = match env_override {
        Some(root) => Some(canonical_boundary(&root)?),
        None => None,
    };
    let candidate = canonical_candidate(raw, &default_root)?;
    let inside_default =
        candidate == default_root || starts_with_component(&candidate, &default_root);
    let inside_env = env_root
        .as_ref()
        .is_some_and(|root| candidate == *root || starts_with_component(&candidate, root));
    if inside_default || inside_env {
        Ok(candidate)
    } else {
        Err(format!(
            "dataDir '{}' escapes the allowed data root '{}'",
            raw,
            default_root.display()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "inkade-rs-ipc-{label}-{}-{}",
            std::process::id(),
            crate::sidecar::generate_sidecar_secret().expect("secret generation succeeds")
        ));
        std::fs::create_dir_all(&base).expect("create test root");
        base
    }

    fn cleanup(path: &Path) {
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn allowed_data_dir_accepts_default_child_and_rejects_empty_and_parent_traversal() {
        let base = unique_temp_dir("allow-basic");
        let allowed = base.join("app-local-data");
        std::fs::create_dir_all(allowed.join("inkade-data/deep")).unwrap();

        std::fs::create_dir_all(base.join("allowed-by-env")).unwrap();

        let ok = validate_allowed_data_dir_from(
            "inkade-data/deep",
            &allowed,
            Some(base.join("allowed-by-env")),
        )
        .expect("relative child path under the app-local data dir is allowed");
        assert_eq!(
            ok,
            std::fs::canonicalize(&allowed)
                .unwrap()
                .join("inkade-data/deep")
        );

        assert!(validate_allowed_data_dir_from("", &allowed, None).is_err());
        assert!(validate_allowed_data_dir_from("   ", &allowed, None).is_err());
        assert!(validate_allowed_data_dir_from("../outside", &allowed, None).is_err());
        assert!(
            validate_allowed_data_dir_from("inkade-data/../../outside", &allowed, None).is_err()
        );

        cleanup(&base);
    }

    #[test]
    fn allowed_data_dir_rejects_arbitrary_absolute_paths_and_escaped_roots() {
        let base = unique_temp_dir("allow-absolute");
        let allowed = base.join("app-local-data");
        std::fs::create_dir_all(&allowed).unwrap();

        assert!(validate_allowed_data_dir_from("/tmp/evil", &allowed, None).is_err());
        assert!(validate_allowed_data_dir_from("/etc/passwd", &allowed, None).is_err());
        assert!(validate_allowed_data_dir_from(
            allowed.join("../escape").to_str().unwrap(),
            &allowed,
            None
        )
        .is_err());

        let out_of_root = base.join("outside");
        std::fs::create_dir_all(&out_of_root).unwrap();
        // An explicit override is itself the trusted root; paths under it are allowed.
        assert!(validate_allowed_data_dir_from(
            out_of_root.join("child").to_str().unwrap(),
            &allowed,
            Some(out_of_root.clone())
        )
        .is_ok());

        cleanup(&base);
    }

    #[cfg(unix)]
    #[test]
    fn allowed_data_dir_rejects_symlink_escape_from_inside_root() {
        let base = unique_temp_dir("allow-symlink");
        let allowed = base.join("app-local-data");
        let outside = base.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, allowed.join("escape-link")).unwrap();

        assert!(validate_allowed_data_dir_from("escape-link/nested", &allowed, None).is_err());
        assert!(validate_allowed_data_dir_from(
            allowed.join("escape-link/nested").to_str().unwrap(),
            &allowed,
            None
        )
        .is_err());
        assert!(validate_allowed_data_dir_from("safe-child", &allowed, None).is_ok());

        cleanup(&base);
    }

    #[cfg(unix)]
    #[test]
    fn allowed_data_dir_rejects_dangling_and_escaping_symlinks_but_allows_internal_symlink() {
        let base = unique_temp_dir("allow-dangling-symlink");
        let allowed = base.join("app-local-data");
        let outside = base.join("outside");
        let inside_real = allowed.join("real-dir");
        std::fs::create_dir_all(&inside_real).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let missing_target = outside.join("missing-target");
        std::os::unix::fs::symlink(&missing_target, allowed.join("dangling-link")).unwrap();
        assert!(validate_allowed_data_dir_from("dangling-link/nested", &allowed, None).is_err());
        assert!(validate_allowed_data_dir_from(
            allowed.join("dangling-link").to_str().unwrap(),
            &allowed,
            None
        )
        .is_err());

        // Once the external target exists, the symlink still escapes the allow root.
        std::fs::create_dir_all(&missing_target).unwrap();
        assert!(validate_allowed_data_dir_from("dangling-link/nested", &allowed, None).is_err());

        // A valid symlink targeting a directory strictly inside the allow root resolves cleanly.
        std::os::unix::fs::symlink(&inside_real, allowed.join("inside-link")).unwrap();
        let resolved = validate_allowed_data_dir_from("inside-link/nested", &allowed, None)
            .expect("internal symlink within allow root resolves safely");
        assert_eq!(
            resolved,
            std::fs::canonicalize(&inside_real).unwrap().join("nested")
        );

        // Fresh missing tail segments under the root remain allowed for first-launch setup.
        let fresh = validate_allowed_data_dir_from("fresh/nested", &allowed, None)
            .expect("fresh child directory under allow root is allowed");
        assert_eq!(
            fresh,
            std::fs::canonicalize(&allowed).unwrap().join("fresh/nested")
        );

        cleanup(&base);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_allow_root_is_bound_to_its_canonical_target() {
        let base = unique_temp_dir("allow-root-link");
        let real_root = base.join("real-root");
        let outside = base.join("outside");
        std::fs::create_dir_all(real_root.join("child")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, base.join("linked-root")).unwrap();

        assert!(validate_allowed_data_dir_from("child", &base.join("linked-root"), None).is_ok());

        cleanup(&base);
    }

    #[test]
    fn allowed_data_dir_honors_explicit_env_override_within_root() {
        let base = unique_temp_dir("allow-env");
        let allowed = base.join("app-local-data");
        std::fs::create_dir_all(&allowed).unwrap();
        let other_root = base.join("other-root");
        std::fs::create_dir_all(other_root.join("child")).unwrap();

        assert!(validate_allowed_data_dir_from(
            other_root.join("child").to_str().unwrap(),
            &allowed,
            Some(other_root.clone())
        )
        .is_ok());
        assert!(validate_allowed_data_dir_from("/tmp/evil", &allowed, Some(other_root)).is_err());

        cleanup(&base);
    }

    #[test]
    fn internal_route_accepts_valid_routes_and_rejects_external_or_control_input() {
        assert_eq!(validate_internal_route_path("/").unwrap(), "/");
        assert_eq!(
            validate_internal_route_path("/doc/doc_1?tab=outline#top").unwrap(),
            "/doc/doc_1?tab=outline#top"
        );

        for bad in [
            "",
            "relative/path",
            "//evil.com/path",
            "javascript:alert(1)",
            "https://evil.example",
            "http://evil.example",
            "file:///etc/passwd",
            "data:text/html,hi",
            "/doc/\u{0000}evil",
            "/doc/\u{0007}evil",
            "/doc/\u{000a}evil",
            &format!("/{}", "a".repeat(2049)),
        ] {
            assert!(
                validate_internal_route_path(bad).is_err(),
                "route must be rejected: {bad:?}"
            );
        }
        assert!(validate_internal_route_path(&format!("/{}", "a".repeat(2047))).is_ok());
    }

    #[test]
    fn deep_link_accepts_inkade_scheme_and_internal_route_only() {
        assert_eq!(
            validate_deep_link("inkade://doc/doc_1").unwrap(),
            "inkade://doc/doc_1"
        );
        assert_eq!(
            validate_deep_link("inkade://space/spc_1").unwrap(),
            "inkade://space/spc_1"
        );
        assert_eq!(
            validate_deep_link("inkade://capture?text=a").unwrap(),
            "inkade://capture?text=a"
        );
        assert_eq!(
            validate_deep_link("/daily/2026-12-09").unwrap(),
            "/daily/2026-12-09"
        );

        for bad in [
            "",
            "//evil.com/path",
            "javascript:alert(1)",
            "https://inkade.example/doc",
            "http://inkade.example/doc",
            "file:///etc/passwd",
            "data:text/html,hi",
            "inkade:////evil.com",
            "INKADE://doc/doc_1",
            "inkade:/doc/doc_1",
            "inkade:///doc/doc_1",
            "inkade://?text=a",
            "inkade://#frag",
            "inkade://user@evil/path",
            "inkade://doc:8080/path",
            "inkade://Doc/doc_1",
            "inkade://-doc/doc_1",
            "inkade://.doc/doc_1",
            "inkade://doc name/doc_1",
            "inkade://doc/\u{0000}evil",
            "inkade://doc/\u{000a}evil",
            &format!("/{}", "a".repeat(2049)),
            &format!("inkade://doc/{}", "a".repeat(2049)),
        ] {
            assert!(
                validate_deep_link(bad).is_err(),
                "deep link must be rejected: {bad:?}"
            );
        }
    }
}
