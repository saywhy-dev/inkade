//! Authorized, confined filesystem access for the real desktop Markdown mirror.
//!
//! The renderer can only reach an absolute path that is contained in a root it explicitly
//! authorized for this session. Files are never written or deleted by the Web/browser mirror
//! path; this module is the only host-side directory writer.

mod policy;
#[cfg(any(test, not(unix)))]
mod portable_ops;
#[cfg(test)]
mod tests;
#[cfg(unix)]
mod unix_ops;

use std::path::PathBuf;
use std::sync::Mutex;

pub(crate) const MAX_PICKER_HANDLES: usize = 32;
pub(crate) const MAX_AUTHORIZED_ROOTS: usize = 16;

#[derive(Default)]
pub struct MirrorFsState {
    pub(crate) roots: Mutex<Vec<PathBuf>>,
    pub(crate) picker_handles: Mutex<Vec<(String, PathBuf)>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum PathKind {
    File,
    Directory,
}

pub use policy::{clear_authorized_state, issue_picker_handle};

#[cfg(unix)]
use unix_ops::{
    mirror_mkdir_inner, mirror_read_file_inner, mirror_rename_inner, mirror_unlink_inner,
    mirror_write_file_inner,
};
#[cfg(not(unix))]
use portable_ops::{
    mirror_mkdir_inner, mirror_read_file_inner, mirror_rename_inner, mirror_unlink_inner,
    mirror_write_file_inner,
};

/// Pins a directory returned by the native folder picker as an authorized mirror root.
#[tauri::command]
pub fn mirror_authorize_root(
    state: tauri::State<'_, MirrorFsState>,
    handle: String,
) -> Result<String, String> {
    policy::authorize_root_with_handle(state.inner(), &handle)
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
