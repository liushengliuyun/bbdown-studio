import { useState } from "react";
import { Clock, FolderOpen, History as HistoryIcon, Trash2, Video } from "lucide-react";
import type { HistoryEntry } from "../api";

type Props = {
  history: HistoryEntry[];
  onOpenPath: (path: string) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
};

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function HistoryView({ history, onOpenPath, onDelete, onClear }: Props) {
  const [confirmClear, setConfirmClear] = useState(false);

  const handleClearClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      window.setTimeout(() => setConfirmClear(false), 3000);
      return;
    }
    setConfirmClear(false);
    onClear();
  };

  return (
    <div className="page">
      <header className="page-head page-head-row">
        <div>
          <h1>下载历史</h1>
          <p>完成下载的视频会记录在这里，方便再次找到文件。</p>
        </div>
        {history.length > 0 && (
          <button
            className={`btn ${confirmClear ? "danger" : "ghost"}`}
            onClick={handleClearClick}
          >
            <Trash2 size={16} /> {confirmClear ? "再点一次确认清空" : "清空历史"}
          </button>
        )}
      </header>

      {history.length === 0 ? (
        <section className="empty-hint">
          <div className="empty-icon">
            <HistoryIcon size={28} />
          </div>
          <h3>还没有下载记录</h3>
          <p>去「下载」页解析并下载一个视频，完成后就会出现在这里。</p>
        </section>
      ) : (
        <div className="history-list">
          {history.map((h) => (
            <article className="card history-card" key={h.id}>
              <div className="history-icon">
                <Video size={20} />
              </div>
              <div className="history-main">
                <div className="history-title">{h.title || "未命名视频"}</div>
                <div className="history-meta">
                  <span>P{h.pages.join(" / P")}</span>
                  <span className="dot-sep">·</span>
                  <span>
                    <Clock size={13} /> {fmtDate(h.finishedAt)}
                  </span>
                </div>
                <div className="history-path" title={h.outputDir}>
                  {h.outputDir}
                </div>
              </div>
              <div className="history-actions">
                <button className="btn small" onClick={() => onOpenPath(h.outputDir)}>
                  <FolderOpen size={14} /> 打开文件夹
                </button>
                <button
                  className="icon-btn"
                  title="删除这条记录"
                  onClick={() => onDelete(h.id)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
