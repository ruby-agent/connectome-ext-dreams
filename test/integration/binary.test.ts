/**
 * Black box: the connectome-host binary (the host's src/index.ts, test/helpers/host-dir.ts), started
 * as an operator would start it, in batch mode, with a recipe whose
 * `extensions` block loads this package, on the recipe's mock provider
 * (anthropic-xml, so queued replies can call tools). What reached the model
 * is read back from the host's own LLM call log.
 */
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXT, hostDir } from '../helpers/host-dir.js';
import { DREAM_ANSWER, toolCall } from '../helpers/world.js';

const HOST = hostDir();

test(`the host binary at ${HOST} runs the package from a recipe extensions block`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cxdreams-bin-'));
  try {
    const queue = [
      'Noted.',
      toolCall('dreams--dream', { theme: 'deploy' }), DREAM_ANSWER, 'I had a dream.',
      'I dreamt of a corridor.',
      toolCall('dreams--list', {}), 'Listed.',
    ];
    const recipePath = join(dir, 'recipe.json');
    writeFileSync(recipePath, JSON.stringify({
      name: 'Dreams binary',
      agent: { name: 'agent', provider: 'mock', formatter: 'anthropic-xml', systemPrompt: 'You are the agent.', mock: { echoMode: false, defaultResponse: 'ok', responseQueue: queue, streamChunkDelayMs: 0 } },
      modules: { subagents: false, lessons: false, retrieval: false, wake: false, workspace: false },
      extensions: { dreams: { kind: 'module', path: EXT, config: { dreaming: { minIntervalMinutes: 0 } } } },
    }));
    const lines = [
      '/session rename dreams-binary',
      'The deploy failed twice today; the CI runner ran out of disk.',
      'Dream about the deploy, please.',
      'What did you dream?',
      'List your dreams.',
    ];
    const child = spawn(process.execPath, [join(HOST, 'src', 'index.ts'), recipePath], {
      cwd: dir,
      env: { ...process.env, DATA_DIR: join(dir, 'data'), LLM_CALLS_FULL_PAYLOADS: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout!.on('data', (c: Buffer) => { out += c.toString('utf-8'); });
    child.stderr!.on('data', (c: Buffer) => { err += c.toString('utf-8'); });
    const done = new Promise<number | null>((r) => child.on('close', (code) => r(code)));
    child.stdin!.end(`${lines.join('\n')}\n`);
    const code = await Promise.race([done, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 90_000))]);
    if (code === 'timeout') child.kill('SIGKILL');
    const logs = readdirSync(join(dir, 'data')).filter((f) => f.startsWith('llm-calls.'));
    const calls = logs.flatMap((f) => readFileSync(join(dir, 'data', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>));
    const requests = calls.map((c) => JSON.stringify(c.rawRequest ?? c.request ?? c));
    const context = `stdout:\n${out.slice(-3000)}\nstderr:\n${err.slice(-3000)}`;
    expect({ done: out.includes('Done.'), context: out.includes('Done.') ? '' : context }).toEqual({ done: true, context: '' });
    const dream = requests.findIndex((r) => r.includes('You are the agent\'s dreams'));
    expect(dream).toBeGreaterThanOrEqual(0);
    expect(requests[dream]).toContain('ran out of disk');
    // A later turn of the agent carries the labelled dream.
    expect(requests.some((r) => /\[dream · \d\d\.\d\d\] I dream that the release notes are a corridor/.test(r))).toBe(true);
    // dreams--list's result reaches the model, with the dream on it.
    expect(requests.at(-1)!).toContain('The corridor');
    const panelNotice = err.includes('no extension panels') || out.includes('no extension panels');
    console.log(`[binary] host=${HOST} exit=${String(code)} calls=${calls.length} no-panel-notice=${panelNotice}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
