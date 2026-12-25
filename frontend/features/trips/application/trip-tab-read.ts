const PREVIEW_TTL_MS = 60_000;

let order = 0;
/** Orders reads and what they show. An unchanged answer can be the same object as the one before it. */
export const nextReadOrder = () => ++order;

type RetryWindow = { message: string; retryAt: number };

type State<T> = {
  retryAt?: number;
  /** When the read behind this result started. */
  readAt?: number;
  data: T | null;
  loading: boolean;
  /** A silent read is replacing a result that may predate the trip subscription. */
  rechecking?: boolean;
  preview: boolean;
  error: string | null;
};

type Subscriber<T> = {
  result: (state: State<T>) => void;
  refreshing: (fromPreviousVisit: boolean) => void;
  rechecking?: () => void;
  failed: (error: string, retryAt?: number) => void;
};

// One slot per tab in the current trip. Share a warm read across tab switches,
// but never hand a new visit the previous visit's write permissions.
export class TripTabRead<T> {
  private pause?: RetryWindow;
  private cached: { data: T; expires: number } | null = null;
  // An open tab keeps showing its result after the preview for other visits expires.
  private shown = false;
  private controller: AbortController | null = null;
  private checkAfterRead = false;
  // What a tab read beside this can be outdated: a read failed, or the silent read after the
  // subscription has not finished. A reload that takes over must not lose that.
  private unconfirmed = false;
  private readonly listeners = new Set<Subscriber<T>>();
  private pending?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    // Call `recheck` when the result may predate the trip subscription.
    private readonly read: (signal: AbortSignal, recheck: () => void) => Promise<T>,
    private readonly describeError: (error: unknown) => string | RetryWindow,
  ) {}

  initial(): State<T> {
    const data = this.cached && Date.now() < this.cached.expires ? this.cached.data : null;
    return { data, loading: true, preview: data !== null, error: null };
  }

  subscribe(listener: Subscriber<T>) {
    this.listeners.add(listener);
    if (this.pause && this.pause.retryAt > Date.now()) {
      listener.failed(this.pause.message, this.pause.retryAt);
      this.scheduleRetry();
    } else if (!this.controller && !this.pending) {
      void this.load();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      // Preserve cold-entry cancellation when the route changes before first paint.
      if (!this.cached) this.clear();
    };
  }

  // This deadline belongs to the authorized trip, not to an individual tab.
  // Invalidation and navigation may cancel a timer but must not bypass it.
  private scheduleRetry() {
    if (!this.pause || this.pending || !this.listeners.size) return;
    this.pending = setTimeout(() => {
      this.pending = undefined;
      void this.reload();
    }, Math.max(0, this.pause.retryAt - Date.now()));
  }

  clear() {
    this.controller?.abort();
    this.controller = null;
    this.checkAfterRead = false;
    clearTimeout(this.timer);
    clearTimeout(this.pending);
    this.pending = undefined;
    this.cached = null;
    this.shown = false;
  }

  // The first subscription is not a write. Close the pre-subscription gap
  // without dismissing a failed initial read or interrupting a mounted form.
  joined() {
    if (this.pending) return;
    if (!this.listeners.size) return this.clear();
    if (this.controller) {
      this.checkAfterRead = true;
    } else if (this.shown) {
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
  async reload(source?: Subscriber<T>["result"], keepHint = false) {
    if (this.pause && this.pause.retryAt > Date.now()) return this.scheduleRetry();
    // An immediate read after a local save subsumes a queued socket echo. Without a save, the
    // queued hint is about another session's change.
    const hinted = keepHint && this.pending !== undefined;
    this.unconfirmed ||= this.checkAfterRead;
    this.clear();
    if (!this.listeners.size) return;
    for (const listener of this.listeners) listener.refreshing(hinted || source !== listener.result);
    return this.load();
  }

  private async load(background = false): Promise<T | undefined> {
    this.pause = undefined;
    const controller = new AbortController();
    this.controller = controller;
    const readAt = nextReadOrder();
    this.unconfirmed ||= background;
    if (background) for (const listener of this.listeners) listener.rechecking?.();
    try {
      const data = await this.read(controller.signal, () => {
        if (this.controller === controller) this.checkAfterRead = true;
      });
      if (controller.signal.aborted) return;
      const unconfirmed = this.unconfirmed;
      this.unconfirmed = false;
      const recheck = this.checkAfterRead;
      this.checkAfterRead = false;
      if (!recheck) {
        clearTimeout(this.timer);
        this.cached = { data, expires: Date.now() + PREVIEW_TTL_MS };
        this.timer = setTimeout(() => { this.cached = null; }, PREVIEW_TTL_MS);
      }
      this.shown = true;
      for (const listener of this.listeners) {
        if (unconfirmed) listener.refreshing(true);
        listener.result({ data, readAt, loading: false, preview: false, error: null });
      }
      // The server authorized this result, so show it. Do not cache it: a change
      // before the subscription may be missing until the next read.
      return recheck ? this.load(true) : data;
    } catch (error) {
      if (controller.signal.aborted) return;
      this.clear();
      this.unconfirmed = true;
      const failure = this.describeError(error);
      if (typeof failure === "string") {
        for (const listener of this.listeners) listener.failed(failure);
      } else {
        this.pause = failure;
        for (const listener of this.listeners) listener.failed(failure.message, failure.retryAt);
        this.scheduleRetry();
      }
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }
}
