import os from "node:os";
import type { Machine } from "../core/dispatcher.ts";
import { exec } from "./exec.ts";

/** The CPU's counters at one moment: every core's times added up, in milliseconds since the machine started. */
export interface CpuTimes {
  at: number;
  idle: number;
  total: number;
}

/** How long the busy share is averaged over, so one spike does not hold the starts and one quiet second does not let them go. */
export const CPU_WINDOW_MS = 60_000;
/** How far apart the first two readings are taken, so the first measurement already says a share. */
const FIRST_READING_MS = 250;

/** The counters now, every core added up. */
export function cpuTimes(cpus: Array<{ times: object }> = os.cpus(), at = Date.now()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    for (const [name, ms] of Object.entries(c.times as Record<string, number>)) {
      total += ms;
      if (name === "idle") idle += ms;
    }
  }
  return { at, idle, total };
}

/**
 * The share of CPU time that was not idle between two readings, 0 to 1. Null when the counters did
 * not move: a platform that reports no CPU times reads zeros, and the load average is used instead.
 */
export function busyShare(from: CpuTimes, to: CpuTimes): number | null {
  const total = to.total - from.total;
  if (!(total > 0)) return null;
  return Math.min(1, Math.max(0, 1 - (to.idle - from.idle) / total));
}

/** The readings kept once `next` is taken: the newest one at least `ms` old and every newer one, so the first and the last are about `ms` apart. */
export function cpuWindow(kept: CpuTimes[], next: CpuTimes, ms = CPU_WINDOW_MS): CpuTimes[] {
  const all = [...kept, next];
  let first = 0;
  all.forEach((r, i) => {
    if (next.at - r.at >= ms) first = i;
  });
  return all.slice(first);
}

/** Reads the busy share over the last `ms`, one reading a call; the first call takes two, a moment apart. */
export function cpuMeter(read: () => CpuTimes = cpuTimes, ms = CPU_WINDOW_MS, firstMs = FIRST_READING_MS): () => Promise<number | null> {
  let kept: CpuTimes[] = [];
  return async () => {
    if (!kept.length) {
      kept = [read()];
      await new Promise((done) => setTimeout(done, firstMs));
    }
    kept = cpuWindow(kept, read(), ms);
    return busyShare(kept[0]!, kept.at(-1)!);
  };
}

const meter = cpuMeter();

/**
 * How busy this machine is: the CPU's busy share over the last minute, the load average (what holds
 * the starts where the CPU's times cannot be read) and the free memory. On macOS `os.freemem()`
 * counts only untouched pages, a few percent on a healthy machine, so the kernel's own figure
 * (`kern.memorystatus_level`, what `memory_pressure` prints) is read there instead.
 */
export async function measureMachine(): Promise<Machine> {
  const loadPerCore = os.loadavg()[0]! / Math.max(1, os.cpus().length);
  const cpuBusy = await meter();
  let freeMemory = os.freemem() / os.totalmem();
  if (process.platform === "darwin") {
    const level = await exec("sysctl", ["-n", "kern.memorystatus_level"], undefined, 2000);
    const percent = Number(level.stdout.trim());
    if (level.code === 0 && level.stdout.trim() && percent >= 0 && percent <= 100) freeMemory = percent / 100;
  }
  return { loadPerCore, cpuBusy, freeMemory };
}

/**
 * The cores that do the work: on Apple silicon the performance cores alone (background work queues
 * on the efficiency cores), every core elsewhere.
 */
export async function workCores(): Promise<number> {
  const all = Math.max(1, os.availableParallelism());
  if (process.platform !== "darwin") return all;
  const level = await exec("sysctl", ["-n", "hw.perflevel0.logicalcpu"], undefined, 2000);
  const n = Number(level.stdout.trim());
  return level.code === 0 && Number.isInteger(n) && n >= 1 && n <= all ? n : all;
}

export interface MachineGauge {
  /** The last measurement. Reading it never measures. */
  last(): Machine;
  /** Measures now and keeps the result. Calls that overlap share one measurement. */
  refresh(): Promise<Machine>;
}

/** Keeps the last measurement, so the machine is measured when the daemon decides, not on every read. */
export async function machineGauge(measure: () => Promise<Machine> = measureMachine): Promise<MachineGauge> {
  let kept = await measure();
  let measuring: Promise<Machine> | null = null;
  const refresh = (): Promise<Machine> =>
    (measuring ??= measure()
      .then((m) => (kept = m))
      .finally(() => (measuring = null)));
  return { last: () => kept, refresh };
}
