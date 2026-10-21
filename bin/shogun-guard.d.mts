export const COMMIT_TIMEOUT_MS: number;
export const LONE_VERBS: string[];
export function loneGit(command: string, tmp?: string): { args: string[]; verb: string } | { why: string } | null;
export function runCommit(args: string[], o: { cwd: string; pinned?: Record<string, string>; env?: NodeJS.ProcessEnv; timeoutMs?: number }): { code: number; output: string };
export function gitResult(r: { code: number; output: string }, verb?: string): string;
