// Record the reveal animation plus a few live updates as a GIF, via the Chrome DevTools
// Protocol screencast and ffmpeg.
// Usage: node scripts/record-gif.mjs [url] [out.gif] [durationMs]
// Requires Google Chrome and ffmpeg. The url must be reachable: the dev/preview server
// or the deployed site (default).
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [
  url = 'https://walaryan-wq.github.io/TradeXX/',
  out = 'docs/demo.gif',
  dur = '10500',
] = process.argv.slice(2);
const W = 1600;
const H = 900;
const GIF_WIDTH = 960;
const FPS = 12;
const COLORS = 96;
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const port = 9334;

if (spawnSync(ffmpeg, ['-version']).status !== 0) {
  console.error('ffmpeg not found (set FFMPEG or install it, e.g. `brew install ffmpeg`)');
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), 'tx-rec-profile-'));
const framesDir = mkdtempSync(join(tmpdir(), 'tx-rec-frames-'));
const proc = spawn(chrome, ['--headless=new', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanup = () => {
  proc.kill();
  rmSync(framesDir, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
};

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  } catch {}
}
if (!target) {
  console.error(`Could not start Chrome at ${chrome} (set CHROME to its path)`);
  cleanup();
  process.exit(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
const frames = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
  if (m.method === 'Page.screencastFrame') {
    frames.push({ t: m.params.metadata.timestamp, data: m.params.data });
    send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
  }
});

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
// Warm-up load so fonts and assets are cached, then record a fresh load from blank.
await send('Page.navigate', { url });
await sleep(4000);
await send('Page.navigate', { url: 'about:blank' });
await sleep(300);
await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
await send('Page.navigate', { url });
await sleep(+dur);
await send('Page.stopScreencast');
ws.close();

if (frames.length < 2) {
  console.error('No frames captured');
  cleanup();
  process.exit(1);
}

// Keep real frame timing: the screencast only emits frames when the page repaints.
let list = '';
frames.forEach((f, i) => {
  const name = `f${String(i).padStart(4, '0')}.png`;
  writeFileSync(join(framesDir, name), Buffer.from(f.data, 'base64'));
  const d = i + 1 < frames.length ? frames[i + 1].t - f.t : 0.1;
  list += `file '${name}'\nduration ${d.toFixed(4)}\n`;
});
writeFileSync(join(framesDir, 'list.txt'), list);

const filter = `fps=${FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,split[a][b];` +
  `[a]palettegen=max_colors=${COLORS}:stats_mode=diff[p];` +
  `[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
const res = spawnSync(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(framesDir, 'list.txt'), '-vf', filter, '-loop', '0', out], { stdio: 'inherit' });
cleanup();
if (res.status !== 0) process.exit(res.status ?? 1);
console.log(`wrote ${out} (${frames.length} frames, ${(frames.at(-1).t - frames[0].t).toFixed(1)} s)`);
