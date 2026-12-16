use tauri::{AppHandle, Manager, State};

use super::cloud_sync::check_data_dir_cloud_sync_path;
use super::lifecycle::{start_sidecar_inner, stop_sidecar_inner, validate_data_dir_input};
use super::state::SidecarState;
use super::types::{CloudSyncVerdict, SidecarStatus};

/// Cheap filesystem-only probe; stays sync because it never waits on the sidecar process.
#[tauri::command]
pub fn check_data_dir_cloud_sync(
    app: AppHandle,
    data_dir: String,
) -> Result<CloudSyncVerdict, String> {
    let target = validate_data_dir_input(&app, &data_dir)?;
    Ok(check_data_dir_cloud_sync_path(&target))
}

/// Cheap mutex + `try_wait` snapshot; stays sync because it never waits on the sidecar process.
#[tauri::command]
pub fn get_sidecar_status(state: State<'_, SidecarState>) -> Result<SidecarStatus, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
    guard.refresh_liveness();
    Ok(guard.snapshot())
}

/// Starts the local sidecar without freezing the WebView.
///
/// This command waits up to `SIDECAR_READY_TIMEOUT` (15 s) for the readiness beacon and must run
/// off the Tauri event-loop thread: a non-`async` command is executed on the main thread, which
/// blocks repaint and input for the whole wait (macOS beachball / Windows "Not Responding").
#[tauri::command]
pub async fn start_local_sidecar(
    app: AppHandle,
    data_dir: Option<String>,
    allow_cloud_sync: Option<bool>,
) -> Result<SidecarStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SidecarState>();
        start_sidecar_inner(app.clone(), state.inner(), data_dir, allow_cloud_sync)
    })
    .await
    .map_err(|err| format!("Sidecar start task failed: {err}"))?
}

/// Stops the local sidecar without freezing the WebView (waits up to 3 s for child exit).
#[tauri::command]
pub async fn stop_local_sidecar(app: AppHandle) -> Result<SidecarStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SidecarState>();
        stop_sidecar_inner(state.inner())
    })
    .await
    .map_err(|err| format!("Sidecar stop task failed: {err}"))?
}
