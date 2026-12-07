import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": resolve(__dirname, "src/renderer/src") } },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["src/renderer/src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**", "out/**", "e2e/**"],
  },
});
