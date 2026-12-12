import { getApiErrorResponse, getApiErrorStatus } from "@/shared/http/api-errors";

const PARALLEL_LOADS = 4;
const MAX_PREVIEWS = 128;
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_AGE_MS = 120_000;

export type PreviewKind = "thumbnail" | "poster";

type Subscriber = {
  ready: (blob: Blob) => void;
  failed: (error: unknown) => void;
};

type Job = {
  key: string;
  kind: PreviewKind;
  fetchBlob: (signal: AbortSignal) => Promise<Blob>;
  subscribers: Set<Subscriber>;
  controller: AbortController;
  running: boolean;
};

function retryDelay(error: unknown) {
  const headers = getApiErrorResponse(error)?.headers;
  const seconds = Number(headers && typeof headers === "object" && "retry-after" in headers
    ? headers["retry-after"]
    : NaN);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
}

export class PreviewQueue {
  private readonly cache = new Map<string, { blob: Blob; expires: number }>();
  private readonly jobs = new Map<string, Job>();
  private bytes = 0;
  private active = 0;
  private readonly pauses = new Map<PreviewKind, {
    until: number;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(
    private readonly onPause: (seconds: number) => void,
    private readonly accessDenied: (error: unknown) => boolean,
  ) {}

  subscribe(
    key: string,
    fetchBlob: Job["fetchBlob"],
    subscriber: Subscriber,
    kind: PreviewKind = "thumbnail",
  ) {
    const entry = this.cache.get(key);
    if (entry && entry.expires > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, entry);
      subscriber.ready(entry.blob);
      return () => {};
    }
    this.remove(key);
    const job = this.jobs.get(key) ?? {
      key, kind, fetchBlob, subscribers: new Set<Subscriber>(),
      controller: new AbortController(), running: false,
    };
    job.subscribers.add(subscriber);
    this.jobs.set(key, job);
    this.pump();
    return () => {
      job.subscribers.delete(subscriber);
      if (!job.subscribers.size && this.jobs.get(key) === job) {
        this.jobs.delete(key);
        job.controller.abort();
      }
    };
  }

  remove(key: string) {
    const entry = this.cache.get(key);
    if (entry) {
      this.bytes -= entry.blob.size;
      this.cache.delete(key);
    }
  }

  clear() {
    for (const { timer } of this.pauses.values()) clearTimeout(timer);
    this.pauses.clear();
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
    this.cache.clear();
    this.bytes = 0;
  }

  checkAccess(error: unknown) {
    if (this.accessDenied(error)) this.clear();
  }

  private remember(key: string, blob: Blob) {
    if (blob.size > MAX_BYTES) return;
    this.cache.set(key, { blob, expires: Date.now() + MAX_AGE_MS });
    this.bytes += blob.size;
    for (const oldest of this.cache.keys()) {
      if (this.cache.size <= MAX_PREVIEWS && this.bytes <= MAX_BYTES) break;
      this.remove(oldest);
    }
  }

  private pump() {
    for (const job of this.jobs.values()) {
      if (this.active >= PARALLEL_LOADS) break;
      if (job.running || this.pauses.has(job.kind)) continue;
      job.running = true;
      this.active++;
      void this.run(job);
    }
  }

  private async run(job: Job) {
    const { key, controller, subscribers } = job;
    try {
      const blob = await job.fetchBlob(controller.signal);
      if (controller.signal.aborted) return;
      this.remember(key, blob);
      for (const subscriber of subscribers) subscriber.ready(blob);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (getApiErrorStatus(error) === 429) {
        const seconds = retryDelay(error);
        const until = Date.now() + seconds * 1000;
        const pause = this.pauses.get(job.kind);
        if (!pause || until > pause.until) {
          if (!pause) this.onPause(seconds);
          clearTimeout(pause?.timer);
          const timer = setTimeout(() => {
            this.pauses.delete(job.kind);
            this.pump();
          }, seconds * 1000);
          this.pauses.set(job.kind, { until, timer });
        }
        job.running = false;
        return;
      }
      this.checkAccess(error);
      for (const subscriber of subscribers) subscriber.failed(error);
    } finally {
      this.active--;
      if (job.running && this.jobs.get(key) === job) this.jobs.delete(key);
      this.pump();
    }
  }
}
