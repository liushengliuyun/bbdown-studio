import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Cookie,
  FolderOpen,
  Info,
  Moon,
  RefreshCw,
  Save,
  Sun,
  Wrench,
} from "lucide-react";
import {
  api,
  DEFAULT_DFNS,
  ENCODING_OPTIONS,
  type AppInfo,
  type Settings,
} from "../api";
import { errMsg } from "../types";

type Props = {
  settings: Settings;
  appInfo: AppInfo | null;
  onSave: (next: Settings) => Promise<void>;
  onRefreshInfo: () => Promise<void>;
  onToast: (msg: string) => void;
};

export default function SettingsView({
  settings,
  appInfo,
  onSave,
  onRefreshInfo,
  onToast,
}: Props) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const patch = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));

  const pickDir = async () => {
    const res = await open({
      directory: true,
      multiple: false,
      defaultPath: draft.outputDir || undefined,
      title: "选择默认保存文件夹",
    });
    if (typeof res === "string") patch({ outputDir: res });
  };

  const importCookie = async () => {
    try {
      const res = await open({
        multiple: false,
        directory: false,
        title: "选择 BBDown.data 或 cookie 文本文件",
        filters: [
          { name: "Cookie 文件", extensions: ["data", "txt", "json"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (typeof res !== "string") return;
      const cookie = await api.readCookieFile(res);
      patch({ cookie });
      onToast("已导入 Cookie，记得点击「保存设置」");
    } catch (e) {
      onToast(`导入失败：${errMsg(e)}`);
    }
  };

  const handleSave = async () => {
    if (!draft.outputDir.trim()) {
      onToast("请填写默认保存目录");
      return;
    }
    setSaving(true);
    try {
      await onSave({ ...draft, cookie: draft.cookie.trim(), bbdownPath: draft.bbdownPath.trim(), ffmpegPath: draft.ffmpegPath.trim() });
      onToast("设置已保存");
    } catch (e) {
      onToast(`保存失败：${errMsg(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshInfo();
    } finally {
      setRefreshing(false);
    }
  };

  const dfnValues = draft.defaultDfn && !DEFAULT_DFNS.includes(draft.defaultDfn)
    ? [draft.defaultDfn, ...DEFAULT_DFNS]
    : DEFAULT_DFNS;

  return (
    <div className="page">
      <header className="page-head">
        <h1>设置</h1>
        <p>默认下载目录、账号 Cookie、工具路径与外观。</p>
      </header>

      <section className="card settings-card">
        <div className="card-title">
          <Info size={18} /> 下载与外观
        </div>

        <label className="field">
          <span>默认保存目录</span>
          <div className="dir-row">
            <input
              value={draft.outputDir}
              onChange={(e) => patch({ outputDir: e.target.value })}
              placeholder="选择默认保存文件夹"
              spellCheck={false}
            />
            <button className="btn ghost" onClick={pickDir}>
              <FolderOpen size={16} /> 选择文件夹
            </button>
          </div>
        </label>

        <div className="grid-2">
          <label className="field">
            <span>默认画质优先级</span>
            <select
              value={draft.defaultDfn}
              onChange={(e) => patch({ defaultDfn: e.target.value })}
            >
              <option value="">自动（最高可用画质）</option>
              {dfnValues.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>默认编码优先级</span>
            <select
              value={draft.defaultEncoding}
              onChange={(e) => patch({ defaultEncoding: e.target.value })}
            >
              {ENCODING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="field">
          <span>界面主题</span>
          <div className="theme-switch">
            <button
              className={`theme-opt ${draft.theme !== "light" ? "active" : ""}`}
              onClick={() => patch({ theme: "dark" })}
            >
              <Moon size={15} /> 深色
            </button>
            <button
              className={`theme-opt ${draft.theme === "light" ? "active" : ""}`}
              onClick={() => patch({ theme: "light" })}
            >
              <Sun size={15} /> 浅色
            </button>
          </div>
        </div>
      </section>

      <section className="card settings-card">
        <div className="card-title">
          <Cookie size={18} /> 账号 Cookie
        </div>
        <p className="card-desc">
          用于访问需要登录或更高清晰度的视频内容。Cookie 仅保存在本机配置目录，不会上传到任何服务器。
          如果本机已有 BBDown.data，可直接从文件导入。
        </p>
        <textarea
          className="cookie-area"
          value={draft.cookie}
          onChange={(e) => patch({ cookie: e.target.value })}
          placeholder="例如：SESSDATA=…; bili_jct=…; DedeUserID=…（留空则以游客身份解析与下载）"
          rows={4}
          spellCheck={false}
        />
        <div className="row-actions">
          <button className="btn ghost" onClick={importCookie}>
            <FolderOpen size={16} /> 从 BBDown.data 导入
          </button>
          {draft.cookie && (
            <button className="btn ghost" onClick={() => patch({ cookie: "" })}>
              清空 Cookie
            </button>
          )}
        </div>
      </section>

      <section className="card settings-card">
        <div className="card-title-row">
          <div className="card-title">
            <Wrench size={18} /> 工具与路径
          </div>
          <button className="btn small ghost" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw size={14} className={refreshing ? "spin" : ""} /> 重新检测
          </button>
        </div>
        <div className="tool-rows">
          <div className="tool-row">
            <span className="tool-label">BBDown 版本</span>
            <span className="tool-value">{appInfo?.version || "未检测到"}</span>
          </div>
          <div className="tool-row">
            <span className="tool-label">BBDown 路径</span>
            <span className="tool-value mono">{appInfo?.bbdownPath || "—"}</span>
          </div>
          <div className="tool-row">
            <span className="tool-label">FFmpeg 路径</span>
            <span className="tool-value mono">{appInfo?.ffmpegPath || "—"}</span>
          </div>
          <div className="tool-row">
            <span className="tool-label">配置目录</span>
            <span className="tool-value mono">{appInfo?.configDir || "—"}</span>
          </div>
        </div>
        <div className="grid-2">
          <label className="field">
            <span>自定义 BBDown.exe 路径（留空使用内置）</span>
            <input
              value={draft.bbdownPath}
              onChange={(e) => patch({ bbdownPath: e.target.value })}
              placeholder="留空则使用随软件内置的 BBDown.exe"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>自定义 ffmpeg.exe 路径（留空使用内置）</span>
            <input
              value={draft.ffmpegPath}
              onChange={(e) => patch({ ffmpegPath: e.target.value })}
              placeholder="留空则使用随软件内置的 ffmpeg.exe"
              spellCheck={false}
            />
          </label>
        </div>
      </section>

      <div className="save-bar">
        <span className="muted small">修改后点击保存生效</span>
        <button className="btn primary" onClick={handleSave} disabled={saving}>
          <Save size={16} /> {saving ? "保存中…" : "保存设置"}
        </button>
      </div>
    </div>
  );
}
