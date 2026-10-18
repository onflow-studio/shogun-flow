// The issues Jarvis names in a reply, found in its words, for the page to show beside the orb as floating cards.
// Linear's keys (`SKL-856`, said "skl-856") name their project by its team's key; a GitHub number needs its project
// said with it ("issue 12 on widgets"), or one project named elsewhere in the reply, or only one GitHub project served.
import { projectOf } from "./jarvis-tools/types.ts";

/** A project as the parser needs it: its slug, and its Linear team's key when its tracker is Linear. */
export interface MentionProject {
  project: string;
  linearTeam?: string;
}

export interface Mention {
  project: string;
  issue: string;
}

/** At most this many mentions from one reply: the first ones said. */
export const MENTIONS_MAX = 4;

const KEY = /\b([a-z]{2,6})-(\d{1,6})\b/gi;
const NUMBER = /(?:\bissues?\s+(?:number\s+)?|#)(\d{1,6})\b(?:\s+(?:on|in|of|for|from)\s+([a-z0-9][\w.-]*))?/gi;
const NAMED = /\b(?:on|in|of|for|from)\s+([a-z0-9][\w.-]*)/gi;

const clean = (w: string) => w.replace(/[.,;:!?]+$/, "");

export function mentionsIn(text: string, projects: MentionProject[]): Mention[] {
  const out: Mention[] = [];
  const add = (m: Mention) => {
    if (out.length < MENTIONS_MAX && !out.some((o) => o.project === m.project && o.issue === m.issue)) out.push(m);
  };
  for (const [, key, n] of text.matchAll(KEY)) {
    const p = projects.find((x) => x.linearTeam && x.linearTeam.toLowerCase() === key!.toLowerCase());
    if (p) add({ project: p.project, issue: `${p.linearTeam!.toUpperCase()}-${n}` });
  }
  const github = projects.filter((p) => !p.linearTeam).map((p) => p.project);
  if (!github.length) return out;
  const slugs = projects.map((p) => p.project);
  // The one GitHub project named anywhere in the reply, for a number said without its own.
  const named = [...new Set([...text.matchAll(NAMED)].map(([, w]) => projectOf(clean(w!), slugs)).filter((p): p is string => !!p && github.includes(p)))];
  const fallback = named.length === 1 ? named[0]! : github.length === 1 ? github[0]! : null;
  for (const [, n, word] of text.matchAll(NUMBER)) {
    const said = word ? projectOf(clean(word), slugs) : null;
    // A word after the number that is no project ("in the queue") leaves the reply's project.
    const project = said ? (github.includes(said) ? said : null) : fallback;
    if (project) add({ project, issue: n! });
  }
  return out;
}
