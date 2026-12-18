import { invoke } from "@tauri-apps/api/core";

export type Settings = {
  outputDir: string;
  cookie: string;
  bbdownPath: string;
  ffmpegPath: string;
  theme: string;
  defaultDfn: string;
  defaultEncoding: string;
};

export type AppInfo = {
  bbdownPath: string;
  ffmpegPath: string;
  version: string;
  configDir: string;
  outputDir: string;
};

export type VideoStream = {
  index: number;
  dfn: string;
  res: string;
  width: number;
  height: number;
  codec: string;
  fps: string;
  kbps: number;
  size: string;
};

export type AudioStream = {
  index: number;
  codec: string;
  kbps: number;
  size: string;
};

export type PageInfo = {
  index: number;
  cid: string;
  title: string;
  duration: string;
  videoStreams: VideoStream[];
  audioStreams: AudioStream[];
};

export type VideoInfo = {
  title: string;
  publishTime: string;
  upUrl: string;
  pages: PageInfo[];
  log: string[];
};

export type DownloadRequest = {
  id: string;
  url: string;
  title: string;
  pages: number[];
  quality: string;
  encoding: string;
  audioOnly: boolean;
  danmaku: boolean;
  skipCover: boolean;
  skipSubtitle: boolean;
  outputDir: string;
};

export type HistoryEntry = {
  id: string;
  title: string;
  url: string;
  pages: number[];
  outputDir: string;
  finishedAt: string;
};

export type TaskDonePayload = {
  id: string;
  status: "done" | "error" | "cancelled";
  error?: string | null;
  outputDir: string;
};

export type TaskProgressPayload = {
  id: string;
  stage: string;
  progress: number;
};

export type TaskLogPayload = {
  id: string;
  line: string;
};

export type LoginStatus = {
  loggedIn: boolean;
  username: string;
  mid: number;
  avatar: string;
  vip: boolean;
  message: string;
};

export type QrLoginInfo = {
  key: string;
  image: string;
};

export type QrPollResult = {
  state: "waiting" | "scanned" | "confirmed" | "expired" | "error";
  message: string;
  login: LoginStatus | null;
};

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  getAppInfo: () => invoke<AppInfo>("get_app_info"),
  probeVideo: (url: string, cookie?: string) => invoke<VideoInfo>("probe_video", { url, cookie }),
  startDownload: (req: DownloadRequest) => invoke<void>("start_download", { req }),
  cancelDownload: (id: string) => invoke<void>("cancel_download", { id }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  readCookieFile: (path: string) => invoke<string>("read_cookie_file", { path }),
  loadHistory: () => invoke<HistoryEntry[]>("load_history"),
  saveHistory: (entries: HistoryEntry[]) => invoke<void>("save_history", { entries }),
  checkLogin: (cookie?: string) => invoke<LoginStatus>("check_login", { cookie: cookie ?? null }),
  startQrLogin: () => invoke<QrLoginInfo>("start_qr_login"),
  pollQrLogin: (key: string) => invoke<QrPollResult>("poll_qr_login", { key }),
};

export const DEFAULT_DFNS = [
  "8K 超高清",
  "4K 超清",
  "杜比视界",
  "HDR 真彩",
  "1080P 高码率",
  "1080P 高帧率",
  "1080P 高清",
  "720P 高清",
  "480P 清晰",
  "360P 流畅",
];

export const ENCODING_OPTIONS = [
  { value: "avc,hevc,av1", label: "优先 AVC (H.264)" },
  { value: "hevc,avc,av1", label: "优先 HEVC (H.265)" },
  { value: "av1,hevc,avc", label: "优先 AV1" },
];
