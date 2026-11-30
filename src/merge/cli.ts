import { redact } from '../security/redact.ts';
import { MergeRefused } from './errors.ts';
import { runLocalMerge } from './local.ts';
import { runServiceCli } from './service-cli.ts';

export async function runMergeCli(args: string[], home: string) {
  if (args[0] !== '--local') {
    try { return await runServiceCli(args, home); }
    catch (error) { console.error(redact(error instanceof Error ? error.message : String(error))); return 1; }
  }
  if (args.length > 2 || args[1]?.startsWith('-')) {
    console.error('用法为 heya merge --local [<分支|worktree>]');
    return 1;
  }
  const abort = new AbortController();
  const interrupt = () => abort.abort(new MergeRefused('合入校验收到 SIGINT'));
  const terminate = () => abort.abort(new MergeRefused('合入校验收到 SIGTERM'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  const result = await runLocalMerge(home, process.cwd(), args[1], {
    signal: abort.signal,
    log: line => { if (line.startsWith('门槛 ')) console.error(redact(line)); },
  }).catch((error: unknown) => {
    if (!(error instanceof MergeRefused)) throw error;
    console.error(redact(error.message));
    return undefined;
  }).finally(() => {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  });
  if (!result) return 1;
  console.log(`中转分支 ${result.staging} · 输入 ${result.head} · 主线 ${result.base}`);
  if (result.status === 'conflict') {
    console.log('变基冲突', redact(JSON.stringify(result.conflicts)));
    return 1;
  }
  console.log(`候选 ${result.candidate} · 主线已知失败 ${result.known} 项`);
  if (result.flaky.length) console.log('首跑挂、重跑过', redact(JSON.stringify(result.flaky)));
  if (result.status === 'failed') {
    console.log('复跑仍失败的新增项', redact(JSON.stringify(result.failures)));
    return 1;
  }
  console.log('合入校验通过');
  return 0;
}
