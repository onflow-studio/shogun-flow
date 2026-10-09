import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The running daemon's token: the page vite serves does not carry it, so the proxy adds it. */
function daemonToken(): string {
  try {
    return (JSON.parse(readFileSync(join(process.env.SHOGUN_HOME || join(homedir(), ".shogun"), "daemon.json"), "utf8")) as { token?: string }).token ?? "";
  } catch {
    return "";
  }
}

export default defineConfig({
  root: "src/web",
  plugins: [react(), tailwindcss()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: {
    port: 5174,
    proxy: { "/api": { target: "http://127.0.0.1:4700", configure: (proxy) => proxy.on("proxyReq", (req) => req.setHeader("x-shogun-token", daemonToken())) } },
  },
});
