import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";

interface MigrationRecord {
  filename: string;
  checksum: string;
}

function loadDatabaseUrl(): string {
  const fromEnv = process.env.DATABASE_URL?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  const devVarsPath = path.resolve(import.meta.dirname, "..", ".dev.vars");
  if (existsSync(devVarsPath)) {
    const raw = readFileSync(devVarsPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const eqIndex = trimmed.indexOf("=");
      if (eqIndex <= 0) {
        continue;
      }
      const key = trimmed.slice(0, eqIndex).trim();
      const value = trimmed.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, "");
      if (key === "DATABASE_URL" && value) {
        return value;
      }
    }
  }

  throw new Error(
    "DATABASE_URL is not set. Add it to .dev.vars or export DATABASE_URL in your shell before running db:migrate.",
  );
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

async function runMigrations(): Promise<void> {
  const databaseUrl = loadDatabaseUrl();
  const migrationsDir = path.resolve(import.meta.dirname, "..", "db", "migrations");
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  if (sqlFiles.length === 0) {
    console.log("No SQL migration files found in db/migrations/.");
    return;
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const appliedResult = await client.query<MigrationRecord>(
      "SELECT filename, checksum FROM public.schema_migrations ORDER BY filename ASC",
    );
    const appliedByFile = new Map(
      appliedResult.rows.map((row) => [row.filename, row.checksum]),
    );

    let appliedCount = 0;

    for (const filename of sqlFiles) {
      const fullPath = path.join(migrationsDir, filename);
      const sql = await readFile(fullPath, "utf8");
      const checksum = sha256(sql);

      const existingChecksum = appliedByFile.get(filename);
      if (existingChecksum !== undefined) {
        if (existingChecksum !== checksum) {
          throw new Error(
            `Migration "${filename}" was modified after being applied (expected checksum ${existingChecksum}, got ${checksum}). Create a new numbered migration instead of editing an applied one.`,
          );
        }
        console.log(`SKIP  ${filename} (already applied)`);
        continue;
      }

      console.log(`APPLY ${filename} ...`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)",
          [filename, checksum],
        );
        await client.query("COMMIT");
        appliedCount += 1;
        console.log(`DONE  ${filename}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    const totalResult = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM public.schema_migrations",
    );
    console.log(
      `\nMigrations complete: ${appliedCount} applied now, ${totalResult.rows[0]?.count ?? "0"} total recorded in public.schema_migrations.`,
    );
  } finally {
    await client.end();
  }
}

runMigrations().catch((error) => {
  console.error("Migration failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
