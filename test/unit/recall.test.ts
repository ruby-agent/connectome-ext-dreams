import { describe, expect, test } from 'bun:test';
import { recallFragment, recallRule } from '../../src/recall.js';

describe('R1-3: the recall rule is the package\'s, from its own labels', () => {
  test('default labels and tool names', () => {
    const r = recallRule();
    expect(r).toContain('"[dream]"');
    expect(r).toContain('"[dream · DD.MM]"');
    expect(r).toContain('dreams--record');
  });

  test('reworded labels give a rule that names them', () => {
    const r = recallRule({ dream: '[sleep]', datedDream: '[sleep {date}]' });
    expect(r).toContain('"[sleep]"');
    expect(r).toContain('"[sleep DD.MM]"');
    expect(r).not.toContain('"[dream]"');
  });

  test('the fragment keeps an existing reminder before the rule', () => {
    const f = recallFragment({}, 'Stay yourself.');
    expect(f.agent.strategy.identityReminder.startsWith('Stay yourself.\n\nDreams:')).toBe(true);
  });
});
