import { LANGS, say, sayIn } from '../l10n/index.ts';
import { bashWords, shownSummary } from './progress.ts';

// Only heya's fixed words: never the command, whose secrets stay redacted. At
// most WHY_LIMIT UTF-16 units, so a long rule name and why cannot push the
// card past Discord's 2000 (the body keeps its CARD_BODY_LIMIT).
export const WHY_LIMIT = 200;
// What the App card says under its title: the executor's own words for a Bash step, without
// 「执行：」 (the card is that step); other tools as in the progress line.
export function cardSummary(tool: string, input: unknown): string {
  return tool === 'Bash' ? bashWords(input) : shownSummary(tool, input);
}
export function approvalWhy(rule: string | undefined, personal: boolean, review: 'script' | 'review' | 'delete' | undefined, label: string): string {
  const parts = rule ? [rule] : [];
  if (personal) parts.push(say().approvalPersonalWhy);
  if (review === 'script') parts.push(say().approvalScriptWhy);
  if (review === 'review') parts.push(LANGS.some(which => label.startsWith(sayIn(which).approvalReviewPrefix))
    ? say().approvalReviewRiskWhy
    : say().approvalReviewUnknownWhy);
  const why = parts.join('；') || say().approvalGuardWhy;
  if (why.length <= WHY_LIMIT) return why;
  let end = WHY_LIMIT - 1;
  if (/[\uD800-\uDBFF]/.test(why[end - 1])) end--;
  return why.slice(0, end) + '…';
}
