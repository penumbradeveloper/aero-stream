// Aero Stream - captura direta da placa no Linux (modo jogo): compila, instala e conversa com o aero-kms (veja aero-kms.c). Criado por Ryan Victtor.
//
//   estado():    SEM administrador. Linux? Tem ffmpeg com kmsgrab + VA-API, compilador? O programa já está instalado e é desta versão?
//   instalar():  compila o aero-kms na pasta do app (sem administrador) e, pelo pedido de senha do próprio sistema (pkexec), copia para
//                /usr/local/lib/aero-stream/aero-kms (dono root, ninguém mais troca) com a permissão de ler a tela (CAP_SYS_ADMIN, como o Sunshine).
//                Desfazer: desinstalar() apaga a pasta.
//   iniciar():   liga a captura e entrega cada quadro já codificado (H.264) para quem pediu. Se o programa sair, avisa (o app volta para a
//                captura normal sozinho).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const PASTA = '/usr/local/lib/aero-stream';
const BIN = PASTA + '/aero-kms';
const FONTE = path.join(__dirname, 'aero-kms.c');
const LIBS = ['libavfilter', 'libavcodec', 'libavutil', 'libdrm', 'egl', 'glesv2', 'gbm'];
// (Aero Core, Fase 1) tela OU janela pelo seletor do sistema (portal + PipeWire), SEM senha: compilado na pasta do usuário e rodado sem permissão
// especial (veja AERO-CORE.md e aero-core.c). Usa o aero-kms.c junto (mesmo caminho de conversão/codificação)
const FONTE_CORE = path.join(__dirname, 'aero-core.c');
// (Aero Core em Rust, Etapa 1) o módulo nativo e o processo auxiliar que o carrega (no app instalado o módulo fica fora do asar)
// (1.0.25) o update automático leva os módulos dos dois sistemas (aero-core-linux.node / aero-core-win32.node); o instalador traz aero-core.node
const MODULO = [`aero-core-${process.platform}.node`, 'aero-core.node'].map((n) => path.join(__dirname, n)).find((f) => fs.existsSync(f)) || path.join(__dirname, 'aero-core.node');
const AUXILIAR = path.join(__dirname, 'core-auxiliar.js');
const LIBS_CORE = [...LIBS, 'libva', 'gio-2.0', 'gio-unix-2.0', 'libpipewire-0.3']; // libva: o codificador próprio (aero-va.c) fala direto com a placa

const sh = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: opts.timeout || 20000, maxBuffer: 8 << 20, env: { ...process.env, LC_ALL: 'C', LANG: 'C' }, ...opts }, (err, out, eo) => resolve({ ok: !err, out: String(out || ''), erro: String(eo || (err && err.message) || '') }));
});
const existe = (p) => { try { fs.accessSync(p); return true; } catch (e) { return false; } };
const hashFonte = () => crypto.createHash('sha256').update(fs.readFileSync(FONTE)).digest('hex').slice(0, 16);
const FONTE_VA = path.join(__dirname, 'aero-va.c'); // (1.0.26) o codificador próprio (incluído pelo aero-core.c)
const hashCore = () => crypto.createHash('sha256').update(fs.readFileSync(FONTE_CORE)).update(fs.readFileSync(FONTE)).update(fs.readFileSync(FONTE_VA)).digest('hex').slice(0, 16);

// a placa que está mostrando a imagem: o /dev/dri/cardN com uma saída conectada
function aparelho() {
  try {
    const cards = fs.readdirSync('/sys/class/drm').filter((n) => /^card\d+$/.test(n)).sort();
    for (const c of cards) {
      const saidas = fs.readdirSync('/sys/class/drm').filter((n) => n.startsWith(c + '-'));
      if (saidas.some((s) => { try { return fs.readFileSync('/sys/class/drm/' + s + '/status', 'utf8').trim() === 'connected'; } catch (e) { return false; } })) return '/dev/dri/' + c;
    }
    return cards.length ? '/dev/dri/' + cards[0] : null;
  } catch (e) { return null; }
}

// O analisador do que sai do aero-kms: "AK" | flags | tamanho u32 | captura µs u64 | dados
function criarLeitor(aoQuadro) {
  let buf = Buffer.alloc(0);
  return (pedaco) => {
    buf = buf.length ? Buffer.concat([buf, pedaco]) : pedaco;
    let i = 0;
    while (buf.length - i >= 15) {
      if (buf[i] !== 0x41 || buf[i + 1] !== 0x4b) { i = buf.indexOf('AK', i + 1); if (i < 0) { i = buf.length; } continue; } // fora de sincronia: procura o próximo
      const n = buf.readUInt32LE(i + 3);
      if (n > 32 << 20) { i += 2; continue; }
      if (buf.length - i < 15 + n) break;
      aoQuadro({ chave: (buf[i + 2] & 1) === 1, canal: buf[i + 2] >> 4, camada: (buf[i + 2] >> 1) & 3, us: Number(buf.readBigUInt64LE(i + 7)), dados: buf.subarray(i + 15, i + 15 + n) });
      i += 15 + n;
    }
    buf = i >= buf.length ? Buffer.alloc(0) : buf.subarray(i);
  };
}

function criarKms({ pastaDados, log = () => {}, pastaPronta = process.resourcesPath ? path.join(process.resourcesPath, 'nativo') : null, modulo = MODULO,
  forkAux = (script, args, o) => require('electron').utilityProcess.fork(script, args, o) } = {}) {
  let proc = null, cache = null;

  async function estado(forcar) {
    if (process.platform !== 'linux') return { suportado: false, motivo: 'so-linux' };
    if (cache && !forcar) return cache;
    const r = { suportado: false, instalado: false, atual: false, faltando: [], aparelho: aparelho() };
    if (!(await sh('sh', ['-c', 'command -v cc || command -v gcc'])).ok) r.faltando.push('gcc');
    if (!(await sh('pkg-config', ['--exists', ...LIBS])).ok) r.faltando.push('ffmpeg');
    if (!(await sh('sh', ['-c', 'command -v pkexec'])).ok) r.faltando.push('pkexec');
    if (!r.aparelho) r.faltando.push('placa');
    r.suportado = !r.faltando.includes('ffmpeg') && !r.faltando.includes('placa');
    r.instalado = existe(BIN);
    if (r.instalado) {
      let v = ''; try { v = fs.readFileSync(BIN + '.versao', 'utf8').trim(); } catch (e) { /* ok */ }
      const cap = await sh('getcap', [BIN]);
      r.permissao = /cap_sys_admin/.test(cap.out);
      r.atual = v === hashFonte() && r.permissao;
    }
    r.pronto = r.suportado && r.instalado && r.atual;
    r.motivo = r.pronto ? 'ok' : !r.suportado ? 'faltando' : r.instalado ? 'desatualizado' : 'nao-instalado';
    cache = r;
    return r;
  }

  // (Aero Core) pronto = o programa desta versão já compilado na pasta do usuário. Sem senha em nenhum momento
  // (Fase 2) o app do Linux já traz o aero-core compilado no CI (resources/nativo, com o FFmpeg embutido): vale se for da mesma versão do
  // código (aero-core.hash) e se abrir neste PC (--sonda; falta de alguma biblioteca do sistema = não abre). Senão compila na pasta do usuário
  const binCore = () => path.join(pastaDados, 'nativo', 'aero-core-' + hashCore());
  let cacheCore = null, compilandoCore = null, prontoCore;
  async function corePronto() {
    if (prontoCore !== undefined) return prontoCore;
    prontoCore = null;
    if (!pastaPronta) return null;
    const exe = path.join(pastaPronta, 'aero-core'), h = path.join(pastaPronta, 'aero-core.hash');
    let hash = ''; try { hash = fs.readFileSync(h, 'utf8').trim(); } catch (e) { return null; }
    if (!existe(exe)) return null;
    if (hash !== hashCore()) { log('aero-core: o que veio no pacote é de outra versão do código; compila aqui'); return null; }
    const r = await sh(exe, ['--sonda'], { timeout: 5000 });
    if (r.ok && /^OK/m.test(r.out)) prontoCore = exe;
    else log('aero-core: o que veio no pacote não abre neste PC (' + r.erro.trim().slice(0, 200) + '); compila aqui');
    return prontoCore;
  }
  const exeCore = () => (cacheCore && cacheCore.exe) || binCore();
  // (Etapa 1) o módulo Rust vem primeiro: roda num processo auxiliar do próprio app (nada de programa à parte) e os quadros vão direto para
  // a interface. Vale se existir, for do mesmo código (hash) e carregar (testado num auxiliar à parte, uma vez). Senão: o pronto, ou compilar
  let moduloOk;
  function abrirAux() { return forkAux(AUXILIAR, [], { serviceName: 'Aero Core', stdio: 'ignore' }); }
  async function moduloCore() {
    if (moduloOk !== undefined) return moduloOk;
    moduloOk = false;
    if (!modulo || !existe(modulo)) return false;
    let aux; try { aux = abrirAux(); } catch (e) { log('aero-core: sem processo auxiliar (' + e.message + ')'); return false; }
    const r = await new Promise((res) => {
      const t = setTimeout(() => res({ erro: 'sem resposta' }), 8000);
      aux.on('message', (m) => { if (m && m.sonda) { clearTimeout(t); res(m.sonda); } });
      aux.on('exit', (c) => { clearTimeout(t); res({ erro: 'saiu (' + c + ')' }); });
      aux.postMessage({ sonda: true, modulo });
    });
    try { aux.kill(); } catch (e) { /* ok */ }
    if (r.erro) log('aero-core: o módulo não carrega (' + r.erro + ')');
    else if (r.hash !== hashCore()) log('aero-core: o módulo é de outra versão do código; usa o programa');
    else { moduloOk = true; log('aero-core: ' + r.versao + ' no processo auxiliar'); }
    return moduloOk;
  }
  // o processo auxiliar com cara de processo filho (stdin/stdout/stderr/exit), para o resto do iniciar() não mudar
  function abrirModulo(args, porta) {
    const { EventEmitter } = require('events');
    const aux = abrirAux();
    const p = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: Object.assign(new EventEmitter(), { setEncoding: () => {} }),
      stdin: { writable: true, write: (l) => { try { aux.postMessage({ cmd: String(l) }); } catch (e) { /* ok */ } }, end: () => { try { aux.postMessage({ parar: true }); } catch (e) { /* ok */ } }, on: () => {} },
      kill: () => { try { aux.kill(); } catch (e) { /* ok */ } },
    });
    let saiu = false;
    aux.on('message', (m) => {
      if (!m) return;
      if (typeof m.linha === 'string') p.stderr.emit('data', m.linha + '\n');
      else if (m.pacote) p.stdout.emit('data', Buffer.from(m.pacote));
      else if (m.primeiro) p.emit('primeiro');
    });
    aux.on('exit', (c) => { if (!saiu) { saiu = true; p.stdin.writable = false; p.emit('exit', c); } });
    aux.postMessage({ iniciar: true, modulo, args }, porta ? [porta] : []);
    return p;
  }
  async function estadoCore(forcar) {
    if (process.platform !== 'linux') return { suportado: false, motivo: 'so-linux' };
    if (cacheCore && !forcar) return cacheCore;
    if (await moduloCore()) return (cacheCore = { suportado: true, pronto: true, faltando: [], doModulo: true });
    const pronto = await corePronto();
    if (pronto) return (cacheCore = { suportado: true, pronto: true, faltando: [], doPacote: true, exe: pronto });
    const r = { suportado: false, pronto: false, faltando: [] };
    if (!(await sh('sh', ['-c', 'command -v cc || command -v gcc'])).ok) r.faltando.push('gcc');
    if (!(await sh('pkg-config', ['--exists', ...LIBS_CORE])).ok) r.faltando.push('bibliotecas');
    r.suportado = !r.faltando.length;
    r.pronto = r.suportado && existe(binCore());
    cacheCore = r;
    return r;
  }
  function prepararCore() {
    if (compilandoCore) return compilandoCore;
    compilandoCore = (async () => {
      const e = await estadoCore(true);
      if (e.pronto || !e.suportado) return e;
      const pasta = path.join(pastaDados, 'nativo'); fs.mkdirSync(pasta, { recursive: true });
      const saida = binCore(), flags = await sh('pkg-config', ['--cflags', '--libs', ...LIBS_CORE]);
      if (!flags.ok) return { ...e, pronto: false, erro: 'pkg-config: ' + flags.erro.slice(0, 200) };
      // a fonte fica dentro do asar (o cc não enxerga): copia as três para uma pasta só nossa e compila de lá
      const tmp = fs.mkdtempSync(path.join(pasta, 'fonte-'));
      try {
        fs.writeFileSync(path.join(tmp, 'aero-kms.c'), fs.readFileSync(FONTE)); fs.writeFileSync(path.join(tmp, 'aero-core.c'), fs.readFileSync(FONTE_CORE)); fs.writeFileSync(path.join(tmp, 'aero-va.c'), fs.readFileSync(FONTE_VA));
        try { fs.mkdirSync(path.join(tmp, 'ffnvcodec')); fs.writeFileSync(path.join(tmp, 'ffnvcodec', 'nvEncodeAPI.h'), fs.readFileSync(path.join(__dirname, 'terceiros', 'ffnvcodec', 'nvEncodeAPI.h'))); } catch (er) { /* sem ele, o aero-core compila sem o NVENC */ } // (1.0.26)
        const r = await sh('cc', ['-O2', '-pthread', '-I' + tmp, '-o', saida + '.novo', path.join(tmp, 'aero-core.c'), ...flags.out.trim().split(/\s+/)], { timeout: 180000 });
        if (!r.ok) { log('aero-core: compilar ' + r.erro.slice(0, 400)); return { ...e, pronto: false, erro: 'compilar' }; }
        fs.renameSync(saida + '.novo', saida);
        for (const f of fs.readdirSync(pasta)) if (/^aero-core-[0-9a-f]{16}$/.test(f) && path.join(pasta, f) !== saida) try { fs.unlinkSync(path.join(pasta, f)); } catch (er) { /* ok */ } // as versões antigas
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      log('aero-core: pronto');
      return estadoCore(true);
    })().finally(() => { compilandoCore = null; });
    return compilandoCore;
  }

  async function compilar() {
    const pasta = path.join(pastaDados, 'nativo'); fs.mkdirSync(pasta, { recursive: true });
    const saida = path.join(pasta, 'aero-kms-' + hashFonte());
    const flags = await sh('pkg-config', ['--cflags', '--libs', ...LIBS]);
    if (!flags.ok) return { ok: false, erro: 'ffmpeg (pkg-config): ' + flags.erro.slice(0, 200) };
    // No app instalado a fonte fica dentro do asar, que o cc não enxerga: compila uma cópia
    const copia = saida + '.c'; fs.writeFileSync(copia, fs.readFileSync(FONTE));
    const r = await sh('cc', ['-O2', '-o', saida, copia, ...flags.out.trim().split(/\s+/)], { timeout: 120000 });
    try { fs.unlinkSync(copia); } catch {}
    if (!r.ok) return { ok: false, erro: 'compilar: ' + r.erro.slice(0, 400) };
    return { ok: true, arquivo: saida };
  }

  // O que roda como administrador vai inteiro no próprio comando do pkexec (não fica num arquivo que outro programa pudesse trocar).
  // (0.7.8) o programa compilado fica numa pasta do usuário: ele é copiado para a pasta do root e conferido pelo sha256 DEPOIS da cópia, e só então
  // ganha as permissões (trocar o arquivo enquanto a senha é pedida não adianta). cap_sys_nice: a prioridade da captura com um jogo pesado.
  const SCRIPT = 'set -e; mkdir -p "$1"; install -m 0755 -o root -g root "$2" "$1/aero-kms.novo"; '
    + 'if ! echo "$4  $1/aero-kms.novo" | sha256sum -c - >/dev/null; then rm -f "$1/aero-kms.novo"; exit 3; fi; '
    + 'setcap cap_sys_admin,cap_sys_nice+ep "$1/aero-kms.novo"; mv -f "$1/aero-kms.novo" "$1/aero-kms"; printf %s "$3" > "$1/aero-kms.versao"; chmod 0644 "$1/aero-kms.versao"';
  async function instalar() {
    const e = await estado(true);
    if (!e.suportado) return { ok: false, motivo: 'faltando', faltando: e.faltando };
    const c = await compilar();
    if (!c.ok) { log('kms: ' + c.erro); return { ok: false, motivo: 'compilar', erro: c.erro }; }
    const sha = crypto.createHash('sha256').update(fs.readFileSync(c.arquivo)).digest('hex');
    const r = await sh('pkexec', ['/bin/sh', '-c', SCRIPT, 'aero-kms', PASTA, c.arquivo, hashFonte(), sha], { timeout: 180000 });
    try { fs.unlinkSync(c.arquivo); } catch (er) { /* ok */ }
    if (!r.ok) { log('kms: instalar ' + r.erro.slice(0, 300)); return { ok: false, motivo: /dismissed|Not authorized|126|127/i.test(r.erro) ? 'cancelado' : 'instalar', erro: r.erro.slice(0, 300) }; }
    const depois = await estado(true);
    log('kms: instalado em ' + BIN + (depois.pronto ? '' : ' (mas não ficou pronto: ' + depois.motivo + ')'));
    return { ok: depois.pronto, motivo: depois.motivo };
  }
  async function desinstalar() {
    const r = await sh('pkexec', ['/bin/sh', '-c', 'rm -f "$1/aero-kms" "$1/aero-kms.versao" "$1/aero-kms.novo"; rmdir "$1" 2>/dev/null || true', 'aero-kms', PASTA], { timeout: 120000 });
    cache = null;
    return { ok: r.ok };
  }

  // liga a captura. aoQuadro({ chave, us, dados }); aoFim(motivo). Devolve quando o 1º quadro sai (ou falha em 4 s)
  // core: { tipos (1 tela, 2 janela, 3 as duas), token, aoToken(t) } = Aero Core (o seletor do sistema na 1ª vez; com o token, a mesma escolha)
  // porta(): (só o módulo) devolve uma porta cuja outra ponta já foi para a interface; os quadros vão por ela, sem passar por aqui
  function iniciar({ fps = 60, altura = 1080, kbps = 4000, teste = false, binario, core = null, porta = null } = {}, aoQuadro, aoFim) {
    parar();
    return new Promise((resolve) => {
      const exe = binario || (core ? exeCore() : BIN), dev = aparelho() || '/dev/dri/card0';
      const comuns = ['--fps', String(fps), '--altura', String(altura), '--kbps', String(kbps)];
      const render = () => { try { const r = fs.readdirSync('/dev/dri').filter((n) => /^renderD\d+$/.test(n)).sort()[0]; return r ? '/dev/dri/' + r : '/dev/dri/renderD128'; } catch (e) { return '/dev/dri/renderD128'; } };
      const args = core ? ['--render', render(), '--tipos', String([1, 2, 3].includes(core.tipos) ? core.tipos : 3), ...(core.token && /^[\w-]{4,200}$/.test(core.token) ? ['--token', core.token] : []), ...comuns]
        : teste ? ['--teste', ...comuns] : ['--aparelho', dev, ...comuns];
      const pelaModulo = !!core && !binario && !!(cacheCore && cacheCore.doModulo);
      let p; try { p = pelaModulo ? abrirModulo(args, porta ? porta() : null) : spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ ok: false, erro: e.message }); }
      proc = p;
      let respondeu = false, info = null, ultimoErro = '', tipoFonte = null;
      // (Aero Core) sem token o seletor do sistema está aberto: a pessoa tem tempo para escolher (até 10 min); com token, 15 s
      const espera = core ? (core.token ? 15000 : 600000) : 4000;
      const t = setTimeout(() => { if (!respondeu) { respondeu = true; resolve({ ok: false, erro: ultimoErro || 'sem imagem em ' + espera / 1000 + ' s' }); parar(); } }, espera);
      const primeiro = () => { if (!respondeu) { respondeu = true; clearTimeout(t); resolve({ ok: true, ...(info || {}), ...(tipoFonte ? { tipo: tipoFonte } : {}), ...(pelaModulo ? { modulo: true } : {}) }); } };
      const ler = criarLeitor((q) => { primeiro(); aoQuadro(q); });
      p.stdout.on('data', ler);
      p.on('primeiro', primeiro); // (módulo com porta) os quadros vão direto para a interface: só o aviso do primeiro passa por aqui
      let linhas = '';
      p.stderr.setEncoding('utf8');
      p.stderr.on('data', (d) => {
        linhas += d; let i;
        while ((i = linhas.indexOf('\n')) >= 0) {
          const l = linhas.slice(0, i).trim(); linhas = linhas.slice(i + 1);
          if (l.startsWith('PRONTO ')) { const [, w, h, f] = l.split(' ').map(Number); info = { larg: w, alt: h, fps: f, core: !!core }; log((core ? 'aero-core: ' : 'kms: captura direta ') + w + 'x' + h + ' ' + f + ' fps'); }
          else if (l.startsWith('TIPO ')) tipoFonte = Number(l.slice(5)) === 2 ? 'janela' : 'tela';
          else if (l.startsWith('POSICAO ')) { const [x, y, w, h] = l.slice(8).split(' ').map(Number); if ([x, y, w, h].every(Number.isFinite) && core && core.aoPosicao) try { core.aoPosicao({ x, y, w, h }); } catch (e) { /* ok */ } }
          else if (l.startsWith('TOKEN ')) { if (core && core.aoToken) try { core.aoToken(l.slice(6).trim()); } catch (e) { /* ok */ } } // (não vai para o registro)
          else if (l.startsWith('RITMO') || l.startsWith('FONTE ')) { if (l.startsWith('FONTE ')) log('aero-core: imagem ' + l.slice(6)); }
          else if (l.startsWith('ERRO ')) { ultimoErro = l.slice(5); log('kms: ' + ultimoErro); }
          else if (l.startsWith('CANAL ')) log('kms: canal ' + l.slice(6));
          else if (l && !l.startsWith('TAXA')) log('kms: ' + l.slice(0, 200));
        }
      });
      p.stdin.on('error', () => { /* o programa saiu */ });
      p.on('error', (e) => { ultimoErro = e.message; });
      p.on('exit', (code) => {
        const atual = proc === p; // parado de propósito (parar, ou trocar a resolução) já não é o atual: não é "a captura parou sozinha"
        if (atual) proc = null;
        clearTimeout(t);
        if (!respondeu) { respondeu = true; resolve({ ok: false, erro: ultimoErro || 'saiu (' + code + ')' }); return; }
        if (aoFim && atual) aoFim(ultimoErro || 'saiu (' + code + ')');
      });
    });
  }
  const canalOk = (c) => Number.isInteger(c) && c >= 0 && c < 8;
  const lim = (v, a, b, pad) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(b, Math.max(a, v)) : pad; };
  const mandar = (l) => { try { if (proc && proc.stdin.writable) proc.stdin.write(l + '\n'); } catch (e) { /* ok */ } };
  function parar() {
    const p = proc; proc = null; if (!p) return;
    try { p.stdin.write('Q\n'); p.stdin.end(); } catch (e) { /* ok */ }
    setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* ok */ } }, 1500).unref();
  }
  return {
    estado, instalar, desinstalar, iniciar, parar, estadoCore, prepararCore,
    // (0.7.6) um codificador por pessoa ("canal", 0-7): sem canal, vale para todos (quadro inteiro) ou para o canal 0 (taxa)
    idr: (c) => mandar(canalOk(c) ? 'K ' + c : 'K'),
    taxa: (k, c) => mandar(canalOk(c) ? 'B ' + c + ' ' + Math.round(k) : 'B ' + Math.round(k)),
    canal: (c, { alt, fps, kbps } = {}) => { if (canalOk(c)) mandar('C ' + c + ' ' + lim(alt, 144, 4320, 1080) + ' ' + lim(fps, 10, 240, 60) + ' ' + lim(kbps, 300, 150000, 4000)); },
    fecharCanal: (c) => { if (canalOk(c)) mandar('X ' + c); },
    ativo: () => !!proc,
    _compilar: compilar,
  };
}

module.exports = { criarKms, criarLeitor };
