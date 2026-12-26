/**
 * Every name this package puts into a host: the package's own, its module's
 * (which prefixes its tools: `dreams--record`, `dreams--dream`,
 * `dreams--list`), its injection namespace (the participant
 * `system_context:<namespace>` of a placed row), its log state and its
 * panel. The future list is a separate package
 * (@ruby-agent/connectome-ext-future) whose names are all `future`, so the
 * two can be loaded together.
 */
export const PACKAGE_NAME = '@ruby-agent/connectome-ext-dreams';
/** The package's name without its scope: log lines and file names. */
export const SHORT_NAME = 'connectome-ext-dreams';
export const LOG_TAG = `[${SHORT_NAME}]`;

export const DREAMS_MODULE = 'dreams';

/** Stored-injection namespace of the placed rows. */
export const DREAMS_NAMESPACE = 'dreams';

/** Module log state (`modules/dreams/records` in the session store). */
export const DREAMS_LOG = 'records';

/** Panel id (S3, when the host offers registerPanel): a main-area tab. */
export const DREAMS_PANEL = 'dreams';
export const DREAMS_PANEL_LABEL = 'Dreams';
