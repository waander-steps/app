/* Waander Steps — sincronizzazione con il Google Drive dell'utente.
   Permesso drive.file: l'app vede solo i file che crea lei, nella cartella "Waander Steps".
   Ogni pensiero = un file .json + l'eventuale foto .jpg. */
(() => {
'use strict';
const CLIENT_ID = ((window.HT_CONFIG || {}).googleClientId || '').trim();
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Waander Steps';
const FFOLDER = 'Orme degli amici';   // sottocartella con le orme ricevute, un file .json ciascuna
const VOL = 200;
const DFOLDER = 'Diari';                // i diari in una cartella loro; testi e foto in "Orme 2026", "Orme 2025"…
const yearOf = t => String(new Date(t.created).getFullYear());                        // oltre 200 orme ricevute il diario degli amici apre un altro volume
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
  const st = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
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
  window.HT.toast('Drive scollegato. Le orme restano qui e nel Drive.');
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
// cerca in tutto il Drive, non solo nella cartella principale: con drive.file l'app vede comunque soltanto i file creati da lei,
// e così li ritrova anche dopo che sono stati sistemati in sottocartelle
async function listRemote() {
  const q = encodeURIComponent(`trashed=false and appProperties has { key='ht' and value='thought' }`);
  let out = [], pt = '';
  do {
    const r = await api(`/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,modifiedTime,appProperties,parents)${pt ? '&pageToken=' + encodeURIComponent(pt) : ''}`);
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

function forget(t) {
  if (t.kind === 'recv') {
    // un'orma ricevuta si riconosce dal suo id originale: così spariscono anche le eventuali copie doppie nel Drive
    const ft = JSON.parse(get('ftomb') || '[]'); if (t.oid) ft.push(t.oid);
    put('ftomb', ft.length ? JSON.stringify(ft) : null);
    return;
  }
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
      put('ffolder', null); put('fdiaries', null); put('fbookSig', null); put('subs', null); put('layout2', null);
      for (const t of HT.thoughts()) { t.fileId = null; t.photoFileId = null; t.photoName = null; t.synced = false; await HT.save(t); }
      for (const f of HT.friends()) { f.fileId = null; f.synced = false; await HT.save(f); }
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
        t.photoFileId = (await uploadNew({ name: name + '.jpg', description, parents: [await yearFolder(folder, yearOf(t))], appProperties: { ht: 'photo', tid: t.id } }, t.photo)).id;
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
        const r = await uploadNew({ name: name + '.json', description, mimeType: 'application/json', parents: [await yearFolder(folder, yearOf(t))], appProperties: { ht: 'thought', tid: t.id } }, body);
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
        const d = HT.sane(await api(`/files/${encodeURIComponent(f.id)}?alt=media`));
        if (d) {
          Object.assign(t, { text: d.text, place: d.place ?? t.place, country: d.country ?? t.country, alt: d.alt ?? t.alt,
            region: d.region !== undefined ? d.region : t.region, edited: d.edited ?? t.edited ?? null, placeEdited: !!d.placeEdited || !!t.placeEdited, placeV: d.placeV ?? t.placeV ?? null, thumb: null });
          if (d.text !== undefined) changed++;
        }
        t.rmod = f.modifiedTime; await HT.save(t);
        continue;
      }
      const raw = await api(`/files/${encodeURIComponent(f.id)}?alt=media`);
      const d = HT.sane(raw);
      if (!d) continue;
      d.v = raw.v;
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
    // con prudenza: se ne mancano più di 3 in una volta, è più probabile una cartella cestinata per sbaglio
    // che tante orme eliminate altrove. Allora si tengono sul telefono e si rimettono nel Drive
    let removed = 0;
    const gone = HT.thoughts().filter(t => t.synced && t.fileId && !seen.has(t.id) && !pushed.has(t.id));
    if (gone.length <= 3) { for (const t of gone) { await HT.remove(t); removed++; } }
    else {
      for (const t of gone) { t.synced = false; t.fileId = null; t.photoFileId = null; await HT.save(t); }
      HT.toast(`Nel Drive mancano ${gone.length} orme: le tengo sul telefono e le rimetto nel Drive`);
    }

    // 5. le orme degli amici: non si correggono, quindi solo arrivi e orme tolte
    const fr = await syncFriends(folder);

    // 6. il diario dell'anno, solo se qualcosa di quell'anno è cambiato; e il diario degli amici
    await writeBook(folder);
    await writeFriendsBook(folder);
    await starDiaries();
    // 7. ognuno al suo posto: i diari in "Diari", testi e foto nella cartella del loro anno (anche quelli caricati da un'app non aggiornata)
    await tidy(folder, remote);

    put('last', new Date().toISOString());
    HT.refresh();
    setStatus('ok');
    if (added || removed || changed || fr.added || fr.removed) HT.toast([added ? `${added} ${added === 1 ? 'orma arrivata' : 'orme arrivate'} dal Drive` : '', changed ? `${changed} ${changed === 1 ? 'corretta' : 'corrette'} altrove` : '', removed ? `${removed} ${removed === 1 ? 'tolta' : 'tolte'}` : '',
      fr.added ? `${fr.added} ${fr.added === 1 ? 'orma degli amici' : 'orme degli amici'} dal Drive` : '', fr.removed ? `${fr.removed} ${fr.removed === 1 ? 'orma degli amici tolta' : 'orme degli amici tolte'}` : ''].filter(Boolean).join(', '));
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
  const str = (thumbsOn() ? 'm2|' : '') + list.map(t => `${t.id}:${t.text}:${t.place || ''}:${t.region || ''}:${t.alt ?? ''}:${t.photoFileId || ''}${t.alias ? ':' + t.alias : ''}${t.front ? ':m' : ''}`).sort().join('|');
  for (let k = 0; k < str.length; k++) h = ((h << 5) + h + str.charCodeAt(k)) | 0;
  return list.length + '-' + (h >>> 0).toString(36);
};
async function findDiary(folder, year) {
  const q = encodeURIComponent(`trashed=false and appProperties has { key='ht' and value='diary' } and appProperties has { key='year' and value='${year}' }`);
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
        description: `Il diario di Waander Steps per il ${y}: si aggiorna da solo.`, parents: [await diaryFolder(folder)], starred: true, appProperties: { ht: 'diary', year: String(y) } }, body)).id;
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

/* i diari tra gli Speciali del Drive, per trovarli con un tocco: una volta sola per quelli già esistenti */
async function starDiaries() {
  if (get('starred')) return;
  const ids = [...Object.values(JSON.parse(get('diaries') || '{}')), ...Object.values(JSON.parse(get('fdiaries') || '{}'))];
  for (const id of ids) { try { await rename(id, { starred: true }); } catch (e) { if (e.auth) throw e; } }
  put('starred', '1');
}
/* i link per aprire i diari dall'app */
const docUrl = id => `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
function diaryLinks() {
  const { el } = window.HT;
  const ids = JSON.parse(get('diaries') || '{}'), fids = JSON.parse(get('fdiaries') || '{}');
  const years = Object.keys(ids).sort().reverse();
  const a = (href, text) => el('a', { class: 'btn ghost', href, target: '_blank', rel: 'noopener' }, text);
  const links = years.map(y => a(docUrl(ids[y]), `Diario ${y}`));
  Object.keys(fids).sort().forEach(v => links.push(a(docUrl(fids[v]), v === '1' ? 'Orme degli amici' : `Orme degli amici (${v})`)));
  if (!links.length) return null;
  return el('div', {}, el('p', { class: 'muted small', text: 'Apri i diari:' }), el('div', { class: 'row wrap' }, ...links));
}

/* ---------- le sottocartelle: Diari e una per anno ---------- */
const subs = () => JSON.parse(get('subs') || '{}');
const checked = new Set();   // cartelle già verificate in questa sessione
async function subfolder(folder, key, name, props) {
  const map = subs();
  if (map[key] && checked.has(map[key])) return map[key];
  if (map[key]) {
    try { const f = await api(`/files/${encodeURIComponent(map[key])}?fields=id,trashed`); if (!f.trashed) { checked.add(map[key]); return map[key]; } }
    catch (e) { if (e.auth) throw e; }
  }
  const cond = Object.entries(props).map(([k, v]) => `appProperties has { key='${k}' and value='${v}' }`).join(' and ');
  const q = encodeURIComponent(`'${folder}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false and ${cond}`);
  const r = await api(`/files?q=${q}&orderBy=createdTime&fields=files(id)`);
  let id = r.files && r.files.length ? r.files[0].id : null;
  if (!id) id = (await api('/files?fields=id', { method: 'POST', json: { name, mimeType: 'application/vnd.google-apps.folder', parents: [folder], appProperties: props } })).id;
  const m2 = subs(); m2[key] = id; put('subs', JSON.stringify(m2)); checked.add(id);
  return id;
}
const diaryFolder = folder => subfolder(folder, 'diari', DFOLDER, { ht: 'dfolder' });
const yearFolder = (folder, y) => subfolder(folder, 'y' + y, `Orme ${y}`, { ht: 'yfolder', year: y });
async function move(id, to, from) {
  if (!from || from === to) return;
  try { await api(`/files/${encodeURIComponent(id)}?addParents=${encodeURIComponent(to)}&removeParents=${encodeURIComponent(from)}&fields=id`, { method: 'PATCH', json: {} }); }
  catch (e) { if (e.auth) throw e; if (e.status !== 404) throw e; }
}
async function listByKind(cond) {
  const q = encodeURIComponent(`trashed=false and (${cond})`);
  let out = [], pt = '';
  do {
    const r = await api(`/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,appProperties,parents)${pt ? '&pageToken=' + encodeURIComponent(pt) : ''}`);
    out = out.concat(r.files || []); pt = r.nextPageToken || '';
  } while (pt);
  return out;
}
/* sposta nelle sottocartelle i file rimasti nella cartella principale. Spostare non cancella niente: il file resta lo stesso */
async function tidy(folder, remote) {
  const created = new Map(window.HT.thoughts().map(t => [t.id, t.created]));
  const year = f => {
    const tid = f.appProperties && f.appProperties.tid;
    if (tid && created.has(tid)) return String(new Date(created.get(tid)).getFullYear());
    const m = /^(\d{4})-\d\d-\d\d/.exec(f.name || '');
    return m ? m[1] : null;
  };
  const inRoot = f => (f.parents || []).includes(folder);
  const first = !get('layout2');
  // i testi: la lista è già quella appena scaricata
  let stray = (remote || []).filter(inRoot);
  for (const f of stray) { const y = year(f); if (y) await move(f.id, await yearFolder(folder, y), folder); }
  // foto e diari: si guardano alla prima sistemazione, o quando è comparso qualche testo fuori posto
  if (first || stray.length) {
    for (const f of (await listByKind(`appProperties has { key='ht' and value='photo' }`)).filter(inRoot)) {
      const y = year(f); if (y) await move(f.id, await yearFolder(folder, y), folder);
    }
    const ds = (await listByKind(`appProperties has { key='ht' and value='diary' } or appProperties has { key='ht' and value='fdiary' }`)).filter(inRoot);
    if (ds.length) { const df = await diaryFolder(folder); for (const f of ds) await move(f.id, df, folder); }
    put('layout2', '1');
  }
}

/* ---------- le orme degli amici ---------- */
async function ensureFriendsFolder(folder, create = true) {
  const prev = get('ffolder');
  if (prev) {
    try { const f = await api(`/files/${encodeURIComponent(prev)}?fields=id,trashed`); if (!f.trashed) return prev; }
    catch (e) { if (e.auth) throw e; }
  }
  const q = encodeURIComponent(`'${folder}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='ht' and value='ffolder' }`);
  const r = await api(`/files?q=${q}&orderBy=createdTime&fields=files(id)`);
  let id = r.files && r.files.length ? r.files[0].id : null;
  if (!id && !create) return null;
  if (!id) id = (await api('/files?fields=id', { method: 'POST', json: { name: FFOLDER, mimeType: 'application/vnd.google-apps.folder', parents: [folder], appProperties: { ht: 'ffolder' } } })).id;
  if (id !== prev) {
    put('ffolder', id);
    for (const f of window.HT.friends()) { f.fileId = null; f.synced = false; await window.HT.save(f); }
  }
  return id;
}
async function listFriends(ff) {
  const q = encodeURIComponent(`'${ff}' in parents and trashed=false and appProperties has { key='ht' and value='friend' }`);
  let out = [], pt = '';
  do {
    const r = await api(`/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,appProperties)${pt ? '&pageToken=' + encodeURIComponent(pt) : ''}`);
    out = out.concat(r.files || []); pt = r.nextPageToken || '';
  } while (pt);
  return out;
}
const serializeFriend = f => ({
  app: 'Waander Steps', v: 2, kind: 'recv', oid: f.oid, created: f.created, text: f.text, lat: f.lat, lon: f.lon, alt: f.alt ?? null,
  place: f.place ?? null, region: f.region ?? null, country: f.country ?? null, from: f.from || '', alias: f.alias || null, rounded: !!f.rounded, recv: f.recv || null
});
async function syncFriends(folder) {
  const HT = window.HT, res = { added: 0, removed: 0 };
  const ftomb = new Set(JSON.parse(get('ftomb') || '[]'));
  // la cartella degli amici si crea solo alla prima orma tenuta; se c'è già (da un altro dispositivo) si usa
  const ff = await ensureFriendsFolder(folder, HT.friends().length > 0);
  if (!ff) return res;
  let remote = await listFriends(ff);
  // 1. orme tolte qui: via dal Drive tutte le copie con quell'id
  for (const f of remote) {
    const fid = f.appProperties && f.appProperties.fid;
    if (fid && ftomb.has(fid)) {
      try { await api(`/files/${encodeURIComponent(f.id)}`, { method: 'PATCH', json: { trashed: true } }); }
      catch (e) { if (e.auth) throw e; if (e.status !== 404) throw e; }
    }
  }
  remote = remote.filter(f => !(f.appProperties && ftomb.has(f.appProperties.fid)));
  put('ftomb', null);
  const byFid = new Map();
  for (const f of remote) { const fid = f.appProperties && f.appProperties.fid; if (fid && !byFid.has(fid)) byFid.set(fid, f.id); }
  // 2. orme tenute qui: nel Drive, se non c'è già una copia mandata da un altro dispositivo
  const pushed = new Set();
  for (const f of HT.friends().slice()) {
    if (f.synced && f.fileId) continue;
    if (byFid.has(f.oid)) {
      f.fileId = byFid.get(f.oid);
      // il nome scelto da te è cambiato: si aggiorna il file che c'è già
      if (f.aliasDirty) await updateMedia(f.fileId, new Blob([JSON.stringify(serializeFriend(f), null, 1)], { type: 'application/json' }));
    }
    else {
      const body = new Blob([JSON.stringify(serializeFriend(f), null, 1)], { type: 'application/json' });
      f.fileId = (await uploadNew({ name: B.friendBase(f) + '.json', description: B.describe(f), mimeType: 'application/json', parents: [ff], appProperties: { ht: 'friend', fid: f.oid } }, body)).id;
      byFid.set(f.oid, f.fileId);
    }
    f.synced = true; f.aliasDirty = false; pushed.add(f.oid);
    await HT.save(f);
  }
  // 3. orme tenute su un altro dispositivo
  const have = new Set(HT.friends().map(f => f.oid));
  for (const [fid, id] of byFid) {
    if (have.has(fid)) continue;
    const d = await api(`/files/${encodeURIComponent(id)}?alt=media`);
    const f = HT.friendFrom ? HT.friendFrom(d) : null;
    if (!f || f.oid !== fid) continue;
    f.fileId = id; f.synced = true;
    await HT.addFriend(f); have.add(fid); res.added++;
  }
  // 4. orme tolte su un altro dispositivo
  for (const f of HT.friends().slice()) {
    if (f.synced && f.fileId && !byFid.has(f.oid) && !pushed.has(f.oid)) { await HT.removeFriend(f); res.removed++; }
  }
  return res;
}
async function findFriendsDiary(folder, vol) {
  const q = encodeURIComponent(`trashed=false and appProperties has { key='ht' and value='fdiary' } and appProperties has { key='vol' and value='${vol}' }`);
  const r = await api(`/files?q=${q}&fields=files(id)`);
  return r.files && r.files.length ? r.files[0].id : null;
}
/* il diario degli amici: uno solo, che oltre le 200 orme apre un secondo volume (le orme in ordine di arrivo) */
async function writeFriendsBook(folder) {
  const HT = window.HT;
  const all = HT.friends().slice().sort((a, b) => (a.recv || a.created).localeCompare(b.recv || b.created));
  const ids = JSON.parse(get('fdiaries') || '{}'), sigs = JSON.parse(get('fbookSig') || '{}');
  if (!all.length && !Object.keys(ids).length) return;
  const vols = [];
  for (let i = 0; i < all.length; i += VOL) vols.push(all.slice(i, i + VOL));
  if (!vols.length) vols.push([]);
  for (const v of Object.keys(ids)) if (+v > vols.length) {
    try { await rename(ids[v], { trashed: true }); } catch (e) { if (e.auth) throw e; }
    delete ids[v]; delete sigs[v];
  }
  for (let k = 0; k < vols.length; k++) {
    const vol = String(k + 1), list = vols[k];
    let sig = 'f2|' + sigOf(list);
    if (ids[vol] && sigs[vol] === sig) continue;
    const thumbs = new Map();
    if (thumbsOn() && HT.thumb) for (const t of list) { try { thumbs.set(t.id, await HT.thumb(t)); } catch { /* senza miniatura */ } }
    const make = withThumbs => new Blob([B.docHTML(list, { friends: true, volume: k + 1, thumb: withThumbs ? (t => thumbs.get(t.id) || null) : null })], { type: 'text/html' });
    const send = async body => {
      let id = ids[vol] || await findFriendsDiary(folder, vol);
      if (id) {
        try { await updateMedia(id, body); return id; }
        catch (e) { if (e.auth) throw e; if (e.status !== 404) { try { await rename(id, { trashed: true }); } catch (e2) { if (e2.auth) throw e2; } } }
      }
      return (await uploadNew({ name: vol === '1' ? FFOLDER : `${FFOLDER} (${vol})`, mimeType: 'application/vnd.google-apps.document',
        description: 'Le orme che ti hanno mandato e che hai tenuto, da Waander Steps: si aggiorna da solo.', parents: [await diaryFolder(folder)], starred: true, appProperties: { ht: 'fdiary', vol } }, body)).id;
    };
    let id;
    try { id = await send(make(thumbs.size > 0)); }
    catch (e) {
      if (e.auth || !thumbs.size || !(e.status >= 400 && e.status < 500)) throw e;
      put('noThumbs', '1'); sig = 'f|' + sigOf(list);
      id = await send(make(false));
    }
    ids[vol] = id; sigs[vol] = sig;
    put('fdiaries', JSON.stringify(ids)); put('fbookSig', JSON.stringify(sigs));
  }
}

const pending = () => (window.HT ? window.HT.thoughts().filter(t => !t.synced).length + window.HT.friends().filter(f => !f.synced).length : 0)
  + JSON.parse(get('tomb') || '[]').length + JSON.parse(get('ftomb') || '[]').length;

/* ---------- pezzo di menu ---------- */
function renderMenu(force) {
  if (!menuBox || (!force && !menuBox.isConnected)) return;
  const { el, fmtDate, fmtTime } = window.HT;
  const kids = [el('h3', { text: 'Google Drive' })];
  if (status === 'unconfigured') {
    kids.push(el('p', { class: 'muted', text: 'Non ancora configurato: manca il codice Google in config.js. Indirizzo da registrare su Google:' }), el('p', { class: 'mono', text: REDIRECT }));
  } else if (!get('linked')) {
    const n = window.HT.thoughts().length;
    kids.push(el('p', { class: 'muted', text: (n ? `${n === 1 ? 'La tua orma è' : 'Le tue ' + n + ' orme sono'} solo su questo telefono. ` : '') + 'Collega il Drive per ritrovarle ovunque, con un diario sempre aggiornato. Steps vede solo la sua cartella.' }),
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
      ? `${n === 1 ? 'Un\'orma non è' : n + ' orme non sono'} ancora nel Drive.`
      : 'I diari sono nel Drive, nella cartella Waander Steps, e si leggono anche senza l\'app.' }));
    const dl = diaryLinks();
    if (dl) kids.splice(3, 0, dl);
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

window.HTDrive = { init, auto, forget, menuNode, tap, redirect: REDIRECT, linked: () => !!get('linked') };
})();
