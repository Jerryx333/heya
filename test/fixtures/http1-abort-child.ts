// Child of test/http1.test.ts: three small POSTs, each aborted while its body is still held
// back by the server's flow control. argv: <port> <fix|raw>. Ticks tell the parent the event
// loop still turns; with HTTP/2 (raw, Node without nodejs/node#67372) they stop for good.
import { fetchOverHttp1 } from '../../src/core/http1.ts';

const [port, mode] = process.argv.slice(2);
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // the test's throwaway certificate, on 127.0.0.1
process.removeAllListeners('warning');
if (mode === 'fix') fetchOverHttp1();
const body = JSON.stringify({ input: 'x'.repeat(4000) });
for (let i = 0; i < 3; i++) {
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 600);
  fetch(`https://127.0.0.1:${port}/v1/responses`, { method: 'POST', body, signal: abort.signal, headers: { 'content-type': 'application/json' } })
    .then(response => response.text()).catch(() => { /* aborted */ });
}
setInterval(() => process.send?.('tick'), 100);
