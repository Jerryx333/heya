import type { AgentQuestion, AgentQuestionItem } from '../store/index.ts';
import type { HookResponse } from './hook-socket.ts';
import { callName } from './personal.ts';
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
export function askItems(value: unknown): AgentQuestionItem[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 4) return;
  const items: AgentQuestionItem[] = [];
  for (const raw of value) {
    if (!object(raw) || !text(raw.question, 2000) || (raw.header !== undefined && typeof raw.header !== 'string')) return;
    const options = raw.options === undefined ? [] : raw.options;
    if (!Array.isArray(options) || options.length > 4 || options.length === 1) return;
    const parsed = [];
    for (const option of options) {
      if (!object(option) || !text(option.label, 200) || (option.description !== undefined && typeof option.description !== 'string')) return;
      // The asker marks its pick the AskUserQuestion way, "(Recommended)" at the end of the label; the label itself stays as is.
      const recommended = /[(（]\s*(recommended|推荐)\s*[)）]\s*$/iu.test(option.label);
      parsed.push({ label: option.label, ...(option.description ? { description: option.description.slice(0, 500) } : {}), ...(recommended ? { recommended: true as const } : {}) });
    }
    items.push({ question: raw.question, ...(raw.header ? { header: raw.header.slice(0, 40) } : {}), options: parsed, multiSelect: raw.multiSelect === true });
  }
  return items;
}

// Claude reads AskUserQuestion answers as {question text: answer}; multi-select joins labels with ", ".
export function answerResponse(question: AgentQuestion, input: Record<string, unknown>): HookResponse {
  if (question.kind === 'plan') {
    const answer = question.answers[0];
    if (answer.decision === 'approve') return { behavior: 'allow', updatedInput: input, result: 'approved' };
    return { behavior: 'deny', result: 'revise',
      message: `${callName()}要求继续规划，先不要执行。${answer.text ? `${callName()}的意见：${answer.text}` : `有疑问用文字问${callName()}。`}` };
  }
  const answers: Record<string, string> = {};
  question.questions.forEach((item, index) => {
    const answer = question.answers[index];
    answers[(input.questions as { question: string }[])[index].question] = answer.text ?? answer.selected.map(n => item.options[n].label).join(', ');
  });
  return { behavior: 'allow', updatedInput: { ...input, answers }, result: 'answered' };
}
