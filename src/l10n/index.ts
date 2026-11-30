// The words heya writes for Heya to show as they are (docs/design/i18n.md): an
// approval card's lines, why a task stopped, a push's title. Not prompts for a model,
// not logs, not what the CLI prints for an AI to read.
//
//   say().seatErrorTimeout            in the language Heya shows
//   sayIn('en').seatErrorTimeout      in a given one
//
// zh.ts is where a sentence is added first: its shape is the type, and en.ts must have
// the same keys with the same parameters or `tsc` fails.
//
// One language for the daemon, not one per request: what is written into the database
// (a card, a notice) is written once, in the language Heya showed then, and stays so.
// Each device says its language with every request (`X-Heya-Lang`); when a device's
// changes, the daemon's follows it (AppChannel). A CLI process reads HEYA_LANG, then the
// database (`useStoredLang`). Unset, it is Chinese, as before there were two.
import { zh } from './zh.ts';
import { en } from './en.ts';

export type Lang = 'zh-Hans' | 'en';
export type Say = typeof zh;
export const LANGS: readonly Lang[] = ['zh-Hans', 'en'];
export const LANG_KEY = 'app.lang';

// A tag a device or the environment gave: any Chinese is 'zh-Hans', any English 'en'.
export function parseLang(value: unknown): Lang | undefined {
  const tag = (Array.isArray(value) ? value[0] : value);
  if (typeof tag !== 'string' || tag.length > 35) return undefined;
  const low = tag.trim().toLowerCase();
  if (low === 'zh' || low.startsWith('zh-') || low.startsWith('zh_')) return 'zh-Hans';
  if (low === 'en' || low.startsWith('en-') || low.startsWith('en_')) return 'en';
  return undefined;
}

let current: Lang = parseLang(process.env.HEYA_LANG) ?? 'zh-Hans';
export const lang = (): Lang => current;
export function setLang(next: Lang): void { current = next; }
export const sayIn = (which: Lang | undefined): Say => which === 'en' ? en : zh;
export const say = (): Say => sayIn(current);

type Metadata = { readMetadata(key: string): unknown; metadata(key: string, value: unknown): void };
// At the start of a process with the database open: the language kept there, unless
// HEYA_LANG names one for this process.
export function useStoredLang(store: Pick<Metadata, 'readMetadata'>): void {
  if (parseLang(process.env.HEYA_LANG)) return;
  let stored: unknown;
  try { stored = store.readMetadata(LANG_KEY); } catch { return; }
  current = parseLang(stored) ?? 'zh-Hans';
}

// What each device said last, so that only a change moves the daemon's language: a Mac
// in Chinese and a phone in English do not flip it with every request.
const deviceLangs = new Map<string, Lang>();
export function noteDeviceLang(store: Metadata, deviceId: string, header: unknown): void {
  const said = parseLang(header);
  if (!said) return;
  const key = `${LANG_KEY}.${deviceId}`;
  try {
    const last = deviceLangs.get(deviceId) ?? parseLang(store.readMetadata(key));
    if (last === said) { deviceLangs.set(deviceId, said); return; }
    // Heard for the first time, a device sets the language only when none is kept yet.
    const moves = last !== undefined || parseLang(store.readMetadata(LANG_KEY)) === undefined;
    store.metadata(key, said);
    if (moves) store.metadata(LANG_KEY, said);
    deviceLangs.set(deviceId, said);
    if (moves) current = said;
  } catch { /* The next request says it again. */ }
}
// Tests: forget what devices said.
export function resetLangForTest(next: Lang = 'zh-Hans'): void { deviceLangs.clear(); current = next; }
