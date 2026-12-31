#!/usr/bin/env node
/*
 * Full-stack browser + desktop agent test for Grace.
 *
 * Requires: built server (server/build/grace-server), built UI (ui/dist),
 * Linux agent (desktop/dist/grace-agent-linux), Xvfb, X11 target binary
 * (tests/x11_target), and playwright-core (uses the host installation).
 *
 * Run: node tests/fullstack.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SERVER = process.env.GRACE_SERVER || path.join(ROOT, 'server', 'build', 'grace-server');
const UI_DIST = process.env.GRACE_UI_DIST || path.join(ROOT, 'ui', 'dist');
const AGENT = process.env.GRACE_AGENT || path.join(ROOT, 'desktop', 'dist', 'grace-agent-linux');
const X11_TARGET = path.join(__dirname, 'x11_target');
let playwright;
try {
  playwright = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
} catch {
  playwright = require('/mnt/my-hdd/agents-terminal/workspaces/UniMangmentSystem/node_modules/playwright-core');
}
const CHROME = process.env.CHROME_PATH || playwright.chromium.executablePath();
const ARTIFACTS = path.join(__dirname, 'artifacts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); }

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label} (last: ${last})`);
}

function readIfExists(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }

async function main() {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grace-fullstack-'));
  const dataDir = path.join(tmp, 'data');
  const cfgDir = path.join(tmp, 'cfg');
  const inputLog = path.join(tmp, 'input.log');
  let display = 90;
  while (fs.existsSync(`/tmp/.X11-unix/X${display}`)) display++;
  const disp = `:${display}`;
  let xvfb, target, server, agent, browser;
  const procs = [];
  try {
    // Ensure X11 target binary exists.
    if (!fs.existsSync(X11_TARGET)) {
      const r = spawnSync('clang', ['-O2', '-Wall', '-Wextra', '-o', X11_TARGET, path.join(__dirname, 'x11_target.c'), '-lX11'], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('compile x11_target failed: ' + r.stderr);
    }
    // Xvfb
    xvfb = spawn('Xvfb', [disp, '-screen', '0', '640x480x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    procs.push(xvfb);
    await waitFor(() => fs.existsSync(`/tmp/.X11-unix/X${display}`), 8000, 'Xvfb socket');
    await sleep(300);
    target = spawn(X11_TARGET, [inputLog], { env: { ...process.env, DISPLAY: disp }, stdio: ['ignore', 'ignore', 'pipe'] });
    procs.push(target);
    let targetErr = '';
    target.stderr.on('data', (d) => { targetErr += d.toString(); });
    await waitFor(() => readIfExists(inputLog).includes('READY'), 5000, 'x11 target READY');
    console.log('x11 target ready on', disp);

    // Server
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    server = spawn(SERVER, [], {
      env: { ...process.env, GRACE_DATA_DIR: dataDir, GRACE_UI_DIR: UI_DIST, GRACE_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    procs.push(server);
    let serverLog = '';
    server.stderr.on('data', (d) => { serverLog += d.toString(); });
    await waitFor(async () => {
      const r = await fetch(base + '/api/health');
      return r.status === 200;
    }, 8000, 'server health');
    console.log('server ready at', base);

    // Browser
    const { chromium } = playwright;
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1440,900'],
    });
    procs.push({ kill: () => browser.close().catch(() => {}) });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const text = m.text();
      // Expected: GET /api/auth/me returns 401 before sign-in (logged by browsers as a resource error).
      if (/Failed to load resource.*401/.test(text)) return;
      errors.push('console: ' + text);
    });

    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#auth-username', { timeout: 10000 });
    const h1 = await page.locator('h1').first().textContent();
    assert(/Create administrator account/i.test(h1 || ''), 'bootstrap heading, got: ' + h1);
    await page.screenshot({ path: path.join(ARTIFACTS, '01-auth-bootstrap.png') });

    // Bootstrap admin
    await page.fill('#auth-username', 'admin');
    await page.fill('#auth-password', 'Correct-Horse-9!');
    await page.fill('#auth-confirm', 'Correct-Horse-9!');
    await page.click('button[type="submit"]');
    await page.waitForSelector('.tabs', { timeout: 10000 });
    await page.waitForSelector('text=Pair device', { timeout: 10000 });
    console.log('bootstrap admin + dashboard loaded');

    // Pair agent via modal code
    await page.getByRole('button', { name: /Pair device/i }).first().click();
    const codeEl = await page.waitForSelector('.pair-code', { timeout: 10000 });
    const code = (await codeEl.textContent()).trim();
    assert(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), 'pair code shape: ' + code);
    await page.screenshot({ path: path.join(ARTIFACTS, '02-pair-modal.png') });
    console.log('pairing code:', code);
    // Pair immediately: the modal must detect a device that appears before its first baseline poll.

    const pairRes = spawnSync(AGENT, ['pair', '--server', base, '--code', code.toLowerCase(), '--name', 'Xvfb Desktop'], {
      env: { ...process.env, XDG_CONFIG_HOME: cfgDir },
      encoding: 'utf8',
      timeout: 20000,
    });
    assert(pairRes.status === 0, 'agent pair exit: ' + pairRes.status + ' stderr=' + pairRes.stderr);
    console.log(pairRes.stdout.trim());
    const cfgFile = path.join(cfgDir, 'grace-agent', 'config.json');
    assert(fs.existsSync(cfgFile), 'agent config saved');
    const mode = fs.statSync(cfgFile).mode & 0o777;
    assert(mode === 0o600, 'agent config mode is 0600, got ' + mode.toString(8));
    const statusRes = spawnSync(AGENT, ['status'], { env: { ...process.env, XDG_CONFIG_HOME: cfgDir }, encoding: 'utf8' });
    assert(statusRes.status === 0 && !statusRes.stdout.includes('"token"'), 'agent status hides token');
    assert(!statusRes.stdout.toLowerCase().includes('correct-horse'), 'no password in status');

    // Modal should auto-close once new device appears; card should appear.
    await page.waitForSelector('.modal', { state: 'detached', timeout: 15000 });
    await page.waitForSelector('article.device-card[aria-label="Xvfb Desktop"]', { timeout: 10000 });
    console.log('device paired and visible in UI');

    // Start streaming agent
    agent = spawn(AGENT, ['run', '--fps', '8', '--max-width', '640', '--quality', '80'], {
      env: { ...process.env, XDG_CONFIG_HOME: cfgDir, DISPLAY: disp },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    procs.push(agent);
    let agentLog = '';
    agent.stderr.on('data', (d) => { agentLog += d.toString(); });
    agent.stdout.on('data', (d) => { agentLog += d.toString(); });
    // Wait until device is online and Connect button appears.
    await waitFor(async () => {
      const card = await page.locator('article.device-card[aria-label="Xvfb Desktop"]');
      const count = await card.count();
      if (!count) return false;
      const connect = card.getByRole('button', { name: /^Connect$/i });
      const visible = await connect.count();
      const status = await card.locator('.status-chip').textContent();
      return visible > 0 && /online/i.test(status || '');
    }, 15000, 'device online in UI');
    await page.screenshot({ path: path.join(ARTIFACTS, '03-dashboard-device.png') });
    console.log('device online with live preview');

    // Connect + frame
    await page.locator('article.device-card[aria-label="Xvfb Desktop"]').getByRole('button', { name: /^Connect$/i }).click();
    await page.waitForSelector('.viewer', { timeout: 10000 });
    const img = page.locator('.viewer .screen-img');
    await img.waitFor({ state: 'visible', timeout: 15000 });
    await waitFor(async () => {
      const dims = await img.evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight, complete: el.complete }));
      return dims.complete && dims.w === 640 && dims.h === 480;
    }, 15000, 'first frame 640x480');
    await sleep(700);
    await page.screenshot({ path: path.join(ARTIFACTS, '04-viewer-live.png') });
    console.log('viewer live with 640x480 frame');

    // Input mouse: click in green top-right quadrant (75%, 25%) -> remote (480, 120)
    const box = await img.boundingBox();
    assert(box && box.width > 100 && box.height > 100, 'viewer image box: ' + JSON.stringify(box));
    const clickX = box.x + box.width * 0.75;
    const clickY = box.y + box.height * 0.25;
    await page.mouse.move(clickX, clickY);
    await page.mouse.down();
    await page.mouse.up();
    await waitFor(() => {
      const log = readIfExists(inputLog);
      return /BUTTON 1 \d+ \d+/.test(log);
    }, 8000, 'X11 button press from viewer click');
    const btnLine = readIfExists(inputLog).split('\n').find((l) => l.startsWith('BUTTON 1 '));
    const parts = btnLine.trim().split(/\s+/);
    const bx = parseInt(parts[2], 10);
    const by = parseInt(parts[3], 10);
    assert(Math.abs(bx - 480) <= 35 && Math.abs(by - 120) <= 35, `click coordinates mapped to (${bx},${by}), expected ~480,120`);
    console.log('mouse click injected at', bx, by);

    // Input keyboard: type 'a' and 'Enter'
    await page.keyboard.press('a');
    await waitFor(() => /KEY 1 97/.test(readIfExists(inputLog)), 8000, 'X11 key a');
    await page.keyboard.press('Enter');
    await waitFor(() => /KEY \d+ 13/.test(readIfExists(inputLog)), 8000, 'X11 key Enter');
    console.log('keyboard injected (a + Enter)');

    // Disconnect, check single-login model: Devices + Activity only, no invites/registration.
    await page.getByRole('button', { name: /^Disconnect$/i }).click();
    await page.waitForSelector('.tabs', { timeout: 8000 });
    const accessCount = await page.getByRole('button', { name: /^Access$/i }).count();
    assert(accessCount === 0, 'single-login UI must not show an Access/invites tab');
    await page.getByRole('button', { name: /^Activity$/i }).click();
    await page.waitForSelector('text=Activity', { timeout: 8000 });
    await page.waitForSelector('text=device.paired', { timeout: 8000 });
    await page.screenshot({ path: path.join(ARTIFACTS, '05-activity.png') });
    console.log('activity tab shows audit log; no Access/invites tab');

    // Sign out then verify only a single Sign in form (no registration/invite link).
    await page.getByRole('button', { name: /^Sign out$/i }).click();
    await page.waitForSelector('#auth-username', { timeout: 8000 });
    const loginHeading = (await page.locator('h1').first().textContent() || '').trim();
    assert(/^Sign in/i.test(loginHeading), 'post-bootstrap auth heading is Sign in, got: ' + loginHeading);
    const inviteLink = await page.getByRole('button', { name: /Have an invite code/i }).count();
    assert(inviteLink === 0, 'no invite/register link in single-login UI');
    await page.fill('#auth-username', 'admin');
    await page.fill('#auth-password', 'Correct-Horse-9!');
    await page.click('button[type="submit"]');
    await page.waitForSelector('.tabs', { timeout: 10000 });
    await page.screenshot({ path: path.join(ARTIFACTS, '06-single-login-dashboard.png') });
    console.log('single login screen works; dashboard restored');

    assert(errors.length === 0, 'browser console/page errors: ' + errors.join(' | '));
    console.log('FULLSTACK OK: browser + Blood server + Blood desktop agent + Xvfb X11 all passed');
  } catch (e) {
    console.error('FULLSTACK FAILED:', e && e.stack || e);
    process.exitCode = 1;
  } finally {
    for (const p of procs.reverse()) {
      try { p.kill('SIGTERM'); } catch {}
    }
    await sleep(300);
    for (const p of procs) { try { p.kill('SIGKILL'); } catch {} }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

main();
