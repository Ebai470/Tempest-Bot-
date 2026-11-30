'use strict';
/**
 * TEMPEST BROWSER — servidor: sessões, proxy de páginas (reescreve links/CSS), pesquisa, favoritos/histórico.
 * O acesso é por link com token gerado pelo comando !navegador no WhatsApp.
 * Proteções: token por sessão, bloqueio de endereços internos (SSRF), limite de taxa/tamanho, lista de sites bloqueados.
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const UI = require('./browserUi');

const DATA_DIR = path.join(process.cwd(), 'data', 'browser');
const CFG_FILE = path.join(process.cwd(), 'data', 'navegador.json');
const SESS_TTL = 3 * 3600 * 1000;
const MAX_HTML = 6 * 1024 * 1024, MAX_STREAM = 60 * 1024 * 1024, MAX_BODY = 2 * 1024 * 1024;
const OK_PORTS = [80, 443, 8080, 8443, 8000, 8888, 3000, 5000];
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const allowPrivate = function () { return process.env.TB_ALLOW_PRIVATE === '1'; };

const sessions = new Map();  // ui -> sessão
const byPt = new Map();      // pt -> sessão
let server = null, listenPort = 0;
const enc = function (s) { return Buffer.from(String(s), 'utf8').toString('base64url'); };
const dec = function (s) { return Buffer.from(String(s), 'base64url').toString('utf8'); };
const rnd = function (n) { return crypto.randomBytes(n).toString('hex'); };

/* ---------- configuração (modo de acesso / sites bloqueados) ---------- */
function readCfg() { try { const j = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); return { mode: ['todos', 'admins', 'dono'].indexOf(j.mode) >= 0 ? j.mode : 'todos', blocked: Array.isArray(j.blocked) ? j.blocked : [] }; } catch (_) { return { mode: 'todos', blocked: [] }; } }
function writeCfg(c) { try { fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true }); fs.writeFileSync(CFG_FILE, JSON.stringify(c)); } catch (_) {} }
function blockedHost(h) { h = String(h || '').toLowerCase(); return readCfg().blocked.some(function (d) { return h === d || h.endsWith('.' + d); }); }

/* ---------- segurança: nada de endereços internos ---------- */
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    return p[0] === 0 || p[0] === 10 || p[0] === 127 || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
      || (p[0] === 192 && p[1] === 168) || (p[0] === 192 && p[1] === 0 && p[2] === 0) || (p[0] === 198 && (p[1] === 18 || p[1] === 19)) || p[0] >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l); if (m) return isPrivateIp(m[1]);
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
  }
  return true;
}
function hostAllowed(host) {
  host = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (allowPrivate()) return true;
  if (!host || host === 'localhost' || /\.(local|localhost|internal|lan|home)$/.test(host)) return false;
  if (net.isIP(host)) return !isPrivateIp(host);
  return true;
}
function safeLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { all: true, family: (options && options.family) || 0 }, function (err, addrs) {
    if (err) return cb(err);
    const ok = (addrs || []).filter(function (a) { return allowPrivate() || !isPrivateIp(a.address); });
    if (!ok.length) return cb(new Error('endereço bloqueado'));
    if (options && options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

/* ---------- cookies da sessão ---------- */
function jarGet(sess, u) {
  const now = Date.now(), out = [];
  sess.jar.forEach(function (c) {
    if (c.exp && c.exp < now) return;
    if (c.secure && u.protocol !== 'https:') return;
    const okDom = c.hostOnly ? u.hostname === c.domain : (u.hostname === c.domain || u.hostname.endsWith('.' + c.domain));
    if (okDom && u.pathname.indexOf(c.path) === 0) out.push(c.name + '=' + c.value);
  });
  return out.join('; ');
}
function jarSet(sess, u, list) {
  (list || []).forEach(function (sc) {
    const parts = String(sc).split(';'), nv = parts.shift(), i = nv.indexOf('=');
    if (i < 1) return;
    const name = nv.slice(0, i).trim(), value = nv.slice(i + 1).trim();
    let domain = u.hostname, hostOnly = true, p = '/', exp = null, secure = false;
    parts.forEach(function (a) {
      const k = a.split('=')[0].trim().toLowerCase(), v = a.indexOf('=') >= 0 ? a.slice(a.indexOf('=') + 1).trim() : '';
      if (k === 'domain' && v) { domain = v.replace(/^\./, '').toLowerCase(); hostOnly = false; }
      else if (k === 'path' && v) p = v;
      else if (k === 'max-age') exp = Date.now() + parseInt(v, 10) * 1000;
      else if (k === 'expires' && exp === null) { const t = Date.parse(v); if (!isNaN(t)) exp = t; }
      else if (k === 'secure') secure = true;
    });
    if (!hostOnly && !(u.hostname === domain || u.hostname.endsWith('.' + domain))) return;
    sess.jar = sess.jar.filter(function (c) { return !(c.name === name && c.domain === domain && c.path === p); });
    if (exp !== null && exp <= Date.now()) return;
    sess.jar.push({ name: name, value: value, domain: domain, hostOnly: hostOnly, path: p, exp: exp, secure: secure });
  });
  if (sess.jar.length > 300) sess.jar.splice(0, sess.jar.length - 300);
}

/* ---------- reescrita de URLs ---------- */
const SKIP = /^(?:javascript:|data:|blob:|mailto:|tel:|sms:|about:|#|tb:)/i;
function pxUrl(sess, base, u) {
  u = String(u == null ? '' : u).trim();
  if (!u || SKIP.test(u)) return u;
  let a; try { a = new URL(u, base); } catch (_) { return u; }
  if (a.protocol !== 'http:' && a.protocol !== 'https:') return u;
  const hash = a.hash; a.hash = '';
  return '/p/' + sess.pt + '/' + enc(a.href) + hash;
}
function rewriteCss(css, sess, base) {
  return String(css)
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi, function (m, a, b, c) {
      const u = a !== undefined ? a : (b !== undefined ? b : c);
      return 'url("' + pxUrl(sess, base, u).replace(/"/g, '%22') + '")';
    })
    .replace(/@import\s+(?:"([^"]*)"|'([^']*)')/gi, function (m, a, b) { return '@import "' + pxUrl(sess, base, a || b) + '"'; });
}
// navegações por JavaScript (location.href = '/x'): desviam para o shim, que resolve o endereço real e passa pelo proxy
function rewriteJs(code) {
  return String(code)
    .replace(/(?<![\w$.])(?:(?:window|document|self|top)\.)?location\.href\s*=(?!=)/g, '__tbLoc.href=')
    .replace(/(?<![\w$.])(?:window|document|self|top)\.location\s*=(?![=])/g, '__tbLoc.href=')
    .replace(/(?<![\w$.])(?:(?:window|document|self|top)\.)?location\.(assign|replace)\(/g, '__tbLoc.$1(');
}
const ATTR_RE = /(\s)([^\s"'<>\/=]+)(?:(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const URL_ATTRS = { href: 1, src: 1, action: 1, formaction: 1, poster: 1, 'data-src': 1, 'data-original': 1, 'data-lazy-src': 1, 'data-href': 1 };
function rewriteTag(tag, name, sess, base, pageUrl) {
  const nameEnd = 1 + name.length;
  const head = tag.slice(0, nameEnd);
  let rest = tag.slice(nameEnd);
  let hasAction = false;
  rest = rest.replace(ATTR_RE, function (m, sp, an, eq, qv, dq, sq, uq) {
    const a = an.toLowerCase();
    if (eq === undefined) return m;
    const val = dq !== undefined ? dq : (sq !== undefined ? sq : uq);
    const q = dq !== undefined ? '"' : (sq !== undefined ? "'" : '"');
    const put = function (nv) { return sp + an + eq + q + String(nv).replace(/"/g, '&quot;') + q; };
    const dval = String(val).replace(/&amp;/g, '&');
    if (a === 'integrity' || a === 'nonce' || a === 'crossorigin') return '';
    if (a === 'target' && (name === 'a' || name === 'form' || name === 'area')) return '';
    if (URL_ATTRS[a]) { if (a === 'action') hasAction = true; return put(pxUrl(sess, base, dval)); }
    if (a === 'srcset' || a === 'imagesrcset' || a === 'data-srcset') {
      return put(dval.split(',').map(function (c) { const t = c.trim().split(/\s+/); t[0] = pxUrl(sess, base, t[0]); return t.join(' '); }).join(', '));
    }
    if (a === 'style') return put(rewriteCss(dval, sess, base));
    if (a.indexOf('on') === 0 && a.length > 2) return put(rewriteJs(dval));
    if (a === 'content' && name === 'meta') {
      const mm = /^(\s*\d+\s*;\s*url\s*=\s*)(.+)$/i.exec(dval);
      if (mm) return put(mm[1] + pxUrl(sess, base, mm[2].replace(/^['"]|['"]$/g, '')));
    }
    return m;
  });
  if (name === 'form' && !hasAction) rest = rest.replace(/\s*\/?>$/, '') + ' action="' + pxUrl(sess, pageUrl, pageUrl) + '">';
  return head + rest;
}
function transformHtml(html, sess, base, pageUrl) {
  const lower = html.toLowerCase();
  let out = '', i = 0; const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); const end = e < 0 ? n : e + 3; out += html.slice(lt, end); i = end; continue; }
    const c = html[lt + 1];
    if (!c || !/[a-zA-Z]/.test(c)) { const e = html.indexOf('>', lt); const end = e < 0 ? n : e + 1; out += html.slice(lt, end); i = end; continue; }
    let j = lt + 1, q = null;
    while (j < n) { const ch = html[j]; if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; j++; }
    const tagStr = html.slice(lt, j + 1);
    const mm = /^<([a-zA-Z][\w:-]*)/.exec(tagStr); const name = mm[1].toLowerCase();
    out += rewriteTag(tagStr, name, sess, base, pageUrl);
    i = j + 1;
    if (name === 'script' || name === 'style' || name === 'textarea' || name === 'title') {
      let e = lower.indexOf('</' + name, i); if (e < 0) e = n;
      const body = html.slice(i, e);
      const jsTag = name === 'script' && !/\bsrc\s*=/i.test(tagStr) && !/\btype\s*=\s*["']?(?!text\/javascript|module|application\/javascript)/i.test(tagStr);
      out += name === 'style' ? rewriteCss(body, sess, base) : (jsTag ? rewriteJs(body) : body);
      i = e;
    }
  }
  return out;
}
function shim(sess, origin, pageUrl, baseUrl) {
  const cfg = JSON.stringify({ p: origin + '/p/' + sess.pt + '/', o: origin, u: pageUrl, b: baseUrl }).replace(/</g, '\\u003c');
  return '<meta name="referrer" content="unsafe-url"><script>(function(){var T=' + cfg + ';'
    + 'function enc(s){return btoa(unescape(encodeURIComponent(s))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"")}'
    + 'function px(u){try{u=String(u);if(!u||/^(javascript:|data:|blob:|mailto:|tel:|about:|#)/i.test(u))return u;if(u.indexOf(T.p)===0)return u;var a=new URL(u,T.b);if(a.protocol!=="http:"&&a.protocol!=="https:")return u;var h=a.hash;a.hash="";return T.p+enc(a.href)+h}catch(e){return u}}'
    + 'try{var f0=window.fetch;if(f0)window.fetch=function(i,o){try{if(typeof i==="string"||i instanceof URL)i=px(i);else if(i&&i.url){i=new Request(px(i.url),i)}}catch(e){}return f0.call(this,i,o)}}catch(e){}'
    + 'try{var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=px(u);return xo.apply(this,arguments)}}catch(e){}'
    + 'try{["HTMLImageElement:src","HTMLScriptElement:src","HTMLIFrameElement:src","HTMLSourceElement:src","HTMLVideoElement:src","HTMLAudioElement:src","HTMLLinkElement:href","HTMLAnchorElement:href","HTMLFormElement:action","HTMLEmbedElement:src","HTMLTrackElement:src"].forEach(function(x){var k=x.split(":"),P=window[k[0]]&&window[k[0]].prototype;if(!P)return;var d=Object.getOwnPropertyDescriptor(P,k[1]);if(!d||!d.set)return;Object.defineProperty(P,k[1],{get:d.get,set:function(v){d.set.call(this,px(v))},configurable:true})})}catch(e){}'
    + 'try{var sa=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){var l=String(n).toLowerCase();if(l==="src"||l==="href"||l==="action"||l==="poster")v=px(v);return sa.call(this,n,v)}}catch(e){}'
    + 'try{window.open=function(u){try{parent.postMessage({tb:"open",url:new URL(String(u),T.b).href},"*")}catch(e){}return null}}catch(e){}'
    + 'try{if(window.navigation&&navigation.addEventListener){navigation.addEventListener("navigate",function(e){try{var d=new URL(e.destination.url);if(d.origin===T.o&&d.pathname.indexOf("/p/")!==0&&e.cancelable){e.preventDefault();location.href=px(new URL(d.pathname+d.search+d.hash,T.b).href)}}catch(x){}})}}catch(e){}'
    + 'window.__tbLoc={set href(v){location.href=px(v)},get href(){return T.u},assign:function(v){location.assign(px(v))},replace:function(v){location.replace(px(v))}};'
    + 'function rep(){try{parent.postMessage({tb:"nav",url:T.u,title:document.title||""},"*")}catch(e){}}'
    + 'document.addEventListener("DOMContentLoaded",rep);window.addEventListener("load",rep);window.addEventListener("pageshow",rep);'
    + '})();</script>';
}
function rewriteHtml(html, sess, pageUrl, origin) {
  let base = pageUrl;
  const bm = /<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html);
  if (bm) { try { base = new URL((bm[1] || bm[2] || bm[3] || '').replace(/&amp;/g, '&'), pageUrl).href; } catch (_) {} }
  html = html.replace(/<base\b[^>]*>/gi, '').replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy[^>]*>/gi, '');
  html = transformHtml(html, sess, base, pageUrl);
  const inj = shim(sess, origin, pageUrl, base);
  const hm = /<head\b[^>]*>/i.exec(html);
  return hm ? html.slice(0, hm.index + hm[0].length) + inj + html.slice(hm.index + hm[0].length) : inj + html;
}

/* ---------- páginas do próprio navegador (início, pesquisa, erro) ---------- */
const esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
const PCSS = '*{box-sizing:border-box}body{margin:0;background:#0f1219;color:#eef1fa;font-family:-apple-system,Roboto,Arial,sans-serif;padding:16px}h1{font-size:22px;margin:18px 0 6px;text-align:center}.sub{color:#9aa6c0;text-align:center;font-size:13px;margin-bottom:18px}'
  + 'form.sb{display:flex;gap:8px;max-width:560px;margin:0 auto 18px}form.sb input{flex:1;min-width:0;border:1px solid #2a3142;background:#171c27;color:#fff;border-radius:22px;padding:13px 16px;font-size:16px;outline:none}form.sb button{border:0;background:#6c5ce7;color:#fff;border-radius:22px;padding:0 18px;font-size:18px}'
  + '.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:10px;max-width:560px;margin:0 auto}.g a{display:block;background:#171c27;border:1px solid #2a3142;border-radius:14px;padding:12px 6px;text-align:center;color:#eef1fa;text-decoration:none;font-size:12px;overflow:hidden}.g a b{display:block;font-size:22px;margin-bottom:4px}'
  + '.r{max-width:640px;margin:0 auto 16px}.r a.t{color:#8ab4ff;font-size:17px;text-decoration:none;display:block;margin:2px 0}.r small{color:#7ee0a0;font-size:12px;display:block;word-break:break-all}.r p{margin:4px 0 0;color:#c4cce0;font-size:14px;line-height:1.4}.msg{max-width:560px;margin:30px auto;text-align:center;color:#c4cce0}';
function navPost(url, title) { return '<script>try{parent.postMessage({tb:"nav",url:' + JSON.stringify(url).replace(/</g, '\\u003c') + ',title:' + JSON.stringify(title).replace(/</g, '\\u003c') + '},"*")}catch(e){}</script>'; }
function pageShell(title, body, navUrl) { return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + '</title><style>' + PCSS + '</style></head><body>' + body + navPost(navUrl, title) + '</body></html>'; }
function homePage(sess) {
  const bm = (sess.state.bm || []).slice(0, 12);
  const tiles = bm.map(function (b) { let h = ''; try { h = new URL(b.url).hostname.replace(/^www\./, ''); } catch (_) {} return '<a href="' + esc(pxUrl(sess, 'http://x/', b.url)) + '"><b>' + esc((h[0] || '★').toUpperCase()) + '</b>' + esc((b.title || h).slice(0, 26)) + '</a>'; }).join('');
  return pageShell('Tempest Browser',
    '<h1>🌐 Tempest Browser</h1><div class="sub">Pesquise na internet ou digite um endereço</div>'
    + '<form class="sb" action="/s/' + sess.pt + '" method="get"><input name="q" placeholder="Pesquisar ou digitar endereço" autocomplete="off" autocapitalize="off"><button>🔎</button></form>'
    + (tiles ? '<div class="sub">⭐ Seus favoritos</div><div class="g">' + tiles + '</div>' : '<div class="sub">Salve páginas na ⭐ para aparecerem aqui.</div>'), 'tb:home');
}
function searchPage(sess, q, res, err) {
  const list = (res && res.results || []).map(function (r) {
    let host = ''; try { host = new URL(r.url).hostname; } catch (_) {}
    return '<div class="r"><small>' + esc(host) + '</small><a class="t" href="' + esc(pxUrl(sess, 'http://x/', r.url)) + '">' + esc(r.title) + '</a><p>' + esc(r.snippet || '') + '</p></div>';
  }).join('');
  const bodyMsg = list || '<div class="msg">' + (err ? '😕 ' + esc(err) : 'Nenhum resultado para <b>' + esc(q) + '</b>.') + '</div>';
  return pageShell('🔎 ' + q,
    '<form class="sb" action="/s/' + sess.pt + '" method="get"><input name="q" value="' + esc(q) + '" autocomplete="off" autocapitalize="off"><button>🔎</button></form>' + bodyMsg
    + (res && res.engine ? '<div class="sub">Resultados via ' + esc(res.engine) + '</div>' : ''), 'tb:search:' + q);
}
function errorPage(sess, url, msg) {
  return pageShell('Não foi possível abrir',
    '<div class="msg"><div style="font-size:42px">😕</div><h1>Não foi possível abrir a página</h1><p>' + esc(msg) + '</p><p style="word-break:break-all;color:#9aa6c0;font-size:12px">' + esc(url || '') + '</p>'
    + (url ? '<p><a style="color:#8ab4ff" href="' + esc(pxUrl(sess, 'http://x/', url)) + '">Tentar de novo</a></p>' : '') + '</div>', url || 'tb:home');
}

/* ---------- pesquisa (DuckDuckGo HTML → Bing) ---------- */
const decodeHtml = function (s) { return String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, function (m, d) { return String.fromCharCode(+d); }); };
const strip = function (s) { return decodeHtml(String(s).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(); };
function parseDdg(html) {
  const out = [], re = /<a\b[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>/g; let m; const anchors = [];
  while ((m = re.exec(html))) anchors.push({ idx: m.index, tag: m[0] });
  anchors.forEach(function (a, i) {
    const hm = /href="([^"]*)"/.exec(a.tag); if (!hm) return;
    let url = decodeHtml(hm[1]); if (url.indexOf('//') === 0) url = 'https:' + url;
    try { const u = new URL(url); if (/duckduckgo\.com$/.test(u.hostname) && u.pathname === '/l/') url = u.searchParams.get('uddg') || url; else if (/duckduckgo\.com$/.test(u.hostname) && u.pathname.indexOf('/y.js') === 0) return; } catch (_) { return; }
    if (!/^https?:\/\//i.test(url)) return;
    const tEnd = html.indexOf('</a>', a.idx);
    const title = strip(html.slice(a.idx + a.tag.length, tEnd < 0 ? a.idx + 300 : tEnd));
    const seg = html.slice(tEnd < 0 ? a.idx : tEnd, i + 1 < anchors.length ? anchors[i + 1].idx : html.length);
    const sn = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/.exec(seg);
    if (title) out.push({ title: title, url: url, snippet: sn ? strip(sn[1]) : '' });
  });
  return out;
}
function bingUrl(href) {
  try {
    const u = new URL(decodeHtml(href));
    if (/bing\.com$/.test(u.hostname) && u.pathname.indexOf('/ck/') === 0) { const p = u.searchParams.get('u'); if (p && p.indexOf('a1') === 0) return Buffer.from(p.slice(2), 'base64url').toString('utf8'); }
    return u.href;
  } catch (_) { return null; }
}
function parseBing(html) {
  const out = [];
  html.split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"/).slice(1).forEach(function (b) {
    const a = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b); if (!a) return;
    const url = bingUrl(a[1]); if (!url || !/^https?:\/\//i.test(url)) return;
    const sn = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b);
    out.push({ title: strip(a[2]), url: url, snippet: sn ? strip(sn[1]) : '' });
  });
  return out;
}
const SEARCH_CACHE = new Map();
async function fetchText(urlStr) {
  const sess = { jar: [], pt: 'x' };
  const u = new URL(urlStr);
  if (!hostAllowed(u.hostname)) throw new Error('endereço bloqueado');
  const ur = await upstream(sess, u, { accept: 'text/html,*/*' });
  if (ur.statusCode >= 400) { ur.resume(); throw new Error('HTTP ' + ur.statusCode); }
  const d = decoder(ur); const buf = await readAll(d ? ur.pipe(d) : ur, 3 * 1024 * 1024);
  return buf.toString('utf8');
}
async function doSearch(q) {
  const key = q.toLowerCase(); const c = SEARCH_CACHE.get(key);
  if (c && Date.now() - c.t < 5 * 60 * 1000) return c.v;
  const engines = [
    ['DuckDuckGo', (process.env.TB_DDG_URL || 'https://html.duckduckgo.com/html/') + '?q=' + encodeURIComponent(q) + '&kl=br-pt', parseDdg],
    ['Bing', (process.env.TB_BING_URL || 'https://www.bing.com/search') + '?q=' + encodeURIComponent(q) + '&setlang=pt-BR&cc=BR', parseBing]
  ];
  let lastErr = '';
  for (let i = 0; i < engines.length; i++) {
    try {
      const html = await fetchText(engines[i][1]);
      const results = engines[i][2](html).slice(0, 30);
      if (results.length) { const v = { engine: engines[i][0], results: results }; SEARCH_CACHE.set(key, { t: Date.now(), v: v }); if (SEARCH_CACHE.size > 200) SEARCH_CACHE.clear(); return v; }
      lastErr = 'sem resultados em ' + engines[i][0];
    } catch (e) { lastErr = e && e.message; }
  }
  throw new Error('A pesquisa não respondeu agora (' + lastErr + '). Tente de novo em instantes.');
}

/* ---------- proxy ---------- */
function upstream(sess, u, opt) {
  return new Promise(function (resolve, reject) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('protocolo não suportado'));
    if (!hostAllowed(u.hostname)) return reject(new Error('endereço bloqueado'));
    if (blockedHost(u.hostname)) return reject(new Error('site bloqueado pelo dono do bot'));
    const port = u.port ? parseInt(u.port, 10) : (u.protocol === 'https:' ? 443 : 80);
    if (!allowPrivate() && OK_PORTS.indexOf(port) < 0) return reject(new Error('porta não permitida'));
    const h = { 'user-agent': MOBILE_UA, accept: opt.accept || '*/*', 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8', 'accept-encoding': opt.range ? 'identity' : 'gzip, deflate, br' };
    const ck = jarGet(sess, u); if (ck) h.cookie = ck;
    if (opt.referer) h.referer = opt.referer;
    if (opt.range) h.range = opt.range;
    if (opt.body && opt.body.length) { h['content-type'] = opt.ctype || 'application/x-www-form-urlencoded'; h['content-length'] = opt.body.length; }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({ protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ''), port: port, path: u.pathname + u.search, method: opt.method || 'GET', headers: h, lookup: safeLookup, timeout: 25000 }, resolve);
    req.on('error', reject);
    req.on('timeout', function () { req.destroy(new Error('tempo esgotado')); });
    if (opt.body && opt.body.length) req.write(opt.body);
    req.end();
  });
}
function decoder(res) {
  const e = String(res.headers['content-encoding'] || '').toLowerCase();
  if (e === 'gzip' || e === 'x-gzip') return zlib.createGunzip();
  if (e === 'deflate') return zlib.createInflate();
  if (e === 'br') return zlib.createBrotliDecompress();
  return null;
}
function readAll(stream, max) {
  return new Promise(function (resolve, reject) {
    const ch = []; let n = 0;
    stream.on('data', function (c) { n += c.length; if (n > max) { stream.destroy(); return reject(new Error('página grande demais')); } ch.push(c); });
    stream.on('end', function () { resolve(Buffer.concat(ch)); });
    stream.on('error', reject);
  });
}
function decodeText(buf, ctype) {
  let cs = (/charset\s*=\s*["']?([\w-]+)/i.exec(ctype || '') || [])[1];
  if (!cs) { const head = buf.slice(0, 2048).toString('latin1'); cs = (/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head) || [])[1]; }
  try { return new TextDecoder((cs || 'utf-8').toLowerCase()).decode(buf); } catch (_) { return buf.toString('utf8'); }
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS,HEAD', 'referrer-policy': 'unsafe-url' };
function originOf(req) { const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim(); return proto + '://' + (req.headers['x-forwarded-host'] || req.headers.host); }
function readBody(req, max) {
  return new Promise(function (resolve, reject) {
    if (req.method === 'GET' || req.method === 'HEAD') return resolve(null);
    const ch = []; let n = 0;
    req.on('data', function (c) { n += c.length; if (n > max) { req.destroy(); return reject(new Error('corpo grande demais')); } ch.push(c); });
    req.on('end', function () { resolve(Buffer.concat(ch)); });
    req.on('error', reject);
  });
}
function sendHtml(res, code, html, extra) { res.writeHead(code, Object.assign({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, CORS, extra || {})); res.end(html); }

async function proxy(req, res, sess, target, query) {
  const origin = originOf(req);
  let u;
  try { u = new URL(target); } catch (_) { return sendHtml(res, 400, errorPage(sess, target, 'Endereço inválido.')); }
  if (query && req.method === 'GET') u.search = '?' + query;     // formulário GET: os campos viram a consulta
  if (sess.active >= 16) { res.writeHead(429, CORS); return res.end('muitas requisições'); }
  sess.active++;
  try {
    const body = await readBody(req, MAX_BODY);
    const ref = req.headers.referer ? (function () { try { const m = /\/p\/[a-f0-9]+\/([A-Za-z0-9_-]+)/.exec(req.headers.referer); return m ? dec(m[1]) : undefined; } catch (_) { return undefined; } })() : undefined;
    const ur = await upstream(sess, u, { method: req.method, body: body, ctype: req.headers['content-type'], referer: ref || u.origin + '/', range: req.headers.range, accept: req.headers.accept });
    jarSet(sess, u, [].concat(ur.headers['set-cookie'] || []));
    const st = ur.statusCode, h = ur.headers;
    if ([301, 302, 303, 307, 308].indexOf(st) >= 0 && h.location) {
      ur.resume();
      let next; try { next = new URL(h.location, u).href; } catch (_) { return sendHtml(res, 502, errorPage(sess, u.href, 'Redirecionamento inválido.')); }
      res.writeHead(st, Object.assign({ location: pxUrl(sess, u.href, next), 'cache-control': 'no-store' }, CORS)); return res.end();
    }
    const ct = String(h['content-type'] || '');
    const d = decoder(ur);
    if (/text\/html|application\/xhtml/i.test(ct)) {
      const buf = await readAll(d ? ur.pipe(d) : ur, MAX_HTML);
      return sendHtml(res, st, rewriteHtml(decodeText(buf, ct), sess, u.href, origin));
    }
    if (/text\/css/i.test(ct)) {
      const buf = await readAll(d ? ur.pipe(d) : ur, MAX_HTML);
      res.writeHead(st, Object.assign({ 'content-type': 'text/css; charset=utf-8', 'cache-control': 'private, max-age=600' }, CORS));
      return res.end(rewriteCss(decodeText(buf, ct), sess, u.href));
    }
    if (/javascript|ecmascript/i.test(ct)) {
      const buf = await readAll(d ? ur.pipe(d) : ur, 4 * 1024 * 1024);
      res.writeHead(st, Object.assign({ 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'private, max-age=600' }, CORS));
      return res.end(rewriteJs(decodeText(buf, ct)));
    }
    const rh = Object.assign({ 'cache-control': 'private, max-age=600' }, CORS);
    ['content-type', 'content-range', 'accept-ranges', 'last-modified', 'content-disposition'].forEach(function (k) { if (h[k]) rh[k] = h[k]; });
    if (!d && h['content-length']) rh['content-length'] = h['content-length'];
    res.writeHead(st, rh);
    let sent = 0;
    const src = d ? ur.pipe(d) : ur;
    src.on('data', function (c) { sent += c.length; if (sent > MAX_STREAM) { src.destroy(); res.destroy(); } });
    src.on('error', function () { try { res.destroy(); } catch (_) {} });
    src.pipe(res);
  } catch (e) {
    if (!res.headersSent) sendHtml(res, 502, errorPage(sess, u.href, String((e && e.message) || e)));
    else try { res.destroy(); } catch (_) {}
  } finally { sess.active--; }
}

/* ---------- sessões / estado ---------- */
const hashJid = function (jid) { return crypto.createHash('sha1').update(String(jid)).digest('hex').slice(0, 16); };
function loadState(jid) { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, hashJid(jid) + '.json'), 'utf8')) || {}; } catch (_) { return {}; } }
function saveState(sess) { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, hashJid(sess.jid) + '.json'), JSON.stringify(sess.state)); } catch (_) {} }
function sanitizeState(b) {
  const s = (v, n) => String(v == null ? '' : v).slice(0, n);
  const url = (v) => { v = s(v, 2000); return /^(https?:\/\/|tb:)/i.test(v) ? v : ''; };
  const o = { tabs: [], bm: [], hist: [], home: url(b.home) || 'tb:home', active: Math.max(0, Math.min(11, parseInt(b.active, 10) || 0)) };
  (Array.isArray(b.tabs) ? b.tabs : []).slice(0, 12).forEach(function (t) {
    const hist = (Array.isArray(t.hist) ? t.hist : []).slice(-30).map(url).filter(Boolean);
    if (hist.length) o.tabs.push({ id: parseInt(t.id, 10) || Date.now(), title: s(t.title, 80), hist: hist, idx: Math.max(0, Math.min(hist.length - 1, parseInt(t.idx, 10) || 0)) });
  });
  (Array.isArray(b.bm) ? b.bm : []).slice(0, 300).forEach(function (x) { const u = url(x && x.url); if (u) o.bm.push({ title: s(x.title, 120), url: u }); });
  (Array.isArray(b.hist) ? b.hist : []).slice(0, 400).forEach(function (x) { const u = url(x && x.url); if (u) o.hist.push({ title: s(x.title, 120), url: u, t: parseInt(x.t, 10) || 0 }); });
  if (o.active >= o.tabs.length) o.active = 0;
  return o;
}
function createSession(jid, start) {
  const sess = { ui: rnd(16), pt: rnd(12), jid: String(jid), created: Date.now(), last: Date.now(), jar: [], active: 0, rl: { t: 0, n: 0 }, start: String(start || '').slice(0, 500), state: sanitizeState(loadState(jid)) };
  sessions.set(sess.ui, sess); byPt.set(sess.pt, sess);
  return sess;
}
function closeSessions(jid) { let n = 0; sessions.forEach(function (s, k) { if (s.jid === String(jid)) { sessions.delete(k); byPt.delete(s.pt); n++; } }); return n; }
function touch(sess) {
  const now = Date.now(); sess.last = now;
  if (now - sess.rl.t > 60000) { sess.rl.t = now; sess.rl.n = 0; }
  return ++sess.rl.n <= 1500;
}
setInterval(function () { const now = Date.now(); sessions.forEach(function (s, k) { if (now - s.last > SESS_TTL) { sessions.delete(k); byPt.delete(s.pt); } }); }, 5 * 60 * 1000).unref();

/* ---------- servidor HTTP ---------- */
async function handle(req, res) {
  let url; try { url = new URL(req.url, 'http://local'); } catch (_) { res.writeHead(400); return res.end(); }
  const pn = url.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  let m;
  if ((m = /^\/p\/([a-f0-9]+)\/([A-Za-z0-9_-]+)/.exec(pn))) {
    const sess = byPt.get(m[1]); if (!sess) { res.writeHead(403, CORS); return res.end('sessão inválida ou expirada'); }
    if (!touch(sess)) { res.writeHead(429, CORS); return res.end('muitas requisições'); }
    return proxy(req, res, sess, dec(m[2]), url.search ? url.search.slice(1) : '');
  }
  if ((m = /^\/s\/([a-f0-9]+)\/?$/.exec(pn))) {
    const sess = byPt.get(m[1]); if (!sess) { res.writeHead(403); return res.end('sessão inválida'); }
    touch(sess);
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return sendHtml(res, 200, homePage(sess));
    if (/^https?:\/\//i.test(q)) { res.writeHead(302, { location: pxUrl(sess, 'http://x/', q) }); return res.end(); }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([\/?#]\S*)?$/i.test(q)) { res.writeHead(302, { location: pxUrl(sess, 'http://x/', 'https://' + q) }); return res.end(); }
    try { return sendHtml(res, 200, searchPage(sess, q, await doSearch(q))); } catch (e) { return sendHtml(res, 200, searchPage(sess, q, null, e.message)); }
  }
  if ((m = /^\/h\/([a-f0-9]+)\/?$/.exec(pn))) { const sess = byPt.get(m[1]); if (!sess) { res.writeHead(403); return res.end(); } touch(sess); return sendHtml(res, 200, homePage(sess)); }
  if ((m = /^\/b\/([a-f0-9]+)\/?$/.exec(pn))) {
    const sess = sessions.get(m[1]); if (!sess) return sendHtml(res, 403, pageShell('Sessão expirada', '<div class="msg"><div style="font-size:42px">⌛</div><h1>Sessão expirada</h1><p>Mande <b>navegador</b> no WhatsApp para abrir um novo link.</p></div>', 'tb:home'));
    touch(sess);
    const start = sess.start; sess.start = '';
    return sendHtml(res, 200, UI.page({ ui: sess.ui, pt: sess.pt, start: start, state: sess.state }), { 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src * data:; frame-src 'self'; connect-src 'self'" });
  }
  if ((m = /^\/api\/([a-f0-9]+)\/(state|bye)$/.exec(pn))) {
    const sess = sessions.get(m[1]); if (!sess) { res.writeHead(403); return res.end(); }
    touch(sess);
    if (m[2] === 'bye') { closeSessions(sess.jid); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
    if (req.method === 'POST') {
      try { const b = JSON.parse((await readBody(req, 300 * 1024)).toString('utf8') || '{}'); sess.state = sanitizeState(b); saveState(sess); } catch (_) {}
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}');
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify(sess.state));
  }
  // links "soltos" (quando o navegador manda o Referer): descobre a página de origem e redireciona
  const rf = req.headers.referer && /\/p\/([a-f0-9]+)\/([A-Za-z0-9_-]+)/.exec(req.headers.referer);
  if (rf) {
    const sess = byPt.get(rf[1]);
    if (sess) { try { const next = new URL(url.pathname + url.search, dec(rf[2])).href; res.writeHead(req.method === 'GET' ? 302 : 307, Object.assign({ location: pxUrl(sess, 'http://x/', next) }, CORS)); return res.end(); } catch (_) {} }
  }
  if (pn === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Tempest Browser');
}
function start(port) {
  return new Promise(function (resolve, reject) {
    if (server && server.listening) return resolve(listenPort);
    server = http.createServer(function (req, res) { handle(req, res).catch(function (e) { try { if (!res.headersSent) { res.writeHead(500); } res.end('erro interno'); } catch (_) {} console.error('[browser]', e && e.message); }); });
    server.on('error', reject);
    server.listen(port || parseInt(process.env.BROWSER_PORT, 10) || 8787, '127.0.0.1', function () { listenPort = server.address().port; resolve(listenPort); });
  });
}
function stop() { return new Promise(function (r) { if (!server) return r(); server.close(function () { r(); }); server = null; }); }
function stats() { return { sessions: sessions.size, port: listenPort, running: !!(server && server.listening) }; }

module.exports = { start: start, stop: stop, stats: stats, createSession: createSession, closeSessions: closeSessions, readCfg: readCfg, writeCfg: writeCfg, _t: { parseDdg: parseDdg, parseBing: parseBing, rewriteHtml: rewriteHtml, rewriteCss: rewriteCss, rewriteJs: rewriteJs, isPrivateIp: isPrivateIp, hostAllowed: hostAllowed, pxUrl: pxUrl, sessions: sessions } };
