const $ = (s, r = document) => r.querySelector(s);
const WD = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
const WD3 = ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'];
const MONTHS = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];
const MON3 = MONTHS.map((m) => m.slice(0, 3));

const st = { me: null, events: [], lists: [], days: [], idx: 0, view: 'overview', editing: null, armed: false, sig: '', lsig: '' };

// ---------- Hjelpere ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const dateOf = (iso) => new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => isoOf(new Date());
const cap = (s) => s[0].toUpperCase() + s.slice(1);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401) { showLogin(); throw new Error('Ikke innlogget'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Noe gikk galt');
  if (data.warning) toast(data.warning);
  return data;
}

let toastTimer;
function toast(msg, action) {
  if (!msg) return;
  const t = $('#toast');
  t.replaceChildren(msg);
  if (action) t.append(h('button', { onclick: () => { t.hidden = true; action.fn(); } }, action.label));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), action ? 6000 : 3500);
}

// ---------- Innlogging ----------
const ERRORS = {
  ikketilgang: 'Denne Google-kontoen har ikke tilgang.',
  avbrutt: 'Innloggingen ble avbrutt.',
  kalender: 'Du må gi tilgang til Google Kalender for at synkroniseringen skal virke.',
  feil: 'Noe gikk galt med innloggingen. Prøv igjen.',
};
function showLogin() {
  $('#app').hidden = true; $('#login').hidden = false;
  const err = new URLSearchParams(location.search).get('err');
  $('#loginMsg').textContent = ERRORS[err] || '';
  if (err) history.replaceState(null, '', '/');
  st.me = null;
}

// ---------- Data ----------
let loadTimer;
async function load(force = false) {
  const [{ events }, { lists }] = await Promise.all([api(`/api/events${force ? '?force=1' : ''}`), api('/api/lists')]);
  const sig = JSON.stringify(events), lsig = JSON.stringify(lists);
  const evChanged = sig !== st.sig, lChanged = lsig !== st.lsig;
  st.sig = sig; st.lsig = lsig; st.events = events; st.lists = lists;
  if (evChanged) { renderStrip(); renderPager(); renderOverview(); }
  if (lChanged) renderLists();
}
const loadSoon = () => { clearTimeout(loadTimer); loadTimer = setTimeout(() => load().catch(() => {}), 150); };
const evFor = (day) => st.events.filter((e) => e.day === day);
const typing = () => st.view === 'lists' && document.activeElement?.matches?.('input');

// Vercel har ingen langlevende tilkoblinger, så vi henter på nytt jevnlig mens appen er synlig.
setInterval(() => { if (!document.hidden && st.me && !typing()) loadSoon(); }, 30000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !st.me) return;
  if (st.today !== todayIso()) boot(); else loadSoon();
});
addEventListener('online', loadSoon);

// ---------- Rendering: dager ----------
const dayTitle = (iso) => { const d = dateOf(iso); return `${cap(WD[d.getDay()])} ${d.getDate()}. ${MONTHS[d.getMonth()]}`; };
function dayHint(iso) {
  const diff = Math.round((dateOf(iso) - dateOf(todayIso())) / 86400000);
  return { '-1': 'I går', 0: 'I dag', 1: 'I morgen' }[diff] || '';
}

function renderStrip() {
  $('#countdown').textContent = dayTitle(todayIso());
  $('#strip').replaceChildren(...st.days.map((iso, i) => {
    const d = dateOf(iso);
    return h('button', {
      class: `chip${i === st.idx ? ' on' : ''}${iso === todayIso() ? ' today' : ''}`,
      'data-i': i, 'aria-label': dayTitle(iso),
      onclick: () => { const was = st.view; if (was !== 'day') setView('day'); goTo(i, was === 'day'); },
    },
      h('small', {}, WD3[d.getDay()]), h('b', {}, d.getDate()),
      h('em', { class: 'mon' }, d.getDate() === 1 || i === 0 ? MON3[d.getMonth()] : '\u00a0'),
      h('div', { class: 'dots' }, evFor(iso).length ? h('i') : null));
  }));
}

function itemEl(ev) {
  return h('div', {
    class: `item${ev.done ? ' done' : ''}`, role: 'button', tabindex: '0',
    onclick: () => openSheet({ ev }), onkeydown: (e) => { if (e.key === 'Enter') openSheet({ ev }); },
  },
    h('button', { class: 'tick', 'aria-label': ev.done ? 'Marker som ikke ferdig' : 'Marker som ferdig', onclick: (e) => { e.stopPropagation(); toggleDone(ev); } }, '✓'),
    h('div', { class: 'txt' }, h('div', { class: 't' }, ev.title), ev.google ? h('div', { class: 'by' }, 'Google Kalender') : null),
    ev.time ? h('span', { class: 'time' }, ev.time) : null);
}

function fillPanel(panel, iso) {
  const list = evFor(iso);
  panel.replaceChildren(
    h('h2', {}, dayTitle(iso)),
    h('div', { class: 'hint' }, dayHint(iso) || '\u00a0'),
    list.length ? list.map(itemEl)
      : h('button', { class: 'empty', onclick: () => openSheet({ day: iso }) }, 'Ingenting planlagt. Trykk for å legge til'));
}

function renderPager() {
  const pager = $('#pager');
  if (pager.children.length !== st.days.length) {
    pager.replaceChildren(...st.days.map(() => h('div', { class: 'panel' })));
    requestAnimationFrame(() => pager.scrollTo({ left: st.idx * pager.clientWidth }));
  }
  st.days.forEach((iso, i) => fillPanel(pager.children[i], iso));
}

function renderOverview() {
  const box = $('#overview'), keep = box.scrollTop;
  box.replaceChildren(...st.days.map((iso, i) => {
    const lines = evFor(iso).map((e) => h('div', { class: `ov-line${e.done ? ' done' : ''}` },
      e.time ? h('span', { class: 'time' }, e.time) : null, h('span', { class: 'tx' }, e.title)));
    return h('button', { class: `ov-day${iso === todayIso() ? ' today' : ''}`, onclick: () => { setView('day'); goTo(i, false); } },
      h('h3', {}, dayTitle(iso), h('em', {}, dayHint(iso))),
      lines.length ? lines : h('div', { class: 'ov-none' }, 'Ingenting planlagt'));
  }));
  box.scrollTop = keep;
}

function goTo(i, smooth = true) {
  st.idx = i;
  const pager = $('#pager');
  pager.scrollTo({ left: i * pager.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  highlightChip();
}
function highlightChip() {
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', +c.dataset.i === st.idx));
  $(`.chip[data-i="${st.idx}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}
let scrollT;
$('#pager').addEventListener('scroll', () => {
  clearTimeout(scrollT);
  scrollT = setTimeout(() => {
    const p = $('#pager');
    const i = Math.round(p.scrollLeft / p.clientWidth);
    if (i !== st.idx && i >= 0 && i < st.days.length) { st.idx = i; highlightChip(); }
  }, 60);
}, { passive: true });
addEventListener('resize', () => { const p = $('#pager'); p.scrollTo({ left: st.idx * p.clientWidth }); });

// Oversikten: dagstripen følger dagen som står øverst mens du blar.
let ovLock = 0, ovRaf = 0;
function scrollOverviewTo(i) {
  const box = $('#overview'), card = box.children[i];
  if (!card) return;
  ovLock = Date.now() + 250;
  box.scrollTop = card.offsetTop - 8;
}
$('#overview').addEventListener('scroll', () => {
  if (ovRaf || Date.now() < ovLock) return;
  ovRaf = requestAnimationFrame(() => {
    ovRaf = 0;
    const box = $('#overview'), top = box.getBoundingClientRect().top;
    let i = [...box.children].findIndex((c) => c.getBoundingClientRect().bottom > top + 40);
    if (i < 0 || box.scrollTop + box.clientHeight >= box.scrollHeight - 2) i = box.children.length - 1;
    if (i !== st.idx) { st.idx = i; highlightChip(); }
  });
}, { passive: true });

function setView(v) {
  st.view = v;
  $('#dayView').hidden = v !== 'day'; $('#overview').hidden = v !== 'overview'; $('#lists').hidden = v !== 'lists';
  $('#strip').hidden = v === 'lists'; $('#fab').hidden = v === 'lists';
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'overview') requestAnimationFrame(() => scrollOverviewTo(st.idx));
  if (v === 'day') requestAnimationFrame(() => { const p = $('#pager'); p.scrollTo({ left: st.idx * p.clientWidth }); });
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

// ---------- Endre hendelser ----------
async function toggleDone(ev) {
  const prev = ev.done;
  ev.done = !prev; renderPager(); renderOverview();
  try { await api(`/api/events/${ev.id}`, { method: 'PATCH', body: { done: ev.done } }); loadSoon(); }
  catch (err) { ev.done = prev; renderPager(); renderOverview(); toast(err.message); }
}

function openSheet({ ev, day }) {
  st.editing = ev || null; st.armed = false;
  $('#sheetTitle').textContent = ev ? 'Endre' : 'Ny hendelse';
  $('#fDay').replaceChildren(...st.days.map((iso) => h('option', { value: iso }, `${WD3[dateOf(iso).getDay()]} ${dateOf(iso).getDate()}. ${MON3[dateOf(iso).getMonth()]}`)));
  $('#fDay').value = ev ? ev.day : day || st.days[st.idx];
  $('#fTitle').value = ev ? ev.title : '';
  $('#fTime').value = ev ? ev.time : '';
  $('#fDone').checked = ev ? ev.done : false;
  const del = $('#delBtn'); del.hidden = !ev; del.textContent = 'Slett'; del.classList.remove('armed');
  $('.actions').classList.toggle('new', !ev);
  $('#scrim').hidden = false; $('#sheet').hidden = false;
  if (!ev) setTimeout(() => $('#fTitle').focus(), 280);
}
function closeSheet() { $('#scrim').hidden = true; $('#sheet').hidden = true; }
$('#scrim').addEventListener('click', closeSheet);
addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSheet(); $('#menu').hidden = true; } });
$('#fab').addEventListener('click', () => openSheet({ day: st.days[st.idx] }));

$('#sheet').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { day: $('#fDay').value, title: $('#fTitle').value, time: $('#fTime').value, done: $('#fDone').checked };
  if (!body.title.trim()) return;
  const wasEdit = st.editing;
  closeSheet();
  try {
    if (wasEdit) await api(`/api/events/${wasEdit.id}`, { method: 'PATCH', body });
    else await api('/api/events', { method: 'POST', body });
    if (body.day !== st.days[st.idx]) goTo(st.days.indexOf(body.day));
    await load();
  } catch (err) { toast(err.message); }
});

$('#delBtn').addEventListener('click', async () => {
  const ev = st.editing; if (!ev) return;
  if (!st.armed) { st.armed = true; $('#delBtn').textContent = 'Trykk igjen for å slette'; $('#delBtn').classList.add('armed'); return; }
  closeSheet();
  const copy = { day: ev.day, title: ev.title, time: ev.time, done: ev.done };
  st.events = st.events.filter((x) => x.id !== ev.id); renderStrip(); renderPager(); renderOverview();
  try {
    await api(`/api/events/${ev.id}`, { method: 'DELETE' });
    toast('Slettet', { label: 'Angre', fn: async () => { try { await api('/api/events', { method: 'POST', body: copy }); loadSoon(); } catch (err) { toast(err.message); } } });
  } catch (err) { toast(err.message); loadSoon(); }
});

// ---------- Lister: handleliste og sjekklister ----------
function addRow(placeholder, onAdd) {
  const input = h('input', { type: 'text', placeholder, maxlength: '200', autocomplete: 'off', enterkeyhint: 'done' });
  return h('form', {
    class: 'addrow',
    onsubmit: async (e) => { e.preventDefault(); const v = input.value.trim(); if (!v) return; input.value = ''; try { await onAdd(v); } catch (err) { toast(err.message); } },
  }, input, h('button', { class: 'add', type: 'submit', 'aria-label': 'Legg til' }, '＋'));
}
async function refreshLists(focusId) {
  const { lists } = await api('/api/lists');
  st.lists = lists; st.lsig = JSON.stringify(lists); renderLists();
  if (focusId) $(`#lists [data-list="${focusId}"] input`)?.focus();
}
function listItemEl(it) {
  return h('div', { class: `item li${it.done ? ' done' : ''}` },
    h('button', {
      class: 'tick', 'aria-label': it.done ? 'Fjern avkryssing' : 'Kryss av',
      onclick: async () => { it.done = !it.done; renderLists(); try { await api(`/api/items/${it.id}`, { method: 'PATCH', body: { done: it.done } }); await refreshLists(); } catch (err) { toast(err.message); refreshLists(); } },
    }, '✓'),
    h('div', { class: 'txt' }, h('div', { class: 't' }, it.text)),
    h('button', {
      class: 'x', 'aria-label': 'Slett',
      onclick: async () => { try { await api(`/api/items/${it.id}`, { method: 'DELETE' }); await refreshLists(); } catch (err) { toast(err.message); } },
    }, '×'));
}
function listCard(l) {
  const done = l.items.filter((i) => i.done).length;
  const shopping = l.kind === 'shopping';
  let armed = false;
  const del = shopping ? null : h('button', {
    class: 'link danger', onclick: async (e) => {
      if (!armed) { armed = true; e.target.textContent = 'Trykk igjen for å slette listen'; return; }
      try { await api(`/api/lists/${l.id}`, { method: 'DELETE' }); await refreshLists(); } catch (err) { toast(err.message); }
    },
  }, 'Slett liste');
  const card = h('div', { class: 'sec', 'data-list': l.id },
    h('div', { class: 'sec-h' }, h('span', {}, shopping ? '🛒' : '☑️'), h('span', {}, l.title),
      l.items.length ? h('span', { class: 'cnt' }, `${done}/${l.items.length}`) : null),
    l.items.map(listItemEl),
    addRow(shopping ? 'Legg til vare…' : 'Legg til punkt…', async (text) => {
      await api(`/api/lists/${l.id}/items`, { method: 'POST', body: { text } });
      await refreshLists(l.id);
    }),
    h('div', { class: 'list-foot' },
      done ? h('button', { class: 'link', onclick: async () => { try { await api(`/api/lists/${l.id}/clear-done`, { method: 'POST' }); await refreshLists(); } catch (err) { toast(err.message); } } }, 'Fjern avkryssede') : null,
      del));
  return card;
}
function renderLists() {
  const box = $('#lists'), keep = box.scrollTop;
  box.replaceChildren(
    ...st.lists.map(listCard),
    h('div', { class: 'sec' }, h('div', { class: 'sec-h' }, h('span', {}, '➕'), h('span', {}, 'Ny sjekkliste')),
      addRow('Navn, f.eks. Pakkeliste', async (title) => { await api('/api/lists', { method: 'POST', body: { title } }); await refreshLists(); })));
  box.scrollTop = keep;
}

// ---------- Meny ----------
$('#menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; });
addEventListener('click', (e) => { if (!$('#menu').contains(e.target)) $('#menu').hidden = true; });
$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch {}
  $('#menu').hidden = true; showLogin();
});

// ---------- Oppstart ----------
async function boot() {
  let me;
  try { me = await api('/api/me'); } catch { return showLogin(); }
  st.me = me; st.today = me.today; st.sig = ''; st.lsig = '';
  st.days = [];
  for (let d = dateOf(me.first); isoOf(d) <= me.last; d.setDate(d.getDate() + 1)) st.days.push(isoOf(d));
  st.idx = Math.max(0, st.days.indexOf(todayIso()));
  $('#login').hidden = true; $('#app').hidden = false;
  $('.avatar').textContent = me.name[0].toUpperCase();
  $('#menuWho').textContent = `Innlogget som ${me.name} (${me.email})${me.google ? '' : '. Google Kalender er ikke koblet til, logg inn på nytt.'}`;
  $('#pager').replaceChildren();
  const err = new URLSearchParams(location.search).get('err');
  if (err) { toast(ERRORS[err]); history.replaceState(null, '', '/'); }
  try { await load(true); } catch {}
  goTo(st.idx, false);
  setView(st.view);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot();
