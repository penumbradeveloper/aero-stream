// Aero Stream - MODO TALK: chamadas do Aero Talk (privado ou grupo de até 10), inspiradas no Skype clássico e com a cara do Aero.
// O MODO SALA (transmitir, jogar junto, muita gente) é outra coisa; a chamada não cria sala e a aba Transmitir fica livre.
//  - Quem liga toca o "telefone" dos outros (HTTP); quem atende avisa a conversa ("entrar") e quem já está na chamada manda a oferta.
//  - A negociação do WebRTC (oferta, resposta, ICE) passa pelo WebSocket do Hub; voz, câmera e tela vão direto (ou pelo TURN).
//  - Em grupo é uma malha: cada um liga direto com cada um.
//  - Três jeitos de ver: MAXIMIZADA (o "palco" azul do Skype: as pessoas lado a lado com o nome embaixo, você pequenininho no meio de
//    baixo e a barra de botões flutuando), JANELINHA (PiP, arrastável, para usar o app durante a chamada) e MINIMIZADA (uma pílula).
//  - Compartilhar a tela (com o mesmo seletor e o mesmo som por aplicativo da sala) e os MESMOS painéis de microfone e de som da sala:
//    o microfone passa pelo tratamento do app (supressão de ruído, sensibilidade, volume, dispositivo) e o som dos amigos pelo mesmo
//    caminho de áudio (volume geral, vozes, transmissões e a saída escolhida).
// Criado por Ryan Victtor.
(() => {
  'use strict';
  const A = window.Aero, h = A.h, T = A.T, API = A.api, H = A.hub;
  const CH = (A.chamada = { ativa: null });
  const novoId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  const eu = () => API.eu || {};
  const SEM_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; // (0.9.1) sem o "play" cinza do Android
  const nomeDe = (cod) => (A.talk && A.talk.nomeDe ? A.talk.nomeDe(cod) : cod);
  const pessoaDe = (cod) => (A.talk && A.talk.pessoaDe ? A.talk.pessoaDe(cod) : { codigo: cod, nome: cod });
  const conversa = (cid) => (A.talk && A.talk.conversas.find((c) => c.id === cid)) || null;
  const S = () => A.sala;

  // ---------- sons ----------
  let toque = null;
  const pararToque = () => { if (toque) { clearInterval(toque); toque = null; } if (A.extras) A.extras.pararToque(); };
  const tocar = (nome, ms) => { pararToque(); A.som.tocar(nome); toque = setInterval(() => A.som.tocar(nome), ms); };

  // ---------- estado da chamada ----------
  // ch = { cid, id, titulo, grupo, ice, mic (trilha), cam (trilha), tela (stream), mudo, pares: Map, saindo, inicio, ui, timers, modo }
  let ch = null;
  // (0.6.1) todo sinal leva a "sessão" (uma por vez que você entra na chamada): quem saiu e voltou é reconhecido na hora
  // (1.0.3) com a conexão do servidor caída (ela se refaz de tempos em tempos, e numa chamada longa isso sempre acontece) o sinal era jogado
  // fora calado: se era a oferta de mostrar a tela, a chamada ficava esperando uma resposta que nunca vinha (tela preta, e tudo o que mudava
  // depois esperava junto). Agora espera a conexão voltar e sai na ordem
  // (1.0.26) IP ESCONDIDO: a negociação (sdp) e os caminhos (c) levam os endereços de quem manda. Para quem também cifra (cx, vem no estado),
  // saem cifrados de ponta a ponta (cripto.js, cifrarPara): o servidor repassa um pacote fechado ("sx" no lugar do sdp, "cc" no lugar do c).
  // Tudo passa por uma fila só, para nada sair fora de ordem (a oferta antes dos caminhos dela)
  let filaCifra = Promise.resolve(), cifrando = 0;
  const sinal = (para, paraDev, dados) => {
    if (!ch) return;
    const meu = ch;
    const sens = para !== '*' && (dados.sdp != null || dados.c != null);
    const par = sens ? [...ch.pares.values()].find((p) => p.codigo === para && (!paraDev || p.dev === paraDev)) : null;
    const cifrar = !!(par && par.cx && !par.semCifra && A.cripto && A.cripto.cifrarPara);
    if (!cifrar && !cifrando) { mandarSinal(para, paraDev, dados, dados.sdp, meu); return; } // nada esperando na fila: sai na hora, como antes
    cifrando++;
    filaCifra = filaCifra.then(async () => {
      let d = dados;
      if (cifrar) {
        const env = await A.cripto.cifrarPara(para, dados.sdp != null ? dados.sdp : JSON.stringify(dados.c));
        if (env) { d = { ...dados }; if (dados.sdp != null) { delete d.sdp; d.sx = env; } else { delete d.c; d.cc = env; } }
      }
      mandarSinal(para, paraDev, d, dados.sdp, meu); // (a chamada pode ter acabado enquanto cifrava: o "sair" sai mesmo assim)
    }).catch((e) => A.log.aviso('chamada: sinal', e)).finally(() => { cifrando--; });
  };
  const mandarSinal = (para, paraDev, dados, sdp, de) => {
    const m = { tipo: 'cham-sinal', cid: de.cid, id: de.id, para, paraDev: paraDev || undefined, dados: { ...dados, s: de.sessao } };
    if (ch !== de) { if (H.ws && H.ws.readyState === 1) H.enviar(m); return; } // a chamada acabou: só o que já estava saindo (o "sair")
    if (sdp && sdp.length > 100000) A.log.aviso('chamada: negociação grande demais (' + sdp.length + ' bytes)'); // (1.0.26) o servidor repassa até 128 KB
    if (H.ws && H.ws.readyState === 1 && !(ch.filaSinal && ch.filaSinal.length)) { H.enviar(m); return; }
    (ch.filaSinal = ch.filaSinal || []).push({ m, em: Date.now() });
    if (ch.filaSinal.length > 300) ch.filaSinal.splice(0, ch.filaSinal.length - 300);
  };
  const soltarFilaSinal = () => {
    if (!ch || !ch.filaSinal || !ch.filaSinal.length || !H.ws || H.ws.readyState !== 1) return;
    const agora = Date.now();
    for (const { m, em } of ch.filaSinal.splice(0)) if (agora - em < 60000 && m.id === ch.id) H.enviar(m);
  };
  A.evt.on('hub:conectou', () => setTimeout(soltarFilaSinal, 300)); // (depois do "estado" que a conexão nova manda)
  // (1.0.21) A INTERNET VOLTOU NO MEIO DA CHAMADA: as conexões que morreram enquanto estava fora (fechadas, falhas ou caídas há mais de 10 s)
  // saem e este aparelho se anuncia de novo para todo mundo ("entrar"). Quem ainda estava ligado ignora; quem já tinha tirado esta pessoa da
  // chamada (mais de 2 min fora) cria uma conexão nova na hora. Antes, depois de 2 min sem internet, a pessoa voltava e ninguém se via mais
  A.evt.on('hub:conectou', () => setTimeout(() => {
    if (!ch || !ch.pronto || ch.saindo) return;
    let mortas = 0;
    for (const par of [...ch.pares.values()]) {
      const st = par.pc.connectionState;
      if (st === 'closed' || st === 'failed' || par.pc.signalingState === 'closed' || (par.caiuDesde && Date.now() - par.caiuDesde > 10000)) { removerPar(par, { semSom: true }); mortas++; }
    }
    if (!mortas && ch.pares.size && [...ch.pares.values()].every((p) => p.pc.connectionState === 'connected')) return; // nada caiu: a internet só piscou
    A.log.info('chamada: a internet voltou; anunciando de novo para todos (' + mortas + ' conexões mortas refeitas)');
    sinal('*', '', { t: 'entrar', ...meuEstado() });
    vigiarSozinho();
    // (1.0.27) atendi, a internet caiu antes de ligar com ninguém e, quando voltou, não tem ninguém: quem ligou desistiu enquanto eu estava
    // fora. Em vez de ficar sozinho numa chamada (e a pessoa ter que entrar de novo), toca de novo para ela, como o "Ligar"
    const meu = ch, at = ch.atendeu;
    if (at && !at.grupo && !ch.inicio && !ch.religou) meu.timers.push(setTimeout(() => {
      if (ch !== meu || ch.inicio || [...ch.pares.values()].some((p) => p.pc.connectionState === 'connected') || ch.outrosNoServidor) return;
      ch.religou = true; A.log.info('chamada: atendi sem internet e quem ligou já tinha saído; ligando de volta');
      ch.saindo = true; pintarTudo(); tocar('chamada-saida', 2600);
      avisarServidor('tocar', { video: at.video }).then((r) => { if (r && r.entrou && ch === meu) ch.id = r.entrou; }).catch(() => {});
      meu.timers.push(setTimeout(() => { if (ch === meu && !ch.inicio && !ch.pares.size && !ch.outrosNoServidor) { A.ui.toast(T('Ninguém atendeu.', 'Nobody answered.')); CH.desligar(); } }, 45000));
    }, 6000));
  }, 1200));
  const viva = (t) => (t && t.readyState === 'live' ? t : null);
  const minhas = () => ({ voz: viva(ch.mic), cam: viva(ch.cam), tela: ch.tela && !S().local.kms ? viva(ch.tela.getVideoTracks()[0]) : null, somTela: ch.tela ? viva(ch.tela.getAudioTracks()[0]) : null });
  // (1.0.0) o ajuste da câmera (espelhar, de cabeça para baixo, girar): quem mostra escolhe e todo mundo vê a imagem já corrigida
  const ajOk = (a) => ({ h: !!(a && a.h), v: !!(a && a.v), r: a && [90, 180, 270].includes(a.r) ? a.r : 0 });
  const ajCam = () => ajOk(A.cfg.v.camAjuste);
  // (1.0.3) o seu anel de fala e a moldura da câmera vão junto (poucos bytes, e só quando o estado é mandado): trocar no perfil muda na hora
  const meuEx = () => { const eu = A.api && A.api.eu; if (!A.extras || !eu) return undefined; const e = A.extras.extrasDe(eu.codigo); return e.an || e.mc ? { an: e.an, mc: e.mc } : 0; };
  const meuEstado = () => ({ cx: A.cripto && A.cripto.pronto && A.cripto.cifrarPara ? 1 : undefined, ex: meuEx(), aj: ajCam(), mudo: ch.mudo, surdo: S().volume <= 0 ? 1 : undefined, cam: !!viva(ch.cam), tela: !!ch.tela, cel: !!A.plat.celular, modo: ch.modoTela, cor: corOk((A.cfg.v.entrada || {}).cor), ms: ch.meuMs || undefined, msDc: 1, vendo: ch.tela ? quemVeMinha() : undefined }); // (1.0.0) msDc: o ms vai direto entre as pessoas (canal da chamada), sem passar pelo servidor
  // (1.0.25) quem está vendo a minha tela agora (cada um avisa; veja sala.js "v"). Vai junto no estado para todos verem o indicador
  const quemVeMinha = () => [...ch.pares.values()].filter((p) => p.pj && p.pj.vendo === true).map((p) => p.codigo);
  const corOk = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '');
  const avisarEstado = () => { sinal('*', '', { t: 'estado', ...meuEstado() }); };

  // o microfone passa pelo tratamento do app (o mesmo da sala). A chamada usa uma CÓPIA da trilha: mutar aqui não muta a sala.
  async function abrirMic() {
    try { const st = await A.mic.iniciar(); const t = st.getAudioTracks()[0]; return t ? t.clone() : null; }
    catch (e) { A.ui.toast(T('Não consegui usar o microfone: os outros não vão te ouvir.', 'Could not use the microphone: others will not hear you.'), { tipo: 'erro' }); return null; }
  }
  // (0.7.6) a câmera escolhida na setinha do botão da câmera (fica guardada); se ela não estiver mais ligada no PC, vai a padrão
  async function abrirCamera() { const t = await abrirCamera0(); if (t) t._aeroLocal = true; return t; } // (1.0.17) a minha câmera: a prévia para atrás do jogo (sala.js S.previas)
  async function abrirCamera0() {
    const base = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, id = A.cfg.v.camera;
    if (id) try { return (await navigator.mediaDevices.getUserMedia({ video: { ...base, deviceId: { exact: id } } })).getVideoTracks()[0]; } catch (_) { /* tenta a padrão */ }
    try { return (await navigator.mediaDevices.getUserMedia({ video: base })).getVideoTracks()[0]; }
    catch (e) { A.ui.toast(T('Não consegui usar a câmera.', 'Could not use the camera.'), { tipo: 'erro' }); return null; }
  }
  const largarMic = () => { const s = S(); if (!(s && s.ativa && s.local.mic)) A.mic.parar(); }; // a sala ainda usa? então fica

  function novoEstado(cid, id, titulo, grupo) {
    return { cid, id, titulo, grupo, sessao: Math.random().toString(36).slice(2, 10), ice: [], mic: null, cam: null, tela: null, mudo: false, pares: new Map(), saindo: false, inicio: 0, timers: [], pronto: false, fila: [], modo: 'max', modoTela: A.cfg.v.chamadaModo === 'jogo' ? 'jogo' : 'tela', superficie: '' };
  }
  async function prepararMidia(video) {
    try { ch.ice = await API.ice(); } catch (_) { ch.ice = []; }
    const meu = ch;
    const mic = await abrirMic(), cam = video && A.plat.camera ? await abrirCamera() : null;
    if (ch !== meu) { [mic, cam].forEach((t) => t && t.stop()); return false; }
    ch.mic = mic; ch.cam = cam;
    return true;
  }

  // o servidor sabe quem está na chamada da conversa (para "Chamada em andamento — Entrar" e para registrar no chat quanto durou)
  const avisarServidor = (acao, extra = {}, c = ch) => {
    if (!c) return Promise.resolve(null);
    if (acao === 'sair' || acao === 'cancelar') return sairNoServidor(c, acao);
    c.avisando = (c.avisando || 0) + 1;
    return API.req(`conv/${c.cid}/chamada`, { acao, id: c.id, dev: H.dev || '', ...extra }).then((r) => {
      c.noServidor = true;
      // (1.0.8) saiu da chamada enquanto o "entrar" ainda estava a caminho: o servidor acabou de pôr você nela. Sai de novo (antes ficava
      // uma chamada fantasma com você dentro, a faixa "Passar para este aparelho" e ninguém conseguia encerrar)
      if (c !== ch) sairNoServidor(c, 'sair');
      return r;
    }).finally(() => { c.avisando--; });
  };
  // (1.0.8) sair da chamada no servidor SEMPRE chega: sem internet na hora, tenta de novo (logo, quando a conexão volta e por até 3 minutos).
  // Antes um "sair" perdido deixava a chamada aberta para todo mundo, com você dentro
  const saidas = new Map(); // cid -> { c, acao, ate, t }
  function sairNoServidor(c, acao) {
    const k = c.cid + ':' + c.id;
    const v = saidas.get(k) || { c, acao, ate: Date.now() + 180000, n: 0 };
    v.acao = acao; saidas.set(k, v); clearTimeout(v.t);
    const tentar = () => API.req(`conv/${c.cid}/chamada`, { acao: v.acao, id: c.id, dev: H.dev || '' }, undefined, { ms: 8000 })
      .then((r) => { saidas.delete(k); clearTimeout(v.t); return r; })
      .catch((e) => {
        if (e && e.status && e.status !== 429 && e.status < 500) { saidas.delete(k); return null; } // o servidor respondeu (chamada já acabou etc.)
        if (Date.now() < v.ate && saidas.get(k) === v) { clearTimeout(v.t); v.t = setTimeout(tentar, Math.min(10000, 1000 * 2 ** Math.min(4, v.n++))); }
        return null;
      });
    return tentar();
  }
  A.evt.on('hub:conectou', () => { for (const v of saidas.values()) { clearTimeout(v.t); v.t = setTimeout(() => sairNoServidor(v.c, v.acao), 200); } });
  // (1.0.8) a faixa da conversa viu que o servidor acha que ESTE aparelho está numa chamada em que ele não está: avisa que saiu
  const fantasmas = new Map();
  CH.sairFantasma = (cid, id) => {
    if (ch && ch.cid === cid) return; const k = cid + ':' + id;
    if (Date.now() - (fantasmas.get(k) || 0) < 8000) return; fantasmas.set(k, Date.now());
    A.log.aviso('chamada: o servidor achava que este aparelho ainda estava na chamada; avisando que saiu');
    sairNoServidor({ cid, id }, 'sair');
  };
  CH.ativaId = () => (ch ? ch.id : null);
  CH.compartilhando = () => !!(ch && ch.tela);
  CH.chatVisivel = (cid) => !!(ch && ch.cid === cid && ch.modo === 'max' && ch.ui && ch.ui.chatAberto && ch.ui.chatAberto() && !document.hidden); // (0.7.0) o chat da conversa aberto dentro da chamada
  // (0.7.0) a tela que alguém está compartilhando (para a faixa da chamada no chat mostrar) e abrir ela em destaque
  CH.midiaTela = (codigo) => { if (!ch) return null; for (const par of ch.pares.values()) if (par.codigo === codigo && par.tela && par.midia && par.midia.tela) return par.midia.tela; return null; };
  CH.telaRemota = () => !!ch && [...ch.pares.values()].some((par) => par.tela);
  CH.focarTela = (codigo) => { if (!ch) return; for (const par of ch.pares.values()) if (par.codigo === codigo) { if (CH.focar) CH.focar(par.chave); return; } };

  // ---------- ligar ----------
  CH.ligar = async (c, video) => {
    if (ch && ch.cid === c.id) { CH.modo('max'); return; }
    if (ch) CH.desligar(); // (0.7.0) já estava em outra chamada: sai dela e liga para esta
    if (c.cham && c.cham.id) return CH.entrarNa(c, video, true); // já tem uma chamada acontecendo nesta conversa: entra nela
    ch = novoEstado(c.id, novoId(), A.talk.titulo(c), c.tipo === 'grupo');
    // (0.7.14) a chamada de voz de um grupo (um canal de voz) não toca o telefone de ninguém: quem quiser entra. Começa já "dentro", sem o
    // toque de chamando e sem o "Ninguém atendeu"
    const canalVoz = c.canal === 'voz';
    ch.saindo = !canalVoz;
    const meu = ch;
    if (!(await prepararMidia(video))) return;
    ch.pronto = true;
    montarJanela();
    if (!canalVoz) tocar('chamada-saida', 2600);
    let r;
    try { r = await avisarServidor('tocar', { video: !!video }); }
    catch (e) { A.ui.toast(e.message, { tipo: 'erro' }); encerrar(false); return; }
    if (r && r.entrou && ch === meu) { // alguém começou uma chamada nesta conversa um instante antes: entra nela
      pararToque(); ch.id = r.entrou; ch.saindo = false; if (tocando && tocando.cid === ch.cid) fecharTocando();
      sinal('*', '', { t: 'entrar', ...meuEstado() }); A.evt.emit('chamada:entrou', { cid: ch.cid }); A.evt.emit('talk:cham', { cid: ch.cid }); return;
    }
    A.evt.emit('chamada:entrou', { cid: c.id });
    if (canalVoz) { if (ch === meu) { A.som.tocar('cham-entrei'); vigiarSozinho(); } return; }
    // (1.0.8) só se ninguém atendeu MESMO: antes, se a conexão com quem atendeu estivesse caída na hora (internet oscilando), a chamada
    // inteira era desligada com "Ninguém atendeu" 45 s depois de ligar
    // (1.0.27) ...nem se a outra pessoa já atendeu no servidor e só a conexão entre vocês ainda não ligou (a internet dela caiu ao atender):
    // aí a chamada espera ela voltar (quem fica sozinho por 3 minutos sai, como sempre)
    const desistir = () => { if (ch !== meu || ch.pares.size || ch.inicio || (ch.anunciados && ch.anunciados.size)) return; if (ch.outrosNoServidor) { ch.saindo = false; pararToque(); vigiarSozinho(); return; } A.ui.toast(T('Ninguém atendeu.', 'Nobody answered.')); CH.desligar(); };
    ch.timers.push(setTimeout(desistir, 45000));
  };
  // entrar numa chamada que já está acontecendo (a faixa "Chamada em andamento — Entrar" do Aero Talk)
  CH.entrarNa = async (c, video = false, ligarSeAcabou = false) => {
    if (c && !c.cham) c = conversa(c.id) || c; // (1.0.8) a lista foi refeita: a chamada está na conversa nova
    if (!c || !c.cham) return;
    if (ch && ch.id === c.cham.id) { CH.modo('max'); return; }
    if (ch) CH.desligar();
    ch = novoEstado(c.id, c.cham.id, A.talk.titulo(c), c.tipo === 'grupo');
    if (!(await prepararMidia(!!video))) return;
    montarJanela();
    sinal('*', '', { t: 'entrar', ...meuEstado() });
    ch.pronto = true; ch.fila.splice(0).forEach(tratarSinal);
    const meu = ch;
    try { adotarId(meu, await avisarServidor('entrar')); }
    catch (e) {
      if (ch === meu) encerrar(false);
      // a chamada já tinha acabado (alguém caiu sem desligar e ela ficou aparecendo): some a faixa e, se era para ligar, liga de novo
      if (e.status === 409) { c.cham = null; A.evt.emit('talk:cham', { cid: c.id }); if (ligarSeAcabou && !ch) return CH.ligar(c, video); }
      A.ui.toast(e.message || String(e), { tipo: 'erro' }); return;
    }
    if (ch !== meu) return;
    A.som.tocar('cham-entrei'); A.evt.emit('chamada:entrou', { cid: c.id }); // (0.7.0) o som de entrar
    setTimeout(vigiarSozinho, 15000);
  };
  // (1.0.28) a minha chamada não tem ninguém ligado comigo (ninguém atendeu ou todo mundo caiu)
  const semNinguem = (c) => ![...c.pares.values()].some((p) => p.pc && p.pc.connectionState === 'connected');
  // (1.0.28) troca a minha chamada (morta) pela que está valendo no servidor nesta conversa, sem desligar nada no servidor (um "sair" da
  // antiga tiraria este aparelho da nova: o servidor tem uma chamada só por conversa)
  function juntarNaDoServidor(id, motivo) {
    const c = ch; if (!c || !id || c.id === id || !/^[a-z0-9]{8,24}$/.test(String(id))) return;
    A.log.info('chamada: ' + motivo + ' - entrando na chamada que está valendo');
    pararToque(); if (tocando && tocando.cid === c.cid) fecharTocando();
    for (const par of [...c.pares.values()]) removerPar(par, { semSom: true });
    c.id = id; c.saindo = false; c.fila = []; c.filaSinal = [];
    sinal('*', '', { t: 'entrar', ...meuEstado() });
    avisarServidor('entrar', {}, c).then((r) => adotarId(c, r)).catch((x) => A.log.aviso('chamada: entrar na chamada do servidor', x && x.message));
    A.evt.emit('chamada:entrou', { cid: c.cid }); A.evt.emit('talk:cham', { cid: c.cid });
  }
  CH._idVelho = () => { if (ch) ch.id = 'velho' + Math.random().toString(36).slice(2, 9); }; // (para os testes: a chamada fica dessincronizada)
  // (1.0.2) o servidor diz em qual chamada a pessoa entrou de verdade: se o app tinha um número velho (a chamada recomeçou enquanto a
  // faixa mostrava a antiga), passa a usar o certo e se apresenta de novo. Antes cada um ficava numa "chamada" e ninguém aparecia no meio
  function adotarId(c, r) {
    if (!c || c !== ch || !r || !r.entrou || r.entrou === c.id) return;
    c.id = r.entrou; c.saindo = false;
    sinal('*', '', { t: 'entrar', ...meuEstado() }); A.evt.emit('talk:cham', { cid: c.cid });
  }
  // o Hub reconectou (o aparelho ganhou outro id): continua na chamada com o id novo
  A.evt.on('hub:eu', () => {
    if (ch && ch.pronto && !ch.saindo) { const c = ch; avisarServidor('entrar', { retomar: true }).then((r) => adotarId(c, r)).catch(() => {}); }
    // (0.7.4) o sinal voltou: tenta já. (1.0.8) Também com quem tinha uma oferta presa (mandada com a conexão já morta): ela é desfeita e vai
    // uma nova. As ofertas que ficaram na fila para quem está caído saem dela (vai a nova no lugar)
    if (ch) {
      const caidos = new Set([...ch.pares.values()].filter((p) => p.caiuDesde || p.pc.connectionState !== 'connected').map((p) => p.codigo));
      if (ch.filaSinal && caidos.size) ch.filaSinal = ch.filaSinal.filter(({ m }) => !(caidos.has(m.para) && /^(oferta|ice|reconectar)$/.test(m.dados && m.dados.t)));
      for (const p of ch.pares.values()) if (caidos.has(p.codigo) && p.anunciado) refazerRota(p, true);
    }
  }); // (0.7.0) volta sem o aviso de "iniciou uma chamada"

  // ---------- o telefone tocando: um cartão no canto ----------
  let tocando = null; // { id, cid, el }
  // (1.0.11) o app do celular que tem a tela de chamada própria (toca e vibra com o app fechado e o celular bloqueado)
  const nativoToque = () => { const P = A.plat.apk && window.Capacitor && window.Capacitor.Plugins; return P && P.AeroNotif && P.AeroNotif.guardarToque ? P.AeroNotif : null; };
  const TOQUES_BASE = { novo: ['chamada-entrada', 3000], marimba: ['chamada-entrada-marimba', 3400], brisa: ['chamada-entrada-brisa', 4000] };
  // manda ao app do celular o toque escolhido (gerado aqui num arquivo): a tela de chamada toca o mesmo toque com o Aero fechado
  async function sincronizarToque() {
    const N = nativoToque(); if (!N) return;
    try {
      const X = A.extras, id = X ? X.toqueDe('') : '';
      let chave, b64, ext = 'wav';
      if (id === 'proprio') {
        const d = X.blobToqueProprio ? await X.blobToqueProprio() : null; if (!d) return;
        chave = 'p:' + d.size + ':' + (d.name || ''); if (chave === localStorage.getItem('aero-toque-nativo')) return;
        const t = d.type || ''; ext = /wav/.test(t) ? 'wav' : /ogg|opus/.test(t) ? 'ogg' : /mp4|m4a|aac/.test(t) ? 'm4a' : 'mp3';
        b64 = await new Promise((ok, falha) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = falha; r.readAsDataURL(d); });
      } else {
        const t = id && X.TOQUES.find((x) => x[0] === id), [nome, ms] = t ? ['toque-x-' + id, t[4]] : TOQUES_BASE[A.cfg.v.toque] || ['chamada-entrada-classico', 3000];
        chave = nome + ':' + ms; if (chave === localStorage.getItem('aero-toque-nativo')) return;
        b64 = await A.som.wav(nome, ms / 1000);
      }
      if (!b64) return;
      await N.guardarToque({ b64, ext });
      localStorage.setItem('aero-toque-nativo', chave);
    } catch (e) { A.log.aviso('toque do celular', e); }
  }
  if (A.plat.apk) { setTimeout(sincronizarToque, 6000); document.addEventListener('visibilitychange', () => { if (document.hidden) sincronizarToque(); }); }
  // "Atender" na tela de chamada do celular: o app abre e entra na chamada assim que ela aparecer (a lista de conversas chega logo depois)
  CH.atenderDeFora = async (cid) => {
    for (let i = 0; i < 48; i++) {
      if (ch && ch.cid === cid) return;
      if (tocando && tocando.cid === cid) return atender(tocando.ev, false).catch(() => {});
      const c = conversa(cid); if (c && c.cham) return CH.entrarNa(c, false);
      await new Promise((ok) => setTimeout(ok, 250));
    }
  };
  // (1.0.13) com o app do celular no fundo, a ligação que chegou pela conexão dele já abre a tela de chamada do celular (antes esperava o push
  // do Google, que chegava vários segundos depois); o push que chega depois não toca de novo
  function tocarNoCelular(e) {
    const N = nativoToque(); if (!N || !tocando || tocando.id !== e.id) return;
    tocando.nat = true;
    Promise.resolve(N.tocarChamada({ cid: e.cid, de: (e.de && e.de.nome) || 'Aero', cod: (e.de && e.de.codigo) || '', av: (e.de && e.de.av) || 0, g: e.grupo || '', ch: e.video ? 'v' : 'a' })).catch(() => {});
  }
  function fecharTocando() { if (tocando && tocando.nat) { const N = nativoToque(); if (N) Promise.resolve(N.pararChamada({ cid: tocando.cid })).catch(() => {}); } pararToque(); if (tocando && tocando.vib) { clearInterval(tocando.vib); try { navigator.vibrate(0); } catch (_) { /* ok */ } } if (tocando) { const e = tocando.el; tocando = null; e.classList.add('saindo'); setTimeout(() => e.remove(), A.aer && A.aer.tempoSaidaLigacao ? A.aer.tempoSaidaLigacao() : 380); A.evt.emit('talk:cham', { cid: e.dataset.cid }); } }
  // (0.5.9-6) com a conversa da chamada aberta, atender/recusar aparecem na faixa da chamada do chat e o cartão do meio some (ele ficava por
  // cima dos botões da faixa)
  CH.tocandoEm = (cid) => (tocando && tocando.cid === cid ? { video: tocando.ev.video, de: tocando.ev.de } : null);
  CH.atenderTocando = (video) => { if (tocando) return atender(tocando.ev, video); };
  CH.recusarTocando = () => { if (tocando) recusar(tocando.ev); };
  CH.ajustarToque = () => { if (!tocando) return; const p = document.querySelector('.tk-cham-palco[data-cid="' + tocando.cid + '"]:not([hidden])'); tocando.el.classList.toggle('escondida-no-chat', !!(p && p.getClientRects().length)); };
  A.evt.on('hub:chamada', (e) => {
    if ((ch && ch.id === e.id) || (tocando && tocando.id === e.id)) return;
    // (1.0.28) estou numa chamada MORTA desta conversa (ninguém ligado comigo; o servidor já não a tem) e a outra pessoa ligou: entro na
    // dela. Antes a ligação era ignorada aqui: não tocava, e cada um ficava sozinho na sua "chamada" até sair do app
    if (ch && ch.cid === e.cid && semNinguem(ch)) { juntarNaDoServidor(e.id, 'a outra pessoa ligou'); return; }
    // (0.6.9) os dois ligaram ao mesmo tempo nesta conversa: não toca (o servidor junta as duas numa chamada só, e a resposta do "ligar" já
    // diz em qual entrar). Antes tocava por cima da própria chamada e a tela da chamada ficava bugada até trocar de conversa
    if (ch && ch.cid === e.cid) return;
    if (tocando) fecharTocando();
    const U = A.ui, nome = nomeDe(e.de.codigo) || e.de.nome;
    const tocarAntigo = () => { if (A.cfg.v.toque === 'novo') tocar('chamada-entrada', 3000); else if (A.cfg.v.toque === 'marimba') tocar('chamada-entrada-marimba', 3400); else if (A.cfg.v.toque === 'brisa') tocar('chamada-entrada-brisa', 4000); else tocar('chamada-entrada-classico', 3000); }; // padrão: Vidro // o toque novo (ou o antigo, nas Configurações)
    // (1.0.0) os toques do Aero Bubble (o do amigo, o escolhido, o próprio); sem nenhum, o de antes
    const tocarSom = () => { const idx = A.extras ? A.extras.toqueDe(e.de.codigo) : ''; if (!idx) tocarAntigo(); else A.extras.tocarToque(idx, tocar).then((ok) => { if (!tocando || tocando.id !== e.id) { A.extras.pararToque(); pararToque(); } else if (!ok) tocarAntigo(); }); };
    const quieto = A.ui.naoPerturbe(e.de && e.de.codigo); // não perturbe: o cartão aparece, mas sem tocar
    // (1.0.11) com o app do celular no fundo, quem toca é a tela de chamada dele; o som daqui começa quando o app voltar para a tela
    const depois = !quieto && document.hidden && !!nativoToque();
    if (!quieto && !depois) tocarSom();
    const atenderCom = (video) => () => atender(e, video).catch((x) => U.toast(x.message || String(x), { tipo: 'erro' }));
    const el = h('div', { class: 'cham-toque vidro', role: 'alertdialog', 'aria-label': T('Chamada de ', 'Call from ') + nome },
      h('div', { class: 'cham-toque-av' }, h('div', { class: 'tocando-ondas' }, h('i'), h('i'), h('i')), U.avatar(e.de, 64)),
      h('div', { class: 'cresce' },
        h('b', {}, nome),
        h('div', { class: 'peq suave' }, (e.video ? T('Chamada de vídeo', 'Video call') : T('Chamada de voz', 'Voice call')) + (e.grupo ? ' · ' + e.grupo : '') + '…')),
      h('div', { class: 'cham-toque-botoes' },
        U.btn('', { icone: 'desligarTel', tipo: 'perigo', redondo: true, titulo: T('Recusar', 'Decline'), onclick: () => recusar(e) }),
        U.btn('', { icone: 'telefone', tipo: 'ok', redondo: true, titulo: T('Atender com voz', 'Answer with voice'), onclick: atenderCom(false) }),
        e.video && A.plat.camera ? U.btn('', { icone: 'video', tipo: 'ok', redondo: true, titulo: T('Atender com vídeo', 'Answer with video'), onclick: atenderCom(true) }) : null));
    el.dataset.cid = e.cid;
    // (1.0.0) o cartão de ligação de quem liga (Donator e Supporter): a imagem atrás do aviso
    const clV = A.extras ? A.extras.extrasDe(e.de.codigo).clV : 0;
    if (clV) { el.classList.add('com-cartao'); el.prepend(h('div', { class: 'cham-toque-cartao', 'aria-hidden': 'true', estilo: { 'background-image': `url("${A.extras.urlLigacao(e.de.codigo, clV)}")` } })); }
    if (A.aer && A.aer.vestirLigacao) A.aer.vestirLigacao(el); // (1.0.0) a tela de ligação da skin (imagens e animação)
    tocando = { id: e.id, cid: e.cid, el, ev: e, depois: depois ? tocarSom : null, quieto, tocarSom };
    if (depois) tocarNoCelular(e);
    // (1.0.11) no celular, vibra a cada poucos segundos enquanto toca
    if (!quieto && (A.plat.apk || A.plat.celular) && navigator.vibrate) { const vibrar = () => { if (!document.hidden) try { navigator.vibrate([700, 350, 700]); } catch (_) { /* ok */ } }; vibrar(); tocando.vib = setInterval(vibrar, 3200); }
    document.body.append(el);
    A.ui.arrastar(el, el, { chave: 'toque' }); // (0.6.0) dá para arrastar o cartão para onde quiser (fica lembrado)
    A.evt.emit('talk:cham', { cid: e.cid }); CH.ajustarToque();
    if (document.hidden && window.Notification && Notification.permission === 'granted') {
      try { const n = new Notification(nome, { body: e.video ? T('Chamada de vídeo no Aero Talk', 'Aero Talk video call') : T('Chamada de voz no Aero Talk', 'Aero Talk voice call'), tag: 'aero-chamada', requireInteraction: true }); n.onclick = () => { window.focus(); n.close(); }; } catch (_) { /* sem notificação */ }
    }
    setTimeout(() => { const b = el.querySelector('.btn.ok'); if (b && document.documentElement.dataset.entrada === 'pad') b.focus(); }, 300);
    setTimeout(() => { if (tocando && tocando.id === e.id) fecharTocando(); }, 45000);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && tocando && tocando.depois) { const f = tocando.depois; tocando.depois = null; tocando.nat = false; f(); }
    // (1.0.13) saiu do app (ou bloqueou a tela) enquanto toca: quem toca passa a ser a tela de chamada do celular, e o som daqui volta junto com o app
    else if (document.hidden && tocando && !tocando.quieto && !tocando.nat && nativoToque()) { pararToque(); tocando.depois = tocando.tocarSom; tocarNoCelular(tocando.ev); }
  });
  function recusar(e) { fecharTocando(); A.som.tocar('chamada-fim'); API.req(`conv/${e.cid}/chamada`, { acao: 'recusar', id: e.id }).catch(() => {}); }
  async function atender(e, video) {
    fecharTocando();
    if (ch) CH.desligar();
    const c = conversa(e.cid);
    ch = novoEstado(e.cid, e.id, c ? A.talk.titulo(c) : nomeDe(e.de.codigo), !!e.grupo);
    if (!(await prepararMidia(video))) return;
    montarJanela();
    sinal('*', '', { t: 'entrar', ...meuEstado() });
    ch.pronto = true; ch.fila.splice(0).forEach(tratarSinal); // o que chegou enquanto o microfone abria
    const meu = ch; meu.atendeu = { cid: e.cid, grupo: !!e.grupo, video: !!video };
    // (1.0.27) o "entrei" ao servidor SEMPRE chega: o adaptador de rede de quem atende pode cair justo nessa hora (alguns desligam ao entrar
    // na call). Antes, sem internet na hora, ele ficava numa chamada que o servidor não conhecia; quem ligou dizia "Ninguém atendeu" e
    // saía, e ele ficava sozinho. Agora tenta de novo (cada vez mais espaçado, por até 2 min) enquanto continuar nessa chamada
    const ate = Date.now() + 120000; let n = 0;
    const entrar = () => avisarServidor('entrar').then((r) => adotarId(meu, r)).catch((x) => {
      // (1.0.2) a chamada acabou enquanto tocava: em vez de ficar sozinho numa chamada que não existe, liga de volta
      if (x && x.status === 409 && ch === meu) { encerrar(false); const c2 = conversa(e.cid); if (c2) { c2.cham = null; CH.ligar(c2, video); } return; }
      if (ch === meu && !meu.noServidor && !(x && x.status && x.status < 500 && x.status !== 429) && Date.now() < ate) { if (!n) A.log.aviso('chamada: o servidor não recebeu que atendi (sem internet?); tentando de novo'); meu.timers.push(setTimeout(entrar, Math.min(8000, 1000 * 2 ** Math.min(3, n++)))); }
    });
    entrar();
    A.evt.emit('chamada:entrou', { cid: e.cid }); A.som.tocar('cham-entrei');
  }
  A.evt.on('hub:chamada-fim', (e) => { if (tocando && tocando.id === e.id) { fecharTocando(); A.ui.toast(T('Chamada perdida de ', 'Missed call from ') + (conversa(e.cid) ? A.talk.titulo(conversa(e.cid)) : '?')); } });
  A.evt.on('hub:chamada-recusada', (e) => {
    if (e.de && e.de.codigo === eu().codigo) { if (tocando && tocando.id === e.id) fecharTocando(); return; } // recusei em outro aparelho
    if (!ch || ch.id !== e.id) return;
    A.ui.toast((nomeDe(e.de.codigo) || e.de.nome) + T(' recusou a chamada.', ' declined the call.'), { ms: 3500 });
    if (!ch.grupo && !ch.pares.size) encerrar(false);
  });

  // ---------- a negociação ----------
  A.evt.on('hub:cham-sinal', (e) => {
    const d = e.dados || {};
    if (!ch || ch.id !== e.id) {
      // atendi em outro aparelho meu: este para de tocar
      if (tocando && tocando.id === e.id && e.de === eu().codigo && d.t === 'entrar') { fecharTocando(); A.ui.toast(T('Chamada atendida em outro aparelho.', 'Call answered on another device.')); }
      return;
    }
    if (!ch.pronto) { ch.fila.push(e); return; }
    tratarSinal(e);
  });
  // um sinal de cada vez, na ordem em que chegaram (senão uma oferta pode ser aplicada no meio da criação de outra)
  let cadeia = Promise.resolve();
  function tratarSinal(e) { cadeia = cadeia.then(() => processar(e)).catch((x) => A.log.aviso('chamada', x)); }
  async function processar(e) {
    const d = e.dados || {};
    if (!ch || ch.id !== e.id) return;
    // (0.6.9) a chamada é UMA por conta (por aparelho): sinal da própria conta é de uma cópia velha deste app (reiniciou e a antiga ainda não
    // tinha fechado) e não vira ninguém na tela. Era o "eu aparecendo duas vezes" depois de reiniciar o app e voltar para a chamada
    if (eu() && e.de === eu().codigo) return;
    // (1.0.26) sinal cifrado de ponta a ponta: abre aqui. Não abriu (chave trocada, conta trancada neste aparelho): pede para mandar sem cifra
    if (d.sx != null || d.cc != null) {
      const t = A.cripto && A.cripto.abrirDe ? await A.cripto.abrirDe(e.de, d.sx != null ? d.sx : d.cc) : null;
      if (t == null) { A.log.aviso('chamada: não abriu o sinal cifrado de', e.de, '- pedindo sem cifra'); sinal(e.de, e.deDev, { t: 'semCifra' }); return; }
      if (d.sx != null) d.sdp = t; else { try { d.c = JSON.parse(t); } catch (_) { return; } }
    }
    const chave = e.de + '/' + e.deDev;
    let par = ch.pares.get(chave);
    if (par && par.caiuDesde && !par.sinalAposQueda) par.sinalAposQueda = Date.now(); // (1.0.8) o sinal dele voltou: dá um tempo para o caminho refeito pegar
    // (0.6.1) a pessoa saiu e voltou (e o aviso de saída se perdeu): a conexão antiga, com o som dela, sai antes de tudo. Antes o "entrar"
    // novo era ignorado e a conexão velha se misturava com a nova: imagem toda quebrada e áudio robótico e estourado (tocando dobrado)
    if (par && d.s && par.sessao && d.s !== par.sessao) { if (d.t !== 'entrar' && d.t !== 'oferta') return; removerPar(par, { semSom: true }); par = null; }
    if (d.t === 'entrar') {
      // (0.8.4) o som de "entrou" toca quando a pessoa entra, sem esperar a conexão ficar pronta (com a internet ruim de quem entrou, a primeira
      // conexão demorava ou caía e o som só saía na segunda). Quem refaz a conexão (já estava na chamada) não toca de novo
      if (!ch.anunciados) ch.anunciados = new Set();
      if (!ch.anunciados.has(e.de)) { ch.anunciados.add(e.de); A.som.tocar(A.extras ? A.extras.somEntrou(e.de) : 'cham-entrou'); }
      // a oferta dele já chegou (cruzou com o "entrar"): seguimos com ela. (0.7.4) Mas se a conexão com ele está caída, o "entrar" é ele
      // refazendo a conexão do zero: a velha sai e começa uma nova (antes era ignorado e os dois ficavam presos numa conexão morta)
      // (1.0.19) "relay": o outro lado não conseguiu a direta comigo; a conexão nova vai pelo retransmissor dos dois lados
      if (d.relay && API.turn) (ch.relayPara = ch.relayPara || new Set()).add(e.de);
      // (1.0.19) um "refazer" sempre vale: do lado de lá a conexão já foi jogada fora (antes, se a daqui tinha menos de 15 s, era ignorado e
      // os dois ficavam esperando uma oferta que não vinha)
      if (par && !d.refazer && !(par.caiuDesde || Date.now() - par.criado > 15000)) return;
      // (1.0.8) "refazer": do lado de lá a conexão já foi jogada fora; a daqui, mesmo parecendo ligada, não leva a lugar nenhum
      if (par && par.pc.connectionState === 'connected' && !d.refazer) return;
      if (par) { removerPar(par, { semSom: true }); par = null; }
      par = criarPar(e, d); await ofertar(par);
    } else if (d.t === 'oferta') {
      if (par && d.pc && par.remotoPc) {
        if (d.pc < par.remotoPc) return; // de uma conexão que o outro lado já jogou fora
        if (d.pc > par.remotoPc && par.pc.remoteDescription) { removerPar(par, { semSom: true }); par = criarPar(e, d); } // o outro lado refez a conexão: a daqui também
      }
      // as duas pontas mandaram oferta ao mesmo tempo: a de chave menor cede (joga a dela fora e responde a outra)
      if (par && par.pc.signalingState === 'have-local-offer') {
        if ((eu().codigo + '/' + H.dev) > par.chave) return;
        if (par.pc.currentRemoteDescription) {
          // (1.0.2) no MEIO da chamada (mostrar a tela, ligar a câmera, trocar o formato): cede só a própria oferta (rollback) e responde a
          // dele; a minha mudança vai numa oferta logo depois. Antes a conexão inteira era jogada fora e uma nova respondia uma oferta que não
          // era para ela: a tela ficava preta ou congelada até reiniciar a chamada
          await par.pc.setLocalDescription({ type: 'rollback' }); par.refazerOferta = true;
        } else {
          const guardados = par.ice; removerPar(par, { semSom: true }); par = null;
          par = criarPar(e, d); par.ice.push(...guardados);
        }
      }
      if (!par) par = criarPar(e, d);
      if (d.pc) par.remotoPc = d.pc;
      lerEstado(par, d);
      await par.pc.setRemoteDescription({ type: 'offer', sdp: somDaTela(d.sdp) });
      ligarTrilhas(par);
      A.codec.enxugarPc(par.pc); await par.pc.setLocalDescription(await par.pc.createAnswer());
      sinal(e.de, e.deDev, { t: 'resposta', sdp: par.pc.localDescription.sdp, pc: par.pcId, para: d.pc || 0 });
      await soltarIce(par);
      if (par.refazerOferta) { par.refazerOferta = false; renegociar(par); }
    } else if (d.t === 'resposta' && par) {
      if (par.pc.signalingState !== 'have-local-offer') return; // (1.0.2) resposta de uma oferta que já foi desfeita (as duas cruzaram)
      if (d.para && d.para !== par.pcId) return; // (1.0.26) resposta a uma conexão daqui que já foi jogada fora
      if (d.pc) par.remotoPc = d.pc;
      await par.pc.setRemoteDescription({ type: 'answer', sdp: somDaTela(d.sdp) });
      clearTimeout(par.ofertaT); par.ofertaSemResposta = 0;
      await soltarIce(par);
      if (par.refazerOferta) { par.refazerOferta = false; renegociar(par); }
    } else if (d.t === 'ice' && par) {
      if (d.pc && par.remotoPc && d.pc < par.remotoPc) return; // (1.0.26) caminho de uma conexão velha do lado de lá
      if (par.pc.remoteDescription) await par.pc.addIceCandidate(d.c).catch(() => {}); else par.ice.push(d.c);
    } else if (d.t === 'sair' && par) {
      // como no Discord: quem saiu sai; a chamada continua para quem ficou (ela só acaba quando o último sair). Sozinho por 10 min: sai.
      removerPar(par);
      if (!ch.pares.size && !ch.saindo) {
        A.ui.toast(nomeDe(par.codigo) + T(' saiu da chamada. Você continua nela; se ninguém voltar em 3 minutos, ela fecha.', ' left the call. You are still in it; if nobody comes back in 3 minutes, it closes.'), { ms: 4500 });
        vigiarSozinho();
      }
    } else if (d.t === 'reconectar' && par) { // (0.7.4) do lado de lá a conexão caiu: refaz o caminho (ICE) daqui
      // (1.0.8) a conexão daqui já fechou (o navegador a matou sem avisar): não há caminho para refazer, então pede uma conexão nova
      if (par.pc.signalingState === 'closed' || par.pc.connectionState === 'closed') { refazerPar(par); return; }
      if (par.pc.connectionState !== 'connected' && par.pc.signalingState === 'stable') await ofertar(par, true);
    } else if (d.t === 'semCifra' && par) { // o outro lado não abriu o que mandei cifrado: daqui em diante vai como antes, e o caminho é refeito
      if (!par.semCifra) { par.semCifra = true; A.log.aviso('chamada: sinais sem cifra com', par.codigo); refazerRota(par, true); }
    } else if (d.t === 'direta' && par) { if (d.ok) viraDireta(par); else aceitarDireta(par); } // (1.0.19) o outro lado puxou a volta para a direta
    else if (d.t === 'estado' && par) { lerEstado(par, d); pintarTudo(); }
    else if (d.t === 'ms' && par) msDoPar(par, d.v);
    else if (d.t === 'quadro' && par) mandarQuadro(par, d.papel === 'cam' ? 'cam' : 'tela'); // (0.6.1) a imagem quebrou do lado de lá: um quadro inteiro
    else if (d.t === 'verde' && par && par.pj) S().sinalDaChamada(par.pj, { verde: 1 });
    else if (d.t === 'telaPreta' && par && minhaTela() && Date.now() - (par.refezTela || 0) > 20000) { par.refezTela = Date.now(); A.log.aviso('tela da chamada: sem imagem para', par.codigo, '- refazendo o envio'); desligarTelaJogo(par); if (ligarTelaJogo(par)) renegociar(par); }
    else if (d.t === 'jogo' && par && par.pj) S().sinalDaChamada(par.pj, d.d);
  }
  // (0.8.7) o ms que a própria pessoa mediu da internet dela: aparece na janelinha dela
  const msDoPar = (par, v) => { v = Math.round(+v); par.ms = Number.isFinite(v) && v > 0 && v < 10000 ? v : 0; pintarMsPar(par); };
  const nivelMs = (v) => (!v ? '' : v < 90 ? 'bom' : v < 200 ? 'medio' : 'ruim');
  const pintarMsPar = (par) => { const e = par.tile && par.tile.querySelector('.cham-tile-ms'); if (!e) return; const t = par.ms ? par.ms + ' ms' : ''; if (e.textContent !== t) e.textContent = t; e.dataset.nivel = nivelMs(par.ms); e.title = par.ms ? T('Conexão de ', 'Connection of ') + nomeDe(par.codigo) + ': ' + par.ms + ' ms' : ''; };
  const lerEstado = (par, d) => {
    if (d.cx !== undefined) par.cx = !!d.cx;
    if (d.ex !== undefined && A.extras && A.extras.extraVivo) { const k = JSON.stringify(d.ex); if (k !== par.exK) { par.exK = k; A.extras.extraVivo(par.codigo, d.ex || {}); remarcar(par.codigo); } } // quem ainda não manda (1.0.2) fica com o do perfil
    if (d.ms !== undefined) msDoPar(par, d.ms);
    if (d.msDc) par.msDc = true;
    if (d.cel !== undefined) par.cel = !!d.cel;
    par.aj = ajOk(d.aj);
    par.assistem = Array.isArray(d.vendo) ? d.vendo.filter((x) => typeof x === 'string' && x.length < 40).slice(0, 32) : null; // (1.0.25) quem vê a tela dessa pessoa
    if (!!d.mudo !== !!par.mudo) par.mudoDesde = d.mudo ? Date.now() : 0;
    par.mudo = !!d.mudo; par.surdo = !!d.surdo; par.cam = !!d.cam; par.tela = !!d.tela; if (par.tela && !par.telaDesde) par.telaDesde = Date.now(); if (!par.tela) par.telaDesde = 0; A.evt.emit('chamada:tela', par.tela);
    const eraJogo = par.modo === 'jogo';
    par.modo = d.modo === 'jogo' ? 'jogo' : 'tela'; par.cor = corOk(d.cor); sujarCtl();
    if (eraJogo !== (par.modo === 'jogo')) atrasoTela(par);
    acertarJogo(par);
    if (meuCtlCh && meuCtlCh.dono === par.chave && !(par.tela && par.modo === 'jogo')) fimMeuCtl(false); // parou de compartilhar no modo jogo: o meu controle acaba
  };

  // (0.7.6) a folga para segurar a imagem: no modo jogo quase nenhuma (cada milissegundo é atraso no controle, como na sala); fora dele,
  // ~0,1 s (dá tempo do pacote perdido chegar de novo antes de a imagem ser montada)
  function atrasoTela(par) {
    for (const tr of par.pc.getTransceivers()) {
      if (!tr.receiver || !tr.receiver.track || tr.receiver.track.kind !== 'video') continue;
      const r = tr.receiver, papel = papelDe(par.pc, tr);
      // (1.0.0) a tela: a mesma regra da sala (S.folgaTela): mínimo só para quem controla; quem só assiste ganha folga, como um vídeo
      const ctl = !!(meuCtlCh && meuCtlCh.dono === par.chave && meuCtlCh.st !== 'pedindo');
      const ms = papel === 'tela' ? S().folgaTela(par.modo === 'jogo', ctl) : 90;
      try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = ms; } catch (_) { /* navegador sem suporte */ }
      try { if ('playoutDelayHint' in r) r.playoutDelayHint = papel === 'tela' ? ms / 1000 : null; } catch (_) { /* idem */ }
    }
  }

  // (0.7.6) A TELA É A DA SALA: enquanto eu ou essa pessoa compartilhamos, ela também é um "peer" da sala (sala.js): a captura (direta da placa,
  // no modo jogo no Linux), a taxa, o tamanho por internet e por PC e o codificador por pessoa são o mesmo código, e não uma cópia
  // (0.7.10) nos dois modos: a tela normal da chamada tinha conta própria (1080p30, 540p com pouca taxa) e não sabia se o PC de quem assiste dava conta
  const minhaTela = () => !!(ch && ch.tela), minhaTelaJogo = () => minhaTela() && ch.modoTela === 'jogo';
  // (1.0.26) a janela que eu transmito minimizou (Windows, kms.js): avisa quem está na chamada, repetindo a cada 4 s enquanto durar (quem
  // assiste apaga sozinho em 10 s se parar de chegar)
  let tMin = null;
  const avisarMin = () => { if (!ch || !minhaTela()) return; const txt = JSON.stringify({ t: 'telaMin', v: !!(A.kms && A.kms.minimizada) }); for (const par of ch.pares.values()) enviarCtl(par.chave, txt); };
  A.evt.on('kms:minimizada', (v) => { clearInterval(tMin); tMin = null; avisarMin(); if (v) tMin = setInterval(() => { if (!(A.kms && A.kms.minimizada) || !ch) { clearInterval(tMin); tMin = null; } else avisarMin(); }, 4000); });
  function acertarJogo(par) {
    const quer = minhaTela() || par.tela;
    if (quer && !par.pj) {
      par.pj = S().novoPeerChamada('ch:' + par.chave, par.pc, {
        sinal: (d) => sinal(par.codigo, par.dev, { t: 'jogo', d }),
        aoVp8: () => irVp8(par),
        aoBase: () => { A.codec.preferir(par.tr.tela, { pref: 'h264-base', soH264: true, soBase: true }); renegociar(par); },
        telaStream: () => par.midia.tela,
        aoPlaca: () => { A.codec.preferir(par.tr.tela, { pref: A.gpu.codecAtual(), soH264: A.gpu.usaPlaca() }); renegociar(par); },
      });
    } else if (!quer && par.pj) soltarJogo(par);
  }
  function soltarJogo(par) {
    if (!par.pj) return;
    desligarTelaJogo(par); S().peersChamada.delete(par.pj.id); par.pj = null;
  }
  // (1.0.3) pela mesma fila dos sinais: mostrar a tela no instante em que chegava uma oferta do outro lado fazia as duas se atropelarem (uma
  // falhava calada e a tela não ia)
  function renegociar(par) {
    cadeia = cadeia.then(async () => {
      if (!ch || ch.pares.get(par.chave) !== par) return;
      if (par.pc.signalingState === 'stable') await ofertar(par); else par.refazerOferta = true;
    }).catch((e) => A.log.aviso('chamada: renegociar', e));
  }
  // a minha tela no modo jogo entra nessa conexão como entra numa sala (na ordem: formato, transformação da placa, qualidade)
  function ligarTelaJogo(par) {
    const tr = par.tr && par.tr.tela; if (!tr || !minhaTela()) return false;
    acertarJogo(par);
    const pe = par.pj;
    // a captura direta entra como numa sala: um envio novo, que já nasce com a transformação (num envio já aberto ela não pega e sairia o quadrinho)
    if (S().local.kms && A.kms) { if (!par.trJogo) par.trJogo = par.pc.addTransceiver(ch.tela.getVideoTracks()[0], { direction: 'sendonly' }); A.kms.prepararSender(par.trJogo.sender, par.trJogo); }
    else A.codec.preferir(tr, { pref: pe.codecForcado || A.gpu.codecAtual(), soH264: pe.codecForcado !== 'vp8' && A.gpu.usaPlaca(), soBase: pe.codecForcado === 'h264-base' });
    pe.senders.set('tela', (par.trJogo || tr).sender); S().aplicarQualidadePeer(pe);
    return true;
  }
  function desligarTelaJogo(par) {
    const pe = par.pj, tr = par.tr && par.tr.tela; if (!pe || !tr || !pe.senders.size) return;
    pe.senders.delete('tela');
    if (par.trJogo) { if (A.kms) A.kms.soltarSender(par.trJogo.sender); try { par.trJogo.stop(); } catch (_) { /* ok */ } par.trJogo = null; }
    preferirTela(tr);
  }

  // As trilhas de cada conexão, sempre nesta ordem: áudio = [voz, som da tela]; vídeo = [câmera, tela].
  // Tudo existe desde o começo (vazio quando desligado): ligar câmera ou tela no meio da chamada não precisa renegociar.
  const ordemVideo = (pc, tr) => pc.getTransceivers().filter((x) => x.receiver.track && x.receiver.track.kind === 'video').indexOf(tr);
  const papelDe = (pc, tr) => { const k = tr.receiver.track.kind; const i = pc.getTransceivers().filter((x) => x.receiver.track && x.receiver.track.kind === k).indexOf(tr); return k === 'audio' ? (i === 0 ? 'voz' : 'somTela') : (i === 0 ? 'cam' : 'tela'); };

  // (0.6.0) sozinho na chamada por 3 minutos: sai sozinho (vale para quem ficou sozinho, não derruba ninguém)
  function vigiarSozinho() {
    if (!ch) return; clearTimeout(ch.sozinhoT);
    if (ch.pares.size || ch.saindo) return;
    // (1.0.21) sem internet, "sozinho" é só porque a internet caiu: não sai da chamada; confere de novo depois (quando voltar, volta para todos)
    const meu = ch; ch.sozinhoT = setTimeout(() => { if (ch === meu && !ch.pares.size && !H.pronto) { vigiarSozinho(); return; } if (ch === meu && !ch.pares.size) { A.ui.toast(T('Você ficou sozinho na chamada por 3 minutos: saí dela.', 'You were alone in the call for 3 minutes: left it.')); CH.desligar(); } }, 3 * 60000);
  }
  CH._vigiarSozinho = vigiarSozinho;
  // (1.0.3) para o relatório de diagnóstico: a tela que eu mando e a que eu recebo de cada pessoa (codificador, quadros, se está preta/parada)
  CH.diag = async () => {
    if (!ch) return null;
    const trilha = (t) => { if (!t) return null; let st = {}; try { st = t.getSettings(); } catch (_) { /* ok */ } return { estado: t.readyState, mudo: t.muted, l: st.width, a: st.height, fps: st.frameRate && Math.round(st.frameRate), sup: st.displaySurface }; };
    const vt = ch.tela && ch.tela.getVideoTracks ? ch.tela.getVideoTracks()[0] : null;
    const r = { modo: ch.modoTela, minhaTela: trilha(vt), superficie: ch.superficie || '', direta: A.kms && A.kms.ativa() ? { ...(A.kms.info() || {}), transformacao: A.kms._est || null } : null, placa: A.gpu && A.gpu.codecAtual ? A.gpu.codecAtual() : '', pares: [] };
    let n = 0;
    for (const par of ch.pares.values()) {
      const o = { quem: 'pessoa ' + (++n), con: par.pc.connectionState + '/' + par.pc.iceConnectionState + '/' + par.pc.signalingState, tela: par.tela, modo: par.modo, sai: [], chega: [] };
      try {
        const st = await par.pc.getStats();
        st.forEach((x) => {
          if (x.kind !== 'video') return;
          if (x.type === 'outbound-rtp') o.sai.push({ enc: x.encoderImplementation, q: x.framesEncoded, env: x.framesSent, l: x.frameWidth, a: x.frameHeight, fps: x.framesPerSecond, lim: x.qualityLimitationReason, pli: x.pliCount, kbps: x.targetBitrate && Math.round(x.targetBitrate / 1000) });
          if (x.type === 'inbound-rtp') o.chega.push({ dec: x.decoderImplementation, rec: x.framesReceived, dec2: x.framesDecoded, perd: x.framesDropped, l: x.frameWidth, a: x.frameHeight, fps: x.framesPerSecond, congel: x.freezeCount, pli: x.pliCount, pacPerd: x.packetsLost });
        });
      } catch (_) { /* ok */ }
      r.pares.push(o);
    }
    return r;
  };
  CH._pares = () => (ch ? [...ch.pares.values()].map((p) => ({ chave: p.chave, sessao: p.sessao, estado: p.pc.connectionState, som: Object.keys(p.som || {}).length, folga: p.folgaVoz || 0, relay: !!p.relay, politica: p.pc.getConfiguration().iceTransportPolicy, camKbps: (() => { try { const e = p.tr.cam.sender.getParameters().encodings[0]; return e.maxBitrate / 1000; } catch (_) { return 0; } })() })) : []); // para os testes
  CH._pararTela = () => pararTela(); // (para os testes)
  // (0.9.6) o som da tela (o 2º áudio da conexão) vai em estéreo e com qualidade de música, como era na sala; o microfone continua igual
  const somDaTela = (sdp) => {
    const sec = String(sdp || '').split(/\r?\n(?=m=)/).filter((s) => s.startsWith('m=audio'))[1];
    const mid = sec && (/\r?\na=mid:(\S+)/.exec(sec) || [])[1];
    return telaComecaNitida(mid && S() && S()._somMusica ? S()._somMusica(sdp, [mid]) : sdp);
  };
  // (1.0.17) a tela da chamada começa NÍTIDA, como na sala: sem isto o WebRTC começava em ~0,3 Mb/s e subia devagar, e nesse começo a
  // imagem ficava borrada e pequena. Só nas seções de TELA (a 1ª seção de vídeo é a câmera, que tem teto próprio) e só a taxa de partida:
  // se a internet não aguentar, o controle de congestionamento desce sozinho
  const TELA_INICIO_KBPS = 6000;
  // (1.0.26) e com PISO, como na sala (metade da partida): a partida só vale quando a conexão nasce. Quem liga a tela no meio da chamada (a
  // conexão já estava só com a voz e a estimativa tinha caído) começava em ~0,3 Mb/s e a imagem levava ~3 s para chegar a 60 quadros/s
  const TELA_PISO_KBPS = 3000;
  const telaComecaNitida = (sdp) => {
    const secs = String(sdp || '').split(/\r?\n(?=m=)/); let nVideo = 0;
    return secs.map((sec) => {
      if (!sec.startsWith('m=video') || nVideo++ === 0) return sec;
      const pts = new Set(); for (const m of sec.matchAll(/\na=rtpmap:(\d+) (H264|VP8|VP9|AV1|H265)\/90000/gi)) pts.add(m[1]);
      const linhas = sec.split(/\r?\n/), saida = [];
      for (const l of linhas) {
        const f = /^a=fmtp:(\d+) /.exec(l);
        if (f && pts.has(f[1]) && !/x-google-start-bitrate/.test(l)) { saida.push(l + ';x-google-start-bitrate=' + TELA_INICIO_KBPS + (/x-google-min-bitrate/.test(l) ? '' : ';x-google-min-bitrate=' + TELA_PISO_KBPS)); continue; }
        saida.push(l);
        const r = /^a=rtpmap:(\d+) /.exec(l);
        if (r && pts.has(r[1]) && !linhas.some((x) => x.startsWith('a=fmtp:' + r[1] + ' '))) saida.push('a=fmtp:' + r[1] + ' x-google-start-bitrate=' + TELA_INICIO_KBPS + ';x-google-min-bitrate=' + TELA_PISO_KBPS);
      }
      return saida.join('\r\n');
    }).join('\r\n');
  };
  CH._telaComecaNitida = telaComecaNitida; // (para os testes)
  // (1.0.17) DIRETO (P2P) primeiro, como na sala: a imagem e a voz vão de um PC para o outro, sem dar a volta pelo retransmissor (TURN).
  // Pelo TURN tudo passava por um servidor no meio: mais atraso, e a estimativa de banda ficava baixa mesmo com as duas internets boas (a
  // qualidade caía sem motivo). O TURN continua na lista: quando a rede não deixa a conexão direta (CGNAT, firewall de empresa/escola), o
  // próprio ICE usa ele sozinho. Só vai direto para o TURN quem já falhou com essa pessoa nesta chamada (refazerPar).
  // (Na conexão direta, quem está na chamada com você consegue ver o seu IP, como em qualquer chamada P2P.)
  const usarRelay = (codigo) => !!(API.turn && ch && ch.relayPara && ch.relayPara.has(codigo));
  // (1.0.26) cada conexão tem um número (sempre maior que o da anterior), que vai junto com as ofertas, respostas e caminhos (ICE). Quando uma
  // pessoa volta de uma queda, a conexão com ela é refeita do zero dos dois lados, mas o que a conexão VELHA tinha mandado (um "refazer o
  // caminho" que saiu antes) ainda chegava depois e se misturava com a nova: "the order of m-lines doesn't match" e a pessoa ficava sem a
  // tela de quem transmite. Agora o que é da conexão velha é ignorado, e uma oferta de uma conexão mais nova do lado de lá refaz a daqui.
  // Quem tem uma versão antiga não manda o número: tudo segue como antes
  let ultPcId = 0; const novoPcId = () => (ultPcId = Math.max(ultPcId + 1, Date.now()));
  // (1.0.26, transmissão nova, passo 5) PORTA NO ROTEADOR (só no app do PC): a porta UDP que esta conexão já usa (o caminho "host" da rede de
  // casa) é aberta no roteador (UPnP/NAT-PMP/PCP, porta-roteador.js) e o endereço de fora vai como mais um caminho, cifrado como os outros.
  // Em casas com o NAT "difícil" a outra pessoa chega direto, sem o servidor de reserva. Uma por conexão; refeito o caminho com outra porta,
  // a velha fecha; a pessoa saiu, fecha
  function portaNoRoteador(par, c) {
    const P = window.aero && window.aero.porta;
    if (!P || c.type !== 'host' || c.protocol !== 'udp' || (c.component && c.component !== 'rtp') || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(c.address || '') || par.portaPedida === c.port) return;
    const velha = par.portaAberta; par.portaPedida = c.port; par.portaAberta = 0;
    if (velha) P.fechar(velha).catch(() => {});
    const porta = c.port, local = c.address, j = c.toJSON();
    P.abrir(porta, local).then((r) => {
      if (!r || !r.ok) return;
      if (!ch || ch.pares.get(par.chave) !== par || par.pc.signalingState === 'closed' || par.portaPedida !== porta) { P.fechar(porta).catch(() => {}); return; }
      par.portaAberta = porta;
      const cand = 'candidate:' + (1e8 + Math.floor(Math.random() * 9e8)) + ' 1 udp 1677729535 ' + r.ip + ' ' + r.porta + ' typ srflx raddr ' + local + ' rport ' + porta + ' generation 0' + (j.usernameFragment ? ' ufrag ' + j.usernameFragment : '');
      sinal(par.codigo, par.dev, { t: 'ice', c: { candidate: cand, sdpMid: j.sdpMid, sdpMLineIndex: j.sdpMLineIndex, usernameFragment: j.usernameFragment }, pc: par.pcId });
    }).catch(() => {});
  }
  function criarPar(e, d) {
    // (0.6.0) UMA conexão por pessoa: se ela saiu e voltou (e o aviso de saída se perdeu), a conexão antiga sai e fica só a nova
    for (const p of [...ch.pares.values()]) if (p.codigo === e.de && p.chave !== e.de + '/' + e.deDev) removerPar(p, { semSom: true });
    const relay = usarRelay(e.de);
    const pc = new RTCPeerConnection({ iceServers: ch.ice, bundlePolicy: 'max-bundle', iceTransportPolicy: relay ? 'relay' : 'all' });
    const par = { relay, chave: e.de + '/' + e.deDev, codigo: e.de, dev: e.deDev, sessao: d.s || '', cel: !!d.cel, mbps: 0, limpo: 0, pc, ice: [], mudo: !!d.mudo, mudoDesde: d.mudo ? Date.now() : 0, cam: !!d.cam, tela: !!d.tela, telaDesde: d.tela ? Date.now() : 0, tr: {}, midia: {}, tile: null, nivel: 0, rtt: 0, cx: !!d.cx };
    if (par.cx && A.cripto && A.cripto.prepararPara) A.cripto.prepararPara([e.de]); // (1.0.26) a chave dele já fica pronta para a 1ª oferta
    par.modo = d.modo === 'jogo' ? 'jogo' : 'tela'; par.cor = corOk(d.cor);
    ch.pares.set(par.chave, par); par.criado = Date.now(); par.pcId = novoPcId();
    // (0.6.9) quem não conectou em 25 s sai da lista (antes só saía quem caiu DEPOIS de conectar; quem nunca conectou ficava na tela para sempre)
    // (1.0.19) a conexão DIRETA não pegou em 7 s (rede que não deixa: CGNAT, firewall, Wi-Fi de condomínio): refaz pelo retransmissor (TURN),
    // nos dois lados. Na 1.0.17/1.0.18 a pessoa só saía da tela aos 25 s e ninguém tentava de novo: era o "meus amigos não aparecem na call"
    const semRelay = !relay && API.turn;
    par.conectarT = setTimeout(() => {
      if (!ch || ch.pares.get(par.chave) !== par || pc.connectionState === 'connected') return;
      if (semRelay) { A.log.aviso('chamada: a conexão direta com', par.codigo, 'não pegou: indo pelo retransmissor'); refazerPar(par); return; }
      removerPar(par); vigiarSozinho();
    }, semRelay ? 7000 : 25000);
    pc.onicecandidate = (ev) => { if (ev.candidate) { sinal(par.codigo, par.dev, { t: 'ice', c: ev.candidate.toJSON(), pc: par.pcId }); portaNoRoteador(par, ev.candidate); } };
    pc.ontrack = (ev) => {
      const papel = papelDe(pc, ev.transceiver);
      const st = new MediaStream([ev.track]);
      // (0.7.6) a tela da captura direta chega num envio à parte (veja ligarTelaJogo); quando ela acaba, volta a valer o de sempre
      // (0.7.8) a volta é sempre para a trilha de sempre: guardar "a anterior" podia devolver uma já encerrada (trocar de modo com a tela ligada
      // emenda um envio no outro), e a trilha de sempre não pode cobrir a da captura direta (nos dois casos, tela preta)
      if (papel === 'voz') par.rxVoz = ev.receiver; // (1.0.3) o nível que chega no próprio áudio (bolinha verde de quem fala)
      // (1.0.26) qual é a tela de sempre e qual é a do modo jogo vem da ORDEM (a de sempre é o 2º vídeo; a do modo jogo vem depois). Antes vinha
      // de par.tr.tela, que quem RESPONDE só marca depois (ligarTrilhas): numa conexão refeita com a tela já ligada, a do modo jogo chegava
      // na oferta e não era reconhecida (a imagem não voltava para quem tinha caído e o pedido de quadro inteiro ia para a trilha errada)
      const jogo = papel === 'tela' && ordemVideo(pc, ev.transceiver) >= 2;
      if (papel === 'tela' && !jogo) par.telaBase = st;
      // (1.0.26) negociação pequena: a tela do modo jogo que chegou de lá é sempre H.264; a próxima oferta DAQUI (refazer o caminho) não repete
      // os ~17 formatos do navegador nela (os outros vídeos que vieram de lá ganham a lista enxuta antes de cada oferta: enxugarPc)
      if (jogo) A.codec.preferir(ev.transceiver, { pref: 'h264-alto', soH264: true });
      if (jogo) {
        par.rxJogo = ev.transceiver;
        ev.track.addEventListener('ended', () => { if (par.rxJogo !== ev.transceiver) return; par.rxJogo = null; par.midia.tela = par.telaBase || null; pintarTudo(); });
      }
      if (!(papel === 'tela' && par.rxJogo && ev.transceiver !== par.rxJogo)) par.midia[papel] = st;
      // (0.6.1) vídeo da chamada: um pouco mais de folga para segurar a imagem (~0,1 s). Dá tempo do pacote perdido chegar de novo antes de
      // a imagem ser montada, e ela não quebra a cada perdinha (no celular e no Wi-Fi é o que mais acontece)
      if (ev.track.kind === 'video') atrasoTela(par);
      if (papel === 'tela' && A.receptor) A.receptor.ligar(ev.receiver, st); // (1.0.5) com o decodificador próprio ligado, a tela nova já nasce nele
      // (1.0.9) no PC com Linux a câmera também passa pelo worker do receptor: com a decodificação pela placa ligada (perfis.js), um H.264 que
      // não passa por ele (a câmera de um iPhone pelo site) ficaria preto. O worker deixa o VP8 passar como está
      else if (papel === 'cam' && A.receptor && ev.track.kind === 'video' && /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)) A.receptor.ligar(ev.receiver, st);
      if (papel === 'voz' || papel === 'somTela') ligarSom(par, papel, st);
      pintarTudo();
    };
    pc.onconnectionstatechange = () => {
      if (!ch || !ch.pares.has(par.chave)) return;
      if (pc.connectionState === 'connected') {
        clearTimeout(par.conectarT); clearTimeout(par.caiuT); clearInterval(par.reT); par.reT = 0;
        if (par.caiuDesde) {
          A.log.info('chamada: reconectou com', par.codigo, 'em', Math.round((Date.now() - par.caiuDesde) / 1000) + ' s');
          // (1.0.7) a tela de quem compartilha volta na hora: pede um quadro inteiro já (sem ele a imagem ficava parada até o próximo)
          if (par.tela) setTimeout(() => { if (ch && ch.pares.get(par.chave) === par) { par.pediuQuadro = Date.now(); pedirQuadro(par, 'tela', par.rxJogo || (par.tr && par.tr.tela)); } }, 250);
        }
        par.caiuDesde = 0; par.refez = false; par.sinalAposQueda = 0;
        if (par.relay) agendarDireta(par, DIRETA_PRIMEIRA_MS);
        if (ch.saindo) { ch.saindo = false; pararToque(); }
        if (!par.anunciado) { par.anunciado = true; if (!ch.anunciados) ch.anunciados = new Set(); if (!ch.anunciados.has(par.codigo)) { ch.anunciados.add(par.codigo); A.som.tocar(A.extras ? A.extras.somEntrou(par.codigo) : 'cham-entrou'); } } // (0.7.0) outra pessoa entrou
        if (!ch.inicio) ch.inicio = Date.now();
        clearTimeout(ch.sozinhoT);
      }
      if ((pc.connectionState === 'disconnected' || pc.connectionState === 'failed') && par.anunciado) recuperar(par);
      // (1.0.19) a direta falhou antes de ligar: vai já pelo retransmissor (sem esperar os 7 s)
      else if (pc.connectionState === 'failed' && !par.anunciado && semRelay) { clearTimeout(par.conectarT); A.log.aviso('chamada: a conexão direta com', par.codigo, 'falhou: indo pelo retransmissor'); refazerPar(par); return; }
      pintarTudo();
    };
    // (0.7.6) os canais do modo jogo (combinados dos dois lados, sem negociação: quem tem uma versão antiga só não usa): 'ctl' confiável
    // (pedidos, cliques, teclas) e 'ctl-r' sem retransmissão (movimento do mouse e controles: o atrasado já não serve)
    try {
      par.dc = pc.createDataChannel('ctl', { negotiated: true, id: 11 });
      par.dcR = pc.createDataChannel('ctl-r', { negotiated: true, id: 12, ordered: false, maxRetransmits: 0 });
      for (const c of [par.dc, par.dcR]) c.onmessage = (ev) => aoDadoCtl(par, ev.data);
      par.dc.onopen = () => { if (ch && ch.pares.get(par.chave) === par && ctlDeMim.size) difundirCtl(par); };
    } catch (_) { /* navegador sem canais de dados */ }
    par.camEl = h('video', { autoplay: true, playsinline: true, poster: SEM_POSTER }); par.camEl.muted = true;
    if (ch.ui) ch.ui.pessoas.append(tilePar(par));
    sujarCtl();
    return par;
  }
  // (0.7.4) A CONEXÃO CAIU (internet piscou, Wi-Fi trocou, o roteador mudou o caminho): antes, depois de 20 s a pessoa saía da chamada e só
  // um dos lados tentava refazer, e só quando o Chromium já tinha desistido (mais de 20 s). Era o "paro de ouvir ele e ele some da call".
  // Agora: em 2 s refaz o caminho (ICE) pelos dois lados, de novo a cada 5 s; com 12 s caída, refaz a conexão do zero; a pessoa só sai da lista
  // depois de 2 minutos sem voltar (ou quando ela sai de verdade: aí chega o aviso "sair")
  function recuperar(par) {
    if (par.caiuDesde) return;
    par.caiuDesde = Date.now();
    A.log.aviso('chamada: a conexão com', par.codigo, 'caiu (' + par.pc.connectionState + '): reconectando');
    const tentar = () => {
      if (!ch || ch.pares.get(par.chave) !== par || par.pc.connectionState === 'connected') { clearInterval(par.reT); par.reT = 0; return; }
      const t = Date.now() - par.caiuDesde;
      if (t > 120000) { clearInterval(par.reT); par.reT = 0; removerPar(par); vigiarSozinho(); return; }
      // (1.0.8) refazer do zero tira a pessoa da tela até a conexão nova ficar pronta. Só vale quando dá para falar com ela (o sinal dela chegou
      // depois da queda e a conexão com o servidor está de pé). Sem isso a pessoa ficava sumida da chamada (e você para ela) enquanto a
      // internet oscilava; agora ela continua na tela, "reconectando", e volta na hora em que a internet voltar
      if (t > 10000 && !par.refez && H.pronto && par.sinalAposQueda && Date.now() - par.sinalAposQueda > 8000) { refazerPar(par); return; }
      if (t > 3000 && !H.pronto) return;
      if (par.pc.signalingState === 'stable') ofertar(par, true).catch(() => {});
      sinal(par.codigo, par.dev, { t: 'reconectar' }); // o outro lado também tenta (quem conseguir primeiro, vale)
    };
    // (1.0.7) começa na hora e tenta a cada 3 s (antes 2 s parado e depois a cada 5 s)
    if (H.conferir) H.conferir(); // (1.0.8) a conexão com o servidor também pode ter morrido: confere já (é por ela que a chamada se refaz)
    clearTimeout(par.caiuT); par.caiuT = setTimeout(tentar, 150);
    clearInterval(par.reT); par.reT = setInterval(tentar, 3000);
  }
  // refaz a conexão do zero com essa pessoa: a velha fecha e o "entrar" pede ao outro lado uma conexão nova (o som e a imagem voltam sozinhos)
  function refazerPar(par, { relay = true } = {}) {
    clearInterval(par.reT); par.reT = 0;
    A.log.aviso('chamada: refazendo a conexão com', par.codigo, 'do zero');
    const { codigo, dev } = par;
    if (relay && API.turn) (ch.relayPara = ch.relayPara || new Set()).add(codigo); // a direta não deu: a conexão nova vai pelo retransmissor
    removerPar(par, { semSom: true });
    sinal(codigo, dev, { t: 'entrar', refazer: 1, ...(ch.relayPara && ch.relayPara.has(codigo) ? { relay: 1 } : {}), ...meuEstado() });
    vigiarSozinho();
  }
  // (1.0.19) DE VOLTA PARA A DIRETA: indo pelo retransmissor, a chamada tenta de novo a conexão direta (P2P) de tempos em tempos (20 s depois
  // de conectar, depois a cada 2 min). Só um dos lados puxa (o de chave menor, para as ofertas não se cruzarem): os dois passam a aceitar a
  // direta e refazem o caminho (ICE). O retransmissor continua na lista, então o caminho velho segue até o novo ficar pronto e, se a direta
  // ainda não der, ele continua pelo retransmissor sem cair. Quando o caminho escolhido não é mais o retransmissor, volta a ser P2P
  const DIRETA_PRIMEIRA_MS = 20000, DIRETA_DE_NOVO_MS = 120000;
  function agendarDireta(par, ms) {
    clearTimeout(par.diretaT);
    if (!ch || (eu().codigo + '/' + H.dev) > par.chave) return; // o outro lado é quem puxa
    par.diretaT = setTimeout(() => tentarDireta(par).catch(() => {}), ms);
  }
  async function caminhoDireto(pc) {
    const st = await pc.getStats(); let par = null;
    st.forEach((x) => { if (x.type === 'transport' && x.selectedCandidatePairId) par = st.get(x.selectedCandidatePairId); });
    if (!par) st.forEach((x) => { if (!par && x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded') par = x; });
    if (!par) return null;
    const l = st.get(par.localCandidateId), r = st.get(par.remoteCandidateId);
    return !!(l && r && l.candidateType !== 'relay' && r.candidateType !== 'relay');
  }
  async function tentarDireta(par) {
    if (!ch || ch.pares.get(par.chave) !== par || !par.relay || par.pc.connectionState !== 'connected') return;
    if (par.pc.signalingState !== 'stable' || !H.pronto) { agendarDireta(par, 10000); return; }
    aceitarDireta(par);
    sinal(par.codigo, par.dev, { t: 'direta' });
    cadeia = cadeia.then(async () => { if (ch && ch.pares.get(par.chave) === par && par.pc.signalingState === 'stable') await ofertar(par, true); }).catch(() => {});
    setTimeout(() => conferirDireta(par).catch(() => {}), 10000);
  }
  function aceitarDireta(par) {
    try { par.pc.setConfiguration({ ...par.pc.getConfiguration(), iceTransportPolicy: 'all' }); } catch (_) { /* fica como está */ }
    par.tentouDireta = true;
  }
  async function conferirDireta(par) {
    if (!ch || ch.pares.get(par.chave) !== par || !par.relay) return;
    const direto = par.pc.connectionState === 'connected' && (await caminhoDireto(par.pc));
    if (direto) { viraDireta(par); sinal(par.codigo, par.dev, { t: 'direta', ok: 1 }); }
    else agendarDireta(par, DIRETA_DE_NOVO_MS);
  }
  function viraDireta(par) {
    if (!par.relay) return;
    par.relay = false; if (ch.relayPara) ch.relayPara.delete(par.codigo);
    A.log.info('chamada: voltou para a conexão direta (P2P) com', par.codigo);
  }
  CH._tentarDireta = (chave) => { const p = ch && ch.pares.get(chave); return p ? tentarDireta(p) : null; };
  // (1.0.7) a voz parou de chegar com a conexão ainda "ligada" (a internet oscilou, o celular trocou de antena ou de Wi-Fi): o navegador só
  // percebe depois de 5 a 10 s, e era esse o "a voz trava e volta uns 5 s depois". A voz chega sempre (~50 pacotes por segundo, até com o
  // microfone mudo), então 2 s sem nenhum pacote já é queda: refaz o caminho na hora (o caminho velho segue valendo até o novo ficar pronto)
  // (1.0.17) ...mas só quando o CAMINHO parou: "bytes" é tudo o que chega pela conexão (voz, relatórios, testes do ICE). Se a voz parou e o
  // resto continua chegando, o caminho está vivo (o microfone do outro lado sumiu, por exemplo) e refazê-lo só cortava o som de novo a cada 6 s
  function vozParada(par, aud, bytes) {
    if (aud < 0 || !par.anunciado) return;
    const caminhoParado = !(bytes > 0) || (par.bytesAnt != null && bytes === par.bytesAnt);
    par.bytesAnt = bytes;
    par.audParado = par.audAnt != null && aud === par.audAnt && aud > 0 && caminhoParado ? (par.audParado || 0) + 1 : 0;
    par.audAnt = aud;
    if (par.audParado < 2 || par.caiuDesde || Date.now() - (par.reinicioRapido || 0) < 6000) return;
    par.reinicioRapido = Date.now();
    A.log.aviso('chamada: a voz de', par.codigo, 'parou de chegar: refazendo o caminho');
    refazerRota(par);
  }
  // (1.0.8) refazer o caminho (ICE) passa pela MESMA fila das ofertas e respostas: na 1.0.7 ele ofertava por fora, ao mesmo tempo que a tela
  // que começava a ser mostrada renegociava, e as duas ofertas se atropelavam (o mesmo problema que a fila resolveu na 1.0.3)
  function refazerRota(par, desfazer) {
    cadeia = cadeia.then(async () => {
      if (!ch || ch.pares.get(par.chave) !== par) return;
      if (desfazer && par.pc.signalingState === 'have-local-offer' && par.pc.currentRemoteDescription) await par.pc.setLocalDescription({ type: 'rollback' });
      if (par.pc.signalingState === 'stable') await ofertar(par, true);
    }).catch((e) => A.log.aviso('chamada: refazer o caminho', e));
    sinal(par.codigo, par.dev, { t: 'reconectar' });
  }
  // (1.0.7) a rede do aparelho mudou (Wi-Fi <-> dados, voltou a internet): o caminho velho morreu. Refaz já, sem esperar o navegador notar
  const redeMudou = () => {
    if (!ch) return;
    for (const par of ch.pares.values()) {
      if (!par.anunciado || Date.now() - (par.reinicioRapido || 0) < 2500) continue;
      par.reinicioRapido = Date.now();
      refazerRota(par);
    }
  };
  addEventListener('online', () => setTimeout(redeMudou, 300));
  // (1.0.8) o "change" da conexão dispara também quando só a ESTIMATIVA de velocidade ou de atraso muda, e começar a mostrar a tela mexe
  // nela: a 1.0.7 refazia o caminho de todo mundo a cada oscilação, justamente ao compartilhar. Agora só quando o TIPO de rede muda de
  // verdade (Wi-Fi <-> dados, no celular; o PC não informa o tipo, então ali vale só o "online" acima e a voz parada)
  try {
    const cx = navigator.connection; let tipoAnt = cx && cx.type;
    if (cx && cx.addEventListener) cx.addEventListener('change', () => { const tp = cx.type; if (!tp || tp === tipoAnt) return; tipoAnt = tp; setTimeout(redeMudou, 300); });
  } catch (_) { /* ok */ }
  CH._recuperar = recuperar; CH._paresReais = () => (ch ? [...ch.pares.values()] : []); CH._removerPar = (p) => removerPar(p, { semSom: true }); CH._folgaVoz = folgaVoz; // para os testes

  // o som dos amigos vai pelo mesmo caminho da sala (volume geral, vozes, transmissões e saída escolhida)
  // (0.8.7) Música junto: tocar a música de uma conversa durante a chamada deixa a chamada muda SÓ para você (o ganho de cada pessoa
  // aqui, no seu aparelho; nada muda para os outros nem no que você manda)
  let surdoMusica = false;
  const surdoEm = (s) => { if (!s || !s.gain) return; if (surdoMusica) { if (s._antes == null) s._antes = s.gain.gain.value; s.gain.gain.value = 0; } else if (s._antes != null) { s.gain.gain.value = s._antes; s._antes = null; } };
  CH.surdoMusica = (on) => { surdoMusica = !!on; if (ch) for (const par of ch.pares.values()) for (const s of Object.values(par.som || {})) surdoEm(s); };
  function ligarSom(par, papel, st) {
    if (par.som && par.som[papel]) par.som[papel].parar();
    par.som = par.som || {};
    const s = S() && S().audioExterno ? S().audioExterno(st, { tela: papel === 'somTela', codigo: par.codigo }) : null;
    if (s) { par.som[papel] = s; surdoEm(s); return; }
    const el = new Audio(); el.srcObject = st; el.play().catch(() => {}); // sem Web Audio: toca direto
    par.som[papel] = { medidor: null, parar: () => { el.srcObject = null; } };
  }
  async function ofertar(par, reiniciar) {
    par.ofertante = true;
    if (!par.tr.voz) {
      const m = minhas();
      par.tr.voz = par.pc.addTransceiver(m.voz || 'audio', { direction: 'sendrecv' }); A.codec.somRobusto(par.tr.voz);
      par.tr.cam = par.pc.addTransceiver(m.cam || 'video', { direction: 'sendrecv' });
      A.codec.enxugarTr(par.tr.cam); // (1.0.26) negociação pequena
      par.tr.tela = par.pc.addTransceiver(m.tela || 'video', { direction: 'sendrecv' });
      preferirTela(par.tr.tela);
      par.tr.somTela = par.pc.addTransceiver(m.somTela || 'audio', { direction: 'sendrecv' }); A.codec.somRobusto(par.tr.somTela);
      ligarTelaJogo(par);
    }
    A.codec.enxugarPc(par.pc); // (1.0.26) negociação pequena
    await par.pc.setLocalDescription(await par.pc.createOffer(reiniciar ? { iceRestart: true } : undefined));
    sinal(par.codigo, par.dev, { t: 'oferta', sdp: par.pc.localDescription.sdp, pc: par.pcId, ...meuEstado() });
    vigiarOferta(par);
  }
  // (1.0.3) a resposta não veio (a oferta ou a resposta se perdeu no caminho): desfaz a oferta e manda de novo. Antes a conexão ficava parada
  // esperando para sempre e a tela que alguém começava a mostrar ficava preta até reiniciar a chamada
  function vigiarOferta(par) {
    clearTimeout(par.ofertaT);
    const sdp = par.pc.localDescription && par.pc.localDescription.sdp;
    par.ofertaT = setTimeout(() => {
      if (!ch || ch.pares.get(par.chave) !== par || par.pc.signalingState !== 'have-local-offer' || !par.pc.localDescription || par.pc.localDescription.sdp !== sdp) return;
      par.ofertaSemResposta = (par.ofertaSemResposta || 0) + 1;
      A.log.aviso('chamada: a oferta para', par.codigo, 'ficou sem resposta (' + par.ofertaSemResposta + '): mandando de novo');
      if (par.ofertaSemResposta > 4) { par.ofertaSemResposta = 0; refazerPar(par); return; }
      cadeia = cadeia.then(async () => {
        if (!ch || ch.pares.get(par.chave) !== par || par.pc.signalingState !== 'have-local-offer') return;
        if (par.pc.currentRemoteDescription) { await par.pc.setLocalDescription({ type: 'rollback' }); await ofertar(par, par.pc.connectionState !== 'connected'); }
        else { sinal(par.codigo, par.dev, { t: 'oferta', sdp: par.pc.localDescription.sdp, pc: par.pcId, ...meuEstado() }); vigiarOferta(par); } // a primeira: a mesma de novo
      }).catch((e) => A.log.aviso('chamada: oferta de novo', e));
    }, 9000);
  }
  function ligarTrilhas(par) { // quem recebe a oferta: põe as próprias trilhas nos transceptores que vieram nela, pela mesma ordem
    const m = minhas();
    for (const t of par.pc.getTransceivers()) {
      if (!t.receiver.track) continue;
      const papel = papelDe(par.pc, t);
      if (par.tr[papel]) continue;
      par.tr[papel] = t; t.direction = 'sendrecv'; t.sender.replaceTrack(m[papel]).catch(() => {});
      if (papel === 'tela') preferirTela(t);
      if (papel === 'voz' || papel === 'somTela') A.codec.somRobusto(t);
    }
    if (minhaTela() && par.tr.tela && !(par.pj && par.pj.senders.size)) { ligarTelaJogo(par); par.refazerOferta = true; } // (a oferta foi dessa pessoa: confirma o formato com uma minha)
  }
  // (0.6.0) a tela da chamada usa o codificador escolhido (placa = H.264 pela placa). Sem isto o Chromium ia de VP8, codificado pelo
  // PROCESSADOR: num iGPU Intel ou com um jogo aberto a tela virava "slideshow" (2-3 fps).
  function preferirTela(tr) { if (tr && A.gpu && A.codec) A.codec.preferir(tr, { pref: A.gpu.codecAtual() }); }
  // (0.6.8) o som na frente: a voz e o som da tela com prioridade alta, a tela com prioridade baixa (quando falta banda, a tela cede primeiro)
  // (1.0.17) e a CÂMERA com teto: sem ele o Chromium mandava até ~2,5 Mb/s de 720p para CADA pessoa (a chamada é uma conexão por pessoa).
  // Numa chamada de 4 com câmera eram ~7,5 Mb/s de envio só de câmera: no Wi-Fi isso enchia a fila de envio e a voz travava e voltava.
  // Agora ~1 Mb/s com uma pessoa, menos quanto mais gente (a câmera ainda fica nítida: o Chromium desce o tamanho antes de borrar)
  const tetoCamKbps = () => { const n = ch ? Math.max(1, ch.pares.size) : 1; return Math.round(Math.max(250, Math.min(1000, 1500 / n))); };
  function prioridades(par) {
    if (!par.tr) return;
    const teto = tetoCamKbps();
    if (par.prioOk === teto) return;
    let ok = true;
    for (const [papel, prio] of [['voz', 'high'], ['somTela', 'high'], ['tela', 'high'], ['cam', 'low']]) {
      const sd = par.tr[papel] && par.tr[papel].sender; if (!sd) { ok = false; continue; }
      try {
        const p = sd.getParameters(); if (!p.encodings || !p.encodings.length) { ok = false; continue; }
        const e = p.encodings[0]; e.priority = prio; e.networkPriority = prio;
        if (papel === 'cam') { e.maxBitrate = teto * 1000; e.maxFramerate = 30; }
        sd.setParameters(p).catch(() => {});
      } catch (_) { ok = false; }
    }
    par.prioOk = ok ? teto : 0;
  }
  // (1.0.17) FOLGA DA VOZ: num Wi-Fi que oscila, os pacotes chegam em rajadas; com a folga mínima de sempre o som "acaba" no buraco e o
  // navegador inventa um pedaço (a voz trava e volta). Vendo isso (mais de 2% do som inventado no último segundo), a folga da voz dessa pessoa
  // sobe aos poucos (até 0,25 s); com 15 s limpos ela volta a descer até o normal. Só para quem tem a rede ruim: os outros não ganham atraso
  // (1.0.27) a folga que cada pessoa precisou (por código, neste aparelho; some sozinha depois de 14 dias)
  const FOLGA_CHAVE = 'aero-folga-voz';
  function folgasGuardadas() { try { const o = JSON.parse(localStorage.getItem(FOLGA_CHAVE) || '{}'); const lim = Date.now() - 14 * 864e5; for (const k of Object.keys(o)) if (!o[k] || o[k].t < lim) delete o[k]; return o; } catch (_) { return {}; } }
  function lembrarFolga(codigo, ms) {
    if (!codigo) return; const o = folgasGuardadas();
    if (ms > 0) { if (o[codigo] && o[codigo].ms >= ms && Date.now() - o[codigo].t < 864e5) return; o[codigo] = { ms, t: Date.now() }; } else delete o[codigo];
    try { localStorage.setItem(FOLGA_CHAVE, JSON.stringify(o)); } catch (_) { /* ok */ }
  }
  // começa com a folga lembrada (as trilhas de som dessa pessoa acabaram de chegar)
  function folgaInicial(par) {
    if (par.folgaIni || !(par.tr && par.tr.voz && par.tr.voz.receiver)) return; par.folgaIni = true; const g = folgasGuardadas()[par.codigo]; if (!g || !(g.ms > 0)) return;
    par.folgaVoz = g.ms; par.picoVoz = g.ms * 2;
    for (const papel of ['voz', 'somTela']) { const r = par.tr && par.tr[papel] && par.tr[papel].receiver; if (r) try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = g.ms; } catch (_) { /* ok */ } }
    A.log.info('chamada: a voz de', par.codigo, 'falhou na última chamada; começando com', g.ms, 'ms de folga');
  }
  function folgaVoz(par, stats) {
    folgaInicial(par);
    // (1.0.17) só a VOZ dessa pessoa (pelo mid), e só nos segundos em que chegou pacote: o som da tela parado (ela parou de compartilhar) ou
    // um microfone que não existe viram 100% de som "inventado" e, somados, prendiam a folga no máximo (0,25 s a mais de atraso na voz).
    // Segundo sem nenhum pacote é queda, não oscilação: disso cuida vozParada
    const mid = par.tr && par.tr.voz && par.tr.voz.mid; if (mid == null) return;
    let conc = 0, tot = 0, pac = 0;
    stats.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'audio' && x.mid === mid) { conc = x.concealedSamples || 0; tot = x.totalSamplesReceived || 0; pac = x.packetsReceived || 0; } });
    const a = par.vozAnt; par.vozAnt = { conc, tot, pac };
    if (!a || tot <= a.tot || pac <= a.pac) return;
    const taxa = (conc - a.conc) / (tot - a.tot), ant = par.folgaVoz || 0;
    // (1.0.27) COM MEMÓRIA: o Wi-Fi ruim (adaptador USB, o Windows procurando redes) trava em rajadas a cada um ou dois minutos. A 1.0.17
    // subia a folga, e 15 s depois já descia até zero: a próxima rajada cortava a voz de novo ("trava, volta, trava"). Agora a folga sobe
    // mais rápido, só desce depois de 1 min limpo, e nunca abaixo de metade do pior momento dessa pessoa; a pessoa fica lembrada entre
    // uma chamada e outra (começa já com a folga que precisou da última vez). Quem tem a internet boa continua sem atraso nenhum
    const piso = Math.min(160, Math.round((par.picoVoz || 0) / 2 / 20) * 20);
    let nova = ant;
    if (taxa > 0.02) { par.vozLimpo = 0; nova = Math.min(300, ant + (taxa > 0.1 ? 100 : 60)); par.cortesVoz = (par.cortesVoz || 0) + 1; }
    else if ((par.vozLimpo = (par.vozLimpo || 0) + 1) >= 60 && ant > piso) { par.vozLimpo = 30; nova = Math.max(piso, ant - 20); }
    if (nova === ant) return;
    par.folgaVoz = nova; par.picoVoz = Math.max(par.picoVoz || 0, nova);
    lembrarFolga(par.codigo, Math.min(160, Math.round(par.picoVoz / 2 / 20) * 20));
    if (nova && !ant) A.log.info('chamada: a voz de', par.codigo, 'está falhando (' + Math.round(taxa * 100) + '% do som tapado); mais folga para ela');
    else if (nova > ant) A.log.info('chamada: a voz de', par.codigo, 'falhou de novo (' + Math.round(taxa * 100) + '%; ' + par.cortesVoz + 'ª vez); folga', nova, 'ms');
    for (const papel of ['voz', 'somTela']) {
      const r = par.tr && par.tr[papel] && par.tr[papel].receiver; if (!r) continue;
      try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = nova || null; } catch (_) { /* navegador sem suporte */ }
    }
  }
  // QUEM RECEBE: a imagem do H.264 da placa não se conserta sozinha depois de um pacote perdido (fica "derretida" até o próximo quadro
  // inteiro, que pode demorar muito). Viu perda na tela ou na câmera de alguém: pede a essa pessoa um quadro inteiro (no máximo a cada 3 s)
  async function vigiarPerda(par) {
    for (const papel of ['tela', 'cam']) {
      const tr = (papel === 'tela' && par.rxJogo) || (par.tr && par.tr[papel]); if (!tr || !tr.receiver || !par.midia[papel]) continue;
      let perdidos = null, h264 = false;
      try { const r = await tr.receiver.getStats(); r.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'video') { perdidos = x.packetsLost || 0; const c = x.codecId && r.get(x.codecId); h264 = !!(c && /h264/i.test(c.mimeType || '')); } }); } catch (_) { continue; }
      if (perdidos == null || !h264) continue; // o VP8 já pede o quadro novo sozinho
      const ant = (par.perdidos || {})[papel]; (par.perdidos = par.perdidos || {})[papel] = perdidos;
      // (0.6.8) só numa perda de verdade (8+ pacotes em 2 s) e no máximo a cada 15 s: o quadro inteiro religa o codificador da placa (a tela
      // de quem envia trava um instante) e sai de uma vez (o som fica na fila atrás dele). Com a internet boa, uma perdinha à toa fazia isso
      // a cada poucos segundos: era a tela travando e o som travando logo depois
      // (1.0.3) pelo próprio WebRTC (RTCP) quando dá: o codificador de lá só solta um quadro inteiro, sem religar nada (no máximo a cada 8 s: o quadro inteiro é grande)
      if (ant != null && perdidos - ant >= 8 && Date.now() - (par.pediuQuadro || 0) > 8000) { par.pediuQuadro = Date.now(); pedirQuadro(par, papel, tr); }
    }
  }
  // (1.0.3) QUEM RECEBE pede um quadro inteiro: pelo WebRTC (RTCP PLI, pelo receptor da tela) ou, sem ele, pelo aviso antigo (quem envia religa
  // o envio: a imagem para um instante, então esse caminho continua raro, no máximo a cada 15 s)
  function pedirQuadro(par, papel, tr) {
    if (A.receptor && tr && A.receptor.pedirInteiro(tr.receiver)) return;
    if (Date.now() - (par.pediuQuadroSinal || 0) < 15000) return; par.pediuQuadroSinal = Date.now();
    sinal(par.codigo, par.dev, { t: 'quadro', papel });
  }
  // (1.0.8) QUEM RECEBE: a imagem congelou. Os dados da tela continuam chegando, mas nenhum quadro novo sai do decodificador (ele perdeu a
  // referência numa queda e espera um quadro inteiro que não vem). Em ~4 s pede um quadro inteiro; em ~8 s pede para refazer o envio SÓ para
  // você (os outros que assistem não são afetados). Antes a tela ficava parada até quem compartilha parar e mostrar de novo
  // (1.0.11) a tela congelou e só voltou saindo e entrando de novo na chamada (o que cria uma conexão e um decodificador novos aqui). Agora
  // quem assiste faz isso sozinho, só com essa pessoa: se nem o quadro inteiro nem refazer o envio resolveram, refaz a conexão com ela do
  // zero (como sair e entrar). Também pega a imagem que sai do decodificador e não aparece no vídeo (conta os quadros mostrados)
  // (o contador se rearma sozinho se ficar 3 s sem resposta: sem isso, um aviso de quadro perdido deixava ele parado e parecia congelado)
  const contarMostrados = (v) => {
    if (!v || !v.requestVideoFrameCallback) return;
    const c = v._contaQ || (v._contaQ = { n: 0, g: 0, ult: 0 });
    if (c.g && performance.now() - c.ult < 3000) return;
    const g = ++c.g; c.ult = performance.now();
    const f = () => { if (v._contaQ !== c || c.g !== g) return; c.n++; c.ult = performance.now(); v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f);
  };
  function refazerPelaTela(par, motivo) {
    const ult = (ch.refezTelaDe = ch.refezTelaDe || new Map()).get(par.codigo) || 0;
    if (Date.now() - ult < 60000) return false; // no máximo uma vez por minuto com cada pessoa
    ch.refezTelaDe.set(par.codigo, Date.now());
    A.log.aviso('tela da chamada: a imagem de', par.codigo, motivo + ': refazendo a conexão com ela do zero (como sair e entrar)');
    par.congN = 0; par.mostN = 0;
    refazerPar(par, { relay: false });
    return true;
  }
  // (1.0.26) PARA MEDIR COM QUEM USA: a cada minuto assistindo a tela de alguém, uma linha no registro (só no registro, nada na tela) com
  // como a imagem chegou: quadros/s, pacotes perdidos, reenvios pedidos, quadros inteiros e congelamentos. É o que diz, com a internet de
  // verdade de cada um, quanto a perda pesa (e se vale o canal próprio com correção, plano da transmissão). Sem IP nem nada da rede
  function resumoTela(par, x) {
    if (!x) return;
    const v = { t: performance.now(), dec: x.framesDecoded || 0, pac: x.packetsReceived || 0, perd: x.packetsLost || 0, nack: x.nackCount || 0, pli: (x.pliCount || 0) + (x.firCount || 0), chave: x.keyFramesDecoded || 0, cong: x.freezeCount || 0, congS: x.totalFreezesDuration || 0, ssrc: x.ssrc };
    const a = par.resumoAnt;
    if (!a || a.ssrc !== v.ssrc || v.dec < a.dec) { par.resumoAnt = v; return; } // começou agora (ou a conexão foi refeita): mede a partir daqui
    const seg = (v.t - a.t) / 1000; if (seg < 60) return;
    par.resumoAnt = v;
    const pac = v.pac - a.pac, perd = Math.max(0, v.perd - a.perd);
    A.log.info('tela da chamada: a imagem de', par.codigo, 'no último minuto:', Math.round((v.dec - a.dec) / seg) + ' quadros/s,', (pac + perd ? (100 * perd / (pac + perd)).toFixed(2) : '0') + '% dos pacotes perdidos,', (v.nack - a.nack) + ' reenvios pedidos,', (v.pli - a.pli) + ' quadros inteiros pedidos,', (v.chave - a.chave) + ' recebidos,', (v.cong - a.cong) + ' congelamentos (' + (v.congS - a.congS).toFixed(1) + ' s)');
  }
  async function vigiarCongelada(par) {
    const tr = par.rxJogo || (par.tr && par.tr.tela);
    if (!par.tela || !par.midia.tela || !tr || !tr.receiver) { par.congN = 0; par.mostN = 0; return; }
    const ctlR = A.receptor && A.receptor.de && A.receptor.de(tr.receiver), proprio = !!(ctlR && ctlR.proprio);
    let dec = -1, pac = -1;
    let rtp = null;
    try { (await tr.receiver.getStats()).forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'video') { dec = x.framesDecoded || 0; pac = x.packetsReceived || 0; rtp = x; } }); } catch (_) { return; }
    if (!ch || ch.pares.get(par.chave) !== par) return;
    resumoTela(par, rtp);
    // os quadros que de fato aparecem no vídeo grande (só com a janela à vista: escondida, o navegador não desenha e nada está errado)
    const v = ch.ui && ch.ui.palcoVideo;
    const vendo = !!(v && v.srcObject === par.midia.tela && v.isConnected && document.visibilityState === 'visible');
    if (vendo) contarMostrados(v);
    const most = vendo && v._contaQ ? v._contaQ.n : -1;
    const ant = par.congAnt; par.congAnt = { dec, pac, most };
    if (!ant || dec < 0) return;
    if (pac - ant.pac < 20) { par.congN = 0; par.mostN = 0; return; } // nada chegando (tela parada de quem mostra: normal)
    // sai imagem do decodificador, mas o vídeo não mostra nada novo: religa o vídeo aqui e, se continuar, refaz a conexão
    if ((proprio || dec - ant.dec >= 10) && most >= 0 && ant.most >= 0) {
      if (most > ant.most) par.mostN = 0;
      else {
        const m = par.mostN = (par.mostN || 0) + 1;
        if (m === 2) { A.log.aviso('tela da chamada: a imagem de', par.codigo, 'é decodificada mas não aparece: religando o vídeo aqui'); v._contaQ = null; const st = v.srcObject; v.srcObject = null; v.srcObject = st; v.play().catch(() => {}); }
        if (m === 4) refazerPelaTela(par, 'continua sem aparecer');
      }
    } else par.mostN = 0;
    if (proprio || dec > ant.dec) { par.congN = 0; return; } // andando (o decodificador próprio tem o vigia dele, receptor.js)
    const n = par.congN = (par.congN || 0) + 1;
    if (n === 2) { A.log.aviso('tela da chamada: a imagem de', par.codigo, 'congelou (chegam dados, nenhum quadro novo): pedindo um quadro inteiro'); par.pediuQuadro = Date.now(); pedirQuadro(par, 'tela', tr); }
    if (n === 4) { A.log.aviso('tela da chamada: a imagem de', par.codigo, 'continua congelada: pedindo para refazer o envio'); sinal(par.codigo, par.dev, { t: 'telaPreta' }); }
    if (n === 7) refazerPelaTela(par, 'continua congelada');
  }
  // (0.7.6) QUEM RECEBE: tela toda verde é o decodificador de H.264 montando a imagem sem a referência (cada ponto zerado vira esse verde, e só
  // o que se mexe aparece, como o cursor). Vendo isso seguido, avisa quem envia (primeiro um quadro inteiro; se continuar, outro codificador)
  CH._amostraVerde = null; CH._telaVerde = (v) => telaVerde(v); // (para os testes)
  const telaVerde = (video) => (CH._amostraVerde ? CH._amostraVerde() : A.gpu.verdeParcial(video));
  function vigiarVerde(par) {
    const v = ch && ch.ui && ch.ui.palcoVideo;
    if (!v || !par.midia.tela || v.srcObject !== par.midia.tela) { par.verdeN = 0; return; }
    if (!telaVerde(v)) { par.verdeOk = (par.verdeOk || 0) + 1; if (par.verdeOk >= 10) par.verdeN = 0; return; } // (0.7.9) a imagem que pisca verde também conta: só 10 s limpos zeram
    par.verdeOk = 0; par.verdeN = (par.verdeN || 0) + 1;
    if (par.verdeN === 2 || par.verdeN === 4) { A.log.aviso('tela da chamada: imagem verde de', par.codigo); sinal(par.codigo, par.dev, { t: 'verde' }); }
    if (par.verdeN === 6 && !(par.pj && S().receptorProprio(par.pj.id)) && (CH._amostraVerde || A.gpu.imagemVerde(v))) A.gpu.decodificadorFalhou(); // nem o quadro inteiro nem o Baseline resolveram: é o decodificador deste PC
  }
  // (0.7.8) QUEM RECEBE: o vigia de tela preta que a sala já tinha (a chamada ficava preta até alguém sair e entrar de novo). Na ordem: um quadro
  // inteiro, religa o vídeo aqui, pede para refazer o envio só para esta pessoa e, se chegam dados mas nada vira imagem, é o decodificador deste
  // PC: outro formato ou, por último, o processador. Só com a imagem toda preta e quadros chegando (tela de carregamento?), não troca o decodificador
  CH._semImagem = null;
  async function vigiarPreto(par) {
    const v = ch && ch.ui && ch.ui.palcoVideo;
    if (!v || !par.tela || !par.midia.tela || v.srcObject !== par.midia.tela) { par.pretoN = 0; return; }
    if (v.paused) v.play().catch(() => {});
    const semImagem = CH._semImagem ? CH._semImagem() : v.videoWidth <= 16; // (16x16 é o quadrinho que marca o ritmo da captura direta, não a imagem)
    // (1.0.29) a imagem toda preta conta também no modo NORMAL: a tela do Linux para o Windows às vezes ficava preta (o vídeo com tamanho, mas
    // nada decodificado) e só o modo jogo conferia isso; ninguém pedia um quadro inteiro e a tela ficava preta até sair e entrar de novo.
    // Cena escura de verdade não muda nada: com quadros novos saindo do decodificador (abaixo), é só escuro
    if (!semImagem && !A.gpu.imagemPreta(v)) { par.pretoN = 0; par.pretoEscuro = 0; return; }
    const trT = par.rxJogo || (par.tr && par.tr.tela);
    // (1.0.3) imagem preta com quadros novos saindo do decodificador é só uma cena escura do jogo (tela de carregamento, noite, menu): antes
    // isso pedia quadro inteiro, religava o vídeo e, em ~12 s, refazia o envio da tela inteira. Era o congelamento no meio do jogo
    if (!semImagem && !CH._semImagem) {
      let dec = -1, pac = -1; try { (await trT.receiver.getStats()).forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'video') { dec = x.framesDecoded || 0; pac = x.packetsReceived || 0; } }); } catch (_) { /* sem números */ }
      const ctlR = A.receptor && A.receptor.de(trT.receiver), proprio = !!(ctlR && ctlR.proprio && ctlR.est.fps > 0);
      const anda = proprio || (dec >= 0 && par.pretoDec != null && dec > par.pretoDec), chega = pac >= 0 && par.pretoPac != null && pac - par.pretoPac >= 6;
      par.pretoDec = dec; par.pretoPac = pac;
      // (1.0.29) escura com imagem nova saindo: cena escura (nada a fazer). Só se continuar toda preta por ~20 s, UM pedido de quadro inteiro
      // (barato: o decodificador da placa do Windows às vezes solta imagem preta até o próximo quadro inteiro). Nada mais que isso
      if (anda) { par.pretoN = 0; par.pretoEscuro = (par.pretoEscuro || 0) + 1; if (par.pretoEscuro % 20 === 0 && par.pretoEscuro <= 60) pedirQuadro(par, 'tela', trT); return; }
      // (1.0.29) toda preta, parada e sem nada chegando: é uma tela parada mesmo (quem mostra não mexe em nada). Pede um quadro inteiro, sem
      // religar nem refazer nada
      if (!chega && par.modo !== 'jogo') { par.pretoN = Math.min((par.pretoN || 0) + 1, 3); if (par.pretoN === 2) pedirQuadro(par, 'tela', trT); return; }
    }
    par.pretoEscuro = 0;
    const n = par.pretoN = (par.pretoN || 0) + 1;
    if (n % 2 === 0) pedirQuadro(par, 'tela', trT);
    if (n === 4) { const st = v.srcObject; v.srcObject = null; v.srcObject = st; v.play().catch(() => {}); }
    // (1.0.5) rede de segurança: sem imagem com o decodificador próprio ligado, volta para o do navegador antes de pedir para refazer o envio
    if (n === 5 && semImagem) { const c = trT && A.receptor && A.receptor.de(trT.receiver); if (c && c.proprio && c.voltar) c.voltar('a tela ficou sem imagem'); }
    // (1.0.3) pede de novo a cada ~10 voltas: quem manda com uma versão antiga, preso numa oferta que se perdeu, só se recupera quando o
    // pedido chega depois de ela ter voltado (o pedido vale a cada 20 s do lado de lá)
    if (n === 6 || (n > 6 && (n - 6) % 10 === 0 && n <= 66)) sinal(par.codigo, par.dev, { t: 'telaPreta' });
    if (n === 8 || n === 10 || n === 14) {
      const tr = par.rxJogo || (par.tr && par.tr.tela); let bytes = 0, quadros = 0;
      try { (await tr.receiver.getStats()).forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'video') { bytes = x.bytesReceived || 0; quadros = x.framesDecoded || 0; } }); } catch (_) { return; }
      if (!semImagem || quadros > 0 || bytes < 300000) return;
      A.log.aviso('tela da chamada: chegam dados de', par.codigo, 'mas nenhuma imagem é decodificada');
      if (n === 14) { if (!(par.pj && S().receptorProprio(par.pj.id))) A.gpu.decodificadorFalhou(); } else sinal(par.codigo, par.dev, { t: 'verde' });
    }
  }
  function irVp8(par) { A.codec.preferir(par.tr.tela, { pref: 'vp8', semH264: true }); renegociar(par); }
  // QUEM ENVIA: um quadro inteiro na hora. Sem um comando para isso no navegador, a trilha dessa pessoa é desligada e religada num instante
  // (só para ela): o codificador recomeça com um quadro inteiro e a imagem dela volta limpa
  async function mandarQuadro(par, papel) {
    const s = papel === 'tela' && par.trJogo ? par.trJogo.sender : par.tr && par.tr[papel] && par.tr[papel].sender; if (!s || !s.track) return;
    if (Date.now() - (par.mandouQuadro || 0) < 12000) return; par.mandouQuadro = Date.now();
    try {
      if (typeof s.generateKeyFrame === 'function') { await s.generateKeyFrame(); return; }
      const p = s.getParameters(); if (!p.encodings || !p.encodings.length) return;
      p.encodings[0].active = false; await s.setParameters(p);
      const p2 = s.getParameters(); p2.encodings[0].active = true; await s.setParameters(p2);
    } catch (_) { /* tenta na próxima */ }
  }
  const trocar = (papel, trilha) => { for (const par of ch.pares.values()) if (par.tr[papel]) par.tr[papel].sender.replaceTrack(trilha).catch(() => {}); };
  async function soltarIce(par) { const l = par.ice.splice(0); for (const c of l) await par.pc.addIceCandidate(c).catch(() => {}); }
  function removerPar(par, { semSom = false } = {}) {
    clearTimeout(par.caiuT); clearTimeout(par.conectarT); clearTimeout(par.ofertaT); clearTimeout(par.diretaT);
    soltarJogo(par);
    const tocouEntrar = par.anunciado || !!(ch && ch.anunciados && ch.anunciados.has(par.codigo));
    if (!semSom && ch && ch.anunciados) ch.anunciados.delete(par.codigo); // saiu de verdade: se voltar, o som de entrar toca de novo
    if (tocouEntrar && !semSom && ch && !ch.encerrando) A.som.tocar('cham-saiu'); // (0.7.0) outra pessoa saiu
    try { par.pc.close(); } catch (_) { /* já fechou */ }
    if (par.portaAberta && window.aero && window.aero.porta) { window.aero.porta.fechar(par.portaAberta).catch(() => {}); par.portaAberta = 0; } // (1.0.26)
    Object.values(par.som || {}).forEach((s) => s.parar());
    if (par.tile) par.tile.remove();
    const pessoa = participanteCtl(par.chave);
    ch.pares.delete(par.chave); sujarCtl();
    if (ctlDeMim.delete(par.chave)) { A.evt.emit('chctl:saiu', pessoa); difundirCtl(); }
    if (meuCtlCh && meuCtlCh.dono === par.chave) fimMeuCtl(false);
    if (par.tela) A.evt.emit('chamada:tela', false); // (0.9.6) quem compartilhava saiu: o fundo e os enfeites voltam
    pintarTudo();
  }

  // ---------- (0.7.6) MODO JOGO NA CHAMADA: os amigos jogam no seu computador, como na sala ----------
  // Quem compartilha no modo jogo é quem decide quem controla (pedido, aceitar, negar, revogar, pausa). Tudo vai direto entre os dois pelos
  // canais de dados da própria chamada (criptografados como a voz e a tela): o servidor não vê nem decide nada. Cada um só fala por si: um
  // pedido vale só para quem mandou, e a lista de quem controla só vale para a tela de quem a mandou. O controle em si (mouse, teclado,
  // controles, cadeado, cursores) é o mesmo da sala (entrada.js), que passa a ouvir a chamada enquanto ela está aberta (e não há sala).
  const meuId = () => eu().codigo + '/' + H.dev;
  const ctlDeMim = new Map(); // quem controla a MINHA tela: chave -> { st: 'pedindo' | 'ativo' | 'pausado', real }
  let meuCtlCh = null; // o MEU controle na tela de alguém: { dono: chave, st, real }
  const PERM = { gamepad: true, mouse: true, teclado: true };
  const ESTADOS = new Set(['pedindo', 'ativo', 'pausado']);
  let partes = null; // (guardado: o entrada.js consulta a cada mensagem)
  function sujarCtl() { partes = null; }
  function listaCtl() {
    if (partes) return partes;
    const l = [], m = new Map();
    if (ch) {
      l.push({ ...eu(), id: meuId(), nome: eu().nome, cor: corOk((A.cfg.v.entrada || {}).cor), perm: PERM, ctl: meuCtlCh, comp: !!ch.tela, modo: ch.modoTela });
      for (const par of ch.pares.values()) {
        const x = ctlDeMim.get(par.chave);
        l.push({ ...pessoaDe(par.codigo), id: par.chave, nome: nomeDe(par.codigo) || par.codigo, codigo: par.codigo, cor: par.cor || '', perm: PERM, ctl: x ? { dono: meuId(), st: x.st, real: !!x.real } : par.ctlOutro || null, comp: !!par.tela, modo: par.modo || 'tela' });
      }
    }
    for (const p of l) m.set(p.id, p);
    return (partes = { l, m });
  }
  const participanteCtl = (id) => listaCtl().m.get(id) || null;
  function enviarCtl(chave, obj, rapido) {
    const par = ch && ch.pares.get(chave); if (!par) return false;
    const c = rapido && par.dcR && par.dcR.readyState === 'open' ? par.dcR : par.dc;
    if (!c || c.readyState !== 'open') return false;
    try { c.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); return true; } catch (_) { return false; }
  }
  // o "lado" que o entrada.js usa enquanto a chamada está aberta (o mesmo jeito de falar da sala)
  const ctx = {
    sairControle: () => CH.sairControle(), // (0.7.9) Ctrl + Alt + F11
    prefixo: 'chctl:',
    get id() { return meuId(); },
    get participantes() { return listaCtl().l; },
    participante: participanteCtl,
    eu: () => participanteCtl(meuId()),
    meuCtl: () => meuCtlCh,
    enviarDC: (id, obj, { rapido = false } = {}) => enviarCtl(id, obj, rapido),
    pausarControle: (pausar) => pedirAoDono(pausar ? 'pausar' : 'retomar'),
    pedirReal: (v) => pedirAoDono('real', !!v),
    get local() { return { tela: ch ? ch.tela : null, modo: ch ? ch.modoTela : 'tela', superficie: ch ? ch.superficie : '' }; },
  };
  CH._ctx = ctx; // para os testes
  const garantirCtx = () => { const E = A.entrada; if (!E || !ch || (A.sala && A.sala.ativa)) return false; if (E.contexto() !== ctx) E.usar(ctx); return true; };
  A.evt.on('sala:estado', () => { if (A.sala.ativa && A.entrada && A.entrada.contexto() === ctx) A.entrada.usar(null); }); // entrou numa sala: o controle volta para ela
  A.evt.on('sala:estado', () => { if (A.sala.ativa && minhaTela()) { pararTela(); A.ui.toast(T('Você entrou numa sala: a tela da chamada parou.', 'You joined a room: the call screen share stopped.')); } }); // (a transmissão do modo jogo é uma só)
  A.evt.on('chamada:kms-fim', () => { if (!minhaTela()) return; /* (1.0.21) a captura direta vale também no modo normal */ A.ui.toast(T('A captura direta da placa parou. A transmissão continua pela captura normal.', 'Direct GPU capture stopped. The stream continues with normal capture.'), { ms: 6000 }); reiniciarTela(); });
  A.evt.on('sala:fechada', () => { if (ch) garantirCtx(); });
  // (1.0.25) quem assiste parou (ou voltou) de ver a minha tela: o SOM da tela também só vai para quem está vendo (a imagem é pausada em sala.js)
  function somTelaPara(par) {
    const sd = par.tr && par.tr.somTela && par.tr.somTela.sender; if (!sd) return;
    try { const p = sd.getParameters(); if (!p.encodings || !p.encodings.length) return; const on = !(par.pj && par.pj.naoVe); if (p.encodings[0].active === on) return; p.encodings[0].active = on; sd.setParameters(p).catch(() => {}); } catch (_) { /* tenta na próxima */ }
  }
  A.evt.on('sala:vendo', ({ id }) => { if (!ch) return; for (const par of ch.pares.values()) if (par.pj && par.pj.id === id) somTelaPara(par); avisarEstado(); pintarTudo(); });

  // ----- quem assiste: pede, sai, pausa (a resposta vem na lista de quem compartilha) -----
  function mudouMeuCtl(novo) {
    const antes = meuCtlCh; if (JSON.stringify(antes) === JSON.stringify(novo)) return;
    meuCtlCh = novo; sujarCtl();
    for (const par of (ch ? ch.pares.values() : [])) atrasoTela(par); // (1.0.0) começou ou parou de controlar: a folga da imagem muda
    A.evt.emit('chctl:ctl-meu', { antes, depois: novo });
    pintarTudo();
  }
  function fimMeuCtl(negado) { if (!meuCtlCh) return; mudouMeuCtl(null); A.evt.emit('chctl:input-fim', { negado }); }
  function pedirAoDono(a, v) { if (meuCtlCh) enviarCtl(meuCtlCh.dono, { t: 'ctlp', a, v }); }
  CH.pedirControle = (chave) => {
    const par = ch && ch.pares.get(chave);
    if (!par || !par.tela || par.modo !== 'jogo') return;
    if (!garantirCtx()) { A.ui.toast(T('Saia da sala para controlar a tela de alguém na chamada.', 'Leave the room to control someone\'s screen on the call.')); return; }
    if (meuCtlCh && meuCtlCh.dono !== chave) CH.sairControle();
    if (meuCtlCh) return;
    if (!enviarCtl(chave, { t: 'ctlp', a: 'pedir' })) { A.ui.toast(T('A versão do app de quem compartilha ainda não aceita controle na chamada.', 'The sharer\'s app version does not accept control on calls yet.')); return; }
    mudouMeuCtl({ dono: chave, st: 'pedindo', real: false });
  };
  CH.sairControle = () => { if (!meuCtlCh) return; pedirAoDono('sair'); if (A.entrada && A.entrada.lock) A.entrada.sairLock('fim'); mudouMeuCtl(null); };
  CH.meuCtl = () => meuCtlCh;

  // ----- quem compartilha: decide -----
  const ctlPub = (chave) => { const x = ctlDeMim.get(chave); return x ? { dono: meuId(), st: x.st, real: !!x.real } : null; };
  function mudouCtl(chave, antes) {
    sujarCtl();
    const p = participanteCtl(chave); if (p) A.evt.emit('chctl:ctl', { p, antes, depois: ctlPub(chave) });
    difundirCtl(); pintarTudo();
  }
  function difundirCtl(so) {
    if (!ch) return;
    const msg = JSON.stringify({ t: 'ctlp', a: 'lista', l: [...ctlDeMim].map(([k, x]) => [k, x.st, x.real ? 1 : 0]) });
    for (const par of ch.pares.values()) if (!so || par === so) enviarCtl(par.chave, msg);
  }
  CH.decidirControle = (chave, acao) => {
    const x = ctlDeMim.get(chave); if (!x) return;
    const antes = ctlPub(chave);
    if (acao === 'aprovar') { if (x.st !== 'pedindo') return; x.st = 'ativo'; A.som.tocar('sucesso'); }
    else if (acao === 'negar' || acao === 'revogar') { ctlDeMim.delete(chave); enviarCtl(chave, { t: 'ctlp', a: 'fim', negado: acao === 'negar' ? 1 : 0 }); }
    else return;
    mudouCtl(chave, antes);
  };
  CH.sempreLiberar = (chave) => { const par = ch && ch.pares.get(chave); if (!par) return; const l = A.cfg.v.chamLivre || (A.cfg.v.chamLivre = {}); l[par.codigo] = 1; A.cfg.salvar(); CH.decidirControle(chave, 'aprovar'); };
  CH.pedidosCtl = () => [...ctlDeMim].filter(([, x]) => x.st === 'pedindo').map(([k]) => participanteCtl(k)).filter(Boolean);
  CH.controladores = () => [...ctlDeMim].filter(([, x]) => x.st !== 'pedindo').map(([k]) => participanteCtl(k)).filter(Boolean);
  // parou de compartilhar (ou voltou para o modo tela): todo mundo sai do controle e o que estava apertado é solto
  function encerrarCtlDeMim() {
    for (const k of [...ctlDeMim.keys()]) { const antes = ctlPub(k); ctlDeMim.delete(k); enviarCtl(k, { t: 'ctlp', a: 'fim', negado: 0 }); sujarCtl(); const p = participanteCtl(k); if (p) A.evt.emit('chctl:ctl', { p, antes, depois: null }); }
    A.evt.emit('chctl:local', { tela: false });
    difundirCtl(); pintarTudo();
  }
  function aoPedidoCtl(par, m) {
    if (!ch) return;
    const x = ctlDeMim.get(par.chave), antes = ctlPub(par.chave);
    if (m.a === 'pedir') {
      if (!ch.tela || ch.modoTela !== 'jogo' || !garantirCtx()) { enviarCtl(par.chave, { t: 'ctlp', a: 'fim', negado: 1 }); return; }
      if (x) { difundirCtl(par); return; } // já estava: só repete a lista para ele
      if (Date.now() - (par.pediuCtl || 0) < 2500) return; // (no máximo um pedido a cada 2,5 s)
      par.pediuCtl = Date.now();
      const livre = !!(A.cfg.v.chamLivre || {})[par.codigo];
      ctlDeMim.set(par.chave, { st: livre ? 'ativo' : 'pedindo', real: false });
      if (!livre) A.som.tocar('msg');
    } else if (!x) return;
    else if (m.a === 'sair') ctlDeMim.delete(par.chave);
    else if (m.a === 'pausar' && x.st === 'ativo') x.st = 'pausado';
    else if (m.a === 'retomar' && x.st === 'pausado') x.st = 'ativo';
    else if (m.a === 'real' && x.st !== 'pedindo') x.real = !!m.v;
    else return;
    mudouCtl(par.chave, antes);
  }
  // o que chega pelos canais: o protocolo do controle fica aqui; o resto (mouse, teclado, controles, cursores) vai para o entrada.js
  function aoDadoCtl(par, dados) {
    if (!ch || ch.pares.get(par.chave) !== par || typeof dados !== 'string' || dados.length > 16384) return;
    if (dados.startsWith('{"t":"ms"')) { let m; try { m = JSON.parse(dados); } catch (_) { return; } msDoPar(par, m.v); return; } // (1.0.0) o ms da pessoa, direto dela
    if (dados.startsWith('{"t":"telaMin"')) { let m; try { m = JSON.parse(dados); } catch (_) { return; } par.telaMin = m.v === true ? Date.now() : 0; pintarTudo(); return; } // (1.0.26) a janela que essa pessoa transmite minimizou
    if (!dados.startsWith('{"t":"ctlp"')) { A.evt.emit('chctl:dc', { de: par.chave, dados }); return; }
    let m; try { m = JSON.parse(dados); } catch (_) { return; }
    if (m.a === 'lista' && Array.isArray(m.l)) {
      const l = m.l.slice(0, 16).filter((e) => Array.isArray(e) && typeof e[0] === 'string' && ESTADOS.has(e[1]));
      for (const q of ch.pares.values()) if (q.ctlOutro && q.ctlOutro.dono === par.chave) q.ctlOutro = null;
      for (const e of l) { const q = ch.pares.get(e[0]); if (q) q.ctlOutro = { dono: par.chave, st: e[1], real: !!e[2] }; }
      sujarCtl();
      const meu = l.find((e) => e[0] === meuId());
      if (meu && par.tela && par.modo === 'jogo' && (!meuCtlCh || meuCtlCh.dono === par.chave)) { garantirCtx(); mudouMeuCtl({ dono: par.chave, st: meu[1], real: !!meu[2] }); }
      else if (meu && meuCtlCh && meuCtlCh.dono !== par.chave) enviarCtl(par.chave, { t: 'ctlp', a: 'sair' }); // (só controlo uma tela por vez)
      else if (!meu && meuCtlCh && meuCtlCh.dono === par.chave && meuCtlCh.st !== 'pedindo') fimMeuCtl(false);
      pintarTudo();
    } else if (m.a === 'fim') { if (meuCtlCh && meuCtlCh.dono === par.chave) fimMeuCtl(!!m.negado); }
    else aoPedidoCtl(par, m);
  }
  CH.modoTela = (v) => {
    v = v === 'jogo' ? 'jogo' : 'tela';
    A.cfg.v.chamadaModo = v; A.cfg.salvar();
    if (!ch || ch.modoTela === v) return;
    ch.modoTela = v; sujarCtl();
    if (ch.tela) { reiniciarTela(); return; } // (a captura e o caminho do vídeo mudam: recomeça na mesma tela)
    if (v === 'tela') encerrarCtlDeMim();
    else if (ch.tela) { garantirCtx(); if (A.entrada) A.entrada.avisarCapacidade(); }
    aplicarQualidade();
    avisarEstado(); pintarTudo();
  };

  // ---------- microfone, câmera, tela, desligar ----------
  CH.mudo = () => {
    if (!ch) return;
    ch.mudo = !ch.mudo;
    aplicarMudo();
    A.som.tocar(ch.mudo ? 'mic-off' : 'mic-on');
    avisarEstado(); pintarTudo();
  };
  // (1.0.29) "mutava e mesmo assim dava pra ouvir, às vezes, até sair e voltar da call": o mudo vale para TODA trilha de voz que está indo
  // para alguém (não só a guardada em ch.mic), e é conferido o tempo todo. Se alguma voltou a ficar ligada com você mudo, desliga e anota
  function aplicarMudo(conferindo) {
    if (!ch) return;
    const on = !ch.mudo; let n = 0;
    const acertar = (t) => { if (t && t.kind === 'audio' && t.enabled !== on) { t.enabled = on; n++; } };
    acertar(ch.mic);
    for (const par of ch.pares.values()) acertar(par.tr.voz && par.tr.voz.sender && par.tr.voz.sender.track);
    if (conferindo && n) A.log.aviso('chamada: o microfone estava ' + (on ? 'desligado' : 'ligado') + ' em ' + n + ' trilha(s) com o botão ' + (on ? 'ligado' : 'mudo') + ': acertado');
  }
  CH._mudoTrilhas = () => (ch ? [ch.mic, ...[...ch.pares.values()].map((p) => p.tr.voz && p.tr.voz.sender && p.tr.voz.sender.track)].filter(Boolean).map((t) => t.enabled) : []); // (testes)
  CH.camera = async () => {
    if (!ch || !A.plat.camera) return;
    if (viva(ch.cam)) { ch.cam.stop(); ch.cam = null; }
    else { const v = await abrirCamera(); if (!v || !ch) return; ch.cam = v; }
    trocar('cam', viva(ch.cam));
    avisarEstado(); pintarTudo();
  };
  // (0.7.10) a qualidade é a mesma da sala: a escolha é uma só (A.gpu.presetUsuario) e o caminho do vídeo também
  CH._qualidade = () => A.gpu.presetUsuario(); // (para os testes)
  function aplicarQualidade() { if (ch && ch.tela && S().local.naChamada) S().atualizarPreset(A.gpu.presetUsuario()); }
  function opcoesTela(ancora) {
    const U = A.ui, cfg = A.cfg.v.host;
    const corpo = h('div', { class: 'col', estilo: { gap: '10px' } },
      h('div', { class: 'linha' }, h('i', { class: 'pt-estado' + (ch && ch.tela ? ' on' : '') }), h('b', {}, ch && ch.tela ? T('Compartilhando agora', 'Sharing now') : T('Você não está compartilhando', 'You are not sharing'))),
      U.btn(ch && ch.tela ? T('Trocar tela ou janela', 'Switch screen or window') : T('Compartilhar agora', 'Share now'), { icone: ch && ch.tela ? 'atualizar' : 'enviarTela', onclick: async () => { pop.fechar(); if (ch && ch.tela) { const f = A.plat.desktop ? await A.ui.escolherFonte({ perguntar: true }) : { id: null }; if (!f || !ch) return; pararTela(); await CH.tela(f); return; } await CH.tela(); } }),
      ch && ch.tela ? U.btn(T('Parar de compartilhar', 'Stop sharing'), { icone: 'parar', tipo: 'perigo', onclick: () => { pop.fechar(); pararTela(); } }) : null,
      U.secaoMonitores({ titulo: h('div', { class: 'pop-sec' }, h('b', {}, T('Telas', 'Screens')), h('span', { class: 'peq suave' }, T('quais mostrar', 'which to show'))) }),
      h('div', { class: 'opcao curta' }, h('div', { class: 'cresce' }, h('div', {}, T('Enviar o som do computador', 'Send computer sound')), h('div', { class: 'peq suave' }, T('Vídeos e jogos com som.', 'Videos and games with sound.'))), U.chave(cfg.audio !== false, (v) => { cfg.audio = v; A.cfg.salvar(); refazerSom(); })),
      // (0.6.2) as mesmas escolhas de som da sala, aqui na setinha da tela: sem o som do Aero (padrão, evita eco) e sem o do Discord
      h('div', { class: 'opcao curta' }, h('div', { class: 'cresce' }, h('div', {}, T('Não captar o som do Aero', 'Do not capture Aero sound')), h('div', { class: 'peq suave' }, T('Ninguém ouve a própria voz de volta.', 'Nobody hears their own voice back.'))), U.chave(S().semAero(), (v) => { cfg.semEcoAero = v; A.cfg.salvar(); refazerSom(); })),
      h('div', { class: 'opcao curta' }, h('div', { class: 'cresce' }, h('div', {}, T('Não captar o som do Discord', 'Do not capture Discord sound')), h('div', { class: 'peq suave' }, T('Quem está na chamada não ouve a sua call do Discord.', 'People in the call do not hear your Discord call.'))), U.chave(S().semDiscord(), (v) => { cfg.semEcoDiscord = v; A.cfg.salvar(); refazerSom(); })),
      // (1.0.21) de volta: mostrar a janela do próprio Aero na transmissão (fica guardado; no app do PC vale na hora)
      h('div', { class: 'opcao curta' }, h('div', { class: 'cresce' }, h('div', {}, T('Mostrar a janela do Aero', 'Show the Aero window')), h('div', { class: 'peq suave' }, T('O Aero aparece na sua tela compartilhada.', 'Aero shows up in your shared screen.'))), U.chave(!!cfg.incluirApp, (v) => { cfg.incluirApp = v; A.cfg.salvar(); if (S().aplicarJanelaNaCaptura) S().aplicarJanelaNaCaptura(); })),
      // (1.0.21) a captura direta da placa (a forma mais leve de transmitir) também aqui, onde a pessoa compartilha: antes só no painel da sala
      A.plat.desktop && A.kms && A.kms.painel && window.aero && window.aero.kms && /Linux|Windows/i.test(navigator.userAgent) ? A.kms.painel() : null,
      A.plat.desktop && A.mixer.appsCaptura ? U.btn(T('Aplicativos com som...', 'Apps with sound...'), { icone: 'volume', tipo: 'sec', peq: true, onclick: () => { pop.fechar(); abrirAppsSom(); } }) : null,
      h('div', { class: 'pop-sec' }, h('b', {}, T('Qualidade', 'Quality'))),
      ...A.gpu.seletoresQualidade(aplicarQualidade),
      // (0.7.6) o modo jogo da sala, na chamada: os amigos pedem para controlar a sua tela (mouse, teclado e controles)
      h('div', { class: 'pop-sec' }, h('b', {}, T('Modo', 'Mode'))),
      U.seg([['tela', T('Tela', 'Screen')], ['jogo', T('Jogo', 'Game')]], (ch && ch.modoTela) || (A.cfg.v.chamadaModo === 'jogo' ? 'jogo' : 'tela'), (v) => CH.modoTela(v)),
      h('div', { class: 'peq suave' }, T('No modo jogo, quem está na chamada pode pedir para jogar no seu computador (você aceita ou nega).', 'In game mode, people on the call can ask to play on your computer (you accept or deny).')));
    const pop = U.popover(ancora, corpo, { largura: 360, titulo: T('Compartilhar a tela', 'Share screen') });
  }

  // (0.7.3) "Aplicativos com som..." só montava a lista e não mostrava nada: agora abre numa janela, e marcar/desmarcar refaz o som da tela
  // da chamada na hora (antes ia para o som da sala, que não existe durante a chamada). Sem compartilhar, a escolha vale para a próxima vez
  function abrirAppsSom() {
    const apps = A.mixer.appsCaptura({ aoMudar: () => refazerSom() });
    A.ui.modal(T('Aplicativos com som', 'Apps with sound'), h('div', { class: 'col', estilo: { gap: '10px', 'min-width': 'min(380px, 80vw)' } }, apps.el),
      { largura: 440, acoes: [{ texto: T('Pronto', 'Done'), valor: true }], aoFechar: () => apps.parar() });
  }
  // (0.6.2) mudou uma escolha de som enquanto compartilha: refaz o som da tela na hora (só do que foi escolhido, sem o Aero/Discord se marcado)
  async function refazerSom() {
    const st = ch && ch.tela, cfg = A.cfg.v.host; if (!st) return;
    if (cfg.audio === false) { st.getAudioTracks().forEach((t) => { st.removeTrack(t); t.stop(); }); if (A.captura) A.captura.pararAudio(); trocar('somTela', null); return; }
    const r = A.captura ? await A.captura.iniciarAudio({ ids: cfg.appsCaptura || [], excluirAero: S().semAero(), excluirDiscord: S().semDiscord(), janela: null }).catch(() => null) : null;
    if (!ch || ch.tela !== st) { if (r && r.track) A.captura.pararAudio(); return; }
    if (r && r.track) { st.getAudioTracks().forEach((t) => { st.removeTrack(t); t.stop(); }); st.addTrack(r.track); S().local.audioNativo = true; trocar('somTela', r.track); return; }
    // (1.0.21) no navegador: liga/desliga na hora o "tirar o som do Aero" do som que já está indo (sem compartilhar de novo)
    const at = st.getAudioTracks()[0];
    if (at && !A.plat.desktop && at.applyConstraints) { try { await at.applyConstraints({ restrictOwnAudio: S().semAero() }); A.log.info('som da tela: tirar o som do Aero ' + (at.getSettings().restrictOwnAudio ? 'ligado' : 'desligado')); return; } catch (e) { /* abaixo */ } }
    A.ui.toast(T('Compartilhe a tela de novo para o som mudar.', 'Share the screen again for the sound to change.'), { ms: 4000 });
  }
  // compartilhar a tela: o mesmo seletor e o mesmo som por aplicativo da sala
  async function reiniciarTela() { const f = ch && ch.fonteTela; pararTela(); if (ch) await CH.tela(f); }
  CH.tela = async (fonteJa) => {
    if (!ch) return;
    if (ch.tela) return pararTela();
    const s = S();
    if (s.local.tela) { A.ui.toast(T('Você já está transmitindo numa sala. Pare lá antes de compartilhar na chamada.', 'You are already sharing in a room. Stop there before sharing on the call.')); return; }
    if (s.ativa) { A.ui.toast(T('Saia da sala para compartilhar a tela na chamada.', 'Leave the room to share your screen on the call.')); return; }
    if (!A.plat.podeCompartilhar) { A.ui.toast(T('Este aparelho não consegue compartilhar a tela.', 'This device cannot share its screen.')); return; }
    try {
      let fonte = fonteJa || { id: null };
      if (A.plat.desktop && !fonteJa) { fonte = await A.ui.escolherFonte(); if (!fonte) return; }
      ch.fonteTela = fonte;
      const cfg = A.cfg.v.host, opts = { fonteId: fonte.id, fonte: fonte.id ? fonte : null, audio: cfg.audio !== false };
      const st = await s.compartilharChamada({ ...opts, modo: ch.modoTela, preset: A.gpu.presetUsuario() });
      // (0.6.2) os avisos do som (ex.: "este Windows não separa o som do Aero, a tela vai sem som") aparecem também na chamada
      const offAviso = s.ativa ? null : A.evt.on('sala:aviso', (m) => A.ui.toast(m.msg, { tipo: 'erro', ms: 12000 }));
      try { await s.prepararAudioTela(st, { audio: cfg.audio !== false, apps: cfg.appsCaptura }); } finally { if (offAviso) offAviso(); }
      if (!ch) { st.getTracks().forEach((t) => t.stop()); s.pararChamada(); return; }
      const vt = st.getVideoTracks()[0]; vt.contentHint = 'motion';
      ch.superficie = (vt.getSettings && vt.getSettings().displaySurface) || (fonte.id && /^window:/.test(fonte.id) ? 'window' : ''); // (0.6.0) "detail" = modo de slides do WebRTC (só manda quadro quando muda e derruba o fps); vídeo e jogo precisam de movimento
      // (0.7.0) a captura terminou sem ninguém mandar parar (no Windows, o jogo trocou de resolução/tela cheia, a tela de UAC...): no app do PC
      // ela é retomada sozinha na mesma tela (sem abrir o seletor) em vez de a tela sumir para todo mundo
      const aoTerminar = (trilha) => trilha.addEventListener('ended', () => { if (ch && ch.tela === st) { A.log.aviso('tela da chamada: a captura terminou sozinha'); recuperarTela(st, fonte, aoTerminar); } });
      if (!s.local.kms) aoTerminar(vt);
      ch.tela = st; A.evt.emit('chamada:tela', true);
      // (0.7.0) o app do PC passa a saber que está transmitindo também na chamada (antes só na sala): prioridade na placa de vídeo e nos
      // processos de captura/codificação (Windows) e GameMode (Linux), como já era ao transmitir numa sala
      if (A.plat.desktop && window.aero && window.aero.gpu && window.aero.gpu.transmitindo) window.aero.gpu.transmitindo(true).catch(() => {}); // (0.6.8) os efeitos do fundo param enquanto compartilha (menos peso no PC)
      await Promise.all([...ch.pares.values()].map((par) => (par.tr.tela && !s.local.kms ? par.tr.tela.sender.replaceTrack(vt).catch(() => {}) : null)));
      if (!ch || ch.tela !== st) return;
      trocar('somTela', st.getAudioTracks()[0] || null);
      for (const par of ch.pares.values()) if (ligarTelaJogo(par)) renegociar(par);
      A.som.tocar('compartilhar');
      if (ch.modoTela === 'jogo') { garantirCtx(); if (A.entrada) A.entrada.avisarCapacidade(); }
      avisarEstado(); pintarTudo();
    } catch (e) { if (!ch || !ch.tela) s.pararChamada(); if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') A.ui.toast(e.message || String(e), { tipo: 'erro' }); }
  };
  async function recuperarTela(st, fonte, aoTerminar) {
    if (!ch || ch.tela !== st || ch.recuperandoTela) return;
    if (!A.plat.desktop || !fonte || !fonte.id) { pararTela(); return; }
    ch.recuperandoTela = true;
    try {
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 700 + i * 700));
        if (!ch || ch.tela !== st) return;
        try {
          if (window.aero && window.aero.reusarFonte) await window.aero.reusarFonte();
          const novo = await S().capturarTela({ fonteId: fonte.id, fonte, preset: A.gpu.presetUsuario(), audio: false });
          const nv = novo.getVideoTracks()[0]; if (!nv) continue;
          if (!ch || ch.tela !== st) { nv.stop(); return; }
          nv.contentHint = 'motion';
          st.getVideoTracks().forEach((t) => { st.removeTrack(t); try { t.stop(); } catch (_) { /* ok */ } }); st.addTrack(nv);
          trocar('tela', nv); for (const par of ch.pares.values()) if (par.pj) S().aplicarQualidadePeer(par.pj);
          aoTerminar(nv); A.log.info('tela da chamada: captura retomada'); return;
        } catch (e) { A.log.aviso('tela da chamada: não deu para retomar', e && e.message); }
      }
      pararTela();
    } finally { if (ch) ch.recuperandoTela = false; }
  }
  function pararTela() {
    const st = ch && ch.tela; if (!st) return;
    ch.tela = null; A.evt.emit('chamada:tela', false);
    encerrarCtlDeMim();
    if (A.plat.desktop && window.aero && window.aero.gpu && window.aero.gpu.transmitindo) window.aero.gpu.transmitindo(false).catch(() => {});
    for (const par of ch.pares.values()) { if (par.pj && par.pj.senders.size) { desligarTelaJogo(par); renegociar(par); } acertarJogo(par); }
    st.getTracks().forEach((t) => t.stop());
    if (A.captura && S().local.audioNativo) A.captura.pararAudio();
    const s = S();
    s.pararChamada();
    if (window.aero && window.aero.protegerJanela && s.local.protegida) window.aero.protegerJanela(false).catch(() => {});
    s.local.protegida = false; s.local.audioNativo = false;
    trocar('tela', null); trocar('somTela', null);
    avisarEstado(); pintarTudo();
  }
  CH.desligar = () => {
    if (!ch) return;
    sinal('*', '', { t: 'sair' });
    encerrar(true);
  };
  function encerrar(som) {
    if (!ch) return;
    if (ch.tela) pararTela();
    if (meuCtlCh) CH.sairControle();
    if (A.entrada && A.entrada.contexto() === ctx) { A.evt.emit('chctl:fechada'); A.entrada.usar(null); }
    ctlDeMim.clear(); meuCtlCh = null;
    const c = ch; ch = null; CH.ativa = null; sujarCtl();
    // toda saída avisa o servidor (desligar, recusada, erro): senão a conversa ficava com uma "chamada em andamento" fantasma
    if (c.noServidor) avisarServidor(c.saindo && !c.pares.size ? 'cancelar' : 'sair', {}, c).catch(() => {}); // ninguém atendeu: para de tocar nos outros
    pararToque();
    c.timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); clearTimeout(c.sozinhoT);
    for (const par of c.pares.values()) { try { par.pc.close(); } catch (_) { /* ok */ } Object.values(par.som || {}).forEach((s) => s.parar()); if (par.portaAberta && window.aero && window.aero.porta) window.aero.porta.fechar(par.portaAberta).catch(() => {}); } // (1.0.26) as portas no roteador fecham junto
    [c.mic, c.cam].forEach((t) => t && t.stop());
    largarMic();
    CH._telaCheia = null; // (1.0.8) não segura a janela (e o chat) da chamada que acabou
    if (c.ui) { c.ui.limpar(); const el = c.ui.el; el.classList.add('saindo'); setTimeout(() => el.remove(), 320); document.documentElement.removeAttribute('data-cham-max'); document.documentElement.removeAttribute('data-cham-jogo'); }
    if (som) A.som.tocar('cham-sai'); // (0.7.0) o som de sair
    A.evt.emit('chamada:fim');
    vivaAplicar(false, true); // (1.0.3) o som do celular volta ao normal
  }
  // (1.0.3) viva-voz no celular: ligado por padrão (a escolha fica guardada). O Android às vezes devolve o som ao alto-falante de ouvido
  // quando o microfone reabre, então aplica de novo logo depois de entrar
  function vivaPlugin() { const N = A.plat.apk && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AeroNotif; return N && N.vivaVoz ? N : null; }
  function vivaLigado() { return A.cfg.v.vivaVoz !== false; }
  // (1.0.20) por onde sai o som da chamada: "auto" (fone Bluetooth > fone com fio > alto-falante) é o padrão; quem tinha escolhido o modo
  // chamada fica com "autoOuvido" (o fone ainda vem primeiro). Na janelinha a pessoa escolhe uma saída fixa: falante, ouvido, fio, bt
  const SAIDAS = ['auto', 'autoOuvido', 'falante', 'ouvido', 'fio', 'bt'];
  function saidaCel() { const v = A.cfg.v.saidaCel; return SAIDAS.includes(v) ? v : (A.cfg.v.vivaVoz === false ? 'autoOuvido' : 'auto'); }
  let rotaCel = null, saidasCel = [];
  // (1.0.10) o viva-voz ainda ficava mudo em alguns celulares (Samsung, Android 16): o log da chamada guarda o estado do som do aparelho
  // (modo, saída, volumes) e o do app (motor de som, nível que está saindo) toda vez que muda, para achar a causa pelo relatório
  let vivaUlt = '';
  const DISP = { 1: 'ouvido', 2: 'alto-falante', 3: 'fone com fio', 4: 'fone com fio', 7: 'bluetooth', 22: 'fone usb', 26: 'bluetooth le' };
  function vivaLog(r, on) {
    if (!r || !ch) return;
    const c = A.som.ctx, s = S();
    // o nível da voz que chega de cada pessoa (no Android ela toca pelo elemento de áudio, fora da saída do Web Audio)
    let nivel = 0;
    for (const par of ch.pares.values()) for (const so of Object.values(par.som || {})) { const m = so && so.medidor; if (!m) continue; const d = new Uint8Array(m.fftSize); m.getByteTimeDomainData(d); let q = 0; for (const v of d) { const x = (v - 128) / 128; q += x * x; } nivel = Math.max(nivel, Math.sqrt(q / d.length)); }
    const usos = Array.isArray(r.usos) ? (r.usos.includes(2) ? ' | vozes como chamada' : ' | vozes como mídia') + (r.aec === false ? ' (sem cancelador de eco)' : '') : '';
    const txt = 'viva-voz ' + (on ? 'ligado' : 'desligado') + (r.rota ? ' | escolha ' + saidaCel() + ' -> ' + r.rota : '') + (r.ok === false ? ' (o aparelho recusou)' : '') + usos + ' | modo ' + (r.modo == null ? '?' : r.modo) + ' | saída ' + (r.disp == null ? (r.falante ? 'alto-falante' : '?') : DISP[r.disp] || ('tipo ' + r.disp)) + (r.fone ? ' | fone conectado' : '')
      + (r.maxVoz ? ' | volume da chamada ' + r.volVoz + '/' + r.maxVoz : '') + (r.maxMidia ? ' | volume de mídia ' + r.volMidia + '/' + r.maxMidia : '')
      + ' | som do app ' + (c ? c.state : 'sem motor') + (s && s.volume != null ? ' vol ' + Math.round(s.volume * 100) + '%' : '') + (s && s.porElemento ? ' pelo elemento' : '') + (nivel > 0.002 ? ' | chegando voz' : ' | sem voz chegando');
    const chave = txt.replace(/ \| chegando voz| \| sem voz chegando/, '');
    if (chave !== vivaUlt) { vivaUlt = chave; A.log.info(txt); }
  }
  // reabrir: depois de o Android trocar o lugar do som, a saída das vozes é aberta de novo (o Android só aplica a escolha a uma saída nova; sem
  // isso o botão trocava o desenho e o som continuava onde estava). Só no toque do botão e uma vez ao entrar: reabrir é um corte de ~0,2 s
  function vivaAplicar(on, fim, reabrir) {
    const N = vivaPlugin(); if (!N) return;
    try {
      Promise.resolve(N.vivaVoz({ on: !!on, fim: !!fim, alto: !!(reabrir && on), saida: saidaCel() })).then((r) => {
        if (fim) { vivaUlt = ''; rotaCel = null; return; }
        if (r && Array.isArray(r.saidas)) saidasCel = r.saidas;
        if (r && r.rota && r.rota !== rotaCel) { rotaCel = r.rota; document.querySelectorAll('.cham-viva').forEach(CH.pintarViva); }
        // só o OUVIDO precisa das vozes como "chamada"; alto-falante, fone com fio e Bluetooth tocam também como mídia
        if (r && r.rota) on = r.rota !== 'ouvido';
        if (reabrir && ch) trocarSaida(on, r);
        vivaLog(r, on);
      }).catch(() => {});
    } catch (e) { /* ok */ }
  }
  // (1.0.12) o navegador do celular decide UMA vez se as vozes saem como "mídia" (sempre no alto-falante, ignora o ouvido) ou como "chamada"
  // (vai para onde o Android mandar, na hora). E ele reaproveita a mesma saída por 5 s depois de fechada: reabrir em 0,2 s (1.0.11) pegava
  // a mesma saída de mídia e o botão não mudava nada. Agora: se a pessoa quer o ouvido e as vozes estão como mídia, fecha e espera a saída
  // velha morrer (5,6 s, uma vez por chamada) para abrir uma de chamada. Daí em diante ouvido e alto-falante trocam na hora
  function trocarSaida(on, r) {
    const s = S(); if (!s.reabrirSaidaEls) return;
    if (!Array.isArray(r && r.usos)) { if (s.reabrirSaidaEls()) A.log.info('viva-voz: saída das vozes aberta de novo (' + (on ? 'alto-falante' : 'ouvido') + ')'); return; } // app antigo
    const chamada = r.usos.includes(2);
    if (on || chamada || ch.reabriuLongo || r.aec === false) return;
    ch.reabriuLongo = true;
    if (s.reabrirSaidaEls(5600)) {
      A.log.info('viva-voz: as vozes saíam como mídia; abrindo de novo como chamada (ouvido)');
      setTimeout(() => { const N = vivaPlugin(); if (N && ch) Promise.resolve(N.vivaVoz({ on: vivaLigado(), fim: false })).then((x) => vivaLog(x, vivaLigado())).catch(() => {}); }, 7500);
    }
  }
  CH.vivaVoz = (on) => {
    A.cfg.v.vivaVoz = !!on; A.cfg.v.saidaCel = on ? 'falante' : 'ouvido'; A.cfg.salvar();
    if (ch) vivaAplicar(on, false, true);
    document.querySelectorAll('.cham-viva').forEach(CH.pintarViva);
    A.som.tocar('clique');
  };
  // (1.0.5) o botão troca entre viva-voz (alto-falante) e modo chamada (som no ouvido), com o desenho de cada um; aparece na chamada aberta
  // e na faixa da chamada dentro da conversa
  CH.temViva = () => !!vivaPlugin();
  const NOME_SAIDA = { falante: () => T('Alto-falante (viva-voz)', 'Speaker'), ouvido: () => T('Ouvido (modo chamada)', 'Earpiece (call mode)'), fio: () => T('Fone com fio', 'Wired headphones'), bt: () => T('Bluetooth', 'Bluetooth') };
  const ICONE_SAIDA = { falante: 'vivaVoz', ouvido: 'telefone', fio: 'fones', bt: 'fones' };
  CH.pintarViva = (b) => {
    const rota = rotaCel || (vivaLigado() ? 'falante' : 'ouvido');
    b.classList.toggle('ativo', rota !== 'ouvido'); b.setAttribute('aria-pressed', String(rota !== 'ouvido'));
    const t = T('Saída do som: ', 'Sound output: ') + NOME_SAIDA[rota]() + T(' (toque para escolher)', ' (tap to choose)');
    b.title = t; b.setAttribute('aria-label', t);
    const nome = ICONE_SAIDA[rota] || 'vivaVoz';
    const ic = b.querySelector('.ic'); if (ic) ic.replaceWith(A.icone(nome, +(ic.getAttribute('width') || 20)));
  };
  // (1.0.20) a janelinha: escolher por onde sai o som (automático, alto-falante, ouvido e, quando conectados, fone com fio e Bluetooth)
  CH.escolherSaida = (ev) => {
    const atual = saidaCel(), tem = new Set(saidasCel.map((x) => x.k));
    const nomeBt = (saidasCel.find((x) => x.k === 'bt' && x.nome && x.nome !== 'null') || {}).nome;
    const escolher = (v) => { A.cfg.v.saidaCel = v; if (v === 'falante' || v === 'ouvido') A.cfg.v.vivaVoz = v === 'falante'; A.cfg.salvar(); if (ch) vivaAplicar(v !== 'ouvido' && v !== 'autoOuvido', false, true); A.som.tocar('clique'); };
    const it = (v, texto, icone) => ({ texto: (atual === v ? '✓ ' : '') + texto, icone, sel: atual === v, onclick: () => escolher(v) });
    A.ui.menuContexto(ev, [
      it('auto', T('Automático (fone quando conectado)', 'Automatic (headphones when connected)'), 'vivaVoz'),
      it('falante', NOME_SAIDA.falante(), 'vivaVoz'),
      it('ouvido', NOME_SAIDA.ouvido(), 'telefone'),
      tem.has('fio') ? it('fio', NOME_SAIDA.fio(), 'fones') : null,
      tem.has('bt') ? it('bt', 'Bluetooth' + (nomeBt ? ': ' + nomeBt : ''), 'fones') : null,
    ].filter(Boolean));
  };
  CH.botaoViva = (criar) => { if (!vivaPlugin()) return null; const b = criar('vivaVoz', '', (e) => CH.escolherSaida(e && e.currentTarget ? e : { ancora: b, type: 'click', currentTarget: b })); b.classList.add('cham-viva'); CH.pintarViva(b); return b; };
  // (1.0.20) plugou ou tirou um fone, ou o Bluetooth conectou: escolhe a saída de novo na hora
  let ouvindoSaidas = false;
  A.evt.on('chamada:entrou', () => {
    const N = vivaPlugin(); if (!N || !N.addListener || ouvindoSaidas) return; ouvindoSaidas = true;
    try { N.addListener('somSaidas', () => { if (ch) setTimeout(() => { if (ch) vivaAplicar(vivaLigado(), false, true); }, 400); }); } catch (_) { /* ok */ }
  });
  // (1.0.7) celular: a chamada continua com o Aero em segundo plano (o Android congelava o app e a pessoa caía ao abrir outra coisa).
  // Liga depois do microfone (o Android 14 só deixa segurar o microfone em segundo plano com a permissão já dada)
  const fundoCel = (on) => { const N = vivaPlugin(); if (!N || !N.emChamada) return; try { Promise.resolve(N.emChamada({ on: !!on, titulo: on ? T('Em chamada no Aero', 'In an Aero call') : '' })).catch(() => {}); } catch (e) { /* ok */ } };
  A.evt.on('chamada:entrou', () => { [400, 3000].forEach((t) => setTimeout(() => { if (ch) fundoCel(true); }, t)); });
  A.evt.on('chamada:fim', () => fundoCel(false));
  A.evt.on('chamada:entrou', () => { if (!vivaPlugin()) return; [0, 900, 2500, 6000].forEach((t) => setTimeout(() => { if (ch) vivaAplicar(vivaLigado(), false, t === 2500); }, t)); });
  // (1.0.8) celular: o Android pausa o motor de som do app (foi para o fundo, outro app pegou o som, o microfone reiniciou) e desfaz o viva-voz
  // sozinho; a pessoa ficava sem ouvir ninguém até sair da chamada. Durante a chamada, confere a cada 2 s e retoma o que o sistema desfez
  let vigiaSomCel = 0, ultViva = 0;
  const conferirSomCel = (forcarViva) => {
    if (!ch) return;
    const c = A.som.ctx;
    if (c && c.state !== 'running' && c.state !== 'closed') { A.log.aviso('chamada: o som do app estava ' + c.state + ', retomando'); c.resume().catch(() => {}); try { S().reativarAudio(); } catch (_) { /* ok */ } }
    if (vivaPlugin() && (forcarViva || Date.now() - ultViva > 8000)) { ultViva = Date.now(); vivaAplicar(vivaLigado()); }
  };
  A.evt.on('chamada:entrou', () => { if (!A.plat.celular) return; clearInterval(vigiaSomCel); vigiaSomCel = setInterval(() => conferirSomCel(false), 2000); });
  A.evt.on('chamada:fim', () => { clearInterval(vigiaSomCel); vigiaSomCel = 0; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ch && A.plat.celular) conferirSomCel(true); });
  // (0.6.9) o servidor tirou um aparelho da chamada (o app dele fechou, a internet caiu): ele sai da tela na hora, com a tela compartilhada
  // dele (antes ficava a imagem parada por até 20 s, até a conexão direta desistir)
  let retomouEm = 0;
  A.evt.on('hub:chamada-estado', (e) => {
    // (1.0.8) o servidor tirou ESTE aparelho da chamada (ficou sem internet mais que o tempo de espera) mas ele continua nela: volta sozinho,
    // sem aviso de "iniciou uma chamada" (antes ficava numa chamada só dele até sair e entrar de novo)
    if (ch && e && e.cid === ch.cid && ch.noServidor && !ch.avisando && H.dev && (!e.cham || (e.cham.id === ch.id && Array.isArray(e.cham.devs) && !e.cham.devs.includes(H.dev))) && Date.now() - retomouEm > 5000) {
      retomouEm = Date.now(); const c = ch; A.log.aviso('chamada: o servidor não tinha mais este aparelho na chamada; voltando');
      avisarServidor('entrar', { retomar: true }, c).then((r) => adotarId(c, r)).catch(() => {});
    }
    // (1.0.28) a chamada que vale nesta conversa (a do servidor) tem OUTRO número e a minha não tem ninguém ligado: entro nela
    if (ch && e && e.cid === ch.cid && e.cham && e.cham.id && e.cham.id !== ch.id && ch.pronto && !ch.avisando && semNinguem(ch)
      && Array.isArray(e.cham.devs) && e.cham.devs.length) { juntarNaDoServidor(e.cham.id, 'o servidor tem outra chamada nesta conversa'); return; }
    if (!ch || !e || e.cid !== ch.cid || !e.cham || e.cham.id !== ch.id || !Array.isArray(e.cham.devs)) return;
    const devs = new Set(e.cham.devs);
    ch.outrosNoServidor = e.cham.devs.some((d) => d !== H.dev); // (1.0.27) alguém além de mim está na chamada (atendeu)
    // (1.0.27) quem está "reconectando" (a internet dele caiu) fica: o servidor o tira depois de 25 s sem sinal, mas a conexão entre vocês
    // volta sozinha quando a internet dele voltar (a do adaptador de rede que cai ao entrar na call levava mais que isso). Antes ela era
    // apagada aqui, e o que ele mandava ao voltar não achava mais nada deste lado: ele ficava sozinho na chamada até alguém sair e entrar
    for (const par of [...ch.pares.values()]) if (par.dev && !devs.has(par.dev) && Date.now() - (par.criado || 0) > 8000 && !(par.caiuDesde && Date.now() - par.caiuDesde < 120000)) { removerPar(par); vigiarSozinho(); }
  });
  // (0.6.9) o app está fechando: avisa que saiu, para a tela e fecha as conexões na hora (os outros não ficam com a tela parada na frente)
  CH.saidaRapida = () => {
    if (!ch) return;
    sinal('*', '', { t: 'sair' });
    if (ch.noServidor) avisarServidor('sair', {}, ch).catch(() => {});
    try { if (ch.tela) ch.tela.getTracks().forEach((t) => t.stop()); } catch (_) { /* ok */ }
    for (const par of ch.pares.values()) { try { par.pc.close(); } catch (_) { /* ok */ } }
  };
  // (0.6.0) a chamada é do APARELHO: entrei nela por outro aparelho da mesma conta, e o servidor avisou ESTE aparelho; ele sai sem derrubar o outro
  A.evt.on('hub:chamada-trocou', (e) => { if (!ch || ch.cid !== e.cid || ch.id !== e.id) return; A.ui.toast(T('A chamada continuou no seu outro aparelho.', 'The call moved to your other device.'), { ms: 4000 }); ch.noServidor = false; CH.desligar(); });
  // saiu da conta: a chamada desta conta acaba aqui
  CH.encerrarTudo = () => { if (ch) CH.desligar(); if (tocando) fecharTocando(); };

  // ---------- quem está falando (a bolha acende) ----------
  const nivelDe = (an) => { if (!an) return 0; const d = new Uint8Array(an.fftSize); an.getByteTimeDomainData(d); let s2 = 0; for (const v of d) { const x = (v - 128) / 128; s2 += x * x; } return Math.sqrt(s2 / d.length); };
  // (0.7.1) a fala tem pausas entre as sílabas: medindo um instante só, a bolinha verde piscava ou nem acendia. Agora ela fica acesa
  // até meio segundo depois do último som (como no Discord)
  const SEGURA_FALA = 500;
  const falouAgora = (chave, sim) => { if (!ch) return false; const f = ch.falou || (ch.falou = {}); if (sim) f[chave] = Date.now(); return Date.now() - (f[chave] || 0) < SEGURA_FALA; };
  // (1.0.1) o ruído de fundo constante (ventilador, supressão desligada) passava do limite fixo e a pessoa ficava "falando" para sempre
  // (o anel de fala não parava mais). Agora cada um tem um piso que acompanha o ruído (desce na hora, sobe devagar) e só conta som acima dele
  const pisoFala = (chave, v, folga) => {
    const p = ch.pisos || (ch.pisos = {});
    // (1.0.3) enquanto a pessoa fala (som bem acima do piso) o piso quase não sobe: antes ele subia junto com a voz e a bolinha apagava
    // no meio de uma fala comprida
    const ant = p[chave], atual = ant == null ? v : v < ant ? v : ant + (v - ant) * (v > ant * 3 + 0.01 ? 0.0008 : 0.02);
    p[chave] = atual;
    return v > atual * folga[0] + folga[1];
  };
  // (1.0.3) "Foto animada só quando fala" (Aparência > Na chamada): a foto animada (GIF) de cada um fica parada no primeiro quadro e só anima
  // enquanto a pessoa fala. Desligada, tudo como antes
  const gifFala = () => A.cfg.v.chamGifFala === true;
  function gifDaFala(el, on) {
    if (!el || !A.animPerfil || !A.animPerfil.quadro) return;
    el.querySelectorAll('.cham-av .avatar img, .avatar img').forEach((img) => {
      const real = img.dataset.gifReal || img.getAttribute('src') || '';
      if (!/\/api\/avatar\//.test(real)) return;
      if (!gifFala() || on) { if (img.dataset.gifReal) { delete img.dataset.gifReal; img.dataset.animOn = '1'; img.src = real; } return; }
      if (img.dataset.gifReal) return;
      A.animPerfil.quadro(real).then((q) => { if (!q || !gifFala() || el.classList.contains('falando') || img.dataset.gifReal || !img.isConnected) return; img.dataset.gifReal = real; img.src = q; });
    });
  }
  CH.gifFala = (v) => { A.cfg.v.chamGifFala = !!v; A.cfg.salvar(); if (ch && ch.ui) ch.ui.el.querySelectorAll('.cham-tile').forEach((t) => gifDaFala(t, t.classList.contains('falando'))); document.querySelectorAll('.tk-cham-bolha').forEach((b) => gifDaFala(b, b.classList.contains('falando'))); };
  // (1.0.22) a faixa da chamada dentro da conversa (talk.js) também segue a opção: antes as fotos animadas dela mexiam o tempo todo
  CH.gifDaFala = (el, on, antes) => { if (on !== antes || (gifFala() && !on && el.querySelector('.avatar img[src*="/api/avatar/"]:not([data-gif-real])'))) gifDaFala(el, on); };
  const marcarFala = (el, on) => {
    if (!el) return;
    const antes = el.classList.contains('falando');
    if (A.extras && A.extras.fala) A.extras.fala(el, on); else el.classList.toggle('falando', on);
    if (on) el._ultFala = Date.now();
    if (on !== antes || (gifFala() && !on && el.querySelector('.avatar img[src*="/api/avatar/"]:not([data-gif-real])'))) gifDaFala(el, on); // (a foto pode ter sido refeita)
    // (1.0.2) alguém que estava escondido na janelinha/mini começou a falar: troca quem aparece
    if (on && !antes && ch && ch.ui && ch.modo !== 'max' && (el.classList.contains('fora-pequena') || ch.ui.miniAvs.dataset.n > 3)) pintarPequenos();
  };
  // (1.0.2) com muita gente: na janelinha (PiP) só 3 pessoas (quem está falando primeiro, depois quem falou por último) e um "+N";
  // na minimizada, 3 fotinhas do mesmo jeito e o "+N"
  const PEQ_MAX = 3;
  function pintarPequenos() {
    if (!ch || !ch.ui) return;
    const ui = ch.ui;
    const tiles = [...ui.pessoas.children].filter((t) => t.classList.contains('cham-tile') && !t.classList.contains('eu'));
    const ordem = tiles.slice().sort((a, b) => (b.classList.contains('falando') - a.classList.contains('falando')) || ((b._ultFala || 0) - (a._ultFala || 0)) || (tiles.indexOf(a) - tiles.indexOf(b)));
    const muitos = tiles.length > PEQ_MAX + 1;
    const vis = new Set(muitos ? ordem.slice(0, PEQ_MAX) : tiles);
    tiles.forEach((t) => t.classList.toggle('fora-pequena', !vis.has(t)));
    ui.el.classList.toggle('pip-muitos', muitos);
    let mais = ui.pessoas.querySelector(':scope > .cham-mais');
    if (muitos) {
      if (!mais) { mais = h('button', { type: 'button', class: 'cham-mais', title: T('Ver todo mundo', 'See everyone'), onclick: () => CH.modo('max') }); }
      mais.textContent = '+' + (tiles.length - PEQ_MAX); ui.pessoas.append(mais);
    } else if (mais) mais.remove();
    const avs = ordem.slice(0, PEQ_MAX).map((t) => t._pessoa).filter(Boolean);
    const total = tiles.length;
    ui.miniAvs.dataset.n = total;
    ui.miniAvs.replaceChildren(...avs.map((p) => A.ui.avatar(p, 30)), ...(total > PEQ_MAX ? [h('span', { class: 'cham-mini-mais' }, '+' + (total - PEQ_MAX))] : []));
  }
  // (1.0.2) a grade da maximizada com mais de 9 pessoas: o maior quadro que cabe, com as colunas que aproveitam melhor o espaço
  function pintarGrade() {
    if (!ch || !ch.ui) return;
    const ui = ch.ui, el = ui.el;
    const n = [...ui.pessoas.children].filter((t) => t.classList.contains('cham-tile')).length;
    const grade = ch.modo === 'max' && !el.classList.contains('com-palco') && n > 9;
    el.toggleAttribute('data-muitos', grade);
    if (!grade) { el.style.removeProperty('--tw'); return; }
    const W = ui.pessoas.clientWidth - 4, H = ui.pessoas.clientHeight - 12, gap = 8;
    if (W <= 0 || H <= 0) return;
    let melhor = 40;
    for (let c = 1; c <= n; c++) {
      const r = Math.ceil(n / c);
      const w = Math.min((W - (c - 1) * gap) / c, ((H - (r - 1) * gap) / r) * 4 / 3);
      if (w > melhor) melhor = w;
    }
    el.style.setProperty('--tw', Math.floor(melhor) + 'px');
  }
  // (1.0.3) o nível de quem fala: o maior entre o som que toca aqui (num trecho mais longo) e o nível que vem marcado em cada pacote de
  // áudio (o mesmo que o WebRTC usa; vale também sem Web Audio e não depende do volume que você escolheu para a pessoa)
  const nivelPar = (par) => {
    let v = nivelDe(par.som && par.som.voz && par.som.voz.medidor);
    try {
      const f = par.rxVoz && par.rxVoz.getSynchronizationSources && par.rxVoz.getSynchronizationSources()[0];
      if (f && typeof f.audioLevel === 'number' && Math.abs(performance.timeOrigin + performance.now() - f.timestamp) < 400) v = Math.max(v, f.audioLevel);
    } catch (_) { /* navegador sem isso */ }
    return v;
  };
  // (1.0.29) e do lado de quem ouve: a pessoa está muda há mais de 1,5 s e mesmo assim chega voz dela (um aparelho/versão com o mudo
  // falhando)? A voz dela para de tocar AQUI até ela desmutar. Quem muta normalmente manda silêncio e nunca cai nisto
  function calarSeVazar(par, v) {
    const s = par.som && par.som.voz;
    if (!par.mudo) { par.vazou = 0; if (par.calado) { par.calado = false; if (s && s.calar) s.calar(false); } return; }
    if (par.calado || !s || !s.calar || !par.mudoDesde || Date.now() - par.mudoDesde < 1500) return;
    par.vazou = v > 0.03 ? (par.vazou || 0) + 1 : 0;
    if (par.vazou < 3) return;
    par.calado = true; s.calar(true);
    A.log.aviso('chamada: ' + par.codigo + ' está mudo mas a voz continuava chegando: calada aqui até desmutar');
  }
  function medirFalas() {
    if (!ch || !ch.ui) return;
    aplicarMudo(true);
    for (const par of ch.pares.values()) {
      const v = nivelPar(par);
      calarSeVazar(par, v);
      const on = falouAgora(par.chave, !par.mudo && v > 0.02 && pisoFala(par.chave, v, [1.8, 0.006])) && !par.mudo;
      marcarFala(par.tile, on); par.falando = on;
      // (1.0.2) o volume acima do ruído (0 a 1) vai para o anel de fala, que brinca com ele
      if (A.extras && A.extras.volume) A.extras.volume(par.codigo, on ? Math.sqrt(Math.max(0, Math.min(1, (v - ((ch.pisos && ch.pisos[par.chave]) || 0) * 1.8 - 0.006) / 0.13))) : 0);
    }
    const v = A.mic.ativo ? A.mic.nivel() : 0;
    ch.euFalando = falouAgora('eu', !ch.mudo && A.mic.ativo && v > 0.45 && pisoFala('eu', v, [1, 0.1]) && A.mic.aberto) && !ch.mudo;
    marcarFala(ch.ui.euTile, ch.euFalando);
    // (1.0.2) a foto grande no palco (quem você pôs em destaque, sem câmera): fala junto com a janelinha da pessoa
    const pa = ch.ui.palcoAtual, pf = !!(pa && pa.tipo === 'foto' && (pa.eu ? ch.euFalando : ch.pares.has(pa.chave) && ch.pares.get(pa.chave).falando));
    if (ch.ui.palcoAv && pf !== ch.ui.palcoAv.classList.contains('falando')) marcarFala(ch.ui.palcoAv, pf);
    if (ch.ui.cantoEls && ch.ui.cantoEls.size) for (const [id, el] of ch.ui.cantoEls) { const par = ch.pares.get(id.split('|')[0]), f = !!(par && par.falando); if (f !== el.classList.contains('falando')) el.classList.toggle('falando', f); } // (1.0.2) quem fala, no cantinho
    if (A.extras && A.extras.volume) A.extras.volume(eu().codigo, ch.euFalando ? Math.max(0, Math.min(1, (v - Math.max(0.45, ((ch.pisos && ch.pisos.eu) || 0) + 0.1)) / 0.32)) : 0);
  }
  // qualidade da conexão (o "sinal" da barra). (0.8.4) Não é mais o pior tempo de ida e volta entre todo mundo (a internet ruim de uma
  // pessoa deixava o sinal de todos vermelho): é o SEU — com quem você está vendo em destaque ou a tela compartilhada, senão a sua melhor conexão
  // (0.8.3) roda a cada 1 s (o número de ms fica à vista, sem passar o mouse); as conferências mais pesadas continuam a cada 2 s
  // (0.8.7) o SEU ms: o tempo da sua internet até o servidor mais perto (o tempo entre duas pessoas é o mesmo dos dois lados, então cada um
  // mostrava o mesmo número). Mede a cada 2 s, usa o menor das últimas 3 medidas (tira os picos) e conta aos outros quando muda
  let pingN = 0, pingVoando = false, msAvisado = 0, msAvisadoEm = 0;
  async function medirMeuMs() {
    if (!ch || pingVoando) return; pingN++; // (0.9.3) mede a cada 1 s (antes a cada 2 s)
    pingVoando = true; const c = ch;
    try {
      // (1.0.0) no navegador o relógio da página atrasa (aba ocupada desenhando o vídeo, aba em segundo plano) e o ms pulava para 500;
      // agora vale o tempo de rede que o próprio navegador anota da requisição (Resource Timing), sem a espera da página
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 4000), t0 = performance.now(), u = API.servidor + '/ping?n=' + pingN;
      const r = await fetch(u, { cache: 'no-store', signal: ctl.signal }); clearTimeout(to);
      if (!r.ok && r.status !== 204) throw new Error('ping ' + r.status);
      let v = performance.now() - t0;
      try {
        await r.arrayBuffer(); // (a anotação do navegador só aparece depois de ler a resposta)
        const e = performance.getEntriesByName(new URL(u, location.href).href).pop();
        if (e) { const ini = e.requestStart || e.fetchStart, fim = e.responseStart || e.responseEnd; if (ini > 0 && fim > ini) v = Math.min(v, fim - ini); }
        if (pingN % 50 === 0 && performance.getEntriesByType('resource').length > 200) performance.clearResourceTimings(); // a lista não enche (cheia, o navegador para de anotar)
      } catch (_) { /* fica a medida de antes */ }
      c.pings = [...(c.pings || []).slice(-2), v];
    } catch (_) { c.pings = [...(c.pings || []).slice(-2), 4000]; }
    finally { pingVoando = false; }
    if (ch !== c) return;
    c.meuMs = Math.max(1, Math.round(Math.min(...c.pings)));
    if (Math.abs(c.meuMs - msAvisado) >= 3 || (c.meuMs !== msAvisado && Date.now() - msAvisadoEm > 2000)) /* (0.9.3) a outra pessoa vê o seu ms quase na hora */ { msAvisado = c.meuMs; msAvisadoEm = Date.now(); if (c.pares.size) { const txt = '{"t":"ms","v":' + c.meuMs + '}'; let faltou = false; for (const par of c.pares.values()) if (!(par.msDc && enviarCtl(par.chave, txt))) faltou = true; if (faltou) sinal('*', '', { t: 'ms', v: c.meuMs }); } } // (1.0.0) direto pelo canal da chamada; pelo servidor só para quem ainda não tem o canal aberto (ou uma versão antiga)
  }
  let sinalN = 0;
  // (1.0.3) o ms até o servidor: a cada 1 s nos primeiros 10 s e por mais 5 s sempre que muda; parado, a cada 5 s (o número na tela continua
  // o mesmo, só sem pedir ao servidor toda hora). O tempo entre as pessoas (getStats) continua a cada 1 s
  let msRapido = 0, msUltimo = 0;
  function talvezMedirMeuMs() {
    if (!ch) return;
    const v = ch.meuMs || 0;
    if (v && msUltimo && Math.abs(v - msUltimo) > Math.max(8, msUltimo * 0.25)) msRapido = 5;
    msUltimo = v;
    if ((ch.msN = (ch.msN || 0) + 1) <= 10 || msRapido > 0 || sinalN % 5 === 0) { if (msRapido > 0) msRapido--; medirMeuMs(); }
  }
  async function medirSinal() {
    talvezMedirMeuMs();
    if (!ch || !ch.ui) return;
    let melhor = 0; const pesado = (sinalN++ & 1) === 0;
    if (!A.naFrente() && S() && S().previas) S().previas(); // (1.0.17) a prévia da minha tela/câmera para com o app atrás do jogo
    for (const par of ch.pares.values()) {
      if (par.pc.connectionState !== 'connected') continue;
      let aud = -1;
      let bytes = 0, rx = null;
      try { const r = await par.pc.getStats(); aud = 0; rx = r; r.forEach((x) => { if (x.type === 'candidate-pair' && x.nominated) { if (x.currentRoundTripTime != null) par.rtt = x.currentRoundTripTime * 1000; bytes += x.bytesReceived || 0; } if (x.type === 'inbound-rtp' && x.kind === 'audio') aud += x.packetsReceived || 0; }); } catch (_) { /* ok */ }
      vozParada(par, aud, bytes);
      if (rx) folgaVoz(par, rx);
      prioridades(par); // (1.0.17) a voz na frente sempre (antes só com a minha tela no ar)
      if (pesado) { vigiarPerda(par); vigiarVerde(par); vigiarPreto(par); vigiarCongelada(par); } // (só com a tela no ar, como antes)
      if (par.rtt && (!melhor || par.rtt < melhor)) melhor = par.rtt;
    }
    if (!ch || !ch.ui) return;
    const ok = (par) => par && par.pc.connectionState === 'connected' && par.rtt;
    const telas = [...ch.pares.values()].filter((par) => par.tela && ok(par));
    const vendo = ok(ch.pares.get(ch.foco)) ? ch.pares.get(ch.foco) : telas.length === 1 ? telas[0] : null;
    ch.rttVendo = vendo ? vendo.rtt : melhor; // (o tempo entre as pessoas continua valendo por dentro)
    const meu = ch.meuMs || 0, b = ch.ui.bSinal;
    b.dataset.nivel = nivelMs(meu);
    b.title = meu ? T('Sua conexão: ', 'Your connection: ') + meu + ' ms' : T('Sua conexão', 'Your connection');
    const ms = meu ? meu + ' ms' : '';
    if (ch.ui.msEl.textContent !== ms) ch.ui.msEl.textContent = ms;
  }

  // ---------- a interface ----------
  const fmt = (ms) => { const s = Math.floor(ms / 1000); const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60; return (hh ? hh + ':' + String(mm).padStart(2, '0') : mm) + ':' + String(ss).padStart(2, '0'); };
  // o tamanho do avatar da chamada vem do CSS (pequeno na sua prévia, no PiP e no celular): sem o --t fixo no próprio elemento
  const semTamanho = (av) => { av.style.removeProperty('--t'); return av; };
  // (1.0.3) pinta de novo só o anel e a moldura de uma pessoa (as janelinhas dela e a foto grande), sem refazer a chamada
  function remarcar(cod) {
    if (!A.extras || !cod) return;
    document.querySelectorAll('.cham-tile').forEach((t) => { if (t._pessoa && t._pessoa.codigo === cod) A.extras.marcarChamada(t, cod); });
    const ui = ch && ch.ui; if (ui && ui.palcoAv && ui.palcoAv.dataset.de === cod && ui.palco && ui.palco.dataset.tipo === 'foto') A.extras.marcarChamada(ui.palcoAv, cod);
  }
  A.evt.on('perfil', () => { const eu = A.api && A.api.eu; if (!ch || !eu) return; remarcar(eu.codigo); avisarEstado(); }); // você trocou: a sua prévia e quem está com você
  function tile(pessoa, { eu: ehEu, videoEl } = {}) {
    const quadro = h('div', { class: 'cham-quadro' }, videoEl || null, h('div', { class: 'cham-av' }, semTamanho(A.ui.avatar(pessoa, 96))), h('span', { class: 'cham-mudo', title: T('Microfone desligado', 'Microphone off') }, A.icone('micOff', 16)), h('span', { class: 'cham-surdo', title: T('Som desligado: não está ouvindo', 'Sound off: not listening') }, A.icone('fonesOff', 16))); // (1.0.3)
    const el = h('div', { class: 'cham-tile' + (ehEu ? ' eu' : '') }, quadro,
      h('div', { class: 'cham-nome' }, h('span', {}, ehEu ? T('Você', 'You') : nomeDe(pessoa.codigo) || pessoa.nome), h('span', { class: 'cham-pontos' }, h('i'), h('i'), h('i'))));
    el._pessoa = pessoa;
    return A.extras ? A.extras.marcarChamada(el, pessoa.codigo) : el; // (1.0.0) o anel de fala e a moldura da câmera da pessoa (só aqui, em quem vê)
  }
  function tilePar(par) {
    par.tile = tile(pessoaDe(par.codigo), { videoEl: par.camEl });
    par.tile.querySelector('.cham-quadro').append(h('span', { class: 'cham-tile-ms', 'aria-live': 'off' })); pintarMsPar(par); // (0.8.7) o ms dela, na janelinha dela
    // volume desta pessoa só para você (fica guardado pela conta dela)
    par.tile.addEventListener('contextmenu', (ev) => { ev.preventDefault(); volumePessoa(par, par.tile); });
    // (1.0.0) quem está mostrando a tela (e ela não está grande) ganha o botão "Assistir": ele põe a tela no palco; o clique no resto do
    // quadro só destaca a pessoa. Com a tela dela já grande, o clique só fixa ela ali (nada pula de lugar)
    const bAssistir = h('button', { type: 'button', class: 'cham-assistir', title: T('Assistir a tela', 'Watch the screen') }, A.icone('tela', 15), h('span', {}, T('Assistir', 'Watch')));
    bAssistir.addEventListener('click', (ev) => { ev.stopPropagation(); if (!ch) return; ch.foco = null; CH.focar(par.chave); });
    par.tile.querySelector('.cham-quadro').append(bAssistir);
    par.tile.querySelector('.cham-quadro').addEventListener('click', () => {
      if (!ch) return;
      const p = ch.ui && ch.ui.palcoAtual, telaDela = !!(p && p.tipo === 'tela' && p.chave === par.chave);
      if (telaDela && !p.foco) { ch.foco = par.chave; ch.focoPessoa = false; ch.semAuto = false; pintarTudo(); return; }
      CH.focar(par.chave, { pessoa: !telaDela && !!(par.tela && temVideo(par.midia.tela)) });
    });
    return par.tile;
  }
  function volumePessoa(par, ancora) {
    const s = par.som && par.som.voz; if (!s || !s.volume) return;
    const v = h('b', {}, s.volume() + '%');
    const sl = A.ui.slider({ min: 0, max: 200, valor: s.volume(), oninput: (x) => { s.volume(x); v.textContent = x + '%'; } });
    // (0.9.6) o que a sala tinha e a chamada não: a linha com a qualidade da tela que chega e o botão para pedir outro formato de vídeo
    // (só o que VOCÊ recebe dessa pessoa muda; a transmissão dela para os outros continua igual)
    const telaInfo = par.tela ? h('div', { class: 'peq suave selecionavel' }, T('Medindo a tela...', 'Measuring the screen...')) : null;
    const trocar = par.tela ? A.ui.btn(T('Imagem com defeito? Trocar formato', 'Broken picture? Switch format'), { peq: true, tipo: 'sec', onclick: () => {
      sinal(par.codigo, par.dev, { t: 'jogo', d: { codecFalhou: (par.pj && par.pj.codecRecebido) || 'manual', motivo: 'manual' } });
      if (par.pj) par.pj.avisouCodec = true;
      A.ui.toast(T('Pedi outro formato de vídeo. A imagem volta em alguns segundos.', 'Asked for another video format. The picture comes back in a few seconds.'));
    } }) : null;
    A.ui.popover(ancora, h('div', { class: 'col', estilo: { gap: '8px' } }, h('div', { class: 'linha entre' }, h('span', {}, T('Volume para você', 'Volume for you')), v), sl, telaInfo, trocar), { largura: 300, titulo: nomeDe(par.codigo) });
    if (telaInfo) {
      let antes = null;
      const medir = async () => {
        if (!telaInfo.isConnected || !ch || ch.pares.get(par.chave) !== par) { clearInterval(t); return; }
        try {
          const r = await par.pc.getStats(); let vid = null, cp = null; const cand = new Map();
          r.forEach((x) => {
            if (x.type === 'inbound-rtp' && x.kind === 'video' && (!vid || (x.bytesReceived || 0) > (vid.bytesReceived || 0))) vid = x;
            if (x.type === 'candidate-pair' && (x.nominated || x.selected) && x.state === 'succeeded') cp = x;
            if (x.type === 'local-candidate' || x.type === 'remote-candidate') cand.set(x.id, x);
          });
          if (!vid) return;
          const mbps = antes ? Math.max(0, ((vid.bytesReceived - antes.b) * 8) / ((vid.timestamp - antes.t) * 1000)) : 0; antes = { b: vid.bytesReceived, t: vid.timestamp };
          const ms = cp && cp.currentRoundTripTime != null ? Math.round(cp.currentRoundTripTime * 1000) : null;
          const rele = cp && [cand.get(cp.localCandidateId), cand.get(cp.remoteCandidateId)].some((c) => c && c.candidateType === 'relay');
          telaInfo.textContent = [Math.round(vid.framesPerSecond || 0) + ' fps', vid.frameWidth ? vid.frameWidth + '×' + vid.frameHeight : null, mbps.toFixed(1) + ' Mbps', ms != null ? ms + ' ms' : null, cp ? (rele ? T('via retransmissor', 'via relay') : T('direto', 'direct')) : null].filter(Boolean).join(' · ');
        } catch (_) { /* a conexão fechou */ }
      };
      const t = setInterval(medir, 1000); medir();
    }
  }
  // (0.7.2) o volume de uma pessoa a partir de outro lugar (botão direito na foto dela na faixa da chamada do chat)
  // (0.9.1) no Android, vídeo ainda sem imagem mostrava o "play" cinza gigante do sistema (ex.: ao sair e voltar para a chamada); agora fica
  // transparente e a tela aparece assim que chega o primeiro quadro. Tudo só em quem assiste: nada muda na transmissão de quem compartilha
  function tocarQuandoChegar(video, st) {
    const t = st && st.getVideoTracks()[0]; if (!t) return;
    // (1.0.8) a trilha pode durar mais que o vídeo (a tela some e volta, a chamada acaba): ela não segura o vídeo velho na memória (nenhuma
    // função aqui guarda o vídeo direto, só a referência fraca; senão o vídeo prendia a janela da chamada antiga inteira)
    const vr = typeof WeakRef === 'function' ? new WeakRef(video) : { v: video, deref() { return this.v; } };
    const ir = () => { const v = vr.deref(); if (!v || v.srcObject !== st) { t.removeEventListener('unmute', ir); return; } if (v.paused) v.play().catch(() => {}); };
    t.addEventListener('unmute', ir);
    setTimeout(() => { const v = vr.deref(); if (v && v.srcObject === st && v.readyState < 2 && t.readyState === 'live') { v.srcObject = null; v.srcObject = st; v.play().catch(() => {}); } }, 2500);
  }
  CH.volumePessoa = (codigo, ancora) => { const par = ch && [...ch.pares.values()].find((p) => p.codigo === codigo); if (par) volumePessoa(par, ancora); return !!par; };
  // quem aparece grande (o "palco"):
  //  - a pessoa que você clicou (como no Discord): a tela dela se estiver compartilhando, senão a câmera, senão a foto; clicar de novo volta;
  //  - sem ninguém escolhido: a tela compartilhada mais recente (de alguém, ou a sua se só você compartilha).
  CH.juntos = (v) => { A.cfg.v.chamJuntos = !!v; A.cfg.salvar(); if (ch && ch.ui) { pintarTudo(); CH.ajustarJanela(); } };
  // (1.0.0) { pessoa: true }: a pessoa (câmera ou foto) em vez da tela dela; sem isso, a tela dela se estiver compartilhando
  CH.focar = (chave, { pessoa = false } = {}) => {
    if (!ch) return;
    const mesmo = ch.foco === chave && !!ch.focoPessoa === !!pessoa;
    ch.foco = mesmo ? null : chave; ch.focoPessoa = !mesmo && !!pessoa; ch.semAuto = false; zoomReset();
    A.som.tocar(ch.foco ? 'abrir' : 'fechar'); pintarTudo();
  };
  const temVideo = (st) => !!(st && st.getVideoTracks().some((t) => t.readyState === 'live'));
  function quemNoPalco() {
    const doPar = (par, soPessoa) => {
      if (!soPessoa && par.tela && temVideo(par.midia.tela)) return { st: par.midia.tela, nome: T('Tela de ', 'Screen of ') + nomeDe(par.codigo), tipo: 'tela', chave: par.chave };
      if (par.cam && temVideo(par.midia.cam)) return { st: par.midia.cam, nome: nomeDe(par.codigo), tipo: 'cam', chave: par.chave, aj: par.aj };
      return { st: null, pessoa: pessoaDe(par.codigo), nome: nomeDe(par.codigo), tipo: 'foto', chave: par.chave };
    };
    const meu = () => {
      if (ch.tela && S().local.kms) return { st: S().previewSeguro() ? S().streamPrevia() : null, nome: T('Você está transmitindo direto da placa', 'You are streaming straight from the GPU'), tipo: 'tela', eu: true }; // (o quadrinho que vai na trilha não é a imagem)
      if (ch.tela) return { st: new MediaStream(ch.tela.getVideoTracks()), nome: T('Você está compartilhando a tela', 'You are sharing your screen'), tipo: 'tela', eu: true };
      const c = viva(ch.cam); if (c) return { st: new MediaStream([c]), nome: T('Você', 'You'), tipo: 'cam', eu: true };
      return { st: null, pessoa: eu(), nome: T('Você', 'You'), tipo: 'foto', eu: true };
    };
    if (ch.foco === 'eu') return { ...meu(), foco: true };
    if (ch.foco && ch.pares.has(ch.foco)) return { ...doPar(ch.pares.get(ch.foco), ch.focoPessoa), foco: true };
    if (ch.foco) ch.foco = null; // a pessoa saiu da chamada
    if (ch.semAuto) return null;
    const remotas = [...ch.pares.values()].filter((p) => p.tela && temVideo(p.midia.tela)).sort((a, b) => b.telaDesde - a.telaDesde);
    if (remotas.length) return doPar(remotas[0]);
    if (ch.tela) return meu();
    return null;
  }
  // zoom no palco (roda do mouse, arrastar para mover, botões; duplo clique = tela cheia)
  const zoom = { z: 1, x: 0, y: 0 };
  function zoomReset() { zoom.z = 1; zoom.x = 0; zoom.y = 0; aplicarZoom(); }
  function aplicarZoom() {
    if (!ch || !ch.ui) return;
    const lim = (v) => Math.max(-50 * (zoom.z - 1), Math.min(50 * (zoom.z - 1), v)); // não deixa a imagem sair do quadro
    zoom.x = lim(zoom.x); zoom.y = lim(zoom.y);
    ch.ui.palcoMidia.style.transform = zoom.z > 1 ? `scale(${zoom.z}) translate(${zoom.x / zoom.z}%, ${zoom.y / zoom.z}%)` : '';
    ch.ui.palco.classList.toggle('com-zoom', zoom.z > 1);
    ch.ui.zoomTxt.textContent = Math.round(zoom.z * 100) + '%';
  }
  CH.zoom = (fator) => { zoom.z = Math.max(1, Math.min(5, fator === 0 ? 1 : zoom.z * fator)); if (zoom.z === 1) { zoom.x = 0; zoom.y = 0; } aplicarZoom(); };

  // gira e espelha o <video> da câmera; girado de lado, aumenta (quadrinhos, cobrindo) ou diminui (palco, cabendo inteiro) para ocupar o quadro
  function ajustarVideo(el, aj, espelhoLocal, cobrir) {
    const a = ajOk(aj), sx = (a.h !== !!espelhoLocal) ? -1 : 1, sy = a.v ? -1 : 1;
    let k = 1;
    if (a.r % 180) { const w = el.clientWidth, hh = el.clientHeight; if (w && hh) k = cobrir ? Math.max(w / hh, hh / w) : Math.min(w / hh, hh / w); }
    const t = !a.r && sx === 1 && sy === 1 ? 'none' : `rotate(${a.r}deg) scale(${sx * k}, ${sy * k})`;
    if (el.style.transform !== t) el.style.transform = t;
  }
  // (1.0.2) O CANTINHO: com uma tela grande no palco, as câmeras de quem está na chamada ficam num cantinho por cima dela (como no Discord).
  // Dá para arrastar: da fila de pessoas para a tela (põe no canto, inclusive a tela de alguém quando é uma câmera que está grande), do canto
  // de volta para a fila (fica só lá embaixo) e de um lugar do canto para outro (a ordem). Vale só para você, nesta chamada
  const cantoDe = () => ch.canto || (ch.canto = { ordem: [], dentro: new Set(), fora: new Set() });
  function itensCanto(p) {
    if (!p || p.tipo === 'foto' || ch.modo !== 'max') return [];
    const c = cantoDe(), l = [];
    for (const par of ch.pares.values()) {
      for (const tipo of ['cam', 'tela']) {
        const st = tipo === 'cam' ? (par.cam && temVideo(par.midia.cam) ? par.midia.cam : null) : (par.tela && temVideo(par.midia.tela) ? par.midia.tela : null);
        if (!st || (!p.eu && p.chave === par.chave && p.tipo === tipo)) continue; // o que já está grande não vai para o canto
        const id = par.chave + '|' + tipo;
        if (c.fora.has(id) || (!(tipo === 'cam' && p.tipo === 'tela') && !c.dentro.has(id))) continue; // sozinhas, só as câmeras por cima de uma tela
        l.push({ id, par, tipo, st });
      }
    }
    const pos = (x) => { const i = c.ordem.indexOf(x.id); return i < 0 ? 1e6 : i; };
    return l.sort((a, b) => pos(a) - pos(b));
  }
  CH.itemArrastavel = (par) => { // da fila: a tela da pessoa (se não for ela que está grande), senão a câmera
    const p = ch && ch.ui && ch.ui.palcoAtual; if (!par || !p) return '';
    const grande = (tipo) => !p.eu && p.chave === par.chave && p.tipo === tipo;
    if (par.tela && temVideo(par.midia.tela) && !grande('tela')) return par.chave + '|tela';
    if (par.cam && temVideo(par.midia.cam) && !grande('cam')) return par.chave + '|cam';
    return '';
  };
  CH.moverCanto = (id, onde, antesDe) => { // onde: 'canto' ou 'fila'
    if (!ch || !id) return; const c = cantoDe();
    c.ordem = c.ordem.filter((x) => x !== id);
    if (onde === 'fila') { c.fora.add(id); c.dentro.delete(id); } else {
      c.fora.delete(id); c.dentro.add(id);
      const vis = itensCanto(ch.ui && ch.ui.palcoAtual).map((x) => x.id).filter((x) => x !== id);
      for (const x of vis) if (!c.ordem.includes(x)) c.ordem.push(x); // a ordem que está na tela passa a valer
      const i = antesDe ? c.ordem.indexOf(antesDe) : -1;
      if (i >= 0) c.ordem.splice(i, 0, id); else c.ordem.push(id);
    }
    pintarTudo();
  };
  function pintarCanto(p) {
    const ui = ch.ui, cx = ui.canto; if (!cx) return;
    const itens = itensCanto(p), vivos = new Set(itens.map((x) => x.id));
    for (const [id, el] of ui.cantoEls) if (!vivos.has(id)) { const v = el.querySelector('video'); if (v) v.srcObject = null; el.remove(); ui.cantoEls.delete(id); }
    let anterior = null;
    for (const it of itens) {
      let el = ui.cantoEls.get(it.id);
      if (!el) {
        const v = h('video', { autoplay: true, playsinline: true, poster: SEM_POSTER }); v.muted = true;
        el = h('div', { class: 'cham-canto-item', draggable: 'true', 'data-id': it.id, 'data-tipo': it.tipo, title: T('Arraste para mudar a ordem, ou para a fila embaixo para tirar daqui', 'Drag to reorder, or to the row below to remove it from here') },
          v, h('span', { class: 'cham-canto-nome' }));
        el.addEventListener('click', () => CH.focar(it.par.chave));
        ui.cantoEls.set(it.id, el);
      }
      const v = el.querySelector('video');
      if (v.srcObject !== it.st) { v.srcObject = it.st; v.play().catch(() => {}); }
      if (it.tipo === 'cam') ajustarVideo(v, it.par.aj, false, true); else if (v.style.transform) v.style.transform = '';
      const nome = it.tipo === 'tela' ? T('Tela de ', 'Screen of ') + nomeDe(it.par.codigo) : nomeDe(it.par.codigo);
      const n = el.querySelector('.cham-canto-nome'); if (n.textContent !== nome) n.textContent = nome;
      el.classList.toggle('falando', !!it.par.falando);
      if ((anterior ? anterior.nextElementSibling : cx.firstElementChild) !== el) { if (anterior) anterior.after(el); else cx.prepend(el); }
      anterior = el;
    }
    cx.hidden = !itens.length;
    // na fila de baixo, quem está com a câmera no canto aparece com a foto (a câmera não fica repetida)
    for (const par of ch.pares.values()) if (par.tile) {
      const comVideo = !!(par.cam && temVideo(par.midia.cam));
      par.tile.classList.toggle('com-video', comVideo && !vivos.has(par.chave + '|cam'));
      par.tile.draggable = !!CH.itemArrastavel(par);
    }
  }
  function pintarVideos() {
    if (!ch || !ch.ui) return;
    for (const par of ch.pares.values()) if (par.camEl) ajustarVideo(par.camEl, par.aj, false, true);
    ajustarVideo(ch.ui.euVideo, ajCam(), true, true);
    const p = ch.ui.palcoAtual;
    if (p && p.tipo === 'cam') ajustarVideo(ch.ui.palcoVideo, p.eu ? ajCam() : p.aj, !!p.eu, false);
    else if (ch.ui.palcoVideo.style.transform) ch.ui.palcoVideo.style.transform = '';
  }
  CH.ajusteCamera = (mudar) => {
    A.cfg.v.camAjuste = ajOk({ ...ajCam(), ...mudar }); A.cfg.salvar();
    if (ch) { avisarEstado(); pintarVideos(); }
  };
  // (1.0.3) QUEM TRANSMITE: a prévia da própria tela só anda com o Aero à vista. Com o jogo na frente ela era desenhada a 60 fps mesmo assim
  // (o app não "dorme" atrás do jogo, para a transmissão não parar) e disputava a placa com o jogo e com a captura. Só a prévia daqui pausa:
  // a captura e o que os outros recebem não mudam. Volta na hora quando o Aero aparece
  // (1.0.11) quem é da conversa e não está na chamada: dá para chamar de novo de dentro dela
  const foraDaChamada = () => {
    if (!ch) return [];
    const c = conversa(ch.cid); if (!c) return [];
    const dentro = new Set([...ch.pares.values()].map((p) => p.codigo)), meu = eu().codigo;
    return (c.membros || []).filter((m) => m && m.codigo && m.codigo !== meu && !dentro.has(m.codigo));
  };
  const chamandoDe = new Map(); // codigo -> até quando o botão fica em "Chamando…"
  function abrirChamar(ancora) {
    const U = A.ui, l = foraDaChamada().slice(0, 60);
    if (!l.length || !ch) return;
    const meu = ch;
    const lista = h('div', { class: 'np-opcoes cham-chamar-lista' }, ...l.map((m) => {
      const nome = nomeDe(m.codigo) || m.nome || m.codigo;
      const st = h('small', { class: 'cham-chamar-st' }), b = h('button', { type: 'button', class: 'np-opcao' }, U.avatar(m, 28), h('span', { class: 'np-opcao-nome' }, h('b', {}, nome)), st, A.icone('telefone', 15));
      const pintar = () => { const ja = (chamandoDe.get(m.codigo) || 0) > Date.now(); b.disabled = ja; b.classList.toggle('chamando', ja); st.textContent = ja ? T('Chamando…', 'Calling…') : T('Chamar', 'Call'); };
      b.onclick = async () => {
        if (b.disabled || ch !== meu) return;
        chamandoDe.set(m.codigo, Date.now() + 20000); pintar(); setTimeout(() => { if (b.isConnected) pintar(); }, 20100);
        try { await avisarServidor('chamar', { alvo: m.codigo }); A.som.tocar('chamada-saida'); U.toast(T('Chamando ', 'Calling ') + nome + '…', { ms: 2600 }); }
        catch (e) { chamandoDe.delete(m.codigo); pintar(); U.toast((e && e.message) || String(e), { tipo: 'erro' }); }
      };
      pintar(); return b;
    }));
    U.popover(ancora, [lista], { largura: 290, titulo: T('Chamar para a chamada', 'Call into the call') });
  }
  // (1.0.25) QUEM ESTÁ ASSISTINDO: no canto de baixo à esquerda da tela grande, as fotos de quem está vendo essa tela (somem com o resto dos
  // controles quando o mouse para). Passando o mouse elas se abrem para o lado e, em cima de cada foto, aparecem o nome e a #
  function pintarVendo(p) {
    const ui = ch.ui, box = ui.vendo; if (!box) return;
    let lista = null;
    if (p && p.tipo === 'tela') lista = p.eu ? quemVeMinha() : ((ch.pares.get(p.chave) || {}).assistem || null);
    const k = lista && lista.length ? lista.join(',') : '';
    box.hidden = !k; if (box.dataset.k === k) return; box.dataset.k = k;
    if (!k) { box.replaceChildren(); return; }
    const meu = API.eu && API.eu.codigo;
    const avs = h('div', { class: 'cham-vendo-avs' }, ...lista.map((cod, i) => {
      const pe = cod === meu ? { ...(API.eu || {}), codigo: cod } : pessoaDe(cod);
      const nome = cod === meu ? T('Você', 'You') : pe.nome || nomeDe(cod);
      return h('span', { class: 'cham-vendo-p', estilo: { '--i': i, 'z-index': String(lista.length - i) } }, A.ui.avatar(pe, 28),
        h('span', { class: 'cham-vendo-nome' }, h('b', {}, nome), pe.tag ? h('small', {}, '#' + pe.tag) : null));
    }));
    box.style.setProperty('--n', String(lista.length));
    box.replaceChildren(h('span', { class: 'cham-vendo-ico', title: T('Assistindo', 'Watching') }, A.icone('olho', 15), h('b', {}, String(lista.length))), avs);
  }
  function pintarTudo() {
    if (!ch || !ch.ui) return;
    const ui = ch.ui, n = ch.pares.size;
    if (ui.bChamar) ui.bChamar.hidden = !!ch.saindo || !foraDaChamada().length;
    for (const par of ch.pares.values()) {
      if (!par.tile) continue;
      const comVideo = par.cam && par.midia.cam && par.midia.cam.getVideoTracks().some((t) => t.readyState === 'live');
      if (comVideo && par.camEl.srcObject !== par.midia.cam) { par.camEl.srcObject = par.midia.cam; par.camEl.play().catch(() => {}); }
      par.tile.classList.toggle('com-video', !!comVideo);
      par.tile.classList.toggle('mudo', par.mudo);
      par.tile.classList.toggle('surdo', !!par.surdo);
      par.tile.classList.toggle('conectando', par.pc.connectionState !== 'connected');
      par.tile.classList.toggle('na-tela', par.tela);
    }
    // eu
    const cam = viva(ch.cam);
    if (cam && (!ui.euVideo.srcObject || ui.euVideo.srcObject.getVideoTracks()[0] !== cam)) ui.euVideo.srcObject = new MediaStream([cam]);
    if (!cam) ui.euVideo.srcObject = null;
    ui.euTile.classList.toggle('com-video', !!cam);
    ui.euTile.classList.toggle('mudo', ch.mudo);
    ui.euTile.classList.toggle('surdo', S().volume <= 0);
    ui.euTile.classList.toggle('na-tela', !!minhaTela()); // (1.0.2) o selo TELA também no seu quadro quando você mostra a tela
    // palco (tela compartilhada)
    // (1.0.2) a tela (ou câmera) que estava grande sumiu (a pessoa parou de mostrar ou saiu): volta para a chamada normal e sai da tela
    // cheia, em vez de ficar um quadro vazio
    const antes = ui.palcoAtual;
    let p = quemNoPalco();
    const sumiu = !!(antes && antes.tipo !== 'foto' && (!p || (p.tipo === 'foto' && (antes.eu ? p.eu : p.chave === antes.chave))));
    if (sumiu && p && p.foco) { ch.foco = null; p = quemNoPalco(); }
    if (sumiu && (!p || p.tipo === 'foto') && ui.palco.classList.contains('cheio') && CH._telaCheia) CH._telaCheia(false);
    ui.palcoAtual = p;
    const idPalco = p ? (p.eu ? 'eu' : p.chave) + ':' + p.tipo : '';
    if (p && ui.idPalco && idPalco !== ui.idPalco) { ui.palco.classList.remove('trocou'); void ui.palco.offsetWidth; ui.palco.classList.add('trocou'); } // (1.0.0) troca suave
    ui.idPalco = idPalco;
    // alguém começou a compartilhar a tela: o chat abre no canto sozinho (uma vez por compartilhamento; dá para fechar)
    if (p && !p.foco && !ui.el.classList.contains('com-palco') && ch.modo === 'max' && ui.abrirChat && !ui.chatAberto() && !A.plat.celular && !matchMedia('(max-width: 760px)').matches) ui.abrirChat(true); // (0.9.0) só quando alguém compartilha a tela, e nunca no celular (lá o chat cobria a chamada)
    if (p && !ui.el.classList.contains('com-palco')) ui.el.classList.add('palco-quieto'); // (1.0.2) a tela entrou: os controles por cima dela só aparecem com o mouse em cima
    ui.el.classList.toggle('com-palco', !!p);
    ui.el.classList.toggle('com-foco', !!(p && p.foco));
    const chaveFoco = ch.foco;
    for (const par of ch.pares.values()) if (par.tile) {
      par.tile.classList.toggle('em-foco', par.chave === chaveFoco);
      par.tile.classList.toggle('no-palco', !!(p && p.foco && !p.eu && p.tipo !== 'tela' && p.chave === par.chave)); // (1.0.13) no celular, quem está grande não se repete na fileira
      par.tile.classList.toggle('tela-fora', !!(par.tela && temVideo(par.midia.tela)) && !(p && p.tipo === 'tela' && p.chave === par.chave)); // (1.0.0) o "Assistir"
    }
    ui.euTile.classList.toggle('em-foco', chaveFoco === 'eu');
    ui.euTile.classList.toggle('no-palco', !!(p && p.foco && p.eu && p.tipo !== 'tela'));
    // (0.7.9) outra pessoa em destaque: você aparece na fila com os outros, para dar para voltar para você com um clique
    // (1.0.2) "todo mundo junto": você fica no meio com os outros, sem a linha; só vai para a fila de baixo (com todos) quando alguém está no palco
    const juntos = A.cfg.v.chamJuntos === true && ch.modo === 'max';
    ui.el.classList.toggle('juntos', juntos); ui.euTile.classList.toggle('juntos-eu', juntos);
    const euNaFila = juntos || !!p; // (1.0.0) com qualquer tela ou pessoa no palco, você fica na fileira de baixo junto com os outros
    if (euNaFila && ui.euTile.parentNode !== ui.pessoas) ui.pessoas.append(ui.euTile);
    else if (!euNaFila && ui.euTile.parentNode === ui.pessoas) ui.pessoas.nextElementSibling.after(ui.euTile);
    if (p) {
      const trilha = p.st && p.st.getVideoTracks()[0];
      if (trilha && (!ui.palcoVideo.srcObject || ui.palcoVideo.srcObject.getVideoTracks()[0] !== trilha)) { ui.palcoVideo.srcObject = p.st; ui.palcoVideo.play().catch(() => {}); tocarQuandoChegar(ui.palcoVideo, p.st); zoomReset(); }
      if (!trilha) ui.palcoVideo.srcObject = null;
      ui.palco.dataset.tipo = p.tipo; ui.palcoVideo.classList.toggle('espelho', !!(p.eu && p.tipo === 'cam'));
      if (p.tipo === 'foto' && ui.palcoAv.dataset.de !== (p.pessoa.codigo || '')) { ui.palcoAv.replaceChildren(A.ui.avatar(p.pessoa, 180)); ui.palcoAv.dataset.de = p.pessoa.codigo || ''; ui.palcoAv.classList.remove('falando'); }
      if (p.tipo === 'foto' && A.extras) A.extras.marcarChamada(ui.palcoAv, p.pessoa.codigo); // (1.0.2) a foto grande também tem o anel de fala da pessoa
      ui.palcoNome.textContent = p.nome;
    } else ui.palcoVideo.srcObject = null;
    { const q = p && p.tipo === 'tela' && !p.eu ? ch.pares.get(p.chave) : null; ui.avisoMin.hidden = !(q && q.telaMin && Date.now() - q.telaMin < 10000); } // (1.0.26) apaga sozinho em 10 s se parar de chegar
    pintarCanto(p);
    pintarVendo(p);
    pintarVideos();
    // chamando (antes de alguém atender): as bolhas de quem foi chamado
    ui.pessoas.querySelectorAll('.cham-tile.chamando').forEach((t) => { if (!ch.saindo || n) t.remove(); });
    // cabeçalho e botões
    ui.estado.textContent = ch.inicio ? fmt(Date.now() - ch.inicio) : ch.saindo && !n ? T('chamando', 'calling') : T('conectando…', 'connecting…');
    pintarPequenos();
    ui.el.dataset.pessoas = String(Math.max(1, ui.pessoas.querySelectorAll(':scope > .cham-tile').length));
    pintarGrade();
    const bt = (b, ico, ligado, tit) => { if (!b) return; b.replaceChildren(A.icone(ico, 22)); b.classList.toggle('ativo', !!ligado); b.title = tit; b.setAttribute('aria-label', tit); };
    bt(ui.bMic, ch.mudo ? 'micOff' : 'mic', false, ch.mudo ? T('Ligar microfone', 'Unmute') : T('Desligar microfone', 'Mute'));
    ui.bMic.classList.toggle('desligado', ch.mudo);
    bt(ui.bCam, cam ? 'video' : 'videoOff', !!cam, cam ? T('Desligar câmera', 'Turn camera off') : T('Ligar câmera', 'Turn camera on'));
    bt(ui.bTela, 'enviarTela', !!ch.tela, ch.tela ? T('Parar de compartilhar', 'Stop sharing') : T('Compartilhar a tela', 'Share screen'));
    ui.miniMic.replaceChildren(A.icone(ch.mudo ? 'micOff' : 'mic', 18)); ui.miniMic.classList.toggle('desligado', ch.mudo);
    const mudoGeral = S().volume <= 0;
    bt(ui.bSom, mudoGeral ? 'mudo' : 'volume', false, mudoGeral ? T('Ligar o som', 'Unmute sound') : T('Som (mudo geral)', 'Sound (mute all)')); ui.bSom.classList.toggle('desligado', mudoGeral);
    if (ui.pintarCtl) ui.pintarCtl();
  }

  // (0.7.6) a setinha da câmera: escolher qual câmera usar (fica guardada); com a câmera ligada, troca na hora
  async function escolherCamera(ancora) {
    const U = A.ui;
    let devs = [];
    try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch (_) { /* sem lista */ }
    if (!ch || !ancora.isConnected) return;
    const ligada = viva(ch.cam), idLigada = ligada && ligada.getSettings ? ligada.getSettings().deviceId : '', escolhida = idLigada || A.cfg.v.camera || '';
    const corpo = h('div', { class: 'col', estilo: { gap: '6px' } });
    if (!devs.length) corpo.append(h('div', { class: 'peq suave' }, T('Nenhuma câmera encontrada.', 'No camera found.')));
    devs.forEach((d, i) => {
      const sel = escolhida ? d.deviceId === escolhida : i === 0;
      corpo.append(U.btn(d.label || T('Câmera ', 'Camera ') + (i + 1), { icone: sel ? 'check' : 'camera', tipo: sel ? 'ok' : 'sec', onclick: () => { pop.fechar(); CH.usarCamera(d.deviceId); } }));
    });
    // (1.0.0) corrigir a imagem: a câmera pode vir espelhada, de cabeça para baixo ou deitada; quem está na chamada vê do jeito escolhido aqui
    const aj = ajCam(), linhaAj = h('div', { class: 'cam-aj' });
    const pintarAj = () => {
      const a = ajCam();
      linhaAj.replaceChildren(
        U.btn(T('Espelhar', 'Mirror'), { icone: 'espelhar', tipo: a.h ? 'ok' : 'sec', peq: true, titulo: T('Inverter o lado (esquerda e direita)', 'Flip sides (left and right)'), onclick: () => { CH.ajusteCamera({ h: !ajCam().h }); pintarAj(); } }),
        U.btn(T('Virar', 'Flip'), { icone: 'virar', tipo: a.v ? 'ok' : 'sec', peq: true, titulo: T('De cabeça para baixo', 'Upside down'), onclick: () => { CH.ajusteCamera({ v: !ajCam().v }); pintarAj(); } }),
        U.btn(a.r ? a.r + '°' : T('Girar', 'Rotate'), { icone: 'girar', tipo: a.r ? 'ok' : 'sec', peq: true, titulo: T('Girar 90°', 'Rotate 90°'), onclick: () => { CH.ajusteCamera({ r: (ajCam().r + 90) % 360 }); pintarAj(); } }),
        a.h || a.v || a.r ? U.btn(T('Voltar ao normal', 'Reset'), { icone: 'atualizar', tipo: 'sec', peq: true, onclick: () => { CH.ajusteCamera({ h: false, v: false, r: 0 }); pintarAj(); } }) : null);
    };
    void aj; pintarAj();
    corpo.append(h('div', { class: 'pop-sec' }, h('b', {}, T('Imagem', 'Image'))), linhaAj, h('div', { class: 'peq suave' }, T('Se a sua câmera aparece ao contrário, corrija aqui. Todo mundo na chamada vê do jeito que você deixar.', 'If your camera looks reversed, fix it here. Everyone on the call sees it the way you set it.')));
    corpo.append(U.btn(ligada ? T('Desligar a câmera', 'Turn camera off') : T('Ligar a câmera', 'Turn camera on'), { icone: ligada ? 'videoOff' : 'video', tipo: 'sec', peq: true, onclick: () => { pop.fechar(); CH.camera(); } }));
    const pop = U.popover(ancora, corpo, { largura: 320, titulo: T('Câmera', 'Camera') });
  }
  CH.usarCamera = async (id) => {
    A.cfg.v.camera = id || ''; A.cfg.salvar();
    if (!ch || !viva(ch.cam)) return;
    if (ch.cam.getSettings && ch.cam.getSettings().deviceId === id) return;
    const velha = ch.cam; velha.stop(); // (algumas câmeras não abrem duas vezes ao mesmo tempo)
    const v = await abrirCamera(); if (!ch) { if (v) v.stop(); return; }
    ch.cam = v; trocar('cam', viva(v)); avisarEstado(); pintarTudo();
  };

  // MAXIMIZADA, JANELINHA (pip) ou MINIMIZADA
  // ---------- a chamada dentro do chat (0.5.9-5, como no Discord) ----------
  // O Aero Talk desenha no topo da conversa as bolhas de quem está na chamada e os botões. Estando no chat da própria chamada, a
  // janelinha (PiP) some (a faixa do chat faz o papel dela); saindo do chat, ela volta. A tela maximizada continua igual.
  CH.estado = () => {
    if (!ch) return null;
    return {
      cid: ch.cid, id: ch.id, modo: ch.modo, inicio: ch.inicio, chamando: ch.saindo && !ch.pares.size,
      eu: { codigo: eu().codigo, nome: eu().nome, av: eu().av, mudo: ch.mudo, surdo: S().volume <= 0, cam: !!viva(ch.cam), tela: !!ch.tela, falando: !!ch.euFalando && !ch.mudo },
      pares: [...ch.pares.values()].map((par) => ({ codigo: par.codigo, mudo: par.mudo, surdo: !!par.surdo, cam: par.cam, tela: par.tela, falando: !!par.falando && !par.mudo, conectado: par.pc.connectionState === 'connected' })),
    };
  };
  // (1.0.0) o mudo geral (deixar de ouvir a chamada), o mesmo na barra grande e na faixa da conversa
  let volAntes = 1;
  CH.mudoSom = () => { const s = S(); s.reativarAudio(); if (s.volume > 0) { volAntes = s.volume; s.definirVolume(0); A.som.tocar('som-off'); } else { s.definirVolume(volAntes || 1); A.som.tocar('som-on'); } if (ch && ch.ui) pintarTudo(); if (ch) avisarEstado(); A.evt.emit('talk:cham', { cid: ch && ch.cid }); }; // (1.0.3) os outros veem que você não está ouvindo
  CH.opcoesSom = (b) => A.mixer.audio(b);
  CH.opcoesTela = (b) => opcoesTela(b);
  CH.opcoesCamera = (b) => escolherCamera(b);
  CH.opcoesMic = (b) => A.mixer.mic(b, { ligado: () => !!ch && !ch.mudo, alternar: async () => CH.mudo(), reiniciar: () => A.mic.reiniciar() });
  const noChatDaChamada = () => { const p = ch && document.querySelector('.tk-cham-palco[data-cid="' + ch.cid + '"]'); return !!(p && p.isConnected && p.getClientRects().length); };
  CH.ajustarJanela = () => { if (!ch || !ch.ui) return; ch.ui.el.classList.toggle('escondida-no-chat', ch.modo !== 'max' && noChatDaChamada()); };

  const modoPequeno = () => (A.cfg.v.chamPequena === 'mini' ? 'mini' : 'pip'); // (0.7.2) o modo pequeno que você deixou da última vez
  CH.modo = (m) => {
    if (!ch || !ch.ui) return;
    const el = ch.ui.el;
    if (m === 'max') Object.assign(el.style, { left: '', top: '', right: '', bottom: '', transform: '' }); // a maximizada ocupa tudo; a janelinha volta ao canto
    if (m !== 'max' && CH._telaCheia && ch.ui && ch.ui.palco.classList.contains('cheio')) CH._telaCheia(false); // (0.6.0) janelinha/pílula: sai da tela cheia antes
    ch.modo = m;
    el.classList.toggle('modo-max', m === 'max'); el.classList.toggle('modo-pip', m === 'pip'); el.classList.toggle('modo-mini', m === 'mini');
    document.documentElement.toggleAttribute('data-cham-max', m === 'max'); // (0.5.9-9) chamada em tela cheia: o fundo para (app.css)
    el.setAttribute('aria-modal', m === 'max' ? 'true' : 'false');
    A.som.tocar(m === 'max' ? 'abrir' : 'fechar');
    // (0.7.2) cada modo pequeno no lugar dele (o lugar da pílula não serve para a janelinha, que é maior); sem lugar salvo, o canto padrão.
    // E o app lembra qual dos dois você usa (janelinha ou minimizada)
    if (m !== 'max') { Object.assign(el.style, { left: '', top: '', right: '', bottom: '', transform: '', translate: '' }); A.cfg.v.chamPequena = m; A.cfg.salvar(); }
    if (m !== 'max' && ch.ui.arrJanela) requestAnimationFrame(() => requestAnimationFrame(() => ch && ch.ui && ch.modo === m && ch.ui.arrJanela.aplicarSalva()));
    pintarTudo(); CH.ajustarJanela(); A.evt.emit('chamada:modo', m);
  };

  function montarJanela() {
    const U = A.ui;
    const euVideo = h('video', { autoplay: true, playsinline: true, poster: SEM_POSTER }); euVideo.muted = true;
    const euTile = tile(eu(), { eu: true, videoEl: euVideo });
    const pessoas = h('div', { class: 'cham-pessoas' });
    // quem está sendo chamado (antes de atender): a foto dele grande com "chamando" e os pontinhos, como no Skype
    if (ch.saindo) {
      const c = conversa(ch.cid);
      (c ? (c.membros || []).filter((m) => m.codigo !== eu().codigo).slice(0, 9) : []).forEach((m) => { const t = tile(m); t.classList.add('chamando'); pessoas.append(t); });
    }
    const palcoVideo = h('video', { autoplay: true, playsinline: true, poster: SEM_POSTER }); palcoVideo.muted = true;
    const palcoAv = h('div', { class: 'cham-palco-av' });
    const palcoMidia = h('div', { class: 'cham-palco-midia' }, palcoVideo, palcoAv);
    const palcoNome = h('div', { class: 'cham-palco-nome' });
    const zoomTxt = h('span', { class: 'cham-zoom-txt' }, '100%');
    // tela cheia: só o palco (a tela compartilhada) vai para a tela cheia; a barra de botões entra junto (ui.js leva as janelinhas e avisos)
    // (0.6.0) tela cheia pelo próprio app: o palco cobre a janela e o app do PC vai para a tela cheia do sistema. A tela cheia do navegador
    // (requestFullscreen) falhava no Windows dentro do Aero, e a barra ficava de fora.
    let modoAntesCheia = null;
    const telaCheia = (forcar) => {
      const on = typeof forcar === 'boolean' ? forcar : !palco.classList.contains('cheio');
      // (0.7.0) vindo da janelinha (PiP): a tela cheia ficava presa dentro dela (só uma faixa preta no canto). Passa para a janela grande antes,
      // e volta para a janelinha ao sair da tela cheia
      if (on && ch && ch.modo !== 'max') { modoAntesCheia = ch.modo; CH.modo('max'); }
      palco.classList.toggle('cheio', on); document.documentElement.classList.toggle('palco-cheio', on);
      if (on && barra.parentNode !== palco) { palco.append(barra, puxador); barraArr.voltar(); } else if (!on && barra.parentNode === palco) { el.insertBefore(barra, mini); el.insertBefore(puxador, mini); }
      // (0.6.9) o chat aberto vai junto para a tela cheia, do lado (antes ficava escondido atrás da tela compartilhada)
      if (on && !chatBox.hidden && chatBox.parentNode !== palco) { chatPai = chatBox.parentNode; palco.append(chatBox); }
      else if (!on && chatBox.parentNode === palco && chatPai) chatPai.append(chatBox);
      palco.classList.toggle('com-chat', on && !chatBox.hidden);
      const NC = A.plat.apk && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AeroNotif; // (0.9.1) celular: a tela inteira do aparelho
      if (NC && NC.telaCheia) NC.telaCheia({ on, paisagem: !!(on && palcoVideo.videoWidth > palcoVideo.videoHeight * 1.1) }).catch(() => {});
      else if (window.aero && window.aero.telaCheia) window.aero.telaCheia(on).catch(() => {});
      else if (on && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
      // (0.7.9) a tela cheia do sistema não pegou (a imagem ficava só no tamanho da janela): tenta de novo e deixa registrado no relatório
      if (on && !NC) setTimeout(() => { if (!palco.classList.contains('cheio') || innerHeight >= screen.height * 0.97) return; A.log.aviso('tela cheia não ocupou o monitor: janela', innerWidth + 'x' + innerHeight, 'tela', screen.width + 'x' + screen.height); if (window.aero && window.aero.telaCheia) window.aero.telaCheia(true).catch(() => {}); }, 1500);
      if (!on) esconderBarra(false);
      if (!on && modoAntesCheia && ch) { const m = modoAntesCheia; modoAntesCheia = null; CH.modo(m); }
    };
    CH._telaCheia = telaCheia;
    const zb = (icone, titulo, f) => { const b = A.ui.btn('', { icone, tipo: 'sec', redondo: true, peq: true, titulo }); b.onclick = (e) => { e.stopPropagation(); f(); }; return b; };
    const palcoCtl = h('div', { class: 'cham-palco-ctl' }, h('span', { class: 'cham-zoom-grupo' }, zb('menos', T('Diminuir', 'Zoom out'), () => CH.zoom(1 / 1.25)), zoomTxt, zb('mais', T('Aumentar', 'Zoom in'), () => CH.zoom(1.25))), zb('expandir', T('Tela cheia', 'Fullscreen'), telaCheia), zb('fechar', T('Voltar ao normal', 'Back to normal'), () => { if (ch.foco) { ch.foco = null; ch.focoPessoa = false; zoomReset(); A.som.tocar('fechar'); pintarTudo(); } else { ch.semAuto = true; zoomReset(); pintarTudo(); } }));
    const canto = h('div', { class: 'cham-canto', hidden: true }); // (1.0.2) as câmeras no cantinho da tela grande
    const vendoBox = h('div', { class: 'cham-vendo', hidden: true }); // (1.0.25) quem está assistindo esta tela
    const avisoMin = h('div', { class: 'aviso-minimizada', hidden: true, role: 'status' }, T('A janela transmitida está minimizada', 'The shared window is minimized'));
    const palco = h('div', { class: 'cham-palco' }, palcoMidia, avisoMin, palcoNome, palcoCtl, canto, vendoBox);
    // (1.0.2) arrastar câmeras e telas entre a fila de pessoas e o cantinho da tela grande (e mudar a ordem dentro do canto)
    const DND = 'application/x-aero-canto';
    let doCanto = '';
    const temItem = (e) => !!(e.dataTransfer && [...e.dataTransfer.types].includes(DND));
    const limparDnd = () => { doCanto = ''; el.classList.remove('soltando'); palco.classList.remove('soltar-aqui'); pessoas.classList.remove('soltar-aqui'); canto.querySelectorAll('.arrastando').forEach((x) => x.classList.remove('arrastando')); };
    canto.addEventListener('dragstart', (e) => {
      const it = e.target.closest && e.target.closest('.cham-canto-item'); if (!it) return;
      doCanto = it.dataset.id; e.dataTransfer.setData(DND, doCanto); e.dataTransfer.effectAllowed = 'move'; it.classList.add('arrastando'); el.classList.add('soltando');
    });
    canto.addEventListener('dragend', limparDnd);
    palco.addEventListener('dragover', (e) => { if (!temItem(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; palco.classList.add('soltar-aqui'); });
    palco.addEventListener('dragleave', (e) => { if (!palco.contains(e.relatedTarget)) palco.classList.remove('soltar-aqui'); });
    palco.addEventListener('drop', (e) => {
      if (!temItem(e)) return; e.preventDefault();
      const id = e.dataTransfer.getData(DND), alvo = e.target.closest && e.target.closest('.cham-canto-item');
      limparDnd(); CH.moverCanto(id, 'canto', alvo && alvo.dataset.id !== id ? alvo.dataset.id : null);
    });
    pessoas.addEventListener('dragstart', (e) => {
      const t = e.target.closest && e.target.closest('.cham-tile'), par = t && ch && [...ch.pares.values()].find((x) => x.tile === t), id = CH.itemArrastavel(par);
      if (!id) { e.preventDefault(); return; }
      e.dataTransfer.setData(DND, id); e.dataTransfer.effectAllowed = 'move'; el.classList.add('soltando');
    });
    pessoas.addEventListener('dragend', limparDnd);
    pessoas.addEventListener('dragover', (e) => { if (!doCanto || !temItem(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; pessoas.classList.add('soltar-aqui'); });
    pessoas.addEventListener('dragleave', (e) => { if (!pessoas.contains(e.relatedTarget)) pessoas.classList.remove('soltar-aqui'); });
    pessoas.addEventListener('drop', (e) => { if (!doCanto) return; e.preventDefault(); const id = doCanto; limparDnd(); CH.moverCanto(id, 'fila'); });
    const travado = () => !!(A.entrada && A.entrada.lock); // (0.7.6) no cadeado do modo jogo, o mouse é do jogo do amigo
    // (1.0.2) sem duplo clique na tela: ele ligava a tela cheia sem querer (e no modo jogo os cliques são do jogo); a tela cheia fica no botão
    // (0.7.0) o que fica por cima da tela (botões, barra, puxador, chat da tela cheia) não vira arrastar/zoom da imagem
    const ehControle = (t) => !!(t && t.closest && t.closest('button, .btn, .puxador, .cham-barra, .cham-palco-ctl, .cham-chat, .cham-canto, input, textarea'));
    // (0.7.0) mouse parado por 2,5 s: o zoom, a tela cheia e o nome somem (e, na tela cheia, a barra e o cursor), para ficar imersivo
    let quietoT = 0;
    const acordarPalco = () => { palco.classList.remove('quieto'); el.classList.remove('palco-quieto'); clearTimeout(quietoT); quietoT = setTimeout(() => { if (!palco.matches(':focus-within') || palco.classList.contains('cheio')) { palco.classList.add('quieto'); el.classList.add('palco-quieto'); } }, 2500); };
    palco.addEventListener('pointermove', acordarPalco); palco.addEventListener('pointerdown', acordarPalco); palco.addEventListener('pointerleave', () => { clearTimeout(quietoT); palco.classList.remove('quieto'); el.classList.add('palco-quieto'); /* (1.0.2) o puxador da barra escondida some junto, até o mouse voltar */ });
    palco.addEventListener('wheel', (e) => { if (travado() || ehControle(e.target) || document.documentElement.hasAttribute('data-cham-jogo')) return; e.preventDefault(); CH.zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
    let arraste = null;
    // antes o puxador e o chat "perdiam" o clique para a tela (ela prendia o ponteiro)
    palco.addEventListener('pointerdown', (e) => { if (travado() || ehControle(e.target)) return; arraste = { x: e.clientX, y: e.clientY, zx: zoom.x, zy: zoom.y, moveu: false }; palco.setPointerCapture(e.pointerId); });
    palco.addEventListener('pointermove', (e) => {
      if (!arraste) return;
      const dx = e.clientX - arraste.x, dy = e.clientY - arraste.y; if (Math.abs(dx) + Math.abs(dy) > 4) arraste.moveu = true;
      if (zoom.z > 1) { const r = palco.getBoundingClientRect(); zoom.x = arraste.zx + (dx / r.width) * 100; zoom.y = arraste.zy + (dy / r.height) * 100; aplicarZoom(); }
    });
    // (1.0.0) clicar no palco não faz mais nada (antes voltava ao normal, com a lupa no cursor); para voltar há o X e o clique na pessoa
    palco.addEventListener('pointerup', () => { arraste = null; });
    const horizonte = h('div', { class: 'cham-horizonte', 'aria-hidden': 'true' }); // a linha entre quem você chamou (em cima) e você (embaixo)

    const estado = h('span', { class: 'cham-estado' });
    const miniAvs = h('span', { class: 'cham-mini-avs' });
    const rb = (icone, titulo, onclick, tipo = 'sec') => U.btn('', { icone, tipo, redondo: true, titulo, onclick });
    // a setinha, como na barra da sala: grudada no botão; um clique abre, outro clique (ou o A do controle) fecha
    const seta = (titulo, abrir) => {
      const b = U.btn('', { icone: 'chevron', tipo: 'sec', redondo: true, peq: true, titulo });
      b.classList.add('seta', 'cham-seta'); b.setAttribute('aria-haspopup', 'dialog');
      b.onclick = (e) => { e.stopPropagation(); if (U._pop && U._pop.ancora === b) { U._pop.fechar(); return; } abrir(b); };
      return b;
    };
    const ctxMic = { ligado: () => !!ch && !ch.mudo, alternar: async () => CH.mudo(), reiniciar: () => A.mic.reiniciar() };
    // cada botão com a sua setinha de opções, como na barra da sala: tela ▾, microfone ▾, som ▾
    const bTela = A.plat.podeCompartilhar ? rb('enviarTela', T('Compartilhar a tela', 'Share screen'), () => CH.tela()) : null;
    const setaTela = bTela ? seta(T('Opções de compartilhamento', 'Sharing options'), (b) => opcoesTela(b)) : null;
    // o chat da conversa no canto da chamada (como na sala); na janelinha, abre o Aero Talk
    const chatBox = h('aside', { class: 'cham-chat', hidden: true });
    let chatCx = null, chatPai = null;
    const abrirChat = (on) => {
      if (on && !chatCx) { chatCx = A.talk.chatCompacto && A.talk.chatCompacto(ch.cid); if (!chatCx) { CH.modo(modoPequeno()); A.talk.irPara(ch.cid); return; } const cabC = h('div', { class: 'cham-chat-cab' }, h('b', {}, T('Conversa', 'Chat')), U.btn('', { icone: 'fechar', tipo: 'sec', redondo: true, peq: true, titulo: T('Fechar o chat', 'Close chat'), onclick: () => abrirChat(false) })); chatBox.append(cabC, chatCx.el); if (!A.plat.celular) U.chatEncaixavel(chatBox, cabC, el, 'chamada'); }
      chatBox.hidden = !on; el.classList.toggle('com-chat', !!on); bChat.classList.toggle('ativo', !!on);
      if (palco.classList.contains('cheio')) { if (on && chatBox.parentNode !== palco) { chatPai = chatBox.parentNode; palco.append(chatBox); } palco.classList.toggle('com-chat', !!on); } // (0.6.9) na tela cheia, o chat abre do lado
      if (on && chatCx) setTimeout(() => chatCx.focar(), 50);
    };
    const bChat = rb('chat', T('Chat da conversa', 'Conversation chat'), () => { if (ch.modo !== 'max') { CH.modo(modoPequeno()); A.talk.irPara(ch.cid); return; } abrirChat(chatBox.hidden); });
    const bCam = A.plat.camera ? rb('video', T('Câmera', 'Camera'), () => CH.camera()) : null;
    const setaCam = bCam ? seta(T('Escolher a câmera', 'Choose the camera'), (b) => escolherCamera(b)) : null;
    const bMic = rb('mic', T('Microfone', 'Microphone'), () => CH.mudo());
    const setaMic = seta(T('Opções do microfone', 'Microphone options'), (b) => A.mixer.mic(b, ctxMic));
    const bSom = rb('volume', T('Som (mudo geral)', 'Sound (mute all)'), () => CH.mudoSom());
    const setaSom = seta(T('Saída de som e volumes', 'Sound output and volumes'), (b) => A.mixer.audio(b));
    // (1.0.3) celular: viva-voz (o som sai do alto-falante do aparelho em vez do de ouvido)
    const bViva = CH.botaoViva(rb);
    const bFim = rb('desligarTel', T('Desligar', 'Hang up'), () => CH.desligar(), 'perigo'); bFim.classList.add('cham-fim');
    const msEl = h('span', { class: 'cham-ms', 'aria-live': 'off' });
    const bSinal = h('span', { class: 'cham-sinal', role: 'img' }, A.icone('sinal', 20), msEl);
    const bModo = rb('pip', T('Janelinha (continuar usando o app)', 'Small window (keep using the app)'), () => CH.modo(ch.modo === 'max' ? modoPequeno() : 'max'));
    // (0.6.0) a setinha da sala: recolhe a barra de botões para baixo; o puxador traz de volta
    const bRecolher = rb('chevron', T('Esconder os botões', 'Hide the buttons'), () => esconderBarra(true)); bRecolher.classList.add('recolher');
    const puxador = h('button', { type: 'button', class: 'puxador cham-puxador', title: T('Mostrar os botões', 'Show the buttons'), hidden: true, onclick: () => esconderBarra(false) });
    const esconderBarra = (on) => { barra.classList.toggle('oculta', on); puxador.hidden = !on; A.som.tocar(on ? 'fechar' : 'abrir'); };

    // (0.7.6) MODO JOGO: o botão do controle (com a setinha), os pedidos, a bolha do cadeado e os cursores dos amigos, como na sala
    const E = A.entrada;
    const camCur = E.camada(palcoVideo); palcoMidia.append(camCur.el);
    const pedidos = h('div', { class: 'pedidos-ctl cham-pedidos', 'aria-live': 'polite', hidden: true });
    const dicaLock = h('button', { type: 'button', class: 'bolha-ctl cham-bolha', 'aria-label': T('Menu do controle remoto', 'Remote control menu') });
    const dicaSair = h('div', { class: 'bolha-ctl-dica', 'aria-hidden': 'true', hidden: true });
    palco.append(pedidos, dicaLock, dicaSair); // (1.0.2) sem o aviso "clique na tela para controlar": o Esc é do jogo e o mouse volta sozinho
    const nosso = () => E.contexto() === ctx;
    const souDono = () => !!(ch && ch.tela && ch.modoTela === 'jogo');
    // a tela que dá para controlar: a de quem eu já controlo, senão a que está no palco (se estiver no modo jogo)
    const alvoCtl = () => {
      if (!ch) return null;
      const d = meuCtlCh && ch.pares.get(meuCtlCh.dono);
      if (d && d.tela && d.modo === 'jogo') return d;
      const p = ch.ui && ch.ui.palcoAtual, q = p && !p.eu && p.tipo === 'tela' && ch.pares.get(p.chave);
      return q && q.tela && q.modo === 'jogo' ? q : null;
    };
    const nomeCtl = (par) => (par ? nomeDe(par.codigo) || par.codigo : '');
    const entrarLockCh = () => {
      const alvo = alvoCtl(); if (!alvo || !E.podeEntrar() || !nosso()) return;
      const p = ch.ui.palcoAtual;
      if (!(p && p.chave === alvo.chave && p.tipo === 'tela')) { ch.foco = alvo.chave; ch.focoPessoa = false; ch.semAuto = false; pintarTudo(); }
      if (ch.modo !== 'max') CH.modo('max');
      zoomReset(); if (!palco.classList.contains('cheio')) telaCheia(true); // o jogo na tela inteira, sem nada por cima
      E.entrarLock(palcoVideo);
    };
    const acaoCtl = () => {
      const alvo = alvoCtl(), c = meuCtlCh;
      if (!alvo) { if (U._pop && U._pop.ancora === bCtl) U._pop.fechar(); else if (souDono()) popoverCtl(bCtl); return; } // quem compartilha: vê quem está jogando (apertar de novo fecha)
      if (!c) { CH.pedirControle(alvo.chave); A.som.tocar('click'); return; }
      if (c.st === 'pedindo') { CH.sairControle(); return; }
      entrarLockCh();
    };
    const bCtl = rb('controle', T('Controle remoto', 'Remote control'), acaoCtl);
    const seloCtl = h('span', { class: 'selo', hidden: true });
    const setaCtl = seta(T('Opções do controle', 'Control options'), (b) => popoverCtl(b));
    const parCtl = h('div', { class: 'par cham-par', hidden: true }, bCtl, setaCtl);
    const definirCor = (c) => { const cfgE = A.cfg.v.entrada || (A.cfg.v.entrada = {}); cfgE.cor = c || ''; A.cfg.salvar(); sujarCtl(); if (ch) avisarEstado(); };
    const modoMouse = () => U.seg([['host', T('Move o cursor dele', 'Moves their cursor')], ['livre', T('Aponta direto', 'Points directly')]], (A.cfg.v.entrada.mouseModo || 'host'), (v) => { A.cfg.v.entrada.mouseModo = v; A.cfg.salvar(); if (E.modoMouse) E.modoMouse(); });
    const cores = () => [h('div', { class: 'pop-sec' }, h('b', {}, T('Cor do seu cursor', 'Your cursor color'))), U.seletorCor ? U.seletorCor(definirCor) : null];
    function popoverCtl(ancora) {
      const corpo = h('div', { class: 'col', estilo: { gap: '10px' } });
      const c = meuCtlCh, alvo = alvoCtl();
      if (alvo && c) {
        corpo.append(h('div', { class: 'linha' }, A.icone('controle', 20), h('div', { class: 'cresce' }, h('b', {}, T('Controlando ', 'Controlling ') + nomeCtl(alvo)), h('div', { class: 'peq suave' }, c.st === 'ativo' ? T('Ativo', 'Active') : c.st === 'pausado' ? T('Pausado: volte ao cadeado para jogar', 'Paused: go back to the lock to play') : T('Aguardando a resposta', 'Waiting for an answer')))));
        if (E.cap && !E.cap.mouse && !E.cap.teclado) corpo.append(h('div', { class: 'peq suave pop-nota' }, T('Neste computador o mouse e o teclado reais ainda não podem ser controlados de fora: você aparece como um cursor colorido, que só indica.', 'On this computer the real mouse and keyboard cannot be driven remotely yet: you show up as a colored cursor that only points.')));
        corpo.append(...cores(), h('div', { class: 'pop-sec' }, h('b', {}, T('Seu mouse', 'Your mouse'))), modoMouse(),
          h('div', { class: 'opcao curta' }, h('div', { class: 'cresce' }, T('Entrar no bloqueio automaticamente', 'Enter the lock automatically')), U.chave(A.cfg.v.entrada.lockAuto !== false, (v) => { A.cfg.v.entrada.lockAuto = v; A.cfg.salvar(); })),
          h('div', { class: 'linha', estilo: { 'flex-wrap': 'wrap' } },
            c.st !== 'pedindo' ? U.btn(T('Entrar no jogo', 'Enter the game'), { icone: 'cadeado', tipo: 'ok', peq: true, onclick: () => { pop.fechar(); entrarLockCh(); } }) : null,
            U.btn(c.st === 'pedindo' ? T('Cancelar o pedido', 'Cancel the request') : T('Sair do controle', 'Leave control'), { tipo: 'perigo', peq: true, onclick: () => { pop.fechar(); CH.sairControle(); } })),
          h('div', { class: 'peq suave' }, T('No jogo, ' + E.atalhoBolha() + ' ou START + SELECT + RB abre a bolha e pausa; START + SELECT + LB abre os botões; ' + E.atalhoFechar() + ' larga o controle.', 'In the game, ' + E.atalhoBolha() + ' or START + SELECT + RB opens the bubble and pauses; START + SELECT + LB opens the buttons; ' + E.atalhoFechar() + ' leaves control.')));
      } else if (alvo) {
        corpo.append(h('div', { class: 'linha' }, A.icone('controle', 20), h('div', { class: 'cresce' }, h('b', {}, T('Controlar a tela de ', 'Control the screen of ') + nomeCtl(alvo)), h('div', { class: 'peq suave' }, T('Quem compartilha precisa aceitar.', 'The sharer needs to accept.')))),
          U.btn(T('Pedir para controlar', 'Ask to control'), { icone: 'controle', onclick: () => { pop.fechar(); CH.pedirControle(alvo.chave); A.som.tocar('click'); } }),
          ...cores(), h('div', { class: 'pop-sec' }, h('b', {}, T('Seu mouse', 'Your mouse'))), modoMouse());
      }
      if (souDono()) {
        const ativos = CH.controladores();
        corpo.append(h('div', { class: 'pop-sec' }, h('b', {}, T('Quem está jogando na sua tela', 'Who is playing on your screen'))));
        if (!ativos.length) corpo.append(h('div', { class: 'peq suave' }, T('Ninguém controla a sua tela agora.', 'Nobody is controlling your screen right now.')));
        ativos.forEach((p) => {
          const slots = E.slots.map((x, i) => (x && x.de === p.id ? i + 1 : 0)).filter(Boolean);
          corpo.append(h('div', { class: 'linha' }, U.avatar(p, 32), h('div', { class: 'cresce' }, h('b', {}, p.nome), h('div', { class: 'peq suave' }, [p.ctl.st === 'pausado' ? T('pausado', 'paused') : T('ativo', 'active'), p.ctl.real ? T('mouse e teclado reais', 'real mouse and keyboard') : T('cursor emulado', 'emulated cursor'), slots.length ? T('controle ', 'gamepad ') + slots.join(', ') : ''].filter(Boolean).join(' · '))),
            U.btn(T('Revogar', 'Revoke'), { tipo: 'sec', peq: true, onclick: () => { pop.fechar(); CH.decidirControle(p.id, 'revogar'); } })));
        });
        if (!alvo) corpo.append(...cores());
        corpo.append(h('div', { class: 'peq suave' }, T('Até 4 controles ao mesmo tempo. Mouse e teclado: uma pessoa de cada vez controla de verdade; as outras aparecem como cursores coloridos.', 'Up to 4 gamepads at once. Mouse and keyboard: one person at a time truly controls; others show up as colored cursors.')));
      }
      if (!alvo && !souDono()) corpo.append(h('div', { class: 'peq suave' }, T('Quando alguém compartilhar a tela no modo jogo, dá para pedir para controlar por aqui.', 'When someone shares their screen in game mode, you can ask to control it here.')), ...cores());
      const pop = U.popover(ancora, corpo, { largura: 360, titulo: T('Controle remoto', 'Remote control') });
    }
    // a lista FIXA de pedidos (fica até você decidir)
    let pedidosK = '';
    function pintarPedidos() {
      const lista = souDono() ? CH.pedidosCtl() : [], k = lista.map((p) => p.id).join(',');
      if (k === pedidosK) return; pedidosK = k;
      pedidos.hidden = !lista.length; pedidos.textContent = '';
      lista.forEach((p) => pedidos.append(h('div', { class: 'pedido vidro', role: 'group', 'aria-label': p.nome },
        U.avatar(p, 34), h('div', { class: 'cresce' }, h('b', {}, p.nome), h('div', { class: 'peq suave' }, T('quer controlar a sua tela', 'wants to control your screen'))),
        h('div', { class: 'linha', estilo: { 'flex-wrap': 'wrap', 'justify-content': 'flex-end', gap: '6px' } },
          U.btn(T('Aceitar', 'Accept'), { tipo: 'ok', peq: true, onclick: () => CH.decidirControle(p.id, 'aprovar') }),
          U.btn(T('Negar', 'Deny'), { tipo: 'sec', peq: true, onclick: () => CH.decidirControle(p.id, 'negar') }),
          U.btn(T('Sempre sem pedir', 'Always allow'), { tipo: 'sec', peq: true, titulo: T('Aceita agora e nas próximas vezes', 'Accept now and next time'), onclick: () => CH.sempreLiberar(p.id) })))));
    }
    // o que aparece no cadeado: só a bolha no canto, como no Parsec
    function pintarDicaLock() {
      const meuLock = E.lock && nosso();
      dicaSair.hidden = !meuLock; dicaSair.textContent = T('Pausar: ' + E.atalhoBolha() + ' ou START + SELECT + RB', 'Pause: ' + E.atalhoBolha() + ' or START + SELECT + RB') + (E.imersivo() ? T(' · imersivo', ' · immersive') : '');
      const mostra = meuLock || dicaLock.classList.contains('aberta'), alvo = alvoCtl(), preciso = meuLock && !E.mouseCapturado();
      const dica = preciso ? T('Clique no vídeo para capturar o mouse', 'Click the video to capture the mouse') : meuLock ? T(E.atalhoBolha() + ' abre este menu', E.atalhoBolha() + ' opens this menu') : T('Pausado', 'Paused');
      // (só refaz quando muda: refazer entre o apertar e o soltar do mouse fazia o clique na bolha se perder)
      const k = mostra ? meuLock + '|' + nomeCtl(alvo) + '|' + dica : '';
      if (k === dicaLock.dataset.k) return; dicaLock.dataset.k = k; dicaLock.textContent = '';
      if (!mostra) return;
      dicaLock.append(h('span', { class: 'bolha-ctl-ic' }, A.icone(meuLock ? 'controle' : 'cadeadoAberto', 20)),
        h('span', { class: 'bolha-ctl-tx' }, h('b', {}, T('Controlando ', 'Controlling ') + nomeCtl(alvo)), h('small', {}, dica)));
    }
    function menuBolha() {
      if (U._pop && U._pop.ancora === dicaLock) { U._pop.fechar(); if (!E.lock) return; } // clicou de novo: fecha; se voltou ao jogo com ela aberta, reabre e pausa
      dicaLock.classList.add('aberta');
      if (E.lock) E.sairLock('bolha');
      pintarDicaLock(); A.som.tocar('abrir');
      const corpo = h('div', { class: 'col', estilo: { gap: '8px', 'min-width': '230px' } },
        U.btn(T('Voltar ao jogo', 'Back to the game'), { icone: 'controle', tipo: 'ok', onclick: () => { pop.fechar(); entrarLockCh(); } }),
        h('div', { class: 'opcao curta' }, h('div', { class: 'cresce' }, h('div', {}, T('Modo imersivo', 'Immersive mode')), h('div', { class: 'peq suave' }, T('Super, Alt+Tab e os outros atalhos vão só para o PC do amigo (abre em tela cheia).', 'Super, Alt+Tab and other shortcuts go only to your friend\'s PC (opens fullscreen).'))), U.chave(E.imersivo(), (on) => E.definirImersivo(on))),
        U.btn(T('Mostrar os botões', 'Show the buttons'), { icone: 'menu', tipo: 'sec', onclick: () => { pop.fechar(); esconderBarra(false); } }),
        U.btn(T('Sair do controle', 'Leave control'), { icone: 'sair', tipo: 'perigo', onclick: () => { pop.fechar(); CH.sairControle(); } }));
      const pop = U.popover(dicaLock, corpo, { largura: 290, titulo: T('Controle remoto', 'Remote control'), aoFechar: () => { dicaLock.classList.remove('aberta'); pintarDicaLock(); } });
    }
    dicaLock.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); menuBolha(); });
    dicaLock.addEventListener('mousedown', (e) => e.stopPropagation(), true); // o clique na bolha não vai para o jogo
    dicaLock.addEventListener('pointerdown', (e) => e.stopPropagation());
    palcoVideo.addEventListener('click', () => { if (E.lock && nosso()) E.capturarMouse(); });
    let ctlK = '';
    const pintarCtl = () => {
      if (!ch) return;
      const alvo = alvoCtl(), c = meuCtlCh, dono = souDono(), n = CH.controladores().length;
      parCtl.hidden = !(alvo || dono);
      let ic = 'controle', rot = T('Pedir para controlar', 'Ask to control');
      if (dono && !alvo) rot = T('Quem está jogando', 'Who is playing');
      else if (c && c.st === 'pedindo') rot = T('Aguardando a resposta... (clique para cancelar)', 'Waiting for an answer... (click to cancel)');
      else if (c && c.st === 'ativo') { ic = 'cadeado'; rot = T('Entrar no controle (bloqueia a interface)', 'Enter control (locks the interface)'); }
      else if (c && c.st === 'pausado') { ic = 'cadeadoAberto'; rot = T('Retomar o controle', 'Resume control'); }
      const k = ic + rot + n + (c ? c.st : '');
      if (k !== ctlK) {
        ctlK = k;
        seloCtl.hidden = !(dono && n); seloCtl.textContent = n;
        bCtl.replaceChildren(A.icone(ic, 22), seloCtl); bCtl.title = rot; bCtl.setAttribute('aria-label', rot);
        bCtl.classList.toggle('ativo', !!(c && c.st === 'ativo')); bCtl.classList.toggle('esperando', !!(c && c.st === 'pedindo'));
      }
      // os cursores dos amigos só em cima de uma tela no modo jogo
      const p = ch.ui && ch.ui.palcoAtual;
      const jogoNoPalco = !!(p && p.tipo === 'tela' && (p.eu ? dono : (ch.pares.get(p.chave) || {}).modo === 'jogo'));
      camCur.el.hidden = !jogoNoPalco;
      document.documentElement.toggleAttribute('data-cham-jogo', jogoNoPalco && ch.modo === 'max'); // sem desfoque ao vivo por cima do jogo (app.css)
      pintarPedidos();
    };
    const offsCtl = [
      A.evt.on('entrada:lock', pintarDicaLock), A.evt.on('entrada:mouse', pintarDicaLock), A.evt.on('entrada:mira', pintarDicaLock), A.evt.on('entrada:pausa', pintarDicaLock), A.evt.on('entrada:imersivo', pintarDicaLock),
      A.evt.on('entrada:cursores', () => camCur.desenhar()),
      A.evt.on('pad:combo-cadeado', () => { if (nosso() && !E.lock && alvoCtl() && E.podeEntrar()) { if (U._pop && U._pop.ancora === dicaLock) U._pop.fechar(); entrarLockCh(); } }), // START + SELECT + RB: volta para o jogo
      A.evt.on('entrada:bolha', () => { if (nosso() && E.lock) menuBolha(); }), // (0.7.9) o atalho e o combo do controle abrem a bolha, sem mostrar os botões
      A.evt.on('entrada:lock-fim', (motivo) => { if (!nosso() || motivo === 'bolha' || motivo === 'fim' || motivo === 'fechar' || motivo === 'sala') return; U.toast(T('Controle pausado. Use o cadeado para voltar a jogar.', 'Control paused. Use the lock to play again.'), { ms: 3600, som: 'fechar' }); pintarCtl(); }),
      A.evt.on('entrada:slot', (m) => { if (nosso()) U.toast(T('Você é o jogador ', 'You are player ') + (m.slot + 1), { tipo: 'ok', ms: 3000 }); }),
      A.evt.on('entrada:cap', (c) => { if (nosso() && !c.mouse && !c.teclado && !c.gamepad) U.toast(T('O computador de quem compartilha ainda não aceita controle de fora. Você aparece como cursor.', 'The sharer\'s computer does not accept remote input yet. You show up as a cursor.'), { ms: 6000 }); }),
      A.evt.on('chctl:ctl-meu', ({ antes, depois }) => {
        pintarCtl(); pintarDicaLock();
        if (depois && depois.st === 'ativo' && !(antes && (antes.st === 'ativo' || antes.st === 'pausado'))) {
          U.toast(T('Liberado! Você está controlando a tela de ', 'Granted! You are controlling the screen of ') + nomeCtl(ch && ch.pares.get(depois.dono)), { tipo: 'ok', ms: 3200 });
          if (A.cfg.v.entrada.lockAuto !== false) setTimeout(entrarLockCh, 200);
        }
      }),
      A.evt.on('chctl:input-fim', (m) => { pintarCtl(); U.toast(m && m.negado ? T('O controle não foi liberado.', 'Control was not granted.') : T('Seu controle foi encerrado.', 'Your control has ended.'), { ms: 3200, som: 'parar' }); }),
      A.evt.on('chctl:ctl', () => pintarCtl()),
    ];
    const par = (...x) => h('div', { class: 'par cham-par' }, ...x.filter(Boolean));
    const barra = h('div', { class: 'cham-barra' },
      // (1.0.0) em blocos, do mais usado para o menos: a voz (microfone, som), o vídeo (câmera, tela, controle), o desligar no meio;
      // depois a conversa (chat, música) e, por fim, a janela (sinal, janelinha, esconder)
      h('div', { class: 'cham-grupo' }, par(bMic, setaMic), par(bSom, setaSom), bViva, h('i', { class: 'cham-div', 'aria-hidden': 'true' }), bCam ? par(bCam, setaCam) : null, bTela ? par(bTela, setaTela) : null, parCtl),
      bFim,
      h('div', { class: 'cham-grupo' }, bChat, A.integChamada ? A.integChamada(ch, rb) : null, h('i', { class: 'cham-div', 'aria-hidden': 'true' }), bSinal, bModo, bRecolher)); // (0.8.7) Música junto na chamada; (1.0.2) com mais de uma integração, o botão vira um + (integchamada.js)
    // (1.0.25) e gruda de volta no lugar dela (embaixo, no meio) quando é solta perto dele: antes, solta uma vez, ficava solta
    const pertoDoLugar = (r) => { const c = (barra.parentNode === palco ? palco : el).getBoundingClientRect(); return r.bottom > c.bottom - 110 && Math.abs((r.left + r.right) / 2 - (c.left + c.right) / 2) < Math.max(160, c.width * 0.22); };
    const barraArr = A.ui.arrastar(barra, barra, { fixar: true, grudar: pertoDoLugar, quando: () => ch && ch.modo === 'max' && !matchMedia('(max-width: 680px)').matches }); // (0.6.0) a barra de botões dá para arrastar
    // cabeçalho: nome da conversa e tempo; à direita, janelinha/maximizar e minimizar
    const bMax = rb('expandir', T('Maximizar', 'Maximize'), () => CH.modo('max')); bMax.classList.add('so-pip');
    const bPip = rb('pip', T('Janelinha', 'Small window'), () => CH.modo('pip')); bPip.classList.add('so-max');
    const bMin = rb('minimizar', T('Minimizar', 'Minimize'), () => CH.modo('mini'));
    const bChamar = rb('telefone', T('Chamar quem não está na chamada', 'Call someone who is not in the call'), () => abrirChamar(bChamar)); bChamar.classList.add('cham-chamar', 'so-max'); bChamar.hidden = true; // (1.0.11)
    [bChamar, bMax, bPip, bMin].forEach((b) => b.classList.add('peq'));
    const cab = h('header', { class: 'cham-cab' }, miniAvs, h('div', { class: 'cresce cham-titulo' }, h('b', {}, ch.titulo), estado), bChamar, bMax, bPip, bMin);
    // pílula (minimizada): microfone, desligar e abrir
    const miniMic = rb('mic', T('Microfone', 'Microphone'), () => CH.mudo());
    const mini = h('div', { class: 'cham-mini' }, miniMic, rb('desligarTel', T('Desligar', 'Hang up'), () => CH.desligar(), 'perigo'), rb('pip', T('Janelinha (com a tela)', 'Small window (with the screen)'), () => CH.modo('pip')), rb('expandir', T('Abrir a chamada', 'Open the call'), () => CH.modo('max')));
    const brilho = h('div', { class: 'cham-ceu', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i'));
    const el = h('div', { class: 'cham-janela', role: 'dialog', 'aria-label': T('Chamada com ', 'Call with ') + ch.titulo },
      brilho, cab, palco, pessoas, horizonte, euTile, barra, puxador, mini, chatBox);
    euTile.querySelector('.cham-quadro').addEventListener('click', () => CH.focar('eu'));
    euTile.addEventListener('contextmenu', (ev) => { ev.preventDefault(); const j = A.cfg.v.chamJuntos === true; A.ui.menuContexto(ev, [{ texto: j ? T('Ficar embaixo, separado', 'Stay at the bottom, apart') : T('Ficar no meio com todo mundo', 'Stay in the middle with everyone'), icone: 'pessoas', onclick: () => CH.juntos(!j) }]); });
    el.addEventListener('click', (ev) => { if (ch && ch.modo === 'mini' && !ev.target.closest('.btn')) CH.modo('max'); });
    const tecla = (ev) => { if (ev.key === 'Escape' && ch && ch.ui && ch.ui.palco.classList.contains('cheio')) { ev.stopPropagation(); CH._telaCheia(false); return; } if (ev.key === 'Escape' && ch && ch.modo === 'max' && !document.querySelector('#modais .pop, #modais .modal')) CH.modo(modoPequeno()); };
    document.addEventListener('keydown', tecla);
    // (0.6.0) janelinha e pílula arrastáveis por qualquer parte (os botões continuam botões); a pílula fica onde você soltou
    const arrJanela = A.ui.arrastar(el, el, { chave: () => 'cham-' + ((ch && ch.modo) || 'pip'), quando: () => ch && (ch.modo === 'pip' || ch.modo === 'mini') && !matchMedia('(max-width: 680px)').matches });
    if (A.extras && A.extras.pintarTelaChamada) A.extras.pintarTelaChamada(el); // (1.0.2) a cor, a imagem, as bolhas e os acessórios que você escolheu para a sua tela
    document.body.append(el);
    const roGrade = new ResizeObserver(() => pintarGrade()); roGrade.observe(pessoas); // (1.0.2) a grade de muita gente acompanha o tamanho da janela
    ch.ui = { el, bChamar, arrJanela, pessoas, canto, vendo: vendoBox, cantoEls: new Map(), palco, palcoVideo, avisoMin, palcoNome, palcoAv, palcoMidia, zoomTxt, estado, miniAvs, bMic, bCam, bTela, bSom, bSinal, msEl, miniMic, euTile, euVideo, abrirChat, chatAberto: () => !chatBox.hidden, pintarCtl, limpar: () => { roGrade.disconnect(); offsCtl.forEach((f) => f()); camCur.limpar(); if (E.lock && nosso()) E.sairLock('fim'); document.removeEventListener('keydown', tecla); if (palco.classList.contains('cheio')) telaCheia(false); if (chatCx) chatCx.limpar(); } };
    CH.ativa = ch; garantirCtx();
    for (const par of ch.pares.values()) pessoas.append(tilePar(par));
    CH.modo('max');
    ch.timers.push(setInterval(() => { if (S().peersChamada.size && !S().ativa) S().medirJogo(); }, 1000)); // (na sala é ela que mede)
    ch.timers.push(setInterval(pintarTudo, 1000), setInterval(medirFalas, 100), setInterval(medirSinal, 1000), setInterval(CH.ajustarJanela, 400));
    A.evt.emit('chamada:inicio');
  }
  // a janelinha pode ser arrastada pelo topo (fica onde você deixar)
})();
