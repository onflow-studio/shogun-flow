// The process table, read without a shell: on Linux from /proc, on macOS from `ps` and `lsof`
// started as programs (`execFile`, no shell). Only what `orphans.ts` needs: pid, parent, command
// line and working directory.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { promisify } from "node:util";
import type { Proc } from "../core/orphans.ts";

const run = promisify(execFile);

/** Every process the daemon's user may see, with its working directory where it can be read. */
export async function listProcesses(): Promise<Proc[]> {
  return process.platform === "linux" ? fromProc() : await fromPs();
}

function fromProc(): Proc[] {
  const out: Proc[] = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      const command = readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
      let cwd: string | null = null;
      try {
        cwd = readlinkSync(`/proc/${name}/cwd`);
      } catch {
        /* another user's */
      }
      out.push({ pid, ppid, command, cwd });
    } catch {
      /* gone meanwhile */
    }
  }
  return out;
}

async function fromPs(): Promise<Proc[]> {
  const ps = await run("ps", ["-axo", "pid=,ppid=,args="], { maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: "" }));
  const procs = new Map<number, Proc>();
  for (const line of ps.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), command: m[3]!, cwd: null });
  }
  // `lsof -d cwd` for every process at once: one `p<pid>` line, then its `n<path>`.
  const lsof = await run("lsof", ["-a", "-d", "cwd", "-F", "pn", "-w"], { maxBuffer: 16 * 1024 * 1024 }).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "" }));
  let pid = 0;
  for (const line of lsof.stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) {
      const p = procs.get(pid);
      if (p) p.cwd = line.slice(1);
    }
  }
  return [...procs.values()];
}

/** Ends a process: a term, then a kill five seconds later if it is still there. True when it is gone. */
export async function endProcess(pid: number, graceMs = 5000): Promise<boolean> {
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return !alive();
  }
  const until = Date.now() + graceMs;
  while (Date.now() < until) {
    if (!alive()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* gone */
  }
  await new Promise((r) => setTimeout(r, 200));
  return !alive();
}
