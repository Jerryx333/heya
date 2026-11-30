import { heyaStateHome } from '../platform/index.ts';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import type { ModelSeat } from './types.ts';
import { workCapability } from './work-capabilities.ts';
import { deliverAllowed, inHeyaHome } from './work-paths.ts';

export type EnvironmentNeed = { kind: string; label: string; target?: string; outputPath?: string; keepBranch?: boolean };
export type WorkPreflight = { seat: string; unmet: EnvironmentNeed[]; message?: string };
export type GitPreflight = { available: boolean; linked: boolean; reason?: string };
// One probe per pick, shared by all candidates. No index refresh writes, network,
// hooks or shell; two bounded processes at most, killed even if SIGTERM is ignored.
export function gitPreflight(needs: EnvironmentNeed[], cwd: string, readonly: boolean): GitPreflight | undefined {
  if (readonly || !needs.some(need => need.kind === 'git')) return;
  const env = { ...process.env };
  // A picker invoked from a Git hook must inspect the requested cwd, not the
  // hook's repository/index inherited through these routing variables.
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 250, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
  }).trim();
  try {
    const [dir, common, inside, head] = git('rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--is-inside-work-tree', 'HEAD^{commit}').split('\n');
    if (!dir || !common || inside !== 'true' || !/^[a-f\d]{40,64}$/i.test(head ?? '')) throw new Error('not-repository');
    const linked = resolve(dir) !== resolve(common);
    if (linked) return { available: true, linked, reason: '已在 Git 工作树内，不重复创建工作树' };
    const dirty = git('status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none');
    const reasons = [dirty ? '主目录有未提交改动，保留当前目录以免遗漏改动' : '',
      needs.some(need => need.kind === 'git' && need.keepBranch) ? '工作单指定提交分支，保留当前分支' : ''].filter(Boolean);
    return { available: true, linked, ...(reasons.length ? { reason: reasons.join('；') } : {}) };
  } catch {
    return { available: false, linked: false, reason: '目录不是可用 Git 仓库、HEAD 无提交或 Git 检查失败/超时；git 提交由主导补做' };
  }
}
export function needsWorktree(needs: EnvironmentNeed[], readonly: boolean, row: Record<string, unknown> | undefined,
  git: GitPreflight | undefined): boolean {
  return !readonly && needs.some(need => need.kind === 'git' && !need.keepBranch)
    && !!row && row.kind !== 'agent_use' && git?.available === true && !git.linked && !git.reason;
}
// Literal destinations only; quoted paths may contain spaces. No shell eval.
const destination = /(?:写(?:入|到)|存(?:到|入)|保存(?:到|至)|输出(?:到|至)|放到|落盘到|做成|生成到)\s*(?:目录\s*)?([`"'](?:~\/|\/|\$AIW_SCRATCH)[^`"'\n]+[`"']|(?:~\/|\/|\$AIW_SCRATCH)[^\s，；。！？、（）()<>"'`]+)/g;
// Deliberately narrow: a source filename or an API named "socket" is not a
// request to operate that environment. Every row has positive/negative tests.
export const environmentRules = [
  { kind: 'network', label: '联网', pattern: /(?:实际联网|需要联网|联网运行|联网访问|联网(?=[、，\s]|$)|登录网站|在线验证|下载依赖|git\s+(?:push|fetch|pull)\b|提交到\s*\S+\s*并推送)/i },
  { kind: 'screenshot', label: '截图', pattern: /(?:截图[／/]录屏证据|截图证据|网页截图|真截图|截屏|截图(?=[／/、，：\s]|$)|截取.{0,12}截图|截图.{0,12}(?:各一张|保存|存到))/i },
  { kind: 'browser', label: '浏览器', pattern: /(?:浏览器自动化|(?:打开|使用|启动|操作)浏览器|网页截图|浏览器(?=[、，\s]|$)|playwright\s+(?:test|screenshot))/i },
  { kind: 'ios', label: 'iOS 构建/测试', pattern: /(?:xcodebuild\b|iOS.{0,24}(?:构建|单元测试|测试通过)|手机模拟器)/i },
  { kind: 'build', label: '本地构建/测试', pattern: /(?:go\s+(?:build|test)\b|swift\s+(?:build|test)\b|npm\s+run\s+build\b|本地构建|本地编译)/i },
  { kind: 'git', label: 'git 提交', pattern: /(?:git\s*(?:commit\b|提交|push\b)|(?<!合)并提交|推送|本地提交|main\s*上直接提交|提交到\s*\S+|在(?:分支\s*[^，；。\n]{1,100}|[^，；。\n]{0,80}分支)\s*上提交)/i },
  { kind: 'socket', label: '本地 socket', pattern: /(?:(?:本地|Unix)\s*socket(?:\s*(?:测试|监听|服务)|(?=[、，\s]|$))|(?:运行|监听|绑定).{0,12}\bsocket\b|socket\s+tests?)/i },
  { kind: 'directory', label: '写入指定目录', pattern: destination },
] as const;

const clauses = (text: string): string[] => text.replaceAll('\\n', '\n').split(/[\n；;。！？]/u)
  .filter(part => !/(?:上一轮|上次|此前|曾经|历史).{0,40}(?:失败|沙箱|不能|跑不了)/.test(part));
function positive(part: string, index: number): boolean {
  const prefix = part.slice(0, index).split(/[，,：:]/).at(-1) ?? '';
  return !/(?:不|无|未|免)\s*$/.test(prefix)
    && !/(?:不需要|不需|不要求|无需|不要|不用|不做|不跑|不运行|不使用|不提交|禁止|免于|不必|do not|without|不(?:联网|截图|截屏|构建|编译)|由主(?:会话|导).{0,16}(?:补|运行|执行))/i.test(prefix)
    && !/(?:若|如果).{0,40}才/.test(prefix);
}

// Only literal paths immediately following an output verb are destinations.
// Quoted paths can contain spaces; shell expansions other than ~/ and scratch
// are left unverified rather than executed or guessed.
export function environmentNeeds(order: { doing: string; context: string; acceptance: string }): EnvironmentNeed[] {
  const parts = clauses([order.doing, order.context, order.acceptance].join('\n'));
  const needs: EnvironmentNeed[] = [];
  for (const rule of environmentRules) if (rule.kind !== 'directory' && parts.some(part => {
    return [...part.matchAll(new RegExp(rule.pattern.source, 'gi'))].some(match => {
      if (!positive(part, match.index)) return false;
      if (rule.kind !== 'git') return true;
      const suffix = part.slice(match.index + match[0].length);
      const hash = /^\s*[:：]?\s*[`'"]?[a-f\d]{6,40}\b[`'"]?/i.exec(suffix);
      return !(hash && (/(?:参考|参见|见)[^，,：:]*$/u.test(part.slice(0, match.index))
        || /^\s*(?:所)?引入的/.test(suffix.slice(hash[0].length))));
    });
  })) needs.push({ kind: rule.kind, label: rule.label });
  const git = needs.find(need => need.kind === 'git');
  if (git && parts.some(part => [...part.matchAll(/(?:在|到|沿用|保持)[^，,：:]{0,80}分支|(?:在|到)\s*[`'\"]?(?:main|master)\b|提交到\s*\S+|(?:当前|现有|本|原|指定)分支|(?:main|master)\s*上(?:直接)?提交|\bon\s+(?:the\s+)?\S+\s+branch\b|\b(?:on|to)\s+(?:the\s+)?branch\s+\S+/gi)]
    .some(match => positive(part, match.index) && !/(?:参考|参见|此前|之前|历史)[^，,：:]*$/.test(part.slice(0, match.index))))) git.keepBranch = true;
  for (const part of parts) for (const match of part.matchAll(destination)) {
    if (!positive(part, match.index)) continue;
    let target = match[1]!.replace(/^[`"']|[`"']$/g, '').replace(/[：:]+$/, '');
    if (/[\p{Cc}]/u.test(target) || /\$|[<>*?]/.test(target.replace(/^\$AIW_SCRATCH(?=\/|$)/, ''))) continue;
    if (target.startsWith('$AIW_SCRATCH/') && target.split('/').includes('..')) continue;
    const outputPath = target;
    if (!target.endsWith('/') && basename(target).includes('.')) target = dirname(target);
    if (!needs.some(need => need.outputPath === outputPath)) needs.push({ kind: 'directory', label: `写入目录 ${target}`, target, outputPath });
  }
  return needs;
}

export function destinationPath(target: string, home = homedir()): string | undefined {
  if (target === '$AIW_SCRATCH' || target.startsWith('$AIW_SCRATCH/')) return;
  return target === '~' ? resolve(home) : target.startsWith('~/') ? resolve(home, target.slice(2)) : isAbsolute(target) ? resolve(target) : undefined;
}
const inside = (target: string, cwd: string): boolean => {
  const path = relative(resolve(cwd), target); return !path || path !== '..' && !path.startsWith('../') && !isAbsolute(path);
};
function refusedDestination(need: EnvironmentNeed, home: string, heyaHome: string): boolean {
  return [need.target, need.outputPath].some(value => {
    const path = value && destinationPath(value, home);
    return path && (!deliverAllowed(path, home) || inHeyaHome(path, heyaHome));
  });
}
export function deliveryTarget(needs: EnvironmentNeed[], cwd: string, home = homedir(), heyaHome = heyaStateHome(process.env, resolve(home))): string | undefined {
  return needs.filter(need => !refusedDestination(need, home, heyaHome))
    .map(need => need.target && destinationPath(need.target, home)).find(target => !!target && !inside(target, cwd));
}
export function unmetEnvironment(needs: EnvironmentNeed[], seat: ModelSeat, row: Record<string, unknown> | undefined,
  options: { cwd: string; readonly: boolean; noNet: boolean; deliver?: string; home?: string; heyaHome?: string; git?: GitPreflight }): EnvironmentNeed[] {
  const capable = (kind: string) => workCapability(seat, row, kind, options.readonly);
  return needs.filter(need => {
    if (need.kind === 'git' && options.git?.available === false) return true;
    if (need.kind === 'directory') {
      const home = options.home ?? homedir(), heyaHome = options.heyaHome ?? heyaStateHome(process.env, resolve(home));
      if (refusedDestination(need, home, heyaHome)) return true;
      const target = destinationPath(need.target!, options.home);
      // aiw's writable scratch and delivery do not give a text-only seat tools.
      const local = !target || inside(target, options.cwd) || target === options.deliver;
      return !(capable('write') && (local || capable('outside')));
    }
    if (need.kind === 'network') return options.noNet || !(capable('shell') || capable('network'));
    return !capable(need.kind);
  });
}
