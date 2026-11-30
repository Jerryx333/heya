// 设计稿预览服务：只监听本机，目录里文件一改，打开的页面自动刷新（CSS 改动只换样式表，不丢页面状态）。
// 用法：node server.mjs [端口]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const port = Number(process.argv[2] || 5178);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json' };
const clients = new Set();

const inject = `<script>(()=>{const es=new EventSource('/__live');es.onmessage=e=>{const f=e.data;
if(f.endsWith('.css')){document.querySelectorAll('link[rel=stylesheet]').forEach(l=>{const u=new URL(l.href);u.searchParams.set('t',Date.now());l.href=u.href;});return;}
location.reload();};})();</script>`;

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__live') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(': hi\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (ext === '.html') { const s = buf.toString(); return res.end(s.includes('</body>') ? s.replace('</body>', inject + '</body>') : s + inject); }
    res.end(buf);
  });
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));

let timer = null, last = '';
fs.watch(root, { recursive: true }, (_e, name) => {
  if (!name || name.startsWith('.') || name.includes('/.') || name === 'server.mjs') return;
  last = name;
  clearTimeout(timer);
  timer = setTimeout(() => { for (const c of clients) c.write(`data: ${last}\n\n`); }, 120);
});
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000);
