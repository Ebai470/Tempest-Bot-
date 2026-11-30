'use strict';
/** TEMPEST BROWSER — túnel público (cloudflared ou localhost.run) para o link abrir fora do celular/da rede. */
const { spawn } = require('child_process');

let publicUrl = process.env.BROWSER_PUBLIC_URL ? String(process.env.BROWSER_PUBLIC_URL).replace(/\/+$/, '') : '';
let proc = null, starting = null, how = publicUrl ? 'manual (BROWSER_PUBLIC_URL)' : '';

function viaProc(cmd, args, re, ms) {
  return new Promise(function (resolve, reject) {
    let done = false, buf = '';
    let p;
    try { p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const fail = function (err) { if (done) return; done = true; try { p.kill(); } catch (_) {} reject(err); };
    const t = setTimeout(function () { fail(new Error('tempo esgotado ao abrir o túnel (' + cmd + ')')); }, ms || 45000);
    const onData = function (d) {
      buf += d.toString();
      const m = re.exec(buf);
      if (m && !done) { done = true; clearTimeout(t); proc = p; resolve({ url: m[0], proc: p }); }
      if (buf.length > 20000) buf = buf.slice(-5000);
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    p.on('error', function (e) { clearTimeout(t); fail(e); });
    p.on('exit', function () { clearTimeout(t); if (proc === p) { proc = null; publicUrl = process.env.BROWSER_PUBLIC_URL ? publicUrl : ''; how = process.env.BROWSER_PUBLIC_URL ? how : ''; } fail(new Error('o túnel (' + cmd + ') encerrou')); });
  });
}
async function open(port) {
  const errs = [];
  try {
    const r = await viaProc('cloudflared', ['tunnel', '--url', 'http://127.0.0.1:' + port, '--no-autoupdate'], /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i, 45000);
    how = 'cloudflared'; return r.url;
  } catch (e) { errs.push('cloudflared: ' + (e.code === 'ENOENT' ? 'não instalado' : e.message)); }
  try {
    const r = await viaProc('ssh', ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes', '-R', '80:127.0.0.1:' + port, 'nokey@localhost.run'], /https:\/\/[a-z0-9-]+\.(?:lhr\.life|localhost\.run)/i, 45000);
    how = 'localhost.run'; return r.url;
  } catch (e) { errs.push('ssh/localhost.run: ' + (e.code === 'ENOENT' ? 'não instalado' : e.message)); }
  const err = new Error('Não consegui abrir um endereço público.\n' + errs.join('\n') + '\n\nInstale no Termux:  pkg install cloudflared');
  err.code = 'NOTUNNEL'; throw err;
}
async function ensure(port) {
  if (publicUrl) return publicUrl;
  if (!starting) starting = open(port).then(function (u) { publicUrl = u.replace(/\/+$/, ''); return publicUrl; }).finally(function () { starting = null; });
  return starting;
}
function setPublicUrl(u) { publicUrl = String(u || '').replace(/\/+$/, ''); how = 'manual'; }
function info() { return { url: publicUrl, how: how, running: !!proc || !!process.env.BROWSER_PUBLIC_URL }; }
function stop() { try { if (proc) proc.kill(); } catch (_) {} proc = null; if (!process.env.BROWSER_PUBLIC_URL) { publicUrl = ''; how = ''; } }
module.exports = { ensure: ensure, setPublicUrl: setPublicUrl, info: info, stop: stop };
