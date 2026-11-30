import { isWindows, macProgram } from '../../platform/index.ts';
import { spawn } from 'node:child_process';
import { closeSync, constants, createReadStream, fstatSync, lstatSync, openSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { dirname, join } from 'node:path';
import { resolveOutput } from '../../store/outputs.ts';
import type { Store } from '../../store/index.ts';
import type { AppResponse } from './http.ts';
import { taskOutputs } from './pages.ts';

// One file off the Outputs page, for a Heya on another Mac: the list's
// paths are this Mac's, so a Heya reaching heya through a tunnel cannot open
// them itself and fetches the file here. Only a path the list shows now goes
// out, never any other, and not through a link as the last step of it (codex-sol
// 评审: a listed link would hand out what it points at); a folder goes as a zip
// (ditto, as Finder makes one), cut off past the cap or when ditto fails, so the
// fetch fails rather than keep half a folder.
export const OUTPUT_FILE_MAX = 1 << 30;

const disposition = (name: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

export async function sendOutputFile(store: Store, query: URLSearchParams, response: AppResponse, signal: AbortSignal): Promise<void> {
  const paths = query.getAll('path');
  if ([...query.keys()].some(key => key !== 'path') || paths.length !== 1) { response.error(400, 'invalid'); return; }
  const output = taskOutputs(store, paths[0])[0];
  if (!output || output.missing) { response.error(404, 'not-found'); return; }
  const resolved = resolveOutput(join(dirname(store.attachmentsDir), 'agent'), store.agentTask(output.task)?.machine, output.path, output.task);
  if (!resolved || !('file' in resolved)) { response.error(404, 'not-found'); return; }
  const path = resolved.file;
  if (output.folder) {
    if (isWindows) { response.error(501, 'Windows 暂不支持 ditto 文件夹打包'); return; }
    try { if (lstatSync(path).isSymbolicLink()) { response.error(404, 'not-found'); return; } } catch { response.error(404, 'not-found'); return; }
    const zip = spawn(macProgram('/usr/bin/ditto'), ['-c', '-k', '--keepParent', '--', path, '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = new Promise<number | null>(resolve => { zip.on('close', code => resolve(code)); zip.on('error', () => resolve(-1)); });
    const stop = () => zip.kill();
    signal.addEventListener('abort', stop, { once: true });
    let sent = 0;
    zip.stdout.on('data', (chunk: Buffer) => { sent += chunk.length; if (sent > OUTPUT_FILE_MAX) zip.kill(); });
    response.raw.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': disposition(`${output.name}.zip`), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    try {
      await pipeline(zip.stdout, response.raw, { end: false });
      if (await exited === 0 && sent <= OUTPUT_FILE_MAX) response.raw.end(); else response.raw.destroy();
    } catch { zip.kill(); response.raw.destroy(); } finally { signal.removeEventListener('abort', stop); }
    return;
  }
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { response.error(404, 'not-found'); return; }
  const stat = fstatSync(fd);
  if (!stat.isFile()) { closeSync(fd); response.error(404, 'not-found'); return; }
  if (stat.size > OUTPUT_FILE_MAX) { closeSync(fd); response.error(413, 'too-large'); return; }
  response.raw.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size, 'Content-Disposition': disposition(output.name),
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Modified-At': String(Math.round(stat.mtimeMs)) });
  await pipeline(createReadStream(path, { fd, autoClose: true, start: 0, end: Math.max(0, stat.size - 1) }), response.raw);
}
