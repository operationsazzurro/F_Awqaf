import { readSchedule } from './schedule.js';

// Both values are public by design: what each person can see or change is enforced by the database rules.
const SUPABASE_URL = 'https://bymdxtlbtcvsoqfcmbaa.supabase.co';
const SUPABASE_KEY = 'sb_publishable_VoSR6DTp6pwLwQ0V6xEuXA_QKl6CF_0';
const LOGIN_DOMAIN = '@fujairah.invalid'; // "zone1" signs in as zone1@fujairah.invalid
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const app = $('#app'), dialog = $('#dialog');
const S = { user: null, mosques: [], byId: new Map(), zones: [], zone: '', q: '', me: null, tab: 'list', status: '', route: null, view: 'home',
  months: [], month: '', entries: null, byMosque: new Map(), loadedAt: 0, f: { date: '', zone: '', status: '', q: '' }, shown: 200 };
let map, layer, routeLayer;

const store = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch { /* private mode */ } } };
function must({ data, error }) {
  if (!error) return data;
  if (['PGRST205', 'PGRST202', '42P01'].includes(error.code)) throw new Error('The schedule tables are missing. Run supabase/1-setup.sql in Supabase.');
  if (/fetch|network/i.test(error.message)) throw new Error('No connection. Check your internet and try again.');
  throw new Error(error.message || 'Something went wrong. Please try again.');
}
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3500); }
const isAdmin = () => S.user?.role === 'admin';
const canMark = () => Boolean(S.user); // managers and admins in every zone, supervisors in their own
const ROLES = { supervisor: 'Site supervisor', manager: 'Manager', admin: 'Admin' };

/* ---------- helpers ---------- */
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const touch = matchMedia('(pointer: coarse)').matches;
const spot = (p) => `${p.latitude},${p.longitude}`;
const directions = (m, from) => `https://www.google.com/maps/dir/?api=1${from ? `&origin=${encodeURIComponent(from)}` : ''}&destination=${encodeURIComponent(spot(m))}&travelmode=driving${touch ? '&dir_action=navigate' : ''}`;
const pinUrl = (m) => `https://maps.google.com/?q=${m.latitude},${m.longitude}`;
const placed = (m) => m.latitude !== null && m.longitude !== null;
const zc = (z) => `z${/^[1-4]$/.test(String(z).replace(/\D/g, '')) ? String(z).replace(/\D/g, '') : 'x'}`;
const no = (m) => Number(m.mosque_number) || 99999;
const plate = (m) => `<div class="plate ${zc(m.zone)}">${esc(m.mosque_number)}<small>${esc(m.zone)}</small></div>`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
const dayText = (d, o = { weekday: 'long', day: 'numeric', month: 'long' }) => new Date(`${d}T00:00`).toLocaleDateString('en-GB', o);
const shortDay = (d) => dayText(d, { day: 'numeric', month: 'short' });
const monthName = (ym) => dayText(`${ym}-01`, { month: 'long', year: 'numeric' });
const when = (t) => new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const nextMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
function km(a, b) {
  const r = Math.PI / 180, h = Math.sin((b.latitude - a.latitude) * r / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin((b.longitude - a.longitude) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const dist = (d) => d < 1 ? `${Math.round(d * 100) * 10} m` : `${d.toFixed(1)} km`;
function locate() {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error('This device cannot share its location.'));
    navigator.geolocation.getCurrentPosition((p) => ok({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => fail(new Error(e.code === 1 ? 'Location is blocked. Allow it for this site in your browser settings.' : 'Could not find your location. Try again outdoors.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  });
}

/* ---------- schedule data ---------- */
const STATE = { done: 'Done', not_done: 'Not done', late: 'Not updated', due: 'Scheduled' };
const state = (e) => e.status || (e.work_date < today() ? 'late' : 'due');
// A supervisor only receives the schedule of their own zones
const mine = (m) => S.user?.role !== 'supervisor' || S.user.zones.includes(m.zone);
const jobsOf = (m) => S.byMosque.get(m.id) || [];
// What each choice in the home page's Cleaning dropdown means, for the loaded month
const STATUS = {
  today: ['Scheduled today', (j) => j.some((e) => e.work_date === today())],
  not_done: ['Not done', (j) => j.some((e) => e.status === 'not_done')],
  late: ['Not updated', (j) => j.some((e) => state(e) === 'late')],
  done: ['All done', (j) => j.length > 0 && j.every((e) => e.status === 'done')],
  none: ['No schedule', (j) => !j.length],
};
async function readAll(make) {
  const size = 1000, first = await make().range(0, size - 1); must(first);
  const rest = await Promise.all(Array.from({ length: Math.max(0, Math.ceil(first.count / size) - 1) }, (_, i) => make().range((i + 1) * size, (i + 2) * size - 1)));
  return [first, ...rest].flatMap(must);
}
async function loadSchedule(month) {
  const end = (asc) => sb.from('fuj_schedule').select('work_date').order('work_date', { ascending: asc }).limit(1);
  const [a, b] = (await Promise.all([end(true), end(false)])).map(must);
  S.months = [];
  if (a.length) for (let m = a[0].work_date.slice(0, 7); m <= b[0].work_date.slice(0, 7); m = nextMonth(m)) S.months.push(m);
  const now = today().slice(0, 7), want = month || S.month;
  const pick = S.months.includes(want) ? want : S.months.includes(now) ? now : S.months.find((m) => m > now) || S.months.at(-1) || '';
  const rows = pick ? await readAll(() => sb.from('fuj_schedule').select('id,mosque_id,work_date,task,status,note,updated_by_name,updated_at', { count: 'exact' })
    .gte('work_date', `${pick}-01`).lt('work_date', `${nextMonth(pick)}-01`).order('work_date').order('id')) : [];
  if (pick !== S.month) S.f.date = today().startsWith(pick) && pick ? today() : '';
  S.month = pick; S.entries = rows.filter((e) => S.byId.has(e.mosque_id)); S.loadedAt = Date.now(); group();
}
function group() { S.byMosque = new Map(); for (const e of S.entries) { const l = S.byMosque.get(e.mosque_id); if (l) l.push(e); else S.byMosque.set(e.mosque_id, [e]); } }
async function refresh(month) { await loadSchedule(month); draw(); }
const draw = () => { if (S.view === 'schedule') renderSchedule(); else fillStatus(), render(); };
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.user && S.entries && !dialog.open && Date.now() - S.loadedAt > 60_000) refresh().catch(() => { /* keep what is shown */ });
});

/* ---------- sign in ---------- */
function gate() {
  if (map) { map.remove(); map = null; }
  app.innerHTML = `<main class="gate"><div>
    <header><img src="icon.svg" alt=""><h1>Fujairah AWQAF Project</h1><p>Mosques in Fujairah, their locations and cleaning schedule.</p></header>
    <form><label>Username or email<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <p class="err" role="alert"></p><button class="btn go">Sign in</button></form>
    <button class="btn guest" type="button">Continue as guest</button></div></main>`;
  $('.guest').onclick = () => { store.set('guest', '1'); start(); };
  onSubmit($('form'), async (f) => {
    const { error } = await sb.auth.signInWithPassword({ email: loginEmail(f.username), password: f.password });
    if (error) throw new Error(error.code === 'invalid_credentials' ? 'Wrong username or password.' : error.message);
    await loadUser(); store.set('guest'); S.zone = ''; await start();
  });
}
async function loadUser() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { S.user = null; return; }
  S.user = must(await sb.from('fuj_profiles').select('*').eq('id', session.user.id).maybeSingle());
  if (!S.user) { await sb.auth.signOut({ scope: 'local' }); throw new Error('This account has no access to the Fujairah app yet. Ask the admin to add it.'); }
}
function onSubmit(form, fn) {
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = $('button:not([type=button])', form), err = $('.err', form);
    b.disabled = true; if (err) err.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); }
    catch (x) { if (err) err.textContent = x.message; else toast(x.message); }
    finally { b.disabled = false; }
  };
}

/* ---------- home: mosque list and map ---------- */
async function start() {
  if (!S.user && !store.get('guest')) return gate();
  app.innerHTML = '<p class="empty">Loading mosques…</p>';
  try {
    S.mosques = (await readAll(() => sb.from('mosques').select('*', { count: 'exact' }).order('id')))
      .map((m) => ({ ...m, name: m.name.trim(), _s: norm([m.mosque_number, m.name, m.location, m.zone].join(' ')) }));
    S.byId = new Map(S.mosques.map((m) => [m.id, m]));
    S.zones = [...new Set(S.mosques.map((m) => m.zone).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch (e) { app.innerHTML = `<div class="empty"><p>${esc(e.message)}</p><button class="btn">Try again</button></div>`; $('button', app).onclick = start; return; }
  if (S.user?.role === 'supervisor' && S.user.zones.length === 1) S.zone = S.user.zones[0]; // open on their own mosques
  shell();
  if (S.user) try { await refresh(); } catch (e) { toast(e.message); }
}
function header() {
  const nav = (v, t) => `<button data-a="${v}" ${S.view === v ? 'aria-current="page"' : ''}>${t}</button>`;
  return `<header class="top"><h1>Fujairah AWQAF</h1>${S.user ? nav('home', 'Mosques') + nav('schedule', 'Schedule') : ''}${isAdmin() ? '<button data-a="admin">Admin</button>' : ''}
    <button data-a="${S.user ? 'logout' : 'login'}">${S.user ? 'Sign out' : 'Sign in'}</button></header>`;
}
function wireHeader() {
  $('.top').onclick = async (e) => {
    const a = e.target.dataset.a;
    if ((a === 'home' || a === 'schedule') && a !== S.view) {
      S.view = a; S.route = null; shell();
      if (Date.now() - S.loadedAt > 60_000) refresh().catch((x) => toast(x.message));
    }
    if (a === 'admin') adminPanel();
    if (a === 'login') { store.set('guest'); gate(); }
    if (a === 'logout') { await sb.auth.signOut({ scope: 'local' }); Object.assign(S, { user: null, entries: null, byMosque: new Map(), months: [], month: '', status: '', view: 'home', f: { date: '', zone: '', status: '', q: '' } }); store.set('guest'); gate(); }
  };
}
function fillStatus() {
  const el = $('#cs'); if (!el) return;
  const ready = S.entries && S.month;
  el.innerHTML = `<option value="">${!S.entries ? 'Loading schedule…' : ready ? 'Any status' : 'No schedule yet'}</option>${ready ? Object.entries(STATUS).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join('') : ''}`;
  el.disabled = !ready; el.value = S.status;
}
function shell() {
  if (map) { map.remove(); map = null; }
  if (S.view === 'schedule') {
    app.innerHTML = `<div class="shell view-schedule">${header()}<main class="sched"><div></div></main></div>`;
    wireHeader(); return renderSchedule();
  }
  app.innerHTML = `<div class="shell show-${S.tab}">${header()}
    <div class="bar"><div class="search"><label for="q">Search</label><input id="q" type="search" placeholder="Name, area or mosque number" autocomplete="off"></div>
      <div class="zone"><label for="z">Zone</label><select id="z" aria-label="Zone"><option value="">All zones</option>${S.zones.map((z) => `<option>${esc(z)}</option>`).join('')}</select></div>
      ${S.user ? '<div class="zone"><label for="cs">Cleaning</label><select id="cs" aria-label="Cleaning status"></select></div>' : ''}
      <button class="btn" id="near" aria-pressed="${!!S.me}">Nearest to me</button></div>
    <main class="main"><section class="list" aria-label="Mosques"></section><section class="mapside" aria-label="Map"><div id="route" hidden></div><div id="map"></div></section></main>
    <nav class="tabs" role="tablist"><button role="tab" data-tab="list">List</button><button role="tab" data-tab="map">Map</button></nav></div>`;
  wireHeader(); fillStatus();
  $('#q').value = S.q; $('#z').value = S.zone;
  if ($('#cs')) $('#cs').onchange = (e) => { S.status = e.target.value; render(true); };
  $('#q').oninput = (e) => { S.q = e.target.value; render(true); };
  $('#z').onchange = (e) => { S.zone = e.target.value; render(true); };
  $('#near').onclick = async (e) => {
    const b = e.currentTarget;
    if (S.me) S.me = null;
    else { b.disabled = true; b.textContent = 'Locating…'; try { S.me = await locate(); } catch (x) { toast(x.message); } b.disabled = false; b.textContent = 'Nearest to me'; }
    b.setAttribute('aria-pressed', !!S.me); render(true);
  };
  app.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => tab(b.dataset.tab); });
  map = L.map('map').setView([25.3, 56.25], 10);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
  map.attributionControl.setPrefix(false);
  const key = L.control({ position: 'topright' });
  key.onAdd = () => { const el = L.DomUtil.create('div', 'key'); el.innerHTML = S.zones.map((z) => `<span><i class="${zc(z)}"></i>${esc(z)}</span>`).join(''); return el; };
  key.addTo(map);
  layer = L.featureGroup().addTo(map); routeLayer = L.featureGroup().addTo(map);
  S.route = null;
  map.on('zoomend', declutter);
  tab(S.tab); render(true);
}
function tab(t) {
  S.tab = t; $('.shell').className = `shell show-${t}${S.route ? ' routing' : ''}`;
  app.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === t));
  if (t === 'map') { map.invalidateSize(); if (S.route) fitRoute(); else fit(); }
}
function visible() {
  const words = norm(S.q).split(' ').filter(Boolean), q = S.q.trim();
  const out = S.mosques.filter((m) => (!S.zone || m.zone === S.zone) && (!S.entries || !S.status || (mine(m) && !m.closed && STATUS[S.status][1](jobsOf(m)))) && words.every((w) => m._s.includes(w)));
  return out.sort((a, b) => (b.mosque_number === q) - (a.mosque_number === q) || (S.me ? (placed(b) - placed(a)) || (placed(a) ? km(S.me, a) - km(S.me, b) : 0) : 0) || no(a) - no(b));
}
const fit = () => { if (S.route || !layer.getLayers().length) return; map.fitBounds(S.me ? L.latLngBounds([[S.me.latitude, S.me.longitude], ...visible().filter(placed).slice(0, 5).map((m) => [m.latitude, m.longitude])]) : layer.getBounds(), { padding: [36, 36], maxZoom: 15, animate: false }); };

// One line per mosque on the home list: today's entry, otherwise the next one, plus anything that needs attention
function follow(m) {
  if (m.closed) return '<span class="fu none"><b>Closed</b></span>';
  if (!S.user || !S.entries || !S.month || !mine(m)) return '';
  const j = jobsOf(m); if (!j.length) return '<span class="fu none">No schedule</span>';
  const n = (s) => j.filter((e) => state(e) === s).length, t = today(), nxt = j.find((e) => e.work_date === t) || j.find((e) => e.work_date > t && !e.status);
  const bad = [n('not_done') && `${n('not_done')} not done`, n('late') && `${n('late')} not updated`].filter(Boolean).join(', ');
  return `<span class="fu ${n('done') === j.length ? 'clear' : 'cyc'}">${n('done')} of ${j.length} done in ${dayText(`${S.month}-01`, { month: 'long' })}</span>${bad ? `<span class="fu pending">${bad}</span>` : ''}
    ${nxt ? `<span class="fu cyc">${nxt.work_date === t ? `Today: ${STATE[state(nxt)]}` : `Next: ${shortDay(nxt.work_date)}`}</span>` : ''}`;
}
const rowClass = (m) => { if (m.closed) return 'shut'; const j = S.user && S.entries ? jobsOf(m) : []; return !j.length ? '' : STATUS.not_done[1](j) || STATUS.late[1](j) ? 'review' : STATUS.done[1](j) ? 'ok' : ''; };
function render(refit) {
  const rows = visible(), list = $('.list'), shut = rows.filter((m) => m.closed).length; if (!list) return;
  list.innerHTML = `<div class="count"><span role="status">${rows.length} ${rows.length === 1 ? 'mosque' : 'mosques'}${shut && shut < rows.length ? `, ${shut} closed` : ''}${S.me ? ', nearest first' : ''}</span></div>` + (rows.length ? `<ul class="rows">${rows.map((m) => `
    <li class="row ${rowClass(m)}">${plate(m)}
    <button class="open" data-id="${m.id}"><span class="en big">${esc(m.name)}</span><span class="meta">${[m.location, S.me && placed(m) && dist(km(S.me, m))].filter(Boolean).map(esc).join(' · ')}</span>${follow(m)}</button>
    ${placed(m) ? `<button class="btn go" data-go="${m.id}" aria-label="Directions to ${esc(m.name)}">Directions</button>` : '<span class="nopin">No location yet</span>'}</li>`).join('')}</ul>`
    : '<div class="empty"><p>No mosque matches this search.</p><button class="btn" data-clear>Show all mosques</button></div>');
  if (refit) list.scrollTop = 0;
  list.onclick = (e) => {
    const b = e.target.closest('[data-id]'), go = e.target.closest('[data-go]');
    if (b) details(Number(b.dataset.id));
    if (go) openRoute(Number(go.dataset.go));
    if (e.target.closest('[data-clear]')) { S.q = S.zone = S.status = ''; $('#q').value = $('#z').value = ''; if ($('#cs')) $('#cs').value = ''; render(true); }
  };
  layer.clearLayers();
  const spots = new Map(); // mosques sharing one coordinate share one pin
  for (const m of rows.filter(placed)) spots.set(spot(m), [...(spots.get(spot(m)) || []), m]);
  for (const ms of spots.values()) {
    const m = ms.find((x) => !x.closed) || ms[0], nos = ms.map((x) => x.mosque_number).join(' · '), names = ms.map((x) => `${x.mosque_number} ${x.name}`).join(', '), w = 14 + nos.length * 8;
    const pin = L.marker([m.latitude, m.longitude], { title: names, alt: names, riseOnHover: true, icon: L.divIcon({ className: 'pinbox', html: `<div class="pin ${m.closed ? 'zx' : zc(m.zone)}">${esc(nos)}</div>`, iconSize: [w, 24], iconAnchor: [w / 2, 31], popupAnchor: [0, -28] }) })
      .bindPopup(() => {
        const el = document.createElement('div');
        el.innerHTML = ms.map((x) => `<div class="item"><span class="en big">${esc(x.name)}</span><span class="meta">No. ${esc(x.mosque_number)} · ${esc(x.zone)}</span>${follow(x)}
          <div class="acts"><button class="btn go" data-go="${x.id}">Directions</button><button class="btn" data-id="${x.id}">Details</button></div></div>`).join('');
        el.onclick = (e) => { if (e.target.dataset.id) details(Number(e.target.dataset.id)); if (e.target.dataset.go) openRoute(Number(e.target.dataset.go)); };
        return el;
      }).addTo(layer);
    pin.w = w;
  }
  if (S.me) L.circleMarker([S.me.latitude, S.me.longitude], { radius: 8, color: '#fff', weight: 3, fillColor: '#1673e6', fillOpacity: 1 }).bindTooltip('You are here').addTo(layer);
  if (refit) fit();
  if (!S.route) declutter();
}
// Where numbers would cover each other, keep the first and show the rest as dots until there is room.
function declutter() {
  const taken = [];
  layer.eachLayer((l) => {
    if (!l.w) return;
    const p = map.project(l.getLatLng()), r = (l.w + 2) / 2;
    const dot = map.getZoom() < 17 && taken.some((q) => Math.abs(q.x - p.x) < q.r + r && Math.abs(q.y - p.y) < 28);
    if (!dot) taken.push({ x: p.x, y: p.y, r });
    l.getElement()?.firstElementChild.classList.toggle('dot', dot);
    l.setZIndexOffset(dot ? 0 : 1000);
  });
}

/* ---------- directions, shown in the map section ---------- */
async function openRoute(id) {
  const m = S.byId.get(id); if (!m || !placed(m)) return;
  if (S.view !== 'home') { S.view = 'home'; shell(); }
  map.closePopup();
  S.route = { m, from: null, text: '', note: '' };
  drawRoute(); tab('map'); await routeFromHere();
}
async function routeFromHere() {
  const rt = S.route;
  Object.assign(rt, { text: '', from: null, note: 'Finding your location…' }); drawRoute();
  try {
    const p = await locate();
    if (S.route !== rt || rt.text) return; // closed, or a start was typed meanwhile
    rt.from = p; rt.note = p.accuracy > 1000 ? `This device's location is only accurate to about ${Math.round(p.accuracy / 1000)} km. Type your starting place if it looks wrong.` : '';
  } catch (e) { if (S.route !== rt || rt.text) return; rt.note = `${e.message} You can also type a starting place.`; }
  drawRoute();
}
function closeRoute() { S.route = null; drawRoute(); map.invalidateSize(); fit(); }
function fitRoute() {
  const { m, from } = S.route;
  if (from) map.fitBounds([[from.latitude, from.longitude], [m.latitude, m.longitude]], { padding: [50, 50], maxZoom: 16, animate: false }); else map.setView([m.latitude, m.longitude], 16, { animate: false });
}
function drawRoute() {
  const box = $('#route'), rt = S.route; if (!box) return;
  routeLayer.clearLayers(); box.hidden = !rt;
  $('.shell').classList.toggle('routing', !!rt);
  if (rt) layer.remove(); else if (!map.hasLayer(layer)) { layer.addTo(map); declutter(); }
  if (!rt) { box.innerHTML = ''; return; }
  const { m, from } = rt, origin = rt.text || (from && spot(from));
  box.innerHTML = `<div class="rhead"><h2>Directions</h2>${X}</div>
    <form class="rform"><label for="rf">From</label><input id="rf" name="from" value="${esc(rt.text || (from ? 'My location' : ''))}" placeholder="Type a starting place" autocomplete="off">
      <span>To</span><p>${esc(m.name)} <span class="meta-i">No. ${esc(m.mosque_number)}</span></p></form>
    ${rt.note ? `<p class="meta" role="status">${esc(rt.note)}</p>` : ''}
    <div class="acts"><a class="btn go" href="${esc(directions(m, origin))}" target="_blank" rel="noopener">${touch ? 'Start navigation' : 'Open in Google Maps'}</a>
      ${from ? `<span class="meta">${dist(km(from, m))} in a straight line</span>` : '<button class="btn" type="button" data-here>Use my location</button>'}</div>`;
  $('.x', box).onclick = closeRoute;
  if ($('[data-here]', box)) $('[data-here]', box).onclick = routeFromHere;
  const input = $('#rf'), apply = () => { const v = input.value.trim(); if (!v || v === 'My location' || v === rt.text) return; Object.assign(rt, { text: v, from: null, note: '' }); drawRoute(); };
  input.onfocus = () => input.select(); input.onchange = apply;
  $('form', box).onsubmit = (e) => { e.preventDefault(); apply(); };
  const to = [m.latitude, m.longitude];
  if (from) {
    const a = [from.latitude, from.longitude];
    L.polyline([a, to], { color: '#1673e6', weight: 4, dashArray: '2 10' }).addTo(routeLayer);
    L.circleMarker(a, { radius: 9, color: '#fff', weight: 3, fillColor: '#1673e6', fillOpacity: 1 }).bindTooltip('From: you', { permanent: true, direction: 'top', offset: [0, -8] }).addTo(routeLayer);
  }
  const w = 36 + m.mosque_number.length * 8;
  L.marker(to, { alt: `To: ${m.name}`, icon: L.divIcon({ className: '', html: `<div class="pin ${zc(m.zone)}">To: ${esc(m.mosque_number)}</div>`, iconSize: [w, 24], iconAnchor: [w / 2, 31] }) }).addTo(routeLayer);
  map.invalidateSize(); fitRoute();
}

/* ---------- schedule page ---------- */
function statusCell(e) {
  const s = state(e), can = canMark() && e.work_date <= today() && mine(S.byId.get(e.mosque_id));
  return `<div class="mark">${e.status || !can ? `<span class="st ${s}">${STATE[s]}</span>` : ''}${!can ? '' : e.status ? `<button class="btn" data-set="" data-e="${e.id}">Undo</button>`
    : `<button class="btn go" data-set="done" data-e="${e.id}">Done</button><button class="btn bad" data-set="not_done" data-e="${e.id}">Not done</button>`}</div>`;
}
const jobMeta = (e) => `${e.note ? `<span class="fu">Reason: ${esc(e.note)}</span>` : ''}${e.status ? `<span class="meta">Updated by ${esc(e.updated_by_name)}, ${when(e.updated_at)}</span>` : ''}`;
function wireMarks(root, after) {
  root.querySelectorAll('[data-e]').forEach((b) => { b.onclick = async () => {
    const e = S.entries.find((x) => x.id === Number(b.dataset.e));
    if (b.dataset.set === 'not_done') return askReason(e, after);
    const all = root.querySelectorAll(`[data-e="${e.id}"]`);
    all.forEach((x) => { x.disabled = true; });
    try { await setStatus(e, b.dataset.set || null); after(); } catch (x) { toast(x.message); all.forEach((y) => { y.disabled = false; }); }
  }; });
}
async function setStatus(e, status, note = null) {
  const r = must(await sb.rpc('fuj_set_status', { p_id: e.id, p_status: status, p_note: note }));
  Object.assign(e, { status: r.status, note: r.note, updated_by_name: r.updated_by_name, updated_at: r.updated_at });
  toast(status ? `Marked as ${STATE[status].toLowerCase()}` : 'Status cleared'); draw();
}
function askReason(e, after) {
  const m = S.byId.get(e.mosque_id), back = dialog.open;
  dialog.onclick = null;
  open(`<div class="dhead"><div><h2>Not done: ${esc(m.mosque_number)} ${esc(m.name)}</h2><p class="meta">${esc(e.task)}, ${dayText(e.work_date)}</p></div>${X}</div>
    <form class="dlgf"><label>Reason (optional)<textarea name="note" maxlength="500" placeholder="For example: mosque was closed"></textarea></label><p class="err" role="alert"></p>
    <div class="acts" style="margin-top:12px"><button class="btn bad solid">Save as not done</button></div></form>`);
  onSubmit($('form', dialog), async (d) => { await setStatus(e, 'not_done', d.note); if (back) after(); else dialog.close(); });
}
function renderSchedule() {
  const box = $('.sched>div'); if (!box) return;
  if (!S.entries) { box.innerHTML = '<p class="empty">Loading schedule…</p>'; return; }
  if (!S.month) {
    box.innerHTML = `<div class="empty"><p>${isAdmin() ? 'No cleaning schedule has been uploaded yet.' : 'No cleaning schedule is available for you yet.'}</p>${isAdmin() ? '<button class="btn go">Upload schedule</button>' : ''}</div>`;
    if (isAdmin()) $('button', box).onclick = uploadPanel; return;
  }
  const f = S.f, words = norm(f.q).split(' ').filter(Boolean), zones = S.user.role === 'supervisor' ? S.zones.filter((z) => S.user.zones.includes(z)) : S.zones;
  const days = [...new Set(S.entries.map((e) => e.work_date))];
  if (f.date && !days.includes(f.date)) days.push(f.date), days.sort();
  const base = S.entries.filter((e) => { const m = S.byId.get(e.mosque_id); return (!f.date || e.work_date === f.date) && (!f.zone || m.zone === f.zone) && words.every((w) => m._s.includes(w)); });
  const rows = base.filter((e) => !f.status || state(e) === f.status)
    .sort((a, b) => a.work_date.localeCompare(b.work_date) || S.byId.get(a.mosque_id).zone.localeCompare(S.byId.get(b.mosque_id).zone, undefined, { numeric: true }) || no(S.byId.get(a.mosque_id)) - no(S.byId.get(b.mosque_id)) || a.id - b.id);
  const sum = new Map(zones.filter((z) => !f.zone || z === f.zone).map((z) => [z, { n: 0, done: 0, not_done: 0, late: 0, due: 0 }])), tot = { n: 0, done: 0, not_done: 0, late: 0, due: 0 };
  for (const e of base) for (const c of [sum.get(S.byId.get(e.mosque_id).zone), tot]) if (c) { c.n++; c[state(e)]++; }
  const cells = (c) => ['n', 'done', 'not_done', 'late', 'due'].map((k) => `<td>${c[k]}</td>`).join('');
  const opt = (v, t, now) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(t)}</option>`, keep = document.activeElement?.id === 'fq';
  let last = '';
  box.innerHTML = `<div class="filters">
      <label>Month<select id="fm">${S.months.map((m) => opt(m, monthName(m), S.month)).join('')}</select></label>
      <label>Date<select id="fd">${opt('', 'Whole month', f.date)}${days.map((d) => opt(d, `${dayText(d, { weekday: 'short', day: 'numeric', month: 'short' })}${d === today() ? ' (today)' : ''}`, f.date)).join('')}</select></label>
      <label>Zone<select id="fz">${opt('', zones.length > 1 ? 'All zones' : zones[0] || 'No zone', f.zone)}${zones.length > 1 ? zones.map((z) => opt(z, z, f.zone)).join('') : ''}</select></label>
      <label>Status<select id="fs">${opt('', 'Any status', f.status)}${Object.entries(STATE).map(([k, t]) => opt(k, t, f.status)).join('')}</select></label></div>
    <label>Search<input id="fq" type="search" placeholder="Name, area or mosque number" autocomplete="off" value="${esc(f.q)}"></label>
    <table class="sum"><thead><tr><th scope="col">${f.date ? shortDay(f.date) : monthName(S.month)}</th><th scope="col">Total</th><th scope="col">Done</th><th scope="col">Not done</th><th scope="col">Not updated</th><th scope="col">Scheduled</th></tr></thead>
      <tbody>${[...sum].map(([z, c]) => `<tr><th scope="row">${esc(z)}</th>${cells(c)}</tr>`).join('')}</tbody>${sum.size > 1 ? `<tfoot><tr><th scope="row">All zones</th>${cells(tot)}</tr></tfoot>` : ''}</table>
    <div>${rows.slice(0, S.shown).map((e) => {
      const m = S.byId.get(e.mosque_id), head = e.work_date !== last ? `${last ? '</ul>' : ''}<h2 class="dayhead">${dayText(e.work_date)}</h2><ul class="jobs">` : ''; last = e.work_date;
      return `${head}<li>${plate(m)}<div><button class="name" data-id="${m.id}">${esc(m.name)}</button><span class="meta">${[m.location, e.task].filter(Boolean).map(esc).join(' · ')}</span>${jobMeta(e)}</div>${statusCell(e)}</li>`;
    }).join('')}${last ? '</ul>' : `<p class="empty">${f.date && !f.zone && !f.status && !f.q ? `Nothing is scheduled on ${dayText(f.date)}.` : 'Nothing matches these filters.'}</p>`}
    ${rows.length > S.shown ? `<div class="empty"><button class="btn" id="fmore">Show more (${rows.length - S.shown} left)</button></div>` : ''}</div>`;
  const on = (id, k) => { $(id).onchange = (e) => { f[k] = e.target.value; S.shown = 200; renderSchedule(); }; };
  on('#fd', 'date'); on('#fz', 'zone'); on('#fs', 'status');
  $('#fm').onchange = (e) => { e.target.disabled = true; refresh(e.target.value).catch((x) => { toast(x.message); renderSchedule(); }); };
  $('#fq').oninput = (e) => { f.q = e.target.value; S.shown = 200; const at = e.target.selectionStart; renderSchedule(); $('#fq').setSelectionRange(at, at); };
  if (keep) $('#fq').focus();
  if ($('#fmore')) $('#fmore').onclick = () => { S.shown += 200; renderSchedule(); };
  box.querySelectorAll('[data-id]').forEach((b) => { b.onclick = () => details(Number(b.dataset.id)); });
  wireMarks(box, () => {});
}

/* ---------- dialogs ---------- */
const X = '<button class="x" type="button" aria-label="Close">×</button>';
function open(html) {
  dialog.innerHTML = `<div class="dlg">${html}</div>`;
  dialog.querySelectorAll('.x').forEach((b) => { b.onclick = () => dialog.close(); });
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
dialog.addEventListener('click', (e) => { if (e.target === dialog && !$('form', dialog)) dialog.close(); });
function details(id) {
  const m = S.byId.get(id); if (!m) return;
  const row = (k, v) => v === null || v === undefined || v === '' ? '' : `<dt>${k}</dt><dd>${esc(v)}</dd>`, jobs = jobsOf(m);
  open(`<div class="dhead">${plate(m)}<div><h2>${esc(m.name)}</h2><p class="meta">${esc(m.location)}</p></div>${X}</div>${m.closed ? '<p class="closed-note">This mosque is closed.</p>' : ''}
    ${placed(m) ? `<div class="acts"><button class="btn go" data-go>Directions</button><a class="btn" href="${esc(pinUrl(m))}" target="_blank" rel="noopener">Open in Google Maps</a><button class="btn" data-share>Share location</button></div>` : '<p class="meta">No location has been added for this mosque yet.</p>'}
    <dl>${S.me && placed(m) ? row('Distance', `${dist(km(S.me, m))} in a straight line`) : ''}${row('Mosque capacity', m.capacity)}${row('Average worshippers', m.avg_worshipers)}${row('Cleanings a day', m.cleaning_freq)}${row('Manpower', m.manpower)}</dl>
    ${S.user && S.month ? `<div class="section"><h3>Cleaning schedule, ${monthName(S.month)}</h3>${jobs.length ? `<ul class="jobs plain">${jobs.map((e) => `<li><div><b>${dayText(e.work_date, { weekday: 'short', day: 'numeric', month: 'short' })}</b><span class="meta">${esc(e.task)}</span>${jobMeta(e)}</div>${statusCell(e)}</li>`).join('')}</ul>`
      : `<p class="meta">${!mine(m) ? 'This mosque is outside your zone.' : 'Nothing is scheduled.'}</p>`}</div>` : ''}`);
  wireMarks(dialog, () => details(id));
  if ($('[data-go]', dialog)) $('[data-go]', dialog).onclick = () => { dialog.close(); openRoute(id); };
  if ($('[data-share]', dialog)) $('[data-share]', dialog).onclick = async () => {
    const text = `${m.name} (No. ${m.mosque_number})`;
    try { if (navigator.share) await navigator.share({ title: text, text, url: pinUrl(m) }); else { await navigator.clipboard.writeText(`${text}\n${pinUrl(m)}`); toast('Location copied'); } }
    catch (x) { if (x.name !== 'AbortError') toast('Could not share the location.'); }
  };
}
function confirmBox(head, text, action, yes, back) {
  open(`<div class="dhead"><div><h2>${esc(head)}</h2></div>${X}</div><p>${esc(text)}</p><p class="err" role="alert"></p>
    <div class="acts"><button class="btn bad solid" data-yes>${esc(action)}</button><button class="btn" data-back>Cancel</button></div>`);
  $('[data-back]', dialog).onclick = back;
  $('[data-yes]', dialog).onclick = async (e) => { e.target.disabled = true; try { await yes(); } catch (x) { $('.err', dialog).textContent = x.message; e.target.disabled = false; } };
}

/* ---------- admin ---------- */
const accountFields = (u) => `<label>Full name<input name="full_name" value="${esc(u?.full_name)}" autocomplete="off" required></label>
  <label>Role<select name="role">${Object.entries(ROLES).map(([k, t]) => `<option value="${k}" ${k === (u?.role || 'supervisor') ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
  <fieldset class="wide"><legend>Zones</legend>${S.zones.map((z) => `<label><input type="checkbox" name="zone" value="${esc(z)}" ${u?.zones.includes(z) ? 'checked' : ''}>${esc(z)}</label>`).join('')}</fieldset><p class="err wide" role="alert"></p>`;
const zonesOf = (form) => form.role.value === 'supervisor' ? new FormData(form).getAll('zone') : [];
const loginEmail = (u) => { const e = u.trim().toLowerCase(); return e.includes('@') ? e : e + LOGIN_DOMAIN; };
const loginName = (e) => e.replace(LOGIN_DOMAIN, '');
function wireAccount(form, save) {
  const sync = () => { $('fieldset', form).hidden = form.role.value !== 'supervisor'; };
  form.role.onchange = sync; sync();
  onSubmit(form, async (d) => {
    if (d.role === 'supervisor' && !zonesOf(form).length) throw new Error('Choose at least one zone for a supervisor.');
    await save(d, zonesOf(form));
  });
}
// Creating sign-ins and changing passwords needs the secret key, so it runs in Supabase (functions/fuj-accounts).
async function accounts(body) {
  const { error } = await sb.functions.invoke('fuj-accounts', { body });
  if (!error) return;
  const r = error.context, d = r?.json ? await r.json().catch(() => ({})) : null;
  if (d?.error) throw new Error(d.error);
  throw new Error(!d || r.status === 404 ? 'The accounts function was not found. Check that fuj-accounts is deployed in Supabase, and check your internet.' : 'Something went wrong. Please try again.');
}
async function adminPanel() {
  dialog.onclick = null;
  let users;
  try { users = must(await sb.from('fuj_profiles').select('*').order('role').order('email')); } catch (e) { return toast(e.message); }
  open(`<div class="dhead"><div><h2>Admin</h2></div>${X}</div>
    <div class="acts"><button class="btn go" data-up>Upload schedule</button></div>
    <div class="section"><h3>Accounts</h3>${users.map((u, i) => { const me = u.id === S.user.id; return `<details class="logrow"><summary><b>${esc(u.full_name || loginName(u.email))}</b>, ${ROLES[u.role]}${u.role === 'supervisor' ? ` for ${esc(u.zones.join(', '))}` : ''}${me ? ' (you)' : ''}</summary>
      <p class="meta">Signs in as ${esc(loginName(u.email))}</p><form class="grid" data-u="${i}">${accountFields(u)}<div class="acts wide"><button class="btn go">Save</button>${me ? '' : '<button class="btn bad" type="button" data-rm>Delete account</button>'}</div></form>
      <form class="pw" data-pw="${i}"><label>New password<input name="password" type="text" autocomplete="off" required minlength="8" maxlength="72" placeholder="8 characters or more"></label><button class="btn">Set password</button><p class="err" role="alert"></p></form></details>`; }).join('')}</div>
    <div class="section"><h3>Create account</h3><form class="grid" id="newuser"><label>Username or email<input name="username" autocapitalize="none" spellcheck="false" autocomplete="off" required minlength="3" maxlength="80"></label>
      <label>Password<input name="password" type="text" autocomplete="off" required minlength="8" maxlength="72"></label>${accountFields()}<div class="wide"><button class="btn go">Create account</button></div></form></div>`);
  $('[data-up]', dialog).onclick = uploadPanel;
  dialog.querySelectorAll('[data-u]').forEach((f) => {
    const u = users[f.dataset.u];
    wireAccount(f, async (d, zones) => {
      must(await sb.rpc('fuj_save_account', { p_email: u.email, p_name: d.full_name, p_role: d.role, p_zones: zones }));
      await adminPanel(); toast('Account saved');
    });
    if ($('[data-rm]', f)) $('[data-rm]', f).onclick = () => confirmBox(`Delete the account ${loginName(u.email)}?`, 'They can no longer sign in. Cleaning they already updated is kept.', 'Delete account', async () => { await accounts({ action: 'delete', id: u.id }); await adminPanel(); toast('Account deleted'); }, adminPanel);
  });
  dialog.querySelectorAll('[data-pw]').forEach((f) => onSubmit(f, async (d) => {
    const u = users[f.dataset.pw];
    await accounts({ action: 'password', id: u.id, password: d.password }); f.reset(); toast(`Password changed for ${loginName(u.email)}`);
  }));
  wireAccount($('#newuser'), async (d, zones) => {
    await accounts({ action: 'create', email: loginEmail(d.username), password: d.password, name: d.full_name, role: d.role, zones });
    await adminPanel(); toast(`Account ${d.username.trim().toLowerCase()} created`);
  });
}
let excel;
const loadExcel = () => excel ??= new Promise((ok, fail) => {
  const s = Object.assign(document.createElement('script'), { src: 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js', integrity: 'sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz', crossOrigin: 'anonymous', onload: () => ok(window.ExcelJS) });
  s.onerror = () => { excel = null; s.remove(); fail(new Error('Could not load the Excel reader. Check your internet and try again.')); };
  document.head.append(s);
});
const plain = (v) => v && typeof v === 'object' && !(v instanceof Date) ? 'result' in v || 'formula' in v || 'sharedFormula' in v ? plain(v.result) : v.richText ? v.richText.map((t) => t.text).join('') : v.text !== undefined ? plain(v.text) : null : v;
// A cell merged down a column (one date for several mosques) counts for every row it covers.
async function readFile(file) {
  const E = await loadExcel(), wb = new E.Workbook();
  try { await wb.xlsx.load(await file.arrayBuffer()); } catch { throw new Error('This file could not be opened. Save it as an Excel workbook (.xlsx) and try again.'); }
  return wb.worksheets.filter((w) => w.state === 'visible').map((w) => { const grid = []; w.eachRow((r, i) => { const row = []; r.eachCell((c, j) => { row[j - 1] = c.isMerged && c.master !== c && c.master.col !== c.col ? null : plain(c.master.value); }); grid[i - 1] = row; }); return { name: `${file.name} ${w.name}`, grid }; });
}
async function template() {
  const E = await loadExcel(), wb = new E.Workbook(), ws = wb.addWorksheet('Schedule', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [['Mosque No.', 12], ['Mosque', 48], ['Zone', 10], ['Date', 14], ['Cleaning type', 24]].map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true }; ws.getColumn(4).numFmt = 'dd/mm/yyyy';
  for (const z of S.zones) for (const m of S.mosques.filter((x) => x.zone === z && !x.closed).sort((a, b) => no(a) - no(b))) ws.addRow([Number(m.mosque_number) || m.mosque_number, m.name, m.zone, null, null]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()])); a.download = 'Fujairah_Schedule_Template.xlsx'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function uploadPanel() {
  dialog.onclick = null;
  const now = today().slice(0, 7), choices = [now, nextMonth(now), nextMonth(nextMonth(now))], pick = Number(today().slice(8)) > 20 ? choices[1] : now;
  open(`<div class="dhead"><div><h2>Upload schedule</h2></div>${X}</div>
    <p>You can choose one file, or all the zone files together. Each needs a <b>Mosque No.</b> column and either a <b>Date</b> column or one column for each day of the month.</p>
    <div class="acts"><button class="btn" data-tpl>Download template</button></div>
    <form class="grid"><label>Month<select name="month">${choices.map((m) => `<option value="${m}" ${m === pick ? 'selected' : ''}>${monthName(m)}</option>`).join('')}</select></label>
      <label>Excel files<input type="file" name="file" accept=".xlsx" multiple required></label><div class="wide" id="prev" role="status"></div><p class="err wide" role="alert"></p>
      <div class="wide"><button class="btn go">Check file</button></div></form>`);
  const form = $('form', dialog), prev = $('#prev'), btn = $('button', form); let ready = null;
  const reset = () => { ready = null; prev.innerHTML = ''; btn.textContent = 'Check file'; };
  form.month.onchange = form.file.onchange = reset;
  $('[data-tpl]', dialog).onclick = async (e) => { e.target.disabled = true; try { await template(); } catch (x) { toast(x.message); } e.target.disabled = false; };
  onSubmit(form, async () => {
    const month = form.month.value;
    if (!ready) {
      const r = readSchedule((await Promise.all([...form.file.files].map(readFile))).flat(), month, S.mosques);
      if (!r.understood) throw new Error('No schedule was found in this file. It needs a "Mosque No." heading, and a "Date" heading or day numbers in the heading row.');
      const probs = r.problems.length ? `<p><b>${r.problems.length} could not be read</b> and will be left out:</p><ul class="probs">${r.problems.slice(0, 100).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '';
      const has = new Set(r.rows.map((x) => x.mosque_id)), left = S.mosques.filter((m) => r.zones.includes(m.zone) && !m.closed && !has.has(m.id));
      const more = [...r.notes, ...S.mosques.filter((m) => m.closed && has.has(m.id)).map((m) => `mosque ${m.mosque_number} (${m.name}, ${m.zone}) is closed, but has a cleaning in this schedule`), ...left.map((m) => `mosque ${m.mosque_number} (${m.name}, ${m.zone}) has no cleaning in this schedule`)];
      prev.innerHTML = `<p><b>${r.rows.length} cleanings</b> found for ${new Set(r.rows.map((x) => x.mosque_id)).size} mosques in ${r.zones.join(', ')}, ${monthName(month)}.</p>${probs}${more.length ? `<p><b>Please check:</b></p><ul class="probs">${more.slice(0, 100).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
        ${r.rows.length ? `<p class="meta">This replaces the ${monthName(month)} schedule for ${r.zones.join(', ')}. Cleanings already marked done or not done are kept.</p>` : ''}`;
      if (r.rows.length) { ready = r; btn.textContent = 'Upload this schedule'; }
      return;
    }
    const d = must(await sb.rpc('fuj_import_schedule', { p_month: `${month}-01`, p_rows: ready.rows, p_zones: ready.zones }));
    dialog.close(); S.view = 'schedule'; await loadSchedule(month); shell();
    toast(`Schedule saved: ${d.added} added, ${d.removed} removed${d.kept ? `, ${d.kept} already updated and kept` : ''}`);
  });
}

try { await loadUser(); } catch (e) { toast(e.message); }
start();
