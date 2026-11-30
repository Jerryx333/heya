import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const baselinePath = 'scripts/prompt-baseline.json';
const root = fileURLToPath(new URL('../', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'heya-prompt-limit-'));
process.env.HEYA_HOME = home;

try {
  const { configurePersonal } = await import('../src/agent/personal.ts');
  const { heyaBin, repoSyncBin, taskPrompt } = await import('../src/agent/task-paragraphs.ts');
  const { lockedPrompt } = await import('../src/agent/task-lock.ts');
  const { HANDSOFF_PROMPT } = await import('../src/agent/handsoff-flag.ts');
  const { tierSteps } = await import('../src/agent/task-rules.ts');
  const { mainParagraphs } = await import('../src/agent/main-paragraphs.ts');
  configurePersonal({ callName: '老板', personal: home }, home);
  const body = '把首页的按钮文字改成「开始」。';
  const spec = '/x/docs/spec.md';
  const allow = { write: 'agent-a+agent-b', review: 'agent-c', draft: 'agent-d' };
  const samples = {
    owner: taskPrompt(1, body, allow, spec, true, true),
    dispatched: taskPrompt(2, body, allow, spec, true, false, [], true, 1),
    handsoff: taskPrompt(3, body, undefined, spec, true, false, [], true, 1, true) + HANDSOFF_PROMPT,
    locked: lockedPrompt(4, body, { makers: ['anthropic'] }, ['agent-a'], spec, true, []),
    small: tierSteps('small', '/repo/bin/heya'),
    simple: tierSteps('simple', '/repo/bin/heya'),
    complex: tierSteps('complex', '/repo/bin/heya'),
    handsoffAppendix: HANDSOFF_PROMPT,
    main: mainParagraphs('/repo'),
  };
  // A checkout's absolute path is installation data. Use a fixed fake path for measurement.
  const lengths = Object.fromEntries(Object.entries(samples).map(([name, prompt]) =>
    [name, [...prompt.replaceAll(heyaBin, '/repo/bin/heya').replaceAll(repoSyncBin, '/repo/bin/repo-sync')].length]));
  const args = process.argv.slice(2);
  const baselineRoot = args[0] === '--root' ? args[1]! : root;
  const path = join(baselineRoot, baselinePath);
  const baseline = JSON.parse(readFileSync(path, 'utf8')) as Record<string, number>;
  const git = (...a: string[]) => execFileSync('git', a, { cwd: baselineRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const baselineAt = (rev: string): Record<string, number> | undefined => {
    try { return JSON.parse(git('show', `${rev}:${baselinePath}`)); } catch { return undefined; }
  };
  // Raised and committed in one go must fail too: besides HEAD, check the main line this branch left.
  const forkPoint = ['origin/main', 'main'].map(ref => { try { return git('merge-base', 'HEAD', ref); } catch { return ''; } }).find(Boolean);
  const committed = [baselineAt('HEAD'), forkPoint ? baselineAt(forkPoint) : undefined].filter((b): b is Record<string, number> => b !== undefined);
  const problems = Object.entries(lengths).flatMap(([name, length]) => {
    const limit = baseline[name];
    if (!Number.isSafeInteger(limit) || limit! < 0) return [`${name} 缺有效基线`];
    if (committed.some(base => !Object.hasOwn(base, name) || limit! > base[name]!)) return [`${name} 基线不得调高或新增`];
    return length > limit! ? [`${name} ${length} 字，超过基线 ${limit}`] : [];
  });
  if (problems.length) {
    console.error(problems.join('\n') + '\n提示词基线只许调低。');
    process.exitCode = 1;
  } else if (args.includes('--update')) {
    writeFileSync(path, JSON.stringify(lengths, null, 2) + '\n');
    console.log(`${baselinePath} 已更新`);
  } else {
    console.log(`提示词长度检查通过（${Object.keys(lengths).length} 项）`);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
