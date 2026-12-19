//! Native folder picking for desktop-owned paths (Markdown mirror target, local note folder).
//!
//! The WebView can never read an absolute directory from a browser file input, so the desktop
//! shell owns this one job: show the OS picker and hand back exactly what the user chose.
//! Nothing here invents a path — a cancelled dialog resolves to `None`.

use tauri_plugin_dialog::DialogExt;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedDirectory {
    pub path: String,
    pub handle: String,
}

/// Opens the host's native folder picker and returns the chosen canonical directory together with
/// a session-scoped handle that `mirror_authorize_root` accepts.
///
/// Runs as an async command so it executes off the main thread: the underlying dialog helper
/// documents that its blocking form must never run on the event-loop thread.
#[tauri::command]
pub async fn pick_directory(
    app: tauri::AppHandle,
    mirror_state: tauri::State<'_, crate::mirror_fs::MirrorFsState>,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<PickedDirectory>, String> {
    let mut builder = app.dialog().file();

    if let Some(title) = title.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        builder = builder.set_title(title);
    }
    if let Some(default_path) = default_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        builder = builder.set_directory(default_path);
    }

    let Some(folder) = builder.blocking_pick_folder() else {
        return Ok(None);
    };
    let (path, handle) =
        crate::mirror_fs::issue_picker_handle(mirror_state.inner(), &folder.to_string())?;
    Ok(Some(PickedDirectory { path, handle }))
}
