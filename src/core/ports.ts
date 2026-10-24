// The ports a run's local stack may use (pure): each run with the stack holds a slot of its own,
// `STACK_PORTS` ports from `STACK_PORT_BASE`, clear of the usual dev ports (3000, 5173, 8080) and the
// services' own, so two live runs never start their app on one port.

/** The first port of the first slot. */
export const STACK_PORT_BASE = 42000;
/** How many ports a slot holds. */
export const STACK_PORTS = 10;
/** How many slots there are: more than the machine's cap. */
export const STACK_SLOTS = 50;

/** A slot's range, as `SHOGUN_PORTS` says it: slot 1 is `42010-42019`. */
export function slotRange(slot: number): string {
  const from = STACK_PORT_BASE + slot * STACK_PORTS;
  return `${from}-${from + STACK_PORTS - 1}`;
}

/** The first and last port of a range (`42010-42019`), or null when it is not one. */
export function rangePorts(range: string): { from: number; to: number } | null {
  const m = /^(\d+)-(\d+)$/.exec(range);
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return from <= to ? { from, to } : null;
}

/**
 * What a session with the stack starts with: its range (`SHOGUN_PORTS`), its first port (`PORT`, which
 * most dev servers read), and the flag the sandbox probe reads (`SHOGUN_LOCAL_STACK`, `bin/shogun-probe.sh`).
 */
export function stackEnv(range: string): Record<string, string> {
  return { SHOGUN_PORTS: range, PORT: String(rangePorts(range)?.from ?? ""), SHOGUN_LOCAL_STACK: "1" };
}

/** What a run that wanted the stack is told when every range is held: it starts with the stack off. */
export const NO_PORTS = "no free port range: the local stack is off for this run";

/**
 * The range a new run takes: the lowest slot that no live run holds (`taken`, their ranges) and
 * that does not hold the daemon's port; null when every slot is taken.
 */
export function portRange(taken: string[], daemonPort: number): string | null {
  const held = new Set(taken);
  for (let slot = 0; slot < STACK_SLOTS; slot++) {
    const range = slotRange(slot);
    const { from, to } = rangePorts(range)!;
    if (held.has(range) || (daemonPort >= from && daemonPort <= to)) continue;
    return range;
  }
  return null;
}
