// The store's skills in the language Heya shows: the catalog carries each
// skill's name, one-line description and publisher's notes in Chinese and, as `en`, in
// English. What the page reads is put in the one language here, on the way out; what is on
// disk, what `heya skills` prints for an AI and what a session loads are untouched. A skill
// that is not the store's (the person's own, a folder, GitHub) says what its SKILL.md says.
import type { Catalog, CatalogEntry } from './catalog.ts';
import type { Installed, Plan, SkillsView } from './home.ts';
import type { Lang } from '../l10n/index.ts';

const entryIn = (entry: CatalogEntry, lang: Lang): CatalogEntry => {
  const { en, ...rest } = entry;
  return lang === 'en' && en ? { ...rest, title: en.title, description: en.description, uses: { ...rest.uses, notes: en.notes } } : rest;
};

// An installed skill says the store's English only while it is that very package: an older
// version kept while the store offers a newer one, or one changed on this Mac, is described
// by its own SKILL.md (the newer version's words would describe what is not running here).
// Its title is the shelf's name for it either way, as in Chinese.
function installedIn(skill: Installed, catalog: Catalog | null, lang: Lang): Installed {
  if (lang !== 'en' || skill.group !== 'store' || skill.origin.kind !== 'store') return skill;
  const entry = catalog?.skills.find(item => item.name === skill.name), en = entry?.en;
  if (!entry || !en) return skill;
  if (skill.changed || entry.version !== skill.origin.version || entry.sha256 !== skill.origin.sha256) return { ...skill, title: en.title };
  return { ...skill, title: en.title, description: en.description, uses: { ...skill.uses, notes: en.notes } };
}

export function viewIn(view: SkillsView, catalog: Catalog | null, lang: Lang): SkillsView {
  return { ...view, installed: view.installed.map(skill => installedIn(skill, catalog, lang)), available: view.available.map(entry => entryIn(entry, lang)) };
}

// The plan's package is named by its hash: the catalog read now may already be a newer one.
export function planIn(plan: Plan, catalog: Catalog | null, lang: Lang): Plan {
  if (lang !== 'en' || plan.origin.kind !== 'store') return plan;
  const { version, sha256 } = plan.origin;
  const en = catalog?.skills.find(entry => entry.name === plan.name && entry.version === version && entry.sha256 === sha256)?.en;
  return en ? { ...plan, description: en.description, uses: { ...plan.uses, notes: en.notes } } : plan;
}
