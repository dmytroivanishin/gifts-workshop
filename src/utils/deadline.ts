export interface Deadline {
  // Aborts when the time is up or when the parent signal aborts, whichever comes first.
  signal: AbortSignal;
  // Switches the time limit off. Call it as soon as the guarded work ends, in a `finally`.
  clear: () => void;
}

// A time limit that is switched off when the work is done. Do not build this with
// AbortSignal.any([AbortSignal.timeout(ms), parent]): Node can keep such a signal until the process
// ends, and with it the request that created it, so every saved upload left a copy of its file in memory.
export function createDeadline(timeoutMs: number, parent?: AbortSignal): Deadline {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  if (parent?.aborted) abort();
  else parent?.addEventListener("abort", abort, { once: true });

  return {
    signal: controller.signal,
    clear: (): void => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", abort);
    },
  };
}
