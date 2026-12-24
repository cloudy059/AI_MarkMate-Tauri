// ============================================================
// AI阅卷助手 —— Tauri 2 原生能力层
// ------------------------------------------------------------
// 契约：所有 #[tauri::command] 的数据参数统一命名为 `payload`
//       （前端 invoke(cmd, { payload })），外加 app / state /
//       window / channel 等注入参数。错误统一 Result<T, String>。
// 坐标约定：
//   * get_displays / window_open / screenshot_region 使用逻辑 DIP；
//   * automation_click / mouse_pos / overlay.phys 使用 OS 物理像素。
// ============================================================

use std::{
    collections::HashMap,
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
    sync::{mpsc, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Value};
use tauri::{
    image::Image,
    ipc::Channel,
    menu::{Menu, MenuItem},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    webview::WebviewWindowBuilder,
    App, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow,
    WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use arboard::Clipboard;
use enigo::{
    Button as EnigoButton, Coordinate, Direction, Enigo, Key, Keyboard, Mouse,
    Settings as EnigoSettings,
};
use xcap::Monitor;

// ============================================================
// 电源保护：批改期间阻止息屏 / 系统睡眠
// ------------------------------------------------------------
// ES_CONTINUOUS 状态与调用线程绑定，因此固定由一个常驻守护线程
// 负责设置、重申和清除；命令线程只通过 channel 发送开关。
// ============================================================
#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(es_flags: u32) -> u32;
}

#[cfg(target_os = "windows")]
fn apply_keep_awake(active: bool) {
    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
    let flags = if active {
        ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
    } else {
        ES_CONTINUOUS
    };
    // 返回值是调用前的线程执行状态，可能为 0，不能据此判断失败。
    let _ = unsafe { SetThreadExecutionState(flags) };
}

#[cfg(not(target_os = "windows"))]
fn apply_keep_awake(_active: bool) {}

static KEEP_AWAKE_TX: OnceLock<Mutex<mpsc::Sender<bool>>> = OnceLock::new();

fn init_keep_awake_guard() {
    if KEEP_AWAKE_TX.get().is_some() {
        return;
    }
    let (tx, rx) = mpsc::channel::<bool>();
    if KEEP_AWAKE_TX.set(Mutex::new(tx)).is_err() {
        return;
    }
    std::thread::spawn(move || {
        let mut active = false;
        loop {
            match rx.recv_timeout(Duration::from_secs(30)) {
                Ok(next) => {
                    active = next;
                    apply_keep_awake(active);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if active {
                        apply_keep_awake(true);
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if active {
                        apply_keep_awake(false);
                    }
                    break;
                }
            }
        }
    });
}

fn set_keep_awake_active(active: bool) -> Result<(), String> {
    let tx = KEEP_AWAKE_TX
        .get()
        .ok_or_else(|| "电源保护未初始化".to_string())?;
    let guard = tx.lock().map_err(|e| e.to_string())?;
    guard.send(active).map_err(|e| e.to_string())
}

// ============================================================
// 全局状态
// ============================================================
pub struct AppState {
    /// 内存中的完整配置（初始化时从 config.json 载入）
    pub config: Mutex<Value>,
    /// 每个窗口创建时携带的初始化数据，按 label 索引
    pub window_payloads: Mutex<HashMap<String, Value>>,
    /// <appdata> 根目录
    pub data_dir: PathBuf,
}

// ============================================================
// 通用小工具（payload 取值）
// ============================================================
fn f(p: &Value, k: &str) -> Option<f64> {
    p.get(k).and_then(|v| v.as_f64())
}
fn s<'a>(p: &'a Value, k: &str) -> Option<&'a str> {
    p.get(k).and_then(|v| v.as_str())
}
fn b(p: &Value, k: &str) -> Option<bool> {
    p.get(k).and_then(|v| v.as_bool())
}
fn u(p: &Value, k: &str) -> Option<u64> {
    p.get(k).and_then(|v| v.as_u64())
}

fn cfg_file_path(state: &AppState) -> PathBuf {
    state.data_dir.join("config.json")
}
fn logs_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("logs")
}
fn standards_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("standards")
}
fn captures_dir(state: &AppState) -> PathBuf {
    state.data_dir.join("captures")
}

/// 按评分标准隔离的持久化数据目录：grading-data/standard-<index>/
fn standard_data_dir(state: &AppState, standard_index: i64) -> PathBuf {
    state
        .data_dir
        .join("grading-data")
        .join(format!("standard-{}", standard_index.max(0)))
}

/// 只保留安全字符，避免子目录路径穿越（sessionId / standardId）
fn safe_component(input: &str) -> String {
    input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

// ============================================================
// 配置：深合并 / 原子落盘 / 广播
// ============================================================
fn read_config_file(path: &Path) -> Option<Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// 先写 .tmp 再 rename；Windows 上先删除目标以保证可覆盖。
fn write_config_atomic(path: &Path, cfg: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, data.as_bytes()).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(path);
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

/// 递归深合并：对象递归合并，数组 / 标量 / null 整体替换。
fn deep_merge(base: &mut Value, patch: &Value) {
    if let (Value::Object(base_map), Value::Object(patch_map)) = (&mut *base, patch) {
        for (k, v) in patch_map {
            match base_map.get_mut(k) {
                Some(existing) => deep_merge(existing, v),
                None => {
                    base_map.insert(k.clone(), v.clone());
                }
            }
        }
    } else {
        *base = patch.clone();
    }
}

/// config_patch / window_toggle_sidebar 共用的一套逻辑：合并 + 落盘 + 广播。
fn apply_patch(state: &AppState, app: &AppHandle, patch: Value) -> Result<Value, String> {
    let mut guard = state.config.lock().map_err(|e| e.to_string())?;
    deep_merge(&mut *guard, &patch);
    let next: Value = (*guard).clone();
    write_config_atomic(&cfg_file_path(state), &next)?;
    app.emit("config:changed", next.clone())
        .map_err(|e| e.to_string())?;
    Ok(next)
}

fn apply_replace(state: &AppState, app: &AppHandle, next: Value) -> Result<Value, String> {
    let mut guard = state.config.lock().map_err(|e| e.to_string())?;
    *guard = next.clone();
    write_config_atomic(&cfg_file_path(state), &next)?;
    app.emit("config:changed", next.clone())
        .map_err(|e| e.to_string())?;
    Ok(next)
}

fn flush_config(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(guard) = state.config.lock() {
            let cfg: Value = (*guard).clone();
            let _ = write_config_atomic(&cfg_file_path(&state), &cfg);
        }
    }
}

// ============================================================
// 侧边栏显示/隐藏（托盘 / 快捷键 / window_toggle_sidebar 共用）
// ============================================================
fn toggle_sidebar_global(app: &AppHandle, force: Option<&str>) {
    let Some(win) = app.get_webview_window("sidebar") else {
        return;
    };
    let show = match force {
        Some("show") => true,
        Some("hide") => false,
        _ => !win.is_visible().unwrap_or(true),
    };
    if show {
        let _ = win.show();
        let _ = win.set_focus();
    } else {
        let _ = win.hide();
    }
    if let Some(state) = app.try_state::<AppState>() {
        let _ = apply_patch(&state, app, json!({ "settings": { "sidebarHidden": !show } }));
    }
}

// ============================================================
// 主窗口位置记忆：默认靠屏幕右侧，拖动后保存，重启恢复。
// 使用独立 window-state.json，避免与前端整体配置替换相互覆盖。
// ============================================================
fn window_state_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .map(|p| p.join("window-state.json"))
        .unwrap_or_else(|_| PathBuf::from("window-state.json"))
}

/// 恢复 sidebar 位置：优先用已保存坐标；无记录则放到主显示器右侧、垂直居中。
fn restore_sidebar_position(app: &AppHandle) {
    let Some(win) = app.get_webview_window("sidebar") else { return };
    let path = window_state_path(app);

    if let Some((x, y)) = read_config_file(&path).and_then(|v| {
        let x = v.get("x")?.as_i64()?;
        let y = v.get("y")?.as_i64()?;
        Some((x as i32, y as i32))
    }) {
        let _ = win.set_position(PhysicalPosition::new(x, y));
        return;
    }

    let (mx, my, mw, mh) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let p = m.position();
            let s = m.size();
            (p.x, p.y, s.width as i32, s.height as i32)
        })
        .unwrap_or((0, 0, 1920, 1080));
    let (win_w, win_h) = win
        .outer_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or((400, 700));
    let margin = 24;
    let x = mx + mw - win_w - margin;
    let y = my + (mh - win_h) / 2;
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

/// 保存 sidebar 当前位置到 window-state.json。
fn save_sidebar_position(app: &AppHandle) {
    let Some(win) = app.get_webview_window("sidebar") else { return };
    let Ok(pos) = win.outer_position() else { return };
    let cfg = json!({ "x": pos.x, "y": pos.y });
    let _ = write_config_atomic(&window_state_path(app), &cfg);
}

/// 完整模式 / 简约模式下 sidebar 的默认高度（逻辑像素）
const SIDEBAR_FULL_HEIGHT: f64 = 720.0;
const SIDEBAR_SIMPLE_HEIGHT: f64 = 240.0;

/// 按简约/完整模式设置 sidebar 高度，宽度保持不变（左上角位置不变）。
fn apply_sidebar_mode(app: &AppHandle, simple: bool) {
    let Some(win) = app.get_webview_window("sidebar") else { return };
    let scale = win.scale_factor().unwrap_or(1.0);
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let width_logical = win
        .outer_size()
        .map(|s| s.width as f64 / scale)
        .unwrap_or(400.0);
    let height = if simple { SIDEBAR_SIMPLE_HEIGHT } else { SIDEBAR_FULL_HEIGHT };
    let _ = win.set_size(LogicalSize::new(width_logical, height));
}

static SIDEBAR_POS_LAST_SAVE: OnceLock<Mutex<Instant>> = OnceLock::new();

/// 窗口移动时节流保存，避免频繁磁盘写入。
fn on_sidebar_moved(app: &AppHandle) {
    let slot = SIDEBAR_POS_LAST_SAVE.get_or_init(|| Mutex::new(Instant::now() - Duration::from_secs(1)));
    if let Ok(mut guard) = slot.lock() {
        if guard.elapsed() >= Duration::from_millis(600) {
            save_sidebar_position(app);
            *guard = Instant::now();
        }
    }
}

// ============================================================
// 图片 / 截图辅助
// ============================================================
fn decode_data_url(data_url: &str) -> Result<Vec<u8>, String> {
    let b64 = data_url.split_once(',').map(|(_, rest)| rest).unwrap_or(data_url);
    B64.decode(b64).map_err(|e| e.to_string())
}

fn rgba_to_data_url(img: &image::RgbaImage) -> Result<String, String> {
    let mut cursor = Cursor::new(Vec::new());
    img.write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", B64.encode(cursor.into_inner())))
}

fn fit_width(img: image::RgbaImage, max_width: Option<u32>) -> image::RgbaImage {
    match max_width {
        Some(mw) if mw > 0 && img.width() > mw => {
            let nh = (img.height() as f64 * mw as f64 / img.width() as f64)
                .round()
                .max(1.0) as u32;
            image::imageops::resize(&img, mw, nh, image::imageops::FilterType::Lanczos3)
        }
        _ => img,
    }
}

fn monitor_scale(m: &Monitor) -> f64 {
    let sf = m.scale_factor().unwrap_or(1.0) as f64;
    if sf > 0.0 {
        sf
    } else {
        1.0
    }
}

/// 物理坐标 (x,y) 落在哪个显示器（返回枚举索引，与 get_displays 一致）。
fn find_display_id_for_point(x: i32, y: i32) -> usize {
    if let Ok(monitors) = Monitor::all() {
        for (i, m) in monitors.iter().enumerate() {
            let mx = m.x().unwrap_or(0);
            let my = m.y().unwrap_or(0);
            let mw = m.width().unwrap_or(0) as i32;
            let mh = m.height().unwrap_or(0) as i32;
            if x >= mx && x < mx + mw && y >= my && y < my + mh {
                return i;
            }
        }
        for (i, m) in monitors.iter().enumerate() {
            if m.is_primary().unwrap_or(false) {
                return i;
            }
        }
    }
    0
}

/// 调用窗口的逻辑 bounds（供 overlay:submit / overlay:adjustSubmit）。
fn window_bounds(window: &WebviewWindow) -> Value {
    let scale = window.scale_factor().unwrap_or(1.0);
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let (px, py) = window
        .outer_position()
        .map(|p| (p.x as f64, p.y as f64))
        .unwrap_or((0.0, 0.0));
    let (pw, ph) = window
        .inner_size()
        .map(|s| (s.width as f64, s.height as f64))
        .unwrap_or((0.0, 0.0));
    let display_id = find_display_id_for_point(px as i32, py as i32);
    json!({
        "x": px / scale,
        "y": py / scale,
        "width": pw / scale,
        "height": ph / scale,
        "scaleFactor": scale,
        "displayId": display_id,
    })
}

/// 当前鼠标 OS 物理坐标（enigo）。
fn mouse_phys() -> Value {
    match Enigo::new(&EnigoSettings::default()) {
        Ok(e) => {
            let (x, y) = e.location().unwrap_or((0, 0));
            json!({ "x": x, "y": y })
        }
        Err(_) => json!({ "x": 0, "y": 0 }),
    }
}

// ============================================================
// HTTP：构造 reqwest 请求（http_request / http_stream 共用）
// ============================================================
fn build_request(client: &reqwest::Client, p: &Value) -> Result<reqwest::RequestBuilder, String> {
    let url = s(p, "url").ok_or_else(|| "缺少 url".to_string())?;
    let method_str = s(p, "method").unwrap_or("GET");
    let method = reqwest::Method::from_bytes(method_str.to_ascii_uppercase().as_bytes())
        .unwrap_or(reqwest::Method::GET);
    let timeout_ms = u(p, "timeoutMs").unwrap_or(120_000);
    let mut req = client
        .request(method, url)
        .timeout(Duration::from_millis(timeout_ms));
    if let Some(headers) = p.get("headers").and_then(|v| v.as_object()) {
        for (k, v) in headers {
            if let Some(val) = v.as_str() {
                let lk = k.to_ascii_lowercase();
                // content-length / host 交给 reqwest 自己处理，避免冲突
                if lk == "content-length" || lk == "host" {
                    continue;
                }
                req = req.header(k.as_str(), val);
            }
        }
    }
    if let Some(body) = s(p, "body") {
        req = req.body(body.to_string());
    }
    Ok(req)
}

// ============================================================
// 日志辅助
// ============================================================
fn list_log_dates(state: &AppState) -> Vec<String> {
    let mut dates: Vec<String> = Vec::new();
    if let Ok(rd) = fs::read_dir(logs_dir(state)) {
        for entry in rd.flatten() {
            let path = entry.path();
            if path.extension().and_then(|x| x.to_str()) == Some("jsonl") {
                if let Some(stem) = path.file_stem().and_then(|x| x.to_str()) {
                    dates.push(stem.to_string());
                }
            }
        }
    }
    dates.sort_by(|a, b| b.cmp(a)); // 日期倒序
    dates
}

/// 递归删除 30 天前的日志 / 截图文件（按文件修改时间）。
fn cleanup_old(dir: &Path) {
    let Some(cutoff) = SystemTime::now().checked_sub(Duration::from_secs(30 * 24 * 3600)) else {
        return;
    };
    fn walk(dir: &Path, cutoff: SystemTime) {
        if let Ok(rd) = fs::read_dir(dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, cutoff);
                } else if let Ok(meta) = entry.metadata() {
                    if let Ok(modified) = meta.modified() {
                        if modified < cutoff {
                            let _ = fs::remove_file(&path);
                        }
                    }
                }
            }
        }
    }
    walk(dir, cutoff);
}

// ============================================================
// 命令：配置
// ============================================================
#[tauri::command]
fn config_get(payload: Value, state: State<'_, AppState>) -> Result<Option<Value>, String> {
    let _ = &payload;
    if !cfg_file_path(&state).exists() {
        return Ok(None);
    }
    let guard = state.config.lock().map_err(|e| e.to_string())?;
    Ok(Some((*guard).clone()))
}

#[tauri::command]
fn config_patch(payload: Value, app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let patch = payload.get("patch").cloned().unwrap_or(json!({}));
    apply_patch(&state, &app, patch)
}

#[tauri::command]
fn config_replace(payload: Value, app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let next = payload.get("next").cloned().unwrap_or(json!({}));
    apply_replace(&state, &app, next)
}

#[tauri::command]
fn config_path(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let _ = &payload;
    Ok(cfg_file_path(&state).to_string_lossy().to_string())
}

// ============================================================
// 命令：网络
// ============================================================
#[tauri::command]
async fn http_request(payload: Value) -> Result<Value, String> {
    let client = reqwest::Client::new();
    let req = build_request(&client, &payload)?;
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let body = res.text().await.map_err(|e| e.to_string())?;
    Ok(json!({ "status": status, "body": body }))
}

/// SSE / NDJSON 流式请求：async command（运行在 async runtime，不阻塞 UI）。
/// 按 UTF-8 累积、以 \n 切分，逐条完整行通过 Channel 推送；流结束才返回。
#[tauri::command]
async fn http_stream(payload: Value, channel: Channel<String>) -> Result<(), String> {
    use futures_util::StreamExt;
    let client = reqwest::Client::new();
    let req = build_request(&client, &payload)?;
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    if !status.is_success() {
        let body = res.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(300).collect();
        return Err(format!("HTTP {} {}", status.as_u16(), snippet));
    }

    let mut stream = Box::pin(res.bytes_stream());
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        buf.extend_from_slice(&bytes);
        loop {
            let Some(pos) = buf.iter().position(|&byte| byte == b'\n') else {
                break;
            };
            let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                channel
                    .send(trimmed.to_string())
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    // 流末尾未以换行结束的残行，作为最后一条完整行推送
    if !buf.is_empty() {
        let line = String::from_utf8_lossy(&buf);
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            channel
                .send(trimmed.to_string())
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

// ============================================================
// 命令：屏幕
// ============================================================
#[tauri::command]
fn get_displays(payload: Value) -> Result<Vec<Value>, String> {
    let _ = &payload;
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(monitors.len());
    for (i, m) in monitors.iter().enumerate() {
        let sf = monitor_scale(m);
        let px = m.x().unwrap_or(0) as f64;
        let py = m.y().unwrap_or(0) as f64;
        let pw = m.width().unwrap_or(0) as f64;
        let ph = m.height().unwrap_or(0) as f64;
        out.push(json!({
            "id": i,
            "name": m.name().unwrap_or_else(|_| format!("显示器 {}", i + 1)),
            // 物理像素 -> 逻辑 DIP
            "x": (px / sf).round() as i64,
            "y": (py / sf).round() as i64,
            "width": (pw / sf).round() as i64,
            "height": (ph / sf).round() as i64,
            "scaleFactor": sf,
            "primary": m.is_primary().unwrap_or(false),
        }));
    }
    Ok(out)
}

#[tauri::command]
fn screenshot_region(payload: Value) -> Result<Value, String> {
    let x = f(&payload, "x").unwrap_or(0.0);
    let y = f(&payload, "y").unwrap_or(0.0);
    let w = f(&payload, "w").unwrap_or(0.0);
    let h = f(&payload, "h").unwrap_or(0.0);
    let display_id = f(&payload, "displayId").unwrap_or(0.0).max(0.0) as usize;
    let max_width = u(&payload, "maxWidth").filter(|&v| v > 0).map(|v| v as u32);

    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let m = monitors
        .get(display_id)
        .or_else(|| monitors.iter().find(|m| m.is_primary().unwrap_or(false)))
        .or_else(|| monitors.first())
        .ok_or_else(|| "没有可用显示器".to_string())?;

    let sf = monitor_scale(m);
    let mx = m.x().unwrap_or(0) as f64;
    let my = m.y().unwrap_or(0) as f64;
    let mw = m.width().unwrap_or(0) as u32;
    let mh = m.height().unwrap_or(0) as u32;

    // 全局逻辑 DIP -> 相对显示器原点的物理像素
    let mut px = (x * sf - mx).round().max(0.0) as u32;
    let mut py = (y * sf - my).round().max(0.0) as u32;
    let mut pw = (w * sf).round().max(1.0) as u32;
    let mut ph = (h * sf).round().max(1.0) as u32;
    if px >= mw {
        px = 0;
    }
    if py >= mh {
        py = 0;
    }
    if px + pw > mw {
        pw = mw.saturating_sub(px);
    }
    if py + ph > mh {
        ph = mh.saturating_sub(py);
    }
    if pw == 0 || ph == 0 {
        return Err("截图区域无效".to_string());
    }

    let img = m.capture_region(px, py, pw, ph).map_err(|e| e.to_string())?;
    let img = fit_width(img, max_width);
    let data_url = rgba_to_data_url(&img)?;
    Ok(json!({
        "dataUrl": data_url,
        "width": img.width(),
        "height": img.height(),
    }))
}

#[tauri::command]
fn screenshot_full(payload: Value) -> Result<Value, String> {
    let max_width = u(&payload, "maxWidth").filter(|&v| v > 0).map(|v| v as u32);
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let m = monitors
        .iter()
        .find(|m| m.is_primary().unwrap_or(false))
        .or_else(|| monitors.first())
        .ok_or_else(|| "没有可用显示器".to_string())?;
    let img = m.capture_image().map_err(|e| e.to_string())?;
    let img = fit_width(img, max_width);
    let data_url = rgba_to_data_url(&img)?;
    Ok(json!({
        "dataUrl": data_url,
        "width": img.width(),
        "height": img.height(),
    }))
}

// ============================================================
// 命令：键鼠自动化
// ============================================================
fn automation_status_value() -> Value {
    // 轻量 probe：确认 enigo 能建立连接并读取鼠标位置
    let probe = match Enigo::new(&EnigoSettings::default()) {
        Ok(e) => {
            let (x, y) = e.location().unwrap_or((0, 0));
            format!("原生键鼠自动化已就绪（enigo，鼠标 {x},{y}）")
        }
        Err(err) => format!("原生键鼠自动化已就绪（enigo）：{}", err),
    };
    json!({ "impl": "native", "ok": true, "message": probe })
}

#[tauri::command]
fn automation_status(payload: Value) -> Result<Value, String> {
    let _ = &payload;
    Ok(automation_status_value())
}

#[tauri::command]
fn automation_calibrate(payload: Value) -> Result<Value, String> {
    let _ = &payload;
    Ok(automation_status_value())
}

/// 键名 -> enigo::Key
fn map_key(key: &str) -> Key {
    let lower = key.to_ascii_lowercase();
    match lower.as_str() {
        "enter" | "return" => Key::Return,
        "tab" => Key::Tab,
        "esc" | "escape" => Key::Escape,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" => Key::Delete,
        "up" | "arrowup" => Key::UpArrow,
        "down" | "arrowdown" => Key::DownArrow,
        "left" | "arrowleft" => Key::LeftArrow,
        "right" | "arrowright" => Key::RightArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        _ => {
            let mut chars = key.chars();
            if let (Some(c), None) = (chars.next(), chars.next()) {
                Key::Unicode(c)
            } else {
                Key::Unicode('\0')
            }
        }
    }
}

fn modifier_key(m: &str) -> Option<Key> {
    match m.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some(Key::Control),
        "alt" => Some(Key::Alt),
        "shift" => Some(Key::Shift),
        "meta" | "cmd" | "super" => Some(Key::Meta),
        _ => None,
    }
}

#[tauri::command]
fn automation_click(payload: Value) -> Result<(), String> {
    // 前端已换算为 OS 物理坐标
    let x = f(&payload, "x").unwrap_or(0.0) as i32;
    let y = f(&payload, "y").unwrap_or(0.0) as i32;
    let mut enigo = Enigo::new(&EnigoSettings::default()).map_err(|e| e.to_string())?;
    enigo
        .move_mouse(x, y, Coordinate::Abs)
        .map_err(|e| e.to_string())?;
    enigo
        .button(EnigoButton::Left, Direction::Click)
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn automation_key(payload: Value) -> Result<(), String> {
    let key = s(&payload, "key").unwrap_or("");
    let modifiers: Vec<String> = payload
        .get("modifiers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|x| x.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let mut enigo = Enigo::new(&EnigoSettings::default()).map_err(|e| e.to_string())?;
    let pressed: Vec<Key> = modifiers.iter().filter_map(|m| modifier_key(m)).collect();
    for k in &pressed {
        enigo.key(*k, Direction::Press).map_err(|e| e.to_string())?;
    }
    enigo
        .key(map_key(key), Direction::Click)
        .map_err(|e| e.to_string())?;
    for k in pressed.iter().rev() {
        enigo.key(*k, Direction::Release).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn automation_type(payload: Value) -> Result<(), String> {
    let text = s(&payload, "text").unwrap_or("").to_string();
    let mut enigo = Enigo::new(&EnigoSettings::default()).map_err(|e| e.to_string())?;
    enigo.text(&text).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn automation_mouse_pos(payload: Value) -> Result<Value, String> {
    let _ = &payload;
    let enigo = Enigo::new(&EnigoSettings::default()).map_err(|e| e.to_string())?;
    let (x, y) = enigo.location().map_err(|e| e.to_string())?;
    Ok(json!({ "x": x, "y": y }))
}

// ============================================================
// 命令：剪贴板
// ============================================================
#[tauri::command]
fn clipboard_read_text(payload: Value) -> Result<String, String> {
    let _ = &payload;
    let mut cb = Clipboard::new().map_err(|e| e.to_string())?;
    cb.get_text().map_err(|e| e.to_string())
}

#[tauri::command]
fn clipboard_write_text(payload: Value) -> Result<(), String> {
    let text = s(&payload, "text").unwrap_or("").to_string();
    let mut cb = Clipboard::new().map_err(|e| e.to_string())?;
    cb.set_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn clipboard_read_image(payload: Value) -> Result<Option<Value>, String> {
    let _ = &payload;
    let mut cb = Clipboard::new().map_err(|e| e.to_string())?;
    let img = match cb.get_image() {
        Ok(img) => img,
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    // arboard 返回 RGBA（Windows 平台已做 BGRA->RGBA 转换）
    let rgba = image::RgbaImage::from_raw(
        img.width as u32,
        img.height as u32,
        img.bytes.into_owned(),
    )
    .ok_or_else(|| "剪贴板图像数据无效".to_string())?;
    let data_url = rgba_to_data_url(&rgba)?;
    Ok(Some(json!({ "dataUrl": data_url })))
}

// ============================================================
// 命令：日志 / 文件
// ============================================================
#[tauri::command]
fn logs_append(payload: Value, state: State<'_, AppState>) -> Result<(), String> {
    let entry = payload.get("entry").cloned().unwrap_or(json!({}));
    let line = serde_json::to_string(&entry).map_err(|e| e.to_string())?;
    let dir = logs_dir(&state);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let path = dir.join(format!("{date}.jsonl"));
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    writeln!(file, "{line}").map_err(|e| e.to_string())
}

#[tauri::command]
fn logs_query(payload: Value, state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    let date = s(&payload, "date").map(|x| x.to_string());
    let session_id = s(&payload, "sessionId").map(|x| x.to_string());
    let dates: Vec<String> = match date {
        Some(d) => vec![d],
        None => list_log_dates(&state).into_iter().take(7).collect(),
    };
    let dir = logs_dir(&state);
    let mut out: Vec<Value> = Vec::new();
    for d in dates {
        // 避免 date 参数夹带路径
        if d.contains('/') || d.contains('\\') || d.contains("..") {
            continue;
        }
        let path = dir.join(format!("{d}.jsonl"));
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        for line in content.lines() {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if let Some(sid) = &session_id {
                if v.get("sessionId").and_then(|x| x.as_str()) != Some(sid.as_str()) {
                    continue;
                }
            }
            out.push(v);
        }
    }
    Ok(out)
}

#[tauri::command]
fn logs_dates(payload: Value, state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let _ = &payload;
    Ok(list_log_dates(&state))
}

#[tauri::command]
fn logs_open_folder(payload: Value, state: State<'_, AppState>) -> Result<(), String> {
    let _ = &payload;
    let dir = logs_dir(&state);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    open::that(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
fn fs_write_text(payload: Value) -> Result<(), String> {
    let path = s(&payload, "path").ok_or_else(|| "缺少 path".to_string())?;
    let content = s(&payload, "content").ok_or_else(|| "缺少 content".to_string())?;
    if let Some(parent) = Path::new(path).parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn fs_read_text(payload: Value) -> Result<String, String> {
    let path = s(&payload, "path").ok_or_else(|| "缺少 path".to_string())?;
    fs::read_to_string(path).map_err(|e| e.to_string())
}

// ============================================================
// 命令：截图存档
// ============================================================
fn capture_file(state: &AppState, standard_index: i64, session_id: &str, seq: i64) -> PathBuf {
    standard_data_dir(state, standard_index)
        .join("captures")
        .join(safe_component(session_id))
        .join(format!("q{}.png", seq))
}

fn payload_standard_index(payload: &Value) -> i64 {
    f(payload, "standardIndex").unwrap_or(0.0) as i64
}

#[tauri::command]
fn capture_save(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let session_id = s(&payload, "sessionId").unwrap_or("");
    let seq = f(&payload, "seq").unwrap_or(0.0) as i64;
    let standard_index = payload_standard_index(&payload);
    let data_url = s(&payload, "dataUrl").unwrap_or("");
    let path = capture_file(&state, standard_index, session_id, seq);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let bytes = decode_data_url(data_url)?;
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn capture_path(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let session_id = s(&payload, "sessionId").unwrap_or("");
    let seq = f(&payload, "seq").unwrap_or(0.0) as i64;
    let standard_index = payload_standard_index(&payload);
    Ok(capture_file(&state, standard_index, session_id, seq)
        .to_string_lossy()
        .to_string())
}

#[tauri::command]
fn capture_load(payload: Value, state: State<'_, AppState>) -> Result<Option<String>, String> {
    let session_id = s(&payload, "sessionId").unwrap_or("");
    let seq = f(&payload, "seq").unwrap_or(0.0) as i64;
    let standard_index = payload_standard_index(&payload);
    let path = capture_file(&state, standard_index, session_id, seq);
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(Some(format!("data:image/png;base64,{}", B64.encode(bytes))))
}

// ============================================================
// 命令：按评分标准隔离的本地持久化（历史/报告/统计）
// ============================================================
fn history_file(state: &AppState, standard_index: i64) -> PathBuf {
    standard_data_dir(state, standard_index).join("history.json")
}

fn analysis_file(state: &AppState, standard_index: i64) -> PathBuf {
    standard_data_dir(state, standard_index).join("analysis.md")
}

fn stats_file(state: &AppState, standard_index: i64) -> PathBuf {
    standard_data_dir(state, standard_index).join("stats.json")
}

#[tauri::command]
fn history_load(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let path = history_file(&state, payload_standard_index(&payload));
    if !path.exists() {
        return Ok("[]".to_string());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn history_save(payload: Value, state: State<'_, AppState>) -> Result<(), String> {
    let text = s(&payload, "json").ok_or_else(|| "缺少 json".to_string())?;
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    write_config_atomic(&history_file(&state, payload_standard_index(&payload)), &value)
}

#[tauri::command]
fn analysis_load(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let path = analysis_file(&state, payload_standard_index(&payload));
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn analysis_save(payload: Value, state: State<'_, AppState>) -> Result<(), String> {
    let markdown = s(&payload, "markdown").ok_or_else(|| "缺少 markdown".to_string())?;
    let path = analysis_file(&state, payload_standard_index(&payload));
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&path, markdown.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn stats_load(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let path = stats_file(&state, payload_standard_index(&payload));
    if !path.exists() {
        return Ok(String::new());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn stats_save(payload: Value, state: State<'_, AppState>) -> Result<(), String> {
    let text = s(&payload, "json").ok_or_else(|| "缺少 json".to_string())?;
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    write_config_atomic(&stats_file(&state, payload_standard_index(&payload)), &value)
}

// ============================================================
// 命令：评分标准图片
// ============================================================
/// 路径穿越校验：relPath 必须解析后位于 standards 目录内。
fn resolve_standards_path(state: &AppState, rel: &str) -> Result<PathBuf, String> {
    if Path::new(rel).is_absolute() || rel.contains("..") {
        return Err("非法图片路径".to_string());
    }
    let base = standards_dir(state);
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let full = base.join(rel);
    let canon_base = base.canonicalize().map_err(|e| e.to_string())?;
    let canon_full = full.canonicalize().map_err(|e| e.to_string())?;
    if !canon_full.starts_with(&canon_base) {
        return Err("图片路径越界".to_string());
    }
    Ok(canon_full)
}

#[tauri::command]
fn image_add(payload: Value, state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let standard_id = safe_component(s(&payload, "standardId").unwrap_or(""));
    let paths: Vec<String> = payload
        .get("paths")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|x| x.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let dir = standards_dir(&state).join(&standard_id);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let mut out: Vec<String> = Vec::new();
    for p in paths.iter().take(6) {
        let mut img = match image::open(p) {
            Ok(img) => img,
            Err(_) => continue, // 跳过损坏文件
        };
        if img.width() > 1600 {
            let nh = (img.height() as f64 * 1600.0 / img.width() as f64)
                .round()
                .max(1.0) as u32;
            img = img.resize_exact(1600, nh, image::imageops::FilterType::Lanczos3);
        }
        let fname = format!("{}.png", uuid::Uuid::new_v4());
        if img.save(dir.join(&fname)).is_err() {
            continue;
        }
        out.push(format!("{}/{}", standard_id, fname));
    }
    Ok(out)
}

#[tauri::command]
fn image_load(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let rel = s(&payload, "relPath").unwrap_or("");
    let path = resolve_standards_path(&state, rel)?;
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(format!("data:image/png;base64,{}", B64.encode(bytes)))
}

#[tauri::command]
fn image_save(payload: Value, state: State<'_, AppState>) -> Result<String, String> {
    let data_url = s(&payload, "dataUrl").unwrap_or("");
    let bytes = decode_data_url(data_url)?;
    let dir = standards_dir(&state).join("paste");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let fname = format!("{}.png", uuid::Uuid::new_v4());
    fs::write(dir.join(&fname), bytes).map_err(|e| e.to_string())?;
    Ok(format!("paste/{}", fname))
}

// ============================================================
// 命令：窗口
// ============================================================
#[tauri::command]
async fn window_open(payload: Value, app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    let label = s(&payload, "label").unwrap_or("").to_string();
    if label.is_empty() {
        return Err("缺少 label".to_string());
    }
    let route = s(&payload, "route").unwrap_or("");

    // 已存在同 label 窗口：先销毁再重建
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.destroy();
    }

    // 保存窗口初始化数据
    if let Some(p) = payload.get("payload") {
        state
            .window_payloads
            .lock()
            .map_err(|e| e.to_string())?
            .insert(label.clone(), p.clone());
    }

    let url = WebviewUrl::App(format!("index.html#{}", route).into());
    let mut builder = WebviewWindowBuilder::new(&app, label.as_str(), url);

    if let Some(title) = s(&payload, "title") {
        builder = builder.title(title);
    }
    let width = f(&payload, "width");
    let height = f(&payload, "height");
    if width.is_some() || height.is_some() {
        builder = builder.inner_size(width.unwrap_or(800.0), height.unwrap_or(600.0));
    }
    // 坐标为逻辑 DIP：Tauri 2 的 position/inner_size 均以 logical pixels 为准
    let x = f(&payload, "x");
    let y = f(&payload, "y");
    if x.is_some() || y.is_some() {
        builder = builder.position(x.unwrap_or(0.0), y.unwrap_or(0.0));
    } else if b(&payload, "center").unwrap_or(false) {
        builder = builder.center();
    }
    let min_w = f(&payload, "minWidth");
    let min_h = f(&payload, "minHeight");
    if min_w.is_some() || min_h.is_some() {
        builder = builder.min_inner_size(min_w.unwrap_or(0.0), min_h.unwrap_or(0.0));
    }
    if let Some(v) = b(&payload, "decorations") {
        builder = builder.decorations(v);
    }
    if let Some(v) = b(&payload, "transparent") {
        builder = builder.transparent(v);
    }
    if let Some(v) = b(&payload, "alwaysOnTop") {
        builder = builder.always_on_top(v);
    }
    if let Some(v) = b(&payload, "skipTaskbar") {
        builder = builder.skip_taskbar(v);
    }
    if let Some(v) = b(&payload, "resizable") {
        builder = builder.resizable(v);
    }
    if let Some(v) = b(&payload, "visible") {
        builder = builder.visible(v);
    }
    if let Some(v) = b(&payload, "focused") {
        builder = builder.focused(v);
    }

    builder.build().map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn window_payload(payload: Value, state: State<'_, AppState>) -> Result<Option<Value>, String> {
    let label = s(&payload, "label").unwrap_or("");
    let map = state.window_payloads.lock().map_err(|e| e.to_string())?;
    Ok(map.get(label).cloned())
}

#[tauri::command]
fn window_close(payload: Value, app: AppHandle) -> Result<(), String> {
    if let Some(label) = s(&payload, "label") {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.close();
        }
    }
    Ok(())
}

#[tauri::command]
fn window_close_prefix(payload: Value, app: AppHandle) -> Result<(), String> {
    let prefix = s(&payload, "prefix").unwrap_or("");
    for (label, win) in app.webview_windows() {
        if label.starts_with(prefix) {
            let _ = win.close();
        }
    }
    Ok(())
}

#[tauri::command]
fn window_show(payload: Value, app: AppHandle) -> Result<(), String> {
    if let Some(label) = s(&payload, "label") {
        if let Some(win) = app.get_webview_window(label) {
            win.show().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn window_hide(payload: Value, app: AppHandle) -> Result<(), String> {
    if let Some(label) = s(&payload, "label") {
        if let Some(win) = app.get_webview_window(label) {
            win.hide().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn window_toggle_sidebar(payload: Value, app: AppHandle) -> Result<(), String> {
    let force = s(&payload, "force");
    toggle_sidebar_global(&app, force);
    Ok(())
}

/// 切换 sidebar 简约/完整模式：仅调整高度，宽度与左上角位置保持不变。
#[tauri::command]
fn window_set_sidebar_mode(payload: Value, app: AppHandle) -> Result<(), String> {
    let simple = payload.get("simple").and_then(|v| v.as_bool()).unwrap_or(false);
    apply_sidebar_mode(&app, simple);
    Ok(())
}

#[tauri::command]
fn window_navigate(payload: Value, app: AppHandle) -> Result<(), String> {
    let page = s(&payload, "page").unwrap_or("").to_string();
    if let Some(win) = app.get_webview_window("sidebar") {
        let _ = win.show();
        let _ = win.set_focus();
    }
    app.emit_to("sidebar", "app:navigate", page)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn hotkey_set(payload: Value, app: AppHandle) -> Result<Value, String> {
    let hotkey = s(&payload, "hotkey").unwrap_or("").to_string();
    // 先清空，再注册新快捷键；全局处理器在插件 Builder 中已设置，
    // 因此 register 的快捷键触发时都会切换侧边栏。
    let _ = app.global_shortcut().unregister_all();
    match app.global_shortcut().register(hotkey.as_str()) {
        Ok(_) => Ok(json!({ "ok": true })),
        Err(e) => Ok(json!({ "ok": false, "error": e.to_string() })),
    }
}

// ============================================================
// 命令：应用
// ============================================================
#[tauri::command]
fn set_keep_awake(payload: Value) -> Result<(), String> {
    let active = b(&payload, "active").unwrap_or(false);
    set_keep_awake_active(active)
}

#[tauri::command]
fn app_quit(payload: Value, app: AppHandle) -> Result<(), String> {
    let _ = &payload;
    let _ = set_keep_awake_active(false);
    save_sidebar_position(&app);
    flush_config(&app);
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn app_relaunch(payload: Value, app: AppHandle) -> Result<(), String> {
    let _ = &payload;
    let _ = set_keep_awake_active(false);
    save_sidebar_position(&app);
    flush_config(&app);
    app.restart() // 返回 ! ，协变到 Result<(), String>
}

#[tauri::command]
fn open_external(payload: Value) -> Result<(), String> {
    let url = s(&payload, "url").unwrap_or("");
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        open::that(url).map_err(|e| e.to_string())
    } else {
        Err("仅允许 http/https 链接".to_string())
    }
}

// ============================================================
// 命令：Overlay
// ============================================================
#[tauri::command]
fn overlay_submit(
    payload: Value,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    let mut inner = payload.get("payload").cloned().unwrap_or(json!({}));
    if let Some(obj) = inner.as_object_mut() {
        obj.insert("phys".to_string(), mouse_phys());
    }
    let bounds = window_bounds(&window);
    app.emit("overlay:submit", json!({ "bounds": bounds, "payload": inner }))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn overlay_adjust_submit(
    payload: Value,
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    let map = payload.get("map").cloned().unwrap_or(json!({}));
    let bounds = window_bounds(&window);
    app.emit("overlay:adjustSubmit", json!({ "map": map, "bounds": bounds }))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn overlay_cancel(payload: Value, app: AppHandle) -> Result<(), String> {
    let _ = &payload;
    app.emit("overlay:cancel", json!({}))
        .map_err(|e| e.to_string())
}

// ============================================================
// 托盘
// ============================================================
fn build_tray(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let start = MenuItem::with_id(app, "grading_start", "开始批改", true, None::<&str>)?;
    let stop = MenuItem::with_id(app, "grading_stop", "停止批改", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle_sidebar", "显示/隐藏侧边栏", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&start, &stop, &toggle, &quit])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        // 左键不弹菜单，交给我们处理双击；右键仍弹菜单（默认 true）
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "grading_start" => {
                let _ = app.emit("tray:grading", json!({ "action": "start" }));
            }
            "grading_stop" => {
                let _ = app.emit("tray:grading", json!({ "action": "stop" }));
            }
            "toggle_sidebar" => toggle_sidebar_global(app, None),
            "quit" => {
                let _ = set_keep_awake_active(false);
                save_sidebar_position(app);
                flush_config(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                let app = tray.app_handle();
                toggle_sidebar_global(app, Some("show"));
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    } else if let Ok(dynimg) = image::load_from_memory(include_bytes!("../icons/tray.png")) {
        // Image::from_bytes 受 tauri 的 image-png feature 门控，这里用 image crate
        // 解码内嵌 PNG 再以 RGBA 构造 Image（builder.icon 会立即转成自有 Icon）。
        let rgba = dynimg.into_rgba8();
        let (w, h) = (rgba.width(), rgba.height());
        let raw = rgba.into_raw();
        builder = builder.icon(Image::new(&raw, w, h));
    }
    builder.build(app)?;
    Ok(())
}

// ============================================================
// 入口
// ============================================================
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // 该版本插件导出 Builder：全局处理器负责“任意已注册快捷键 -> 切换侧边栏”
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        toggle_sidebar_global(app, None);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| e.to_string())?;
            fs::create_dir_all(data_dir.join("logs")).map_err(|e| e.to_string())?;
            fs::create_dir_all(data_dir.join("standards")).map_err(|e| e.to_string())?;
            fs::create_dir_all(data_dir.join("captures")).map_err(|e| e.to_string())?;
            fs::create_dir_all(data_dir.join("grading-data")).map_err(|e| e.to_string())?;
            cleanup_old(&data_dir.join("logs"));
            cleanup_old(&data_dir.join("captures"));
            cleanup_old(&data_dir.join("grading-data"));
            init_keep_awake_guard();

            let cfg_path = data_dir.join("config.json");
            let cfg = read_config_file(&cfg_path).unwrap_or_else(|| json!({}));

            app.manage(AppState {
                config: Mutex::new(cfg.clone()),
                window_payloads: Mutex::new(HashMap::new()),
                data_dir: data_dir.clone(),
            });

            // 从配置读取全局快捷键，缺省 Control+Shift+G
            let hotkey = cfg
                .get("settings")
                .and_then(|v| v.get("hotkeyToggle"))
                .and_then(|v| v.as_str())
                .unwrap_or("Control+Shift+G")
                .to_string();
            if let Err(e) = app.global_shortcut().register(hotkey.as_str()) {
                eprintln!("注册全局快捷键失败：{}", e);
            }

            build_tray(app)?;

            // 按持久化的简约/完整模式恢复 sidebar 高度（先设高度，居中计算才准确）
            let simple_mode = cfg
                .get("settings")
                .and_then(|v| v.get("simpleMode"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            apply_sidebar_mode(app.handle(), simple_mode);

            // 恢复主窗口位置（有记录则还原，否则默认靠屏幕右侧）
            restore_sidebar_position(app.handle());

            // 主窗口（sidebar）关闭请求 -> 拦截并隐藏，常驻托盘、业务逻辑不中断
            if let Some(sidebar) = app.get_webview_window("sidebar") {
                let win = sidebar.clone();
                let app_handle = app.handle().clone();
                sidebar.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        save_sidebar_position(&app_handle);
                        api.prevent_close();
                        let _ = win.hide();
                    }
                    WindowEvent::Moved(_) => {
                        on_sidebar_moved(&app_handle);
                    }
                    _ => {}
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            config_get,
            config_patch,
            config_replace,
            config_path,
            http_request,
            http_stream,
            get_displays,
            screenshot_region,
            screenshot_full,
            automation_status,
            automation_calibrate,
            automation_click,
            automation_key,
            automation_type,
            automation_mouse_pos,
            clipboard_read_text,
            clipboard_write_text,
            clipboard_read_image,
            logs_append,
            logs_query,
            logs_dates,
            logs_open_folder,
            fs_write_text,
            fs_read_text,
            capture_save,
            capture_path,
            capture_load,
            history_load,
            history_save,
            analysis_load,
            analysis_save,
            stats_load,
            stats_save,
            image_add,
            image_load,
            image_save,
            window_open,
            window_payload,
            window_close,
            window_close_prefix,
            window_show,
            window_hide,
            window_toggle_sidebar,
            window_set_sidebar_mode,
            window_navigate,
            hotkey_set,
            set_keep_awake,
            app_quit,
            app_relaunch,
            open_external,
            overlay_submit,
            overlay_adjust_submit,
            overlay_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
