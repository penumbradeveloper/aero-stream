// (0.8.7) mídia sem chave e sem Spotify Premium: busca de filmes e séries (sugestões públicas do IMDb), animes (AniList), músicas e
// álbuns (Deezer), links do Spotify (página pública do player), do Deezer e do YouTube / YouTube Music, e o Letterboxd (perfil, RSS e
// curtidos públicos). Tudo devolve só o essencial: nome, subtítulo, capa e link. As capas passam pelo servidor (capa()), assim o
// aparelho de quem vê o perfil não fala com nenhum site de fora.

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8' };
// (1.0.13) a Wikipédia e o Commons recusam (429) quem não se identifica com um endereço de contato: o do site público do Aero
const UA_WIKI = 'AeroStream/1.0 (https://web.aerostream.workers.dev/; metadados de mídia) fetch';
const cache = () => caches.default;

async function pegar(url, { json = false, init = {}, ms = 5000 } = {}) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers || {}) }, signal: ctl.signal });
    if (!r.ok) { const e = new Error('http ' + r.status); e.status = r.status; throw e; }
    return json ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}
// guarda a resposta (JSON) por "seg" segundos no cache do Cloudflare
async function guardado(chave, seg, fazer) {
  const k = new Request('https://cache.aero/' + chave), c = cache();
  const ja = await c.match(k); if (ja) return ja.json();
  const v = await fazer();
  if (Array.isArray(v) && !v.length) return v; // (1.0.13) vazio não fica guardado: uma fonte fora do ar (ou recusando) não esconde o resultado por horas
  await c.put(k, new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + seg } }));
  return v;
}
const ent = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();
const corta = (s, n) => ent(s).slice(0, n);

// ---------- capas: só destes sites ----------
export const HOSTS_CAPA = /^https:\/\/(m\.media-amazon\.com|s4\.anilist\.co|(cdn|e-cdns)-images\.dzcdn\.net|i\.scdn\.co|image-cdn-(ak|fa)\.spotifycdn\.com|i\.ytimg\.com|lh3\.googleusercontent\.com|yt3\.ggpht\.com|a\.ltrbxd\.com|shared\.(akamai|fastly)\.steamstatic\.com|steamcdn-a\.akamaihd\.net|(upload|thumb)\.wikimedia\.org|thumbnails\.libretro\.com|media\.kitsu\.app|covers\.openlibrary\.org|books\.google\.com|pbs\.twimg\.com|cdn\.discordapp\.com|media\.discordapp\.net|images\.igdb\.com|i\.imgur\.com|cdn\.(akamai|cloudflare)\.steamstatic\.com|(tr|t\d)\.rbxcdn\.com|static-cdn\.jtvnw\.net|is\d-ssl\.mzstatic\.com|uploads\.mangadex\.org|static\.tvmaze\.com)\//; // (1.0.0) e as imagens da atividade de jogo
export const capaOk = (u) => (typeof u === 'string' && u.length < 400 && HOSTS_CAPA.test(u) ? u : '');
// Busca seguindo no máximo 3 redirecionamentos, e cada um precisa continuar num site permitido: um redirecionamento aberto num
// site da lista não faz o servidor buscar outro endereço qualquer (SSRF).
export async function buscarSoPermitidos(u, ok, init = {}) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(u, { ...init, redirect: 'manual' });
    if (r.status < 300 || r.status > 399) return r;
    const prox = r.headers.get('Location');
    if (!prox) return r;
    let abs; try { abs = new URL(prox, u).href; } catch (e) { break; }
    if (!ok(abs)) break;
    u = abs;
  }
  return new Response('', { status: 404 });
}
// Limite por IP dos proxies públicos (capas e vídeos do Twitter): ninguém usa o servidor como baixador de graça.
export async function limiteIp(env, request, tipo) {
  const lim = env && env.LIMITE_MIDIA;
  if (!lim || typeof lim.limit !== 'function') return true;
  const ip = (request && request.headers.get('CF-Connecting-IP')) || '?';
  try { return (await lim.limit({ key: tipo + ':' + ip })).success; } catch (e) { return true; }
}
const MUITOS = () => new Response('', { status: 429, headers: { 'Retry-After': '60' } });
export async function capa(u, env, request) {
  if (!capaOk(u)) return new Response('', { status: 404 });
  const k = new Request('https://cache.aero/capa/' + encodeURIComponent(u)), c = cache();
  const ja = await c.match(k); if (ja) return ja;
  if (!(await limiteIp(env, request, 'capa'))) return MUITOS();
  const r = await buscarSoPermitidos(u, capaOk, { headers: UA });
  const tipo = (r.headers.get('Content-Type') || '').toLowerCase(); // o Roblox manda "image/Png"
  if (!r.ok || !/^image\/(jpeg|png|webp|gif|avif)/.test(tipo)) return new Response('', { status: 404 });
  const b = await r.arrayBuffer(); if (b.byteLength > 1500000) return new Response('', { status: 404 });
  const res = new Response(b, { headers: { 'Content-Type': tipo, 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' } });
  await c.put(k, res.clone());
  return res;
}
// (1.0.0) proxy geral de imagens (como o do Discord): qualquer imagem de fora (GIF colado no chat, link de imagem) passa por aqui,
// então o site dono da imagem só vê o servidor do Aero, nunca o IP de quem abriu a conversa. Só https, só nome de site público
// (nada de IP, localhost, rede interna), só imagem de verdade (sem SVG), no máximo 15 MB, e cada redirecionamento é conferido de novo.
export function imgOk(u) {
  let x; try { x = new URL(u); } catch (e) { return false; }
  if (x.protocol !== 'https:' || x.username || x.password || (x.port && x.port !== '443')) return false;
  const hn = x.hostname.toLowerCase().replace(/\.$/, '');
  if (!hn.includes('.') || /^[\d.]+$/.test(hn) || hn.includes(':') || hn.startsWith('[')) return false;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid|example)$/.test(hn)) return false;
  return u.length <= 2048;
}
export async function imgProxy(u, env, request) {
  const nada = (st = 404) => new Response('', { status: st, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' } });
  if (!imgOk(u)) return nada(400);
  const k = new Request('https://cache.aero/img/' + encodeURIComponent(u)), c = cache();
  const ja = await c.match(k); if (ja) return ja;
  if (!(await limiteIp(env, request, 'img'))) return MUITOS();
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await buscarSoPermitidos(u, imgOk, { headers: { 'User-Agent': UA['User-Agent'], Accept: 'image/avif,image/webp,image/apng,image/*;q=0.8' }, signal: ctl.signal });
    const tipo = (r.headers.get('Content-Type') || '').toLowerCase().split(';')[0].trim();
    if (!r.ok || !/^image\/(jpeg|jpg|pjpeg|png|apng|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(tipo)) return nada();
    const tam = +(r.headers.get('Content-Length') || 0); if (tam > 15e6) return nada(413);
    const b = await r.arrayBuffer(); if (b.byteLength > 15e6) return nada(413);
    const res = new Response(b, { headers: { 'Content-Type': tipo, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' } });
    await c.put(k, res.clone());
    return res;
  } catch (e) { return nada(502); } finally { clearTimeout(t); }
}
const imdbPeq = (u) => (u ? u.replace(/\._V1_.*\.jpg$/, '._V1_SX300_.jpg') : '');

// ---------- busca ----------
// tipo: f (filmes), s (séries), a (animes), m (músicas), l (álbuns), mu (músicas para a Música junto: Deezer + YouTube)
// (1.0.0) busca da atividade de jogo (o editor da atividade personalizada): acha também os jogos pequenos. Junta a Steam (a busca da loja
// e as sugestões da barra de busca, que pegam o começo do nome), o Roblox (as experiências) e a Wikipédia (jogos de qualquer console); cada
// um traz o ícone quadrado (i) e a capa (c). A lista sai ordenada pelo quanto o nome parece com o que a pessoa escreveu, e se nada parecer,
// tenta de novo aceitando erro de digitação.
const normJ = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^a-z0-9]+/g, '');
const pares = (s) => { const l = []; for (let i = 0; i < s.length - 1; i++) l.push(s.slice(i, i + 2)); return l; };
export function parecido(q, nome) {
  const a = normJ(q), b = normJ(nome); if (!a || !b) return 0;
  if (a === b) return 100;
  if (b.startsWith(a)) return 85 + Math.round(10 * a.length / b.length);
  if (a.startsWith(b) && b.length >= 4) return 60;
  if (b.includes(a)) return 70;
  const pa = pares(a), pb = pares(b); let c = 0; const resto = [...pb];
  for (const x of pa) { const k = resto.indexOf(x); if (k >= 0) { c++; resto.splice(k, 1); } }
  return Math.round(65 * (2 * c) / ((pa.length + pb.length) || 1)); // parecido de letras (erros de digitação)
}
// (1.0.13) Wikidata: os consoles de cada jogo (o remake de PS4 e o original de PS2 ficam diferentes na lista) e o logo oficial dele
const WK = { headers: { 'User-Agent': UA_WIKI } };
const CURTO = { 'PlayStation 5': 'PS5', 'PlayStation 4': 'PS4', 'PlayStation 3': 'PS3', 'PlayStation 2': 'PS2', PlayStation: 'PS1', 'PlayStation Portable': 'PSP', 'PlayStation Vita': 'PS Vita',
  'Nintendo Switch 2': 'Switch 2', 'Nintendo Switch': 'Switch', 'Microsoft Windows': 'PC', Windows: 'PC', 'Xbox Series X and Series S': 'Xbox Series', 'Xbox Series X/S': 'Xbox Series', 'Xbox One': 'Xbox One', 'Xbox 360': 'Xbox 360', Xbox: 'Xbox',
  'Nintendo Entertainment System': 'NES', 'Super Nintendo Entertainment System': 'SNES', 'Nintendo 64': 'N64', 'Nintendo GameCube': 'GameCube', 'Game Boy Advance': 'GBA', 'Game Boy Color': 'GBC', 'Game Boy': 'Game Boy',
  'Nintendo DS': 'DS', 'Nintendo 3DS': '3DS', Wii: 'Wii', 'Wii U': 'Wii U', macOS: 'Mac', 'Classic Mac OS': 'Mac', Linux: 'Linux', Android: 'Android', iOS: 'iOS', 'Sega Genesis': 'Mega Drive', 'Mega Drive': 'Mega Drive', 'Sega Saturn': 'Saturn', Dreamcast: 'Dreamcast', 'Arcade video game': 'Arcade', 'arcade video game machine': 'Arcade', Stadia: 'Stadia' };
const CONHECIDOS = { Q10680: 'PS2', Q10683: 'PS3', Q5014725: 'PS4' };
export async function dadosWikidata(qids) {
  qids = [...new Set(qids.filter((q) => /^Q\d{1,12}$/.test(q)))].slice(0, 40); const out = new Map(); if (!qids.length) return out;
  const d = await pegar('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=' + qids.join('|'), { json: true, ms: 4000, init: WK });
  const ids = (c, p) => ((c && c[p]) || []).map((x) => x && x.mainsnak && x.mainsnak.datavalue && x.mainsnak.datavalue.value).filter(Boolean);
  const plats = new Set();
  for (const q of qids) { const c = (((d || {}).entities || {})[q] || {}).claims || {}; const pl = ids(c, 'P400').map((v) => v.id).filter((x) => /^Q\d+$/.test(x)); pl.forEach((x) => plats.add(x)); out.set(q, { pl, logos: ids(c, 'P154').filter((v) => typeof v === 'string'), imgs: ids(c, 'P18').filter((v) => typeof v === 'string') }); }
  const nomes = { ...CONHECIDOS }, falta = [...plats].filter((x) => !nomes[x]);
  if (falta.length) {
    try {
      const l = await pegar('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels&languages=en|mul&ids=' + falta.slice(0, 50).join('|'), { json: true, ms: 3000, init: WK });
      for (const q of falta) { const lb = ((((l || {}).entities || {})[q] || {}).labels) || {}; const n = (lb.en || lb.mul || {}).value; if (n) nomes[q] = CURTO[n] || (n.length <= 16 ? n : ''); }
    } catch (e) { /* sem os nomes */ }
  }
  for (const v of out.values()) { const vistos = new Set(); v.p = v.pl.map((x) => nomes[x]).filter((n) => n && !vistos.has(n) && vistos.add(n)); }
  return out;
}
const consolesTxt = (l) => (l && l.length ? (l.length > 4 ? l.slice(0, 4).join(', ') + '…' : l.join(', ')) : '');
const milhar = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace('.0', '') + ' mi' : n >= 1e3 ? Math.round(n / 1e3) + ' mil' : String(n));
// (1.0.13) as imagens da Steam: os jogos novos guardam cada imagem num caminho com um código ("/apps/ID/<código>/library_capsule.jpg"),
// e o caminho antigo ("/apps/ID/library_600x900.jpg") dá 404. A loja diz o caminho certo de cada uma (de vários jogos de uma vez)
const STA = 'https://shared.akamai.steamstatic.com/store_item_assets/';
async function arteSteam(ids) {
  ids = [...new Set(ids.filter((x) => Number.isInteger(x) && x > 0))].slice(0, 30); if (!ids.length) return {};
  const fazer = async () => {
    const d = await pegar('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(JSON.stringify({ ids: ids.map((appid) => ({ appid })), context: { language: 'english', country_code: 'US' }, data_request: { include_assets: true } })), { json: true, ms: 4000 });
    const out = {};
    for (const it of ((d || {}).response || {}).store_items || []) {
      const a = it.assets || {}, f = String(a.asset_url_format || ''); if (!Number.isInteger(it.appid) || !/^steam\/apps\/\d+\/\$\{FILENAME\}/.test(f)) continue;
      const u = (n) => (n && /^[\w./-]{1,120}$/.test(n) ? STA + f.replace(/\?.*$/, '').replace('${FILENAME}', n) : '');
      out[it.appid] = { capa: u(a.library_capsule_2x) || u(a.library_capsule), header: u(a.header), capsula: u(a.main_capsule), hero: u(a.library_hero), heroCap: u(a.hero_capsule) };
    }
    return out;
  };
  try { return await guardado('sta:' + ids.join(','), 86400, fazer); } catch (e) { try { return await fazer(); } catch (_) { return {}; } }
}
// troca as capas da Steam no caminho antigo pelas certas (se a loja disser outra)
async function capasSteam(l) {
  const velho = /^https:\/\/shared\.akamai\.steamstatic\.com\/store_item_assets\/steam\/apps\/(\d{1,9})\/library_600x900\.jpg$/;
  const ids = l.map((x) => (String(x.c || '').match(velho) || [])[1]).filter(Boolean).map(Number); if (!ids.length) return l;
  const ar = await arteSteam(ids);
  for (const x of l) { const m = String(x.c || '').match(velho); const a = m && ar[+m[1]]; if (a) x.c = a.capa || a.capsula || a.header || x.c; }
  return l;
}
export async function buscarJogoAtividade(q) {
  q = String(q || '').trim().slice(0, 80); if (q.length < 2) return [];
  const wiki = (s) => pegar('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrlimit=12&prop=pageimages|description|pageprops&ppprop=wikibase_item&piprop=thumbnail&pithumbsize=300&pilicense=any&gsrsearch='
    + encodeURIComponent(s + ' hastemplate:"Infobox video game"'), { json: true, ms: 4000, init: { headers: { 'User-Agent': UA_WIKI } } });
  const [st, sg, wk, rb] = await Promise.allSettled([
    pegar('https://store.steampowered.com/api/storesearch/?cc=us&l=en&term=' + encodeURIComponent(q), { json: true, ms: 4000 }),
    pegar('https://store.steampowered.com/search/suggest?f=games&cc=US&l=english&realm=1&use_store_query=1&use_search_spellcheck=1&term=' + encodeURIComponent(q), { ms: 4000 }),
    wiki(q),
    pegar('https://apis.roblox.com/search-api/omni-search?pageType=all&sessionId=aero&searchQuery=' + encodeURIComponent(q), { json: true, ms: 4000 }),
  ]);
  const val = (r) => (r.status === 'fulfilled' ? r.value : null);
  // Steam: a busca da loja e as sugestões (as duas trazem o número do app)
  const steam = new Map();
  for (const x of ((val(st) || {}).items || [])) if (x.type === 'app' && Number.isInteger(x.id) && !steam.has(x.id)) steam.set(x.id, { nome: String(x.name || ''), meta: x.metascore ? 'Metacritic ' + x.metascore : '' });
  const html = String(val(sg) || ''), re = /data-ds-appid="(\d{1,9})"[\s\S]*?class="match_name"[^>]*>([^<]{1,200})</g;
  for (let m; (m = re.exec(html)) && steam.size < 20;) { const id = +m[1]; if (!steam.has(id)) steam.set(id, { nome: ent(m[2]), meta: '' }); }
  const lista = [];
  for (const [id, x] of steam) lista.push({ t: corta(x.nome, 100), a: x.meta || 'Steam', c: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + id + '/library_600x900.jpg', u: 'https://store.steampowered.com/app/' + id + '/', f: 'steam', sid: id, p: parecido(q, x.nome) });
  // Wikipédia: jogos de qualquer console (e os que não estão na Steam); se já veio da Steam, só junta o ano
  let paginas = ((val(wk) || {}).query || {}).pages || [];
  const melhor = () => Math.max(0, ...lista.map((x) => x.p), ...paginas.map((p) => parecido(q, String(p.title || '').replace(/ \((\d{4} )?video game\)$/, ''))));
  if (melhor() < 60 && /^[\p{L}\p{N} ]+$/u.test(q)) { // nada parecido: tenta aceitando erro de digitação ("hollow nite" acha "Hollow Knight")
    const palavras = q.split(/\s+/).filter(Boolean), maior = [...palavras].sort((x, y) => y.length - x.length)[0];
    const [w2, s2] = await Promise.allSettled([wiki(palavras.map((w) => w + '~').join(' ')),
      palavras.length > 1 && maior.length >= 3 ? pegar('https://store.steampowered.com/api/storesearch/?cc=us&l=en&term=' + encodeURIComponent(maior), { json: true, ms: 4000 }) : null]);
    const pg2 = ((val(w2) || {}).query || {}).pages; if (pg2 && pg2.length) paginas = pg2;
    for (const x of ((val(s2) || {}).items || [])) if (x.type === 'app' && Number.isInteger(x.id) && !steam.has(x.id)) {
      steam.set(x.id, { nome: String(x.name || ''), meta: x.metascore ? 'Metacritic ' + x.metascore : '' });
      lista.push({ t: corta(x.name, 100), a: x.metascore ? 'Metacritic ' + x.metascore : 'Steam', c: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + x.id + '/library_600x900.jpg', u: 'https://store.steampowered.com/app/' + x.id + '/', f: 'steam', sid: x.id, p: parecido(q, x.name) });
    }
  }
  let wd = new Map(); try { wd = await dadosWikidata(paginas.map((p) => (p.pageprops || {}).wikibase_item || '')); } catch (e) { /* sem os consoles */ }
  for (const pg of paginas.sort((a, b) => a.index - b.index)) {
    const titulo = String(pg.title || '').replace(/ \((\d{4} )?video game\)$/, ''); if (!titulo) continue;
    const ano = (String(pg.description || '').match(/\b(19|20)\d\d\b/) || [''])[0];
    const cons = consolesTxt((wd.get((pg.pageprops || {}).wikibase_item) || {}).p);
    const s = lista.find((x) => x.f === 'steam' && normJ(x.t) === normJ(titulo) && !x.junto);
    if (s) { s.junto = true; s.a = [ano, cons, s.a === 'Steam' ? '' : s.a].filter(Boolean).join(' · ') || s.a; continue; }
    lista.push({ t: corta(titulo, 100), a: [ano, cons].filter(Boolean).join(' · ') || corta(pg.description, 60), c: capaOk(String((pg.thumbnail && pg.thumbnail.source) || '').replace(/\?.*$/, '')), u: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(String(pg.title).replace(/ /g, '_')), f: 'wiki', p: parecido(q, titulo) });
  }
  // Roblox: as experiências (com quantos estão jogando agora)
  const rob = [];
  for (const g of ((val(rb) || {}).searchResults || [])) {
    if (g.contentGroupType !== 'Game') continue;
    for (const x of g.contents || []) if (Number.isInteger(x.universeId) && x.name && rob.length < 6) rob.push(x);
  }
  for (const x of rob) {
    const nome = String(x.name).replace(/^\s*(\[[^\]]*\]|\([^)]*\)|[^\p{L}\p{N}]+)\s*/u, '').replace(/[^\p{L}\p{N})!?.]+$/u, '').trim() || String(x.name);
    lista.push({ t: corta(nome, 100), a: 'Roblox' + (x.playerCount ? ' · ' + milhar(x.playerCount) + ' jogando' : ''), u: 'https://www.roblox.com/games/' + (x.rootPlaceId || '') , f: 'roblox', rid: x.universeId, p: parecido(q, nome) - 3 });
  }
  // trilha sonora, demo e pacotes não são o jogo: vão para o fim (a não ser que a pessoa tenha procurado por isso)
  const extra = /\b(soundtrack|ost|demo|playtest|dlc|song pack|music pack|artbook|art book|wallpapers?|season pass|expansion pass|bundle)\b/i;
  for (const x of lista) if (extra.test(x.t) && !extra.test(q)) x.p -= 40;
  lista.sort((a, b) => b.p - a.p);
  const adulto = /\b(hentai|nsfw|porn\w*|sexy?|erotic\w*|nude)\b|18\s*\+/i; // a lista aparece no app de todo mundo: conteúdo adulto só se a pessoa procurar por ele
  const fica = lista.filter((x) => x.p >= 25 && (!adulto.test(x.t) || adulto.test(q))).slice(0, 14);
  // os ícones quadrados: os da Steam (uma ida para todos) e os do Roblox
  const sids = fica.filter((x) => x.sid).map((x) => x.sid), rids = fica.filter((x) => x.rid).map((x) => x.rid);
  const [ic, ri] = await Promise.allSettled([
    sids.length ? pegar('https://api.steampowered.com/ICommunityService/GetApps/v1/?' + sids.map((id, i) => 'appids%5B' + i + '%5D=' + id).join('&'), { json: true, ms: 4000 }) : null,
    rids.length ? pegar('https://thumbnails.roblox.com/v1/games/icons?size=256x256&format=Png&isCircular=false&universeIds=' + rids.join(','), { json: true, ms: 4000 }) : null,
  ]);
  const icS = new Map(((((val(ic) || {}).response) || {}).apps || []).filter((a) => /^[0-9a-f]{40}$/.test(a.icon || '')).map((a) => [a.appid, a.icon]));
  const icR = new Map(((val(ri) || {}).data || []).map((d) => [d.targetId, capaOk(String(d.imageUrl || ''))]));
  return fica.map((x) => {
    const o = { t: x.t, a: x.a, c: x.c || '', i: '', u: String(x.u || '').slice(0, 200), f: x.f };
    if (x.sid && icS.has(x.sid)) o.i = 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/' + x.sid + '/' + icS.get(x.sid) + '.jpg';
    if (x.rid && icR.get(x.rid)) o.i = o.c = icR.get(x.rid);
    return o;
  });
}
// (1.0.0) as imagens de um jogo para escolher o ícone da atividade (como no Playnite): as do artigo da Wikipédia (a capa de cada versão),
// os logos e capas do Wikimedia Commons com o nome do jogo e, se o jogo estiver na Steam, a capa, o banner, o logo e o ícone de lá.
// Cada imagem: u (link, sempre de um site que a capa() busca), k (capa, logo, tela ou icone) e o (de onde veio)
// (1.0.13) mais imagens para escolher: as dos artigos de TODAS as versões (o remake de PS4 e o original de PS2), o logo oficial do
// Wikidata, os logos e capas do Commons (busca pelo nome e pelo "nome logo"), a capa, o banner, o fundo, o logo e o ícone da Steam e o
// ícone da App Store (jogos que também saíram no celular)
export async function imagensDoJogo(q) {
  q = String(q || '').trim().slice(0, 100); if (q.length < 2) return [];
  const palavras = normJ(q).length ? q.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'of', 'a', 'and', 'de', 'do', 'da'].includes(w)) : [];
  const temNome = (t) => { const n = String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); return palavras.length && palavras.filter((w) => n.includes(w)).length >= Math.max(1, Math.ceil(palavras.length * 0.6)); };
  const II = '&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=600';
  const val = (r) => (r.status === 'fulfilled' ? r.value : null);
  // os artigos do jogo (todas as versões com esse nome) e o item do Wikidata de cada um
  const [busca, st, com, coml, ap] = await Promise.allSettled([
    pegar('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrlimit=6&prop=pageimages|pageprops&piprop=name&ppprop=wikibase_item&gsrsearch=' + encodeURIComponent(q + ' hastemplate:"Infobox video game"'), { json: true, ms: 4500, init: WK }),
    pegar('https://store.steampowered.com/api/storesearch/?cc=us&l=en&term=' + encodeURIComponent(q), { json: true, ms: 4000 }),
    pegar('https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6&gsrlimit=50&gsrsearch=' + encodeURIComponent('"' + q.replace(/"/g, '') + '" filetype:bitmap|drawing') + II, { json: true, ms: 4500, init: WK }),
    pegar('https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6&gsrlimit=30&gsrsearch=' + encodeURIComponent(q + ' logo') + II, { json: true, ms: 4500, init: WK }),
    pegar('https://itunes.apple.com/search?entity=software&limit=8&term=' + encodeURIComponent(q), { json: true, ms: 4000 }),
  ]);
  const artigos = ((((val(busca) || {}).query) || {}).pages || []).sort((x, y) => x.index - y.index).filter((p) => temNome(String(p.title || '').replace(/\(.*?\)/g, ''))).slice(0, 4);
  const principal = new Set(artigos.map((p) => String(p.pageimage || '').replace(/_/g, ' ')).filter(Boolean)); // a capa do quadro de cada artigo
  const [art, wd] = await Promise.allSettled([
    artigos.length ? pegar('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=images&gimlimit=80&titles=' + encodeURIComponent(artigos.map((p) => p.title).join('|')) + II, { json: true, ms: 4500, init: WK }) : null,
    dadosWikidata(artigos.map((p) => (p.pageprops || {}).wikibase_item || '')),
  ]);
  // o logo e a imagem oficiais do Wikidata (arquivos do Commons)
  const oficiais = []; for (const v of ((val(wd) || new Map()).values())) { for (const f of v.logos || []) oficiais.push(['logo', f]); for (const f of v.imgs || []) oficiais.push(['capa', f]); }
  let ofi = null;
  if (oficiais.length) { try { ofi = await pegar('https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&titles=' + encodeURIComponent(oficiais.slice(0, 20).map(([, f]) => 'File:' + f).join('|')) + II, { json: true, ms: 3500, init: WK }); } catch (e) { /* sem */ } }
  const out = [], vistos = new Set();
  const por = (u, k, o) => { u = capaOk(u); if (u && !vistos.has(u) && out.length < 90) { vistos.add(u); out.push({ u, k, o }); } };
  const limpa = (u) => String(u || '').replace(/\?.*$/, '');
  for (const pg of ((ofi || {}).query || {}).pages || []) {
    const ii = (pg.imageinfo || [])[0]; if (!ii) continue;
    const nome = String(pg.title || '').replace(/^File:/, ''), k = (oficiais.find(([, f]) => f.replace(/_/g, ' ') === nome) || ['logo'])[0];
    por(limpa(ii.thumburl || ii.url), k, 'Wikidata');
  }
  // Steam: só se o nome bater
  const sj = (((val(st) || {}).items) || []).filter((x) => x.type === 'app' && Number.isInteger(x.id) && normJ(x.name) === normJ(q)).slice(0, 2);
  for (const x of sj) {
    const b = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + x.id + '/';
    try { const d = await pegar('https://api.steampowered.com/ICommunityService/GetApps/v1/?appids%5B0%5D=' + x.id, { json: true, ms: 3000 }); const ic = ((((d || {}).response || {}).apps || [])[0] || {}).icon; if (/^[0-9a-f]{40}$/.test(ic || '')) por('https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/' + x.id + '/' + ic + '.jpg', 'icone', 'Steam'); } catch (e) { /* sem ícone */ }
    const ar = (await arteSteam([x.id]))[x.id] || {};
    por(ar.capa || b + 'library_600x900.jpg', 'capa', 'Steam'); por(b + 'logo.png', 'logo', 'Steam'); por(ar.header || b + 'header.jpg', 'capa', 'Steam'); por(ar.capsula || b + 'capsule_616x353.jpg', 'capa', 'Steam'); por(ar.hero || b + 'library_hero.jpg', 'tela', 'Steam'); if (ar.heroCap) por(ar.heroCap, 'capa', 'Steam');
  }
  // App Store: o ícone dos jogos que também saíram no celular
  for (const x of ((val(ap) || {}).results || [])) {
    if (!temNome(x.trackName) || !/game/i.test(String(x.primaryGenreName || '') + ' ' + (x.genres || []).join(' '))) continue;
    por(String(x.artworkUrl512 || x.artworkUrl100 || ''), 'icone', 'App Store');
  }
  const tipoDe = (titulo, ii) => (/logo|wordmark/i.test(titulo) || ii.mime === 'image/svg+xml' ? 'logo' : /\bicon\b|ícone/i.test(titulo) ? 'icone' : /cover|box|capa|packag/i.test(titulo) || (ii.height > ii.width * 1.1) ? 'capa' : 'tela');
  const FOTO = /cosplay|comics|otakon|pax\b|convention|expo\b|festival|conference|\b(19|20)\d\d[ _-]\d|portrait|interview|_\d{4}_|\(cropped\)|rotated|brightened|statue|museum|merch|figure|plush|award|gdc\b|\bteam\b/i;
  const lerPaginas = (d, origem, filtrar) => {
    for (const pg of ((d || {}).query || {}).pages || []) {
      const ii = (pg.imageinfo || [])[0]; if (!ii) continue;
      const titulo = String(pg.title || '').replace(/^File:/, '');
      if (!/^image\/(png|jpeg|svg\+xml|webp|gif)$/.test(ii.mime || '')) continue;
      if (/\b(logo|icon)\b.*\b(wiki\w*|commons|ooui|oojs)\b|^(wiki|commons|ooui|oojs|edit|symbol|flag|cscr|wpvg|question|padlock|portal|nuvola|crystal)/i.test(titulo)) continue; // ícones do próprio site
      if ((ii.width || 0) < 64 || (ii.height || 0) < 40) continue;
      if (FOTO.test(titulo) || !(temNome(titulo) || principal.has(titulo))) continue; // fotos de pessoas, eventos e cosplay não são do jogo
      const k = tipoDe(titulo, ii); if (filtrar && !(k === 'logo' || k === 'icone' || ii.mime !== 'image/jpeg' || /cover|box ?art|boxart|title|screen/i.test(titulo))) continue; // do Commons: fotos (jpg) só se forem logo, ícone, capa ou tela; png e desenhos com o nome do jogo entram
      if (/\b(porn\w*|nude|nsfw|hentai|sex\w*|erotic\w*)\b/i.test(titulo)) continue;
      por(limpa(ii.thumburl || ii.url), k, origem);
    }
  };
  lerPaginas(val(art), 'Wikipédia', false);
  lerPaginas(val(coml), 'Wikimedia Commons', true);
  lerPaginas(val(com), 'Wikimedia Commons', true);
  return out;
}
async function buscarBase(tipo, q) {
  q = String(q || '').trim().slice(0, 100); if (q.length < 2) return [];
  if (tipo === 'f' || tipo === 's') {
    const d = await pegar('https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(q.toLowerCase()) + '.json', { json: true });
    const quer = tipo === 'f' ? ['movie', 'tvMovie'] : ['tvSeries', 'tvMiniSeries'];
    return ((d && d.d) || []).filter((x) => quer.includes(x.qid) && /^tt\d+$/.test(x.id)).slice(0, 8)
      .map((x) => ({ t: corta(x.l, 100), a: [x.y, corta(x.s, 60)].filter(Boolean).join(' · '), c: capaOk(imdbPeq(x.i && x.i.imageUrl)), u: 'https://www.imdb.com/title/' + x.id + '/' }));
  }
  if (tipo === 'j') {
    // (0.8.7) jogos: todos os que existem (de qualquer console, até os que não saíram no PC) vêm da Wikipédia (os artigos com a ficha de
    // jogo, com a capa e o ano); os da Steam juntam a capa em pé da biblioteca e a nota do Metacritic. Os que só estão na Steam vêm depois
    const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '');
    const [wk, st] = await Promise.allSettled([
      pegar('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrlimit=12&prop=pageimages|description|pageprops&ppprop=wikibase_item&piprop=thumbnail&pithumbsize=500&pilicense=any&gsrsearch='
        + encodeURIComponent(q + ' hastemplate:"Infobox video game"'), { json: true, init: WK }),
      pegar('https://store.steampowered.com/api/storesearch/?cc=us&l=en&term=' + encodeURIComponent(q), { json: true }),
    ]);
    const steam = ((st.status === 'fulfilled' && st.value && st.value.items) || []).filter((x) => x.type === 'app' && Number.isInteger(x.id))
      .map((x) => ({ n: norm(x.name), t: corta(x.name, 100), m: x.metascore ? 'Metacritic ' + x.metascore : '', c: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + x.id + '/library_600x900.jpg', u: 'https://store.steampowered.com/app/' + x.id + '/' }));
    const usados = new Set(), lista = [];
    const paginas = ((wk.status === 'fulfilled' && wk.value && wk.value.query && wk.value.query.pages) || []).sort((a, b) => a.index - b.index);
    let wd = new Map(); try { wd = await dadosWikidata(paginas.map((p) => (p.pageprops || {}).wikibase_item || '')); } catch (e) { /* sem os consoles */ }
    for (const p of paginas) {
      const titulo = String(p.title || ''); if (!titulo) continue;
      const s = steam.find((x) => !usados.has(x) && x.n === norm(titulo)); if (s) usados.add(s);
      const ano = (String(p.description || '').match(/\b(19|20)\d\d\b/) || [''])[0];
      const cons = consolesTxt((wd.get((p.pageprops || {}).wikibase_item) || {}).p);
      const wcapa = capaOk(String((p.thumbnail && p.thumbnail.source) || '').replace(/\?.*$/, ''));
      lista.push({ t: corta(titulo.replace(/ \((\d{4} )?video game\)$/, ''), 100), a: [ano, cons, s && s.m].filter(Boolean).join(' · ') || corta(p.description, 60),
        c: (s && s.c) || wcapa, u: s ? s.u : 'https://en.wikipedia.org/wiki/' + encodeURIComponent(titulo.replace(/ /g, '_')) });
    }
    for (const s of steam) if (!usados.has(s)) lista.push({ t: s.t, a: s.m, c: s.c, u: s.u });
    return lista.slice(0, 12);
  }
  if (tipo === 'jgi') { try { return await guardado('jgi3:' + encodeURIComponent(q.toLowerCase()), 21600, () => imagensDoJogo(q)); } catch (e) { return imagensDoJogo(q); } }
  if (tipo === 'jg') { try { return await guardado('jg3:' + encodeURIComponent(q.toLowerCase()), 21600, () => buscarJogoAtividade(q)); } catch (e) { return buscarJogoAtividade(q); } }
  if (tipo === 'a') {
    // (0.8.7) AniList primeiro; se ele não responder (ou bloquear o servidor), o Kitsu
    try {
      const d = await pegar('https://graphql.anilist.co', { json: true, init: { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: 'query($q:String){Page(perPage:8){media(search:$q,type:ANIME,isAdult:false){title{romaji english} seasonYear format coverImage{large} siteUrl}}}', variables: { q } }) } });
      const l = ((((d || {}).data || {}).Page || {}).media || []).map((x) => ({ t: corta(x.title.english || x.title.romaji, 100), a: [x.seasonYear, x.format].filter(Boolean).join(' · '), c: capaOk(x.coverImage && x.coverImage.large), u: String(x.siteUrl || '').slice(0, 200) }));
      if (l.length) return l;
    } catch (_) { /* tenta o Kitsu */ }
    const k = await pegar('https://kitsu.io/api/edge/anime?page%5Blimit%5D=8&filter%5Btext%5D=' + encodeURIComponent(q), { json: true, init: { headers: { Accept: 'application/vnd.api+json' } } });
    return ((k && k.data) || []).filter((x) => x && x.attributes && /^\d+$/.test(String(x.id))).map((x) => { const a = x.attributes, ti = a.titles || {};
      return { t: corta(ti.en || a.canonicalTitle || ti.en_jp, 100), a: [String(a.startDate || '').slice(0, 4), String(a.subtype || '').toUpperCase()].filter(Boolean).join(' · '), c: capaOk(String((a.posterImage && (a.posterImage.medium || a.posterImage.small)) || '')), u: 'https://kitsu.app/anime/' + x.id }; });
  }
  if (tipo === 'g') {
    // (1.0.3) mangás: AniList (mangá, one-shot e novel), e o Kitsu se ele não responder
    // (1.0.13) e o MangaDex junto (os mais nichados, manhwas e one-shots que o AniList não tem), sem repetir o mesmo título
    const [al, md] = await Promise.allSettled([
      pegar('https://graphql.anilist.co', { json: true, init: { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: 'query($q:String){Page(perPage:10){media(search:$q,type:MANGA,isAdult:false){title{romaji english} startDate{year} format staff(perPage:1){nodes{name{full}}} coverImage{large} siteUrl}}}', variables: { q } }) } }),
      pegar('https://api.mangadex.org/manga?limit=10&title=' + encodeURIComponent(q) + '&includes%5B%5D=cover_art&contentRating%5B%5D=safe&contentRating%5B%5D=suggestive&order%5Brelevance%5D=desc', { json: true, ms: 4500, init: { headers: { 'User-Agent': UA_WIKI } } }),
    ]);
    const l = [], vistos = new Set();
    const por = (x, nomes) => { const ks = nomes.map(normJ).filter(Boolean); if (!x.t || ks.some((k) => vistos.has(k))) return; ks.forEach((k) => vistos.add(k)); l.push(x); };
    if (al.status === 'fulfilled') for (const x of ((((al.value || {}).data || {}).Page || {}).media || [])) {
      por({ t: corta(x.title.english || x.title.romaji, 100), a: [x.startDate && x.startDate.year, corta(((((x.staff || {}).nodes || [])[0] || {}).name || {}).full, 40)].filter(Boolean).join(' · '), c: capaOk(x.coverImage && x.coverImage.large), u: String(x.siteUrl || '').slice(0, 200) }, [x.title.english, x.title.romaji]);
    }
    if (md.status === 'fulfilled') for (const x of ((md.value || {}).data || [])) {
      if (!/^[0-9a-f-]{36}$/.test(String(x.id))) continue;
      const at = x.attributes || {}, ti = at.title || {}, alt = (at.altTitles || []).map((o) => o.en).filter(Boolean);
      const nome = ti.en || alt[0] || ti['ja-ro'] || Object.values(ti)[0]; if (!nome) continue;
      const cp = ((x.relationships || []).find((r) => r.type === 'cover_art') || {}).attributes, arq = cp && /^[\w-]{8,64}\.(jpg|jpeg|png|webp)$/i.test(cp.fileName || '') ? cp.fileName : '';
      const tipoM = { ko: 'Manhwa', zh: 'Manhua', 'zh-hk': 'Manhua' }[at.originalLanguage] || '';
      por({ t: corta(nome, 100), a: [at.year, tipoM].filter(Boolean).join(' · '), c: arq ? capaOk('https://uploads.mangadex.org/covers/' + x.id + '/' + arq + '.256.jpg') : '', u: 'https://mangadex.org/title/' + x.id }, [nome, ti['ja-ro'], ...alt]);
    }
    if (l.length) { const n = (x) => parecido(q, x.t) + (x.c ? 5 : 0); return l.map((x, i) => [x, n(x) - i * 0.5]).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([x]) => x); }
    const k = await pegar('https://kitsu.io/api/edge/manga?page%5Blimit%5D=10&filter%5Btext%5D=' + encodeURIComponent(q), { json: true, init: { headers: { Accept: 'application/vnd.api+json' } } });
    return ((k && k.data) || []).filter((x) => x && x.attributes && /^\d+$/.test(String(x.id))).map((x) => { const a = x.attributes, ti = a.titles || {};
      return { t: corta(ti.en || a.canonicalTitle || ti.en_jp, 100), a: [String(a.startDate || '').slice(0, 4), String(a.subtype || '').toUpperCase()].filter(Boolean).join(' · '), c: capaOk(String((a.posterImage && (a.posterImage.medium || a.posterImage.small)) || '')), u: 'https://kitsu.app/manga/' + x.id }; });
  }
  if (tipo === 'h') {
    // (1.0.3) HQs: as séries e revistas da Wikipédia (artigos com a ficha de quadrinho, com capa) e os encadernados do Google Livros
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '');
    const wiki = (busca, n) => pegar('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrlimit=' + n + '&prop=pageimages|description&piprop=thumbnail&pithumbsize=500&pilicense=any&gsrsearch='
      + encodeURIComponent(busca), { json: true, init: { headers: { 'User-Agent': UA_WIKI } } });
    const [wd, wk, gb, arco] = await Promise.allSettled([
      wiki(q + ' comic', 8), // a obra com o nome exato (Watchmen, Sandman): a ficha dela nem sempre é a de "série"
      wiki(q + ' hastemplate:"Infobox comic book title"', 10),
      pegar('https://www.googleapis.com/books/v1/volumes?maxResults=10&printType=books&q=' + encodeURIComponent(q + ' subject:comics'), { json: true }),
      wiki(q + ' hastemplate:"Infobox comics story arc"', 6), // (1.0.13) os arcos e sagas (Blackest Night, Guerra Civil, Knightfall)
    ]);
    const lista = [], vistos = new Set();
    const por = (x) => { const k = norm(x.t); if (!x.t || vistos.has(k)) return; vistos.add(k); lista.push(x); };
    const paginas = (r) => ((r.status === 'fulfilled' && r.value && r.value.query && r.value.query.pages) || []).sort((a, b) => a.index - b.index);
    const ehHq = (p) => /comic|graphic novel|manga|manhwa|bande dessin|fumetti|quadrinh|cartoon|strip|limited series/i.test(String(p.description || ''));
    for (const p of [...paginas(arco), ...paginas(wd).filter(ehHq), ...paginas(wk)]) {
      const titulo = String(p.title || ''); if (!titulo) continue;
      por({ t: corta(titulo.replace(/ \((comics?|comic book|magazine)\)$/i, ''), 100), a: corta(p.description, 60), c: capaOk(String((p.thumbnail && p.thumbnail.source) || '').replace(/\?.*$/, '')), u: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(titulo.replace(/ /g, '_')) });
    }
    for (const x of (gb.status === 'fulfilled' && gb.value && gb.value.items) || []) {
      const v = x.volumeInfo || {}; if (!/^[\w-]{6,20}$/.test(String(x.id))) continue;
      const cp = String((v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail)) || '').replace(/^http:/, 'https:').replace(/&edge=curl/, '');
      por({ t: corta(v.title + (v.subtitle ? ': ' + v.subtitle : ''), 100), a: [String(v.publishedDate || '').slice(0, 4), corta((v.authors || []).slice(0, 2).join(', '), 60)].filter(Boolean).join(' · '), c: capaOk(cp), u: 'https://books.google.com/books?id=' + x.id });
    }
    // (1.0.13) o que tem o nome procurado vem primeiro; personagens, equipes e lugares (que só aparecem na saga) vão para o fim
    const notaH = (x) => parecido(q, x.t) + (x.c ? 8 : 0) - (/fictional|character|organization|supervillain|superhero|team|species|planet|weapon|topics referred/i.test(x.a) && normJ(x.t) !== normJ(q) ? 35 : 0);
    for (const x of lista) x.n = notaH(x);
    return lista.sort((a, b) => b.n - a.n).slice(0, 14).map(({ n, ...x }) => x);
  }
  if (tipo === 'b') {
    // (0.9.0) livros: a Open Library (até os mais nichados, de qualquer língua) e o Google Books juntos, sem repetir o mesmo livro
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
    const isbn = q.replace(/[-\s]/g, ''), ehIsbn = /^(97[89])?\d{9}[\dx]$/i.test(isbn);
    const [ol, gb] = await Promise.allSettled([
      pegar('https://openlibrary.org/search.json?limit=10&fields=key,title,author_name,first_publish_year,cover_i&' + (ehIsbn ? 'isbn=' + isbn : 'q=' + encodeURIComponent(q)), { json: true, init: { headers: { 'User-Agent': UA_WIKI } } }),
      pegar('https://www.googleapis.com/books/v1/volumes?maxResults=10&printType=books&q=' + encodeURIComponent(ehIsbn ? 'isbn:' + isbn : q), { json: true }),
    ]);
    const lista = [], vistos = new Set();
    const por = (x) => { const k = norm(x.t) + '|' + norm(x.a).slice(0, 12); if (!x.t || vistos.has(k)) return; vistos.add(k); lista.push(x); };
    for (const x of (ol.status === 'fulfilled' && ol.value && ol.value.docs) || []) {
      if (!/^\/works\/OL\d+W$/.test(String(x.key))) continue;
      por({ t: corta(x.title, 100), a: [x.first_publish_year, corta((x.author_name || []).slice(0, 2).join(', '), 60)].filter(Boolean).join(' · '),
        c: Number.isInteger(x.cover_i) ? 'https://covers.openlibrary.org/b/id/' + x.cover_i + '-M.jpg' : '', u: 'https://openlibrary.org' + x.key });
    }
    for (const x of (gb.status === 'fulfilled' && gb.value && gb.value.items) || []) {
      const v = x.volumeInfo || {}; if (!/^[\w-]{6,20}$/.test(String(x.id))) continue;
      const cp = String((v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail)) || '').replace(/^http:/, 'https:').replace(/&edge=curl/, '');
      por({ t: corta(v.title + (v.subtitle ? ': ' + v.subtitle : ''), 100), a: [String(v.publishedDate || '').slice(0, 4), corta((v.authors || []).slice(0, 2).join(', '), 60)].filter(Boolean).join(' · '),
        c: capaOk(cp), u: 'https://books.google.com/books?id=' + x.id });
    }
    // os que têm capa primeiro
    return lista.sort((a, b) => (b.c ? 1 : 0) - (a.c ? 1 : 0)).slice(0, 12);
  }
  if (tipo === 'm' || tipo === 'l' || tipo === 'mu') {
    const d = await pegar('https://api.deezer.com/search' + (tipo === 'l' ? '/album' : '') + '?limit=8&q=' + encodeURIComponent(q), { json: true });
    const lista = ((d && d.data) || []).filter((x) => x.readable !== false).map((x) => tipo === 'l'
      ? { t: corta(x.title, 100), a: corta(x.artist && x.artist.name, 60), c: capaOk(x.cover_medium), u: 'https://www.deezer.com/album/' + x.id, f: 'deezer' }
      : { t: corta(x.title, 100), a: corta(x.artist && x.artist.name, 60), c: capaOk(x.album && x.album.cover_medium), u: 'https://www.deezer.com/track/' + x.id, f: 'deezer', id: String(x.id) });
    if (tipo !== 'mu') return lista;
    const yt = await ytBuscar(q, 4).catch(() => []);
    return [...lista.slice(0, 6), ...yt.map((v) => ({ t: v.t, a: v.a, c: 'https://i.ytimg.com/vi/' + v.v + '/mqdefault.jpg', u: 'https://music.youtube.com/watch?v=' + v.v, f: 'youtube', v: v.v }))];
  }
  return [];
}

// (1.0.13) TUDO pesquisável: o Wikidata (um catálogo de quase tudo que existe, em todas as línguas) entra junto com as fontes de cada
// categoria, com o que elas não acharam: jogos só do Japão, HQs, filmes e séries pequenos. A capa vem do artigo da Wikipédia (inglês ou japonês)
const CLASSE = { j: /video ?game/i, jg: /video ?game/i, f: /\b(film|movie|documentary)\b/i, s: /\b(series|television|tv program|sitcom|miniseries|soap opera|web series|telenovela)\b/i, a: /\banime\b/i,
  g: /\b(manga|manhwa|manhua|webtoon|webcomic|light novel)\b/i, h: /\b(comic|comics|graphic novel|crossover|story ?arc|bande dessin|fumetti|webcomic|manga)\b/i, b: /\b(novel|book|novella|short story|poetry collection|non-fiction|memoir|essay)\b/i };
export async function obrasWikidata(tipo, q, n = 12) {
  const re = CLASSE[tipo]; if (!re) return [];
  const r = await pegar('https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&type=item&limit=30&language=en&uselang=en&search=' + encodeURIComponent(q), { json: true, ms: 4000, init: WK });
  const ids = (((r || {}).search) || []).filter((x) => re.test(String(x.description || '')) && !/\b(character|soundtrack|song|single|episode|season|award|company|person|family name|universe|franchise|fictional|media franchise|game engine|video game series)\b/i.test(String(x.description || ''))).map((x) => x.id).filter((x) => /^Q\d{1,12}$/.test(x)).slice(0, n);
  if (!ids.length) return [];
  const [ent, wdj] = await Promise.allSettled([
    pegar('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|sitelinks|labels|descriptions&languages=en|pt|mul|ja&sitefilter=enwiki|jawiki|ptwiki&ids=' + ids.join('|'), { json: true, ms: 4500, init: WK }),
    tipo === 'j' || tipo === 'jg' ? dadosWikidata(ids) : null,
  ]);
  const E = ((ent.status === 'fulfilled' && ent.value) || {}).entities || {}, plats = (wdj.status === 'fulfilled' && wdj.value) || new Map();
  const itens = [];
  for (const id of ids) {
    const e = E[id]; if (!e) continue;
    const lb = e.labels || {}, ds = e.descriptions || {}, sl = e.sitelinks || {};
    const t = String((sl.enwiki || {}).title || '').replace(/\s*\([^)]*\)$/, '') || (lb.en || lb.pt || lb.mul || lb.ja || {}).value; if (!t) continue; // o nome do artigo ("The Batman"), não o rótulo
    const quando = (((((e.claims || {}).P577 || (e.claims || {}).P580 || [])[0] || {}).mainsnak || {}).datavalue || {}).value;
    const ano = quando && /^[+]\d{4}/.test(quando.time || '') ? quando.time.slice(1, 5) : '';
    const cons = consolesTxt((plats.get(id) || {}).p);
    itens.push({ id, t: corta(t, 100), a: [ano, cons].filter(Boolean).join(' · ') || corta((ds.en || ds.pt || {}).value, 60), en: (sl.enwiki || {}).title, ja: (sl.jawiki || {}).title, pt: (sl.ptwiki || {}).title });
  }
  // as capas: o quadro do artigo em inglês; sem ele, o do japonês ou do português
  const capas = new Map();
  await Promise.allSettled([['en', 'en'], ['ja', 'ja'], ['pt', 'pt']].map(async ([k, w]) => {
    const ts = itens.filter((x) => x[k] && !(k !== 'en' && x.en)).map((x) => x[k]).slice(0, 20); if (!ts.length) return;
    const d = await pegar('https://' + w + '.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=500&pilicense=any&titles=' + encodeURIComponent(ts.join('|')), { json: true, ms: 4000, init: WK });
    const nor = new Map((((d || {}).query || {}).normalized || []).map((x) => [x.to, x.from])), red = new Map((((d || {}).query || {}).redirects || []).map((x) => [x.to, x.from]));
    for (const pg of ((d || {}).query || {}).pages || []) { const src = capaOk(String((pg.thumbnail && pg.thumbnail.source) || '').replace(/\?.*$/, '')); if (!src) continue; let t = pg.title; t = red.get(t) || t; t = nor.get(t) || t; capas.set(k + ':' + t, src); }
  }));
  return itens.map((x) => ({ t: x.t, a: x.a, c: (x.en && capas.get('en:' + x.en)) || (x.ja && capas.get('ja:' + x.ja)) || (x.pt && capas.get('pt:' + x.pt)) || '',
    u: x.en ? 'https://en.wikipedia.org/wiki/' + encodeURIComponent(x.en.replace(/ /g, '_')) : 'https://www.wikidata.org/wiki/' + x.id, ...(tipo === 'jg' ? { i: '', f: 'wiki' } : {}) }));
}
// (1.0.13) músicas e álbuns também da Apple Music (o catálogo do iTunes), junto com o Deezer
async function apple(tipo, q) {
  const d = await pegar('https://itunes.apple.com/search?media=music&limit=8&entity=' + (tipo === 'l' ? 'album' : 'song') + '&term=' + encodeURIComponent(q), { json: true, ms: 4000 });
  return ((d && d.results) || []).map((x) => {
    const u = String((tipo === 'l' ? x.collectionViewUrl : x.trackViewUrl) || '').replace(/[?&]uo=\d+/, '').replace(/\?$/, '');
    return { t: corta(tipo === 'l' ? x.collectionName : x.trackName, 100), a: corta(x.artistName, 60), c: capaOk(String(x.artworkUrl100 || '').replace(/100x100bb/, '300x300bb')), u: /^https:\/\/music\.apple\.com\/[a-z]{2}\/(album|song)\/[^\s#]{1,150}$/.test(u) ? u : '', f: 'apple' };
  }).filter((x) => x.t && x.u);
}
// (1.0.13) a busca de todas as categorias: junta as fontes, tira os repetidos (o mesmo nome com letras maiúsculas, pontuação ou edição
// diferente conta como o mesmo) e põe primeiro o que tem o nome procurado: o exato, depois os que começam com ele (continuações,
// edições), depois os que têm todas as palavras; o resto vai para o fim
const palavrasDe = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'`´]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const LIXO_JOGO = /\b(soundtrack|ost|demo|playtest|dlc|song pack|music pack|artbook|art book|digital art ?book|wallpapers?|season pass|expansion pass|bundle|upgrade|deluxe edition upgrade|costume|skin pack|pre-?order|bonus content)\b/i;
const LIXO_MUSICA = /\b(karaoke|instrumental|cover|tribute|remix|rmx|sped up|slowed|8d|lullaby|ringtone)\b/i;
// (1.0.14) o mesmo título vindo de duas fontes (a Steam e a Wikipédia): fica um só, mas com o melhor de cada um — a arte, o ícone e
// a página da Steam, o ano e os consoles da Wikipédia, e o nome escrito normal (não TUDO EM MAIÚSCULAS)
const maiusculo = (t) => /\p{Lu}{3}/u.test(t) && t === t.toUpperCase();
function juntarIgual(tipo, a, b) {
  if (!a.c && b.c) a.c = b.c;
  if (tipo !== 'j' && tipo !== 'jg') return;
  const steam = (x) => /store\.steampowered\.com\/app\//.test(x.u || '');
  if (steam(b) && !steam(a)) { a.u = b.u; if (b.c) a.c = b.c; if (b.f) a.f = b.f; }
  if (!a.i && b.i) a.i = b.i;
  if (maiusculo(a.t) && b.t && !maiusculo(b.t)) a.t = b.t;
  const partes = [...String(a.a || '').split(' · '), ...String(b.a || '').split(' · ')].map((x) => x.trim()).filter((x) => x && x !== 'Steam');
  const unicas = partes.filter((x, i) => partes.indexOf(x) === i), ano = unicas.filter((x) => /^(19|20)\d\d$/.test(x)).slice(0, 1);
  const resto = unicas.filter((x) => !/^(19|20)\d\d$/.test(x)).sort((x, y) => /^Metacritic/.test(x) - /^Metacritic/.test(y));
  if (unicas.length) a.a = [...ano, ...resto].slice(0, 3).join(' · ');
}
export function ordenarBusca(tipo, q, lista) {
  const musica = tipo === 'm' || tipo === 'l' || tipo === 'mu';
  const qn = palavrasDe(q), qp = qn.split(' ').filter(Boolean); if (!qp.length) return lista;
  const nota = (x) => {
    const t = palavrasDe(x.t), ta = palavrasDe(x.t + ' ' + (x.a || '')), tw = new Set(t.split(' ')), aw = new Set(ta.split(' '));
    let n;
    if (t === qn || (musica && ta === qn)) n = 100;
    else if (musica && (ta.startsWith(qn + ' ') || qp.every((w) => aw.has(w))) && qp.some((w) => tw.has(w))) n = ta.startsWith(qn) && t.split(' ').length <= qp.length ? 92 : 75;
    else if (t.startsWith(qn + ' ')) n = 85;
    else if (qp.every((w) => tw.has(w))) n = 70;
    else if (qp.every((w) => aw.has(w))) n = 55;
    else n = Math.round((40 * qp.filter((w) => aw.has(w)).length) / qp.length);
    if ((tipo === 'j' || tipo === 'jg') && LIXO_JOGO.test(x.t) && !LIXO_JOGO.test(q)) n = Math.min(n - 60, 0); // DLC, trilha, artbook: não é o jogo
    if (musica && LIXO_MUSICA.test(x.t + ' ' + (x.a || '')) && !LIXO_MUSICA.test(q)) n -= 25;
    return n;
  };
  const ano = (x) => +((String(x.a || '').match(/\b(19|20)\d\d\b/) || [0])[0]);
  const l = lista.map((x, i) => ({ x, i, n: nota(x) })).sort((a, b) => b.n - a.n || a.i - b.i);
  const temExato = l.some((y) => y.n >= 85), out = [], vistos = new Map();
  for (const y of l) {
    if (temExato && y.n <= 0) continue; // procurou um nome que existe: o que não tem nada a ver com ele sai
    const k = palavrasDe(y.x.t).replace(/ /g, '') + (musica ? '|' + palavrasDe(y.x.a).replace(/ /g, '') : '');
    const ja = vistos.get(k) || [], a = ano(y.x);
    const igual = ja.find((z) => musica || !a || !ano(z) || Math.abs(ano(z) - a) <= 1); // o mesmo nome em ano bem diferente é outra obra (o remake)
    if (igual) { juntarIgual(tipo, igual, y.x); continue; }
    ja.push(y.x); vistos.set(k, ja); out.push(y.x);
  }
  return out;
}
export async function buscar(tipo, q) {
  q = String(q || '').trim().slice(0, 100); if (q.length < 2) return [];
  if (!CLASSE[tipo] && tipo !== 'm' && tipo !== 'l') return buscarBase(tipo, q);
  const fazer = async () => {
    const extra = CLASSE[tipo] ? obrasWikidata(tipo, q) : apple(tipo, q);
    const [b, w] = await Promise.allSettled([buscarBase(tipo, q), extra]);
    const l = b.status === 'fulfilled' ? b.value : [], w2 = w.status === 'fulfilled' ? w.value : [];
    if (b.status === 'rejected' && !w2.length) throw b.reason;
    const max = tipo === 'jg' ? 18 : 20;
    const fim = ordenarBusca(tipo, q, [...l, ...w2]).slice(0, max);
    return tipo === 'j' || tipo === 'jg' ? capasSteam(fim) : fim;
  };
  try { return await guardado('b15:' + tipo + ':' + encodeURIComponent(q.toLowerCase()), 21600, fazer); } catch (e) { return fazer(); }
}

// ---------- YouTube: busca de vídeos (a página pública de resultados) ----------
export async function ytBuscar(q, n = 3) {
  const out = [];
  const andar = (o) => {
    if (out.length >= n || !o || typeof o !== 'object') return;
    if (o.videoRenderer && /^[A-Za-z0-9_-]{11}$/.test(o.videoRenderer.videoId || '')) {
      const v = o.videoRenderer, tx = (x) => (x && (x.simpleText || (x.runs || []).map((r) => r.text).join(''))) || '';
      if (!out.some((x) => x.v === v.videoId)) out.push({ v: v.videoId, t: corta(tx(v.title), 140), a: corta(tx(v.ownerText || v.longBylineText), 80) }); return;
    }
    for (const k in o) andar(o[k]);
  };
  // (0.9.3) dos servidores da Cloudflare o YouTube às vezes manda a página de consentimento (ou demora): vai com o "aceito" dos cookies,
  // com mais tempo, e se a página não trouxer nada pergunta pela API da própria página do YouTube
  const ck = { headers: { Cookie: 'CONSENT=YES+cb; SOCS=CAI', 'Accept-Language': 'en-US,en;q=0.8' } };
  try {
    const t = await pegar('https://www.youtube.com/results?hl=en&gl=US&sp=EgIQAQ%253D%253D&search_query=' + encodeURIComponent(q), { init: ck, ms: 8000 });
    const m = /(?:var ytInitialData|window\["ytInitialData"\]) = (\{.*?\});<\/script>/s.exec(t);
    if (m) andar(JSON.parse(m[1]));
  } catch (_) { /* tenta pela API */ }
  if (!out.length) {
    try {
      const d = await pegar('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', { json: true, ms: 8000, init: { method: 'POST', headers: { ...ck.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: 'en', gl: 'US' } }, query: q, params: 'EgIQAQ==' }) } });
      andar(d);
    } catch (_) { /* sem resultado */ }
  }
  return out;
}
export async function ytInfo(v) {
  try { const d = await pegar('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + v), { json: true, ms: 4000 }); return { t: corta(d.title, 140), a: corta(d.author_name, 80) }; } catch (e) { return e.status === 401 || e.status === 403 || e.status === 404 ? null : { t: '', a: '' }; }
}

// ---------- links: Spotify, Deezer, YouTube / YouTube Music ----------
// devolve { t, a, c, u, f (fonte), k ('m' música ou 'l' álbum), v? (vídeo do YouTube), id? }
export async function link(url) {
  url = String(url || '').trim().slice(0, 300);
  let m = /^https?:\/\/(?:open\.)?spotify\.com\/(?:intl-[a-z-]+\/)?(track|album)\/([A-Za-z0-9]{22})/.exec(url);
  if (m) {
    const [, tipo, id] = m;
    return guardado('sp/' + tipo + '/' + id, 86400, async () => {
      const [emb, oe] = await Promise.all([pegar('https://open.spotify.com/embed/' + tipo + '/' + id).catch(() => ''), pegar('https://open.spotify.com/oembed?url=' + encodeURIComponent('https://open.spotify.com/' + tipo + '/' + id), { json: true }).catch(() => ({}))]);
      const art = /"artists":\[(.*?)\]/.exec(emb), nomes = art ? [...art[1].matchAll(/"name":"([^"]{1,80})"/g)].map((x) => x[1]).slice(0, 3).join(', ') : '';
      const tit = (/"title":"([^"]{1,140})"/.exec(emb) || [])[1] || oe.title || '';
      if (!tit) throw new Error('spotify');
      const js = (x) => { try { return JSON.parse('"' + x + '"'); } catch (_) { return x; } };
      return { t: corta(js(tit), 140), a: corta(js(nomes), 80), c: capaOk(oe.thumbnail_url), u: 'https://open.spotify.com/' + tipo + '/' + id, f: 'spotify', k: tipo === 'album' ? 'l' : 'm' };
    });
  }
  if (/^https?:\/\/(link\.deezer\.com|deezer\.page\.link)\//.test(url)) { // link curto do app do Deezer: segue até o link de verdade
    const r = await fetch(url, { redirect: 'follow', headers: UA }); url = r.url || '';
  }
  m = /^https?:\/\/(?:www\.)?deezer\.com\/(?:[a-z]{2}\/)?(track|album)\/(\d{1,15})/.exec(url);
  if (m) {
    const d = await pegar('https://api.deezer.com/' + m[1] + '/' + m[2], { json: true });
    if (!d || d.error) throw new Error('deezer');
    return m[1] === 'album' ? { t: corta(d.title, 140), a: corta(d.artist && d.artist.name, 80), c: capaOk(d.cover_medium), u: 'https://www.deezer.com/album/' + m[2], f: 'deezer', k: 'l' }
      : { t: corta(d.title, 140), a: corta(d.artist && d.artist.name, 80), c: capaOk(d.album && d.album.cover_medium), u: 'https://www.deezer.com/track/' + m[2], f: 'deezer', k: 'm', id: m[2] };
  }
  m = /^https?:\/\/(?:music\.|www\.|m\.)?youtube\.com\/.*[?&]v=([A-Za-z0-9_-]{11})/.exec(url) || /^https?:\/\/youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url);
  if (m) {
    const inf = await ytInfo(m[1]); if (!inf) throw new Error('youtube');
    return { t: inf.t, a: inf.a.replace(/ - Topic$/, ''), c: 'https://i.ytimg.com/vi/' + m[1] + '/mqdefault.jpg', u: 'https://music.youtube.com/watch?v=' + m[1], f: /music\.youtube/.test(url) ? 'ytmusic' : 'youtube', k: 'm', v: m[1] };
  }
  m = /^https?:\/\/music\.youtube\.com\/(?:playlist\?list=|browse\/)([A-Za-z0-9_-]{10,60})/.exec(url);
  if (m) { // álbum do YouTube Music: o nome e a capa vêm da página pública
    const t = await pegar('https://music.youtube.com/playlist?list=' + m[1]).catch(() => '');
    const tit = (/<meta property="og:title" content="([^"]+)"/.exec(t) || [])[1], img = (/<meta property="og:image" content="([^"]+)"/.exec(t) || [])[1];
    if (!tit) throw new Error('ytmusic');
    return { t: corta(tit, 140), a: '', c: capaOk(ent(img)), u: 'https://music.youtube.com/playlist?list=' + m[1], f: 'ytmusic', k: 'l' };
  }
  m = /^https?:\/\/(?:www\.)?letterboxd\.com\/(?:[a-z0-9_]{2,15}\/)?film\/([a-z0-9-]{1,120})/.exec(url);
  if (m) { // (0.8.7) um filme do Letterboxd (a página do filme é aberta; o perfil não)
    const slug = m[1];
    return guardado('lbf/' + slug, 2592000, async () => {
      const t = await pegar('https://letterboxd.com/film/' + slug + '/');
      const tit = (/<meta property="og:title" content="([^"]+)"/.exec(t) || [])[1] || '';
      if (!tit) throw new Error('letterboxd');
      const nome = ent(tit), ano = /\((\d{4})\)$/.exec(nome), img = (/"image":"(https:\/\/a\.ltrbxd\.com\/[^"]+)"/.exec(t) || [])[1] || '';
      return { t: nome.replace(/\s*\(\d{4}\)$/, '').slice(0, 100), a: ano ? ano[1] : '', c: capaOk(img.replace(/-0-\d+-0-\d+-crop/, '-0-230-0-345-crop')), u: 'https://letterboxd.com/film/' + slug + '/', f: 'letterboxd', k: 'f' };
    });
  }
  throw new Error('link');
}
// uma música de qualquer lugar vira um vídeo do YouTube para tocar (sem bot e sem Premium: cada aparelho toca o vídeo)
export async function paraTocar(x) {
  if (x.v) return x;
  const nome = [x.a, x.t].filter(Boolean).join(' ');
  // (1.0.0) a música já achada antes fica guardada por 30 dias: menos buscas no YouTube, que bloqueia o servidor por um tempo quando são muitas
  const k = new Request('https://cache.aero/pt/' + encodeURIComponent(nome.toLowerCase().slice(0, 160))), c = cache();
  try { const ja = await c.match(k); if (ja) { const d = await ja.json(); if (d && /^[A-Za-z0-9_-]{11}$/.test(d.v || '')) return { ...x, v: d.v }; } } catch (_) { /* sem cache */ }
  let yt = await ytBuscar(nome + ' audio', 4);
  if (!yt.length) yt = await ytBuscar(nome, 4); // (0.9.3) sem o "audio" também
  // (0.9.3) o primeiro que pode tocar fora do YouTube (alguns vídeos oficiais não deixam)
  for (const y of yt) if (await ytInfo(y.v)) { try { await c.put(k, new Response(JSON.stringify({ v: y.v }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=2592000' } })); } catch (_) { /* ok */ } return { ...x, v: y.v }; }
  return null;
}

// ---------- Letterboxd ----------
const posterLb = (slug) => guardado('lbp/' + slug, 2592000, async () => {
  const t = await pegar('https://letterboxd.com/film/' + slug + '/').catch(() => '');
  const u = (/"image":"(https:\/\/a\.ltrbxd\.com\/[^"]+)"/.exec(t) || [])[1] || '';
  return { c: capaOk(u.replace(/-0-\d+-0-\d+-crop/, '-0-230-0-345-crop')) };
}).then((x) => x.c).catch(() => '');
const filmesDaGrade = (html, n) => {
  const out = [];
  for (const m of html.matchAll(/<(?:div|li)[^>]*data-(?:item|film)-slug="[^"]*"[^>]*>|<(?:div|li)[^>]*data-(?:item|film)-name="[^"]*"[^>]*>/g)) {
    const at = (n) => (new RegExp('data-(?:item|film)-' + n + '="([^"]+)"').exec(m[0]) || [])[1] || '';
    const slug = at('slug').replace(/^\/?film\//, '').replace(/\/$/, ''), nome0 = at('name') || ent(((/alt="([^"]+)"/.exec(html.slice(m.index, m.index + 600))) || [])[1] || '');
    if (!/^[a-z0-9-]{1,120}$/.test(slug) || !nome0 || out.some((f) => f.s === slug)) continue;
    const nome = ent(nome0), ano = /\((\d{4})\)$/.exec(nome);
    out.push({ s: slug, t: nome.replace(/\s*\(\d{4}\)$/, '').slice(0, 100), a: ano ? ano[1] : '' });
    if (out.length >= n) break;
  }
  return out;
};
// (0.8.7) o Letterboxd fecha as páginas de perfil para servidores (desafio do Cloudflare): o que vier é usado, e o RSS (aberto) dá os
// vistos por último e os curtidos entre eles. Os favoritos que a pessoa escolhe no editor (lbf) valem mais que os da página.
// Resposta vazia não fica guardada (tenta de novo na próxima vez)
const lbVazio = (d) => !d.favs.length && !d.recentes.length && !d.curtidos.length;
export async function letterboxd(u) {
  const k = new Request('https://cache.aero/lb3/' + u), c = cache();
  const ja = await c.match(k); if (ja) return ja.json();
  const [perfil, rss, curt] = await Promise.all([
    pegar('https://letterboxd.com/' + u + '/').catch(() => ''),
    pegar('https://letterboxd.com/' + u + '/rss/').catch((e) => { if (e.status === 404) throw Object.assign(new Error('Esse usuário não existe no Letterboxd.'), { status: 404 }); return ''; }),
    pegar('https://letterboxd.com/' + u + '/likes/films/').catch(() => '')]);
  const i = perfil.indexOf('id="favourites"'), sec = i >= 0 ? perfil.slice(i, perfil.indexOf('</section>', i)) : '';
  const favs = filmesDaGrade(sec, 4);
  let curtidos = filmesDaGrade(curt, 12);
  const tag = (b, n) => ent((new RegExp('<' + n + '>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</' + n + '>').exec(b) || [])[1] || '');
  const recentes = [];
  for (const m of rss.slice(0, 400000).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const b = m[1], nome = tag(b, 'letterboxd:filmTitle'); if (!nome) continue;
    const nota = parseFloat(tag(b, 'letterboxd:memberRating')), img = (/<img src="([^"]+)"/.exec(ent(tag(b, 'description'))) || [])[1] || '';
    const lk = (/<link>https:\/\/letterboxd\.com\/[a-z0-9_]+\/film\/([a-z0-9-]{1,120})\//.exec(b) || [])[1] || '';
    recentes.push({ s: lk, t: nome.slice(0, 100), a: tag(b, 'letterboxd:filmYear').slice(0, 4), n: nota > 0 && nota <= 5 ? nota : 0, d: tag(b, 'letterboxd:watchedDate').slice(0, 10), r: tag(b, 'letterboxd:rewatch') === 'Yes', l: tag(b, 'letterboxd:memberLike') === 'Yes', c: capaOk(img.replace(/-0-\d+-0-\d+-crop/, '-0-230-0-345-crop')) });
    if (recentes.length >= 30) break;
  }
  if (!curtidos.length) curtidos = recentes.filter((f) => f.l).slice(0, 12);
  // as capas dos favoritos e dos curtidos vêm da página de cada filme (guardadas 30 dias)
  await Promise.all([...favs, ...curtidos].filter((f) => !f.c && f.s).map(async (f) => { f.c = await posterLb(f.s); }));
  const notas = recentes.filter((f) => f.n);
  const d = { u, favs, curtidos, recentes: recentes.slice(0, 12), media: notas.length ? Math.round(notas.reduce((a, f) => a + f.n, 0) / notas.length * 10) / 10 : 0 };
  if (!lbVazio(d)) await c.put(k, new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=1800' } }));
  return d;
}

// (0.9.5) vídeo de post do X: o vídeo do X recusa quem chega vindo de outro site, então ele passa por aqui (só de video.twimg.com, só .mp4,
// em pedaços: o player pede a parte que vai tocar). De quebra, o aparelho de quem assiste não fala com o X
const TW_VIDEO = /^https:\/\/video\.twimg\.com\/[A-Za-z0-9_\-\/]+\.mp4(\?tag=\d{1,3})?$/;
export async function twVideo(request, u, env) {
  if (typeof u !== 'string' || u.length > 400 || !TW_VIDEO.test(u)) return new Response('', { status: 404 });
  if (!(await limiteIp(env, request, 'tw'))) return MUITOS();
  const range = request.headers.get('Range');
  const r = await buscarSoPermitidos(u, (x) => x.length <= 400 && TW_VIDEO.test(x), { headers: range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {} });
  if (!(r.status === 200 || r.status === 206) || !/^video\/mp4/.test(r.headers.get('Content-Type') || '')) return new Response('', { status: 404 });
  const cab = new Headers({ 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' });
  for (const k of ['Content-Length', 'Content-Range']) { const v = r.headers.get(k); if (v) cab.set(k, v); }
  return new Response(r.body, { status: r.status, headers: cab });
}

// ---------- (1.0.13) temporadas e episódios de séries e animes do Mural ----------
// A lista vem do TVmaze (API aberta: temporadas, episódios, datas, imagens e a nota de quem usa o site). A nota do IMDb de cada episódio
// vem do OMDb quando o servidor tem a chave dele (OMDB_KEY); a do Rotten Tomatoes só existe para a série inteira (o OMDb manda quando tem)
const TVM = 'https://api.tvmaze.com';
async function imdbDoItem(u) {
  const m = /imdb\.com\/title\/(tt\d{5,10})/.exec(u || ''); if (m) return m[1];
  let qid = '';
  const al = /anilist\.co\/anime\/(\d{1,9})/.exec(u || '');
  if (al) {
    const d = await pegar('https://www.wikidata.org/w/api.php?action=query&format=json&list=search&srlimit=1&srsearch=' + encodeURIComponent('haswbstatement:P8729=' + al[1]), { json: true, ms: 4000, init: WK });
    qid = (((d || {}).query || {}).search || [])[0]?.title || '';
  }
  const wk = /en\.wikipedia\.org\/wiki\/([^?#]{1,200})/.exec(u || '');
  if (wk) {
    const d = await pegar('https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&prop=pageprops&ppprop=wikibase_item&redirects=1&titles=' + encodeURIComponent(decodeURIComponent(wk[1]).replace(/_/g, ' ')), { json: true, ms: 4000, init: WK });
    qid = ((((d || {}).query || {}).pages || [])[0]?.pageprops || {}).wikibase_item || '';
  }
  const wd = /wikidata\.org\/wiki\/(Q\d{1,12})/.exec(u || ''); if (wd) qid = wd[1];
  if (!/^Q\d{1,12}$/.test(qid)) return '';
  const e = await pegar('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=' + qid, { json: true, ms: 4000, init: WK });
  const v = ((((((e || {}).entities || {})[qid] || {}).claims || {}).P345 || [])[0] || {}).mainsnak?.datavalue?.value;
  return /^tt\d{5,10}$/.test(v || '') ? v : '';
}
const limpaHtml = (s) => ent(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
export async function episodios(u, t, omdb = '') {
  u = String(u || '').slice(0, 200); t = String(t || '').trim().slice(0, 100);
  const fazer = async () => {
    let imdb = ''; try { imdb = await imdbDoItem(u); } catch (e) { /* procura pelo nome */ }
    let show = null;
    if (imdb) { try { show = await pegar(TVM + '/lookup/shows?imdb=' + imdb, { json: true, ms: 4000 }); } catch (e) { /* pelo nome */ } }
    if (!show && t) { try { show = await pegar(TVM + '/singlesearch/shows?q=' + encodeURIComponent(t.replace(/\s*(season|temporada|part|parte)\s*\d+.*$/i, '')), { json: true, ms: 4000 }); } catch (e) { /* não achou */ } }
    if (!show || !Number.isInteger(show.id)) return { erro: 'nao-achei' };
    const d = await pegar(TVM + '/shows/' + show.id + '?embed[]=seasons&embed[]=episodes', { json: true, ms: 6000 });
    imdb = imdb || ((d.externals || {}).imdb || '');
    const img = (x) => capaOk(String((x && (x.medium || x.original)) || ''));
    const temps = new Map();
    for (const s of ((d._embedded || {}).seasons || [])) if (Number.isInteger(s.number) && s.number > 0) temps.set(s.number, { n: s.number, nome: corta(s.name, 80), img: img(s.image), ano: String(s.premiereDate || '').slice(0, 4), fim: String(s.endDate || '').slice(0, 10), eps: [] });
    for (const e of ((d._embedded || {}).episodes || [])) {
      if (!Number.isInteger(e.season) || !Number.isInteger(e.number) || e.type === 'insignificant_special') continue;
      if (!temps.has(e.season)) temps.set(e.season, { n: e.season, nome: '', img: '', ano: String(e.airdate || '').slice(0, 4), fim: '', eps: [] });
      temps.get(e.season).eps.push({ n: e.number, t: corta(e.name, 120), d: String(e.airdate || '').slice(0, 10), min: e.runtime | 0, tv: e.rating && e.rating.average ? +e.rating.average : 0, img: img(e.image), r: corta(limpaHtml(e.summary), 400) });
    }
    const lista = [...temps.values()].filter((x) => x.eps.length).sort((a, b) => a.n - b.n);
    for (const x of lista) x.eps.sort((a, b) => a.n - b.n);
    // as notas do IMDb (e a do Rotten Tomatoes da série, quando existe), pelo OMDb
    let notas = null;
    if (omdb && imdb) {
      notas = {};
      const k = encodeURIComponent(omdb);
      const [se, ...ts] = await Promise.allSettled([pegar('https://www.omdbapi.com/?i=' + imdb + '&apikey=' + k, { json: true, ms: 5000 }),
        ...lista.slice(0, 40).map((x) => pegar('https://www.omdbapi.com/?i=' + imdb + '&Season=' + x.n + '&apikey=' + k, { json: true, ms: 5000 }))]);
      const sv = se.status === 'fulfilled' ? se.value : {};
      for (const r of (sv && sv.Ratings) || []) {
        if (/internet movie/i.test(r.Source)) notas.imdb = parseFloat(r.Value) || 0;
        if (/rotten/i.test(r.Source)) notas.rt = parseInt(r.Value, 10) || 0;
      }
      if (!notas.imdb && sv && parseFloat(sv.imdbRating)) notas.imdb = parseFloat(sv.imdbRating);
      ts.forEach((r, i) => {
        if (r.status !== 'fulfilled' || !r.value || !Array.isArray(r.value.Episodes)) return;
        const temp = lista[i];
        for (const e of r.value.Episodes) { const ep = temp.eps.find((x) => x.n === +e.Episode); const v = parseFloat(e.imdbRating); if (ep && v > 0) ep.im = v; }
      });
    }
    return { s: { id: show.id, t: corta(d.name, 100), tt: imdb, img: img(d.image), tv: d.rating && d.rating.average ? +d.rating.average : 0, ...(notas || {}) , omdb: !!notas }, temps: lista };
  };
  const k = 'ep2:' + (omdb ? 'o:' : '') + encodeURIComponent(u || t.toLowerCase());
  let c = null; try { c = cache(); const ja = await c.match(new Request('https://cache.aero/' + k)); if (ja) return ja.json(); } catch (e) { c = null; }
  const v = await fazer();
  if (c && !v.erro) await c.put(new Request('https://cache.aero/' + k), new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=43200' } })); // meio dia (episódio novo aparece no mesmo dia)
  return v;
}
