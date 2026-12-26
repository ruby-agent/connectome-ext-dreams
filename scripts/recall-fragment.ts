/**
 * Print the recall rule's recipe fragment, built from the labels of an
 * extension config (the `config` object of the recipe's extensions entry),
 * to merge into the recipe's `agent.strategy`:
 *
 *   bun scripts/recall-fragment.ts [config.json] [--existing "operator reminder"]
 */
import { readFileSync } from 'node:fs';
import { recallFragment } from '../src/recall.js';

const args = process.argv.slice(2);
const at = args.indexOf('--existing');
const existing = at >= 0 ? args[at + 1] : undefined;
const file = args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1));
const config = file ? JSON.parse(readFileSync(file, 'utf8')) as { dreaming?: { labels?: Record<string, string> } } : {};
const labels = config.dreaming?.labels ?? {};
const { dream, datedDream, cut } = labels;
console.log(JSON.stringify(recallFragment({ ...(dream ? { dream } : {}), ...(datedDream ? { datedDream } : {}), ...(cut ? { cut } : {}) }, existing), null, 2));
