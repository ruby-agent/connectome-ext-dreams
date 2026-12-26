/**
 * A dream as this package keeps it: one record in the dreams module's log
 * (`ctx.appendToLog`), never a row of the conversation (R1-1). The record
 * carries the text it is placed with (`placedText`), fixed when it is
 * written, so the placed row is recognisable by its source reference (injection source marks)
 * or, on a framework without injection source marks, by that exact text.
 *
 * Seeds (the dreams an agent starts with) are records of the same shape,
 * read from the seed file at start() and held in memory: they are the
 * recipe's configuration, not the agent's history, so they need no log
 * entry and follow no branch (R1-14).
 */
import { dayMonth, shortHash } from '../shared/util.js';

export const DREAM_SOURCES = ['seed', 'night', 'simulation', 'other'] as const;
export type DreamSource = (typeof DREAM_SOURCES)[number];
export type DreamTrigger = 'tool' | 'idle' | 'events';
export type DreamMode = 'window' | 'memory';
export const DREAM_MODES: readonly DreamMode[] = ['window', 'memory'];

export interface DreamBasis {
  /** The record's rows it was drawn from; `periphery` on a tune-out's row. */
  events: Array<{ messageId: string; sequence: number; periphery?: true }>;
  /** The example dreams' ids. */
  dreams: string[];
}

export interface DreamFields {
  source: DreamSource;
  title?: string;
  pattern?: string;
  /** Kinds ("private", "budget"), `;`-separated; the general ones left out. */
  sensitivity?: string;
  confidence?: string;
  basedOn?: DreamBasis;
  trigger?: DreamTrigger;
  theme?: string;
  mode?: DreamMode;
  /** Mode "memory": the summary dreamt around, and the message ids it covers. */
  memory?: { id: string; level: number; sources: number };
  periphery?: true;
  cut?: true;
  stopReason?: string;
  /** A seed's group (set/key), for placement. */
  group?: string;
  recordedAt: string;
}

export interface DreamRecord {
  /** `d-…` for a dream written here, `seed:<set>/<id>` for a seed. */
  id: string;
  text: string;
  fields: DreamFields;
  /** The text the placed row carries: label, text, cut marker. Seeds are placed by group (seedGroupText). */
  placedText?: string;
  /** The id of the tool call that wrote it (owner.ts, Anchors): undone with that turn. */
  anchor?: string;
  /** The branch it was written on (the store's branch id), where known. */
  branch?: string;
}

/** One entry of the dreams log. Append-only. */
export type DreamLogEntry = { op: 'dream'; at: string; record: DreamRecord };

export interface DreamLabels {
  /** A seed dream's label, undated. Default "[dream]". */
  dream: string;
  /** A dated dream's label; `{date}` is DD.MM in the agent's time zone. Default "[dream · {date}]". */
  datedDream: string;
  /** After a dream cut off at its output limit. Default "[the dream broke off]". */
  cut: string;
}

const WORD = 'dream';
export const DEFAULT_LABELS: DreamLabels = {
  dream: `[${WORD}]`,
  datedDream: `[${WORD} · {date}]`,
  cut: `[the ${WORD} broke off]`,
};

export function newDreamId(now: Date, text: string): string {
  return `d-${now.getTime().toString(36)}-${shortHash(text, 6)}`;
}

/** The text a written dream is placed with. */
export function placedTextOf(text: string, fields: Pick<DreamFields, 'cut' | 'recordedAt'>, labels: DreamLabels, timeZone?: string): string {
  const label = labels.datedDream.replace('{date}', dayMonth(fields.recordedAt, timeZone));
  return `${label} ${text.trim()}${fields.cut ? ` ${labels.cut}` : ''}`;
}

/** The source reference a placed row carries (injection source marks): the record's id and a revision of its placed text. */
export function sourceOf(id: string, placedText: string): { id: string; revision: string } {
  return { id, revision: shortHash(placedText) };
}

/** Sensitivity kinds of a `;`/`,`-separated string. */
export const kindsOf = (sensitivity: string | undefined): string[] =>
  (sensitivity ?? '').split(/[;,]/).map((k) => k.trim()).filter(Boolean);
