/* Waander Steps — prototipo v0
   Dati salvati nel browser (IndexedDB). Il collegamento al Google Drive arriva nella v1. */
(() => {
'use strict';

const APP = 'Waander Steps';
const NEAR_M = 300;          // distanza per il "ritorno al luogo"
const MIN_AGE_DAYS = 30;     // età minima di un pensiero per riproporlo
const MAX_CHARS = 280;

const $ = s => document.querySelector(s);
const dateFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const fmtDate = d => dateFmt.format(new Date(d));
const fmtTime = d => timeFmt.format(new Date(d));
const pad = n => String(n).padStart(2, '0');

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k == null) continue;
    e.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return e;
}

/* ---------- archivio locale ---------- */
let dbp = null;
function db() {
  return dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('hereandthen', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('thoughts', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('thoughts', mode);
    const req = fn(t.objectStore('thoughts'));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
const dbAll = () => tx('readonly', s => s.getAll());
const dbPut = o => tx('readwrite', s => s.put(o));
const dbDel = id => tx('readwrite', s => s.delete(id));

let thoughts = [];
const urls = new Map();
function photoURL(t) {
  if (!t.photo) return null;
  if (!urls.has(t.id)) urls.set(t.id, URL.createObjectURL(t.photo));
  return urls.get(t.id);
}
function dropURL(id) {
  if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
}

/* ---------- posizione ---------- */
function locate() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('nogeo'));
    navigator.geolocation.getCurrentPosition(p => res(p.coords), rej,
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  });
}
function dist(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 +
    Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const coordStr = t => `${Math.abs(t.lat).toFixed(4)}° ${t.lat >= 0 ? 'N' : 'S'} · ${Math.abs(t.lon).toFixed(4)}° ${t.lon >= 0 ? 'E' : 'O'}`;
const placeLine = t => [t.place, t.alt != null ? `${t.alt.toLocaleString('it-IT')} m` : null, coordStr(t)].filter(Boolean).join(' · ');
const snippet = s => s.length > 70 ? s.slice(0, 68).trimEnd() + '…' : s;

/* ---------- mappa ---------- */
const map = L.map('map', { zoomControl: false }).setView([42.4, 12.6], 6);
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
  { maxZoom: 17, subdomains: 'abc', attribution: '© OpenStreetMap, SRTM · OpenTopoMap' });
const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 19, maxNativeZoom: 18, attribution: 'Immagini © Esri, Maxar, Earthstar Geographics' });
const BASES = { 'Stradale': osm, 'Topografica': topo, 'Satellite': sat };
L.control.layers(BASES, null, { position: 'topright' }).addTo(map);
/* la mappa scelta l'ultima volta (solo una comodità: se non si può ricordare, resta la stradale) */
try { const b = localStorage.getItem('ht.base'); if (b && BASES[b] && b !== 'Stradale') { map.removeLayer(osm); BASES[b].addTo(map); } } catch { /* nulla */ }
map.on('baselayerchange', e => { try { localStorage.setItem('ht.base', e.name); } catch { /* nulla */ } });
L.control.zoom({ position: 'topright' }).addTo(map);
const pins = L.layerGroup().addTo(map);
let me = null;

const BK = window.HTBook;
/* ogni orma ha la sua inclinazione, sempre la stessa per lo stesso pensiero */
const tilt = id => { let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) | 0; return (Math.abs(h) % 50) - 25; };
const footIcon = t => L.divIcon({
  className: 'foot' + (t.photo ? ' photo' : ''),
  html: `<span class="disc"><svg viewBox="0 0 100 100" style="transform:rotate(${tilt(t.id)}deg)">${BK.footSVG({ fill: BK.ORANGE, toes: t.photo ? BK.GREEN : BK.CREAM })}</svg></span>`,
  iconSize: [44, 44], iconAnchor: [22, 22]
});

function renderPins() {
  pins.clearLayers();
  for (const t of thoughts) {
    L.marker([t.lat, t.lon], { icon: footIcon(t), title: snippet(t.text) })
      .on('click', () => openDetail(t)).addTo(pins);
  }
}
function showMe(c) {
  const ll = [c.latitude, c.longitude];
  if (me) me.setLatLng(ll);
  else me = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2a7fd4', fillOpacity: 1 }).addTo(map);
}
function centerAbove(ll, zoom) {
  map.setView(ll, zoom, { animate: false });
  if (!sheet.hidden) map.panBy([0, Math.round(sheet.offsetHeight / 2)], { animate: false });
}
function showAll() {
  if (!thoughts.length) { toast('Ancora nessuna orma: la prima la lasci dal pulsante rosso'); return; }
  if (thoughts.length === 1) map.setView([thoughts[0].lat, thoughts[0].lon], 15);
  else map.fitBounds(L.latLngBounds(thoughts.map(t => [t.lat, t.lon])).pad(0.2), { maxZoom: 16 });
}

/* ---------- foglio dal basso ---------- */
const sheet = $('#sheet'), scrim = $('#scrim');
let onClose = null;
let sheetInHistory = false;
function openSheet(node, opts = {}) {
  const prev = onClose; onClose = null; if (prev) prev();
  const head = el('div', { class: 'sheet-head' },
    el('span', { class: 'grab' }),
    el('button', { class: 'close', type: 'button', 'aria-label': 'Chiudi', onclick: () => closeSheet() }, '×'));
  sheet.replaceChildren(head, node);
  dragToClose(head);
  /* il tasto "indietro" del telefono chiude il foglio invece di uscire dall'app */
  if (!sheetInHistory) { try { history.pushState({ sheet: 1 }, ''); sheetInHistory = true; } catch { /* nulla */ } }
  sheet.classList.toggle('tall', !!opts.tall);
  sheet.hidden = false; scrim.hidden = !!opts.noScrim;
  sheet.scrollTop = 0;
  requestAnimationFrame(() => sheet.classList.add('open'));
  onClose = opts.onClose || null;
}
function closeSheet(fromBack) {
  if (sheet.hidden) return;
  sheet.classList.remove('open'); sheet.hidden = true; scrim.hidden = true;
  sheet.style.transform = '';
  const f = onClose; onClose = null; if (f) f();
  if (sheetInHistory) { sheetInHistory = false; if (!fromBack) { try { history.back(); } catch { /* nulla */ } } }
}
window.addEventListener('popstate', () => { if (sheetInHistory) { sheetInHistory = false; closeSheet(true); } });
/* trascinando in giù la maniglia il foglio si chiude */
function dragToClose(handle) {
  let y0 = null, dy = 0;
  handle.addEventListener('pointerdown', e => {
    if (e.target.closest('.close')) return;
    y0 = e.clientY; dy = 0; handle.setPointerCapture(e.pointerId); sheet.style.transition = 'none';
  });
  handle.addEventListener('pointermove', e => {
    if (y0 == null) return;
    dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (y0 == null) return;
    y0 = null; sheet.style.transition = '';
    if (dy > 80) closeSheet(); else sheet.style.transform = '';
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}
scrim.addEventListener('click', closeSheet);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

let toastTimer = 0;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- immagini ---------- */
function loadImg(blob) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(blob), i = new Image();
    i.onload = () => { res(i); setTimeout(() => URL.revokeObjectURL(u), 2000); };
    i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('img')); };
    i.src = u;
  });
}
async function shrink(file, max = 1600) {
  const img = await loadImg(file);
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = el('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
}

/* ---------- nuovo pensiero ---------- */
async function compose() {
  let pos = null, gps = null, photo = null, alive = true, photoUrl = null, aimY = 0;
  const status = el('p', { class: 'muted', text: 'Cerco la posizione…' });
  const back = el('button', { class: 'linkbtn', type: 'button', hidden: true }, 'Riporta l\'impronta sul GPS');
  const ta = el('textarea', { id: 'txt', maxlength: MAX_CHARS, rows: 3, placeholder: 'Cosa pensi, qui?' });
  const count = el('span', { class: 'count', text: `0/${MAX_CHARS}` });
  const save = el('button', { class: 'btn primary push', type: 'button', disabled: true }, 'Lascia qui');
  const canSave = () => !!pos && ta.value.trim().length > 0;
  ta.addEventListener('input', () => { count.textContent = `${ta.value.length}/${MAX_CHARS}`; save.disabled = !canSave(); });

  const prev = el('div', { class: 'prev', hidden: true });
  const file = el('input', { type: 'file', accept: 'image/*', id: 'photoIn', class: 'vh' });
  const pick = el('label', { for: 'photoIn', class: 'btn ghost' }, 'Aggiungi foto');
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    pick.textContent = 'Riduco la foto…';
    try {
      photo = await shrink(f);
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = URL.createObjectURL(photo);
      prev.replaceChildren(el('img', { src: photoUrl, alt: '' }),
        el('button', { class: 'x', type: 'button', 'aria-label': 'Togli la foto', onclick: () => {
          photo = null; prev.hidden = true; file.value = ''; pick.textContent = 'Aggiungi foto';
        } }, '×'));
      prev.hidden = false; pick.textContent = 'Cambia foto';
    } catch { toast('Non riesco a leggere questa foto'); pick.textContent = 'Aggiungi foto'; }
  });

  save.addEventListener('click', async () => {
    save.disabled = true;
    const ll = aimLatLng();
    const t = {
      id: (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)),
      created: new Date().toISOString(),
      lat: +ll.lat.toFixed(6), lon: +ll.lng.toFixed(6),
      acc: pos.accuracy ? Math.round(pos.accuracy) : null,
      altGps: pos.altitude != null ? Math.round(pos.altitude) : null,
      alt: pos.altitude != null ? Math.round(pos.altitude) : null,
      text: ta.value.trim(), photo, place: null, country: null, enriched: false,
      fileId: null, photoFileId: null, synced: false
    };
    try { await dbPut(t); } catch { toast('Salvataggio non riuscito'); save.disabled = false; return; }
    thoughts.push(t);
    closeSheet(); renderPins(); renderList();
    toast('Lasciato qui.');
    driveAuto();
    enrichQueue.push(t); runEnrich();
  });

  const node = el('div', { class: 'compose' },
    el('h2', { text: 'Un pensiero, qui' }), status, back,
    el('div', { class: 'field' }, ta, count),
    prev,
    el('div', { class: 'row' }, file, pick, save));
  /* l'impronta resta ferma al centro della parte di mappa visibile: si sposta la mappa sotto di lei */
  const aim = $('#aim'), mapEl = $('#map');
  const visibleY = () => Math.max(40, Math.round((mapEl.clientHeight - sheet.offsetHeight) / 2));
  const aimLatLng = () => map.containerPointToLatLng([mapEl.clientWidth / 2, aimY]);
  const placeAim = () => { aimY = visibleY(); aim.style.top = (mapEl.getBoundingClientRect().top + aimY) + 'px'; };
  const goTo = (lat, lon, zoom) => {
    map.setView([lat, lon], zoom, { animate: false });
    map.panBy([0, Math.round(mapEl.clientHeight / 2 - aimY)], { animate: false });
  };
  const ro = new ResizeObserver(() => {
    const old = aimY; placeAim();
    if (old && old !== aimY) map.panBy([0, old - aimY], { animate: false });
  });
  const onMove = () => {
    if (!gps) return;
    const ll = aimLatLng(), d = dist({ lat: ll.lat, lon: ll.lng }, { lat: gps.latitude, lon: gps.longitude });
    back.hidden = d < 15;
    status.textContent = d < 15
      ? `Posizione presa, precisione ${Math.round(gps.accuracy)} m. Sposta la mappa se l'impronta va messa altrove.`
      : `Impronta spostata di ${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1).replace('.', ',') + ' km'} dal punto GPS.`;
  };
  back.addEventListener('click', () => { if (gps) goTo(gps.latitude, gps.longitude, Math.max(map.getZoom(), 16)); });

  openSheet(node, { noScrim: true, onClose: () => {
    alive = false;
    aim.hidden = true; ro.disconnect(); map.off('move', onMove);
    if (photoUrl) URL.revokeObjectURL(photoUrl);
  } });
  placeAim(); aim.hidden = false; ro.observe(sheet); map.on('move', onMove);

  try {
    gps = await locate();
    if (!alive) return;
    pos = gps;
    showMe(gps);
    goTo(gps.latitude, gps.longitude, 17);
    onMove();
  } catch {
    if (!alive) return;
    pos = { latitude: 0, longitude: 0, accuracy: null, altitude: null };
    status.textContent = 'Posizione non disponibile: sposta la mappa per mettere l\'impronta nel punto giusto.';
  }
  save.disabled = !canSave();
}

/* ---------- luogo e quota, quando c'è rete ---------- */
const enrichQueue = [];
let enriching = false;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function runEnrich() {
  if (enriching || !navigator.onLine) return;
  enriching = true;
  while (enrichQueue.length && navigator.onLine) {
    const t = enrichQueue.shift();
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${t.lat}&lon=${t.lon}&zoom=14&accept-language=it`);
      if (r.ok) {
        const j = await r.json(), a = j.address || {};
        t.place = a.village || a.town || a.city || a.hamlet || a.municipality || a.county || j.name || null;
        t.country = a.country_code ? a.country_code.toUpperCase() : null;
      }
    } catch { /* riprova più tardi */ }
    try {
      const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${t.lat}&longitude=${t.lon}`);
      if (r.ok) {
        const j = await r.json();
        if (j.elevation && j.elevation.length && isFinite(j.elevation[0])) t.alt = Math.round(j.elevation[0]);
      }
    } catch { /* tiene la quota GPS */ }
    t.enriched = t.place != null;
    t.synced = false;
    await dbPut(t).catch(() => {});
    renderList();
    await wait(1100);
  }
  enriching = false;
  driveAuto();
}
const driveAuto = () => { if (window.HTDrive) window.HTDrive.auto(); };
window.addEventListener('online', () => {
  for (const t of thoughts) if (!t.enriched && !enrichQueue.includes(t)) enrichQueue.push(t);
  runEnrich();
});

/* ---------- dettaglio ---------- */
function openDetail(t) {
  const actions = el('div', { class: 'row' },
    el('button', { class: 'btn primary', type: 'button', onclick: () => postcard(t) }, 'Manda a un amico'),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => { showView('map'); closeSheet(); map.setView([t.lat, t.lon], 16); } }, 'Sulla mappa'),
    el('button', { class: 'btn danger push', type: 'button', onclick: () => askDelete(t, actions) }, 'Elimina'));
  openSheet(el('div', { class: 'detail' },
    t.photo ? el('img', { class: 'photo', src: photoURL(t), alt: '' }) : null,
    el('p', { class: 'meta', text: `${fmtDate(t.created)}, ore ${fmtTime(t.created)}` }),
    el('blockquote', { text: t.text }),
    el('p', { class: 'muted', text: placeLine(t) }),
    actions));
}
function askDelete(t, actions) {
  actions.replaceChildren(
    el('span', { class: 'muted', text: 'Eliminare per sempre questo pensiero?' }),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => openDetail(t) }, 'No'),
    el('button', { class: 'btn primary', type: 'button', onclick: async () => {
      if (window.HTDrive) window.HTDrive.forget(t);
      await dbDel(t.id).catch(() => {});
      thoughts = thoughts.filter(x => x.id !== t.id); dropURL(t.id);
      closeSheet(); renderPins(); renderList(); toast('Eliminato.');
      driveAuto();
    } }, 'Sì, elimina'));
}

/* ---------- cartolina ---------- */
function wrap(g, text, maxW) {
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const test = line ? line + ' ' + w : w;
      if (g.measureText(test).width > maxW && line) { out.push(line); line = w; } else line = test;
    }
    out.push(line);
  }
  return out;
}
/* l'orma di Waander Steps disegnata sul canvas: stessa geometria del logo, in un quadrato di 100 */
function drawFoot(g, cx, cy, size, rot, fill, toes) {
  g.save(); g.translate(cx, cy); g.rotate((rot - 10) * Math.PI / 180); g.scale(size / 100, size / 100); g.translate(-50, -50);
  g.fillStyle = fill;
  g.beginPath(); g.moveTo(44, 10); g.lineTo(56, 10); g.arc(56, 32, 22, -Math.PI / 2, Math.PI / 2); g.lineTo(44, 54); g.arc(44, 32, 22, Math.PI / 2, Math.PI * 1.5); g.fill();
  g.beginPath(); g.moveTo(31, 46); g.lineTo(23, 60); g.lineTo(42, 51); g.closePath(); g.fill();
  g.beginPath(); g.ellipse(52, 80, 14, 12, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = toes;
  for (const [x, y, r] of [[34, 33, 4.6], [43.5, 28.5, 5.1], [53.5, 26.5, 5.6], [64.5, 28, 6.4]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
  g.restore();
}
/* testo lungo un arco: in alto si legge da sinistra a destra, in basso anche (lettere girate verso l'esterno) */
function arcText(g, text, cx, cy, r, top, spacing) {
  const chars = [...text], widths = chars.map(ch => g.measureText(ch).width + spacing);
  const total = widths.reduce((a, b) => a + b, 0) - spacing;
  let a = (top ? -Math.PI / 2 : Math.PI / 2) + (top ? -1 : 1) * total / r / 2;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  chars.forEach((ch, k) => {
    const half = (widths[k] - spacing) / 2 / r;
    a += top ? half : -half;
    g.save(); g.translate(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.rotate(top ? a + Math.PI / 2 : a - Math.PI / 2); g.fillText(ch, 0, 0); g.restore();
    a += top ? half + spacing / r : -(half + spacing / r);
  });
  g.textBaseline = 'alphabetic';
}
const MONTHS = ['GEN', 'FEB', 'MAR', 'APR', 'MAG', 'GIU', 'LUG', 'AGO', 'SET', 'OTT', 'NOV', 'DIC'];
const coordParts = t => [
  `${Math.abs(t.lat).toFixed(5).replace('.', ',')}° ${t.lat >= 0 ? 'N' : 'S'}`,
  `${Math.abs(t.lon).toFixed(5).replace('.', ',')}° ${t.lon >= 0 ? 'E' : 'O'}`
];

async function postcard(t) {
  openSheet(el('div', { class: 'detail' }, el('p', { class: 'muted', text: 'Preparo la cartolina…' })), { tall: true });
  try { await Promise.all([document.fonts.load('700 56px Caveat'), document.fonts.load('600 24px "Instrument Sans"'), document.fonts.load('40px "Special Elite"')]); } catch { /* font di sistema */ }
  const W = 1600, H = 1080, INK = '#1d2a26', DEEP = '#0b5e4a', GREEN = '#00bd8c', ORANGE = '#fc6400', PAPER = '#fbf7ee';
  const TYPE = '"Special Elite", "Courier New", monospace', SANS = '"Instrument Sans", sans-serif';
  const c = el('canvas', { width: W, height: H }), g = c.getContext('2d');
  let seed = [...t.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) || 7;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const d = new Date(t.created);

  // carta, con una grana leggera
  g.fillStyle = PAPER; g.fillRect(0, 0, W, H);
  for (let k = 0; k < 9000; k++) { g.fillStyle = rnd() < 0.5 ? 'rgba(120,100,60,.05)' : 'rgba(255,255,255,.35)'; g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 1 + rnd() * 2); }

  // fronte: la foto, o la quota disegnata con l'orma
  const P = { x: 56, y: 56, w: 820, h: H - 112 };
  if (t.photo) {
    const img = await loadImg(t.photo);
    const s = Math.max(P.w / img.naturalWidth, P.h / img.naturalHeight);
    const sw = P.w / s, sh = P.h / s;
    g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, P.x, P.y, P.w, P.h);
  } else {
    g.fillStyle = DEEP; g.fillRect(P.x, P.y, P.w, P.h);
    g.save(); g.beginPath(); g.rect(P.x, P.y, P.w, P.h); g.clip();
    const cx = P.x + P.w / 2, cy = P.y + P.h / 2 - 30;
    g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = 2;
    for (let k = 1; k <= 10; k++) {
      g.beginPath();
      for (let a = 0; a <= 72; a++) {
        const th = a / 72 * Math.PI * 2, rr = k * 46 * (1 + 0.12 * Math.sin(th * 3 + k) + 0.06 * Math.cos(th * 5 - k));
        const x = cx + Math.cos(th) * rr * 1.15, y = cy + Math.sin(th) * rr * 0.9;
        a ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.closePath(); g.stroke();
    }
    g.restore();
    drawFoot(g, cx, cy, 190, -8, '#ffffff', ORANGE);
    if (t.alt != null) { g.fillStyle = '#ffffff'; g.font = `700 64px ${SANS}`; g.textAlign = 'center'; g.fillText(`${t.alt.toLocaleString('it-IT')} m`, cx, P.y + P.h - 90); g.textAlign = 'left'; }
  }

  // la linea di mezzo, con la scritta stampata in verticale come sulle cartoline vere
  g.strokeStyle = 'rgba(29,42,38,.22)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(918, 120); g.lineTo(918, H - 120); g.stroke();
  g.save(); g.translate(904, H / 2); g.rotate(-Math.PI / 2);
  g.fillStyle = 'rgba(29,42,38,.55)'; g.font = `600 17px ${SANS}`; g.textAlign = 'center';
  if ('letterSpacing' in g) g.letterSpacing = '4px';
  g.fillText('WAANDER STEPS · UN PENSIERO PER OGNI PASSO', 0, 0);
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  g.restore();

  // francobollo: carta dentellata, verde waander, l'orma e la quota come valore
  {
    const SW = 232, SH = 282, pad = 16, st = el('canvas', { width: SW, height: SH }), s = st.getContext('2d');
    s.fillStyle = '#ffffff'; s.fillRect(0, 0, SW, SH);
    s.globalCompositeOperation = 'destination-out';
    const step = 19.5, rr = 6.5;
    for (let x = step / 2; x < SW; x += step) for (const y of [0, SH]) { s.beginPath(); s.arc(x, y, rr, 0, 7); s.fill(); }
    for (let y = step / 2; y < SH; y += step) for (const x of [0, SW]) { s.beginPath(); s.arc(x, y, rr, 0, 7); s.fill(); }
    s.globalCompositeOperation = 'source-over';
    const I = { x: pad, y: pad, w: SW - pad * 2, h: SH - pad * 2 };
    s.fillStyle = GREEN; s.fillRect(I.x, I.y, I.w, I.h);
    s.save(); s.beginPath(); s.rect(I.x, I.y, I.w, I.h); s.clip();
    s.strokeStyle = 'rgba(255,255,255,.12)'; s.lineWidth = 2;
    for (let k = -SH; k < SW; k += 9) { s.beginPath(); s.moveTo(k, I.y + I.h); s.lineTo(k + I.h, I.y); s.stroke(); }
    s.restore();
    s.strokeStyle = 'rgba(255,255,255,.8)'; s.lineWidth = 2; s.strokeRect(I.x + 7, I.y + 7, I.w - 14, I.h - 14);
    drawFoot(s, SW / 2, I.y + 108, 132, -6, '#ffffff', ORANGE);
    s.fillStyle = '#ffffff'; s.textAlign = 'center';
    let country = 'ITALIA';
    try { if (t.country && t.country !== 'IT') country = new Intl.DisplayNames(['it'], { type: 'region' }).of(t.country).toUpperCase(); } catch { /* resta Italia */ }
    s.font = `700 16px ${SANS}`; if ('letterSpacing' in s) s.letterSpacing = '4px';
    s.fillText(country, SW / 2, I.y + 30);
    if ('letterSpacing' in s) s.letterSpacing = '0px';
    s.font = `700 30px ${SANS}`;
    s.fillText(t.alt != null ? `${t.alt.toLocaleString('it-IT')} m` : (t.country || 'IT'), SW / 2, I.y + I.h - 22);
    g.save(); g.translate(1424, 206); g.rotate(2.5 * Math.PI / 180);
    g.shadowColor = 'rgba(40,30,10,.28)'; g.shadowBlur = 10; g.shadowOffsetX = 2; g.shadowOffsetY = 4;
    g.drawImage(st, -SW / 2, -SH / 2);
    g.restore();
  }

  // annullo: doppio cerchio, luogo e nome lungo il bordo, data al centro, onde; inchiostro irregolare
  {
    const AW = 620, AH = 300, R = 104, CX = 150, CY = 150, ink = el('canvas', { width: AW, height: AH }), a = ink.getContext('2d');
    a.strokeStyle = DEEP; a.fillStyle = DEEP;
    a.lineWidth = 5; a.beginPath(); a.arc(CX, CY, R, 0, 7); a.stroke();
    a.lineWidth = 2.5; a.beginPath(); a.arc(CX, CY, R - 30, 0, 7); a.stroke();
    let place = (t.place || 'Waander Steps').toUpperCase(), fs = 23;
    a.font = `700 ${fs}px ${SANS}`;
    while (a.measureText(place).width + place.length * 3 > Math.PI * (R - 15) * 0.95 && fs > 13) { fs--; a.font = `700 ${fs}px ${SANS}`; }
    arcText(a, place, CX, CY, R - 15, true, 3);
    a.font = `700 17px ${SANS}`;
    arcText(a, `${Math.abs(t.lat).toFixed(2).replace('.', ',')} ${t.lat >= 0 ? 'N' : 'S'} · ${Math.abs(t.lon).toFixed(2).replace('.', ',')} ${t.lon >= 0 ? 'E' : 'O'}`, CX, CY, R - 15, false, 3);
    for (const x of [CX - R + 22, CX + R - 22]) { a.beginPath(); a.arc(x, CY, 3.5, 0, 7); a.fill(); }
    // al centro, come nei timbri veri: giorno e mese grandi, anno e ora sotto, tutto dentro il cerchio interno
    const fitFont = (txt, px, maxW) => { let f = px; a.font = `400 ${f}px ${TYPE}`; while (a.measureText(txt).width > maxW && f > 12) { f--; a.font = `400 ${f}px ${TYPE}`; } };
    a.textAlign = 'center';
    const dm = `${pad(d.getDate())} ${MONTHS[d.getMonth()]}`, yt = `${d.getFullYear()} · ${pad(d.getHours())}.${pad(d.getMinutes())}`;
    fitFont(dm, 34, 112); a.fillText(dm, CX, CY + 12);
    a.lineWidth = 2; a.beginPath(); a.moveTo(CX - 50, CY + 24); a.lineTo(CX + 50, CY + 24); a.stroke();
    fitFont(yt, 18, 112); a.fillText(yt, CX, CY + 46);
    drawFoot(a, CX, CY - 38, 34, 0, DEEP, PAPER);
    a.lineWidth = 4; a.lineCap = 'round';
    for (let k = 0; k < 5; k++) {
      a.beginPath();
      for (let x = CX + R + 14; x <= AW - 10; x += 3) {
        const y = CY - 64 + k * 32 + Math.sin((x - CX) / 17) * 7;
        x === CX + R + 14 ? a.moveTo(x, y) : a.lineTo(x, y);
      }
      a.stroke();
    }
    // l'inchiostro non prende dappertutto
    a.globalCompositeOperation = 'destination-out';
    for (let k = 0; k < 2600; k++) { a.globalAlpha = 0.25 + rnd() * 0.75; a.beginPath(); a.arc(rnd() * AW, rnd() * AH, 0.6 + rnd() * 2.2, 0, 7); a.fill(); }
    a.globalAlpha = 0.5;
    for (let k = 0; k < 6; k++) { a.beginPath(); a.arc(rnd() * AW, rnd() * AH, 10 + rnd() * 26, 0, 7); a.fill(); }
    a.globalAlpha = 1; a.globalCompositeOperation = 'source-over';
    g.save(); g.translate(1150, 330); g.rotate(-9 * Math.PI / 180); g.globalAlpha = 0.86; g.globalCompositeOperation = 'multiply';
    g.drawImage(ink, -CX, -CY);
    g.restore();
  }

  // il pensiero, scritto a mano su righe leggere
  const T = { x: 958, y: 540, w: 586, bottom: 790 };
  let size = 54, lines, lh;
  do { g.font = `700 ${size}px Caveat, cursive`; lines = wrap(g, t.text, T.w); lh = Math.round(size * 1.15); size -= 3; }
  while (T.y + (lines.length - 1) * lh > T.bottom && size > 28);
  g.strokeStyle = 'rgba(29,42,38,.12)'; g.lineWidth = 2;
  for (let y = T.y + 12; y <= T.bottom + 14; y += lh) { g.beginPath(); g.moveTo(T.x, y); g.lineTo(T.x + T.w, y); g.stroke(); }
  g.fillStyle = INK; g.textAlign = 'left';
  lines.forEach((ln, k) => g.fillText(ln, T.x, T.y + k * lh));

  // l'indirizzo: le coordinate, scritte a macchina, sono il cuore della cartolina
  const A = { x: 958, w: 586 };
  const [la, lo] = coordParts(t);
  g.strokeStyle = 'rgba(29,42,38,.45)'; g.lineWidth = 2;
  for (const y of [912, 966, 1012]) { g.beginPath(); g.moveTo(A.x, y); g.lineTo(A.x + A.w, y); g.stroke(); }
  g.fillStyle = 'rgba(29,42,38,.55)'; g.font = `700 15px ${SANS}`;
  if ('letterSpacing' in g) g.letterSpacing = '3px';
  g.fillText('QUI', A.x, 852);
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  g.fillStyle = INK; g.font = `400 44px ${TYPE}`;
  g.fillText(la, A.x, 902);
  g.textAlign = 'right'; g.fillText(lo, A.x + A.w, 902); g.textAlign = 'left';
  g.font = `400 27px ${TYPE}`;
  const where = [t.place, t.alt != null ? `${t.alt.toLocaleString('it-IT')} m s.l.m.` : null].filter(Boolean).join(' · ');
  g.fillText(where || 'un posto senza nome', A.x, 956);
  g.fillStyle = 'rgba(29,42,38,.7)'; g.font = `400 22px ${TYPE}`;
  g.fillText(`${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}  ${pad(d.getHours())}.${pad(d.getMinutes())}`, A.x, 1003);
  g.textAlign = 'right'; g.fillText('waander.it', A.x + A.w, 1003); g.textAlign = 'left';

  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
  const name = `cartolina-${t.created.slice(0, 10)}.jpg`;
  const fileObj = new File([blob], name, { type: 'image/jpeg' });
  const u = URL.createObjectURL(blob);
  const canShare = navigator.canShare && navigator.canShare({ files: [fileObj] });
  openSheet(el('div', { class: 'detail' },
    el('img', { class: 'card-img', src: u, alt: 'Cartolina del pensiero' }),
    el('div', { class: 'row' },
      canShare ? el('button', { class: 'btn primary', type: 'button', onclick: async () => {
        try { await navigator.share({ files: [fileObj], title: APP }); } catch { /* annullato */ }
      } }, 'Spedisci') : null,
      el('button', { class: 'btn ghost', type: 'button', onclick: () => download(blob, name) }, 'Salva immagine'),
      el('button', { class: 'btn ghost push', type: 'button', onclick: () => openDetail(t) }, 'Indietro'))),
    { tall: true, onClose: () => URL.revokeObjectURL(u) });
}

/* ---------- elenco ---------- */
function renderList() {
  const q = $('#q').value.trim().toLowerCase();
  const arr = thoughts
    .filter(t => !q || `${t.text} ${t.place || ''}`.toLowerCase().includes(q))
    .sort((a, b) => b.created.localeCompare(a.created));
  const box = $('#items');
  if (!arr.length) {
    box.replaceChildren(el('p', { class: 'empty', text: thoughts.length
      ? 'Nessun pensiero con queste parole.'
      : 'Ancora nessun pensiero. Il primo lo lasci dal pulsante rosso, nel punto in cui sei.' }));
    return;
  }
  box.replaceChildren(...arr.map(t => el('button', { class: 'item', type: 'button', onclick: () => openDetail(t) },
    t.photo ? el('img', { src: photoURL(t), alt: '', loading: 'lazy' }) : el('span', { class: 'nophoto' }),
    el('span', {},
      el('span', { class: 'date', text: fmtDate(t.created) + (t.place ? ` · ${t.place}` : '') }),
      el('span', { class: 'txt', text: t.text })))));
}
$('#q').addEventListener('input', renderList);

function showView(v) {
  const list = v === 'list';
  $('#list').hidden = !list;
  $('#tabMap').classList.toggle('on', !list); $('#tabMap').setAttribute('aria-selected', String(!list));
  $('#tabList').classList.toggle('on', list); $('#tabList').setAttribute('aria-selected', String(list));
  $('#locBtn').hidden = list;
  $('#allBtn').hidden = list;
  if (!list) setTimeout(() => map.invalidateSize(), 0);
}
$('#tabMap').addEventListener('click', () => showView('map'));
$('#tabList').addEventListener('click', () => { renderList(); showView('list'); });

/* ---------- ritorno al luogo ---------- */
function checkReturn(c) {
  const here = { lat: c.latitude, lon: c.longitude }, now = Date.now();
  const near = thoughts
    .map(t => ({ t, d: dist(here, t) }))
    .filter(x => x.d <= NEAR_M && now - new Date(x.t.created).getTime() >= MIN_AGE_DAYS * 864e5)
    .sort((a, b) => a.d - b.d);
  const b = $('#returnBanner');
  if (!near.length) { b.hidden = true; return; }
  const { t, d } = near[0];
  b.replaceChildren(
    el('button', { class: 'rb-open', type: 'button', onclick: () => { b.hidden = true; openDetail(t); } },
      el('strong', { text: `Eri qui il ${fmtDate(t.created)}` }),
      el('span', { text: `a ${Math.round(d)} m · ${snippet(t.text)}` }),
      near.length > 1 ? el('span', { text: `e altri ${near.length - 1} pensieri qui intorno` }) : null),
    el('button', { class: 'x', type: 'button', 'aria-label': 'Chiudi', onclick: () => { b.hidden = true; } }, '×'));
  b.hidden = false;
}
async function goToMe(quiet) {
  try {
    const c = await locate();
    showMe(c); map.setView([c.latitude, c.longitude], Math.max(map.getZoom(), 15));
    checkReturn(c);
  } catch { if (!quiet) toast('Posizione non disponibile'); }
}
$('#locBtn').addEventListener('click', () => goToMe(false));
$('#allBtn').addEventListener('click', showAll);
$('#addBtn').addEventListener('click', compose);

/* ---------- menu, esportazione, backup ---------- */
function download(blob, name) {
  const u = URL.createObjectURL(blob);
  const a = el('a', { href: u, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 5000);
}
/* ---------- esporta tutto: ZIP con atlante, foto, KML e dati per il ripristino ---------- */
let zipLib = null;
function loadZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  return zipLib || (zipLib = new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
    sc.onload = () => res(window.JSZip);
    sc.onerror = () => { zipLib = null; sc.remove(); rej(new Error('zip')); };
    document.head.append(sc);
  }));
}
const DATA_FILE = 'dati-waander-steps.json';
async function exportAll(btn) {
  if (!thoughts.length) { toast('Ancora nessuna orma da esportare'); return; }
  const label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparo lo ZIP…';
  try {
    const JSZip = await loadZip(), B = window.HTBook, zip = new JSZip(), used = new Set(), names = new Map();
    for (const t of thoughts) {
      if (!t.photo) continue;
      let n = B.fileBase(t), k = 2;
      while (used.has(n)) n = `${B.fileBase(t)} (${k++})`;
      used.add(n); names.set(t.id, `foto/${n}.jpg`);
      zip.file(`foto/${n}.jpg`, t.photo);
    }
    zip.file('Atlante delle mie orme.html', B.atlasHTML(thoughts, t => names.has(t.id) ? names.get(t.id).split('/').map(encodeURIComponent).join('/') : null));
    zip.file('Le mie orme.kml', B.kml(thoughts));
    zip.file(DATA_FILE, JSON.stringify({ app: APP, version: 2, exported: new Date().toISOString(),
      thoughts: thoughts.map(t => ({ id: t.id, created: t.created, text: t.text, lat: t.lat, lon: t.lon, alt: t.alt ?? null, altGps: t.altGps ?? null,
        acc: t.acc ?? null, place: t.place ?? null, country: t.country ?? null, photoFile: names.get(t.id) || null })) }, null, 1));
    zip.file('Leggimi.txt', 'Le mie orme, esportate da Waander Steps.\n\nApri «Atlante delle mie orme.html» nel browser: mappa, orme e foto insieme.\nLe foto sono nella cartella «foto». «Le mie orme.kml» si apre in Google Earth e Google My Maps.\nPer rimettere tutto nell\'app: Menu → Ripristina, e scegli questo ZIP.\n');
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const name = `waander-steps-${new Date().toISOString().slice(0, 10)}.zip`;
    const file = new File([blob], name, { type: 'application/zip' });
    const phone = matchMedia('(pointer:coarse)').matches;
    if (phone && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Le mie orme' }); } catch { /* annullato */ }
    } else download(blob, name);
  } catch { toast('Non riesco a preparare lo ZIP: serve la rete la prima volta'); }
  btn.disabled = false; btn.textContent = label;
}
const okThought = raw => raw && typeof raw.id === 'string' && isFinite(raw.lat) && isFinite(raw.lon) && typeof raw.text === 'string' && typeof raw.created === 'string';
const clean = raw => ({ id: raw.id, created: raw.created, text: raw.text, lat: +raw.lat, lon: +raw.lon, alt: raw.alt ?? null, altGps: raw.altGps ?? null,
  acc: raw.acc ?? null, place: raw.place ?? null, country: raw.country ?? null, enriched: raw.place != null,
  fileId: raw.fileId ?? null, photoFileId: raw.photoFileId ?? null, photoName: raw.photoName ?? null, synced: false });
$('#imp').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    let n = 0;
    if (/\.zip$/i.test(f.name) || f.type.includes('zip')) {
      const JSZip = await loadZip(), zip = await JSZip.loadAsync(f);
      const entry = zip.file(DATA_FILE) || zip.file('dati-waander-orme.json'); if (!entry) throw new Error('nodata');
      const data = JSON.parse(await entry.async('string'));
      for (const raw of data.thoughts || []) {
        if (!okThought(raw)) continue;
        const pf = raw.photoFile && zip.file(raw.photoFile);
        const t = clean(raw);
        t.photo = pf ? new Blob([await pf.async('arraybuffer')], { type: 'image/jpeg' }) : null;
        await dbPut(t); n++;
      }
    } else {
      const data = JSON.parse(await f.text());
      for (const raw of data.thoughts || []) {
        if (!okThought(raw)) continue;
        const t = clean(raw);
        t.photo = typeof raw.photo === 'string' && raw.photo.startsWith('data:image/') ? await (await fetch(raw.photo)).blob() : null;
        await dbPut(t); n++;
      }
    }
    for (const id of urls.keys()) dropURL(id);
    thoughts = await dbAll(); renderPins(); renderList(); closeSheet();
    toast(`Ripristinati ${n} pensieri`);
    driveAuto();
  } catch { toast('Questo file non sembra un\'esportazione di Waander Steps'); }
});
function openMenu() {
  openSheet(el('div', {},
    el('h2', { text: APP }),
    el('p', { class: 'muted', text: `${thoughts.length} ${thoughts.length === 1 ? 'pensiero' : 'pensieri'} su questo dispositivo.` }),
    window.HTDrive ? window.HTDrive.menuNode() : null,
    el('button', { class: 'btn ghost wide', type: 'button', onclick: e => exportAll(e.currentTarget) }, 'Esporta tutto (ZIP con atlante e foto)'),
    el('button', { class: 'btn ghost wide', type: 'button', onclick: () => $('#imp').click() }, 'Ripristina da uno ZIP o da un backup'),
    el('p', { class: 'muted', style: 'margin-top:14px', text: 'Mappe © OpenStreetMap. Luoghi: Nominatim. Quote: Open-Meteo.' })));
}
$('#menuBtn').addEventListener('click', openMenu);

/* ---------- la scheda dell'app, dal logo ---------- */
function openAbout() {
  const cfg = window.HT_CONFIG || {};
  const donate = typeof cfg.donateUrl === 'string' && /^https:\/\//.test(cfg.donateUrl) ? cfg.donateUrl : null;
  openSheet(el('div', { class: 'about' },
    el('div', { class: 'about-head' },
      el('img', { src: 'icon-192.png', alt: '', width: 72, height: 72 }),
      el('div', {}, el('h2', { text: APP }), el('p', { class: 'tag', text: 'Un pensiero per ogni passo.' }))),
    el('p', { text: 'Lasci una riga e una foto nel punto in cui sei. Quando ripassi di lì, l\'app te li ricorda; e tutte le tue orme finiscono in un diario per ogni anno, «Le mie orme», nel tuo Google Drive.' }),
    el('p', { text: 'È gratuita, senza pubblicità e senza account da creare. I pensieri non passano da nessun server: stanno nel tuo telefono e nel tuo Drive, e restano tuoi anche senza l\'app.' }),
    donate ? el('div', { class: 'give' },
      el('p', { text: 'Se ti fa compagnia nei tuoi cammini, puoi sostenerla con una piccola donazione.' }),
      el('a', { class: 'btn primary', href: donate, target: '_blank', rel: 'noopener' }, 'Offri un caffè')) : null,
    el('p', { class: 'muted' }, 'Nasce da ', el('a', { href: 'https://waander.it', target: '_blank', rel: 'noopener' }, 'waander.it'), ', esplorazioni e cammini a piedi.'),
    el('p', { class: 'muted', text: 'Versione 0.9 · dicembre 2026 · Mappe © OpenStreetMap, OpenTopoMap, Esri.' })));
}
$('#brandBtn').addEventListener('click', openAbout);

/* ---------- avvio ---------- */
(async () => {
  try { thoughts = await dbAll(); } catch { toast('Archivio non disponibile in questo browser'); }
  renderPins(); renderList();
  window.HT = {
    el, toast, closeSheet, fmtTime, fmtDate,
    thoughts: () => thoughts,
    save: t => dbPut(t),
    add: async t => { await dbPut(t); thoughts.push(t); },
    remove: async t => { await dbDel(t.id); thoughts = thoughts.filter(x => x.id !== t.id); dropURL(t.id); },
    refresh: () => { renderPins(); renderList(); },
    reopenMenu: () => { if (!sheet.hidden) openMenu(); }
  };
  if (window.HTDrive) window.HTDrive.init();
  if (thoughts.length) map.fitBounds(L.latLngBounds(thoughts.map(t => [t.lat, t.lon])).pad(0.3), { maxZoom: 15 });
  for (const t of thoughts) if (!t.enriched) enrichQueue.push(t);
  runEnrich();
  goToMe(true);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
})();
