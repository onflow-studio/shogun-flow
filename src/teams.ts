// Teams: the owner's grouping of projects, kept on the machine like the hues (`~/.shogun/config.json`,
// `teams`: a team's name by project path). A project without one is in no team. The owner's order of
// the projects stays the order; a team appears where its first project does, and the projects in no
// team come last, under no name (the board calls that group "other projects").

export interface TeamGroup {
  /** The team's name; null for the projects in no team. */
  name: string | null;
  /** Its projects, in the owner's order. */
  projects: string[];
}

/** A team's name as kept: trimmed, one line, 40 characters at most; null when empty. */
export function teamName(raw: string | null | undefined): string | null {
  const name = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return name || null;
}

/**
 * The projects grouped by team, in the owner's order: a team where its first project is, the
 * projects in no team last. `teamOf` names each project's team (null for none).
 */
export function teamsOf(projects: string[], teamOf: (project: string) => string | null): TeamGroup[] {
  const groups: TeamGroup[] = [];
  const loose: string[] = [];
  for (const p of projects) {
    const name = teamName(teamOf(p));
    if (!name) {
      loose.push(p);
      continue;
    }
    const g = groups.find((x) => x.name === name);
    if (g) g.projects.push(p);
    else groups.push({ name, projects: [p] });
  }
  if (loose.length) groups.push({ name: null, projects: loose });
  return groups;
}

/** Whether any project is in a team: with none, the board shows no groups at all. */
export function hasTeams(groups: TeamGroup[]): boolean {
  return groups.some((g) => g.name !== null);
}

/** The team names in use, each once, in the order the groups have them. */
export function teamNames(groups: TeamGroup[]): string[] {
  return groups.flatMap((g) => (g.name ? [g.name] : []));
}

/**
 * The team a project lands in when dragged to `index` in the whole list: the team of its new
 * neighbours when both are in the same team, else the one it was in. So a drop inside a team
 * joins it, and a drop between two teams keeps the project's own.
 */
export function teamAt(order: string[], project: string, teamOf: (project: string) => string | null): string | null {
  const i = order.indexOf(project);
  if (i < 0) return teamOf(project);
  const before = i > 0 ? teamName(teamOf(order[i - 1]!)) : undefined;
  const after = i < order.length - 1 ? teamName(teamOf(order[i + 1]!)) : undefined;
  if (before !== undefined && after !== undefined) return before === after ? before : teamName(teamOf(project));
  if (before !== undefined) return before;
  if (after !== undefined) return after;
  return teamName(teamOf(project));
}
