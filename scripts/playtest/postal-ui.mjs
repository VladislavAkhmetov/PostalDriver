import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { build, preview } from 'vite';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const temp = await realpath(await mkdtemp(join(tmpdir(), 'postal-ui-')));
const out = process.env.OUT ? resolve(process.env.OUT) : join(temp, 'screenshots');
const port = process.env.PORT;
let url = process.env.URL;
const profile = join(temp, 'profile');
const chrome = process.env.CHROME || ({
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  win32: [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    .filter(Boolean).flatMap(dir => [join(dir, 'Google/Chrome/Application/chrome.exe'),
      join(dir, 'Microsoft/Edge/Application/msedge.exe')]),
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
}[process.platform] || []).find(existsSync) || 'chromium';

async function buildFixture() {
  const index = await readFile(join(repo, 'index.html'), 'utf8');
  await writeFile(join(temp, 'index.html'), index.replace('/src/main.ts', '/fixture.js'));
  const src = path => JSON.stringify(join(repo, 'src', path).replaceAll('\\', '/'));
  await writeFile(join(temp, 'fixture.js'), `
    import { UI } from ${src('ui/UI.ts')};
    import { Ground } from ${src('world/Ground.ts')};
    import { boardFor, destName } from ${src('game/Career.ts')};
    import { freshProfile } from ${src('game/Profile.ts')};

    const profile = freshProfile();
    const day = boardFor(profile.day, profile.trust);
    const ui = new UI({ touchActive: false });
    const ground = new Ground();
    const stops = [...new Set(day.orders.map(order => order.dest))].map(id => {
      const marks = { sosnovka: ground.marks.sosStop, zarechye: ground.marks.zarStop };
      if (!Object.hasOwn(marks, id)) throw new Error('Missing stop position for ' + id);
      return { name: destName(id), pos: ground.main.frame(marks[id]), done: false };
    });
    const progress = 'Вручено 0 из ' + stops.length;
    ui.hideTitle();
    await document.fonts.ready;
    ui.buildMap(ground, stops);
    window.postalFixture = {
      ui, day, names: stops.map(stop => stop.name), departures: [],
      map: () => ui.setMap(true, { ...ground.main.frame(0), yaw: 0 }, progress, day.route),
      board: () => ui.showBoard(day, profile, {
        newPlace: null, onRepair: () => {},
        onGo: ids => window.postalFixture.departures.push(ids),
      }),
    };
  `);
  const config = { root: temp, configFile: false, publicDir: false, base: './' };
  await build({ ...config, build: { target: 'esnext' } });
  if (port) return preview({ ...config, preview: { host: '127.0.0.1', port: Number(port), strictPort: true } });
}

// A private CDP pipe avoids TCP port collisions and can only reach our child browser.
function connect(browser, errors) {
  let nextId = 0;
  let buffer = '';
  let closed;
  const pending = new Map();
  const disconnect = error => {
    closed = error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  browser.once('error', disconnect);
  browser.once('exit', (code, signal) => disconnect(new Error(`Chromium exited (${code ?? signal})`)));
  browser.stdio[3].on('error', disconnect);
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    const messages = buffer.split('\0');
    buffer = messages.pop();
    for (const raw of messages) {
      const { id, result, error, method, params } = JSON.parse(raw);
      if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      const entry = pending.get(id);
      if (!entry) continue;
      pending.delete(id);
      if (error) entry.reject(new Error(error.message));
      else entry.resolve(result);
    }
  });
  return async (method, params = {}, sessionId) => {
    if (closed) throw closed;
    const id = ++nextId;
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timeout = setTimeout(() => reject(new Error(`CDP timed out: ${method}`)), 15000);
        browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      });
    } finally {
      clearTimeout(timeout);
      pending.delete(id);
    }
  };
}

let server, browser, send, browserClosed;
try {
  await mkdir(out, { recursive: true });
  assert.notEqual(Number(port), 3000, 'Use a separate QA port');
  if (!url) {
    server = await buildFixture();
    url = port ? `http://127.0.0.1:${port}/` : pathToFileURL(join(temp, 'dist/index.html')).href;
  }
  assert.notEqual(new URL(url).port, '3000', 'Use a separate QA URL');
  const args = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', 'about:blank'];
  if (url.startsWith('file:')) args.unshift('--allow-file-access-from-files');
  if (process.platform === 'linux' && process.getuid?.() === 0) args.unshift('--no-sandbox');
  browser = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'], windowsHide: true });
  browserClosed = new Promise(resolve => browser.once('close', resolve));
  const errors = [];
  send = connect(browser, errors);
  const { targetInfos } = await send('Target.getTargets');
  const { sessionId } = await send('Target.attachToTarget', {
    targetId: targetInfos.find(target => target.type === 'page').targetId, flatten: true,
  });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const shot = async name => {
    const { data } = await page('Page.captureScreenshot', { format: 'png' });
    const path = join(out, name + '.png');
    await writeFile(path, Buffer.from(data, 'base64'));
    console.log(path);
  };
  const key = async (key, code, windowsVirtualKeyCode) => {
    for (const type of ['keyDown', 'keyUp']) {
      await page('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
    }
  };
  const measure = selector => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const rect = el.getBoundingClientRect();
    return { visible: +getComputedStyle(el.parentElement).opacity > 0,
      fits: rect.left >= -1 && rect.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1 };
  })()`);

  await page('Runtime.enable');
  const { errorText } = await page('Page.navigate', { url });
  assert.ok(!errorText, errorText);
  for (let i = 0; i < 100 && !await evaluate('!!window.postalFixture'); i++) await pause(100);
  assert.ok(await evaluate('!!window.postalFixture'), 'Postal fixture did not load at ' + url);
  const { names, requests, title, cargoCount } = await evaluate(`({
    names: postalFixture.names, requests: postalFixture.day.requests,
    title: postalFixture.day.route.replace(/^[^:]+:\\s*/, ''), cargoCount: postalFixture.day.orders.length
  })`);
  assert.ok(names.length > 1 && requests.length > 0, 'The board must exercise stops and optional orders');

  for (const [label, width, height] of [['desktop', 1280, 900], ['narrow', 390, 720]]) {
    await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await evaluate('postalFixture.map()');
    await pause(340);
    await shot(label + '-map');
    assert.deepEqual(await measure('.map-sheet'), { visible: true, fits: true }, label + ' map layout');
    assert.equal(await evaluate('document.querySelector(".map-title").textContent'), title);
    assert.ok(await evaluate(`(() => {
      const canvas = document.querySelector('.map-sheet canvas');
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      const reds = new Set();
      for (let i = 0; i < pixels.length; i += 4) reds.add(pixels[i]);
      return reds.size > 16;
    })()`), 'Map canvas contains drawn features');

    await evaluate('postalFixture.ui.setMap(false); postalFixture.board()');
    await pause(340);
    await key('1', 'Digit1', 49);
    await shot(label + '-waybill');
    assert.deepEqual(await measure('.board'), { visible: true, fits: true }, label + ' waybill layout');
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".wb-dest-name")].map(el => el.textContent)'), names);
    assert.equal(await evaluate('document.querySelectorAll(".wb-cargo-item").length'), cargoCount);
    assert.equal(await evaluate('document.querySelectorAll(".orders .order").length'), requests.length);
    assert.ok(await evaluate('document.querySelector(".orders .order").classList.contains("picked")'), 'Digit1 selects a request');
    await key('Enter', 'Enter', 13);
    assert.deepEqual(await evaluate('postalFixture.departures.at(-1)'), [requests[0].id], 'Enter departs with selected request');
    assert.equal(await evaluate('postalFixture.ui.boardOpen'), false, 'Departure closes the waybill');
    await key('Enter', 'Enter', 13);
  }
  assert.equal(await evaluate('postalFixture.departures.length'), 2);
  assert.deepEqual(errors, []);
  console.log('Postal UI checks passed at desktop and narrow sizes.');
} catch (error) {
  console.error('Postal UI check failed:', error);
  process.exitCode = 1;
} finally {
  if (browser) {
    browser.kill();
    await browserClosed;
  }
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  if (process.env.OUT) await rm(temp, { recursive: true, force: true });
  else {
    for (const file of ['profile', 'dist', 'fixture.js', 'index.html']) {
      await rm(join(temp, file), { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
