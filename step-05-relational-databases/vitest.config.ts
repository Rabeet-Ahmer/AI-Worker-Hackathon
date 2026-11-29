import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrationsPath = path.join(import.meta.dirname, "migrations");
      const migrations = await readD1Migrations(migrationsPath);
      return {
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
            TEST_MIGRATIONS: migrations,
          },
        },
      };
    }),
  ],
  test: {
    // First-test workerd/module cold start on Windows can exceed the 5s default.
    testTimeout: 15000,
    hookTimeout: 20000,
  },
});
