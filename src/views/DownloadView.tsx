import { useMemo } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  CircleAlert,
  Clock,
  Download,
  Film,
  FolderOpen,
  Link2,
  LoaderCircle,
  Music,
  Search,
  User,
} from "lucide-react";
import {
  DEFAULT_DFNS,
  ENCODING_OPTIONS,
  type PageInfo,
  type VideoInfo,
  type VideoStream,
} from "../api";
import type { Task } from "../types";
import TaskCard from "../components/TaskCard";

export type DownloadOptions = {
  audioOnly: boolean;
  danmaku: boolean;
  skipCover: boolean;
  skipSubtitle: boolean;
};

type QualityGroup = {
  dfn: string;
  best: VideoStream;
  all: VideoStream[];
  pageIndices: number[];
  sizeText: string;
  codecSummary: string;
};

function parseSizeMB(size: string): number {
  const m = /([\d.]+)\s*(GB|MB|KB|B)/i.exec(size.trim());
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (unit === "GB") return n * 1024;
  if (unit === "MB") return n;
  if (unit === "KB") return n / 1024;
  return n / (1024 * 1024);
}

function formatSizeMB(mb: number): string {
  if (!Number.isFinite(mb)) return "";
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(2)} MB`;
  return `${(mb * 1024).toFixed(0)} KB`;
}

function sizeRangeLabel(values: number[]): string {
  const nums = values.filter(Number.isFinite);
  if (nums.length === 0) return "";
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  if (Math.abs(max - min) < 0.05) return `~${formatSizeMB(min)}`;
  const minStr = formatSizeMB(min);
  const maxStr = formatSizeMB(max);
  const minUnit = minStr.slice(minStr.lastIndexOf(" ") + 1);
  const maxUnit = maxStr.slice(maxStr.lastIndexOf(" ") + 1);
  if (minUnit === maxUnit) {
    return `~${minStr.slice(0, minStr.lastIndexOf(" "))}–${maxStr}`;
  }
  return `~${minStr}–${maxStr}`;
}

/**
 * Collapse streams across all parsed selected pages into one chip per quality
 * label. Quality is a global priority (-q) that applies to every selected page,
 * so a single list is enough; AVC/HEVC/AV1 variants of the same quality are
 * merged too (the shown codec follows the encoding priority, all codecs are in
 * the tooltip). Sizes are shown as a range when pages differ.
 */
function groupQualityAcrossPages(pages: PageInfo[], encoding: string): QualityGroup[] {
  const pref = encoding
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const codecRank = (codec: string) => {
    const i = pref.indexOf(codec.toLowerCase());
    return i === -1 ? 99 : i;
  };
  const dfnOrder = (d: string) => {
    const i = DEFAULT_DFNS.indexOf(d);
    return i === -1 ? 999 : i;
  };

  type Entry = { page: number; stream: VideoStream };
  const byDfn = new Map<string, Entry[]>();
  for (const p of pages) {
    for (const stream of p.videoStreams) {
      const arr = byDfn.get(stream.dfn);
      if (arr) arr.push({ page: p.index, stream });
      else byDfn.set(stream.dfn, [{ page: p.index, stream }]);
    }
  }

  return [...byDfn.entries()]
    .map(([dfn, entries]) => {
      const sorted = [...entries].sort(
        (a, b) =>
          codecRank(a.stream.codec) - codecRank(b.stream.codec) ||
          b.stream.kbps - a.stream.kbps,
      );
      const best = sorted[0].stream;
      const pageIndices = [...new Set(entries.map((e) => e.page))].sort((a, b) => a - b);

      // One size per page: use the chosen codec when that page has it, else the
      // page's own best-ranked codec.
      const perPageSizes: number[] = [];
      const codecSizes = new Map<string, number[]>();
      for (const pageIdx of pageIndices) {
        const pageStreams = entries
          .filter((e) => e.page === pageIdx)
          .map((e) => e.stream)
          .sort(
            (a, b) =>
              codecRank(a.codec) - codecRank(b.codec) || b.kbps - a.kbps,
          );
        const chosen = pageStreams.find((s) => s.codec === best.codec) ?? pageStreams[0];
        if (chosen) perPageSizes.push(parseSizeMB(chosen.size));
        for (const s of pageStreams) {
          const arr = codecSizes.get(s.codec) ?? [];
          arr.push(parseSizeMB(s.size));
          codecSizes.set(s.codec, arr);
        }
      }

      const codecSummary = [...codecSizes.entries()]
        .sort((a, b) => codecRank(a[0]) - codecRank(b[0]) || b[1][0] - a[1][0])
        .map(([codec, sizes]) => `${codec} ${sizeRangeLabel(sizes)}`)
        .join(" / ");

      return {
        dfn,
        best,
        all: sorted.map((e) => e.stream),
        pageIndices,
        sizeText: sizeRangeLabel(perPageSizes),
        codecSummary,
      };
    })
    .sort((a, b) => dfnOrder(a.dfn) - dfnOrder(b.dfn));
}

type Props = {
  url: string;
  setUrl: (v: string) => void;
  probing: boolean;
  probeError: string;
  onProbe: () => void;
  info: VideoInfo | null;
  selectedPages: Set<number>;
  togglePage: (index: number) => void;
  selectAllPages: () => void;
  clearPages: () => void;
  quality: string;
  setQuality: (v: string) => void;
  encoding: string;
  setEncoding: (v: string) => void;
  options: DownloadOptions;
  setOptions: (updater: (prev: DownloadOptions) => DownloadOptions) => void;
  outputDir: string;
  setOutputDir: (v: string) => void;
  tasks: Task[];
  now: number;
  downloading: boolean;
  onStart: () => void;
  onCancelTask: (id: string) => void;
  onOpenPath: (path: string) => void;
  onRemoveTask: (id: string) => void;
};

export default function DownloadView({
  url,
  setUrl,
  probing,
  probeError,
  onProbe,
  info,
  selectedPages,
  togglePage,
  selectAllPages,
  clearPages,
  quality,
  setQuality,
  encoding,
  setEncoding,
  options,
  setOptions,
  outputDir,
  setOutputDir,
  tasks,
  now,
  downloading,
  onStart,
  onCancelTask,
  onOpenPath,
  onRemoveTask,
}: Props) {
  const dfnOptions = useMemo(() => {
    if (!info) return [] as string[];
    const present = new Set<string>();
    info.pages.forEach((p) => p.videoStreams.forEach((s) => present.add(s.dfn)));
    const ordered = DEFAULT_DFNS.filter((d) => present.has(d));
    const extra = [...present].filter((d) => !DEFAULT_DFNS.includes(d));
    const all = [...ordered, ...extra];
    if (quality && !all.includes(quality)) all.unshift(quality);
    return all;
  }, [info, quality]);

  const selectedPageList = useMemo(() => {
    if (!info) return [] as VideoInfo["pages"];
    return info.pages
      .filter((p) => selectedPages.has(p.index))
      .sort((a, b) => a.index - b.index);
  }, [info, selectedPages]);

  const parsedPages = useMemo(
    () =>
      selectedPageList.filter(
        (p) => p.videoStreams.length > 0 || p.audioStreams.length > 0,
      ),
    [selectedPageList],
  );
  const unparsedPages = useMemo(
    () =>
      selectedPageList.filter(
        (p) => p.videoStreams.length === 0 && p.audioStreams.length === 0,
      ),
    [selectedPageList],
  );

  const qualityMissingOn = useMemo(() => {
    if (!quality || parsedPages.length < 2) return [] as number[];
    return parsedPages
      .filter((p) => !p.videoStreams.some((s) => s.dfn === quality))
      .map((p) => p.index);
  }, [quality, parsedPages]);

  const qualityGroups = useMemo(
    () => groupQualityAcrossPages(parsedPages, encoding),
    [parsedPages, encoding],
  );

  const audioSummary = useMemo(() => {
    const items = parsedPages
      .filter((p) => p.audioStreams[0])
      .map((p) => ({ index: p.index, stream: p.audioStreams[0] }));
    if (items.length === 0) return null;
    const kbps = items.map((x) => x.stream.kbps);
    const min = Math.min(...kbps);
    const max = Math.max(...kbps);
    const label = min === max ? `${min} kbps` : `${min}–${max} kbps`;
    const detail =
      items.length === 1
        ? `${items[0].stream.kbps} kbps · ~${items[0].stream.size}`
        : items
            .map((x) => `P${x.index} ${x.stream.kbps} kbps ~${x.stream.size}`)
            .join(" / ");
    return { label, detail };
  }, [parsedPages]);

  const pickDir = async () => {
    const res = await open({
      directory: true,
      multiple: false,
      defaultPath: outputDir || undefined,
      title: "选择保存文件夹",
    });
    if (typeof res === "string") setOutputDir(res);
  };

  const allSelected = info ? info.pages.every((p) => selectedPages.has(p.index)) : false;
  const selectedCount = selectedPages.size;

  return (
    <div className="page">
      <header className="page-head">
        <h1>下载视频</h1>
        <p>粘贴 Bilibili 视频链接，解析分 P 与画质后一键下载。</p>
      </header>

      <section className="card url-card">
        <div className="url-row">
          <div className="input-wrap">
            <Link2 size={18} className="input-icon" />
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !probing && url.trim()) onProbe();
              }}
              placeholder="粘贴 Bilibili 视频链接或 BV / av / ep / ss 号"
              spellCheck={false}
            />
          </div>
          <button
            className="btn primary"
            disabled={probing || !url.trim()}
            onClick={onProbe}
          >
            {probing ? <LoaderCircle size={18} className="spin" /> : <Search size={18} />}
            {probing ? "解析中…" : "解析"}
          </button>
        </div>
        {probeError && (
          <div className="alert error">
            <CircleAlert size={16} />
            <span>{probeError}</span>
          </div>
        )}
      </section>

      {!info && !probing && (
        <section className="empty-hint">
          <div className="empty-icon">
            <Film size={28} />
          </div>
          <h3>还没有解析视频</h3>
          <p>
            支持普通视频、分 P 视频、番剧与合集链接。解析后可挑选分 P、画质与编码，并选择仅音频或附带弹幕。
          </p>
        </section>
      )}

      {info && (
        <section className="card info-card">
          <div className="info-title-row">
            <h2 className="video-title">{info.title}</h2>
            <span className="badge">{info.pages.length === 1 ? "单 P 视频" : `${info.pages.length} 个分 P`}</span>
          </div>
          <div className="meta-row">
            {info.publishTime && (
              <span className="meta-item">
                <Clock size={14} /> {info.publishTime}
              </span>
            )}
            {info.upUrl && (
              <button className="link-btn" onClick={() => onOpenPath(info.upUrl)}>
                <User size={14} /> UP 主页
              </button>
            )}
          </div>

          <div className="divider" />

          <div className="section-label">
            <span>选择分 P</span>
            <div className="section-actions">
              <button className="link-btn" onClick={selectAllPages} disabled={allSelected}>
                全选
              </button>
              <button className="link-btn" onClick={clearPages} disabled={selectedCount === 0}>
                清空
              </button>
            </div>
          </div>

          <div className="page-list">
            {info.pages.map((p) => {
              const checked = selectedPages.has(p.index);
              return (
                <label key={p.index} className={`page-row ${checked ? "selected" : ""}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => togglePage(p.index)}
                  />
                  <span className="page-no">P{p.index}</span>
                  <span className="page-title">{p.title || `第 ${p.index} P`}</span>
                  <span className="page-dur">{p.duration}</span>
                </label>
              );
            })}
          </div>

          <div className="grid-2">
            <label className="field">
              <span>画质优先级</span>
              <select value={quality} onChange={(e) => setQuality(e.target.value)}>
                <option value="">自动（最高可用画质）</option>
                {dfnOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>编码优先级</span>
              <select value={encoding} onChange={(e) => setEncoding(e.target.value)}>
                {ENCODING_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {selectedPageList.length > 0 && (
            <div className="stream-hint">
              <div className="stream-hint-head">
                <Film size={14} />
                <span className="stream-hint-label">
                  {selectedPageList.length === 1
                    ? "该分 P 可用画质（点击即可选择）："
                    : "所选分 P 可用画质（点击设为画质优先级，对所有已选分 P 生效）："}
                </span>
              </div>
              {parsedPages.length > 0 && (
                <div className="stream-chips">
                  {qualityGroups.map((g) => {
                    const active = quality === g.dfn;
                    return (
                      <button
                        type="button"
                        key={g.dfn}
                        className={`chip chip-btn ${active ? "active" : ""}`}
                        title={`点击选择 ${g.dfn}（${g.best.res} · ${g.best.fps} fps · ${g.best.kbps} kbps · ${g.sizeText}）${
                          g.pageIndices.length > 1
                            ? `；可用的分P：P${g.pageIndices.join(" / P")}`
                            : ""
                        }${g.all.length > 1 ? `；全部编码：${g.codecSummary}` : ""}${
                          active ? "；再次点击恢复自动" : ""
                        }`}
                        onClick={() => setQuality(active ? "" : g.dfn)}
                      >
                        {g.dfn} · {g.best.codec} · {g.sizeText}
                      </button>
                    );
                  })}
                  {audioSummary && (
                    <span className="chip audio" title={audioSummary.detail}>
                      <Music size={12} /> 音频 {audioSummary.label}
                    </span>
                  )}
                </div>
              )}
              {unparsedPages.length > 0 && (
                <div className="stream-unparsed">
                  <CircleAlert size={13} />
                  <span>
                    {parsedPages.length > 0
                      ? `P${unparsedPages.map((p) => p.index).join(" / P")} 未解析到画质信息，下载时会按画质优先级自动选择。`
                      : "所选分 P 未解析到画质信息，下载时会按画质优先级自动选择。"}
                  </span>
                </div>
              )}
              {qualityMissingOn.length > 0 && (
                <div className="stream-note">
                  <CircleAlert size={13} />
                  <span>
                    P{qualityMissingOn.join(" / P")} 不支持「{quality}」，下载时会自动使用其可用画质。
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="opts-row">
            <label className="check">
              <input
                type="checkbox"
                checked={options.audioOnly}
                onChange={(e) =>
                  setOptions((o) => ({ ...o, audioOnly: e.target.checked }))
                }
              />
              仅下载音频
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={options.danmaku}
                onChange={(e) => setOptions((o) => ({ ...o, danmaku: e.target.checked }))}
              />
              下载弹幕
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={options.skipCover}
                onChange={(e) => setOptions((o) => ({ ...o, skipCover: e.target.checked }))}
              />
              跳过封面
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={options.skipSubtitle}
                onChange={(e) =>
                  setOptions((o) => ({ ...o, skipSubtitle: e.target.checked }))
                }
              />
              跳过字幕
            </label>
          </div>

          <div className="field">
            <span>保存到</span>
            <div className="dir-row">
              <input
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                placeholder="选择保存文件夹"
                spellCheck={false}
              />
              <button className="btn ghost" onClick={pickDir}>
                <FolderOpen size={16} /> 选择文件夹
              </button>
            </div>
          </div>

          <div className="start-row">
            <span className="muted">
              {downloading
                ? "当前有下载任务正在进行，完成后可继续下载"
                : selectedCount === 0
                  ? "请至少选择一个分 P"
                  : `已选 ${selectedCount} 个分 P${selectedCount > 1 ? "，将依次下载" : ""}`}
            </span>
            <button
              className="btn primary big"
              disabled={selectedCount === 0 || !outputDir.trim() || downloading}
              onClick={onStart}
            >
              {downloading ? (
                <LoaderCircle size={18} className="spin" />
              ) : (
                <Download size={18} />
              )}
              {downloading ? "下载中…" : "开始下载"}
            </button>
          </div>
        </section>
      )}

      {tasks.length > 0 && (
        <section className="tasks-section">
          <div className="section-heading">
            <h3>下载任务</h3>
            <span className="muted small">
              {tasks.filter((t) => t.status === "running").length} 个进行中 · 共 {tasks.length} 个
            </span>
          </div>
          <div className="task-list">
            {tasks.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                now={now}
                onCancel={onCancelTask}
                onOpen={onOpenPath}
                onRemove={onRemoveTask}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
