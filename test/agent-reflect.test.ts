import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { tagCard } from '../src/store/profile.ts';
import { CORRECTION, ownerWords, reflectEvidence } from '../src/agent/reflect.ts';
import { lessonFor, waivers } from '../src/agent/lessons.ts';
import { rememberSecret } from '../src/security/redact.ts';

const NOW = Date.parse('2026-11-07T12:00:00Z'), DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const user = (ms: number, text: string) => JSON.stringify({ type: 'user', timestamp: at(ms), message: { role: 'user', content: text } });
const bash = (ms: number, command: string) => JSON.stringify({ type: 'assistant', timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });

test('owner words: plain in the main session, under the marker in a task; headers and briefs are not', () => {
  assert.equal(ownerWords('main', '不是说了只跑相关测试吗'), '不是说了只跑相关测试吗');
  assert.equal(ownerWords('main', '[任务 #3 回报] 又错了'), undefined);
  assert.equal(ownerWords('task:3', '[用户直接发来]\n怎么又全量跑了'), '怎么又全量跑了');
  // A task brief quotes these phrases to explain them; it is not the owner speaking.
  assert.equal(ownerWords('task:3', '[heya 任务 #3] 用户说「我之前说过」「又错了」这类话时先查记忆'), undefined);
  // Found on the first live run: Claude Code's notices in main, the marker named inside a brief.
  assert.equal(ownerWords('main', '<task-notification> <task-id>a1</task-id> 又没'), undefined);
  assert.equal(ownerWords('main', 'This session is being continued from a previous conversation. 又错了'), undefined);
  assert.equal(ownerWords('task:3', '[heya 任务 #3] 用户也可能直接发话（标着「[用户直接发来]」），又错了时先查'), undefined);
  // Review #517: the reflection counts a waiver exactly when the hook lets it through.
  const quoted = 'echo "HEYA_LESSON_OK=typecheck-wrapped"; tsc --noEmit';
  assert.equal(lessonFor('Bash', { command: quoted }, '/x', '/tmp', {}), undefined);
  assert.deepEqual(waivers(quoted), ['typecheck-wrapped']);
  for (const text of ['又错了', '不是说过了吗', '我之前说过', '说了多少次', '别再弹窗了', '怎么又卡住了']) assert.match(text, CORRECTION, text);
  for (const text of ['按你的建议做', '再跑一次', '说明写清楚', '这个不错']) assert.doesNotMatch(text, CORRECTION, text);
});

test('the weekly evidence: this week\'s corrections, corrected cards, lesson hits and waivers, nothing changed', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-reflect-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const secret = 'sk-ant-api03-reflectfakesecret0123456789abcdef';
  rememberSecret(secret);
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  // An older main session that ended before the week: not read.
  const old = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-old', cwd: home, tokenHash: 'c'.repeat(64) }, NOW - 30 * DAY);
  store.setAgentSessionStatus(old.id, 'ended', NOW - 20 * DAY);
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main', cwd: home, tokenHash: 'a'.repeat(64) }, NOW - 3 * DAY);
  const task = store.createAgentTask({ title: '修测试', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, id => `做任务 #${id}`, NOW - 2 * DAY);
  const taskSession = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'heya-task', cwd: home, tokenHash: 'b'.repeat(64) }, NOW - 2 * DAY);
  const files = join(home, 'transcripts'); mkdirSync(files);
  const write = (name: string, lines: string[]) => { const path = join(files, name); writeFileSync(path, lines.join('\n') + '\n'); return path; };
  store.setAgentTranscript(main.id, write('main.jsonl', [
    user(NOW - 10 * DAY, '又错了，上上周的不算'),
    user(NOW - DAY, `不是说了只跑相关测试吗 ${secret}`),
    user(NOW - DAY + 1, '[任务 #1 回报] 怎么又全量跑了'),
    user(NOW - DAY + 2, '把圆角收小一点'),
    user(NOW - DAY + 3, '按你的建议做\n\n[用户用的设备] iPhone'),
    user(NOW - DAY + 3, '把圆角收小一点'),
    user(NOW - DAY + 4, '怎么样了？'),
    user(NOW - DAY + 5, '我在 Heya 点了任务 #1 回报下的「交给 heya」：别再问了'),
    bash(NOW - DAY + 3, 'HEYA_LESSON_OK=full-test npm test'),
  ]));
  store.setAgentTranscript(old.id, write('old.jsonl', [user(NOW - 25 * DAY, '又错了，上个月的')]));
  store.setAgentTranscript(taskSession.id, write('task.jsonl', [
    user(NOW - 2 * DAY, '[heya 任务 #1] 用户说「又错了」时先查记忆'),
    user(NOW - DAY, '[用户直接发来]\n怎么又卡在弹窗上了'),
  ]));
  const card = store.addCard('preference', '只跑相关测试', '用户说过两次：只跑核心和相关测试', NOW - DAY);
  tagCard(store.db, card, 'work', 'corrected', NOW - DAY);
  mkdirSync(join(home, 'agent'));
  writeFileSync(join(home, 'agent', 'lessons.log'), [`${at(NOW - DAY)} full-test`, `${at(NOW - 10 * DAY)} full-test`, `${at(NOW - DAY)} retired-rule`, 'garbage'].join('\n') + '\n');
  const schema = () => store.db.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all();
  const before = [store.db.prepare('SELECT count(*) AS n FROM memory_cards').get(), schema(), store.db.prepare('PRAGMA data_version').get()];
  const text = reflectEvidence(store, home, { now: NOW, days: 7, timezone: 'Asia/Shanghai' });
  assert.match(text, /用户本周的原话（3 条/);
  assert.match(text, /### 主会话\n- ★ \S+ \S+（会话 #\d+ 第 2 条）「不是说了只跑相关测试吗.*」\n- \S+ \S+（会话 #\d+ 第 4 条）「把圆角收小一点」/);
  assert.match(text, new RegExp(`### #${task.id} 修测试\\n- ★ .*（会话 #\\d+ 第 2 条）「怎么又卡在弹窗上了」`));
  assert.doesNotMatch(text, /上上周|上个月|怎么又全量跑了|先查记忆|条）「(?:怎么样了|我在 Heya|按你的建议做)|iPhone/);
  assert.match(text, /读了 2 个会话/);
  assert.match(text, /#\d+「只跑相关测试」（本周）/);
  assert.match(text, /- full-test：1 \/ 2\n/);
  assert.match(text, /- sudo-probe：0 \/ 0（从没命中）/);
  assert.match(text, /- retired-rule：1 \/ 1（规则已删）/);
  assert.match(text, /- full-test：1 次\n  - 主会话：HEYA_LESSON_OK=full-test npm test/);
  assert.doesNotMatch(text, /reflectfakesecret/);
  assert.deepEqual([store.db.prepare('SELECT count(*) AS n FROM memory_cards').get(), schema(), store.db.prepare('PRAGMA data_version').get()], before);
  // Before #500 there is no tag table: still read only, no card listed (review #517: it used to create one).
  store.db.exec('DROP TABLE memory_card_tags');
  const noTags = schema();
  assert.match(reflectEvidence(store, home, { now: NOW, days: 7, timezone: 'Asia/Shanghai' }), /标了「纠正」的卡（全部，最近的在后）\n（没有）/);
  assert.deepEqual(schema(), noTags);
});
