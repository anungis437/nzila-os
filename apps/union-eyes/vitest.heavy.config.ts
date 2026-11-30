import { defineProject } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { censusTests, heavyTests, sharedExclude, sharedResolve, sharedSetupFiles } from "./vitest.shared";

// Container-, child-process- and repository-scan tests (see vitest.shared.ts). They run after the main project,
// one file at a time, so a hook timeout means the test is slow or hung, not that it was starved.
export default defineProject({
  plugins: [react()],
  resolve: sharedResolve,
  test: {
    name: "union-eyes-heavy",
    setupFiles: [...sharedSetupFiles, path.resolve(__dirname, "scripts/runtime/heavy-native-test-isolation.ts")],
    include: heavyTests,
    exclude: [
      ...sharedExclude, ...censusTests,
      // The native project and mandatory native CI receipt own these cohorts.
      // They require the qualified template and four per-clone credentials;
      // default unit runs must not select them without that preparation.
      'db/__tests__/*.postgres.test.ts',
      'db/__tests__/*.native.test.ts',
      // Dedicated mandatory PG16 component command owns these three tests.
      'db/auth/__tests__/case-decision-concurrency.postgres.test.ts',
    ],
    testTimeout: 240_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    sequence: { groupOrder: 2 },
  },
} as unknown as Parameters<typeof defineProject>[0]);
