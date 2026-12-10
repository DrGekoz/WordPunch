import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../ext/src/' + name, import.meta.url), 'utf8');

// Exercise production renderCue/paintWords in Node. The height fixture forces the real wrap-repair
// branch; it is not a measurement of Chromium's glyphs or layout.
function overlayFixture(widthInLetters) {
  class Element {
    constructor() {
      this.children = [];
      this.parentElement = null;
      this.className = '';
      this.style = { setProperty() {} };
      this.text = '';
      const tokens = () => new Set(this.className.split(/\s+/).filter(Boolean));
      this.classList = {
        contains: name => tokens().has(name),
        add: name => this.classList.toggle(name, true),
        remove: name => this.classList.toggle(name, false),
        toggle: (name, on) => {
          const set = tokens();
          if (on ?? !set.has(name)) set.add(name); else set.delete(name);
          this.className = [...set].join(' ');
        }
      };
    }
    get parentNode() { return this.parentElement; }
    appendChild(child) { child.remove(); child.parentElement = this; this.children.push(child); return child; }
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentElement = null; }
    remove() { this.parentElement?.removeChild(this); }
    set textContent(value) { this.children = []; this.text = value; }
    get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
    setAttribute() {}
    getBoundingClientRect() { return { height: this.textContent.length > widthInLetters ? 40 : 20, width: this.textContent.length }; }
    cloneNode() { const node = new Element(); node.className = this.className; return node; }
  }
  const host = new Element();
  const root = host.appendChild(new Element());
  const context = vm.createContext({
    document: {
      contains: node => node === root || node.parentElement === root,
      querySelector: selector => selector === '#movie_player' ? host : null,
      getElementById: id => id === 'wordpunch-style' ? {} : null,
      createElement: () => new Element(),
      createTextNode: s => Object.assign(new Element(), { text: s })
    },
    requestAnimationFrame: () => 1,
    getComputedStyle: () => ({ fontSize: '16px', lineHeight: '20px' })
  });
  for (const name of ['defaults.js', 'captions.js']) vm.runInContext(source(name), context);
  const code = source('content.js');
  const end = code.indexOf('  chrome.runtime.onMessage.addListener(');
  assert.ok(end > 0);
  vm.runInContext(code.slice(0, end) + `
    setNativeCaptionsOff = function () {};
    globalThis.renderer = { state, renderCue, paintWords, tick, renderHybrid, LOCAL };
  })();`, context);
  const { state, renderCue, paintWords, tick, renderHybrid, LOCAL } = context.renderer;
  state.root = root;
  state.style.animation = 'typewriter';
  state.style.linesShown = 1;
  state._limitBias = 0.61; // immediately exercise the last-resort hidden clone, not the width bias loop
  const cue = { start: 0, end: 900, words: ['one','two','three'].map((text, i) => ({ text, start: 300*i, end: 300*(i+1) })) };
  state.cues = [cue];
  state.timeline = new context.WordPunchCaptions.Timeline(state.cues);
  state.cueIndex = 0;
  const walk = node => [node, ...node.children.flatMap(walk)];
  return { state, root, renderCue, paintWords, tick, renderHybrid, LOCAL, walk, Timeline: context.WordPunchCaptions.Timeline };
}

test('typewriter wrap repair leaves one caption block and never leaks its measuring clone', () => {
  const { root, state, renderCue, paintWords, walk } = overlayFixture(8);
  renderCue(0);
  paintWords(state.cues[0], 150);
  assert.equal(root.children.filter(n => n.classList.contains('wp-block')).length, 1);
  assert.equal(walk(root).filter(n => n.style.visibility === 'hidden').length, 0);
  assert.deepEqual(Array.from(state.cues, cue => Array.from(cue.words, w => w.text)), [['one','two'],['three']]);
  assert.equal(state.cues[1].start, 600);
});

test('only the last revealed character carries a typewriter caret as the cue advances', () => {
  const { root, state, renderCue, paintWords, walk } = overlayFixture(30);
  renderCue(0);
  for (const [t, expected] of [[0,'o'], [150,'n'], [299,'e'], [300,'t'], [899,'e']]) {
    paintWords(state.cues[0], t);
    const cursors = walk(root).filter(n => n.classList.contains('wp-typing'));
    assert.equal(cursors.length, 1, 'one cursor at ' + t);
    assert.equal(cursors[0].textContent, expected, 'cursor ends the currently visible text');
  }
});

test('a held-line overflow does not replace the caption currently speaking', () => {
  const { state, tick, Timeline } = overlayFixture(10);
  const held = state.cues[0];
  const speaking = { start: 900, end: 1600, words: [
    { text: 'four', start: 900, end: 1200 }, { text: 'five', start: 1200, end: 1600 }
  ] };
  for (const cues of [[held,speaking],[speaking,held]]) {
    state.cues = cues;
    state.timeline = new Timeline(cues);
    state.cueIndex = -1;
    state.style.hideUpcoming = true;
    state.style.linesShown = 2;
    state.active = true;
    state.video = { currentTime: 1 };
    tick();
    assert.equal(state.timeline.cueAt(1000), speaking);
    assert.equal(state.line.textContent, 'four five');
    assert.deepEqual(Array.from(state.timeline.cues, c => Array.from(c.words,w => w.text)), [
      ['one','two'], ['three'], ['four','five']
    ]);
  }
});

test('when reflow splits a row after its tail has started, the same tick paints the tail', () => {
  const { state, tick, root, walk } = overlayFixture(8);
  state.cueIndex = -1;
  state.active = true;
  state.video = { currentTime: 0.65 };
  tick();
  assert.equal(state.line.textContent, 'three');
  assert.equal(walk(root).filter(n => n.classList.contains('wp-typing')).length, 1);
});

test('a future swear repair updates the timeline without restarting the current word', () => {
  const { state, root, tick, LOCAL, renderHybrid } = overlayFixture(30);
  root.clientWidth = 500;
  state.video = { currentTime: 0.66 };
  const now = state.cues[0];
  const later = text => ({start:60000,end:60900,text,words:[{text,start:60000,end:60900,nsfw:text !== '[__]'}]});
  LOCAL.videoKey=LOCAL.hybridKey='yt:future';
  LOCAL.hybridCues=[now,later('[__]')];
  renderHybrid();
  tick();
  const currentBlock = state.block;
  const currentCaret = state.caret;
  assert.ok(currentCaret);
  LOCAL.hybridCues=[now,later('shit')];
  renderHybrid();
  assert.equal(state.block,currentBlock);
  assert.equal(state.caret,currentCaret);
  assert.equal(state.timeline.cueAt(60001).words[0].text,'shit');
  LOCAL.hybridCues=[{...now,words:[{text:'changed',start:0,end:900,nsfw:true}]},later('shit')];
  renderHybrid();
  assert.notEqual(state.block,currentBlock, 'a visible update should still render');
  assert.equal(state.line.textContent,'changed');
});
