export type TaskStatus = "running" | "done" | "error" | "cancelled";

export type Task = {
  id: string;
  title: string;
  url: string;
  pages: number[];
  outputDir: string;
  status: TaskStatus;
  stage: string;
  progress: number;
  logs: string[];
  error?: string;
  startedAt: number;
  endedAt?: number;
};

export function errMsg(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
