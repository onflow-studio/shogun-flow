import { describe, expect, it } from "vitest";
import { parseRole, parseTrigger, placeholderWarnings, triggerText } from "../src/core/roles.ts";
import { dueSlot, eventWords, heldBy, issuesText, onlyIssues, parseSlots, parseSpan, slotKey, slotsWords } from "../src/core/schedule.ts";
import { whenText } from "../src/team.ts";

const on = (trigger: string, extra = "") => parseRole("watch.md", `---\nname: watch\non: ${trigger}\n${extra}\n---\nWatch {{repo}}`, "repository");

describe("a role's trigger", () => {
  it("keeps the role's own on: over a built-in name's place, and a built-in name's place beside also:", () => {
    const named = (name: string, front: string) => parseRole(`${name}.md`, `---\nname: ${name}\n${front}\n---\nRead #{{number}}`, "repository");
    expect(named("triage", "on: before-build").trigger).toEqual({ kind: "place", place: "before-build" });
    expect(named("triage", "").trigger).toEqual({ kind: "card" });
    expect(named("builder", "also: on issue.opened").trigger).toEqual({ kind: "place", place: "build" });
  });

  it("reads a time of day, with a day of the week and several slots", () => {
    expect(parseTrigger("at 07:00")).toEqual({ kind: "at", slots: [{ hour: 7, minute: 0 }], text: "at 07:00" });
    expect(parseTrigger("at 08:30, 18:30")).toEqual({ kind: "at", slots: [{ hour: 8, minute: 30 }, { hour: 18, minute: 30 }], text: "at 08:30, 18:30" });
    expect(parseTrigger("at 07:30 mon")).toEqual({ kind: "at", slots: [{ hour: 7, minute: 30, day: 1 }], text: "at 07:30 mon" });
    expect(parseTrigger("At 16:00 Friday")).toEqual({ kind: "at", slots: [{ hour: 16, minute: 0, day: 5 }], text: "at 16:00 fri" });
    expect(on("at 25:00").error).toContain("a time of day is written at 07:00");
    expect(on("at noon").error).toContain("a time of day is written");
  });

  it("reads a period that waits for the project to be idle", () => {
    expect(parseTrigger("every 2h when idle")).toEqual({ kind: "every", ms: 7_200_000, text: "every 2h when idle", idle: true });
    expect(parseTrigger("every 30m")).toEqual({ kind: "every", ms: 1_800_000, text: "every 30m", idle: false });
    expect(triggerText(parseTrigger("every 2 hours when idle"))).toBe("every 2h when idle");
  });

  it("reads an event", () => {
    expect(parseTrigger("on deploy.failed")).toEqual({ kind: "event", type: "deploy.failed", text: "on deploy.failed" });
    expect(parseTrigger("on pr.red")).toMatchObject({ kind: "event", type: "pr.red" });
    expect(on("on").error).toContain("is not a trigger shogun-flow knows");
    expect(on("nightly").error).toContain("an event (on deploy.failed)");
  });

  it("reads a cooldown, once and only, and refuses what is written wrong", () => {
    const role = on("at 07:00", 'cooldown: 20m\nonce: false\nonly: { label: "Bug report" }');
    expect(role).toMatchObject({ cooldownMs: 1_200_000, once: false, only: { label: "Bug report" }, error: null });
    expect(on("every 1h", "only: { state: 'Backlog' }").only).toEqual({ state: "Backlog" });
    expect(on("every 1h", "only: { label: bug, state: Backlog }").only).toEqual({ label: "bug", state: "Backlog" });
    expect(on("every 1h").once).toBe(true);
    expect(on("every 1h", "cooldown: soon").error).toContain("a cooldown is written 20m, 2h or 1d");
    expect(on("every 1h", "only: everything").error).toContain('only: { label: "Bug report" }');
  });

  it("knows which placeholders a schedule and an event fill", () => {
    expect(placeholderWarnings("{{event}} {{issues}} {{issue}}", parseTrigger("on deploy.failed"))).toEqual(["{{issue}} is empty on an event"]);
    // On a schedule {{event}} is filled empty, so one role file can run on a clock or on an event.
    expect(placeholderWarnings("{{event}} {{issues}}", parseTrigger("at 07:00"))).toEqual([]);
    expect(placeholderWarnings("{{issues}}", parseTrigger("build"))).toEqual(["{{issues}} is empty at build"]);
  });

  it("is said in plain words on the Team page", () => {
    expect(whenText(parseTrigger("at 07:00"))).toBe("at 07:00");
    expect(whenText(parseTrigger("at 08:30, 18:30"))).toBe("at 08:30 and 18:30");
    expect(whenText(parseTrigger("at 07:30 mon"))).toBe("Mondays at 07:30");
    expect(whenText(parseTrigger("at 09:00 mon, 09:00 thu"))).toBe("at 09:00 on Mondays and 09:00 on Thursdays");
    expect(whenText(parseTrigger("every 2h when idle"))).toBe("every 2 hours, when idle");
    expect(whenText(parseTrigger("on deploy.failed"))).toBe("when a deploy fails");
    expect(whenText(parseTrigger("on pr.red"))).toBe("when a pull request turns red");
    expect(whenText(parseTrigger("on sentry.issue"))).toBe("on sentry.issue");
    expect(eventWords("deploy.live")).toBe("when a deploy goes live");
  });
});

describe("a slot on the clock", () => {
  const at = (h: number, m: number, day = 13) => new Date(2026, 9, day, h, m); // October 2026: the 13th is a Tuesday.
  const slots = parseSlots("08:30, 18:30")!;

  it("is due once its time has passed today, once, and the latest passed slot wins", () => {
    expect(dueSlot(slots, at(8, 29), null)).toBeNull();
    expect(dueSlot(slots, at(8, 30), null)).toBe("2026-10-13 08:30");
    expect(dueSlot(slots, at(12, 0), "2026-10-13 08:30")).toBeNull();
    expect(dueSlot(slots, at(18, 31), "2026-10-13 08:30")).toBe("2026-10-13 18:30");
    expect(dueSlot(slots, at(18, 31), "2026-10-13 18:30")).toBeNull();
    // Yesterday's slot is never made up: a new day starts fresh at its own slots.
    expect(dueSlot(slots, at(7, 0, 14), "2026-10-13 18:30")).toBeNull();
    expect(dueSlot(slots, at(9, 0, 14), "2026-10-13 18:30")).toBe("2026-10-14 08:30");
    expect(slotKey(at(9, 5), { hour: 9, minute: 5 })).toBe("2026-10-13 09:05");
  });

  it("waits for its day of the week", () => {
    const monday = parseSlots("07:30 mon")!;
    expect(dueSlot(monday, at(8, 0, 13), null)).toBeNull(); // Tuesday
    expect(dueSlot(monday, at(8, 0, 12), null)).toBe("2026-10-12 07:30"); // Monday
    expect(slotsWords(monday)).toBe("Mondays at 07:30");
  });

  it("reads spans", () => {
    expect([parseSpan("20m"), parseSpan("2h"), parseSpan("1 day"), parseSpan("soon")]).toEqual([1_200_000, 7_200_000, 86_400_000, null]);
  });
});

describe("what holds a role on a clock or an event", () => {
  const issue = (id: string, labels: string[] = [], state?: string) => ({ id, title: `Issue ${id}`, body: "", url: `https://example.com/${id}`, labels, ...(state ? { state } : {}) });
  const role = { once: true, cooldownMs: 1_200_000, only: null };

  it("a live run, the cooldown, and only: with no matching issue", () => {
    expect(heldBy(role, { live: true, lastStartedAt: null, matching: null }, 100)).toBe("a run of it is live");
    expect(heldBy({ ...role, once: false }, { live: true, lastStartedAt: null, matching: null }, 100)).toBeNull();
    expect(heldBy(role, { live: false, lastStartedAt: 0, matching: null }, 600_000)).toBe("its cooldown of 20 min has not passed");
    expect(heldBy(role, { live: false, lastStartedAt: 0, matching: null }, 1_200_000)).toBeNull();
    expect(heldBy({ ...role, only: { label: "Bug report" } }, { live: false, lastStartedAt: null, matching: [] }, 100)).toBe('no issue matches its only: label "Bug report"');
    expect(heldBy({ ...role, only: { label: "Bug report" } }, { live: false, lastStartedAt: null, matching: [issue("3", ["Bug report"])] }, 100)).toBeNull();
  });

  it("only: picks issues by label or by state, whatever the case, and lists them", () => {
    const issues = [issue("1", ["bug report"]), issue("2", [], "Backlog"), issue("3", ["Bug report"], "Backlog")];
    expect(onlyIssues(issues, { label: "Bug report" }).map((i) => i.id)).toEqual(["1", "3"]);
    expect(onlyIssues(issues, { state: "backlog" }).map((i) => i.id)).toEqual(["2", "3"]);
    expect(onlyIssues(issues, { label: "Bug report", state: "Backlog" }).map((i) => i.id)).toEqual(["3"]);
    expect(issuesText(onlyIssues(issues, { state: "Backlog" }))).toBe("- 2 Issue 2 (https://example.com/2)\n- 3 Issue 3 (https://example.com/3)");
    expect(issuesText([])).toBe("(none)");
  });
});
