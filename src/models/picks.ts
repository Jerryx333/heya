// The model picker's 「最近用过」 and 「收藏」 ( ⑦, 需求屏 10): kept by model, not by account, under the
// lower-case choice the task-options list names a model by (`ns/id`, 's choiceKey). The 分工 page does not use
// them: its picks are by account (: one model on two accounts stays two rows there).
import type { Store } from '../store/index.ts';
import { choiceKey, parseSelection } from './identity.ts';

const FAVORITES = 'models:favorites', RECENT = 'models:recent';
export const FAVORITES_MAX = 50, RECENT_MAX = 12;
// A choice as the list writes it (choiceKey): a model that parseSelection takes (identity.ts, the one rule), its id
// lower case; the id may hold a 「/」 itself (openrouter/vendor/model).
export const pickChoice = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const choice = value.trim().toLowerCase(), at = choice.indexOf('/');
  const parsed = at > 0 ? parseSelection({ model: { ns: choice.slice(0, at), id: choice.slice(at + 1) }, effort: null }) : null;
  return parsed ? choiceKey(parsed.model).toLowerCase() : undefined;
};
const valid = (value: string) => pickChoice(value) === value;

function list(store: Store, key: string): string[] {
  let value: unknown;
  try { value = store.readMetadata(key); } catch { return []; }
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && valid(v)) : [];
}

export const favoriteModels = (store: Store): string[] => list(store, FAVORITES);
// The newest first, each once.
export const recentModels = (store: Store): string[] => list(store, RECENT);

// On or off; the newest favorite goes first. False when the choice is not one.
export function setFavoriteModel(store: Store, value: unknown, on: boolean): boolean {
  const choice = pickChoice(value);
  if (!choice) return false;
  store.transaction(() => {
    const rest = favoriteModels(store).filter(c => c !== choice);
    store.metadata(FAVORITES, (on ? [choice, ...rest] : rest).slice(0, FAVORITES_MAX));
  });
  return true;
}

// A model the owner just picked, in any of the picker's places.
export function noteRecentModel(store: Store, value: unknown): boolean {
  const choice = pickChoice(value);
  if (!choice) return false;
  store.transaction(() => { store.metadata(RECENT, [choice, ...recentModels(store).filter(c => c !== choice)].slice(0, RECENT_MAX)); });
  return true;
}
