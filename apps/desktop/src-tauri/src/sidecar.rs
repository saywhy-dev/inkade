use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Runtime, State};

const SIDECAR_BINARY_NAME: &str = "inkade-sidecar";
const SIDECAR_READY_TIMEOUT: Duration = Duration::from_secs(15);
const SIDECAR_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub running: bool,
    pub url: Option<String>,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub secret: Option<String>,
    pub data_dir: Option<String>,
    pub server_instance_id: Option<String>,
    pub cloud_sync_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncVerdict {
    pub is_cloud_synced: bool,
    pub provider: Option<String>,
    pub resolved_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarReadyBeacon {
    #[serde(rename = "type")]
    pub kind: String,
    pub url: String,
    pub port: u16,
    pub pid: u32,
    pub server_instance_id: String,
}

#[cfg(windows)]
struct Win32JobHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for Win32JobHandle {}

#[cfg(windows)]
impl Drop for Win32JobHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

pub struct SidecarManager {
    pub running: bool,
    pub url: Option<String>,
    pub port: Option<u16>,
    pub pid: Option<u32>,
    pub secret: Option<String>,
    pub data_dir: Option<String>,
    pub server_instance_id: Option<String>,
    pub cloud_sync_warning: Option<String>,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    #[cfg(windows)]
    job_handle: Option<Win32JobHandle>,
}

impl Default for SidecarManager {
    fn default() -> Self {
        Self {
            running: false,
            url: None,
            port: None,
            pid: None,
            secret: None,
            data_dir: None,
            server_instance_id: None,
            cloud_sync_warning: None,
            child: None,
            stdin: None,
            #[cfg(windows)]
            job_handle: None,
        }
    }
}

impl SidecarManager {
    pub fn snapshot(&self) -> SidecarStatus {
        SidecarStatus {
            running: self.running,
            url: self.url.clone(),
            port: self.port,
            pid: self.pid,
            secret: self.secret.clone(),
            data_dir: self.data_dir.clone(),
            server_instance_id: self.server_instance_id.clone(),
            cloud_sync_warning: self.cloud_sync_warning.clone(),
        }
    }

    fn clear_process_state(&mut self) {
        self.running = false;
        self.url = None;
        self.port = None;
        self.pid = None;
        self.secret = None;
        self.server_instance_id = None;
        self.child = None;
        self.stdin = None;
        #[cfg(windows)]
        {
            self.job_handle = None;
        }
    }

    fn refresh_liveness(&mut self) {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    self.clear_process_state();
                }
                Ok(None) => {}
            }
        } else if self.running {
            self.clear_process_state();
        }
    }
}

pub struct SidecarState(pub Mutex<SidecarManager>);

impl Default for SidecarState {
    fn default() -> Self {
        Self(Mutex::new(SidecarManager::default()))
    }
}

/// Generates a 256-bit cryptographically random secret encoded as 64 lowercase hex characters.
pub fn generate_sidecar_secret() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|err| format!("Failed to generate sidecar secret entropy: {err}"))?;
    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

/// Resolves symlinks on the deepest existing ancestor and reattaches remaining path segments.
pub fn resolve_path_following_symlinks(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };

    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = abs.as_path();

    while !cursor.exists() {
        let Some(name) = cursor.file_name() else {
            return abs;
        };
        tail.push(name.to_os_string());
        let Some(parent) = cursor.parent() else {
            return abs;
        };
        cursor = parent;
    }

    let base = std::fs::canonicalize(cursor).unwrap_or_else(|_| cursor.to_path_buf());
    let base_clean = PathBuf::from(strip_windows_verbatim_prefix(&base.to_string_lossy()));
    let mut resolved = base_clean;
    for seg in tail.into_iter().rev() {
        resolved.push(seg);
    }
    resolved
}

fn normalize_segments_lowercase(path: &Path) -> Vec<String> {
    let normalized = path.to_string_lossy().replace('\\', "/");
    normalized
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .collect()
}

fn match_cloud_provider_segments(lower_segments: &[String]) -> Option<&'static str> {
    for (idx, seg) in lower_segments.iter().enumerate() {
        let prev = idx
            .checked_sub(1)
            .and_then(|i| lower_segments.get(i))
            .map(String::as_str)
            .unwrap_or("");
        let next = lower_segments.get(idx + 1).map(String::as_str).unwrap_or("");

        if (seg == "library" && next == "mobile documents")
            || seg.contains("com~apple~clouddocs")
            || seg == "icloud drive"
        {
            return Some("iCloud");
        }

        if seg == "onedrive"
            || seg.starts_with("onedrive - ")
            || seg.starts_with("onedrive-")
            || (prev == "cloudstorage" && seg.starts_with("onedrive"))
        {
            return Some("OneDrive");
        }

        if seg == "dropbox"
            || seg.starts_with("dropbox (")
            || (prev == "cloudstorage" && seg.starts_with("dropbox"))
        {
            return Some("Dropbox");
        }

        if seg == "google drive"
            || seg == "my drive"
            || seg == "googledrive"
            || seg.starts_with("googledrive-")
            || (prev == "cloudstorage" && seg.starts_with("googledrive"))
        {
            return Some("Google Drive");
        }
    }
    None
}

fn has_syncthing_marker(resolved_path: &Path) -> bool {
    let mut cursor = resolved_path;
    while !cursor.exists() {
        match cursor.parent() {
            Some(parent) => cursor = parent,
            None => return false,
        }
    }

    loop {
        if cursor.join(".stfolder").exists() {
            return true;
        }
        match cursor.parent() {
            Some(parent) if parent != cursor => cursor = parent,
            _ => return false,
        }
    }
}

/// Checks whether a candidate data directory (after resolving symlinks) resides inside
/// iCloud, OneDrive, Dropbox, Google Drive, or Syncthing.
pub fn check_data_dir_cloud_sync_path(path: &Path) -> CloudSyncVerdict {
    let resolved = resolve_path_following_symlinks(path);
    let segments = normalize_segments_lowercase(&resolved);
    let resolved_str = resolved.to_string_lossy().into_owned();

    if let Some(provider) = match_cloud_provider_segments(&segments) {
        return CloudSyncVerdict {
            is_cloud_synced: true,
            provider: Some(provider.to_string()),
            resolved_path: resolved_str,
        };
    }

    if has_syncthing_marker(&resolved) {
        return CloudSyncVerdict {
            is_cloud_synced: true,
            provider: Some("Syncthing".to_string()),
            resolved_path: resolved_str,
        };
    }

    CloudSyncVerdict {
        is_cloud_synced: false,
        provider: None,
        resolved_path: resolved_str,
    }
}

/// Parses a single stdout JSON line emitted by the Inkade Sidecar on readiness.
pub fn parse_sidecar_ready_line(line: &str) -> Option<SidecarReadyBeacon> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let beacon: SidecarReadyBeacon = serde_json::from_str(trimmed).ok()?;
    if beacon.kind != "sidecar_ready"
        || beacon.port == 0
        || beacon.pid == 0
        || beacon.server_instance_id.trim().is_empty()
        || !beacon.url.starts_with("http://127.0.0.1:")
    {
        return None;
    }
    Some(beacon)
}

pub fn build_internal_shutdown_http_request(port: u16, secret: &str) -> String {
    format!(
        "POST /internal/shutdown HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         X-Inkade-Sidecar-Secret: {secret}\r\n\
         Content-Length: 0\r\n\
         Connection: close\r\n\r\n"
    )
}

pub fn send_internal_shutdown_request(port: u16, secret: &str) -> Result<u16, String> {
    let addr: SocketAddr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500))
        .map_err(|err| format!("Failed to connect to sidecar shutdown endpoint: {err}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1000)));

    let req = build_internal_shutdown_http_request(port, secret);
    stream
        .write_all(req.as_bytes())
        .map_err(|err| format!("Failed to write shutdown HTTP request: {err}"))?;
    let _ = stream.flush();

    let mut buf = [0u8; 256];
    let n = stream
        .read(&mut buf)
        .map_err(|err| format!("Failed to read shutdown HTTP response: {err}"))?;
    let response_head = String::from_utf8_lossy(&buf[..n]);
    let status = response_head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| format!("Malformed shutdown HTTP response: {response_head}"))?;

    Ok(status)
}

fn current_target_triple() -> &'static str {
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

fn resolve_sidecar_binary_path() -> Result<PathBuf, String> {
    if let Ok(override_path) = std::env::var("INKADE_SIDECAR_BIN") {
        let trimmed = override_path.trim();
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

    let exe_path = std::env::current_exe()
        .map_err(|err| format!("Failed to locate desktop executable directory: {err}"))?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "Desktop executable has no parent directory".to_string())?;

    let ext = if cfg!(windows) { ".exe" } else { "" };
    let triple = current_target_triple();

    let mut candidates = vec![
        exe_dir.join(format!("{SIDECAR_BINARY_NAME}{ext}")),
        exe_dir
            .join("binaries")
            .join(format!("{SIDECAR_BINARY_NAME}{ext}")),
    ];
    if !triple.is_empty() {
        candidates.push(exe_dir.join(format!("{SIDECAR_BINARY_NAME}-{triple}{ext}")));
        candidates.push(
            exe_dir
                .join("binaries")
                .join(format!("{SIDECAR_BINARY_NAME}-{triple}{ext}")),
        );
    }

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

fn resolve_default_data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|err| format!("Failed to resolve app local data dir: {err}"))?;
    Ok(base.join("inkade-data"))
}

fn validate_non_empty_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("dataDir must not be empty".to_string());
    }
    let p = PathBuf::from(trimmed);
    if p.components().any(|c| matches!(c, Component::ParentDir)) && !p.is_absolute() {
        return Err("Relative dataDir must not traverse parent directories".to_string());
    }
    Ok(p)
}

fn stop_sidecar_inner(state: &SidecarState) -> Result<SidecarStatus, String> {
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

#[tauri::command]
pub fn check_data_dir_cloud_sync(data_dir: String) -> Result<CloudSyncVerdict, String> {
    let target = validate_non_empty_path(&data_dir)?;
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
        Some(raw) if !raw.trim().is_empty() => validate_non_empty_path(&raw)?,
        _ => resolve_default_data_dir(&app)?,
    };

    let cloud_verdict = check_data_dir_cloud_sync_path(&resolved_dir);
    let cloud_warning = if cloud_verdict.is_cloud_synced {
        let provider = cloud_verdict
            .provider
            .as_deref()
            .unwrap_or("cloud storage");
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
        .env("INKADE_SIDECAR_SECRET", &secret)
        .env("INKADE_SANDBOX_SAME_SITE", "true")
        .env("INKADE_LOCAL_AUTO_AUTH", "true")
        .env("INKADE_DATA_DIR", &data_dir_str)
        .env("INKADE_DB_PATH", &db_path_str);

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

#[tauri::command]
pub fn stop_local_sidecar(state: State<'_, SidecarState>) -> Result<SidecarStatus, String> {
    stop_sidecar_inner(state.inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufRead;
    use std::net::TcpListener;

    #[test]
    fn secret_generation_has_256_bit_hex_entropy() {
        let s1 = generate_sidecar_secret().expect("secret generation succeeds");
        let s2 = generate_sidecar_secret().expect("secret generation succeeds");
        assert_eq!(s1.len(), 64);
        assert_eq!(s2.len(), 64);
        assert!(s1
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(s1, s2);
    }

    #[test]
    fn cloud_drive_detector_catches_all_providers_and_symlinks() {
        let icloud = check_data_dir_cloud_sync_path(Path::new(
            "/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/Inkade",
        ));
        assert!(icloud.is_cloud_synced);
        assert_eq!(icloud.provider.as_deref(), Some("iCloud"));

        let onedrive = check_data_dir_cloud_sync_path(Path::new(
            "/Users/alice/OneDrive - Contoso/Documents/Inkade",
        ));
        assert!(onedrive.is_cloud_synced);
        assert_eq!(onedrive.provider.as_deref(), Some("OneDrive"));

        let dropbox = check_data_dir_cloud_sync_path(Path::new("/Users/alice/Dropbox/Inkade"));
        assert!(dropbox.is_cloud_synced);
        assert_eq!(dropbox.provider.as_deref(), Some("Dropbox"));

        let gdrive = check_data_dir_cloud_sync_path(Path::new(
            "/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com/My Drive/Inkade",
        ));
        assert!(gdrive.is_cloud_synced);
        assert_eq!(gdrive.provider.as_deref(), Some("Google Drive"));

        let base = std::env::temp_dir().join(format!(
            "inkade-rs-cloud-test-{}-{}",
            std::process::id(),
            generate_sidecar_secret().unwrap()
        ));
        let syncthing_root = base.join("sync-folder");
        std::fs::create_dir_all(syncthing_root.join(".stfolder")).unwrap();
        let syncthing_nested = syncthing_root.join("notes/inkade-data");
        let syncthing_verdict = check_data_dir_cloud_sync_path(&syncthing_nested);
        assert!(syncthing_verdict.is_cloud_synced);
        assert_eq!(syncthing_verdict.provider.as_deref(), Some("Syncthing"));

        let local_safe = base.join("local-only/inkade-data");
        std::fs::create_dir_all(&local_safe).unwrap();
        let safe_verdict = check_data_dir_cloud_sync_path(&local_safe);
        assert!(!safe_verdict.is_cloud_synced);
        assert_eq!(safe_verdict.provider, None);

        #[cfg(unix)]
        {
            let dropbox_target = base.join("Dropbox/vault");
            std::fs::create_dir_all(&dropbox_target).unwrap();
            let symlink_path = base.join("innocent-local-link");
            std::os::unix::fs::symlink(&dropbox_target, &symlink_path).unwrap();
            let sym_verdict = check_data_dir_cloud_sync_path(&symlink_path.join("child"));
            assert!(sym_verdict.is_cloud_synced);
            assert_eq!(sym_verdict.provider.as_deref(), Some("Dropbox"));
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sidecar_ready_json_parsing_validates_fields() {
        let valid = r#"{"type":"sidecar_ready","url":"http://127.0.0.1:3456","port":3456,"pid":4242,"serverInstanceId":"srv_01ABC"}"#;
        let parsed = parse_sidecar_ready_line(valid).expect("valid ready beacon parses");
        assert_eq!(parsed.url, "http://127.0.0.1:3456");
        assert_eq!(parsed.port, 3456);
        assert_eq!(parsed.pid, 4242);
        assert_eq!(parsed.server_instance_id, "srv_01ABC");

        assert!(parse_sidecar_ready_line(r#"{"level":30,"msg":"hello"}"#).is_none());
        assert!(parse_sidecar_ready_line(
            r#"{"type":"sidecar_ready","url":"http://0.0.0.0:3456","port":3456,"pid":1,"serverInstanceId":"srv_1"}"#
        ).is_none());
        assert!(parse_sidecar_ready_line("not json").is_none());
    }

    #[test]
    fn send_internal_shutdown_request_sends_secret_header() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock shutdown listener");
        let port = listener.local_addr().unwrap().port();
        let expected_secret = "a".repeat(64);

        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut lines = Vec::new();
            loop {
                let mut line = String::new();
                let n = reader.read_line(&mut line).unwrap();
                if n == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                lines.push(line.trim_end().to_string());
            }
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}",
                )
                .unwrap();
            lines
        });

        let status = send_internal_shutdown_request(port, &expected_secret)
            .expect("shutdown HTTP request succeeds");
        assert_eq!(status, 200);

        let req_lines = handle.join().unwrap();
        assert_eq!(
            req_lines.first().map(String::as_str),
            Some("POST /internal/shutdown HTTP/1.1")
        );
        assert!(req_lines
            .iter()
            .any(|l| l.eq_ignore_ascii_case(&format!("X-Inkade-Sidecar-Secret: {expected_secret}"))));
    }
}
