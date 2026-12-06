/* Investment Property Dashboard
 * Decrypts data/listings.enc.json in the browser (PBKDF2-SHA256 + AES-GCM),
 * then renders KPIs, top picks, cards, table and map. Statuses, notes and
 * deal assumptions are stored in this browser's localStorage.
 */
(() => {
  'use strict';

  const DATA_URL = 'data/listings.enc.json';
  const PHOTO = id => `https://cdn.resize.sparkplatform.com/chs/800x600/true/${id}-o.jpg`;
  const FLEXMLS = mls => `https://members.flexmls.com/start/listing/number/index.html?list=${encodeURIComponent(mls)}`;
  const GMAPS = l => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${l.address}, ${l.city}, SC`)}`;
  const TZ = 'America/New_York';
  const REFRESH_HOURS = [0, 6, 12, 18];

  const K = { pw: 'ipd.pw', settings: 'ipd.settings', statuses: 'ipd.statuses', notes: 'ipd.notes', view: 'ipd.view', seen: 'ipd.seen' };
  const DEFAULTS = { rule: 70, light: 25, medium: 45, heavy: 70 };

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => n == null || isNaN(n) ? '—' : (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n)).toLocaleString('en-US');
  const moneyK = n => n == null || isNaN(n) ? '—' : (n < 0 ? '−' : '') + '$' + (Math.abs(n) >= 1e6 ? (Math.abs(n) / 1e6).toFixed(2) + 'M' : Math.round(Math.abs(n) / 1000) + 'k');
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

  const ICON = {
    check: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M6.2 11.6 2.6 8l1.1-1.1 2.5 2.5 6.1-6.1 1.1 1.1z"/></svg>',
    alert: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1.5 15 14H1zm-.8 4.5v4h1.6V6zm0 5.2v1.6h1.6v-1.6z"/></svg>',
    x: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4.2 3.1 8 6.9l3.8-3.8 1.1 1.1L9.1 8l3.8 3.8-1.1 1.1L8 9.1l-3.8 3.8-1.1-1.1L6.9 8 3.1 4.2z"/></svg>',
    dash: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3 7.2h10v1.6H3z"/></svg>',
  };

  let DATA = null;
  let settings = { ...DEFAULTS, ...load(K.settings, {}) };
  let statuses = load(K.statuses, {});
  let notes = load(K.notes, {});
  let view = load(K.view, 'cards');
  let map = null, mapLayer = null;
  let tableSort = { key: null, dir: 1 };

  /* ---------- Decryption ---------- */
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function decrypt(box, password) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: b64(box.salt), iterations: box.iterations },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(box.iv) }, key, b64(box.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  async function unlock(password, remember) {
    const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load the data file.');
    const box = await res.json();
    DATA = await decrypt(box, password);
    if (remember) localStorage.setItem(K.pw, password); else localStorage.removeItem(K.pw);
    $('#lock').hidden = true;
    $('#app').hidden = false;
    init();
  }

  $('#lock-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#unlock-btn'), err = $('#lock-error');
    btn.disabled = true; btn.textContent = 'Unlocking…'; err.hidden = true;
    try { await unlock($('#pw').value, $('#remember').checked); }
    catch (ex) {
      err.textContent = ex && ex.name === 'OperationError' ? 'That password did not work. Try again.' : (ex.message || 'Something went wrong.');
      err.hidden = false;
    } finally { btn.disabled = false; btn.textContent = 'Unlock'; }
  });

  $('#lock-btn').addEventListener('click', () => {
    localStorage.removeItem(K.pw);
    location.reload();
  });

  /* ---------- Deal math ---------- */
  function deal(l) {
    const v = l.valuation;
    const rate = settings[l.scope] ?? settings.medium;
    const rehab = Math.round(l.sqft * rate / 500) * 500;
    if (!v) return { rehab, rate, arv: null, mao: null, spread: null, cls: 'none', label: 'No ARV' };
    const mao = Math.round((v.arv * settings.rule / 100 - rehab) / 500) * 500;
    const spread = mao - l.price;
    let cls, label;
    if (l.price <= mao) { cls = 'good'; label = 'Under max offer'; }
    else if (l.price <= mao * 1.10) { cls = 'warn'; label = 'Within 10%'; }
    else { cls = 'bad'; label = 'Above max offer'; }
    return { rehab, rate, arv: v.arv, mao, spread, cls, label };
  }
  const dealPill = d => `<span class="pill ${d.cls}">${{ good: ICON.check, warn: ICON.alert, bad: ICON.x, none: ICON.dash }[d.cls]}${d.label}</span>`;
  const scopeLabel = s => ({ light: 'Light rehab', medium: 'Medium rehab', heavy: 'Heavy rehab' }[s] || 'Rehab');
  const confLabel = c => ({ high: 'Strong comps', medium: 'Fair comps', low: 'Thin comps' }[c] || '');
  const statusOf = l => statuses[l.mls] || '';
  const isNew = l => l.dom <= 7;

  /* ---------- Init ---------- */
  function init() {
    renderHeader();
    const counties = [...new Set(DATA.listings.map(l => l.county))].sort();
    $('#f-county').insertAdjacentHTML('beforeend', counties.map(c => `<option>${esc(c)}</option>`).join(''));
    ['#f-search', '#f-county', '#f-scope', '#f-deal', '#f-status', '#f-max', '#f-sort'].forEach(id =>
      $(id).addEventListener(id === '#f-search' ? 'input' : 'change', render));
    $$('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));
    setView(view, true);
    renderFootnotes();
    render();
  }

  function renderHeader() {
    const gen = new Date(DATA.generated_at);
    const fmt = d => d.toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    $('#updated').textContent = `Updated ${fmt(gen)} ET · Next refresh ${nextRefresh()}`;
  }

  function nextRefresh() {
    const now = new Date();
    const etHour = Number(now.toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false })) % 24;
    const next = REFRESH_HOURS.find(h => h > etHour);
    const h = next ?? REFRESH_HOURS[0];
    const label = h === 0 ? '12 AM' : h === 12 ? '12 PM' : h > 12 ? `${h - 12} PM` : `${h} AM`;
    return `${label} ET`;
  }

  function setView(v, initial) {
    view = v; save(K.view, v);
    $$('.tab').forEach(t => { const on = t.dataset.view === v; t.classList.toggle('active', on); t.setAttribute('aria-selected', on); });
    $('#view-cards').hidden = v !== 'cards';
    $('#view-table').hidden = v !== 'table';
    $('#view-map').hidden = v !== 'map';
    if (!initial) render();
  }

  /* ---------- Filtering ---------- */
  function filtered() {
    const q = $('#f-search').value.trim().toLowerCase();
    const county = $('#f-county').value, scope = $('#f-scope').value, dealF = $('#f-deal').value;
    const st = $('#f-status').value, max = Number($('#f-max').value) || Infinity, sort = $('#f-sort').value;
    let rows = DATA.listings.map(l => ({ l, d: deal(l) })).filter(({ l, d }) => {
      if (q && !`${l.address} ${l.city} ${l.county} ${l.mls} ${l.notes} ${(l.flags || []).join(' ')}`.toLowerCase().includes(q)) return false;
      if (county && l.county !== county) return false;
      if (scope && l.scope !== scope) return false;
      if (dealF === 'good' && d.cls !== 'good') return false;
      if (dealF === 'close' && !['good', 'warn'].includes(d.cls)) return false;
      if (l.price > max) return false;
      const s = statusOf(l);
      if (st === 'active' && s === 'passed') return false;
      if (st === 'new' && s) return false;
      if (['watching', 'offered', 'passed'].includes(st) && s !== st) return false;
      return true;
    });
    const by = {
      spread: (a, b) => (b.d.spread ?? -Infinity) - (a.d.spread ?? -Infinity),
      price: (a, b) => a.l.price - b.l.price,
      dom: (a, b) => b.l.dom - a.l.dom,
      arv: (a, b) => (b.d.arv ?? -1) - (a.d.arv ?? -1),
      newest: (a, b) => a.l.dom - b.l.dom,
    };
    rows.sort(by[sort] || by.spread);
    return rows;
  }

  /* ---------- Render ---------- */
  function render() {
    const rows = filtered();
    renderKpis();
    renderPicks();
    $('#count').textContent = `(${rows.length} of ${DATA.listings.length})`;
    $('#empty').hidden = rows.length > 0;
    if (view === 'cards') renderCards(rows);
    if (view === 'table') renderTable(rows);
    if (view === 'map') renderMap(rows);
  }

  function renderKpis() {
    const all = DATA.listings.map(l => ({ l, d: deal(l) }));
    const under = all.filter(x => x.d.cls === 'good').length;
    const prices = all.map(x => x.l.price).sort((a, b) => a - b);
    const median = prices.length ? prices[Math.floor(prices.length / 2)] : 0;
    const counts = { watching: 0, offered: 0 };
    all.forEach(x => { const s = statusOf(x.l); if (counts[s] != null) counts[s]++; });
    const newCount = all.filter(x => isNew(x.l)).length;
    $('#kpis').innerHTML = [
      ['Properties', all.length, `${newCount} listed in the last 7 days`],
      ['Under max offer', under, `at ${settings.rule}% rule with your rehab rates`],
      ['Median list price', moneyK(median), `${DATA.criteria.min_beds}+ bd / ${DATA.criteria.min_baths}+ ba, under ${moneyK(DATA.criteria.max_price)}`],
      ['Your pipeline', `${counts.watching} / ${counts.offered}`, 'watching / offered'],
    ].map(([label, value, sub]) => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${esc(sub)}</div></div>`).join('');
  }

  function renderPicks() {
    const picks = DATA.listings.map(l => ({ l, d: deal(l) }))
      .filter(x => x.d.spread != null && x.l.valuation.confidence !== 'low' && statusOf(x.l) !== 'passed')
      .sort((a, b) => b.d.spread - a.d.spread).slice(0, 5);
    $('#picks').innerHTML = picks.map(({ l, d }, i) => `
      <button class="pick" data-open="${esc(l.mls)}" type="button">
        <span class="rank">#${i + 1}</span>
        ${l.photos?.length ? `<img src="${PHOTO(l.photos[0])}" alt="" loading="lazy">` : '<img alt="">'}
        <div class="body">
          <div class="addr">${esc(l.address)}</div>
          <div class="small muted">${esc(l.city)} · ${l.beds}/${l.baths} · ${l.sqft.toLocaleString()} sf</div>
          <div class="num"><b>${money(l.price)}</b> <span class="small muted">list</span></div>
          <div class="small num">Max offer ${money(d.mao)}</div>
          <div class="spread num ${d.spread < 0 ? 'neg' : ''}">${Math.abs(d.spread) < 1000 ? 'At max offer' : d.spread > 0 ? `${moneyK(d.spread)} under max offer` : `${moneyK(-d.spread)} over max offer`}</div>
        </div>
      </button>`).join('') || '<p class="muted">No picks with the current assumptions.</p>';
    $$('#picks [data-open]').forEach(b => b.addEventListener('click', () => openDetail(b.dataset.open)));
  }

  function badges(l) {
    const out = [];
    if (isNew(l)) out.push('<span class="pill dark">New</span>');
    (l.flags || []).forEach(f => out.push(`<span class="pill flag">${esc(f)}</span>`));
    const s = statusOf(l);
    if (s) out.push(`<span class="pill status-${s}">${s[0].toUpperCase() + s.slice(1)}</span>`);
    return out.join('');
  }

  function statusButtons(l) {
    const s = statusOf(l);
    return ['watching', 'offered', 'passed'].map(k =>
      `<button type="button" class="status-btn ${s === k ? 'on' : ''}" data-mls="${esc(l.mls)}" data-status="${k}" aria-pressed="${s === k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('');
  }

  function renderCards(rows) {
    $('#view-cards').innerHTML = rows.map(({ l, d }) => `
      <article class="card ${statusOf(l) === 'passed' ? 'passed' : ''}">
        <div class="media" data-open="${esc(l.mls)}">
          ${l.photos?.length ? `<img class="cover" src="${PHOTO(l.photos[0])}" alt="Photo of ${esc(l.address)}" loading="lazy">` : '<img class="cover" alt="">'}
          <div class="badges">${badges(l)}</div>
          ${l.photos?.length > 1 ? `<span class="photo-count">${l.photos.length} photos</span>` : ''}
        </div>
        <div class="body">
          <div class="price-row"><span class="price">${money(l.price)}</span>${dealPill(d)}</div>
          <div>
            <div class="addr" data-open="${esc(l.mls)}">${esc(l.address)}</div>
            <div class="city">${esc(l.city)}, ${esc(l.county)} County · MLS ${esc(l.mls)}</div>
          </div>
          <div class="facts"><span><b>${l.beds}</b> bd</span><span><b>${l.baths}</b> ba</span><span><b>${l.sqft.toLocaleString()}</b> sf</span><span>Built <b>${l.year}</b></span><span><b>${l.dom}</b> DOM</span>${l.lot ? `<span><b>${l.lot}</b> ac</span>` : ''}</div>
          <div class="numbers">
            <div><div class="n-label">ARV</div><div class="n-val">${moneyK(d.arv)}</div><div class="n-sub">${l.valuation ? confLabel(l.valuation.confidence) : 'No comps'}</div></div>
            <div><div class="n-label">Rehab</div><div class="n-val">${moneyK(d.rehab)}</div><div class="n-sub">${scopeLabel(l.scope)}</div></div>
            <div><div class="n-label">Max offer</div><div class="n-val">${moneyK(d.mao)}</div><div class="n-sub">${d.spread == null ? '—' : (d.spread >= 0 ? '+' : '−') + moneyK(Math.abs(d.spread)) + ' vs list'}</div></div>
          </div>
          <p class="note">${esc(l.notes)}</p>
          <div class="status-row">${statusButtons(l)}</div>
        </div>
      </article>`).join('');
    bindCommon('#view-cards');
  }

  const COLS = [
    ['address', 'Address', l => l.address],
    ['city', 'City', l => l.city],
    ['price', 'List', l => l.price, true],
    ['arv', 'ARV', (l, d) => d.arv, true],
    ['rehab', 'Rehab', (l, d) => d.rehab, true],
    ['mao', 'Max offer', (l, d) => d.mao, true],
    ['spread', 'Spread', (l, d) => d.spread, true],
    ['deal', 'Deal', (l, d) => d.spread],
    ['bb', 'Bd/Ba', l => l.beds * 10 + l.baths],
    ['sqft', 'Sq ft', l => l.sqft, true],
    ['year', 'Built', l => l.year, true],
    ['dom', 'DOM', l => l.dom, true],
    ['status', 'Status', l => statusOf(l)],
  ];

  function renderTable(rows) {
    if (tableSort.key) {
      const col = COLS.find(c => c[0] === tableSort.key);
      rows = [...rows].sort((a, b) => {
        const x = col[2](a.l, a.d), y = col[2](b.l, b.d);
        if (x == null) return 1; if (y == null) return -1;
        return (x > y ? 1 : x < y ? -1 : 0) * tableSort.dir;
      });
    }
    $('#view-table').innerHTML = `<table>
      <thead><tr>${COLS.map(([k, label, , r]) => `<th class="${r ? 'r' : ''}" data-sort="${k}" aria-sort="${tableSort.key === k ? (tableSort.dir > 0 ? 'ascending' : 'descending') : 'none'}">${label}${tableSort.key === k ? (tableSort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}<th>Deal</th></tr></thead>
      <tbody>${rows.map(({ l, d }) => `<tr data-open="${esc(l.mls)}" class="${statusOf(l) === 'passed' ? 'passed' : ''}">
        <td><b>${esc(l.address)}</b></td><td>${esc(l.city)}</td>
        <td class="r">${money(l.price)}</td><td class="r">${money(d.arv)}</td><td class="r">${money(d.rehab)}</td>
        <td class="r">${money(d.mao)}</td><td class="r">${d.spread == null ? '—' : money(d.spread)}</td><td>${dealPill(d)}</td>
        <td>${l.beds}/${l.baths}</td><td class="r">${l.sqft.toLocaleString()}</td><td class="r">${l.year}</td><td class="r">${l.dom}</td>
        <td>${statusOf(l) ? statusOf(l)[0].toUpperCase() + statusOf(l).slice(1) : ''}</td></tr>`).join('')}</tbody></table>`;
    $$('#view-table th[data-sort]').forEach(th => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      tableSort = { key: k, dir: tableSort.key === k ? -tableSort.dir : 1 };
      render();
    }));
    bindCommon('#view-table');
  }

  function renderMap(rows) {
    if (!window.L) { $('#map').innerHTML = '<p class="muted" style="padding:20px">Map could not load. Check your connection.</p>'; return; }
    if (!map) {
      map = L.map('map', { scrollWheelZoom: true });
      L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
      }).addTo(map);
    }
    setTimeout(() => map.invalidateSize(), 50);
    if (mapLayer) mapLayer.remove();
    const color = { good: '#0aac23', warn: '#fbb315', bad: '#dc3c3d', none: '#9aa4b2' };
    mapLayer = L.layerGroup(rows.map(({ l, d }) => {
      const m = L.circleMarker([l.lat, l.lng], { radius: 9, color: '#ffffff', weight: 2, fillColor: color[d.cls], fillOpacity: .95 });
      m.bindTooltip(`${esc(l.address)} · ${money(l.price)}`, { direction: 'top', offset: [0, -8] });
      m.bindPopup(`<div class="map-pop">${l.photos?.length ? `<img src="${PHOTO(l.photos[0])}" alt="">` : ''}
        <b>${esc(l.address)}</b><span class="muted">${esc(l.city)}</span><br>
        List ${money(l.price)} · Max offer ${money(d.mao)}<br>${dealPill(d)}<br>
        <a href="#" data-open="${esc(l.mls)}">View details</a></div>`);
      m.on('popupopen', e => e.popup.getElement().querySelector('[data-open]')?.addEventListener('click', ev => { ev.preventDefault(); openDetail(l.mls); }));
      return m;
    })).addTo(map);
    if (rows.length) map.fitBounds(L.latLngBounds(rows.map(({ l }) => [l.lat, l.lng])).pad(0.1), { maxZoom: 13 });
  }

  function bindCommon(scope) {
    $$(`${scope} [data-open]`).forEach(el => el.addEventListener('click', e => {
      if (e.target.closest('.status-btn')) return;
      openDetail(el.dataset.open);
    }));
    $$(`${scope} .status-btn`).forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      setStatus(b.dataset.mls, b.dataset.status);
    }));
  }

  function setStatus(mls, s) {
    if (statuses[mls] === s) delete statuses[mls]; else statuses[mls] = s;
    save(K.statuses, statuses);
    render();
    if ($('#detail').open && $('#detail').dataset.mls === mls) openDetail(mls, true);
  }

  /* ---------- Detail modal ---------- */
  function openDetail(mls, keepPhoto) {
    const l = DATA.listings.find(x => x.mls === mls);
    if (!l) return;
    const d = deal(l), v = l.valuation, dlg = $('#detail');
    const photos = l.photos || [];
    let idx = keepPhoto ? Number(dlg.dataset.idx || 0) : 0;
    dlg.dataset.mls = mls;
    dlg.innerHTML = `
      <div class="modal-head">
        <div>
          <h2 id="d-title">${esc(l.address)}</h2>
          <div class="muted small">${esc(l.city)}, ${esc(l.county)} County · MLS ${esc(l.mls)}</div>
          <div class="row gap" style="margin-top:8px">${dealPill(d)}${badges(l)}<span class="pill none">${scopeLabel(l.scope)}</span></div>
        </div>
        <button class="icon-btn" data-close aria-label="Close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="detail-grid">
          <div class="gallery">
            <div class="main">
              ${photos.length ? `<img id="g-img" src="${PHOTO(photos[idx])}" alt="Photo ${idx + 1} of ${esc(l.address)}">` : '<div style="aspect-ratio:4/3;display:grid;place-items:center" class="muted">No photos</div>'}
              ${photos.length > 1 ? '<button class="nav prev" aria-label="Previous photo">&#8249;</button><button class="nav next" aria-label="Next photo">&#8250;</button>' : ''}
              ${photos.length ? `<span class="counter" id="g-count">${idx + 1} / ${photos.length}</span>` : ''}
            </div>
            ${photos.length > 1 ? `<div class="thumbs">${photos.map((p, i) => `<img src="${PHOTO(p)}" data-i="${i}" class="${i === idx ? 'on' : ''}" alt="Thumbnail ${i + 1}" loading="lazy">`).join('')}</div>` : ''}
          </div>
          <div style="display:grid;gap:14px;align-content:start">
            <div class="kv">
              <div><span>List price</span><b>${money(l.price)}</b></div>
              <div><span>Bd / Ba</span><b>${l.beds} / ${l.baths}</b></div>
              <div><span>Sq ft</span><b>${l.sqft.toLocaleString()}</b></div>
              <div><span>Built</span><b>${l.year}</b></div>
              <div><span>Days on mkt</span><b>${l.dom}</b></div>
              <div><span>Lot</span><b>${l.lot ? l.lot + ' ac' : '—'}</b></div>
            </div>
            <div class="calc">
              <div><span>ARV estimate</span><b class="num">${money(d.arv)}</b></div>
              ${v ? `<div class="muted-row"><span>Range from comps</span><span class="num">${money(v.arv_low)} to ${money(v.arv_high)}</span></div>
              <div class="muted-row"><span>Basis</span><span>${v.comp_count} sales, ${v.radius_mi} mi, ~$${v.ppsf}/sf</span></div>` : '<div class="muted-row"><span>No sold comps found in this MLS</span><span></span></div>'}
              <div><span>× ${settings.rule}% rule</span><b class="num">${d.arv ? money(d.arv * settings.rule / 100) : '—'}</b></div>
              <div><span>− Rehab (${scopeLabel(l.scope).toLowerCase()}, $${d.rate}/sf)</span><b class="num">${money(d.rehab)}</b></div>
              <div class="total"><span>Max offer</span><span class="num">${money(d.mao)}</span></div>
              <div class="${d.spread >= 0 ? '' : 'muted-row'}"><span>vs list price</span><b class="num">${d.spread == null ? '—' : (d.spread >= 0 ? `${money(d.spread)} under` : `${money(-d.spread)} over`)}</b></div>
            </div>
            <div>
              <div class="small muted" style="font-weight:600;margin-bottom:4px">From the listing remarks</div>
              <p style="margin:0">${esc(l.notes)}</p>
              ${l.keywords?.length ? `<p class="small muted" style="margin:6px 0 0">Matched: ${l.keywords.map(esc).join(', ')}</p>` : ''}
            </div>
            <div class="status-row">${statusButtons(l)}</div>
            <label class="field"><span>My notes (saved on this device)</span><textarea id="d-notes" rows="3" placeholder="Showing time, contractor quote, offer details">${esc(notes[l.mls] || '')}</textarea></label>
            <div class="detail-links">
              <a class="btn" href="${FLEXMLS(l.mls)}" target="_blank" rel="noopener">Open in Flexmls</a>
              <a class="btn" href="${GMAPS(l)}" target="_blank" rel="noopener">Google Maps</a>
            </div>
          </div>
        </div>
      </div>`;
    const show = i => {
      idx = (i + photos.length) % photos.length; dlg.dataset.idx = idx;
      $('#g-img').src = PHOTO(photos[idx]);
      $('#g-count').textContent = `${idx + 1} / ${photos.length}`;
      dlg.querySelectorAll('.thumbs img').forEach(t => t.classList.toggle('on', Number(t.dataset.i) === idx));
    };
    dlg.querySelector('.prev')?.addEventListener('click', () => show(idx - 1));
    dlg.querySelector('.next')?.addEventListener('click', () => show(idx + 1));
    dlg.querySelectorAll('.thumbs img').forEach(t => t.addEventListener('click', () => show(Number(t.dataset.i))));
    dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
    dlg.querySelectorAll('.status-btn').forEach(b => b.addEventListener('click', () => setStatus(b.dataset.mls, b.dataset.status)));
    dlg.querySelector('#d-notes').addEventListener('input', e => {
      const t = e.target.value.trim();
      if (t) notes[l.mls] = e.target.value; else delete notes[l.mls];
      save(K.notes, notes);
    });
    dlg.onkeydown = e => { if (photos.length > 1 && e.target.tagName !== 'TEXTAREA') { if (e.key === 'ArrowLeft') show(idx - 1); if (e.key === 'ArrowRight') show(idx + 1); } };
    let touchX = null;
    const main = dlg.querySelector('.gallery .main');
    main.addEventListener('touchstart', e => { touchX = e.touches[0].clientX; }, { passive: true });
    main.addEventListener('touchend', e => { if (touchX == null || photos.length < 2) return; const dx = e.changedTouches[0].clientX - touchX; if (Math.abs(dx) > 40) show(idx + (dx < 0 ? 1 : -1)); touchX = null; });
    if (!dlg.open) dlg.showModal();
  }
  $('#detail').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  /* ---------- Settings ---------- */
  function fillSettings() {
    $('#s-rule').value = settings.rule; $('#s-light').value = settings.light;
    $('#s-medium').value = settings.medium; $('#s-heavy').value = settings.heavy;
    $('#s-msg').textContent = ''; $('#s-transfer').hidden = true;
  }
  $('#settings-btn').addEventListener('click', () => { fillSettings(); $('#settings').showModal(); });
  $('#settings-form').addEventListener('submit', e => {
    if (e.submitter?.value !== 'save') return;
    settings = {
      rule: Number($('#s-rule').value) || DEFAULTS.rule,
      light: Number($('#s-light').value) || 0,
      medium: Number($('#s-medium').value) || 0,
      heavy: Number($('#s-heavy').value) || 0,
    };
    save(K.settings, settings);
    render();
  });
  $('#s-reset').addEventListener('click', () => { settings = { ...DEFAULTS }; save(K.settings, settings); fillSettings(); render(); });
  $('#s-export').addEventListener('click', async () => {
    const payload = btoa(unescape(encodeURIComponent(JSON.stringify({ statuses, notes, settings }))));
    const ta = $('#s-transfer'); ta.hidden = false; ta.value = payload; ta.select();
    try { await navigator.clipboard.writeText(payload); $('#s-msg').textContent = 'Copied. Paste it on your other device under Assumptions.'; }
    catch { $('#s-msg').textContent = 'Select the text above and copy it.'; }
  });
  $('#s-import').addEventListener('click', () => {
    const ta = $('#s-transfer');
    if (ta.hidden || !ta.value.trim()) { ta.hidden = false; ta.value = ''; ta.focus(); $('#s-msg').textContent = 'Paste the copied text, then press Paste statuses again.'; return; }
    try {
      const obj = JSON.parse(decodeURIComponent(escape(atob(ta.value.trim()))));
      statuses = { ...statuses, ...(obj.statuses || {}) }; notes = { ...notes, ...(obj.notes || {}) };
      if (obj.settings) settings = { ...DEFAULTS, ...obj.settings };
      save(K.statuses, statuses); save(K.notes, notes); save(K.settings, settings);
      fillSettings(); render(); $('#s-msg').textContent = 'Statuses and notes imported.';
    } catch { $('#s-msg').textContent = 'That text could not be read. Copy it again from the other device.'; }
  });

  /* ---------- Footnotes ---------- */
  function renderFootnotes() {
    const c = DATA.criteria;
    $('#footnotes').innerHTML = `
      <h3>How this list is built</h3>
      <p>Active listings in ${c.counties.map(esc).join(', ')} counties with ${c.min_beds}+ beds, ${c.min_baths}+ baths and a list price under ${money(c.max_price)}, whose agent remarks mention ${c.keywords.map(esc).join(', ')}. Each hit is screened by hand from the remarks, and rehab scope (light, medium, heavy) is inferred from what the remarks say. Condition must be verified in person.</p>
      <p><b>ARV</b> is the median price per square foot of the top comparable sales (3+ beds, ±25% size, sold in the last 6 to 12 months, usually within 1 mile) times the home's square footage. Because it leans on the higher sales, it is closer to a renovated value, but treat it as a starting point and pull your own comps before offering.</p>
      ${DATA.skipped?.length ? `<h3>Left out</h3><ul>${DATA.skipped.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
      ${DATA.notes?.length ? `<h3>Notes</h3><ul>${DATA.notes.map(s => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
      <p class="small">Listing data and photos from Flexmls. Private use only, not for redistribution.</p>`;
  }

  document.addEventListener('error', e => {
    const t = e.target;
    if (t.tagName === 'IMG' && !t.dataset.failed) { t.dataset.failed = '1'; t.removeAttribute('src'); t.alt = ''; t.classList.add('img-failed'); }
  }, true);

  /* ---------- Auto-unlock ---------- */
  const remembered = localStorage.getItem(K.pw);
  if (remembered) {
    $('#pw').value = remembered;
    unlock(remembered, true).catch(() => { localStorage.removeItem(K.pw); $('#pw').value = ''; });
  }
})();
