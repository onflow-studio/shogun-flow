#!/usr/bin/env node
// node:sqlite still announces itself as experimental on Node 22: that one warning is not the
// user's business. Everything else loads after it is silenced.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (String(typeof warning === "string" ? warning : warning.message).includes("SQLite")) return;
  (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const { main } = await import("./main.ts");
main(process.argv.slice(2)).catch((e: Error) => {
  console.error(`\n${e.message}\n`);
  process.exit(1);
});
