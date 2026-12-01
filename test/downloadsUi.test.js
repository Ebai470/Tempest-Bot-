'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tempest-dl-test-'));
process.chdir(tmp);
let calls = [];
let respond;
let choiceHandler;
let menu;
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && /interactive\/downloadsUi\.js$/.test(parent.filename)) {
    if (request === 'child_process') return { execFile: (bin, args, options, cb) => {
      calls.push(args);
      const result = respond(args);
      setImmediate(() => cb(result.error || null, result.stdout || '', result.stderr || ''));
      return { kill() {} };
    } };
    if (request === './nativeFlow') return {
      getEnv: () => '',
      btn: { list: (title, sections) => ({ sections }), channel: () => ({}), copy: () => ({}) },
      sendNative: async (sock, jid, options) => { menu = options; }
    };
    if (request === './router') return { register: (name, handler) => { choiceHandler = handler; } };
    if (request === '../commands/registry') return { get: () => null };
    if (request === '../config') return { botName: 'Test' };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const ui = require('../src/interactive/downloadsUi');
Module._load = originalLoad;

test.after(() => { process.chdir(os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });

async function choose(selection, handler) {
  calls = [];
  const sent = [];
  const ctx = { jid: 'chat', sender: '123@s.whatsapp.net', args: ['https://www.youtube.com/watch?v=aYmHOcxVzgk'], sock: { sendMessage: async (jid, msg) => { sent.push(msg); } } };
  respond = (args) => args.includes('--dump-json') ? { stdout: JSON.stringify({ title: 'Teste', formats: [{ height: 720 }] }) } : handler(args);
  assert.equal(await ui.intercept(ctx, selection[0] === 'a' ? 'yta' : 'ytd'), true);
  const rows = menu.buttons[0].sections.flatMap((section) => section.rows);
  const row = rows.find((item) => item.id.endsWith(':' + selection));
  assert.ok(row);
  await choiceHandler(ctx, row.id.slice(3));
  return sent;
}

function completedDownload(args, ext) {
  const output = args[args.indexOf('-o') + 1].replace('%(ext)s', ext);
  fs.writeFileSync(output, 'media');
  return {};
}

test('tries another YouTube client and sends the selected video', async () => {
  let attempts = 0;
  const sent = await choose('v720', (args) => {
    attempts++;
    if (attempts === 1) return { error: new Error('failed'), stderr: 'ERROR: Requested format is not available' };
    return completedDownload(args, 'mp4');
  });
  assert.equal(attempts, 2);
  assert.ok(sent.some((msg) => msg.video));
  const downloads = calls.filter((args) => args.includes('-f'));
  assert.ok(downloads[0].includes('bv*[height<=720]+ba/b[height<=720]/bv*+ba/b'));
  assert.ok(downloads[1].includes('youtube:player_client=web_embedded'));
  assert.ok(downloads[0].includes('node:' + process.execPath));
  assert.ok(downloads[0].includes('ejs:github'));
});

test('downloads selected audio quality', async () => {
  const sent = await choose('a192', (args) => completedDownload(args, 'mp3'));
  assert.ok(sent.some((msg) => msg.audio && msg.mimetype === 'audio/mpeg'));
  assert.ok(calls.some((args) => args.includes('192K') && args.includes('bestaudio/best')));
});

test('reports format failure after all clients without losing stderr to truncation', async () => {
  const sent = await choose('v720', () => ({ error: new Error('failed'), stderr: 'warning '.repeat(50) + '\nERROR: Requested format is not available' }));
  assert.equal(calls.filter((args) => args.includes('-f')).length, 5);
  assert.match(sent.at(-1).text, /Não foi possível obter formatos/);
});

test('preserves login errors and does not retry video with a different selector', async () => {
  const sent = await choose('v720', () => ({ error: new Error('failed'), stderr: 'ERROR: Sign in to confirm you’re not a bot' }));
  assert.equal(calls.filter((args) => args.includes('-f')).length, 5);
  assert.match(sent.at(-1).text, /login\/idade/);
});

test('keeps the combined-format fallback for other download failures', async () => {
  const sent = await choose('v720', (args) => {
    if (args[args.indexOf('-f') + 1] !== 'best') return { error: new Error('failed'), stderr: 'ERROR: Failed to merge formats' };
    return completedDownload(args, 'mp4');
  });
  assert.ok(sent.some((msg) => msg.video));
  assert.equal(calls.filter((args) => args.includes('-f')).length, 6);
});

test('handles older yt-dlp versions that lack the new options', async () => {
  const sent = await choose('a128', (args) => {
    if (args.includes('--js-runtimes')) return { error: new Error('failed'), stderr: 'yt-dlp: error: no such option: --js-runtimes' };
    if (args.includes('--remote-components')) return { error: new Error('failed'), stderr: 'yt-dlp: error: no such option: --remote-components' };
    return completedDownload(args, 'mp3');
  });
  assert.ok(sent.some((msg) => msg.audio));
  assert.equal(calls.filter((args) => args.includes('-f')).length, 3);
});
