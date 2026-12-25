declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    ADMIN_PASSWORD?: string;
    /** The domain's own mail server, and the mailbox that sends the emails. */
    SMTP_HOST?: string;
    SMTP_USER?: string;
    SMTP_PASSWORD?: string;
  }
}
