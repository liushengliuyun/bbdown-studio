import { useState } from "react";
import {
  Ban,
  CheckCircle2,
  CircleAlert,
  FolderOpen,
  LoaderCircle,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import type { Task } from "../types";

function fmtElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m} 分 ${String(s).padStart(2, "0")} 秒` : `${s} 秒`;
}

type Props = {
  task: Task;
  now: number;
  onCancel: (id: string) => void;
  onOpen: (path: string) => void;
  onRemove: (id: string) => void;
};

export default function TaskCard({ task, now, onCancel, onOpen, onRemove }: Props) {
  const [showLog, setShowLog] = useState(false);
  const running = task.status === "running";
  const elapsed = (task.endedAt ?? now) - task.startedAt;

  const statusLabel =
    task.status === "done"
      ? "下载完成"
      : task.status === "error"
        ? "下载失败"
        : task.status === "cancelled"
          ? "已取消"
          : task.stage;

  return (
    <article className={`task-card ${task.status}`}>
      <div className="task-top">
        <div className="task-title-wrap">
          <div className="task-status-icon">
            {running && <LoaderCircle size={18} className="spin accent" />}
            {task.status === "done" && <CheckCircle2 size={18} className="ok" />}
            {task.status === "error" && <XCircle size={18} className="danger" />}
            {task.status === "cancelled" && <CircleAlert size={18} className="dim" />}
          </div>
          <div className="task-title-block">
            <div className="task-title">{task.title}</div>
            <div className="task-sub">
              P{task.pages.join(" / P")} · {statusLabel} · 用时 {fmtElapsed(elapsed)}
            </div>
          </div>
        </div>
        <div className="task-actions">
          {running && (
            <button className="btn small danger-ghost" onClick={() => onCancel(task.id)}>
              <Ban size={14} /> 取消
            </button>
          )}
          {!running && (
            <>
              <button className="btn small" onClick={() => onOpen(task.outputDir)}>
                <FolderOpen size={14} /> 文件夹
              </button>
              <button className="icon-btn" title="移除任务" onClick={() => onRemove(task.id)}>
                <X size={16} />
              </button>
            </>
          )}
        </div>
      </div>

      {running && (
        <div className="progress" role="progressbar" aria-valuenow={task.progress}>
          <div
            className="progress-fill"
            style={{ width: `${Math.max(4, Math.min(100, task.progress))}%` }}
          />
        </div>
      )}

      {task.error && (
        <div className="task-error">
          <CircleAlert size={14} />
          <span>{task.error}</span>
        </div>
      )}

      <div className="task-bottom">
        <button className="link-btn" onClick={() => setShowLog((v) => !v)}>
          <Terminal size={14} /> {showLog ? "收起日志" : `查看日志 (${task.logs.length})`}
        </button>
        {running && <span className="task-pct">{task.progress}%</span>}
      </div>

      {showLog && <pre className="task-log">{task.logs.join("\n") || "等待输出…"}</pre>}
    </article>
  );
}
