/**
 * The extension's config (the recipe's `extensions.<name>.config`, flat:
 * the owner options and the dreams options side by side), read
 * and checked inside `register`, so a mistake refuses the host's start with
 * the extension's name on it. Unknown keys are refused too: a misspelt
 * option silently ignored is how a privacy setting ends up off.
 */
import { isAbsolute, resolve } from 'node:path';
import {
  compileRedactPatterns,
  DEFAULT_DREAMER_LABELS,
  DEFAULT_DREAMING,
  MIN_DREAM_INTERVAL_MINUTES,
  type DreamerLabels,
  type DreamingSettings,
} from './dreams/dreaming.js';
import { DEFAULT_LABELS, type DreamLabels } from './dreams/records.js';
import { loadSeedFile, type SeedSet } from './dreams/seeds.js';
import { isTimeZone } from './shared/util.js';

export interface DreamsConfig {
  seed: SeedSet | null;
  seedFile?: string;
  /** How many seed groups are placed per gather once history is past the head. Default 1. */
  seedGroupsPerTurn: number;
  maxDreamChars: number;
  generalSensitivities: string[];
  labels: DreamLabels;
  dreaming: DreamingSettings | null;
  spendFile?: string;
}

export interface ExtensionConfig {
  primaryAgent?: string;
  agents: string[];
  timeZone?: string;
  panel: boolean;
  dreams: DreamsConfig;
}

type Obj = Record<string, unknown>;

class ConfigError extends Error {}

const fail = (path: string, why: string): never => {
  throw new ConfigError(`config${path ? `.${path}` : ''}: ${why}`);
};

const at = (path: string, k: string): string => (path ? `${path}.${k}` : k);

function object(v: unknown, path: string): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, 'must be an object');
  return v as Obj;
}

function only(o: Obj, path: string, keys: readonly string[], dropped: Record<string, string> = {}): void {
  for (const k of Object.keys(o)) {
    if (dropped[k]) fail(path ? `${path}.${k}` : k, dropped[k]!);
    if (!keys.includes(k)) fail(path ? `${path}.${k}` : k, `is not an option (options: ${keys.join(', ')})`);
  }
}

const num = (o: Obj, k: string, path: string, def: number, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
  const v = o[k];
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(at(path, k), `must be a number from ${min} to ${max}`);
  return v as number;
};
const text = (o: Obj, k: string, path: string): string | undefined => {
  const v = o[k];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !v.trim()) fail(at(path, k), 'must be a non-empty string');
  return (v as string).trim();
};
const bool = (o: Obj, k: string, path: string, def: boolean): boolean => {
  const v = o[k];
  if (v === undefined) return def;
  if (typeof v !== 'boolean') fail(at(path, k), 'must be true or false');
  return v as boolean;
};
const strings = (o: Obj, k: string, path: string): string[] | undefined => {
  const v = o[k];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) fail(at(path, k), 'must be a list of non-empty strings');
  return (v as string[]).map((x) => x.trim());
};

const DREAMING_KEYS = [
  'model', 'minIntervalMinutes', 'maxInputTokens', 'maxOutputTokens', 'retryOutputTokens', 'maxTokensPerDay',
  'events', 'seeds', 'ownHalf', 'maxOwnShare', 'maxEventChars', 'maxSeedChars', 'maxAskChars', 'excludeKinds',
  'scanRows', 'channels', 'unchanneled', 'sensitivity', 'redact', 'includeTunedOut', 'channelSensitivity',
  'peripherySensitivity', 'labels', 'prompt', 'memoryPrompt', 'trigger', 'checkEveryMs', 'timeoutMs', 'spendFile',
] as const;

function dreamingSettings(v: unknown, path: string): { settings: DreamingSettings | null; spendFile?: string; labels: Partial<DreamLabels> } {
  if (v === false) return { settings: null, labels: {} };
  const o = v === undefined || v === true ? {} : object(v, path);
  only(o, path, DREAMING_KEYS);
  const labelsIn = o.labels === undefined ? {} : object(o.labels, `${path}.labels`);
  const dreamerKeys = Object.keys(DEFAULT_DREAMER_LABELS) as Array<keyof DreamerLabels>;
  const historyKeys = Object.keys(DEFAULT_LABELS) as Array<keyof DreamLabels>;
  only(labelsIn, `${path}.labels`, [...dreamerKeys, ...historyKeys]);
  const dreamerLabels = { ...DEFAULT_DREAMER_LABELS };
  for (const k of dreamerKeys) {
    const t = text(labelsIn, k, `${path}.labels`);
    if (t) dreamerLabels[k] = t;
  }
  const historyLabels: Partial<DreamLabels> = {};
  for (const k of historyKeys) {
    const t = text(labelsIn, k, `${path}.labels`);
    if (t) historyLabels[k] = t;
  }
  let trigger: DreamingSettings['trigger'];
  if (o.trigger !== undefined && o.trigger !== false) {
    const t = object(o.trigger, `${path}.trigger`);
    only(t, `${path}.trigger`, ['idleMinutes', 'afterEvents']);
    const idle = t.idleMinutes === undefined ? undefined : num(t, 'idleMinutes', `${path}.trigger`, 0, 1);
    const after = t.afterEvents === undefined ? undefined : num(t, 'afterEvents', `${path}.trigger`, 0, 1);
    if (idle !== undefined || after !== undefined) trigger = { ...(idle !== undefined ? { idleMinutes: idle } : {}), ...(after !== undefined ? { afterEvents: after } : {}) };
  }
  const d = DEFAULT_DREAMING;
  const maxOutputTokens = num(o, 'maxOutputTokens', path, d.maxOutputTokens, 1);
  const minInterval = num(o, 'minIntervalMinutes', path, d.minIntervalMinutes, 0);
  if (trigger && minInterval < MIN_DREAM_INTERVAL_MINUTES) {
    fail(`${path}.minIntervalMinutes`, `must be at least ${MIN_DREAM_INTERVAL_MINUTES} with a trigger`);
  }
  const channelSensitivity = o.channelSensitivity === undefined ? {} : object(o.channelSensitivity, `${path}.channelSensitivity`);
  for (const [k, s] of Object.entries(channelSensitivity)) {
    if (typeof s !== 'string' || !s.trim()) fail(`${path}.channelSensitivity.${k}`, 'must be a non-empty string');
  }
  const settings: DreamingSettings = {
    ...(text(o, 'model', path) ? { model: text(o, 'model', path) } : {}),
    minIntervalMinutes: minInterval,
    maxInputTokens: num(o, 'maxInputTokens', path, d.maxInputTokens, 500),
    maxOutputTokens,
    retryOutputTokens: num(o, 'retryOutputTokens', path, maxOutputTokens * 2, 0),
    maxTokensPerDay: num(o, 'maxTokensPerDay', path, d.maxTokensPerDay, 1),
    events: num(o, 'events', path, d.events, 1),
    seeds: num(o, 'seeds', path, d.seeds, 0),
    ownHalf: num(o, 'ownHalf', path, d.ownHalf, 1),
    maxOwnShare: num(o, 'maxOwnShare', path, d.maxOwnShare, 0, 1),
    maxEventChars: num(o, 'maxEventChars', path, d.maxEventChars, 50),
    maxSeedChars: num(o, 'maxSeedChars', path, d.maxSeedChars, 50),
    maxAskChars: num(o, 'maxAskChars', path, d.maxAskChars, 10),
    excludeKinds: strings(o, 'excludeKinds', path) ?? [...d.excludeKinds],
    scanRows: num(o, 'scanRows', path, d.scanRows, 10),
    ...(strings(o, 'channels', path) ? { channels: strings(o, 'channels', path) } : {}),
    unchanneled: bool(o, 'unchanneled', path, d.unchanneled),
    sensitivity: text(o, 'sensitivity', path) ?? d.sensitivity,
    // R1-11: a pattern that doesn't compile refuses the start.
    redact: (() => {
      try {
        return compileRedactPatterns(strings(o, 'redact', path) ?? []);
      } catch (error) {
        return fail(`${path}.redact`, error instanceof Error ? error.message : String(error));
      }
    })(),
    includeTunedOut: bool(o, 'includeTunedOut', path, d.includeTunedOut),
    channelSensitivity: channelSensitivity as Record<string, string>,
    peripherySensitivity: text(o, 'peripherySensitivity', path) ?? d.peripherySensitivity,
    labels: dreamerLabels,
    prompt: text(o, 'prompt', path) ?? d.prompt,
    memoryPrompt: text(o, 'memoryPrompt', path) ?? d.memoryPrompt,
    ...(trigger ? { trigger } : {}),
    checkEveryMs: num(o, 'checkEveryMs', path, d.checkEveryMs, 1000),
    timeoutMs: num(o, 'timeoutMs', path, d.timeoutMs, 1000),
  };
  return { settings, spendFile: text(o, 'spendFile', path), labels: historyLabels };
}

const TOP_KEYS = ['primaryAgent', 'agents', 'timeZone', 'panel'] as const;
const DREAMS_KEYS = ['seedFile', 'seedGroupsPerTurn', 'maxDreamChars', 'generalSensitivities', 'dreaming'] as const;
const DROPPED: Record<string, string> = {
  placement: 'was dropped: dreams are placed in history only (connectome-host#785 R1, open question 2)',
  header: 'was dropped with the dreams block',
  maxBlockChars: 'was dropped with the dreams block (dreams--list shows every dream)',
  groupBy: 'was dropped with the dreams block',
  dreams: 'is gone: the dreams options are at the top of this extension\'s config now (seedFile, dreaming, …)',
  future: 'is a separate extension now: @ruby-agent/connectome-ext-future, under its own key in "extensions"',
};

function dreamsConfig(o: Obj, resolvePath: (p: string) => string): DreamsConfig {
  const path = '';
  const { settings, spendFile, labels } = dreamingSettings(o.dreaming, 'dreaming');
  const seedFile = text(o, 'seedFile', path);
  let seed: SeedSet | null = null;
  if (seedFile) {
    try {
      seed = loadSeedFile(resolvePath(seedFile));
    } catch (error) {
      fail('seedFile', error instanceof Error ? error.message : String(error));
    }
  }
  return {
    seed,
    ...(seedFile ? { seedFile: resolvePath(seedFile) } : {}),
    seedGroupsPerTurn: num(o, 'seedGroupsPerTurn', path, 1, 1),
    maxDreamChars: num(o, 'maxDreamChars', path, 4000, 100),
    generalSensitivities: strings(o, 'generalSensitivities', path) ?? ['general'],
    labels: { ...DEFAULT_LABELS, ...labels },
    dreaming: settings,
    ...(spendFile ? { spendFile: resolvePath(spendFile) } : {}),
  };
}

/**
 * The extension's config, checked. Relative paths (seedFile, spendFile)
 * are read against `baseDir`: the host resolves only the extension's own
 * `path`, so the package resolves them against the process's working
 * directory unless given absolute.
 */
export function parseConfig(raw: unknown, baseDir: string = process.cwd()): ExtensionConfig {
  const o = raw === undefined || raw === null ? {} : object(raw, '');
  only(o, '', [...TOP_KEYS, ...DREAMS_KEYS], DROPPED);
  const resolvePath = (p: string) => (isAbsolute(p) ? p : resolve(baseDir, p));
  const timeZone = text(o, 'timeZone', '');
  if (timeZone && !isTimeZone(timeZone)) fail('timeZone', `"${timeZone}" is not a time zone`);
  const config: ExtensionConfig = {
    ...(text(o, 'primaryAgent', '') ? { primaryAgent: text(o, 'primaryAgent', '') } : {}),
    agents: strings(o, 'agents', '') ?? [],
    ...(timeZone ? { timeZone } : {}),
    panel: bool(o, 'panel', '', true),
    dreams: dreamsConfig(o, resolvePath),
  };
  return config;
}

export { ConfigError };
