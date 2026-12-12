import { describe, expect, it } from "vitest";
import { commandWords, exec } from "../src/adapters/exec.ts";
import { Tmux } from "../src/adapters/tmux.ts";
import { apart, inPass, Pass, PassCancelled, passStep, passWait } from "../src/core/pass.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a loop's pass", () => {
  it("reports each step and each wait as progress, and says what it waits for, the longest first", () => {
    const beats: Array<string | undefined> = [];
    let now = 0;
    const pass = new Pass("monitor", (step) => beats.push(step), () => now);
    pass.step("acme/widgets: listing its sessions");
    const first = pass.begin("gh pr view 7 in widgets");
    now = 30_000;
    const second = pass.begin("tmux capture-pane");
    now = 62_000;
    expect(pass.waiting()).toEqual(["gh pr view 7 in widgets (62 s)", "tmux capture-pane (32 s)"]);
    first();
    expect(pass.waiting()).toEqual(["tmux capture-pane (32 s)"]);
    second();
    expect(beats).toEqual(["acme/widgets: listing its sessions", undefined, undefined, undefined, undefined]);
    // Once it finished, what it left behind is no longer its progress.
    pass.end();
    pass.step("late");
    pass.begin("late")();
    expect(beats).toHaveLength(5);
  });

  it("ends at its next step or wait once cancelled, and reports nothing more", () => {
    const beats: Array<string | undefined> = [];
    const pass = new Pass("monitor", (step) => beats.push(step));
    const back = pass.begin("gh pr view 7");
    pass.cancel();
    expect(pass.cancelled).toBe(true);
    expect(pass.signal.aborted).toBe(true);
    expect(() => pass.step("acme/widgets: the merge line")).toThrow(PassCancelled);
    expect(() => pass.begin("gh pr list")).toThrow("the monitor pass was given up on");
    back();
    expect(beats).toEqual([undefined]);
  });

  it("is found by what its work calls, awaited or after an await, and not outside it or apart from it", async () => {
    const steps: Array<string | undefined> = [];
    const pass = new Pass("dispatch", (step) => steps.push(step));
    passStep("outside any pass");
    await inPass(pass, async () => {
      passStep("first");
      await wait(1);
      passStep("second");
      apart(() => passStep("apart"));
      expect(await passWait("a request", async (signal) => signal === pass.signal)).toBe(true);
    });
    expect(steps).toEqual(["first", "second", undefined, undefined]);
    expect(await passWait("outside", async (signal) => signal)).toBeUndefined();
  });

  it("never hands a cancelled pass an answer: what came back, or failed, after the cancel is PassCancelled", async () => {
    const pass = new Pass("monitor");
    const answered = inPass(pass, () => passWait("a slow read", () => wait(20).then(() => "the session is gone")));
    const failed = inPass(pass, () => passWait("a killed read", () => wait(20).then(() => Promise.reject(new Error("killed")))));
    pass.cancel();
    await expect(answered).rejects.toBeInstanceOf(PassCancelled);
    await expect(failed).rejects.toBeInstanceOf(PassCancelled);
    // A failure in a pass still at work is the failure itself.
    await expect(inPass(new Pass("monitor"), () => passWait("a read", () => Promise.reject(new Error("no such session"))))).rejects.toThrow("no such session");
  });
});

describe("a command of a pass", () => {
  it("is named in a few plain words: no flag, no key=value, its folder", () => {
    expect(commandWords("gh", ["pr", "view", "57", "--json", "state"], "/home/alex/code/widgets")).toBe("gh pr view 57 in widgets");
    expect(commandWords("git", ["-c", "core.fsmonitor=false", "fetch", "--quiet", "origin"], "/repos/widgets")).toBe("git fetch origin in widgets");
    expect(commandWords("gh", ["api", "x".repeat(200)])).toHaveLength(60);
  });

  it("is killed when its pass is cancelled, and ends the pass there instead of reading as a command that failed", async () => {
    const pass = new Pass("monitor");
    const started = Date.now();
    const acted: string[] = [];
    const work = inPass(pass, async () => {
      const r = await exec("sleep", ["30"]);
      // Never reached: a killed `sleep` is no exit code to act on.
      acted.push(`code ${r.code}`);
    });
    await wait(100);
    expect(pass.waiting()[0]).toMatch(/^sleep 30 \(\d+ s\)$/);
    pass.cancel();
    await expect(work).rejects.toBeInstanceOf(PassCancelled);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(acted).toEqual([]);
    expect(pass.waiting()).toEqual([]);
    // Nothing more starts in it, while what runs apart from it, or in no pass, runs as ever.
    await expect(inPass(pass, () => exec("true", []))).rejects.toBeInstanceOf(PassCancelled);
    expect((await inPass(pass, () => apart(() => exec("true", [])))).code).toBe(0);
    expect((await exec("false", [])).code).toBe(1);
  });

  it("runs as before in a pass at work, its start and end counted as progress, and still never throws on a failure or its own time limit", async () => {
    let beats = 0;
    const pass = new Pass("gauge", () => beats++);
    const [ok, failed, late] = await inPass(pass, () => Promise.all([exec("sh", ["-c", "echo hello"]), exec("false", []), exec("sleep", ["30"], undefined, 200)]));
    expect(ok).toMatchObject({ code: 0, stdout: "hello\n" });
    expect(failed!.code).toBe(1);
    expect(late!.code).toBe(1);
    expect(beats).toBe(6);
  });

  it("never reads a command that ended with 0 on its time limit as one that answered nothing", async () => {
    // It ends cleanly when asked to: no answer, and no success either.
    const asked = await exec("sh", ["-c", "trap 'exit 0' TERM; sleep 30 & wait"], "/tmp", 200);
    expect(asked).toMatchObject({ code: 1, stdout: "" });
    expect(asked.stderr).toMatch(/^Command failed: sh .* in tmp: it was ended after 0\.2 s$/);
    // It answered and ended with 0 while the daemon was too busy to read it, past its limit: what was not read is no empty answer.
    const busy = exec("sh", ["-c", "echo hello"], undefined, 100);
    const until = Date.now() + 400;
    while (Date.now() < until);
    expect(await busy).toMatchObject({ code: 1, stderr: "Command failed: sh echo hello: it was ended after 0.1 s" });
  });

  it("ends a cancelled pass at a tmux call too, an empty screen never read off a killed one", async () => {
    const tmux = new Tmux(`sf-test-none-${process.pid}`);
    // No server on the socket (or no tmux at all): an empty screen while the pass is at work.
    expect(await inPass(new Pass("monitor"), () => tmux.capture("sf-none"))).toBe("");
    const pass = new Pass("monitor");
    pass.cancel();
    await expect(inPass(pass, () => tmux.capture("sf-none"))).rejects.toBeInstanceOf(PassCancelled);
    await expect(inPass(pass, () => tmux.list())).rejects.toBeInstanceOf(PassCancelled);
  });
});
