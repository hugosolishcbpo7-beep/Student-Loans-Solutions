/** Production configuration validation — the real config loader in a real child process (NODE_ENV=production). */
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
function load(overrides: Record<string, string | undefined>) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, VITEST: '', NODE_ENV: 'production', ...overrides })) if (v !== undefined) env[k] = v;
  const r = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', "await import('./server/src/config.ts'); console.log('CONFIG_OK')"],
    { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('Production configuration', () => {
  it('refuses to start without PUBLIC_BASE_URL', () => {
    const r = load({ PUBLIC_BASE_URL: undefined });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PUBLIC_BASE_URL/);
  });
  it('refuses a non-http(s) PUBLIC_BASE_URL and an invalid database URL', () => {
    expect(load({ PUBLIC_BASE_URL: 'ftp://boss.example.test' }).code).toBe(1);
    const bad = load({ PUBLIC_BASE_URL: 'https://boss.example.test', DATABASE_APP_URL: 'not-a-url' });
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/DATABASE_APP_URL/);
    expect(bad.out).not.toMatch(/postgres:\/\/[^ ]*:[^ ]*@/); // no credentials echoed
  });
  it('accepts a complete production configuration', () => {
    const r = load({ PUBLIC_BASE_URL: 'https://boss.example.test' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('CONFIG_OK');
  });
});
