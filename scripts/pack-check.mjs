#!/usr/bin/env node
// Checks what `npm pack` would put in the package: the built code, the board, the scripts sessions
// run, the built-in and example roles, HR's prompt and the docs, and nothing else. Run it after `pnpm build`.
import { execFileSync } from "node:child_process";

const allowed = [
  /^package\.json$/,
  /^README\.md$/,
  /^CHANGELOG\.md$/,
  /^LICENSE$/,
  /^dist\/(?!web\/)[\w/.-]+\.js$/,
  /^dist\/web\/index\.html$/,
  /^dist\/web\/assets\/[\w.-]+\.(js|css|woff2?)$/,
  /^bin\/shogun-[\w-]+\.(mjs|sh)$/,
  /^roles\/[\w-]+\.md$/,
  /^examples\/roles\/[\w-]+\.md$/,
  /^prompts\/[\w-]+\.md$/,
];
const required = ["package.json", "README.md", "CHANGELOG.md", "LICENSE", "dist/cli.js", "dist/main.js", "dist/web/index.html", "bin/shogun-hook.mjs", "bin/shogun-status.mjs", "bin/shogun-guard.mjs", "bin/shogun-issue.mjs", "bin/shogun-probe.sh", "roles/builder.md", "roles/reviewer.md", "examples/roles/on-call.md", "prompts/hr.md", "prompts/pm.md"];

const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--loglevel=error"], { encoding: "utf8" }));
const files = pack.files.map((f) => f.path).sort();
const extra = files.filter((f) => !allowed.some((re) => re.test(f)));
const missing = required.filter((f) => !files.includes(f));

console.log(`${pack.filename}: ${files.length} files, ${Math.round(pack.size / 1024)} kB packed`);
for (const f of extra) console.log(`  not wanted: ${f}`);
for (const f of missing) console.log(`  missing:    ${f}`);
if (extra.length || missing.length) process.exit(1);
console.log("only the intended files");
