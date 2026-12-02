declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    BETTER_AUTH_URL?: string;
    DATABASE_URL?: string;
    ENTERPRISE_DATABASE_URL?: string;
    HYPERDRIVE?: Hyperdrive;
    HYPERDRIVE_ENTERPRISE?: Hyperdrive;
    SETTINGS_KV?: KVNamespace;
  }
}

interface Env extends Cloudflare.Env {}
