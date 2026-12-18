import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  Download,
  History as HistoryIcon,
  Settings as SettingsIcon,
  User,
  Video,
} from "lucide-react";
import {
  api,
  DEFAULT_DFNS,
  type AppInfo,
  type HistoryEntry,
  type LoginStatus,
  type Settings,
  type TaskDonePayload,
  type TaskLogPayload,
  type TaskProgressPayload,
  type VideoInfo,
} from "./api";
import { errMsg, type Task } from "./types";
import DownloadView, { type DownloadOptions } from "./views/DownloadView";
import HistoryView from "./views/HistoryView";
import SettingsView from "./views/SettingsView";

type View = "download" | "history" | "settings";

const FALLBACK_SETTINGS: Settings = {
  outputDir: "",
  cookie: "",
  bbdownPath: "",
  ffmpegPath: "",
  theme: "dark",
  defaultDfn: "",
  defaultEncoding: "avc,hevc,av1",
};

type TaskMeta = {
  title: string;
  url: string;
  pages: number[];
  outputDir: string;
};

export default function App() {
  const [view, setView] = useState<View>("download");
  const [settings, setSettings] = useState<Settings>(FALLBACK_SETTINGS);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  // Download form state (kept across tab switches)
  const [url, setUrl] = useState("");
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [selectedPages, setSelectedPages] = useState<Set<number>>(new Set());
  const [quality, setQuality] = useState("");
  const [encoding, setEncoding] = useState("avc,hevc,av1");
  const [options, setOptions] = useState<DownloadOptions>({
    audioOnly: false,
    danmaku: false,
    skipCover: false,
    skipSubtitle: false,
  });
  const [outputDir, setOutputDir] = useState("");

  const [tasks, setTasks] = useState<Task[]>([]);
  const tasksRef = useRef<Task[]>([]);
  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);
  const [now, setNow] = useState(() => Date.now());

  const [toast, setToast] = useState("");
  const toastTimer = useRef<number | undefined>(undefined);
  const metaRef = useRef<Record<string, TaskMeta>>({});
  const [loginStatus, setLoginStatus] = useState<LoginStatus | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), msg.length > 24 ? 5200 : 2400);
  }, []);

  const refreshLogin = useCallback(async (cookie?: string): Promise<LoginStatus | null> => {
    try {
      const st = await api.checkLogin(cookie);
      setLoginStatus(st);
      return st;
    } catch (e) {
      setLoginStatus({
        loggedIn: false,
        username: "",
        mid: 0,
        avatar: "",
        vip: false,
        message: errMsg(e),
      });
      return null;
    }
  }, []);

  // Initial load
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [s, a, h] = await Promise.all([
          api.getSettings(),
          api.getAppInfo(),
          api.loadHistory(),
        ]);
        if (!alive) return;
        setSettings(s);
        setAppInfo(a);
        setHistory(h || []);
        setOutputDir(s.outputDir);
        setQuality(s.defaultDfn || "");
        setEncoding(s.defaultEncoding || "avc,hevc,av1");
        void refreshLogin(s.cookie);
      } catch (e) {
        if (alive) showToast(`初始化失败：${errMsg(e)}`);
      }
    })();
    return () => {
      alive = false;
    };
  }, [showToast, refreshLogin]);

  // Theme
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme === "light" ? "light" : "dark";
  }, [settings.theme]);

  // Backend task events
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const attach = async () => {
      const uLog = await listen<TaskLogPayload>("task-log", (e) => {
        const { id, line } = e.payload;
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  logs:
                    t.logs.length >= 400
                      ? [...t.logs.slice(-399), line]
                      : [...t.logs, line],
                }
              : t,
          ),
        );
      });
      const uProgress = await listen<TaskProgressPayload>("task-progress", (e) => {
        const { id, stage, progress } = e.payload;
        setTasks((prev) =>
          prev.map((t) => (t.id === id ? { ...t, stage, progress } : t)),
        );
      });
      const uDone = await listen<TaskDonePayload>("task-done", (e) => {
        const p = e.payload;
        setTasks((prev) =>
          prev.map((t) =>
            t.id === p.id
              ? {
                  ...t,
                  status: p.status,
                  stage:
                    p.status === "done"
                      ? "已完成"
                      : p.status === "cancelled"
                        ? "已取消"
                        : "失败",
                  progress: p.status === "done" ? 100 : t.progress,
                  error: p.error ?? undefined,
                  endedAt: Date.now(),
                  outputDir: p.outputDir || t.outputDir,
                }
              : t,
          ),
        );
        if (p.status === "done") {
          const meta = metaRef.current[p.id];
          if (meta) {
            const entry: HistoryEntry = {
              id: p.id,
              title: meta.title,
              url: meta.url,
              pages: meta.pages,
              outputDir: p.outputDir || meta.outputDir,
              finishedAt: new Date().toISOString(),
            };
            setHistory((prev) => {
              const next = [entry, ...prev].slice(0, 300);
              api.saveHistory(next).catch(() => {});
              return next;
            });
            delete metaRef.current[p.id];
          }
        }
      });
      if (disposed) {
        uLog();
        uProgress();
        uDone();
        return;
      }
      unlisteners.push(uLog, uProgress, uDone);
    };
    attach().catch((e) => showToast(`事件监听失败：${errMsg(e)}`));
    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, [showToast]);

  // Elapsed timer
  const anyRunning = tasks.some((t) => t.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [anyRunning]);

  // ---- actions ----

  const handleProbe = async () => {
    setProbing(true);
    setProbeError("");
    try {
      const res = await api.probeVideo(url.trim());
      setInfo(res);
      const first = res.pages[0]?.index ?? 1;
      setSelectedPages(new Set([first]));
    } catch (e) {
      setInfo(null);
      setProbeError(errMsg(e));
    } finally {
      setProbing(false);
    }
  };

  const togglePage = (index: number) => {
    setSelectedPages((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const selectAllPages = () => {
    if (!info) return;
    setSelectedPages(new Set(info.pages.map((p) => p.index)));
  };

  const clearPages = () => setSelectedPages(new Set());

  const handleStart = async () => {
    if (!info) return;
    // Guard against double-clicks / re-entry before React re-renders the disabled button.
    if (tasksRef.current.some((t) => t.status === "running")) {
      showToast("已有下载任务正在进行，请等待完成");
      return;
    }
    const pages = [...selectedPages].sort((a, b) => a - b);
    if (pages.length === 0) return;
    const dir = outputDir.trim() || settings.outputDir;
    const id = crypto.randomUUID();
    const qualityArg = quality
      ? [quality, ...DEFAULT_DFNS.filter((d) => d !== quality)].join(",")
      : "";
    const meta: TaskMeta = {
      title: info.title,
      url: url.trim(),
      pages,
      outputDir: dir,
    };
    metaRef.current[id] = meta;

    const task: Task = {
      id,
      title: info.title,
      url: meta.url,
      pages,
      outputDir: dir,
      status: "running",
      stage: "启动中",
      progress: 0,
      logs: [],
      startedAt: Date.now(),
    };
    tasksRef.current = [task, ...tasksRef.current];
    setTasks((prev) => [task, ...prev]);
    setNow(Date.now());

    try {
      await api.startDownload({
        id,
        url: meta.url,
        title: info.title,
        pages,
        quality: qualityArg,
        encoding,
        audioOnly: options.audioOnly,
        danmaku: options.danmaku,
        skipCover: options.skipCover,
        skipSubtitle: options.skipSubtitle,
        outputDir: dir,
      });
    } catch (e) {
      const msg = errMsg(e);
      delete metaRef.current[id];
      tasksRef.current = tasksRef.current.map((t) =>
        t.id === id
          ? { ...t, status: "error", stage: "失败", error: msg, endedAt: Date.now() }
          : t,
      );
      setTasks((prev) =>
        prev.map((t) =>
          t.id === id
            ? { ...t, status: "error", stage: "失败", error: msg, endedAt: Date.now() }
            : t,
        ),
      );
    }
  };

  const handleCancelTask = async (id: string) => {
    try {
      await api.cancelDownload(id);
    } catch (e) {
      showToast(errMsg(e));
    }
  };

  const handleRemoveTask = (id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
  };

  const handleOpenPath = async (path: string) => {
    try {
      await api.openPath(path);
    } catch (e) {
      showToast(errMsg(e));
    }
  };

  const handleSaveSettings = async (next: Settings) => {
    await api.saveSettings(next);
    setSettings(next);
    setOutputDir(next.outputDir);
    setQuality(next.defaultDfn || "");
    setEncoding(next.defaultEncoding || "avc,hevc,av1");
    void refreshLogin(next.cookie);
  };

  const handleLoginSuccess = (login: LoginStatus, next: Settings) => {
    setLoginStatus(login);
    setSettings(next);
    setOutputDir(next.outputDir);
    setQuality(next.defaultDfn || "");
    setEncoding(next.defaultEncoding || "avc,hevc,av1");
  };

  const handleRefreshInfo = async () => {
    const a = await api.getAppInfo();
    setAppInfo(a);
    showToast("已重新检测工具路径");
  };

  const handleDeleteHistory = (id: string) => {
    setHistory((prev) => {
      const next = prev.filter((h) => h.id !== id);
      api.saveHistory(next).catch(() => {});
      return next;
    });
  };

  const handleClearHistory = () => {
    setHistory([]);
    api.saveHistory([]).catch(() => {});
  };

  const runningCount = tasks.filter((t) => t.status === "running").length;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">
            <Download size={20} strokeWidth={2.5} />
          </div>
          <div>
            <div className="brand-name">BBDown Studio</div>
            <div className="brand-sub">Bilibili 视频下载器</div>
          </div>
        </div>

        <nav className="nav">
          <button
            className={`nav-item ${view === "download" ? "active" : ""}`}
            onClick={() => setView("download")}
          >
            <Video size={18} />
            <span>下载</span>
            {runningCount > 0 && <span className="nav-badge">{runningCount}</span>}
          </button>
          <button
            className={`nav-item ${view === "history" ? "active" : ""}`}
            onClick={() => setView("history")}
          >
            <HistoryIcon size={18} />
            <span>历史</span>
            {history.length > 0 && <span className="nav-count">{history.length}</span>}
          </button>
          <button
            className={`nav-item ${view === "settings" ? "active" : ""}`}
            onClick={() => setView("settings")}
          >
            <SettingsIcon size={18} />
            <span>设置</span>
          </button>
        </nav>

        <button
          className="login-card"
          onClick={() => setView("settings")}
          title="查看账号登录状态"
        >
          {loginStatus?.loggedIn && loginStatus.avatar ? (
            <img
              className="login-avatar"
              src={loginStatus.avatar}
              alt=""
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className={`login-avatar fallback ${loginStatus?.loggedIn ? "in" : ""}`}>
              <User size={15} />
            </div>
          )}
          <div className="login-meta">
            <div className="login-name">
              {loginStatus === null
                ? "检查登录状态…"
                : loginStatus.loggedIn
                  ? loginStatus.username
                  : "未登录（游客）"}
            </div>
            <div className="login-sub">
              {loginStatus === null
                ? "正在查询…"
                : loginStatus.loggedIn
                  ? loginStatus.vip
                    ? "大会员 · 已登录"
                    : "B站账号 · 已登录"
                  : loginStatus.message.startsWith("无法连接") ||
                      loginStatus.message.startsWith("Bilibili")
                    ? loginStatus.message
                    : "清晰度最高约 480P"}
            </div>
          </div>
          <span className={`login-dot ${loginStatus?.loggedIn ? "on" : ""}`} />
        </button>

        <div className="sidebar-foot">
          <div className="tool-status">
            <span className={`status-dot ${appInfo?.bbdownPath ? "ok" : "warn"}`} />
            <span>{appInfo?.version || "BBDown 未检测到"}</span>
          </div>
          <div className="sidebar-note">内置 BBDown 与 FFmpeg</div>
        </div>
      </aside>

      <main className="main">
        <div className="main-inner">
          {view === "download" && (
            <DownloadView
              url={url}
              setUrl={setUrl}
              probing={probing}
              probeError={probeError}
              onProbe={handleProbe}
              info={info}
              selectedPages={selectedPages}
              togglePage={togglePage}
              selectAllPages={selectAllPages}
              clearPages={clearPages}
              quality={quality}
              setQuality={setQuality}
              encoding={encoding}
              setEncoding={setEncoding}
              options={options}
              setOptions={setOptions}
              outputDir={outputDir}
              setOutputDir={setOutputDir}
              tasks={tasks}
              now={now}
              downloading={runningCount > 0}
              onStart={handleStart}
              onCancelTask={handleCancelTask}
              onOpenPath={handleOpenPath}
              onRemoveTask={handleRemoveTask}
            />
          )}
          {view === "history" && (
            <HistoryView
              history={history}
              onOpenPath={handleOpenPath}
              onDelete={handleDeleteHistory}
              onClear={handleClearHistory}
            />
          )}
          {view === "settings" && (
            <SettingsView
              settings={settings}
              appInfo={appInfo}
              loginStatus={loginStatus}
              onSave={handleSaveSettings}
              onRefreshInfo={handleRefreshInfo}
              onRefreshLogin={refreshLogin}
              onLoginSuccess={handleLoginSuccess}
              onToast={showToast}
            />
          )}
        </div>
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
