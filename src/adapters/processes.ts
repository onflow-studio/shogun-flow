// The process table, read without a shell: on Linux from /proc, on macOS from `ps` and `lsof`
// started as programs (`execFile`, no shell). Only what `orphans.ts` needs: pid, parent, command
// line, working directory, when it started, the run that started it (`SHOGUN_RUN_ID` in its
// environment, where the process shows it) and the run whose owner's session it is in (`OWNER_MARKER`).
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { promisify } from "node:util";
import { OWNER_MARKER, type Proc } from "../core/orphans.ts";

const run = promisify(execFile);
/** How long `ps` and `lsof` get: one that never answers reads as no answer, like one that failed. */
const LIST_TIMEOUT_MS = 30_000;

/** Every process the daemon's user may see, with its working directory where it can be read. */
export async function listProcesses(): Promise<Proc[]> {
  return process.platform === "linux" ? fromProc() : await fromPs();
}

function fromProc(): Proc[] {
  const out: Proc[] = [];
  // A process's start is in clock ticks since boot (field 22 of its stat); boot is `btime` in /proc/stat.
  const boot = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1] ?? 0) * 1000;
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ppid = Number(fields[1]);
      const started = boot ? boot + Number(fields[19]) * 10 : null;
      const command = readFileSync(`/proc/${name}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
      let cwd: string | null = null;
      try {
        cwd = readlinkSync(`/proc/${name}/cwd`);
      } catch {
        /* another user's */
      }
      let env: string[] = [];
      try {
        env = readFileSync(`/proc/${name}/environ`, "utf8").split("\0");
      } catch {
        /* another user's */
      }
      out.push({ pid, ppid, command, cwd, run: runIn(env), owner: markerIn(env, OWNER_MARKER), started });
    } catch {
      /* gone meanwhile */
    }
  }
  return out;
}

async function fromPs(): Promise<Proc[]> {
  // `lstart` is five words, `Wed Oct 21 14:00:09 2026`, in the machine's time zone.
  const ps = await run("ps", ["-axo", "pid=,ppid=,lstart=,args="], { maxBuffer: 16 * 1024 * 1024, timeout: LIST_TIMEOUT_MS, env: { ...process.env, LC_ALL: "C" } }).catch(() => ({ stdout: "" }));
  const procs = new Map<number, Proc>();
  for (const line of ps.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const started = Date.parse(m[3]!);
    procs.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), command: m[4]!, cwd: null, run: null, started: Number.isNaN(started) ? null : started });
  }
  // `ps -E` adds the environment after the command line, for the owner's own processes.
  const env = await run("ps", ["-axEwwo", "pid=,args="], { maxBuffer: 64 * 1024 * 1024, timeout: LIST_TIMEOUT_MS }).catch(() => ({ stdout: "" }));
  for (const line of env.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    const p = m && procs.get(Number(m[1]));
    if (!p) continue;
    const words = m[2]!.split(" ");
    p.run = runIn(words);
    p.owner = markerIn(words, OWNER_MARKER);
  }
  // `lsof -d cwd` for every process at once: one `p<pid>` line, then its `n<path>`.
  const lsof = await run("lsof", ["-a", "-d", "cwd", "-F", "pn", "-w"], { maxBuffer: 16 * 1024 * 1024, timeout: LIST_TIMEOUT_MS }).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "" }));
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

/** The run id among `NAME=value` words, or null. */
export function runIn(words: string[]): string | null {
  return markerIn(words, "SHOGUN_RUN_ID");
}

/** The value of `name` among `NAME=value` words, the last one winning; null when absent or empty. */
export function markerIn(words: string[], name: string): string | null {
  const w = words.findLast((x) => x.startsWith(`${name}=`));
  return w ? w.slice(name.length + 1) || null : null;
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
