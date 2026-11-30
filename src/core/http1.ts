// fetch stays on HTTP/1.1. Node 26's fetch negotiates HTTP/2 by default, and aborting
// an HTTP/2 request whose body is still queued behind the peer's flow control leaves a stream
// nghttp2 keeps and Node has forgotten: once the peer grants window the main thread loops in
// Http2Session::SendPendingData on empty DATA frames, never returns to the event loop, and
// grows by about a gigabyte a second (nodejs/node, nodejs/undici). That stopped the
// daemon on 2026-11-17 after a run of cancelled /api/suggest calls. HTTP/1.1 has no such
// stream to orphan: an abort closes the socket.
//
// Node's own undici cannot be configured from outside, so the dispatcher comes from the npm
// package pinned to the version Node 26.12 bundles; it registers under the global symbol the
// built-in fetch reads. Drop this (and the dependency) once the Node in use carries
// nodejs/node: test/http1.test.ts's runaway case then passes without it.
import { Agent, EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

let done = false;
export function fetchOverHttp1(): void {
  if (done) return;
  done = true;
  // Before undici 8 (Node 24 and older) fetch never offers HTTP/2: nothing to pin, and this
  // package's dispatcher is not what that fetch expects.
  if (Number.parseInt(process.versions.undici ?? '0', 10) < 8) return;
  try {
    // NODE_USE_ENV_PROXY / --use-env-proxy make Node install a proxy dispatcher of its own; keep that behaviour.
    const proxied = process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy');
    setGlobalDispatcher(proxied ? new EnvHttpProxyAgent({ allowH2: false }) : new Agent({ allowH2: false }));
  } catch (error) {
    // Running with the defect beats not running: the watchdog (daemon/watchdog.ts) restarts a stuck daemon.
    console.error(`fetch: could not pin HTTP/1.1 (${error instanceof Error ? error.message : 'error'}); HTTP/2 stays on`);
  }
}
