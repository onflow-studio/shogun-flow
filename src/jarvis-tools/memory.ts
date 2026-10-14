// What Jarvis remembers from earlier talks (`src/jarvis-memory.ts`), forgotten by voice: the owner's
// preferences and the recent talks' digests cleared through `POST /api/jarvis/memory/clear`.
import type { JarvisTool } from "./types.ts";

export const forgetMemory: JarvisTool = {
  name: "forget_memory",
  description: "Forgets everything you remember from earlier talks: the owner's stated preferences and what earlier talks were about. Use it when the owner asks you to forget.",
  parameters: { properties: {} },
  mark: () => "forget earlier talks",
  acts: true,
  async readback() {
    return "Forget everything I remember from our earlier talks, your preferences too?";
  },
  async run(_args, ctx) {
    await ctx.call("POST", "/api/jarvis/memory/clear", {});
    return "Done: nothing from earlier talks is remembered now, and what was said before this point in this talk is not kept either.";
  },
};
