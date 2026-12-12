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
  private checkAfterRead = false;
  private readonly listeners = new Set<Subscriber<T>>();
  private pending?: ReturnType<typeof setTimeout>;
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
    this.listeners.add(listener);
    if (!this.controller && !this.pending) void this.load();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      // Preserve cold-entry cancellation when the route changes before first paint.
      if (!this.cached) this.clear();
    };
  }

  clear() {
    this.controller?.abort();
    this.controller = null;
    this.checkAfterRead = false;
    clearTimeout(this.timer);
    clearTimeout(this.pending);
    this.pending = undefined;
    this.cached = null;
  }

  // The first subscription is not a write. Close the pre-subscription gap
  // without dismissing a failed initial read or interrupting a mounted form.
  joined() {
    if (this.pending) return;
    if (!this.listeners.size) return this.clear();
    if (this.controller) {
      this.checkAfterRead = true;
    } else if (this.cached) {
      this.clear();
      void this.load(true);
    }
  }

  // Forget stale previews and retire pre-commit responses immediately. Coalesce
  // related writes (e.g. an expense and its payment) into one bounded window.
  invalidate() {
    if (this.pending) return;
    this.clear();
    if (!this.listeners.size) return;
    for (const listener of this.listeners) listener.refreshing(false);
    this.pending = setTimeout(() => void this.reload(), 200);
  }

  // A write can finish after its tab unmounts. Refresh the current visit, if any.
  async reload(source?: Subscriber<T>["result"]) {
    // An immediate read after a local save subsumes a queued socket echo.
    this.clear();
    if (!this.listeners.size) return;
    for (const listener of this.listeners) listener.refreshing(source !== listener.result);
    return this.load();
  }

  private async load(background = false): Promise<T | undefined> {
    const controller = new AbortController();
    this.controller = controller;
    try {
      const data = await this.read(controller.signal);
      if (controller.signal.aborted) return;
      if (this.checkAfterRead) {
        this.checkAfterRead = false;
        return this.load(background);
      }
      clearTimeout(this.timer);
      this.cached = { data, expires: Date.now() + PREVIEW_TTL_MS };
      this.timer = setTimeout(() => { this.cached = null; }, PREVIEW_TTL_MS);
      for (const listener of this.listeners) {
        if (background) listener.refreshing(true);
        listener.result({ data, loading: false, preview: false, error: null });
      }
      return data;
    } catch (error) {
      if (controller.signal.aborted) return;
      this.clear();
      const message = this.describeError(error);
      for (const listener of this.listeners) listener.failed(message);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }
}
