//! Native folder picking for desktop-owned paths (Markdown mirror target, local note folder).
//!
//! The WebView can never read an absolute directory from a browser file input, so the desktop
//! shell owns this one job: show the OS picker and hand back exactly what the user chose.
//! Nothing here invents a path — a cancelled dialog resolves to `None`.

use tauri_plugin_dialog::DialogExt;

/// Opens the host's native folder picker and returns the chosen absolute path.
///
/// Runs as an async command so it executes off the main thread: the underlying dialog helper
/// documents that its blocking form must never run on the event-loop thread.
#[tauri::command]
pub async fn pick_directory(
    app: tauri::AppHandle,
    title: Option<String>,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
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

    Ok(builder
        .blocking_pick_folder()
        .map(|folder| folder.to_string()))
}
