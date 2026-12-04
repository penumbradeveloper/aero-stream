// Aero Stream - (1.0.13) temporadas e episódios das séries e animes do Mural. Clicar numa série ou num anime no mural de alguém abre a
// lista de temporadas e episódios (do TVmaze), com a nota de cada episódio (do IMDb quando o servidor tem como buscar, senão a do
// TVmaze) e as estrelas e comentários da pessoa: por temporada e por episódio. Dá para ver em lista (temporada por temporada) ou em
// grade (como a do IMDb: temporadas nas colunas, episódios nas linhas, a cor pela nota) e ordenar as temporadas pelas favoritas.
// Quem é dono do mural avalia ali mesmo; quem visita só vê.
(() => {
  'use strict';
  const A = window.Aero, h = A.h, T = A.T, U = A.ui, API = A.api;
  const EP = (A.episodios = {});
  const pref = (k, v) => { try { if (v === undefined) return localStorage.getItem('aero-ep-' + k) || ''; localStorage.setItem('aero-ep-' + k, v); } catch (_) { /* ok */ } return ''; };
  const capa = (u) => (A.mural && A.mural.capa ? A.mural.capa(u) : u);
  const estrelas = (n, cls) => (A.mural && A.mural.estrelas ? A.mural.estrelas(n, cls) : h('span'));
  const dados = new Map(); // a lista de cada série (por link/nome), guardada enquanto o app está aberto
  const pegar = (x) => {
    const k = (x.u || '') + '|' + x.t;
    if (!dados.has(k)) {
      const p = API.req('episodios?u=' + encodeURIComponent(x.u || '') + '&t=' + encodeURIComponent(x.t || ''));
      p.catch(() => dados.delete(k)); dados.set(k, p);
    }
    return dados.get(k);
  };
  // a cor da nota (0 a 10), como na grade do IMDb: o número vai escrito junto, a cor só ajuda
  const nivel = (v) => (!v ? 'sem' : v >= 9 ? 'n9' : v >= 8 ? 'n8' : v >= 7 ? 'n7' : v >= 6 ? 'n6' : v >= 5 ? 'n5' : 'n4');
  const fmt = (v) => (v ? (Math.round(v * 10) / 10).toLocaleString(A.idioma() === 'en' ? 'en' : 'pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '–');
  const dataBr = (d) => { if (!/^\d{4}-\d\d-\d\d$/.test(d || '')) return ''; const [y, m, dd] = d.split('-'); return A.idioma() === 'en' ? `${m}/${dd}/${y}` : `${dd}/${m}/${y}`; };
  const media = (l) => { const v = l.filter((x) => x > 0); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };

  // a janela de dar nota (estrelas de meia em meia e um comentário curto)
  const avaliar = (titulo, sub, atual, salvar) => {
    let n = (atual && atual.n) || 0;
    const est = h('div', { class: 'mr-escolher', role: 'slider', 'aria-label': T('Nota', 'Rating'), tabindex: '0' });
    const pintarEst = () => {
      est.setAttribute('aria-valuenow', String(n / 2));
      est.replaceChildren(...[1, 2, 3, 4, 5].map((i) => h('span', { class: 'mr-est' + (n >= i * 2 ? ' cheia' : n === i * 2 - 1 ? ' meia' : '') },
        h('i', { onclick: () => { n = n === i * 2 - 1 ? 0 : i * 2 - 1; pintarEst(); } }), h('i', { onclick: () => { n = n === i * 2 ? 0 : i * 2; pintarEst(); } }), '★')),
      h('small', { class: 'suave' }, n ? (n / 2).toLocaleString() + ' / 5' : T('Sem nota', 'No rating')));
    };
    est.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { n = Math.min(10, n + 1); pintarEst(); } if (e.key === 'ArrowLeft') { n = Math.max(0, n - 1); pintarEst(); } });
    pintarEst();
    const cm = h('textarea', { class: 'campo', rows: 3, maxlength: 280, placeholder: T('Uma notinha sobre isso (opcional)', 'A short note about it (optional)') }); cm.value = (atual && atual.cm) || '';
    const conta = h('small', { class: 'suave ep-conta' }); const contar = () => { conta.textContent = cm.value.length + ' / 280'; }; cm.addEventListener('input', contar); contar();
    const corpo = h('div', { class: 'col ep-avaliar' }, h('div', { class: 'col', estilo: { gap: '2px' } }, h('b', { class: 'ep-ell' }, titulo), sub ? h('small', { class: 'suave ep-ell' }, sub) : null), est, cm, conta);
    U.modal(T('Sua nota', 'Your rating'), corpo, { largura: 420, classe: 'mr-janela', acoes: [
      ...(atual && (atual.n || atual.cm) ? [{ texto: T('Tirar a nota', 'Remove'), tipo: 'sec', valor: 'tirar' }] : []),
      { texto: T('Cancelar', 'Cancel'), tipo: 'sec', valor: false }, { texto: T('Salvar', 'Save'), valor: true }],
    aoFechar: (v) => { if (v === true) salvar(n, cm.value.trim().slice(0, 280)); else if (v === 'tirar') salvar(0, ''); } });
  };

  // x: o item do mural; c: 's' ou 'a'; codigo: de quem é o mural; dono: o nome da pessoa
  EP.abrir = (x, c, { codigo = '', dono = '', topo = null } = {}) => {
    const meu = !!(API.eu && codigo && String(codigo).toUpperCase() === String(API.eu.codigo || '').toUpperCase());
    const corpo = h('div', { class: 'ep-corpo' }, h('div', { class: 'ep-carregando suave peq' }, T('Procurando as temporadas e os episódios...', 'Looking up seasons and episodes...')));
    const caixa = h('div', { class: 'ep' }, topo, corpo);
    U.modal(null, caixa, { largura: 920, classe: 'mr-janela ep-janela' });
    let av = { s: {}, e: {} };
    pegar(x).then(async (d) => {
      if (!d || d.erro || !d.temps || !d.temps.length) { corpo.replaceChildren(h('div', { class: 'ep-vazio suave' }, T('Não encontrei as temporadas e episódios dessa obra.', 'Could not find the seasons and episodes for this title.'))); return; }
      if (codigo) { try { const r = await API.req('avaliacoes/' + encodeURIComponent(codigo) + '/' + d.s.id); av = r.av || av; } catch (_) { /* sem as notas da pessoa */ } }
      av.s = av.s || {}; av.e = av.e || {};
      montar(d);
    }).catch(() => corpo.replaceChildren(h('div', { class: 'ep-vazio suave' }, T('Não consegui buscar os episódios agora. Tente de novo daqui a pouco.', 'Could not load the episodes now. Try again in a moment.'))));

    const montar = (d) => {
      const temImdb = d.temps.some((t) => t.eps.some((e) => e.im));
      let fonte = pref('fonte') === 'tv' || !temImdb ? 'tv' : 'imdb';
      let vista = pref('vista') === 'grade' ? 'grade' : 'lista';
      let ordem = ['num', 'fav', 'nota'].includes(pref('ordem')) ? pref('ordem') : 'num';
      let gradeDe = 'fonte'; // a grade mostra a nota da fonte ou a da pessoa
      let tempSel = d.temps[0].n;
      const notaEp = (e) => (fonte === 'imdb' ? e.im || 0 : e.tv || 0);
      const notaTemp = (t) => media(t.eps.map(notaEp));
      const meuEp = (t, e) => av.e[t.n + ':' + e.n] || null, minhaTemp = (t) => av.s[String(t.n)] || null;
      const salvarNota = async (alvo, n, cm) => {
        try { const r = await API.req('avaliacoes', { sh: d.s.id, t: d.s.t, alvo, n, cm }); av = r.av || av; av.s = av.s || {}; av.e = av.e || {}; pintar(); }
        catch (e) { U.toast(e.message || T('Não consegui salvar a nota.', 'Could not save the rating.'), { tipo: 'erro' }); }
      };
      const salvarOrdem = async (ord) => {
        av.ord = ord; pintar();
        try { const r = await API.req('avaliacoes', { sh: d.s.id, t: d.s.t, ord }); av = r.av || av; } catch (e) { U.toast(e.message || T('Não consegui salvar a ordem.', 'Could not save the order.'), { tipo: 'erro' }); }
      };
      // as temporadas na ordem escolhida: a do lançamento, as favoritas da pessoa (a ordem que ela montou, ou as estrelas) ou a nota
      const temporadas = () => {
        const l = d.temps.slice();
        if (ordem === 'fav') {
          const ord = Array.isArray(av.ord) ? av.ord : [];
          const pos = (t) => { const i = ord.indexOf(t.n); return i < 0 ? 1e6 : i; };
          l.sort((a, b) => pos(a) - pos(b) || ((minhaTemp(b) || {}).n || 0) - ((minhaTemp(a) || {}).n || 0) || a.n - b.n);
        } else if (ordem === 'nota') l.sort((a, b) => notaTemp(b) - notaTemp(a) || a.n - b.n);
        return l;
      };
      const selo = (v, cls = '') => h('span', { class: 'ep-selo ' + nivel(v) + (cls ? ' ' + cls : ''), title: fonte === 'imdb' ? 'IMDb' : 'TVmaze' }, fmt(v));
      const nomeFonte = () => (fonte === 'imdb' ? 'IMDb' : 'TVmaze');

      // o topo: a série, as notas gerais e a nota da pessoa
      const cab = () => h('div', { class: 'ep-cab' },
        h('div', { class: 'ep-cab-img' }, x.c || d.s.img ? h('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false', src: capa(x.c || d.s.img) }) : null),
        h('div', { class: 'ep-cab-tx' },
          h('b', { class: 'ep-cab-t' }, x.t), x.a ? h('div', { class: 'suave peq' }, x.a) : null,
          h('div', { class: 'ep-notas' },
            d.s.imdb && d.s.imdb > 0 ? h('span', { class: 'ep-geral ep-f-imdb' }, h('b', {}, 'IMDb'), fmt(d.s.imdb)) : null,
            d.s.rt ? h('span', { class: 'ep-geral ep-f-rt' }, h('b', {}, 'Rotten Tomatoes'), d.s.rt + '%') : null,
            d.s.tv ? h('span', { class: 'ep-geral ep-f-tv' }, h('b', {}, 'TVmaze'), fmt(d.s.tv)) : null),
          x.n ? h('div', { class: 'mr-detalhe-nota' }, estrelas(x.n, 'grande'), h('span', { class: 'suave peq' }, (x.n / 2).toLocaleString() + ' / 5')) : null,
          x.cm ? h('blockquote', { class: 'mr-cm selecionavel' }, ...A.ui.textoComLinks(x.cm)) : null,
          h('div', { class: 'linha ep-cab-acoes' },
            dono ? h('span', { class: 'suave peq' }, T('Mural de ', 'Wall of ') + dono) : null,
            x.u ? U.btn(T('Abrir o site', 'Open site'), { icone: 'externo', tipo: 'sec', peq: true, onclick: () => U.abrirFora(x.u) }) : null)));

      const barra = () => {
        const v = U.seg([['lista', T('Lista', 'List')], ['grade', T('Grade', 'Grid')]], vista, (k) => { vista = k; pref('vista', k); pintar(); });
        const f = U.seg([...(temImdb ? [['imdb', 'IMDb']] : []), ['tv', 'TVmaze']], fonte, (k) => { fonte = k; pref('fonte', k); pintar(); });
        const o = U.seg([['num', T('Em ordem', 'In order')], ['fav', T('Favoritas', 'Favorites')], ['nota', T('Mais bem avaliadas', 'Top rated')]], ordem, (k) => { ordem = k; pref('ordem', k); pintar(); });
        for (const s of [v, f, o]) s.classList.add('quebra');
        return h('div', { class: 'ep-barra' }, h('div', { class: 'ep-barra-g' }, h('small', { class: 'suave' }, T('Ver', 'View')), v),
          h('div', { class: 'ep-barra-g' }, h('small', { class: 'suave' }, T('Notas do', 'Ratings from')), f),
          h('div', { class: 'ep-barra-g' }, h('small', { class: 'suave' }, T('Temporadas', 'Seasons')), o));
      };

      // ---- a lista: as temporadas em cima (cartões) e os episódios da escolhida embaixo ----
      const cartaoTemp = (t, i, l) => {
        const mt = minhaTemp(t), nt = notaTemp(t);
        const mover = (dir) => {
          const atual = l.map((y) => y.n), j = i + dir; if (j < 0 || j >= atual.length) return;
          [atual[i], atual[j]] = [atual[j], atual[i]]; salvarOrdem(atual);
        };
        return h('div', { class: 'ep-temp' + (t.n === tempSel ? ' sel' : '') },
          h('button', { type: 'button', class: 'ep-temp-b', 'aria-pressed': String(t.n === tempSel), onclick: () => { tempSel = t.n; pintar(); } },
            ordem === 'fav' ? h('span', { class: 'ep-pos' }, '#' + (i + 1)) : null,
            h('span', { class: 'ep-temp-img' }, t.img ? h('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false', src: capa(t.img) }) : h('b', {}, 'T' + t.n)),
            h('span', { class: 'ep-temp-tx' }, h('b', { class: 'ep-ell' }, T('Temporada ', 'Season ') + t.n), h('small', { class: 'suave ep-ell' }, [t.ano, t.eps.length + ' ' + T('ep.', 'ep.')].filter(Boolean).join(' · ')),
              h('span', { class: 'ep-temp-notas' }, nt ? selo(nt, 'peq') : null, mt && mt.n ? estrelas(mt.n, 'mini') : null))),
          meu && ordem === 'fav' ? h('span', { class: 'ep-mover' },
            U.btn('', { icone: 'chevron', tipo: 'sec', redondo: true, peq: true, titulo: T('Subir', 'Move up'), onclick: () => mover(-1) }),
            U.btn('', { icone: 'chevron', tipo: 'sec', redondo: true, peq: true, titulo: T('Descer', 'Move down'), onclick: () => mover(1) })) : null);
      };
      const linhaEp = (t, e) => {
        const me = meuEp(t, e), nota = notaEp(e);
        const aberto = h('div', { class: 'ep-ep-mais', hidden: true },
          e.r ? h('p', { class: 'ep-resumo selecionavel' }, e.r) : null,
          me && me.cm ? h('blockquote', { class: 'mr-cm selecionavel' }, me.cm) : null,
          meu ? U.btn(me ? T('Mudar a nota', 'Change rating') : T('Dar nota', 'Rate'), { icone: 'estrela', tipo: 'sec', peq: true, onclick: () => avaliar(`${T('T', 'S')}${t.n} · E${e.n} — ${e.t}`, x.t, me, (n, cm) => salvarNota('e:' + t.n + ':' + e.n, n, cm)) }) : null);
        const b = h('button', { type: 'button', class: 'ep-ep-b', 'aria-expanded': 'false', onclick: () => { aberto.hidden = !aberto.hidden; b.setAttribute('aria-expanded', String(!aberto.hidden)); el.classList.toggle('aberto', !aberto.hidden); } },
          h('span', { class: 'ep-ep-img' }, e.img ? h('img', { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false', src: capa(e.img) }) : h('b', {}, 'E' + e.n)),
          h('span', { class: 'ep-ep-tx' }, h('b', { class: 'ep-ell' }, 'E' + e.n + ' · ' + (e.t || T('Episódio ', 'Episode ') + e.n)),
            h('small', { class: 'suave ep-ell' }, [dataBr(e.d), e.min ? e.min + ' min' : ''].filter(Boolean).join(' · ')),
            me ? h('span', { class: 'ep-meu' }, me.n ? estrelas(me.n, 'mini') : null, me.cm ? h('small', { class: 'ep-ell' }, '“' + me.cm + '”') : null) : null),
          h('span', { class: 'ep-ep-nota' }, selo(nota), h('small', { class: 'suave' }, nomeFonte())));
        const el = h('div', { class: 'ep-ep' }, b, aberto);
        return el;
      };
      const lista = () => {
        const l = temporadas(), t = d.temps.find((y) => y.n === tempSel) || l[0], mt = minhaTemp(t);
        return h('div', { class: 'ep-lista' },
          h('div', { class: 'ep-temps' }, ...l.map((y, i) => cartaoTemp(y, i, l))),
          h('div', { class: 'ep-temp-cab' },
            h('div', { class: 'col', estilo: { gap: '4px', 'min-width': '0' } },
              h('b', { class: 'ep-temp-titulo' }, T('Temporada ', 'Season ') + t.n + (t.nome && !/^season \d+$/i.test(t.nome) ? ' · ' + t.nome : '')),
              h('small', { class: 'suave' }, [t.ano, t.eps.length + ' ' + T('episódios', 'episodes'), notaTemp(t) ? T('média ', 'average ') + fmt(notaTemp(t)) + ' (' + nomeFonte() + ')' : ''].filter(Boolean).join(' · ')),
              mt ? h('span', { class: 'ep-meu' }, mt.n ? estrelas(mt.n, '') : null, mt.cm ? h('small', { class: 'selecionavel' }, '“' + mt.cm + '”') : null) : null),
            meu ? U.btn(mt ? T('Mudar a nota da temporada', 'Change season rating') : T('Dar nota à temporada', 'Rate this season'), { icone: 'estrela', tipo: 'sec', peq: true,
              onclick: () => avaliar(T('Temporada ', 'Season ') + t.n, x.t, mt, (n, cm) => salvarNota('s:' + t.n, n, cm)) }) : null),
          h('div', { class: 'ep-eps' }, ...t.eps.map((e) => linhaEp(t, e))));
      };

      // ---- a grade (como a do IMDb): uma coluna por temporada, uma linha por episódio ----
      const grade = () => {
        const l = temporadas(), maxEp = Math.max(...l.map((t) => t.eps.length ? t.eps[t.eps.length - 1].n : 0));
        const qual = U.seg([['fonte', nomeFonte()], ['minha', meu ? T('Minhas notas', 'My ratings') : T('Notas de ', 'Ratings of ') + (dono || '')]], gradeDe, (k) => { gradeDe = k; pintar(); });
        const celula = (t, e) => {
          if (!e) return h('td', { class: 'ep-g-vazio' });
          const me = meuEp(t, e), v = gradeDe === 'fonte' ? notaEp(e) : me && me.n ? me.n : 0;
          return h('td', {}, h('button', { type: 'button', class: 'ep-g ' + nivel(v), title: `${T('T', 'S')}${t.n} E${e.n} · ${e.t}${me && me.cm ? '\n“' + me.cm + '”' : ''}`,
            onclick: () => { tempSel = t.n; vista = 'lista'; pref('vista', 'lista'); pintar(); const alvo = caixa.querySelectorAll('.ep-ep')[t.eps.indexOf(e)]; if (alvo) { alvo.scrollIntoView({ block: 'center' }); alvo.querySelector('.ep-ep-b').click(); } } },
          gradeDe === 'fonte' ? fmt(v) : v ? (v / 2).toLocaleString() + '★' : '–', me && me.cm ? h('i', { class: 'ep-g-cm', 'aria-hidden': 'true' }) : null));
        };
        const linhas = [];
        for (let n = 1; n <= maxEp; n++) linhas.push(h('tr', {}, h('th', { scope: 'row' }, 'E' + n), ...l.map((t) => celula(t, t.eps.find((e) => e.n === n)))));
        return h('div', { class: 'ep-grade-caixa' },
          h('div', { class: 'ep-grade-topo' }, qual, h('div', { class: 'ep-legenda', 'aria-hidden': 'true' }, ...['n4', 'n5', 'n6', 'n7', 'n8', 'n9'].map((k, i) => h('span', { class: 'ep-g ' + k }, gradeDe === 'fonte' ? ['<5', '5', '6', '7', '8', '9+'][i] : ['', '2,5', '3', '3,5', '4', '4,5+'][i] + (i ? '★' : '<2,5★'))))),
          h('div', { class: 'ep-grade' }, h('table', {},
            h('thead', {}, h('tr', {}, h('th', {}, ''), ...l.map((t) => {
              const mt = minhaTemp(t), v = gradeDe === 'fonte' ? notaTemp(t) : mt && mt.n ? mt.n : 0;
              return h('th', { scope: 'col' }, h('button', { type: 'button', class: 'ep-g-temp', onclick: () => { tempSel = t.n; vista = 'lista'; pref('vista', 'lista'); pintar(); } }, 'T' + t.n, h('small', { class: nivel(v) }, gradeDe === 'fonte' ? fmt(v) : v ? (v / 2).toLocaleString() + '★' : '–')));
            }))),
            h('tbody', {}, ...linhas))));
      };

      const pintar = () => {
        const rolar = caixa.closest('.modal');
        const y = rolar ? rolar.scrollTop : 0;
        corpo.replaceChildren(cab(), barra(), vista === 'grade' ? grade() : lista());
        if (rolar) rolar.scrollTop = y;
      };
      pintar();
    };
  };
})();
