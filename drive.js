/* Waander Steps — sincronizzazione con il Google Drive dell'utente.
   Permesso drive.file: l'app vede solo i file che crea lei, nella cartella "Waander Steps".
   Ogni pensiero = un file .json + l'eventuale foto .jpg. */
(() => {
'use strict';
const CLIENT_ID = ((window.HT_CONFIG || {}).googleClientId || '').trim();
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Waander Steps';
const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';

const get = k => { try { return localStorage.getItem('ht.' + k); } catch { return null; } };
const put = (k, v) => { try { v == null ? localStorage.removeItem('ht.' + k) : localStorage.setItem('ht.' + k, v); } catch { /* nulla */ } };

const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
let token = null, tokenExp = 0, busy = false, again = false;
let status = CLIENT_ID ? (get('linked') ? 'needsauth' : 'off') : 'unconfigured';
let menuBox = null;
const btn = document.getElementById('syncBtn');
const tokenValid = () => token && Date.now() < tokenExp - 60000;

const LABEL = {
  unconfigured: 'Drive non configurato',
  off: 'Collega il tuo Google Drive',
  needsauth: 'Tocca per sincronizzare con il Drive',
  auth: 'Accesso a Google…',
  syncing: 'Sincronizzo con il Drive…',
  ok: 'Sincronizzato con il Drive',
  error: 'Sincronizzazione non riuscita, tocca per riprovare'
};
function setStatus(s) {
  status = s;
  if (btn) {
    const n = get('linked') && s !== 'syncing' ? pending() : 0;
    btn.hidden = s === 'unconfigured';
    btn.dataset.state = s;
    btn.dataset.pending = n ? String(Math.min(n, 99)) : '';
    btn.setAttribute('aria-label', LABEL[s]);
    btn.title = LABEL[s];
  }
  renderMenu();
}

/* ---------- accesso Google (andata e ritorno nella stessa pagina: funziona anche dall'icona sulla Home) ---------- */
function tap() {
  if (!CLIENT_ID) return;
  if (tokenValid()) { runSync(); return; }
  const st = Math.random().toString(36).slice(2) + Date.now().toString(36);
  put('oauthState', st);
  const p = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: 'token',
    scope: SCOPE, include_granted_scopes: 'true', state: st
  });
  if (get('email')) p.set('login_hint', get('email'));
  setStatus('auth');
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p.toString());
}
function readReturn() {
  if (!location.hash || location.hash.indexOf('state=') < 0) return false;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  if (h.get('state') !== get('oauthState')) return false;
  put('oauthState', null);
  if (h.get('error') || !h.get('access_token')) { window.HT.toast('Accesso a Google non riuscito'); return false; }
  token = h.get('access_token');
  tokenExp = Date.now() + (Number(h.get('expires_in')) || 3600) * 1000;
  try { sessionStorage.setItem('ht.tok', JSON.stringify({ token, tokenExp })); } catch { /* nulla */ }
  put('linked', '1');
  return true;
}
function restoreToken() {
  try {
    const o = JSON.parse(sessionStorage.getItem('ht.tok') || 'null');
    if (o && o.token && o.tokenExp > Date.now() + 60000) { token = o.token; tokenExp = o.tokenExp; }
  } catch { /* nulla */ }
}
function auto() {
  if (!CLIENT_ID || !get('linked')) return;
  if (tokenValid()) runSync(); else setStatus('needsauth');
}
function unlink() {
  if (token) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), { method: 'POST', mode: 'no-cors' }).catch(() => {});
  token = null; tokenExp = 0;
  try { sessionStorage.removeItem('ht.tok'); } catch { /* nulla */ }
  put('linked', null); put('email', null); put('last', null);
  setStatus('off');
  window.HT.toast('Drive scollegato. I pensieri restano qui e nel Drive.');
}

/* ---------- chiamate al Drive ---------- */
async function api(path, { method = 'GET', json, raw, base = API, blob = false } = {}) {
  if (!token) throw { auth: true };
  const headers = { Authorization: 'Bearer ' + token };
  if (json) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + path, { method, headers, body: json ? JSON.stringify(json) : raw });
  if (r.status === 401) throw { auth: true };
  if (!r.ok) { const e = new Error('Drive ' + r.status); e.status = r.status; throw e; }
  if (blob) return r.blob();
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}
function uploadNew(meta, body) {
  const fd = new FormData();
  fd.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  fd.append('file', body);
  return api('/files?uploadType=multipart&fields=id,modifiedTime', { method: 'POST', raw: fd, base: UP });
}
const updateMedia = (id, body) => api(`/files/${encodeURIComponent(id)}?uploadType=media&fields=id`, { method: 'PATCH', raw: body, base: UP });
function updateBoth(id, meta, body) {
  const fd = new FormData();
  fd.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  fd.append('file', body);
  return api(`/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id,modifiedTime`, { method: 'PATCH', raw: fd, base: UP });
}
const rename = (id, meta) => api(`/files/${encodeURIComponent(id)}?fields=id`, { method: 'PATCH', json: meta });

async function ensureFolder() {
  const prev = get('folder');
  if (prev) {
    try {
      const f = await api(`/files/${encodeURIComponent(prev)}?fields=id,name,trashed`);
      if (!f.trashed) {
        if (f.name && f.name !== FOLDER) { try { await rename(prev, { name: FOLDER, appProperties: { ht: 'folder' } }); } catch (e) { if (e.auth) throw e; } }
        return false;
      }
    }
    catch (e) { if (e.auth) throw e; }
  }
  // con drive.file l'app vede solo le cartelle create da lei: la ritrova anche se in passato aveva un altro nome
  const q = encodeURIComponent(`mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const r = await api(`/files?q=${q}&spaces=drive&orderBy=createdTime&fields=files(id,name)`);
  const found = (r.files || []).find(f => f.name === FOLDER) || (r.files || []).find(f => /^(Waander Orme|Here & Then)$/.test(f.name));
  let id = found ? found.id : null;
  if (found && found.name !== FOLDER) { try { await rename(id, { name: FOLDER, appProperties: { ht: 'folder' } }); } catch (e) { if (e.auth) throw e; } }
  if (!id) id = (await api('/files?fields=id', { method: 'POST', json: { name: FOLDER, mimeType: 'application/vnd.google-apps.folder', appProperties: { ht: 'folder' } } })).id;
  put('folder', id);
  return id !== prev;  // cartella nuova o diversa: i riferimenti vecchi non valgono più
}
async function listRemote(folder) {
  const q = encodeURIComponent(`'${folder}' in parents and trashed=false and appProperties has { key='ht' and value='thought' }`);
  let out = [], pt = '';
  do {
    const r = await api(`/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,modifiedTime,appProperties)${pt ? '&pageToken=' + encodeURIComponent(pt) : ''}`);
    out = out.concat(r.files || []); pt = r.nextPageToken || '';
  } while (pt);
  return out;
}

const B = window.HTBook;
const serialize = t => ({
  app: 'Waander Steps', v: 2, id: t.id, created: t.created, text: t.text,
  lat: t.lat, lon: t.lon, alt: t.alt ?? null, altGps: t.altGps ?? null, acc: t.acc ?? null,
  place: t.place ?? null, country: t.country ?? null, region: t.region ?? null, edited: t.edited ?? null, placeEdited: !!t.placeEdited, placeV: t.placeV ?? null,
  photoFileId: t.photoFileId ?? null, photoName: t.photoName ?? null
});
const validRemote = d => d && typeof d.text === 'string' && isFinite(d.lat) && isFinite(d.lon) && typeof d.created === 'string';

function forget(t) {
  const tomb = JSON.parse(get('tomb') || '[]');
  for (const id of [t.fileId, t.photoFileId]) if (id) tomb.push(id);
  put('tomb', tomb.length ? JSON.stringify(tomb) : null);
}

/* ---------- sincronizzazione ---------- */
async function runSync() {
  if (busy) { again = true; return; }
  busy = true; setStatus('syncing');
  const HT = window.HT;
  try {
    if (!get('email')) {
      try { const a = await api('/about?fields=user(emailAddress)'); if (a.user) put('email', a.user.emailAddress); } catch (e) { if (e.auth) throw e; }
    }
    const folderChanged = await ensureFolder();
    const folder = get('folder');
    if (folderChanged) {
      put('diaries', null); put('bookSig', null); put('bookV2', null);
      for (const t of HT.thoughts()) { t.fileId = null; t.photoFileId = null; t.photoName = null; t.synced = false; await HT.save(t); }
    }

    // 1. cestina nel Drive ciò che è stato eliminato qui
    const tomb = JSON.parse(get('tomb') || '[]'), left = [];
    for (const id of tomb) {
      try { await api(`/files/${encodeURIComponent(id)}`, { method: 'PATCH', json: { trashed: true } }); }
      catch (e) { if (e.auth) throw e; if (e.status !== 404) left.push(id); }
    }
    put('tomb', left.length ? JSON.stringify(left) : null);

    // 2. carica i pensieri nuovi o cambiati
    const pushed = new Set();
    for (const t of HT.thoughts().slice()) {
      if (t.synced && t.named) continue;   // "named": già con i nomi parlanti (i pensieri delle prime prove vengono rinominati una volta)
      const name = B.fileBase(t), description = B.describe(t);
      // la foto: caricata la prima volta, rinominata quando arriva il nome del luogo
      if (t.photoFileId && t.photoName !== name + '.jpg') {
        try { await rename(t.photoFileId, { name: name + '.jpg', description }); t.photoName = name + '.jpg'; }
        catch (e) { if (e.auth) throw e; if (e.status === 404) { t.photoFileId = null; t.photoName = null; } else throw e; }
      }
      if (t.photo && !t.photoFileId) {
        t.photoFileId = (await uploadNew({ name: name + '.jpg', description, parents: [folder], appProperties: { ht: 'photo', tid: t.id } }, t.photo)).id;
        t.photoName = name + '.jpg';
        await HT.save(t);
      }
      const body = new Blob([JSON.stringify(serialize(t), null, 1)], { type: 'application/json' });
      let done = false;
      if (t.fileId) {
        try { const r = await updateBoth(t.fileId, { name: name + '.json', description }, body); t.rmod = r.modifiedTime || null; done = true; }
        catch (e) { if (e.auth) throw e; if (e.status !== 404) throw e; }
      }
      if (!done) {
        const r = await uploadNew({ name: name + '.json', description, mimeType: 'application/json', parents: [folder], appProperties: { ht: 'thought', tid: t.id } }, body);
        t.fileId = r.id; t.rmod = r.modifiedTime || null;
      }
      t.synced = true; t.named = true; pushed.add(t.id);
      await HT.save(t);
    }

    // 3. scarica i pensieri lasciati da altri dispositivi
    const remote = await listRemote(folder);
    const have = new Set(HT.thoughts().map(t => t.id));
    const seen = new Set();
    let added = 0, changed = 0;
    for (const f of remote) {
      const tid = f.appProperties && f.appProperties.tid;
      if (!tid) continue;
      seen.add(tid);
      if (have.has(tid)) {
        // corretto da un altro dispositivo: il file nel Drive è più recente di quello che conosciamo
        const t = HT.thoughts().find(x => x.id === tid);
        if (!t || !t.synced || pushed.has(tid) || !f.modifiedTime) continue;
        if (!t.rmod) { t.rmod = f.modifiedTime; await HT.save(t); continue; }
        if (f.modifiedTime <= t.rmod) continue;
        const d = await api(`/files/${encodeURIComponent(f.id)}?alt=media`);
        if (validRemote(d)) {
          Object.assign(t, { text: d.text, place: d.place ?? t.place, country: d.country ?? t.country, alt: d.alt ?? t.alt,
            region: d.region !== undefined ? d.region : t.region, edited: d.edited ?? t.edited ?? null, placeEdited: !!d.placeEdited || !!t.placeEdited, placeV: d.placeV ?? t.placeV ?? null, thumb: null });
          if (d.text !== undefined) changed++;
        }
        t.rmod = f.modifiedTime; await HT.save(t);
        continue;
      }
      const d = await api(`/files/${encodeURIComponent(f.id)}?alt=media`);
      if (!validRemote(d)) continue;
      const t = {
        id: tid, created: d.created, text: d.text, lat: +d.lat, lon: +d.lon,
        alt: d.alt ?? null, altGps: d.altGps ?? null, acc: d.acc ?? null,
        place: d.place ?? null, country: d.country ?? null, region: d.region !== undefined ? d.region : undefined, edited: d.edited ?? null, placeEdited: !!d.placeEdited, placeV: d.placeV ?? null,
        enriched: d.place != null, rmod: f.modifiedTime || null,
        fileId: f.id, photoFileId: d.photoFileId || null, photoName: d.photoName || null, photo: null, synced: true, named: (d.v || 1) >= 2
      };
      if (t.photoFileId) { try { t.photo = await api(`/files/${encodeURIComponent(t.photoFileId)}?alt=media`, { blob: true }); } catch (e) { if (e.auth) throw e; } }
      await HT.add(t); have.add(tid); added++;
    }

    // 4. togli qui ciò che è stato eliminato da un altro dispositivo
    let removed = 0;
    for (const t of HT.thoughts().slice()) {
      if (t.synced && t.fileId && !seen.has(t.id) && !pushed.has(t.id)) { await HT.remove(t); removed++; }
    }

    // 5. il diario dell'anno, solo se qualcosa di quell'anno è cambiato
    await writeBook(folder);

    put('last', new Date().toISOString());
    HT.refresh();
    setStatus('ok');
    if (added || removed || changed) HT.toast([added ? `${added} arrivati dal Drive` : '', changed ? `${changed} ${changed === 1 ? 'corretto' : 'corretti'} altrove` : '', removed ? `${removed} tolti` : ''].filter(Boolean).join(', '));
  } catch (e) {
    if (e && e.auth) { token = null; try { sessionStorage.removeItem('ht.tok'); } catch { /* nulla */ } setStatus('needsauth'); }
    else { console.error(e); setStatus('error'); }
  } finally {
    busy = false;
    if (again) { again = false; if (tokenValid()) runSync(); }
  }
}

/* il diario: un documento Google per ogni anno, riscritto solo quando cambia qualcosa di quell'anno */
const thumbsOn = () => (window.HT_CONFIG || {}).diaryThumbs !== false && !get('noThumbs');
const sigOf = list => {
  let h = 5381;
  const str = (thumbsOn() ? 'm2|' : '') + list.map(t => `${t.id}:${t.text}:${t.place || ''}:${t.region || ''}:${t.alt ?? ''}:${t.photoFileId || ''}`).sort().join('|');
  for (let k = 0; k < str.length; k++) h = ((h << 5) + h + str.charCodeAt(k)) | 0;
  return list.length + '-' + (h >>> 0).toString(36);
};
async function findDiary(folder, year) {
  const q = encodeURIComponent(`'${folder}' in parents and trashed=false and appProperties has { key='ht' and value='diary' } and appProperties has { key='year' and value='${year}' }`);
  const r = await api(`/files?q=${q}&fields=files(id)`);
  return r.files && r.files.length ? r.files[0].id : null;
}
async function cleanupOldBook(folder) {
  // una volta sola: via il diario unico delle prime prove e l'atlante, che ora vive solo nello ZIP
  if (get('bookV2')) return;
  const q = encodeURIComponent(`'${folder}' in parents and trashed=false and (appProperties has { key='ht' and value='diary' } or appProperties has { key='ht' and value='atlas' })`);
  const r = await api(`/files?q=${q}&fields=files(id,appProperties)`);
  for (const f of r.files || []) {
    const p = f.appProperties || {};
    if (p.ht === 'atlas' || !p.year) { try { await rename(f.id, { trashed: true }); } catch (e) { if (e.auth) throw e; } }
  }
  put('diary', null); put('atlas', null); put('bookV2', '1');
}
async function writeBook(folder) {
  await cleanupOldBook(folder);
  const years = {};
  for (const t of window.HT.thoughts()) (years[new Date(t.created).getFullYear()] ||= []).push(t);
  const ids = JSON.parse(get('diaries') || '{}'), sigs = JSON.parse(get('bookSig') || '{}');
  for (const y of Object.keys(ids)) if (!years[y]) years[y] = [];   // un anno rimasto vuoto si aggiorna anche lui
  for (const y of Object.keys(years)) {
    let sig = sigOf(years[y]);
    if (ids[y] && sigs[y] === sig) continue;
    // le miniature delle cartoline: fatte una volta sul telefono e tenute; nel documento vanno piccole
    const thumbs = new Map();
    if (thumbsOn() && window.HT.thumb) {
      for (const t of years[y]) { try { thumbs.set(t.id, await window.HT.thumb(t)); } catch { /* senza miniatura */ } }
    }
    const make = withThumbs => new Blob([B.docHTML(years[y], { year: y, thumb: withThumbs ? (t => thumbs.get(t.id) || null) : null })], { type: 'text/html' });
    const send = async body => {
      let id = ids[y] || await findDiary(folder, y);
      if (id) {
        try { await updateMedia(id, body); return id; }
        catch (e) {
          if (e.auth) throw e;
          if (e.status !== 404) { try { await rename(id, { trashed: true }); } catch (e2) { if (e2.auth) throw e2; } }
          delete ids[y];
        }
      }
      return (await uploadNew({ name: `Le mie orme ${y}`, mimeType: 'application/vnd.google-apps.document',
        description: `Il diario di Waander Steps per il ${y}: si aggiorna da solo.`, parents: [folder], appProperties: { ht: 'diary', year: String(y) } }, body)).id;
    };
    let id;
    try { id = await send(make(thumbs.size > 0)); }
    catch (e) {
      // se il Drive rifiuta il documento con le immagini, si torna al diario di solo testo e non ci si riprova più
      if (e.auth || !thumbs.size || !(e.status >= 400 && e.status < 500)) throw e;
      put('noThumbs', '1'); sig = sigOf(years[y]);
      id = await send(make(false));
    }
    ids[y] = id; sigs[y] = sig;
    put('diaries', JSON.stringify(ids)); put('bookSig', JSON.stringify(sigs));
  }
}

const pending = () => (window.HT ? window.HT.thoughts().filter(t => !t.synced).length : 0) + JSON.parse(get('tomb') || '[]').length;

/* ---------- pezzo di menu ---------- */
function renderMenu(force) {
  if (!menuBox || (!force && !menuBox.isConnected)) return;
  const { el, fmtDate, fmtTime } = window.HT;
  const kids = [el('h3', { text: 'Google Drive' })];
  if (status === 'unconfigured') {
    kids.push(el('p', { class: 'muted', text: 'Non ancora configurato: manca il codice Google in config.js. Indirizzo da registrare su Google:' }), el('p', { class: 'mono', text: REDIRECT }));
  } else if (!get('linked')) {
    const n = window.HT.thoughts().length;
    kids.push(el('p', { class: 'muted', text: (n ? `${n === 1 ? 'Il tuo pensiero è' : 'I tuoi ' + n + ' pensieri sono'} solo su questo dispositivo. ` : '') + 'Collega il tuo Drive per ritrovarli ovunque, con un diario sempre aggiornato. L\'app vede solo la sua cartella.' }),
      el('button', { class: 'btn primary wide', type: 'button', onclick: tap }, 'Accedi con Google'));
  } else {
    const last = get('last');
    kids.push(
      el('p', { class: 'muted', text: [get('email') ? `Collegato come ${get('email')}` : 'Collegato', last ? `ultima sincronizzazione ${fmtDate(last)}, ${fmtTime(last)}` : null, LABEL[status]].filter(Boolean).join(' · ') }),
      el('div', { class: 'row' },
        el('button', { class: 'btn primary', type: 'button', disabled: status === 'syncing' || status === 'auth', onclick: tap }, 'Sincronizza ora'),
        el('button', { class: 'btn danger push', type: 'button', onclick: unlink }, 'Scollega')));
    const n = pending();
    kids.splice(2, 0, el('p', { class: n ? 'warn' : 'muted', text: n
      ? `${n === 1 ? 'Un pensiero non è' : n + ' pensieri non sono'} ancora nel Drive: tocca Sincronizza ora.`
      : 'Nel Drive, cartella Waander Steps, trovi anche il diario «Le mie orme», un documento per ogni anno: resta leggibile anche senza l\'app.' }));
  }
  menuBox.replaceChildren(...kids);
}
function menuNode() {
  menuBox = window.HT.el('div', { class: 'drivebox' });
  renderMenu(true);
  return menuBox;
}

function init() {
  if (btn) btn.addEventListener('click', tap);
  restoreToken();
  const back = readReturn();
  setStatus(status);
  window.addEventListener('online', auto);
  if (back || tokenValid()) runSync(); else auto();
}

window.HTDrive = { init, auto, forget, menuNode, tap, redirect: REDIRECT };
})();
