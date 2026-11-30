/*
* ============================================================
*  FIGURINHA COM SOM  —  comando completo (máx. 30s)
* ============================================================
*  - Vídeo com som: o bot extrai o som do vídeo e cria a figurinha com som.
*  - Áudio + figurinha (qualquer ordem): o bot junta as duas.
*  - Todas as figurinhas ficam 1:1 (esticadas, sem corte e sem borda).
*  - Áudio vira nota de voz (ptt/opus) antes de ser embutido na figurinha.
*
*  COMO USAR (no chat):
*    Responda a um vídeo com o comando            -> figurinha com o som do vídeo
*    Responda a um áudio, depois a uma figurinha  -> figurinha com som
*    <comando> padrao   : responda a um áudio e usa a figurinha padrão
*    <comando> normal   : figurinha + nota de voz (sem o recurso experimental)
*    <comando> cancelar : limpa o que ficou guardado
*
*  (Adaptado ao Tempest Bot: CommonJS, usa ctx.sock / ctx.msg. Arquivo: src/commands/stickers/audiosticker.js)
*
*  COMO INSTALAR:
*    1) Coloque este ficheiro na pasta de comandos (troque o "Áudio_sticker.js" antigo,
*       os nomes "audiosticker" e "figurinhasom" estão aqui).
*    2) Tenha o ffmpeg:  pkg install ffmpeg -y   (ou defina FFMPEG_PATH)
*    3) Se o seu bot usar nomes diferentes, ajuste SÓ a secção "ADAPTADORES" abaixo.
*    4) Para ver o que o comando está lendo: STICKERSOM_DEBUG=1 npm start
* ============================================================
*/

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { downloadContentFromMessage, prepareWAMessageMedia } = require('@whiskeysockets/baileys');

const execFileAsync = promisify(execFile);

const PENDING_TTL_MS = 5 * 60 * 1000;
const MAX_SECONDS = 30; // limite da figurinha e do áudio (mude aqui se precisar)
const MAX_STICKER_BYTES = 500 * 1024;
const SEND_DELAY_MS = 500;
const AUDIO_MIME = 'audio/ogg; codecs=opus';

// Figurinha padrão (ícone de alto-falante), usada com "padrao".
const DEFAULT_STICKER_B64 = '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';

// Guarda a primeira metade (figurinha OU áudio) até chegar a outra.
const pending = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ===================== ADAPTADORES =====================
// Se o seu bot usar nomes diferentes, mude APENAS aqui.
const A = {
  // O "socket" do Baileys (precisa de sendMessage, relayMessage e waUploadToServer).
  sock: (ctx) => ctx.subaru || ctx.conn || ctx.sock || ctx.client || ctx.bot,

  // Id do chat onde responder.
  jid: (m) => m.from || m.chat || m.key?.remoteJid,

  // Quem enviou o comando (cada pessoa tem o seu "guardado").
  sender: (m) => m.sender || m.participant || m.key?.participant || m.key?.remoteJid,

  // Como responder no chat.
  reply: async (ctx, sock, m, jid, text) => {
    if (typeof m.reply === 'function') return m.reply(text);
    if (typeof ctx.reply === 'function') return ctx.reply(text);
    return sock.sendMessage(jid, { text }, { quoted: m });
  },

  // Texto depois do comando (flags: normal / padrao / cancelar).
  args: (ctx, m) => {
    if (Array.isArray(ctx.args)) return ctx.args.join(' ');
    return String(ctx.args ?? ctx.text ?? ctx.q ?? m.text ?? '');
  },

  // Prefixo usado só nas mensagens de ajuda.
  prefix: (ctx) => ctx.prefix || ctx.usedPrefix || '.',

  // Conteúdo da PRÓPRIA mensagem do comando (para "vídeo com legenda do comando").
  // Deve devolver algo como { videoMessage: {...} } ou null.
  own: (m) => {
    const raw = m.message || m.raw?.message || m.fakeObj?.message || m.msgObj?.message;
    if (raw) return unwrap(raw);
    if (m.mtype && m.msg) return { [m.mtype]: m.msg };
    return null;
  },

  // Conteúdo da mensagem RESPONDIDA. Deve devolver { audioMessage: {...} },
  // { videoMessage: {...} }, { stickerMessage: {...} } ou { imageMessage: {...} }.
  quoted: (m, own) => {
    const q = m.quoted;
    if (q) {
      if (kindOf(q)) return unwrap(q); // já é o conteúdo
      if (q.message && kindOf(unwrap(q.message))) return unwrap(q.message);
      if (q.mtype && q.msg) return { [q.mtype]: q.msg };
      if (q.msg && kindOf(q.msg)) return unwrap(q.msg);
    }
    if (!own) return null;
    for (const key of [
      'extendedTextMessage',
      'imageMessage',
      'videoMessage',
      'stickerMessage',
      'audioMessage',
      'documentMessage',
    ]) {
      const quoted = own[key]?.contextInfo?.quotedMessage;
      if (quoted) return unwrap(quoted);
    }
    return null;
  },
};
// =======================================================

// ---------- ffmpeg / arquivos ----------

let ffmpegPathCache = null;
async function getFfmpeg() {
  if (ffmpegPathCache) return ffmpegPathCache;
  if (process.env.FFMPEG_PATH) return (ffmpegPathCache = process.env.FFMPEG_PATH);
  try {
    const mod = await import('ffmpeg-static');
    const p = mod.default || mod;
    if (typeof p === 'string' && fs.existsSync(p)) return (ffmpegPathCache = p);
  } catch {}
  return (ffmpegPathCache = 'ffmpeg');
}

async function runFfmpeg(args) {
  await execFileAsync(await getFfmpeg(), ['-y', ...args], { maxBuffer: 10 * 1024 * 1024 });
}

function tempFile(ext) {
  return path.join(os.tmpdir(), `som-${Date.now()}-${randomBytes(5).toString('hex')}.${ext}`);
}

function cleanup(files = []) {
  for (const f of files) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
}

function getDefaultStickerFile() {
  const file = path.join(os.tmpdir(), 'stickersom-default.webp');
  if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(DEFAULT_STICKER_B64, 'base64'));
  return file;
}

// Lê duração e se há áudio (ffmpeg -i escreve as infos no stderr e sai com erro).
async function probe(input) {
  let text = '';
  try {
    const out = await execFileAsync(await getFfmpeg(), ['-hide_banner', '-i', input], {
      maxBuffer: 5 * 1024 * 1024,
    });
    text = String(out.stderr || '');
  } catch (error) {
    if (!error.stderr) throw error;
    text = String(error.stderr);
  }

  const d = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0;
  const hasAudio = /Stream #[^\n]*Audio:/.test(text);
  let fps = 0, maxSide = 0;
  const v = text.match(/Stream #[^\n]*Video:[^\n]*/);
  if (v) {
    const fm = v[0].match(/(\d+(?:\.\d+)?)\s*fps/) || v[0].match(/(\d+(?:\.\d+)?)\s*tbr/);
    fps = fm ? Number(fm[1]) : 0;
    const r = v[0].match(/,\s*(\d{2,5})x(\d{2,5})/);
    if (r) maxSide = Math.max(Number(r[1]), Number(r[2]));
  }
  return { duration, hasAudio, fps, maxSide };
}

// ---------- conversões (figurinhas 1:1 esticadas, sem borda e sem corte) ----------

async function imageToSticker(input) {
  const output = tempFile('webp');
  await runFfmpeg([
    '-i', input,
    '-vf', 'scale=512:512:flags=lanczos,setsar=1',
    '-frames:v', '1',
    '-an',
    '-vcodec', 'libwebp',
    '-lossless', '0',
    '-q:v', '80',
    '-preset', 'default',
    output,
  ]);
  return output;
}

// TP_FLUIDO_V7: fps alto + 1:1 esticada + corte automático de clarões brancos no início/fim do vídeo.
// FLUID_MAX_BYTES: peso máximo da figurinha de vídeo. O WhatsApp só ANIMA figurinhas abaixo do seu limite
// (oficial: 500 KB; na prática ~1 MB, varia por aparelho). Acima disso ele mostra a figurinha PARADA.
// Teste sem mexer no código:  STICKER_MAX_KB=900 npm start
const FLUID_MAX_BYTES = Math.max(100, Number(process.env.STICKER_MAX_KB) || 999) * 1024;
// MAX_FPS: teto de fps. 60 por defeito (WebP usa ms inteiros; 90 fps = 11 ms não funciona no WhatsApp).
// Menos fps = mais bytes por quadro = mais nitidez no mesmo peso. Teste:  STICKER_MAX_FPS=24 npm start
const MAX_FPS = Math.max(10, Math.min(60, Number(process.env.STICKER_MAX_FPS) || 60));
// Degraus do MELHOR para o mais leve. O bot escolhe o primeiro que cabe no limite de peso.
const FLUID_LADDER = [
  { size: 512, fps: 60, quality: 80 }, { size: 512, fps: 60, quality: 72 }, { size: 512, fps: 60, quality: 64 },
  { size: 512, fps: 60, quality: 56 }, { size: 480, fps: 60, quality: 54 }, { size: 448, fps: 60, quality: 52 },
  { size: 416, fps: 60, quality: 50 }, { size: 384, fps: 60, quality: 50 }, { size: 384, fps: 50, quality: 50 },
  { size: 352, fps: 50, quality: 48 }, { size: 352, fps: 40, quality: 48 }, { size: 320, fps: 40, quality: 46 },
  { size: 288, fps: 40, quality: 45 }, { size: 320, fps: 30, quality: 44 }, { size: 288, fps: 30, quality: 43 },
  { size: 256, fps: 30, quality: 42 }, { size: 256, fps: 24, quality: 40 }, { size: 224, fps: 24, quality: 38 },
  { size: 224, fps: 20, quality: 38 }, { size: 192, fps: 20, quality: 36 }, { size: 192, fps: 15, quality: 35 },
  { size: 160, fps: 15, quality: 32 }, { size: 160, fps: 12, quality: 30 }, { size: 128, fps: 10, quality: 26 },
];
const SAMPLE_SECONDS = 3; // amostra usada para estimar o peso (poupa CPU/RAM)
const ESTIMATE_MARGIN = 1.06; // margem de segurança na estimativa
const WEBP_COMPRESSION = 5;
let webpEncoder = null; // 'libwebp_anim' (melhor compressão em animações) ou 'libwebp' (fallback)

// Corte feito na imagem, que o áudio (makeAudio) repete igual para não perder o sincronismo.
const TRIM_BY_INPUT = new Map();

// Deteta clarões brancos (fade de/para branco) no INÍCIO e no FIM do vídeo, que na figurinha em loop
// aparecem como um "flash" a cada volta. Só corta pontas; clarões no meio e vídeos claros não são tocados.
async function detectFlashTrim(input, dur) {
  try {
    const out = await execFileAsync(await getFfmpeg(), [
      '-hide_banner', '-loglevel', 'error', '-i', input, '-t', String(dur), '-an',
      '-vf', 'fps=10,scale=32:32,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-',
      '-f', 'null', '-',
    ], { maxBuffer: 10 * 1024 * 1024 });
    const ys = String(out.stdout || '').split('\n').map((l) => l.match(/YAVG=([\d.]+)/)).filter(Boolean).map((m) => Number(m[1]));
    if (ys.length < 15) return null;
    const med = [...ys].sort((x, y) => x - y)[ys.length >> 1];
    const flash = (v) => v >= 175 && v >= med + 55;
    let a = 0;
    while (a < ys.length && flash(ys[a])) a++;
    let b = ys.length;
    while (b > a && flash(ys[b - 1])) b--;
    if (a === 0 && b === ys.length) return null;
    const PAD = 3; // 0,3s extra para tirar também a rampa do fade
    const start = a > 0 ? Math.min(ys.length, a + PAD) / 10 : 0;
    const end = b < ys.length ? Math.max(0, b - PAD) / 10 : Math.min(dur, ys.length / 10);
    if (end - start < Math.max(1.5, dur * 0.4)) return null; // não corta se sobrar pouco vídeo
    return { start, dur: end - start };
  } catch {
    return null;
  }
}

// Adapta a escada ao vídeo: nunca passa do fps original (não inventa quadros) nem
// aumenta a resolução além do original, e remove degraus repetidos.
function buildLadder(info) {
  const srcFps = info.fps > 0 ? Math.round(info.fps) : 30;
  const cap = info.maxSide > 0 ? Math.max(128, info.maxSide) : 512;
  const out = [];
  for (const r of FLUID_LADDER) {
    const step = {
      size: Math.min(r.size, cap) & ~1,
      fps: Math.max(5, Math.min(r.fps, MAX_FPS, srcFps)),
      quality: r.quality,
    };
    const last = out[out.length - 1];
    if (last && last.size === step.size && last.fps === step.fps && last.quality === step.quality) continue;
    out.push(step);
  }
  return out;
}

// scale=N:N estica para 1:1 (sem corte e sem borda), como o resto do comando.
async function encodeWebp(input, out, a, start, dur) {
  const make = (enc) => [
    '-hide_banner', '-loglevel', 'error',
    ...(start > 0 ? ['-ss', start.toFixed(2)] : []),
    '-i', input,
    '-t', dur.toFixed(2),
    '-vf', `fps=${a.fps},scale=${a.size}:${a.size}:flags=lanczos,setsar=1`,
    '-an', '-sn',
    '-vcodec', enc,
    '-loop', '0',
    '-lossless', '0',
    '-compression_level', String(WEBP_COMPRESSION),
    '-preset', 'default',
    '-q:v', String(a.quality),
    out,
  ];

  if (!webpEncoder) webpEncoder = process.env.STICKER_ENCODER === 'anim' ? 'libwebp_anim' : 'libwebp';
  try {
    await runFfmpeg(make(webpEncoder));
  } catch (error) {
    const msg = String((error && error.stderr) || (error && error.message) || '');
    if (webpEncoder === 'libwebp_anim' && /Unknown encoder|Encoder.*not found|libwebp_anim/i.test(msg)) {
      webpEncoder = 'libwebp';
      await runFfmpeg(make(webpEncoder));
    } else {
      throw error;
    }
  }
  const bytes = fs.statSync(out).size;
  if (process.env.STICKERSOM_DEBUG) console.log('[stickersom] ' + a.size + 'px ' + a.fps + 'fps q' + a.quality + ' -> ' + Math.round(bytes / 1024) + ' KB');
  return bytes;
}

// Escolhe sozinho o degrau de MAIOR fps/qualidade que cabe em FLUID_MAX_BYTES:
// vídeos curtos -> pesquisa binária com o tamanho real; vídeos longos -> pesquisa binária
// numa amostra de 3s (estimativa) e confirmação do tamanho real no fim.
async function videoToSticker(input) {
  const output = tempFile('webp');
  const scratch = tempFile('webp');
  try {
    const info = await probe(input).catch(() => ({ duration: 0 }));
    const known = info.duration > 0;
    const total = Math.min(MAX_SECONDS, known ? info.duration : MAX_SECONDS);
    const trim = known ? await detectFlashTrim(input, total) : null;
    if (trim) {
      if (TRIM_BY_INPUT.size > 50) TRIM_BY_INPUT.delete(TRIM_BY_INPUT.keys().next().value);
      TRIM_BY_INPUT.set(input, trim);
      if (process.env.STICKERSOM_DEBUG) console.log('[stickersom] corte de clarão: ' + trim.start.toFixed(1) + 's -> ' + (trim.start + trim.dur).toFixed(1) + 's');
    }
    const t0 = trim ? trim.start : 0;
    const dur = trim ? trim.dur : total;
    const ladder = buildLadder(info);
    const last = ladder.length - 1;

    if (!known || dur <= SAMPLE_SECONDS + 1) {
      let lo = 0, hi = last, found = false;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        let size = Infinity;
        try {
          size = await encodeWebp(input, scratch, ladder[mid], t0, dur);
        } catch {}
        if (size <= FLUID_MAX_BYTES) {
          fs.copyFileSync(scratch, output);
          found = true;
          hi = mid - 1;
        } else {
          lo = mid + 1;
        }
      }
      if (!found) await encodeWebp(input, output, ladder[last], t0, dur);
      return output;
    }

    const sstart = t0 + Math.max(0, dur / 2 - SAMPLE_SECONDS / 2);
    let lo = 0, hi = last, pick = last;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      let est = Infinity;
      try {
        est = (await encodeWebp(input, scratch, ladder[mid], sstart, SAMPLE_SECONDS)) * (dur / SAMPLE_SECONDS) * ESTIMATE_MARGIN;
      } catch {}
      if (est <= FLUID_MAX_BYTES) {
        pick = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    for (let i = pick; i <= last; i++) {
      const size = await encodeWebp(input, output, ladder[i], t0, dur);
      if (size <= FLUID_MAX_BYTES) return output;
    }
    return output;
  } catch (error) {
    cleanup([output]);
    throw error;
  } finally {
    cleanup([scratch]);
  }
}

// Qualquer áudio (ou o som de um vídeo) -> nota de voz opus de até 9s.
async function makeAudio(input, files) {
  const output = tempFile('ogg');
  files.push(output);
  await runFfmpeg([
    ...((TRIM_BY_INPUT.get(input) || {}).start > 0 ? ['-ss', TRIM_BY_INPUT.get(input).start.toFixed(2)] : []),
    '-i', input,
    '-t', TRIM_BY_INPUT.get(input) ? TRIM_BY_INPUT.get(input).dur.toFixed(2) : String(MAX_SECONDS),
    '-vn',
    '-c:a', 'libopus',
    '-b:a', '48k',
    '-ac', '1',
    '-ar', '48000',
    '-f', 'ogg',
    output,
  ]);

  const info = await probe(output);
  const seconds = Math.min(MAX_SECONDS, Math.max(1, Math.round(info.duration || 1)));
  return { file: output, seconds };
}

function fakeWaveform() {
  return Uint8Array.from({ length: 64 }, (_, i) =>
    15 + Math.round(60 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23))),
  );
}

// ---------- leitura da mensagem ----------

function unwrap(content) {
  let c = content;
  for (let i = 0; i < 4 && c; i++) {
    const inner =
      c.ephemeralMessage?.message ||
      c.viewOnceMessage?.message ||
      c.viewOnceMessageV2?.message ||
      c.documentWithCaptionMessage?.message;
    if (!inner) break;
    c = inner;
  }
  return c || null;
}

function kindOf(content) {
  if (!content) return null;
  if (content.audioMessage) return 'audio';
  if (content.stickerMessage || content.imageMessage || content.videoMessage) return 'visual';
  return null;
}

async function downloadToFile(content) {
  let type = null;
  let media = null;
  if (content.audioMessage) [type, media] = ['audio', content.audioMessage];
  else if (content.stickerMessage) [type, media] = ['sticker', content.stickerMessage];
  else if (content.videoMessage) [type, media] = ['video', content.videoMessage];
  else if (content.imageMessage) [type, media] = ['image', content.imageMessage];
  else throw new Error('Use vídeo, imagem, GIF, sticker ou áudio.');

  const stream = await downloadContentFromMessage(media, type);
  const file = tempFile('bin');
  const out = fs.createWriteStream(file);
  for await (const chunk of stream) {
    if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
  }
  await new Promise((resolve, reject) => {
    out.end();
    out.on('finish', resolve);
    out.on('error', reject);
  });
  return { type, input: file };
}

// Baixa uma mídia e separa em { sticker, audio, files }.
async function extractParts(content) {
  const downloaded = await downloadToFile(content);
  const files = [downloaded.input];
  const parts = { sticker: null, audio: null, files };

  try {
    if (downloaded.type === 'audio') {
      parts.audio = await makeAudio(downloaded.input, files);
    } else if (downloaded.type === 'sticker') {
      parts.sticker = { file: downloaded.input };
    } else if (downloaded.type === 'image') {
      const file = await imageToSticker(downloaded.input);
      files.push(file);
      parts.sticker = { file };
    } else if (downloaded.type === 'video') {
      const file = await videoToSticker(downloaded.input);
      files.push(file);
      parts.sticker = { file };

      const info = await probe(downloaded.input);
      if (info.hasAudio) parts.audio = await makeAudio(downloaded.input, files);
    }
    return parts;
  } catch (error) {
    cleanup(files);
    throw error;
  }
}

// ---------- envio ----------

// Ensina o protobuf do Baileys a escrever os campos de "figurinha com áudio".
// Aplicado uma única vez (marcado na própria classe).
function patchProto(M) {
  if (M.__somPatched) return;

  const rules = [
    [M, 'audioStickerMessage', 1074, M.FutureProofMessage],
    [M.StickerMessage, 'audioMessage', 210, M.AudioMessage],
  ];

  for (const [type, , , schema] of rules) {
    if (!type || !schema) throw new Error('Esta versão do Baileys não tem os tipos necessários.');
  }

  for (const [type, field, tag, schema] of rules) {
    const original = type.encode;
    type.encode = (message, writer) =>
      message[field]
        ? schema
            .encode(message[field], original.call(type, message, writer).uint32(tag).fork())
            .ldelim()
        : original.call(type, message, writer);
  }

  M.__somPatched = true;
}

// Modo "som de verdade": figurinha com o áudio embutido (ícone de alto-falante).
async function sendEmbedded(subaru, jid, sticker, audio) {
  const upload = { upload: subaru.waUploadToServer };

  // O áudio é enviado como nota de voz (ptt), igual a um áudio gravado no WhatsApp.
  const a = await prepareWAMessageMedia(
    {
      audio: { url: audio.file },
      mimetype: AUDIO_MIME,
      ptt: true,
      seconds: audio.seconds,
      waveform: fakeWaveform(),
    },
    upload,
  );

  const p = await prepareWAMessageMedia({ sticker: { url: sticker.file } }, upload);

  patchProto(p.constructor);

  try {
    if (fs.readFileSync(sticker.file).includes('ANIM')) p.stickerMessage.isAnimated = true;
  } catch {}

  p.stickerMessage.audioMessage = a.audioMessage;

  await subaru.relayMessage(
    jid,
    {
      __proto__: p,
      audioStickerMessage: { message: p },
      messageContextInfo: { messageSecret: randomBytes(32) },
    },
    {},
  );
}

// Modo "normal": figurinha e, logo depois, o áudio como nota de voz.
async function sendNormal(subaru, jid, sticker, audio) {
  await subaru.sendMessage(jid, { sticker: { url: sticker.file } });
  await sleep(SEND_DELAY_MS);
  await subaru.sendMessage(jid, {
    audio: { url: audio.file },
    mimetype: AUDIO_MIME,
    ptt: true,
    seconds: audio.seconds,
  });
}

// ---------- comando ----------

function dropPending(key) {
  const item = pending.get(key);
  if (!item) return;
  clearTimeout(item.timer);
  cleanup(item.files || []);
  pending.delete(key);
}

function usage(prefix) {
  return (
    `🔊 *FIGURINHA COM SOM* (máx. ${MAX_SECONDS}s)\n\n` +
    `*Vídeo com som:* responda ao vídeo com ${prefix}stickersom (ou envie o vídeo com essa legenda). O bot pega o som do vídeo.\n\n` +
    `*Áudio + figurinha:* responda ao áudio com ${prefix}stickersom e depois responda a uma figurinha/imagem/GIF com ${prefix}stickersom. A ordem pode ser invertida.\n\n` +
    `*Extras:*\n` +
    `${prefix}stickersom padrao → responda a um áudio e usa a figurinha padrão\n` +
    `${prefix}stickersom normal → figurinha + nota de voz (sem o recurso experimental)\n` +
    `${prefix}stickersom cancelar → limpa o que ficou guardado`
  );
}

const COMMAND = {
  name: ['stickersom', 'figsom', 'audiosticker', 'figurinhasom'],
  description: 'Figurinha com som: vídeo com som, ou áudio + figurinha (máx. 30s).',
  run: async (ctx) => {
    const m = ctx.m || ctx.msg;
    const subaru = A.sock(ctx);
    const jid = m ? A.jid(m) : null;

    if (!m || !subaru || !jid) {
      console.error('[stickersom] não achei m / socket / chat. Ajuste a secção ADAPTADORES.');
      return;
    }

    const reply = (text) => A.reply(ctx, subaru, m, jid, text);
    const pfx = A.prefix(ctx);

    try {
      const key = `${jid}|${A.sender(m)}`;

      const rawArgs = A.args(ctx, m);
      const flags = rawArgs.toLowerCase().split(/\s+/).filter(Boolean);
      const forceNormal = flags.some((f) => ['normal', 'simples', 'nota'].includes(f));
      const useDefault = flags.includes('padrao') || flags.includes('padrão');

      if (flags.includes('cancelar')) {
        const had = pending.has(key);
        dropPending(key);
        return reply(had ? '🗑️ Cancelado.' : 'ℹ️ Não há nada guardado.');
      }

      const own = A.own(m);
      const quoted = A.quoted(m, own);
      const ownKind = kindOf(own);
      const quotedKind = kindOf(quoted);

      if (process.env.STICKERSOM_DEBUG) {
        console.log('[stickersom][debug]', {
          chaves_ctx: Object.keys(ctx),
          chaves_m: Object.keys(m).slice(0, 40),
          own: own ? Object.keys(own) : null,
          quoted: quoted ? Object.keys(quoted) : null,
          ownKind,
          quotedKind,
          flags,
        });
      }

      // Fonte principal e, se houver, um áudio respondido junto (imagem/vídeo com legenda).
      let main = null;
      let extra = null;
      if (ownKind === 'visual') {
        main = own;
        if (quotedKind === 'audio') extra = quoted;
      } else if (quotedKind) {
        main = quoted;
      }

      if (!main) return reply(usage(pfx));

      const allFiles = [];
      let keepFiles = false;

      try {
        const mainParts = await extractParts(main);
        allFiles.push(...mainParts.files);

        let extraParts = null;
        if (extra) {
          extraParts = await extractParts(extra);
          allFiles.push(...extraParts.files);
        }

        const waiting = pending.get(key);

        let sticker = mainParts.sticker;
        let audio = extraParts?.audio || mainParts.audio;

        if (!sticker && waiting?.kind === 'sticker') sticker = waiting.sticker;
        if (!audio && waiting?.kind === 'audio') audio = waiting.audio;
        if (!sticker && audio && useDefault) sticker = { file: getDefaultStickerFile() };

        // Falta uma das metades: guarda e pede a outra.
        if (!sticker || !audio) {
          dropPending(key);
          const timer = setTimeout(() => dropPending(key), PENDING_TTL_MS);
          if (timer.unref) timer.unref();

          pending.set(
            key,
            sticker
              ? { kind: 'sticker', sticker, files: [...allFiles], timer }
              : { kind: 'audio', audio, files: [...allFiles], timer },
          );
          keepFiles = true;

          const falta = sticker ? 'um áudio (ou um vídeo com som)' : 'uma figurinha, imagem ou GIF';
          return reply(
            `✅ ${sticker ? 'Figurinha guardada' : 'Áudio guardado'}. ` +
              `Agora responda a ${falta} com ${pfx}stickersom (expira em 5 min).`,
          );
        }

        // Temos as duas metades: envia.
        let mode = 'embutido';
        if (forceNormal) {
          await sendNormal(subaru, jid, sticker, audio);
          mode = 'normal';
        } else {
          try {
            await sendEmbedded(subaru, jid, sticker, audio);
          } catch (error) {
            console.error('[stickersom] modo embutido falhou, usando normal:', error?.message || error);
            await sendNormal(subaru, jid, sticker, audio);
            mode = 'normal (fallback)';
          }
        }
        console.log(`[stickersom] enviado em modo ${mode}`);

        dropPending(key);
      } finally {
        if (!keepFiles) cleanup(allFiles);
      }
    } catch (error) {
      console.error('Erro no comando stickersom:', error);
      try {
        await reply(`❌ ${error?.message || String(error)}`);
      } catch {}
    }
  },
};

module.exports = [{
  name: 'stickersom',
  aliases: ['figsom', 'audiosticker', 'figurinhasom'],
  category: 'stickers',
  description: COMMAND.description,
  usage: '!stickersom (responda um vídeo com som ou um áudio)',
  handler: (ctx) => COMMAND.run(ctx)
}];
