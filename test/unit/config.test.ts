import { describe, expect, test } from 'bun:test';
import { parseConfig } from '../../src/config.js';
import { register } from '../../src/index.js';

describe('config', () => {
  test('defaults: dreaming on, panel on', () => {
    const c = parseConfig({});
    expect(c.dreams.dreaming?.maxTokensPerDay).toBe(50_000);
    expect(c.dreams.maxDreamChars).toBe(4000);
    expect(c.panel).toBe(true);
  });

  test('R1-11: a redact pattern that does not compile refuses the start', () => {
    expect(() => parseConfig({ dreaming: { redact: ['(unclosed'] } })).toThrow(/dreaming\.redact.*not a regular expression/);
    expect(() => register({ registerModule() {} }, { dreaming: { redact: ['['] } })).toThrow(/redact/);
  });

  test('dropped placements and block options are refused by name', () => {
    expect(() => parseConfig({ placement: 'block' })).toThrow(/placement.*history only/);
    expect(() => parseConfig({ maxBlockChars: 10 })).toThrow(/dreams--list/);
  });

  test('the combined package\'s nested "dreams" / "future" blocks are refused with a pointer', () => {
    expect(() => parseConfig({ dreams: { dreaming: false } })).toThrow(/^config\.dreams: .*top of this extension's config/);
    expect(() => parseConfig({ future: {} })).toThrow(/connectome-ext-future/);
  });

  test('unknown keys, bad time zones and a missing seed file are refused', () => {
    expect(() => parseConfig({ dreaming: { chanels: ['x'] } })).toThrow(/chanels.*not an option/);
    expect(() => parseConfig({ seedFle: 'x' })).toThrow(/^config\.seedFle: is not an option/);
    expect(() => parseConfig({ timeZone: 'Mars/Olympus' })).toThrow(/not a time zone/);
    expect(() => parseConfig({ seedFile: '/nonexistent/seed.json' })).toThrow(/^config\.seedFile: /);
    expect(() => parseConfig({ maxDreamChars: 5 })).toThrow(/^config\.maxDreamChars: must be a number/);
  });

  test('a trigger needs an interval of at least 5 minutes', () => {
    expect(() => parseConfig({ dreaming: { trigger: { afterEvents: 1 }, minIntervalMinutes: 1 } })).toThrow(/at least 5/);
  });

  test('history labels and dreamer labels are read from dreaming.labels', () => {
    const c = parseConfig({ dreaming: { labels: { datedDream: '<sleep {date}>', theme: 'Thema' } } });
    expect(c.dreams.labels.datedDream).toBe('<sleep {date}>');
    expect(c.dreams.dreaming!.labels.theme).toBe('Thema');
  });
});
