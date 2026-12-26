/**
 * DreamsModule: the agent's dreams, as an extension module.
 *
 * Records are entries of this module's log (R1-1): `dreams--record` (a
 * dream the agent tells), `dreams--dream` and the trigger (generated,
 * dreaming.ts) append one each. Nothing is written to the conversation but
 * the placed copy: each dream once, as a stored `afterUser` injection in the
 * owner's history, labelled ("[dream · DD.MM] …"), carrying
 * `metadata.source = { id, revision }` so agent-framework with injection source marks keeps the
 * reference in the row's mark. A placed copy is found by that id, or on a
 * framework without injection source marks by its exact text.
 *
 * Owner only (R1-4): placed rows go to the primary (and the config's
 * `agents`), and only they may call the tools. A record follows its turn's
 * undo (R1-5, owner.ts). gatherContext reads and writes nothing else
 * (R1-16): it is safe under a preview.
 */
import type {
  EventResponse,
  Module,
  ModuleContext,
  ModuleContextInjection,
  ProcessEvent,
  ProcessState,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from '@animalabs/agent-framework';
import type { NormalizedRequest, NormalizedResponse } from '@animalabs/membrane';
import * as agentFramework from '@animalabs/agent-framework';
import type { DreamsConfig } from '../config.js';
import { DREAMS_LOG, DREAMS_MODULE, DREAMS_NAMESPACE, LOG_TAG } from '../names.js';
import { HostLink, type Complete } from '../shared/host.js';
import { anchorOf, Anchors, Owner, placedRows, statusOf, storedSourceSupported, type PlacedRow } from '../shared/owner.js';
import { errorText, str } from '../shared/util.js';
import {
  budgetAdmits,
  budgetDay,
  chooseMaterial,
  dreamEventsOf,
  dreamRefusal,
  dreamSensitivities,
  exampleUse,
  fitRequest,
  parseDream,
  redactSecrets,
  triggerDue,
  usedToday,
  type DreamAsk,
  type DreamingSettings,
  type DreamMemory,
  type RecordRow,
  type RowWindowStatus,
} from './dreaming.js';
import { admissibleMemories, chooseMemory, RECENT_MEMORIES } from './memories.js';
import {
  DREAM_MODES,
  kindsOf,
  newDreamId,
  placedTextOf,
  sourceOf,
  type DreamFields,
  type DreamLogEntry,
  type DreamMode,
  type DreamRecord,
  type DreamTrigger,
} from './records.js';
import { seedGroupSourceId, seedGroupText, type SeedGroup } from './seeds.js';
import { SpendLedger } from './spend.js';

const markOf = (agentFramework as unknown as { storedInjectionMarkOf: (m: unknown) => unknown }).storedInjectionMarkOf;

const NEW_EVENT_TYPES = new Set(['external-message', 'api:message', 'mcpl:channel-incoming', 'mcpl:push-event']);
const ACTIVITY_TYPES = new Set([...NEW_EVENT_TYPES, 'tool-call', 'inference-request', 'api:inference-request']);

export interface DreamsModuleOptions {
  config: DreamsConfig;
  primaryAgent?: string;
  agents: string[];
  timeZone: string;
  storePath?: string;
  /** The model that dreams when dreaming.model isn't set: the agent's. */
  model?: string;
  now?: () => Date;
  random?: () => number;
  /** Tests: the model call, in place of the framework's membrane. */
  complete?: Complete;
}

export type DreamOutcome =
  | { refused: string }
  | { record: DreamRecord; tokens: number };

/** One dream as the panel and dreams--list show it. */
export interface DreamView {
  id: string;
  source: string;
  title: string | null;
  pattern: string | null;
  recordedAt: string;
  mode: string | null;
  trigger: string | null;
  sensitivity: string[];
  cut: boolean;
  periphery: boolean;
  placed: 'placed' | 'pending' | 'waiting-for-head';
  basedOn: { events: number; dreams: number } | null;
  text: string;
}

export class DreamsModule implements Module {
  readonly name = DREAMS_MODULE;
  readonly host: HostLink;
  readonly owner: Owner;
  private readonly cfg: DreamsConfig;
  private readonly opts: DreamsModuleOptions;
  private readonly now: () => Date;
  private readonly ledger: SpendLedger;
  private ctx: ModuleContext | null = null;
  private readonly anchors = new Anchors();
  private generating: Promise<DreamOutcome> | null = null;
  private inflight: AbortController | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastActivityAt = new Date(0);

  constructor(opts: DreamsModuleOptions) {
    this.opts = opts;
    this.cfg = opts.config;
    this.now = opts.now ?? (() => new Date());
    this.host = new HostLink(opts.primaryAgent);
    this.owner = new Owner(this.host, opts.agents);
    this.ledger = SpendLedger.beside(opts.storePath, opts.config.spendFile);
  }

  /** Called by connectome-host after it creates the framework. */
  setFramework(framework: unknown): void {
    this.host.setFramework(framework);
  }

  get dreaming(): DreamingSettings | null {
    return this.cfg.dreaming;
  }

  get spendFile(): string | undefined {
    return this.ledger.path;
  }

  async start(ctx: ModuleContext): Promise<void> {
    this.ctx = ctx;
    ctx.registerLogState(DREAMS_LOG);
    // The trigger's idle time runs from the record's newest row, not from
    // this start, so a restart doesn't reset it (R1-17).
    this.lastActivityAt = this.newestRowAt(ctx) ?? this.now();
    const trigger = this.cfg.dreaming?.trigger;
    if (trigger) {
      this.timer = setInterval(() => { void this.checkTrigger(); }, this.cfg.dreaming!.checkEveryMs);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.inflight?.abort(new Error('the dreams module is stopping'));
    await this.generating?.catch(() => undefined);
    this.ctx = null;
  }

  // -------------------------------------------------------------------------
  // Records

  /** The written records as the log holds them on this branch, those of an undone turn left out (R1-5). */
  records(ctx: ModuleContext | null = this.ctx): DreamRecord[] {
    if (!ctx) return [];
    const primary = this.owner.primary();
    return ctx.getLog<DreamLogEntry>(DREAMS_LOG)
      .filter((e) => e && e.op === 'dream' && e.record)
      .map((e) => e.record)
      .filter((r) => !this.anchors.undone(ctx, r.anchor, primary));
  }

  seeds(): DreamRecord[] {
    return this.cfg.seed?.records ?? [];
  }

  // -------------------------------------------------------------------------
  // Placement

  private livePlaced(ctx: ModuleContext, agentName: string): PlacedRow[] {
    return placedRows(ctx, DREAMS_NAMESPACE, agentName).filter((r) => r.status !== 'undone' && r.status !== 'absent');
  }

  private isPlaced(rows: ReadonlyArray<PlacedRow>, id: string, text: string): boolean {
    return rows.some((r) => r.source?.id === id || r.text === text);
  }

  /**
   * What to place in an agent's history now: the seed groups first, once
   * its history is past the head (at most seedGroupsPerTurn per gather),
   * then every written record not yet placed. A copy retracted by an undo
   * doesn't count as placed, so it is placed again.
   */
  pending(ctx: ModuleContext, agentName: string): Array<{ id: string; text: string; seedGroup?: SeedGroup }> {
    const placed = this.livePlaced(ctx, agentName);
    const out: Array<{ id: string; text: string; seedGroup?: SeedGroup }> = [];
    const groups = this.cfg.seed?.groups ?? [];
    if (groups.length) {
      const waiting = groups
        .map((g) => ({ id: seedGroupSourceId(g), text: seedGroupText(g, this.cfg.labels), seedGroup: g }))
        .filter((g) => !this.isPlaced(placed, g.id, g.text));
      if (waiting.length && this.host.historyPastHead(agentName) !== false) out.push(...waiting.slice(0, this.cfg.seedGroupsPerTurn));
    }
    for (const r of this.records(ctx)) {
      const text = r.placedText ?? placedTextOf(r.text, r.fields, this.cfg.labels, this.opts.timeZone);
      if (!this.isPlaced(placed, r.id, text)) out.push({ id: r.id, text });
    }
    return out;
  }

  async gatherContext(agentName: string): Promise<ModuleContextInjection[]> {
    const ctx = this.ctx;
    if (!ctx || !this.owner.owns(agentName)) return [];
    try {
      return this.pending(ctx, agentName).map((p) => ({
        namespace: DREAMS_NAMESPACE,
        position: 'afterUser' as const,
        content: [{ type: 'text' as const, text: p.text }],
        metadata: { source: sourceOf(p.id, p.text) },
      }));
    } catch (error) {
      console.error(`${LOG_TAG} couldn't place the dreams: ${errorText(error)}`);
      return [];
    }
  }

  // -------------------------------------------------------------------------
  // Tools

  getTools(): ToolDefinition[] {
    const tools: ToolDefinition[] = [{
      name: 'record',
      description:
        'Write down a dream you had: a scene you dreamt, not an event. It is kept apart from your record of events and ' +
        `placed once in your history, labelled as a dream (${this.cfg.labels.datedDream.replace('{date}', 'DD.MM')}), at your next turn. ` +
        'source: "night" for a night-time dream, "other" for anything else.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: `The dream, as you would tell it (at most ${this.cfg.maxDreamChars} characters).` },
          title: { type: 'string', description: 'A short title.' },
          source: { type: 'string', enum: ['night', 'other'], description: 'Default "night".' },
          pattern: { type: 'string', description: 'What the dream is about, if you name it.' },
          sensitivity: { type: 'string', description: 'Who it may be discussed with, as your earlier dreams mark it.' },
          confidence: { type: 'string', description: 'How close to what happened it is.' },
        },
        required: ['text'],
      },
    }, {
      name: 'list',
      description: 'List your dreams, newest first: the ones you started with and those written since, with their labels and whether each is placed in your history yet.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'How many, newest first. Default 20.' },
          full: { type: 'boolean', description: 'Give each dream\'s whole text. Default false: the first 300 characters.' },
        },
      },
    }];
    const d = this.cfg.dreaming;
    if (d) {
      tools.push({
        name: 'dream',
        description:
          'Dream now, over a theme or a pattern you choose, or over what has been happening. The dream is generated apart ' +
          'from this conversation, from real events of your record (or one of your compressed memories) and a few of your ' +
          'earlier dreams, and placed in your history, labelled as a dream, at your next turn. ' +
          (d.minIntervalMinutes > 0 ? `At most one generated dream per ${d.minIntervalMinutes} min. ` : '') +
          `Within a daily budget of ${d.maxTokensPerDay} tokens.`,
        inputSchema: {
          type: 'object',
          properties: {
            theme: { type: 'string', description: 'What to dream over: a question, a worry, a thread of events.' },
            pattern: { type: 'string', description: 'A pattern, as your dreams name them.' },
            mode: {
              type: 'string',
              enum: [...DREAM_MODES],
              description: '"window" (default): from recent events. "memory": around one of your older compressed memories, chosen at random.',
            },
          },
        },
      });
    }
    return tools;
  }

  async handleToolCall(call: ToolCall): Promise<ToolResult> {
    const ctx = this.ctx;
    if (!ctx) return { success: false, isError: true, error: 'The dreams module is not running, so nothing was done.' };
    if (!['record', 'dream', 'list'].includes(call.name) || (call.name === 'dream' && !this.cfg.dreaming)) {
      return { success: false, isError: true, error: `No tool ${DREAMS_MODULE}--${call.name}.` };
    }
    const refusal = this.owner.refusal(call);
    if (refusal) return { success: false, isError: true, error: `Nothing was done: ${refusal}.` };
    const input = (call.input ?? {}) as Record<string, unknown>;
    if (call.name === 'list') return this.listTool(ctx, input);
    if (call.name === 'dream') {
      const mode = str(input.mode);
      if (mode !== undefined && !(DREAM_MODES as readonly string[]).includes(mode)) {
        return { success: false, isError: true, error: `No dream now: "mode" is ${DREAM_MODES.map((m) => `"${m}"`).join(' or ')}.` };
      }
      const outcome = await this.dream(
        { theme: str(input.theme), pattern: str(input.pattern), ...(mode ? { mode: mode as DreamMode } : {}) },
        'tool',
        anchorOf(call),
      );
      if ('refused' in outcome) return { success: false, isError: true, error: `No dream now: ${outcome.refused}.` };
      const f = outcome.record.fields;
      return {
        success: true,
        data: {
          dreamt: true,
          id: outcome.record.id,
          title: f.title,
          pattern: f.pattern,
          mode: f.mode,
          ...(f.cut ? { cut: true } : {}),
          basedOn: { events: f.basedOn?.events.length ?? 0, dreams: f.basedOn?.dreams.length ?? 0 },
          tokens: outcome.tokens,
          note: 'It is placed in your history, labelled as a dream, at your next turn.',
        },
      };
    }
    // record
    const text = str(input.text);
    if (!text) return { success: false, isError: true, error: 'Nothing was written: "text" is required.' };
    if (text.length > this.cfg.maxDreamChars) {
      return { success: false, isError: true, error: `Nothing was written: the dream is ${text.length} characters, over the ${this.cfg.maxDreamChars} allowed; tell it shorter.` };
    }
    const source = input.source === undefined ? 'night' : input.source;
    if (source !== 'night' && source !== 'other') {
      return { success: false, isError: true, error: 'Nothing was written: "source" is "night" or "other".' };
    }
    const record = this.write(ctx, text, {
      source,
      ...(str(input.title) ? { title: str(input.title) } : {}),
      ...(str(input.pattern) ? { pattern: str(input.pattern) } : {}),
      ...(str(input.sensitivity) ? { sensitivity: str(input.sensitivity) } : {}),
      ...(str(input.confidence) ? { confidence: str(input.confidence) } : {}),
    }, anchorOf(call));
    return {
      success: true,
      data: {
        recorded: true,
        id: record.id,
        // The text was this call's argument; the answer beside it says it is a dream, for compression too.
        dream: `${record.placedText}`,
        note: 'Kept as a dream, not an event. It is placed in your history, labelled, at your next turn.',
      },
    };
  }

  private listTool(ctx: ModuleContext, input: Record<string, unknown>): ToolResult {
    const limit = typeof input.limit === 'number' && input.limit > 0 ? Math.floor(input.limit) : 20;
    const full = input.full === true;
    const views = this.views(ctx).slice(0, limit);
    return {
      success: true,
      data: {
        dreams: views.map((v) => ({
          id: v.id, source: v.source, title: v.title, recordedAt: v.recordedAt, placed: v.placed,
          text: full ? v.text : v.text.length > 300 ? `${v.text.slice(0, 300)}…` : v.text,
        })),
        note: 'These are dreams, not events.',
      },
    };
  }

  /** The one place a record is written. */
  private write(ctx: ModuleContext, text: string, fields: Omit<DreamFields, 'recordedAt'>, anchor: string | undefined): DreamRecord {
    const now = this.now();
    const full: DreamFields = { ...fields, recordedAt: now.toISOString() } as DreamFields;
    const record: DreamRecord = {
      id: newDreamId(now, text),
      text: text.trim(),
      fields: full,
      placedText: placedTextOf(text, full, this.cfg.labels, this.opts.timeZone),
      ...(anchor ? { anchor } : {}),
      ...(this.host.branch() ? { branch: this.host.branch() } : {}),
    };
    ctx.appendToLog<DreamLogEntry>(DREAMS_LOG, { op: 'dream', at: full.recordedAt, record });
    return record;
  }

  // -------------------------------------------------------------------------
  // Generation

  private newestRowAt(ctx: ModuleContext): Date | undefined {
    try {
      const primary = this.owner.primary();
      const { messages } = ctx.queryMessages({ limit: 1, reverse: true } as Parameters<ModuleContext['queryMessages']>[0], primary ? { forAgent: primary } : undefined);
      const newest = [...messages].sort((a, b) => b.sequence - a.sequence)[0];
      return newest ? new Date(newest.timestamp as unknown as string | number | Date) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The rows a window dream may be drawn from: the owner's view of the newest scanRows rows (as #785 read it). */
  eventsToDreamFrom(ctx: ModuleContext, settings: DreamingSettings): ReturnType<typeof dreamEventsOf> {
    const primary = this.owner.primary();
    const opts = primary ? { forAgent: primary } : undefined;
    const { messages } = ctx.queryMessages({ limit: settings.scanRows, reverse: true } as Parameters<ModuleContext['queryMessages']>[0], opts);
    // A framework whose query ignores limit/reverse gives every row: cut here.
    const newest = [...messages].sort((a, b) => b.sequence - a.sequence).slice(0, settings.scanRows);
    const keeps = (m: (typeof newest)[number]) => {
      if (!ctx.viewKeeps) return true;
      try {
        return ctx.viewKeeps(m, opts);
      } catch {
        return false;
      }
    };
    const tunedOut = (m: (typeof newest)[number]) => !!(m.metadata as Record<string, unknown> | undefined)?.tuneOut;
    const withoutTuneOut = (m: (typeof newest)[number]) => {
      const { tuneOut: _stamp, ...metadata } = (m.metadata ?? {}) as Record<string, unknown>;
      return { ...m, metadata } as typeof m;
    };
    const kept = newest.filter((m) => (settings.includeTunedOut && tunedOut(m) ? keeps(withoutTuneOut(m)) : keeps(m)));
    const status = ctx.windowStatusOf ? (id: string) => statusOf(ctx, id, primary) as RowWindowStatus | undefined : undefined;
    return dreamEventsOf(kept as unknown as RecordRow[], settings, markOf, status);
  }

  private memories(ctx: ModuleContext, settings: DreamingSettings): DreamMemory[] | undefined {
    const general = new Set(this.cfg.generalSensitivities.map((k) => k.toLowerCase()));
    const primary = this.owner.primary();
    return admissibleMemories(this.host.contextManager(primary), (id) => ctx.getMessage(id), settings, general);
  }

  /**
   * Generate a dream and write it. Refused while another is in flight,
   * within minIntervalMinutes of the last written one, or when the fitted
   * request doesn't fit what is left of the day's budget. The branch and
   * the log are captured before the model call and checked after it
   * (R1-12): a dream whose branch moved while it was dreamt is not written,
   * and its tokens stay charged (the ledger doesn't rewind).
   */
  async dream(ask: DreamAsk, trigger: DreamTrigger, anchor?: string): Promise<DreamOutcome> {
    const ctx = this.ctx;
    const settings = this.cfg.dreaming;
    const complete = this.opts.complete ?? this.host.complete();
    if (!ctx || !settings) return { refused: 'dreaming is not running' };
    if (!complete) return { refused: 'the host has given no model to dream with yet' };
    if (this.generating) return { refused: 'a dream is being generated already' };
    const run = this.generate(ctx, settings, complete, ask, trigger, anchor);
    this.generating = run;
    try {
      return await run;
    } catch (error) {
      console.error(`${LOG_TAG} the dream call failed: ${errorText(error)}`);
      return { refused: `the dream call failed (${errorText(error)})` };
    } finally {
      this.generating = null;
    }
  }

  private async generate(
    ctx: ModuleContext,
    settings: DreamingSettings,
    complete: Complete,
    ask: DreamAsk,
    trigger: DreamTrigger,
    anchor: string | undefined,
  ): Promise<DreamOutcome> {
    const now = this.now();
    const refusal = dreamRefusal(this.ledger.read(), settings, now);
    if (refusal) return { refused: refusal };
    const model = settings.model ?? this.opts.model;
    if (!model) return { refused: 'no model to dream with (dreaming.model)' };
    const mode: DreamMode = ask.mode ?? 'window';
    const records = this.records(ctx);
    const own = records.filter((r) => r.fields.source === 'simulation');
    const examplePool = [...this.seeds(), ...records.filter((r) => r.fields.source !== 'simulation')];

    let memory: DreamMemory | undefined;
    if (mode === 'memory') {
      let memories: DreamMemory[] | undefined;
      try {
        memories = this.memories(ctx, settings);
      } catch (error) {
        return { refused: `the compressed memories can't be read now (${errorText(error)})` };
      }
      const recent = records.map((r) => r.fields.memory?.id).filter((x): x is string => !!x).slice(-RECENT_MEMORIES);
      memory = chooseMemory(memories ?? [], recent, this.opts.random) ?? undefined;
      if (!memory) {
        return { refused: 'a dream of mode "memory" needs a compressed memory whose every message the dreaming channels admit, and there is none yet; mode "window" dreams from recent events' };
      }
    }
    const events = memory ? [] : this.eventsToDreamFrom(ctx, settings);
    if (!memory && events.length === 0) return { refused: 'the record has no events to dream from yet' };
    const material = chooseMaterial(events, examplePool, own, ask, settings, exampleUse(records), memory);
    const fitted = fitRequest(material, ask, settings, model);
    if (!fitted) return { refused: `the request doesn't fit maxInputTokens (${settings.maxInputTokens}) with any material` };
    const admits = budgetAdmits(this.ledger.read(), settings, fitted.estimatedInput, settings.maxOutputTokens, now);
    if (admits) return { refused: admits };

    // Captured before the call (R1-12).
    const branchBefore = this.host.branch();
    const logBefore = ctx.getLog<DreamLogEntry>(DREAMS_LOG);
    const lastBefore = logBefore.length ? JSON.stringify(logBefore[logBefore.length - 1]) : undefined;

    const day = budgetDay(now);
    const base = usedToday(this.ledger.read(), now);
    let spent = 0;
    const charge = (reserve: number) => this.ledger.update((s) => ({
      ...s, lastAttemptAt: now.toISOString(), budgetDay: day, budgetUsed: base + spent + reserve,
    }));
    const call = async (maxTokens: number): Promise<NormalizedResponse> => {
      const asked = { ...fitted.request, config: { ...fitted.request.config, maxTokens } } as NormalizedRequest;
      charge(fitted.estimatedInput + maxTokens);
      try {
        const response = await this.callWithTimeout(complete, asked, settings.timeoutMs);
        spent += (response.usage?.inputTokens ?? fitted.estimatedInput) + (response.usage?.outputTokens ?? maxTokens);
        charge(0);
        return response;
      } catch (error) {
        spent += fitted.estimatedInput;
        charge(0);
        throw error;
      }
    };

    let response = await call(settings.maxOutputTokens);
    let cut: { stopReason: string } | undefined;
    if (response.stopReason === 'max_tokens') {
      cut = { stopReason: 'max_tokens' };
      // The ledger already holds the first call's spend.
      const room = settings.retryOutputTokens > 0
        && !budgetAdmits(this.ledger.read(), settings, fitted.estimatedInput, settings.retryOutputTokens, now);
      if (room) {
        try {
          const retry = await call(settings.retryOutputTokens);
          response = retry;
          cut = retry.stopReason === 'max_tokens' ? { stopReason: 'max_tokens' } : undefined;
        } catch (error) {
          // R1-17: the retry failed; the first answer is kept, as cut.
          console.error(`${LOG_TAG} the retry of a cut-off dream failed (${errorText(error)}); the first answer is kept, marked cut`);
        }
      }
    }

    // R1-12: written only to the branch it was dreamt on.
    const logAfter = ctx.getLog<DreamLogEntry>(DREAMS_LOG);
    const stillExtends = logAfter.length >= logBefore.length
      && (logBefore.length === 0 || JSON.stringify(logAfter[logBefore.length - 1]) === lastBefore);
    if (this.host.branch() !== branchBefore || !stillExtends) {
      return { refused: 'the conversation moved to another branch (or was rolled back) while dreaming, so the dream was not written; its tokens stay charged' };
    }
    if (this.ctx !== ctx) return { refused: 'the dreams module stopped while dreaming' };

    const answer = response.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join('');
    const parsed = parseDream(redactSecrets(answer, settings.redact, settings.labels.redacted), settings.labels);
    if (!parsed) return { refused: 'the dreamer answered with no dream' };

    const general = new Set(this.cfg.generalSensitivities.map((k) => k.toLowerCase()));
    const m = fitted.material;
    const sensitive = [...new Set([
      ...dreamSensitivities(m.events, settings, general),
      ...(m.memory?.sensitivities ?? []),
      ...m.seeds.flatMap((d) => kindsOf(d.fields.sensitivity)),
    ])].filter((k) => !general.has(k.toLowerCase()));
    const periphery = m.events.some((e) => e.periphery);
    const fields: Omit<DreamFields, 'recordedAt'> = {
      source: 'simulation',
      ...(parsed.title ? { title: parsed.title } : {}),
      ...(parsed.pattern ?? ask.pattern ? { pattern: parsed.pattern ?? ask.pattern } : {}),
      ...(sensitive.length ? { sensitivity: sensitive.join('; ') } : {}),
      basedOn: {
        events: m.events.map((e) => ({ messageId: e.id, sequence: e.sequence, ...(e.periphery ? { periphery: true as const } : {}) })),
        dreams: m.seeds.map((d) => d.id),
      },
      trigger,
      mode,
      ...(m.memory ? { memory: { id: m.memory.id, level: m.memory.level, sources: m.memory.leafIds.length } } : {}),
      ...(ask.theme ? { theme: ask.theme } : {}),
      ...(periphery ? { periphery: true as const } : {}),
      ...(cut ? { cut: true as const, stopReason: cut.stopReason } : {}),
    };
    const record = this.write(ctx, parsed.text, fields, anchor);
    this.ledger.update((s) => ({ ...s, lastDreamAt: now.toISOString() }));
    return { record, tokens: spent };
  }

  private async callWithTimeout(complete: Complete, request: NormalizedRequest, timeoutMs: number): Promise<NormalizedResponse> {
    const controller = new AbortController();
    this.inflight = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const givenUp = new Promise<never>((_, reject) => {
      const failNow = () => reject(controller.signal.reason instanceof Error ? controller.signal.reason : new Error(String(controller.signal.reason)));
      controller.signal.addEventListener('abort', failNow, { once: true });
      timer = setTimeout(() => controller.abort(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
      (timer as { unref?: () => void }).unref?.();
    });
    try {
      return await Promise.race([complete(request, { signal: controller.signal }), givenUp]);
    } finally {
      clearTimeout(timer);
      if (this.inflight === controller) this.inflight = null;
    }
  }

  /**
   * New events since the last dream (or attempt), counted from the store,
   * so a restart doesn't reset the count and an excluded channel's traffic
   * doesn't count (R1-17).
   */
  eventsSinceDream(ctx: ModuleContext, settings: DreamingSettings, since: Date | undefined): number {
    const events = this.eventsToDreamFrom(ctx, { ...settings, scanRows: Math.min(settings.scanRows, (settings.trigger?.afterEvents ?? 0) * 4 + 50) });
    const after = since?.getTime() ?? 0;
    return events.filter((e) => e.timestamp.getTime() > after).length;
  }

  /** The trigger: idle long enough, or enough new events. On a timer. */
  async checkTrigger(): Promise<void> {
    const ctx = this.ctx;
    const settings = this.cfg.dreaming;
    if (!ctx || !settings?.trigger || this.generating) return;
    const now = this.now();
    const spend = this.ledger.read();
    // Every attempt, written or not, holds the trigger off for the interval (R1-17).
    if (spend.lastAttemptAt && now.getTime() < new Date(spend.lastAttemptAt).getTime() + settings.minIntervalMinutes * 60_000) return;
    if (dreamRefusal(spend, settings, now)) return;
    const since = spend.lastDreamAt ? new Date(spend.lastDreamAt) : undefined;
    const due = triggerDue(settings.trigger, {
      now,
      lastActivityAt: this.lastActivityAt,
      ...(since ? { lastDreamAt: since } : {}),
      eventsSinceDream: settings.trigger.afterEvents !== undefined ? this.eventsSinceDream(ctx, settings, since) : 0,
    });
    if (!due) return;
    this.ledger.update((s) => ({ ...s, lastAttemptAt: now.toISOString() }));
    const outcome = await this.dream({}, due);
    if ('refused' in outcome) console.error(`${LOG_TAG} no ${due} dream: ${outcome.refused}`);
  }

  async onProcess(event: ProcessEvent, _state: ProcessState): Promise<EventResponse> {
    if (ACTIVITY_TYPES.has(event.type)) this.lastActivityAt = this.now();
    return {};
  }

  // -------------------------------------------------------------------------
  // Views (dreams--list, the panel)

  /** Every dream, newest first, with whether it is placed in the owner's history. */
  views(ctx: ModuleContext | null = this.ctx): DreamView[] {
    if (!ctx) return [];
    const primary = this.owner.primary();
    let placed: PlacedRow[] = [];
    try {
      placed = primary ? this.livePlaced(ctx, primary) : [];
    } catch {
      placed = [];
    }
    const general = new Set(this.cfg.generalSensitivities.map((k) => k.toLowerCase()));
    const groupPlaced = new Map<string, boolean>();
    for (const g of this.cfg.seed?.groups ?? []) groupPlaced.set(g.id, this.isPlaced(placed, seedGroupSourceId(g), seedGroupText(g, this.cfg.labels)));
    const view = (r: DreamRecord): DreamView => {
      const f = r.fields;
      const isSeed = f.source === 'seed';
      const text = r.placedText ?? placedTextOf(r.text, f, this.cfg.labels, this.opts.timeZone);
      const state: DreamView['placed'] = isSeed
        ? (groupPlaced.get(f.group ?? '') ? 'placed' : 'waiting-for-head')
        : this.isPlaced(placed, r.id, text) ? 'placed' : 'pending';
      return {
        id: r.id,
        source: f.source,
        title: f.title ?? null,
        pattern: f.pattern ?? null,
        recordedAt: f.recordedAt,
        mode: f.mode ?? null,
        trigger: f.trigger ?? null,
        sensitivity: kindsOf(f.sensitivity).filter((k) => !general.has(k.toLowerCase())),
        cut: f.cut === true,
        periphery: f.periphery === true,
        placed: state,
        basedOn: f.basedOn ? { events: f.basedOn.events.length, dreams: f.basedOn.dreams.length } : null,
        text: r.text,
      };
    };
    return [...this.records(ctx).map(view).reverse(), ...this.seeds().map(view)];
  }

  /** Budget and limits, for the panel. */
  stats(): Record<string, string | number | boolean | null> {
    const s = this.ledger.read();
    const d = this.cfg.dreaming;
    const now = this.now();
    return {
      owner: this.owner.primary() ?? null,
      'also shown to': this.opts.agents.join(', ') || null,
      dreaming: !!d,
      model: d ? d.model ?? this.opts.model ?? null : null,
      'budget used today': usedToday(s, now),
      'budget per day': d?.maxTokensPerDay ?? null,
      'min interval (min)': d?.minIntervalMinutes ?? null,
      trigger: d?.trigger ? JSON.stringify(d.trigger) : null,
      'last dream': s.lastDreamAt ?? null,
      'last attempt': s.lastAttemptAt ?? null,
      'spend ledger': this.ledger.path ?? '(memory)',
      'source marks': storedSourceSupported,
      'seed groups': this.cfg.seed?.groups.length ?? 0,
    };
  }
}
