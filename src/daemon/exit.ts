// The daemon's way out: once daemon has returned or thrown, the process must end
// so launchd starts the next one. A handle nobody closed (a socket, a timer) kept a stopped
// daemon alive for minutes on 2026-11-12: the App port closed, the process stayed, launchd
// waited. After the grace below the process exits anyway, naming what was still open.
export const EXIT_GRACE_MS = 3_000;

// What still holds the event loop, as "TCPSocketWrap×1, Timeout×2"; the guard's own timer is unref'd.
export function openHandles(): string {
  const counts = new Map<string, number>();
  for (const kind of process.getActiveResourcesInfo()) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts].map(([kind, n]) => `${kind}×${n}`).join(', ') || 'nothing';
}

export function exitWhenStuck(graceMs = EXIT_GRACE_MS, log: (line: string) => void = console.error): void {
  setTimeout(() => {
    try { log(`daemon: stopped ${graceMs} ms ago but still running (open: ${openHandles()}); exiting`); }
    finally { process.exit(); } // process.exitCode as set on the way out
  }, graceMs).unref();
}
