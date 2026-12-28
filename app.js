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
// una data rovinata non deve mai fermare l'app: al suo posto niente
const okDate = d => { const x = new Date(d); return isNaN(x) ? null : x; };
const fmtDate = d => { const x = okDate(d); return x ? dateFmt.format(x) : ''; };
const monthFmt = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' });
const fmtMonth = d => { const x = okDate(d); if (!x) return ''; const m = monthFmt.format(x); return m.charAt(0).toUpperCase() + m.slice(1); };
const fmtTime = d => { const x = okDate(d); return x ? timeFmt.format(x) : ''; };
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

let thoughts = [];   // le mie orme
let friends = [];    // le orme ricevute dagli amici: stesso archivio, kind 'recv', id 'r:' + id originale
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
/* chiede posizioni nuove per qualche secondo e tiene la più precisa: la prima, appena acceso il telefono, può essere sbagliata di chilometri */
function locate() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('nogeo'));
    let best = null, done = false, id = null;
    const finish = () => {
      if (done) return; done = true;
      if (id != null) navigator.geolocation.clearWatch(id);
      best ? res(best) : rej(new Error('nofix'));
    };
    id = navigator.geolocation.watchPosition(p => {
      if (!best || p.coords.accuracy < best.accuracy) best = p.coords;
      if (best.accuracy <= 25) finish();
    }, e => { if (!best) { done = true; if (id != null) navigator.geolocation.clearWatch(id); rej(e); } },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    setTimeout(finish, 12000);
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

/* ---------- orme da mandare e ricevere: tutto viaggia nel link, dopo il # (non arriva a nessun server) ---------- */
const LINK_V = 1;
const b64u = s => { let b = ''; for (const x of new TextEncoder().encode(s)) b += String.fromCharCode(x); return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = s => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return new TextDecoder().decode(Uint8Array.from(b, c => c.charCodeAt(0))); };
const appUrl = () => location.origin + location.pathname.replace(/index\.html$/, '');
/* nelle orme ricevute gli indirizzi web non passano: nessuno può usare Steps come esca */
const NO_LINK = /\b(?:(?:https?|ftp):\/\/|www\.)\S+|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:it|com|net|org|eu|io|app|info|biz|me|co|ly|xyz|link|site|online|top|shop|club|live|click|ru|cn|de|fr|uk|es|ch|at|nl|be|pt|us|tk|ml|ga|cf|gq|to|cc|tv|gl|gd|page|dev|ai)\b(?:\/\S*)?/gi;
const unlink = s => String(s == null ? '' : s).replace(NO_LINK, '[link tolto]');
const noTags = s => String(s == null ? '' : s).replace(/<[^>]*>?/g, '');
const plain = (s, max) => unlink(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200d\u2060\ufeff\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);
const myName = () => (lsGet('myname') || '').trim();
function ormaLink(t, round) {
  const k = round ? 2 : 5;
  const p = { v: LINK_V, i: t.id, c: t.created, t: t.text, a: +t.lat.toFixed(k), o: +t.lon.toFixed(k),
    h: t.alt ?? null, p: t.place || null, r: t.region || null, k: t.country || null, n: myName() || null, x: round ? 1 : 0 };
  return `${appUrl()}#o=${b64u(JSON.stringify(p))}`;
}
/* legge l'orma dal link; null se non è un'orma valida. Niente di quello che arriva viene eseguito: solo testo, ripulito */
function readOrma(hash) {
  const m = /^#o=([A-Za-z0-9_-]{10,6000})$/.exec(hash || '');
  if (!m) return null;
  let p;
  try { p = JSON.parse(unb64u(m[1])); } catch { return null; }
  if (!p || typeof p !== 'object' || typeof p.v !== 'number' || p.v > LINK_V + 9) return null;
  const lat = Number(p.a), lon = Number(p.o), when = new Date(p.c);
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || isNaN(when)) return null;
  if (typeof p.i !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(p.i)) return null;
  const text = plain(p.t, MAX_CHARS);
  if (!text) return null;
  return {
    oid: p.i, created: when.toISOString(), text, lat, lon,
    alt: p.h != null && isFinite(p.h) && Math.abs(Number(p.h)) <= 9000 ? Math.round(Number(p.h)) : null,
    place: plain(noTags(p.p), 60) || null, region: plain(noTags(p.r), 60) || null,
    country: typeof p.k === 'string' && /^[A-Z]{2}$/.test(p.k) ? p.k : null,
    from: plain(noTags(p.n), 40) || '', rounded: !!p.x, link: `${appUrl()}#o=${m[1]}`
  };
}
const friendRecord = o => ({ id: 'r:' + o.oid, kind: 'recv', oid: o.oid, created: o.created, text: o.text, lat: o.lat, lon: o.lon,
  alt: o.alt, place: o.place, region: o.region, country: o.country, from: o.from, rounded: o.rounded, link: o.link,
  recv: new Date().toISOString(), photo: null, fileId: null, synced: false });
const whoOf = f => (f.alias || f.from || '').trim();
const fromLine = f => whoOf(f) ? `da ${whoOf(f)}` : 'da un amico';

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

/* le orme degli amici: verdi, con le dita chiare */
const friendIcon = f => L.divIcon({
  className: 'foot friend',
  html: `<span class="disc"><svg viewBox="0 0 100 100" style="transform:rotate(${tilt(f.oid || f.id)}deg)">${BK.footSVG({ fill: BK.GREEN, toes: BK.CREAM })}</svg></span>`,
  iconSize: [44, 44], iconAnchor: [22, 22]
});
/* chi si vede sulla mappa e nell'elenco: tutte, solo le mie, solo quelle degli amici */
let who = 'all';
try { const w = localStorage.getItem('ht.who'); if (w === 'mine' || w === 'friends') who = w; } catch { /* nulla */ }
const visible = () => [...(who !== 'friends' ? thoughts : []), ...(who !== 'mine' ? friends : [])];
function renderWho() {
  const box = document.getElementById('who');
  if (!box) return;
  box.hidden = !friends.length;
  $('#list').classList.toggle('withwho', !!friends.length);
  for (const b of box.querySelectorAll('button')) { const on = b.dataset.w === who; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
}
function setWho(w) {
  who = w; try { localStorage.setItem('ht.who', w); } catch { /* nulla */ }
  renderPins(); renderList();
}
function renderPins() {
  pins.clearLayers();
  if (who !== 'friends') for (const t of thoughts) {
    L.marker([t.lat, t.lon], { icon: footIcon(t), title: snippet(t.text) })
      .on('click', () => openDetail(t)).addTo(pins);
  }
  if (who !== 'mine') for (const f of friends) {
    L.marker([f.lat, f.lon], { icon: friendIcon(f), title: `${fromLine(f)}: ${snippet(f.text)}` })
      .on('click', () => openFriend(f)).addTo(pins);
  }
  renderWho();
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
  const v = visible();
  if (!v.length) { toast(who === 'friends' ? 'Nessuna orma degli amici, per ora' : 'Ancora nessuna orma: la prima la lasci dal pulsante rosso'); return; }
  if (v.length === 1) map.setView([v[0].lat, v[0].lon], 15);
  else map.fitBounds(L.latLngBounds(v.map(t => [t.lat, t.lon])).pad(0.2), { maxZoom: 16 });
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
  const back = el('button', { class: 'linkbtn', type: 'button', hidden: true }, 'Torna al GPS');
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
      text: ta.value.trim(), photo, place: null, country: null, region: undefined, enriched: false,
      fileId: null, photoFileId: null, synced: false
    };
    try { await dbPut(t); } catch { toast('Salvataggio non riuscito'); save.disabled = false; return; }
    thoughts.push(t);
    closeSheet(); renderPins(); renderList();
    toast('Lasciata qui.');
    askPersist();
    driveAuto();
    enrichQueue.push(t); runEnrich();
    maybeInvite(thoughts.length);
  });

  const node = el('div', { class: 'compose' },
    el('h2', { text: 'Il tuo pensiero' }), status, back,
    el('div', { class: 'field' }, ta, count),
    prev,
    el('div', { class: 'row' }, file, pick, save));
  /* l'impronta resta ferma al centro della parte di mappa visibile: si sposta la mappa sotto di lei */
  const aim = $('#aim'), mapEl = $('#map');
  const visibleY = () => Math.max(40, Math.round((mapEl.clientHeight - sheet.offsetHeight) / 2));
  const aimLatLng = () => map.containerPointToLatLng([mapEl.clientWidth / 2, aimY]);
  /* un cartellino sopra l'orma: finché non si trascina la mappa, ricorda che l'orma si mette dove si vuole */
  const hint = el('div', { class: 'hint', 'aria-hidden': 'true' },
    el('span', { class: 'arr', text: '←' }), 'Trascina la mappa per spostare l\'orma', el('span', { class: 'arr', text: '→' }));
  document.body.append(hint);
  const placeAim = () => {
    aimY = visibleY();
    const top = mapEl.getBoundingClientRect().top + aimY;
    aim.style.top = top + 'px'; hint.style.top = Math.max(mapEl.getBoundingClientRect().top + 8, top - 96) + 'px';
  };
  const dropHint = () => { hint.classList.add('gone'); setTimeout(() => hint.remove(), 400); map.off('dragstart', dropHint); };
  map.on('dragstart', dropHint);
  /* un piccolo scarto della mappa, appena arriva il GPS: si vede che si muove */
  const nudge = () => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setTimeout(() => { if (alive) map.panBy([46, 0], { duration: 0.35 }); }, 500);
    setTimeout(() => { if (alive) map.panBy([-46, 0], { duration: 0.35 }); }, 950);
  };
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
    const rough = gps.accuracy > 150;
    status.textContent = d < 15
      ? (rough
        ? `Posizione approssimativa (±${gps.accuracy >= 1000 ? (gps.accuracy / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(gps.accuracy) + ' m'}). Se serve, trascina la mappa per spostare l'orma.`
        : `L'orma è dove sei (±${Math.round(gps.accuracy)} m). Per spostarla, trascina la mappa.`)
      : `Orma spostata di ${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1).replace('.', ',') + ' km'} dal GPS.`;
  };
  back.addEventListener('click', () => { if (gps) goTo(gps.latitude, gps.longitude, Math.max(map.getZoom(), 16)); });

  openSheet(node, { noScrim: true, onClose: () => {
    alive = false;
    aim.hidden = true; ro.disconnect(); map.off('move', onMove); map.off('dragstart', dropHint); hint.remove();
    if (photoUrl) URL.revokeObjectURL(photoUrl);
  } });
  placeAim(); aim.hidden = false; ro.observe(sheet); map.on('move', onMove);

  try {
    gps = await locate();
    if (!alive) return;
    pos = gps;
    showMe(gps);
    goTo(gps.latitude, gps.longitude, 17);
    onMove(); nudge();
  } catch {
    if (!alive) return;
    pos = { latitude: 0, longitude: 0, accuracy: null, altitude: null };
    status.textContent = 'Non trovo la posizione: trascina la mappa per spostare l\'orma.';
  }
  save.disabled = !canSave();
}

/* ---------- luogo e quota, quando c'è rete ---------- */
/* una cima, un passo, un rifugio o un lago con nome entro 400 m: in montagna dice il luogo meglio del comune */
async function nearbyFeature(lat, lon) {
  const q = `[out:json][timeout:8];(node(around:400,${lat},${lon})["natural"~"^(peak|saddle|volcano)$"]["name"];` +
    `node(around:400,${lat},${lon})["mountain_pass"="yes"]["name"];` +
    `nwr(around:400,${lat},${lon})["tourism"~"^(alpine_hut|wilderness_hut)$"]["name"];` +
    `nwr(around:250,${lat},${lon})["natural"="water"]["name"];);out center 12;`;
  try {
    const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!r.ok) return null;
    const els = ((await r.json()).elements || []).map(e => {
      const la = e.lat ?? (e.center && e.center.lat), lo = e.lon ?? (e.center && e.center.lon);
      const tg = e.tags || {};
      const rank = tg.natural === 'peak' || tg.natural === 'volcano' ? 0 : tg.mountain_pass === 'yes' || tg.natural === 'saddle' ? 1 : tg.tourism ? 2 : 3;
      return la == null ? null : { name: tg['name:it'] || tg.name, d: dist({ lat, lon }, { lat: la, lon: lo }), rank };
    }).filter(Boolean);
    if (!els.length) return null;
    els.sort((a, b) => (a.d + a.rank * 120) - (b.d + b.rank * 120));
    return els[0].name;
  } catch { return null; }
}
const enrichQueue = [];
let enriching = false;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function runEnrich() {
  if (enriching || !navigator.onLine) return;
  enriching = true;
  while (enrichQueue.length && navigator.onLine) {
    const t = enrichQueue.shift();
    if (!thoughts.includes(t)) continue;   // eliminata nel frattempo
    const la = t.lat.toFixed(4), lo = t.lon.toFixed(4);
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${la}&lon=${lo}&zoom=10&accept-language=it`);
      if (r.ok) {
        const j = await r.json(), a = j.address || {};
        const comune = a.city || a.town || a.village || a.municipality || a.hamlet || a.county || j.name || null;
        const near = await nearbyFeature(la, lo);
        if (!t.placeEdited) t.place = near || comune;
        t.country = a.country_code ? a.country_code.toUpperCase() : null;
        t.region = a.state || a.region || a.province || a.county || null;
        t.placeV = 2;
      }
    } catch { /* riprova più tardi */ }
    try {
      const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${la}&longitude=${lo}`);
      if (r.ok) {
        const j = await r.json();
        if (j.elevation && j.elevation.length && isFinite(j.elevation[0])) t.alt = Math.round(j.elevation[0]);
      }
    } catch { /* tiene la quota GPS */ }
    t.enriched = t.place != null;
    if (t.region === undefined) t.region = null;   // cercata almeno una volta
    t.synced = false; t.thumb = null;
    // se nel frattempo l'hai eliminata, non la si riscrive: prima tornava fuori
    if (thoughts.includes(t)) await dbPut(t).catch(() => {});
    renderList();
    await wait(1100);
  }
  enriching = false;
  driveAuto();
}
const driveAuto = () => { if (window.HTDrive) window.HTDrive.auto(); };
window.addEventListener('online', () => {
  for (const t of thoughts) if ((!t.enriched || t.region === undefined || (t.placeV !== 2 && !t.placeEdited)) && !enrichQueue.includes(t)) enrichQueue.push(t);
  runEnrich();
});

/* ---------- dettaglio ---------- */
function openDetail(t) {
  // i pulsanti restano sempre in vista, in fondo al foglio, anche con una foto alta o un testo lungo
  const actions = el('div', { class: 'row actions' },
    el('button', { class: 'btn primary', type: 'button', onclick: () => postcard(t) }, 'Manda a un amico'),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => { showView('map'); closeSheet(); map.setView([t.lat, t.lon], 16); } }, 'Sulla mappa'),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => editText(t, quote, actions) }, 'Correggi'),
    el('button', { class: 'btn danger push', type: 'button', onclick: () => askDelete(t, actions) }, 'Elimina'));
  const quote = el('blockquote', { text: t.text });
  openSheet(el('div', { class: 'detail' },
    t.photo ? el('img', { class: 'photo', src: photoURL(t), alt: '' }) : null,
    el('p', { class: 'meta', text: `${fmtDate(t.created)}, ore ${fmtTime(t.created)}` + (t.edited ? ' · corretto' : '') }),
    quote,
    el('p', { class: 'muted', text: placeLine(t) }),
    (cfgUrl('print3dUrl') && t.alt != null && t.alt >= 700)
      ? el('p', { class: 'small three-link' }, el('a', { href: `${cfgUrl('print3dUrl')}${cfgUrl('print3dUrl').includes('?') ? '&' : '?'}${new URLSearchParams({ luogo: t.place || '', lat: t.lat.toFixed(5), lon: t.lon.toFixed(5), quota: String(t.alt) })}`, target: '_blank', rel: 'noopener' }, 'Questa montagna in 3D →'))
      : null,
    actions));
}
/* correggere il testo: la correzione va nel Drive, nel nome dei file, nel diario e negli altri dispositivi */
function editText(t, quote, actions) {
  const ta = el('textarea', { class: 'edit', maxlength: MAX_CHARS, rows: 4 });
  ta.value = t.text;
  const pl = el('input', { class: 'edit place', type: 'text', maxlength: 60, placeholder: 'Nome del luogo' });
  pl.value = t.place || '';
  const count = el('span', { class: 'count', text: `${ta.value.length}/${MAX_CHARS}` });
  const ok = el('button', { class: 'btn primary', type: 'button' }, 'Salva');
  ta.addEventListener('input', () => { count.textContent = `${ta.value.length}/${MAX_CHARS}`; ok.disabled = !ta.value.trim(); });
  ok.addEventListener('click', async () => {
    const v = ta.value.trim(), np = pl.value.trim();
    const placeChanged = np && np !== (t.place || '');
    if (!v || (v === t.text && !placeChanged)) { openDetail(t); return; }
    if (placeChanged) { t.place = np; t.placeEdited = true; }
    t.text = v; t.edited = new Date().toISOString(); t.synced = false; t.thumb = null;
    try { await dbPut(t); } catch { toast('Salvataggio non riuscito'); return; }
    renderPins(); renderList(); openDetail(t); toast('Corretta.');
    driveAuto();
  });
  quote.replaceWith(el('div', { class: 'field' }, ta, count, el('label', { class: 'muted small', text: 'Luogo' }), pl));
  actions.replaceChildren(ok, el('button', { class: 'btn ghost', type: 'button', onclick: () => openDetail(t) }, 'Annulla'));
  ta.focus();
}
function askDelete(t, actions) {
  actions.replaceChildren(
    el('span', { class: 'muted', text: 'Eliminare questa orma?' }),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => openDetail(t) }, 'No'),
    el('button', { class: 'btn primary', type: 'button', onclick: async () => {
      if (window.HTDrive) window.HTDrive.forget(t);
      const qi = enrichQueue.indexOf(t); if (qi >= 0) enrichQueue.splice(qi, 1);
      await dbDel(t.id).catch(() => {});
      thoughts = thoughts.filter(x => x.id !== t.id); dropURL(t.id);
      closeSheet(); renderPins(); renderList(); toast('Eliminata.');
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
const coordParts = t => [   // un'orma mandata "solo la zona" non mostra decimali che non ha
  `${Math.abs(t.lat).toFixed(t.rounded ? 2 : 5).replace('.', ',')}° ${t.lat >= 0 ? 'N' : 'S'}`,
  `${Math.abs(t.lon).toFixed(t.rounded ? 2 : 5).replace('.', ',')}° ${t.lon >= 0 ? 'E' : 'O'}`
];

const CARD_V = 4;   // cambia quando cambia il disegno: le miniature vecchie si rifanno
const cardKey = t => [CARD_V, t.from || '', t.text, t.place || '', t.region || '', t.country || '', t.alt ?? '', t.photo ? t.photo.size : 0].join('|') + (t.kind === 'recv' ? (t.front ? '|m' : '|s') : '');
let fontsReady = null;
const loadFonts = () => fontsReady || (fontsReady = Promise.all([document.fonts.load('700 56px Caveat'), document.fonts.load('600 24px "Instrument Sans"'),
  document.fonts.load('700 24px "Instrument Sans"'), document.fonts.load('40px "Special Elite"')]).catch(() => {}));

/* il francobollo: carta dentellata, un paesaggio che dipende dal punto e dalla quota, la regione in alto, il logo con il nome e la quota come valore */
function drawStamp(t) {
  const SW = 240, SH = 300, PD = 15, GREEN = '#00bd8c', ORANGE = '#fc6400', DEEP = '#0b5e4a', SANS = '"Instrument Sans", sans-serif';
  const st = el('canvas', { width: SW, height: SH }), s = st.getContext('2d');
  s.fillStyle = '#ffffff'; s.fillRect(0, 0, SW, SH);
  s.globalCompositeOperation = 'destination-out';
  const step = 19.5, rr = 6.5;
  for (let x = step / 2; x < SW; x += step) for (const y of [0, SH]) { s.beginPath(); s.arc(x, y, rr, 0, 7); s.fill(); }
  for (let y = step / 2; y < SH; y += step) for (const x of [0, SW]) { s.beginPath(); s.arc(x, y, rr, 0, 7); s.fill(); }
  s.globalCompositeOperation = 'source-over';
  const I = { x: PD, y: PD, w: SW - PD * 2, h: SH - PD * 2 };
  // lo stesso posto dà sempre lo stesso paesaggio
  let sd = (Math.abs(Math.round(t.lat * 500) * 7919 + Math.round(t.lon * 500) * 104729) % 2147483646) + 1;
  const r = () => (sd = sd * 16807 % 2147483647) / 2147483647;
  const alt = t.alt ?? 400;
  s.save(); s.beginPath(); s.rect(I.x, I.y, I.w, I.h); s.clip();
  const sky = s.createLinearGradient(0, I.y, 0, I.y + I.h * 0.7);
  sky.addColorStop(0, GREEN); sky.addColorStop(1, '#a6ecd6');
  s.fillStyle = sky; s.fillRect(I.x, I.y, I.w, I.h);
  // sole
  // (il tratteggio da incisione sul cielo arriva dopo il sole, così passa anche sopra di lui)
  // un profilo di creste per spostamento del punto medio
  const ridge = (rough, amp) => {
    const n = 65, a = new Array(n).fill(0);
    a[0] = r(); a[n - 1] = r();
    for (let size = n - 1, k = 1; size > 1; size /= 2, k *= rough) {
      for (let i = size / 2; i < n; i += size) a[i] = (a[i - size / 2] + a[i + size / 2]) / 2 + (r() - 0.5) * k;
    }
    const lo = Math.min(...a), hi = Math.max(...a);
    return a.map(v => (v - lo) / (hi - lo || 1) * amp);
  };
  const layer = (base, prof, fill) => {
    s.beginPath(); s.moveTo(I.x, I.y + I.h);
    prof.forEach((v, i) => s.lineTo(I.x - 4 + i * (I.w + 8) / (prof.length - 1), base - v));
    s.lineTo(I.x + I.w, I.y + I.h); s.closePath(); s.fillStyle = fill; s.fill();
  };
  const sea = alt <= 25, high = alt >= 1800, hills = alt < 600;
  const A = sea ? [0, 0, 0] : hills ? [34, 24, 14] : high ? [112, 64, 28] : [86, 52, 24];
  const far = ridge(high ? 0.56 : 0.5, A[0]), mid = ridge(0.5, A[1]), front = ridge(0.45, A[2]);
  // il sole sta dove le creste lontane sono più basse, così non finisce dietro la cima
  let best = 16, bv = Infinity;
  for (let i = 12; i <= 52; i += 4) { const v = far[i - 4] + far[i] + far[i + 4]; if (v < bv) { bv = v; best = i; } }
  const sunX = I.x - 4 + best * (I.w + 8) / 64, sunY = sea ? I.y + 128 : I.y + 172 - A[0] * 0.55 - 30;
  s.fillStyle = ORANGE; s.beginPath(); s.arc(sunX, Math.max(I.y + 82, sunY), 22, 0, 7); s.fill();
  s.strokeStyle = 'rgba(255,255,255,.22)'; s.lineWidth = 1.2;
  for (let y = I.y + 2; y < I.y + I.h * 0.75; y += 4) { s.beginPath(); s.moveTo(I.x, y); s.lineTo(I.x + I.w, y); s.stroke(); }
  if (sea) {
    const hz = I.y + 168;
    s.fillStyle = '#119c7e'; s.fillRect(I.x, hz, I.w, I.h);
    s.strokeStyle = 'rgba(255,255,255,.35)'; s.lineWidth = 1.5;
    for (let y = hz + 7, k = 0; y < I.y + I.h - 60; y += 7 + k, k += 1.5) { s.beginPath(); for (let x = I.x; x <= I.x + I.w; x += 4) { const yy = y + Math.sin(x / (6 + k) + k) * 1.4; x === I.x ? s.moveTo(x, yy) : s.lineTo(x, yy); } s.stroke(); }
    layer(I.y + I.h - 52, ridge(0.4, 10), DEEP);
  } else {
    const fb = I.y + 172;
    layer(fb, far, '#45b290');
    if (high) {   // neve sulle cime più alte
      s.save(); s.beginPath(); s.moveTo(I.x, I.y + I.h);
      far.forEach((v, i) => s.lineTo(I.x - 4 + i * (I.w + 8) / (far.length - 1), fb - v));
      s.lineTo(I.x + I.w, I.y + I.h); s.closePath(); s.clip();
      s.fillStyle = '#ffffff'; s.fillRect(I.x, I.y, I.w, fb - A[0] * 0.58 - I.y);
      s.restore();
    }
    layer(I.y + 196, mid, '#128567');
    layer(I.y + I.h - 56, front, DEEP);
  }
  // tratteggio obliquo sulle creste vicine
  s.strokeStyle = 'rgba(0,0,0,.10)'; s.lineWidth = 1;
  for (let k = -I.h; k < I.w; k += 5) { s.beginPath(); s.moveTo(I.x + k, I.y + I.h); s.lineTo(I.x + k + 60, I.y + I.h - 60); s.stroke(); }
  s.restore();
  // la cornice bianca sottile, come nei francobolli stampati
  s.strokeStyle = 'rgba(255,255,255,.85)'; s.lineWidth = 1.6; s.strokeRect(I.x + 6, I.y + 6, I.w - 12, I.h - 12);
  // in alto la regione (o il paese) e, più piccolo, il paese
  let nation = null;
  try { if (t.country) nation = new Intl.DisplayNames(['it'], { type: 'region' }).of(t.country); } catch { /* nulla */ }
  if (!nation) nation = t.country ? t.country : 'Italia';
  const title = (t.region || nation).toUpperCase(), sub = t.region ? nation.toUpperCase() : null;
  const ls = v => { if ('letterSpacing' in s) s.letterSpacing = v; };
  s.fillStyle = '#ffffff'; s.textAlign = 'center';
  let fs = 19; ls('3px'); s.font = `700 ${fs}px ${SANS}`;
  while (s.measureText(title).width > I.w - 30 && fs > 11) { fs--; s.font = `700 ${fs}px ${SANS}`; }
  s.fillText(title, SW / 2 + 1.5, I.y + 34);
  if (sub) { ls('3px'); s.font = `600 11px ${SANS}`; s.fillText(sub, SW / 2 + 1.5, I.y + 52); }
  // in basso: il logo con il nome sotto, e la quota come valore del francobollo
  drawFoot(s, I.x + 62, I.y + I.h - 44, 40, -4, '#ffffff', ORANGE);
  ls('1.5px'); s.font = `700 10px ${SANS}`; s.fillText('WAANDER STEPS', I.x + 64, I.y + I.h - 14);
  ls('0px');
  if (t.alt != null) {
    s.textAlign = 'right'; s.font = `700 25px ${SANS}`;
    s.fillText(`${t.alt.toLocaleString('it-IT')}`, I.x + I.w - 14, I.y + I.h - 30);
    s.font = `600 12px ${SANS}`; ls('1px'); s.fillText('METRI', I.x + I.w - 14, I.y + I.h - 13); ls('0px');
  }
  return st;
}

/* disegna la cartolina intera e restituisce il canvas */
async function renderCard(t, opts = {}) {
  await loadFonts();
  // la firma di chi manda l'orma: quella scelta all'invio, o quella arrivata con l'orma ricevuta
  const sign = ((opts.from !== undefined ? opts.from : (t.kind === 'recv' ? t.from : '')) || '').trim();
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
  } else if (t.kind === 'recv') {
    // l'orma di un amico non porta la foto: al suo posto la mappa del luogo; senza rete il francobollo grande
    const front = await friendFront(t, P.w, P.h);
    if (front) g.drawImage(front, P.x, P.y, P.w, P.h);
    else {
      g.fillStyle = '#f1eadb'; g.fillRect(P.x, P.y, P.w, P.h);
      const st = drawStamp(t);
      g.save(); g.translate(P.x + P.w / 2, P.y + P.h / 2); g.rotate(-3 * Math.PI / 180);
      g.shadowColor = 'rgba(40,30,10,.3)'; g.shadowBlur = 16; g.shadowOffsetY = 6;
      g.drawImage(st, -st.width * 1.2, -st.height * 1.2, st.width * 2.4, st.height * 2.4);
      g.restore();
    }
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
  g.fillText('UN PENSIERO PER OGNI PASSO', 0, 0);
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  g.restore();

  // francobollo: un paesaggio inciso, diverso per ogni luogo, con la regione e la quota come valore
  {
    const st = drawStamp(t), SW = st.width, SH = st.height;
    g.save(); g.translate(1420, 212); g.rotate(2.5 * Math.PI / 180);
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
    for (let k = 0; k < 4; k++) {
      a.beginPath();
      for (let x = CX + R + 14; x <= AW - 10; x += 3) {
        const y = CY - 48 + k * 32 + Math.sin((x - CX) / 17) * 7;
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
    g.save(); g.translate(1150, 246); g.rotate(-6 * Math.PI / 180); g.globalAlpha = 0.86; g.globalCompositeOperation = 'multiply';
    g.drawImage(ink, -CX, -CY);
    g.restore();
  }

  // il pensiero, scritto a mano su righe leggere
  const T = { x: 958, y: 500, w: 586, bottom: sign ? 736 : 790 };
  let size = 54, lines, lh;
  do { g.font = `700 ${size}px Caveat, cursive`; lines = wrap(g, t.text, T.w); lh = Math.round(size * 1.15); size -= 3; }
  while (T.y + (lines.length - 1) * lh > T.bottom && size > 28);
  g.strokeStyle = 'rgba(29,42,38,.12)'; g.lineWidth = 2;
  for (let y = T.y + 12; y <= T.bottom + 14; y += lh) { g.beginPath(); g.moveTo(T.x, y); g.lineTo(T.x + T.w, y); g.stroke(); }
  g.fillStyle = INK; g.textAlign = 'left';
  lines.forEach((ln, k) => g.fillText(ln, T.x, T.y + k * lh));
  if (sign) {
    let fs = 46; g.font = `700 ${fs}px Caveat, cursive`;
    while (g.measureText('— ' + sign).width > T.w * 0.8 && fs > 28) { fs -= 2; g.font = `700 ${fs}px Caveat, cursive`; }
    g.fillStyle = DEEP; g.textAlign = 'right'; g.fillText('— ' + sign, T.x + T.w, 812); g.textAlign = 'left'; g.fillStyle = INK;
  }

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
  g.textAlign = 'right'; g.fillText('waander.it/steps', A.x + A.w, 1003); g.textAlign = 'left';

  return c;
}


/* la mappa sul fronte della cartolina di un amico: circa 11 km di larghezza, abbastanza per riconoscere valle, paesi e lago.
   Si disegna una volta sola, quando c'è rete, e poi resta salvata con l'orma */
const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const tileImg = src => new Promise((ok, ko) => {
  const i = new Image(); i.crossOrigin = 'anonymous';
  const tm = setTimeout(() => ko(new Error('lenta')), 8000);
  i.onload = () => { clearTimeout(tm); ok(i); }; i.onerror = () => { clearTimeout(tm); ko(new Error('tile')); };
  i.src = src;
});
async function mapFront(t, W, H) {
  if (!navigator.onLine) return null;
  const z = 12, S = 2, n = 2 ** z, lr = t.lat * Math.PI / 180;
  const px = (t.lon + 180) / 360 * n * 256, py = (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n * 256;
  const x0 = px - W / 2 / S, y0 = py - H / 2 / S;
  const c = el('canvas', { width: W, height: H }), g = c.getContext('2d');
  const jobs = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + H / S) / 256); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + W / S) / 256); tx++) {
      jobs.push(tileImg(TILE_URL(z, ((tx % n) + n) % n, ty)).then(img => g.drawImage(img, (tx * 256 - x0) * S, (ty * 256 - y0) * S, 256 * S, 256 * S)));
    }
  }
  try { g.fillStyle = '#e8efe6'; g.fillRect(0, 0, W, H); await Promise.all(jobs); g.getImageData(0, 0, 1, 1); }
  catch { return null; }
  // un velo di carta, il punto o la zona, la firma della mappa
  g.fillStyle = 'rgba(251,247,238,.16)'; g.fillRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2;
  if (t.rounded) {
    const r = 700 / (156543.03 * Math.cos(lr) / n / S);
    g.fillStyle = 'rgba(0,189,140,.2)'; g.strokeStyle = '#0b5e4a'; g.lineWidth = 5;
    g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill(); g.stroke();
  } else {
    g.fillStyle = '#ffffff'; g.strokeStyle = '#0b5e4a'; g.lineWidth = 7;
    g.beginPath(); g.arc(cx, cy, 52, 0, 7); g.fill(); g.stroke();
    drawFoot(g, cx, cy, 70, -8, '#00bd8c', '#fbf7ee');
  }
  g.font = '600 20px "Instrument Sans", sans-serif';
  const at = '© OpenStreetMap', aw = g.measureText(at).width;
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(W - aw - 24, H - 38, aw + 24, 38);
  g.fillStyle = '#1d2a26'; g.fillText(at, W - aw - 12, H - 12);
  return c;
}
async function friendFront(t, W, H) {
  if (t.front) { try { return await loadImg(t.front); } catch { t.front = null; } }
  const c = await mapFront(t, W, H);
  if (!c) return null;
  t.front = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
  if (friends.includes(t)) await dbPut(t).catch(() => {});
  return c;
}

/* una miniatura leggera della cartolina, per il diario: fatta una volta e tenuta finché il pensiero non cambia */
async function cardThumb(t) {
  const key = cardKey(t);
  if (t.thumb && t.thumbKey === key) return t.thumb;
  const c = await renderCard(t), w = 420, h = Math.round(c.height * w / c.width);
  const m = el('canvas', { width: w, height: h }), g = m.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, w, h);
  t.thumb = m.toDataURL('image/jpeg', 0.62); t.thumbKey = cardKey(t);   // dopo il disegno: la mappa può essere appena arrivata
  if (thoughts.includes(t) || friends.includes(t)) await dbPut(t).catch(() => {});
  return t.thumb;
}

/* mandare un'orma: la cartolina come immagine e, nel testo, il link che la contiene tutta */
const cardBlob = c => new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
async function copyLink(link) {
  try { await navigator.clipboard.writeText(link); toast('Link copiato'); return true; }
  catch { return false; }
}
function linkBox(link) {
  const i = el('input', { class: 'edit linkfield', type: 'text', readonly: true, 'aria-label': 'Link dell\'orma' });
  i.value = link;
  i.addEventListener('focus', () => i.select());
  return el('div', { class: 'field' }, el('p', { class: 'muted small', text: 'Tieni premuto per copiare il link:' }), i);
}
async function shareOrma({ blob, name, text, link, after }) {
  const file = blob ? new File([blob], name, { type: 'image/jpeg' }) : null;
  try {
    if (file && navigator.canShare && navigator.canShare({ files: [file], text })) { await navigator.share({ files: [file], text, title: APP }); return; }
    if (navigator.share) { await navigator.share({ text, title: APP }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  // la condivisione non c'è o non è riuscita: solo allora il link da copiare
  if (!(await copyLink(link)) && after) after.replaceChildren(linkBox(link));
}
/* la cartolina da sola, come una volta: un'immagine che si apre ovunque */
async function shareCard(blob, name) {
  const file = new File([blob], name, { type: 'image/jpeg' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: APP }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  download(blob, name);
  toast('Cartolina salvata: mandala come una foto');
}
const ormaText = (n, place, link) => `${n ? n + ' ti manda' : 'Ti mando'} un'orma${place ? ' da ' + place : ''}, un pensiero lasciato in quel luogo.\n${link}`;
async function postcard(t) {
  openSheet(el('div', { class: 'detail' }, el('p', { class: 'muted', text: 'Preparo la cartolina…' })), { tall: true });
  const nameIn = el('input', { class: 'edit place', type: 'text', maxlength: 40, placeholder: 'Il tuo nome', autocomplete: 'given-name', id: 'signIn' });
  nameIn.value = myName();
  const round = true;   // si parte sempre da "solo la zona": la posizione esatta è una scelta, ogni volta
  const exact = el('input', { type: 'radio', name: 'pos', id: 'posExact', checked: !round });
  const zone = el('input', { type: 'radio', name: 'pos', id: 'posZone', checked: round });
  const img = el('img', { class: 'card-img', alt: 'Cartolina del pensiero' });
  const after = el('div');
  let blob = null, u = null, drawn = null;
  // anche la cartolina rispetta la scelta: con "solo la zona" porta le coordinate arrotondate
  const draw = async () => {
    const sig = nameIn.value.trim(), z = zone.checked, key = sig + '|' + z;
    if (drawn === key && blob) return;
    drawn = key;
    const card = z ? { ...t, lat: +t.lat.toFixed(2), lon: +t.lon.toFixed(2), rounded: true } : t;
    blob = await cardBlob(await renderCard(card, { from: sig }));
    if (u) URL.revokeObjectURL(u);
    u = URL.createObjectURL(blob); img.src = u;
  };
  await draw();
  if (sheet.hidden) return;
  nameIn.addEventListener('change', draw);
  exact.addEventListener('change', draw); zone.addEventListener('change', draw);
  const keep = () => { const n = nameIn.value.trim().slice(0, 40); lsSet('myname', n); lsSet('round', zone.checked ? '1' : '0'); return n; };
  const fileName = `cartolina-${t.created.slice(0, 10)}.jpg`;
  openSheet(el('div', { class: 'detail send' },
    img,
    el('label', { for: 'signIn', class: 'muted small', text: 'Firma' }), nameIn,
    el('div', { class: 'choice', role: 'radiogroup', 'aria-label': 'Posizione' },
      el('label', {}, exact, ' Posizione esatta'),
      el('label', {}, zone, ' Solo la zona, circa 1 km')),
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', type: 'button', onclick: async () => { keep(); await draw(); await shareCard(blob, fileName); } }, 'Manda la cartolina'),
      el('button', { class: 'btn ghost', type: 'button', onclick: async () => {
        const n = keep(), link = ormaLink(t, zone.checked);
        await shareOrma({ text: ormaText(n, t.place, link), link, after });
      } }, 'Invia l\'orma')),
    el('p', { class: 'muted small', text: 'La cartolina è un\'immagine. L\'orma è un link da aggiungere sulla mappa.' }),
    after,
    el('div', { class: 'row' },
      el('button', { class: 'btn ghost', type: 'button', onclick: async () => { keep(); await draw(); download(blob, fileName); } }, 'Salva immagine'),
      el('button', { class: 'btn ghost push', type: 'button', onclick: () => openDetail(t) }, 'Indietro')),
    cardOffer(t)),
    { tall: true, onClose: () => { if (u) URL.revokeObjectURL(u); } });
}

/* ---------- le orme degli amici ---------- */
const friendCoords = f => f.rounded
  ? `${Math.abs(f.lat).toFixed(2)}° ${f.lat >= 0 ? 'N' : 'S'} · ${Math.abs(f.lon).toFixed(2)}° ${f.lon >= 0 ? 'E' : 'O'} (zona)`
  : coordStr(f);
const friendPlace = f => [f.place, f.alt != null ? `${f.alt.toLocaleString('it-IT')} m` : null, friendCoords(f)].filter(Boolean).join(' · ');
function openFriend(f) {
  const onMap = () => { showView('map'); closeSheet(); map.setView([f.lat, f.lon], f.rounded ? 13 : 16); };
  const img = el('img', { class: 'card-img', alt: 'Cartolina dell\'orma' });
  let u = null;
  const actions = el('div', { class: 'row actions' },
    el('button', { class: 'btn ghost', type: 'button', onclick: onMap }, 'Sulla mappa'),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => renameFriend(f, actions) }, 'Cambia nome'),
    el('button', { class: 'btn danger push', type: 'button', onclick: () => askDeleteFriend(f, actions) }, 'Elimina'));
  openSheet(el('div', { class: 'detail' },
    el('p', { class: 'from', text: `Un'orma ${fromLine(f)}` }),
    img,
    el('blockquote', { text: f.text }),
    el('p', { class: 'muted', text: `${fmtDate(f.created)} · ${friendPlace(f)}` }),
    el('p', { class: 'muted small', text: `Ricevuta il ${fmtDate(f.recv)}.` }),
    actions), { tall: true, onClose: () => { if (u) URL.revokeObjectURL(u); } });
  renderCard(f).then(cardBlob).then(b => { if (!img.isConnected) return; u = URL.createObjectURL(b); img.src = u; }).catch(() => img.remove());
}
/* il nome con cui la chiami tu: resta tuo, nel telefono e nel tuo Drive; la firma sulla cartolina resta quella dell'amico */
function renameFriend(f, actions) {
  const inp = el('input', { class: 'edit place', type: 'text', maxlength: 40, placeholder: f.from || 'Il nome di chi te l\'ha mandata', 'aria-label': 'Nome' });
  inp.value = f.alias || f.from || '';
  const save = async () => {
    const v = plain(noTags(inp.value), 40).trim();
    const alias = v && v !== f.from ? v : null;
    if ((f.alias || null) !== alias) {
      f.alias = alias; f.aliasDirty = true; f.synced = false;
      try { await dbPut(f); } catch { toast('Salvataggio non riuscito'); return; }
      renderPins(); renderList(); driveAuto();
    }
    openFriend(f);
  };
  actions.replaceChildren(
    el('div', { class: 'field', style: 'width:100%' }, el('label', { class: 'muted small', text: f.from ? `Firmata «${f.from}». Come la chiami tu? Lo vedi solo tu.` : 'Come la chiami tu? Lo vedi solo tu.' }), inp),
    el('button', { class: 'btn primary', type: 'button', onclick: save }, 'Salva'),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => openFriend(f) }, 'Annulla'));
  inp.focus();
}
function askDeleteFriend(f, actions) {
  actions.replaceChildren(
    el('span', { class: 'muted', text: 'Togliere questa orma dalle tue?' }),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => openFriend(f) }, 'No'),
    el('button', { class: 'btn primary', type: 'button', onclick: async () => {
      if (window.HTDrive) window.HTDrive.forget(f);
      await dbDel(f.id).catch(() => {});
      friends = friends.filter(x => x.id !== f.id);
      closeSheet(); renderPins(); renderList(); toast('Tolta.');
      driveAuto();
    } }, 'Sì, togli'));
}

/* l'archivio del browser: chiedere di proteggerlo da pulizie automatiche (Chrome decide da solo, senza chiedere nulla) */
async function askPersist() {
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); }
  catch { /* nulla */ }
}
/* l'invito a installare: alla prima orma e poi ogni 10, finché non è installata o finché non si dice basta */
function maybeInvite(n) {
  if (standalone() || lsGet('noInstall') === '1' || !(n === 1 || n % 10 === 0)) return;
  setTimeout(() => {
    if (!sheet.hidden) return;
    openSheet(el('div', { class: 'detail' },
      el('h3', { text: n === 1 ? 'La tua prima orma è nel telefono' : `${n} orme lasciate` }),
      el('p', { text: isIOS()
        ? 'Aggiungi Steps alla schermata Home: altrimenti in Safari, dopo settimane senza aprirla, le orme potrebbero essere cancellate.'
        : 'Installata, Steps si apre come un\'app, anche senza rete, e custodisce meglio le tue orme.' }),
      isIOS() && thoughts.length ? el('p', { class: 'muted small', text: 'L\'app sulla schermata Home non vede le orme di Safari: prima collega il Drive dal menu ⋯, poi installa.' }) : null,
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', type: 'button', onclick: openInstall }, 'Installa Steps'),
        el('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Più tardi'),
        el('button', { class: 'btn ghost push', type: 'button', onclick: () => { lsSet('noInstall', '1'); closeSheet(); toast('Non te lo chiedo più. L\'invito resta nel menu ⋯'); } }, 'Non chiederlo più'))));
  }, 2800);
}
/* incollare il link di un'orma: serve soprattutto su iPhone, dove i link si aprono in Safari e non nell'app installata */
function pasteOrma() {
  const ta = el('textarea', { class: 'edit', rows: 3, placeholder: 'Incolla qui il messaggio o il link dell\'orma', 'aria-label': 'Link dell\'orma' });
  const open = () => {
    const m = /#o=([A-Za-z0-9_-]{10,6000})/.exec(ta.value || '');
    const o = m ? readOrma('#o=' + m[1]) : null;
    if (!o) { toast('Qui non trovo un\'orma: copia tutto il link.'); return; }
    showView('map'); openArrival(o);
  };
  openSheet(el('div', { class: 'detail' },
    el('h3', { text: 'Incolla un\'orma ricevuta' }),
    el('p', { class: 'muted small', text: 'Incolla qui il link, anche con tutto il messaggio.' }),
    ta,
    el('div', { class: 'row' },
      navigator.clipboard && navigator.clipboard.readText ? el('button', { class: 'btn ghost', type: 'button', onclick: async () => {
        try { ta.value = await navigator.clipboard.readText(); open(); } catch { ta.focus(); toast('Tieni premuto nel riquadro e scegli Incolla'); }
      } }, 'Incolla dagli appunti') : null,
      el('button', { class: 'btn primary', type: 'button', onclick: open }, 'Apri l\'orma'))));
}

/* chi apre il link di un'orma: la vede subito, senza benvenuti né accessi, e decide se tenerla */
const inAppBrowser = () => /Instagram|FBAN|FBAV|FB_IAB|FBIOS|Line\/|TikTok|musical_ly|Snapchat/i.test(navigator.userAgent);
async function openArrival(o) {
  const mine = thoughts.some(t => t.id === o.oid);
  const have = friends.find(f => f.oid === o.oid);
  const temp = mine || have ? null : L.marker([o.lat, o.lon], { icon: friendIcon(o), title: snippet(o.text) }).addTo(map);
  centerAbove([o.lat, o.lon], o.rounded ? 13 : 15);
  const img = el('img', { class: 'card-img', alt: 'Cartolina dell\'orma' });
  const foot = el('div');
  const card = { ...o, id: o.oid, kind: 'recv', photo: null };
  let u = null, kept = false, note = null;
  const copyBtn = () => el('button', { class: 'btn ghost', type: 'button', onclick: async () => { if (!(await copyLink(o.link))) foot.append(linkBox(o.link)); } }, 'Copia il link');
  const installNote = () => standalone() ? null : el('div', { class: 'give' },
    el('p', {}, el('strong', { text: 'Waander Steps è un diario di pensieri lasciati nei luoghi.' }), ' Gratuito, senza account.'),
    isIOS() ? el('p', { class: 'muted small', text: 'Su iPhone installala sulla schermata Home, poi incolla lì questo link (menu ⋯).' }) : null,
    el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'button', onclick: openInstall }, 'Installa Steps'), isIOS() ? copyBtn() : null));
  const keepBtn = el('button', { class: 'btn primary', type: 'button', onclick: async () => {
    // nel frattempo può essere arrivata dal Drive, tenuta su un altro dispositivo: niente doppioni
    if (!friends.some(x => x.oid === o.oid)) {
      const f = friendRecord(o);
      if (card.front) f.front = card.front;   // la mappa già disegnata resta con l'orma
      try { await dbPut(f); } catch { toast('Salvataggio non riuscito'); return; }
      friends.push(f);
    }
    kept = true; askPersist();
    if (temp) map.removeLayer(temp);
    renderPins(); renderList();
    keepBtn.remove(); notNow.remove(); if (note) note.remove();
    // con Steps installata l'invito non c'è: prima al suo posto compariva "null"
    foot.replaceChildren(...[el('p', { class: 'ok', text: 'Tenuta: è sulla tua mappa, in verde.' }), installNote()].filter(Boolean));
    driveAuto();
  } }, 'Tienila tra le mie orme');
  const notNow = el('button', { class: 'btn ghost', type: 'button', onclick: () => closeSheet() }, 'Non ora');
  const row = el('div', { class: 'row' });
  if (mine) row.append(el('p', { class: 'muted', text: 'È una tua orma: ce l\'hai già.' }));
  else if (have) row.append(el('p', { class: 'muted', text: 'Ce l\'hai già tra le orme degli amici.' }),
    el('button', { class: 'btn ghost', type: 'button', onclick: () => openFriend(have) }, 'Aprila'));
  else row.append(keepBtn, notNow);
  note = isIOS() && !standalone() && !mine && !have ? el('div', { class: 'note' },
    el('p', { class: 'muted small', text: 'Hai Steps sulla schermata Home? Copia il link e incollalo lì (menu ⋯).' }),
    copyBtn()) : null;
  openSheet(el('div', { class: 'detail arrival' },
    el('p', { class: 'from', text: `Un'orma ${fromLine(o)}` }),
    img,
    el('blockquote', { text: o.text }),
    el('p', { class: 'muted', text: `${fmtDate(o.created)} · ${friendPlace(o)}` }),
    inAppBrowser() ? el('p', { class: 'warn', text: 'Per tenere l\'orma apri il link in Chrome o in Safari.' }) : null,
    note,
    row, foot),
    { tall: true, onClose: () => { if (u) URL.revokeObjectURL(u); if (temp && !kept) { map.removeLayer(temp); toast('Se cambi idea, riapri il link.'); } } });
  try {
    const blob = await cardBlob(await renderCard(card));
    if (!img.isConnected) return;
    u = URL.createObjectURL(blob); img.src = u;
  } catch { img.remove(); }
}

/* sotto la cartolina: una volta sola l'invito a sostenere l'app; sopra i 700 metri il modellino 3D */
const cfgUrl = k => { const v = (window.HT_CONFIG || {})[k]; return typeof v === 'string' && /^https:\/\//.test(v) ? v : null; };
const lsGet = k => { try { return localStorage.getItem('ht.' + k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem('ht.' + k, v); } catch { /* nulla */ } };
const supportName = () => { const v = (window.HT_CONFIG || {}).supportName; return typeof v === 'string' && v.trim() ? v.trim() : 'il CAI'; };
const SUPPORT_TEXT = who => `${who.charAt(0).toUpperCase() + who.slice(1)} tiene aperti i sentieri, quasi sempre con i volontari.`;
function cardOffer(t) {
  const cards = (+lsGet('cards') || 0) + 1; lsSet('cards', String(cards));
  const support = cfgUrl('supportUrl'), print3d = cfgUrl('print3dUrl');
  if (support && !lsGet('asked') && cards >= 3 && thoughts.length >= 5) {
    lsSet('asked', new Date().toISOString());
    const box = el('div', { class: 'give' },
      el('p', {}, el('strong', { text: 'Waander Steps è un regalo.' }), ` Se vuoi ringraziare, restituisci qualcosa alla montagna: ${supportName()} tiene aperti i sentieri, quasi sempre con i volontari.`),
      cfgUrl('contactUrl') ? el('p', { class: 'muted small' }, 'Per i contatti vedi la ', el('a', { href: cfgUrl('contactUrl'), target: '_blank', rel: 'noopener' }, 'pagina di Waander Steps'), '.') : null,
      el('div', { class: 'row' },
        el('a', { class: 'btn primary', href: support, target: '_blank', rel: 'noopener' }, `Sostieni ${supportName()}`),
        el('button', { class: 'btn ghost', type: 'button', onclick: () => box.remove() }, 'Non ora')),
      el('p', { class: 'muted small', text: 'Te lo propongo solo questa volta.' }));
    return box;
  }
  const high = (+lsGet('high') || 0) + (t.alt != null && t.alt >= 700 ? 1 : 0);
  if (t.alt != null && t.alt >= 700) lsSet('high', String(high));
  if (print3d && t.alt != null && t.alt >= 700 && high % 5 === 1) {
    const q = new URLSearchParams({ luogo: t.place || '', lat: t.lat.toFixed(5), lon: t.lon.toFixed(5), quota: String(t.alt) });
    return el('div', { class: 'give three' },
      el('p', {}, el('strong', { text: `${t.alt.toLocaleString('it-IT')} metri.` }), ' Questa montagna può diventare un modellino in 3D, stampato da waander.'),
      el('a', { class: 'btn ghost', href: `${print3d}${print3d.includes('?') ? '&' : '?'}${q}`, target: '_blank', rel: 'noopener' }, 'La tua montagna in 3D'));
  }
  return null;
}

/* ---------- installare l'app ---------- */
let installEvt = null, installOpen = false;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (installOpen) openInstall(); });
window.addEventListener('appinstalled', () => { installEvt = null; if (installOpen) closeSheet(); toast('Installata: la trovi tra le app.'); });
function openInstall() {
  let body;
  if (standalone()) body = [el('p', { text: 'È già installata: la stai usando come app.' })];
  else if (installEvt) body = [
    el('p', { text: 'Un tocco e Steps è tra le app del telefono. Funziona anche senza rete.' }),
    el('button', { class: 'btn primary wide', type: 'button', onclick: async () => {
      const ev = installEvt; installEvt = null;
      try { ev.prompt(); const c = await ev.userChoice; if (c.outcome !== 'accepted') openInstall(); } catch { openInstall(); }
    } }, 'Installa Waander Steps')];
  else if (isIOS()) body = [
    el('p', { text: 'Su iPhone, da Safari:' }),
    el('ol', {},
      el('li', { text: 'tocca ⋯ accanto all\'indirizzo, poi Condividi (sugli iPhone non aggiornati Condividi è già in basso: il quadrato con la freccia)' }),
      el('li', { text: 'scorri e scegli «Aggiungi alla schermata Home»' }),
      el('li', { text: 'lascia acceso «Apri come app web» e tocca «Aggiungi».' }))];
  else body = [
    el('p', { text: 'Dal menu del browser (i tre puntini in alto) scegli «Installa app».' }),
    el('p', { class: 'muted', text: 'Se non c\'è, ricarica la pagina e riprova.' })];
  installOpen = true;
  openSheet(el('div', { class: 'about' },
    el('div', { class: 'about-head' },
      el('img', { src: 'icon-192.png', alt: '', width: 56, height: 56 }),
      el('div', {}, el('h2', { text: 'Mettila sul telefono' }))),
    ...body), { onClose: () => { installOpen = false; } });
}

/* ---------- elenco ---------- */
function renderList() {
  const q = $('#q').value.trim().toLowerCase();
  const all = visible();
  const arr = all
    // la ricerca guarda anche la data: "agosto" o "agosto 2026" trovano le orme di quel mese
    .filter(t => !q || `${t.text} ${t.place || ''} ${t.from || ''} ${t.alias || ''} ${fmtDate(t.created)}`.toLowerCase().includes(q))
    .sort((a, b) => b.created.localeCompare(a.created));
  const box = $('#items');
  if (!arr.length) {
    box.replaceChildren(el('p', { class: 'empty', text: all.length
      ? 'Nessuna orma con queste parole.'
      : who === 'friends' ? 'Nessuna orma degli amici, per ora: chiedi di inviarti la prima.'
      : 'Ancora nessuna orma. Lascia la tua prima orma sulla mappa quando vuoi.' }));
    return;
  }
  const rows = [];
  let month = '';
  for (const t of arr) {
    const m = fmtMonth(t.created);
    if (m !== month) { month = m; rows.push(el('h4', { class: 'month', text: m })); }
    rows.push(item(t));
  }
  box.replaceChildren(...rows);
}
function item(t) {
  return (t.kind === 'recv'
    ? el('button', { class: 'item friend', type: 'button', onclick: () => openFriend(t) },
      el('span', { class: 'nophoto friend' }),
      el('span', {},
        el('span', { class: 'date', text: `${fmtDate(t.created)} · ${fromLine(t)}` + (t.place ? ` · ${t.place}` : '') }),
        el('span', { class: 'txt', text: t.text })))
    : el('button', { class: 'item', type: 'button', onclick: () => openDetail(t) },
      t.photo ? el('img', { src: photoURL(t), alt: '', loading: 'lazy' }) : el('span', { class: 'nophoto' }),
      el('span', {},
        el('span', { class: 'date', text: fmtDate(t.created) + (t.place ? ` · ${t.place}` : '') }),
        el('span', { class: 'txt', text: t.text }))));
}
$('#q').addEventListener('input', renderList);

function showView(v) {
  const list = v === 'list';
  $('#list').hidden = !list;
  $('#tabMap').classList.toggle('on', !list); $('#tabMap').setAttribute('aria-selected', String(!list));
  $('#tabList').classList.toggle('on', list); $('#tabList').setAttribute('aria-selected', String(list));
  $('#locBtn').hidden = list;
  $('#allBtn').hidden = list;
  $('#addBtn').hidden = list;
  if (!list) setTimeout(() => map.invalidateSize(), 0);
}
$('#tabMap').addEventListener('click', () => showView('map'));
for (const b of document.querySelectorAll('#who button')) b.addEventListener('click', () => setWho(b.dataset.w));
$('#tabList').addEventListener('click', () => { renderList(); showView('list'); });

/* ---------- ritorno al luogo ---------- */
function checkReturn(c) {
  const here = { lat: c.latitude, lon: c.longitude }, now = Date.now();
  const near = thoughts
    .map(t => ({ t, d: dist(here, t) }))
    .filter(x => x.d <= NEAR_M && now - new Date(x.t.created).getTime() >= MIN_AGE_DAYS * 864e5)
    .sort((a, b) => a.d - b.d);
  const b = $('#returnBanner');
  // ogni orma si ricorda una volta sola, poi tace per un anno: niente avviso ogni volta che apri l'app a casa
  let seen = {};
  try { seen = JSON.parse(lsGet('seenHere') || '{}') || {}; } catch { seen = {}; }
  const fresh = near.filter(x => !(seen[x.t.id] > now - 365 * 864e5));
  if (!fresh.length) { if (!b.hidden && b.dataset.id && near.some(x => x.t.id === b.dataset.id)) return; b.hidden = true; return; }
  for (const x of near) seen[x.t.id] = now;
  for (const k of Object.keys(seen)) if (seen[k] < now - 365 * 864e5) delete seen[k];
  lsSet('seenHere', JSON.stringify(seen));
  near.splice(0, near.length, ...fresh);
  b.dataset.id = fresh[0].t.id;
  const { t, d } = near[0];
  b.replaceChildren(
    el('button', { class: 'rb-open', type: 'button', onclick: () => { b.hidden = true; openDetail(t); } },
      el('strong', { text: `Eri qui il ${fmtDate(t.created)}` }),
      el('span', { text: `a ${Math.round(d)} m · ${snippet(t.text)}` }),
      near.length > 1 ? el('span', { text: `e altre ${near.length - 1} orme qui intorno` }) : null),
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
    sc.src = 'lib/jszip.min.js';   // dentro l'app, non da un servizio esterno
    sc.onload = () => res(window.JSZip);
    sc.onerror = () => { zipLib = null; sc.remove(); rej(new Error('zip')); };
    document.head.append(sc);
  }));
}
const DATA_FILE = 'dati-waander-steps.json';
async function exportAll(btn) {
  if (!thoughts.length && !friends.length) { toast('Ancora nessuna orma da esportare'); return; }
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
        acc: t.acc ?? null, place: t.place ?? null, country: t.country ?? null, region: t.region ?? null, placeEdited: !!t.placeEdited, placeV: t.placeV ?? null, photoFile: names.get(t.id) || null })),
      friends: friends.map(f => ({ oid: f.oid, created: f.created, text: f.text, lat: f.lat, lon: f.lon, alt: f.alt ?? null, place: f.place ?? null,
        region: f.region ?? null, country: f.country ?? null, from: f.from || '', alias: f.alias || null, rounded: !!f.rounded, link: f.link || null, recv: f.recv || null })) }, null, 1));
    zip.file('Leggimi.txt', 'Le mie orme, esportate da Waander Steps.\n\nApri «Atlante delle mie orme.html» nel browser: mappa, orme e foto insieme.\nLe foto sono nella cartella «foto». «Le mie orme.kml» si apre in Google Earth e Google My Maps.\nPer rimettere tutto nell\'app: Menu → Ripristina, e scegli questo ZIP.\n');
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const name = `waander-steps-${new Date().toISOString().slice(0, 10)}.zip`;
    const file = new File([blob], name, { type: 'application/zip' });
    // preparare lo ZIP richiede qualche secondo, e intanto il telefono "dimentica" il tocco e blocca il download:
    // per questo serve un secondo tocco, che lo fa partire subito
    const mb = (blob.size / 1048576).toLocaleString('it-IT', { maximumFractionDigits: 1 });
    const linked = window.HTDrive && window.HTDrive.linked && window.HTDrive.linked();
    openSheet(el('div', { class: 'detail' },
      el('h3', { text: 'Lo ZIP è pronto' }),
      el('p', { class: 'muted', text: `${name} · ${mb} MB` }),
      linked ? el('p', { class: 'muted small', text: 'Le tue orme sono già nel Drive: questa è una copia salvata sul telefono.' }) : null,
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', type: 'button', onclick: async () => {
          if (isIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
            try { await navigator.share({ files: [file], title: 'Le mie orme' }); } catch { /* annullato */ }
            return;
          }
          download(blob, name);
          toast(`Salvato nella cartella Download: ${name}`);
        } }, isIOS() ? 'Salva lo ZIP' : 'Scarica lo ZIP'),
        el('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Chiudi'))));
    return;
  } catch { toast('La prima volta, per preparare lo ZIP serve la rete.'); }
  btn.disabled = false; btn.textContent = label;
}
/* un'orma che arriva da un backup o dal Drive si controlla campo per campo: una sola orma rovinata non deve fermare l'app */
const numIn = (v, lo, hi) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return isFinite(n) && n >= lo && n <= hi ? n : null; };
const strMax = (v, max) => typeof v === 'string' ? v.slice(0, max) : null;
const isoOf = v => { const x = typeof v === 'string' && v.length < 40 ? okDate(v) : null; return x ? x.toISOString() : null; };
function sane(raw) {
  if (!raw || typeof raw.text !== 'string') return null;
  const created = isoOf(raw.created), lat = numIn(raw.lat, -90, 90), lon = numIn(raw.lon, -180, 180);
  if (!created || lat == null || lon == null) return null;
  const alt = numIn(raw.alt, -500, 9000), altGps = numIn(raw.altGps, -500, 9000);
  return { created, text: raw.text.slice(0, 2000), lat, lon, alt: alt == null ? null : Math.round(alt), altGps: altGps == null ? null : Math.round(altGps),
    acc: numIn(raw.acc, 0, 1e6), place: strMax(raw.place, 120), region: raw.region === undefined ? undefined : strMax(raw.region, 120),
    country: typeof raw.country === 'string' && /^[A-Z]{2}$/.test(raw.country) ? raw.country : null,
    edited: isoOf(raw.edited), placeEdited: !!raw.placeEdited, placeV: numIn(raw.placeV, 0, 99),
    photoFileId: typeof raw.photoFileId === 'string' && /^[\w-]{5,200}$/.test(raw.photoFileId) ? raw.photoFileId : null, photoName: strMax(raw.photoName, 200) };
}
const okThought = raw => raw && typeof raw.id === 'string' && /^[\w.:-]{1,80}$/.test(raw.id) && !!sane(raw);
const clean = raw => { const s = sane(raw); return { id: raw.id, ...s, enriched: s.place != null,
  fileId: typeof raw.fileId === 'string' && /^[\w-]{5,200}$/.test(raw.fileId) ? raw.fileId : null, synced: false }; };
const newer = (a, b) => (a.edited || a.created) > (b.edited || b.created);
/* un'orma ricevuta salvata altrove (backup, Drive): ripulita come quando arriva da un link */
function friendFrom(d) {
  if (!d || typeof d.oid !== 'string') return null;
  const o = readOrma('#o=' + b64u(JSON.stringify({ v: LINK_V, i: d.oid, c: d.created, t: d.text, a: d.lat, o: d.lon, h: d.alt, p: d.place, r: d.region, k: d.country, n: d.from, x: d.rounded ? 1 : 0 })));
  if (!o) return null;
  const f = friendRecord(o);
  if (d.recv && !isNaN(new Date(d.recv))) f.recv = new Date(d.recv).toISOString();
  const al = plain(noTags(d.alias), 40).trim();
  if (al) f.alias = al;
  return f;
}
async function importFriends(list) {
  let n = 0;
  for (const raw of list || []) {
    const f = friendFrom(raw);
    if (!f || friends.some(x => x.oid === f.oid)) continue;
    await dbPut(f); friends.push(f); n++;
  }
  return n;
}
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
        const old = thoughts.find(x => x.id === raw.id), t = clean(raw);
        if (old && !newer(t, old)) continue;   // quella sul telefono è uguale o più recente: resta lei
        const pf = typeof raw.photoFile === 'string' && zip.file(raw.photoFile);
        t.photo = pf ? new Blob([await pf.async('arraybuffer')], { type: 'image/jpeg' }) : old ? old.photo || null : null;
        if (old) { t.fileId = old.fileId; t.photoFileId = t.photo === old.photo ? old.photoFileId : null; }
        await dbPut(t); n++;
      }
      n += await importFriends(data.friends);
    } else {
      const data = JSON.parse(await f.text());
      for (const raw of data.thoughts || []) {
        if (!okThought(raw)) continue;
        const old = thoughts.find(x => x.id === raw.id), t = clean(raw);
        if (old && !newer(t, old)) continue;
        t.photo = typeof raw.photo === 'string' && raw.photo.startsWith('data:image/') ? await (await fetch(raw.photo)).blob() : old ? old.photo || null : null;
        if (old) { t.fileId = old.fileId; t.photoFileId = t.photo === old.photo ? old.photoFileId : null; }
        await dbPut(t); n++;
      }
      n += await importFriends(data.friends);
    }
    for (const id of urls.keys()) dropURL(id);
    const all = await dbAll(); thoughts = all.filter(x => x.kind !== 'recv'); friends = all.filter(x => x.kind === 'recv');
    renderPins(); renderList(); closeSheet();
    toast(`Ripristinate ${n} orme`);
    driveAuto();
  } catch { toast('Questo file non sembra un\'esportazione di Waander Steps'); }
});
function openMenu() {
  openSheet(el('div', {},
    el('h2', { text: APP }),
    el('p', { class: 'muted', text: `${thoughts.length} ${thoughts.length === 1 ? 'orma tua' : 'orme tue'}` + (friends.length ? ` e ${friends.length} degli amici` : '') + ' su questo telefono.' }),
    window.HTDrive ? window.HTDrive.menuNode() : null,
    el('button', { class: 'btn ghost wide', type: 'button', onclick: e => exportAll(e.currentTarget) }, 'Esporta tutto in uno ZIP'),
    isIOS() && standalone() ? el('button', { class: 'btn ghost wide', type: 'button', onclick: pasteOrma }, 'Incolla un\'orma ricevuta') : null,
    el('button', { class: 'btn ghost wide', type: 'button', onclick: () => $('#imp').click() }, 'Ripristina da uno ZIP'),
    standalone() ? null : el('button', { class: 'btn ghost wide', type: 'button', onclick: openInstall }, 'Installa sul telefono'),
    el('p', { class: 'muted', style: 'margin-top:14px', text: 'Mappe © OpenStreetMap. Luoghi: Nominatim. Quote: Open-Meteo.' })));
}
$('#menuBtn').addEventListener('click', openMenu);

/* ---------- la scheda dell'app, dal logo ---------- */
function openAbout() {
  const support = cfgUrl('supportUrl'), print3d = cfgUrl('print3dUrl');
  openSheet(el('div', { class: 'about' },
    el('div', { class: 'about-head' },
      el('img', { src: 'icon-192.png', alt: '', width: 72, height: 72 }),
      el('div', {}, el('h2', { text: APP }), el('p', { class: 'tag', text: 'Un pensiero per ogni passo.' }))),
    el('p', { text: 'Lasci una riga e una foto nel punto in cui sei. Con il Drive, le orme finiscono in un diario per ogni anno.' }),
    el('p', { text: 'A un amico puoi mandare la cartolina, oppure l\'orma: con il link la tiene sulla sua mappa, anche senza installare niente.' }),
    el('p', { text: 'Gratuita, senza pubblicità e senza account. Le orme non passano da nessun server: stanno nel tuo telefono e nel tuo Drive.' }),
    support ? el('div', { class: 'give' },
      el('p', {}, el('strong', { text: 'Se vuoi ringraziare, restituisci qualcosa alla montagna.' }), ' ' + SUPPORT_TEXT(supportName())),
      el('a', { class: 'btn primary', href: support, target: '_blank', rel: 'noopener' }, `Sostieni ${supportName()}`)) : null,
    print3d ? el('p', {}, 'Le montagne dove hai lasciato un\'orma possono diventare un ', el('a', { href: print3d, target: '_blank', rel: 'noopener' }, 'modellino in 3D'), '.') : null,
    el('p', { class: 'muted' }, 'Nasce da ', el('a', { href: 'https://waander.it', target: '_blank', rel: 'noopener' }, 'waander.it'), ', esplorazioni e cammini a piedi.'),
    el('p', { class: 'muted', text: 'Versione 0.78 · in prova · gennaio 2027 · Mappe © OpenStreetMap, OpenTopoMap, Esri.' })));
}
$('#brandBtn').addEventListener('click', openAbout);

/* ---------- avvio ---------- */
(async () => {
  try { const all = await dbAll(); thoughts = all.filter(x => x.kind !== 'recv'); friends = all.filter(x => x.kind === 'recv'); }
  catch { toast('Questo browser non può tenere le orme'); }
  // un'orma arrivata da un link: si legge e si toglie dall'indirizzo, così non resta tra i preferiti né si ripete
  const takeHash = () => {
    if (!/^#o=/.test(location.hash)) return { arrived: null, bad: false };
    const o = readOrma(location.hash);
    history.replaceState(history.state, '', location.pathname + location.search);
    return { arrived: o, bad: !o };
  };
  const { arrived, bad: badLink } = takeHash();
  // con l'app già aperta, un link nuovo può cambiare solo l'indirizzo senza ricaricare la pagina
  window.addEventListener('hashchange', () => {
    const h = takeHash();
    if (h.arrived) { showView('map'); openArrival(h.arrived); }
    else if (h.bad) toast('Questo link non si legge: forse è stato tagliato.');
  });
  try { renderPins(); renderList(); } catch (e) { console.error(e); }
  window.HT = {
    el, toast, closeSheet, fmtTime, fmtDate,
    thoughts: () => thoughts,
    save: t => (thoughts.includes(t) || friends.includes(t)) ? dbPut(t) : Promise.resolve(),
    add: async t => { await dbPut(t); thoughts.push(t); },
    remove: async t => { await dbDel(t.id); thoughts = thoughts.filter(x => x.id !== t.id); dropURL(t.id); },
    refresh: () => { renderPins(); renderList(); },
    friends: () => friends,
    addFriend: async f => { await dbPut(f); friends = friends.filter(x => x.oid !== f.oid); friends.push(f); },
    removeFriend: async f => { await dbDel(f.id); friends = friends.filter(x => x.id !== f.id); },
    friendFrom,
    reopenMenu: () => { if (!sheet.hidden) openMenu(); },
    thumb: cardThumb,
    sane
  };
  const askInstall = new URLSearchParams(location.search).has('installa');
  if (askInstall) history.replaceState(null, '', location.pathname + location.hash);
  if (window.HTDrive) window.HTDrive.init();
  const start = visible();
  if (!arrived && start.length) map.fitBounds(L.latLngBounds(start.map(t => [t.lat, t.lon])).pad(0.3), { maxZoom: 15 });
  for (const t of thoughts) if (!t.enriched || t.region === undefined || (t.placeV !== 2 && !t.placeEdited)) enrichQueue.push(t);
  runEnrich();
  if (arrived) openArrival(arrived);
  else if (badLink) toast('Questo link non si legge: forse è stato tagliato.');
  if (!arrived) goToMe(true);   // chi arriva da un'orma non si vede chiedere subito la posizione
  if (askInstall && !arrived) setTimeout(openInstall, 600);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
})();
