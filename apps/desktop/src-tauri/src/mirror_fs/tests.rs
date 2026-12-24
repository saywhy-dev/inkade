use super::policy::{
    authorize_root_with_handle, clear_authorized_state, errno_code, is_within_any_root,
    issue_picker_handle, normalize_lexical, resolve_user_path,
};
use super::portable_ops::{open_regular_file_read, open_regular_file_write};
#[cfg(unix)]
use super::unix_ops::{
    mirror_mkdir_inner, mirror_read_file_inner, mirror_rename_inner, mirror_unlink_inner,
    mirror_write_file_inner, unlink_regular_file_at, walk_dir_chain_fd,
};
#[cfg(not(unix))]
use super::portable_ops::{
    mirror_mkdir_inner, mirror_read_file_inner, mirror_rename_inner, mirror_unlink_inner,
    mirror_write_file_inner,
};
use super::{MirrorFsState, MAX_AUTHORIZED_ROOTS, MAX_PICKER_HANDLES};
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

    let picked_link = base.join("picked-symlink");
    symlink(&outside, &picked_link).unwrap();
    assert!(issue_picker_handle(&state, picked_link.to_str().unwrap()).is_err());

    let outside_secret = outside.join("secret.md");
    fs::write(&outside_secret, "TOP_SECRET").unwrap();
    let escaping_file = root.join("escape-file.md");
    symlink(&outside_secret, &escaping_file).unwrap();
    assert!(mirror_read_file_inner(&state, escaping_file.to_str().unwrap()).is_err());
    assert!(mirror_write_file_inner(&state, escaping_file.to_str().unwrap(), "PWN").is_err());
    assert!(mirror_unlink_inner(&state, escaping_file.to_str().unwrap()).is_err());
    assert_eq!(fs::read_to_string(&outside_secret).unwrap(), "TOP_SECRET");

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

    let dangling_file_target = outside.join("should-never-exist.md");
    let dangling_file = root.join("dangling-file.md");
    symlink(&dangling_file_target, &dangling_file).unwrap();
    assert!(!dangling_file.exists());
    assert!(mirror_read_file_inner(&state, dangling_file.to_str().unwrap()).is_err());
    assert!(mirror_write_file_inner(&state, dangling_file.to_str().unwrap(), "PWN").is_err());
    assert!(mirror_unlink_inner(&state, dangling_file.to_str().unwrap()).is_err());
    assert!(!dangling_file_target.exists());
    assert!(fs::symlink_metadata(&dangling_file).is_ok());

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

    let real_note = root.join("real.md");
    fs::write(&real_note, "REAL").unwrap();
    let internal_link = root.join("alias.md");
    symlink(&real_note, &internal_link).unwrap();
    assert!(mirror_read_file_inner(&state, internal_link.to_str().unwrap()).is_err());
    assert!(mirror_write_file_inner(&state, internal_link.to_str().unwrap(), "PWN").is_err());
    assert!(mirror_unlink_inner(&state, internal_link.to_str().unwrap()).is_err());
    assert_eq!(fs::read_to_string(&real_note).unwrap(), "REAL");

    assert!(mirror_read_file_inner(
        &state,
        root.join("escape-dir/../real.md").to_str().unwrap()
    )
    .is_err());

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

    assert_eq!(mirror_read_file_inner(&state, deep_str).unwrap(), None);
    mirror_unlink_inner(&state, deep_str).unwrap();

    mirror_write_file_inner(&state, deep_str, "long content 1234567890").unwrap();
    mirror_write_file_inner(&state, deep_str, "short").unwrap();
    assert_eq!(mirror_read_file_inner(&state, deep_str).unwrap(), Some("short".to_string()));

    let segs = ["a", "b", "c"].map(std::ffi::OsString::from);
    let pinned_parent = walk_dir_chain_fd(&root, &segs, false)
        .unwrap()
        .expect("parent dirfd must exist");
    let real_a = root.join("a");
    let moved_a = base.join("moved-a");
    fs::rename(&real_a, &moved_a).unwrap();
    symlink(&outside, &real_a).unwrap();
    let outside_note = outside.join("note.md");
    fs::write(&outside_note, "OUTSIDE_KEEP").unwrap();

    unlink_regular_file_at(&pinned_parent, OsStr::new("note.md"), &deep_file).unwrap();
    assert!(!moved_a.join("b/c/note.md").exists());
    assert_eq!(fs::read_to_string(&outside_note).unwrap(), "OUTSIDE_KEEP");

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

    // Missing source must fail ENOENT before creating any missing target parent directory.
    let missing_src = root.join("does-not-exist.md");
    let uncreated_target_dir = root.join("should-not-be-created/sub");
    let uncreated_target = uncreated_target_dir.join("out.md");
    let err = mirror_rename_inner(
        &state,
        missing_src.to_str().unwrap(),
        uncreated_target.to_str().unwrap(),
    )
    .unwrap_err();
    assert!(err.starts_with("ENOENT:"), "unexpected error: {err}");
    assert!(!root.join("should-not-be-created").exists());

    let _ = fs::remove_dir_all(&base);
}

#[cfg(unix)]
#[test]
fn mirror_write_file_is_atomic_under_concurrent_writers_and_rejects_leaf_symlink_dir_fifo() {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::symlink;
    use std::sync::atomic::{AtomicBool, Ordering};

    let (base, root, outside, state) = authorized_fixture("atomic-write");
    let nested_dir = root.join("concurrent");
    let target = nested_dir.join("note.md");
    let target_str = target.to_str().unwrap();

    let payload_ab = format!("{}{}", "A".repeat(49_152), "B".repeat(16_384));
    let payload_c = "C".repeat(65_536);
    mirror_write_file_inner(&state, target_str, &payload_c).unwrap();

    let done = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let done_ref = &done;
        let state_ref = &state;
        let ab_ref = &payload_ab;
        let c_ref = &payload_c;
        let reader = scope.spawn(move || {
            let mut reads = 0usize;
            while !done_ref.load(Ordering::Acquire) {
                let data = mirror_read_file_inner(state_ref, target_str)
                    .expect("concurrent read must succeed")
                    .expect("target must never disappear during atomic replace");
                assert!(
                    data == *ab_ref || data == *c_ref,
                    "observed torn write of length {}",
                    data.len()
                );
                reads += 1;
            }
            reads
        });

        let mut writers = Vec::new();
        for tid in 0..8usize {
            let payload = if tid % 2 == 0 { ab_ref } else { c_ref };
            writers.push(scope.spawn(move || {
                for _ in 0..40 {
                    mirror_write_file_inner(state_ref, target_str, payload)
                        .expect("concurrent atomic write must succeed");
                }
            }));
        }
        for w in writers {
            w.join().unwrap();
        }
        done.store(true, Ordering::Release);
        let _ = reader.join().unwrap();
    });

    let final_data = mirror_read_file_inner(&state, target_str).unwrap().unwrap();
    assert!(final_data == payload_ab || final_data == payload_c);
    let entries: Vec<_> = fs::read_dir(&nested_dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(entries, vec!["note.md".to_string()]);

    // Verify existing symlink/dir/FIFO rejection contracts remain intact.
    let outside_file = outside.join("keep.md");
    fs::write(&outside_file, "SAFE").unwrap();
    let link = root.join("leaf-link.md");
    symlink(&outside_file, &link).unwrap();
    assert!(mirror_write_file_inner(&state, link.to_str().unwrap(), "PWN")
        .unwrap_err()
        .starts_with("EACCES:"));
    assert_eq!(fs::read_to_string(&outside_file).unwrap(), "SAFE");

    let dir_target = root.join("a-dir");
    mirror_mkdir_inner(&state, dir_target.to_str().unwrap()).unwrap();
    assert!(mirror_write_file_inner(&state, dir_target.to_str().unwrap(), "PWN")
        .unwrap_err()
        .starts_with("EISDIR:"));

    let fifo = root.join("a-fifo.md");
    let c_fifo = CString::new(fifo.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0);
    assert!(mirror_write_file_inner(&state, fifo.to_str().unwrap(), "PWN").is_err());

    let _ = fs::remove_dir_all(&base);
}
