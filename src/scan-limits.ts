/**
 * Default number of files and directories a scan visits before stopping.
 *
 * Every entry point (kits, reports, `ask`, MCP, the web demo, the GitHub
 * Action) shares this value, so the same repository is judged from the same
 * evidence everywhere. It is a safety stop for extreme repositories, not a
 * sample size: ordinary projects, and large ones such as Kubernetes, fit whole.
 * A scan that does stop here is reported as partial.
 */
export const DEFAULT_MAX_FILES = 50_000;
