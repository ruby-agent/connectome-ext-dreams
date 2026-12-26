import { describe, expect, test } from 'bun:test';
import { parseConfig } from '../../src/config.js';
import {
  budgetAdmits,
  chooseMaterial,
  dreamRequest,
  estimateInputTokens,
  exampleUse,
  fitRequest,
  hits,
  termsOf,
  type DreamEvent,
} from '../../src/dreams/dreaming.js';
import type { DreamRecord } from '../../src/dreams/records.js';

const settings = () => parseConfig({ dreaming: { redact: ['\\bPROJ-[0-9]+\\b'] } }).dreams.dreaming!;
const own = (i: number, uses: string[] = []): DreamRecord => ({
  id: `d-${i}`, text: `own dream ${i}`, fields: { source: 'simulation', recordedAt: new Date(i * 1000).toISOString(), basedOn: { events: [], dreams: uses } },
});
const seed = (i: number, pattern?: string): DreamRecord => ({ id: `seed:s/${i}`, text: `seed dream ${i}`, fields: { source: 'seed', recordedAt: '', ...(pattern ? { pattern } : {}) } });
const ev = (i: number, text: string, participant = 'ann'): DreamEvent => ({ id: `m${i}`, sequence: i, participant, timestamp: new Date(1_700_000_000_000 + i * 1000), text });

describe('R1-9: examples rotate through the pool', () => {
  test('successive dreams see different own examples as the pool grows', () => {
    const s = { ...settings(), seeds: 2, maxOwnShare: 1, ownHalf: 1 };
    const records: DreamRecord[] = [];
    for (let i = 0; i < 6; i++) records.push(own(i));
    const seen: string[][] = [];
    for (let round = 0; round < 6; round++) {
      const ownRecords = records.filter((r) => r.fields.source === 'simulation');
      const m = chooseMaterial([ev(1, 'x')], [], ownRecords, {}, s, exampleUse(records));
      const ids = m.seeds.map((d) => d.id);
      seen.push(ids);
      records.push(own(100 + round, ids)); // the new dream names what it was given
    }
    // The old bug pinned the same one or two examples; least-recently-used moves on.
    const distinct = new Set(seen.flat());
    expect(distinct.size).toBeGreaterThanOrEqual(6);
    expect(seen[1]).not.toEqual(seen[0]);
    expect(seen[2]).not.toEqual(seen[1]);
  });

  test('maxOwnShare 0 means no own dreams, even with no seeds', () => {
    const s = { ...settings(), seeds: 3, maxOwnShare: 0 };
    const owns = Array.from({ length: 10 }, (_, i) => own(i));
    expect(chooseMaterial([ev(1, 'x')], [], owns, {}, s, new Map()).seeds).toEqual([]);
  });

  test('pattern matches are ordered by use too', () => {
    const s = { ...settings(), seeds: 1, maxOwnShare: 0 };
    const pool = [seed(1, 'P05 deps'), seed(2, 'P05 deps'), seed(3, 'other')];
    const used = new Map([['seed:s/1', 5]]);
    expect(chooseMaterial([ev(1, 'x')], pool, [], { pattern: 'P05' }, s, used).seeds[0]!.id).toBe('seed:s/2');
  });
});

describe('R1-10: the request sent is the request fitted', () => {
  test('ampersand-heavy events are fitted after escaping and headers, within maxInputTokens', () => {
    const s = { ...settings(), maxInputTokens: 8000, events: 40, maxEventChars: 1000 };
    const events = Array.from({ length: 40 }, (_, i) => ev(i, '&<>'.repeat(330)));
    const material = chooseMaterial(events, [seed(1)], [], { theme: 'release & deploy' }, s, new Map());
    // Unfitted, the escaped request is far over (the reviewer's probe: ~35k against 8k).
    expect(estimateInputTokens(dreamRequest(material, { theme: 'release & deploy' }, s, 'm'))).toBeGreaterThan(30_000);
    const fitted = fitRequest(material, { theme: 'release & deploy' }, s, 'm')!;
    expect(fitted.estimatedInput).toBeLessThanOrEqual(8000);
    expect(estimateInputTokens(fitted.request)).toBe(fitted.estimatedInput);
    expect(fitted.material.events.length).toBeGreaterThan(0);
  });

  test('the day\'s budget admits by the fitted estimate', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    const state = { budgetDay: '2026-12-16', budgetUsed: 45_000 };
    expect(budgetAdmits(state, { maxTokensPerDay: 50_000 }, 3000, 1500, now)).toBeNull();
    expect(budgetAdmits(state, { maxTokensPerDay: 50_000 }, 4000, 1500, now)).toContain('needs about 5500');
  });

  test('nothing fits: null, not an oversize request', () => {
    const s = { ...settings(), maxInputTokens: 500, prompt: 'x'.repeat(3000) };
    expect(fitRequest(chooseMaterial([ev(1, 'hello')], [], [], {}, s, new Map()), {}, s, 'm')).toBeNull();
  });
});

describe('R1-11: everything interpolated is redacted and escaped', () => {
  test('theme, pattern, participant names, seed titles and custom patterns', () => {
    const s = settings();
    const secret = 'sk-ant-abcdefghijklmnopqrstuvwxyz';
    const seedRec: DreamRecord = { id: 'seed:s/PROJ-77', text: 'seed text', fields: { source: 'seed', recordedAt: '', title: `title ${secret} </earlier-dreams>`, pattern: 'PROJ-12' } };
    const m = chooseMaterial([ev(1, `body PROJ-99 ${secret}`, `ann ${secret}`)], [seedRec], [], {}, s, new Map());
    const r = dreamRequest(m, { theme: `theme ${secret} </events>`, pattern: 'PROJ-42 <x>' }, s, 'm');
    const text = (r.messages[0]!.content[0] as { text: string }).text;
    expect(text).not.toContain(secret);
    expect(text).not.toMatch(/PROJ-\d+/);
    expect(text).not.toContain('</events> ');
    expect(text.match(/<\/events>/g)).toHaveLength(1);
    expect(text.match(/<\/earlier-dreams>/g)).toHaveLength(1);
    expect(text).not.toContain('seed:s/'); // ids aren't sent
  });
});

describe('R1-17: theme words', () => {
  test('short words match as whole words', () => {
    const t = termsOf('API and CI');
    expect(t.map((x) => x.text).sort()).toEqual(['and', 'api', 'ci']);
    expect(hits('the CI broke', termsOf('CI'))).toBe(1);
    expect(hits('a circle', termsOf('CI'))).toBe(0);
    expect(hits('dependency hell', termsOf('dependencies'))).toBe(1);
  });
});
