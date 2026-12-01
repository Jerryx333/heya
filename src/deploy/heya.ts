import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { liveRoot, releaseRepo } from './hosts.ts';
import { command } from './command.ts';
import { setTimeout as delay } from 'node:timers/promises';

export const parseHeyaCommit = (value?: string) => value && /^[a-f0-9]{7,40}$/.test(value) ? value : undefined;

function localStamp(ms: number) {
  const d = new Date(ms), pad = (n: number) => String(n).padStart(2, '0');
  return `time=${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function swapHeya(repo: string, commit: string, since: number, peer: string, log: (line: string) => void) {
  const version = commit.slice(0, 7);
  const result = await command('/bin/bash', [join(repo === releaseRepo() ? liveRoot() : repo, 'apps/desktop/scripts/update-local.sh'), commit],
    { cwd: homedir(), env: { ...process.env, HEYA_REPO: repo, HEYA_PEERS: peer }, timeout: 20 * 60_000, processGroup: true });
  log(result.out + result.err);
  const remote = result.out.split('\n').some(line => line.includes(`已换成 ${commit} 的：`) && line.trimEnd().endsWith(`、${peer}`));
  let local = false;
  const stamp = localStamp(since);
  for (let attempt = 0; attempt < 15; attempt++) {
    const lines = (await readFile(join(homedir(), 'Library/Application Support/Heya/heya.log'), 'utf8').catch(() => '')).split('\n');
    const start = lines.findLastIndex(line => line.split(' ')[0]! >= stamp && line.includes('msg=start') && line.includes(`(${version}`));
    if (start >= 0) {
      const tail = lines.slice(start + 1);
      const nextStart = tail.findIndex(line => line.includes('msg=start'));
      local = (nextStart < 0 ? tail : tail.slice(0, nextStart)).some(line => line.includes('msg=connection state=在线'));
    }
    if (local) break;
    await delay(2000);
  }
  return { local, remote, version };
}
