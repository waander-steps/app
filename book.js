/* Waander Steps — il "libro" delle orme: nomi dei file, diario Google Doc, atlante HTML, KML.
   Usato sia dalla sincronizzazione con il Drive sia dall'esportazione ZIP. */
(() => {
'use strict';
const GREEN = '#00bd8c', ORANGE = '#fc6400', DEEP = '#0b5e4a', CREAM = '#fff8ee';
function footSVG(o = {}) {
  const fill = o.fill || GREEN, toes = o.toes || ORANGE;
  const st = o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.sw || 6}" stroke-linejoin="round" paint-order="stroke"` : '';
  return `<g transform="rotate(-10 50 50)"><g fill="${fill}"${st}><rect x="22" y="10" width="56" height="44" rx="22"/><path d="M31 46L23 60L42 51Z"/><ellipse cx="52" cy="80" rx="14" ry="12"/></g>`
    + `<g fill="${toes}"><circle cx="34" cy="33" r="4.6"/><circle cx="43.5" cy="28.5" r="5.1"/><circle cx="53.5" cy="26.5" r="5.6"/><circle cx="64.5" cy="28" r="6.4"/></g></g>`;
}
const pad = n => String(n).padStart(2, '0');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dayFmtI = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
// una data rovinata non ferma il diario: al suo posto niente
const dayFmt = { format: d => isNaN(d) ? '' : dayFmtI.format(d) };
const monthFmt = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const byDate = list => list.slice().sort((a, b) => a.created.localeCompare(b.created));
/* link a Google Maps nel percorso, senza "?q=": la conversione in documento Google toglieva i parametri */
const ll = t => `${Number(t.lat).toFixed(6)},${Number(t.lon).toFixed(6)}`;
const mapsLink = t => `https://www.google.com/maps/place/${ll(t)}/@${ll(t)},16z`;
const altTxt = t => t.alt != null ? `${Number(t.alt).toLocaleString('it-IT')}\u00a0m` : null;

/* "2026-12-01 09.42 Martinengo – Il campanile che galleggia…" */
function startOf(text, max = 42) {
  const one = String(text).replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max), sp = cut.lastIndexOf(' ');
  return (sp > 20 ? cut.slice(0, sp) : cut).replace(/[,.;:!?\s]+$/, '') + '…';
}
function fileBase(t) {
  const d = new Date(t.created);
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  const name = `${when}${t.place ? ' ' + t.place : ''} – ${startOf(t.text)}`;
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}
function describe(t) {
  const d = new Date(t.created);
  return [t.text, '', [`${dayFmt.format(d)}, ${timeFmt.format(d)}`, t.place, altTxt(t)].filter(Boolean).join(' · '),
    `${t.lat}, ${t.lon}`, mapsLink(t), '', 'Lasciato con Waander Steps'].join('\n');
}

/* Diario: HTML semplice che il Drive trasforma in un documento Google.
   Con opts.friends è il diario delle orme ricevute: ogni orma porta il nome di chi l'ha mandata. */
function docHTML(list, opts = {}) {
  const all = byDate(list), now = new Date(), fr = !!opts.friends;
  const title = fr ? `Orme degli amici${opts.volume > 1 ? ' (' + opts.volume + ')' : ''}` : `Le mie orme${opts.year ? ' ' + opts.year : ''}`;
  const unit = n => fr ? (n === 1 ? 'orma' : 'orme') : (n === 1 ? 'pensiero' : 'pensieri');
  const parts = [
    '<html><head><meta charset="utf-8"></head><body>',
    `<h1>${esc(title)}</h1>`,
    `<p><i>Diario di Waander Steps · ${all.length} ${unit(all.length)} · aggiornato il ${esc(dayFmt.format(now))} alle ${esc(timeFmt.format(now))}</i></p>`,
    fr
      ? '<p>Le orme che ti hanno mandato e che hai tenuto. Questo documento si aggiorna da solo a ogni sincronizzazione: le modifiche fatte qui si perdono al prossimo aggiornamento.</p>'
      : '<p>Questo documento si aggiorna da solo a ogni sincronizzazione. Le foto sono nella stessa cartella, con lo stesso nome del pensiero. Per correggere un pensiero usa «Correggi» nell\'app: le modifiche fatte qui si perdono al prossimo aggiornamento.</p>'
  ];
  let month = '';
  for (const t of all) {
    const d = new Date(t.created), m = monthFmt.format(d);
    if (m !== month) { month = m; parts.push(`<h2>${esc(m.charAt(0).toUpperCase() + m.slice(1))}</h2>`); }
    const head = [fr ? ((t.alias || t.from) ? `da ${t.alias || t.from}` : 'da un amico') : null, `${dayFmt.format(d)}, ${timeFmt.format(d)}`, t.place, altTxt(t)].filter(Boolean).join(' · ');
    const links = [`<a href="${esc(mapsLink(t))}">Sulla mappa</a>${fr && t.rounded ? ' (zona)' : ''}`];
    if (t.photoFileId) links.push(`<a href="https://drive.google.com/file/d/${encodeURIComponent(t.photoFileId)}/view">Foto</a>`);
    const th = opts.thumb ? opts.thumb(t) : null;
    parts.push(`<h3>${esc(head)}</h3>`);
    if (th && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(th)) parts.push(`<p><img src="${th}" width="300" height="203" alt="Cartolina"></p>`);
    parts.push(`<p>${esc(t.text).replace(/\n/g, '<br>')}</p>`,
      `<p><small>${links.join(' · ')}</small></p>`);
  }
  if (!all.length) parts.push(fr ? '<p>Nessuna orma degli amici, per ora.</p>' : '<p>Ancora nessuna orma.</p>');
  parts.push('</body></html>');
  return parts.join('\n');
}
/* nome dei file delle orme ricevute: "da Paolo – 2026-12-01 09.42 Pizzo Coca – Il vento…" */
const friendBase = t => (`da ${t.from || 'un amico'} – ` + fileBase(t)).slice(0, 120);

/* Atlante: una pagina che si apre in qualsiasi browser, con mappa, orme e foto accanto */
function atlasHTML(list, photoSrc) {
  const all = byDate(list);
  const data = all.map(t => ({
    d: t.created, text: t.text, lat: t.lat, lon: t.lon, alt: t.alt ?? null, place: t.place || null,
    photo: photoSrc(t) || null, maps: mapsLink(t)
  }));
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16));
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Atlante delle mie orme</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css" integrity="sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H" crossorigin="anonymous">
<style>
:root{--pine:#0b5e4a;--stamp:#e05a00;--bg:#fff;--ink:#10201f;--muted:#5b6b69;--line:#e1e7e5;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0c1716;--ink:#eaf2f0;--muted:#9fb2af;--line:#24413e;--card:#122220}}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header{background:var(--pine);color:#fff;padding:22px max(5vw,16px) 20px}
header>div{max-width:1100px;margin:0 auto}
h1{margin:0;font-size:clamp(28px,5vw,40px);line-height:1.05;letter-spacing:-.02em}
header p{margin:6px 0 0;opacity:.85}
#map{height:min(58vh,560px);background:#e9f1f2}
main{max-width:1100px;margin:0 auto;padding:24px max(5vw,16px) 48px}
h2{font-size:20px;margin:28px 0 10px;text-transform:capitalize}
.grid{align-items:start;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:14px}
.card{border:1px solid var(--line);background:var(--card);border-radius:14px;overflow:hidden;cursor:pointer;text-align:left;color:inherit;font:inherit;padding:0;display:flex;flex-direction:column}
.card img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block}
.card .b{padding:12px 14px}
.when{font-size:14px;color:var(--muted)}
.txt{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
.foot{background:none;border:0}
.foot .disc{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:#fff;border:3px solid #fc6400;box-shadow:0 2px 6px rgba(0,0,0,.35);box-sizing:border-box}
.foot.ph .disc{border-color:#00bd8c}
.foot svg{width:32px;height:32px;display:block}
.pop img{width:220px;max-width:100%;border-radius:8px;display:block;margin-bottom:6px}
.pop p{margin:2px 0}
footer{color:var(--muted);font-size:14px;padding:0 max(5vw,16px) 32px;max-width:1100px;margin:0 auto}
</style>
</head>
<body>
<header><div><h1>Le mie orme</h1><p id="sub"></p></div></header>
<div id="map"></div>
<main id="list"></main>
<footer>Fatto con Waander Steps. Mappa © OpenStreetMap, © CARTO. Le foto sono nella cartella accanto a questo file.</footer>
<script src="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js" integrity="sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH" crossorigin="anonymous"></script>
<script>
(function(){
var DATA=${json};
var FA='${footSVG({ fill: ORANGE, toes: CREAM })}';
var FP='${footSVG({ fill: ORANGE, toes: GREEN })}';
var day=new Intl.DateTimeFormat('it-IT',{day:'numeric',month:'long',year:'numeric'});
var hm=new Intl.DateTimeFormat('it-IT',{hour:'2-digit',minute:'2-digit'});
var mon=new Intl.DateTimeFormat('it-IT',{month:'long',year:'numeric'});
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e;}
function when(p){var d=new Date(p.d);return [day.format(d)+', '+hm.format(d),p.place,p.alt!=null?p.alt.toLocaleString('it-IT')+'\u00a0m':null].filter(Boolean).join(' · ');}
var d0=DATA.length?day.format(new Date(DATA[0].d)):'',d1=DATA.length?day.format(new Date(DATA[DATA.length-1].d)):'';
document.getElementById('sub').textContent=DATA.length?DATA.length+(DATA.length===1?' pensiero':' pensieri')+(d0===d1?', il '+d0:', dal '+d0+' al '+d1):'Ancora nessuna orma';
var map=null,marks=[];
if(window.L){
  map=L.map('map',{scrollWheelZoom:false});
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',{maxZoom:19,subdomains:'abcd',attribution:'© OpenStreetMap © CARTO'}).addTo(map);
  DATA.forEach(function(p,i){
    var a=(i*37%50)-25;
    var ic=L.divIcon({className:'foot'+(p.photo?' ph':''),html:'<span class="disc"><svg viewBox="0 0 100 100" style="transform:rotate('+a+'deg)">'+(p.photo?FP:FA)+'</svg></span>',iconSize:[44,44],iconAnchor:[22,22]});
    var box=el('div','pop');
    if(p.photo){var im=el('img');im.src=p.photo;im.alt='';im.onerror=function(){im.remove();};box.appendChild(im);}
    box.appendChild(el('p','when',when(p)));box.appendChild(el('p',null,p.text));
    marks.push(L.marker([p.lat,p.lon],{icon:ic}).bindPopup(box,{maxWidth:240}).addTo(map));
  });
  if(DATA.length>1)map.fitBounds(L.latLngBounds(DATA.map(function(p){return [p.lat,p.lon];})).pad(.15),{maxZoom:15});
  else if(DATA.length)map.setView([DATA[0].lat,DATA[0].lon],14);
  else map.setView([42.4,12.6],5);
}else{document.getElementById('map').style.display='none';}
var list=document.getElementById('list'),cur='',grid=null;
DATA.slice().reverse().forEach(function(p){
  var i=DATA.indexOf(p),m=mon.format(new Date(p.d));
  if(m!==cur){cur=m;list.appendChild(el('h2',null,m));grid=el('div','grid');list.appendChild(grid);}
  var c=el('button','card');c.type='button';
  if(p.photo){var im=el('img');im.src=p.photo;im.alt='';im.loading='lazy';im.onerror=function(){im.remove();};c.appendChild(im);}
  var b=el('div','b');b.appendChild(el('div','when',when(p)));b.appendChild(el('p','txt',p.text));c.appendChild(b);
  c.onclick=function(){if(!map)return;map.flyTo([p.lat,p.lon],16,{duration:.8});marks[i].openPopup();window.scrollTo({top:0,behavior:'smooth'});};
  grid.appendChild(c);
});
})();
</script>
</body>
</html>`;
}

function kml(list) {
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
  const x = s => String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
  const marks = byDate(list).map(t => `<Placemark><name>${x(dayFmt.format(new Date(t.created)))}${t.place ? ' · ' + x(t.place) : ''}</name><description>${x(t.text)}</description><TimeStamp><when>${x(t.created)}</when></TimeStamp><Point><coordinates>${num(t.lon)},${num(t.lat)}${t.alt != null ? ',' + num(t.alt) : ''}</coordinates></Point></Placemark>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Le mie orme</name>\n${marks}\n</Document></kml>`;
}

window.HTBook = { footSVG, GREEN, ORANGE, DEEP, CREAM, fileBase, friendBase, describe, docHTML, atlasHTML, kml, startOf };
})();
