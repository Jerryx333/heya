import { clip } from './digest-text.ts';
import { callName, ownerPattern } from '../agent/personal.ts';
import { redact } from '../security/redact.ts';
import type { ReviewSession } from './parse.ts';
export type DigestPart = { from: number; to: number };
const limit = 122880;
export function renderDigest(input: { source: string; date: string; timezone: string; sessions: ReviewSession[] }): { text: string; parts: DigestPart[]; sessions: number; turns: number } {
  const time = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: input.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
  const sessions = input.sessions.filter(s => s.turns.length).slice().sort((a, b) => a.turns[0].at - b.turns[0].at);
  // Redact before measuring: registered secrets can contain newlines.
  const chunks: string[] = [redact(`# ${input.source} ${input.date} 工作摘要（时间为 ${input.timezone}）\n\n`)];
  let turns = 0;
  for (const s of sessions) {
    const label = s.tool === 'ChatGPT' ? s.title ?? '' : (s.cwd ?? '').replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
    const header = `## ${s.tool} · ${label}${s.tool !== 'ChatGPT' && s.branch && s.branch !== 'HEAD' ? ` · ${s.branch}` : ''} · ${time(s.turns[0].at)}–${time(s.turns.at(-1)!.at)} · ${s.turns.length} 轮\n<!-- ${s.file} -->\n\n`;
    s.turns.forEach((t, i) => {
      let body = `**${time(t.at)} ${callName()}**：${clip(t.prompt, 700)}\n\n`;
      if (t.commands.length) body += [...`关键命令：${t.commands.join('；')}`].slice(0, 900).join('') + '\n\n';
      body += `**回复${t.failed ? '（中断/出错）' : ''}**：${clip(t.reply, 1400) || '（无文字回复）'}\n\n`;
      chunks.push(redact((i === 0 ? header : '') + body));
      turns++;
    });
  }
  const text = chunks.join('').replace(/\n$/, '');
  return { text, parts: digestParts(text), sessions: sessions.length, turns };
}
export function digestParts(text: string): DigestPart[] {
  const chunks = text.split(new RegExp(`(?=^## |^\\*\\*\\d{2}:\\d{2} ${ownerPattern()}\\*\\*：)`, 'm')).filter(Boolean);
  const sections: string[][] = [];
  for (const chunk of chunks) {
    if (!sections.length || chunk.startsWith('## ')) sections.push([]);
    sections.at(-1)!.push(chunk);
  }
  const segments: string[] = [];
  let segment = '';
  const add = (s: string) => {
    if (Buffer.byteLength(s) > limit) throw new RangeError('Review digest turn exceeds 120 KB');
    if (segment && Buffer.byteLength(segment + s) > limit) { segments.push(segment); segment = ''; }
    segment += s;
  };
  for (const section of sections) {
    const whole = section.join('');
    if (Buffer.byteLength(whole) <= limit) add(whole);
    else { if (segment) { segments.push(segment); segment = ''; } for (const turn of section) add(turn); }
  }
  if (segment) segments.push(segment);
  let from = 1;
  return segments.map(s => {
    const count = s.split('\n').length - (s.endsWith('\n') ? 1 : 0);
    const part = { from, to: from + count - 1 }; from += count; return part;
  });
}
