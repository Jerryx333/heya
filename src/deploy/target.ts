import { createRequire } from 'node:module';
import type * as TypeScript from 'typescript';
import { checked, command } from './command.ts';

export const SHA = /^[a-f0-9]{40}$/;
export const git = (repo: string, ...args: string[]) => checked('git', args, { cwd: repo });
export class Refused extends Error {}

export async function resolveTarget(repo: string, ref: string) {
  const commit = (await git(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)).trim();
  if (!SHA.test(commit)) throw new Refused('目标不是完整提交');
  return { commit, subject: (await git(repo, 'show', '-s', '--format=%s', commit)).trim() };
}

export async function assertDeployable(repo: string, prev: string[], commit: string) {
  async function ancestor(a: string, b: string) {
    return (await command('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo })).code === 0;
  }
  if (!await ancestor(commit, 'origin/main')) throw new Refused('目标不在 origin/main 历史上');
  for (const old of prev) if (!await ancestor(old, commit)) throw new Refused(`目标不能从 ${old} 快进`);
}

// Use complete literals so condition changes, indentation and moved statements
// compare as SQL, and comments or text outside a SQL statement cannot trip the gate.
function destructiveSql(path: string, source: string, statements: Map<string, string[]>) {
  if (!/\b(?:DROP|RENAME)\b/.test(source)) return;
  const load = createRequire(import.meta.url);
  let ts: typeof TypeScript;
  try {
    ts = load('typescript');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    throw new Refused('heya deploy 是开发机命令。SQL 变更检查需要 TypeScript，请在开发机的源码仓库运行 npm ci 安装开发依赖后重试。');
  }
  const dropTable = /^DROP TABLE (?:IF EXISTS )?\S+/;
  const alterTable = /^ALTER TABLE (?:"[^"]+"|`[^`]+`|\[[^\]]+\]|\S+) ((?:DROP COLUMN|RENAME TO) \S+)/;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  function visit(node: TypeScript.Node) {
    if (path === 'src/agents/cli.ts' && ts.isFunctionDeclaration(node) && node.name?.text === 'previewStore') return;
    let literal: string | undefined;
    if (ts.isStringLiteralLike(node)) literal = node.text;
    if (ts.isTemplateExpression(node)) {
      literal = node.head.text + node.templateSpans.map(span => '${' + span.expression.getText(file) + '}' + span.literal.text).join('');
    }
    for (const part of literal?.split(';') ?? []) {
      const sql = part.replace(/\s+/g, ' ').trim();
      const operation = sql.match(dropTable)?.[0] ?? sql.match(alterTable)?.[1];
      if (!operation) continue;
      const occurrences = statements.get(sql) ?? [];
      occurrences.push(`${path} · ${operation}`);
      statements.set(sql, occurrences);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

export async function changedAreas(repo: string, prev: string[], commit: string) {
  const files = [...new Set((await Promise.all(prev.map(old => git(repo, 'diff', '--name-only', '-z', old, commit)))).flatMap(list => list.split('\0').filter(Boolean)))];
  let schema = false, startupMigration = false, irreversible: string | undefined;
  for (const old of prev) {
    const patch = await git(repo, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--full-index', '--unified=0', old, commit, '--', 'src');
    const before = new Map<string, string[]>(), after = new Map<string, string[]>();
    for (const file of patch.split(/^diff --git /m).slice(1)) {
      const path = file.match(/^\+\+\+ b\/(.+)$/m)?.[1] ?? file.match(/^--- a\/(.+)$/m)?.[1] ?? '';
      const lines = file.split('\n');
      const changed = lines.filter(line => /^[+-](?![+-])/.test(line)).map(line => line.slice(1)).join(' ');
      const migration = /migrat|cutover/i.test(path) || /^@@.*(?:constructor|migrat|cutover)\w*\s*\(/im.test(file);
      const added = lines.filter(line => /^\+(?!\+\+)/.test(line)).map(line => line.slice(1)).join(' ');
      const ddl = /\b(?:CREATE\s+(?:(?:UNIQUE|TEMP(?:ORARY)?)\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)|ALTER\s+TABLE|ADD\s+COLUMN|RENAME\s+COLUMN|DROP\s+(?:TABLE|INDEX|TRIGGER|VIEW))\b/i.test(changed);
      const migrationCall = /\b(?:migrate\w*|\w*Migration\w*|\w*Cutover\w*)\s*\(/.test(changed);
      const rewrite = migration && /\b(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO|REPLACE\s+INTO)\b/i.test(added);
      const cutover = !path.startsWith('src/store/') && (/cutover/i.test(path) || /\b\w*Cutover\w*\s*\(/i.test(changed));
      schema ||= ddl || migrationCall || rewrite;
      startupMigration ||= cutover && (ddl || migrationCall || rewrite);
      if (!irreversible && /\.[cm]?[jt]sx?$/.test(path)) {
        const blobs = file.match(/^index ([a-f0-9]+)\.\.([a-f0-9]+)(?: |$)/m);
        if (!blobs) continue;
        const readBlob = (blob: string) => /^0+$/.test(blob) ? '' : git(repo, 'cat-file', 'blob', blob);
        const [previous, next] = await Promise.all([readBlob(blobs[1]!), readBlob(blobs[2]!)]);
        destructiveSql(path, previous, before);
        destructiveSql(path, next, after);
      }
    }
    for (const [sql, occurrences] of after) {
      const added = occurrences[before.get(sql)?.length ?? 0];
      if (added) {
        irreversible ??= added;
        schema = true;
      }
    }
  }
  const fileMigration = files.some(file => /^src\/(?:providers\/|config\/|agents\/(?:startup|cutover|private-tools|aiw-table|model-refresh|account-identity)|daemon\/(?:providers|index)\.ts$|setup\/account\.ts$)/.test(file));
  return { files, schema, fileMigration, startupMigration, irreversible, lock: files.includes('package-lock.json'), persona: files.includes('src/agent/persona.ts'),
    mac: files.some(file => file.startsWith('apps/desktop/')), ios: files.some(file => file.startsWith('apps/ios/')) };
}

export async function hasSourceCommit(repo: string, commit: string) {
  const result = await command('git', ['grep', '-q', "'sourceCommit'", commit, '--', 'src/daemon/index.ts'], { cwd: repo });
  if (result.code > 1) throw new Refused('无法核实目标版本是否记录启动提交');
  return result.code === 0;
}
