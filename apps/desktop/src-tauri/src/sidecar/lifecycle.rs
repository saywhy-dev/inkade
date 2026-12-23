use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::cloud_sync::check_data_dir_cloud_sync_path;
use super::discovery::{resolve_sidecar_binary_path, resolve_web_dist_dir_from};
use super::health::{parse_sidecar_ready_line, send_internal_shutdown_request};
use super::state::{generate_sidecar_secret, SidecarState};
use super::types::{SidecarReadyBeacon, SidecarStatus};
use super::{SIDECAR_READY_TIMEOUT, SIDECAR_SHUTDOWN_TIMEOUT};

#[cfg(windows)]
use super::state::Win32JobHandle;

pub(super) const SIDECAR_EXITED_EVENT: &str = "inkade://sidecar-exited";
const MAX_STDERR_RING_LINES: usize = 64;
const MAX_STDERR_RING_BYTES: usize = 16 * 1024;
const MAX_STDERR_LINE_BYTES: usize = 2048;
const STDERR_TRUNCATION_SUFFIX: &str = "...[truncated]";
const STDERR_DRAIN_WAIT: Duration = Duration::from_millis(200);
const EXIT_EVENT_TAIL_LINES: usize = 20;
const STARTUP_ERROR_TAIL_LINES: usize = 12;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct SidecarExitedEvent {
    pub pid: Option<u32>,
    pub server_instance_id: Option<String>,
    pub exit_code: Option<i32>,
    pub reason: String,
    pub stderr_tail: Vec<String>,
}

#[derive(Debug, Clone)]
struct RunningSidecarMeta {
    server_instance_id: String,
    allow_cloud_sync: bool,
    shutdown_requested: Arc<AtomicBool>,
}

fn active_sidecar_meta() -> &'static Mutex<Option<RunningSidecarMeta>> {
    static ACTIVE: OnceLock<Mutex<Option<RunningSidecarMeta>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

fn set_active_sidecar_meta(meta: RunningSidecarMeta) {
    if let Ok(mut guard) = active_sidecar_meta().lock() {
        *guard = Some(meta);
    }
}

fn read_active_sidecar_allow_cloud_sync(expected_instance_id: Option<&str>) -> Option<bool> {
    let guard = active_sidecar_meta().lock().ok()?;
    let meta = guard.as_ref()?;
    if expected_instance_id.is_some() && expected_instance_id == Some(meta.server_instance_id.as_str())
    {
        return Some(meta.allow_cloud_sync);
    }
    None
}

fn mark_and_clear_active_sidecar_meta(expected_instance_id: Option<&str>) {
    if let Ok(mut guard) = active_sidecar_meta().lock() {
        if let Some(meta) = guard.as_ref() {
            let matches = expected_instance_id.is_none()
                || expected_instance_id == Some(meta.server_instance_id.as_str());
            if matches {
                meta.shutdown_requested.store(true, Ordering::Release);
                *guard = None;
            }
        }
    }
}

fn clear_active_sidecar_meta_if_matches(instance_id: &str) {
    if let Ok(mut guard) = active_sidecar_meta().lock() {
        if guard
            .as_ref()
            .is_some_and(|meta| meta.server_instance_id == instance_id)
        {
            *guard = None;
        }
    }
}

fn truncate_utf8_prefix(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_string();
    }
    let keep = max_bytes.saturating_sub(STDERR_TRUNCATION_SUFFIX.len());
    let mut end = keep;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = String::with_capacity(end + STDERR_TRUNCATION_SUFFIX.len());
    out.push_str(&input[..end]);
    out.push_str(STDERR_TRUNCATION_SUFFIX);
    out
}

#[derive(Debug)]
struct StderrRingBuffer {
    lines: VecDeque<String>,
    total_bytes: usize,
    max_lines: usize,
    max_bytes: usize,
    max_line_bytes: usize,
}

impl StderrRingBuffer {
    fn new(max_lines: usize, max_bytes: usize, max_line_bytes: usize) -> Self {
        Self {
            lines: VecDeque::new(),
            total_bytes: 0,
            max_lines: max_lines.max(1),
            max_bytes: max_bytes.max(1),
            max_line_bytes: max_line_bytes.max(STDERR_TRUNCATION_SUFFIX.len()),
        }
    }

    fn bounded_default() -> Self {
        Self::new(
            MAX_STDERR_RING_LINES,
            MAX_STDERR_RING_BYTES,
            MAX_STDERR_LINE_BYTES,
        )
    }

    fn push_line(&mut self, raw_line: &str) {
        let mut line = truncate_utf8_prefix(raw_line, self.max_line_bytes);
        if line.len() > self.max_bytes {
            line = truncate_utf8_prefix(&line, self.max_bytes);
        }
        let added = line.len();
        self.lines.push_back(line);
        self.total_bytes = self.total_bytes.saturating_add(added);
        while self.lines.len() > self.max_lines
            || (self.lines.len() > 1 && self.total_bytes > self.max_bytes)
        {
            if let Some(evicted) = self.lines.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            }
        }
    }

    fn tail_lines(&self, limit: usize) -> Vec<String> {
        let skip = self.lines.len().saturating_sub(limit);
        self.lines.iter().skip(skip).cloned().collect()
    }
}

#[derive(Clone)]
struct SharedStderrLog {
    inner: Arc<(Mutex<(StderrRingBuffer, bool)>, Condvar)>,
}

impl SharedStderrLog {
    fn new() -> Self {
        Self {
            inner: Arc::new((Mutex::new((StderrRingBuffer::bounded_default(), false)), Condvar::new())),
        }
    }

    fn push_line(&self, line: &str) {
        let (lock, _) = &*self.inner;
        if let Ok(mut guard) = lock.lock() {
            guard.0.push_line(line);
        }
    }

    fn mark_closed(&self) {
        let (lock, cvar) = &*self.inner;
        if let Ok(mut guard) = lock.lock() {
            guard.1 = true;
            cvar.notify_all();
        }
    }

    fn wait_and_tail(&self, wait: Duration, limit: usize) -> Vec<String> {
        let (lock, cvar) = &*self.inner;
        let Ok(guard) = lock.lock() else {
            return Vec::new();
        };
        let guard = match cvar.wait_timeout_while(guard, wait, |state| !state.1) {
            Ok((g, _)) => g,
            Err(poisoned) => poisoned.into_inner().0,
        };
        guard.0.tail_lines(limit)
    }

    fn format_tail_suffix(&self, limit: usize) -> String {
        let tail = self.wait_and_tail(STDERR_DRAIN_WAIT, limit);
        if tail.is_empty() {
            String::new()
        } else {
            format!(" | stderr tail: {}", tail.join("\n"))
        }
    }
}

fn validate_running_sidecar_request_localized(
    current_data_dir: Option<&str>,
    current_allow_cloud_sync: Option<bool>,
    requested_data_dir: &Path,
    requested_allow_cloud_sync: bool,
    zh: bool,
) -> Result<(), String> {
    let Some(running_dir) = current_data_dir else {
        return Err(if zh {
            "本地服务已在运行，但数据目录未知；请先停止后再重启。".to_string()
        } else {
            "Sidecar is already running with an unknown data directory; stop it before restarting."
                .to_string()
        });
    };
    if Path::new(running_dir) != requested_data_dir {
        return Err(if zh {
            format!(
                "本地服务已在运行，当前目录“{running_dir}”与请求目录“{}”不一致；请先停止后再切换 (data_dir)。",
                requested_data_dir.display()
            )
        } else {
            format!(
                "Sidecar is already running with data_dir \"{running_dir}\", which differs from requested \"{}\"; stop it before changing data_dir.",
                requested_data_dir.display()
            )
        });
    }
    let Some(running_allow_cloud_sync) = current_allow_cloud_sync else {
        return Err(if zh {
            "本地服务已在运行，但云盘同步策略未知；请先停止后再重启 (allow_cloud_sync)。"
                .to_string()
        } else {
            "Sidecar is already running with an unknown allow_cloud_sync configuration; stop it before restarting."
                .to_string()
        });
    };
    if running_allow_cloud_sync != requested_allow_cloud_sync {
        return Err(if zh {
            format!(
                "本地服务已在运行，当前云盘策略为 {running_allow_cloud_sync}，与请求的 {requested_allow_cloud_sync} 不一致；请先停止后再修改 (allow_cloud_sync)。"
            )
        } else {
            format!(
                "Sidecar is already running with allow_cloud_sync={running_allow_cloud_sync}, which differs from requested allow_cloud_sync={requested_allow_cloud_sync}; stop it before changing cloud-sync policy."
            )
        });
    }
    Ok(())
}

#[cfg(test)]
fn validate_running_sidecar_request(
    current_data_dir: Option<&str>,
    current_allow_cloud_sync: Option<bool>,
    requested_data_dir: &Path,
    requested_allow_cloud_sync: bool,
) -> Result<(), String> {
    validate_running_sidecar_request_localized(
        current_data_dir,
        current_allow_cloud_sync,
        requested_data_dir,
        requested_allow_cloud_sync,
        false,
    )
}

fn format_cloud_sync_warning(resolved_path: &str, provider: &str, zh: bool) -> String {
    if zh {
        format!(
            "数据目录“{resolved_path}”位于云盘同步文件夹（{provider}）内；SQLite WAL 文件可能损坏。"
        )
    } else {
        format!(
            "Data directory \"{resolved_path}\" is inside cloud-synced storage ({provider}); SQLite WAL files risk corruption."
        )
    }
}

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
        let active_instance = guard.server_instance_id.clone();
        mark_and_clear_active_sidecar_meta(active_instance.as_deref());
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

fn handle_unexpected_stdout_eof(
    app: &AppHandle,
    instance_id: &str,
    shutdown_requested: &AtomicBool,
    stderr_log: &SharedStderrLog,
    reason: &str,
) {
    if shutdown_requested.load(Ordering::Acquire) {
        return;
    }
    let stderr_tail = stderr_log.wait_and_tail(STDERR_DRAIN_WAIT, EXIT_EVENT_TAIL_LINES);
    let Some(state) = app.try_state::<SidecarState>() else {
        return;
    };
    let (should_emit, pid, child_to_reap) = {
        let Ok(mut guard) = state.0.lock() else {
            return;
        };
        if shutdown_requested.load(Ordering::Acquire)
            || !guard.running
            || guard.server_instance_id.as_deref() != Some(instance_id)
        {
            return;
        }
        let pid = guard.pid;
        let child_to_reap = guard.child.take();
        guard.clear_process_state();
        (true, pid, child_to_reap)
    };
    if !should_emit {
        return;
    }
    let exit_code = child_to_reap.and_then(|mut child| match child.try_wait() {
        Ok(Some(status)) => status.code(),
        Ok(None) | Err(_) => {
            let _ = child.kill();
            child.wait().ok().and_then(|status| status.code())
        }
    });
    clear_active_sidecar_meta_if_matches(instance_id);
    let event = SidecarExitedEvent {
        pid,
        server_instance_id: Some(instance_id.to_string()),
        exit_code,
        reason: reason.to_string(),
        stderr_tail,
    };
    eprintln!(
        "Inkade desktop: sidecar exited unexpectedly (pid={:?}, code={:?}, reason={})",
        event.pid, event.exit_code, event.reason
    );
    if let Err(err) = app.emit(SIDECAR_EXITED_EVENT, event) {
        eprintln!("Inkade desktop: failed to emit {SIDECAR_EXITED_EVENT}: {err}");
    }
}

pub(super) fn start_sidecar_inner(
    app: AppHandle,
    state: &SidecarState,
    data_dir: Option<String>,
    allow_cloud_sync: Option<bool>,
) -> Result<SidecarStatus, String> {
    let zh = crate::is_zh_locale();
    let resolved_dir = match data_dir {
        Some(raw) if !raw.trim().is_empty() => validate_data_dir_input(&app, &raw)?,
        _ => resolve_default_data_dir(&app)?,
    };
    let requested_allow_cloud_sync = allow_cloud_sync == Some(true);

    {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| {
                if zh {
                    "本地服务状态锁异常".to_string()
                } else {
                    "Sidecar state mutex poisoned".to_string()
                }
            })?;
        guard.refresh_liveness();
        if guard.running {
            let active_allow =
                read_active_sidecar_allow_cloud_sync(guard.server_instance_id.as_deref());
            validate_running_sidecar_request_localized(
                guard.data_dir.as_deref(),
                active_allow,
                &resolved_dir,
                requested_allow_cloud_sync,
                zh,
            )?;
            return Ok(guard.snapshot());
        }
        mark_and_clear_active_sidecar_meta(None);
    }

    let cloud_verdict = check_data_dir_cloud_sync_path(&resolved_dir);
    let cloud_warning = if cloud_verdict.is_cloud_synced {
        let provider = cloud_verdict
            .provider
            .as_deref()
            .unwrap_or(if zh { "云盘存储" } else { "cloud storage" });
        let warning = format_cloud_sync_warning(&cloud_verdict.resolved_path, provider, zh);
        if !requested_allow_cloud_sync {
            if let Ok(mut guard) = state.0.lock() {
                guard.cloud_sync_warning = Some(warning.clone());
            }
            return Err(warning);
        }
        Some(warning)
    } else {
        None
    };

    std::fs::create_dir_all(&resolved_dir).map_err(|err| {
        if zh {
            format!("创建本地服务数据目录失败：{err}")
        } else {
            format!("Failed to create sidecar data directory: {err}")
        }
    })?;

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

    if requested_allow_cloud_sync {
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
    let stderr_log = SharedStderrLog::new();
    if let Some(stderr) = child.stderr.take() {
        let log_writer = stderr_log.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                log_writer.push_line(&line);
                eprintln!("[inkade-sidecar] {line}");
            }
            log_writer.mark_closed();
        });
    } else {
        stderr_log.mark_closed();
    }

    let shutdown_requested = Arc::new(AtomicBool::new(false));
    let app_for_exit = app.clone();
    let stderr_for_exit = stderr_log.clone();
    let shutdown_for_exit = shutdown_requested.clone();
    let (tx, rx) = mpsc::channel::<Result<SidecarReadyBeacon, String>>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut ready_instance_id: Option<String> = None;
        let mut exit_reason = "stdout_eof".to_string();
        for line_res in reader.lines() {
            match line_res {
                Ok(line) => {
                    if ready_instance_id.is_none() {
                        if let Some(beacon) = parse_sidecar_ready_line(&line) {
                            ready_instance_id = Some(beacon.server_instance_id.clone());
                            let _ = tx.send(Ok(beacon));
                        }
                    }
                }
                Err(err) => {
                    if ready_instance_id.is_none() {
                        let _ = tx.send(Err(format!("Failed reading sidecar stdout: {err}")));
                    } else {
                        exit_reason = format!("stdout_read_error: {err}");
                    }
                    break;
                }
            }
        }
        if let Some(instance_id) = ready_instance_id {
            handle_unexpected_stdout_eof(
                &app_for_exit,
                &instance_id,
                &shutdown_for_exit,
                &stderr_for_exit,
                &exit_reason,
            );
        } else {
            let _ = tx.send(Err(if zh {
                "本地服务在发出就绪信号前关闭了输出流".to_string()
            } else {
                "Inkade sidecar closed stdout before emitting sidecar_ready".to_string()
            }));
        }
    });

    let beacon = match rx.recv_timeout(SIDECAR_READY_TIMEOUT) {
        Ok(Ok(beacon)) => beacon,
        Ok(Err(err)) => {
            shutdown_requested.store(true, Ordering::Release);
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{err}{}", stderr_log.format_tail_suffix(STARTUP_ERROR_TAIL_LINES)));
        }
        Err(_) => {
            shutdown_requested.store(true, Ordering::Release);
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            return Err(if zh {
                format!(
                    "等待本地服务启动就绪超时（{} 秒）{}",
                    SIDECAR_READY_TIMEOUT.as_secs(),
                    stderr_log.format_tail_suffix(STARTUP_ERROR_TAIL_LINES)
                )
            } else {
                format!(
                    "Timed out after {}s waiting for Inkade sidecar readiness{}",
                    SIDECAR_READY_TIMEOUT.as_secs(),
                    stderr_log.format_tail_suffix(STARTUP_ERROR_TAIL_LINES)
                )
            });
        }
    };

    let mut guard = state
        .0
        .lock()
        .map_err(|_| "Sidecar state mutex poisoned".to_string())?;
    set_active_sidecar_meta(RunningSidecarMeta {
        server_instance_id: beacon.server_instance_id.clone(),
        allow_cloud_sync: requested_allow_cloud_sync,
        shutdown_requested,
    });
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_running_sidecar_request_accepts_identical_config() {
        let dir = Path::new("/tmp/inkade-data");
        assert!(
            validate_running_sidecar_request(Some("/tmp/inkade-data"), Some(false), dir, false)
                .is_ok()
        );
        assert!(
            validate_running_sidecar_request(Some("/tmp/inkade-data"), Some(true), dir, true)
                .is_ok()
        );
    }

    #[test]
    fn validate_running_sidecar_request_rejects_mismatched_data_dir_and_cloud_sync() {
        let err_dir = validate_running_sidecar_request(
            Some("/tmp/inkade-a"),
            Some(false),
            Path::new("/tmp/inkade-b"),
            false,
        )
        .expect_err("different data_dir must be rejected");
        assert!(err_dir.contains("data_dir"));

        let err_cloud = validate_running_sidecar_request(
            Some("/tmp/inkade-a"),
            Some(false),
            Path::new("/tmp/inkade-a"),
            true,
        )
        .expect_err("different allow_cloud_sync must be rejected");
        assert!(err_cloud.contains("allow_cloud_sync"));

        let err_missing_dir = validate_running_sidecar_request(
            None,
            Some(false),
            Path::new("/tmp/inkade-a"),
            false,
        )
        .expect_err("missing active data_dir must fail closed");
        assert!(err_missing_dir.contains("unknown data directory"));

        let err_missing_policy = validate_running_sidecar_request(
            Some("/tmp/inkade-a"),
            None,
            Path::new("/tmp/inkade-a"),
            false,
        )
        .expect_err("missing active allow_cloud_sync must fail closed");
        assert!(err_missing_policy.contains("unknown allow_cloud_sync"));
    }

    #[test]
    fn stderr_ring_buffer_bounds_lines_bytes_and_truncates_utf8_safely() {
        let mut line_capped = StderrRingBuffer::new(3, 1024, 64);
        for i in 1..=5 {
            line_capped.push_line(&format!("line-{i}"));
        }
        assert_eq!(line_capped.tail_lines(10), vec!["line-3", "line-4", "line-5"]);
        assert_eq!(line_capped.tail_lines(2), vec!["line-4", "line-5"]);

        let mut byte_capped = StderrRingBuffer::new(10, 20, 64);
        byte_capped.push_line("aaaaaaaaaa"); // 10 bytes
        byte_capped.push_line("bbbbbbbbbb"); // 20 bytes total
        byte_capped.push_line("cccccccccc"); // evicts a...
        assert_eq!(
            byte_capped.tail_lines(10),
            vec!["bbbbbbbbbb", "cccccccccc"]
        );

        let mut utf8_capped = StderrRingBuffer::new(4, 1024, 24);
        utf8_capped.push_line("你好世界你好世界你好世界你好世界");
        let kept = utf8_capped.tail_lines(1);
        assert_eq!(kept.len(), 1);
        assert!(kept[0].len() <= 24);
        assert!(kept[0].ends_with(STDERR_TRUNCATION_SUFFIX));
    }

    #[test]
    fn sidecar_exited_event_serializes_with_camel_case_contract() {
        let event = SidecarExitedEvent {
            pid: Some(4242),
            server_instance_id: Some("srv_123".to_string()),
            exit_code: Some(137),
            reason: "stdout_eof".to_string(),
            stderr_tail: vec!["boom".to_string()],
        };
        let json = serde_json::to_value(&event).expect("event serialization succeeds");
        assert_eq!(json["pid"], 4242);
        assert_eq!(json["serverInstanceId"], "srv_123");
        assert_eq!(json["exitCode"], 137);
        assert_eq!(json["reason"], "stdout_eof");
        assert_eq!(json["stderrTail"], serde_json::json!(["boom"]));
    }

    #[test]
    fn sidecar_lifecycle_errors_localize_for_zh_locale() {
        let err_dir = validate_running_sidecar_request_localized(
            Some("/tmp/inkade-a"),
            Some(false),
            Path::new("/tmp/inkade-b"),
            false,
            true,
        )
        .expect_err("different data_dir must be rejected");
        assert!(err_dir.contains("本地服务已在运行"));
        assert!(err_dir.contains("data_dir"));

        let warning = format_cloud_sync_warning("/tmp/iCloud/inkade", "iCloud", true);
        assert!(warning.contains("云盘同步文件夹"));
        assert!(warning.contains("iCloud"));
    }
}
