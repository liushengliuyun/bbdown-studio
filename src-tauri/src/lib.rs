use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use encoding_rs::GBK;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

// ---------------------------------------------------------------------------
// Settings & state
// ---------------------------------------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    output_dir: String,
    cookie: String,
    bbdown_path: String,
    ffmpeg_path: String,
    theme: String,
    default_dfn: String,
    default_encoding: String,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            output_dir: String::new(),
            cookie: String::new(),
            bbdown_path: String::new(),
            ffmpeg_path: String::new(),
            theme: "dark".into(),
            default_dfn: String::new(),
            default_encoding: "avc,hevc,av1".into(),
        }
    }
}

struct AppState {
    settings: Mutex<Settings>,
    /// task id -> pid of the running BBDown process
    tasks: Mutex<HashMap<String, u32>>,
    cancelled: Mutex<HashSet<String>>,
}

fn config_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_config_dir() {
        dir
    } else {
        PathBuf::from(".")
    }
}

fn default_output_dir(app: &AppHandle) -> String {
    let base = app
        .path()
        .video_dir()
        .or_else(|_| app.path().home_dir().map(|h| h.join("Videos")))
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("BBDown").to_string_lossy().to_string()
}

fn load_settings(app: &AppHandle) -> Settings {
    let path = config_dir(app).join("settings.json");
    let mut s: Settings = fs::read_to_string(&path)
        .ok()
        .and_then(|txt| serde_json::from_str(&txt).ok())
        .unwrap_or_default();
    if s.output_dir.trim().is_empty() {
        s.output_dir = default_output_dir(app);
    }
    if s.theme.trim().is_empty() {
        s.theme = "dark".into();
    }
    s
}

// ---------------------------------------------------------------------------
// Tools & process helpers
// ---------------------------------------------------------------------------

fn find_tool(app: &AppHandle, override_path: &str, name: &str) -> Result<PathBuf, String> {
    let trimmed = override_path.trim();
    if !trimmed.is_empty() {
        let p = PathBuf::from(trimmed);
        if p.is_file() {
            return Ok(p);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("bbdown").join(name));
        candidates.push(dir.join("resources").join("bbdown").join(name));
        candidates.push(dir.join(name));
    }
    if let Ok(exe) = app.path().executable_dir() {
        candidates.push(exe.join("bbdown").join(name));
        candidates.push(exe.join("resources").join("bbdown").join(name));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("bbdown")
            .join(name),
    );
    for c in candidates {
        if c.is_file() {
            return Ok(c);
        }
    }
    Err(format!(
        "找不到内置的 {name}，请在设置中手动指定它的路径"
    ))
}

fn decode_bytes(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => {
            let (cow, _, _) = GBK.decode(bytes);
            cow.into_owned()
        }
    }
}

/// BBDown prints lines like `[2026-12-17 17:47:06.010] - text`; drop the timestamp for display.
fn strip_prefix(line: &str) -> String {
    let t = line.trim();
    if let Some(rest) = t.strip_prefix('[') {
        if let Some(pos) = rest.find(']') {
            let after = rest[pos + 1..].trim_start();
            if let Some(after) = after.strip_prefix("- ") {
                return after.trim().to_string();
            }
            if let Some(after) = after.strip_prefix('-') {
                return after.trim().to_string();
            }
        }
    }
    t.to_string()
}

fn read_raw_line<R: BufRead>(r: &mut R) -> std::io::Result<Option<String>> {
    let mut buf = Vec::new();
    let n = r.read_until(b'\n', &mut buf)?;
    if n == 0 {
        Ok(None)
    } else {
        Ok(Some(decode_bytes(&buf)))
    }
}

fn kill_pid(pid: u32) {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    hide_window(&mut cmd);
    let _ = cmd.output();
}

fn write_settings_file(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let dir = config_dir(app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let txt = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(dir.join("settings.json"), txt).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Bilibili login (QR login + login status)
// ---------------------------------------------------------------------------

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const COOKIE_KEYS: [&str; 6] = [
    "SESSDATA",
    "bili_jct",
    "DedeUserID",
    "DedeUserID__ckMd5",
    "sid",
    "buvid3",
];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LoginStatus {
    logged_in: bool,
    username: String,
    mid: u64,
    avatar: String,
    vip: bool,
    message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QrLoginInfo {
    key: String,
    image: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct QrPollResult {
    state: String,
    message: String,
    login: Option<LoginStatus>,
}

fn guest_status(message: impl Into<String>) -> LoginStatus {
    LoginStatus {
        logged_in: false,
        username: String::new(),
        mid: 0,
        avatar: String::new(),
        vip: false,
        message: message.into(),
    }
}

#[allow(deprecated)]
fn build_http_client() -> Result<reqwest::Client, String> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    let tls = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化 TLS 失败：{e}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    reqwest::Client::builder()
        .use_preconfigured_tls(tls)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{e}"))
}

fn header_safe(value: &str) -> String {
    value.replace(['\r', '\n'], " ").trim().to_string()
}

async fn fetch_login_status(cookie: &str) -> LoginStatus {
    let cookie = cookie.trim();
    if cookie.is_empty() {
        return guest_status("未登录（游客模式）");
    }
    let client = match build_http_client() {
        Ok(c) => c,
        Err(e) => return guest_status(e),
    };
    let resp = client
        .get("https://api.bilibili.com/x/web-interface/nav")
        .header("Cookie", header_safe(cookie))
        .header("User-Agent", UA)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await;
    match resp {
        Ok(r) => {
            let text = r.text().await.unwrap_or_default();
            let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let code = v.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
            let data = v.get("data").cloned().unwrap_or(Value::Null);
            let is_login = data
                .get("isLogin")
                .and_then(|x| x.as_bool())
                .unwrap_or(false);
            if code == 0 && is_login {
                LoginStatus {
                    logged_in: true,
                    username: data
                        .get("uname")
                        .and_then(|x| x.as_str())
                        .unwrap_or("已登录")
                        .to_string(),
                    mid: data.get("mid").and_then(|x| x.as_u64()).unwrap_or(0),
                    avatar: data
                        .get("face")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string(),
                    vip: data
                        .get("vipStatus")
                        .and_then(|x| x.as_i64())
                        .unwrap_or(0)
                        == 1,
                    message: "已登录".into(),
                }
            } else if code == -101 || code == -102 || !is_login {
                guest_status("Cookie 未登录或已失效")
            } else {
                guest_status(format!("Bilibili 返回异常（code {code}）"))
            }
        }
        Err(e) => guest_status(format!("无法连接 Bilibili：{e}")),
    }
}

#[tauri::command]
async fn check_login(
    state: State<'_, AppState>,
    cookie: Option<String>,
) -> Result<LoginStatus, String> {
    let c = cookie.unwrap_or_else(|| state.settings.lock().unwrap().cookie.clone());
    Ok(fetch_login_status(&c).await)
}

#[tauri::command]
async fn start_qr_login() -> Result<QrLoginInfo, String> {
    let client = build_http_client()?;
    let resp = client
        .get("https://passport.bilibili.com/x/passport-login/web/qrcode/generate")
        .header("User-Agent", UA)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| format!("获取登录二维码失败：{e}"))?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析登录二维码接口失败：{e}"))?;
    let code = v.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
    if code != 0 {
        let msg = v
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("未知错误");
        return Err(format!("获取登录二维码失败：{msg}"));
    }
    let data = v.get("data").ok_or("登录接口未返回二维码数据")?;
    let url = data
        .get("url")
        .and_then(|x| x.as_str())
        .ok_or("登录接口未返回二维码链接")?
        .to_string();
    let key = data
        .get("qrcode_key")
        .and_then(|x| x.as_str())
        .ok_or("登录接口未返回二维码 key")?
        .to_string();

    let qr = qrcode::QrCode::with_error_correction_level(url.as_bytes(), qrcode::EcLevel::M)
        .map_err(|e| format!("生成二维码失败：{e}"))?;
    let svg = qr
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(280, 280)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#111827"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build();
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(svg.as_bytes());
    Ok(QrLoginInfo {
        key,
        image: format!("data:image/svg+xml;base64,{b64}"),
    })
}

fn cookie_from_login_response(headers: &reqwest::header::HeaderMap, url: &str) -> String {
    let mut map: HashMap<String, String> = HashMap::new();
    for hv in headers.get_all("set-cookie").iter() {
        if let Ok(s) = hv.to_str() {
            let first = s.split(';').next().unwrap_or("");
            if let Some((k, v)) = first.split_once('=') {
                let k = k.trim();
                let v = v.trim();
                if COOKIE_KEYS.contains(&k) && !v.is_empty() {
                    map.insert(k.to_string(), v.to_string());
                }
            }
        }
    }
    // Some fields also appear in the redirect URL query; use them as a fallback.
    if let Ok(parsed) = reqwest::Url::parse(url) {
        for (k, v) in parsed.query_pairs() {
            let k = k.to_string();
            if COOKIE_KEYS.contains(&k.as_str()) && !map.contains_key(&k) && !v.is_empty() {
                map.insert(k, v.to_string());
            }
        }
    }
    ["SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "sid"]
        .iter()
        .filter_map(|k| map.get(*k).map(|v| format!("{k}={v}")))
        .collect::<Vec<_>>()
        .join("; ")
}

#[tauri::command]
async fn poll_qr_login(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> Result<QrPollResult, String> {
    let client = build_http_client()?;
    let mut poll_url = reqwest::Url::parse(
        "https://passport.bilibili.com/x/passport-login/web/qrcode/poll",
    )
    .map_err(|e| e.to_string())?;
    poll_url.query_pairs_mut().append_pair("qrcode_key", &key);
    let resp = client
        .get(poll_url)
        .header("User-Agent", UA)
        .header("Referer", "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| format!("查询扫码状态失败：{e}"))?;
    let headers = resp.headers().clone();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析扫码结果失败：{e}"))?;
    let code = v.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
    if code != 0 {
        let msg = v
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("未知错误");
        return Ok(QrPollResult {
            state: "error".into(),
            message: format!("扫码接口异常：{msg}"),
            login: None,
        });
    }
    let data = v.get("data").cloned().unwrap_or(Value::Null);
    let sc = data.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
    match sc {
        0 => {
            let url = data.get("url").and_then(|x| x.as_str()).unwrap_or("");
            let cookie = cookie_from_login_response(&headers, url);
            if !cookie.contains("SESSDATA=") {
                return Ok(QrPollResult {
                    state: "error".into(),
                    message: "登录成功但未获取到 SESSDATA，请改用导入 BBDown.data 方式".into(),
                    login: None,
                });
            }
            let login = fetch_login_status(&cookie).await;
            {
                let mut s = state.settings.lock().unwrap();
                s.cookie = cookie;
                let _ = write_settings_file(&app, &s);
            }
            Ok(QrPollResult {
                state: "confirmed".into(),
                message: format!("登录成功：{}", login.username),
                login: Some(login),
            })
        }
        86101 => Ok(QrPollResult {
            state: "waiting".into(),
            message: "等待扫码…".into(),
            login: None,
        }),
        86090 => Ok(QrPollResult {
            state: "scanned".into(),
            message: "已扫码，请在手机上确认登录".into(),
            login: None,
        }),
        86038 => Ok(QrPollResult {
            state: "expired".into(),
            message: "二维码已失效，请点击刷新".into(),
            login: None,
        }),
        _ => Ok(QrPollResult {
            state: "error".into(),
            message: format!("扫码状态异常（{sc}）"),
            login: None,
        }),
    }
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoStream {
    index: u32,
    dfn: String,
    res: String,
    width: u32,
    height: u32,
    codec: String,
    fps: String,
    kbps: u32,
    size: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioStream {
    index: u32,
    codec: String,
    kbps: u32,
    size: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    index: u32,
    cid: String,
    title: String,
    duration: String,
    video_streams: Vec<VideoStream>,
    audio_streams: Vec<AudioStream>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoInfo {
    title: String,
    publish_time: String,
    up_url: String,
    pages: Vec<PageInfo>,
    log: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    bbdown_path: String,
    ffmpeg_path: String,
    version: String,
    config_dir: String,
    output_dir: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DownloadRequest {
    id: String,
    url: String,
    title: String,
    pages: Vec<u32>,
    quality: String,
    encoding: String,
    audio_only: bool,
    danmaku: bool,
    skip_cover: bool,
    skip_subtitle: bool,
    output_dir: String,
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

fn validate_cookie(cookie: &str) -> Result<(), String> {
    if cookie.trim().is_empty() {
        return Ok(());
    }
    if !cookie.contains("SESSDATA=") {
        let trimmed = cookie.trim_start();
        let looks_json = trimmed.starts_with('{') || trimmed.starts_with('[');
        let reason = if looks_json {
            "所选文件看起来是 JSON，不是 Cookie 文件。"
        } else {
            "所选内容不包含 SESSDATA，不是有效的 Bilibili 登录 Cookie。"
        };
        return Err(format!(
            "{reason}请选择 BBDown.data（位于 BBDown 程序目录，内容是一行形如 SESSDATA=…; bili_jct=… 的长字符串）。"
        ));
    }
    Ok(())
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> Result<(), String> {
    validate_cookie(&settings.cookie)?;
    write_settings_file(&app, &settings)?;
    *state.settings.lock().unwrap() = settings;
    Ok(())
}

#[tauri::command]
fn get_app_info(app: AppHandle, state: State<'_, AppState>) -> AppInfo {
    let s = state.settings.lock().unwrap().clone();
    let bbdown = find_tool(&app, &s.bbdown_path, "BBDown.exe");
    let ffmpeg = find_tool(&app, &s.ffmpeg_path, "ffmpeg.exe");
    let mut version = String::new();
    if let Ok(bb) = &bbdown {
        let mut cmd = Command::new(bb);
        cmd.arg("--help");
        hide_window(&mut cmd);
        if let Ok(out) = cmd.output() {
            let mut txt = decode_bytes(&out.stdout);
            txt.push_str(&decode_bytes(&out.stderr));
            if let Some(cap) = Regex::new(r"BBDown version\s+([\w.\-]+)").unwrap().captures(&txt) {
                version = format!("BBDown v{}", &cap[1]);
            } else {
                version = txt.lines().next().unwrap_or("").trim().to_string();
            }
        }
    }
    AppInfo {
        bbdown_path: bbdown.map(clean_path).unwrap_or_default(),
        ffmpeg_path: ffmpeg.map(clean_path).unwrap_or_default(),
        version,
        config_dir: clean_path(config_dir(&app)),
        output_dir: s.output_dir,
    }
}

/// Tauri's resource paths come back with the Windows verbatim prefix (`\\?\`); hide it in the UI.
fn clean_path(p: PathBuf) -> String {
    let s = p.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").map(|x| x.to_string()).unwrap_or(s)
}

fn run_probe(
    bbdown: &PathBuf,
    ffmpeg: Option<PathBuf>,
    url: &str,
    cookie: &str,
) -> Result<VideoInfo, String> {
    let mut cmd = Command::new(bbdown);
    // `-p ALL` is required: when the pasted URL contains `?p=N`, BBDown only
    // resolves stream info for that page, leaving every other page without
    // quality options. Forcing ALL makes it parse every page's streams.
    cmd.arg(url)
        .arg("-info")
        .arg("--show-all")
        .arg("-p")
        .arg("ALL")
        .arg("--skip-ai");
    if let Some(ff) = &ffmpeg {
        cmd.arg("--ffmpeg-path").arg(ff);
    }
    if !cookie.trim().is_empty() {
        cmd.arg("-c").arg(cookie.trim());
    }
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 BBDown 失败: {e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let read_all = |pipe: Option<Box<dyn std::io::Read + Send>>| -> std::thread::JoinHandle<Vec<String>> {
        std::thread::spawn(move || {
            let mut lines = Vec::new();
            if let Some(pipe) = pipe {
                let mut reader = BufReader::new(pipe);
                while let Ok(Some(line)) = read_raw_line(&mut reader) {
                    lines.push(line);
                }
            }
            lines
        })
    };
    let t_out = read_all(stdout.map(|s| Box::new(s) as Box<dyn std::io::Read + Send>));
    let t_err = read_all(stderr.map(|s| Box::new(s) as Box<dyn std::io::Read + Send>));

    let start = Instant::now();
    let mut timed_out = false;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(240) {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(e) => return Err(format!("等待 BBDown 失败: {e}")),
        }
    }
    let mut lines = t_out.join().unwrap_or_default();
    lines.extend(t_err.join().unwrap_or_default());
    if timed_out {
        return Err("解析超时（240 秒），请检查网络或链接".into());
    }

    let cleaned: Vec<String> = lines
        .iter()
        .map(|l| l.trim_end_matches(['\r', '\n']).to_string())
        .filter(|l| !l.trim().is_empty())
        .collect();
    parse_info(&cleaned)
}

fn parse_info(lines: &[String]) -> Result<VideoInfo, String> {
    let re_page = Regex::new(r"^P(\d+):\s*\[(\d+)\]\s*\[(.*)\]\s*\[([^\]]+)\]\s*$").unwrap();
    let re_video = Regex::new(
        r"^(\d+)\.\s*\[([^\]]+)\]\s*\[(\d+)x(\d+)\]\s*\[([^\]]+)\]\s*\[([^\]]+)\]\s*\[(\d+)\s*kbps\]\s*\[~([^\]]+)\]",
    )
    .unwrap();
    let re_audio = Regex::new(r"^(\d+)\.\s*\[([^\]]+)\]\s*\[(\d+)\s*kbps\]\s*\[~([^\]]+)\]").unwrap();
    let re_parsing = Regex::new(r"开始解析P(\d+)").unwrap();

    let mut title = String::new();
    let mut publish_time = String::new();
    let mut up_url = String::new();
    let mut pages: Vec<PageInfo> = Vec::new();
    let mut current_page: Option<usize> = None;

    for raw in lines {
        let line = strip_prefix(raw);
        if let Some(rest) = line.strip_prefix("视频标题:") {
            title = rest.trim().to_string();
            continue;
        }
        if let Some(rest) = line.strip_prefix("发布时间:") {
            publish_time = rest.trim().to_string();
            continue;
        }
        if let Some(rest) = line.strip_prefix("UP主页:") {
            up_url = rest.trim().to_string();
            continue;
        }
        if let Some(cap) = re_page.captures(&line) {
            let idx: u32 = cap[1].parse().unwrap_or(0);
            pages.push(PageInfo {
                index: idx,
                cid: cap[2].to_string(),
                title: cap[3].to_string(),
                duration: cap[4].to_string(),
                video_streams: Vec::new(),
                audio_streams: Vec::new(),
            });
            continue;
        }
        if let Some(cap) = re_parsing.captures(&line) {
            let idx: u32 = cap[1].parse().unwrap_or(0);
            current_page = pages.iter().position(|p| p.index == idx);
            continue;
        }
        if let Some(cap) = re_video.captures(&line) {
            if let Some(pi) = current_page {
                let width: u32 = cap[3].parse().unwrap_or(0);
                let height: u32 = cap[4].parse().unwrap_or(0);
                pages[pi].video_streams.push(VideoStream {
                    index: cap[1].parse().unwrap_or(0),
                    dfn: cap[2].to_string(),
                    res: format!("{width}x{height}"),
                    width,
                    height,
                    codec: cap[5].to_string(),
                    fps: cap[6].to_string(),
                    kbps: cap[7].parse().unwrap_or(0),
                    size: cap[8].trim().to_string(),
                });
            }
            continue;
        }
        if let Some(cap) = re_audio.captures(&line) {
            if let Some(pi) = current_page {
                pages[pi].audio_streams.push(AudioStream {
                    index: cap[1].parse().unwrap_or(0),
                    codec: cap[2].to_string(),
                    kbps: cap[3].parse().unwrap_or(0),
                    size: cap[4].trim().to_string(),
                });
            }
            continue;
        }
    }

    if title.is_empty() && pages.is_empty() {
        let tail: Vec<String> = lines
            .iter()
            .map(|l| strip_prefix(l))
            .filter(|l| !l.is_empty())
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        return Err(format!(
            "解析失败，BBDown 输出：\n{}",
            if tail.is_empty() { "（无输出）".into() } else { tail.join("\n") }
        ));
    }
    if pages.is_empty() {
        return Err("未解析到任何分P信息，请确认链接是否有效".into());
    }

    let log = lines
        .iter()
        .map(|l| strip_prefix(l))
        .filter(|l| !l.trim_start().starts_with("https://upos"))
        .collect();

    Ok(VideoInfo {
        title,
        publish_time,
        up_url,
        pages,
        log,
    })
}

#[tauri::command]
async fn probe_video(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    cookie: Option<String>,
) -> Result<VideoInfo, String> {
    let s = state.settings.lock().unwrap().clone();
    let bbdown = find_tool(&app, &s.bbdown_path, "BBDown.exe")?;
    let ffmpeg = find_tool(&app, &s.ffmpeg_path, "ffmpeg.exe").ok();
    let url_cookie = cookie.unwrap_or(s.cookie);
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("请输入 Bilibili 视频链接或 BV 号".into());
    }
    tauri::async_runtime::spawn_blocking(move || run_probe(&bbdown, ffmpeg, &url, &url_cookie))
    .await
    .map_err(|e| format!("解析线程异常: {e}"))?
}

#[tauri::command]
fn start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    req: DownloadRequest,
) -> Result<(), String> {
    let s = state.settings.lock().unwrap().clone();
    let bbdown = find_tool(&app, &s.bbdown_path, "BBDown.exe")?;
    let ffmpeg = find_tool(&app, &s.ffmpeg_path, "ffmpeg.exe")?;

    if req.pages.is_empty() {
        return Err("请至少选择一个分P".into());
    }
    let output_dir = if req.output_dir.trim().is_empty() {
        s.output_dir.clone()
    } else {
        req.output_dir.trim().to_string()
    };
    fs::create_dir_all(&output_dir).map_err(|e| format!("无法创建输出目录: {e}"))?;

    let select = req
        .pages
        .iter()
        .map(|p| p.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let mut args: Vec<String> = vec![req.url.trim().to_string()];
    args.push("-p".into());
    args.push(select);
    if !req.quality.trim().is_empty() {
        args.push("-q".into());
        args.push(req.quality.trim().to_string());
    }
    if !req.encoding.trim().is_empty() {
        args.push("-e".into());
        args.push(req.encoding.trim().to_string());
    }
    if req.audio_only {
        args.push("--audio-only".into());
    }
    if req.danmaku {
        args.push("-dd".into());
    }
    if req.skip_cover {
        args.push("--skip-cover".into());
    }
    if req.skip_subtitle {
        args.push("--skip-subtitle".into());
    }
    args.push("--skip-ai".into());
    args.push("--ffmpeg-path".into());
    args.push(ffmpeg.to_string_lossy().to_string());
    if !s.cookie.trim().is_empty() {
        args.push("-c".into());
        args.push(s.cookie.trim().to_string());
    }

    let task_id = req.id.clone();
    let title_for_log = req.title.clone();
    let page_total = req.pages.len() as f64;
    let app_handle = app.clone();
    let out_dir = output_dir.clone();

    std::thread::spawn(move || {
        let mut cmd = Command::new(&bbdown);
        cmd.args(&args);
        cmd.current_dir(&out_dir);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        hide_window(&mut cmd);

        let mut child: Child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app_handle.emit(
                    "task-done",
                    serde_json::json!({
                        "id": task_id, "status": "error",
                        "error": format!("启动 BBDown 失败: {e}"), "outputDir": out_dir
                    }),
                );
                return;
            }
        };
        let pid = child.id();
        {
            let state = app_handle.state::<AppState>();
            state.tasks.lock().unwrap().insert(task_id.clone(), pid);
        }
        let _ = app_handle.emit(
            "task-log",
            serde_json::json!({ "id": task_id, "line": format!("开始下载：{title_for_log}") }),
        );

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        // stderr reader forwards lines as logs
        let err_app = app_handle.clone();
        let err_id = task_id.clone();
        let t_err = std::thread::spawn(move || {
            if let Some(pipe) = stderr {
                let mut reader = BufReader::new(pipe);
                while let Ok(Some(line)) = read_raw_line(&mut reader) {
                    let cleaned = strip_prefix(&line);
                    if cleaned.is_empty() {
                        continue;
                    }
                    let _ = err_app.emit(
                        "task-log",
                        serde_json::json!({ "id": err_id, "line": cleaned }),
                    );
                }
            }
        });

        let mut total = page_total.max(1.0);
        let mut page_idx: f64 = 1.0;
        let mut frac: f64 = 0.0;
        let mut stage = "准备中".to_string();
        let mut saw_done = false;
        let mut recent: Vec<String> = Vec::new();

        if let Some(pipe) = stdout {
            let mut reader = BufReader::new(pipe);
            while let Ok(Some(raw)) = read_raw_line(&mut reader) {
                let line = strip_prefix(&raw);
                if line.is_empty() || line.trim_start().starts_with("https://upos") {
                    continue;
                }
                recent.push(line.clone());
                if recent.len() > 12 {
                    recent.remove(0);
                }

                // progress state machine
                let mut changed = false;
                if line.contains("开始解析P") {
                    if let Some(cap) = Regex::new(r"\((\d+)\s+of\s+(\d+)\)").unwrap().captures(&line) {
                        page_idx = cap[1].parse::<f64>().unwrap_or(page_idx);
                        total = cap[2].parse::<f64>().unwrap_or(total).max(1.0);
                    }
                    stage = "解析视频信息".into();
                    frac = 0.05;
                    changed = true;
                } else if line.contains("开始下载P") && line.contains("视频") {
                    stage = "下载视频中".into();
                    frac = 0.2;
                    changed = true;
                } else if line.contains("合并视频分片") || line.contains("清理分片") {
                    // BBDown logs 清理分片 right after 合并视频分片 and again after audio
                    if line.contains("合并视频分片") {
                        stage = "合并视频分片".into();
                        frac = 0.42;
                        changed = true;
                    }
                } else if line.contains("开始下载P") && line.contains("音频") {
                    stage = "下载音频中".into();
                    frac = 0.52;
                    changed = true;
                } else if line.contains("合并音频分片") {
                    stage = "合并音频分片".into();
                    frac = 0.66;
                    changed = true;
                } else if line.contains("下载P") && line.contains("完毕") {
                    stage = "准备合并音视频".into();
                    frac = 0.82;
                    changed = true;
                } else if line.contains("开始合并音视频") {
                    stage = "合并音视频".into();
                    frac = 0.88;
                    changed = true;
                } else if line.contains("清理临时文件") {
                    stage = "清理临时文件".into();
                    frac = 0.95;
                    changed = true;
                } else if line == "任务完成" {
                    stage = "已完成".into();
                    frac = 1.0;
                    saw_done = true;
                    changed = true;
                } else if line.contains("开始解析AI字幕") || line.contains("开始下载AI字幕") {
                    stage = "处理字幕".into();
                    frac = 0.9;
                    changed = true;
                }

                if changed {
                    let progress = (((page_idx - 1.0) + frac) / total).clamp(0.0, 1.0) * 100.0;
                    let _ = app_handle.emit(
                        "task-progress",
                        serde_json::json!({
                            "id": task_id,
                            "stage": stage,
                            "progress": progress.round() as i64
                        }),
                    );
                }
                let _ = app_handle.emit(
                    "task-log",
                    serde_json::json!({ "id": task_id, "line": line }),
                );
            }
        }

        let status = child.wait();
        let _ = t_err.join();

        let was_cancelled = {
            let state = app_handle.state::<AppState>();
            state.tasks.lock().unwrap().remove(&task_id);
            let removed = state.cancelled.lock().unwrap().remove(&task_id);
            removed
        };

        let (final_status, error) = if was_cancelled {
            ("cancelled", None)
        } else if status.map(|s| s.success()).unwrap_or(false) && saw_done {
            ("done", None)
        } else {
            let msg = recent
                .iter()
                .rev()
                .find(|l| !l.starts_with("清理") && !l.starts_with("任务"))
                .cloned()
                .unwrap_or_else(|| "BBDown 异常退出".into());
            ("error", Some(msg))
        };

        let _ = app_handle.emit(
            "task-done",
            serde_json::json!({
                "id": task_id,
                "status": final_status,
                "error": error,
                "outputDir": out_dir
            }),
        );
    });

    Ok(())
}

#[tauri::command]
fn cancel_download(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let pid = state.tasks.lock().unwrap().get(&id).copied();
    match pid {
        Some(pid) => {
            state.cancelled.lock().unwrap().insert(id);
            kill_pid(pid);
            Ok(())
        }
        None => Err("任务未在运行".into()),
    }
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径为空".into());
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", trimmed]);
        hide_window(&mut cmd);
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let p = PathBuf::from(trimmed);
    if !p.exists() {
        return Err(format!("路径不存在: {}", p.display()));
    }
    let mut cmd = Command::new("explorer");
    cmd.arg(&p);
    cmd.spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn read_cookie_file(path: String) -> Result<String, String> {
    let bytes = fs::read(path.trim()).map_err(|e| format!("读取文件失败: {e}"))?;
    let text = if bytes.starts_with(&[0xFF, 0xFE]) {
        // UTF-16 LE
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&bytes[3..]).to_string()
    } else {
        decode_bytes(&bytes)
    };
    let cookie = text
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();
    if cookie.is_empty() {
        return Err("文件内容为空".into());
    }
    if !cookie.contains("SESSDATA=") {
        let looks_json = (text.trim_start().starts_with('{') || text.trim_start().starts_with('['))
            && !text.contains("; ");
        let reason = if looks_json {
            "所选文件看起来是 JSON，不是 Cookie 文件。".to_string()
        } else {
            "所选文件不包含 SESSDATA，不是有效的 Bilibili 登录 Cookie。".to_string()
        };
        return Err(format!(
            "{reason}请选择 BBDown.data（通常位于 BBDown 程序目录，内容是一行形如 SESSDATA=…; bili_jct=… 的长字符串）。"
        ));
    }
    Ok(cookie)
}

#[tauri::command]
fn load_history(app: AppHandle) -> Vec<Value> {
    let path = config_dir(&app).join("history.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok())
        .unwrap_or_default()
}

#[tauri::command]
fn save_history(app: AppHandle, entries: Vec<Value>) -> Result<(), String> {
    let dir = config_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let txt = serde_json::to_string_pretty(&entries).map_err(|e| e.to_string())?;
    fs::write(dir.join("history.json"), txt).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let settings = load_settings(app.handle());
            app.manage(AppState {
                settings: Mutex::new(settings),
                tasks: Mutex::new(HashMap::new()),
                cancelled: Mutex::new(HashSet::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            get_app_info,
            probe_video,
            start_download,
            cancel_download,
            open_path,
            read_cookie_file,
            load_history,
            save_history,
            check_login,
            start_qr_login,
            poll_qr_login,
        ])
        .build(tauri::generate_context!())
        .expect("error while building BBDown Studio")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app_handle.state::<AppState>();
                let pids: Vec<u32> = state.tasks.lock().unwrap().values().copied().collect();
                for pid in pids {
                    kill_pid(pid);
                }
            }
        });
}
