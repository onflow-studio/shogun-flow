// The one question a project asks about its ready issues stuck on blockers nobody queued (pure).
// The dispatcher's `stuckOn` lists them issue by issue; here they become one card per project: the
// missing blockers, and under each the issues it holds up, with one set of choices for all of them.
// What the owner already said is kept out of it: a wait they skipped is the `unblock` setting, which
// `stuckOn` already honours, and a blocker whose card they dismissed is not asked about again.
import type { Stuck } from "./dispatcher.ts";
import { issueOrder, issueRef } from "./outcome.ts";
import type { Choice } from "./types.ts";

/** By waiting issue, the unqueued blockers it is asked about. */
export type Pairs = Record<string, string[]>;

/** One missing blocker and the issues it holds up. */
export interface BlockerGroup {
  blocker: string;
  issues: string[];
}

/** What a card names of an issue: its title and address, when known. */
export type About = Record<string, { title: string; url: string } | undefined>;

/** The stuck issues as pairs. */
export function pairsOf(stuck: Stuck[]): Pairs {
  return Object.fromEntries(stuck.map((s) => [s.issue.id, [...s.blockers]]));
}

/** The pairs without the blockers the owner dismissed; an issue left with none is left out. */
export function withoutBlockers(pairs: Pairs, dismissed: string[]): Pairs {
  const out: Pairs = {};
  for (const [issue, blockers] of Object.entries(pairs)) {
    const rest = blockers.filter((id) => !dismissed.includes(id));
    if (rest.length) out[issue] = rest;
  }
  return out;
}

/** The pairs the pass before saw too: a wait is asked about on its second sighting, never on a passing one. */
export function seenBefore(pairs: Pairs, before: Pairs): Pairs {
  const out: Pairs = {};
  for (const [issue, blockers] of Object.entries(pairs)) {
    const both = blockers.filter((id) => before[issue]?.includes(id));
    if (both.length) out[issue] = both;
  }
  return out;
}

/** The pairs without one issue. */
export function withoutIssue(pairs: Pairs, issue: string): Pairs {
  return Object.fromEntries(Object.entries(pairs).filter(([id]) => id !== issue));
}

/** Whether two sets of pairs ask the same thing, whatever their order. */
export function samePairs(a: Pairs, b: Pairs): boolean {
  const flat = (p: Pairs) => Object.entries(p).flatMap(([issue, blockers]) => blockers.map((id) => `${issue}\n${id}`)).sort().join("\n\n");
  return flat(a) === flat(b);
}

/** Every blocker the pairs name, oldest first, each once. */
export function blockersIn(pairs: Pairs): string[] {
  return [...new Set(Object.values(pairs).flat())].sort(issueOrder);
}

/** The pairs by blocker, oldest first: each missing blocker with the issues it holds up. */
export function groupBlockers(pairs: Pairs): BlockerGroup[] {
  return blockersIn(pairs).map((blocker) => ({ blocker, issues: Object.keys(pairs).filter((issue) => pairs[issue]!.includes(blocker)).sort(issueOrder) }));
}

/** How many references a sentence names before it counts the rest. */
const NAMED = 4;

/** `#8`, `#8 and #9`, `#8, #9 and #10`, and past `NAMED` of them `#8, #9, #10 and 4 more`. */
export function refsText(ids: string[]): string {
  const refs = ids.map(issueRef);
  if (refs.length <= 1) return refs[0] ?? "";
  if (refs.length > NAMED) return `${refs.slice(0, NAMED - 1).join(", ")} and ${refs.length - (NAMED - 1)} more`;
  return `${refs.slice(0, -1).join(", ")} and ${refs.at(-1)}`;
}

/**
 * The card: what is missing on its first line, who waits and the question on its second, and as its
 * detail each blocker with its address and the issues it holds up (`groupsIn` reads it back). The
 * choices act on every pair the card covers; the run manager adds its own last one, the typed wait.
 */
export function blockersCardText(pairs: Pairs, about: About, canPlan: boolean): { question: string; detail: string; choices: Choice[] } {
  const groups = groupBlockers(pairs);
  const blockers = groups.map((g) => g.blocker);
  const issues = Object.keys(pairs).sort(issueOrder);
  const one = blockers.length === 1;
  const alone = issues.length === 1;
  const refs = refsText(blockers);
  const waiting = refsText(issues);
  const them = one ? "it" : "them";
  const named = (id: string) => (about[id] ? `${issueRef(id)} ${about[id]!.title}` : issueRef(id));
  const question = `Waiting on ${refs}, which ${one ? "isn't" : "aren't"} queued\n${waiting} ${alone ? "waits" : "wait"} for ${them}. Queue ${them} too, ${canPlan ? `plan ${them} first, ` : ""}or skip the wait?`;
  const detail = groups.map((g) => [named(g.blocker), ...(about[g.blocker] ? [about[g.blocker]!.url] : []), "holds up:", ...g.issues.map((id) => `- ${named(id)}`)].join("\n")).join("\n\n");
  const start = `${waiting} ${alone ? "starts" : "start"}`;
  const choices: Choice[] = [
    { label: `queue ${blockers.length > NAMED ? `all ${blockers.length}` : refs} too`, description: `${refs} ${one ? "is" : "are"} queued to build; ${start} once ${one ? "it is" : "they are"} done` },
    ...(canPlan ? [{ label: `plan ${them} first`, description: `a planner writes ${refs} up first; the plan comes back to you to build` }] : []),
    { label: "skip the wait", description: `${start} on the next pass; ${refs} ${one ? "stays" : "stay"} as ${one ? "it is" : "they are"}` },
  ];
  return { question, detail, choices };
}

/** A reference as a card writes it, back to the issue's id. */
const idOf = (ref: string) => ref.replace(/^#/, "");

/** The blockers a card's detail names, each with the issues it holds up: what `blockersCardText` wrote, read back. */
export function groupsIn(detail: string | null): BlockerGroup[] {
  return (detail ?? "").split(/\n{2,}/).flatMap((block) => {
    const lines = block.split("\n");
    const at = lines.indexOf("holds up:");
    const head = lines[0]?.split(" ")[0];
    if (at < 1 || !head) return [];
    return [{ blocker: idOf(head), issues: lines.slice(at + 1).filter((l) => l.startsWith("- ")).map((l) => idOf(l.slice(2).split(" ")[0]!)) }];
  });
}
