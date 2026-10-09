/**
 * Development builds only: every stretch over 100 ms the main thread was held, logged with the page
 * it happened on and the scripts that held it, so a slow render is found before a tab freezes.
 */
export function watchLongTasks(limit = 100): void {
  if (typeof PerformanceObserver === "undefined") return;
  const types = PerformanceObserver.supportedEntryTypes ?? [];
  const type = types.includes("long-animation-frame") ? "long-animation-frame" : types.includes("longtask") ? "longtask" : null;
  if (!type) return;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.duration < limit) continue;
      const scripts = ((e as PerformanceEntry & { scripts?: Array<{ duration: number; invoker?: string; sourceFunctionName?: string; sourceURL?: string; sourceCharPosition?: number }> }).scripts ?? [])
        .filter((s) => s.duration >= 10)
        .map((s) => `${s.invoker ?? ""} ${s.sourceFunctionName || "(anonymous)"} ${(s.sourceURL ?? "").replace(location.origin, "")}:${s.sourceCharPosition ?? ""} ${Math.round(s.duration)}ms`);
      console.warn(`[long-task] ${Math.round(e.duration)}ms on ${location.hash || "#/"}`, ...scripts);
    }
  }).observe({ type, buffered: true });
}
