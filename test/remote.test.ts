import { describe, expect, it } from "vitest";
import { HomeConfigSchema } from "../src/home.ts";
import { boardLink, boardLinks, LOCAL_HOST, normalHost, REMOTE_HEADER, remoteAllowed, remoteInstructions, remoteLine, type RemoteConfig } from "../src/remote.ts";

const off: RemoteConfig = { on: false, hosts: [], header: REMOTE_HEADER, allow: [] };
const on: RemoteConfig = { on: true, hosts: ["Board.Example-Net.ts.net"], header: REMOTE_HEADER, allow: ["owner@example.com"] };
const headers = (h: Record<string, string>) => (name: string) => h[name.toLowerCase()];

describe("remote access", () => {
  it("lets a local Host through as always, whatever the proxy settings", () => {
    for (const host of ["127.0.0.1:4700", "localhost:4700", "[::1]:4700"]) {
      expect(LOCAL_HOST.test(host)).toBe(true);
      expect(remoteAllowed(host, headers({}), off)).toEqual({ ok: true, local: true });
      expect(remoteAllowed(host, headers({}), on)).toEqual({ ok: true, local: true });
    }
    expect(LOCAL_HOST.test("example.com:4700")).toBe(false);
  });

  it("refuses any other Host while remote access is off, and one not on the list while it is on", () => {
    expect(remoteAllowed("board.example-net.ts.net", headers({ [REMOTE_HEADER]: "owner@example.com" }), off)).toEqual({ ok: false, reason: "remote access is off" });
    expect(remoteAllowed("other.example-net.ts.net", headers({ [REMOTE_HEADER]: "owner@example.com" }), on)).toEqual({ ok: false, reason: "the host is not on the list" });
  });

  it("wants the proxy's identity header with a listed identity; the host matches in any case, with or without :443", () => {
    expect(remoteAllowed("board.example-net.ts.net", headers({}), on)).toEqual({ ok: false, reason: `no ${REMOTE_HEADER} header from the proxy` });
    expect(remoteAllowed("board.example-net.ts.net", headers({ [REMOTE_HEADER]: "stranger@example.com" }), on)).toEqual({ ok: false, reason: "the identity is not on the allow list" });
    expect(remoteAllowed("board.example-net.ts.net:443", headers({ [REMOTE_HEADER]: "owner@example.com" }), on)).toEqual({ ok: true, local: false, identity: "owner@example.com" });
    expect(remoteAllowed("BOARD.example-net.ts.net.", headers({ [REMOTE_HEADER]: " owner@example.com " }), on)).toEqual({ ok: true, local: false, identity: "owner@example.com" });
    // An empty allow list lets nobody in, even with remote access on.
    expect(remoteAllowed("board.example-net.ts.net", headers({ [REMOTE_HEADER]: "owner@example.com" }), { ...on, allow: [] })).toEqual({ ok: false, reason: "the identity is not on the allow list" });
    // The header's name is the owner's to choose.
    expect(remoteAllowed("board.example-net.ts.net", headers({ "x-auth-user": "owner@example.com" }), { ...on, header: "X-Auth-User" })).toMatchObject({ ok: true, identity: "owner@example.com" });
    expect(normalHost("Board.Example.net.:443")).toBe("board.example.net");
    expect(normalHost("board.example.net:8443")).toBe("board.example.net:8443");
  });

  it("says what the owner runs for each way of serving, naming the port and no host", () => {
    const mesh = remoteInstructions(4700, "mesh");
    expect(mesh.command).toContain("http://127.0.0.1:4700");
    expect(mesh.command.startsWith("<mesh> serve")).toBe(true);
    const ssh = remoteInstructions(4712, "ssh");
    expect(ssh.command).toBe("ssh -N -L 4712:127.0.0.1:4712 <machine>");
    expect(ssh.lines[0]).toContain("http://127.0.0.1:4712");
    for (const i of [mesh, ssh]) expect(JSON.stringify(i)).not.toMatch(/tailscale|example\.com|\.ts\.net/);
  });

  it("says each way of serving lets a device in once, through a link", () => {
    expect(remoteInstructions(4700, "mesh").lines.join("\n")).toContain("link each device once: link another browser on the Machine page");
    expect(remoteInstructions(4700, "ssh").lines.join("\n")).toContain("shogun-flow open --print");
  });

  it("puts a key in a link for this machine, and for each host on the list only while remote access is on", () => {
    const key = "c".repeat(64);
    expect(boardLink("http://127.0.0.1:4700/", key)).toBe(`http://127.0.0.1:4700/?key=${key}`);
    expect(boardLinks(4700, key, off)).toEqual([{ where: "this machine", url: `http://127.0.0.1:4700/?key=${key}` }]);
    expect(boardLinks(4700, key, { ...on, hosts: ["Board.Example-Net.ts.net:443", "board.example-net.ts.net", "other.example-net.ts.net:8443"] })).toEqual([
      { where: "this machine", url: `http://127.0.0.1:4700/?key=${key}` },
      { where: "board.example-net.ts.net", url: `https://board.example-net.ts.net/?key=${key}` },
      { where: "other.example-net.ts.net:8443", url: `https://other.example-net.ts.net:8443/?key=${key}` },
    ]);
  });

  it("puts the state in one line: off, on with nothing listed, on and used", () => {
    expect(remoteLine(off, null)).toBe("remote access is off: the board answers this machine only");
    expect(remoteLine({ ...on, hosts: [], allow: [] }, null)).toBe("remote access is on: no host on the list yet, nobody allowed yet, not used yet");
    const now = Date.parse("2026-10-13T12:00:00Z");
    expect(remoteLine(on, { identity: "owner@example.com", at: now - 5 * 60_000 }, now)).toBe("remote access is on: on Board.Example-Net.ts.net, 1 identity allowed, last used by owner@example.com 5 min ago");
  });

  it("is off with nothing listed by default in the home config, and refuses a header that is not a name", () => {
    expect(HomeConfigSchema.parse({}).remote).toEqual({ on: false, hosts: [], header: REMOTE_HEADER, allow: [] });
    expect(HomeConfigSchema.safeParse({ remote: { header: "not a header" } }).success).toBe(false);
    expect(HomeConfigSchema.parse({ remote: { on: true, hosts: ["a.b"], allow: ["x"] } }).remote).toEqual({ on: true, hosts: ["a.b"], header: REMOTE_HEADER, allow: ["x"] });
  });
});
