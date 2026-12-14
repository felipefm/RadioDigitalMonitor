// Radio Digital Monitor — painel (sem dependências)
(() => {
  const $ = (id) => document.getElementById(id);
  const MODES = [
    { key: 'DMR', label: 'DMR', color: '#4C9AFF' },
    { key: 'D-STAR', label: 'D-STAR', color: '#2EC4B6' },
    { key: 'YSF', label: 'YSF', color: '#F5A524' },
    { key: 'M17', label: 'M17', color: '#7BD88F' },
    { key: 'P25', label: 'P25', color: '#B48CFF' },
    { key: 'NXDN', label: 'NXDN', color: '#FF7AB6' },
  ];
  const COLOR = Object.fromEntries(MODES.map((m) => [m.key, m.color]));
  const colorOf = (p) => COLOR[p] || '#9AA4B2';
  const isReady = (k) => !status || (status.modes_ready || ['DMR']).includes(k);
  // Selo do modo, com a cor de cada protocolo.
  const badge = (p) => {
    const c = colorOf(p);
    return el('span', { class: 'badge', style: `background:${c}22;color:${c};border-color:${c}55` }, p);
  };
  // selo cinza da rede (BrandMeister, TGIF ou refletor), ao lado do selo do modo
  const netBadge = (net) => net ? el('span', { class: 'badge net-badge', title: `Rede: ${net}` }, net === 'BrandMeister' ? 'BM' : net) : null;
  const durText = (q) => (q.dur == null ? '—' : `${q.dur}s`);

  // Cria elementos com texto sempre escapado (dados vêm da rede).
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on') && typeof v === 'function') e[k] = v;
      else e.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) e.append(k instanceof Node ? k : String(k));
    return e;
  }
  const pad = (n) => String(n).padStart(2, '0');
  const hms = (ts) => { const d = new Date(ts * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  // TGs brasileiros (tg-br.js): nome, estado, teste de voz e emergência
  const TGB = window.TG_BR || {};
  const tgInfo = (q) => { const m = q && q.net === 'BrandMeister' && /^TG (\d+)$/.exec(q.dest || ''); return (m && TGB[m[1]]) || null; };
  const destName = (q) => q.dest_name || (tgInfo(q) || {}).n || '';
  const destText = (q) => (destName(q) ? `${q.dest} · ${destName(q)}` : q.dest);
  const ufBadge = (q) => { const t = tgInfo(q); return t && t.uf ? el('span', { class: 'badge uf-badge', title: `TG estadual: ${t.n}` }, t.uf) : null; };
  const testBadge = (q) => ((tgInfo(q) || {}).teste ? el('span', { class: 'badge test-badge', title: 'Teste de voz: devolve a sua própria voz. Fica fora das rodadas e dos rankings de destinos.' }, 'TESTE') : null);

  let ws = null, retry = 1000;
  let status = null;
  let live = [];
  let heard = [];
  let limit = parseInt(localStorage.getItem('lhLimit') || '12', 10);
  if (![12, 50, 100, 150, 200].includes(limit)) limit = 12;
  $('limit').value = String(limit);

  // filtro de modos (vários; vazio = Todos), lembrado neste navegador
  let modeFilter = [];
  try { modeFilter = JSON.parse(localStorage.getItem('modeFilter') || '[]').filter((k) => MODES.some((m) => m.key === k)); } catch { modeFilter = []; }
  // pontes/repetidoras: escondidas por padrão; a escolha fica neste navegador
  let incBridges = localStorage.getItem('incPontes') === '1';
  const passes = (q) => (!modeFilter.length || modeFilter.includes(q.proto)) && (incBridges || !q.bridge);
  const sendHistory = () => send({ cmd: 'history', limit, modes: modeFilter, pontes: incBridges });

  // indicativos vigiados (lista vem do servidor; comparação pelo indicativo base)
  let watch = [];
  let rounds = [], favs = [], favLast = {}, roundsInit = false, calling = [];   // rodadas e destinos favoritos
  const baseCall = (c) => (String(c || '').toUpperCase().split(/[\/\-\s]+/).find(Boolean) || '');
  // ponte/repetidora: o ID retransmite outras pessoas, então não é "o vigiado falando"
  const watchedOf = (q) => { if (q.bridge) return null; const b = baseCall(q.call); return watch.includes(b) ? b : null; };
  const bridgeTag = (q) => (q.bridge ? el('span', { class: 'bridge-tag', title: 'Este DMR ID retransmite outras pessoas (ponte/repetidora): a rede DMR não informa quem está falando.' }, 'ponte/repetidora') : null);

  // ---------- conexão ----------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => { retry = 1000; sendHistory(); };
    ws.onmessage = (ev) => handle(JSON.parse(ev.data));
    ws.onclose = () => {
      $('pill').textContent = 'servidor offline'; $('pill').className = 'pill off';
      $('toggle').disabled = true;
      $('auto-stop').disabled = true;
      setTimeout(connect, retry); retry = Math.min(retry * 2, 15000);
    };
  }
  const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
  $('auto-stop').addEventListener('change', (e) => send({ cmd: 'auto', minutes: Number(e.target.value) }));

  function handle(m) {
    switch (m.type) {
      case 'status': status = m; renderStatus(); break;
      case 'live': live = m.items; live.forEach((q) => noteWatched(q)); renderLive(); checkEmergency(); break;
      case 'stats': renderStats(m); break;
      case 'history': heard = m.items; renderHeard(); break;
      case 'refresh': sendHistory(); break;
      case 'error': showWatchMsg(m.msg); break;
      case 'rounds': {
        const added = (m.favs || []).filter((k) => !favs.includes(k));
        rounds = m.items; favs = m.favs || []; favLast = m.fav_last || {}; calling = m.calling || [];
        // favoritar um destino que já está em rodada não toca: só a próxima rodada avisa
        for (const r of rounds) if (added.includes(r.key) && roundsInit) seenRounds.add(r.rid);
        noteRounds(); renderRounds(); renderFavs(); updateSoundUI();
        break;
      }
      case 'fav_error': showFavMsg(m.msg); break;
      case 'heard':
        noteWatched(m.item);
        if (!passes(m.item)) break;
        heard = heard.filter((q) => q.id !== m.item.id);
        heard.unshift(m.item);
        heard.length = Math.min(heard.length, limit);
        renderHeard(m.item.id);
        break;
    }
  }

  // ---------- status / parar ----------
  function renderStatus() {
    const s = status, running = s.mode === 'running';
    const pill = $('pill'), btn = $('toggle'), banner = $('banner');
    pill.textContent = running ? 'monitorando' : 'parado';
    pill.className = 'pill ' + (running ? 'on' : 'off');
    btn.disabled = false;
    btn.textContent = running ? 'Parar' : 'Iniciar';
    btn.className = running ? 'btn' : 'btn primary';
    if (s.mode === 'stopped_manual') {
      banner.hidden = false;
      banner.textContent = `Monitoramento parado desde ${hms(s.since)}. Nenhum dado está sendo recebido. Clique em Iniciar para voltar.`;
    } else if (s.mode === 'stopped_idle') {
      banner.hidden = false;
      banner.textContent = 'Desconectado por inatividade — reconectando…';
    } else if (s.bm_lag_s != null && s.bm_lag_s >= s.bm_lag_warn_s) {
      banner.hidden = false;
      const m = Math.round(s.bm_lag_s / 60);
      banner.textContent = `O BrandMeister está entregando os câmbios com ~${m} min de atraso. O problema é do lado deles: enquanto durar, câmbios do BrandMeister podem não aparecer aqui. Os refletores seguem normais.`;
    } else banner.hidden = true;
    $('k-rate').textContent = running ? `${s.rate_kbps.toFixed(1)} KB/s` : '0 KB/s';
    $('k-today').textContent = `hoje: ${s.today_mb.toFixed(1)} MB` + (s.auto_minutes > 0 ? ` · auto-parar: ${s.auto_minutes} min` : ' · ligado 24h');
    const sel = $('auto-stop'), cur = String(Math.round(s.auto_minutes));
    if (sel.options.length !== (s.auto_choices || []).length) {
      sel.replaceChildren(...(s.auto_choices || []).map(m =>
        el('option', { value: String(m) }, m === 0 ? 'Nunca (24h)' : `após ${m} min sem ninguém`)));
    }
    if (document.activeElement !== sel) sel.value = cur;
    sel.disabled = false;
    const nets = $('nets'); nets.replaceChildren();
    const stateColor = { conectado: '#3FB950', reconectando: '#F5A524', conectando: '#F5A524', erro: '#FF7A7A' };
    for (const n of s.nets) {
      nets.append(el('div', { class: 'list-row' },
        el('span', {}, el('span', { class: 'sdot', style: `background:${stateColor[n.state] || '#6B7480'}` }), `${n.name} (${n.proto})`),
        n.name === 'BrandMeister' && n.state === 'conectado' && s.bm_lag_s != null && s.bm_lag_s >= s.bm_lag_warn_s
          ? el('span', { class: 'mono', style: 'color:#F5A524', title: 'Mediana do atraso dos inícios de câmbio nos últimos 2 min' }, `atrasado ~${Math.round(s.bm_lag_s / 60)} min`)
          : el('span', { class: 'mono muted' }, n.state)));
    }
    for (const m of MODES.filter((x) => !isReady(x.key))) {
      nets.append(el('div', { class: 'list-row' },
        el('span', { class: 'muted' }, el('span', { class: 'sdot', style: 'background:#3A414C' }), m.label),
        el('span', { class: 'muted small' }, 'aguardando dashboard')));
    }
    const bk = s.backup || {};
    let bkTxt = 'desligado', bkColor = '#6B7480', bkTitle = 'Pasta de backup não montada no container';
    if (bk.ligado) {
      const u = bk.ultimo;
      if (bk.erro) { bkTxt = 'falhou'; bkColor = '#FF7A7A'; bkTitle = bk.erro; }
      else if (!u) { bkTxt = 'ainda não feito'; bkColor = '#F5A524'; bkTitle = 'O primeiro backup sai às 3h (ou logo, se já passou)'; }
      else {
        const d = new Date(u.quando * 1000), isToday = d.toDateString() === new Date().toDateString();
        bkTxt = `${isToday ? 'hoje' : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`} ${pad(d.getHours())}:${pad(d.getMinutes())} · ${(u.bytes / 1048576).toFixed(1)} MB`;
        bkColor = Date.now() / 1000 - u.quando < 36 * 3600 ? '#3FB950' : '#F5A524';
        bkTitle = u.arquivo;
      }
    }
    nets.append(el('div', { class: 'list-row', title: bkTitle },
      el('span', {}, el('span', { class: 'sdot', style: `background:${bkColor}` }), 'Backup do banco'),
      el('span', { class: 'mono muted' }, bkTxt)));
  }
  $('toggle').onclick = () => {
    if (!status) return;
    send({ cmd: status.mode === 'running' ? 'stop' : 'start' });
    $('toggle').disabled = true;
  };

  // ---------- transmitindo agora ----------
  function renderLive() {
    const box = $('live'); box.replaceChildren();
    const shown = live.filter(passes);
    $('live-empty').hidden = shown.length > 0;
    $('live-empty').textContent = live.length && !shown.length ? 'Ninguém transmitindo nos modos filtrados…' : 'Ninguém transmitindo neste momento…';
    $('k-live').textContent = String(shown.length);
    for (const q of shown) {
      const c = colorOf(q.proto), w = watchedOf(q);
      box.append(el('div', { class: 'tx' + (w ? ' watched' : ''), style: `border-color:${c}66;box-shadow:inset 3px 0 0 ${c}` },
        el('div', { class: 'row' }, el('span', { class: 'tx-badges' }, badge(q.proto), netBadge(q.net), w ? el('span', { class: 'star', style: 'margin-left:8px', title: 'Indicativo vigiado' }, '★ vigiado') : null),
          el('span', { class: 'mono elapsed', 'data-start': q.start }, '0s')),
        el('div', { class: 'mono call' }, callLink(q.call), bridgeTag(q)),
        el('div', { class: 'who' }, [q.name, q.alias && q.alias !== q.call ? q.alias : ''].filter(Boolean).join(' · ') || '—'),
        el('div', { class: 'meta' },
          el('span', {}, `${q.net} → `, el('strong', {}, destText(q)), ufBadge(q), testBadge(q)),
          el('span', {}, q.via || '')),
        listenBtn(q.net, q.dest, destText(q), true) ? el('div', { class: 'tx-listen' }, listenBtn(q.net, q.dest, destText(q), true)) : null));
    }
    tickElapsed();
  }
  function tickElapsed() {
    const now = Date.now() / 1000;
    document.querySelectorAll('.elapsed').forEach((e) => {
      e.textContent = Math.max(0, Math.floor(now - Number(e.dataset.start))) + 's';
    });
  }

  // ---------- last heard ----------
  function renderHeard(newId) {
    const tb = $('heard'); tb.replaceChildren();
    if (!heard.length) {
      tb.append(el('tr', {}, el('td', { colspan: '8', class: 'muted' }, 'Nenhuma chamada registrada ainda.')));
      return;
    }
    for (const q of heard) {
      const w = watchedOf(q);
      tb.append(el('tr', { class: [q.id === newId ? 'new' : '', w ? 'watched' : '', tgInfo(q) && tgInfo(q).teste ? 'test' : ''].join(' ').trim() },
        el('td', { class: 'mono muted' }, hms(q.stop || q.start)),
        el('td', {}, badge(q.proto)),
        el('td', {}, q.net),
        el('td', { class: 'mono call' }, callLink(q.call, w ? `★ ${q.call}` : q.call), bridgeTag(q)),
        el('td', {}, q.name || '—'),
        el('td', {}, destText(q), ufBadge(q), testBadge(q)),
        el('td', { class: 'mono muted' }, durText(q)),
        el('td', { class: 'muted' }, q.via || '')));
    }
  }
  $('limit').onchange = (e) => {
    limit = parseInt(e.target.value, 10);
    localStorage.setItem('lhLimit', String(limit));
    sendHistory();
  };

  // ---------- estatísticas ----------
  function renderStats(s) {
    $('k-qsos').textContent = String(s.qsos);
    $('k-uniq').textContent = String(s.uniques);
    const max = Math.max(1, ...Object.values(s.modes));
    const bars = $('modes'); bars.replaceChildren();
    for (const m of MODES.filter((x) => !modeFilter.length || modeFilter.includes(x.key))) {
      const n = s.modes[m.key] || 0;
      const ready = isReady(m.key);
      bars.append(el('div', { style: ready ? '' : 'opacity:.45' },
        el('div', { class: 'bar-head' }, el('span', {}, m.label), el('span', { class: 'mono muted' }, ready ? n : 'aguardando dashboard')),
        el('div', { class: 'bar' }, el('div', { style: `width:${Math.round((n / max) * 100)}%;background:${m.color}` }))));
    }
    const top = $('top'); top.replaceChildren();
    if (!s.top.length) top.append(el('div', { class: 'muted small' }, 'Sem dados na última hora.'));
    s.top.forEach((t, i) => top.append(el('div', { class: 'list-row' },
      el('span', {}, el('span', { class: 'mono muted', style: 'margin-right:8px' }, `#${i + 1}`), (t.net && t.net !== 'BrandMeister' && !t.dest.startsWith(t.net) ? `${t.net} · ` : '') + (t.dest_name ? `${t.dest} · ${t.dest_name}` : t.dest)),
      el('span', { class: 'mono' }, `${t.n} QSOs`))));
    const before = watch.join();
    watchData = s.watch;
    watch = s.watch.map((x) => x.call);
    renderWatch();
    updateSoundUI();
    if (watch.join() !== before) { renderLive(); renderHeard(); refreshPopWatch(); }
  }

  // ---------- filtro por modo ----------
  function renderChips() {
    const box = $('chips'); box.replaceChildren();
    const all = el('button', { class: 'chip all', type: 'button', 'aria-pressed': String(!modeFilter.length) }, 'Todos');
    all.onclick = () => setFilter([]);
    box.append(all);
    for (const m of MODES) {
      const on = modeFilter.includes(m.key);
      const b = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(on),
        style: on ? `border-color:${m.color};background:${m.color}26` : '' },
      el('span', { class: 'cdot', style: `background:${m.color}` }), m.label);
      b.onclick = () => setFilter(on ? modeFilter.filter((k) => k !== m.key) : [...modeFilter, m.key]);
      box.append(b);
    }
    box.append(bridgeChip());
  }
  function bridgeChip() {
    const b = el('button', { class: 'chip bridge-chip', type: 'button', 'aria-pressed': String(incBridges),
      title: 'Mostrar o tráfego de pontes/repetidoras (DMR IDs que retransmitem outras pessoas)' },
    el('span', { class: 'box' }, incBridges ? '✓' : ''), 'Incluir pontes');
    b.onclick = () => {
      incBridges = !incBridges;
      localStorage.setItem('incPontes', incBridges ? '1' : '0');
      renderChips(); renderLive(); renderRounds(); sendHistory();
    };
    return b;
  }
  function setFilter(f) {
    modeFilter = f.length === MODES.length ? [] : MODES.map((m) => m.key).filter((k) => f.includes(k));
    localStorage.setItem('modeFilter', JSON.stringify(modeFilter));
    renderChips(); renderLive(); renderRounds();
    sendHistory();   // servidor devolve Last Heard e estatísticas já filtrados
  }

  // ---------- indicativos vigiados ----------
  let watchData = [];
  const today = () => new Date().toLocaleDateString('sv');   // AAAA-MM-DD local
  const isMuted = (c) => localStorage.getItem('mute:' + c) === today();
  function renderWatch() {
    const w = $('watch'); w.replaceChildren();
    if (!watchData.length) w.append(el('div', { class: 'muted small', style: 'padding:6px 0' }, 'Nenhum indicativo vigiado. Adicione acima.'));
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    for (const x of watchData) {
      let txt;
      if (x.on_air) txt = `no ar agora → ${x.on_air}`;
      else if (x.last && x.last * 1000 >= midnight.getTime()) {
        const min = Math.floor((Date.now() / 1000 - x.last) / 60);
        txt = min < 1 ? 'visto agora há pouco' : min < 60 ? `visto há ${min} min` : `visto há ${Math.floor(min / 60)} h ${pad(min % 60)} min`;
      } else txt = 'não visto hoje';
      const muted = isMuted(x.call);
      const mute = el('button', { class: 'icon-btn' + (muted ? ' muted-on' : ''), type: 'button',
        title: muted ? 'Som silenciado até meia-noite (clique para reativar)' : 'Silenciar o som deste indicativo até meia-noite',
        'aria-label': muted ? `Reativar som de ${x.call}` : `Silenciar ${x.call} até meia-noite` }, muted ? '🔕' : '🔔');
      mute.onclick = () => {
        if (isMuted(x.call)) localStorage.removeItem('mute:' + x.call); else localStorage.setItem('mute:' + x.call, today());
        renderWatch();
      };
      const del = el('button', { class: 'icon-btn', type: 'button', title: 'Parar de vigiar', 'aria-label': `Parar de vigiar ${x.call}` }, '✕');
      del.onclick = () => { if (confirm(`Parar de vigiar ${x.call}?`)) send({ cmd: 'watch_remove', call: x.call }); };
      w.append(el('div', { class: 'watch-row' + (x.on_air ? ' onair' : ''), title: x.on_air ? `${x.on_air_net} · ${x.on_air}` : (x.last_dest || '') },
        el('span', { class: 'wdot' }), el('span', { class: 'mono wcall' }, callLink(x.call)), el('span', { class: 'wst' }, txt), mute, del));
    }
  }
  function showWatchMsg(t) {
    const m = $('watch-msg'); m.textContent = t; m.hidden = !t;
    clearTimeout(showWatchMsg.t); if (t) showWatchMsg.t = setTimeout(() => { m.hidden = true; }, 5000);
  }
  $('watch-form').onsubmit = (e) => {
    e.preventDefault();
    const c = baseCall($('watch-input').value);
    if (!/^[A-Z0-9]{3,8}$/.test(c) || !/\d/.test(c)) { showWatchMsg('Digite um indicativo válido, ex.: PU1JQD'); return; }
    if (watch.includes(c)) { showWatchMsg(`${c} já está na lista.`); return; }
    showWatchMsg('');
    send({ cmd: 'watch_add', call: c });
    $('watch-input').value = '';
  };

  // ---------- alerta sonoro ----------
  // Toca quando um vigiado aparece depois de 30 min sem ser ouvido (em qualquer modo, ignora o filtro).
  const QUIET_MS = 30 * 60 * 1000;
  const alerted = new Set();
  let lastAt = {};
  try { lastAt = JSON.parse(localStorage.getItem('watchLastAt') || '{}'); } catch { lastAt = {}; }
  function noteWatched(q) {
    const w = watchedOf(q);
    if (!w || alerted.has(q.id)) return;
    alerted.add(q.id);
    const now = Date.now(), prev = lastAt[w] || 0;
    lastAt[w] = now;
    localStorage.setItem('watchLastAt', JSON.stringify(lastAt));
    if (now - prev >= QUIET_MS && !isMuted(w)) {
      // som bloqueado pelo navegador (ninguém clicou na página ainda): guarda e toca ao liberar
      if (soundReady()) playAlert(); else { pending = true; updateSoundUI(); }
    }
  }
  let actx = null, pending = false;
  function audio() {
    if (!actx) {
      const A = window.AudioContext || window.webkitAudioContext;
      if (A) { actx = new A(); actx.onstatechange = updateSoundUI; }
    }
    return actx;
  }
  const soundReady = () => !!actx && actx.state === 'running';
  function updateSoundUI() {
    const ready = soundReady();
    $('sound-banner').hidden = ready || (!watch.length && !favs.length);
    const st = $('sound-state');
    st.textContent = ready ? '· som ativo' : '· som bloqueado — clique na página';
    st.style.color = ready ? '' : 'var(--watch)';
  }
  function unlock() {
    const a = audio(); if (!a) return;
    const go = () => { updateSoundUI(); if (pending && soundReady()) { const k = pending; pending = false; playAlert(k === 'tg' || k === 'emerg' ? k : 'call'); } };
    if (a.state !== 'running') a.resume().then(go, go); else go();
  }
  window.addEventListener('pointerdown', unlock); window.addEventListener('keydown', unlock);
  $('sound-banner').onclick = unlock;
  audio();   // alguns navegadores já liberam o som para sites visitados com frequência
  // "kssh" de squelch + a letra K em CW (−·− = "câmbio, pode falar") + dois toques subindo.
  function playAlert(kind = 'call') {
    const a = audio(); if (!a) return;
    const t0 = a.currentTime + 0.05, out = a.createGain();
    out.gain.value = 0.35; out.connect(a.destination);
    if (kind === 'emerg') {
      // emergência: dois tons alternados (agudo/grave), 4 vezes — bem diferente dos outros alertas
      for (let i = 0; i < 8; i++) {
        const at = t0 + i * 0.22, o = a.createOscillator(), g = a.createGain();
        o.type = 'triangle'; o.frequency.value = i % 2 ? 660 : 990;
        g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.9, at + 0.01);
        g.gain.setValueAtTime(0.9, at + 0.19); g.gain.linearRampToValueAtTime(0, at + 0.21);
        o.connect(g).connect(out); o.start(at); o.stop(at + 0.22);
      }
      return;
    }
    if (kind === 'tg') {
      // rodada num destino favorito: três notas de "marimba" subindo, duas vezes (diferente do alerta de indicativo)
      for (let rep = 0; rep < 2; rep++) {
        [784, 988, 1319].forEach((f, i) => {
          const at = t0 + rep * 0.55 + i * 0.13, o = a.createOscillator(), o2 = a.createOscillator(), g = a.createGain();
          o.frequency.value = f; o2.frequency.value = f * 4; o2.type = 'sine';
          g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.7, at + 0.005); g.gain.exponentialRampToValueAtTime(0.001, at + 0.35);
          const g2 = a.createGain(); g2.gain.value = 0.15; o2.connect(g2).connect(g);
          o.connect(g); g.connect(out); o.start(at); o2.start(at); o.stop(at + 0.4); o2.stop(at + 0.4);
        });
      }
      return;
    }
    // squelch
    const len = Math.floor(a.sampleRate * 0.12), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const n = a.createBufferSource(), bp = a.createBiquadFilter(), ng = a.createGain();
    n.buffer = buf; bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 0.8; ng.gain.value = 0.5;
    n.connect(bp).connect(ng).connect(out); n.start(t0);
    // K em CW, 750 Hz, ponto de 70 ms
    const dit = 0.07; let t = t0 + 0.2;
    const tone = (f, at, dur, type = 'sine', vol = 0.8) => {
      const o = a.createOscillator(), g = a.createGain();
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at + 0.006);
      g.gain.setValueAtTime(vol, at + dur - 0.01); g.gain.linearRampToValueAtTime(0, at + dur);
      o.connect(g).connect(out); o.start(at); o.stop(at + dur + 0.02);
    };
    for (const u of [3, 1, 3]) { tone(750, t, u * dit); t += (u + 1) * dit; }
    // dois toques de "sino" subindo
    t += 0.12;
    for (const [f, k] of [[1319, 0], [1760, 1]]) {
      const at = t + k * 0.14, o = a.createOscillator(), o2 = a.createOscillator(), g = a.createGain();
      o.frequency.value = f; o2.frequency.value = f * 2.01; o2.type = 'triangle';
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.6, at + 0.01); g.gain.exponentialRampToValueAtTime(0.001, at + 0.6);
      o.connect(g); o2.connect(g); g.connect(out); o.start(at); o2.start(at); o.stop(at + 0.65); o2.stop(at + 0.65);
    }
  }
  $('test-sound').onclick = () => { unlock(); playAlert(); };

  // ---------- emergência (TG 724193) ----------
  // Faixa no topo + som. Vale sempre, mesmo com o filtro de modo ou o som de destinos silenciado.
  const emergSeen = new Set();
  let emerg = null;   // {q, at, closed}
  function checkEmergency() {
    for (const q of live) {
      if (!(tgInfo(q) || {}).emergencia || emergSeen.has(q.id)) continue;
      emergSeen.add(q.id);
      emerg = { q, at: Date.now() / 1000, closed: false };
      if (soundReady()) playAlert('emerg'); else { pending = 'emerg'; updateSoundUI(); }
    }
    renderEmerg();
  }
  function renderEmerg() {
    const box = $('emerg');
    const show = emerg && !emerg.closed && Date.now() / 1000 - emerg.at < 30 * 60;
    box.hidden = !show;
    if (!show) return;
    const q = emerg.q, onair = live.some((x) => x.id === q.id);
    box.replaceChildren(el('span', { class: 'emerg-ico', 'aria-hidden': 'true' }, '⚠'),
      el('div', { class: 'emerg-txt' }, el('strong', {}, destName(q) || 'Emergência'), ' · ', callLink(q.call),
        onair ? ` transmitindo no ${q.dest} agora` : ` transmitiu no ${q.dest} ${ago(emerg.at)}`,
        el('div', { class: 'muted small' }, [q.name, q.net].filter(Boolean).join(' · '))),
      listenBtn(q.net, q.dest, destText(q), true),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar o aviso de emergência', onclick: () => { emerg.closed = true; renderEmerg(); } }, '✕'));
  }
  setInterval(renderEmerg, 30000);
  $('test-sound-tg').onclick = () => { unlock(); playAlert('tg'); };

  // ---------- rodadas e destinos favoritos ----------
  const seenRounds = new Set();
  const favLabel = (k) => { const [net, dest] = k.split('|'); return net === 'BrandMeister' ? destText({ net, dest }) : dest.startsWith(net) ? dest : `${net} · ${dest}`; };
  const isFavMuted = (k) => localStorage.getItem('mutefav:' + k) === today();
  const ago = (ts) => {
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return 'agora';
    if (s < 3600) return `há ${Math.floor(s / 60)} min`;
    if (s < 86400) return `há ${Math.floor(s / 3600)} h ${pad(Math.floor(s / 60) % 60)} min`;
    return `há ${Math.floor(s / 86400)} d`;
  };
  // 🎧 ouvir (BrandMeister, via listen.js)
  const O = window.Ouvir;
  const listenBtn = (net, dest, label, small) => {
    const tg = O && net === 'BrandMeister' ? O.tgOf(dest) : 0;
    return tg ? O.button(tg, label || dest, { small }) : null;
  };
  const roundPeople = (r) => r.calls.filter((c) => incBridges || !c.bridge);
  const roundActive = (r) => roundPeople(r).filter((c) => c.recent);
  const roundShown = (r) => (!modeFilter.length || r.protos.some((p) => modeFilter.includes(p))) && roundActive(r).length >= 2;
  function callingBtn(r) {
    const on = calling.includes(r.key);
    return el('button', { class: 'calling-btn', type: 'button',
      title: on ? 'Voltar a tratar como destino comum' : 'TG de chamada: muita gente chama e sai. Fica compacto no fim da lista.',
      onclick: () => send({ cmd: on ? 'calling_remove' : 'calling_add', key: r.key }) }, on ? 'desmarcar chamada' : 'marcar como chamada');
  }
  function favBtn(key) {
    const on = favs.includes(key);
    return el('button', { class: 'icon-btn fav-btn' + (on ? ' on' : ''), type: 'button',
      title: on ? 'Tirar dos favoritos' : 'Adicionar aos favoritos (alerta quando começar uma rodada)',
      'aria-label': on ? `Tirar ${favLabel(key)} dos favoritos` : `Favoritar ${favLabel(key)}`,
      onclick: () => {
        if (!on) send({ cmd: 'fav_add', key });
        else if (confirm(`Tirar ${favLabel(key)} dos favoritos?`)) send({ cmd: 'fav_remove', key });
      } }, on ? '★' : '☆');
  }
  function renderRounds() {
    const box = $('rounds'); box.replaceChildren();
    // TGs de chamada (ex.: 724) vão compactos para o fim da lista
    const shown = rounds.filter(roundShown).sort((a, b) => (a.calling - b.calling) || (b.last - a.last));
    $('rounds-empty').hidden = shown.length > 0;
    for (const r of shown) {
      const people = roundPeople(r), active = people.filter((c) => c.recent), gone = people.filter((c) => !c.recent);
      const talking = active.filter((c) => c.live);
      const dest = r.net === 'BrandMeister' || r.dest.startsWith(r.net) ? r.dest : `${r.net} · ${r.dest}`;
      const meta = r.calling
        ? `${active.length} ativos nos últimos 10 min`
        : `${active.length} pessoas · ${r.n} câmbio${r.n === 1 ? '' : 's'} · começou ${ago(r.first)}`;
      const goneChip = gone.length
        ? el('span', { class: 'round-gone muted', title: gone.map((c) => c.call).join(', ') }, `+${gone.length} passaram por aqui`) : null;
      box.append(el('div', { class: 'round' + (favs.includes(r.key) ? ' fav' : '') + (r.calling ? ' calling' : '') },
        el('div', { class: 'round-h' },
          el('span', { class: 'round-dest' }, ...r.protos.map((p) => badge(p)), el('strong', { class: 'round-name' }, dest), destName(r) ? el('span', { class: 'muted round-sub' }, destName(r)) : null, ufBadge(r),
            r.calling ? el('span', { class: 'calling-tag', title: 'TG de chamada: muita gente chama e sai para outro TG' }, 'chamada') : null),
          favBtn(r.key)),
        el('div', { class: 'round-meta muted small' }, meta,
          talking.length ? el('span', { class: 'round-live' }, ' · ', el('span', { class: 'live-dot' }), `falando: ${talking.map((c) => c.call).join(', ')}`) : ` · último câmbio ${ago(r.last)}`),
        el('div', { class: 'round-calls' }, ...active.map((c) => el('span', { class: 'round-call' + (c.live ? ' live' : '') + (watch.includes(baseCall(c.call)) ? ' watched' : ''), title: c.name || '' },
          callLink(c.call), c.bridge ? el('span', { class: 'bridge-tag' }, 'ponte') : null)), goneChip),
        el('div', { class: 'round-foot' }, listenBtn(r.net, r.dest, destText(r), true), callingBtn(r))));
    }
  }
  function renderFavs() {
    const box = $('favs'); box.replaceChildren();
    if (!favs.length) box.append(el('div', { class: 'muted small', style: 'padding:6px 0' }, 'Nenhum destino favorito. Adicione acima ou pela ☆ de uma rodada.'));
    for (const k of favs) {
      const r = rounds.find((x) => x.key === k);
      const txt = r ? `rodada agora · ${r.calls.filter((c) => c.recent).length} pessoas` : favLast[k] ? `última atividade ${ago(favLast[k])}` : 'sem atividade registrada';
      const muted = isFavMuted(k);
      const mute = el('button', { class: 'icon-btn' + (muted ? ' muted-on' : ''), type: 'button',
        title: muted ? 'Som silenciado até meia-noite (clique para reativar)' : 'Silenciar o som deste destino até meia-noite',
        'aria-label': muted ? `Reativar som de ${favLabel(k)}` : `Silenciar ${favLabel(k)} até meia-noite`,
        onclick: () => { if (isFavMuted(k)) localStorage.removeItem('mutefav:' + k); else localStorage.setItem('mutefav:' + k, today()); renderFavs(); } }, muted ? '🔕' : '🔔');
      const del = el('button', { class: 'icon-btn', type: 'button', title: 'Tirar dos favoritos', 'aria-label': `Tirar ${favLabel(k)} dos favoritos`,
        onclick: () => { if (confirm(`Tirar ${favLabel(k)} dos favoritos?`)) send({ cmd: 'fav_remove', key: k }); } }, '✕');
      box.append(el('div', { class: 'watch-row fav-row' + (r ? ' onair' : '') },
        el('span', { class: 'wdot' }), el('span', { class: 'mono wcall fav-name', title: favLabel(k) }, favLabel(k)), el('span', { class: 'wst', title: txt }, txt),
        listenBtn(...k.split('|'), favLabel(k), true), mute, del));
    }
    // ouvir todos os TGs favoritos do BrandMeister de uma vez
    const favTgs = O ? favs.map((k) => { const [n, d] = k.split('|'); return n === 'BrandMeister' ? { tg: O.tgOf(d), label: favLabel(k) } : null; }).filter((x) => x && x.tg) : [];
    const all = $('listen-favs');
    all.hidden = favTgs.length < 2;
    if (favTgs.length >= 2) {
      const on = favTgs.slice(0, O.MAX_TGS).every((x) => O.has(x.tg));
      all.textContent = on ? '🎧 Ouvindo os favoritos' : `🎧 Ouvir os favoritos${favTgs.length > O.MAX_TGS ? ` (os ${O.MAX_TGS} primeiros)` : ''}`;
      all.classList.toggle('on', on);
      all.onclick = () => { if (on) favTgs.forEach((x) => O.remove(x.tg)); else O.setMany(favTgs); };
    }
  }
  function noteRounds() {
    for (const r of rounds) {
      if (!favs.includes(r.key) || r.calls.length < 2 || seenRounds.has(r.rid)) continue;
      seenRounds.add(r.rid);
      if (roundsInit && !isFavMuted(r.key)) {
        if (soundReady()) playAlert('tg'); else { pending = 'tg'; updateSoundUI(); }
      }
    }
    roundsInit = true;
  }
  function parseFav(t) {
    t = t.trim().toUpperCase().replace(/\s+/g, ' ');
    let m = t.match(/^(?:TG ?)?(\d{2,9})$/);
    if (m) return `BrandMeister|TG ${m[1]}`;
    m = t.match(/^TGIF (?:TG ?)?(\d{2,9})$/);   // TGIF: os números de TG não são os mesmos do BrandMeister
    if (m) return `TGIF|TG ${m[1]}`;
    m = t.match(/^((?:XLX|REF|XRF|DCS|URF)[A-Z0-9]{3}) ?([A-Z])$/);
    if (m) return `${m[1]}|${m[1]} ${m[2]}`;
    return null;
  }
  const showFavMsg = (t) => { const m = $('fav-msg'); m.textContent = t; m.hidden = !t; };
  $('fav-form').onsubmit = (e) => {
    e.preventDefault();
    const k = parseFav($('fav-input').value);
    if (!k) { showFavMsg('Digite um TG do BrandMeister (ex.: 724), um TG da TGIF (ex.: TGIF 72464) ou um módulo de refletor (ex.: XLX026 C).'); return; }
    if (favs.includes(k)) { showFavMsg(`${favLabel(k)} já está nos favoritos.`); return; }
    showFavMsg(''); send({ cmd: 'fav_add', key: k }); $('fav-input').value = '';
  };

  // ---------- balão do indicativo (clique no indicativo) ----------
  const callLink = (call, text) => el('button', { class: 'call-link', type: 'button', 'data-call': call, title: `Resumo de ${call}` }, text ?? call);
  let pop = null, popCall = '', popAnchor = null, popSeq = 0;
  const POP_DAYS = 30;
  const isCallsign = (c) => /[A-Z]/.test(c) && /\d/.test(c);
  const fmtDur = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${pad(s % 60)} s` : `${Math.floor(s / 3600)} h ${pad(Math.floor(s / 60) % 60)} min`);
  const fmtDay = (ts) => { const d = new Date(ts * 1000); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function closePop() {
    if (!pop) return;
    pop.remove(); pop = null; popCall = '';
    if (popAnchor && document.contains(popAnchor)) popAnchor.focus();
    popAnchor = null;
  }
  function placePop() {
    if (!pop) return;
    if (window.innerWidth < 640) { pop.classList.add('sheet'); pop.style.left = pop.style.top = ''; return; }
    pop.classList.remove('sheet');
    const r = pop._rect, w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;   // sem espaço embaixo: abre para cima
    pop.style.left = `${left + window.scrollX}px`; pop.style.top = `${Math.max(8, top) + window.scrollY}px`;
  }
  function watchBtn(call, isBridge) {
    if (!isCallsign(call)) return null;
    if (isBridge) return el('button', { class: 'btn sm', type: 'button', disabled: '', title: 'Pontes/repetidoras não disparam alerta' }, '☆ Vigiar');
    const on = watch.includes(call);
    const b = el('button', { class: 'btn sm' + (on ? ' on' : ''), type: 'button', 'data-pop-watch': '' }, on ? '★ Vigiado' : '☆ Vigiar');
    b.title = on ? 'Clique para parar de vigiar' : 'Adicionar aos indicativos vigiados';
    b.onclick = () => {
      if (watch.includes(call)) { if (confirm(`Parar de vigiar ${call}?`)) send({ cmd: 'watch_remove', call }); }
      else send({ cmd: 'watch_add', call });
    };
    return b;
  }
  function refreshPopWatch() {
    const b = pop && pop.querySelector('[data-pop-watch]');
    if (b) b.replaceWith(watchBtn(popCall, false));
  }
  async function openPop(anchor, rawCall) {
    const call = baseCall(rawCall);
    if (!call) return;
    if (pop && popCall === call) { closePop(); return; }
    closePop();
    popCall = call; popAnchor = anchor;
    const my = ++popSeq;
    pop = el('div', { class: 'pop', role: 'dialog', 'aria-label': `Resumo de ${call}` });
    pop._rect = anchor.getBoundingClientRect();
    pop.append(el('div', { class: 'pop-h' }, el('span', { class: 'mono pop-call' }, call),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar', onclick: closePop }, '✕')),
      el('div', { class: 'muted small' }, 'Carregando…'));
    document.body.append(pop); placePop();
    const ate = Math.floor(Date.now() / 1000), de = ate - POP_DAYS * 86400;
    let f;
    try {
      const r = await fetch(`api/relatorio/ficha?${new URLSearchParams({ de, ate, modos: '', pontes: '1', indicativo: call })}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      f = await r.json();
    } catch (e) { if (my === popSeq && pop) pop.lastChild.textContent = `Erro ao carregar: ${e.message}`; return; }
    if (my !== popSeq || !pop) return;
    const s = f.resumo || {};
    const kids = [el('div', { class: 'pop-h' },
      el('div', {}, el('span', { class: 'mono pop-call' }, call), s.nome ? el('span', { class: 'muted pop-name' }, s.nome) : null,
        s.ponte ? el('div', {}, el('span', { class: 'bridge-tag', style: 'margin-left:0' }, 'ponte/repetidora')) : null),
      el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Fechar', onclick: closePop }, '✕'))];
    if (!s.cambios) {
      kids.push(el('div', { class: 'muted small pop-empty' }, `Nenhum câmbio registrado nos últimos ${POP_DAYS} dias.`));
    } else {
      const k = (l, v) => el('div', {}, el('div', { class: 'l' }, l), el('div', { class: 'v' }, v));
      kids.push(el('div', { class: 'pop-period muted small' }, `Últimos ${POP_DAYS} dias`),
        el('div', { class: 'pop-k' }, k('Câmbios', String(s.cambios)), k('Tempo no ar', s.tempo_s ? fmtDur(s.tempo_s) : '—'),
          k('Primeira vez', fmtDay(s.primeira)), k('Última vez', fmtDay(s.ultima))));
      const top = (f.por_destino || []).slice(0, 3);
      if (top.length) {
        kids.push(el('div', { class: 'pop-sub' }, 'Onde aparece'),
          el('div', { class: 'pop-dest' }, ...top.map((x) => el('div', {},
            badge(x.modo), el('span', { class: 'pop-dn', title: `${x.rede}` }, el('strong', {}, x.destino), x.nome ? el('span', { class: 'muted' }, ` · ${x.nome}`) : null),
            el('span', { class: 'mono muted' }, String(x.cambios))))));
      }
      const hours = Array(24).fill(0); for (const x of f.por_hora || []) hours[x.hora] = x.cambios;
      const hmax = Math.max(1, ...hours);
      kids.push(el('div', { class: 'pop-sub' }, 'Horários em que aparece'),
        el('div', { class: 'pop-hours', role: 'img', 'aria-label': 'Câmbios por hora do dia' },
          ...hours.map((n, h) => el('div', { style: `height:${n ? Math.max(8, (n / hmax) * 100) : 0}%`, title: `${pad(h)}h: ${n} câmbio${n === 1 ? '' : 's'}` }))),
        el('div', { class: 'pop-hx muted' }, el('span', {}, '0h'), el('span', {}, '12h'), el('span', {}, '23h')));
    }
    kids.push(el('div', { class: 'pop-act' },
      watchBtn(call, !!s.ponte),
      el('a', { class: 'btn sm', href: `relatorios.html?ficha=${encodeURIComponent(call)}`,
        onclick: (e) => { if (!window.Abas || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; e.preventDefault(); closePop(); window.Abas.ficha(call); } }, 'Ver ficha completa'),
      isCallsign(call) ? el('a', { class: 'btn sm', href: `https://www.qrz.com/db/${encodeURIComponent(call)}`, target: '_blank', rel: 'noopener noreferrer', title: 'Abre o QRZ.com numa nova aba' }, 'QRZ ↗') : null));
    pop.replaceChildren(...kids);
    placePop();
    (pop.querySelector('.pop-act .btn') || pop).focus?.();
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-call]');
    if (a) { e.preventDefault(); openPop(a, a.dataset.call); return; }
    if (pop && !pop.contains(e.target)) closePop();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
  window.addEventListener('resize', () => { if (pop && !pop.classList.contains('sheet')) closePop(); else placePop(); });

  setInterval(() => {
    const d = new Date();
    $('clock').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    tickElapsed();
  }, 1000);
  // player: quem está falando (ID DMR → indicativo) e redesenho dos botões 🎧
  if (O) {
    O.setResolver((id) => {
      const q = live.find((x) => x.src_id === id) || heard.find((x) => x.src_id === id);
      return q && q.call && q.call !== String(id) ? { call: q.call, name: q.name || '' } : null;
    });
    O.onChange(() => { renderLive(); renderRounds(); renderFavs(); });
  }
  renderChips();
  renderHeard();
  connect();
})();
