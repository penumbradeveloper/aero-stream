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
      const { id, bytes, lado, w: ew, h: eh } = e.data;
      try {
        // (1.0.17) imagem PARADA grande: decodifica uma vez aqui, já no tamanho em que aparece (a página nunca abre a imagem inteira)
        if (ew) {
          const bmp = await createImageBitmap(new Blob([bytes]), { resizeWidth: ew, resizeHeight: eh, resizeQuality: 'high' });
          const cv = new OffscreenCanvas(ew, eh); cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
          self.postMessage({ id, leve: await cv.convertToBlob({ type: 'image/webp', quality: 0.92 }) }); return;
        }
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
  const pedir = (msg) => new Promise((ok) => { fila.push({ msg, ok }); girar(); });
  const girar = () => {
    if (ocupado || !fila.length) return;
    ocupado = true; const t = fila.shift(), id = ++seqId;
    pend.set(id, (r) => { ocupado = false; t.ok(r); girar(); });
    trab().postMessage({ id, ...t.msg }, [t.msg.bytes]);
  };

  // ---------- cabeçalho: só pega o arquivo inteiro se ele for animado ----------
  const ehAnimada = (b) => {
    if (b[0] === 0x47 && b[1] === 0x49) { let n = 0; for (let i = 0; i + 2 < b.length; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04 && ++n > 1) return true; return false; }
    if (b[0] === 0x52 && b[8] === 0x57) return b.length > 21 && String.fromCharCode(b[12], b[13], b[14], b[15]) === 'VP8X' && !!(b[20] & 0x02);
    if (b[0] === 0x89 && b[1] === 0x50) { for (let i = 8; i + 8 < Math.min(b.length, 4096); i++) if (b[i] === 0x61 && b[i + 1] === 0x63 && b[i + 2] === 0x54 && b[i + 3] === 0x4c) return true; return false; }
    return false;
  };
  const juntar = (l, tam) => { const o = new Uint8Array(tam); let p = 0; for (const x of l) { o.set(x, p); p += x.length; } return o; };
  const baixar = (url) => {
    let p = info.get(url);
    if (!p) {
      p = (async () => {
        try {
          // só o COMEÇO do arquivo decide (antes baixava a imagem inteira de novo, até uma foto JPEG de 5 MB, só para ver que não era animada)
          const r = await fetch(url); if (!r.ok || !r.body) return { animada: false };
          const leitor = r.body.getReader(), pedacos = []; let tam = 0, cab = null, gif = false;
          for (;;) {
            const { done, value } = await leitor.read(); if (done) break;
            pedacos.push(value); tam += value.length;
            if (!cab && tam >= 16) {
              const b = pedacos.length === 1 ? value : juntar(pedacos, tam);
              if (!(b[0] === 0x47 && b[1] === 0x49) && !(b[0] === 0x52 && b[8] === 0x57) && !(b[0] === 0x89 && b[1] === 0x50)) { leitor.cancel().catch(() => {}); return { animada: false }; } // JPEG, AVIF...: nunca anima aqui
              cab = true; gif = b[0] === 0x47;
            }
            // WebP e PNG dizem no cabeçalho se são animados; o GIF só no 2º quadro (que pode vir depois de um 1º quadro enorme): esse vai inteiro
            if (tam >= 4096 && !gif && !ehAnimada(juntar(pedacos, tam))) { leitor.cancel().catch(() => {}); return { animada: false }; }
          }
          const tudo = juntar(pedacos, tam);
          if (!ehAnimada(tudo.subarray(0, Math.min(tam, 4 * 1048576)))) return { animada: false };
          return { animada: true, buf: tudo.buffer, versoes: new Map() };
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
      v = pedir({ bytes: dados.buf.slice(0), lado }).then((r) => {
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
    return BALDES.find((b) => b >= precisa) || Math.ceil(precisa); // (maior que 768: o tamanho exato, para não borrar)
  };

  const aplicar = (img) => {
    const e = estado.get(img); if (!e) return;
    const alvo = pausado() ? e.poster : e.anim || e.orig;
    if (alvo && img.getAttribute('src') !== alvo) img.src = alvo;
  };
  // ---------- (1.0.17) imagens PARADAS grandes nas conversas ----------
  // Com muitas fotos e cartões de alta qualidade, o Chromium tinha de guardar cada uma decodificada no tamanho cheio (uma foto de 12 MP são
  // ~48 MB de memória de imagem); passando do limite dele, deixava de desenhar e sobrava só a moldura de vidro vazia. Agora cada imagem grande
  // de conversa (foto, grade, cartão de link, capa) vira, no trabalhador e uma por vez, uma cópia do tamanho em que aparece (com a densidade
  // da tela: fica igual de nítida). Abrir, baixar e copiar continuam usando a original (data-orig)
  const estaticas = new Map(); // original|lado -> Promise<blob: leve>
  const naConversa = (img) => !!img.closest('.cx-msgs, .gal-corpo, .busca-previa');
  const versaoParada = (src, lado, nw, nh) => {
    const k = src + '|' + lado;
    let v = estaticas.get(k);
    if (!v) {
      const s = lado / Math.max(nw, nh), w = Math.max(1, Math.round(nw * s)), h = Math.max(1, Math.round(nh * s));
      v = (async () => {
        const r = await fetch(src); if (!r.ok) return null;
        const res = await pedir({ bytes: await r.arrayBuffer(), w, h });
        if (!res || !res.leve) return null;
        const u = URL.createObjectURL(res.leve); nossos.add(u); return u;
      })().catch(() => null);
      estaticas.set(k, v);
      if (estaticas.size > 400) { // as mais antigas que não estão mais na tela saem da memória
        for (const [kk, pv] of estaticas) {
          if (estaticas.size <= 300) break;
          pv.then((u) => { if (u && !document.querySelector('[src="' + CSS.escape(u) + '"]')) { URL.revokeObjectURL(u); nossos.delete(u); } });
          estaticas.delete(kk);
        }
      }
    }
    return v;
  };
  const quadro = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const processar = async (img) => {
    const src = img.currentSrc || img.src;
    if (!src || nossos.has(src) || img.srcset || img.dataset.leve === '1' || img.closest('[data-anim-original]')) return;
    const ant = estado.get(img); if (ant && ant.orig === src) return;
    await quadro(); // o tamanho final na tela (o chat acerta a largura da foto logo depois de ela carregar)
    if (!img.isConnected || (img.currentSrc || img.src) !== src || img.dataset.leve === '1') return;
    const lado = ladoPara(img); if (!lado) return;
    const dados = await baixar(src);
    if (!dados.animada) {
      const nw = img.naturalWidth, nh = img.naturalHeight;
      if (!naConversa(img) || Math.max(nw, nh) < lado * 1.3 || nw * nh < 1000000) return; // pequena: o navegador dá conta
      const u = await versaoParada(src, lado, nw, nh);
      if (!u || !img.isConnected || (img.currentSrc || img.src) !== src) return;
      const pre = new Image(); pre.src = u; try { await pre.decode(); } catch (_) { return; }
      if (!img.isConnected || (img.currentSrc || img.src) !== src) return;
      img.dataset.orig = src; img.dataset.leve = '1'; img.src = u; // mesmo tamanho na tela: nada pula
      return;
    }
    const v = await versao(dados, lado);
    if (!v || !img.isConnected || (img.currentSrc || img.src) !== src) return;
    estado.set(img, { orig: src, anim: v.anim, poster: v.poster }); vivas.add(img);
    img.dataset.orig = src; // (a original: quem abre, copia ou importa usa ela; e o chat sabe que ela ainda está em uso e não a solta da memória)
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

  if (A) A.gifLeve = { _info: info, _vivas: vivas, _estaticas: estaticas };
})();
