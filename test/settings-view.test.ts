import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MachineView } from "../src/web/api.ts";
import { GrantedSecrets, PhoneLine, SkipLabels, UncommittedLine } from "../src/web/Settings.tsx";
import { setupSteps } from "../src/web/Setup.tsx";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("the settings' own pieces", () => {
  it("shows each skip label with a way to remove it, and a field to add one", () => {
    const html = renderToStaticMarkup(h(SkipLabels, { value: ["blocked", "on hold"], onChange: () => {} }));
    expect(html).toContain('aria-label="remove blocked"');
    expect(html).toContain('aria-label="remove on hold"');
    expect(html).toContain('aria-label="a label to skip"');
  });

  it("says none when no label is skipped, and keeps the examples in the placeholder", () => {
    const html = renderToStaticMarkup(h(SkipLabels, { value: [], onChange: () => {} }));
    expect(text(html)).toContain("none");
    expect(text(html)).not.toContain("blocked");
    expect(html).toContain('placeholder="e.g. blocked, on hold"');
  });

  it("names the settings and role files that aren't committed, and says nothing when all are", () => {
    expect(renderToStaticMarkup(h(UncommittedLine, { value: null }))).toBe("");
    expect(renderToStaticMarkup(h(UncommittedLine, { value: { keys: [], roles: [] } }))).toBe("");
    const two = text(renderToStaticMarkup(h(UncommittedLine, { value: { keys: ["dispatch.intervalSec", "tracker.skipLabels"], roles: ["audit.md"] } })));
    expect(two).toContain("2 settings aren't committed: commit shogun.config.json to share them. dispatch.intervalSec tracker.skipLabels");
    expect(two).toContain("1 role file isn't committed: commit .shogun/roles/ to share it. audit.md");
  });

  it("lists the secrets granted to runs, revocable only while always, and says a live session keeps a revoked one", () => {
    const html = renderToStaticMarkup(h(GrantedSecrets, { grants: [{ name: "STRIPE_API_KEY", always: true, kept: true }, { name: "SENTRY_TOKEN", always: false, kept: true }], onRevoke: () => {}, onForget: () => {} }));
    expect(html).toContain('aria-label="revoke STRIPE_API_KEY"');
    expect(html).not.toContain('aria-label="revoke SENTRY_TOKEN"');
    expect(html).toContain('aria-label="forget STRIPE_API_KEY"');
    expect(html).toContain('aria-label="forget SENTRY_TOKEN"');
    const words = text(html);
    expect(words).toContain("STRIPE_API_KEY");
    expect(words).toContain("always");
    expect(words).toContain("run by run");
    expect(words).toContain("a live session keeps a revoked secret until it starts again");
    expect(text(renderToStaticMarkup(h(GrantedSecrets, { grants: [], onRevoke: () => {}, onForget: () => {} })))).toContain("none yet");
  });

  it("sends a project's phone settings to the machine's, and says how the phone stands", () => {
    const machine = (phone: Partial<MachineView["phone"]>): MachineView => ({ home: { maxAgents: 3, port: 4700 }, defaults: { maxAgents: 3, server: "https://ntfy.sh", digestAt: "08:30, 18:30" }, phone: { set: true, on: true, server: "https://ntfy.sh", check: { name: "phone (ntfy)", ok: true, detail: "" }, ...phone }, remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [], last: null, line: "remote access is off: the board answers this machine only", instructions: [] }, digest: { on: false, at: "08:30, 18:30" }, cto: { on: false, digest: true }, jarvis: { on: false, interrupt: true, music: true, agentId: null, name: null, key: false }, accounts: [], accountsDir: "/home/sample/.shogun/accounts", folders: [], loops: [], worktrees: [] });
    const line = (v: MachineView | null) => renderToStaticMarkup(h(PhoneLine, { machine: v }));
    expect(line(machine({}))).toContain('href="#/machine"');
    expect(text(line(machine({})))).toContain("on for every project, through ntfy.sh");
    expect(text(line(machine({ set: false })))).toContain("not set up yet: set it up once, for every project");
    expect(text(line(machine({ on: false })))).toContain("turned off for every project");
  });
});

describe("the setup's steps", () => {
  it("ask for the phone only while the machine has none", () => {
    expect(setupSteps(true)).toEqual(["checks", "tracker", "agent", "issues", "phone", "start"]);
    expect(setupSteps(false)).toEqual(["checks", "tracker", "agent", "issues", "start"]);
  });
});
