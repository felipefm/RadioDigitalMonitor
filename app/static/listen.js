// Radio Digital Monitor — ouvir TGs do BrandMeister dentro do painel.
// O áudio vem do mesmo serviço do BrandMeister Hoseline (hose.brandmeister.network):
// o servidor deles já decodifica o AMBE e manda μ-law de 8 kHz por WebSocket.
// O navegador conecta direto lá; o servidor do painel não participa.
(() => {
  const URL_SPOTTER = 'wss://hose.brandmeister.network/spotter/?token=test:test';   // chave pública do próprio Hoseline
  const MAX_TGS = 5;                 // limite do Hoseline
  const T_JOIN = 1, T_LEAVE = 2, T_START = 11, T_END = 13, T_AUDIO = 20, T_ALIAS = 21, T_METER = 22;
  const BUFFER_S = 0.25;             // folga contra variação da rede

  // ---------- MessagePack (só o que o protocolo usa) ----------
  function unpack(b) {
    let p = 0; const v = new DataView(b.buffer, b.byteOffset, b.byteLength), td = new TextDecoder();
    const str = (n) => { const s = td.decode(b.subarray(p, p + n)); p += n; return s; };
    const bin = (n) => { const s = b.subarray(p, p + n); p += n; return s; };
    const arr = (n) => { const a = []; for (let i = 0; i < n; i++) a.push(r()); return a; };
    const map = (n) => { const o = {}; for (let i = 0; i < n; i++) { const k = r(); o[k] = r(); } return o; };
    const u16 = () => { const x = v.getUint16(p); p += 2; return x; }, u32 = () => { const x = v.getUint32(p); p += 4; return x; };
    function r() {
      const t = b[p++];
      if (t < 0x80) return t;
      if (t >= 0xe0) return t - 256;
      if ((t & 0xf0) === 0x90) return arr(t & 15);
      if ((t & 0xf0) === 0x80) return map(t & 15);
      if ((t & 0xe0) === 0xa0) return str(t & 31);
      switch (t) {
        case 0xc0: return null; case 0xc2: return false; case 0xc3: return true;
        case 0xc4: return bin(b[p++]); case 0xc5: return bin(u16()); case 0xc6: return bin(u32());
        case 0xca: { const x = v.getFloat32(p); p += 4; return x; }
        case 0xcb: { const x = v.getFloat64(p); p += 8; return x; }
        case 0xcc: return b[p++]; case 0xcd: return u16(); case 0xce: return u32();
        case 0xcf: { const x = Number(v.getBigUint64(p)); p += 8; return x; }
        case 0xd0: return v.getInt8(p++);
        case 0xd1: { const x = v.getInt16(p); p += 2; return x; }
        case 0xd2: { const x = v.getInt32(p); p += 4; return x; }
        case 0xd3: { const x = Number(v.getBigInt64(p)); p += 8; return x; }
        case 0xd9: return str(b[p++]); case 0xda: return str(u16()); case 0xdb: return str(u32());
        case 0xdc: return arr(u16()); case 0xdd: return arr(u32());
        case 0xde: return map(u16()); case 0xdf: return map(u32());
        default: throw new Error('msgpack 0x' + t.toString(16));
      }
    }
    return r();
  }
  // [tipo, [tg, tg…]] com inteiros de 32 bits
  const packGroups = (type, tgs) => {
    const o = [0x92, type, 0x90 | tgs.length];
    for (const tg of tgs) o.push(0xce, (tg >>> 24) & 255, (tg >>> 16) & 255, (tg >>> 8) & 255, tg & 255);
    return new Uint8Array(o);
  };

  // μ-law (G.711) → amostra linear
  const MU = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const e = ~i & 255, exp = (e >> 4) & 7;
    const s = [0, 132, 396, 924, 1980, 4092, 8316, 16764][exp] + ((e & 15) << (exp + 3));
    MU[i] = (e & 128 ? -s : s) / 32768;
  }

  // ---------- estado ----------
  let tgs = [];                      // [{tg, label}]
  let sock = null, state = 'off';    // off | connecting | on | retry
  let retryTimer = null, retryMs = 2000;
  let ctx = null, gainNode = null, comp = null, makeup = null, nextT = 0;
  // Reforço: compressor + ganho extra. Sobe quem fala baixo sem estourar quem fala alto.
  // Ganho medido para voz baixa (abaixo do limiar): ganho automático do compressor + ganho extra.
  // Leve: 6,1 + 3,9 ≈ +10 dB · Médio: 11,3 + 6,7 ≈ +18 dB · Forte: 16,7 + 10,9 ≈ +27,6 dB
  const BOOSTS = [
    { label: 'Desligado' },
    { label: 'Leve (+10 dB)', t: -20, k: 10, r: 3, g: 1.57 },
    { label: 'Médio (+18 dB)', t: -28, k: 12, r: 6, g: 2.16 },
    { label: 'Forte (+27 dB)', t: -36, k: 12, r: 10, g: 3.5 },
  ];
  let boost = parseInt(localStorage.getItem('ouvirReforco') || '0', 10);
  if (localStorage.getItem('ouvirReforco') === '1' && !localStorage.getItem('ouvirReforcoNivel')) boost = 3;  // versão antiga: liga/desliga = Forte
  boost = BOOSTS[boost] ? boost : 0;
  localStorage.setItem('ouvirReforcoNivel', '1');
  let talk = null;                   // {id, tg, alias, since}
  let level = -110, frames = 0;
  let volume = Math.min(3, Math.max(0, parseFloat(localStorage.getItem('ouvirVolume') || '1.5') || 1.5));
  let resolver = () => null;         // id DMR → {call, name}, vem do painel
  const listeners = new Set();
  const changed = () => { render(); for (const f of listeners) f(); };

  function audioCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
      gainNode = ctx.createGain(); gainNode.gain.value = volume;
      comp = ctx.createDynamicsCompressor();
      comp.attack.value = 0.005; comp.release.value = 0.25;
      makeup = ctx.createGain();
      comp.connect(makeup); makeup.connect(ctx.destination);
      route();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function route() {
    if (!ctx) return;
    gainNode.disconnect();
    const b = BOOSTS[boost];
    if (b.g) {
      comp.threshold.value = b.t; comp.knee.value = b.k; comp.ratio.value = b.r; makeup.gain.value = b.g;
      gainNode.connect(comp);
    } else gainNode.connect(ctx.destination);
  }
  function play(bytes) {
    if (!ctx) return;
    const n = bytes.length, buf = ctx.createBuffer(1, n, 8000), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = MU[bytes[i]];
    frames++;
    const now = ctx.currentTime;
    if (nextT < now + 0.02) nextT = now + BUFFER_S;   // começo de câmbio ou atraso: refaz a folga
    if (nextT > now + 2) nextT = now + BUFFER_S;      // acumulou demais: descarta o atraso
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(gainNode); src.start(nextT);
    nextT += n / 8000;
  }

  // ---------- conexão ----------
  function connect() {
    if (sock || !tgs.length) return;
    clearTimeout(retryTimer); retryTimer = null;
    state = 'connecting'; changed();
    let s;
    try { s = new WebSocket(URL_SPOTTER, 'spotter'); } catch { scheduleRetry(); return; }
    sock = s; s.binaryType = 'arraybuffer';
    s.onopen = () => {
      if (sock !== s) return;
      state = 'on'; retryMs = 2000;
      s.send(packGroups(T_JOIN, tgs.map((t) => t.tg)));
      changed();
    };
    s.onmessage = (e) => {
      if (sock !== s) return;
      let m; try { m = unpack(new Uint8Array(e.data)); } catch { return; }
      if (!Array.isArray(m)) return;
      switch (m[0]) {
        case T_AUDIO: if (m[1] && m[1].length) play(m[1]); break;
        case T_START: talk = { id: m[2], tg: m[3], alias: '', since: Date.now() }; level = -110; changed(); break;
        case T_ALIAS: if (talk) { talk.alias = String(m[1] || '').replace(/\0/g, '').trim(); render(); } break;
        case T_METER: level = Number(m[1]); renderMeter(); break;
        case T_END: talk = null; level = -110; changed(); break;
      }
    };
    s.onclose = () => { if (sock !== s) return; sock = null; talk = null; if (tgs.length) scheduleRetry(); else { state = 'off'; changed(); } };
    s.onerror = () => { try { s.close(); } catch {} };
  }
  function scheduleRetry() {
    state = 'retry'; changed();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, retryMs);
    retryMs = Math.min(30000, retryMs * 2);
  }
  function disconnect() {
    clearTimeout(retryTimer); retryTimer = null;
    const s = sock; sock = null; talk = null; state = 'off';
    if (s) try { s.close(); } catch {}
    if (ctx) { ctx.close().catch(() => {}); ctx = null; gainNode = null; comp = null; makeup = null; nextT = 0; }
  }

  // ---------- API usada pelo painel ----------
  const tgOf = (dest) => { const m = /^TG (\d+)$/.exec(String(dest || '').trim()); const n = m ? Number(m[1]) : 0; return n > 90 ? n : 0; };
  const has = (tg) => tgs.some((t) => t.tg === tg);
  function add(tg, label) {
    if (!tg || has(tg)) return true;
    if (tgs.length >= MAX_TGS) { flash(`Dá para ouvir até ${MAX_TGS} TGs ao mesmo tempo. Tire um antes.`); return false; }
    audioCtx();                      // criado no clique: o navegador libera o som
    tgs.push({ tg, label: label || `TG ${tg}` });
    if (sock && state === 'on') sock.send(packGroups(T_JOIN, [tg])); else connect();
    changed(); return true;
  }
  function remove(tg) {
    if (!has(tg)) return;
    tgs = tgs.filter((t) => t.tg !== tg);
    if (!tgs.length) disconnect();
    else if (sock && state === 'on') sock.send(packGroups(T_LEAVE, [tg]));
    if (talk && talk.tg === tg) talk = null;
    changed();
  }
  function stopAll() { tgs = []; disconnect(); changed(); }
  function setMany(list) {           // [{tg,label}] — troca tudo de uma vez
    const want = list.filter((x) => x.tg).slice(0, MAX_TGS);
    const keep = new Set(want.map((x) => x.tg));
    for (const t of [...tgs]) if (!keep.has(t.tg)) remove(t.tg);
    for (const x of want) add(x.tg, x.label);
  }

  window.Ouvir = {
    MAX_TGS, tgOf, has, add, remove, stopAll, setMany,
    toggle(tg, label) { if (has(tg)) remove(tg); else add(tg, label); },
    list: () => tgs.map((t) => t.tg),
    info: () => ({ state, audio: ctx ? ctx.state : 'none', frames, level }),
    onChange: (f) => listeners.add(f),
    setResolver: (f) => { resolver = f; },
    // botão "🎧 Ouvir" pronto para colocar na tela
    button(tg, label, opts = {}) {
      const on = has(tg);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'listen-btn' + (on ? ' on' : '') + (opts.small ? ' small' : '');
      b.textContent = on ? '🎧 Ouvindo' : '🎧 Ouvir';
      b.title = on ? `Parar de ouvir ${label}` : `Ouvir ${label} aqui no painel`;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.onclick = (e) => { e.stopPropagation(); window.Ouvir.toggle(tg, label); };
      return b;
    },
  };

  // ---------- barra do player ----------
  const $ = (id) => document.getElementById(id);
  function h(tag, cls, ...kids) {
    const e = document.createElement(tag); if (cls) e.className = cls;
    for (const k of kids) if (k != null) e.append(k instanceof Node ? k : String(k));
    return e;
  }
  let flashTimer = null;
  function flash(t) {
    const m = $('player-msg'); if (!m) return;
    m.textContent = t; m.hidden = false;
    clearTimeout(flashTimer); flashTimer = setTimeout(() => { m.hidden = true; }, 4000);
  }
  function renderMeter() {
    const f = $('player-meter-fill'); if (!f) return;
    const pct = talk ? Math.max(0, Math.min(100, (level + 70) / 50 * 100)) : 0;
    f.style.width = pct.toFixed(0) + '%';
  }
  function render() {
    const bar = $('player'); if (!bar) return;
    bar.hidden = !tgs.length;
    document.body.classList.toggle('has-player', !!tgs.length);
    if (!tgs.length) return;
    const chips = $('player-tgs'); chips.replaceChildren();
    for (const t of tgs) {
      const x = h('button', 'player-x', '✕');
      x.type = 'button'; x.title = `Parar de ouvir ${t.label}`; x.setAttribute('aria-label', `Parar de ouvir ${t.label}`);
      x.onclick = () => remove(t.tg);
      chips.append(h('span', 'player-tg' + (talk && talk.tg === t.tg ? ' live' : ''), h('span', '', t.label), x));
    }
    const now = $('player-now'); now.replaceChildren();
    if (state === 'connecting') now.append(h('span', 'muted', 'conectando…'));
    else if (state === 'retry') now.append(h('span', 'player-warn', 'sem conexão com o áudio do BrandMeister, tentando de novo…'));
    else if (talk) {
      const who = resolver(talk.id) || {};
      const aliasCall = talk.alias ? talk.alias.split(/\s+/)[0] : '';
      const call = who.call || aliasCall || String(talk.id);
      const name = who.name || (talk.alias && talk.alias.split(/\s+/).slice(1).join(' ')) || '';
      const t = tgs.find((x) => x.tg === talk.tg);
      now.append(h('span', 'live-dot'), h('strong', 'mono player-call', call),
        name ? h('span', 'player-name', name) : null,
        h('span', 'muted', ` em ${t ? t.label : 'TG ' + talk.tg}`));
    } else now.append(h('span', 'muted', 'aguardando alguém falar…'));
    renderMeter();
  }
  function build() {
    if ($('player')) return;
    const bar = h('div', 'player');
    bar.id = 'player'; bar.hidden = true;
    bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Ouvir TGs');
    const nowEl = h('div', 'player-now'); nowEl.id = 'player-now'; nowEl.setAttribute('aria-live', 'polite');
    const tgsEl = h('div', 'player-tgs'); tgsEl.id = 'player-tgs';
    const meter = h('div', 'player-meter', h('div', 'player-meter-fill')); meter.firstChild.id = 'player-meter-fill';
    meter.title = 'Nível do áudio';
    const vol = document.createElement('input');
    vol.type = 'range'; vol.min = '0'; vol.max = '3'; vol.step = '0.1'; vol.value = String(volume); vol.className = 'player-vol';
    vol.setAttribute('aria-label', 'Volume');
    vol.oninput = () => { volume = parseFloat(vol.value); localStorage.setItem('ouvirVolume', String(volume)); if (gainNode) gainNode.gain.value = volume; };
    const sel = document.createElement('select');
    sel.className = 'player-boost' + (boost ? ' on' : '');
    sel.setAttribute('aria-label', 'Reforço do volume');
    sel.title = 'Reforço: aumenta quem fala baixo, sem estourar quem fala alto';
    BOOSTS.forEach((b, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = b.label; sel.append(o); });
    sel.value = String(boost);
    sel.onchange = () => {
      boost = parseInt(sel.value, 10); localStorage.setItem('ouvirReforco', String(boost));
      sel.classList.toggle('on', boost > 0);
      route();
    };
    const bst = h('label', 'player-vol-l', h('span', 'muted small', '🔊 Reforço'), sel);
    const stop = h('button', 'btn sm', '⏹ Parar');
    stop.type = 'button'; stop.title = 'Parar de ouvir todos os TGs'; stop.onclick = stopAll;
    const credit = h('a', 'player-credit', 'áudio: BrandMeister Hoseline');
    credit.href = 'https://hose.brandmeister.network/'; credit.target = '_blank'; credit.rel = 'noopener';
    const msg = h('div', 'player-msg small'); msg.id = 'player-msg'; msg.hidden = true;
    bar.append(
      h('div', 'player-main', h('span', 'player-icon', '🎧'), nowEl, meter),
      h('div', 'player-side', tgsEl, h('label', 'player-vol-l', h('span', 'muted small', 'Volume'), vol), bst, stop, credit),
      msg);
    document.body.append(bar);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { build(); render(); });
  else { build(); render(); }
})();
