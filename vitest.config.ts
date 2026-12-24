import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Runs the tests inside Cloudflare's own Workers runtime, with a throwaway D1 database on this computer.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: { bindings: { ADMIN_PASSWORD: 'test-password', TEST_MIGRATIONS: await readD1Migrations('migrations') } },
    })),
  ],
});
