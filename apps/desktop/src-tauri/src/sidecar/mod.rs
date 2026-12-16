//! Local Inkade sidecar lifecycle for the Tauri desktop shell.
//!
//! Responsibilities are split by axis of change:
//! - `types`     — serialized IPC payloads
//! - `state`     — synchronized manager/state and secret entropy
//! - `cloud_sync`— cloud-storage detection for the SQLite data directory
//! - `health`    — readiness beacon parsing and graceful shutdown handshake
//! - `discovery` — sidecar binary and web-dist path discovery
//! - `lifecycle` — process spawn, liveness, and shutdown
//! - `commands`  — Tauri command surface

mod cloud_sync;
mod commands;
mod discovery;
mod health;
mod lifecycle;
mod state;
mod types;

use std::time::Duration;

#[allow(unused_imports)]
pub use cloud_sync::{check_data_dir_cloud_sync_path, resolve_path_following_symlinks};
pub use commands::*;
#[allow(unused_imports)]
pub use discovery::{
    resolve_sidecar_binary_path_from, resolve_web_dist_dir_from, sidecar_binary_candidates,
    web_dist_dir_candidates,
};
#[allow(unused_imports)]
pub use health::{
    build_internal_shutdown_http_request, parse_sidecar_ready_line, send_internal_shutdown_request,
};
pub use lifecycle::shutdown_on_exit;
#[allow(unused_imports)]
pub use state::{generate_sidecar_secret, SidecarManager, SidecarState};
#[allow(unused_imports)]
pub use types::{CloudSyncVerdict, SidecarReadyBeacon, SidecarStatus};

pub(super) const SIDECAR_BINARY_NAME: &str = "inkade-sidecar";
pub(super) const SIDECAR_READY_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const SIDECAR_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);
