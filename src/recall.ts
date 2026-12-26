/**
 * The recall rule (connectome-host#785 R1, "The recall rule"): a line for
 * the recipe's `agent.strategy.identityReminder`, which context-manager
 * appends to its L1, split-piece and merge compression instructions, so a
 * memory of a placed dream still says it was dreamt. Built from this
 * package's own labels and tool names, so a recipe that rewords the labels
 * gets a rule that matches them.
 *
 * It needs no context-manager change. Costs, as the review lists them: it
 * shares the operator's reminder slot (append it to any reminder the recipe
 * already has); where `witnessedIdentityReminder` is set it must be repeated
 * there; transition summaries don't read it (use
 * `compressionInstructions.templates.transition` for those).
 */
import { DREAMS_MODULE } from './names.js';
import { DEFAULT_LABELS, type DreamLabels } from './dreams/records.js';

export function recallRule(labels: Partial<DreamLabels> = {}): string {
  const l = { ...DEFAULT_LABELS, ...labels };
  const dated = l.datedDream.replace('{date}', 'DD.MM');
  return 'Dreams: some of this material may be dreams, not events. A dream is text that starts with a dream label ' +
    `("${l.dream}", or "${dated}" with the day it was dreamt), and the text given to or returned by ` +
    `${DREAMS_MODULE}--record or ${DREAMS_MODULE}--dream. Retell a dream only as a dream ("I dreamt that…", with its day ` +
    'where it has one), never as something that happened, and never merge it into the account of real events. ' +
    'A dream another participant tells is their account ("they said they dreamt that…"). When consolidating memories ' +
    'that already say something was dreamt, keep saying so.';
}

/**
 * The recipe fragment: `agent.strategy.identityReminder`, with an existing
 * reminder kept before the rule. Merge it into the recipe's `agent.strategy`.
 */
export function recallFragment(labels: Partial<DreamLabels> = {}, existingReminder?: string): { agent: { strategy: { identityReminder: string } } } {
  const rule = recallRule(labels);
  return { agent: { strategy: { identityReminder: existingReminder?.trim() ? `${existingReminder.trim()}\n\n${rule}` : rule } } };
}
