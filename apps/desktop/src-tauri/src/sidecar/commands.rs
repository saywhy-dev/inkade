use tauri::{AppHandle, State};

use super::cloud_sync::check_data_dir_cloud_sync_path;
use super::lifecycle::{start_sidecar_inner, stop_sidecar_inner, validate_data_dir_input};
use super::state::SidecarState;
use super::types::{CloudSyncVerdict, SidecarStatus};

#[tauri::command]
pub fn check_data_dir_cloud_sync(
    app: AppHandle,
    data_dir: String,
) -> Result<CloudSyncVerdict, String> {
    let target = validate_data_dir_input(&app, &data_dir)?;
    Ok(check_data_dir_cloud_sync_path(&target))
}

#[tauri::command]
pub fn get_sidecar_status(state: State<'_, SidecarState>) -> Result<SidecarStatus, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
    guard.refresh_liveness();
    Ok(guard.snapshot())
}

#[tauri::command]
pub fn start_local_sidecar(
    app: AppHandle,
    state: State<'_, SidecarState>,
    data_dir: Option<String>,
    allow_cloud_sync: Option<bool>,
) -> Result<SidecarStatus, String> {
    start_sidecar_inner(app, state.inner(), data_dir, allow_cloud_sync)
}

#[tauri::command]
pub fn stop_local_sidecar(state: State<'_, SidecarState>) -> Result<SidecarStatus, String> {
    stop_sidecar_inner(state.inner())
}
