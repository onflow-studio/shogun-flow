import { execFileSync } from "node:child_process";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { defaultLines } from "../src/adapters/exec.ts";
import { busyShare, cpuMeter, cpuTimes, cpuWindow, type CpuTimes } from "../src/adapters/machine.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { heldReason, MACHINE_LIMITS, planDispatch } from "../src/core/dispatcher.ts";
import { sampleOf } from "../src/core/metrics.ts";
import type { Issue, LaunchRequest } from "../src/core/types.ts";
import { workerCap, workerEnv } from "../src/core/workers.ts";
import { MachineBar } from "../src/web/Overview.tsx";

const at = (sec: number, idle: number, total: number): CpuTimes => ({ at: sec * 1000, idle, total });
const core = (idle: number, busy: number) => ({ model: "", speed: 0, times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the CPU's busy share", () => {
  it("adds every core's times up", () => {
    expect(cpuTimes([core(900, 100), core(500, 500)], 7)).toEqual({ at: 7, idle: 1400, total: 2000 });
  });

  it("is the time not idle between two readings", () => {
    expect(busyShare(at(0, 1000, 2000), at(10, 1400, 3000))).toBeCloseTo(0.6);
    expect(busyShare(at(0, 0, 0), at(10, 1000, 1000))).toBe(0);
    expect(busyShare(at(0, 0, 0), at(10, 0, 1000))).toBe(1);
  });

  it("is unknown when the counters did not move: a platform without CPU times", () => {
    expect(busyShare(at(0, 0, 0), at(10, 0, 0))).toBeNull();
    expect(busyShare(at(0, 500, 1000), at(10, 500, 1000))).toBeNull();
  });

  it("four slow cores pinned by background work leave a machine with idle fast cores far from full", () => {
    // 16 cores over 10 s: 4 fully busy, 12 at 35%.
    const total = 16 * 10_000;
    const idle = 12 * 6_500;
    expect(busyShare(at(0, 0, 0), at(10, idle, total))).toBeCloseTo(0.5125);
  });

  it("keeps a minute of readings: the newest one a minute old and every newer one", () => {
    let kept: CpuTimes[] = [];
    for (let s = 0; s <= 90; s += 10) kept = cpuWindow(kept, at(s, s, s));
    expect(kept.map((r) => r.at / 1000)).toEqual([30, 40, 50, 60, 70, 80, 90]);
    expect(cpuWindow([], at(5, 0, 0))).toHaveLength(1);
  });

  it("is averaged over the minute, so one spike does not hold the starts", async () => {
    // Idle at 80% for a minute, then one reading of 10 s fully busy.
    const readings = [at(0, 0, 0), at(0.25, 200, 250), at(30, 24_000, 30_000), at(60, 48_000, 60_000), at(70, 48_000, 70_000)];
    const meter = cpuMeter(() => readings.shift()!, 60_000, 0);
    expect(await meter()).toBeCloseTo(0.2);
    expect(await meter()).toBeCloseTo(0.2);
    expect(await meter()).toBeCloseTo(0.2);
    const spike = await meter();
    expect(spike).toBeCloseTo(1 - 48_000 / 70_000);
    expect(heldReason({ loadPerCore: 9, cpuBusy: spike, freeMemory: 0.5 })).toBeNull();
  });
});

describe("the load gate", () => {
  const issue = (n: number): Issue => ({ id: String(n), title: `issue ${n}`, body: "", url: `https://github.com/acme/widgets/issues/${n}`, labels: ["ready"] });

  it("holds the starts on the CPU in use, in the words of what is measured", () => {
    expect(MACHINE_LIMITS.maxCpuBusy).toBe(0.85);
    expect(heldReason({ loadPerCore: 0.5, cpuBusy: 0.92, freeMemory: 0.5 })).toBe("held: CPU 92% busy (limit 85%)");
    expect(heldReason({ loadPerCore: 0.5, cpuBusy: 0.85, freeMemory: 0.5 })).toBeNull();
    expect(heldReason({ loadPerCore: 0.5, cpuBusy: 0.7, freeMemory: 0.5 }, { maxCpuBusy: 0.6, maxLoadPerCore: 2, minFreeMemory: 0.1 })).toBe("held: CPU 70% busy (limit 60%)");
  });

  it("does not hold on a high load average while the CPU has room", () => {
    const machine = { loadPerCore: 9.15, cpuBusy: 0.5, freeMemory: 0.44 };
    expect(heldReason(machine)).toBeNull();
    const plan = planDispatch({ mode: "live", cap: 2, ready: [issue(1)], live: [], machine });
    expect(plan.held).toBeNull();
    expect(plan.start.map((i) => i.id)).toEqual(["1"]);
  });

  it("falls back to the load average where the CPU's share cannot be read", () => {
    expect(heldReason({ loadPerCore: 8.5, cpuBusy: null, freeMemory: 0.5 })).toBe("held: load 8.5 per core (limit 2)");
    expect(heldReason({ loadPerCore: 8.5, freeMemory: 0.5 })).toBe("held: load 8.5 per core (limit 2)");
    expect(heldReason({ loadPerCore: 1.5, cpuBusy: null, freeMemory: 0.5 })).toBeNull();
  });

  it("still holds on memory, whatever the CPU says", () => {
    expect(heldReason({ loadPerCore: 9, cpuBusy: 0.3, freeMemory: 0.06 })).toBe("held: 6% memory free (limit 10%)");
    const plan = planDispatch({ mode: "live", cap: 2, ready: [issue(1)], live: [], machine: { loadPerCore: 0.2, cpuBusy: 0.95, freeMemory: 0.5 } });
    expect(plan.held).toBe("held: CPU 95% busy (limit 85%)");
    expect(plan.start).toEqual([]);
  });

  it("takes its limit from the config, and an older config's load limit still parses", () => {
    expect(ConfigSchema.parse({}).dispatch).toMatchObject({ maxCpuBusy: 0.85, maxLoadPerCore: 2, minFreeMemory: 0.1, testWorkers: null });
    expect(ConfigSchema.parse({ dispatch: { maxLoadPerCore: 4 } }).dispatch).toMatchObject({ maxCpuBusy: 0.85, maxLoadPerCore: 4 });
    expect(ConfigSchema.parse({ dispatch: { maxCpuBusy: 1 } }).dispatch.maxCpuBusy).toBe(1);
    expect(ConfigSchema.safeParse({ dispatch: { maxCpuBusy: 0 } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ dispatch: { maxCpuBusy: 1.2 } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ dispatch: { testWorkers: -1 } }).success).toBe(false);
  });

  it("keeps the load average's meaning in the samples and stores the CPU beside it", () => {
    const sample = sampleOf({ ts: 60_000, agents: 1, merges: 0, opened: 0, answered: 0, machine: { loadPerCore: 9.15, cpuBusy: 0.5, freeMemory: 0.44 }, headroom: {} });
    expect(sample).toMatchObject({ load: 9.15, cpu: 0.5, memory: 0.44 });
    expect(sampleOf({ ts: 0, agents: 0, merges: 0, opened: 0, answered: 0, machine: { loadPerCore: 1, freeMemory: 0.4 }, headroom: {} }).cpu).toBeNull();
    const db = new Db(":memory:");
    db.sample(sample);
    db.sample({ ts: 120_000, agents: 0, merges: 0, opened: 0, answered: 0, load: 1, memory: 0.4, headroom: {} });
    expect(db.metrics(0, 200_000).map((s) => [s.load, s.cpu])).toEqual([[9.15, 0.5], [1, null]]);
  });

  it("the machine bar shows what holds the starts", () => {
    const limits = { maxCpuBusy: 0.85, maxLoadPerCore: 2, minFreeMemory: 0.1 };
    const busy = text(renderToStaticMarkup(h(MachineBar, { data: { live: 1, maxAgents: 4, machine: { loadPerCore: 9.15, cpuBusy: 0.92, freeMemory: 0.5, limits } } })));
    expect(busy).toContain("92% busy");
    expect(busy).not.toContain("per core");
    const unread = text(renderToStaticMarkup(h(MachineBar, { data: { live: 1, maxAgents: 4, machine: { loadPerCore: 2.5, cpuBusy: null, freeMemory: 0.5, limits } } })));
    expect(unread).toContain("2.5 per core");
  });
});

describe("the cap on a session's test workers", () => {
  it("shares the working cores by the machine's cap of agents, never under two", () => {
    expect(workerCap(null, 16, 6)).toBe(2);
    expect(workerCap(null, 12, 6)).toBe(2);
    expect(workerCap(null, 16, 3)).toBe(5);
    expect(workerCap(null, 4, 6)).toBe(2);
    expect(workerCap(null, 8, 0)).toBe(8);
  });

  it("takes the project's own number, and none at 0", () => {
    expect(workerCap(4, 16, 6)).toBe(4);
    expect(workerCap(1, 16, 6)).toBe(1);
    expect(workerCap(0, 16, 6)).toBeNull();
  });

  it("is said in the variables the runners read", () => {
    expect(workerEnv(2)).toEqual({ VITEST_MAX_WORKERS: "2", TURBO_CONCURRENCY: "2" });
    expect(workerEnv(null)).toEqual({});
  });

  const run = (lines: string[], env: Record<string, string>) =>
    execFileSync("/bin/bash", ["-c", [...lines, 'printf "%s %s" "${VITEST_MAX_WORKERS-unset}" "${TURBO_CONCURRENCY-unset}"'].join("\n")], { env: { PATH: "/usr/bin:/bin", ...env } }).toString();

  it("never overrides what the environment already sets, an empty value among them", () => {
    const lines = defaultLines({ envDefaults: workerEnv(2) });
    expect(run(lines, {})).toBe("2 2");
    expect(run(lines, { VITEST_MAX_WORKERS: "8" })).toBe("8 2");
    expect(run(lines, { VITEST_MAX_WORKERS: "", TURBO_CONCURRENCY: "50%" })).toBe(" 50%");
    expect(run(['export VITEST_MAX_WORKERS=6', ...lines], {})).toBe("6 2");
    expect(defaultLines({})).toEqual([]);
  });

  it("is in a session's launch script after the environment file and the grants, before the run's own variables", () => {
    const req: LaunchRequest = { runId: "r1", name: "#1 x", runDir: "/tmp/r1", workdir: "/tmp/w", promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: { SHOGUN_RUN_ID: "r1" }, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", envFile: { path: "/tmp/env", command: "read-env" }, grants: { command: "read-grants" }, envDefaults: workerEnv(2) };
    const { script } = new ClaudeAgent().launch(req);
    const line = `[ -n "\${VITEST_MAX_WORKERS+x}" ] || export VITEST_MAX_WORKERS='2'`;
    expect(script).toContain(line);
    expect(script).toContain(`[ -n "\${TURBO_CONCURRENCY+x}" ] || export TURBO_CONCURRENCY='2'`);
    expect(script.indexOf(line)).toBeGreaterThan(script.indexOf("__shogun_grant"));
    expect(script.indexOf(line)).toBeLessThan(script.indexOf("export SHOGUN_RUN_ID"));
    expect(new ClaudeAgent().launch({ ...req, envDefaults: undefined }).script).not.toContain("VITEST_MAX_WORKERS");
  });
});
