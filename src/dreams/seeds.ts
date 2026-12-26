/**
 * The seed file: the dreams an agent starts with. One representation
 * (R1-14): every seed dream is one record (records.ts), used one by one as
 * an example by the dreamer, and placed in history grouped, one row per
 * group, as presentation.
 *
 * Two shapes are read:
 *  - grouped: `{ "set": "s1", "groups": [{ "key", "name?", "patterns?",
 *    "description?", "dreams": [{ "id?", "title?", "text", "sensitivity?",
 *    "confidence?" }] }] }`;
 *  - flat: `[{ "id", "text", "title?", "pattern?", "sensitivity?",
 *    "confidence?" }]` or `{ "set?": "…", "dreams": [...] }`: each dream its
 *    own group.
 * A file that can't be read or parsed refuses the extension's start.
 */
import { readFileSync } from 'node:fs';
import { str } from '../shared/util.js';
import type { DreamLabels, DreamRecord } from './records.js';

export interface SeedGroup {
  /** `<set>/<key>`: the placed row's source id is `seedgroup:<set>/<key>`. */
  id: string;
  name?: string;
  description?: string;
  dreams: DreamRecord[];
}

export interface SeedSet {
  set: string;
  groups: SeedGroup[];
  /** Every seed record, in file order. */
  records: DreamRecord[];
}

export function parseSeedFile(input: unknown, recordedAt = new Date(0).toISOString()): SeedSet {
  const o = input as Record<string, unknown> | unknown[] | null;
  const flat = Array.isArray(o) ? o : o && typeof o === 'object' && Array.isArray((o as Record<string, unknown>).dreams) ? (o as { dreams: unknown[] }).dreams : null;
  const set = (!Array.isArray(o) && o && typeof o === 'object' ? str((o as Record<string, unknown>).set) : undefined) ?? 'seed';
  type RawGroup = { key: string; name?: string; patterns?: string[]; description?: string; dreams: unknown[] };
  let rawGroups: RawGroup[];
  if (flat) {
    rawGroups = flat.map((d, i) => {
      const r = (d ?? {}) as Record<string, unknown>;
      const id = str(r.id) ?? (typeof r.id === 'number' ? String(r.id) : undefined) ?? String(i + 1);
      const pattern = Array.isArray(r.pattern) ? r.pattern.map(String) : str(r.pattern) ? [str(r.pattern)!] : undefined;
      return { key: id, dreams: [{ ...r, id }], ...(pattern ? { patterns: pattern } : {}) };
    });
  } else if (o && typeof o === 'object' && Array.isArray((o as Record<string, unknown>).groups)) {
    rawGroups = ((o as { groups: unknown[] }).groups).map((g, i) => {
      const r = (g ?? {}) as Record<string, unknown>;
      const key = str(r.key);
      if (!key) throw new Error(`group ${i + 1} needs "key"`);
      if (!Array.isArray(r.dreams) || r.dreams.length === 0) throw new Error(`group "${key}" needs "dreams", a non-empty list`);
      const patterns = Array.isArray(r.patterns) ? r.patterns.map(str).filter((p): p is string => !!p) : undefined;
      return { key, name: str(r.name), description: str(r.description), dreams: r.dreams, ...(patterns?.length ? { patterns } : {}) };
    });
  } else {
    throw new Error('a seed file is a list of dreams, an object with "dreams", or an object with "set" and "groups"');
  }
  if (rawGroups.length === 0) throw new Error('the seed file holds no dreams');
  const keys = new Set<string>();
  const ids = new Set<string>();
  const groups: SeedGroup[] = rawGroups.map((g) => {
    if (keys.has(g.key)) throw new Error(`group key "${g.key}" is used twice`);
    keys.add(g.key);
    const dreams = g.dreams.map((d, j): DreamRecord => {
      const x = (d ?? {}) as Record<string, unknown>;
      const text = str(x.text);
      if (!text) throw new Error(`group "${g.key}", dream ${j + 1} needs "text"`);
      const own = str(x.id) ?? (typeof x.id === 'number' ? String(x.id) : undefined) ?? `${g.key}.${j + 1}`;
      const id = `seed:${set}/${own}`;
      if (ids.has(id)) throw new Error(`seed dream id "${own}" is used twice`);
      ids.add(id);
      const sensitivity = str(x.sensitivity);
      return {
        id,
        text,
        fields: {
          source: 'seed',
          ...(str(x.title) ? { title: str(x.title) } : {}),
          ...(g.patterns?.[0] ? { pattern: g.patterns[0] } : {}),
          ...(sensitivity ? { sensitivity } : {}),
          ...(str(x.confidence) ? { confidence: str(x.confidence) } : {}),
          group: `${set}/${g.key}`,
          recordedAt,
        },
      };
    });
    return { id: `${set}/${g.key}`, ...(g.name ? { name: g.name } : {}), ...(g.description ? { description: g.description } : {}), dreams };
  });
  return { set, groups, records: groups.flatMap((g) => g.dreams) };
}

export function loadSeedFile(path: string): SeedSet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`can't read the seed file ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return parseSeedFile(parsed);
  } catch (error) {
    throw new Error(`the seed file ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A group's placed text: each dream with the undated label, then the group's line. */
export function seedGroupText(group: SeedGroup, labels: DreamLabels): string {
  return [...group.dreams.map((d) => `${labels.dream} ${d.text}`), ...(group.description ? [group.description] : [])].join('\n\n');
}

export const seedGroupSourceId = (group: SeedGroup): string => `seedgroup:${group.id}`;
