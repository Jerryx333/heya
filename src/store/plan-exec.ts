// Deliberately accept only the direct exec wrapper with literal options. Never evaluate
// transcript JavaScript: branches, extra calls, spreads and computed values fail closed.
export function planExecCommand(input: unknown): string | undefined {
  if (typeof input !== 'string') return;
  const match = /^\s*text\s*\(\s*await\s+tools\.exec_command\s*\(\s*([\s\S]*)\s*\)\s*\)\s*;?\s*$/.exec(input);
  if (!match) return;
  const source = match[1]!;
  let i = 0;
  const space = () => { while (/\s/.test(source[i] ?? '') && i < source.length) i++; };
  const take = (char: string) => { space(); if (source[i++] !== char) throw new Error('syntax'); };
  const string = (): string => {
    space();
    const quote = source[i++];
    if (quote !== '"' && quote !== "'") throw new Error('literal');
    let value = '';
    while (i < source.length) {
      const char = source[i++]!;
      if (char === quote) return value;
      if (char === '\n' || char === '\r') throw new Error('newline');
      if (char !== '\\') { value += char; continue; }
      const escape = source[i++]!;
      const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"' };
      if (escape in simple) { value += simple[escape]; continue; }
      if (escape === 'x' || escape === 'u') {
        const length = escape === 'x' ? 2 : 4, hex = source.slice(i, i + length);
        if (hex.length !== length || !/^[0-9a-f]+$/i.test(hex)) throw new Error('escape');
        value += String.fromCharCode(parseInt(hex, 16)); i += length; continue;
      }
      // Unsupported escapes are not guessed (including legacy octal).
      throw new Error('escape');
    }
    throw new Error('unterminated');
  };
  try {
    take('{');
    const keys = new Set<string>();
    let command: string | undefined;
    while (true) {
      space();
      if (source[i] === '}') { i++; break; }
      let key: string;
      if (source[i] === '"' || source[i] === "'") key = string();
      else {
        const name = /^[A-Za-z_$][\w$]*/.exec(source.slice(i));
        if (!name) return;
        key = name[0]; i += key.length;
      }
      if (keys.has(key)) return;
      keys.add(key); take(':'); space();
      let value: unknown;
      if (source[i] === '"' || source[i] === "'") value = string();
      else {
        const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
        if (!literal) return;
        value = JSON.parse(literal[0]); i += literal[0].length;
      }
      if (key === 'cmd') { if (typeof value !== 'string') return; command = value; }
      space();
      if (source[i] === '}') { i++; break; }
      take(',');
    }
    space();
    return i === source.length ? command : undefined;
  } catch { return; }
}

export function planExecOutput(value: unknown): { success: boolean; body: string } {
  const failure = { success: false, body: '' };
  if (!Array.isArray(value)) return failure;
  const envelopes: { exit_code?: unknown; output?: unknown }[] = [];
  for (const block of value) {
    if (!block || block.type !== 'input_text' || typeof block.text !== 'string') return failure;
    try {
      const parsed = JSON.parse(block.text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) envelopes.push(parsed);
    } catch { /* exec wrapper's status text */ }
  }
  if (envelopes.length !== 1) return failure;
  const result = envelopes[0]!;
  return { success: result.exit_code === 0 && typeof result.output === 'string', body: typeof result.output === 'string' ? result.output : '' };
}
