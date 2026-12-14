// Radio Digital Monitor — relatórios (sem dependências). Só lê o histórico: não abre o WebSocket.
(() => {
  const $ = (id) => document.getElementById(id);
  // Cores dos chips/selos (as mesmas do monitor) e, para os gráficos, os mesmos tons ajustados
  // para fundo escuro. Ordem de empilhamento fixa, validada para daltonismo.
  const MODES = [
    { key: 'DMR', color: '#4C9AFF', chart: '#4C9AFF' },
    { key: 'D-STAR', color: '#2EC4B6', chart: '#1FA396' },
    { key: 'YSF', color: '#F5A524', chart: '#C98512' },
    { key: 'P25', color: '#B48CFF', chart: '#9A6CF0' },
    { key: 'M17', color: '#7BD88F', chart: '#4FAF66' },
    { key: 'NXDN', color: '#FF7AB6', chart: '#E0559A' },
  ];
  const MODE = Object.fromEntries(MODES.map((m) => [m.key, m]));
  const HEAT = ['#0F4A96', '#1B64BE', '#257DE0', '#519CED', '#9DC8F7'];   // azul, do menor ao maior
  const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const ORDEM_DIAS = [1, 2, 3, 4, 5, 6, 0];   // segunda a domingo

  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e[k] = v;
      else e.setAttribute(k, v);
    }
    for (const k of kids) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
    return e;
  }
  const nf = (n) => Number(n || 0).toLocaleString('pt-BR');
  const pad = (n) => String(n).padStart(2, '0');
  const dur = (s) => {
    s = Math.round(s || 0);
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min`;
    return `${Math.floor(s / 3600)} h ${pad(Math.floor((s % 3600) / 60))} min`;
  };
  const dt = (t) => { const d = new Date(t * 1000); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  // TGs brasileiros (tg-br.js): estado dos TGs estaduais e testes de voz
  const TGB = window.TG_BR || {};
  const tgOfRow = (destino, rede) => { const m = rede === 'BrandMeister' && /^TG (\d+)$/.exec(destino || ''); return (m && TGB[m[1]]) || null; };
  const ufTag = (destino, rede) => { const t = tgOfRow(destino, rede); return t && t.uf ? el('span', { class: 'badge uf-badge', title: `TG estadual: ${t.n}` }, t.uf) : null; };
  const badge = (p) => { const c = (MODE[p] || {}).color || '#9AA4B2'; return el('span', { class: 'badge', style: `background:${c}22;color:${c};border-color:${c}55` }, p); };

  // ---------- tooltip ----------
  const tip = $('tip');
  function showTip(target, title, rows) {
    tip.replaceChildren(el('div', { class: 't' }, title),
      ...rows.map(([label, val, color]) => el('div', { class: 'r' },
        el('span', {}, color ? el('i', { style: `background:${color}` }) : null, label), el('span', { class: 'mono' }, val))));
    tip.hidden = false;
    const r = target.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.top - h - 8;
    if (y < 4) y = r.bottom + 8;
    x = Math.max(4, Math.min(window.innerWidth - w - 4, x));
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
  }
  const hideTip = () => { tip.hidden = true; };
  function hover(node, fn) {
    node.tabIndex = 0;
    node.onmouseenter = node.onfocus = () => fn(node);
    node.onmouseleave = node.onblur = hideTip;
  }

  // ---------- período e filtro ----------
  const PERIODS = [['hoje', 'Hoje'], ['7d', '7 dias'], ['30d', '30 dias'], ['1a', '1 ano'], ['custom', 'Escolher datas']];
  let period = localStorage.getItem('repPeriod') || '7d';
  let incBridges = localStorage.getItem('incPontes') === '1';   // a mesma escolha do monitor
  let rede = localStorage.getItem('repRede') || '';             // '' = todas as redes
  let modeFilter = [];
  try { modeFilter = JSON.parse(localStorage.getItem('modeFilter') || '[]').filter((k) => MODE[k]); } catch { modeFilter = []; }
  const isoDay = (d) => d.toLocaleDateString('sv');
  $('d-to').value = isoDay(new Date());
  $('d-from').value = isoDay(new Date(Date.now() - 6 * 86400000));

  function range() {
    const mid = new Date(); mid.setHours(0, 0, 0, 0);
    const now = Math.floor(Date.now() / 1000) + 60, m = Math.floor(mid.getTime() / 1000);
    if (period === 'hoje') return [m, now];
    if (period === '30d') return [m - 29 * 86400, now];
    if (period === '1a') return [m - 364 * 86400, now];
    if (period === 'custom') {
      const a = new Date(`${$('d-from').value}T00:00:00`), b = new Date(`${$('d-to').value}T00:00:00`);
      if (!isNaN(a) && !isNaN(b) && b >= a) return [a.getTime() / 1000, b.getTime() / 1000 + 86400];
    }
    return [m - 6 * 86400, now];
  }
  function renderPeriods() {
    const box = $('periods'); box.replaceChildren();
    for (const [k, label] of PERIODS) {
      const on = period === k;
      box.append(el('button', { class: 'chip' + (on ? ' all' : ''), type: 'button', 'aria-pressed': String(on),
        onclick: () => { period = k; localStorage.setItem('repPeriod', k); renderPeriods(); load(); } }, label));
    }
    $('custom').hidden = period !== 'custom';
  }
  $('d-from').onchange = $('d-to').onchange = () => load();

  function renderChips() {
    const box = $('chips'); box.replaceChildren();
    box.append(el('button', { class: 'chip all', type: 'button', 'aria-pressed': String(!modeFilter.length), onclick: () => setFilter([]) }, 'Todos'));
    for (const m of MODES) {
      const on = modeFilter.includes(m.key);
      box.append(el('button', { class: 'chip', type: 'button', 'aria-pressed': String(on),
        style: on ? `border-color:${m.color};background:${m.color}26` : '',
        onclick: () => setFilter(on ? modeFilter.filter((k) => k !== m.key) : [...modeFilter, m.key]) },
      el('span', { class: 'cdot', style: `background:${m.color}` }), m.key));
    }
    box.append(el('button', { class: 'chip bridge-chip', type: 'button', 'aria-pressed': String(incBridges),
      title: 'Incluir o tráfego de pontes/repetidoras (DMR IDs que retransmitem outras pessoas)',
      onclick: () => { incBridges = !incBridges; localStorage.setItem('incPontes', incBridges ? '1' : '0'); renderChips(); load(); } },
    el('span', { class: 'box' }, incBridges ? '✓' : ''), 'Incluir pontes'));
  }
  function setFilter(f) {
    modeFilter = f.length === MODES.length ? [] : MODES.map((m) => m.key).filter((k) => f.includes(k));
    localStorage.setItem('modeFilter', JSON.stringify(modeFilter));   // o mesmo filtro do monitor
    renderChips(); load();
  }

  // ---------- menu Rede ----------
  // grupos: as redes DMR, os refletores (XLX/REF/…) e P25/NXDN; só entram redes com câmbios no período
  const redeGroup = (n) => (n === 'BrandMeister' || n === 'TGIF' ? 'DMR' : /^(P25|NXDN)\b/.test(n) ? 'P25 / NXDN' : 'Refletores');
  function renderRedes(list) {
    const sel = $('rede');
    const rows = [...list];
    if (rede && !rows.some((r) => r.rede === rede)) rows.push({ rede, cambios: 0 });   // a escolhida fica, mesmo sem câmbios
    const groups = {};
    for (const r of rows) (groups[redeGroup(r.rede)] ||= []).push(r);
    sel.replaceChildren(el('option', { value: '' }, 'Todas as redes'),
      ...['DMR', 'Refletores', 'P25 / NXDN'].filter((g) => groups[g]).map((g) => el('optgroup', { label: g },
        ...groups[g].map((r) => el('option', { value: r.rede }, `${r.rede} · ${nf(r.cambios)}`)))));
    sel.value = rede;
    sel.classList.toggle('on', !!rede);
  }
  $('rede').onchange = (e) => { rede = e.target.value; localStorage.setItem('repRede', rede); $('rede').classList.toggle('on', !!rede); load(); };

  // ---------- dados ----------
  const url = (nome, extra = {}) => {
    const [de, ate] = range();
    const q = new URLSearchParams({ de: String(Math.floor(de)), ate: String(Math.floor(ate)), modos: modeFilter.join(','), pontes: incBridges ? '1' : '0', rede, ...extra });
    return `api/relatorio/${nome}?${q}`;
  };
  const get = (nome, extra) => fetch(url(nome, extra)).then((r) => { if (!r.ok) throw new Error(r.statusText); return r.json(); });
  document.querySelectorAll('[data-csv]').forEach((b) => {
    b.onclick = () => {
      const n = b.dataset.csv;
      const extra = { formato: 'csv' };
      if (n === 'indicativos') extra.ordem = ordem;
      if (n === 'ficha') { if (!fichaCall) return; extra.indicativo = fichaCall; }
      location.href = url(n, extra);
    };
  });

  let ordem = 'cambios', fichaCall = '', destAll = false, callsAll = false, lastDest = [], lastTests = [], lastCalls = [];
  let seq = 0;
  // aberto dentro do Monitor (abas.js): a aba "Monitor" volta sem recarregar, e o player segue tocando
  if (new URLSearchParams(location.search).has('embed') && window.parent !== window) {
    document.body.classList.add('embed');
    const toParent = (m) => window.parent.postMessage({ rdm: 1, ...m }, location.origin);
    document.querySelector('.tabs .tab[href="./"]').addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      e.preventDefault(); toParent({ go: 'monitor' });
    });
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || !e.data.rdm) return;
      if ('player' in e.data) document.body.classList.toggle('has-player', !!e.data.player);
      // a ficha pedida vira a "ficha atual" antes de recarregar: o load() redesenha a ficha atual no fim
      if (e.data.ficha) { fichaCall = String(e.data.ficha); $('ficha-input').value = fichaCall; }
      if (e.data.refresh) load().then(() => { if (e.data.ficha) $('ficha-card').scrollIntoView({ block: 'start' }); });
    });
  }
  async function load() {
    const my = ++seq;
    try {
      const [res, calor, modos, dest, calls, novos, estados, redes] = await Promise.all([
        get('resumo'), get('calor'), get('modos'), get('destinos'), get('indicativos', { ordem }), get('novos'), get('estados'), get('redes')]);
      if (my !== seq) return;
      renderRedes(redes);
      renderResumo(res); renderHeat(calor); renderStack(modos);
      lastTests = dest.filter((r) => (tgOfRow(r.destino, r.rede) || {}).teste); lastDest = dest.filter((r) => !lastTests.includes(r)); renderDest(); lastCalls = calls; renderCalls(); renderNew(novos, res.desde); renderMap(estados);
      $('ficha-list').replaceChildren(...calls.slice(0, 50).map((c) => el('option', { value: c.indicativo })));
      if (fichaCall) loadFicha(fichaCall, false);
    } catch (e) {
      $('k-range').textContent = `erro ao carregar: ${e.message}`;
    }
  }

  function renderResumo(r) {
    const [de, ate] = range();
    $('k-cambios').textContent = nf(r.cambios);
    $('k-ind').textContent = nf(r.indicativos);
    $('k-dest').textContent = nf(r.destinos);
    $('k-tempo').textContent = dur(r.tempo_s);
    const pct = r.cambios ? Math.round((r.com_duracao / r.cambios) * 100) : 0;
    $('k-tempo-n').textContent = `soma dos ${pct}% de câmbios com duração`;
    const d = (t) => new Date(t * 1000).toLocaleDateString('pt-BR');
    $('k-range').textContent = `${d(de)} a ${d(ate - 61)}` + (r.desde ? ` · dados desde ${d(r.desde)}` : '');
  }

  // 1. mapa de calor
  function renderHeat(rows) {
    const map = {}; let max = 0;
    for (const r of rows) { map[`${r.dia}-${r.hora}`] = r; max = Math.max(max, r.cambios); }
    const box = $('heat'); box.replaceChildren(el('span'));
    for (let h = 0; h < 24; h++) box.append(el('span', { class: 'hh' }, h % 3 === 0 ? `${h}h` : ''));
    const bin = (n) => (n <= 0 ? null : HEAT[Math.min(HEAT.length - 1, Math.floor((n / max) * HEAT.length - 1e-9))]);
    for (const d of ORDEM_DIAS) {
      box.append(el('span', { class: 'hl' }, DIAS[d]));
      for (let h = 0; h < 24; h++) {
        const r = map[`${d}-${h}`], n = r ? r.cambios : 0, c = bin(n);
        const cell = el('div', { class: 'c', style: c ? `background:${c}` : '', 'aria-label': `${DIAS[d]} ${h}h: ${n} câmbios` });
        hover(cell, (node) => showTip(node, `${DIAS[d]}, ${pad(h)}h–${pad((h + 1) % 24)}h`,
          [['câmbios', nf(n)], ['indicativos', nf(r ? r.indicativos : 0)]]));
        box.append(cell);
      }
    }
    const lg = $('heat-legend'); lg.replaceChildren('menos', el('i', { style: 'background:#1F252E' }), ...HEAT.map((c) => el('i', { style: `background:${c}` })), 'mais');
    if (!max) lg.replaceChildren('Sem câmbios no período.');
  }

  // 7. operadores por estado (mapa)
  let geo = null;
  const svgEl = (tag, props = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, v); return e; };
  async function renderMap(d) {
    if (!geo) { try { geo = await (await fetch('brasil-uf.json')).json(); } catch { $('map').textContent = 'Não foi possível carregar o mapa.'; return; } }
    const by = Object.fromEntries(d.estados.map((x) => [x.uf, x]));
    const max = Math.max(0, ...d.estados.map((x) => x.operadores));
    // escala logarítmica em 5 faixas (SP sozinho achataria uma escala linear)
    const edges = [0, 1, 2, 3, 4, 5].map((i) => (i === 0 ? 0 : Math.round(Math.pow(max, i / 5))));
    const bin = (n) => { if (!n) return null; for (let i = 1; i <= 5; i++) if (n <= edges[i]) return HEAT[i - 1]; return HEAT[4]; };
    const svg = svgEl('svg', { viewBox: `0 0 ${geo.w} ${geo.h}`, class: 'map-svg', role: 'img', 'aria-label': 'Mapa do Brasil: operadores por estado' });
    for (const u of geo.ufs) {
      const x = by[u.uf], n = x ? x.operadores : 0, c = bin(n);
      const p = svgEl('path', { d: u.d, class: 'uf', fill: c || '#1F252E', 'aria-label': `${u.nome}: ${n} operadores` });
      hover(p, (node) => showTip(node, `${u.nome} (${u.uf})`, [['operadores', nf(n)], ...(x && x.estimados ? [['estimados pelo prefixo', nf(x.estimados)]] : []), ['câmbios', nf(x ? x.cambios : 0)]]));
      svg.append(p);
    }
    $('map').replaceChildren(svg);
    const lg = $('map-legend');
    if (!max) lg.replaceChildren('Sem operadores com estado conhecido no período.');
    else {
      const ranges = [];
      for (let i = 1; i <= 5; i++) {
        const lo = edges[i - 1] + 1, hi = edges[i];
        if (hi >= lo) ranges.push(el('span', {}, el('i', { style: `background:${HEAT[i - 1]}` }), lo === hi ? nf(lo) : `${nf(lo)}–${nf(hi)}`));
      }
      lg.replaceChildren(el('span', {}, el('i', { style: 'background:#1F252E' }), '0'), ...ranges);
    }
    const tmax = Math.max(1, max);
    $('t-uf').replaceChildren(...(d.estados.length ? d.estados.map((x, i) => el('tr', {},
      el('td', { class: 'muted mono' }, `${i + 1}`), el('td', {}, el('strong', {}, x.uf), el('span', { class: 'muted' }, ` · ${x.nome}`)),
      el('td', { class: 'num' }, inbar(x.operadores, tmax),
        x.estimados ? el('div', { class: 'muted small', title: 'Sem cadastro no RadioID: estado estimado pelo prefixo do indicativo' }, `${nf(x.estimados)} pelo prefixo`) : null),
      el('td', { class: 'num muted' }, nf(x.cambios))))
      : [el('tr', {}, el('td', { colspan: '4', class: 'muted' }, 'Nenhum operador com estado conhecido no período.'))]));
    // de onde veio cada número: RadioID, prefixo (estimado), sem estado; estrangeiros à parte
    const f = d.fontes || {}, parts = [];
    if (f.radioid) parts.push(`${nf(f.radioid)} pelo RadioID.net`);
    if (f.prefixo) parts.push(`${nf(f.prefixo)} estimados pelo prefixo do indicativo`);
    if (d.sem_estado.operadores) parts.push(`${nf(d.sem_estado.operadores)} sem estado conhecido`);
    let note = d.brasileiros ? `${nf(d.brasileiros)} operadores brasileiros: ${parts.join(', ')}.` : '';
    if (d.estrangeiros && d.estrangeiros.operadores) note += ` Mais ${nf(d.estrangeiros.operadores)} estrangeiro${d.estrangeiros.operadores === 1 ? '' : 's'}, fora do mapa.`;
    $('map-note').textContent = note.trim();
  }

  // 5. atividade por modo (barras empilhadas)
  function renderStack(data) {
    const esc = data.escala, by = {}, order = [];
    for (const r of data.linhas) {
      if (!by[r.periodo]) { by[r.periodo] = {}; order.push(r.periodo); }
      by[r.periodo][r.modo] = r.cambios;
    }
    // preenche os períodos sem câmbio para o eixo do tempo ficar contínuo
    const [de, ate] = range(), cols = [];
    const key = (d) => (esc === 'hora' ? `${isoDay(d)} ${pad(d.getHours())}:00` : isoDay(d));
    const step = esc === 'hora' ? 3600e3 : esc === 'dia' ? 86400e3 : 7 * 86400e3;
    let d = new Date(de * 1000);
    if (esc === 'semana') { d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); }
    for (; d.getTime() < ate * 1000 - 61e3; d = new Date(d.getTime() + step)) {
      if (esc !== 'hora') d.setHours(0, 0, 0, 0);
      cols.push(key(d));
    }
    for (const p of order) if (!cols.includes(p)) cols.push(p);
    cols.sort();
    const shown = MODES.filter((m) => !modeFilter.length || modeFilter.includes(m.key));
    const totals = cols.map((p) => shown.reduce((s, m) => s + ((by[p] || {})[m.key] || 0), 0));
    const max = Math.max(1, ...totals);
    $('modes-sub').textContent = `Câmbios por ${esc}`;
    $('modes-legend').replaceChildren(...shown.map((m) => el('span', {}, el('i', { style: `background:${m.chart}` }), m.key)));
    const label = (p) => (esc === 'hora' ? `${p.slice(11, 13)}h` : `${p.slice(8, 10)}/${p.slice(5, 7)}`);
    const stack = el('div', { class: 'stack', role: 'img', 'aria-label': `Câmbios por ${esc} e modo` });
    const axis = el('div', { class: 'xaxis', 'aria-hidden': 'true' });
    const every = Math.max(1, Math.ceil(cols.length / 10));
    cols.forEach((p, i) => {
      const v = by[p] || {}, col = el('div', { class: 'col' });
      const h = (totals[i] / max) * 100;
      for (const m of shown) {
        const n = v[m.key] || 0;
        if (n) col.append(el('div', { class: 'seg-fill', style: `height:calc(${(n / totals[i]) * h}% - 2px);background:${m.chart}` }));
      }
      hover(col, (node) => showTip(node, esc === 'semana' ? `semana de ${label(p)}` : esc === 'hora' ? `${label(p)} de ${p.slice(8, 10)}/${p.slice(5, 7)}` : label(p),
        [...shown.filter((m) => v[m.key]).map((m) => [m.key, nf(v[m.key]), m.chart]), ['total', nf(totals[i])]]));
      stack.append(col);
      axis.append(el('span', {}, i % every === 0 ? label(p) : ''));
    });
    $('stack').replaceChildren(el('span', { class: 'ymax' }, nf(max)), stack, axis);
  }

  // 2. top destinos
  function inbar(n, max, color = '#4C9AFF') {
    return el('div', { class: 'inbar' }, el('i', { style: `width:${Math.max(2, Math.round((n / max) * 80))}px;background:${color}` }), el('b', {}, nf(n)));
  }
  // busca: sem acento e sem caixa; a posição (#) é sempre a do ranking completo
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const ranked = (list, q, fields) => {
    const all = list.map((r, i) => ({ r, pos: i + 1 }));
    const t = norm(q).trim();
    return t ? all.filter(({ r }) => fields.some((f) => norm(r[f]).includes(t))) : all;
  };
  const noMatch = (cols, q) => el('tr', {}, el('td', { colspan: String(cols), class: 'muted' }, `Nada encontrado para "${q.trim()}" no período.`));
  function moreBtn(id, total, shown, all, q) {
    const b = $(id);
    b.hidden = !!q.trim() || total <= 15;
    b.textContent = all ? 'ver menos' : `ver todos (${nf(total)})`;
  }
  function renderDest() {
    const q = $('q-dest').value, hits = ranked(lastDest, q, ['destino', 'nome']);
    const rows = destAll || q.trim() ? hits : hits.slice(0, 15), max = Math.max(1, ...lastDest.map((r) => r.cambios));
    const tb = $('t-dest');
    tb.replaceChildren(...(rows.length ? rows.map(({ r, pos }) => el('tr', {},
      el('td', { class: 'num rank' }, pos),
      el('td', {}, el('strong', {}, r.destino), r.nome ? el('span', { class: 'muted' }, ` · ${r.nome}`) : null, ufTag(r.destino, r.rede),
        r.via_ponte ? el('span', { class: 'bridge-tag', title: 'Câmbios retransmitidos por ponte/repetidora' }, `${nf(r.via_ponte)} via ponte`) : null),
      el('td', {}, r.rede), el('td', {}, badge(r.modo)),
      el('td', { class: 'num' }, inbar(r.cambios, max)), el('td', { class: 'num' }, nf(r.indicativos)),
      el('td', { class: 'num' }, r.tempo_s ? dur(r.tempo_s) : '—'))) : [q.trim() ? noMatch(7, q) : el('tr', {}, el('td', { colspan: '7', class: 'muted' }, 'Sem dados no período.'))]));
    moreBtn('more-dest', lastDest.length, rows.length, destAll, q);
    const tn = $('dest-tests');
    tn.hidden = !lastTests.length;
    tn.replaceChildren('Testes de voz, fora do ranking: ', ...lastTests.map((r) => el('span', { class: 'test-item' },
      el('span', { class: 'badge test-badge' }, 'TESTE'), ` ${r.destino.replace('TG ', '')} ${r.nome || ''} · ${nf(r.cambios)}`)));
  }
  $('q-dest').oninput = renderDest;
  $('more-dest').onclick = () => { destAll = !destAll; renderDest(); };

  // 3. top indicativos
  const callBtn = (c) => el('button', { class: 'callbtn', type: 'button', onclick: () => openFicha(c) }, c);
  function renderCalls() {
    const q = $('q-calls').value, hits = ranked(lastCalls, q, ['indicativo', 'nome']);
    const rows = callsAll || q.trim() ? hits : hits.slice(0, 15);
    const key = ordem === 'tempo' ? 'tempo_s' : 'cambios', max = Math.max(1, ...lastCalls.map((r) => r[key]));
    $('t-calls').replaceChildren(...(rows.length ? rows.map(({ r, pos }) => el('tr', {},
      el('td', { class: 'num rank' }, pos),
      el('td', {}, callBtn(r.indicativo)), el('td', { class: 'name', title: r.nome || '' }, r.nome || '—'),
      el('td', { class: 'num' }, ordem === 'cambios' ? inbar(r.cambios, max) : nf(r.cambios)),
      el('td', { class: 'num' }, ordem === 'tempo' ? el('div', { class: 'inbar' }, el('i', { style: `width:${Math.max(2, Math.round((r.tempo_s / max) * 80))}px` }), el('b', {}, dur(r.tempo_s))) : (r.tempo_s ? dur(r.tempo_s) : '—')),
      el('td', { class: 'muted' }, (r.redes || '').replaceAll(',', ', ')),
      el('td', { class: 'muted mono' }, dt(r.ultima)))) : [q.trim() ? noMatch(7, q) : el('tr', {}, el('td', { colspan: '7', class: 'muted' }, 'Sem dados no período.'))]));
    moreBtn('more-calls', lastCalls.length, rows.length, callsAll, q);
  }
  $('q-calls').oninput = renderCalls;
  $('more-calls').onclick = () => { callsAll = !callsAll; renderCalls(); };
  document.querySelectorAll('[data-ord]').forEach((b) => {
    b.onclick = async () => {
      ordem = b.dataset.ord;
      document.querySelectorAll('[data-ord]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      lastCalls = await get('indicativos', { ordem }); renderCalls();
    };
  });

  // 6. indicativos novos
  function renderNew(rows, desde) {
    $('new-sub').textContent = 'Vistos pela primeira vez no período' + (desde ? ` (comparando com o histórico desde ${new Date(desde * 1000).toLocaleDateString('pt-BR')})` : '');
    $('t-new').replaceChildren(...(rows.length ? rows.map((r) => el('tr', {},
      el('td', {}, callBtn(r.indicativo)), el('td', { class: 'name', title: r.nome || '' }, r.nome || '—'), el('td', { class: 'muted mono' }, dt(r.primeira)),
      el('td', { class: 'muted' }, (r.redes || '').replaceAll(',', ', ')), el('td', { class: 'num' }, nf(r.cambios))))
      : [el('tr', {}, el('td', { colspan: '5', class: 'muted' }, 'Nenhum indicativo novo no período.'))]));
  }

  // 4. ficha do indicativo
  function openFicha(c) {
    $('ficha-input').value = c;
    loadFicha(c, true);
  }
  $('ficha-form').onsubmit = (e) => { e.preventDefault(); const c = $('ficha-input').value.trim(); if (c) loadFicha(c, false); };
  async function loadFicha(c, scroll) {
    let f;
    try { f = await get('ficha', { indicativo: c }); } catch (e) { $('ficha').textContent = `Erro: ${e.message}`; return; }
    fichaCall = f.indicativo; $('ficha-csv').disabled = false;
    const box = $('ficha'); box.className = '';
    const r = f.resumo;
    if (!r.cambios) { box.className = 'muted small'; box.textContent = `${f.indicativo}: nenhum câmbio no período, modos e rede escolhidos.`; return; }
    const kp = (l, v) => el('div', {}, el('div', { class: 'l' }, l), el('div', { class: 'v' }, v));
    const hours = Array(24).fill(0); for (const x of f.por_hora) hours[x.hora] = x.cambios;
    const hmax = Math.max(1, ...hours);
    const hbox = el('div', { class: 'hours', role: 'img', 'aria-label': 'Câmbios por hora do dia' });
    hours.forEach((n, h) => {
      const b = el('div', { style: `height:${(n / hmax) * 100}%` });
      hover(b, (node) => showTip(node, `${pad(h)}h–${pad((h + 1) % 24)}h`, [['câmbios', nf(n)]]));
      hbox.append(b);
    });
    const dmax = Math.max(1, ...f.por_destino.map((x) => x.cambios));
    box.replaceChildren(...[
      r.ponte ? el('div', { class: 'small', style: 'color:var(--warn);margin-bottom:8px' }, 'Este indicativo é uma ponte/repetidora: os câmbios são de outras pessoas retransmitidas com o indicativo/ID dele.') : null,
      el('div', { class: 'mono', style: 'font-size:20px;font-weight:700' }, f.indicativo, r.nome ? el('span', { class: 'muted', style: 'font:400 14px Inter,system-ui,sans-serif;margin-left:10px' }, r.nome) : null),
      el('div', { class: 'fk' }, kp('Câmbios', nf(r.cambios)), kp('Tempo no ar', r.tempo_s ? dur(r.tempo_s) : '—'),
        kp('Destinos', nf(r.destinos)), kp('Primeira vez', dt(r.primeira)), kp('Última vez', dt(r.ultima))),
      el('div', { class: 'ficha-h' }, 'Horários em que aparece'), hbox,
      el('div', { class: 'hours-x' }, el('span', {}, '0h'), el('span', {}, '6h'), el('span', {}, '12h'), el('span', {}, '18h'), el('span', {}, '23h')),
      el('div', { class: 'ficha-h' }, 'Onde aparece'),
      el('div', { class: 'table-box short' }, el('table', { class: 'rep' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Destino'), el('th', {}, 'Rede'), el('th', {}, 'Modo'), el('th', { class: 'num' }, 'Câmbios'), el('th', { class: 'num' }, 'Tempo'), el('th', {}, 'Última vez'))),
        el('tbody', {}, ...f.por_destino.map((x) => el('tr', {},
          el('td', {}, el('strong', {}, x.destino), x.nome ? el('span', { class: 'muted' }, ` · ${x.nome}`) : null, ufTag(x.destino, x.rede)), el('td', {}, x.rede), el('td', {}, badge(x.modo)),
          el('td', { class: 'num' }, inbar(x.cambios, dmax)), el('td', { class: 'num' }, x.tempo_s ? dur(x.tempo_s) : '—'), el('td', { class: 'muted mono' }, dt(x.ultima))))))),
      el('div', { class: 'ficha-h' }, `Últimas aparições (${Math.min(200, r.cambios)})`),
      el('div', { class: 'table-box short' }, el('table', { class: 'rep' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Quando'), el('th', {}, 'Modo'), el('th', {}, 'Rede'), el('th', {}, 'Destino'), el('th', { class: 'num' }, 'Dur.'), el('th', {}, 'Via'))),
        el('tbody', {}, ...f.ultimas.map((x) => el('tr', {},
          el('td', { class: 'mono muted' }, dt(x.start)), el('td', {}, badge(x.modo)), el('td', {}, x.rede),
          el('td', {}, x.nome_destino ? `${x.destino} · ${x.nome_destino}` : x.destino), el('td', { class: 'num' }, x.dur == null ? '—' : `${x.dur}s`),
          el('td', { class: 'muted' }, x.via || ''))))))].filter(Boolean));
    if (scroll) $('ficha-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  renderPeriods(); renderChips(); load();
  // link vindo do balão do Monitor: relatorios.html?ficha=INDICATIVO
  const fichaParam = (new URLSearchParams(location.search).get('ficha') || '').trim().toUpperCase();
  if (/^[A-Z0-9/-]{3,12}$/.test(fichaParam)) openFicha(fichaParam);
})();
