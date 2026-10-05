import os from "node:os";
import type { Machine } from "../core/dispatcher.ts";
import { exec } from "./exec.ts";

/**
 * How busy this machine is. On macOS `os.freemem()` counts only untouched pages, a few percent
 * on a healthy machine, so the kernel's own figure is read there instead.
 */
export async function measureMachine(): Promise<Machine> {
  const loadPerCore = os.loadavg()[0]! / Math.max(1, os.cpus().length);
  let freeMemory = os.freemem() / os.totalmem();
  if (process.platform === "darwin") {
    const level = await exec("sysctl", ["-n", "kern.memorystatus_level"], undefined, 2000);
    const percent = Number(level.stdout.trim());
    if (level.code === 0 && level.stdout.trim() && percent >= 0 && percent <= 100) freeMemory = percent / 100;
  }
  return { loadPerCore, freeMemory };
}
