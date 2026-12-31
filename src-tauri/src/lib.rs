//! Pi Web MarkDown — Tauri 2 desktop shell.
//!
//! The shell owns the window, folder pickers (triggered from the sidebar's
//! filter dropdown), single-instance handling and a small config file. The reader UI
//! and file API are served in-process by the shared Rust server (`pi-md-server`)
//! on a stable loopback port, so settings in localStorage survive folder switches
//! and restarts, and no external Node runtime is needed.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use include_dir::{include_dir, Dir};
use pi_md_server as server;
use serde::{Deserialize, Serialize};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, DragDropEvent, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const APP_NAME: &str = "Pi Web MarkDown";

// ---------- config ----------

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
struct Config {
    last_root: Option<String>,
    window: Option<WindowState>,
    desktop_port: Option<u16>,
}

/// Window bounds persisted between runs. `width`/`height` are the inner size
/// and `x`/`y` the outer position, all in **logical** pixels so they stay
/// independent of the display scale factor (the builder's `inner_size` and
/// `position` also take logical pixels, while the window getters return
/// physical ones — mixing the two multiplies the bounds by the scale factor
/// on every launch).
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowState {
    width: f64,
    height: f64,
    x: f64,
    y: f64,
    maximized: bool,
    /// False only for configs written before bounds were stored in logical
    /// pixels; those values are physical and are converted on read.
    #[serde(default)]
    logical: bool,
}

fn read_config(path: &Path) -> Config {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_config(path: &Path, cfg: &Config) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(cfg) {
        let _ = fs::write(path, text);
    }
}

// ---------- app state ----------

struct AppState {
    config_path: PathBuf,
    port: Mutex<u16>,
    server: Mutex<Option<Arc<server::ServerState>>>,
    root: Mutex<Option<PathBuf>>,
}

// ---------- paths ----------

fn clean_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

fn home_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .home_dir()
        .ok()
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
        .unwrap_or_default()
}

// ---------- first-run demo folder ----------

const DEMO_DIR_NAME: &str = "Pi Web MarkDown";

const DEMO_WELCOME: &str = r#"# 欢迎使用 Pi Web MarkDown

这是一个本地 Markdown 阅读与编辑工具。现在打开的是首次启动时自动创建的示例目录，里面只有两份说明文档，随时可以换成自己的笔记。

## 常用操作

- **切换视图**：顶栏右侧的「预览 / 源码 / 分栏」。分栏左边看效果，右边直接改原文。
- **保存**：在源码或分栏里修改 `.md` 笔记后，按 `Ctrl+S` 或点顶栏「保存」。保存后可以继续编辑。
- **打开自己的文档**：点左侧文件筛选框，在下拉里选择「打开新文件」或「打开新文件夹」；也可以把文件或文件夹直接拖进窗口。
- **外观**：点文件筛选框上方的齿轮，可以切换主题、字号、内容宽度和界面语言。

## 继续浏览

同目录的 [Markdown 示例](./示例.md) 演示了表格、代码、数学公式和流程图。看完之后，这个示例目录可以直接删除。
"#;

const DEMO_GUIDE: &str = r#"# Markdown 示例

## 表格与列表

| 视图 | 用途 |
| --- | --- |
| 预览 | 只读查看渲染效果 |
| 源码 | 直接编辑 Markdown 原文 |
| 分栏 | 左侧预览、右侧编辑，各占一半，改动即时呈现 |

- 支持 GFM 表格、任务列表与脚注
- 支持 `行内代码` 与代码块高亮
- 支持 LaTeX 数学公式与 Mermaid 图表

## 代码

```js
function greet(name) {
  return `你好，${name}！`;
}
console.log(greet("Pi Web MarkDown"));
```

## 数学公式

行内公式：$E = mc^2$

$$
\int_0^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

## 流程图

```mermaid
flowchart LR
  A[打开文件夹] --> B[选择 Markdown 文件]
  B --> C{预览 / 源码 / 分栏}
  C -->|预览| D[阅读渲染结果]
  C -->|分栏| E[边看边改]
```

回到 [欢迎页](./欢迎.md)。
"#;

fn write_if_missing(path: &Path, content: &str) {
    if path.exists() {
        return;
    }
    let _ = fs::write(path, content);
}

/// The folder shown when there is no CLI target and no usable `lastRoot`.
/// Created under Documents on first launch so the window never starts empty
/// and the user is not stopped by a folder picker; falls back to HOME if the
/// demo folder cannot be created. Existing files are never overwritten.
fn demo_root(app: &AppHandle) -> PathBuf {
    let home = home_dir(app);
    let base = app.path().document_dir().unwrap_or_else(|_| home.clone());
    let dir = base.join(DEMO_DIR_NAME);
    if fs::create_dir_all(&dir).is_ok() {
        write_if_missing(&dir.join("欢迎.md"), DEMO_WELCOME);
        write_if_missing(&dir.join("示例.md"), DEMO_GUIDE);
        dir
    } else {
        home
    }
}

// ---------- embedded web server ----------

static DIST: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/resources/dist");

fn embedded_asset(rel: &str) -> Option<&'static [u8]> {
    DIST.get_file(rel).map(|file| file.contents())
}

fn ensure_server(state: &Arc<AppState>, root: &Path, library_open: bool) -> Result<u16, String> {
    let mut guard = state.server.lock().unwrap();
    if let Some(existing) = guard.as_ref() {
        existing.set_root(root)?;
        return Ok(*state.port.lock().unwrap());
    }
    let cfg = read_config(&state.config_path);
    let (port, embedded) = server::start(root.to_path_buf(), cfg.desktop_port, library_open, embedded_asset)?;
    *state.port.lock().unwrap() = port;
    *guard = Some(embedded);
    if cfg.desktop_port != Some(port) {
        let mut next = cfg;
        next.desktop_port = Some(port);
        write_config(&state.config_path, &next);
    }
    Ok(port)
}

fn switch_root(state: &Arc<AppState>, root: &Path, library_open: bool) -> Result<(), String> {
    let root = clean_path(fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));
    ensure_server(state, &root, library_open)?;
    *state.root.lock().unwrap() = Some(root);
    Ok(())
}


fn remember_root(state: &Arc<AppState>, root: &Path) {
    let mut cfg = read_config(&state.config_path);
    cfg.last_root = Some(root.to_string_lossy().to_string());
    write_config(&state.config_path, &cfg);
}

// ---------- targets ----------

struct Target {
    root: PathBuf,
    file: Option<String>,
}

fn resolve_target(input: &Path) -> Option<Target> {
    let abs = clean_path(fs::canonicalize(input).unwrap_or_else(|_| input.to_path_buf()));
    let meta = fs::metadata(&abs).ok()?;
    if meta.is_dir() {
        Some(Target {
            root: abs,
            file: None,
        })
    } else if meta.is_file() {
        Some(Target {
            root: abs.parent()?.to_path_buf(),
            file: abs
                .file_name()
                .map(|name| name.to_string_lossy().into_owned()),
        })
    } else {
        None
    }
}

fn encode_component(text: &str) -> String {
    let mut out = String::new();
    for byte in text.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn message_error(title: &str, detail: &str) {
    let _ = rfd::MessageDialog::new()
        .set_title(APP_NAME)
        .set_description(format!("{title}\n\n{detail}"))
        .set_level(rfd::MessageLevel::Error)
        .show();
}

// ---------- window ----------

fn is_local_app_host(host: Option<&str>) -> bool {
    matches!(
        host,
        Some("127.0.0.1") | Some("localhost") | Some("tauri.localhost")
    )
}

fn browser_args() -> String {
    // `--no-sandbox`: recent WebView2 runtimes occasionally never deliver the
    // completion of AddScriptToExecuteOnDocumentCreated when the renderer is
    // sandboxed (wry then waits forever while the window is being built, which
    // shows up as a blank window). Chromium's sandbox cannot be relied on to
    // start here, so it is disabled by default. Set PI_MD_WEBVIEW_SANDBOX=1 to
    // keep it on.
    let mut args = String::from(
        "--lang=zh-CN --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
    );
    let sandbox_on = std::env::var("PI_MD_WEBVIEW_SANDBOX").map(|v| v == "1").unwrap_or(false);
    if !sandbox_on {
        args.push_str(" --no-sandbox");
    }
    if let Ok(extra) = std::env::var("PI_MD_EXTRA_BROWSER_ARGS") {
        args.push(' ');
        args.push_str(&extra);
    }
    args
}

fn create_main_window(app: &AppHandle, url: &str, state: &Arc<AppState>) -> Result<(), String> {
    let parsed = Url::parse(url).map_err(|e| e.to_string())?;
    let cfg = read_config(&state.config_path);
    let app_for_nav = app.clone();
    let browser_args = browser_args();
    // The window starts on a bundled placeholder page (so it paints at once and
    // the WebView is fully up), then moves to the embedded server.
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(APP_NAME)
        .inner_size(1280.0, 900.0)
        .min_inner_size(680.0, 440.0)
        .initialization_script("window.__PI_MD_DESKTOP__ = true;")
        .additional_browser_args(&browser_args)
        .on_document_title_changed(|window, title| {
            if !title.is_empty() {
                let _ = window.set_title(&title);
            }
        })
        .on_navigation(move |url| {
            if url.scheme() == "pi-md" {
                let app = app_for_nav.clone();
                match url.host_str() {
                    Some("pick-folder") => {
                        std::thread::spawn(move || choose_folder(&app));
                    }
                    Some("pick-file") => {
                        std::thread::spawn(move || choose_file(&app));
                    }
                    #[cfg(windows)]
                    Some("reveal") => reveal::request(&app),
                    _ => {}
                }
                return false;
            }
            let local = matches!(url.scheme(), "tauri" | "about")
                || (url.scheme() == "http" && is_local_app_host(url.host_str()));
            if local {
                true
            } else {
                if matches!(url.scheme(), "http" | "https" | "mailto") {
                    let _ = open::that(url.as_str());
                }
                false
            }
        })
        .on_new_window(|url, _features| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = open::that(url.as_str());
            }
            NewWindowResponse::Deny
        });
    #[cfg(windows)]
    {
        builder = builder.initialization_script(reveal::bridge(*state.port.lock().unwrap()));
    }
    if let Some(saved) = cfg.window.as_ref() {
        // Legacy configs stored physical pixels; convert them with the scale
        // factor of the primary monitor.
        let scale = app
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(1.0);
        let saved = normalize_window_state(saved, scale);
        if saved.width.is_finite()
            && saved.height.is_finite()
            && saved.width >= 640.0
            && saved.height >= 420.0
        {
            builder = builder.inner_size(saved.width, saved.height);
            if saved.x.is_finite() && saved.y.is_finite() {
                builder = builder.position(saved.x, saved.y);
            }
            if saved.maximized {
                builder = builder.maximized(true);
            }
        }
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    let _ = window.show();
    let win = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(80));
        for _ in 0..40 {
            let at_target = win
                .url()
                .map(|cur| {
                    cur.scheme() == "http"
                        && cur.host_str() == parsed.host_str()
                        && cur.port() == parsed.port()
                })
                .unwrap_or(false);
            if at_target {
                return;
            }
            let _ = win.navigate(parsed.clone());
            std::thread::sleep(Duration::from_millis(200));
        }
    });
    Ok(())
}

/// Convert a stored state to logical pixels. Only legacy entries (written
/// before bounds were stored in logical units) need conversion; they are
/// physical pixels divided by the current scale factor.
fn normalize_window_state(saved: &WindowState, scale: f64) -> WindowState {
    if saved.logical {
        return saved.clone();
    }
    let scale = if scale > 0.0 { scale } else { 1.0 };
    WindowState {
        width: saved.width / scale,
        height: saved.height / scale,
        x: saved.x / scale,
        y: saved.y / scale,
        maximized: saved.maximized,
        logical: true,
    }
}

fn save_window_state(window: &tauri::Window) {
    if window.label() != "main" {
        return;
    }
    let app = window.app_handle().clone();
    let state = app.state::<Arc<AppState>>().inner().clone();
    let Ok(size) = window.inner_size() else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let position = window.outer_position().ok();
    let maximized = window.is_maximized().unwrap_or(false);
    let mut cfg = read_config(&state.config_path);

    if maximized {
        // While maximized the getters report the full-screen bounds, so keep
        // the last normal bounds for when the window is restored later.
        if let Some(prev) = cfg.window.as_ref() {
            let prev = normalize_window_state(prev, scale);
            cfg.window = Some(WindowState {
                maximized: true,
                ..prev
            });
            write_config(&state.config_path, &cfg);
            return;
        }
    }

    let logical_size = size.to_logical::<f64>(scale);
    let logical_pos = position.map(|p| p.to_logical::<f64>(scale));
    cfg.window = Some(WindowState {
        width: logical_size.width,
        height: logical_size.height,
        x: logical_pos.map(|p| p.x).unwrap_or(0.0),
        y: logical_pos.map(|p| p.y).unwrap_or(0.0),
        maximized,
        logical: true,
    });
    write_config(&state.config_path, &cfg);
}

fn posix_text(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = text.strip_prefix("//?/UNC/") {
        format!("//{rest}")
    } else if let Some(rest) = text.strip_prefix("//?/") {
        rest.to_string()
    } else {
        text
    }
}

fn focus_window(window: &tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Deliver a shell event to the loaded frontend. Retries until the page
/// handler acknowledges, so events fired right after launch are not lost.
fn notify_host(app: &AppHandle, payload: serde_json::Value) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let data = payload.to_string();
    let script = format!(
        "(function(){{var h=window.__PI_MD_HOST_EVENT__;if(typeof h!=='function')return 'wait';try{{h({data});}}catch(e){{return 'error';}}return 'ok';}})()"
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(8);
    while std::time::Instant::now() < deadline {
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        if window
            .eval_with_callback(script.clone(), move |result| {
                let _ = tx.send(result);
            })
            .is_ok()
        {
            if let Ok(result) = rx.recv_timeout(Duration::from_millis(500)) {
                if result.contains("ok") {
                    return;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

// No HTTP endpoint or path-bearing navigation. A pi-md:// link alone cannot
// ask Explorer to do anything: retrieve a pending click from the app page.
#[cfg(windows)]
mod reveal {
    use super::*;

    fn app_page(port: u16) -> String {
        format!("window === top && location.origin === 'http://127.0.0.1:{port}' && location.pathname === '/'")
    }

    pub(super) fn bridge(port: u16) -> String {
        r#"(() => {
            if (!(APP_PAGE)) return;
            let pending;
            function finish(id, ok) {
                if (pending?.id !== id) return;
                clearTimeout(pending.timer);
                pending.resolve(ok);
                pending = undefined;
            }
            function reveal(root, path) {
                if (pending || !navigator.userActivation?.isActive) return Promise.resolve(false);
                return new Promise(resolve => {
                    const id = crypto.getRandomValues(new Uint32Array(1))[0];
                    const timer = setTimeout(() => finish(id, false), 10000);
                    pending = { id, resolve, timer, request: [id, root, path] };
                    try { location.href = 'pi-md://reveal'; } catch { finish(id, false); }
                });
            }
            reveal.take = () => {
                if (!pending) return;
                const request = pending.request;
                pending.request = undefined;
                return request;
            };
            reveal.finish = finish;
            Object.defineProperty(window, '__PI_MD_REVEAL__', { value: Object.freeze(reveal) });
        })();"#.replace("APP_PAGE", &app_page(port))
    }

    pub(super) fn request(app: &AppHandle) {
        let Some(window) = app.get_webview_window("main") else { return };
        let state = app.state::<Arc<AppState>>().inner().clone();
        let page = app_page(*state.port.lock().unwrap());
        let take = format!("({page}) && window.__PI_MD_REVEAL__?.take()");
        let reply = window.clone();
        let _ = window.eval_with_callback(take, move |result| {
            let Ok((id, root, path)) = serde_json::from_str::<(u32, String, String)>(&result) else {
                return;
            };
            let (state, page, reply) = (state.clone(), page.clone(), reply.clone());
            std::thread::spawn(move || {
                let server = state.server.lock().unwrap().clone();
                let ok = server.is_some_and(|s| s.with_reveal_target(&root, &path, select));
                let _ = reply.eval(format!("if ({page}) window.__PI_MD_REVEAL__?.finish({id}, {ok})"));
            });
        });
    }

    fn select(path: &Path) -> bool {
        use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr};
        #[link(name = "ole32")]
        unsafe extern "system" {
            fn CoInitialize(reserved: *const c_void) -> i32;
            fn CoUninitialize();
            fn CoTaskMemFree(ptr: *mut c_void);
        }
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn SHParseDisplayName(
                name: *const u16, context: *mut c_void, item: *mut *mut c_void,
                attributes: u32, out: *mut u32,
            ) -> i32;
            fn SHOpenFolderAndSelectItems(
                item: *const c_void, count: u32, children: *const *const c_void, flags: u32,
            ) -> i32;
        }
        let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        const SFGAO_FILESYSTEM: u32 = 0x40000000;
        const SFGAO_LINK: u32 = 0x10000;
        let mut attributes = 0;
        let mut item = ptr::null_mut();
        // The worker owns its COM apartment. cidl=0 takes one absolute PIDL,
        // opens the parent and selects that item, even for a directory.
        unsafe {
            if CoInitialize(ptr::null()) < 0 {
                return false;
            }
            let requested = SFGAO_FILESYSTEM | SFGAO_LINK;
            let hr = SHParseDisplayName(
                name.as_ptr(), ptr::null_mut(), &mut item, requested, &mut attributes,
            );
            let ok = hr == 0 && !item.is_null()
                && attributes & requested == SFGAO_FILESYSTEM
                && SHOpenFolderAndSelectItems(item, 0, ptr::null(), 0) == 0;
            CoTaskMemFree(item);
            CoUninitialize();
            ok
        }
    }
}

// WebView2 routes OS file drops to the shell, not the editor. Probe the
// client position before reading any bytes; never grant access to the source
// directory for an attachment. A tab change during the read cancels insertion.
fn handle_drop(app: &AppHandle, paths: &[PathBuf], x: f64, y: f64) {
    let Some(first) = paths.first() else { return };
    if !server::dropped::supported(paths) {
        return open_target(app, first);
    }
    let Some(window) = app.get_webview_window("main") else { return };
    let port = *app.state::<Arc<AppState>>().port.lock().unwrap();
    let local = format!("location.origin==='http://127.0.0.1:{port}' && location.pathname==='/'");
    let editor = ":is(textarea.md-editor,div.md-virtual-editor)";
    let probe = format!(
        "({local}) ? (document.elementFromPoint({x}/devicePixelRatio,{y}/devicePixelRatio)?.closest('{editor}[data-drop-id]')?.dataset.dropId || 'open') : 'ignore'"
    );
    let (tx, rx) = std::sync::mpsc::channel();
    if window.eval_with_callback(probe, move |result| { let _ = tx.send(result); }).is_err() {
        return;
    }
    let Ok(result) = rx.recv_timeout(Duration::from_secs(2)) else { return };
    let id = result.trim_matches('"');
    if id == "open" {
        return open_target(app, first);
    }
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return;
    }
    let files = serde_json::json!(server::dropped::read(paths));
    let _ = window.eval(format!(
        "if ({local}) document.querySelector('{editor}[data-drop-id=\"{id}\"]')?.dispatchEvent(new CustomEvent('pi-md-attach',{{detail:{files}}}));"
    ));
}

fn open_target(app: &AppHandle, input: &Path) {
    let Some(target) = resolve_target(input) else {
        message_error("文件夹不存在", &input.to_string_lossy());
        return;
    };
    let state = app.state::<Arc<AppState>>().inner().clone();

    if let Some(window) = app.get_webview_window("main") {
        if let Some(file_abs) = target.file.as_ref().map(|name| target.root.join(name)) {
            // A file opened while the app is running becomes a tab. The folder
            // root stays put; the file's directory is made readable for links
            // and saves.
            if let Some(server) = state.server.lock().unwrap().as_ref() {
                if let Some(parent) = file_abs.parent() {
                    server.allow_dir(parent);
                }
            }
            notify_host(app, serde_json::json!({
                "type": "openFiles",
                "paths": [posix_text(&file_abs)],
            }));
            focus_window(&window);
            return;
        }
        let root = clean_path(fs::canonicalize(&target.root).unwrap_or_else(|_| target.root.clone()));
        if let Err(err) = switch_root(&state, &root, true) {
            message_error("无法启动 Pi Web MarkDown 本地服务", &err);
            return;
        }
        remember_root(&state, &root);
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        notify_host(app, serde_json::json!({
            "type": "openFolder",
            "root": posix_text(&root),
            "name": name,
        }));
        focus_window(&window);
        return;
    }

    // Startup: switch to the target folder and create the window on it.
    if let Err(err) = switch_root(&state, &target.root, target.file.is_none()) {
        message_error("无法启动 Pi Web MarkDown 本地服务", &err);
        return;
    }
    if target.file.is_none() {
        remember_root(&state, &target.root);
    }

    let port = *state.port.lock().unwrap();
    let base = format!("http://127.0.0.1:{port}");
    let url = match &target.file {
        // A lone file starts in single-file mode: the folder tree stays hidden
        // until the user opens a folder.
        Some(file) => format!("{base}/?file={}&single=1", encode_component(file)),
        None => format!("{base}/"),
    };
    if let Err(err) = create_main_window(app, &url, &state) {
        message_error("无法创建窗口", &err);
    }
}

fn current_root(app: &AppHandle) -> PathBuf {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let root = state.root.lock().unwrap().clone();
    root.unwrap_or_else(|| home_dir(app))
}

fn choose_folder(app: &AppHandle) {
    let start = current_root(app);
    if let Some(picked) = rfd::FileDialog::new()
        .set_title("打开文件夹")
        .set_directory(&start)
        .pick_folder()
    {
        open_target(app, &picked);
    }
}

fn choose_file(app: &AppHandle) {
    let start = current_root(app);
    if let Some(picked) = rfd::FileDialog::new()
        .set_title("打开文件")
        .set_directory(&start)
        .add_filter("Markdown", &["md", "markdown", "mdx", "mdown", "txt"])
        .add_filter("所有文件", &["*"])
        .pick_file()
    {
        open_target(app, &picked);
    }
}

// ---------- entry ----------

fn cli_target() -> Option<PathBuf> {
    let exe = std::env::current_exe().unwrap_or_default();
    let cwd = std::env::current_dir().unwrap_or_default();
    for raw in std::env::args().skip(1) {
        if raw.starts_with('-') {
            continue;
        }
        let path = PathBuf::from(&raw);
        let abs = if path.is_absolute() {
            path
        } else {
            cwd.join(path)
        };
        if abs == exe {
            continue;
        }
        if resolve_target(&abs).is_some() {
            return Some(abs);
        }
    }
    None
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let mut opened = false;
            for raw in argv.iter().skip(1) {
                if raw.starts_with('-') {
                    continue;
                }
                let path = PathBuf::from(raw);
                let abs = if path.is_absolute() {
                    path
                } else {
                    Path::new(&cwd).join(path)
                };
                if resolve_target(&abs).is_some() {
                    open_target(app, &abs);
                    opened = true;
                    break;
                }
            }
            if !opened {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        }))
        .on_window_event(|window, event| match event {
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, position, .. }) => {
                let app = window.app_handle().clone();
                let paths = paths.clone();
                let (x, y) = (position.x, position.y);
                std::thread::spawn(move || handle_drop(&app, &paths, x, y));
            }
            WindowEvent::CloseRequested { .. } => save_window_state(window),
            _ => {}
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let config_path = handle
                .path()
                .app_config_dir()
                .map_err(|e| e.to_string())?
                .join("config.json");
            let cfg = read_config(&config_path);
            let state = Arc::new(AppState {
                config_path: config_path.clone(),
                port: Mutex::new(0),
                server: Mutex::new(None),
                root: Mutex::new(None),
            });
            app.manage(state);

            let mut target = cli_target();
            if target.is_none() {
                if let Some(last) = cfg.last_root.as_ref() {
                    let candidate = Path::new(last);
                    if resolve_target(candidate).is_some() {
                        target = Some(candidate.to_path_buf());
                    }
                }
            }
            if target.is_none() {
                // First launch (or the remembered folder is gone): open the
                // demo folder under Documents instead of popping a folder picker.
                target = Some(demo_root(&handle));
            }
            if let Some(path) = target {
                open_target(&handle, &path);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Pi Web MarkDown");

    app.run(|_app, _event| {});
}
