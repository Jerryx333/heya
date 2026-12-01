// Keeps Heya's feature maps (apps/desktop/docs/feature-map.md, apps/ios/docs/feature-map.md) in step with the
// code, so an agent handed only a screenshot can trust them: every path a map names exists, every code name it puts
// in backticks still appears in that app's source, and every screen file is in some section. Run by `npm run typecheck`.
// Convention in the maps: code (paths, types, functions, env vars) in backticks; a one-word button title may be in
// backticks too, and is then checked against the source like a name (so a renamed button shows up here).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(import.meta.dirname, '..');

type MapSpec = {
  app: string;                 // the app's directory, relative to the repo
  map: string;                 // the map, relative to the app
  source: RegExp;              // files whose words a backticked name may come from
  screens: (file: string) => boolean; // files every one of which some section must name
};

export const isMacScreen = (file: string): boolean =>
  /^(?:ui_[^/]+|internal\/ui\/kit\/[^/]+|internal\/pages\/.+)\.go$/.test(file) && !file.endsWith('_test.go');

export const MAPS: MapSpec[] = [
  {
    // The locale catalogs too: their keys are the names catalog_gen.go is generated from, and that file is not in git.
    app: 'apps/desktop', map: 'docs/feature-map.md', source: /\.go$|^locales\/[^/]+\.json$/,
    screens: isMacScreen,
  },
  {
    app: 'apps/ios', map: 'docs/feature-map.md', source: /\.swift$/,
    screens: file => /^(App|Features|Widget|Share)\/.+\.swift$/.test(file),
  },
];

const walk = (dir: string, base = dir): string[] => readdirSync(dir).flatMap(name => {
  if (name.startsWith('.') || name === 'build' || name === 'node_modules' || name.endsWith('.xcodeproj')) return [];
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path, base) : [relative(base, path)];
});

export const MAX_FOLDER = 12;
const PATH = /^[\w.@-]+(\/[\w.@-]*)*$/;
const looksLikePath = (token: string) => PATH.test(token) && /[A-Za-z]/.test(token) && (token.includes('/') || /\.(go|swift|ts|mjs|sh|md|json|ya?ml|plist|html)$/.test(token));
// A code name: Foo, fooBar, shortcuts, Foo.bar, foo(), HEYA_SHOT.
const NAME = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*(\(\))?$/;
const isName = (token: string) => NAME.test(token);

export function mapErrors(base = repo, maps = MAPS): string[] {
  const errors: string[] = [];
  for (const spec of maps) {
    const app = join(base, spec.app), mapPath = join(app, spec.map), label = join(spec.app, spec.map);
    if (!existsSync(mapPath)) { errors.push(`${label} is missing`); continue; }
    const text = readFileSync(mapPath, 'utf8');
    const files = walk(app);
    const words = new Set(files.filter(file => spec.source.test(file))
      .flatMap(file => readFileSync(join(app, file), 'utf8').match(/\b\w+\b/g) ?? []));
    const tokens = [...text.matchAll(/`([^`\n]+)`/g)].map(match => match[1]!.trim());
    const named = new Set<string>();
    for (const token of tokens) {
      if (looksLikePath(token)) {
        // A repo path into this app (apps/desktop/ui_x.go) counts as the app's own (ui_x.go).
        const path = token.replace(/\/$/, '').replace(new RegExp(`^${spec.app}/`), '');
        if (existsSync(join(app, path))) named.add(path);
        else if (!existsSync(join(base, path))) errors.push(`${label} names \`${token}\`, which does not exist (paths are relative to ${spec.app} or the repo)`);
      } else if (isName(token)) {
        for (const part of token.replace(/\(\)$/, '').split('.')) {
          if (!words.has(part)) { errors.push(`${label} names \`${token}\`, but \`${part}\` is nowhere in ${spec.app}`); break; }
        }
      }
    }
    const screens = files.filter(spec.screens);
    // A folder stands for its files only when it is one feature's folder, not a whole layer like App/Views.
    const folders = [...named].filter(path => screens.filter(file => file.startsWith(path + '/')).length <= MAX_FOLDER);
    for (const file of screens) {
      const covered = named.has(file) || folders.some(path => file.startsWith(path + '/'));
      if (!covered) errors.push(`${label} has no section naming \`${file}\`; add it where the feature is described`);
    }
  }
  return [...new Set(errors)].sort();
}

// The commit-msg hook (scripts/install-hooks.ts): a commit that
// touches a screen file of an app but not its map stops, unless its message says the map needs nothing, so a moved
// button or entry the check above cannot see is at least thought about. `staged`: repo paths; comment lines of the
// message (git's own `#` lines, or core.commentChar's) do not count.
export const MAP_OK = '地图不用改';
export function commitErrors(staged: readonly string[], message: string, maps = MAPS, comment = '#'): string[] {
  const said = message.split('\n').filter(line => !line.startsWith(comment)).join('\n').includes(MAP_OK);
  if (said) return [];
  return maps.flatMap(spec => {
    const changed = staged.filter(file => file.startsWith(spec.app + '/') && spec.screens(file.slice(spec.app.length + 1)));
    if (!changed.length || staged.includes(`${spec.app}/${spec.map}`)) return [];
    const shown = changed.slice(0, 5).join('、') + (changed.length > 5 ? ` 等 ${changed.length} 个` : '');
    return [`改了 ${shown}，没改 ${spec.app}/${spec.map}：入口、按钮文字、位置有变就同步改地图；确实不用改，在提交说明里写一句「${MAP_OK}：<为什么>」。`];
  });
}

// `--amend` (the hook saw it on git's command line): the commit being made is compared with HEAD's parent, as it
// will stand, not with the HEAD it replaces. Renames count at both ends (--no-renames lists old and new paths).
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--commit-msg') {
  const git = (...args: string[]) => { try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const amend = process.argv.includes('--amend');
  const base = amend ? (git('rev-parse', '--verify', '-q', 'HEAD^') || '4b825dc642cb6eb9a060e54bf8d69288fbee4904') : 'HEAD';
  const staged = git('diff', '--cached', '--no-renames', '--name-only', '-z', base).split('\0').filter(Boolean);
  const char = git('config', 'core.commentChar');
  const errors = commitErrors(staged, readFileSync(process.argv[3]!, 'utf8'), MAPS, !char || char === 'auto' ? '#' : char);
  for (const line of errors) console.error(line);
  if (errors.length) process.exit(1);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = mapErrors();
  for (const line of errors) console.error(line);
  if (errors.length) {
    console.error('改了 Heya 的界面就同步改功能地图（apps/desktop/docs/feature-map.md、apps/ios/docs/feature-map.md「维护」一节）。');
    process.exit(1);
  }
}
