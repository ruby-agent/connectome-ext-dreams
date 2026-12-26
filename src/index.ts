/**
 * @ruby-agent/connectome-ext-dreams: an agent's dreams, as an opt-in
 * connectome-host recipe extension.
 *
 *   "extensions": {
 *     "dreams": { "kind": "module", "path": "/abs/path/to/connectome-ext-dreams/src/index.ts", "config": { … } }
 *   }
 *
 * `register` checks the config (a mistake refuses the host's start, named),
 * registers the dreams module, and, on a host that offers `registerPanel`
 * (extension panels), an operator-only "Dreams" main-area tab. On a host without it the
 * package runs the same, with no tab, and says so in one log line.
 *
 * Everything `register` makes is local to the call: two loads (two hosts in
 * one process, or a test) share nothing.
 */
import { parseConfig, type ExtensionConfig } from './config.js';
import { DreamsModule } from './dreams/module.js';
import { DREAMS_PANEL, DREAMS_PANEL_LABEL, LOG_TAG } from './names.js';
import { dreamsPanel, type PanelData } from './panel.js';

export { PACKAGE_NAME } from './names.js';
export { recallFragment, recallRule } from './recall.js';
export { parseConfig } from './config.js';
export { DreamsModule } from './dreams/module.js';

/** The host's factory context (connectome-host's ModuleFactoryContext), as far as this package reads it. */
interface FactoryContext {
  timeZone?: string;
  storePath?: string;
  model?: string;
}

/** The host's ExtensionApi, as far as this package uses it; registerPanel only on a host with extension panels. */
export interface ExtensionApiLike {
  registerModule(factory: (ctx: FactoryContext) => unknown): void;
  registerPanel?(panel: { id: string; label: string; snapshot(ctx: { agentName: string }): PanelData | Promise<PanelData> }): void;
}

/** The live module, for the panel: the newest the host made (a session switch makes a new one). */
export interface Live {
  config: ExtensionConfig;
  dreams: DreamsModule | null;
  panels: string[];
}

export function register(api: ExtensionApiLike, rawConfig: Record<string, unknown> = {}): Live {
  const config = parseConfig(rawConfig);
  const live: Live = { config, dreams: null, panels: [] };
  api.registerModule((ctx) => (live.dreams = new DreamsModule({
    config: config.dreams,
    ...(config.primaryAgent ? { primaryAgent: config.primaryAgent } : {}),
    agents: config.agents,
    timeZone: config.timeZone ?? ctx.timeZone ?? 'UTC',
    ...(ctx.storePath ? { storePath: ctx.storePath } : {}),
    ...(ctx.model ? { model: ctx.model } : {}),
  })));
  // Extension panels, feature-detected: no registerPanel, no tab, nothing else changes.
  if (config.panel && typeof api.registerPanel === 'function') {
    api.registerPanel({ id: DREAMS_PANEL, label: DREAMS_PANEL_LABEL, snapshot: () => dreamsPanel(live.dreams) });
    live.panels.push(DREAMS_PANEL);
  } else if (config.panel) {
    console.warn(`${LOG_TAG} this host has no extension panels (registerPanel); the ${DREAMS_PANEL_LABEL} tab is not shown`);
  }
  return live;
}

export default register;
