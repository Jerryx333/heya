import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolEnvironment } from '../tools/index.ts';

// The repositories under PAL_OUTER_ROOT it may review (PAL_OUTER_REPOS, comma-separated
// names) and the read-only aiw seat it asks (PAL_OUTER_SEAT) come from the owner's config,
// as the tool's `/usr/bin/env ...`; without them nothing is reviewed.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export async function archReview(args: string[]): Promise<number> {
  const [command, repo] = args;
  const repos = (process.env.PAL_OUTER_REPOS ?? '').split(',').filter(name => NAME.test(name));
  const seat = process.env.PAL_OUTER_SEAT ?? '';
  if (args.length !== 2 || command !== 'arch-review' || !repos.includes(repo) || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(seat)) {
    process.stderr.write(`usage: pal-outer arch-review <${repos.join('|') || 'repo'}>\n`);
    return 64;
  }
  const repoDir = join(process.env.PAL_OUTER_ROOT ?? join(homedir(), 'code/ai'), repo);
  try { if (!(await stat(repoDir)).isDirectory()) throw new Error(); }
  catch { process.stderr.write('repository unavailable\n'); return 64; }
  let workspace: string | undefined;
  try {
    const template = await readFile(new URL('../../prompts/arch-review.md', import.meta.url), 'utf8');
    workspace = await mkdtemp(join(tmpdir(), 'pal-outer-'));
    const promptFile = join(workspace, 'prompt.txt');
    await writeFile(promptFile, template.replaceAll('{repo}', repo), { mode: 0o600 });
    return await new Promise<number>(resolve => {
      const child = spawn(process.env.PAL_AIW_BIN ?? join(homedir(), '.local/bin/aiw'),
        [seat, repoDir, '900', promptFile, '--ro', '--no-findings', '--no-fallback'],
        { env: toolEnvironment(), stdio: ['ignore', 'inherit', 'inherit'] });
      let failed = false;
      child.on('error', () => { failed = true; process.stderr.write('aiw launch failed\n'); });
      child.on('close', (code, signal) => resolve(failed ? 126 : code ?? (signal === 'SIGINT' ? 130 : 143)));
    });
  } catch { process.stderr.write('arch-review operation failed\n'); return 70; }
  finally { if (workspace) await rm(workspace, { recursive: true, force: true }); }
}
