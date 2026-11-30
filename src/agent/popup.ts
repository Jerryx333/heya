// TUI popups of the agent sessions: which ones heya answers itself, and the
// words the owner gets for the rest. Split out of session.ts.
import { redact } from '../security/redact.ts';

const RULE = /^\s*[─━═-]{8,}\s*$/;
// How the owner takes over the agent's terminal, and leaves it again.
export type Attach = { run: string; leave: string };
const HERDR_ATTACH: Attach = { run: 'herdr session attach heya', leave: '从 herdr 分离' };
const trustPopup = (screen: string) => /trust this folder/i.test(screen) && /Quick safety check|Accessing workspace|trust this directory/i.test(screen);

// Task reports are read as ordinary messages in Heya, never as a terminal.
// Keep the screen and attach instructions out of this user-facing path.
export function taskPopupNotice(screen: string, prompts: readonly string[], who: string, kind = 'claude'): string {
  const quota = kind === 'claude' ? quotaTold(screen, prompts) : undefined;
  if (quota) return quotaNotice(who, quota);
  if (kind === 'codex' && codexModelRefused(screen, prompts) !== undefined)
    return `${who}已暂停：当前账号无法使用所选模型，发来的消息还没有执行。请在 Heya 设置里更换可用的模型。`;
  if ((kind === 'claude' && trustPopup(screen)) || (kind === 'codex' && codexTrustPopup(screen)))
    return `${who}已暂停：首次进入工作目录时，需要确认是否信任这个目录，自动处理未能完成。消息仍在排队。`;
  if (kind === 'claude' && /Allow external CLAUDE\.md file imports/i.test(screen))
    return `${who}已暂停：需要确认是否允许读取工作目录以外的说明文件，自动处理未能完成。消息仍在排队。`;
  const permission = kind === 'claude' ? permissionPrompt(screen, prompts) : undefined;
  if (permission) {
    const what = permission.description ? `「${permission.description}」这项操作` : '有一项操作';
    const expiry = permission.expiresInSeconds === undefined ? '当前操作尚未执行。'
      : '这次请求超时后会自动作废，当前操作不会执行，会话会收到被拦下的结果。';
    return `${who}${what}被安全检查拦下，需要批准才能继续。${permission.reason}${expiry}`;
  }
  return `${who}已暂停：遇到了暂时无法自动处理的确认窗口，消息仍在排队。`;
}

// Claude's menu when the account's limit is hit (read out of Claude Code 2.1.323, which has it in English
// only): a line「You've hit your weekly limit · resets …」, the title "What do you want to do?", then numbered
// options — "Stop and wait for limit to reset", "Wait here, then continue automatically …" and, where the account
// can pay, "Switch to usage credits", "Add funds …", "Upgrade your plan" — and the key hint. It never goes away by
// itself, not even once the limit is back ( still sat on it after the reset). Only the menu as the last thing on the
// screen counts, with its cursor on one option: the same words further up are output, an example or an answered
// menu. A box of another kind (a command to approve, the folder trust) has no such option and is never this.
// heya answers it with Esc, the menu's cancel: no option is chosen, so the paid one cannot be.
// The notices  still say nothing of quota when the owner's own words carry the line, pasted in to ask about
// it; the Esc and the end before a switch do not look at that (workbuddy 评审: every message the task ever got
// counts there, so a task once asked about the menu would sit on a real one for good, and the worst a wrong Esc does
// on a screen that ends in this menu is close it).
const QUOTA_STOP = 'Stop and wait for limit to reset';
const quotaTold = (screen: string, prompts: readonly string[]) => prompts.some(prompt => /You've hit your .*limit/.test(prompt)) ? undefined : quotaMenu(screen);
export function quotaMenu(screen: string): { weekly: boolean } | undefined {
  const lines = screen.split(/\r?\n/).map(line => line.trim()).filter(line => line && !RULE.test(line));
  const title = lines.lastIndexOf('What do you want to do?');
  if (title < 1) return;
  const option = /^(❯\s*)?\d+\.\s+(\S.*)$/, after = lines.slice(title + 1);
  if (after.length > 8 || after.some(line => !option.test(line) && !/^(?:Enter to confirm|Esc to cancel)\b/.test(line))) return;
  const options = after.map(line => option.exec(line)).filter(match => match !== null);
  if (options.length < 2 || options.filter(match => match[1]).length !== 1 || !options.some(match => match[2] === QUOTA_STOP)) return;
  const header = lines.slice(Math.max(0, title - 3), title).filter(line => /^You've (?:hit|reached) your\b.*\blimit\b/i.test(line)).at(-1);
  return header === undefined ? undefined : { weekly: /weekly limit/i.test(header) };
}

const quotaNotice = (who: string, quota: { weekly: boolean }) =>
  `${who}已暂停：${quota.weekly ? '本周使用额度' : '使用额度'}已用完，当前工作没有继续。额度恢复后可在这里发消息继续；不会自动切到付费额度。`;

export function popupKeys(screen: string): { kind: string; keys: string[] } | undefined {
  const trust = trustPopup(screen);
  if (!trust && !/Allow external CLAUDE\.md file imports\?/.test(screen)) return;
  const kind = trust ? 'trust' : 'external-imports';
  const target = trust ? 'Yes, I trust this folder' : 'No, disable external imports';
  const pattern = trust ? /^\s*(❯)?\s*(?:\d+\.\s*)?(Yes, I trust this folder|No, exit)\s*$/
    : /^\s*(❯)?\s*(?:\d+\.\s*)?(No, disable external imports|Yes, allow external imports)\s*$/;
  const options = screen.split(/\r?\n/).map(line => pattern.exec(line)).filter(match => match !== null);
  if (options.length !== 2 || options.filter(match => match[1]).length !== 1) return;
  const selected = options.findIndex(match => match[1]);
  const destination = options.findIndex(match => match[2] === target);
  if (destination < 0 || options[0][2] === options[1][2]) return;
  return { kind, keys: [...Array(Math.abs(destination - selected)).fill(destination > selected ? 'down' : 'up'), 'enter'] };
}

// codex's folder trust screen: the `projects.<cwd>.trust_level` override
// does not keep it away (codex 0.166, clean CODEX_HOME), so a first start in a
// directory sits on it. Old wording "Do you trust the contents of this
// directory?" (1. Yes, continue / 2. No, quit); new "Trust this folder?"
// (1. Trust and continue / 2. Quit). Answering it saves the trust in codex's config.
const CODEX_TRUST_YES = /^(?:Yes, continue|Trust and continue)$/;
const CODEX_TRUST_TITLE = /Do you trust the contents of this directory\?|Trust this folder\?/;
const codexTrustPopup = (screen: string) => CODEX_TRUST_TITLE.test(screen);
// Codex not signed in (: a friend's task sat「排队中」on it, told nothing): its welcome screen
// asking how to sign in, the last thing on screen. Read from codex 0.169 with an empty CODEX_HOME:
// "Welcome to Codex…", "Choose how you want to use Codex.", "1. Sign in with ChatGPT", …,
// "Press enter to continue". Only a person can sign in, so it is told at once, not after a minute.
export function codexLoginScreen(screen: string): boolean {
  const lines = screen.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const choose = lines.findLastIndex(line => /^Choose how you want to use Codex\b/.test(line));
  if (choose < 0) return false;
  const after = lines.slice(choose + 1);
  return after.some(line => /^(?:[>›❯]\s*)?\d+\.\s*Sign in with ChatGPT\b/.test(line)) && /^Press enter to continue\b/.test(after.at(-1) ?? '');
}
export const codexLoginNotice = (who: string) =>
  `${who}还没开始：这台电脑上的 Codex 没有登录，消息仍在排队。点下面的「去登录」，在打开的窗口里按回车，照提示在浏览器里登录 ChatGPT；登录好后消息会自动送进去，不用重开任务。`;

// Only the last trust question on screen counts, and only when every option
// below it is one of its two: an example in the output, or another dialog
// drawn under it, leaves the keys alone.
export function codexPopupKeys(screen: string): { kind: string; keys: string[] } | undefined {
  const lines = screen.split(/\r?\n/);
  let title = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (CODEX_TRUST_TITLE.test(lines[i])) { title = i; break; }
  if (title < 0) return;
  const tail = lines.slice(title + 1);
  const pattern = /^\s*([›❯])?\s*\d+\.\s*(Yes, continue|Trust and continue|No, quit|Quit)\s*$/;
  if (tail.some(line => /^\s*(?:[›❯>]\s*)?\d+\.\s/.test(line) && !pattern.test(line))) return;
  const options = tail.map(line => pattern.exec(line)).filter(match => match !== null);
  if (options.length !== 2 || options.filter(match => match[1]).length !== 1) return;
  const selected = options.findIndex(match => match[1]);
  const destination = options.findIndex(match => CODEX_TRUST_YES.test(match[2]));
  if (destination < 0 || CODEX_TRUST_YES.test(options[1 - destination][2])) return;
  return { kind: 'trust', keys: [...Array(Math.abs(destination - selected)).fill(destination > selected ? 'down' : 'up'), 'enter'] };
}

// The start popup heya answers for this Agent (docs/design/agent.md「启动弹窗自动处理」): Claude's folder trust
// (Yes) and external imports (No), codex's folder trust (Yes). A Task's start (session.ts handleBlocked) and the
// checkup's real start (hc.ts startDoctor) both answer through this, so the checkup tests the same path.
export function startPopupKeys(kind: string, screen: string): { kind: string; keys: string[] } | undefined {
  return kind === 'claude' ? popupKeys(screen) : kind === 'codex' ? codexPopupKeys(screen) : undefined;
}

// Not a popup: the last thing on Codex's screen is the model maker refusing the model for
// this sign-in (: a friend's Codex 0.149.1, signed in to ChatGPT, asked for gpt-6.1-sol;
// 0.160.0 and 0.166.0 on the same account were answered). The screen wraps the line anywhere,
// in the middle of a word too, so it is read with no spaces at all. Only the error as Codex
// prints it counts, not the sentence quoted in talk; and not when the owner's own words
// (prompts) carry the sentence, pasted in to ask about it (codex 评审).
const REFUSED = /\{"type":"error","status":400,"error":\{"type":"invalid_request_error","message":"The'([A-Za-z0-9][A-Za-z0-9._-]{0,79})'modelisnotsupportedwhenusingCodexwithaChatGPTaccount\.","code":"model_not_found"\}\}/g;
const REFUSED_WORDS = 'modelisnotsupportedwhenusingCodexwithaChatGPTaccount';
export function codexModelRefused(screen: string, prompts: readonly string[] = []): string | undefined {
  if (prompts.some(prompt => prompt.replace(/\s+/g, '').includes(REFUSED_WORDS))) return undefined;
  const tail = screen.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-15).join('');
  return [...tail.replace(/\s+/g, '').matchAll(REFUSED)].at(-1)?.[1];
}

// A readable notice for a TUI popup: known popups are explained in words,
// others are shown as a masked excerpt inside a code block.
export function popupNotice(screen: string, prompts: readonly string[], who = 'heya ', attach: Attach = HERDR_ATTACH, kind = 'claude'): string {
  const agent = kind === 'codex' ? 'Codex' : kind === 'agy' ? 'Antigravity' : 'Claude';
  const handle = `请在本机终端运行 \`${attach.run}\` 处理，处理完${attach.leave}（不要退出 ${agent}）。`;
  const refused = kind === 'codex' ? codexModelRefused(screen, prompts) : undefined;
  if (refused !== undefined)
    return `${who}停住了，不是弹窗：Codex 用 ChatGPT 账号请求模型 ${refused} 被拒绝（model_not_found），发给它的消息都没做。多半是这台电脑上的 Codex 版本太旧（0.149.1 被拒过，0.160.0 和 0.166.0 正常），也可能是这个账号的套餐不含这个模型。请把 Codex 升到最新版，或在 Heya 设置里给这个 Agent 换一个模型，然后关掉这个任务、重新开一个。`;
  // The main session's quota menu is closed by heya as a task's is: nothing for the owner to do at the terminal.
  const quota = kind === 'claude' ? quotaTold(screen, prompts) : undefined;
  if (quota) return quotaNotice(who, quota);
  if (kind === 'codex' && codexTrustPopup(screen)) {
    const yes = /Trust and continue/.test(screen) ? 'Trust and continue' : 'Yes, continue';
    return `${who}第一次进入工作目录，Codex 在问是否信任这个目录，消息先排着。请在本机终端运行 \`${attach.run}\`，选「${yes}」后回车，再${attach.leave}（不要退出 Codex）。`;
  }
  if (kind === 'claude' && trustPopup(screen)) {
    const selected = /^\s*❯\s*(?:\d+\.\s*)?(Yes, I trust this folder|No, exit)/m.exec(screen)?.[1];
    return [`${who}第一次进入工作目录，Claude 在问是否信任这个目录，消息先排着。`,
      selected === 'No, exit' ? '现在选中的是「No, exit」，直接回车会让 Claude 退出。' : '',
      `请在本机终端运行 \`${attach.run}\`，用方向键选「Yes, I trust this folder」后回车，再${attach.leave}（不要退出 Claude）。`,
    ].filter(Boolean).join('\n');
  }
  if (kind === 'claude' && /Allow external CLAUDE\.md file imports/i.test(screen))
    return `${who}卡在 Claude 的确认框上：是否允许 CLAUDE.md 引用工作目录以外的文件（Allow external CLAUDE.md file imports?），消息先排着。${handle}\n弹窗内容：\n\`\`\`\n${popupExcerpt(screen, prompts)}\n\`\`\``;
  const permission = kind === 'claude' ? permissionPrompt(screen, prompts) : undefined;
  if (permission) {
    const what = permission.description ? `：「${permission.description}」` : '';
    const left = permission.expiresInSeconds;
    const expiry = left === undefined ? '不批的话这个会话一直停着。'
      : `不批的话${left < 60 ? '不到 1 分钟' : `约 ${Math.round(left / 60)} 分钟`}后自动作废、命令不会跑，会话会收到被拦下的结果、自己换办法，一般不用管。`;
    return `${who}有一条命令要你批准才往下做${what}。${permission.reason}${expiry}要批的话在本机终端运行 \`${attach.run}\`，选「Yes」回车，再${attach.leave}（不要退出 Claude）。`;
  }
  return `${who}卡在一个界面弹窗上，消息先排着。${handle}\n弹窗内容：\n\`\`\`\n${popupExcerpt(screen, prompts)}\n\`\`\``;
}

// Claude Code's own Bash permission prompt ("Do you want to proceed?"), which
// shows up even with permissions bypassed, e.g. for its rm safety check. Only
// a complete box at the bottom of the screen counts; other tools, examples in
// the transcript and old answered boxes keep the masked excerpt. The command
// is never shown, only the agent's one-line description above the rule.
export function permissionPrompt(screen: string, prompts: readonly string[] = []): { description?: string; reason: string; expiresInSeconds?: number } | undefined {
  const lines = screen.split(/\r?\n/);
  let ask = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*Do you want to proceed\?\s*$/.test(lines[i])) { ask = i; break; }
  if (ask < 0) return;
  const after = lines.slice(ask + 1).map(line => line.trim()).filter(Boolean);
  if (!after.some(line => /^❯\s*1\.\s*Yes\b/.test(line)) || !after.every(line => /^(?:❯\s*)?\d+\.\s/.test(line) || /^Esc to cancel/.test(line) || RULE.test(line))) return;
  let header = -1;
  for (let i = ask - 1; i >= Math.max(0, ask - 40); i--) if (/^\s*Bash command\s*$/.test(lines[i])) { header = i; break; }
  if (header < 0) return;
  const next = lines[header + 1]?.trim() ?? '';
  const masked = redact(next).replace(/[a-f0-9]{64}/gi, '…');
  const ownerText = prompts.some(prompt => prompt.length >= 2 && next.includes(prompt));
  const description = next && /^\s*[╌─━═]{8,}\s*$/.test(lines[header + 2] ?? '') && masked === next && !ownerText
    && !/(?:^|[\s"'`(=：:])(?:~?\/|[A-Za-z]:\\)/.test(next) ? next.replace(/[「」`]/g, '').slice(0, 80) : undefined;
  const block = lines.slice(header, ask).join('\n');
  const reason = /Dangerous rm operation/i.test(block) ? 'Claude 自带的安全检查没法排除它会误删东西，这道检查连全部放行模式也拦。' : '';
  const timer = /automatically block this request in (\d+):(\d{2})/.exec(block);
  return { description, reason, ...(timer ? { expiresInSeconds: Number(timer[1]) * 60 + Number(timer[2]) } : {}) };
}

// A start that is not up after a minute (: 's login shell sat on oh-my-zsh's「Would you like to update? [Y/n]」
// before Claude ever ran; the task was told of「a confirmation window」and nothing of what it was). The last lines
// of the screen say where it stopped: masked as any excerpt, a few lines only, the one screen a task's notice shows.
// A login shell's screen is not a TUI's: it may print what a profile script echoes. Beyond the excerpt's own masking
// (known secrets, key shapes, paths, the owner's words): whole key blocks go, every assignment's value, any long
// unbroken run of key-like characters, and on a line that names something secret, all that follows the name.
// Neither shapes of values nor which lines are questions are guessed at (codex 评审, four rounds: plain letters, a
// PEM block, quoted JSON, a value with a space or a comma, an option and its value apart, then a value before a
// question mark all got through one rule or another). The line is cut at the name, no exception; only the sign it
// ends on is kept, so a question still reads as one:「Enter passphrase ***:」「[sudo] password ***:」「Password:」.
const SECRET_NAME = /(?:pass(?:word|wd|phrase|code)?|secret|token|credential|key|auth|cookie|bearer)[\w.-]*/i;
const shellMasked = (screen: string) => screen
  .replace(/-----BEGIN [^-\n]*-----[\s\S]*?(?:-----END [^-\n]*-----|$)/g, '（密钥内容已隐藏）')
  .split(/\r?\n/).map(line => {
    const name = SECRET_NAME.exec(line), end = name ? name.index + name[0].length : 0, sign = /[:?>]\s*$/.exec(line)?.[0].trim() ?? '';
    return name && line.slice(end).trim() !== sign ? `${line.slice(0, end)} ***${sign}` : line;
  }).join('\n')
  .replace(/^(\s*(?:export\s+|declare\s+(?:-\w+\s+)*|set\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*)\S.*$/gm, '$1***')
  .replace(/[A-Za-z0-9+/=_-]{24,}/g, '…')
  // A path alone goes, not its whole line as in the excerpt: the words around it say what is asked.
  .replace(/(^|[\s"'`(=：:])(?:~?\/|[A-Za-z]:\\)[^\s"'`)]*/gm, '$1[path]');
export function startStuckNotice(screen: string, prompts: readonly string[], who: string, handle = ''): string {
  const lines = popupExcerpt(shellMasked(screen), prompts).split('\n').filter(line => line.trim()).slice(-6).map(line => Array.from(line.trimEnd()).slice(0, 200).join(''));
  const shown = lines.length ? `屏幕停在：\n\`\`\`\n${lines.join('\n')}\n\`\`\`` : '屏幕上什么都没有。';
  return `${who}启动超过 1 分钟还没起来，消息仍在排队，起来后会送进去。${handle || '可点下面的「打开看看」看它停在哪里、照提示处理。'}${shown}`;
}

export function popupExcerpt(screen: string, prompts: readonly string[]): string {
  const lines = screen.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    // Claude's input box (a rule, then the prompt line) may hold a typed draft.
    if (/^\s*[❯>] /.test(line) && i > 0 && RULE.test(lines[i - 1])) {
      out.push('（输入框内容已隐藏）');
      while (i + 1 < lines.length && !RULE.test(lines[i + 1])) i++;
      continue;
    }
    if (RULE.test(line)) continue;
    // Owner messages: long ones wherever they appear, short ones only as a
    // whole line, so a two-letter message does not punch holes into words.
    for (const prompt of prompts) {
      if (prompt.length >= 6) line = line.split(prompt).join('…');
      else if (line.trim().replace(/^[❯>]\s*/, '') === prompt) line = line.replace(prompt, '…');
    }
    line = redact(line).replace(/[a-f0-9]{64}/gi, '…');
    if (/(?:^|[\s"'`(=：:])(?:~?\/|[A-Za-z]:\\)/.test(line)) line = '[path]';
    if (line === '[path]' && out.at(-1) === '[path]') continue;
    if (!line.trim() && !out.at(-1)?.trim()) continue;
    out.push(line.replace(/`{3,}/g, "'''"));
  }
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out.at(-1)!.trim()) out.pop();
  return out.slice(-30).join('\n').slice(-1500);
}
