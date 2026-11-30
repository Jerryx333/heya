// The store's catalog: fetched, verified and cached here, and nowhere else is a
// signature checked. The servers are static files and so are the mirrors: carriers that
// are not trusted. What is trusted is the key below, compiled into the engine.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SkillError, decodePackage, inspect, validName, type Bundle, type SkillName, type Uses } from './bundle.ts';

// keyId → Ed25519 public key (base64 of the raw 32 bytes). A catalog cannot bring a key:
// rotation is an engine update that adds the new one beside the old. The private half of
// k1 is on the owner's Mac alone (~/.config/heya/update-keys/skill-store.key), apart from
// the key the App's updates are signed with.
export const STORE_KEYS: ReadonlyMap<string, string> = new Map([['k1', 'DMyr66BgzBTx5sRJW4en/oDQiI4AjSP3jOysj+nCUwc=']]);
export const STORE_ROOTS: string[] = [];
// HEYA_SKILL_STORE (comma separated, https) names other roots, as a trial's directory: what
// they serve must still be signed with a key of STORE_KEYS.
export function storeRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const named = (env.HEYA_SKILL_STORE ?? '').split(',').map(root => root.trim().replace(/\/+$/, '')).filter(root => /^https:\/\/[^\s?#]+$/.test(root));
  return named.length > 0 ? named : STORE_ROOTS;
}

// catalog.signed.json: one file, so that a mirror never serves a catalog beside the
// signature of another. The signed message is
//   utf8("heya-skills-v1\ncatalog\n") || base64-decoded payload
// (the raw bytes, never JSON parsed and written again).
export type SignedEnvelope = { schema: 'heya.signed.v1'; keyId: string; payload: string; signature: string };
export const SIGNED_PREFIX = Buffer.from('heya-skills-v1\ncatalog\n');

// The same three in another language (2026-11-12: en), for a Heya shown in it. Optional, and
// unknown to the Heyas before it, which read title and description alone.
export type SkillWords = { title: string; description: string; notes: string[] };
export type CatalogEntry = {
  name: SkillName; title: string; description: string;
  en?: SkillWords;
  version: number;            // a positive integer, only ever going up for a name
  sha256: string; bytes: number; // of packages/<name>-<version>.skill, which never changes once published
  uses: Uses;                 // declared: true; the publisher's, no less than inspect() finds
  minApi: number;             // SKILLS_API this package needs
};
// block: an installed copy is switched off and cannot be switched on (a bad package's main switch).
export type Withdrawn = { name: SkillName; reason: string; block: boolean };
export type Catalog = { schema: 'heya.skill-catalog.v1'; serial: number; issuedAt: string; skills: CatalogEntry[]; withdrawn: Withdrawn[] };
export type CatalogError = 'network' | 'signature' | 'rollback' | 'invalid';
export type CatalogState = { catalog: Catalog | null; fetchedAt: string | null; error: CatalogError | null };
export const SKILLS_API = 1;
export const CATALOG_BYTES = 1 << 20, PACKAGE_BYTES = 8 << 20;

// A download with a ceiling counted on the bytes read, a deadline, https only and no
// redirect; tests pass their own.
export type Fetch = (request: { url: URL; maxBytes: number; timeoutMs: number; accept?: string }) => Promise<Buffer>;

export const httpFetch: Fetch = async ({ url, maxBytes, timeoutMs, accept }) => {
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw new SkillError('network', 'only https addresses are fetched');
  let response: Response;
  try {
    response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'heya-skills', ...(accept ? { accept } : {}) } });
  } catch { throw new SkillError('network', `${url.host} could not be reached`); }
  if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw new SkillError('network', `${url.host} answered ${response.status}`); }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) { await response.body.cancel().catch(() => {}); throw new SkillError('too-large', `${url.host} sent more than ${maxBytes} bytes`); }
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) { if (error instanceof SkillError) throw error; throw new SkillError('network', `the download from ${url.host} broke off`); }
  return Buffer.concat(chunks);
};

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, most: number): value is string => typeof value === 'string' && value.length <= most;
const lines = (value: unknown, most: number): value is string[] => Array.isArray(value) && value.length <= most && value.every(line => text(line, 300));
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const invalid = (what: string): never => { throw new SkillError('invalid', `the store's catalog is not readable: ${what}`); };

function entryUses(value: unknown): Uses {
  if (!isObject(value) || !lines(value.scripts, 200) || !lines(value.notes, 20)) return invalid('uses');
  const answer = (item: unknown): 'yes' | 'no' => (item === 'yes' || item === 'no' ? item : invalid('uses'));
  return { scripts: value.scripts, network: answer(value.network), secrets: answer(value.secrets), declared: true, notes: value.notes, hints: [] };
}

function catalogOf(value: unknown): Catalog {
  if (!isObject(value) || value.schema !== 'heya.skill-catalog.v1' || !count(value.serial) || !text(value.issuedAt, 40) || !Array.isArray(value.skills) || !Array.isArray(value.withdrawn)) return invalid('shape');
  if (value.skills.length > 500 || value.withdrawn.length > 500) return invalid('too many entries');
  const names = new Set<string>();
  const once = (name: unknown): SkillName => {
    if (!validName(name) || names.has(name.toLowerCase())) return invalid('a name');
    names.add(name.toLowerCase());
    return name;
  };
  const skills = value.skills.map((entry: unknown): CatalogEntry => {
    if (!isObject(entry) || !text(entry.title, 80) || !text(entry.description, 2000) || !count(entry.version) || !count(entry.bytes) || entry.bytes > PACKAGE_BYTES
      || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256) || !count(entry.minApi)) return invalid('an entry');
    let en: SkillWords | undefined;
    if (entry.en !== undefined) {
      const said = entry.en;
      if (!isObject(said) || !text(said.title, 80) || !text(said.description, 2000) || !lines(said.notes, 20)) return invalid('an entry\'s en');
      en = { title: said.title, description: said.description, notes: said.notes };
    }
    return { name: once(entry.name), title: entry.title, description: entry.description, version: entry.version, sha256: entry.sha256, bytes: entry.bytes, uses: entryUses(entry.uses), minApi: entry.minApi, ...(en ? { en } : {}) };
  });
  const withdrawn = value.withdrawn.map((entry: unknown): Withdrawn => {
    if (!isObject(entry) || !text(entry.reason, 300) || typeof entry.block !== 'boolean') return invalid('a withdrawn entry');
    return { name: once(entry.name), reason: entry.reason, block: entry.block };
  });
  return { schema: 'heya.skill-catalog.v1', serial: value.serial, issuedAt: value.issuedAt, skills, withdrawn };
}

const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

// Verified before parsed. Throws SkillError('signature' | 'invalid').
export function verifyCatalog(raw: Buffer, keys: ReadonlyMap<string, string> = STORE_KEYS): Catalog {
  if (raw.length > CATALOG_BYTES) throw new SkillError('invalid', 'the store\'s catalog is too large');
  let envelope: unknown;
  try { envelope = JSON.parse(raw.toString('utf8')); } catch { return invalid('not JSON'); }
  if (!isObject(envelope) || envelope.schema !== 'heya.signed.v1' || typeof envelope.keyId !== 'string' || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !BASE64.test(envelope.payload) || !BASE64.test(envelope.signature)) return invalid('envelope');
  const key = keys.get(envelope.keyId);
  if (key === undefined) throw new SkillError('signature', 'the store\'s catalog is signed with a key this Heya does not know');
  const payload = Buffer.from(envelope.payload, 'base64'), signature = Buffer.from(envelope.signature, 'base64');
  let good = false;
  try {
    good = signature.length === 64 && verify(null, Buffer.concat([SIGNED_PREFIX, payload]), createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(key, 'base64')]), format: 'der', type: 'spki' }), signature);
  } catch { good = false; }
  if (!good) throw new SkillError('signature', 'the signature of the store\'s catalog is not right');
  let value: unknown;
  try { value = JSON.parse(payload.toString('utf8')); } catch { return invalid('payload'); }
  return catalogOf(value);
}

// The cache: the envelope as it came (verified again whenever it is read), when, and the
// highest serial this Mac accepted with that envelope's digest. file null: this process's
// memory alone (the owner's heya, which makes nothing under <HEYA_HOME>/skills).
type Cached = { v: 1; serial: number; digest: string; envelope: string; fetchedAt: string };
let remembered: Cached | null = null;
function cached(file: string | null): Cached | null {
  if (file === null) return remembered;
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isObject(value) && value.v === 1 && count(value.serial) && typeof value.digest === 'string' && typeof value.envelope === 'string' && typeof value.fetchedAt === 'string' ? value as Cached : null;
  } catch { return null; }
}
export function forgetCatalog(): void { remembered = null; }

// The cache alone; no network.
export function readCatalog(file: string | null, keys: ReadonlyMap<string, string> = STORE_KEYS): CatalogState {
  const have = cached(file);
  if (!have) return { catalog: null, fetchedAt: null, error: null };
  try {
    const catalog = verifyCatalog(Buffer.from(have.envelope, 'utf8'), keys);
    return catalog.serial === have.serial ? { catalog, fetchedAt: have.fetchedAt, error: null } : { catalog: null, fetchedAt: null, error: 'invalid' };
  } catch (error) { return { catalog: null, fetchedAt: null, error: error instanceof SkillError && error.code === 'signature' ? 'signature' : 'invalid' }; }
}

// Tries each root; of the catalogs that verify, the highest serial. A serial below the
// highest this Mac has accepted is refused (rollback: an old catalog with a withdrawn
// package in it), and so is the same serial with other bytes. Only then is the cache
// written (temporary file, then rename). Never throws: the error is in the state, and the
// cached catalog stays.
export async function refreshCatalog(file: string | null, fetch: Fetch, options: { roots?: string[]; keys?: ReadonlyMap<string, string>; now?: () => number } = {}): Promise<CatalogState> {
  const keys = options.keys ?? STORE_KEYS;
  let best: { catalog: Catalog; raw: Buffer } | null = null, error: CatalogError = 'network';
  const rank: CatalogError[] = ['network', 'invalid', 'signature', 'rollback'];
  const worse = (next: CatalogError): void => { if (rank.indexOf(next) > rank.indexOf(error)) error = next; };
  for (const root of options.roots ?? storeRoots()) {
    try {
      const raw = await fetch({ url: new URL(`${root}/catalog.signed.json`), maxBytes: CATALOG_BYTES, timeoutMs: 15_000 });
      const catalog = verifyCatalog(raw, keys);
      if (!best || catalog.serial > best.catalog.serial) best = { catalog, raw };
    } catch (failure) {
      const code = failure instanceof SkillError ? failure.code : 'network';
      worse(code === 'signature' ? 'signature' : code === 'invalid' || code === 'too-large' ? 'invalid' : 'network');
    }
  }
  // Read only now, after the downloads, and nothing awaits from here to the write: of two
  // refreshes at once the slower one is compared with what the faster one accepted.
  const before = readCatalog(file, keys), have = cached(file);
  if (!best) return { ...before, error };
  const digest = createHash('sha256').update(best.raw).digest('hex');
  if (have && (best.catalog.serial < have.serial || (best.catalog.serial === have.serial && digest !== have.digest))) return { ...before, error: 'rollback' };
  const next: Cached = { v: 1, serial: best.catalog.serial, digest, envelope: best.raw.toString('utf8'), fetchedAt: new Date(options.now?.() ?? Date.now()).toISOString() };
  if (file === null) remembered = next;
  else {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    renameSync(temporary, file);
  }
  return { catalog: best.catalog, fetchedAt: next.fetchedAt, error: null };
}

// A package of the catalog as a Bundle: downloaded from any root (at most entry.bytes),
// its sha256 the catalog's, decoded, its name the entry's, and no program file in it the
// entry did not declare.
export async function fetchStoreBundle(entry: CatalogEntry, fetch: Fetch, roots: string[] = storeRoots()): Promise<Bundle> {
  if (entry.minApi > SKILLS_API) throw new SkillError('incompatible', 'this skill needs a newer Heya');
  let failure: SkillError = new SkillError('network', 'the store could not be reached');
  for (const root of roots) {
    try {
      const bytes = await fetch({ url: new URL(`${root}/packages/${entry.name}-${entry.version}.skill`), maxBytes: entry.bytes, timeoutMs: 60_000 });
      if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new SkillError('integrity', 'the package is not the one the store\'s catalog lists');
      const bundle = decodePackage(bytes);
      if (bundle.name !== entry.name || inspect(bundle).scripts.some(path => !entry.uses.scripts.includes(path))) throw new SkillError('integrity', 'the package is not what the store\'s catalog says of it');
      return bundle;
    } catch (error) {
      // More bytes than the catalog lists is not the listed package either.
      const next = !(error instanceof SkillError) ? new SkillError('network', 'the store could not be reached')
        : error.code === 'too-large' ? new SkillError('integrity', 'the package is not the one the store\'s catalog lists') : error;
      // A mirror that serves other bytes is worth saying, over one that was merely down.
      if (failure.code === 'network' || next.code !== 'network') failure = next;
    }
  }
  throw failure;
}
