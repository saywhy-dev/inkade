mod dialog;
mod ipc_allowlist;
mod mirror_fs;
mod sidecar;

use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use std::time::Duration;
use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, Runtime, State, WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const MAIN_WINDOW_LABEL: &str = "main";
#[cfg(target_os = "macos")]
const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";
const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+Space";
const TRAY_ID: &str = "inkade-tray";
const TRAY_MENU_SHOW: &str = "tray_show_main";
const TRAY_MENU_CAPTURE: &str = "tray_quick_capture";
const TRAY_MENU_WAITING: &str = "tray_waiting_status";
const TRAY_MENU_QUIT: &str = "tray_quit";
const TRAY_WAITING_DEEP_LINK: &str = "/inbox?tab=exceptions";
const PREPARE_QUIT_EVENT: &str = "inkade://prepare-quit";
const SHORTCUT_CONFLICT_EVENT: &str = "inkade://shortcut-conflict";
const MENU_ACTION_EVENT: &str = "inkade://menu-action";
const QUIT_FLUSH_TIMEOUT: Duration = Duration::from_millis(2500);
#[cfg(any(target_os = "macos", test))]
const MENU_PREFERENCES: &str = "menu_preferences";
#[cfg(any(target_os = "macos", test))]
const MENU_QUICK_CAPTURE: &str = "menu_quick_capture";
#[cfg(any(target_os = "macos", test))]
const MENU_CLOSE_TAB_OR_WINDOW: &str = "menu_close_tab_or_window";
#[cfg(any(target_os = "macos", test))]
const MENU_COMMAND_PALETTE: &str = "menu_command_palette";
#[cfg(any(target_os = "macos", test))]
const MENU_TOGGLE_SIDEBAR: &str = "menu_toggle_sidebar";
#[cfg(any(target_os = "macos", test))]
const MENU_QUIT: &str = "menu_quit";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DesktopLocale {
    ZhCn,
    EnUs,
}

fn detect_desktop_locale_from_env(vars: &[(&str, Option<String>)]) -> DesktopLocale {
    for (_, value) in vars {
        if let Some(raw) = value.as_deref() {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                if trimmed.to_ascii_lowercase().starts_with("zh") {
                    return DesktopLocale::ZhCn;
                }
                return DesktopLocale::EnUs;
            }
        }
    }
    DesktopLocale::EnUs
}

pub(crate) fn desktop_locale() -> DesktopLocale {
    detect_desktop_locale_from_env(&[
        ("LC_ALL", std::env::var("LC_ALL").ok()),
        ("LC_MESSAGES", std::env::var("LC_MESSAGES").ok()),
        ("LANG", std::env::var("LANG").ok()),
    ])
}

pub(crate) fn is_zh_locale() -> bool {
    desktop_locale() == DesktopLocale::ZhCn
}

fn tray_show_label(zh: bool) -> &'static str {
    if zh { "显示 Inkade" } else { "Show Inkade" }
}

fn tray_capture_label(zh: bool) -> &'static str {
    if zh { "快速捕获" } else { "Quick Capture" }
}

fn tray_waiting_label(count: u32, zh: bool) -> String {
    if zh {
        format!("待处理项：{count}")
    } else {
        format!("Waiting Input: {count}")
    }
}

fn tray_tooltip_label(count: u32, zh: bool) -> String {
    if count == 0 {
        return "Inkade".to_string();
    }
    if zh {
        format!("Inkade · {count} 项待处理")
    } else {
        format!("Inkade · {count} waiting input")
    }
}

fn tray_quit_label(zh: bool) -> &'static str {
    if zh { "退出 Inkade" } else { "Quit Inkade" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_preferences_label(zh: bool) -> &'static str {
    if zh { "偏好设置…" } else { "Settings…" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_file_label(zh: bool) -> &'static str {
    if zh { "文件" } else { "File" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_edit_label(zh: bool) -> &'static str {
    if zh { "编辑" } else { "Edit" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_view_label(zh: bool) -> &'static str {
    if zh { "视图" } else { "View" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_window_label(zh: bool) -> &'static str {
    if zh { "窗口" } else { "Window" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_new_capture_label(zh: bool) -> &'static str {
    if zh { "新建悬浮快记" } else { "New Quick Capture" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_close_tab_label(zh: bool) -> &'static str {
    if zh { "关闭标签页/窗口" } else { "Close Tab or Window" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_command_palette_label(zh: bool) -> &'static str {
    if zh { "命令面板" } else { "Command Palette" }
}

#[cfg(any(target_os = "macos", test))]
fn app_menu_toggle_sidebar_label(zh: bool) -> &'static str {
    if zh { "切换侧栏" } else { "Toggle Sidebar" }
}

#[cfg(any(target_os = "macos", test))]
fn macos_menu_action_for_id(id: &str) -> Option<&'static str> {
    match id {
        MENU_PREFERENCES => Some("open-settings"),
        MENU_CLOSE_TAB_OR_WINDOW => Some("close-tab-or-window"),
        MENU_COMMAND_PALETTE => Some("command-palette"),
        MENU_TOGGLE_SIDEBAR => Some("toggle-sidebar"),
        _ => None,
    }
}

fn is_deprecated_threads_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    for prefix in ["/threads", "inkade://threads"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if rest.is_empty()
                || rest.starts_with('/')
                || rest.starts_with('?')
                || rest.starts_with('#')
            {
                return true;
            }
        }
    }
    false
}

/// Normalizes deprecated `/threads` / `inkade://threads` notification links to `/inbox?tab=exceptions`.
fn resolve_notification_deep_link(deep_link: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = deep_link else {
        return Ok(None);
    };
    ipc_allowlist::validate_deep_link(raw)?;
    if is_deprecated_threads_path(raw) {
        return Ok(Some(TRAY_WAITING_DEEP_LINK.to_string()));
    }
    Ok(Some(raw.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QuitHandshakeAction {
    ExitImmediately,
    AlreadyExiting,
    WaitForPendingFlush,
    AwaitWebViewFlush { generation: u64 },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct QuitFlushRequestPayload {
    generation: u64,
    timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct QuickCaptureShortcutStatus {
    active_shortcut: String,
    configured_shortcut: String,
    conflict_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ShortcutConflictPayload {
    accelerator: String,
    error: String,
}

pub struct DesktopShellState {
    /// Accelerator string of the hotkey that is actually registered with the OS.
    /// Empty means no global shortcut is live, so state never lies about the hotkey.
    pub active_shortcut: Mutex<String>,
    /// Accelerator string the user or default configuration requested.
    pub configured_shortcut: Mutex<String>,
    /// Human-readable registration error when the configured shortcut could not be activated.
    pub shortcut_conflict: Mutex<Option<String>>,
    /// Tray quick-capture menu item kept in sync with the active OS hotkey accelerator.
    pub capture_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub waiting_count: Mutex<u32>,
    pub waiting_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    /// Deep links that arrived before the WebView had a chance to subscribe to
    /// `inkade://deep-link` (cold start via `.setup()` or single-instance argv).
    /// `Some(..)` while the WebView has not drained it yet; `None` once drained, so
    /// later links are delivered purely through the live event emitter.
    pub pending_deep_links: Mutex<Option<Vec<String>>>,
    /// Set to `true` only during an explicit quit flow so closing `main` hides to tray otherwise.
    pub is_quitting: AtomicBool,
    /// Ensures repeated tray Quit clicks reuse a single in-flight WebView flush handshake.
    pub quit_in_progress: AtomicBool,
    /// Monotonic token distinguishing active quit-flush requests from stale IPC confirmations.
    pub quit_generation: AtomicU64,
}

impl Default for DesktopShellState {
    fn default() -> Self {
        Self {
            active_shortcut: Mutex::new(String::new()),
            configured_shortcut: Mutex::new(DEFAULT_SHORTCUT.to_string()),
            shortcut_conflict: Mutex::new(None),
            capture_menu_item: Mutex::new(None),
            waiting_count: Mutex::new(0),
            waiting_item: Mutex::new(None),
            pending_deep_links: Mutex::new(Some(Vec::new())),
            is_quitting: AtomicBool::new(false),
            quit_in_progress: AtomicBool::new(false),
            quit_generation: AtomicU64::new(0),
        }
    }
}

fn record_shortcut_success(state: &DesktopShellState, accelerator: &str) {
    if let Ok(mut configured) = state.configured_shortcut.lock() {
        *configured = accelerator.to_string();
    }
    if let Ok(mut conflict) = state.shortcut_conflict.lock() {
        *conflict = None;
    }
}

fn record_shortcut_conflict(state: &DesktopShellState, accelerator: &str, error: &str) {
    if let Ok(mut configured) = state.configured_shortcut.lock() {
        *configured = accelerator.to_string();
    }
    if let Ok(mut conflict) = state.shortcut_conflict.lock() {
        *conflict = Some(error.to_string());
    }
}

fn snapshot_shortcut_status(state: &DesktopShellState) -> QuickCaptureShortcutStatus {
    let active_shortcut = state
        .active_shortcut
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    let configured_shortcut = state
        .configured_shortcut
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_else(|_| DEFAULT_SHORTCUT.to_string());
    let conflict_error = state
        .shortcut_conflict
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    QuickCaptureShortcutStatus {
        active_shortcut,
        configured_shortcut,
        conflict_error,
    }
}

fn sync_capture_menu_accelerator(state: &DesktopShellState, accelerator: &str) {
    if let Ok(guard) = state.capture_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_accelerator(Some(accelerator));
        }
    }
}

fn begin_quit_handshake(state: &DesktopShellState, has_main_window: bool) -> QuitHandshakeAction {
    if state.is_quitting.load(Ordering::Acquire) {
        return QuitHandshakeAction::AlreadyExiting;
    }
    if !has_main_window {
        state.quit_in_progress.store(true, Ordering::Release);
        return QuitHandshakeAction::ExitImmediately;
    }
    if state
        .quit_in_progress
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return QuitHandshakeAction::WaitForPendingFlush;
    }
    let generation = state.quit_generation.fetch_add(1, Ordering::AcqRel) + 1;
    QuitHandshakeAction::AwaitWebViewFlush { generation }
}

/// Marks the process as quitting exactly once so `shutdown_on_exit` + `app.exit(0)` run at most once.
fn complete_quit_handshake(state: &DesktopShellState, generation: Option<u64>) -> bool {
    if let Some(expected_generation) = generation {
        let current = state.quit_generation.load(Ordering::Acquire);
        if current != 0 && expected_generation != current {
            return false;
        }
    }
    if state.is_quitting.swap(true, Ordering::AcqRel) {
        return false;
    }
    state.quit_in_progress.store(false, Ordering::Release);
    true
}

fn should_hide_main_on_close(window_label: &str, is_quitting: bool) -> bool {
    window_label == MAIN_WINDOW_LABEL && !is_quitting
}

/// Queues a validated deep link for the cold-start drain. Returns `true` when the link
/// was accepted into the pending queue; after the WebView drained the queue the caller
/// relies on the live event alone, so stale links are never replayed on the next reload.
fn push_pending_deep_link(pending: &mut Option<Vec<String>>, raw_url: &str) -> bool {
    let Some(pending) = pending.as_mut() else {
        return false;
    };
    if ipc_allowlist::validate_deep_link(raw_url).is_err() {
        return false;
    }
    pending.push(raw_url.to_string());
    true
}

/// Drains the cold-start deep-link queue exactly once and closes it for future dispatches.
fn drain_pending_deep_links(pending: &mut Option<Vec<String>>) -> Vec<String> {
    pending.take().unwrap_or_default()
}

fn queue_pending_deep_link<R: Runtime>(app: &AppHandle<R>, raw_url: &str) {
    let Some(state) = app.try_state::<DesktopShellState>() else {
        return;
    };
    {
        let Ok(mut guard) = state.pending_deep_links.lock() else {
            return;
        };
        push_pending_deep_link(&mut guard, raw_url);
    }
}

fn focus_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_quick_capture_inner<R: Runtime>(app: &AppHandle<R>, forced: Option<bool>) -> bool {
    let Some(window) = app.get_webview_window("quick-capture") else {
        return false;
    };
    let is_visible = window.is_visible().unwrap_or(false);
    let target_visible = forced.unwrap_or(!is_visible);

    if target_visible {
        let _ = window.center();
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        let _ = window.hide();
    }
    target_visible
}

fn dispatch_deep_link<R: Runtime>(app: &AppHandle<R>, raw_url: &str) {
    let Ok(validated) = ipc_allowlist::validate_deep_link(raw_url) else {
        return;
    };
    focus_main_window(app);
    // Cold-start links are emitted before the WebView JS exists, so also queue them for the
    // one-shot `take_pending_deep_links` drain the shell runs when it mounts.
    queue_pending_deep_link(app, validated);
    let _ = app.emit("inkade://deep-link", validated.to_string());
}

fn dispatch_internal_route<R: Runtime>(app: &AppHandle<R>, path: &str) {
    let Ok(validated) = ipc_allowlist::validate_internal_route_path(path) else {
        return;
    };
    focus_main_window(app);
    queue_pending_deep_link(app, validated);
    let _ = app.emit("inkade://navigate", validated.to_string());
}

fn finalize_desktop_quit<R: Runtime>(app: &AppHandle<R>, generation: Option<u64>) {
    let should_exit = match app.try_state::<DesktopShellState>() {
        Some(state) => complete_quit_handshake(state.inner(), generation),
        None => true,
    };
    if !should_exit {
        return;
    }
    sidecar::shutdown_on_exit(app);
    app.exit(0);
}

fn request_graceful_quit<R: Runtime>(app: &AppHandle<R>) {
    let has_main_window = app.get_webview_window(MAIN_WINDOW_LABEL).is_some();
    let action = match app.try_state::<DesktopShellState>() {
        Some(state) => begin_quit_handshake(state.inner(), has_main_window),
        None => QuitHandshakeAction::ExitImmediately,
    };
    match action {
        QuitHandshakeAction::AlreadyExiting | QuitHandshakeAction::WaitForPendingFlush => {}
        QuitHandshakeAction::ExitImmediately => finalize_desktop_quit(app, None),
        QuitHandshakeAction::AwaitWebViewFlush { generation } => {
            let payload = QuitFlushRequestPayload {
                generation,
                timeout_ms: QUIT_FLUSH_TIMEOUT.as_millis() as u64,
            };
            if app
                .emit_to(MAIN_WINDOW_LABEL, PREPARE_QUIT_EVENT, payload)
                .is_err()
            {
                finalize_desktop_quit(app, Some(generation));
                return;
            }
            let app_for_timeout = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(QUIT_FLUSH_TIMEOUT);
                finalize_desktop_quit(&app_for_timeout, Some(generation));
            });
        }
    }
}

#[tauri::command]
fn confirm_quit(
    app: AppHandle,
    state: State<'_, DesktopShellState>,
    generation: Option<u64>,
) -> Result<(), String> {
    if !complete_quit_handshake(state.inner(), generation) {
        return Ok(());
    }
    let app_for_exit = app.clone();
    std::thread::spawn(move || {
        sidecar::shutdown_on_exit(&app_for_exit);
        app_for_exit.exit(0);
    });
    Ok(())
}

/// Returns the deep links received before the WebView subscribed, and stops queueing new ones.
#[tauri::command]
fn take_pending_deep_links(state: State<'_, DesktopShellState>) -> Vec<String> {
    match state.pending_deep_links.lock() {
        Ok(mut guard) => drain_pending_deep_links(&mut guard),
        Err(_) => Vec::new(),
    }
}

#[tauri::command]
fn toggle_quick_capture(app: AppHandle, visible: Option<bool>) -> bool {
    toggle_quick_capture_inner(&app, visible)
}

#[tauri::command]
fn hide_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        window.hide().map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_quick_capture_shortcut_status(
    state: State<'_, DesktopShellState>,
) -> QuickCaptureShortcutStatus {
    snapshot_shortcut_status(state.inner())
}

#[tauri::command]
fn navigate_main_window(app: AppHandle, path: String) -> Result<(), String> {
    let path = ipc_allowlist::validate_internal_route_path(&path)?;
    focus_main_window(&app);
    let _ = app.emit("inkade://navigate", path.to_string());
    Ok(())
}

#[tauri::command]
fn update_tray_attention(
    app: AppHandle,
    state: State<'_, DesktopShellState>,
    waiting_count: u32,
) -> Result<(), String> {
    if let Ok(mut guard) = state.waiting_count.lock() {
        *guard = waiting_count;
    }

    let zh = is_zh_locale();
    if let Ok(guard) = state.waiting_item.lock() {
        if let Some(item) = guard.as_ref() {
            item.set_text(tray_waiting_label(waiting_count, zh))
                .map_err(|err| err.to_string())?;
        }
    }

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tooltip = tray_tooltip_label(waiting_count, zh);
        let _ = tray.set_tooltip(Some(tooltip));
        #[cfg(target_os = "macos")]
        {
            let title = if waiting_count > 99 {
                Some("99+".to_string())
            } else if waiting_count > 0 {
                Some(waiting_count.to_string())
            } else {
                None
            };
            let _ = tray.set_title(title);
        }
    }

    Ok(())
}

#[tauri::command]
fn send_desktop_notification(
    app: AppHandle,
    title: String,
    body: String,
    deep_link: Option<String>,
) -> Result<(), String> {
    let resolved_deep_link = resolve_notification_deep_link(deep_link.as_deref())?;

    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|err| err.to_string())?;

    if let Some(link) = resolved_deep_link {
        let _ = app.emit("inkade://notification-dispatched", link);
    }
    Ok(())
}

/// Swaps the quick-capture hotkey atomically: the new accelerator is registered
/// before the previous one is released, and `active_shortcut` is only committed
/// after registration succeeded. A conflicting or unsupported accelerator
/// therefore leaves the old hotkey live and the stored state truthful.
fn apply_quick_capture_shortcut<R: Runtime>(
    app: &AppHandle<R>,
    state: &DesktopShellState,
    accelerator: &str,
) -> Result<(), String> {
    let zh = is_zh_locale();
    let next_shortcut: Shortcut = accelerator
        .parse()
        .map_err(|err| {
            let msg = if zh {
                format!("快捷键“{accelerator}”无效：{err}")
            } else {
                format!("Invalid shortcut '{accelerator}': {err}")
            };
            record_shortcut_conflict(state, accelerator, &msg);
            msg
        })?;

    let mut guard = state
        .active_shortcut
        .lock()
        .map_err(|_| {
            if zh {
                "快捷键状态暂不可用".to_string()
            } else {
                "Shortcut state is unavailable".to_string()
            }
        })?;

    let previous_shortcut = guard.parse::<Shortcut>().ok();
    if previous_shortcut == Some(next_shortcut) {
        // Already the live hotkey: keep alias normalization updated without re-registering.
        *guard = accelerator.to_string();
        drop(guard);
        record_shortcut_success(state, accelerator);
        sync_capture_menu_accelerator(state, accelerator);
        return Ok(());
    }

    if let Err(err) = app.global_shortcut().register(next_shortcut) {
        let msg = if zh {
            format!("注册快捷键“{accelerator}”失败：{err}")
        } else {
            format!("Failed to register shortcut '{accelerator}': {err}")
        };
        drop(guard);
        record_shortcut_conflict(state, accelerator, &msg);
        return Err(msg);
    }

    if let Some(previous_shortcut) = previous_shortcut {
        let previous_accelerator = guard.clone();
        if let Err(err) = app.global_shortcut().unregister(previous_shortcut) {
            // Roll back the new hotkey so OS registration and state stay in sync.
            let _ = app.global_shortcut().unregister(next_shortcut);
            let msg = if zh {
                format!("释放旧快捷键“{previous_accelerator}”失败：{err}")
            } else {
                format!(
                    "Failed to release previous shortcut '{previous_accelerator}': {err}"
                )
            };
            drop(guard);
            record_shortcut_conflict(state, accelerator, &msg);
            return Err(msg);
        }
    }

    *guard = accelerator.to_string();
    drop(guard);
    record_shortcut_success(state, accelerator);
    sync_capture_menu_accelerator(state, accelerator);
    Ok(())
}

#[tauri::command]
fn register_quick_capture_shortcut(
    app: AppHandle,
    state: State<'_, DesktopShellState>,
    accelerator: String,
) -> Result<(), String> {
    apply_quick_capture_shortcut(&app, state.inner(), &accelerator)
}

#[cfg(target_os = "macos")]
fn macos_tray_template_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-icon-template.png")
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let zh = is_zh_locale();
    let show_item = MenuItem::with_id(app, TRAY_MENU_SHOW, tray_show_label(zh), true, None::<&str>)?;
    let capture_item = MenuItem::with_id(
        app,
        TRAY_MENU_CAPTURE,
        tray_capture_label(zh),
        true,
        Some(DEFAULT_SHORTCUT),
    )?;
    let waiting_item = MenuItem::with_id(
        app,
        TRAY_MENU_WAITING,
        tray_waiting_label(0, zh),
        true,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, TRAY_MENU_QUIT, tray_quit_label(zh), true, None::<&str>)?;

    if let Some(state) = app.try_state::<DesktopShellState>() {
        if let Ok(mut guard) = state.capture_menu_item.lock() {
            *guard = Some(capture_item.clone());
        }
        if let Ok(mut guard) = state.waiting_item.lock() {
            *guard = Some(waiting_item.clone());
        }
    }

    let menu = Menu::with_items(
        app,
        &[&show_item, &capture_item, &waiting_item, &sep, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Inkade")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            TRAY_MENU_SHOW => focus_main_window(app),
            TRAY_MENU_CAPTURE => {
                toggle_quick_capture_inner(app, Some(true));
            }
            TRAY_MENU_WAITING => {
                dispatch_internal_route(app, TRAY_WAITING_DEEP_LINK);
            }
            TRAY_MENU_QUIT => {
                request_graceful_quit(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(macos_tray_template_icon());
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
fn should_close_quick_capture_for_menu(menu_id: &str, quick_capture_focused: bool) -> bool {
    menu_id == MENU_CLOSE_TAB_OR_WINDOW && quick_capture_focused
}

#[cfg(target_os = "macos")]
fn setup_app_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::Submenu;

    let zh = is_zh_locale();
    let app_submenu = Submenu::with_items(
        app,
        "Inkade",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                MENU_PREFERENCES,
                app_menu_preferences_label(zh),
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                MENU_QUIT,
                tray_quit_label(zh),
                true,
                Some("CmdOrCtrl+Q"),
            )?,
        ],
    )?;

    let file_submenu = Submenu::with_items(
        app,
        app_menu_file_label(zh),
        true,
        &[
            &MenuItem::with_id(
                app,
                MENU_QUICK_CAPTURE,
                app_menu_new_capture_label(zh),
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                MENU_CLOSE_TAB_OR_WINDOW,
                app_menu_close_tab_label(zh),
                true,
                Some("CmdOrCtrl+W"),
            )?,
        ],
    )?;

    let edit_submenu = Submenu::with_items(
        app,
        app_menu_edit_label(zh),
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let view_submenu = Submenu::with_items(
        app,
        app_menu_view_label(zh),
        true,
        &[
            &MenuItem::with_id(
                app,
                MENU_COMMAND_PALETTE,
                app_menu_command_palette_label(zh),
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                MENU_TOGGLE_SIDEBAR,
                app_menu_toggle_sidebar_label(zh),
                true,
                None::<&str>,
            )?,
        ],
    )?;

    let window_submenu = Submenu::with_items(
        app,
        app_menu_window_label(zh),
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;

    let menu = Menu::with_items(
        app,
        &[
            &app_submenu,
            &file_submenu,
            &edit_submenu,
            &view_submenu,
            &window_submenu,
        ],
    )?;

    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        let id = event.id.as_ref();
        let quick_capture_focused = app
            .get_webview_window(QUICK_CAPTURE_WINDOW_LABEL)
            .and_then(|win| win.is_focused().ok())
            .unwrap_or(false);
        if should_close_quick_capture_for_menu(id, quick_capture_focused) {
            toggle_quick_capture_inner(app, Some(false));
            return;
        }
        match id {
            MENU_QUIT => request_graceful_quit(app),
            MENU_QUICK_CAPTURE => {
                toggle_quick_capture_inner(app, Some(true));
            }
            _ => {
                if let Some(action) = macos_menu_action_for_id(id) {
                    focus_main_window(app);
                    let _ = app.emit_to(MAIN_WINDOW_LABEL, MENU_ACTION_EVENT, action);
                }
            }
        }
    });

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(DesktopShellState::default())
        .manage(mirror_fs::MirrorFsState::default())
        .manage(sidecar::SidecarState::default())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            focus_main_window(app);
            for arg in argv {
                if arg.starts_with("inkade://") {
                    dispatch_deep_link(app, &arg);
                }
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let is_quitting = window
                    .app_handle()
                    .try_state::<DesktopShellState>()
                    .is_some_and(|state| state.is_quitting.load(Ordering::Acquire));
                if should_hide_main_on_close(window.label(), is_quitting) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_quick_capture_inner(app, None);
                    }
                })
                .build(),
        )
        .setup(|app| {
            setup_tray(app)?;
            #[cfg(target_os = "macos")]
            setup_app_menu(app)?;

            // A taken accelerator must not abort launch; on failure the stored
            // state stays empty instead of claiming a hotkey that is not live.
            match app.try_state::<DesktopShellState>() {
                Some(state) => {
                    if let Err(err) =
                        apply_quick_capture_shortcut(app.handle(), state.inner(), DEFAULT_SHORTCUT)
                    {
                        eprintln!("Inkade desktop: {err}");
                        let _ = app.emit(
                            SHORTCUT_CONFLICT_EVENT,
                            ShortcutConflictPayload {
                                accelerator: DEFAULT_SHORTCUT.to_string(),
                                error: err,
                            },
                        );
                    }
                }
                None => eprintln!("Inkade desktop: desktop shell state is unavailable"),
            }

            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    dispatch_deep_link(&handle, url.as_str());
                }
            });

            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    dispatch_deep_link(app.handle(), url.as_str());
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            toggle_quick_capture,
            hide_main_window,
            navigate_main_window,
            take_pending_deep_links,
            update_tray_attention,
            send_desktop_notification,
            register_quick_capture_shortcut,
            get_quick_capture_shortcut_status,
            confirm_quit,
            mirror_fs::mirror_authorize_root,
            mirror_fs::mirror_clear_authorized_state,
            mirror_fs::mirror_mkdir,
            mirror_fs::mirror_read_file,
            mirror_fs::mirror_write_file,
            mirror_fs::mirror_unlink,
            mirror_fs::mirror_rename,
            dialog::pick_directory,
            sidecar::get_sidecar_status,
            sidecar::start_local_sidecar,
            sidecar::stop_local_sidecar,
            sidecar::check_data_dir_cloud_sync,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Inkade desktop shell");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let is_quitting = app_handle
                .try_state::<DesktopShellState>()
                .is_some_and(|state| state.is_quitting.load(Ordering::Acquire));
            if !is_quitting {
                api.prevent_exit();
                request_graceful_quit(app_handle);
            }
        }
        RunEvent::Exit => {
            sidecar::shutdown_on_exit(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod pending_deep_link_tests {
    use super::{drain_pending_deep_links, push_pending_deep_link, DesktopShellState};

    #[test]
    fn default_shell_state_starts_with_an_open_empty_queue() {
        let state = DesktopShellState::default();
        let mut guard = state
            .pending_deep_links
            .lock()
            .expect("pending deep link queue must be lockable");
        assert_eq!(guard.as_deref(), Some(&[][..]));
        assert_eq!(drain_pending_deep_links(&mut guard), Vec::<String>::new());
        assert!(guard.is_none());
    }

    #[test]
    fn cold_start_queue_keeps_valid_links_in_order_and_drains_once() {
        let mut pending: Option<Vec<String>> = Some(Vec::new());

        assert!(push_pending_deep_link(&mut pending, "inkade://doc/doc_cold_start"));
        assert!(push_pending_deep_link(&mut pending, "/daily/2026-12-10"));
        assert_eq!(
            drain_pending_deep_links(&mut pending),
            vec![
                "inkade://doc/doc_cold_start".to_string(),
                "/daily/2026-12-10".to_string(),
            ]
        );

        // A second drain must not replay stale navigations.
        assert_eq!(drain_pending_deep_links(&mut pending), Vec::<String>::new());
    }

    #[test]
    fn cold_start_queue_rejects_invalid_links_and_closes_after_drain() {
        let mut pending: Option<Vec<String>> = Some(Vec::new());

        for invalid in [
            "https://evil.example/doc",
            "javascript:alert(1)",
            "//evil.example/path",
            "inkade://",
        ] {
            assert!(
                !push_pending_deep_link(&mut pending, invalid),
                "invalid deep link must not be queued: {invalid:?}"
            );
        }
        assert_eq!(pending.as_deref(), Some(&[][..]));

        // Before the shell drains, a valid link is still queued.
        assert!(push_pending_deep_link(&mut pending, "inkade://doc/doc_before_drain"));
        let _ = drain_pending_deep_links(&mut pending);

        // After the WebView consumed the queue, live emissions alone drive navigation.
        assert!(!push_pending_deep_link(&mut pending, "inkade://doc/doc_after_drain"));
        assert!(pending.is_none());
    }
}

#[cfg(test)]
mod window_close_tests {
    use super::{should_hide_main_on_close, DesktopShellState};
    use std::sync::atomic::Ordering;

    #[test]
    fn main_window_hides_to_tray_until_explicit_quit() {
        let state = DesktopShellState::default();
        assert!(!state.is_quitting.load(Ordering::Acquire));
        assert!(should_hide_main_on_close(
            "main",
            state.is_quitting.load(Ordering::Acquire)
        ));

        state.is_quitting.store(true, Ordering::Release);
        assert!(!should_hide_main_on_close(
            "main",
            state.is_quitting.load(Ordering::Acquire)
        ));
    }

    #[test]
    fn non_main_windows_are_not_intercepted_by_tray_hide_rule() {
        assert!(!should_hide_main_on_close("quick-capture", false));
        assert!(!should_hide_main_on_close("quick-capture", true));
        assert!(!should_hide_main_on_close("settings", false));
    }
}

#[cfg(test)]
mod quit_and_tray_tests {
    use super::{
        begin_quit_handshake, complete_quit_handshake, detect_desktop_locale_from_env,
        resolve_notification_deep_link, tray_capture_label, tray_quit_label, tray_show_label,
        tray_tooltip_label, tray_waiting_label, DesktopLocale, DesktopShellState,
        QuitHandshakeAction, TRAY_WAITING_DEEP_LINK,
    };
    use std::sync::atomic::Ordering;

    #[test]
    fn quit_handshake_exits_once_with_generation_guard_and_handles_missing_main_window() {
        let state = DesktopShellState::default();
        assert_eq!(
            begin_quit_handshake(&state, true),
            QuitHandshakeAction::AwaitWebViewFlush { generation: 1 }
        );
        // Repeated Quit clicks during an active flush must not spawn competing handshakes.
        assert_eq!(
            begin_quit_handshake(&state, true),
            QuitHandshakeAction::WaitForPendingFlush
        );
        // Closing `main` while waiting for flush still hides to tray until confirmation.
        assert!(!state.is_quitting.load(Ordering::Acquire));
        // Stale generation cannot trigger exit.
        assert!(!complete_quit_handshake(&state, Some(99)));
        assert!(!state.is_quitting.load(Ordering::Acquire));
        // Matching generation wins exactly once.
        assert!(complete_quit_handshake(&state, Some(1)));
        assert!(state.is_quitting.load(Ordering::Acquire));
        assert!(!complete_quit_handshake(&state, Some(1)));
        assert!(!complete_quit_handshake(&state, None));
        assert_eq!(
            begin_quit_handshake(&state, true),
            QuitHandshakeAction::AlreadyExiting
        );

        let headless_state = DesktopShellState::default();
        assert_eq!(
            begin_quit_handshake(&headless_state, false),
            QuitHandshakeAction::ExitImmediately
        );
        assert!(complete_quit_handshake(&headless_state, None));
    }

    #[test]
    fn tray_labels_localize_and_notification_deep_links_avoid_deprecated_threads_route() {
        assert_eq!(
            detect_desktop_locale_from_env(&[("LANG", Some("zh_CN.UTF-8".to_string()))]),
            DesktopLocale::ZhCn
        );
        assert_eq!(
            detect_desktop_locale_from_env(&[("LANG", Some("en_US.UTF-8".to_string()))]),
            DesktopLocale::EnUs
        );
        assert_eq!(tray_show_label(true), "显示 Inkade");
        assert_eq!(tray_capture_label(true), "快速捕获");
        assert_eq!(tray_waiting_label(3, true), "待处理项：3");
        assert_eq!(tray_tooltip_label(3, true), "Inkade · 3 项待处理");
        assert_eq!(tray_quit_label(true), "退出 Inkade");
        assert_eq!(tray_waiting_label(2, false), "Waiting Input: 2");
        assert_eq!(tray_tooltip_label(2, false), "Inkade · 2 waiting input");
        assert_eq!(TRAY_WAITING_DEEP_LINK, "/inbox?tab=exceptions");

        for legacy in [
            "/threads",
            "/threads/thr_123",
            "/threads?tab=active",
            "inkade://threads",
            "inkade://threads/codex/abc",
        ] {
            assert_eq!(
                resolve_notification_deep_link(Some(legacy)).expect("valid legacy deep link"),
                Some("/inbox?tab=exceptions".to_string())
            );
        }
        assert_eq!(
            resolve_notification_deep_link(Some("/docs/doc_1")).expect("valid doc link"),
            Some("/docs/doc_1".to_string())
        );
        assert_eq!(resolve_notification_deep_link(None).unwrap(), None);
        assert!(resolve_notification_deep_link(Some("https://evil.example")).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tray_template_icon_is_binary_monochrome_128px() {
        let icon = super::macos_tray_template_icon();
        assert_eq!(icon.width(), 128);
        assert_eq!(icon.height(), 128);
        let rgba = icon.rgba();
        assert_eq!(rgba.len(), 128 * 128 * 4);
        let mut opaque_pixels = 0usize;
        for px in rgba.chunks_exact(4) {
            assert_eq!(&px[..3], &[0, 0, 0], "macOS template icon must use pure black RGB");
            assert!(
                px[3] == 0 || px[3] == 255,
                "macOS binary pixel template icon must not have blurry semi-transparent edges"
            );
            if px[3] == 255 {
                opaque_pixels += 1;
            }
        }
        assert!(opaque_pixels > 2_000 && opaque_pixels < 12_000);
    }
}

#[cfg(test)]
mod shortcut_status_and_menu_tests {
    use super::{
        app_menu_close_tab_label, app_menu_command_palette_label, app_menu_edit_label,
        app_menu_file_label, app_menu_new_capture_label, app_menu_preferences_label,
        app_menu_toggle_sidebar_label, app_menu_view_label, app_menu_window_label,
        macos_menu_action_for_id, record_shortcut_conflict, record_shortcut_success,
        should_close_quick_capture_for_menu, snapshot_shortcut_status, DesktopShellState,
        DEFAULT_SHORTCUT, MENU_CLOSE_TAB_OR_WINDOW, MENU_COMMAND_PALETTE, MENU_PREFERENCES,
        MENU_TOGGLE_SIDEBAR,
    };

    #[test]
    fn shortcut_status_tracks_conflicts_and_recovers_on_success() {
        let state = DesktopShellState::default();
        let initial = snapshot_shortcut_status(&state);
        assert_eq!(initial.active_shortcut, "");
        assert_eq!(initial.configured_shortcut, DEFAULT_SHORTCUT);
        assert_eq!(initial.conflict_error, None);

        record_shortcut_conflict(&state, "CommandOrControl+Shift+I", "already in use");
        let conflicted = snapshot_shortcut_status(&state);
        assert_eq!(conflicted.active_shortcut, "");
        assert_eq!(conflicted.configured_shortcut, "CommandOrControl+Shift+I");
        assert_eq!(conflicted.conflict_error.as_deref(), Some("already in use"));

        if let Ok(mut active) = state.active_shortcut.lock() {
            *active = "CommandOrControl+Alt+Space".to_string();
        }
        record_shortcut_success(&state, "CommandOrControl+Alt+Space");
        let recovered = snapshot_shortcut_status(&state);
        assert_eq!(recovered.active_shortcut, "CommandOrControl+Alt+Space");
        assert_eq!(recovered.configured_shortcut, "CommandOrControl+Alt+Space");
        assert_eq!(recovered.conflict_error, None);
    }

    #[test]
    fn macos_menu_labels_localize_and_map_actions_deterministically() {
        assert_eq!(app_menu_preferences_label(true), "偏好设置…");
        assert_eq!(app_menu_preferences_label(false), "Settings…");
        assert_eq!(app_menu_file_label(true), "文件");
        assert_eq!(app_menu_edit_label(false), "Edit");
        assert_eq!(app_menu_view_label(true), "视图");
        assert_eq!(app_menu_window_label(false), "Window");
        assert_eq!(app_menu_new_capture_label(true), "新建悬浮快记");
        assert_eq!(app_menu_close_tab_label(false), "Close Tab or Window");
        assert_eq!(app_menu_command_palette_label(true), "命令面板");
        assert_eq!(app_menu_toggle_sidebar_label(false), "Toggle Sidebar");

        assert_eq!(macos_menu_action_for_id(MENU_PREFERENCES), Some("open-settings"));
        assert_eq!(
            macos_menu_action_for_id(MENU_CLOSE_TAB_OR_WINDOW),
            Some("close-tab-or-window")
        );
        assert_eq!(
            macos_menu_action_for_id(MENU_COMMAND_PALETTE),
            Some("command-palette")
        );
        assert_eq!(
            macos_menu_action_for_id(MENU_TOGGLE_SIDEBAR),
            Some("toggle-sidebar")
        );
        assert_eq!(macos_menu_action_for_id("unknown"), None);
        assert!(should_close_quick_capture_for_menu(MENU_CLOSE_TAB_OR_WINDOW, true));
        assert!(!should_close_quick_capture_for_menu(MENU_CLOSE_TAB_OR_WINDOW, false));
        assert!(!should_close_quick_capture_for_menu(MENU_PREFERENCES, true));
    }
}
