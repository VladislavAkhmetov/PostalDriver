import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Run the actual opening state machines with a controlled clock and no WebGL or audio device.
const bundle = await build({
  stdin: {
    contents: "export { TrainRide } from './src/game/TrainRide'; export { Prologue, TRAIN_OPENING } from './src/game/Prologue';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  loader: { '.css': 'empty' },
  plugins: [{
    name: 'train-renderer',
    setup(plugin) {
      plugin.onResolve({ filter: /\/TrainScenery$/ }, () => ({ path: 'scenery', namespace: 'test' }));
      plugin.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
        contents: `export class TrainScenery {
          constructor(textures) { this.dispose = textures.dispose; }
          render(renderer, seconds) { renderer.draw(seconds); }
        }`,
      }));
    },
  }],
});
const { TrainRide, Prologue, TRAIN_OPENING } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);

class Element {
  children = [];
  style = {};
  classes = new Set();
  classList = { toggle: (name, shown) => shown ? this.classes.add(name) : this.classes.delete(name) };
  constructor(tag) { this.tag = tag; }
  setAttribute() {}
  append(...children) {
    this.children.push(...children);
    for (const child of children) child.parent = this;
  }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
}

let now = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now } });
globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { hidden: false, createElement: tag => new Element(tag) });

function visibility(hidden) {
  document.hidden = hidden;
  document.dispatchEvent(new Event('visibilitychange'));
}

function key(code, repeat = false) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { code, repeat });
  return window.dispatchEvent(event);
}

function makeRide(ready = true) {
  const root = new Element('main');
  const calls = [];
  const audio = {
    trainRideReady: ready,
    updateTrainRide: (offset, duration) => calls.push(['audio', offset, duration]),
    fadeOutTrainRide: duration => calls.push(['fade', duration]),
    stopTrainRide: () => calls.push(['stop']),
  };
  const renderer = { draw: seconds => calls.push(['frame', seconds]) };
  const ride = new TrainRide(root, { dispose: () => calls.push(['dispose']) }, audio,
    () => calls.push(['yard']), sawOpening => calls.push(['page', sawOpening]));
  return { root, audio, calls, render: () => ride.render(renderer) };
}

{
  const { root, calls, render } = makeRide();
  const overlay = root.children[0];
  const [caption, fade] = overlay.children;
  assert.deepEqual(overlay.children.map(child => child.tag), ['div', 'div']);
  assert.deepEqual(caption.children.map(child => child.textContent), [TRAIN_OPENING.setting, ...TRAIN_OPENING.lines]);
  assert(render());
  assert.deepEqual(calls.at(-1), ['audio', 0, 10.15]);
  now = 1200;
  for (const code of ['Enter', 'NumpadEnter', 'Space', 'Escape']) {
    assert.equal(key(code), false, code);
    assert.equal(key(code, true), false, code);
  }
  assert(render());
  assert(caption.classes.has('is-visible'));
  assert.equal(fade.style.opacity, '0.000');
  visibility(true);
  assert.deepEqual(calls.at(-1), ['stop']);
  now += 60000;
  const count = calls.length;
  assert(render());
  assert.equal(calls.length, count);
  visibility(false);
  assert(render());
  assert.deepEqual(calls.at(-1), ['audio', 1.2, 10.15]);
  assert(caption.classes.has('is-visible'));
  now += 4000;
  assert(render());
  now += 4050;
  assert(render());
  assert(!caption.classes.has('is-visible'));
  assert(Number(fade.style.opacity) > 0);
  assert(!calls.some(([kind]) => kind === 'fade'), 'PA should outlast the start of the picture fade');
  now += 790;
  assert(render());
  assert.equal(calls.at(-1)[0], 'fade');
  visibility(true);
  now += 60000;
  visibility(false);
  assert(render());
  assert.deepEqual(calls.slice(-2).map(([kind]) => kind), ['audio', 'fade']);
  now += 200;
  assert.equal(render(), false);
  assert.deepEqual(calls.slice(-3), [['stop'], ['dispose'], ['yard']]);

  assert.equal(render(), false);
  assert.equal(fade.style.opacity, '1.000');
  assert.equal(key('Enter'), false, 'Yard reveal still owns the transition keys');
  now += 400;
  visibility(true);
  now += 60000;
  assert.equal(render(), false);
  assert.deepEqual(calls.at(-1), ['yard']);
  visibility(false);
  assert.equal(render(), false);
  now += 1000;
  assert.equal(render(), false);
  assert(Number(fade.style.opacity) > 0 && Number(fade.style.opacity) < 1);
  now += 950;
  assert.equal(render(), false);
  assert.deepEqual(root.children, []);
  assert.equal(key('Enter'), true, 'The yard pages regain keyboard input');
  assert.equal(render(), false);
  assert.deepEqual(calls.filter(([kind]) => kind === 'page'), [['page', true]]);
}

for (const readyAfter of [700, 1600]) {
  const { calls, audio, render } = makeRide(false);
  assert(render());
  assert.equal(calls.length, 0);
  now += readyAfter;
  if (readyAfter < 1500) audio.trainRideReady = true;
  assert(render());
  assert.deepEqual(calls.slice(0, 2), [['frame', 0], ['audio', 0, 10.15]]);
  // A recording arriving after the clock starts joins on the visible timeline.
  audio.trainRideReady = true;
  now += 2000;
  assert(render());
  assert.deepEqual(calls.at(-1), ['audio', 2, 10.15]);
  now += 9000;
  assert.equal(render(), false);
  assert.equal(render(), false);
  now += 2200;
  assert.equal(render(), false);
}

for (const path of ['skip-yard', 'skip-wheel', 'drive']) {
  const pages = [];
  let mornings = 0;
  const prologue = new Prologue({
    page: (eyebrow, text, opts) => pages.push({ eyebrow, text, ...opts }),
    finish: () => mornings++,
  });
  const sawTrain = path !== 'skip-wheel';
  prologue.start(sawTrain);
  prologue.start(sawTrain);
  assert.equal(pages.length, 1);
  const [yard] = pages;
  assert.deepEqual(yard.options, ['Дальше']);
  assert.equal(yard.eyebrow, sawTrain ? 'Урманлы · Два дня спустя' : TRAIN_OPENING.setting);
  assert.equal(yard.text.includes('Тимуру двадцать'), !sawTrain);
  if (path === 'skip-yard') {
    yard.skip();
  } else {
    yard.pick(0);
    yard.skip();
    yard.pick(0);
    assert.equal(mornings, 0, 'Callbacks from a replaced page are stale');
    const wheel = pages[1];
    assert.deepEqual(wheel.options, ['За руль']);
    if (path === 'drive') wheel.pick(0);
    else wheel.skip();
    wheel.skip();
    wheel.pick(0);
  }
  yard.skip();
  yard.pick(0);
  prologue.start(sawTrain);
  assert.equal(pages.length, path === 'skip-yard' ? 1 : 2);
  assert.equal(mornings, 1);
}

console.log('PASS: unskippable train, caption/PA timing, visibility and late audio, yard reveal, both skips and За руль finish once.');
