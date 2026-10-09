// Whether this process may listen on a local port. A session's shell in Claude Code's sandbox on
// macOS may not (it would reach the daemon's port too), so the tests that need one are skipped there.
import { createServer } from "node:net";

export const canListen = await new Promise<boolean>((done) => {
  const server = createServer();
  server.once("error", () => done(false));
  server.listen(0, "127.0.0.1", () => server.close(() => done(true)));
});
