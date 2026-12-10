import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/adapters/exec.ts";
import { BACKOFF_CAP_MS, backoffMs, gated, GhGate, IdlePace, idleInterval, isPaused, LIMIT_BASE_MS, OUTAGE_BASE_MS, pauseMs, readTrouble, remoteHost, RESET_MARGIN_MS, splitResponse } from "../src/adapters/gh-backoff.ts";

const T0 = Date.parse("2026-10-08T12:00:00Z");
const HOST = "github.com";
const LIMITED = "HTTP 403: API rate limit exceeded for user ID 1234. (https://api.github.com/repos/acme/widgets/actions/runs)";
const AWAY = 'Post "https://api.github.com/graphql": error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com';

/** A gate on a clock the test moves, with the lines it said. */
function gate() {
  const clock = { now: T0 };
  const said: Array<[string, string]> = [];
  const g = new GhGate(() => clock.now);
  g.onChange = (type, line) => said.push([type, line]);
  return { g, clock, said };
}

describe("what a failed gh call says of GitHub", () => {
  it("reads a rate limit, the secondary ones too, and which API it is of", () => {
    expect(readTrouble(LIMITED, T0)).toEqual({ kind: "rate-limit", resetAt: null, secondary: false, resource: "core" });
    expect(readTrouble("GraphQL: API rate limit already exceeded for user ID 1234.", T0)).toEqual({ kind: "rate-limit", resetAt: null, secondary: false, resource: "graphql" });
    expect(readTrouble("HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.", T0)).toMatchObject({ kind: "rate-limit", secondary: true });
    expect(readTrouble("gh: HTTP 429", T0)).toMatchObject({ kind: "rate-limit", secondary: true });
  });

  it("reads the reset time off the headers gh shows: retry-after first, x-ratelimit-reset once nothing remains", () => {
    const reset = Math.round(T0 / 1000) + 600;
    expect(readTrouble(`gh: API rate limit exceeded\nHTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${reset}\r\n`, T0)).toMatchObject({ resetAt: reset * 1000 });
    expect(readTrouble(`gh: You have exceeded a secondary rate limit\nHTTP/2.0 403 Forbidden\r\nRetry-After: 60\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: ${reset}\r\n`, T0)).toMatchObject({ resetAt: T0 + 60_000 });
    // A reset time beside requests still left is not this limit's.
    expect(readTrouble(`gh: You have exceeded a secondary rate limit\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: ${reset}\r\n`, T0)).toMatchObject({ resetAt: null });
  });

  it("reads the host out of reach, and nothing in any other failure", () => {
    expect(readTrouble(AWAY, T0)).toEqual({ kind: "outage" });
    expect(readTrouble("dial tcp: lookup api.github.com: no such host", T0)).toEqual({ kind: "outage" });
    expect(readTrouble("HTTP 502: Bad Gateway", T0)).toEqual({ kind: "outage" });
    expect(readTrouble("GraphQL: Could not resolve to a PullRequest with the number of 41.", T0)).toBeNull();
    expect(readTrouble("HTTP 404: Not Found", T0)).toBeNull();
    expect(readTrouble("HTTP 403: Resource not accessible by integration", T0)).toBeNull();
  });
});

describe("how long the calls wait", () => {
  it("doubles the wait at each failed try, five minutes at most", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => backoffMs(n))).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
    expect(backoffMs(0)).toBe(OUTAGE_BASE_MS);
    expect(backoffMs(20)).toBe(BACKOFF_CAP_MS);
  });

  it("waits until a rate limit's reset time, and backs off from a minute when there is none", () => {
    expect(pauseMs({ kind: "rate-limit", resetAt: T0 + 600_000, secondary: false, resource: "core" }, 0, T0)).toBe(600_000 + RESET_MARGIN_MS);
    expect(pauseMs({ kind: "rate-limit", resetAt: null, secondary: true, resource: "core" }, 0, T0)).toBe(LIMIT_BASE_MS);
    expect(pauseMs({ kind: "rate-limit", resetAt: null, secondary: true, resource: "core" }, 2, T0)).toBe(240_000);
    // A reset time already past, or absurdly far, is not believed.
    expect(pauseMs({ kind: "rate-limit", resetAt: T0 - 1, secondary: false, resource: "core" }, 0, T0)).toBe(LIMIT_BASE_MS);
    expect(pauseMs({ kind: "rate-limit", resetAt: T0 + 86_400_000, secondary: false, resource: "core" }, 0, T0)).toBe(65 * 60_000);
  });
});

describe("the gate every project's gh goes through", () => {
  it("pauses a host on a rate limit until its reset, saying so once, and says once that it is over", () => {
    const { g, clock, said } = gate();
    expect(g.blocked(HOST)).toBeNull();
    g.trouble(HOST, { kind: "rate-limit", resetAt: T0 + 600_000, secondary: false, resource: "core" });
    expect(said).toHaveLength(1);
    expect(said[0]![0]).toBe("github.paused");
    expect(said[0]![1]).toMatch(/^the API rate limit of github\.com was reached: GitHub calls are paused until \d\d:\d\d$/);
    // Every call of every project is held back meanwhile, in the same words.
    const why = g.blocked(HOST)!;
    expect(isPaused(why)).toBe(true);
    clock.now += 300_000;
    expect(g.blocked(HOST)).toBe(why);
    // Calls already under way when it started fail too: nothing more is said, and the pause is no longer.
    g.trouble(HOST, { kind: "rate-limit", resetAt: null, secondary: false, resource: "core" });
    expect(g.pausedUntil(HOST)).toBe(T0 + 600_000 + RESET_MARGIN_MS);
    // Past the reset one call tries the host, the others still wait for its answer.
    clock.now = T0 + 600_000 + RESET_MARGIN_MS;
    expect(g.blocked(HOST)).toBeNull();
    expect(g.blocked(HOST)).not.toBeNull();
    g.answered(HOST);
    expect(g.blocked(HOST)).toBeNull();
    expect(said).toEqual([said[0], ["github.resumed", "github.com answers again after 10 min: GitHub calls go on"]]);
  });

  it("backs off from an outage with a growing wait, without another word until the host answers", () => {
    const { g, clock, said } = gate();
    g.trouble(HOST, { kind: "outage" });
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const until = g.pausedUntil(HOST)!;
      waits.push(until - clock.now);
      clock.now = until - 1;
      expect(g.blocked(HOST)).toBe("GitHub calls are paused: github.com cannot be reached, trying again shortly");
      clock.now = until;
      expect(g.blocked(HOST)).toBeNull();
      g.trouble(HOST, { kind: "outage" });
    }
    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(said.map((s) => s[0])).toEqual(["github.paused"]);
    clock.now = g.pausedUntil(HOST)!;
    expect(g.blocked(HOST)).toBeNull();
    g.answered(HOST);
    expect(said.map((s) => s[0])).toEqual(["github.paused", "github.resumed"]);
    // An answer with no pause says nothing.
    g.answered(HOST);
    expect(said).toHaveLength(2);
  });

  it("lets another call try the host when the one that tried never came back", () => {
    const { g, clock } = gate();
    g.trouble(HOST, { kind: "outage" });
    clock.now += OUTAGE_BASE_MS;
    expect(g.blocked(HOST)).toBeNull();
    clock.now += 60_000;
    expect(g.blocked(HOST)).not.toBeNull();
    clock.now += 30_000;
    expect(g.blocked(HOST)).toBeNull();
  });

  it("keeps each host's pause its own, and takes a reset time learnt after the pause started", () => {
    const { g } = gate();
    g.trouble(HOST, { kind: "rate-limit", resetAt: null, secondary: false, resource: "graphql" });
    expect(g.blocked("github.example.com")).toBeNull();
    expect(g.pausedUntil(HOST)).toBe(T0 + LIMIT_BASE_MS);
    g.resetAt(HOST, T0 + 1_800_000);
    expect(g.pausedUntil(HOST)).toBe(T0 + 1_800_000 + RESET_MARGIN_MS);
  });
});

describe("gh behind the gate", () => {
  const ok: ExecResult = { code: 0, stdout: "[]", stderr: "" };

  it("stops running gh for every folder on the host once one call meets the rate limit, and asks when it resets", async () => {
    const { g, clock, said } = gate();
    const ran: string[] = [];
    const answers: ExecResult[] = [ok, { code: 1, stdout: "", stderr: LIMITED }];
    const asked: string[] = [];
    const run = gated(async (_args, cwd) => (ran.push(cwd), answers.shift() ?? ok), g, async () => HOST, async (_cwd, resource) => (asked.push(resource), T0 + 900_000));
    expect((await run(["issue", "list"], "/repos/widgets")).code).toBe(0);
    expect((await run(["run", "list"], "/repos/widgets")).stderr).toBe(LIMITED);
    expect(asked).toEqual(["core"]);
    // Ten repositories, a pass a minute: none of them reaches GitHub until the reset.
    for (let minute = 1; minute <= 15; minute++) {
      clock.now = T0 + minute * 60_000;
      for (let repo = 0; repo < 10; repo++) {
        const r = await run(["issue", "list"], `/repos/r${repo}`);
        expect(r.code).toBe(1);
        expect(isPaused(r.stderr)).toBe(true);
      }
    }
    expect(ran).toHaveLength(2);
    clock.now = T0 + 900_000 + RESET_MARGIN_MS;
    expect((await run(["issue", "list"], "/repos/r3")).code).toBe(0);
    expect(ran).toHaveLength(3);
    expect(said.map((s) => s[0])).toEqual(["github.paused", "github.resumed"]);
  });

  it("takes the reset time off the headers of a `gh api -i` answer without asking", async () => {
    const { g } = gate();
    const reset = Math.round(T0 / 1000) + 1200;
    let asked = 0;
    const run = gated(async () => ({ code: 1, stdout: `HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n{}`, stderr: "gh: API rate limit exceeded for user ID 1234. (HTTP 403)" }), g, async () => HOST, async () => (asked++, null));
    await run(["api", "repos/{owner}/{repo}/commits/main", "-i"], "/repos/widgets");
    expect(asked).toBe(0);
    expect(g.pausedUntil(HOST)).toBe(reset * 1000 + RESET_MARGIN_MS);
  });

  it("counts a failure of the call's own, and a 304, as GitHub answering", async () => {
    const { g, clock, said } = gate();
    const answers: ExecResult[] = [{ code: 1, stdout: "", stderr: AWAY }, { code: 1, stdout: "HTTP/2.0 304 Not Modified\r\n\r\n", stderr: "gh: HTTP 304" }, { code: 1, stdout: "", stderr: "HTTP 404: Not Found" }];
    const run = gated(async () => answers.shift()!, g, async () => HOST);
    await run(["pr", "view", "41"], "/repos/widgets");
    expect(g.pausedUntil(HOST)).toBe(T0 + OUTAGE_BASE_MS);
    clock.now += OUTAGE_BASE_MS;
    expect((await run(["api", "x", "-i"], "/repos/widgets")).stderr).toBe("gh: HTTP 304");
    expect(g.pausedUntil(HOST)).toBeNull();
    await run(["pr", "view", "41"], "/repos/widgets");
    expect(said.map((s) => s[0])).toEqual(["github.paused", "github.resumed"]);
  });

  it("learns nothing from a gh that was ended on its timeout", async () => {
    const { g, clock } = gate();
    const answers: ExecResult[] = [{ code: 1, stdout: "", stderr: AWAY }, { code: 1, stdout: "", stderr: "Command failed: gh issue list" }];
    const run = gated(async () => answers.shift()!, g, async () => HOST);
    await run(["issue", "list"], "/repos/widgets");
    clock.now += OUTAGE_BASE_MS;
    await run(["issue", "list"], "/repos/widgets");
    expect(g.pausedUntil(HOST)).not.toBeNull();
  });
});

describe("a quiet repository's pace", () => {
  it("reads again on the next pass after the first quiet read, then doubles the interval up to five minutes", () => {
    expect([0, 1, 2, 3, 4, 5, 50].map((n) => idleInterval(n))).toEqual([0, 0, 120_000, 240_000, 300_000, 300_000, 300_000]);
    expect(idleInterval(3, 15_000, 60_000)).toBe(60_000);
  });

  it("starts over on work in the queue and on any sign of activity", () => {
    const pace = new IdlePace();
    for (let i = 0; i < 4; i++) pace.read(true);
    expect(pace.interval()).toBe(300_000);
    pace.active();
    expect(pace.interval()).toBe(0);
    for (let i = 0; i < 3; i++) pace.read(true);
    expect(pace.interval()).toBe(240_000);
    pace.read(false);
    expect(pace.interval()).toBe(0);
  });
});

describe("the small readers", () => {
  it("names the host of a remote's address", () => {
    expect(remoteHost("git@github.com:acme/widgets.git\n")).toBe("github.com");
    expect(remoteHost("https://github.com/acme/widgets")).toBe("github.com");
    expect(remoteHost("ssh://git@GitHub.example.com:2222/acme/widgets.git")).toBe("github.example.com");
    expect(remoteHost("")).toBeNull();
  });

  it("splits a `gh api -i` answer into its status, its ETag and its body, and leaves one without headers whole", () => {
    expect(splitResponse('HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nEtag: W/"abc"\r\n\r\n{"a":1}\n')).toEqual({ status: 200, etag: 'W/"abc"', body: '{"a":1}\n' });
    expect(splitResponse("HTTP/2.0 304 Not Modified\r\nX-Ratelimit-Remaining: 4000\r\n\r\n")).toEqual({ status: 304, etag: null, body: "" });
    expect(splitResponse("[1,2]")).toEqual({ status: null, etag: null, body: "[1,2]" });
  });
});
