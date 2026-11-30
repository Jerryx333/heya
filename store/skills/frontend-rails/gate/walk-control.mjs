import { createServer } from 'node:http';

const MAX_BODY = 1024 * 1024;

export function createWalkServer(token, handle) {
  return createServer({ requestTimeout: 15000, connectionsCheckingInterval: 1000 }, (req, res) => {
    const reject = (status, message) => {
      req.resume();
      res.writeHead(status).end(message);
    };
    if (req.headers.authorization !== `Bearer ${token}`) return reject(403, 'Forbidden');
    if (req.method !== 'POST') return reject(405, 'Method not allowed');
    if (Number(req.headers['content-length']) > MAX_BODY) return reject(413, 'Request too large');
    let bytes = 0;
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_BODY) {
        chunks.length = 0;
        if (!res.writableEnded) reject(413, 'Request too large');
      } else chunks.push(chunk);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let args;
      try { args = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      if (!Array.isArray(args) || !args.length || !args.every(arg => typeof arg === 'string')) {
        return reject(400, 'Invalid JSON command');
      }
      try { await handle(args, res); }
      catch {
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end('Walk command failed');
      }
    });
  });
}
