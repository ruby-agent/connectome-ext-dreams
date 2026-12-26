/**
 * What dreaming has spent, kept where a branch switch or a rollback does not
 * take it back (R1-12): a small JSON file beside the session store, not the
 * module's branch-following state. Tokens paid for stay paid for.
 *
 * The file is `<store dir>/../<store name>.connectome-dreams-spend.json`
 * unless the config names one (`dreaming.spendFile`). Without a store path
 * (a host that gives none) it is kept in memory for the process's life.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { SHORT_NAME } from '../names.js';
import type { SpendState } from './dreaming.js';

export class SpendLedger {
  private memory: SpendState = {};

  constructor(readonly path: string | undefined) {}

  static beside(storePath: string | undefined, explicit?: string): SpendLedger {
    if (explicit) return new SpendLedger(explicit);
    if (!storePath) return new SpendLedger(undefined);
    return new SpendLedger(join(dirname(storePath), `${basename(storePath)}.${SHORT_NAME}-spend.json`));
  }

  read(): SpendState {
    if (!this.path) return { ...this.memory };
    try {
      if (!existsSync(this.path)) return {};
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as SpendState;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  write(state: SpendState): void {
    if (!this.path) {
      this.memory = { ...state };
      return;
    }
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, this.path);
  }

  update(patch: (state: SpendState) => SpendState): SpendState {
    const next = patch(this.read());
    this.write(next);
    return next;
  }
}
