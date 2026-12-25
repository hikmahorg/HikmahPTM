declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    EMAIL: SendEmail;
    ADMIN_PASSWORD?: string;
  }
}
