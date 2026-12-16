use std::path::{Path, PathBuf};

use super::SIDECAR_BINARY_NAME;

pub(super) fn current_target_triple() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "aarch64-unknown-linux-gnu"
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
    )))]
    {
        ""
    }
}

pub fn sidecar_binary_candidates(
    exe_dir: &Path,
    manifest_dir: Option<&Path>,
    triple: &str,
    ext: &str,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut push_unique = |path: PathBuf| {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    };

    // 1. Packaged Tauri externalBin location (.app/Contents/MacOS/inkade-sidecar,
    //    Linux/Windows install dir, and `cargo run` target/<profile>/inkade-sidecar).
    push_unique(exe_dir.join(format!("{SIDECAR_BINARY_NAME}{ext}")));

    // 2. Cargo unit-test executables run inside `target/<profile>/deps/`, while
    //    `tauri-build` stages externalBin next to the profile root (`target/<profile>/`).
    if exe_dir.file_name().and_then(|n| n.to_str()) == Some("deps") {
        if let Some(profile_dir) = exe_dir.parent() {
            push_unique(profile_dir.join(format!("{SIDECAR_BINARY_NAME}{ext}")));
        }
    }

    push_unique(
        exe_dir
            .join("binaries")
            .join(format!("{SIDECAR_BINARY_NAME}{ext}")),
    );

    if !triple.is_empty() {
        push_unique(exe_dir.join(format!("{SIDECAR_BINARY_NAME}-{triple}{ext}")));
        push_unique(
            exe_dir
                .join("binaries")
                .join(format!("{SIDECAR_BINARY_NAME}-{triple}{ext}")),
        );
    }

    // 3. macOS bundle Resources/binaries fallback if staged as an auxiliary resource.
    if let Some(contents_dir) = exe_dir.parent() {
        let res_binaries = contents_dir.join("Resources").join("binaries");
        push_unique(res_binaries.join(format!("{SIDECAR_BINARY_NAME}{ext}")));
        if !triple.is_empty() {
            push_unique(res_binaries.join(format!("{SIDECAR_BINARY_NAME}-{triple}{ext}")));
        }
    }

    // 4. Development source-tree fallback (`src-tauri/binaries/inkade-sidecar-<triple>`).
    if let Some(manifest) = manifest_dir {
        let dev_binaries = manifest.join("binaries");
        if !triple.is_empty() {
            push_unique(dev_binaries.join(format!("{SIDECAR_BINARY_NAME}-{triple}{ext}")));
        }
        push_unique(dev_binaries.join(format!("{SIDECAR_BINARY_NAME}{ext}")));
    }

    candidates
}

pub fn resolve_sidecar_binary_path_from(
    override_path: Option<&str>,
    exe_path: &Path,
    manifest_dir: Option<&Path>,
    triple: &str,
    ext: &str,
) -> Result<PathBuf, String> {
    if let Some(raw_override) = override_path {
        let trimmed = raw_override.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Ok(p);
            }
            return Err(format!(
                "INKADE_SIDECAR_BIN points to a missing file: {}",
                p.display()
            ));
        }
    }

    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "Desktop executable has no parent directory".to_string())?;

    let candidates = sidecar_binary_candidates(exe_dir, manifest_dir, triple, ext);
    for candidate in &candidates {
        if candidate.is_file() {
            return Ok(candidate.clone());
        }
    }

    let searched = candidates
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    Err(format!(
        "Inkade sidecar binary not found; searched: {searched}"
    ))
}

pub(super) fn resolve_sidecar_binary_path() -> Result<PathBuf, String> {
    let override_path = std::env::var("INKADE_SIDECAR_BIN").ok();
    let exe_path = std::env::current_exe()
        .map_err(|err| format!("Failed to locate desktop executable directory: {err}"))?;
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let triple = current_target_triple();
    resolve_sidecar_binary_path_from(
        override_path.as_deref(),
        &exe_path,
        Some(Path::new(env!("CARGO_MANIFEST_DIR"))),
        triple,
        ext,
    )
}

pub fn web_dist_dir_candidates(
    exe_dir: Option<&Path>,
    resource_dir: Option<&Path>,
    manifest_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut push_unique = |path: PathBuf| {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    };

    if let Some(res_dir) = resource_dir {
        push_unique(res_dir.join("web-dist"));
        push_unique(res_dir.join("dist"));
    }
    if let Some(exe) = exe_dir {
        push_unique(exe.join("web-dist"));
        if let Some(contents_dir) = exe.parent() {
            push_unique(contents_dir.join("Resources").join("web-dist"));
        }
    }
    if let Some(manifest) = manifest_dir {
        if let Some(desktop_dir) = manifest.parent() {
            if let Some(apps_dir) = desktop_dir.parent() {
                push_unique(apps_dir.join("web").join("dist"));
            }
        }
    }

    candidates
}

pub fn resolve_web_dist_dir_from(
    env_override: Option<&str>,
    exe_dir: Option<&Path>,
    resource_dir: Option<&Path>,
    manifest_dir: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(raw) = env_override {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate.join("index.html").is_file() {
                return Some(candidate);
            }
        }
    }
    web_dist_dir_candidates(exe_dir, resource_dir, manifest_dir)
        .into_iter()
        .find(|candidate| candidate.join("index.html").is_file())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::generate_sidecar_secret;

    #[test]
    fn resolves_packaged_dev_test_and_override_sidecar_paths() {
        let base = std::env::temp_dir().join(format!(
            "inkade-rs-sidecar-resolve-{}-{}",
            std::process::id(),
            generate_sidecar_secret().unwrap()
        ));
        let ext = if cfg!(windows) { ".exe" } else { "" };
        let triple = "aarch64-apple-darwin";

        // 1. Packaged .app/Contents/MacOS/inkade-sidecar
        let macos_dir = base.join("Inkade.app/Contents/MacOS");
        std::fs::create_dir_all(&macos_dir).unwrap();
        let desktop_exe = macos_dir.join(format!("Inkade{ext}"));
        let packaged_sidecar = macos_dir.join(format!("inkade-sidecar{ext}"));
        std::fs::write(&desktop_exe, b"exe").unwrap();
        std::fs::write(&packaged_sidecar, b"sidecar").unwrap();

        let resolved_pkg = resolve_sidecar_binary_path_from(None, &desktop_exe, None, triple, ext)
            .expect("packaged sidecar resolves next to desktop executable");
        assert_eq!(resolved_pkg, packaged_sidecar);

        // 2. Development `src-tauri/binaries/inkade-sidecar-<triple>` fallback
        let dev_manifest = base.join("apps/desktop/src-tauri");
        let dev_binaries = dev_manifest.join("binaries");
        std::fs::create_dir_all(&dev_binaries).unwrap();
        let dev_sidecar = dev_binaries.join(format!("inkade-sidecar-{triple}{ext}"));
        std::fs::write(&dev_sidecar, b"dev-sidecar").unwrap();

        let cargo_deps_exe = base.join("target/debug/deps/inkade_test");
        std::fs::create_dir_all(cargo_deps_exe.parent().unwrap()).unwrap();
        std::fs::write(&cargo_deps_exe, b"test-exe").unwrap();
        let resolved_dev = resolve_sidecar_binary_path_from(
            None,
            &cargo_deps_exe,
            Some(&dev_manifest),
            triple,
            ext,
        )
        .expect("dev binaries/<triple> sidecar resolves");
        assert_eq!(resolved_dev, dev_sidecar);

        // 3. `cargo test` staged `target/debug/inkade-sidecar` (parent of `deps`)
        let staged_test_sidecar = base.join(format!("target/debug/inkade-sidecar{ext}"));
        std::fs::write(&staged_test_sidecar, b"staged").unwrap();
        let resolved_deps_parent = resolve_sidecar_binary_path_from(
            None,
            &cargo_deps_exe,
            Some(&dev_manifest),
            triple,
            ext,
        )
        .expect("deps parent staged sidecar takes precedence over dev binaries");
        assert_eq!(resolved_deps_parent, staged_test_sidecar);

        // 4. Explicit INKADE_SIDECAR_BIN override takes highest priority and fails closed when missing
        let override_bin = base.join("custom-sidecar");
        std::fs::write(&override_bin, b"override").unwrap();
        let resolved_override = resolve_sidecar_binary_path_from(
            Some(override_bin.to_str().unwrap()),
            &desktop_exe,
            Some(&dev_manifest),
            triple,
            ext,
        )
        .expect("INKADE_SIDECAR_BIN override resolves");
        assert_eq!(resolved_override, override_bin);

        let missing_err = resolve_sidecar_binary_path_from(
            Some(base.join("nonexistent-bin").to_str().unwrap()),
            &desktop_exe,
            None,
            triple,
            ext,
        )
        .unwrap_err();
        assert!(missing_err.contains("INKADE_SIDECAR_BIN"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn resolves_web_dist_dir_across_resources_bundle_and_dev_paths() {
        let base = std::env::temp_dir().join(format!(
            "inkade-rs-web-dist-{}-{}",
            std::process::id(),
            generate_sidecar_secret().unwrap()
        ));
        let manifest = base.join("apps/desktop/src-tauri");
        let dev_dist = base.join("apps/web/dist");
        std::fs::create_dir_all(&manifest).unwrap();
        std::fs::create_dir_all(&dev_dist).unwrap();
        std::fs::write(dev_dist.join("index.html"), b"<html></html>").unwrap();

        let dev_resolved = resolve_web_dist_dir_from(None, None, None, Some(&manifest));
        assert_eq!(dev_resolved.as_deref(), Some(dev_dist.as_path()));

        let res_dir = base.join("Resources");
        let res_web_dist = res_dir.join("web-dist");
        std::fs::create_dir_all(&res_web_dist).unwrap();
        std::fs::write(res_web_dist.join("index.html"), b"<html>bundle</html>").unwrap();

        let res_resolved = resolve_web_dist_dir_from(None, None, Some(&res_dir), Some(&manifest));
        assert_eq!(res_resolved.as_deref(), Some(res_web_dist.as_path()));

        let _ = std::fs::remove_dir_all(&base);
    }
}
