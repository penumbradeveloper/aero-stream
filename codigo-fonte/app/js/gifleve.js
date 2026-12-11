// (1.0.17) Imagens animadas leves (avatares, fotos de grupo, banners, GIFs do chat).
// GIF/WebP animado vai para o servidor como está (até 20 MB), e havia avatares de 1388x1042 com 66 quadros (13 MB) aparecendo num círculo
// de 40 px. O Chromium decodifica cada quadro no tamanho CHEIO, toda vez que ele muda (mais de 100 decodificações por segundo com a lista
// de conversas aberta), e a página inteira redesenha junto: ~1 núcleo no processo da página + ~1 núcleo no da placa, com o app parado,
// atrás do jogo. Agora:
//  1) cada imagem animada é decodificada UMA vez num worker, reduzida ao tamanho em que aparece e remontada como APNG (mesmos quadros e
//     tempos, todas as cores): decodificar 96x96 em vez de 1388x1042 custa ~1/150;
//  2) com o app fora da frente ou ocioso (data-pausado na raiz, ui.js U.iniciarPausaFundo) elas mostram o primeiro quadro, parado; voltam a
//     andar quando o app volta. Nada fica desenhando atrás do jogo.
// A original continua sendo a do servidor: abrir, baixar, copiar e o perfil em tamanho grande pedem de novo a versão leve no tamanho deles.
(function () {
  const A = window.Aero;
  if (typeof ImageDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') return;
  const root = document.documentElement;
  const BALDES = [64, 96, 128, 192, 256, 384, 512, 768];
  const info = new Map(); // url original -> Promise<{ animada, quadros?, versoes: Map(lado -> Promise<{ anim, poster }>) }>
  const nossos = new Set(); // blob: que este módulo criou (o "load" deles não é processado de novo)
  const estado = new WeakMap(); // img -> { orig, anim, poster }
  const vivas = new Set(); // imgs animadas na página (as desconectadas saem na próxima troca de pausa)
  const pausado = () => root.dataset.pausado === '1';

  // ---------- trabalhador: decodifica, reduz e remonta como APNG ----------
  function trabalhador() {
    const TAB = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; TAB[n] = c >>> 0; }
    const crc = (bytes) => { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = TAB[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    const u16 = (v) => [(v >>> 8) & 255, v & 255];
    const pedaco = (tipo, dados) => { const t = new TextEncoder().encode(tipo), c = new Uint8Array(4 + dados.length); c.set(t); c.set(dados, 4); const o = new Uint8Array(12 + dados.length); o.set(u32(dados.length)); o.set(c, 4); o.set(u32(crc(c)), 8 + dados.length); return o; };
    const lerPedacos = (png) => { const r = []; const v = new DataView(png.buffer, png.byteOffset, png.byteLength); for (let p = 8; p + 8 <= png.length;) { const n = v.getUint32(p), tipo = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]); r.push({ tipo, dados: png.subarray(p + 8, p + 8 + n) }); p += 12 + n; } return r; };
    const tipoDe = (b) => (b[0] === 0x47 && b[1] === 0x49 ? 'image/gif' : b[0] === 0x52 && b[8] === 0x57 ? 'image/webp' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : '');
    self.onmessage = async (e) => {
      const { id, bytes, lado } = e.data;
      try {
        const b = new Uint8Array(bytes), type = tipoDe(b);
        if (!type) { self.postMessage({ id, animada: false }); return; }
        const dec = new ImageDecoder({ data: bytes, type });
        await dec.tracks.ready;
        const n = dec.tracks.selectedTrack ? dec.tracks.selectedTrack.frameCount : 1;
        if (!(n > 1)) { dec.close(); self.postMessage({ id, animada: false }); return; }
        let cv = null, ctx = null, w = 0, h = 0, nw = 0, nh = 0;
        const quadros = [];
        let poster = null;
        for (let i = 0; i < n; i++) {
          const { image } = await dec.decode({ frameIndex: i });
          if (!cv) {
            nw = image.displayWidth; nh = image.displayHeight;
            const s = Math.min(1, lado / Math.max(nw, nh)); w = Math.max(1, Math.round(nw * s)); h = Math.max(1, Math.round(nh * s));
            cv = new OffscreenCanvas(w, h); ctx = cv.getContext('2d'); ctx.imageSmoothingQuality = 'high';
          }
          ctx.clearRect(0, 0, w, h); ctx.drawImage(image, 0, 0, w, h);
          const ms = Math.round((image.duration || 0) / 1000); // (µs -> ms)
          const dur = ms <= 10 ? 100 : ms; // como os navegadores: quadro de 0-10 ms num GIF vira 100 ms
          image.close();
          const png = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer());
          if (!i) poster = new Blob([png], { type: 'image/png' });
          quadros.push({ png, dur });
        }
        dec.close();
        // APNG: IHDR do primeiro quadro, acTL (n quadros, repete sempre), fcTL + IDAT (1º) / fdAT (demais), IEND
        const partes = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
        let seq = 0, ihdr = null;
        for (let i = 0; i < quadros.length; i++) {
          const ps = lerPedacos(quadros[i].png);
          if (!i) { ihdr = ps.find((p) => p.tipo === 'IHDR'); partes.push(pedaco('IHDR', ihdr.dados), pedaco('acTL', new Uint8Array([...u32(quadros.length), ...u32(0)]))); }
          partes.push(pedaco('fcTL', new Uint8Array([...u32(seq++), ...u32(w), ...u32(h), ...u32(0), ...u32(0), ...u16(quadros[i].dur), ...u16(1000), 0, 0])));
          for (const p of ps) {
            if (p.tipo !== 'IDAT') continue;
            if (!i) partes.push(pedaco('IDAT', p.dados));
            else { const d = new Uint8Array(4 + p.dados.length); d.set(u32(seq++)); d.set(p.dados, 4); partes.push(pedaco('fdAT', d)); }
          }
        }
        partes.push(pedaco('IEND', new Uint8Array(0)));
        const reduziu = Math.max(nw, nh) > Math.max(w, h) * 1.25;
        self.postMessage({ id, animada: true, poster, anim: reduziu ? new Blob(partes, { type: 'image/png' }) : null });
      } catch (err) { self.postMessage({ id, erro: String((err && err.message) || err) }); }
    };
  }
  let w = null, seqId = 0; const pend = new Map(), fila = []; let ocupado = false;
  const trab = () => {
    if (w) return w;
    w = new Worker(URL.createObjectURL(new Blob(['(' + trabalhador.toString() + ')()'], { type: 'text/javascript' })));
    w.onmessage = (e) => { const r = pend.get(e.data.id); if (r) { pend.delete(e.data.id); r(e.data); } };
    return w;
  };
  // um trabalho por vez (cada GIF grande ocupa o worker por um tempo; em fila, nunca disputa CPU com ele mesmo)
  const pedir = (bytes, lado) => new Promise((ok) => { fila.push({ bytes, lado, ok }); girar(); });
  const girar = () => {
    if (ocupado || !fila.length) return;
    ocupado = true; const t = fila.shift(), id = ++seqId;
    pend.set(id, (r) => { ocupado = false; t.ok(r); girar(); });
    trab().postMessage({ id, bytes: t.bytes, lado: t.lado }, [t.bytes]);
  };

  // ---------- cabeçalho: só pega o arquivo inteiro se ele for animado ----------
  const ehAnimada = (b) => {
    if (b[0] === 0x47 && b[1] === 0x49) { let n = 0; for (let i = 0; i + 2 < b.length; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04 && ++n > 1) return true; return false; }
    if (b[0] === 0x52 && b[8] === 0x57) return b.length > 21 && String.fromCharCode(b[12], b[13], b[14], b[15]) === 'VP8X' && !!(b[20] & 0x02);
    if (b[0] === 0x89 && b[1] === 0x50) { for (let i = 8; i + 8 < Math.min(b.length, 4096); i++) if (b[i] === 0x61 && b[i + 1] === 0x63 && b[i + 2] === 0x54 && b[i + 3] === 0x4c) return true; return false; }
    return false;
  };
  const baixar = (url) => {
    let p = info.get(url);
    if (!p) {
      p = (async () => {
        try {
          const r = await fetch(url); if (!r.ok) return { animada: false };
          const buf = await r.arrayBuffer(); // (do cache do navegador: a imagem acabou de carregar)
          if (!ehAnimada(new Uint8Array(buf, 0, Math.min(buf.byteLength, 4 * 1048576)))) return { animada: false };
          return { animada: true, buf, versoes: new Map() };
        } catch (e) { return { animada: false }; } // (outro site sem CORS: fica como está)
      })();
      info.set(url, p);
      if (info.size > 400) info.delete(info.keys().next().value);
    }
    return p;
  };
  const versao = (dados, lado) => {
    let v = dados.versoes.get(lado);
    if (!v) {
      v = pedir(dados.buf.slice(0), lado).then((r) => {
        if (!r || !r.animada) return null;
        const poster = URL.createObjectURL(r.poster); nossos.add(poster);
        const anim = r.anim ? URL.createObjectURL(r.anim) : null; if (anim) nossos.add(anim);
        return { poster, anim };
      });
      dados.versoes.set(lado, v);
    }
    return v;
  };
  // lado (em pixels reais) que a imagem precisa para ficar nítida onde está (object-fit: cover usa o maior dos dois)
  const ladoPara = (img) => {
    const cw = img.clientWidth || img.width || 0, ch = img.clientHeight || img.height || 0, nw = img.naturalWidth, nh = img.naturalHeight;
    if (!nw || !nh) return 0;
    const dpr = Math.min(3, Math.max(1, devicePixelRatio || 1));
    const s = cw && ch ? Math.max(cw / nw, ch / nh) : cw ? cw / nw : 128 / Math.max(nw, nh);
    const precisa = Math.max(nw, nh) * s * dpr * 1.25; // (folga: reduzir até o pixel exato deixa o contorno mole)
    return BALDES.find((b) => b >= precisa) || BALDES[BALDES.length - 1];
  };

  const aplicar = (img) => {
    const e = estado.get(img); if (!e) return;
    const alvo = pausado() ? e.poster : e.anim || e.orig;
    if (alvo && img.getAttribute('src') !== alvo) img.src = alvo;
  };
  const processar = async (img) => {
    const src = img.currentSrc || img.src;
    if (!src || nossos.has(src) || img.srcset || img.dataset.leve === '1' || img.closest('[data-anim-original]')) return;
    const ant = estado.get(img); if (ant && ant.orig === src) return;
    const lado = ladoPara(img); if (!lado) return;
    const dados = await baixar(src);
    if (!dados.animada) return;
    const v = await versao(dados, lado);
    if (!v || !img.isConnected || (img.currentSrc || img.src) !== src) return;
    estado.set(img, { orig: src, anim: v.anim, poster: v.poster }); vivas.add(img);
    aplicar(img);
  };
  // todo "load" de imagem passa aqui (captura: o evento não sobe, mas desce pelo documento)
  document.addEventListener('load', (ev) => { const img = ev.target; if (img && img.tagName === 'IMG') processar(img); }, true);
  // a que já estava carregada quando este arquivo entrou
  const varrerJa = () => document.querySelectorAll('img').forEach((img) => { if (img.complete && img.naturalWidth) processar(img); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', varrerJa, { once: true }); else varrerJa();

  // pausa do app (fora da frente ou ocioso): todas mostram o primeiro quadro, parado
  let antes = pausado();
  new MutationObserver(() => {
    const p = pausado(); if (p === antes) return; antes = p;
    for (const img of vivas) { if (!img.isConnected) { vivas.delete(img); continue; } aplicar(img); }
  }).observe(root, { attributes: true, attributeFilter: ['data-pausado'] });

  if (A) A.gifLeve = { _info: info, _vivas: vivas };
})();
