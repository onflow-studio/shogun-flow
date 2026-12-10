import { describe, expect, it } from "vitest";
import { LoopHealth, loopLine, STUCK_AFTER, stuckLine } from "../src/core/loops.ts";
import { markerIn, runIn } from "../src/adapters/processes.ts";
import { commandLine, leftAlone, ORPHAN_AFTER_MS, orphansOf, OWNER_MARKER, staleWorktrees, under, worktreeStates, type Proc, type WorktreeState } from "../src/core/orphans.ts";

const ROOT = "/tmp/repo/.shogun/worktrees";
const HOUR = 3_600_000;
const proc = (pid: number, cwd: string | null, command = "node server.js", run: string | null = "r1"): Proc => ({ pid, ppid: 1, command, cwd, run });
const tree = (name: string, over: Partial<WorktreeState> = {}): WorktreeState => ({ name, dir: `${ROOT}/${name}`, run: null, live: false, ...over });

describe("what counts as an orphan", () => {
  const now = 10 * HOUR;
  const trees = [
    tree("issue-7", { live: true, run: { id: "r7", issue: "7", status: "working", ended_at: null } }),
    tree("issue-8", { run: { id: "r8", issue: "8", status: "done", ended_at: now - 2 * HOUR }, worked: [[now - 3 * HOUR, now - 2 * HOUR]] }),
    tree("issue-9", { run: { id: "r9", issue: "9", status: "done", ended_at: now - 10 * 60_000 } }),
  ];

  it("names the processes in a worktree that is gone, or whose run ended over an hour ago, and nothing else", () => {
    const procs = [
      proc(100, `${ROOT}/issue-7/apps/web`), // a live run's: never
      proc(101, `${ROOT}/issue-8`, "pnpm vitest --watch"), // its run ended two hours ago
      proc(102, `${ROOT}/issue-9/packages`), // ended ten minutes ago: too soon
      proc(103, `${ROOT}/issue-5`, "chrome --headless"), // the worktree is gone
      proc(104, "/tmp/repo", "node dist/cli.js start"), // the repository itself: outside the root
      proc(105, "/Users/someone/other", "vim"), // elsewhere
      proc(106, ROOT), // the root itself: not a worktree
      proc(107, null), // unknown cwd
      proc(108, `${ROOT}/issue-5`, "self"), // the daemon's own pid
    ];
    expect(orphansOf(procs, trees, ROOT, now, [108])).toEqual([
      { pid: 101, command: "pnpm vitest --watch", worktree: "issue-8", why: "its run ended" },
      { pid: 103, command: "chrome --headless", worktree: "issue-5", why: "the worktree is gone" },
    ]);
    // Once the young one's run is an hour over, it goes too.
    expect(orphansOf([proc(102, `${ROOT}/issue-9`)], trees, ROOT, now + ORPHAN_AFTER_MS, []).map((o) => o.pid)).toEqual([102]);
  });

  it("never ends a process no run started, and lists those in a worktree no live run uses", () => {
    const procs = [
      { ...proc(200, `${ROOT}/issue-8`, "docker mcp gateway run", null), started: now - HOUR }, // the owner's session went in after the run
      proc(201, `${ROOT}/issue-5`, "chrome --type=renderer", null), // worktree gone, nothing says a run's
      proc(202, `${ROOT}/issue-7`, "vim", null), // a live run's worktree: not listed either
      proc(203, `${ROOT}/issue-8`, "pnpm dev"), // marked: a run's
      { ...proc(204, `${ROOT}/issue-8`, "next dev", null), ppid: 203 }, // its child, sandboxed: no marker shown
      { ...proc(205, `${ROOT}/issue-8`, "vite", null), started: now - 150 * 60_000 }, // started while the run worked
    ];
    expect(orphansOf(procs, trees, ROOT, now).map((o) => o.pid)).toEqual([203, 204, 205]);
    expect(leftAlone(procs, trees, ROOT)).toEqual([
      { pid: 200, command: "docker mcp gateway run", worktree: "issue-8" },
      { pid: 201, command: "chrome --type=renderer", worktree: "issue-5" },
    ]);
  });

  it("leaves the owner's session on a run, and what it started, to that run's cleanup", () => {
    const procs = [
      // Started while the run worked, in its worktree: the owner's session there, and a dev server it ran.
      { ...proc(300, `${ROOT}/issue-8`, "claude --permission-mode default", null), owner: "r8", started: now - 150 * 60_000 },
      { ...proc(301, `${ROOT}/issue-8`, "pnpm dev", null), ppid: 300, started: now - 140 * 60_000 },
      { ...proc(302, `${ROOT}/issue-5`, "stripe listen", null), owner: "r5", started: now - 150 * 60_000 },
    ];
    expect(orphansOf(procs, trees, ROOT, now)).toEqual([]);
    expect(leftAlone(procs, trees, ROOT).map((l) => l.pid)).toEqual([300, 301, 302]);
    expect(markerIn(["PATH=/bin", `${OWNER_MARKER}=r8`], OWNER_MARKER)).toBe("r8");
  });

  it("reads the run off a process's environment", () => {
    expect(runIn(["PATH=/bin", "SHOGUN_RUN_ID=abc123", "HOME=/x"])).toBe("abc123");
    expect(runIn(["node", "server.js", "PATH=/bin"])).toBeNull();
    expect(runIn(["SHOGUN_RUN_ID="])).toBeNull();
  });

  it("keeps the command line short and never a value that looks like a secret", () => {
    expect(commandLine("node app.js --token=abcdef123456 --api-key=xyz")).toBe("node app.js --token=… --api-key=…");
    expect(commandLine(`node app.js ${"a".repeat(40)}`)).toBe("node app.js …");
    expect(commandLine(`node ${"x ".repeat(100)}`).length).toBe(120);
    expect(commandLine("pnpm test")).toBe("pnpm test");
  });

  it("tells inside from outside the root, the root itself excluded", () => {
    expect(under(`${ROOT}/issue-7`, ROOT)).toBe(true);
    expect(under(`${ROOT}/issue-7/deep/er`, ROOT)).toBe(true);
    expect(under(ROOT, ROOT)).toBe(false);
    expect(under("/tmp/repo", ROOT)).toBe(false);
    expect(under(`${ROOT}-other/x`, ROOT)).toBe(false);
  });

  it("builds each worktree's state from the folder and the runs on it, the live run first, and lists the stale ones", () => {
    const runs = [
      { id: "old", issue: "7", status: "done" as const, started_at: 0, ended_at: 1, workdir: `${ROOT}/issue-7` },
      { id: "live", issue: "7", status: "working" as const, started_at: 2, ended_at: null, workdir: `${ROOT}/issue-7` },
      { id: "r8", issue: "8", status: "failed" as const, started_at: 3, ended_at: 5, workdir: `${ROOT}/issue-8` },
    ];
    const states = worktreeStates([`${ROOT}/issue-7`, `${ROOT}/issue-8`, `${ROOT}/issue-99`], runs, (s) => s === "working");
    expect(states).toEqual([
      { name: "issue-7", dir: `${ROOT}/issue-7`, run: { id: "live", issue: "7", status: "working", ended_at: null }, live: true, worked: [[2, null], [0, 1]] },
      { name: "issue-8", dir: `${ROOT}/issue-8`, run: { id: "r8", issue: "8", status: "failed", ended_at: 5 }, live: false, worked: [[3, 5]] },
      { name: "issue-99", dir: `${ROOT}/issue-99`, run: null, live: false, worked: [] },
    ]);
    expect(staleWorktrees(states).map((w) => w.name)).toEqual(["issue-8", "issue-99"]);
  });
});

describe("the loops' health", () => {
  it("calls a loop stuck once its work has run three intervals without finishing, and not after a restart", () => {
    const h = new LoopHealth();
    h.add("monitor", 1000);
    h.add("gauge", 1000);
    expect(h.stuck(0)).toEqual([]);
    h.tick("monitor", 0);
    h.tick("gauge", 0);
    h.done("gauge", 100);
    expect(h.stuck(2999)).toEqual([]);
    expect(h.stuck(STUCK_AFTER * 1000).map((l) => l.name)).toEqual(["monitor"]);
    h.restarted("monitor", 3000);
    expect(h.stuck(5000)).toEqual([]);
    expect(h.view().find((l) => l.name === "monitor")).toMatchObject({ restarts: 1, running: false, lastDone: 3000 });
    // A loop that finishes each pass is never stuck, however long ago it first ticked.
    h.tick("gauge", 4000);
    h.done("gauge", 4010);
    expect(h.stuck(100_000)).toEqual([]);
  });

  it("is busy while a pass runs, so the next tick waits, and free again once it ends or the watchdog restarts it", () => {
    const h = new LoopHealth();
    h.add("monitor", 1000);
    expect(h.busy("monitor")).toBe(false);
    h.tick("monitor", 0);
    expect(h.busy("monitor")).toBe(true);
    h.done("monitor", 500);
    expect(h.busy("monitor")).toBe(false);
    h.tick("monitor", 1000);
    h.restarted("monitor", 4000);
    expect(h.busy("monitor")).toBe(false);
  });

  it("gives a loop its own stuck time, counts its restarts and hands back the stuck ones as they stood", () => {
    const h = new LoopHealth();
    h.add("dispatch", 5000, 600_000);
    h.tick("dispatch", 0);
    expect(h.stuck(15_000)).toEqual([]);
    const [stuck] = h.stuck(600_000);
    expect(stuck).toMatchObject({ name: "dispatch", lastTick: 0, lastDone: null });
    expect(h.restartsOf("dispatch")).toBe(0);
    h.restarted("dispatch", 600_000);
    expect(h.restartsOf("dispatch")).toBe(1);
    // What the watchdog says of the stuck pass is read from before the restart.
    expect(stuck!.lastDone).toBeNull();
  });

  it("leaves a slow pass that keeps moving alone, and calls it stuck only once it has made no progress for its stuck time", () => {
    const h = new LoopHealth();
    h.add("monitor", 15_000, 90_000);
    h.tick("monitor", 0);
    // A pass under load: a step every 40 s, four minutes long, sixteen intervals.
    for (let t = 40_000; t <= 240_000; t += 40_000) {
      h.progress("monitor", t, `acme/widgets: the builder run on #${t / 40_000}`);
      expect(h.stuck(t + 39_000)).toEqual([]);
      expect(h.busy("monitor")).toBe(true);
    }
    // Something it waited for came back: progress, and the step it is on stays.
    h.progress("monitor", 250_000);
    expect(h.view()[0]).toMatchObject({ lastProgress: 250_000, doing: "acme/widgets: the builder run on #6" });
    expect(h.stuck(339_999)).toEqual([]);
    const [stuck] = h.stuck(340_000);
    expect(stuck).toMatchObject({ name: "monitor", lastTick: 0, lastProgress: 250_000, doing: "acme/widgets: the builder run on #6" });
    h.restarted("monitor", 340_000);
    // The pass it gave up on reports nothing into the loop started since, and a new pass starts clean.
    h.progress("monitor", 341_000, "acme/widgets: the merge line");
    expect(h.view()[0]).toMatchObject({ running: false, lastProgress: 250_000 });
    h.tick("monitor", 355_000);
    expect(h.view()[0]).toMatchObject({ running: true, lastProgress: 355_000, doing: null });
    expect(h.stuck(444_999)).toEqual([]);
    expect(h.stuck(445_000).map((l) => l.name)).toEqual(["monitor"]);
  });

  it("says what a pass it gave up on was doing: how long it stood still, its step and what it waited for", () => {
    const h = new LoopHealth();
    h.add("monitor", 15_000, 90_000);
    h.tick("monitor", 0);
    expect(stuckLine(h.stuck(90_000)[0]!, 90_000)).toBe("the monitor loop made no progress in 90 s: the pass was cancelled and the loop started again");
    h.progress("monitor", 30_000, "acme/widgets: following pull request #57");
    const [stuck] = h.stuck(122_000);
    expect(stuckLine(stuck!, 122_000, ["gh pr view 57 in widgets (92 s)"])).toBe(
      "the monitor loop made no progress in 92 s, 122 s into its pass, on acme/widgets: following pull request #57, waiting for gh pr view 57 in widgets (92 s): the pass was cancelled and the loop started again",
    );
    expect(stuckLine(stuck!, 122_000, ["a (1 s)", "b (1 s)", "c (1 s)", "d (1 s)", "e (1 s)"])).toContain("waiting for a (1 s), b (1 s), c (1 s) and 2 more:");
    expect(loopLine(h.view()[0]!, 60_000)).toBe("monitor: every 15 s, last 1 min ago (still working on acme/widgets: following pull request #57)");
  });

  it("says each loop's last tick in words", () => {
    const h = new LoopHealth();
    h.add("dispatch", 5000);
    h.add("monitor", 15_000);
    const [dispatch, monitor] = h.view();
    expect(loopLine(dispatch!, 0)).toBe("dispatch: every 5 s, last not yet");
    h.tick("monitor", 0);
    h.done("monitor", 10);
    expect(loopLine(h.view()[1]!, 65_000)).toBe("monitor: every 15 s, last 1 min ago");
    h.tick("monitor", 70_000);
    expect(loopLine(h.view()[1]!, 100_000)).toBe("monitor: every 15 s, last 30 s ago (still working)");
    h.restarted("monitor", 100_000);
    expect(loopLine(h.view()[1]!, 100_000)).toBe("monitor: every 15 s, last 30 s ago, restarted 1×");
    void monitor;
  });
});
