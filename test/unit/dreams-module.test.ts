import { afterEach, describe, expect, test } from 'bun:test';

import { join } from 'node:path';
import { storedInjectionMarkOf } from '@animalabs/agent-framework';
import { storedSourceSupported } from '../../src/shared/owner.js';
import { cleanup, makeWorld, toolCall, type World } from '../helpers/world.js';

const worlds: World[] = [];
afterEach(async () => { while (worlds.length) { const w = worlds.pop()!; await w.stop(); cleanup(w); } });
const world = async (o: Parameters<typeof makeWorld>[0]) => { const w = await makeWorld(o); worlds.push(w); return w; };

const placedDreams = (w: World, agent = 'prime') => w.rows(agent).filter((r) => r.participant === 'system_context:dreams');
const record = (text: string) => toolCall('dreams--record', { text, title: 'A dream' });

describe('R1-1: records live in the module log; only the placed copy enters history', () => {
  test('dreams--record appends a log record and places one labelled row', async () => {
    const w = await world({ config: { dreaming: false }, script: [record('I dream of a green door.'), 'Kept.', 'Hello.'] });
    await w.say('tell me a dream');
    await w.say('next');
    const recs = w.live.dreams!.records();
    expect(recs).toHaveLength(1);
    expect(recs[0]!.placedText).toMatch(/^\[dream · \d\d\.\d\d\] I dream of a green door\.$/);
    // No row of kind "dream", no <dream> wrapper: the only dream text in the window is the placed copy (and the tool call's own argument).
    const rows = w.rows();
    expect(rows.some((r) => r.metadata.kind === 'dream')).toBe(false);
    const placed = placedDreams(w);
    expect(placed).toHaveLength(1);
    expect(placed[0]!.text).toBe(recs[0]!.placedText!);
    // Placed once: further turns place nothing more.
    w.script.push('Again.');
    await w.say('more');
    expect(placedDreams(w)).toHaveLength(1);
  });

  test('Injection source marks, when present: the placed row\'s mark names the record (source id + revision)', async () => {
    const w = await world({ config: { dreaming: false }, script: [record('I dream of tides.'), 'Kept.', 'Hello.'] });
    await w.say('dream');
    await w.say('next');
    const mark = storedInjectionMarkOf(placedDreams(w)[0]!.metadata) as { source?: { id: string; revision?: string } } | undefined;
    if (storedSourceSupported) expect(mark?.source?.id).toBe(w.live.dreams!.records()[0]!.id);
    else expect(mark?.source).toBeUndefined();
  });
});

describe('R1-4: the primary owns the dreams', () => {
  test('another agent is shown nothing and may not call the tools', async () => {
    const w = await world({ config: { dreaming: false }, agents: ['prime', 'fork'], script: [record('I dream of bells.'), 'Kept.', 'Hello.'] });
    await w.say('dream');
    const m = w.live.dreams!;
    expect(m.owner.primary()).toBe('prime');
    expect(await m.gatherContext('fork')).toEqual([]);
    expect((await m.gatherContext('prime')).length).toBe(1);
    const refused = await m.handleToolCall({ id: 'x', name: 'record', input: { text: 'a fork dream' }, callerAgentName: 'fork' });
    expect(refused.success).toBe(false);
    expect(String(refused.error)).toContain('belongs to prime');
    const list = await m.handleToolCall({ id: 'y', name: 'list', input: {}, callerAgentName: 'fork' });
    expect(list.success).toBe(false);
    expect(m.records()).toHaveLength(1);
  });

  test('the config can name more agents', async () => {
    const w = await world({ config: { agents: ['fork'], dreaming: false }, agents: ['prime', 'fork'] });
    const r = await w.live.dreams!.handleToolCall({ id: 'x', name: 'record', input: { text: 'shared dream' }, callerAgentName: 'fork' });
    expect(r.success).toBe(true);
  });
});

describe('R1-5: a record follows the undo of the turn that made it', () => {
  test('undo removes the record and its placed copy; redo brings them back', async () => {
    const w = await world({ config: { dreaming: false }, script: [record('I dream of a lighthouse.'), 'Kept.'] });
    await w.say('dream');
    const m = w.live.dreams!;
    expect(m.records()).toHaveLength(1);
    expect(m.records()[0]!.anchor).toBeString();
    const undo = w.framework.undoLastTurn('prime');
    expect(undo.undone).toBe(true);
    expect(m.records()).toHaveLength(0);
    expect(await m.gatherContext('prime')).toEqual([]);
    w.framework.redo('prime');
    expect(m.records()).toHaveLength(1);
  });

  test('a placed copy retracted by an undo no longer counts as placed', async () => {
    const w = await world({ config: { dreaming: false }, script: [record('I dream of snow.'), 'Kept.', 'Hello.'] });
    await w.say('dream');
    await w.say('next'); // placed in this turn
    expect(placedDreams(w)).toHaveLength(1);
    w.framework.undoLastTurn('prime'); // the turn that placed it
    expect(w.live.dreams!.records()).toHaveLength(1); // the record's own turn stands
    expect((await w.live.dreams!.gatherContext('prime')).length).toBe(1); // so it is placed again
  });
});

describe('R1-16: gatherContext writes nothing', () => {
  test('repeated gathers leave the log and the store unchanged', async () => {
    const seed = join(process.cwd(), 'recipe', 'seed.example.json');
    const w = await world({ config: { seedFile: seed, dreaming: false } });
    const m = w.live.dreams!;
    const rowsBefore = w.rows().length;
    for (let i = 0; i < 3; i++) await m.gatherContext('prime');
    expect(w.rows().length).toBe(rowsBefore);
    expect(m.records()).toHaveLength(0);
  });
});

describe('R1-14: seeds are individual records; groups are presentation', () => {
  test('examples are single seed dreams; groups are placed one per gather', async () => {
    const seed = join(process.cwd(), 'recipe', 'seed.example.json');
    const w = await world({ config: { seedFile: seed }, script: ['Hello.', 'Hello.', 'Hello.'] });
    const m = w.live.dreams!;
    expect(m.seeds().map((s) => s.id)).toEqual(['seed:example/S1', 'seed:example/S2']);
    // The mock's passthrough-like strategy has no head stats: historyPastHead is false
    // until a compile; after turns, groups are placed at most one per gather.
    await w.say('one');
    await w.say('two');
    await w.say('three');
    const groups = placedDreams(w).filter((r) => r.text.startsWith('[dream] '));
    expect(groups.length).toBeGreaterThanOrEqual(1);
    for (const g of groups) expect(g.text.split('[dream] ').length - 1).toBe(1);
  });
});

describe('generation', () => {
  test('dreams--dream writes a simulation record from events, placed next turn', async () => {
    const w = await world({
      config: { dreaming: { minIntervalMinutes: 0 } },
      script: ['Sure.', toolCall('dreams--dream', { theme: 'release' }), 'Dreamt.', 'I dreamt of a corridor.'],
    });
    await w.say('the release slipped again, the meeting ran long');
    await w.say('dream about it');
    await w.say('what did you dream?');
    const recs = w.live.dreams!.records();
    expect(recs).toHaveLength(1);
    expect(recs[0]!.fields.source).toBe('simulation');
    expect(recs[0]!.fields.basedOn!.events.length).toBeGreaterThan(0);
    expect(recs[0]!.fields.sensitivity).toBe('private');
    expect(placedDreams(w)[0]!.text).toContain('I dream that the release notes are a corridor');
  });

  test('R1-12: a dream whose branch moved during the call is not written, and its tokens stay charged', async () => {
    let branch = 'b1';
    const w = await world({
      config: { dreaming: { minIntervalMinutes: 0 } },
      script: ['Sure.'],
      dreamer: () => { branch = 'b2'; return 'Title: T\n\nI dream of nothing in particular.'; },
    });
    await w.say('some events happened today');
    const m = w.live.dreams!;
    (m.host as unknown as { branch: () => string }).branch = () => branch;
    const out = await m.dream({}, 'tool');
    expect('refused' in out && out.refused).toContain('another branch');
    expect(m.records()).toHaveLength(0);
    expect(Number(m.stats()['budget used today'])).toBeGreaterThan(0);
  });

  test('R1-17: a failing retry keeps the first answer, marked cut', async () => {
    let calls = 0;
    const w = await world({
      config: { dreaming: { minIntervalMinutes: 0 } },
      script: ['Sure.'],
    });
    await w.say('some events happened today');
    const m = w.live.dreams!;
    const complete = async () => {
      calls++;
      if (calls === 1) return { content: [{ type: 'text', text: 'Title: Half\n\nI dream that the' }], stopReason: 'max_tokens', usage: { inputTokens: 10, outputTokens: 10 } };
      throw new Error('provider down');
    };
    (m as unknown as { opts: { complete: unknown } }).opts.complete = complete;
    const out = await m.dream({}, 'tool');
    expect('record' in out).toBe(true);
    if ('record' in out) {
      expect(out.record.fields.cut).toBe(true);
      expect(out.record.placedText).toEndWith('[the dream broke off]');
    }
    expect(calls).toBe(2);
  });

  test('R1-17: a trigger attempt refused for no events still holds the trigger off', async () => {
    const w = await world({ config: { dreaming: { trigger: { idleMinutes: 1 }, minIntervalMinutes: 5 } } });
    const m = w.live.dreams!;
    (m as unknown as { lastActivityAt: Date }).lastActivityAt = new Date(0);
    await m.checkTrigger();
    const first = m.stats()['last attempt'];
    expect(first).toBeString();
    await m.checkTrigger();
    expect(m.stats()['last attempt']).toBe(first);
  });
});

describe('R1-15: panels are operator-only', () => {
  test('one main-area tab, "Dreams", with no observerScope, data only', async () => {
    const w = await world({ config: { dreaming: false } });
    expect(w.panels.map((p) => [p.id, p.label])).toEqual([['dreams', 'Dreams']]);
    for (const p of w.panels) expect((p as Record<string, unknown>).observerScope).toBeUndefined();
    const data = w.panels[0]!.snapshot({ agentName: 'prime' }) as { sections: Array<{ kind: string }> };
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
  });

  test('without registerPanel (a host without extension panels) nothing is registered, one line says so, and the module runs', async () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
    let w: World;
    try {
      w = await world({ config: { dreaming: false }, registerPanel: false, script: [record('I dream of rain.'), 'ok'] });
    } finally {
      console.warn = warn;
    }
    expect(warned).toEqual(['[connectome-ext-dreams] this host has no extension panels (registerPanel); the Dreams tab is not shown']);
    expect(w.panels).toHaveLength(0);
    expect(w.live.panels).toEqual([]);
    await w.say('dream');
    expect(w.live.dreams!.records()).toHaveLength(1);
  });
});

