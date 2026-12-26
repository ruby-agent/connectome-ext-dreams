/**
 * What the package reads of the host's framework, given to each module by
 * the host's `setFramework` (connectome-host calls it on every extension
 * module after creating the framework). Everything is read duck-typed and
 * guarded: a method an older framework lacks reads as "can't say", never as
 * a throw into a gather or a tool call.
 */
import type { NormalizedRequest, NormalizedResponse } from '@animalabs/membrane';

type ContextManagerLike = {
  getSummariesInRange?: (opts: { fromMs?: number; toMs?: number; level?: number }) => Array<{
    id: string; level: number; content: string; startMs?: number; endMs?: number; sourceIds?: string[];
  }>;
  getSummary?: (id: string) => { id: string; level: number; sourceLevel?: number; sourceIds?: string[]; witnessed?: boolean } | null;
  getStrategy?: () => { getLastSelectStats?: () => { head?: { messages?: number }; total?: { messages?: number } } | null } | undefined;
};

type FrameworkLike = {
  getPrimaryAgentName?: () => string | null;
  getAllAgents?: () => Array<{ name: string; getContextManager?: () => ContextManagerLike | null | undefined }>;
  getMembrane?: () => { complete: (request: NormalizedRequest, options?: { signal?: AbortSignal }) => Promise<NormalizedResponse> };
  getStore?: () => { currentBranch?: () => { id: string; name: string } };
};

export type Complete = (request: NormalizedRequest, options?: { signal?: AbortSignal }) => Promise<NormalizedResponse>;

export class HostLink {
  private framework: FrameworkLike | null = null;

  constructor(private readonly configuredPrimary?: string) {}

  setFramework(framework: unknown): void {
    this.framework = framework as FrameworkLike;
  }

  get attached(): boolean {
    return this.framework !== null;
  }

  /**
   * The agent whose dreams these are: the extension config's
   * `primaryAgent`, else the framework's primary, else its only agent.
   */
  primary(): string | undefined {
    if (this.configuredPrimary) return this.configuredPrimary;
    try {
      const name = this.framework?.getPrimaryAgentName?.();
      if (name) return name;
      const agents = this.framework?.getAllAgents?.() ?? [];
      return agents.length === 1 ? agents[0]!.name : undefined;
    } catch {
      return undefined;
    }
  }

  /** The host's model call (its membrane), or undefined before the framework is there. */
  complete(): Complete | undefined {
    try {
      const membrane = this.framework?.getMembrane?.();
      return membrane ? (request, options) => membrane.complete(request, options) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The store's current branch id, or undefined when it can't be read. */
  branch(): string | undefined {
    try {
      return this.framework?.getStore?.()?.currentBranch?.()?.id;
    } catch {
      return undefined;
    }
  }

  contextManager(agentName: string | undefined): ContextManagerLike | undefined {
    if (!agentName) return undefined;
    try {
      return this.framework?.getAllAgents?.().find((a) => a.name === agentName)?.getContextManager?.() ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether the agent's history has grown past its strategy's head window,
   * as its last compile rendered it: false before a compile says; undefined
   * for a strategy with no head (passthrough), where seeds are placed at once.
   */
  historyPastHead(agentName: string | undefined): boolean | undefined {
    try {
      const strategy = this.contextManager(agentName)?.getStrategy?.();
      if (!strategy) return false;
      if (typeof strategy.getLastSelectStats !== 'function') return undefined;
      const stats = strategy.getLastSelectStats();
      if (!stats?.total || !stats.head) return false;
      return (stats.total.messages ?? 0) > (stats.head.messages ?? 0);
    } catch {
      return false;
    }
  }

  /**
   * Whether compression has summarised a row: an L1 summary names it among
   * its sources. Used to tell a placed copy the agent no longer reads in
   * full from one it does.
   */
  summarised(agentName: string | undefined, rowId: string, atMs: number): boolean {
    try {
      const cm = this.contextManager(agentName);
      if (!cm?.getSummariesInRange) return false;
      const listed = cm.getSummariesInRange({ fromMs: atMs, toMs: atMs, level: 1 });
      return listed.some((s) => {
        const ids = s.sourceIds ?? cm.getSummary?.(s.id)?.sourceIds ?? [];
        return ids.includes(rowId);
      });
    } catch {
      return false;
    }
  }
}
