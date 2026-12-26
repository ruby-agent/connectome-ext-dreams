/**
 * The package loaded by a real connectome-host through a recipe
 * `extensions` block, on a mocked model, through a whole scenario.
 *
 * The host is the one test/helpers/host-dir.ts names (HOST_DIR, or the one
 * scripts/link-host.sh recorded). Its own code builds everything the
 * extension touches: loadRecipe (resolving the extension path),
 * loadExtensions (calling `register`), the extension module from the
 * registry, buildFrameworkStrategy (with the recall rule as
 * `identityReminder`), buildFrameworkAgentConfig and the recipe's formatter
 * (anthropic-xml, so the scripted model can call tools). Run it against a
 * host with extension panels and against one without to see the panel degrade.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentFramework, storedInjectionMarkOf, type Module, type ModuleContext, type ProcessEvent } from '@animalabs/agent-framework';
import { Membrane, MockAdapter, type ProviderRequest } from '@animalabs/membrane';
import type { DreamsModule } from '../../src/dreams/module.js';
import { recallRule } from '../../src/recall.js';
import { storedSourceSupported } from '../../src/shared/owner.js';
import { EXT, hostDir } from '../helpers/host-dir.js';
import { DREAM_ANSWER, requestText, toolCall } from '../helpers/world.js';

const HOST = hostDir();
const MODEL = 'claude-opus-4-6';
const RULE = recallRule();

class Inbox implements Module {
  readonly name = 'inbox';
  async start(_ctx: ModuleContext) {}
  async stop() {}
  getTools() { return []; }
  async handleToolCall() { return { success: false, isError: true, error: 'no tools' }; }
  async onProcess(event: ProcessEvent) {
    if (event.type !== 'external-message') return {};
    const e = event as unknown as { content?: unknown };
    return { addMessages: [{ participant: 'user', content: [{ type: 'text' as const, text: String(e.content ?? '') }] }], requestInference: true };
  }
}

type Host = {
  loadRecipe: (p: string) => Promise<Record<string, unknown>>;
  loadExtensions: (r: unknown) => Promise<{ modules: Array<{ factory: (c: unknown) => Module; config: Record<string, unknown> }>; panels?: Map<string, unknown> }>;
  buildFrameworkStrategy: (r: unknown, m: string, tz: string, reg: unknown, agent: string) => unknown;
  buildFrameworkAgentConfig: (r: unknown, a: string, m: string, s: unknown) => Record<string, unknown>;
  recipeFormatter: (r: unknown, p: string, m: string) => unknown;
  readPanelSnapshot?: (p: unknown, c: { agentName: string }) => Promise<{ data?: { sections: unknown[] }; error?: string }>;
};

let host: Host;
let dir: string;
let framework: AgentFramework;
let registry: Awaited<ReturnType<Host['loadExtensions']>>;
let extModules: Module[];
const script: string[] = [];
const agentRequests: ProviderRequest[] = [];
const compressionRequests: ProviderRequest[] = [];
const dreamRequests: ProviderRequest[] = [];
let summaries = 0;

const say = async (content: string) => {
  framework.pushEvent({ type: 'external-message', source: 'test', content } as unknown as ProcessEvent);
  await framework.runUntilIdle();
};
const window = () => framework.getAgent('agent')!.getContextManager().getAllMessages();
const textOf = (m: { content: unknown }) => (m.content as Array<{ type: string; text?: string }>).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n');
const dreamsMod = () => extModules.find((m) => m.name === 'dreams') as unknown as DreamsModule;

beforeAll(async () => {
  host = {
    ...(await import(join(HOST, 'src', 'recipe.ts'))),
    ...(await import(join(HOST, 'src', 'extensions.ts'))),
    ...(await import(join(HOST, 'src', 'framework-strategy.ts'))),
    ...(await import(join(HOST, 'src', 'framework-agent-config.ts'))),
    ...(await import(join(HOST, 'src', 'recipe-formatter.ts'))),
  } as Host;
  try {
    host.readPanelSnapshot = (await import(join(HOST, 'src', 'extension-panels.ts'))).readPanelSnapshot;
  } catch {
    // a host without extension panels
  }
  dir = mkdtempSync(join(tmpdir(), 'cxdreams-host-'));
  const recipePath = join(dir, 'recipe.json');
  writeFileSync(recipePath, JSON.stringify({
    name: 'dreams integration',
    agent: {
      name: 'agent', provider: 'mock', model: MODEL, formatter: 'anthropic-xml', systemPrompt: 'You are the agent.',
      strategy: { type: 'autobiographical', targetChunkTokens: 100, recentWindowTokens: 200, headWindowTokens: 0, mergeThreshold: 3, compressionSlackRatio: 0.1, identityReminder: RULE },
    },
    extensions: {
      dreams: { kind: 'module', path: EXT, config: { dreaming: { minIntervalMinutes: 0 } } },
    },
  }));
  const recipe = await host.loadRecipe(recipePath);
  registry = await host.loadExtensions(recipe);
  const storePath = join(dir, 'store');
  extModules = registry.modules.map((e) => e.factory({ timeZone: 'UTC', storePath, model: MODEL, config: e.config }));
  const strategy = host.buildFrameworkStrategy(recipe, MODEL, 'UTC', registry, 'agent');
  const agentConfig = host.buildFrameworkAgentConfig(recipe, 'agent', MODEL, strategy);
  const adapter = new MockAdapter({
    streamChunkDelayMs: 0,
    completeDelayMs: 0,
    responseGenerator: (r) => {
      const text = requestText(r);
      if (text.includes('You are the agent\'s dreams')) { dreamRequests.push(r); return DREAM_ANSWER; }
      if (text.includes(RULE)) { compressionRequests.push(r); return `In this stretch I talked about deploys. ${text.includes('[dream · ') ? 'I also dreamt of a corridor of release notes (a dream, not an event).' : ''} (summary ${++summaries})`; }
      agentRequests.push(r);
      return script.shift() ?? 'Okay.';
    },
  });
  framework = await AgentFramework.create({
    storePath,
    membrane: new Membrane(adapter, { formatter: host.recipeFormatter(recipe, 'mock', MODEL) as never }),
    agents: [agentConfig as never],
    modules: [new Inbox(), ...extModules],
  });
  for (const m of extModules) (m as unknown as { setFramework?: (f: unknown) => void }).setFramework?.(framework);
  await framework.start();
}, 30_000);

afterAll(async () => {
  await framework?.stop().catch(() => {});
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe(`connectome-host at ${HOST}`, () => {
  test('the recipe extensions block loads the package; the panel seam is used only where the host has it', () => {
    expect(extModules.map((m) => m.name)).toEqual(['dreams']);
    const hasS3 = registry.panels instanceof Map;
    if (hasS3) expect([...registry.panels!.keys()]).toEqual(['dreams']);
    else expect(registry.panels).toBeUndefined();
    console.log(`[integration] host=${HOST} registerPanel=${hasS3} sourceMarks=${storedSourceSupported}`);
  });

  test('dream: events → dreams--dream → placed in history with its source → recalled in a later turn', async () => {
    script.push('Noted.');
    await say('The deploy failed twice today; the CI runner ran out of disk and the release meeting ran long.');
    script.push(toolCall('dreams--dream', { theme: 'deploy' }), 'I had a dream.');
    await say('Dream about the deploy, please.');
    expect(dreamRequests).toHaveLength(1);
    const dreamPrompt = requestText(dreamRequests[0]!);
    expect(dreamPrompt).toContain('ran out of disk');
    const [rec] = dreamsMod().records();
    expect(rec!.fields.source).toBe('simulation');

    script.push('I dreamt the release notes were a corridor.');
    await say('What did you dream?');
    const placed = window().filter((m) => m.participant === 'system_context:dreams');
    expect(placed).toHaveLength(1);
    expect(textOf(placed[0]!)).toBe(rec!.placedText!);
    expect(textOf(placed[0]!)).toMatch(/^\[dream · \d\d\.\d\d\] I dream that the release notes are a corridor/);
    const mark = storedInjectionMarkOf(placed[0]!.metadata) as { source?: { id: string } } | undefined;
    if (storedSourceSupported) expect(mark?.source?.id).toBe(rec!.id);
    else expect(mark?.source).toBeUndefined();
    // The later turn's request carries the labelled dream.
    expect(requestText(agentRequests.at(-1)!)).toContain(rec!.placedText!);
    // No raw dream row anywhere in the window.
    expect(window().some((m) => (m.metadata as Record<string, unknown> | undefined)?.kind === 'dream')).toBe(false);
  }, 30_000);

  test('undo: undoing the turn that recorded a dream removes the record; the generated dream stays', async () => {
    script.push(toolCall('dreams--record', { text: 'I dream of a lighthouse made of tickets.' }), 'Kept.');
    await say('I want to tell you a dream I had.');
    expect(dreamsMod().records().map((r) => r.text)).toContain('I dream of a lighthouse made of tickets.');
    framework.undoLastTurn('agent');
    expect(dreamsMod().records().map((r) => r.text)).not.toContain('I dream of a lighthouse made of tickets.');
    expect(dreamsMod().records()).toHaveLength(1);
  }, 30_000);

  test('branch: a rollback takes the log back with the conversation; switching back restores it', async () => {
    const userRows = window().filter((m) => m.participant === 'user');
    const target = userRows.find((m) => textOf(m).startsWith('Dream about the deploy'))!;
    const rolled = await (framework as unknown as { rollbackToMessage: (a: string, o: { messageId: string }) => Promise<{ sourceBranch: string }> })
      .rollbackToMessage('agent', { messageId: target.id });
    expect(dreamsMod().records()).toHaveLength(0); // the dream came after the target
    await framework.switchBranch(rolled.sourceBranch);
    expect(dreamsMod().records()).toHaveLength(1);
  }, 30_000);

  test('compression sees the label and the recall rule', async () => {
    for (let i = 0; i < 14; i++) {
      script.push(`reply ${i}. ${'word '.repeat(40)}`);
      await say(`ask ${i}. ${'word '.repeat(40)}`);
    }
    const cm = framework.getAgent('agent')!.getContextManager() as unknown as { tick?: () => Promise<unknown> };
    for (let t = 0; t < 20 && compressionRequests.length === 0; t++) await cm.tick?.();
    expect(compressionRequests.length).toBeGreaterThan(0);
    const withDream = compressionRequests.filter((r) => requestText(r).includes('[dream · '));
    expect(withDream.length).toBeGreaterThan(0);
    for (const r of compressionRequests) expect(requestText(r)).toContain(RULE);
  }, 60_000);

  test('panel: a data-only snapshot where the host has extension panels', async () => {
    if (!(registry.panels instanceof Map) || !host.readPanelSnapshot) {
      expect(registry.panels).toBeUndefined();
      return;
    }
    const snap = await host.readPanelSnapshot(registry.panels.get('dreams'), { agentName: 'agent' });
    expect(snap.error).toBeUndefined();
    expect(snap.data!.sections.length).toBeGreaterThan(1);
    expect(JSON.stringify(snap.data)).toContain('I dream that the release notes are a corridor');
    expect((registry.panels.get('dreams') as { label?: string; observerScope?: string }).label).toBe('Dreams');
    expect((registry.panels.get('dreams') as { observerScope?: string }).observerScope).toBeUndefined();
  });
});
