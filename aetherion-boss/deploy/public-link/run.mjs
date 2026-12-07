// Aetherion BOSS public link — our own "always reachable" front door, built from free parts the owner already has:
//   * BOSS + PostgreSQL run on the owner's own computer (http://127.0.0.1:4100);
//   * a free Cloudflare quick tunnel (cloudflared, no account) gives that computer a temporary https address;
//   * this program keeps the tunnel up and, whenever its address changes, writes it to boss.json on the
//     repository's gh-pages branch, where GitHub Pages serves the forwarding page (deploy/public-link/site/index.html)
//     at https://hugosolishcbpo7-beep.github.io/Student-Loans-Solutions/ and https://boss.studentloanssolutions.com.
//
// Usage:  node deploy/public-link/run.mjs            -> keeps the tunnel up, prints the address, writes boss.json locally
//         node deploy/public-link/run.mjs --publish  -> also publishes the address to GitHub (gh CLI must be signed in)
// BOSS itself must run with PUBLIC_BASE_URL=https://boss.studentloanssolutions.com/#  so emailed links carry their
// token after "#" (never sent to GitHub) and keep working when the tunnel address changes.
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = process.env.PUBLIC_LINK_REPO || 'hugosolishcbpo7-beep/Student-Loans-Solutions';
const BRANCH = process.env.PUBLIC_LINK_BRANCH || 'gh-pages';
const LOCAL = process.env.BOSS_LOCAL_URL || 'http://127.0.0.1:4100';
const CLOUDFLARED = process.env.CLOUDFLARED || 'C:/Program Files (x86)/cloudflared/cloudflared.exe';
const PUBLISH = process.argv.includes('--publish');
const here = dirname(fileURLToPath(import.meta.url));
const log = (m) => console.log(`[public-link ${new Date().toISOString()}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reachable(url) {
  for (let i = 0; i < 30; i++) {
    try { const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(8000) }); if (r.ok) return true; } catch { /* DNS for a new tunnel takes a few seconds */ }
    await sleep(3000);
  }
  return false;
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
}

function publish(url) {
  const body = JSON.stringify({ url, updated: new Date().toISOString() }) + '\n';
  writeFileSync(join(here, 'boss.json'), body);
  if (!PUBLISH) { log(`address saved locally (not published; start with --publish to update GitHub): ${url}`); return; }
  let sha = '';
  try {
    const cur = JSON.parse(gh(['api', `repos/${REPO}/contents/boss.json?ref=${BRANCH}`]));
    sha = cur.sha;
    if (JSON.parse(Buffer.from(cur.content, 'base64').toString('utf8')).url === url) { log('GitHub already has this address'); return; }
  } catch { /* first publish */ }
  const payload = { message: 'Update BOSS public address', branch: BRANCH, content: Buffer.from(body).toString('base64'), ...(sha ? { sha } : {}) };
  gh(['api', '-X', 'PUT', `repos/${REPO}/contents/boss.json`, '--input', '-'], JSON.stringify(payload));
  log(`published to GitHub: ${url}`);
}

async function runTunnel() {
  return new Promise((resolve) => {
    const cf = spawn(CLOUDFLARED, ['tunnel', '--no-autoupdate', '--url', LOCAL], { stdio: ['ignore', 'pipe', 'pipe'] });
    let seen = false;
    const onData = async (buf) => {
      const m = !seen && /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(buf));
      if (!m) return;
      seen = true;
      log(`tunnel up: ${m[0]}`);
      if (!(await reachable(m[0]))) { log('tunnel address never answered; restarting it'); cf.kill(); return; }
      try { publish(m[0]); } catch (e) { log(`could not publish the address: ${String(e.stderr || e.message).trim()}`); }
    };
    cf.stdout.on('data', onData);
    cf.stderr.on('data', onData);
    cf.on('exit', (code) => { log(`tunnel stopped (${code}); restarting in 5 s`); resolve(); });
  });
}

process.on('SIGINT', () => process.exit(0));
for (;;) { await runTunnel(); await sleep(5000); }
