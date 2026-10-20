export const COMMIT_TIMEOUT_MS: number;
export function loneCommit(command: string, tmp?: string): { args: string[] } | { why: string } | null;
export function runCommit(args: string[], o: { cwd: string; pinned?: Record<string, string>; env?: NodeJS.ProcessEnv; timeoutMs?: number }): { code: number; output: string };
export function commitResult(r: { code: number; output: string }): string;
