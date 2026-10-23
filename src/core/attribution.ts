// What a commit and a pull request say about the agent that made them (Claude Code's `attribution`
// setting, and the older `includeCoAuthoredBy`). A session loads no settings of the repository's
// (`LOADS_NOTHING`), so these two keys are read from the base branch's committed file and passed on,
// and nothing else in it. Pure.

export interface Attribution {
  /** The text a commit or a pull request description ends with; empty for none. */
  attribution?: { commit?: string; pr?: string };
  /** The older switch for the co-author trailer. */
  includeCoAuthoredBy?: boolean;
}

/** The repository's file the keys are read from, relative to its root. */
export const ATTRIBUTION_FILE = ".claude/settings.json";

/** The two keys of a settings file's text; an empty object when it is not JSON or holds neither. */
export function readAttribution(text: string | null): Attribution {
  if (!text) return {};
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  if (!json || typeof json !== "object") return {};
  const { attribution, includeCoAuthoredBy } = json as Record<string, unknown>;
  const out: Attribution = {};
  if (attribution && typeof attribution === "object") {
    const { commit, pr } = attribution as Record<string, unknown>;
    const a = { ...(typeof commit === "string" ? { commit } : {}), ...(typeof pr === "string" ? { pr } : {}) };
    if (Object.keys(a).length) out.attribution = a;
  }
  if (typeof includeCoAuthoredBy === "boolean") out.includeCoAuthoredBy = includeCoAuthoredBy;
  return out;
}

/** The project's `agent.attribution` wins over the repository's file: Claude Code reads `attribution` before the older key, so the file's `includeCoAuthoredBy` is dropped with it. */
export function attributionOf(config: { commit?: string; pr?: string } | null | undefined, file: Attribution): Attribution {
  const set = { ...(typeof config?.commit === "string" ? { commit: config.commit } : {}), ...(typeof config?.pr === "string" ? { pr: config.pr } : {}) };
  return Object.keys(set).length ? { attribution: set } : file;
}
