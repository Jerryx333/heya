// Keeps Heya's feature modules apart from its core (docs/design/app.md「功能模块」), as a compiler would
// with separate frameworks: code in apps/ios/Features/ may use only the feature contract (Core/Features/) and the
// look (Theme.swift, Typography.swift), never the chat, tasks or app state; the shell may name a feature's types
// only in App/Features/FeatureRegistry.swift. Run by `npm run typecheck`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(import.meta.dirname, '..', 'apps', 'ios');
const swift = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? swift(path) : name.endsWith('.swift') ? [path] : [];
});
const DECLARED = /^(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|fileprivate|internal|final|nonisolated|indirect)\s+)*(?:class|struct|enum|protocol|actor|typealias)\s+([A-Z]\w*)/gm;
const declared = (files: string[]) => new Set(files.flatMap(file => [...readFileSync(file, 'utf8').matchAll(DECLARED)].map(match => match[1])));
// Top-level types only: nested ones (State, CodingKeys) are reached through their own type.
// Identifiers in code: comments and the text of string literals are taken out; what is inside \( ) is code and stays.
const names = (file: string) => new Set(code(readFileSync(file, 'utf8'), 0)[0].match(/\b[A-Z]\w*\b/g) ?? []);

// A small Swift lexer: from `i`, the code with comments (nested /* */ too) and literal text dropped, up to the
// end or, inside an interpolation, the `)` that closes it; returns that code and where it stopped.
function code(text: string, i: number, interpolation = false): [string, number] {
  let out = '', depth = 0;
  while (i < text.length) {
    if (text.startsWith('//', i)) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; continue; }
    if (text.startsWith('/*', i)) {
      let nest = 1;
      for (i += 2; i < text.length && nest; ) {
        if (text.startsWith('/*', i)) { nest++; i += 2; } else if (text.startsWith('*/', i)) { nest--; i += 2; } else i++;
      }
      continue;
    }
    const literal = /^(#*)("""|")/.exec(text.slice(i, i + 64));
    if (literal) {
      const hashes = literal[1], close = literal[2] + hashes, escape = '\\' + hashes;
      for (i += literal[0].length; i < text.length && !text.startsWith(close, i); ) {
        if (text.startsWith(escape + '(', i)) {
          const [inner, end] = code(text, i + escape.length + 1, true);
          out += ` ${inner} `;
          i = end + 1;
        } else i += text.startsWith(escape, i) ? escape.length + 1 : 1;
      }
      i += close.length;
      continue;
    }
    const c = text[i];
    if (interpolation && c === ')' && depth === 0) return [out, i];
    if (c === '(') depth++; else if (c === ')') depth--;
    out += c;
    i++;
  }
  return [out, i];
}

export function boundaryErrors(base = root): string[] {
  const at = (...parts: string[]) => join(base, ...parts);
  const features = swift(at('Features'));
  const shell = [...swift(at('App')), ...swift(at('Core'))];
  const open = declared([...swift(at('Core', 'Features')), at('App', 'Views', 'Theme.swift'), at('App', 'Views', 'Typography.swift'), at('App', 'Features', 'FeatureRegistry.swift')]);
  open.add('Language');
  open.add('LanguageStore');
  const featureTypes = declared(features);
  const closed = new Set([...declared(shell)].filter(name => !open.has(name) && !featureTypes.has(name)));
  const errors: string[] = [];
  for (const file of features) {
    for (const name of names(file)) if (closed.has(name)) errors.push(`${relative(base, file)} uses ${name}, which is Heya's core; a feature has only FeatureContext, the theme and the fonts`);
  }
  for (const file of shell) {
    if (file === at('App', 'Features', 'FeatureRegistry.swift')) continue;
    for (const name of names(file)) if (featureTypes.has(name)) errors.push(`${relative(base, file)} uses ${name} from Features/; only App/Features/FeatureRegistry.swift may`);
  }
  return errors.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = boundaryErrors();
  for (const line of errors) console.error(line);
  if (errors.length) process.exit(1);
}
