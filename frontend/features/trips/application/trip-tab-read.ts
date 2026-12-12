const PREVIEW_TTL_MS = 60_000;

type State<T> = {
  data: T | null;
  loading: boolean;
  preview: boolean;
  error: string | null;
};

type Subscriber<T> = {
  result: (state: State<T>) => void;
  refreshing: (fromPreviousVisit: boolean) => void;
  failed: (error: string) => void;
};

// One slot per tab in the current trip. Share a warm read across tab switches,
// but never hand a new visit the previous visit's write permissions.
export class TripTabRead<T> {
  private cached: { data: T; expires: number } | null = null;
  private controller: AbortController | null = null;
  private listener: Subscriber<T> | null = null;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly read: (signal: AbortSignal) => Promise<T>,
    private readonly describeError: (error: unknown) => string,
  ) {}

  initial(): State<T> {
    const data = this.cached && Date.now() < this.cached.expires ? this.cached.data : null;
    return { data, loading: true, preview: data !== null, error: null };
  }

  subscribe(listener: Subscriber<T>) {
    this.listener = listener;
    if (!this.controller) void this.load();
    return () => {
      if (this.listener !== listener) return;
      this.listener = null;
      // Preserve cold-entry cancellation when the route changes before first paint.
      if (!this.cached) this.clear();
    };
  }

  clear() {
    this.controller?.abort();
    this.controller = null;
    clearTimeout(this.timer);
    this.cached = null;
  }

  // A write can finish after its tab unmounts. Refresh the current visit, if any.
  async reload(source?: Subscriber<T>["result"]) {
    this.clear();
    if (!this.listener) return;
    this.listener.refreshing(source !== this.listener.result);
    await this.load();
  }

  private async load() {
    const controller = new AbortController();
    this.controller = controller;
    try {
      const data = await this.read(controller.signal);
      if (controller.signal.aborted) return;
      clearTimeout(this.timer);
      this.cached = { data, expires: Date.now() + PREVIEW_TTL_MS };
      this.timer = setTimeout(() => { this.cached = null; }, PREVIEW_TTL_MS);
      this.listener?.result({ data, loading: false, preview: false, error: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      this.clear();
      const message = this.describeError(error);
      this.listener?.failed(message);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }
}
