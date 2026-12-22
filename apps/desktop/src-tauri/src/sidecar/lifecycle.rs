use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime};

use super::cloud_sync::check_data_dir_cloud_sync_path;
use super::discovery::{resolve_sidecar_binary_path, resolve_web_dist_dir_from};
use super::health::{parse_sidecar_ready_line, send_internal_shutdown_request};
use super::state::{generate_sidecar_secret, SidecarState};
use super::types::{SidecarReadyBeacon, SidecarStatus};
use super::{SIDECAR_READY_TIMEOUT, SIDECAR_SHUTDOWN_TIMEOUT};

#[cfg(windows)]
use super::state::Win32JobHandle;

#[cfg(windows)]
fn assign_child_to_kill_on_close_job(pid: u32) -> Result<Win32JobHandle, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err("CreateJobObjectW failed for Windows sidecar".to_string());
        }
        let job_guard = Win32JobHandle(job);

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok_info = SetInformationJobObject(
            job_guard.0,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok_info == 0 {
            return Err("SetInformationJobObject(KILL_ON_JOB_CLOSE) failed".to_string());
        }

        let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid);
        if proc_handle.is_null() {
            return Err(format!("OpenProcess failed for sidecar PID {pid}"));
        }
        let ok_assign = AssignProcessToJobObject(job_guard.0, proc_handle);
        CloseHandle(proc_handle);
        if ok_assign == 0 {
            return Err(format!(
                "AssignProcessToJobObject failed for sidecar PID {pid}"
            ));
        }

        Ok(job_guard)
    }
}

fn resolve_allowed_data_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|err| format!("Failed to resolve app local data dir: {err}"))
}

fn resolve_default_data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(resolve_allowed_data_root(app)?.join("inkade-data"))
}

fn allowed_data_root_env_override() -> Option<PathBuf> {
    std::env::var("INKADE_ALLOWED_DATA_ROOT")
        .ok()
        .map(|raw| PathBuf::from(raw.trim()))
        .filter(|path| !path.as_os_str().is_empty())
}

pub(super) fn validate_data_dir_input<R: Runtime>(
    app: &AppHandle<R>,
    raw: &str,
) -> Result<PathBuf, String> {
    let allow_root = resolve_allowed_data_root(app)?;
    crate::ipc_allowlist::validate_allowed_data_dir_from(
        raw,
        &allow_root,
        allowed_data_root_env_override(),
    )
}

pub(super) fn stop_sidecar_inner(state: &SidecarState) -> Result<SidecarStatus, String> {
    #[cfg(windows)]
    let mut job_handle: Option<Win32JobHandle> = None;

    let (port, secret, mut child, stdin) = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
        guard.refresh_liveness();
        if !guard.running && guard.child.is_none() {
            return Ok(guard.snapshot());
        }
        let port = guard.port;
        let secret = guard.secret.clone();
        let child = guard.child.take();
        let stdin = guard.stdin.take();
        #[cfg(windows)]
        {
            job_handle = guard.job_handle.take();
        }
        guard.clear_process_state();
        (port, secret, child, stdin)
    };

    if let (Some(p), Some(sec)) = (port, secret.as_deref()) {
        let _ = send_internal_shutdown_request(p, sec);
    }

    // Close piped stdin to trigger the sidecar stdin EOF watchdog fallback.
    drop(stdin);

    if let Some(mut child_proc) = child.take() {
        let deadline = Instant::now() + SIDECAR_SHUTDOWN_TIMEOUT;
        let mut exited = false;
        while Instant::now() < deadline {
            match child_proc.try_wait() {
                Ok(Some(_)) => {
                    exited = true;
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => break,
            }
        }
        if !exited {
            let _ = child_proc.kill();
            let _ = child_proc.wait();
        }
    }

    #[cfg(windows)]
    drop(job_handle);

    let guard = state
        .0
        .lock()
        .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
    Ok(guard.snapshot())
}

pub fn shutdown_on_exit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<SidecarState>() {
        if let Err(err) = stop_sidecar_inner(state.inner()) {
            eprintln!("Inkade desktop: sidecar shutdown failed on exit: {err}");
        }
    }
}

pub(super) fn start_sidecar_inner(
    app: AppHandle,
    state: &SidecarState,
    data_dir: Option<String>,
    allow_cloud_sync: Option<bool>,
) -> Result<SidecarStatus, String> {
    {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
        guard.refresh_liveness();
        if guard.running {
            return Ok(guard.snapshot());
        }
    }

    let resolved_dir = match data_dir {
        Some(raw) if !raw.trim().is_empty() => validate_data_dir_input(&app, &raw)?,
        _ => resolve_default_data_dir(&app)?,
    };

    let cloud_verdict = check_data_dir_cloud_sync_path(&resolved_dir);
    let cloud_warning = if cloud_verdict.is_cloud_synced {
        let provider = cloud_verdict.provider.as_deref().unwrap_or("cloud storage");
        let warning = format!(
            "Data directory \"{}\" is inside cloud-synced storage ({provider}); SQLite WAL files risk corruption.",
            cloud_verdict.resolved_path
        );
        if allow_cloud_sync != Some(true) {
            if let Ok(mut guard) = state.0.lock() {
                guard.cloud_sync_warning = Some(warning.clone());
            }
            return Err(warning);
        }
        Some(warning)
    } else {
        None
    };

    std::fs::create_dir_all(&resolved_dir)
        .map_err(|err| format!("Failed to create sidecar data directory: {err}"))?;

    let bin_path = resolve_sidecar_binary_path()?;
    let env_web_dist = std::env::var("INKADE_WEB_DIST_DIR").ok();
    let exe_path_for_web = std::env::current_exe().ok();
    let exe_dir_for_web = exe_path_for_web.as_deref().and_then(Path::parent);
    let resource_dir_for_web = app.path().resource_dir().ok();
    let web_dist_dir = resolve_web_dist_dir_from(
        env_web_dist.as_deref(),
        exe_dir_for_web,
        resource_dir_for_web.as_deref(),
        Some(Path::new(env!("CARGO_MANIFEST_DIR"))),
    );
    let secret = generate_sidecar_secret()?;
    let data_dir_str = resolved_dir.to_string_lossy().into_owned();
    let db_path_str = resolved_dir
        .join("inkade.db")
        .to_string_lossy()
        .into_owned();

    let mut cmd = Command::new(&bin_path);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("INKADE_SIDECAR_MODE", "true")
        .env("HOST", "127.0.0.1")
        .env("INKADE_SIDECAR_SECRET", &secret)
        .env("INKADE_SANDBOX_SAME_SITE", "true")
        .env("INKADE_LOCAL_AUTO_AUTH", "true")
        .env("INKADE_DATA_DIR", &data_dir_str)
        .env("INKADE_DB_PATH", &db_path_str)
        // Defence in depth: the sidecar already forces `embedded` + no worker secret in Rust
        // and TypeScript, but the child must never inherit these from the desktop host either.
        .env_remove("INKADE_WORKER_MODE")
        .env_remove("INKADE_WORKER_SECRET");

    if let Some(ref web_dist) = web_dist_dir {
        cmd.env("INKADE_WEB_DIST_DIR", web_dist);
    }

    if allow_cloud_sync == Some(true) {
        cmd.env("INKADE_ALLOW_CLOUD_SYNC_DIR", "true");
    }

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed to spawn Inkade sidecar binary: {err}"))?;

    #[cfg(windows)]
    let job_handle = match assign_child_to_kill_on_close_job(child.id()) {
        Ok(job) => Some(job),
        Err(err) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
    };

    let stdin = child.stdin.take();
    let stdout = child.stdout.take().ok_or_else(|| {
        let _ = child.kill();
        let _ = child.wait();
        "Failed to capture Inkade sidecar stdout".to_string()
    })?;
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                eprintln!("[inkade-sidecar] {line}");
            }
        });
    }

    let (tx, rx) = mpsc::channel::<Result<SidecarReadyBeacon, String>>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut ready_sent = false;
        for line_res in reader.lines() {
            match line_res {
                Ok(line) => {
                    if !ready_sent {
                        if let Some(beacon) = parse_sidecar_ready_line(&line) {
                            ready_sent = true;
                            let _ = tx.send(Ok(beacon));
                        }
                    }
                }
                Err(err) => {
                    if !ready_sent {
                        let _ = tx.send(Err(format!("Failed reading sidecar stdout: {err}")));
                    }
                    break;
                }
            }
        }
        if !ready_sent {
            let _ = tx.send(Err(
                "Inkade sidecar closed stdout before emitting sidecar_ready".to_string(),
            ));
        }
    });

    let beacon = match rx.recv_timeout(SIDECAR_READY_TIMEOUT) {
        Ok(Ok(beacon)) => beacon,
        Ok(Err(err)) => {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
        Err(_) => {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "Timed out after {}s waiting for Inkade sidecar readiness",
                SIDECAR_READY_TIMEOUT.as_secs()
            ));
        }
    };

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
    guard.running = true;
    guard.url = Some(beacon.url);
    guard.port = Some(beacon.port);
    guard.pid = Some(beacon.pid);
    guard.secret = Some(secret);
    guard.data_dir = Some(data_dir_str);
    guard.server_instance_id = Some(beacon.server_instance_id);
    guard.cloud_sync_warning = cloud_warning;
    guard.child = Some(child);
    guard.stdin = stdin;
    #[cfg(windows)]
    {
        guard.job_handle = job_handle;
    }

    Ok(guard.snapshot())
}
