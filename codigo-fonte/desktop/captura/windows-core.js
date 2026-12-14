// Aero Stream - Aero Core no Windows (Etapa 3). Criado por Ryan Victtor.
//
// Por cima da captura direta do Windows de antes (windows.js, o ffmpeg baixado): primeiro tenta o módulo nativo (aero-core.node, em Rust),
// que vem DENTRO do app (nada para baixar) e roda num processo auxiliar do próprio Aero (utilityProcess: nada aparece aberto, e se o driver da
// placa derrubar a captura só o auxiliar cai). Ele pega a tela pelo Windows.Graphics.Capture, converte e codifica na própria placa (Media
// Foundation: NVIDIA, AMD ou Intel, até as integradas) e manda o mesmo H.264 de sempre.
// Sem o módulo (não veio no pacote, Windows antigo, placa sem codificador) ou se ele não mostrar imagem, segue a captura de antes, como era.
// Mesma cara do windows.js para o main.js: estado, instalar, desinstalar, iniciar, parar, idr, taxa, canal, fecharCanal, ativo, pids.
'use strict';
const fs = require('fs');
const path = require('path');

// (1.0.25) o update automático leva os módulos dos dois sistemas (aero-core-linux.node / aero-core-win32.node); o instalador traz aero-core.node
const MODULO = [`aero-core-${process.platform}.node`, 'aero-core.node'].map((n) => path.join(__dirname, n)).find((f) => fs.existsSync(f)) || path.join(__dirname, 'aero-core.node');
const AUXILIAR = path.join(__dirname, 'core-auxiliar.js');

function criarCoreWindows({ reserva, log = () => {}, tela = () => ({}), modulo = MODULO, forkAux = (s, a, o) => require('electron').utilityProcess.fork(s, a, o), aoProcesso = () => {}, plataforma = process.platform } = {}) {
  let moduloOk; // undefined = ainda não testou
  let aux = null, pelaModulo = false, aoFimF = null, falhas = 0, aoAvisoF = null; // (1.0.26) aoAvisoF: a janela minimizou/voltou
  const abrirAux = () => forkAux(AUXILIAR, [], { serviceName: 'Aero Core', stdio: 'ignore' });

  // carrega o módulo uma vez num auxiliar de teste (se o carregar derrubar o processo, cai só o de teste)
  async function testarModulo() {
    if (moduloOk !== undefined) return moduloOk;
    moduloOk = false;
    if (plataforma !== 'win32' || !modulo || !fs.existsSync(modulo)) return false;
    let a; try { a = abrirAux(); } catch (e) { log('aero-core: sem processo auxiliar (' + e.message + ')'); return false; }
    const r = await new Promise((res) => {
      const t = setTimeout(() => res({ erro: 'sem resposta' }), 8000);
      a.on('message', (m) => { if (m && m.sonda) { clearTimeout(t); res(m.sonda); } });
      a.on('exit', (c) => { clearTimeout(t); res({ erro: 'saiu (' + c + ')' }); });
      a.postMessage({ sonda: true, modulo });
    });
    try { a.kill(); } catch (e) { /* ok */ }
    if (r.erro) log('aero-core: o módulo não carrega (' + r.erro + ')'); else { moduloOk = true; log('aero-core: ' + r.versao + ' no processo auxiliar (Windows)'); }
    return moduloOk;
  }
  // (3 falhas seguidas do módulo nesta abertura do app: para de tentar e fica na de antes)
  const usarModulo = async () => falhas < 3 && (await testarModulo());

  async function estado(forcar) {
    if (await usarModulo()) return { suportado: true, windows: true, faltando: [], instalado: true, atual: true, codificador: 'placa', pronto: true, motivo: 'ok', doModulo: true };
    return reserva.estado(forcar);
  }
  async function instalar() { if (await usarModulo()) return { ok: true, codificador: 'placa' }; return reserva.instalar(); }

  const cmd = (l) => { if (aux && pelaModulo) { try { aux.postMessage({ cmd: l }); } catch (e) { /* o auxiliar já saiu */ } } };

  function iniciarModulo({ fps, altura, kbps, janela }, aoQuadro) {
    return new Promise((resolve) => {
      const t0 = tela(), args = ['--fps', String(fps), '--altura', String(altura), '--kbps', String(kbps)];
      if (janela) args.push('--janela', String(janela)); // (1.0.26) uma janela (HWND), pelo Windows.Graphics.Capture
      else if (t0.ponto && Number.isFinite(t0.ponto.x) && Number.isFinite(t0.ponto.y)) args.push('--monitor', Math.round(t0.ponto.x) + ',' + Math.round(t0.ponto.y));
      let a; try { a = abrirAux(); } catch (e) { return resolve({ ok: false, erro: e.message }); }
      aux = a; pelaModulo = true; aoProcesso();
      let respondeu = false, info = null, ultimoErro = '';
      const fim = (r) => { if (respondeu) return; respondeu = true; clearTimeout(limite); resolve(r); };
      const limite = setTimeout(() => { fim({ ok: false, erro: ultimoErro || 'sem imagem em 8 s' }); pararModulo(); }, 8000);
      a.on('message', (m) => {
        if (!m || aux !== a) return;
        if (m.pacote) {
          const b = Buffer.from(m.pacote.buffer || m.pacote, m.pacote.byteOffset || 0, m.pacote.byteLength);
          if (b.length < 15 || b[0] !== 0x41 || b[1] !== 0x4b) return;
          if (!respondeu && info) fim({ ok: true, ...info, modulo: true });
          aoQuadro({ chave: (b[2] & 1) === 1, canal: b[2] >> 4, camada: (b[2] >> 1) & 3, us: Number(b.readBigUInt64LE(7)), dados: b.subarray(15) });
        } else if (typeof m.linha === 'string') {
          const l = m.linha.trim();
          if (l.startsWith('PRONTO ')) { const [, w, h, f] = l.split(' ').map(Number); info = { larg: w, alt: h, fps: f }; log('aero-core: ' + w + 'x' + h + ' ' + f + ' fps'); }
          else if (l.startsWith('ERRO ')) { ultimoErro = l.slice(5); log('aero-core: ' + ultimoErro); }
          else if (l.startsWith('JANELA ')) { const min = l === 'JANELA minimizada'; log('aero-core: janela ' + (min ? 'minimizada' : 'de volta')); if (aoAvisoF) { try { aoAvisoF({ minimizada: min }); } catch (e) { /* ok */ } } }
          else if (l.startsWith('CODIFICADOR ') || l.startsWith('FONTE ') || l.startsWith('CANAL ') || l.startsWith('CAMADAS ')) log('aero-core: ' + l.toLowerCase());
          else if (l && !l.startsWith('TAXA') && !l.startsWith('TIPO')) log('aero-core: ' + l.slice(0, 200));
        } else if (m.fim !== undefined) {
          if (aux !== a) return;
          aux = null; pelaModulo = false;
          if (!respondeu) { fim({ ok: false, erro: ultimoErro || 'saiu (' + m.fim + ')' }); return; }
          const f = aoFimF; aoFimF = null; if (f) f(ultimoErro || 'saiu (' + m.fim + ')'); // a sala volta para a captura normal sozinha
        }
      });
      a.on('exit', (c) => {
        if (aux !== a) return;
        aux = null; pelaModulo = false;
        if (!respondeu) { fim({ ok: false, erro: ultimoErro || 'o auxiliar saiu (' + c + ')' }); return; }
        const f = aoFimF; aoFimF = null; if (f) f('o auxiliar saiu (' + c + ')');
      });
      a.postMessage({ iniciar: true, modulo, args });
    });
  }
  function pararModulo() {
    const a = aux; aux = null; pelaModulo = false;
    if (!a) return;
    try { a.postMessage({ parar: true }); } catch (e) { /* ok */ }
    setTimeout(() => { try { a.kill(); } catch (e) { /* ok */ } }, 1500); // (se não sair sozinho)
  }

  async function iniciar(o = {}, aoQuadro, aoFim) {
    parar();
    const janela = /^\d+$/.test(String(o.janela || '')) ? String(o.janela) : null;
    if (o.janela && !janela) return { ok: false, erro: 'janela inválida' }; // nunca cair na tela inteira (mostraria o que a pessoa não escolheu)
    if (await usarModulo()) {
      aoFimF = aoFim; aoAvisoF = typeof o.aoAviso === 'function' ? o.aoAviso : null;
      const r = await iniciarModulo({ fps: o.fps || 60, altura: o.altura || 1080, kbps: o.kbps || 4000, janela }, aoQuadro);
      if (r.ok) { falhas = 0; return r; }
      falhas++; aoFimF = null; pararModulo();
      log('aero-core: não abriu (' + r.erro + '); usa a captura de antes');
    }
    if (janela) return { ok: false, erro: 'janela só pelo módulo' }; // a captura de antes só lê a tela inteira: a interface usa a captura normal
    const e = await reserva.estado(true);
    if (!e.pronto) return { ok: false, erro: 'não instalada' };
    return reserva.iniciar(o, aoQuadro, aoFim);
  }
  function parar() { aoFimF = null; aoAvisoF = null; pararModulo(); reserva.parar(); }

  const canalOk = (c) => Number.isInteger(c) && c >= 0 && c < 8;
  const lim = (v, a, b, pad) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : pad; };
  return {
    estado, instalar, iniciar, parar,
    desinstalar: () => reserva.desinstalar(),
    idr: (c) => { if (pelaModulo) cmd(canalOk(c) ? 'K ' + c : 'K'); else reserva.idr(c); },
    taxa: (k, c) => { if (pelaModulo) cmd('B ' + (canalOk(c) ? c : 0) + ' ' + lim(k, 300, 150000, 4000)); else reserva.taxa(k, c); },
    canal: (c, o = {}) => { if (!pelaModulo) return reserva.canal(c, o); if (canalOk(c)) cmd(['C', c, lim(o.alt, 144, 4320, 1080), lim(o.fps, 10, 240, 60), lim(o.kbps, 300, 150000, 4000)].join(' ')); },
    fecharCanal: (c) => { if (!pelaModulo) return reserva.fecharCanal(c); if (canalOk(c) && c !== 0) cmd('X ' + c); },
    ativo: () => (pelaModulo ? !!aux : reserva.ativo()),
    pids: () => (pelaModulo && aux && aux.pid ? [aux.pid] : reserva.pids()),
    modulo: () => pelaModulo,
  };
}

module.exports = { criarCoreWindows };
