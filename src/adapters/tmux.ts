// Sessions live in tmux on a socket of their own, so they outlive the daemon and can be
// attached from any terminal.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PassCancelled, passWait } from "../core/pass.ts";
import type { Sessions, Typing } from "../core/types.ts";

const pexec = promisify(execFile);
/** Longer text is pasted, not typed: typed key by key it reaches an agent in bursts it can mangle. */
const LONG_TEXT = 400;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long after Enter the screen is read for text still sitting in the input (`Typing.unsent`). */
export const UNSENT_CHECK_MS = 800;

/** What is typed for `text`: with `trailingSpace`, a space after it, so a completion list its last word opened closes before Enter. */
export function typedText(text: string, typing?: Typing): string {
  return typing?.trailingSpace && !/\s$/.test(text) ? `${text} ` : text;
}

/**
 * What `list` asks tmux for: printable separators only, and the name last, so a name with a `|` still reads whole.
 * Without a UTF-8 locale (a launchd agent's bare environment) tmux prints a tab in a format as `_`, and every
 * session's name came back as `sf-…_0_`: each run read as gone seconds after it started.
 */
export const LIST_FORMAT = "#{pane_dead}|#{pane_dead_status}|#{session_name}";

/** `list-panes` output in `LIST_FORMAT`: each session's name, whether its pane is dead, and its exit status. */
export function parsePanes(out: string): Map<string, { dead: boolean; exitStatus: number | null }> {
  const m = new Map<string, { dead: boolean; exitStatus: number | null }>();
  for (const line of out.split("\n").filter(Boolean)) {
    const [dead, status, ...name] = line.split("|");
    m.set(name.join("|"), { dead: dead === "1", exitStatus: status ? Number(status) : null });
  }
  return m;
}

export class Tmux implements Sessions {
  constructor(readonly socket: string) {}

  private async t(args: string[]): Promise<string> {
    // In a loop's pass the watchdog gave up on, the call is killed and `PassCancelled` ends the pass there.
    const { stdout } = await passWait(`tmux ${args[0]}`, (signal) => pexec("tmux", ["-L", this.socket, ...args], { timeout: 10_000, signal }));
    return stdout;
  }

  /** Starts `script` detached; the pane stays after exit so its last screen can be read. */
  async start(name: string, cwd: string, script: string): Promise<void> {
    await this.t(["new-session", "-d", "-s", name, "-x", "200", "-y", "50", "-c", cwd, "bash", script]);
    for (const [option, value] of [
      ["remain-on-exit", "on"],
      ["history-limit", "20000"],
      ["status", "off"],
    ] as const) {
      await this.t(["set-option", "-t", name, option, value]).catch(() => {});
    }
  }

  /** No server on the socket means no sessions; any other failure throws, so it is never read as every session gone. */
  async list(): Promise<Map<string, { dead: boolean; exitStatus: number | null }>> {
    const out = await this.t(["list-panes", "-a", "-F", LIST_FORMAT]).catch((e: { stderr?: string }) => {
      if (/no server running|error connecting to/i.test(e.stderr ?? "")) return "";
      throw e;
    });
    return parsePanes(out);
  }

  async capture(name: string, lines = 40): Promise<string> {
    return this.t(["capture-pane", "-p", "-J", "-t", name, "-S", `-${lines}`]).catch((e) => {
      // A read killed with its pass is not an empty screen.
      if (e instanceof PassCancelled) throw e;
      return "";
    });
  }

  async sendText(name: string, text: string, typing?: Typing): Promise<void> {
    const typed = typedText(text, typing);
    if (typed.length <= LONG_TEXT) {
      await this.t(["send-keys", "-t", name, "-l", typed]);
    } else {
      const buffer = `sf-${process.pid}-${Date.now().toString(36)}`;
      await this.t(["set-buffer", "-b", buffer, "--", typed]);
      await this.t(["paste-buffer", "-p", "-d", "-b", buffer, "-t", name]);
    }
    // A paste is shown collapsed once the input has taken it all: give it time before submitting.
    await wait(typed.length <= LONG_TEXT ? 150 : 600);
    await this.t(["send-keys", "-t", name, "Enter"]);
    if (!typing?.unsent) return;
    // An Enter the agent took for something else (a completion, a newline) leaves the text in its input: once more.
    await wait(UNSENT_CHECK_MS);
    if (typing.unsent(await this.capture(name, 60), text)) await this.t(["send-keys", "-t", name, "Enter"]);
  }

  /** tmux key names: Enter, Escape, Up, Down, 1, C-c … */
  async sendKeys(name: string, keys: string[]): Promise<void> {
    for (const k of keys) {
      await this.t(["send-keys", "-t", name, k]);
      await wait(120);
    }
  }

  async kill(name: string): Promise<void> {
    await this.t(["kill-session", "-t", name]).catch(() => {});
  }

  attachCommand(name: string): string {
    return `tmux -L ${this.socket} attach -t ${name}`;
  }
}
