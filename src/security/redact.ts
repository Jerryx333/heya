import { maskSpans, secretSpans } from './secrets.ts';

const secrets = new Set<string>();
// A URL keeps its query, all but the values of parameters named like a secret:
// masking the whole query lost the ids people send in links.
const SECRET_PARAM = /token|key|secret|sig|pass|pwd|auth|code|session|sid|credential|ticket|jwt|cookie/i;
const maskQuery = (query: string) => query.replace(/(^|[&;])([^=&;]*)=([^&;]*)/g,
  (match, sep: string, name: string) => SECRET_PARAM.test(name) ? `${sep}${name}=***` : match);
export function rememberSecret(value: string) { if (value) secrets.add(value); }
// The values remembered with rememberSecret, longest first.
export const knownSecrets = (): string[] => [...secrets].sort((a, b) => b.length - a.length);
// Bounded streaming redaction. Hold possible secret/pattern prefixes across chunks;
// discard sensitive values as they arrive instead of buffering entire tokens.
// What comes out then goes through shapeStage for the secrets found by shape.
export function streamingRedactor(target: (text: string) => void) {
  const shapes = shapeStage(target), sink = shapes.write;
  const known = [...secrets].sort((a, b) => b.length - a.length);
  let output = '';
  const flush = () => { if (output) sink(output); output = ''; };
  const emit = (text: string) => { output += text; if (output.length >= 4096) flush(); };
  let pending = '', token = '', param = '', mode: 'plain' | 'header' | 'headerValue' | 'sk' | 'url' | 'query' | 'queryValue' | 'secretValue' = 'plain';
  // Header names whose value is masked; CF-Access-* carry the Cloudflare Access service token.
  const prefixes = ['authorization', 'x-api-key', 'cf-access-client-id', 'cf-access-client-secret', 'sk-', 'http://', 'https://'];
  const patternChar = (char: string) => {
    if (mode === 'header') {
      if (/[:=]/.test(char)) { emit(char + '***'); mode = 'headerValue'; }
      else if (/["'\s]/.test(char)) emit(char);
      else { mode = 'plain'; patternChar(char); }
      return;
    }
    if (mode === 'headerValue' || mode === 'sk') {
      const end = mode === 'headerValue' ? /[\r\n,}]/ : /[^a-zA-Z0-9_-]/;
      if (end.test(char)) { mode = 'plain'; patternChar(char); }
      return;
    }
    // A query parameter's name is held until its '='; a secret's value is dropped.
    if (mode === 'query' || mode === 'queryValue' || mode === 'secretValue') {
      if (/[\s"'<>]/.test(char)) { emit(param); param = ''; mode = 'plain'; patternChar(char); }
      else if (/[&;]/.test(char)) { emit(param + char); param = ''; mode = 'query'; }
      else if (mode === 'queryValue') emit(char);
      else if (mode === 'query' && char === '=') {
        const secret = SECRET_PARAM.test(param);
        emit(param + (secret ? '=***' : '=')); param = ''; mode = secret ? 'secretValue' : 'queryValue';
      } else if (mode === 'query') param += char;
      return;
    }
    if (mode === 'url') {
      if (char === '?') { emit('?'); mode = 'query'; }
      else if (/[\s"'<>]/.test(char)) { mode = 'plain'; patternChar(char); }
      else emit(char);
      return;
    }
    token += char;
    while (token) {
      const lower = token.toLowerCase();
      const full = prefixes.find(prefix => lower === prefix);
      if (full) {
        emit(full === 'sk-' ? '***' : token);
        mode = full === 'sk-' ? 'sk' : full.startsWith('http') ? 'url' : 'header';
        token = ''; return;
      }
      if (prefixes.some(prefix => prefix.startsWith(lower))) return;
      emit(token[0]); token = token.slice(1);
    }
  };
  const drain = (final: boolean) => {
    while (pending) {
      const match = known.find(secret => pending.startsWith(secret));
      if (!final && known.some(secret => secret.startsWith(pending) && secret.length > pending.length)) return;
      if (match) { for (const char of '***') patternChar(char); pending = pending.slice(match.length); }
      else if (!final && known.some(secret => secret.startsWith(pending))) return;
      else { patternChar(pending[0]); pending = pending.slice(1); }
    }
  };
  return {
    write(chunk: string) { for (const char of chunk) { pending += char; drain(false); } flush(); },
    end() { drain(true); if (token) emit(token); if (param) emit(param); token = param = ''; flush(); shapes.end(); },
  };
}

// Secrets by shape (secrets.ts) in a stream: text is held up to its last line
// break and masked a line at a time; a private key block is held whole. A line
// longer than LINE_MAX is let go at a space, as a key has none, and when it has
// none, at LINE_MAX: a key cut there may then go unmasked. A block longer than
// BLOCK_MAX is masked from its BEGIN line on to its END line, unseen.
const LINE_MAX = 16_384, TAIL = 4_096, BLOCK_MAX = 65_536;
const BEGIN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/, END = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
function shapeStage(sink: (text: string) => void) {
  let held = '', dropping = false;
  const out = (text: string) => { if (text) sink(maskSpans(text, secretSpans(text))); };
  const release = (final: boolean) => {
    for (;;) {
      if (dropping) {
        const end = END.exec(held);
        if (!end) { held = final ? '' : held.slice(-TAIL); return; }
        held = held.slice(end.index + end[0].length); dropping = false; continue;
      }
      const begin = BEGIN.exec(held), end = begin && END.exec(held.slice(begin.index));
      // A whole block goes out at once, so that it is masked whole.
      if (begin && end) { const at = begin.index + end.index + end[0].length; out(held.slice(0, at)); held = held.slice(at); continue; }
      if (begin) {
        if (held.length - begin.index > BLOCK_MAX) { out(held.slice(0, begin.index)); sink('***'); held = held.slice(begin.index); dropping = true; continue; }
        // The stream ended inside the block: what is left of it goes unseen.
        if (final) { out(held.slice(0, begin.index)); sink('***'); held = ''; }
        else { const cut = held.lastIndexOf('\n', begin.index); if (cut >= 0) { out(held.slice(0, cut + 1)); held = held.slice(cut + 1); } }
        return;
      }
      if (final) { out(held); held = ''; return; }
      let cut = held.lastIndexOf('\n') + 1;
      if (!cut && held.length > LINE_MAX) {
        const space = held.slice(0, held.length - TAIL).search(/\s\S*$/);
        cut = space > 0 ? space + 1 : held.length - TAIL;
      }
      if (cut > 0) { out(held.slice(0, cut)); held = held.slice(cut); }
      return;
    }
  };
  return { write(text: string) { held += text; release(false); }, end() { release(true); } };
}

export function redact(value: string): string {
  for (const secret of knownSecrets()) value = value.split(secret).join('***');
  return maskSpans(value, secretSpans(value))
    .replace(/((?:authorization|x-api-key|cf-access-client-id|cf-access-client-secret)["']?\s*[:=]\s*)[^\r\n,}]+/gi, '$1***')
    .replace(/\bsk-[a-zA-Z0-9_-]+/g, '***')
    .replace(/(https?:\/\/[^\s?"'<>]+\?)([^\s"'<>]*)/gi, (_, url: string, query: string) => url + maskQuery(query));
}
export function redactValue<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map(item => redactValue(item)) as T;
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [redact(key), /^(authorization|x-api-key|cf-access-client-id|cf-access-client-secret)$/i.test(key) ? '***' : redactValue(item)])) as T;
  return value;
}
export function modelErrorHint(error: unknown): string {
  const text = redact(error instanceof Error ? error.message : String(error));
  const reason = /timeout|timed out|超时/i.test(text) ? '请求超时'
    : /^\s*terminated\s*$|ECONNREFUSED|connection|connect|fetch failed|other side closed|连接/i.test(text) ? '连接失败'
    : /429|rate.limit/i.test(text) ? '请求过于频繁'
    : /401|403|auth/i.test(text) ? '认证失败'
    : /exhaust|no.*response|暂无可用回复/i.test(text) ? '暂无可用回复' : '服务暂时不可用';
  return redact(`模型调用失败：${reason}，请稍后重试。`);
}
