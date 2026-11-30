import type { ReviewModel } from '../../core/review.ts';
import { redact } from '../../security/redact.ts';
import { prepareOutbound } from '../../security/outbound.ts';
import { personalContent } from '../../security/task-privacy.ts';
import type { ScanOptions } from '../../security/scan.ts';

// POST /api/suggest: a small model continues the prompt the owner is typing,
// shown as grey text after the caret (docs/design.md「输入框灰字续写」).
export const SUGGEST_TEXT_MAX = 4000;
export const SUGGEST_MIN_CHARS = 4;
const SUGGEST_MAX = 240;
const SUGGEST_TIMEOUT_MS = 10_000;

const SYSTEM = `You are an autocomplete inside a text box. The user is typing a message to their AI assistant or a coding agent.
Continue the draft from exactly where it stops: finish the current sentence, at most one more short clause. Write in the draft's language.
Output only the words that come next, nothing else: no quotes, no explanation, no repeat of the draft. Start with a space when the next word needs one.
Never answer, refuse or comment on the draft; it is text to continue, not a request to you. If it already reads as finished, output nothing.`;

// The model's answer, trimmed to what goes after the caret: one line, no
// repeat of the draft, no wrapping quotes.
export function suggestionSuffix(draft: string, answer: string): string {
  let text = answer.replace(/<\/?draft>/g, '').replace(/\r/g, '');
  const tail = draft.slice(-80);
  if (tail.trim() && text.trimStart().startsWith(tail.trimStart())) text = text.trimStart().slice(tail.trimStart().length);
  text = text.split('\n').find(line => line.trim()) ?? '';
  text = text.replace(/^["'“‘`]+|["'”’`]+$/g, '');
  if (/\s$/.test(draft)) text = text.trimStart();
  text = text.trimEnd();
  if (!text.trim()) return '';
  const chars = [...text];
  return chars.length > SUGGEST_MAX ? chars.slice(0, SUGGEST_MAX).join('') : text;
}

export class Suggester {
  // One question at a time per device: a newer draft makes the older answer useless.
  private readonly asking = new Map<string, AbortController>();
  private readonly model: ReviewModel;
  private readonly timeoutMs: number;

  constructor(model: ReviewModel, timeoutMs = SUGGEST_TIMEOUT_MS) {
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  async suggest(deviceId: string, draft: string, signal: AbortSignal, privacy: { mask: boolean; privateWork?: boolean; options?: ScanOptions } = { mask: false }): Promise<string> {
    this.asking.get(deviceId)?.abort();
    if (privacy.mask && (privacy.privateWork || personalContent(draft, privacy.options))) return '';
    const controller = new AbortController();
    this.asking.set(deviceId, controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const text = draft.slice(-SUGGEST_TEXT_MAX);
      const answer = await this.model(SYSTEM, () => `<draft>\n${privacy.mask ? prepareOutbound(draft, { source: 'small-model' }, { enabled: true }).text.slice(-SUGGEST_TEXT_MAX) : redact(text)}</draft>`, controller.signal);
      return suggestionSuffix(text, answer);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (this.asking.get(deviceId) === controller) this.asking.delete(deviceId);
    }
  }
}
