// Secrets found by their shape, after magpie's rules (yetone/magpie@2c7f0ac,
// internal/redact/redact.go:134-337, MIT): API keys of known forms, private key
// blocks, JWTs, the password of user:password@host, values assigned to a field
// named for a secret (DB_PASSWORD=…, "api_key": "…"), and a password or key
// written after its name in Chinese, Japanese or Korean (密码：…, 密钥为 …).
// Personal data is not here: it is found only for dispatches (scan.ts).
export type Span = { start: number; end: number; kind: string };
// A query parameter is named for a secret only when one of its words is one:
// access_token, api_key, X-Amz-Signature, accessKeyId, but not viewkey.
const SECRET_PARAM_WORDS = new Set(['token', 'key', 'apikey', 'secret', 'sig', 'signature', 'pass', 'passwd', 'password', 'pwd',
  'auth', 'authorization', 'session', 'sessionid', 'sid', 'credential', 'credentials', 'ticket', 'jwt', 'cookie', 'code', 'otp']);
// Run together in lower case (accesstoken, clientsecret, secretkey): a word that
// ends in one of these is still a secret's name. Plain key is too common (viewkey, hotkey).
const SECRET_PARAM_ENDINGS = /(?:token|secret|password|passwd|signature|apikey|accesskey|secretkey|privatekey|sessionkey|authkey|sessionid)$/;
export function secretParamName(name: string): boolean {
  return name.split(/[_\-.[\]]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
    .some(word => word !== '' && (SECRET_PARAM_WORDS.has(word.toLowerCase()) || SECRET_PARAM_ENDINGS.test(word.toLowerCase())));
}
type Rule = {
  kind: string; re: RegExp;
  // One of these is in any text the pattern can match (`fold`: in lower case).
  markers?: string[]; fold?: string[];
  ok?: (value: string) => boolean;
  // Checks the value at text[start:end] by what is around it.
  at?: (text: string, start: number, end: number) => boolean;
};

const TOKEN = 'A-Za-z0-9_-';
// A key inside a longer word is no key.
const bounded = (pattern: string, chars = TOKEN) => `(?<![${chars}])(?:${pattern})(?![${chars}])`;
// A field's or a value's quote, if it has one: " or ', or \" in JSON inside a string.
const QUOTE = String.raw`(?:\\?["'])?`;
const SECRET_CH = String.raw`[A-Za-z0-9_\-./+=~!@#%^&*]`;
const DIGITS = /^\d+$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const letter = (value: string) => /[A-Za-z]/.test(value);

// What stands in for a value, not the value: ${PASS}, <password>, ****.
export function notAVariable(value: string): boolean {
  return !/^[$%{<[*]/.test(value) && value.replace(/^[*xX.]+|[*xX.]+$/g, '') !== '';
}
// A value that looks like a secret, not code: letters and digits both, and not
// the name of a variable (CONTEXT7_API_KEY) or a path (/v1/usage), which
// magpie's rule takes too.
function secretValue(value: string): boolean {
  return !UUID.test(value) && notAVariable(value) && !value.startsWith('process.env') && !value.startsWith('os.') && /\d/.test(value) && letter(value)
    && !/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value) && !/^\.{0,2}\/[a-z0-9_.\/-]*$/.test(value);
}
// A key's value, not a word or a number: letters and digits, or 16 characters or more.
function keyValue(value: string): boolean {
  return !UUID.test(value) && notAVariable(value) && letter(value) && (/\d/.test(value) || value.length >= 16);
}
const KEY_SEPARATORS = ['为', '為', '是', '：', ':', '=', 'は', '는'];
// What a number counts when one follows it: 密钥为 2048 位 is a size.
const QUANTITY_UNITS = ['位', '比特', '字节', '字節', '个', '個', '次', '秒', '毫秒', '分钟', '分鐘', '小时', '小時', '天', '年', 'bit', 'byte', 'ms', 'sec', 'min', 'ビット', 'バイト', '비트', '바이트'];
// A key said in a message is often a number: six digits or more right after
// a separator, that count nothing (密钥为12231241, not 令牌 300000 毫秒).
function keyAt(text: string, start: number, end: number): boolean {
  const value = text.slice(start, end);
  if (keyValue(value)) return true;
  if (value.length < 6 || !DIGITS.test(value)) return false;
  const before = text.slice(0, start).replace(/[ \t"'“「\\]+$/, ''), after = text.slice(end).replace(/^[ \t]+/, '');
  return KEY_SEPARATORS.some(separator => before.endsWith(separator)) && !QUANTITY_UNITS.some(unit => after.startsWith(unit));
}
const IDENT_PATH = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/;
// Code naming a secret, not the secret: a call (privateKey: toBase64Url(…)), or,
// unquoted after a colon, a type or a read that code goes on from (secretKey: Uint8Array;).
function notCode(text: string, start: number, end: number): boolean {
  if (!IDENT_PATH.test(text.slice(start, end))) return true;
  const rest = text.slice(end).replace(/^[ \t]+/, '');
  if (rest.startsWith('(')) return false;
  if (start > 0 && (text[start - 1] === '"' || text[start - 1] === "'") || !text.slice(0, start).replace(/[ \t]+$/, '').endsWith(':')) return true;
  return rest === '' || !';,)}]|?&<>'.includes(rest[0]);
}

// Each name's marker in lower case, upper case and capitalised: password, PASSWORD, Password.
const SECRET_NAMES: [string, string][] = [['password', 'pass'], ['passwd', 'pass'], ['secret', 'secret'], ['token', 'token'],
  ['api[_-]?key', 'key'], ['access[_-]?key', 'key'], ['private[_-]?key', 'key'], ['credential', 'credential']];
const namesPattern = SECRET_NAMES.map(([pattern]) => pattern).join('|');
const nameMarkers = [...new Set(SECRET_NAMES.flatMap(([, marker]) => [marker, marker.toUpperCase(), marker[0].toUpperCase() + marker.slice(1)]))];
const CJK_PASSWORD_NAMES = ['密码', '密碼', '口令', 'PIN码', 'PIN碼', 'PIN 码', '安全码', '安全碼', 'パスワード', '暗証番号', '비밀번호', '암호', '비번'];
const CJK_KEY_NAMES = ['密钥', '密鑰', '秘钥', '秘鑰', '私钥', '私鑰', '金钥', '金鑰', '令牌', '权杖', '權杖', '授权码', '授權碼',
  '秘密鍵', 'トークン', 'シークレット', 'APIキー', 'アクセスキー', '토큰', '비밀키', 'API 키', 'API키'];
// A value after one of names: after ：, :, =, 为, 為, 是, は or 는, quoted or not, or after nothing but a space.
const cjkNamed = (names: string[]) => new RegExp(String.raw`(?:${names.join('|')})[ \t]*(?:[:：=][ \t]*|[为為是][ \t]*[:：]?[ \t]*|は[ \t]*|는[ \t]*)?(?:\\?["'“「])?(${SECRET_CH}{3,63}[A-Za-z0-9_\-/+=~!@#%^&*])`, 'gid');

const RULES: Rule[] = [
  { kind: 'PRIVATE_KEY', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/gd, markers: ['PRIVATE KEY'] },
  { kind: 'API_KEY', re: new RegExp(bounded('sk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}'), 'gd'), markers: ['sk-'] },
  // A gateway's or a relay's own: oc_sk_…, or_sk_…
  { kind: 'API_KEY', re: new RegExp(bounded('[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}'), 'gd'), markers: ['_sk_'], ok: secretValue },
  { kind: 'API_KEY', re: new RegExp(bounded('gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,}'), 'gd'), markers: ['gh', 'github_pat_', 'glpat-'] },
  { kind: 'API_KEY', re: new RegExp(bounded('AIza[0-9A-Za-z_-]{35}'), 'gd'), markers: ['AIza'] },
  { kind: 'API_KEY', re: new RegExp(bounded('xox[abposr]-[0-9A-Za-z-]{10,}'), 'gd'), markers: ['xox'] },
  { kind: 'API_KEY', re: new RegExp(bounded('(?:sk|rk)_live_[0-9A-Za-z]{20,}'), 'gd'), markers: ['_live_'] },
  { kind: 'API_KEY', re: new RegExp(bounded('(?:AKIA|ASIA)[0-9A-Z]{16}', 'A-Za-z0-9'), 'gd'), markers: ['AKIA', 'ASIA'] },
  { kind: 'API_KEY', re: new RegExp(bounded(String.raw`hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}`), 'gd'),
    markers: ['hf_', 'gsk_', 'xai-', 'npm_', 'pypi-', 'dop_v1_', 'SG.'] },
  { kind: 'TOKEN', re: new RegExp(bounded(String.raw`eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`), 'gd'), markers: ['eyJ'] },
  // The password of user:password@host, or of :password@host as a Redis URL has it.
  { kind: 'PASSWORD', re: /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/[^\s:@/?#"'<>]{0,256}:([^\s@/?#"'<>]{3,})@/gd, markers: ['://'], ok: notAVariable },
  // password = …, API_KEY: "…", as .env files and configs have them. The name's
// length is bounded, unlike magpie's (Go's linear regexp), so a long run of
// letters cannot make the backtracking quadratic.
  { kind: 'SECRET', re: new RegExp(`(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,64}(?:${namesPattern})[A-Za-z0-9_.-]{0,64}${QUOTE}[ \\t]*[:=][ \\t]*${QUOTE}(${SECRET_CH}{8,})`, 'gid'),
    markers: nameMarkers, ok: secretValue, at: notCode },
  // A field called key and nothing more: "key": "oc_sk_…"; only a long value of letters and digits.
  { kind: 'SECRET', re: new RegExp(`(?:^|[^A-Za-z0-9_.-])${QUOTE}key${QUOTE}[ \\t]*[:=][ \\t]*${QUOTE}(${SECRET_CH}{16,})`, 'gid'),
    markers: ['key', 'KEY', 'Key'], ok: secretValue, at: notCode },
  { kind: 'PASSWORD', re: cjkNamed(CJK_PASSWORD_NAMES), fold: CJK_PASSWORD_NAMES.map(name => name.toLowerCase()), ok: notAVariable },
  { kind: 'SECRET', re: cjkNamed(CJK_KEY_NAMES), fold: CJK_KEY_NAMES.map(name => name.toLowerCase()), at: keyAt },
  // An English name before 为, 為, 是 or ：, as a Chinese message has it: apikey 为 …, token 是 ….
  { kind: 'SECRET', re: new RegExp(String.raw`(?:${namesPattern}|pwd|api[ ]key|access[ ]key|secret[ ]key|key|\bpin(?:[ ]?code)?)${QUOTE}[ \t]*(?:[为為是][ \t]*[:：]?|：)[ \t]*(?:\\?["'“「])?(${SECRET_CH}{3,}[A-Za-z0-9_\-/+=~!@#%^&*])`, 'gid'),
    fold: ['为', '為', '是', '：'], at: keyAt },
];

// Masking only: ordinary query values must never become guard findings.
export function querySecretSpans(text: string): Span[] {
  const found: Span[] = [];
  for (const url of text.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const at = url[0].indexOf('?');
    if (at < 0) continue;
    for (const param of url[0].slice(at + 1).matchAll(/(^|[&;])([^=&;]*)=([^&;]*)/gd)) {
      if (!secretParamName(param[2]) || !param[3] || /^\[密钥已遮住#\d+\]$/.test(param[3]) || param[3] === '***') continue;
      const [start, end] = param.indices![3];
      found.push({ start: url.index + at + 1 + start, end: url.index + at + 1 + end, kind: 'SECRET' });
    }
  }
  return found;
}

// The secrets in text, by shape: where the rules overlap, the first to start
// and of those the longest wins. Query names alone are not evidence of secrets.
export function secretSpans(text: string): Span[] {
  if (text.length < 8) return [];
  let lower: string | undefined;
  const found: Span[] = [];
  for (const rule of RULES) {
    if (rule.markers && !rule.markers.some(marker => text.includes(marker))) continue;
    if (rule.fold && !rule.fold.some(marker => (lower ??= text.toLowerCase()).includes(marker))) continue;
    for (const match of text.matchAll(rule.re)) {
      const [start, end] = match.indices![1] ?? match.indices![0];
      if (end <= start) continue;
      const value = text.slice(start, end);
      if (rule.ok && !rule.ok(value)) continue;
      if (rule.at && !rule.at(text, start, end)) continue;
      found.push({ start, end, kind: rule.kind });
    }
  }
  return firstLongest(found);
}

// The first to start, and of those the longest, wins where spans overlap.
export function firstLongest<T extends Span>(found: T[]): T[] {
  const sorted = found.slice().sort((a, b) => a.start - b.start || b.end - a.end), out: T[] = [];
  let next = 0;
  for (const span of sorted) if (span.start >= next) { out.push(span); next = span.end; }
  return out;
}

// text with each span swapped for ***.
export function maskSpans(text: string, spans: Span[]): string {
  let out = '', last = 0;
  for (const span of spans) { out += text.slice(last, span.start) + '***'; last = span.end; }
  return out + text.slice(last);
}
