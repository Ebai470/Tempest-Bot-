'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runYouTube, isYouTubeUrl } = require('../src/services/youtubeDownload');

test('executa o yt-dlp em Linux e só recorre a cookies quando necessário', async (t) => {
  const cwd = process.cwd();
  const originalEnv = { ...process.env };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tempest-test-ytdlp-'));
  t.after(async () => {
    process.chdir(cwd);
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await fs.rm(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  delete process.env.YTDLP_COOKIE_FILE;
  delete process.env.YT_COOKIES;
  const bin = path.join(dir, 'fake yt-dlp');
  const log = path.join(dir, 'calls.jsonl');
  await fs.writeFile(bin, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const k = args.indexOf('--cookies');
const jar = k < 0 ? null : args[k + 1];
const rows = jar ? fs.readFileSync(jar, 'utf8') : '';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, jar, mode: jar && (fs.statSync(jar).mode & 511), rows }) + '\\n');
if (process.env.YT_TEST_ERROR && (!jar || process.env.YT_TEST_AUTH_ERROR)) {
  console.error(jar ? process.env.YT_TEST_AUTH_ERROR : process.env.YT_TEST_ERROR);
  process.exit(1);
}
process.stdout.write('media');
`, { mode: 0o700 });
  process.env.YTDLP_BIN = bin;
  delete process.env.YT_TEST_ERROR;
  delete process.env.YT_TEST_AUTH_ERROR;
  const url = 'https://www.youtube.com/watch?v=abcdefghijk';
  const auth = 'ERROR: Sign in to view this video';
  const header = '# Netscape HTTP Cookie File\n';
  const cookie = (domain, expiry = 0) => domain + '\tTRUE\t/\tFALSE\t' + expiry + '\tTEST\tsynthetic-only\n';
  const calls = async () => (await fs.readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  const fail = (code) => assert.rejects(runYouTube(url, []), { name: 'YouTubeDownloadError', code });

  await t.test('download público sem cookies, mesmo se o ficheiro configurado não existir', async () => {
    process.env.YTDLP_COOKIE_FILE = path.join(dir, 'missing.txt');
    assert.equal(await runYouTube(url, ['-f', 'best']), 'media');
    assert.equal((await calls()).at(-1).jar, null);
  });

  await t.test('login sem ficheiro mantém o erro de autenticação', async () => {
    process.env.YT_TEST_ERROR = auth;
    await fail('auth');
    assert.equal((await calls()).at(-1).jar, null);
  });

  await t.test('cookies.txt é detetado, limitado ao YouTube e removido após uso', async () => {
    delete process.env.YTDLP_COOKIE_FILE;
    const contents = header + cookie('.youtube.com') + cookie('.unrelated.invalid');
    await fs.writeFile('cookies.txt', contents);
    assert.equal(await runYouTube(url, []), 'media');
    const [first, second] = (await calls()).slice(-2);
    assert.equal(first.jar, null);
    assert.ok(second.args.includes('--ignore-config'));
    assert.deepEqual(second.args.slice(-2), ['--', url]);
    assert.equal(second.mode, 0o600);
    assert.match(second.rows, /youtube\.com\tTRUE\t\/\tTRUE/);
    assert.doesNotMatch(second.rows, /unrelated\.invalid/);
    await assert.rejects(fs.stat(second.jar), { code: 'ENOENT' });
    assert.equal(await fs.readFile('cookies.txt', 'utf8'), contents);
  });

  await t.test('caminho explícito prevalece e valida formato e expiração', async () => {
    process.env.YTDLP_COOKIE_FILE = path.join(dir, 'custom jar.txt');
    await fs.writeFile(process.env.YTDLP_COOKIE_FILE, 'not a cookie jar');
    await fail('cookiesInvalid');
    await fs.writeFile(process.env.YTDLP_COOKIE_FILE, header + cookie('.youtube.com', 1));
    await fail('cookiesExpired');
  });

  await t.test('verificação que pede login usa cookies; um limite 429 não repete', async () => {
    await fs.writeFile(process.env.YTDLP_COOKIE_FILE, header + cookie('.youtube.com'));
    process.env.YT_TEST_ERROR = "Sign in to confirm you're not a bot";
    assert.equal(await runYouTube(url, []), 'media');
    const n = (await calls()).length;
    process.env.YT_TEST_ERROR = 'HTTP Error 429: Too Many Requests';
    await fail('limited');
    assert.equal((await calls()).length, n + 1);
    assert.equal((await calls()).at(-1).jar, null);
  });

  await t.test('idade, ficheiro rejeitado pelo YouTube e falhas distintas', async () => {
    await fs.writeFile(process.env.YTDLP_COOKIE_FILE, header + cookie('.youtube.com'));
    process.env.YT_TEST_ERROR = 'Sign in to confirm your age';
    process.env.YT_TEST_AUTH_ERROR = 'The provided YouTube account cookies are no longer valid. Sample secret.';
    await assert.rejects(runYouTube(url, []), (err) => err.code === 'cookiesExpired' &&
      !err.message.includes('Sample secret') && !err.cause);
    await assert.rejects(fs.stat((await calls()).at(-1).jar), { code: 'ENOENT' });
    delete process.env.YT_TEST_AUTH_ERROR;
    process.env.YTDLP_COOKIE_FILE = path.join(dir, 'missing.txt');
    for (const [message, code] of [
      ['Sign in to confirm your age', 'age'],
      ['Private video. Sign in if granted access', 'private'],
      ['This video has been removed by the uploader', 'removed'],
      ['This video is unavailable', 'unavailable'],
      ['HTTP Error 429: Too Many Requests', 'limited'],
      ["Sign in to confirm you're not a bot", 'challenge'],
      ['ERROR: Connection reset by peer', 'network'],
      ['no such option: --js-runtimes', 'outdated'],
      ['ffprobe and ffmpeg not found', 'ffmpeg']
    ]) {
      process.env.YT_TEST_ERROR = message;
      await fail(code);
      assert.equal((await calls()).at(-1).jar, null);
    }
    process.env.YTDLP_BIN = path.join(dir, 'missing-bin');
    await fail('binary');
  });

  await t.test('rejeita endereços que só mencionam o YouTube', async () => {
    assert.equal(isYouTubeUrl('https://youtube.com.example.invalid/watch'), false);
    assert.equal(isYouTubeUrl('https://example.invalid/?next=youtu.be'), false);
    await assert.rejects(runYouTube('https://example.invalid/', []), { code: 'failed' });
    assert.equal(isYouTubeUrl('https://youtu.be/abcdefghijk'), true);
  });

  await t.test('o menu mostra a causa do download e mantém as buscas alternativas', async () => {
    process.env.YTDLP_BIN = bin;
    process.env.YT_TEST_ERROR = 'Private video. Sign in if granted access';
    const registry = require('../src/commands/registry');
    const native = require.resolve('../src/interactive/nativeFlow');
    require.cache[native] = { id: native, filename: native, loaded: true, exports: { getEnv: () => '' } };
    const original = t.mock.fn();
    for (const name of ['yt', 'play', 'ytd']) registry.register({ name, handler: original });
    require('../src/interactive/downloadsUi');
    const reply = t.mock.fn();
    const ctx = { sock: {}, jid: 'test', args: [url], reply };
    await registry.get('ytd').handler(ctx);
    assert.equal(original.mock.callCount(), 0);
    assert.match(reply.mock.calls[0].arguments[0], /vídeo do YouTube é privado/);
    for (const name of ['yt', 'play']) await registry.get(name).handler({ ...ctx, args: ['música'] });
    assert.equal(original.mock.callCount(), 2);
  });
});
