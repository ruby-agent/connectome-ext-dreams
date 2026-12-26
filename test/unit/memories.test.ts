import { describe, expect, test } from 'bun:test';
import { parseConfig } from '../../src/config.js';
import { admissibleMemories, leafIdsOf, type SummaryReader } from '../../src/dreams/memories.js';

const tree: Record<string, { id: string; level: number; sourceIds: string[]; content: string; witnessed?: boolean }> = {
  'L1-0': { id: 'L1-0', level: 1, sourceIds: ['m1', 'm2'], content: 'ops week' },
  'L1-1': { id: 'L1-1', level: 1, sourceIds: ['m3'], content: 'hr chat' },
  'L1-2': { id: 'L1-2', level: 1, sourceIds: ['m4'], content: 'more ops' },
  'L2-0': { id: 'L2-0', level: 2, sourceIds: ['L1-0', 'L1-2'], content: 'a month of ops' },
  'L1-3': { id: 'L1-3', level: 1, sourceIds: ['m9'], content: 'gone' },
};
const rows: Record<string, { metadata: Record<string, unknown> }> = {
  m1: { metadata: { channelId: 'team-ops' } },
  m2: { metadata: {} },
  m3: { metadata: { channelId: 'hr-private' } },
  m4: { metadata: { channelId: 'team-ops' } },
};
const reader: SummaryReader = {
  getSummariesInRange: () => Object.values(tree).map((s) => ({ id: s.id, level: s.level, content: s.content })),
  getSummary: (id) => tree[id] ?? null,
};
const read = (id: string) => rows[id] ?? null;
const general = new Set(['general']);

describe('R1-6: memory mode respects the channels', () => {
  test('a summary of an excluded channel is never offered; one of allowed channels is', () => {
    const s = parseConfig({ dreaming: { channels: ['team-*'], unchanneled: true, channelSensitivity: { 'team-ops': 'ops' } } }).dreams.dreaming!;
    const out = admissibleMemories(reader, read, s, general)!;
    const ids = out.map((m) => m.id);
    expect(ids).not.toContain('L1-1'); // hr-private
    expect(ids).not.toContain('L1-3'); // its message can't be read
    expect(ids).toContain('L2-0');
    const l2 = out.find((m) => m.id === 'L2-0')!;
    expect(l2.leafIds.sort()).toEqual(['m1', 'm2', 'm4']);
    expect(l2.sensitivities).toContain('ops');
  });

  test('top of tree only: an L1 under a listed L2 is not a second candidate', () => {
    const s = parseConfig({}).dreams.dreaming!;
    const ids = admissibleMemories(reader, read, s, general)!.map((m) => m.id);
    expect(ids).not.toContain('L1-0');
    expect(ids).not.toContain('L1-2');
  });

  test('without channels set, unchanneled rows are fine but unknown sources are not', () => {
    expect(leafIdsOf(reader, 'L2-0')).toEqual(['m1', 'm2', 'm4']);
    expect(leafIdsOf({ getSummary: () => null }, 'L9-9')).toBeNull();
  });
});
