import { AttachmentError, attachmentLine, type Store } from '../../store/index.ts';

// POST /api/questions/<id> (docs/app-api.md): one sub-question answered from Heya. The answer in words (「Other」, or
// what to change in a plan) may carry pictures and files the device uploaded:
// they go to the agent as the 「[老板发来的图片] <路径>」 lines a message to a task has, after the words.
// A status and the JSON to send.
const index = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const only = (body: Record<string, unknown>, keys: readonly string[]) => Object.keys(body).every(key => keys.includes(key));
const wellFormed = (text: string) => !/\p{Cs}/u.test(text);
const codePoints = (text: string) => Array.from(text).length;
const ATTACHMENT_ID = /^[a-f0-9]{32}$/;
// As many as one message takes (index.ts MAX_ATTACHMENTS).
const MAX_ATTACHMENTS = 20;
// Words with pictures may be empty: the agent is told to look at them.
const PICTURES_ONLY = '（见附图）';

export function answerQuestion(store: Store, id: string, given: Record<string, unknown>, deviceId: string, now: number): [number, Record<string, unknown>] {
  const ids = given.attachments;
  // Pictures alone are an answer in words, with none of them (a client leaves an empty text out).
  const body = Array.isArray(ids) && ids.length && given.text === undefined ? { ...given, text: '' } : given;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > MAX_ATTACHMENTS || new Set(ids).size !== ids.length
    || !ids.every(a => typeof a === 'string' && ATTACHMENT_ID.test(a)))) return [400, { error: 'invalid' }];
  const pictures = (ids ?? []) as string[];
  const text = (value: unknown) => typeof value === 'string' && (!!value.trim() || pictures.length > 0) && wellFormed(value)
    && !value.includes('\0') && codePoints(value) <= 2000;
  if (!only(body, ['index', 'selected', 'text', 'approve', 'attachments']) || !index(body.index)
    || (body.text !== undefined && !text(body.text))) return [400, { error: 'invalid' }];
  const question = store.appQuestion(id);
  if (!question) return [404, { error: 'not-found' }];
  const item = question.questions[body.index];
  const selected = body.selected;
  const valid = item && (question.kind === 'plan'
    ? typeof body.approve === 'boolean' && selected === undefined && (body.approve ? body.text === undefined : body.text !== undefined)
    : body.approve === undefined && (body.text !== undefined ? selected === undefined
      : Array.isArray(selected) && selected.length > 0 && (item.multiSelect || selected.length === 1)
        && new Set(selected).size === selected.length && selected.every(n => index(n) && n < item.options.length)));
  if (!valid) return [400, { error: 'invalid' }];
  const use = `question:${id}:${body.index}`;
  let files;
  try { files = store.checkAppAttachments(pictures, deviceId, use, now); }
  catch (error) { if (error instanceof AttachmentError) return [409, { error: 'attachment' }]; throw error; }
  const { attachments: _, ...answer } = body as { selected?: number[]; text?: string; approve?: boolean; attachments?: unknown };
  if (files.length) answer.text = `${answer.text!.trim() || PICTURES_ONLY}\n\n${files.map(attachmentLine).join('\n')}`;
  if (!store.answerAppQuestion(id, body.index, answer, now))
    return [409, { error: 'decided', status: store.appQuestionStatus(id, body.index), ...store.appDecisionText('question', id, body.index) }];
  const used = store.db.prepare('UPDATE app_attachments SET usedBy=?,usedAt=COALESCE(usedAt,?) WHERE id=?');
  for (const file of files) used.run(use, now, file.id);
  return [200, { status: 'answered' }];
}
