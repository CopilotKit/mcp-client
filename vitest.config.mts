import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "jsdom",
    include: ["tests/*.test.tsx"],
    maxWorkers: 1,
    // Let jsdom provide Storage instead of Node 25's file-backed browser global.
    execArgv: Number(process.versions.node.split(".")[0]) >= 25 ? ["--no-experimental-webstorage"] : [],
  },
});
