// Aero Stream - (1.0.26, transmissão nova, passo 5) ABRIR A PORTA NO ROTEADOR, como o Tailscale e os jogos fazem.
// Em muitas casas a conexão direta (P2P) da chamada não pega porque o roteador não deixa entrar nada que ninguém de dentro pediu (o NAT
// "simétrico" de muitas operadoras): aí entrava o servidor de reserva (TURN). Com o roteador abrindo a porta UDP que a chamada já usa, quem
// está do outro lado chega direto.
//  - UPnP (o que a maioria dos roteadores de casa entende), NAT-PMP e PCP (Apple, alguns outros), sem biblioteca de fora;
//  - SÓ a porta UDP daquela conexão da chamada, só para este PC, por 10 minutos, renovada enquanto ela existe e fechada ao sair (nunca
//    porta fixa, nunca outro aparelho da casa: o endereço de dentro é conferido contra as placas de rede deste PC);
//  - nada disso vai para o registro com endereço (só "porta aberta pelo UPnP", "o roteador não abriu").
// Criado por Ryan Victtor.
'use strict';
const dgram = require('dgram');
const http = require('http');
const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');

const LEASE = 600; // s
const TESTE = !!process.env.AERO_PORTA_TESTE; // (testes: um roteador de mentira em 127.0.0.1)
const abertas = new Map(); // porta -> { via, ip, porta, t, interno }
let log = () => {};
let upnpCache = null; // { em, ctl: { url, servico } | null }

const privado = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a || '');
const meuIp = (ip) => Object.values(os.networkInterfaces()).flat().some((x) => x && !x.internal && (x.family === 'IPv4' || x.family === 4) && x.address === ip);

// ---------- UPnP (IGD) ----------
function ssdp(ms = 1500) {
  return new Promise((ok) => {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }); const achados = new Set(); let fim = false;
    const acabar = () => { if (fim) return; fim = true; try { s.close(); } catch (e) { /* ok */ } ok([...achados]); };
    s.on('error', acabar);
    s.on('message', (m) => { const l = /^location:\s*(\S+)/im.exec(String(m)); if (l && /^http:\/\//i.test(l[1])) achados.add(l[1]); });
    s.bind(0, () => {
      for (const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'urn:schemas-upnp-org:service:WANIPConnection:1']) {
        const msg = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${st}\r\n\r\n`);
        s.send(msg, TESTE ? Number(process.env.AERO_SSDP_PORTA) : 1900, TESTE ? '127.0.0.1' : '239.255.255.250');
      }
    });
    setTimeout(acabar, ms);
  });
}
function pedir(url, { metodo = 'GET', corpo, cab = {} } = {}) {
  return new Promise((ok, falha) => {
    const u = new URL(url);
    if (!privado(u.hostname) && !(TESTE && u.hostname === '127.0.0.1')) { falha(new Error('roteador fora da rede de casa')); return; } // o roteador está sempre na rede local
    const r = http.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: metodo, headers: { ...cab, ...(corpo ? { 'Content-Length': Buffer.byteLength(corpo) } : {}) }, timeout: 3000 }, (res) => {
      let d = ''; res.setEncoding('utf8'); res.on('data', (c) => { d += c; if (d.length > 200000) r.destroy(); }); res.on('end', () => ok({ st: res.statusCode, d }));
    });
    r.on('timeout', () => r.destroy(new Error('tempo'))); r.on('error', falha); if (corpo) r.write(corpo); r.end();
  });
}
async function achaUpnp() {
  if (upnpCache && Date.now() - upnpCache.em < 300000) return upnpCache.ctl;
  let ctl = null;
  for (const loc of await ssdp()) {
    try {
      const { d } = await pedir(loc);
      for (const servico of ['urn:schemas-upnp-org:service:WANIPConnection:2', 'urn:schemas-upnp-org:service:WANIPConnection:1', 'urn:schemas-upnp-org:service:WANPPPConnection:1']) {
        const i = d.indexOf(servico); if (i < 0) continue;
        const bloco = d.slice(i, d.indexOf('</service>', i)); const c = /<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(bloco); if (!c) continue;
        ctl = { url: new URL(c[1], loc).href, servico }; break;
      }
    } catch (e) { /* o próximo */ }
    if (ctl) break;
  }
  upnpCache = { em: Date.now(), ctl }; return ctl;
}
const soap = (ctl, acao, args) => pedir(ctl.url, { metodo: 'POST', cab: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${ctl.servico}#${acao}"` },
  corpo: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${acao} xmlns:u="${ctl.servico}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${acao}></s:Body></s:Envelope>` });
async function upnpAbrir(porta, interno) {
  const ctl = await achaUpnp(); if (!ctl) return null;
  const ip = /<NewExternalIPAddress>\s*([^<\s]+)\s*</i.exec((await soap(ctl, 'GetExternalIPAddress', {})).d);
  if (!ip || privado(ip[1]) || !/^\d+\.\d+\.\d+\.\d+$/.test(ip[1])) return null; // o roteador também está atrás de outro NAT (CGNAT): abrir aqui não adianta
  const r = await soap(ctl, 'AddPortMapping', { NewRemoteHost: '', NewExternalPort: porta, NewProtocol: 'UDP', NewInternalPort: porta, NewInternalClient: interno, NewEnabled: 1, NewPortMappingDescription: 'Aero chamada', NewLeaseDuration: LEASE });
  if (r.st !== 200) return null;
  return { via: 'UPnP', ip: ip[1], porta, fechar: () => soap(ctl, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: porta, NewProtocol: 'UDP' }).catch(() => {}) };
}

// ---------- NAT-PMP / PCP (UDP 5351 no roteador) ----------
function gateway() {
  return new Promise((ok) => {
    if (TESTE) { ok(process.env.AERO_GATEWAY || null); return; }
    if (process.platform === 'linux') {
      try { for (const l of fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[1] === '00000000' && c[2] && c[2] !== '00000000') { const h = c[2]; ok([6, 4, 2, 0].map((i) => parseInt(h.slice(i, i + 2), 16)).join('.')); return; } } } catch (e) { /* ok */ }
      ok(null); return;
    }
    if (process.platform === 'win32') { execFile('route', ['print', '-4', '0.0.0.0'], { timeout: 3000, windowsHide: true }, (e, out) => { const m = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)/m.exec(String(out || '')); ok(m ? m[1] : null); }); return; }
    if (process.platform === 'darwin') { execFile('route', ['-n', 'get', 'default'], { timeout: 3000 }, (e, out) => { const m = /gateway:\s*(\d+\.\d+\.\d+\.\d+)/.exec(String(out || '')); ok(m ? m[1] : null); }); return; }
    ok(null);
  });
}
function udp(gw, msg, ms = 1200) {
  return new Promise((ok) => {
    const s = dgram.createSocket('udp4'); let fim = false; const acabar = (v) => { if (fim) return; fim = true; try { s.close(); } catch (e) { /* ok */ } ok(v); };
    s.on('error', () => acabar(null)); s.on('message', (m) => acabar(m));
    s.send(msg, TESTE ? Number(process.env.AERO_PMP_PORTA) : 5351, gw, (e) => { if (e) acabar(null); });
    setTimeout(() => acabar(null), ms);
  });
}
async function pmpAbrir(porta, interno, gw, segundos = LEASE) {
  // NAT-PMP: o endereço de fora (op 0) e a porta UDP (op 1)
  const e = await udp(gw, Buffer.from([0, 0])); if (!e || e.length < 12 || e[1] !== 128 || e.readUInt16BE(2) !== 0) return null;
  const ip = [8, 9, 10, 11].map((i) => e[i]).join('.'); if (privado(ip)) return null;
  const q = Buffer.alloc(12); q[0] = 0; q[1] = 1; q.writeUInt16BE(porta, 4); q.writeUInt16BE(porta, 6); q.writeUInt32BE(segundos, 8);
  const r = await udp(gw, q); if (!r || r.length < 16 || r[1] !== 129 || r.readUInt16BE(2) !== 0) return null;
  const fora = r.readUInt16BE(10);
  return { via: 'NAT-PMP', ip, porta: fora, fechar: () => (segundos ? pmpAbrir(porta, interno, gw, 0) : null) };
}
async function pcpAbrir(porta, interno, gw, segundos = LEASE, nonce = require('crypto').randomBytes(12)) {
  // PCP MAP (RFC 6887): versão 2, op 1; endereço de dentro em IPv4 mapeado em IPv6
  const q = Buffer.alloc(60); q[0] = 2; q[1] = 1; q.writeUInt32BE(segundos, 4);
  const v4 = (ip, b, i) => { b.fill(0, i, i + 10); b[i + 10] = 0xff; b[i + 11] = 0xff; ip.split('.').forEach((n, k) => { b[i + 12 + k] = Number(n); }); };
  v4(interno, q, 8); nonce.copy(q, 24); q[36] = 17; q.writeUInt16BE(porta, 40); q.writeUInt16BE(porta, 42); v4('0.0.0.0', q, 44);
  const r = await udp(gw, q); if (!r || r.length < 60 || r[0] !== 2 || r[1] !== 129 || r[3] !== 0) return null;
  const ip = [56, 57, 58, 59].map((i) => r[i]).join('.'); if (privado(ip) || ip === '0.0.0.0') return null;
  return { via: 'PCP', ip, porta: r.readUInt16BE(42), fechar: () => (segundos ? pcpAbrir(porta, interno, gw, 0, nonce) : null) };
}

// ---------- o que o app usa ----------
async function tentar(porta, interno) {
  try { const r = await upnpAbrir(porta, interno); if (r) return r; } catch (e) { /* o próximo */ }
  const gw = await gateway(); if (!gw || (!privado(gw) && !(TESTE && gw === '127.0.0.1'))) return null;
  try { const r = await pcpAbrir(porta, interno, gw); if (r) return r; } catch (e) { /* o próximo */ }
  try { const r = await pmpAbrir(porta, interno, gw); if (r) return r; } catch (e) { /* nada */ }
  return null;
}
async function abrir(porta, interno) {
  porta = Number(porta) | 0; interno = String(interno || '');
  if (porta < 1024 || porta > 65535 || !privado(interno) || (!meuIp(interno) && !TESTE)) return { ok: false, motivo: 'pedido' };
  const ja = abertas.get(porta); if (ja) return { ok: true, ip: ja.ip, porta: ja.porta, via: ja.via };
  if (abertas.size >= 16) return { ok: false, motivo: 'muitas' }; // nunca mais que 16 portas (uma por pessoa da chamada)
  const r = await tentar(porta, interno);
  if (!r) { log('porta no roteador: o roteador não abriu (sem UPnP/NAT-PMP/PCP, ou atrás de outro NAT)'); return { ok: false, motivo: 'roteador' }; }
  const v = { ...r, interno, t: setInterval(async () => { const n = await tentar(porta, interno).catch(() => null); if (n) { const t = v.t; Object.assign(v, n, { t }); } }, (LEASE - 60) * 1000) };
  abertas.set(porta, v);
  log('porta no roteador: aberta pelo ' + r.via + ' (10 min, renovada enquanto a chamada usar)');
  return { ok: true, ip: r.ip, porta: r.porta, via: r.via };
}
async function fechar(porta) {
  const v = abertas.get(Number(porta) | 0); if (!v) return false;
  abertas.delete(Number(porta) | 0); clearInterval(v.t); try { await v.fechar(); } catch (e) { /* o prazo de 10 min fecha sozinho */ }
  return true;
}
const fecharTudo = () => Promise.all([...abertas.keys()].map(fechar));
module.exports = { abrir, fechar, fecharTudo, usarLog: (f) => { log = f; }, _privado: privado };
