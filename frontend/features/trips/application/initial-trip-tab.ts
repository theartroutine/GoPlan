import { getExpenseReport, getExpensesDashboard } from "@/features/trips/infrastructure/expenses-api";
import { bffGetTimeline } from "@/features/trips/infrastructure/trips-api";

// One handoff per authenticated trip layout. The tab may mount before or after
// its GET settles, but only after the independent detail check succeeds.
function initialGet<T>(fetch: (signal?: AbortSignal) => Promise<T>) {
  let pending: { controller: AbortController; result: Promise<T>; beforeJoin: boolean } | null = null;

  function clear() {
    pending?.controller.abort();
    pending = null;
  }

  function start() {
    const controller = new AbortController();
    const result = fetch(controller.signal);
    // Observe early failures even if access is denied and no tab ever mounts.
    // The original promise still delivers the failure to the tab's retry UI.
    void result.catch(() => {});
    pending = { controller, result, beforeJoin: false };
  }

  // The trip subscription started after this GET, so it may have missed a change.
  function joined() {
    if (pending) pending.beforeJoin = true;
  }

  async function read(signal?: AbortSignal, recheck?: () => void) {
    // Let Strict Mode clean up its first effect before claiming the handoff.
    await Promise.resolve();
    signal?.throwIfAborted();
    const request = pending;
    if (!request) return fetch(signal);
    pending = null;
    if (request.beforeJoin) recheck?.();
    const abort = () => request.controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const data = await request.result;
      signal?.throwIfAborted();
      return data;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }

  return { start, read, clear, joined };
}

export function createInitialTripTab(tripId: string) {
  const timeline = initialGet((signal) => bffGetTimeline(tripId, signal));
  const expenses = initialGet((signal) => getExpensesDashboard(tripId, { signal }));
  const report = initialGet((signal) => getExpenseReport(tripId, signal));
  function clear() {
    timeline.clear();
    expenses.clear();
    report.clear();
  }
  function joined() {
    timeline.joined();
    expenses.joined();
    report.joined();
  }
  return { timeline, expenses, report, clear, joined };
}
