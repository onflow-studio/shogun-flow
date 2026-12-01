import { defineConfig } from "vitest/config";

// On CI the runner is a shared machine, so a test's time there says little; locally the defaults stay strict.
const slow = process.env.CI ? 30_000 : undefined;

export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: slow, hookTimeout: slow } });
