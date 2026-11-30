'use strict';
/**
 * !navegador — Tempest Browser: um navegador de verdade (barra de endereço, pesquisa, voltar/avançar, atualizar,
 * página inicial, favoritos, histórico e abas) aberto por um link seguro, só seu.
 *
 * Uso: !navegador                 abre o navegador
 *      !navegador <endereço ou pesquisa>   já abre nessa página
 *      !navegador sair            encerra seus links ativos
 * Dono: !navegador status | modo todos|admins|dono | bloquear <site> | liberar <site>
 */
const server = require('../../services/browserServer');
const tunnel = require('../../services/browserTunnel');
const nf = require('../../interactive/nativeFlow');
const config = require('../../config');

const lastUse = new Map();
const COOLDOWN = 20 * 1000;

async function isAdminCtx(ctx) { try { return ctx.isOwner() || (ctx.isGroup && (await ctx.isGroupAdmin())); } catch (_) { return false; } }

async function sendLink(ctx, to, link, start) {
  const body = '🌐 *TEMPEST BROWSER*\n\nSeu navegador está pronto!\n⏳ Link válido por *3 horas*, só para você.\n🔒 Não compartilhe este link.\n\n'
    + (start ? '▶ Abrindo: ' + start + '\n\n' : '') + 'Pesquise ou digite qualquer endereço na barra.';
  try {
    await nf.sendNative(ctx.sock, to, { title: '🌐 TEMPEST BROWSER', body: body, footer: '© ' + (config.botName || 'TEMPEST BOT'), buttons: [nf.btn.url('🌐 Abrir Navegador', link)] });
    return true;
  } catch (e) {
    try { await ctx.sock.sendMessage(to, { text: body + '\n' + link }); return true; } catch (_) { return false; }
  }
}

module.exports = {
  name: 'navegador', aliases: ['browser', 'tempestbrowser', 'navegar'], category: 'utilidades',
  description: 'Abre um navegador completo (pesquisa, abas, favoritos, histórico)', usage: '!navegador [endereço ou pesquisa]',
  handler: async function (ctx) {
    const p = ctx.prefix || '!';
    const args = (ctx.args || []).slice();
    const sub = String(args[0] || '').toLowerCase();
    const owner = (function () { try { return !!ctx.isOwner(); } catch (_) { return false; } })();

    if (sub === 'sair' || sub === 'fechar') { const n = server.closeSessions(ctx.sender); return ctx.reply(n ? '🔒 Encerrei ' + n + ' sessão(ões) do seu navegador.' : 'Você não tem navegador aberto.'); }
    if (['status', 'modo', 'bloquear', 'liberar'].indexOf(sub) >= 0) {
      if (!owner) return ctx.reply('❌ Só o dono pode usar isto.');
      const cfg = server.readCfg();
      if (sub === 'status') { const s = server.stats(), t = tunnel.info(); return ctx.reply('🌐 *TEMPEST BROWSER*\n\nServidor: ' + (s.running ? '🟢 porta ' + s.port : '⚪ parado') + '\nEndereço público: ' + (t.url || 'ainda não aberto') + (t.how ? ' (' + t.how + ')' : '') + '\nSessões ativas: ' + s.sessions + '\nQuem pode usar: *' + cfg.mode + '*\nSites bloqueados: ' + (cfg.blocked.length ? cfg.blocked.join(', ') : 'nenhum')); }
      if (sub === 'modo') {
        const m = String(args[1] || '').toLowerCase();
        if (['todos', 'admins', 'dono'].indexOf(m) < 0) return ctx.reply('Uso: *' + p + 'navegador modo todos|admins|dono*\nAtual: *' + cfg.mode + '*');
        cfg.mode = m; server.writeCfg(cfg); return ctx.reply('✅ Quem pode usar o navegador: *' + m + '*');
      }
      const dom = String(args[1] || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
      if (!dom) return ctx.reply('Uso: *' + p + 'navegador ' + sub + ' site.com*');
      if (sub === 'bloquear') { if (cfg.blocked.indexOf(dom) < 0) cfg.blocked.push(dom); server.writeCfg(cfg); return ctx.reply('🚫 Bloqueado no navegador: *' + dom + '*'); }
      cfg.blocked = cfg.blocked.filter(function (d) { return d !== dom; }); server.writeCfg(cfg); return ctx.reply('✅ Liberado: *' + dom + '*');
    }

    // permissão
    const cfg = server.readCfg();
    if (cfg.mode === 'dono' && !owner) return ctx.reply('🔒 O navegador está liberado só para o dono.');
    if (cfg.mode === 'admins' && !(await isAdminCtx(ctx))) return ctx.reply('🔒 O navegador está liberado só para admins.');
    const now = Date.now(), last = lastUse.get(ctx.sender) || 0;
    if (now - last < COOLDOWN && !owner) return ctx.reply('⏳ Aguarde alguns segundos para pedir outro link.');
    lastUse.set(ctx.sender, now);

    try { if (ctx.msg && ctx.msg.key) await ctx.sock.sendMessage(ctx.jid, { react: { text: '🌐', key: ctx.msg.key } }); } catch (_) {}
    let base;
    try { const port = await server.start(); base = await tunnel.ensure(port); }
    catch (e) { return ctx.reply('❌ ' + String((e && e.message) || e).slice(0, 400)); }

    const start = args.join(' ').trim();
    server.closeSessions(ctx.sender);                    // só um link ativo por pessoa
    const sess = server.createSession(ctx.sender, start);
    const link = base + '/b/' + sess.ui + '/';

    // o link vai no PRIVADO (em grupo, qualquer um que veja o link usaria a sua sessão)
    const to = ctx.isGroup ? ctx.sender : ctx.jid;
    const ok = await sendLink(ctx, to, link, start);
    if (!ok) return ctx.reply('❌ Não consegui te mandar o link no privado. Mande uma mensagem para mim no privado e peça de novo.');
    if (ctx.isGroup) return ctx.reply('🌐 Te enviei o link do *Tempest Browser* no *privado*. Abra a nossa conversa.');
  }
};
