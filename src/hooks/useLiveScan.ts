import { useEffect, useRef } from "react";

/** Cancel when the query/library changes, not when the watcher fires. Allow a
 * running scan to publish, then run at most one follow-up for a burst of writes. */
export function useLiveScan(revision: number, delay: number, scan: ((signal: AbortSignal) => Promise<void>) | null) {
  const refresh = useRef<() => void>(undefined);
  useEffect(() => {
    if (!scan) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false, dirty = false;
    const schedule = () => {
      if (running) { dirty = true; return; }
      timer ??= setTimeout(async () => {
        timer = undefined;
        running = true;
        await scan(controller.signal);
        running = false;
        if (dirty && !controller.signal.aborted) { dirty = false; schedule(); }
      }, delay);
    };
    refresh.current = schedule;
    schedule();
    return () => {
      refresh.current = undefined;
      clearTimeout(timer);
      controller.abort();
    };
  }, [scan, delay]);
  useEffect(() => refresh.current?.(), [revision]);
}
