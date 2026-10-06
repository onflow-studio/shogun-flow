#!/usr/bin/env node
// shogun-secret <file> <name>: prints one secret a session may start with, from the store the
// board writes, so a launch script exports it without the value ever being written to disk.
// Only the names below; a store others can read is refused, as the daemon refuses it.
import { readFileSync, statSync } from "node:fs";

const FOR_SESSIONS = ["OPENAI_API_KEY"];
const [file, name] = process.argv.slice(2);
try {
  if (file && FOR_SESSIONS.includes(name) && (statSync(file).mode & 0o077) === 0) {
    const value = JSON.parse(readFileSync(file, "utf8"))[name];
    if (typeof value === "string") process.stdout.write(value);
  }
} catch {
  /* no store, or one that does not read: nothing to export */
}
