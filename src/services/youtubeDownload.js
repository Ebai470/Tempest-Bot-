'use strict';

const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const messages = {
  auth: 'O YouTube exige login para este vídeo. Contacte o administrador do bot.',
  age: 'O YouTube exige verificação de idade para este vídeo.',
  cookiesInvalid: 'O ficheiro de cookies do YouTube é inválido ou não pode ser lido. Contacte o administrador.',
  cookiesExpired: 'Os cookies do YouTube expiraram ou perderam a validade. Contacte o administrador.',
  private: 'O vídeo do YouTube é privado.',
  removed: 'O vídeo foi removido do YouTube.',
  unavailable: 'O vídeo está indisponível no YouTube.',
  network: 'Não foi possível comunicar com o YouTube. Tente novamente.',
  challenge: 'O YouTube pediu uma verificação de acesso. Tente mais tarde ou contacte o administrador.',
  limited: 'O YouTube limitou temporariamente os pedidos. Tente mais tarde.',
  binary: 'O yt-dlp não está disponível no servidor. Contacte o administrador.',
  outdated: 'A versão do yt-dlp no servidor precisa de ser atualizada.',
  ffmpeg: 'O servidor precisa de FFmpeg e ffprobe para preparar este ficheiro.',
  timeout: 'O YouTube demorou demasiado a responder. Tente novamente.',
  cancelled: 'Download cancelado.',
  size: 'O ficheiro ultrapassa o limite de tamanho do download.',
  format: 'A qualidade pedida não está disponível para este vídeo.',
  failed: 'Não foi possível baixar este conteúdo do YouTube.'
};

class YouTubeDownloadError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'YouTubeDownloadError';
    this.code = code;
  }
}

function isYouTubeHost(host) {
  return ['youtube.com', 'youtu.be', 'youtube-nocookie.com'].some(
    domain => host === domain || host.endsWith('.' + domain)
  );
}

function isYouTubeUrl(input) {
  try {
    const url = new URL(input);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && isYouTubeHost(url.hostname);
  } catch (_) {
    return false;
  }
}

function classify(err, stderr, cancelled) {
  const msg = String(stderr || '');
  if (cancelled) return 'cancelled';
  if (err.code === 'ENOENT' || err.code === 'EACCES') return 'binary';
  if (err.killed) return 'timeout';
  if (/cookies?.*(?:no longer valid|expired|rotated)|(?:expired|invalidated) cookies?/i.test(msg)) return 'cookiesExpired';
  if (/invalid.*(?:cookies?|netscape)|does not look like.*netscape|cookies? file.*(?:netscape formatted|permission denied|not found)/i.test(msg)) return 'cookiesInvalid';
  if (/\bprivate video\b|video is private/i.test(msg)) return 'private';
  if (/has been removed|was removed|removed by (?:the )?uploader|account.*terminated|no longer available due to.*copyright/i.test(msg)) return 'removed';
  if (/HTTP Error 429|too many requests|rate.limit/i.test(msg)) return 'limited';
  if (/sign[ -]?in.*not a bot/i.test(msg)) return 'challenge';
  if (/temporarily (?:blocked|unavailable)|try again later/i.test(msg)) return 'limited';
  if (/confirm your age|age.restrict|age.verification|verify your age|inappropriate for some users/i.test(msg)) return 'age';
  if (/sign[ -]?in|log[ -]?in|login required|authentication required/i.test(msg)) return 'auth';
  if (/video (?:is )?unavailable|video is not available|not available in your country|members.only/i.test(msg)) return 'unavailable';
  if (/(?:no such option|unrecognized arguments).*js-runtimes/i.test(msg)) return 'outdated';
  if (/ffmpeg not found|ffprobe.*not found|ffmpeg and ffprobe.*not found/i.test(msg)) return 'ffmpeg';
  if (/max.filesize|file is larger/i.test(msg)) return 'size';
  if (/requested format is not available|no video formats found/i.test(msg)) return 'format';
  if (/timed? out|connection (?:reset|refused|aborted)|network is unreachable|certificate verify failed|temporary failure in name resolution|(?:unable|failed) to resolve|HTTP Error (?:5\d\d)|remote end closed/i.test(msg)) return 'network';
  return 'failed';
}

async function setting() {
  if (process.env.YTDLP_COOKIE_FILE) return process.env.YTDLP_COOKIE_FILE;
  const legacy = {};
  try {
    const env = await fs.readFile(path.join(process.cwd(), '.env'), 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const m = line.match(/^\s*(YTDLP_COOKIE_FILE|YT_COOKIES)\s*=\s*(.*?)\s*$/);
      if (m) legacy[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  } catch (_) {}
  return legacy.YTDLP_COOKIE_FILE || process.env.YT_COOKIES || legacy.YT_COOKIES || 'cookies.txt';
}

async function readCookies() {
  const file = path.resolve(await setting());
  let text;
  try {
    const info = await fs.stat(file);
    if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new YouTubeDownloadError('cookiesInvalid');
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new YouTubeDownloadError('cookiesInvalid');
  }

  const lines = text.split(/\r?\n/);
  if (!/^# (?:Netscape HTTP|HTTP) Cookie File\s*$/.test(lines[0])) throw new YouTubeDownloadError('cookiesInvalid');
  const active = [];
  let expired = false;
  const now = Math.floor(Date.now() / 1000);
  for (const line of lines.slice(1)) {
    const row = line.replace(/^#HttpOnly_/, '');
    if (!row.trim() || row.startsWith('#')) continue;
    const fields = row.split('\t');
    if (fields.length !== 7 || !/^(?:TRUE|FALSE)$/.test(fields[1]) || !/^(?:TRUE|FALSE)$/.test(fields[3]) ||
      !/^(?:\d+(?:\.\d+)?)?$/.test(fields[4]) || !fields[2].startsWith('/') || !fields[5]) throw new YouTubeDownloadError('cookiesInvalid');
    if (!isYouTubeHost(fields[0].replace(/^\./, '').toLowerCase())) continue;
    // A zero expiry is commonly used by exporters to represent a session cookie.
    if (+fields[4] > 0 && +fields[4] <= now) { expired = true; continue; }
    fields[3] = 'TRUE';
    active.push((line.startsWith('#HttpOnly_') ? '#HttpOnly_' : '') + fields.join('\t'));
  }
  if (!active.length) throw new YouTubeDownloadError(expired ? 'cookiesExpired' : 'cookiesInvalid');
  return '# Netscape HTTP Cookie File\n' + active.join('\n') + '\n';
}

async function binary() {
  if (process.env.YTDLP_BIN) return process.env.YTDLP_BIN;
  // Respect the service PATH, including a virtual environment if enabled.
  const envPaths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const fallback = [path.join(os.homedir(), '.local', 'bin'), '/data/data/com.termux/files/usr/bin'];
  const candidates = envPaths.map(dir => path.resolve(dir, 'yt-dlp'))
    .concat(envPaths.map(dir => path.resolve(dir, 'yt-dlp_linux')), fallback.map(dir => path.resolve(dir, 'yt-dlp')));
  for (const file of candidates) {
    try { if ((await fs.stat(file)).isFile()) { await fs.access(file, fs.constants.X_OK); return file; } } catch (_) {}
  }
  return 'yt-dlp';
}

function execute(bin, input, args, { timeout, isCancelled, acceptMaxDownloads }, cookies) {
  if (isCancelled?.()) return Promise.reject(new YouTubeDownloadError('cancelled'));
  return new Promise((resolve, reject) => {
    const flags = ['--ignore-config', '--js-runtimes', 'node:' + process.execPath];
    if (cookies) flags.push('--use-extractors', 'youtube.*', '--cookies', cookies);
    let cancelled = false;
    // Keep warnings for classification (e.g. rotated cookies). Never forward stderr.
    const child = execFile(bin, [...flags, ...args.filter(arg => arg !== '--no-warnings'), '--', input],
      { timeout, maxBuffer: 40 * 1024 * 1024 },
      (err, stdout, stderr) => {
        clearInterval(timer);
        // yt-dlp exits 101 after intentionally reaching --max-downloads.
        if (!err || (acceptMaxDownloads && err.code === 101)) return resolve(stdout || '');
        reject(new YouTubeDownloadError(classify(err, stderr, cancelled)));
      });
    const timer = isCancelled && setInterval(() => {
      if (isCancelled()) {
        cancelled = true;
        child.kill('SIGKILL');
      }
    }, 1000);
  });
}

async function runYouTube(input, args, options = {}) {
  if (typeof input !== 'string' || (!isYouTubeUrl(input) && !/^ytsearch\d+:/.test(input))) {
    throw new YouTubeDownloadError('failed');
  }
  const opts = { timeout: 120000, ...options };
  const bin = await binary();
  const started = Date.now();
  try {
    return await execute(bin, input, args, opts);
  } catch (err) {
    if (!['auth', 'age', 'challenge'].includes(err.code)) throw err;
    const cookies = await readCookies();
    if (!cookies) throw err;
    let dir;
    try {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tempest-ytdlp-'));
      const copy = path.join(dir, 'cookies.txt');
      await fs.writeFile(copy, cookies, { mode: 0o600 });
      const remaining = opts.timeout - (Date.now() - started);
      if (remaining <= 0) throw new YouTubeDownloadError('timeout');
      return await execute(bin, input, args, { ...opts, timeout: remaining }, copy);
    } catch (failure) {
      if (failure instanceof YouTubeDownloadError) throw failure;
      throw new YouTubeDownloadError('failed');
    } finally {
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { isYouTubeUrl, runYouTube, YouTubeDownloadError };
