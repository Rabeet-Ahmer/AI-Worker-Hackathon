import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";

export type SalesDatabaseErrorCode =
  | "DATABASE_UNAVAILABLE"
  | "QUERY_ERROR";

/** Typed domain error whose message is safe and actionable for the model to recover from. */
export class SalesDatabaseError extends Error {
  readonly code: SalesDatabaseErrorCode;

  constructor(code: SalesDatabaseErrorCode, message: string) {
    super(message);
    this.name = "SalesDatabaseError";
    this.code = code;
  }
}

export interface QueryRunner {
  query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<Row[]>;
}

/** Resolves the Neon Postgres connection string from Worker bindings. */
export function getNeonConnectionString(): string {
  const connectionString = env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new SalesDatabaseError(
      "DATABASE_UNAVAILABLE",
      "Neon database connection (DATABASE_URL) is not configured. Set it in .dev.vars for local dev or via `wrangler secret put DATABASE_URL`.",
    );
  }
  return connectionString;
}

/**
 * Opens a short-lived `pg.Client` to Neon for a single Worker request, runs `callback`,
 * and always closes the socket so no connection state leaks across Worker requests.
 */
export async function withNeonClient<T>(
  callback: (client: QueryRunner) => Promise<T>,
): Promise<T> {
  const connectionString = getNeonConnectionString();
  const client = new Client({ connectionString });

  try {
    await client.connect();
    return await callback({
      async query<Row extends QueryResultRow = QueryResultRow>(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<Row[]> {
        const result = await client.query<Row>(sql, [...params]);
        return result.rows;
      },
    });
  } catch (error) {
    if (error instanceof SalesDatabaseError) {
      throw error;
    }
    throw new SalesDatabaseError(
      "QUERY_ERROR",
      "Failed to query the Neon sales database. Check database connectivity and retry.",
    );
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Indirection wrapper used by tools so unit tests can spy on or stub database queries
 * inside the Workers Vitest sandbox without external network access.
 */
export const neonDb = {
  async query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<Row[]> {
    return withNeonClient((client) => client.query<Row>(sql, params));
  },
};
