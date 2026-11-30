import { fakeAiwConfig } from './fixtures/aiw-config.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig, type SeatTable, type SeatRoles } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { AgentHookServer, DISPATCH_CHANGED, SCAN_FAILED } from '../src/agent/hook-server.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { redact, rememberSecret, streamingRedactor } from '../src/security/redact.ts';
import { flowShapeDenied, readFlow, scanDispatch } from '../src/agent/dispatch-scan.ts';
import { hint, scanText } from '../src/security/scan.ts';

// Fake secrets of real shapes; none may come out of heya.
const GH = 'ghp_FAKEfake0123456789abcdefghijklmnop';
const AWS = 'AKIAFAKEFAKE12345678';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlLXVzZXIifQ.fakeSignature0123456789';
const PEM = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAAfakefake\nAAAAfakefakefake\n-----END OPENSSH PRIVATE KEY-----';
const KNOWN = 'fake-remembered-token-7f3a91';
const EMAIL = 'li.wei@acme-corp.cn', PHONE = '13800138000';
const ID_CARD = '11010519491231002X', CARD = '4111 1111 1111 1111';
const WORD = 'Nightjar';
const ALL = [GH, AWS, JWT, 'b3BlbnNzaC1rZXktdjEAAAAAfakefake', KNOWN, 'hunter2pass9', 'p4ssw0rd', '786kih', '12231241', EMAIL, PHONE, ID_CARD, CARD];

test('redact masks secrets by shape and leaves look-alikes', () => {
  const masked = [
    `token ${GH} end`, AWS, JWT, PEM, 'DB_PASSWORD=hunter2pass9', 'postgres://app:hunter2pass9@db.acme-corp.cn:5432/x',
    'redis://:p4ssw0rd@127.0.0.1:6379', '"api_key": "abc123def456"', '密码：786kih', '密钥为12231241', 'apikey 为 oc_sk_abc1234',
    'glpat-fakeFAKEfake0123456789', 'xoxb-1234567890-fakefake', 'AIzaFAKEfake0123456789abcdefghijklmnopq',
  ];
  for (const text of masked) assert.match(redact(text), /\*\*\*/, text);
  assert.equal(redact('postgres://app:hunter2pass9@db.acme-corp.cn:5432/x'), 'postgres://app:***@db.acme-corp.cn:5432/x');
  assert.equal(redact('DB_PASSWORD=hunter2pass9'), 'DB_PASSWORD=***');
  assert.equal(redact('密钥为12231241'), '密钥为***');
  const kept = ['密钥为 2048 位', '令牌 300000 毫秒', 'token 是 expired', 'const privateKey = toBase64Url(raw)', 'secretKey: Uint8Array;',
    'password = ${PASS}', 'password: ********', 'Input{Key: "CONTEXT7_API_KEY"}', 'sub2APIKeyUsage = "/v1/usage"', 'sort_key: value', '"key": "value"', 'git push origin main', 'version 1.2.3',
    `mail ${EMAIL} or call ${PHONE}`, `${ID_CARD} ${CARD}`, 'ghp_short', 'see https://github.com/yetone/magpie'];
  for (const text of kept) assert.equal(redact(text), text, text);
  rememberSecret(KNOWN);
  const all = redact([`token ${GH}`, AWS, JWT, PEM, `known ${KNOWN}`].join('\n'));
  for (const value of ALL.slice(0, 5)) assert.ok(!all.includes(value), value);
});

test('streaming redaction masks secrets by shape across one-character chunks', () => {
  rememberSecret(KNOWN);
  const raw = `line ${GH}\nDB_PASSWORD=hunter2pass9\n${PEM}\nafter ${KNOWN} and 密码：786kih\n${'x'.repeat(20_000)} ${AWS}\ntail -----BEGIN PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAAfakefake`;
  let out = '';
  const stream = streamingRedactor(text => { out += text; });
  for (const char of raw) stream.write(char);
  stream.end();
  for (const value of [GH, 'hunter2pass9', 'b3BlbnNzaC1rZXktdjEAAAAAfakefake', KNOWN, '786kih', AWS]) assert.ok(!out.includes(value), value);
  assert.match(out, /^line \*\*\*\nDB_PASSWORD=\*\*\*\n\*\*\*\nafter \*\*\* and 密码：\*\*\*\n/);
  assert.ok(out.endsWith('tail ***'));
  // Chunks of any size give the same text.
  let whole = '';
  const once = streamingRedactor(text => { whole += text; });
  once.write(raw); once.end();
  assert.equal(whole, out);
  // A block too long to hold is masked from its BEGIN to its END, unseen.
  let long = '';
  const big = streamingRedactor(text => { long += text; });
  big.write(`a\n-----BEGIN PRIVATE KEY-----\n${'Zm9v\n'.repeat(20_000)}-----END PRIVATE KEY-----\nb\n`); big.end();
  assert.equal(long, 'a\n***\nb\n');
});

test('scanText finds personal data and the owner words, by hint only', () => {
  const findings = scanText(`Deploy nightjar for ${EMAIL}, call ${PHONE} or +86 13912345678; ID ${ID_CARD}, card ${CARD}; again ${EMAIL}`, { words: [WORD] });
  assert.deepEqual(findings.map(f => [f.kind, f.category, f.head, f.length, f.count]), [
    ['TERM', 'word', 'n', 8, 1], ['EMAIL', 'personal', 'l', 19, 2], ['PHONE', 'personal', '1', 11, 1], ['PHONE', 'personal', '+', 15, 1],
    ['ID_CARD', 'personal', '1', 18, 1], ['BANK_CARD', 'personal', '4', 19, 1]]);
  assert.ok(!JSON.stringify(findings).includes(EMAIL));
  assert.deepEqual(hint('API_KEY', GH), { head: 'ghp_', length: GH.length });
  assert.deepEqual(hint('EMAIL', EMAIL), { head: 'l', length: 19 });
  // Look-alikes: files named like addresses, documentation's addresses, numbers that are no phone.
  for (const text of ['icon@2x.png intro@1.5x.mov', 'dev@example.com noreply@github.com', 'height 5.13800138000', '{"timestamp": 13800138000}',
    'postgres://app:hunter2pass9@db.acme-corp.cn/x', 'git remote add origin git@github.com:owner/repo.git', '110105194912310021', '4111 1111 1111 1112', 'order 1380013800012'])
    assert.deepEqual(scanText(text).filter(f => f.category === 'personal'), [], text);
  // A secret wins over what overlaps it, and allowed values pass.
  assert.deepEqual(scanText(`token=${GH}`, { words: ['ghp_FAKE'] }).map(f => f.kind), ['API_KEY']);
  assert.deepEqual(scanText(`write to ${EMAIL} about Nightjar`, { words: [WORD], allow: [EMAIL.toUpperCase(), 'nightjar'] }), []);
});

const seats: SeatTable = {
  codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid', canMain: true, canLead: true },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
  free: { adapter: 'claude', label: 'Free', private: false, cost: 'free', canMain: false, canLead: true },
};
// Admission compares each call's mode with the role that grants the seat (write=rw, review=ro, draft=text).
// These cases are about the scan of what a free seat is sent, so qoder is also granted writing and a call without --ro is within its grant.
const roles: SeatRoles = { write: ['codex', 'qoder'], review: ['qoder'], draft: [] };

const f_logs = (logs: string[]) => logs.filter(line => line.includes('"dispatch-scan"'));
function fixture(t: TestContext, privacy = { words: [WORD], allow: [] as string[] }, table: SeatTable = seats) {
  const home = mkdtempSync(join(tmpdir(), 'heya-dispatch-scan-'));
  const store = new Store(join(home, 'heya.db')), token = generateAgentToken(), logs: string[] = [];
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'main-id' });
  const guard = buildGuard({}, [], 60_000, { seats: true, review: true });
  let reviews = 0;
  const server = new AgentHookServer({ ...fakeAiwConfig(home, table), store, seats: table, seatRoles: roles, privacy, ownerUserId: 'owner', guard, now: () => Date.now(), pollMs: 1,
    log: line => { logs.push(line); }, destination: () => 'owner', tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {} },
    review: { timeoutMs: 1000, model: async () => { reviews++; return '{"risk":"low","decision":"allow"}'; } } });
  let serial = 0;
  const bash = (command: string, extra: Record<string, unknown> = {}, signal = new AbortController().signal) => server.handle({ v: 1, op: 'pretool', token,
    payload: { session_id: 'main-id', tool_name: 'Bash', tool_use_id: `call-${++serial}`, tool_input: { command }, ...extra } }, signal);
  const file = (name: string, text: string) => { const path = join(home, name); writeFileSync(path, text); return path; };
  const approvals = () => Number(store.db.prepare('SELECT count(*) AS n FROM approvals').get()!.n);
  const pending = async () => {
    for (let i = 0; i < 500; i++) {
      const row = store.db.prepare("SELECT * FROM approvals WHERE status='pending' ORDER BY createdAt DESC LIMIT 1").get() as { id: string } | undefined;
      if (row) return row;
      await delay(2);
    }
    throw new Error('no approval');
  };
  t.after(() => {
    try {
      const text = logs.join('\n') + JSON.stringify(store.list());
      for (const value of [...ALL, WORD, 'nightjar']) assert.ok(!text.includes(value), `leaked ${value}`);
      for (const line of logs.filter(line => line.includes('dispatch-scan')))
        assert.deepEqual(Object.keys(JSON.parse(line)), ['event', 'logical', 'seats', 'files', 'result', 'kinds']);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  // The hook's answer carries no result; the scan's log line does.
  const scanned = () => JSON.parse(f_logs(logs).at(-1)!).result as string;
  return { home, store, token, logs, bash, file, approvals, pending, scanned, reviews: () => reviews,
    task: (payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token, payload }, new AbortController().signal) };
}

test('dispatch scan: a clean prompt passes, a secret refuses with its kind and hint, private seats are not read', async t => {
  const f = fixture(t);
  const clean = f.file('clean.md', '整理一下这个仓库的 README，交回改动清单。');
  assert.deepEqual(await f.bash(`aiw qoder ${f.home} 600 ${clean} --ro 2>&1 | tail -20`), { decision: 'allow' });
  assert.deepEqual(await f.bash('aiw qoder . 600 clean.md', { cwd: f.home }), { decision: 'allow' }, 'relative to the hook input cwd');
  const secret = f.file('secret.md', `部署时用 GITHUB_TOKEN=${GH}，数据库 postgres://app:hunter2pass9@db/x`);
  const denied = await f.bash(`aiw qoder ${f.home} 600 ${secret}`);
  assert.equal(denied.decision, 'deny');
  assert.match(String(denied.reason), /^派给免费座位 qoder 的说明里有密钥，这一单没有派出：API_KEY（ghp_…，38 字符）、PASSWORD（h…，12 字符）。删掉这些值再派/);
  assert.equal(f.scanned(), 'dispatch-secret');
  // Attachments are sent too.
  f.file('notes.md', `key: ${AWS}`);
  const viaAttach = await f.bash(`aiw qoder ${f.home} 600 ${clean} --attach notes.md --effort low`);
  assert.equal(viaAttach.decision, 'deny'); assert.match(String(viaAttach.reason), /API_KEY（AKIA…，20 字符）/);
  // A private seat takes its prompt unread.
  assert.deepEqual(await f.bash(`aiw codex ${f.home} 600 ${secret}`), { decision: 'allow' });
  assert.equal(f.approvals(), 0);
  const lines = f.logs.filter(line => line.includes('dispatch-scan')).map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => [line.result, line.files, line.kinds]), [['pass', 1, {}], ['pass', 1, {}],
    ['dispatch-secret', 1, { API_KEY: 1, PASSWORD: 1 }], ['dispatch-secret', 2, { API_KEY: 1 }]]);
});

test('dispatch scan: capabilities after a dispatch retains content checks; before it fails shape', async t => {
  const f = fixture(t);
  const clean = f.file('clean.md', '整理 README'), secret = f.file('secret.md', `GITHUB_TOKEN=${GH}`);
  const local = (path: string) => `aiw qoder ${f.home} 600 ${path} --ro`;
  assert.deepEqual(await f.bash(`${local(clean)}; aiw capabilities`), { decision: 'allow' });
  assert.equal((await f.bash(`${local(secret)}; aiw capabilities`)).decision, 'deny');
  assert.equal(f.scanned(), 'dispatch-secret');
  assert.equal((await f.bash(`aiw capabilities; ${local(clean)}`)).decision, 'deny');
  assert.equal(f.scanned(), 'dispatch-shape');
  const flow = f.file('flow.json', JSON.stringify({ steps: [{ id: 'one', kind: 'fanout', seats: ['qoder'], prompt: '整理 README' }] }));
  const flowCommand = `aiw flow run ${flow}`;
  const remote = `heya computer dispatch peer qoder repo ${clean}`;
  for (const command of [flowCommand, remote]) {
    const after = `${command}; aiw capabilities`, before = `aiw capabilities; ${command}`;
    assert.equal(scanDispatch(after, f.home, () => false, {}, readFlow(after, f.home)).action, 'pass', after);
    assert.equal(scanDispatch(before, f.home, () => false, {}, readFlow(before, f.home)).action, 'deny', before);
  }
});

test('dispatch scan: what cannot be read as a file is refused', async t => {
  const f = fixture(t);
  const clean = f.file('clean.md', '整理 README');
  mkdirSync(join(f.home, 'dir'));
  writeFileSync(join(f.home, 'big.md'), 'x'.repeat(1024 * 1024 + 1));
  writeFileSync(join(f.home, 'latin1.md'), Buffer.from([0xff, 0xfe, 0x41]));
  const outside = mkdtempSync(join(tmpdir(), 'heya-dispatch-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'x.md'), 'x');
  symlinkSync(join(outside, 'x.md'), join(f.home, 'link.md'));
  const shape = [`aiw qoder ${f.home} 600 /dev/stdin <<'EOF'\n说明\nEOF`, `aiw qoder ${f.home} 600 -`, `aiw qoder ${f.home} 600 "$PROMPT"`,
    `aiw qoder ${f.home} 600 <(cat ${clean})`, `cd ${f.home} && aiw qoder . 600 ${clean}`, `cat > ${clean} <<'EOF'\nx\nEOF\naiw qoder ${f.home} 600 ${clean}`,
    `aiw qoder ${f.home} 600 ${clean}; aiw qoder ${f.home} 600 ${clean}`, `sh -c "aiw qoder ${f.home} 600 ${clean}"`, `aiw qoder ${f.home} 600`,
    'aiw qoder . 600 clean.md', `aiw qoder ~/x 600 ${clean} --attach a.md`];
  for (const command of shape) {
    const answer = await f.bash(command);
    assert.equal(answer.decision, 'deny', command); assert.equal(f.scanned(), 'dispatch-shape', command);
    assert.match(String(answer.reason), /^派给免费座位 qoder 的单要单独写成一条命令/);
  }
  const missingArg = await f.bash(`aiw qoder ${f.home} 600 ${clean} --attach`);
  assert.equal(missingArg.decision, 'deny'); assert.equal(missingArg.result, 'dispatch-admission');
  assert.match(String(missingArg.reason), /--attach 缺少参数/);
  const unreadable = [join(f.home, 'missing.md'), join(f.home, 'dir'), join(f.home, 'big.md'), join(f.home, 'latin1.md')]
    .map(path => `aiw qoder ${f.home} 600 ${path}`).concat([`aiw qoder ${f.home} 600 ${clean} --attach link.md`, `aiw qoder ${f.home} 600 ${clean} --attach ../x.md`]);
  for (const command of unreadable) {
    const answer = await f.bash(command);
    assert.equal(answer.decision, 'deny', command); assert.equal(f.scanned(), 'dispatch-unreadable', command);
    assert.match(String(answer.reason), /^heya 读不了派给 qoder 的说明文件或附件/);
  }
  // A prompt file through a link is read as aiw reads it.
  symlinkSync(clean, join(f.home, 'prompt-link.md'));
  assert.deepEqual(await f.bash(`aiw qoder ${f.home} 600 ${join(f.home, 'prompt-link.md')}`), { decision: 'allow' });
  assert.equal(f.approvals(), 0);
});

test('dispatch scan: a free-seat dispatch must be the first command as written, not wrapped or substituted', async t => {
  const f = fixture(t);
  // The hook cwd holds a clean prompt; another directory holds one with a secret under the same name.
  const clean = f.file('f.md', '整理 README');
  const other = mkdtempSync(join(tmpdir(), 'heya-dispatch-other-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  writeFileSync(join(other, 'f.md'), `GITHUB_TOKEN=${GH}`);
  const wrapped = ['nice aiw qoder . 30 f.md', 'nice -n 5 aiw qoder . 30 f.md', 'nohup aiw qoder . 30 f.md', 'time aiw qoder . 30 f.md', 'command aiw qoder . 30 f.md',
    `PWD=${other} aiw qoder . 30 f.md`, 'echo "$(aiw qoder . 30 f.md)"', 'echo `aiw qoder . 30 f.md`', 'x=$(aiw qoder . 30 f.md)',
    'aiw qoder . 30 f.md | tail -n $(echo 5)', 'aiw qoder . 30 f.md | tail -n `echo 5`', `aiw qoder . 30 f.md <(cat ${clean})`,
    // codex-sol review: an expanded program path, a backslash bash keeps in double quotes, a process substitution first or later.
    'aiw qoder . 30 "\\f.md"', 'cat <(aiw qoder . 30 f.md)', 'aiw qoder . 30 f.md | cat <(printf x)', 'aiw qoder . 30 f.md > >(cat)'];
  for (const command of wrapped) {
    const answer = await f.bash(command, { cwd: f.home });
    assert.equal(answer.decision, 'deny', command); assert.equal(f.scanned(), 'dispatch-shape', command);
    assert.match(String(answer.reason), /^派给免费座位 qoder 的单要单独写成一条命令.*env、nice 等包装.*\$\(…\)、<\(…\)、反引号和反斜杠/, command);
  }
  for (const command of [`env -C ${other} aiw qoder . 30 f.md`, `env --chdir=${other} aiw qoder . 30 f.md`,
    `env --chdir ${other} aiw qoder . 30 f.md`, '${OTHER}/aiw qoder . 30 f.md', '"$HOME"/aiw qoder . 30 f.md',
    `env -C ${other} aiw codex . 30 f.md`]) {
    const answer = await f.bash(command, { cwd: f.home });
    assert.equal(answer.decision, 'deny', command);
    assert.equal(answer.result, 'dispatch-admission', command);
  }
  // As written, the normal way passes; an absolute aiw path is the same command.
  for (const command of [`aiw qoder ${f.home} 30 ${clean} | tail -20`, 'aiw qoder . 30 f.md 2>&1 | tail', `${f.home}/aiw qoder ${f.home} 30 ${clean}`])
    assert.deepEqual(await f.bash(command, { cwd: f.home }), { decision: 'allow' }, command);
  // A private seat is not read, wrapped or not.
  assert.deepEqual(await f.bash('nice aiw codex . 30 f.md', { cwd: f.home }), { decision: 'allow' });
  assert.equal(f.approvals(), 0);
});

test('dispatch scan: fixed local-only prefix for read-only calls retains every content gate', async t => {
  const f = fixture(t);
  const prompt = f.file('local.md', '整理 README');
  const base = `aiw qoder ${f.home} 600 ${prompt}`;
  for (const flag of ['--ro', '--text']) {
    assert.deepEqual(await f.bash(`AIW_NO_FORWARD=1 ${base} ${flag}`), { decision: 'allow' });
    assert.deepEqual(await f.bash(`AIW_NO_FORWARD=1 ${f.home}/${base} ${flag} | tail -20`), { decision: 'allow' });
  }
  const refused = [
    `AIW_NO_FORWARD=1 ${base}`, `AIW_NO_FORWARD=0 ${base} --ro`, `AIW_NO_FORWARD=01 ${base} --ro`,
    `"AIW_NO_FORWARD=1" ${base} --ro`, `AIW_NO_FORWARD='1' ${base} --ro`,
    `env AIW_NO_FORWARD=1 ${base} --ro`, `AIW_NO_FORWARD=1 env ${base} --ro`,
    `AIW_NO_FORWARD=1 PWD=/tmp ${base} --ro`, `PWD=/tmp AIW_NO_FORWARD=1 ${base} --ro`,
    `AIW_CONFIG=/tmp/other ${base} --ro`, `AIW_NO_FORWARD=1 nice ${base} --ro`,
    `AIW_NO_FORWARD=1 ${base} --attach --ro`, `AIW_NO_FORWARD=1 ${base} --effort --ro`,
    `AIW_NO_FORWARD=1 ${base} --ro; aiw qoder ${f.home} 600 ${prompt} --ro`,
  ];
  for (const command of refused) {
    assert.equal((await f.bash(command)).decision, 'deny', command);
    assert.equal(f.scanned(), 'dispatch-shape', command);
  }
  const flow = await f.bash(`AIW_NO_FORWARD=1 aiw flow run ${prompt} --ro`);
  assert.equal(flow.decision, 'deny');
  assert.equal(flow.reason, flowShapeDenied);
  writeFileSync(prompt, `GITHUB_TOKEN=${GH}`);
  assert.equal((await f.bash(`AIW_NO_FORWARD=1 ${base} --ro`)).decision, 'deny');
  assert.equal(f.scanned(), 'dispatch-secret');
  writeFileSync(prompt, '整理 README');
  f.file('attachment.md', `GITHUB_TOKEN=${GH}`);
  assert.equal((await f.bash(`AIW_NO_FORWARD=1 ${base} --text --attach attachment.md`)).decision, 'deny');
  assert.equal(f.scanned(), 'dispatch-secret');
  assert.equal((await f.bash(`AIW_NO_FORWARD=1 aiw unlisted ${f.home} 600 ${prompt} --ro`)).decision, 'deny');
  assert.equal(f.approvals(), 0);
  const repo = join(f.home, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs/spec.md'), '# spec');
  const missingSpec = await f.bash(`AIW_NO_FORWARD=1 aiw qoder ${repo} 600 ${prompt} --ro`);
  assert.equal(missingSpec.decision, 'deny');
  assert.match(String(missingSpec.reason), /规格文件/);
  writeFileSync(prompt, `联系 ${EMAIL}`);
  const command = `AIW_NO_FORWARD=1 ${base} --ro`;
  const rejected = f.bash(command), first = await f.pending();
  assert.ok(f.store.decideApproval(first.id, 'reject', 'owner', 'owner'));
  assert.equal((await rejected).decision, 'deny');
  const approved = f.bash(command), second = await f.pending();
  assert.ok(f.store.decideApproval(second.id, 'approve', 'owner', 'owner'));
  assert.deepEqual(await approved, { decision: 'allow', via: 'discord' });
  const changed = f.bash(command), third = await f.pending();
  writeFileSync(prompt, `联系 ${EMAIL}，另附 ${ID_CARD}`);
  assert.ok(f.store.decideApproval(third.id, 'approve', 'owner', 'owner'));
  assert.deepEqual(await changed, { decision: 'deny', reason: DISPATCH_CHANGED, result: 'dispatch-changed', executed: false });
});

test('dispatch spec: a dispatch into a repository with docs/spec.md must name it in its prompt, for any seat', async t => {
  const f = fixture(t);
  const repo = join(f.home, 'repo');
  for (const dir of ['.git', 'docs', 'src']) mkdirSync(join(repo, dir), { recursive: true });
  const spec = join(repo, 'docs', 'spec.md');
  writeFileSync(spec, '# spec\n');
  const bare = f.file('bare.md', '修一个错，跑 npm test。');
  for (const seat of ['codex', 'qoder']) {
    const answer = await f.bash(`aiw ${seat} ${repo} 600 ${bare}`);
    assert.equal(answer.decision, 'deny', seat);
    assert.equal(answer.reason, `派单的工作目录所在仓库有规格文件 \`${spec}\`，说明里写上这个路径（让座位动手前先读，改了架构或约定同步更新）再派；这条没有执行。`);
  }
  assert.equal((await f.bash(`aiw codex ${join(repo, 'src')} 600 ${bare}`)).decision, 'deny', 'found from a subdirectory');
  assert.deepEqual(await f.bash(`aiw codex ${repo} 600 ${f.file('real.md', `先读 ${realpathSync(spec)}`)}`), { decision: 'allow' }, 'the real path counts too');
  const named = f.file('named.md', `先读 ${spec}，再修一个错。`), near = f.file('near.md', '先读 docs/spec.md。');
  assert.deepEqual(await f.bash(`aiw codex ${repo} 600 ${named}`), { decision: 'allow' });
  assert.deepEqual(await f.bash(`aiw qoder ${join(repo, 'src')} 600 ${named} --ro | tail -20`), { decision: 'allow' });
  assert.deepEqual(await f.bash('aiw codex repo 600 near.md', { cwd: f.home }), { decision: 'allow' }, 'the path from the working directory counts');
  assert.equal((await f.bash(`aiw codex ${join(repo, 'src')} 600 ${near}`)).decision, 'deny', 'only a path that resolves from the working directory');
  // Only a hint: what cannot be read here, or has no spec, goes as before.
  assert.deepEqual(await f.bash(`aiw codex ${repo} 600 /dev/stdin <<'EOF'\n说明\nEOF`), { decision: 'allow' });
  assert.deepEqual(await f.bash(`cat > ${bare} <<'EOF'\nx\nEOF\naiw codex ${repo} 600 ${bare}`), { decision: 'allow' }, 'not the first command');
  assert.deepEqual(await f.bash(`aiw codex ${f.home} 600 ${bare}`), { decision: 'allow' });
  // Checked before any approval card.
  const personal = f.file('personal.md', `联系 ${EMAIL}`);
  assert.equal((await f.bash(`aiw qoder ${repo} 600 ${personal}`)).decision, 'deny');
  assert.equal(f.approvals(), 0);
});

test('dispatch scan: personal data and the owner words go to approval, bound to the files approved', async t => {
  const f = fixture(t);
  const prompt = f.file('personal.md', `给 ${EMAIL} 写一封关于 nightjar 的回信草稿，电话 ${PHONE}。`);
  const command = `aiw qoder ${f.home} 600 ${prompt}`;
  const approved = f.bash(command);
  const row = await f.pending();
  const card = f.store.list().find(item => item.approvalId === row.id)!.content;
  assert.match(card, /^heya 请求执行（派给免费座位 qoder 的说明含个人信息：EMAIL（l…，19 字符）、TERM（n…，8 字符）、PHONE（1…，11 字符））：\n为什么要批：派单说明里有你的个人信息，派出去后免费座位背后的外部模型会看到这些内容\n```bash\naiw qoder /);
  assert.ok(f.store.decideApproval(row.id, 'approve', 'owner', 'owner'));
  assert.deepEqual(await approved, { decision: 'allow', via: 'discord' });
  // A browser click in the same call would go to model review; personal data goes to the owner instead.
  const clicked = f.bash(`${command} && chrome-use click @e1`);
  const click = await f.pending();
  assert.match(f.store.list().find(item => item.approvalId === click.id)!.content, /^heya 请求执行（派给免费座位 qoder 的说明含个人信息/);
  assert.ok(f.store.decideApproval(click.id, 'approve', 'owner', 'owner'));
  assert.deepEqual(await clicked, { decision: 'allow', via: 'discord' });
  assert.equal(f.reviews(), 0, 'no model review stands in for the owner');
  assert.deepEqual(await f.bash(`chrome-use click @e1`), { decision: 'allow', reviewed: true });
  assert.equal(f.reviews(), 1);
  // Changed after the approval: refused.
  const changed = f.bash(command);
  const second = await f.pending();
  writeFileSync(prompt, `给 ${EMAIL} 写信，另附 ${ID_CARD}`);
  assert.ok(f.store.decideApproval(second.id, 'approve', 'owner', 'owner'));
  assert.deepEqual(await changed, { decision: 'deny', reason: DISPATCH_CHANGED, result: 'dispatch-changed', executed: false });
  // Rejected: the owner's fixed reason.
  const rejected = f.bash(command);
  const third = await f.pending();
  assert.ok(f.store.decideApproval(third.id, 'reject', 'owner', 'owner'));
  assert.equal((await rejected).decision, 'deny');
  const results = f.logs.filter(line => line.includes('dispatch-scan')).map(line => JSON.parse(line).result);
  // Each approved dispatch is read once more before it goes.
  assert.deepEqual(results, Array(7).fill('approve'));
});

test('dispatch scan: the allow list lets values through; a failing check refuses', async t => {
  const f = fixture(t, { words: [WORD], allow: [EMAIL, 'NIGHTJAR'] });
  const prompt = f.file('allowed.md', `给 ${EMAIL} 回信，项目 Nightjar。`);
  assert.deepEqual(await f.bash(`aiw qoder ${f.home} 600 ${prompt}`), { decision: 'allow' });
  const g = fixture(t, { words: [], allow: [] }, new Proxy({ ...seats }, { get(target, key) {
    if (key === 'qoder') { const seat = Reflect.get(target, key) as object; return new Proxy(seat, { get(seat, field) { if (field === 'private') throw new Error('boom'); return Reflect.get(seat, field); } }); }
    return Reflect.get(target, key);
  } }));
  const clean = g.file('clean.md', '整理 README');
  assert.deepEqual(await g.bash(`aiw qoder ${g.home} 600 ${clean}`), { decision: 'deny', reason: SCAN_FAILED, result: 'dispatch-error', executed: false });
  assert.equal(g.scanned(), 'dispatch-error');
});

test('tasks led by a seat that may not take private content refuse secrets and personal data', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.task({ action: 'start', title: 'T', prompt: `用 ${GH} 推送`, seat: 'free' }), { ok: false, error: 'prompt-secret', found: 'API_KEY（ghp_…，38 字符）' });
  assert.deepEqual(await f.task({ action: 'start', title: 'T', prompt: `回复 ${EMAIL}`, seat: 'free' }), { ok: false, error: 'prompt-personal', found: 'EMAIL（l…，19 字符）' });
  assert.deepEqual(await f.task({ action: 'start', title: 'T', prompt: '整理 README', seat: 'free' }), { ok: true, id: 1 });
  assert.deepEqual(await f.task({ action: 'send', id: 1, text: `顺便看看 Nightjar` }), { ok: false, error: 'prompt-personal', found: 'TERM（N…，8 字符）' });
  assert.deepEqual(await f.task({ action: 'send', id: 1, text: '再看看测试' }), { ok: true, id: 1 });
  // A private seat leads unread.
  assert.deepEqual(await f.task({ action: 'start', title: 'T', prompt: `回复 ${EMAIL}`, seat: 'codex' }), { ok: true, id: 2 });
});

test('config: privacy words and allow list default to none, and errors never show them', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-privacy-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = { model: { provider: 'faux', responses: [] }, discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out') } };
  const write = (extra: Record<string, unknown>) => writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, ...extra }));
  write({});
  assert.equal(readConfig(home).privacy, undefined);
  write({ privacy: { words: [WORD] } });
  assert.deepEqual(readConfig(home).privacy, { words: [WORD], allow: [] });
  for (const privacy of [{ words: [`${WORD}\n`] }, { words: [' '] }, { allow: [WORD.repeat(30)] }, { words: WORD }, { other: [] }]) {
    write({ privacy });
    assert.throws(() => readConfig(home), (error: Error) => /^Invalid config: privacy/.test(error.message) && !error.message.includes(WORD));
  }
});
