// Aero Stream - o processo auxiliar do Aero Core (utilityProcess do Electron). Criado por Ryan Victtor.
//
// Carrega o módulo nativo (aero-core.node, feito em Rust) e roda UMA captura; quando ela acaba, este processo sai. Se o driver da placa
// derrubar a captura, só este processo cai: o app continua e volta para a captura normal sozinho.
// Os quadros vão DIRETO para a interface por uma porta (MessagePort), sem passar pelo processo principal; sem porta, vão para o principal.
// Mensagens do principal: { sonda, modulo } | { iniciar, modulo, args } (+ a porta) | { cmd: 'K 0' } | { parar: true }
// Mensagens para o principal: { sonda: { versao, hash } | { erro } } | { primeiro } | { linha } | { pacote } | { fim: código }
'use strict';
let sessao = null, porta = null, avisouPrimeiro = false;
const mandar = (m) => process.parentPort.postMessage(m);

// um pacote "AK": "AK" | flags (bit 0 = quadro inteiro, bits 1-2 = camada (1.0.26), bits 4-7 = canal) | tamanho (u32) | captura em µs (u64) | H.264
function aoPacote(b) {
  if (!avisouPrimeiro) { avisouPrimeiro = true; mandar({ primeiro: true }); }
  if (!porta) { mandar({ pacote: b }); return; }
  porta.postMessage({ c: (b[2] & 1) === 1, k: b[2] >> 4, l: (b[2] >> 1) & 3, u: Number(b.readBigUInt64LE(7)), d: b.subarray(15) });
}

process.parentPort.on('message', (e) => {
  const m = (e && e.data) || {};
  if (m.sonda) {
    try { const a = require(m.modulo); mandar({ sonda: { versao: a.versao(), hash: a.hash() } }); } catch (er) { mandar({ sonda: { erro: String((er && er.message) || er).slice(0, 300) } }); }
    return;
  }
  if (m.iniciar) {
    if (sessao) return;
    porta = (e.ports && e.ports[0]) || null;
    try {
      const a = require(m.modulo);
      sessao = a.iniciar(m.args.map(String), aoPacote, (l) => mandar({ linha: l }), (c) => { mandar({ fim: c }); setTimeout(() => process.exit(0), 100); });
    } catch (er) { mandar({ linha: 'ERRO módulo ' + String((er && er.message) || er).slice(0, 300) }); mandar({ fim: -1 }); setTimeout(() => process.exit(1), 100); return; }
    if (porta) porta.start();
    return;
  }
  if (typeof m.cmd === 'string' && sessao) for (const l of m.cmd.split('\n')) if (l.trim()) sessao.comando(l.trim());
  if (m.parar && sessao) sessao.parar();
});
