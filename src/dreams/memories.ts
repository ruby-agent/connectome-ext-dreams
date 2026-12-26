/**
 * The agent's compressed memories, for a dream of mode "memory" (R1-6).
 *
 * A summary is dreamt around only when every message it covers is one a
 * window dream could draw from: its sources are resolved down to message
 * ids (an L1's sources are messages; a higher level's are summaries, read
 * with getSummary), each message is read, and the same admission as the
 * event path applies (`channels`, `unchanneled`, `excludeKinds`). A summary
 * whose sources can't all be resolved and read is left out. The dream
 * inherits its messages' channel sensitivities.
 *
 * Sampling: only summaries no other listed summary names as a source (the
 * top of each episode's tree) are candidates, so an episode with an L1 and
 * an L2 is one candidate, not two.
 */
import { admissibleRow, channelsOf, dreamSensitivities, type DreamMemory, type DreamingSettings } from './dreaming.js';

export interface SummaryReader {
  getSummariesInRange?: (opts: { fromMs?: number; toMs?: number; level?: number }) => Array<{
    id: string; level: number; content: string; startMs?: number; endMs?: number;
  }>;
  getSummary?: (id: string) => { id: string; level: number; sourceLevel?: number; sourceIds?: string[]; witnessed?: boolean } | null;
}

export type MessageReader = (id: string) => { metadata?: unknown } | null;

const iso = (ms: number | undefined) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined);

/**
 * Every message id a summary covers, or null when its tree can't be fully
 * resolved. A source getSummary knows is a summary (resolved in turn, as
 * the listing names sources past carried entries); any other is a message
 * id, which the caller reads and admits.
 */
export function leafIdsOf(reader: SummaryReader, id: string, depth = 0): string[] | null {
  if (depth > 16 || !reader.getSummary) return null;
  const entry = safeSummary(reader, id);
  if (!entry || !Array.isArray(entry.sourceIds) || entry.sourceIds.length === 0) return null;
  const out: string[] = [];
  for (const source of entry.sourceIds) {
    if (safeSummary(reader, source)) {
      const sub = leafIdsOf(reader, source, depth + 1);
      if (!sub) return null;
      out.push(...sub);
    } else {
      out.push(source);
    }
  }
  return out;
}

function safeSummary(reader: SummaryReader, id: string) {
  try {
    return reader.getSummary?.(id) ?? null;
  } catch {
    return null;
  }
}

/**
 * The memories a dream may be dreamt around: top-of-tree summaries, not
 * witnessed, every covered message admissible, with the sensitivities their
 * channels carry. Undefined when the agent's context manager can't list
 * summaries; [] when none qualifies.
 */
export function admissibleMemories(
  reader: SummaryReader | undefined,
  readMessage: MessageReader,
  settings: Pick<DreamingSettings, 'excludeKinds' | 'channels' | 'unchanneled' | 'sensitivity' | 'channelSensitivity' | 'peripherySensitivity'>,
  general: ReadonlySet<string>,
): DreamMemory[] | undefined {
  if (!reader || typeof reader.getSummariesInRange !== 'function') return undefined;
  let listed: ReturnType<NonNullable<SummaryReader['getSummariesInRange']>>;
  try {
    listed = reader.getSummariesInRange({});
  } catch {
    return undefined;
  }
  const usable = listed.filter((s) => s && typeof s.id === 'string' && typeof s.content === 'string' && s.content.trim() && s.level >= 1);
  const covered = new Set<string>();
  for (const s of usable) {
    try {
      for (const source of reader.getSummary?.(s.id)?.sourceIds ?? []) covered.add(source);
    } catch {
      // read below as unresolvable
    }
  }
  const out: DreamMemory[] = [];
  for (const s of usable) {
    if (covered.has(s.id)) continue;
    let witnessed = false;
    try {
      witnessed = reader.getSummary?.(s.id)?.witnessed === true;
    } catch {
      continue;
    }
    if (witnessed) continue;
    const leaves = leafIdsOf(reader, s.id);
    if (!leaves) continue;
    const channels: string[][] = [];
    let admitted = true;
    for (const id of leaves) {
      let row: { metadata?: unknown } | null = null;
      try {
        row = readMessage(id);
      } catch {
        row = null;
      }
      if (!row || !admissibleRow(row.metadata, settings)) {
        admitted = false;
        break;
      }
      channels.push(channelsOf(row.metadata));
    }
    if (!admitted) continue;
    const sensitivities = dreamSensitivities(channels.map((c) => ({ channels: c })), settings, general);
    const from = iso(s.startMs);
    const to = iso(s.endMs);
    out.push({ id: s.id, level: s.level, text: s.content, leafIds: leaves, sensitivities, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  }
  return out;
}

export const RECENT_MEMORIES = 5;

/** One memory at random, not one of the last RECENT_MEMORIES dreamt of while another is left. */
export function chooseMemory(memories: ReadonlyArray<DreamMemory>, recent: ReadonlyArray<string>, random: () => number = Math.random): DreamMemory | null {
  if (memories.length === 0) return null;
  const avoided = new Set(recent.slice(-RECENT_MEMORIES));
  const fresh = memories.filter((m) => !avoided.has(m.id));
  const pool = fresh.length ? fresh : memories;
  return pool[Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)))]!;
}
