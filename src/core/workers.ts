// How many workers one session's test runners may use (pure): a test run sizes its pool to the
// machine's cores, so several agents testing at once would each take every core. Each session
// starts with its share instead, as the variables the runners read.

/**
 * A session's share of the machine: `setting` when the project names one (`dispatch.testWorkers`),
 * none for 0, and unset the working cores shared by the machine's cap of agents, never under 2.
 */
export function workerCap(setting: number | null, cores: number, agents: number): number | null {
  if (setting === 0) return null;
  if (setting !== null) return setting;
  return Math.max(2, Math.floor(cores / Math.max(1, agents)));
}

/**
 * What a session starts with under `cap`, each only where nothing set it already (`defaultLines`):
 * `VITEST_MAX_WORKERS` (Vitest's `maxWorkers`) and `TURBO_CONCURRENCY` (turbo's `--concurrency`).
 * Jest reads no variable for its workers, so it gets none.
 */
export function workerEnv(cap: number | null): Record<string, string> {
  return cap === null ? {} : { VITEST_MAX_WORKERS: String(cap), TURBO_CONCURRENCY: String(cap) };
}
