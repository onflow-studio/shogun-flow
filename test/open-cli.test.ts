import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/main.ts";

const KEY = "d".repeat(64);
const TOKEN = "a".repeat(64);

/** A daemon file naming this process, so the CLI takes it for a running daemon; the API is a stand-in. */
function running(answer: (url: string, init: RequestInit) => Response) {
  const home = mkdtempSync(join(tmpdir(), "shogun-open-cli-"));
  process.env.SHOGUN_HOME = home;
  writeFileSync(join(home, "daemon.json"), JSON.stringify({ port: 4712, pid: process.pid, token: TOKEN }));
  const asked: Array<{ url: string; init: RequestInit }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    asked.push({ url: String(url), init: init ?? {} });
    return answer(String(url), init ?? {});
  });
  return asked;
}

describe("shogun-flow open", () => {
  const before = process.env.SHOGUN_HOME;
  afterEach(() => {
    vi.restoreAllMocks();
    if (before === undefined) delete process.env.SHOGUN_HOME;
    else process.env.SHOGUN_HOME = before;
  });

  it("asks the running daemon for a key with the token from its file, and prints the link alone with --print", async () => {
    const asked = running(() => Response.json({ key: KEY, expires: Date.now() + 600_000, links: [] }));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await main(["open", "--print"]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe("http://127.0.0.1:4712/api/board/key");
    expect(asked[0]!.init.method).toBe("POST");
    expect((asked[0]!.init.headers as Record<string, string>)["x-shogun-token"]).toBe(TOKEN);
    expect(log.mock.calls.map((c) => String(c[0]))).toEqual([`http://127.0.0.1:4712/?key=${KEY}`]);
    expect(String(err.mock.calls[0]?.[0])).toBe("it lets one browser in, once, within 10 minutes");
  });

  it("says what to do when no daemon runs, or when the one running makes no link", async () => {
    process.env.SHOGUN_HOME = mkdtempSync(join(tmpdir(), "shogun-open-cli-"));
    await expect(main(["open"])).rejects.toThrow("the daemon is not running: start it with shogun-flow start");
    running(() => new Response("404 Not Found", { status: 404 }));
    await expect(main(["open", "--print"])).rejects.toThrow("the daemon made no link (the daemon answered 404). one running an older shogun-flow makes none: restart it with shogun-flow stop, then shogun-flow start");
  });

  it("is in the usage text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await main(["help"]);
    const help = String(log.mock.calls[0]?.[0]);
    expect(help).toContain("shogun-flow open ");
    expect(help).toContain("shogun-flow open --print");
  });
});
