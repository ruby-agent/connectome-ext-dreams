/**
 * The Dreams panel (S3: ExtensionApi.registerPanel, when the host has it),
 * shown as a main-area tab.
 * Data only: key/value, table and card sections the host draws with its one
 * generic component. Operator-only: no `observerScope` is set, so an
 * observer never reads it (R1-15), whatever scopes it holds.
 */
import type { DreamsModule } from './dreams/module.js';

type Value = string | number | boolean | null;
export type Section =
  | { kind: 'key-value'; title?: string; items: Array<{ key: string; value: Value }> }
  | { kind: 'table'; title?: string; columns: string[]; rows: Value[][] }
  | { kind: 'card'; title: string; subtitle?: string; body?: string; fields?: Array<{ key: string; value: Value }> };
export interface PanelData { sections: Section[] }

const kv = (title: string, o: Record<string, Value>): Section => ({ kind: 'key-value', title, items: Object.entries(o).map(([key, value]) => ({ key, value })) });

export function dreamsPanel(module: DreamsModule | null, recentCards = 5): PanelData {
  if (!module) return { sections: [{ kind: 'key-value', title: 'Dreams', items: [{ key: 'running', value: false }] }] };
  const views = module.views();
  const by = (source: string) => views.filter((v) => v.source === source).length;
  const sections: Section[] = [
    kv('Dreams', {
      ...module.stats(),
      'dreams written': views.filter((v) => v.source !== 'seed').length,
      generated: by('simulation'),
      recorded: by('night') + by('other'),
      seeds: by('seed'),
      'placed in history': views.filter((v) => v.placed === 'placed' && v.source !== 'seed').length,
      'waiting to be placed': views.filter((v) => v.placed === 'pending').length,
    }),
    {
      kind: 'table',
      title: 'Recent dreams (newest first)',
      columns: ['id', 'recorded', 'source', 'mode', 'trigger', 'title', 'sensitivity', 'placed', 'events', 'examples', 'cut'],
      rows: views.filter((v) => v.source !== 'seed').slice(0, 100).map((v) => [
        v.id, v.recordedAt, v.source, v.mode, v.trigger, v.title, v.sensitivity.join(', ') || null, v.placed,
        v.basedOn?.events ?? null, v.basedOn?.dreams ?? null, v.cut,
      ]),
    },
  ];
  for (const v of views.filter((x) => x.source !== 'seed').slice(0, recentCards)) {
    sections.push({
      kind: 'card',
      title: v.title ?? v.id,
      subtitle: `${v.recordedAt} · ${v.source}${v.mode ? ` · ${v.mode}` : ''}${v.sensitivity.length ? ` · ${v.sensitivity.join(', ')}` : ''}`,
      body: v.text,
    });
  }
  return { sections };
}
