declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    BETTER_AUTH_URL?: string;
    DATABASE_URL?: string;
    HYPERDRIVE?: Hyperdrive;
  }
}

interface Env extends Cloudflare.Env {}
