export interface Loop {
  /** Stops scheduling and resolves once the run in flight (if any) has finished. */
  stop(): Promise<void>;
}

/**
 * Runs `run` now and then `intervalMs` after each run ends (runs never overlap). A failed run goes to
 * `onError` and the loop carries on: a database blip must not kill the worker.
 */
export function startLoop(o: { run: () => Promise<void>; intervalMs: number; onError?: (err: unknown) => void }): Loop {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const tick = () => {
    if (stopped) return;
    inFlight = o
      .run()
      .catch((err) => o.onError?.(err))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, o.intervalMs);
      });
  };
  timer = setTimeout(tick, 0);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await inFlight;
    },
  };
}
