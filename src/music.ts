// The owner's music held while they talk to Jarvis: Radio Flow, the studio's menu bar radio, pauses at a talk's
// start and plays again at its end, only when it was playing. Radio Flow keeps what it paused itself
// (`radio-flow://hold` and `radio-flow://release`); this only sends the link, and only while it runs, since
// opening its link would otherwise start it. Programs started without a shell; macOS only.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The process Radio Flow runs as. */
export const RADIO_FLOW = "Radio Flow";

/** What holding the music needs: whether a program runs, and a link opened in the background. */
export interface MusicDeps {
  running(name: string): Promise<boolean>;
  open(link: string): Promise<void>;
}

export const macMusic: MusicDeps = {
  async running(name) {
    try {
      await run("pgrep", ["-x", name]);
      return true;
    } catch {
      return false;
    }
  },
  async open(link) {
    await run("open", ["-g", link]);
  },
};

/** Pauses Radio Flow for a talk (`hold`), or plays it again after (`release`); false when it was not running. */
export async function holdMusic(hold: boolean, deps: MusicDeps = macMusic, platform = process.platform): Promise<boolean> {
  if (platform !== "darwin" || !(await deps.running(RADIO_FLOW))) return false;
  await deps.open(`radio-flow://${hold ? "hold" : "release"}`);
  return true;
}
