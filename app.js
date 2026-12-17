'use strict';
// Split Jugaad: trip expense splitter. Vanilla JS, Supabase backend, works offline.
// Reads come from Supabase (and a saved copy on the phone). Every change goes into a
// queue on the phone first and is sent when there is network, so nothing is lost in the mountains.

const APP_VERSION = '2.2.0';
const PROJECT_REF = new URL(CONFIG.SUPABASE_URL).hostname.split('.')[0];
const AUTH_KEY = `sb-${PROJECT_REF}-auth-token`;

const sb = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  global: {
    // Slow mountain networks: give up after 15 s instead of hanging forever.
    fetch: (url, opts = {}) => {
      const c = new AbortController();
      const timer = setTimeout(() => c.abort(), 15000);
      if (opts.signal) opts.signal.addEventListener('abort', () => c.abort());
      return fetch(url, { ...opts, signal: c.signal }).finally(() => clearTimeout(timer));
    },
  },
});

// ---------- small helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (p) => {
  const a = Math.abs(p || 0);
  return (p < 0 ? '−' : '') + '₹' + (a / 100).toLocaleString('en-IN', { minimumFractionDigits: a % 100 ? 2 : 0, maximumFractionDigits: 2 });
};
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15); return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
const fmtDay = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const LS = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full */ } },
  del(k) { try { localStorage.removeItem(k); } catch { } },
};
const CATS = [['food', '🍽️', 'Food'], ['travel', '🚕', 'Travel'], ['stay', '🏨', 'Stay'], ['fuel', '⛽', 'Fuel'],
  ['activity', '🎟️', 'Activity'], ['drinks', '🍺', 'Drinks'], ['shopping', '🛍️', 'Shopping'], ['other', '📦', 'Other']];
const CAT = Object.fromEntries(CATS.map(([k, e, l]) => [k, { e, l }]));
const METHODS = [['upi', 'UPI'], ['cash', 'Cash'], ['card', 'Card']];
const KIND_LABEL = { expense: 'Expense', refund: 'Refund', settlement: 'Payment' };

const S = {
  user: null, view: 'boot', trips: [], trip: null, members: [], entries: [], syncedAt: null, offline: false,
  tab: 'exp', q: '', showDeleted: false, lastSig: '', installEvt: null,
};
const kTrips = () => `sj:trips:${S.user.id}`;
const kTrip = (id) => `sj:trip:${S.user.id}:${id}`;
const kQueue = () => `sj:queue:${S.user.id}`;

// ---------- network / errors ----------
const errMsg = (e) => (e && (e.message || e.error_description)) || String(e || 'Something went wrong');
function isNetErr(e) {
  if (!navigator.onLine) return true;
  return /failed to fetch|networkerror|network request failed|load failed|aborted|abort|timeout|offline|fetch/i.test(errMsg(e));
}
// For queued writes: anything that is not a clear "the server rejected this" is retried later.
function retryable(res) {
  if (!res.error) return false;
  if (isNetErr(res.error)) return true;
  if (!res.status || res.status === 401 || res.status === 408 || res.status === 429 || res.status >= 500) return true;
  return /jwt|token/i.test(errMsg(res.error));
}

function toast(msg, bad, onTap) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' bad' : '');
  t.onclick = onTap || (() => { t.className = 'toast'; });
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.className = 'toast'; }, onTap ? 15000 : bad ? 6000 : 2500);
}
window.toast = toast;

async function busy(btn, label, fn) {
  if (!btn || btn.disabled) return;
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  try { await fn(); } catch (e) { toast(errMsg(e), true); } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = old; } }
}
// rpc that throws a friendly error
async function call(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(isNetErr(error) ? 'No internet. This needs a connection; try again when you have signal.' : errMsg(error));
  return data;
}

const loading = (t = 'Loading…') => {
  app.innerHTML = `${hdr('Split Jugaad ₹')}<main><div class="load"><div class="spin"></div>${esc(t)}</div></main>`;
};
const hdr = (title, left = '', right = '') => `<header>${left}<h1>${esc(title)}</h1>${right}</header>`;

// ---------- sheets (bottom pop-ups) wired to the phone's back button ----------
let afterPop = null;
function openSheet(html) {
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.addEventListener('click', (ev) => { if (ev.target === m) closeSheet(); });
  document.body.appendChild(m);
  document.body.classList.add('noscroll');
  history.pushState({ modal: true }, '');
  return m;
}
function removeTopSheet() {
  const ms = $$('.modal');
  if (ms.length) ms[ms.length - 1].remove();
  if (!$('.modal')) document.body.classList.remove('noscroll');
}
function closeSheet() {
  return new Promise((res) => {
    if (!$('.modal')) return res();
    if (history.state && history.state.modal) {
      afterPop = res;
      history.back();
      setTimeout(() => { if (afterPop === res) { afterPop = null; removeTopSheet(); res(); } }, 600);
    } else { removeTopSheet(); res(); }
  });
}
window.addEventListener('popstate', () => {
  if ($('.modal')) {
    removeTopSheet();
    const r = afterPop; afterPop = null; if (r) r();
    return;
  }
  if (S.view === 'trip') showTrips();
});
const modalOpen = () => !!$('.modal');

// ---------- offline queue ----------
const getQ = () => (S.user ? LS.get(kQueue(), []) : []);
const setQ = (q) => LS.set(kQueue(), q);
const queueFor = (tripId) => getQ().filter((o) => o.trip === tripId);
function enqueue(op) { const q = getQ(); q.push({ ...op, qid: uuid(), at: Date.now() }); setQ(q); }

let flushing = false;
async function flush() {
  if (flushing || !S.user) return updateSyncUI();
  if (!navigator.onLine) return updateSyncUI();
  flushing = true; updateSyncUI();
  let did = false;
  try {
    for (;;) {
      const q = getQ();
      if (!q.length) break;
      const op = q[0];
      let res;
      try {
        res = op.op === 'save' ? await sb.rpc('save_entry', op.args)
          : await sb.rpc(op.op === 'delete' ? 'delete_entry' : 'restore_entry', { p_id: op.id });
      } catch (e) { res = { error: e }; }
      if (res.error && retryable(res)) {
        if (/jwt|token/i.test(errMsg(res.error))) await sb.auth.refreshSession().catch(() => {});
        break;
      }
      setQ(getQ().filter((x) => x.qid !== op.qid));
      did = true;
      if (res.error) toast(`Couldn't save "${op.title}": ${errMsg(res.error)}`, true);
    }
  } finally { flushing = false; }
  if (did && S.view === 'trip') await refreshTrip(); else updateSyncUI();
}

// Server data + my unsynced changes = what the screen shows.
function viewEntries() {
  const list = S.entries.map((e) => ({ ...e }));
  for (const op of queueFor(S.trip.id)) {
    if (op.op === 'save') {
      const a = op.args;
      const e = {
        id: a.p_id || a.p_new_id, trip_id: a.p_trip, kind: a.p_kind, title: a.p_title, category: a.p_category,
        amount: a.p_amount, paid_by: a.p_paid_by, method: a.p_method, note: a.p_note, entry_date: a.p_date,
        splits: a.p_splits, pending: true, deleted_at: null,
      };
      const i = list.findIndex((x) => x.id === e.id);
      if (i >= 0) list[i] = { ...list[i], ...e };
      else list.push({ ...e, created_by: S.user.id, created_at: new Date(op.at).toISOString() });
    } else {
      const x = list.find((y) => y.id === op.id);
      if (x) { x.deleted_at = op.op === 'delete' ? new Date(op.at).toISOString() : null; x.pending = true; }
    }
  }
  return list.sort((a, b) => (b.entry_date || '').localeCompare(a.entry_date || '') || (b.created_at || '').localeCompare(a.created_at || ''));
}

function updateSyncUI() {
  const el = $('#sync');
  if (!el || !S.trip) return;
  const n = queueFor(S.trip.id).length;
  const off = S.offline || !navigator.onLine;
  el.onclick = n ? showPending : null;
  el.style.cursor = n ? 'pointer' : '';
  if (n) {
    el.className = 'banner';
    el.textContent = `⏳ ${n} change${n > 1 ? 's' : ''} saved on this phone, not synced yet` + (off ? ' · offline, will sync when you have signal' : ' · syncing…') + ' (tap for details)';
  } else if (off) {
    el.className = 'banner';
    el.textContent = `📴 Offline · showing data from ${S.syncedAt ? fmtTime(S.syncedAt) : 'earlier'}. You can still add expenses.`;
  } else { el.className = ''; el.textContent = ''; }
}

function showPending() {
  const ops = queueFor(S.trip.id);
  const label = (o) => (o.op === 'save' ? (o.args.p_id ? 'Edit' : 'Add') : o.op === 'delete' ? 'Delete' : 'Restore');
  const m = openSheet(`<h3>Not synced yet</h3>
    <p class="m">These are saved on this phone and are sent automatically when there is internet.
    Only discard one if it is stuck or wrong; it is then lost.</p>
    ${ops.map((o) => `<div class="dr"><span>${label(o)}: <b>${esc(o.title)}</b>${o.args ? ' · ' + inr(o.args.p_amount) : ''}</span>
      <button class="link" data-discard="${o.qid}" style="color:var(--red)">Discard</button></div>`).join('') || '<p class="m">All synced.</p>'}
    <button class="p" id="trysync" style="margin-top:12px">Try to sync now</button><button class="ghost" id="pc">Close</button>`);
  $('#pc', m).onclick = () => closeSheet();
  $('#trysync', m).onclick = (ev) => busy(ev.currentTarget, 'Syncing…', async () => {
    await flush();
    const left = queueFor(S.trip.id).length;
    await closeSheet();
    renderTrip(true);
    toast(left ? `${left} still waiting. No connection to the server yet.` : 'All synced ✓', !!left);
  });
  $$('[data-discard]', m).forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Discard this change? It will be lost.')) return;
      setQ(getQ().filter((x) => x.qid !== b.dataset.discard));
      await closeSheet(); renderTrip(true);
    };
  });
}

// ---------- boot & auth ----------
async function boot() {
  history.replaceState({ v: 'root' }, '');
  const p = new URLSearchParams(location.search);
  if (p.get('join')) {
    sessionStorage.setItem('sj_join', p.get('join').toUpperCase());
    history.replaceState({ v: 'root' }, '', location.pathname);
  }
  if (p.get('add')) { // "Open app" button from the Telegram bot: an entry to prefill
    sessionStorage.setItem('sj_add', p.get('add'));
    history.replaceState({ v: 'root' }, '', location.pathname);
  }
  let session = null;
  try { session = (await sb.auth.getSession()).data.session; } catch { /* offline */ }
  S.user = session ? session.user : null;
  if (!S.user) {
    // Offline with an expired token: keep working from the saved copy; it refreshes once online.
    const st = LS.get(AUTH_KEY);
    if (st && st.user && st.refresh_token) S.user = st.user;
  }
  sb.auth.onAuthStateChange((ev, s) => {
    if (ev === 'SIGNED_OUT') { S.user = null; authView(); }
    else if (s && s.user) S.user = s.user;
  });
  if (!S.user) return authView();
  afterLogin();
}

function afterLogin() {
  showTrips();
  flush();
  const j = sessionStorage.getItem('sj_join');
  if (j) { sessionStorage.removeItem('sj_join'); setTimeout(() => joinFlow(j).catch((e) => toast(errMsg(e), true)), 300); }
  const ad = sessionStorage.getItem('sj_add');
  if (ad) { sessionStorage.removeItem('sj_add'); setTimeout(() => addFromBot(ad).catch((e) => toast(errMsg(e), true)), 300); }
}

// Link from the bot: ?add=<base64url JSON> {tr trip, k kind, a paise, t title, c category, m method, p payer, s split ids, to, d date, q text}
async function addFromBot(raw) {
  let d;
  try { d = JSON.parse(decodeURIComponent(escape(atob(raw.replace(/-/g, '+').replace(/_/g, '/'))))); } catch { toast('That link is broken', true); return; }
  if (!d || !d.tr) return;
  await openTrip(d.tr);
  if (!S.trip || S.trip.id !== d.tr) { toast('That entry belongs to another trip', true); return; }
  if (d.q) return entryForm(null, { qa: d.q });
  const ok = new Set(S.members.map((m) => m.id));
  const splits = d.k === 'settlement' ? [{ member_id: d.to, share: d.a }] : Balance.splitEqual(d.a, ((d.s || []).filter((i) => ok.has(i)).length ? d.s.filter((i) => ok.has(i)) : people().map((m) => m.id)));
  entryForm({ kind: d.k, amount: d.a, title: d.t, category: d.c, method: d.m, paid_by: ok.has(d.p) ? d.p : null, entry_date: d.d || undefined, splits }, { prefill: true });
}

function authView(mode = 'in') {
  S.view = 'auth';
  const join = sessionStorage.getItem('sj_join');
  app.innerHTML = `${hdr('Split Jugaad ₹')}<main>
  ${join ? `<div class="banner ok">You were invited to a trip (code ${esc(join)}). ${mode === 'in' ? 'Log in or create an account' : 'Create an account'} to join.</div>` : ''}
  <div class="card"><h3>${mode === 'in' ? 'Log in' : 'Create account'}</h3>
    <form id="af" autocomplete="on">
    ${mode === 'up' ? '<label>Your name (what friends call you)</label><input id="n" autocomplete="name" placeholder="e.g. Ajeesh" maxlength="40" required>' : ''}
    <label>Email</label><input id="e" type="email" autocomplete="username" autocapitalize="none" inputmode="email" required>
    <label>Password ${mode === 'up' ? '(min 6 characters)' : ''}</label><input id="p" type="password" autocomplete="${mode === 'in' ? 'current-password' : 'new-password'}" minlength="6" required>
    <div class="err" id="er"></div>
    <button class="p" id="go" type="submit">${mode === 'in' ? 'Log in' : 'Create account'}</button>
    </form>
    <button class="ghost" id="sw">${mode === 'in' ? 'New here? Create an account' : 'Already have an account? Log in'}</button>
    ${mode === 'in' ? '<button class="link" id="fp" style="width:100%">Forgot password?</button>' : ''}
  </div>
  <p class="m" style="text-align:center">No email is ever sent. Use any email you can remember.</p></main>`;
  $('#sw').onclick = () => authView(mode === 'in' ? 'up' : 'in');
  if ($('#fp')) $('#fp').onclick = () => {
    const m = openSheet(`<h3>Forgot password</h3><p>This app does not send emails. Ask the person who <b>created the trip</b> to open
      <b>People → your name → Reset password</b>. They set a new password and tell you.</p>
      <p class="m">If you created the trip yourself, the password can be reset from the Supabase dashboard (see the README).</p>
      <button class="p" id="ok">OK</button>`);
    $('#ok', m).onclick = () => closeSheet();
  };
  $('#af').onsubmit = (ev) => {
    ev.preventDefault();
    const btn = $('#go');
    busy(btn, mode === 'in' ? 'Logging in…' : 'Creating account…', async () => {
      const email = $('#e').value.trim().toLowerCase(), password = $('#p').value, er = $('#er');
      er.textContent = '';
      if (mode === 'up' && !$('#n').value.trim()) { er.textContent = 'Enter your name'; return; }
      const r = mode === 'in'
        ? await sb.auth.signInWithPassword({ email, password })
        : await sb.auth.signUp({ email, password, options: { data: { name: $('#n').value.trim() } } });
      if (r.error) {
        er.textContent = isNetErr(r.error) ? 'No internet. Logging in needs a connection.'
          : /invalid login/i.test(r.error.message) ? 'Wrong email or password.' : r.error.message;
        return;
      }
      if (!r.data.session) { er.textContent = 'Account created but email confirmation is ON in Supabase. Turn it off (see README).'; return; }
      S.user = r.data.session.user;
      afterLogin();
    });
  };
}

async function logout() {
  const n = getQ().length;
  if (n && !confirm(`${n} change(s) are not synced yet and will be lost if you log out. Log out anyway?`)) return;
  if (!n && !confirm('Log out?')) return;
  setQ([]);
  await sb.auth.signOut().catch(() => {});
  LS.del(AUTH_KEY);
  S.user = null; S.trip = null;
  authView();
}

// ---------- trips list ----------
async function showTrips() {
  S.view = 'trips'; S.trip = null;
  const cached = LS.get(kTrips());
  if (cached) renderTrips(cached, false); else loading('Loading your trips…');
  try {
    const { data, error } = await sb.from('trips').select('*, members(id, user_id, name)').order('created_at', { ascending: false });
    if (error) throw error;
    LS.set(kTrips(), data);
    if (S.view === 'trips') renderTrips(data, false);
  } catch (e) {
    if (S.view !== 'trips') return;
    if (!isNetErr(e)) toast(errMsg(e), true);
    renderTrips(cached || [], isNetErr(e));
  }
}

function myBalanceIn(tripId) {
  const c = LS.get(kTrip(tripId));
  if (!c) return null;
  const me = c.members.find((m) => m.user_id === S.user.id);
  return me ? (Balance.computeNet(c.entries)[me.id] || 0) : null;
}

function renderTrips(list, offline) {
  const myName = (S.user.user_metadata && S.user.user_metadata.name) || '';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  app.innerHTML = `${hdr('My trips', '', '<button id="lo">Log out</button>')}<main>
  ${offline ? '<div class="banner">📴 Offline. Showing your saved trips.</div>' : ''}
  ${getQ().length ? `<div class="banner">⏳ ${getQ().length} change(s) waiting to sync</div>` : ''}
  ${list.map((t) => {
    const b = myBalanceIn(t.id);
    return `<div class="card row" data-trip="${t.id}" style="cursor:pointer">${tripThumb(t)}<div class="grow"><b class="ell">${esc(t.name)}</b>
      <div class="m">${(t.members || []).length} ${(t.members || []).length === 1 ? "person" : "people"} · code ${esc(t.code)}</div></div>
      <div style="text-align:right">${b == null ? '' : b > 0 ? `<div class="pos">gets ${inr(b)}</div>` : b < 0 ? `<div class="neg">owes ${inr(-b)}</div>` : '<div class="m">settled</div>'}<span class="m">›</span></div></div>`;
  }).join('') || '<p class="m" style="margin:16px 4px">No trips yet. Create one, or join with the code a friend sent you.</p>'}
  <div class="card"><h3>Create a trip</h3>
    <label>Trip name</label><input id="tn" placeholder="e.g. Spiti 2026" maxlength="60">
    <label>Your name in this trip</label><input id="mn" value="${esc(myName)}" maxlength="40">
    <button class="p" id="ct">Create trip</button></div>
  <div class="card"><h3>Join a trip</h3>
    <label>Trip code</label><input id="jc" placeholder="ABC123" autocapitalize="characters" maxlength="6" style="text-transform:uppercase;letter-spacing:3px">
    <button class="p" id="jt">Join</button></div>
  ${standalone ? '' : installCard()}
  <p class="m" style="text-align:center">Logged in as ${esc(S.user.email)} · v${APP_VERSION}</p>
  </main>`;
  $('#lo').onclick = logout;
  $$('[data-trip]').forEach((el) => { el.onclick = () => openTrip(el.dataset.trip); });
  $('#ct').onclick = (ev) => busy(ev.currentTarget, 'Creating…', async () => {
    const n = $('#tn').value.trim();
    if (!n) { toast('Give the trip a name', true); return; }
    const id = await call('create_trip', { p_name: n, p_my_name: $('#mn').value.trim() || null });
    await openTrip(id, { tab: 'ppl' });
  });
  $('#jt').onclick = (ev) => busy(ev.currentTarget, 'Checking…', () => joinFlow($('#jc').value));
  bindInstall();
}

function installCard() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<div class="card"><h3>📲 Put it on your home screen</h3>
    ${ios ? '<p class="m">In <b>Safari</b>: tap the Share button (square with arrow) → <b>Add to Home Screen</b> → Add. Then open it from the icon.</p>'
      : '<p class="m">In <b>Chrome</b>: tap ⋮ (top right) → <b>Add to Home screen</b> or <b>Install app</b>.</p>'}
    <button class="s" id="inst" style="display:${S.installEvt ? 'block' : 'none'}">Install app</button></div>`;
}
function bindInstall() {
  const b = $('#inst');
  if (b) b.onclick = async () => { if (!S.installEvt) return; S.installEvt.prompt(); await S.installEvt.userChoice.catch(() => {}); S.installEvt = null; b.style.display = 'none'; };
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; const b = $('#inst'); if (b) b.style.display = 'block'; });

async function joinFlow(code) {
  code = String(code || '').trim().toUpperCase();
  if (!/^[0-9A-Z]{6}$/.test(code)) { toast('Trip codes are 6 letters/numbers', true); return; }
  const pv = await call('trip_preview', { p_code: code });
  if (pv.already_member) return openTrip(pv.trip_id);
  const free = pv.members.filter((m) => !m.claimed);
  const taken = pv.members.filter((m) => m.claimed);
  const m = openSheet(`<h3>Join “${esc(pv.name)}”</h3>
    <p class="m">Who are you? Pick your name if a friend already added you.</p>
    ${free.map((x) => `<button class="p claim" style="margin-bottom:8px" data-claim="${x.id}">${avatar(x, 28)}<span>I'm ${esc(x.name)}</span></button>`).join('')}
    ${taken.length ? `<p class="m">Already joined: ${taken.map((x) => esc(x.name)).join(', ')}</p>` : ''}
    <div class="card" style="margin-top:12px"><label>I'm not on the list. Join as:</label>
      <input id="nn" value="${esc((S.user.user_metadata && S.user.user_metadata.name) || '')}" maxlength="40">
      <button class="s" id="asnew" style="width:100%">Join as new person</button></div>
    <button class="ghost" id="cx">Cancel</button>`);
  const doJoin = (btn, args) => busy(btn, 'Joining…', async () => {
    const tid = await call('join_trip', { p_code: code, ...args });
    await closeSheet();
    LS.del(kTrips());
    await openTrip(tid);
    toast('You joined the trip 🎉');
  });
  $$('[data-claim]', m).forEach((b) => { b.onclick = () => doJoin(b, { p_member: b.dataset.claim }); });
  $('#asnew', m).onclick = (ev) => doJoin(ev.currentTarget, { p_name: $('#nn', m).value.trim() });
  $('#cx', m).onclick = () => closeSheet();
}

// ---------- one trip ----------
const memberById = (id) => S.members.find((m) => m.id === id);
const nicksOf = (m) => String((m && m.nicknames) || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const people = () => S.members.filter((m) => !m.is_kitty);
const kittyOf = () => S.members.find((m) => m.is_kitty);
const meId = () => { const m = S.members.find((x) => x.user_id === S.user.id); return m ? m.id : null; };
const nm = (id) => (id === meId() ? 'You' : (memberById(id) || {}).name || 'Someone');
const nmObj = (id) => (id === meId() ? 'you' : nm(id)); // mid-sentence: "Dev paid you"
const nameOfUser = (uid) => { const m = S.members.find((x) => x.user_id === uid); return m ? (m.user_id === S.user.id ? 'you' : m.name) : 'someone'; };
const isCreator = () => S.trip && S.trip.created_by === S.user.id;
const BACK = '<button id="bk" class="bk" aria-label="Back to trips">‹</button>';

// ---------- pictures ----------
// Everyone gets a fun default picture (stable per person, same on every phone) until they upload one.
const AV_EMOJI = ['🦊', '🐼', '🐯', '🦁', '🐸', '🐵', '🐨', '🐧', '🦉', '🐙', '🦄', '🐲', '🐺', '🐻', '🐰', '🦖', '🐳', '🦩', '🐝', '🦥'];
const hashStr = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
function avatar(m, size = 34) {
  const st = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.55)}px`;
  if (!m) return `<div class="av" style="${st}">?</div>`;
  if (m.is_kitty) return `<div class="av" style="${st};background:linear-gradient(135deg,#f59e0b,#b45309)">💰</div>`;
  if (m.avatar) return `<img class="av" alt="" src="${esc(m.avatar)}" style="${st}">`;
  const h = hashStr(m.id);
  return `<div class="av" style="${st};background:linear-gradient(135deg,hsl(${h % 360} 65% 52%),hsl(${(h >> 3) % 360} 70% 38%))">${AV_EMOJI[h % AV_EMOJI.length]}</div>`;
}
function tripThumb(t, size = 46) {
  const st = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px`;
  if (t.photo) return `<img class="av sq" alt="" src="${esc(t.photo)}" style="${st}">`;
  const h = hashStr(t.id);
  return `<div class="av sq" style="${st};background:linear-gradient(135deg,hsl(${h % 360} 60% 50%),hsl(${(h >> 4) % 360} 65% 32%))">${['🏔️', '🏕️', '🛣️', '🏞️', '🌄', '🚙', '🏖️', '⛰️'][h % 8]}</div>`;
}
// Opens the photo picker, shrinks the picture on the phone (so uploads are tiny and work on weak signal),
// and resolves to a JPEG data URL, or null if cancelled. square=true crops to a centred square.
function pickImage(maxSide, square, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.onchange = () => {
      const file = inp.files && inp.files[0]; inp.remove();
      if (!file) return resolve(null);
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
        if (square) { const d = Math.min(sw, sh); sx = (sw - d) / 2; sy = (sh - d) / 2; sw = sh = d; }
        const k = Math.min(1, maxSide / Math.max(sw, sh));
        const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
        c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that picture. Try a JPG or PNG.')); };
      img.src = url;
    };
    inp.click();
  });
}

async function openTrip(id, opts = {}) {
  if (S.view !== 'trip') history.pushState({ v: 'trip' }, '');
  S.view = 'trip'; S.tab = opts.tab || 'exp'; S.q = ''; S.showDeleted = false; S.lastSig = '';
  const c = LS.get(kTrip(id));
  if (c) { Object.assign(S, { trip: c.trip, members: c.members, entries: c.entries, syncedAt: c.at, offline: false }); renderTrip(true); }
  else { S.trip = { id, name: '' }; S.members = []; S.entries = []; S.syncedAt = null; loading('Loading trip…'); }
  await refreshTrip();
  flush();
}

// light=true (the 30 s background poll) skips photos to keep mobile data use tiny;
// opening the trip, ↻, and coming back to the app fetch everything.
async function refreshTrip(light) {
  const id = S.trip && S.trip.id;
  if (!id || S.view !== 'trip') return;
  try {
    const [t, m, e] = await Promise.all([
      sb.from('trips').select(light ? 'id, name, code, created_by, created_at' : '*').eq('id', id).maybeSingle(),
      sb.from('members').select(light ? 'id, trip_id, user_id, name, upi, is_kitty, nicknames, created_at' : '*').eq('trip_id', id).order('created_at'),
      sb.from('entries').select('*, splits(member_id, share)').eq('trip_id', id)
        .order('entry_date', { ascending: false }).order('created_at', { ascending: false }),
    ]);
    const err = t.error || m.error || e.error;
    if (err) throw err;
    if (!S.trip || S.trip.id !== id) return;
    if (!t.data) {
      LS.del(kTrip(id));
      toast('This trip was deleted, or you are no longer in it.', true);
      return goTrips();
    }
    if (light) {
      t.data.photo = S.trip.photo;
      m.data.forEach((x) => { const old = S.members.find((o) => o.id === x.id); x.avatar = old ? old.avatar : null; });
    }
    S.trip = t.data; S.members = m.data; S.entries = e.data; S.syncedAt = Date.now(); S.offline = false;
    LS.set(kTrip(id), { trip: S.trip, members: S.members, entries: S.entries, at: S.syncedAt });
  } catch (err) {
    if (!S.trip || S.trip.id !== id) return;
    if (isNetErr(err)) S.offline = true; else toast(errMsg(err), true);
    if (!S.members.length) return renderTripError();
  }
  if (S.view === 'trip' && S.trip && S.trip.id === id) renderTrip(false);
}

function renderTripError() {
  app.innerHTML = `${hdr('Trip', BACK)}<main>
    <div class="card"><h3>📴 Can't load this trip</h3><p class="m">No internet, and this trip hasn't been opened on this phone before.
    Open it once while you have signal so it works offline later.</p><button class="p" id="rt">Try again</button></div></main>`;
  $('#bk').onclick = goTrips;
  $('#rt').onclick = (ev) => busy(ev.currentTarget, 'Loading…', () => refreshTrip());
}

function goTrips() { if (history.state && history.state.v === 'trip') history.back(); else showTrips(); }

function renderTrip(force) {
  if (!S.trip || !S.members.length) return;
  const sig = JSON.stringify([[S.trip.id, S.trip.name, S.trip.code, S.trip.photo ? 1 : 0], S.members.map((m) => [m.id, m.name, m.upi, m.user_id, m.is_kitty, m.nicknames, m.avatar ? 1 : 0]), S.entries, getQ().length, S.offline, S.tab, S.showDeleted]);
  // Background refreshes never redraw while a pop-up is open or someone is typing.
  const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (!force && (sig === S.lastSig || modalOpen() || typing)) { updateSyncUI(); return; }
  S.lastSig = sig;
  const hadQ = document.activeElement && document.activeElement.id === 'q', qpos = hadQ ? document.activeElement.selectionStart : 0;
  const y = window.scrollY, sameTab = app.dataset.tab === S.tab && app.dataset.trip === S.trip.id;
  const me = meId();
  const ents = viewEntries();
  const net = Balance.computeNet(ents);
  const myNet = me ? net[me] || 0 : 0;
  const tabs = [['exp', 'Expenses'], ['bal', 'Balances'], ['sum', 'Summary'], ['ppl', 'People']];
  let body;
  if (S.tab === 'exp') body = expensesTab(ents, me);
  else if (S.tab === 'bal') body = balancesTab(net, me);
  else if (S.tab === 'sum') body = summaryTab(ents, net);
  else body = peopleTab(net);
  app.innerHTML = `${hdr(S.trip.name, BACK, '<button id="rf" aria-label="Refresh">↻</button><button id="lo">Log out</button>')}
  ${S.trip.photo ? `<div class="cover" style="background-image:url('${esc(S.trip.photo)}')"></div>` : ''}
  <main><div id="sync"></div>
  ${me ? `<div class="card row" id="mybal" style="cursor:pointer"><div><div class="m">Your balance</div>
    <div class="bal ${myNet > 0 ? 'pos' : myNet < 0 ? 'neg' : ''}">${myNet > 0 ? 'You get ' + inr(myNet) : myNet < 0 ? 'You owe ' + inr(-myNet) : 'All settled ✓'}</div></div>
    <span class="m">Settle up ›</span></div>` : '<div class="banner">You are not linked to a person in this trip.</div>'}
  <div class="tabs"><div class="seg">${tabs.map(([k, l]) => `<button class="${S.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div></div>
  ${body}</main>
  <button class="fab${S.fabMini ? ' mini' : ''}" id="add" aria-label="Add a split"><span class="plus">+</span><span class="fl">Add a split</span></button>`;
  app.dataset.tab = S.tab; app.dataset.trip = S.trip.id;
  if (sameTab) window.scrollTo(0, y); else window.scrollTo(0, 0);
  if (hadQ && $('#q')) { const q = $('#q'); q.focus({ preventScroll: true }); try { q.setSelectionRange(qpos, qpos); } catch (e) {} }
  updateSyncUI();
  $('#bk').onclick = goTrips;
  $('#lo').onclick = logout;
  $('#rf').onclick = (ev) => busy(ev.currentTarget, '…', async () => { await flush(); await refreshTrip(); renderTrip(true); toast(S.offline ? 'Still offline' : 'Up to date'); });
  $('#add').onclick = () => entryForm(null);
  if ($('#mybal')) $('#mybal').onclick = () => { S.tab = 'bal'; renderTrip(true); };
  $$('[data-tab]').forEach((b) => { b.onclick = () => { S.tab = b.dataset.tab; renderTrip(true); }; });
  bindTab(ents, net);
}

// ----- Expenses tab -----
function expensesTab(ents, me) {
  return `<input id="q" type="search" placeholder="Search title, notes, people, date, ₹ amount (>500, 200-800)…" value="${esc(S.q)}" style="margin-top:0">
    <div id="elist">${expenseList(ents, me)}</div>`;
}
function expenseList(ents, me) {
  const q = S.q.trim().toLowerCase();
  // Every word typed must appear somewhere in the entry: title, note, category, kind, payer, everyone in the split,
  // payment method, who added it, the date (as 2026-12-16, "16 dec", "december") and the amount ("1200", "1,200", "₹1,200").
  const toks = q.replace(/(>=|<=|>|<|under|over|above|below|upto|min|max)\s+(?=[₹\d])/g, '$1').split(/\s+/).filter(Boolean);
  // Amount filters: ">500", "<300", "under 300", "over 1000", "500-1000", "500 to 1000".
  const num = (x) => parseFloat(String(x).replace(/[₹,]/g, ''));
  const amtTest = (t, e) => {
    const a = (e.amount || 0) / 100; let m;
    if ((m = /^(?:>=|≥|over|above|min)₹?([\d,.]+)$/.exec(t))) return a >= num(m[1]);
    if ((m = /^(?:<=|≤|under|below|upto|max)₹?([\d,.]+)$/.exec(t))) return a <= num(m[1]);
    if ((m = /^>₹?([\d,.]+)$/.exec(t))) return a > num(m[1]);
    if ((m = /^<₹?([\d,.]+)$/.exec(t))) return a < num(m[1]);
    if ((m = /^₹?([\d,.]+)(?:-|–|to)₹?([\d,.]+)$/.exec(t))) return a >= num(m[1]) && a <= num(m[2]);
    return null;
  };
  const MON = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const hay = (e) => {
    const d = e.entry_date ? new Date(e.entry_date + 'T00:00:00') : null;
    const dtxt = d && !isNaN(d) ? [e.entry_date, d.getDate() + ' ' + MON[d.getMonth()], MON[d.getMonth()], MON[d.getMonth()].slice(0, 3), String(d.getDate()), d.toLocaleDateString('en-IN', { weekday: 'long' })] : [e.entry_date];
    const amt = (e.amount || 0) / 100;
    const kindTxt = e.kind === 'settlement' ? 'payment settlement paid settled' : e.kind === 'refund' ? 'refund refunded got back' : 'expense split';
    const creator = e.created_by ? nameOfUser(e.created_by) : '';
    return [e.title, e.note, e.method, CAT[e.category] && CAT[e.category].l, e.category, kindTxt, nm(e.paid_by), creator,
      e.splits ? e.splits.map((s) => nmObj(s.member_id) + ' ' + s.share / 100 + ' ₹' + s.share / 100).join(' ') : '', ...dtxt, String(amt), amt.toLocaleString('en-IN'), '₹' + amt.toLocaleString('en-IN'),
      e.pending ? 'pending unsynced' : '', e.deleted_at ? 'deleted' : '']
      .filter((x) => x != null).join(' ').toLowerCase();
  };
  const match = (e) => { if (!toks.length) return true; const h = hay(e); return toks.every((t) => { const r = amtTest(t, e); return r === null ? h.includes(t.replace(/^₹/, '')) || h.includes(t) : r; }); };
  const liveE = ents.filter((e) => !e.deleted_at && match(e));
  const dead = ents.filter((e) => e.deleted_at && match(e));
  if (!ents.length) return '<div class="card"><h3>No expenses yet</h3><p class="m">Tap <b>+ Add a split</b> below. You can even type it like a message: <i>“Satkar paid 1200 dinner for all”</i>.</p></div>';
  let html = '', day = null;
  for (const e of liveE) {
    if (e.entry_date !== day) {
      day = e.entry_date;
      const dayTotal = liveE.filter((x) => x.entry_date === day && x.kind !== 'settlement').reduce((a, x) => a + Balance.sign(x.kind) * x.amount, 0);
      html += `<div class="day"><span>${fmtDay(day)}</span><span>${dayTotal ? inr(dayTotal) : ''}</span></div>`;
    }
    html += entryRow(e, me);
  }
  if (!liveE.length) html += '<p class="m">Nothing matches.</p>';
  if (dead.length) {
    html += `<button class="link" id="tgdel">${S.showDeleted ? 'Hide' : 'Show'} deleted (${dead.length})</button>`;
    if (S.showDeleted) html += dead.map((e) => entryRow(e, me)).join('');
  }
  return html;
}
function entryRow(e, me) {
  const im = me ? Balance.impact(e, me) : { value: 0, involved: false };
  let line;
  if (e.kind === 'settlement') line = `${esc(nm(e.paid_by))} paid ${esc(nmObj(e.splits[0] && e.splits[0].member_id))}`;
  else if (e.kind === 'refund') line = `${esc(nm(e.paid_by))} got the refund`;
  else line = `${esc(nm(e.paid_by))} paid`;
  let mine = '';
  if (!e.deleted_at && im.involved) {
    const v = im.value;
    const lbl = e.kind === 'settlement' ? (v > 0 ? 'you paid' : 'you received')
      : e.kind === 'refund' ? (v > 0 ? 'you get back' : 'you pass on')
        : (v > 0 ? 'you lent' : 'you borrowed');
    mine = v ? `<div class="${v > 0 ? 'pos' : 'neg'}" style="font-size:12px">${lbl} ${inr(Math.abs(v))}</div>` : '<div class="m" style="font-size:12px">evened out</div>';
  } else if (!e.deleted_at) mine = '<div class="m" style="font-size:12px">not involved</div>';
  const emoji = e.kind === 'settlement' ? '🤝' : e.kind === 'refund' ? '↩️' : (CAT[e.category] || CAT.other).e;
  return `<div class="ent${e.deleted_at ? ' del' : ''}" data-ent="${e.id}"><div class="em">${emoji}</div>
    <div class="grow"><div class="ell"><b>${esc(e.title)}</b>${e.kind !== 'expense' ? `<span class="tag">${KIND_LABEL[e.kind]}</span>` : ''}${e.pending ? '<span class="tag warn">not synced</span>' : ''}${e.deleted_at ? '<span class="tag">deleted</span>' : ''}</div>
    <div class="m ell">${line} · ${e.method.toUpperCase()}</div></div>
    <div class="amt"><b class="${e.kind === 'refund' ? 'pos' : ''}">${e.kind === 'refund' ? '−' : ''}${inr(e.amount)}</b>${mine}</div></div>`;
}

// ----- Balances tab -----
function balancesTab(net, me) {
  const plan = Balance.simplify(net);
  const max = Math.max(1, ...people().map((m) => Math.abs(net[m.id] || 0)));
  const k = kittyOf(), meM = memberById(me), held = k ? -(net[k.id] || 0) : 0;
  const nudge = meM && !meM.upi ? `<div class="card" style="border-color:var(--acc)"><b>Add your UPI ID</b><div class="m" style="margin:4px 0 8px">Then friends who owe you can pay in one tap.</div><button class="s" id="upinudge">Add my UPI ID</button></div>` : '';
  const kcard = k ? `<div class="card"><div class="row"><h3 style="margin:0">💰 Kitty</h3><span class="${held >= 0 ? 'pos' : 'neg'}"><b>${held >= 0 ? 'holds ' + inr(held) : 'short by ' + inr(-held)}</b></span></div>
      <div class="m" style="margin:6px 0 10px">Shared cash. Add money here, and pick <b>Paid by: Kitty</b> when you spend from it. What is left is returned in "Settle up".${k.upi ? ' Holder UPI: ' + esc(k.upi) : ''}</div>
      <div class="btns" style="margin:0"><button class="s" id="kadd">+ Add money</button><button class="s" id="kspend">Spend from kitty</button><button class="s" id="kedit">Kitty UPI</button></div></div>`
    : `<div class="card"><div class="row"><h3 style="margin:0">💰 Shared kitty</h3><button class="s" id="kstart">Start a kitty</button></div><div class="m" style="margin-top:6px">One person holds shared cash for the trip. Everyone adds money, and you can pay expenses from it.</div></div>`;
  return `${nudge}${kcard}<div class="card"><h3>Who's up, who's down</h3>
    ${people().map((m) => { const v = net[m.id] || 0; return `<div style="padding:6px 0"><div class="row"><span class="ell">${esc(nm(m.id))}</span>
      <span class="${v > 0 ? 'pos' : v < 0 ? 'neg' : 'm'}">${v > 0 ? 'gets ' + inr(v) : v < 0 ? 'owes ' + inr(-v) : 'settled'}</span></div>
      <div class="bar ${v < 0 ? 'neg' : ''}"><i style="width:${Math.round(Math.abs(v) / max * 100)}%"></i></div></div>`; }).join('')}</div>
  <div class="card"><h3>Settle up: fewest payments</h3>
    ${plan.length ? plan.map((t, i) => {
      const to = memberById(t.to);
      const upi = t.from === me && to && to.upi;
      return `<div style="padding:10px 0;border-bottom:1px solid var(--b)"><div class="row"><span><b>${esc(nm(t.from))}</b> → <b>${esc(nm(t.to))}</b></span><b>${inr(t.amount)}</b></div>
        <div class="btns" style="margin-top:8px">
          ${upi ? `<a class="s" style="text-align:center;text-decoration:none" data-upipay="${i}" href="${upiLink(to, t.amount)}">Pay with UPI</a>` : (t.from === me ? `<button class="s" data-upiask="${i}">Pay with UPI</button>` : '')}
          <button class="s" data-paid="${i}">Mark as paid</button></div>
        ${t.from === me && to && !to.upi ? `<div class="m" style="margin-top:6px">Ask ${esc(to.name)} to add their UPI ID in People for one-tap pay.</div>` : ''}
        ${upi ? `<div class="m" style="margin-top:6px">UPI: ${esc(to.upi)} <button class="link" data-copy="${esc(to.upi)}">Copy</button></div>` : ''}</div>`;
    }).join('') : '<p class="m">Everyone is settled 🎉</p>'}
    ${plan.length ? '<p class="m">After paying (UPI or cash), tap <b>Mark as paid</b> so everyone\'s balance updates.</p>' : ''}
    <button class="s" id="shareplan" style="width:100%;margin-top:6px">Share settle-up plan</button></div>`;
}
// UPI deep link. Keep "@" readable and spaces as %20: some UPI apps reject %40 or show "+" literally.
function upiLink(to, amount) {
  const enc = (s) => encodeURIComponent(s).replace(/%40/g, '@');
  const p = { pa: to.upi.trim(), pn: to.name, am: (amount / 100).toFixed(2), cu: 'INR', tn: `Split Jugaad ${S.trip.name}`.slice(0, 50) };
  return 'upi://pay?' + Object.entries(p).map(([k, v]) => `${k}=${enc(v)}`).join('&');
}
function planText(net) {
  const plan = Balance.simplify(net);
  return `💸 ${S.trip.name}: settle up\n` + (plan.length ? plan.map((t) => `• ${memberById(t.from).name} → ${memberById(t.to).name}: ${inr(t.amount)}`).join('\n') : 'Everyone is settled!');
}

// ----- Summary tab -----
function summaryTab(ents, net) {
  const st = Balance.stats(ents);
  const days = Object.keys(st.byDay).sort();
  const cats = Object.entries(st.byCat).sort((a, b) => b[1] - a[1]);
  const maxCat = Math.max(1, ...cats.map((c) => Math.abs(c[1])));
  return `<div class="card"><div class="m">Total trip cost (after refunds)</div><div class="bal">${inr(st.total)}</div>
    <div class="m">${st.count} entries · ${days.length} day${days.length === 1 ? '' : 's'} · ${inr(Math.round(st.total / Math.max(1, people().length)))} per person on average</div></div>
  <div class="card"><h3>Per person</h3><table><tr><th>Name</th><th>Paid</th><th>Share</th><th>Balance</th></tr>
    ${people().map((m) => { const v = net[m.id] || 0; return `<tr><td>${esc(m.name)}</td><td>${inr(st.paid[m.id] || 0)}</td><td>${inr(st.share[m.id] || 0)}</td>
      <td class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : ''}${inr(v)}</td></tr>`; }).join('')}</table>
    <p class="m"><b>Paid</b> = money they put in (minus refunds they received). <b>Share</b> = what they actually used.
    <b>Balance</b> = paid − share, adjusted for payments between people. + gets money back, − owes.</p></div>
  ${cats.length ? `<div class="card"><h3>By category</h3>${cats.map(([k, v]) => `<div style="padding:5px 0"><div class="row"><span>${(CAT[k] || CAT.other).e} ${(CAT[k] || CAT.other).l}</span><span>${inr(v)}</span></div>
    <div class="bar"><i style="width:${Math.round(Math.abs(v) / maxCat * 100)}%"></i></div></div>`).join('')}</div>` : ''}
  ${days.length ? `<div class="card"><h3>By day</h3>${days.map((d) => `<div class="dr"><span>${fmtDay(d)}</span><span>${inr(st.byDay[d])}</span></div>`).join('')}</div>` : ''}
  ${Object.keys(st.byMethod).length ? `<div class="card"><h3>How it was paid</h3>${METHODS.filter(([k]) => st.byMethod[k]).map(([k, l]) => `<div class="dr"><span>${l}</span><span>${inr(st.byMethod[k])}</span></div>`).join('')}</div>` : ''}
  <div class="btns"><button class="s" id="sharesum">Share summary</button><button class="s" id="csv">Export CSV</button></div>`;
}
function summaryText(ents, net) {
  const st = Balance.stats(ents);
  return `🧾 ${S.trip.name}\nTotal: ${inr(st.total)} (${st.count} expenses)\n\n` +
    people().map((m) => { const v = net[m.id] || 0; return `${m.name}: paid ${inr(st.paid[m.id] || 0)}, share ${inr(st.share[m.id] || 0)}, ${v > 0 ? 'gets ' + inr(v) : v < 0 ? 'owes ' + inr(-v) : 'settled'}`; }).join('\n') +
    '\n\n' + planText(net);
}
function exportCSV(ents) {
  const q = (s) => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;
  const head = ['Date', 'Type', 'Description', 'Category', 'Amount (₹)', 'Paid/received by', 'Method', 'Note', ...S.members.map((m) => `${m.name} share (₹)`)];
  const rows = ents.filter((e) => !e.deleted_at).map((e) => [e.entry_date, KIND_LABEL[e.kind], e.title, (CAT[e.category] || CAT.other).l,
    (Balance.sign(e.kind) * e.amount / 100).toFixed(2), (memberById(e.paid_by) || {}).name, e.method, e.note || '',
    ...S.members.map((m) => { const sp = e.splits.find((s) => s.member_id === m.id); return sp ? (Balance.sign(e.kind) * sp.share / 100).toFixed(2) : ''; })]);
  const csv = '﻿' + [head, ...rows].map((r) => r.map(q).join(',')).join('\n');
  const name = `${S.trip.name.replace(/[^\w-]+/g, '_')}_expenses.csv`;
  const file = new File([csv], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function shareText(text) {
  if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Copied. Paste it in WhatsApp.'); } catch { prompt('Copy this:', text); }
}

// ----- People tab -----
function peopleTab(net) {
  const link = `${location.origin}${location.pathname}?join=${S.trip.code}`;
  return `<div class="card"><h3>Invite friends</h3><div class="code">${esc(S.trip.code)}</div>
    <p class="m" style="text-align:center">Send the link. They open it, create an account and pick their name.</p>
    <button class="p" id="invite">Share invite link</button>
    <div class="m" style="margin-top:8px;word-break:break-all;text-align:center">${esc(link)}</div></div>
  ${(() => { const mm = memberById(meId()); return mm ? `<div class="card"><h3>My UPI ID</h3><div class="m" style="margin-bottom:8px">${mm.upi ? 'Friends who owe you will see a one-tap Pay button.' : 'Add it so friends can pay you in one tap.'}</div>
    <div class="row" style="gap:8px"><input id="myupi" value="${esc(mm.upi || '')}" placeholder="name@okhdfcbank" autocapitalize="none" autocomplete="off" maxlength="80" style="flex:1;margin:0"><button class="s" id="myupisave">Save</button></div></div>` : ''; })()}
  <div class="card"><h3>People (${people().length})</h3>
    ${people().map((m) => { const v = net[m.id] || 0; return `<div class="mrow" data-mem="${m.id}" style="cursor:pointer">${avatar(m, 40)}
      <div class="nm"><div class="ell"><b>${esc(m.name)}</b>${m.user_id === S.user.id ? ' (you)' : ''}${m.user_id && m.user_id === S.trip.created_by ? '<span class="tag">creator</span>' : ''}</div>
      <div class="m ell">${m.user_id ? 'joined' : 'not joined yet, can still be added to expenses'}${m.upi ? ' · UPI ' + esc(m.upi) : ''}</div></div>
      <span class="${v > 0 ? 'pos' : v < 0 ? 'neg' : 'm'}">${v ? inr(v) : ''}</span> <span class="m">›</span></div>`; }).join('')}
    <label style="margin-top:12px">Add someone (they can join later and claim this name)</label>
    <div class="row"><input id="newm" placeholder="Name" maxlength="40" style="margin:0"><button class="s" id="addm">Add</button></div></div>
  <div class="card"><h3>Trip</h3>
    <div class="row" style="margin-bottom:10px">${tripThumb(S.trip, 56)}<div class="grow"><b>${esc(S.trip.name)}</b><div class="m">Trip photo shows on top of the trip</div></div></div>
    <div class="btns" style="margin:0 0 8px"><button class="s" id="tphoto">📷 ${S.trip.photo ? 'Change' : 'Add'} trip photo</button>${S.trip.photo ? '<button class="s" id="tphotox">Remove photo</button>' : ''}</div>
    <button class="s" id="ren" style="width:100%;margin-bottom:8px">Rename trip</button>
    ${isCreator() ? '<button class="s" id="deltrip" style="width:100%;background:#450a0a;color:#fca5a5">Delete trip</button>' : ''}</div>
  <div class="card"><h3>My account</h3><p class="m">${esc(S.user.email)}</p>
    <button class="s" id="chpw" style="width:100%;margin-bottom:8px">Change my password</button>
    <button class="s" id="lo2" style="width:100%">Log out</button></div>
  ${(window.CONFIG && CONFIG.TELEGRAM_BOT) ? `<div class="card"><h3>Telegram bot</h3><p class="m">Add expenses by chatting with the bot, in English or Hinglish. No need to open the app.</p>
    <div class="btns" style="margin:0"><button class="s" id="tgc">Connect Telegram</button><button class="s" id="tgd">Disconnect</button></div>
    <div id="tgprefs" style="margin-top:10px"></div></div>` : ''}
  ${(matchMedia('(display-mode: standalone)').matches || navigator.standalone) ? '' : installCard()}
  <p class="m" style="text-align:center">v${APP_VERSION}${S.syncedAt ? ' · synced ' + fmtTime(S.syncedAt) : ''}</p>`;
}

function memberSheet(id) {
  const m = memberById(id);
  if (!m) return;
  const me = meId();
  const canEdit = !m.user_id || m.user_id === S.user.id || isCreator();
  const ents = viewEntries();
  const st = Balance.stats(ents), net = Balance.computeNet(ents)[id] || 0;
  const sh = openSheet(`<div style="text-align:center;margin-bottom:8px">${avatar(m, 88)}
    ${canEdit ? `<div><button class="link" id="mpic">📷 ${m.avatar ? 'Change' : 'Add'} photo</button>${m.avatar ? ' · <button class="link" id="mpicx">Remove</button>' : ''}</div>` : ''}</div>
    <h3 style="text-align:center">${esc(m.name)}${id === me ? ' (you)' : ''}</h3>
    <div class="dr"><span class="m">Paid</span><span>${inr(st.paid[id] || 0)}</span></div>
    <div class="dr"><span class="m">Share of costs</span><span>${inr(st.share[id] || 0)}</span></div>
    <div class="dr"><span class="m">Payments sent / received</span><span>${inr(st.sent[id] || 0)} / ${inr(st.received[id] || 0)}</span></div>
    <div class="dr"><span class="m">Balance</span><span class="${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${net > 0 ? 'gets ' + inr(net) : net < 0 ? 'owes ' + inr(-net) : 'settled'}</span></div>
    ${canEdit ? `<div style="margin-top:14px"><label>Name</label><input id="mname" value="${esc(m.name)}" maxlength="40">
      <label>Nicknames (comma separated; quick add and the bot understand them)</label><input id="mnick" value="${esc(m.nicknames || '')}" placeholder="paaji, sardarji, tesu" autocapitalize="none" maxlength="120">
      <label>UPI ID (for one-tap payments)</label><input id="mupi" value="${esc(m.upi || '')}" placeholder="name@okhdfcbank" autocapitalize="none" maxlength="80">
      <button class="p" id="msave">Save</button></div>` : `<p class="m">${m.nicknames ? 'Nicknames: ' + esc(m.nicknames) + '. ' : ''}${m.upi ? 'UPI: ' + esc(m.upi) : 'No UPI ID added.'} Only ${esc(m.name)} or the trip creator can edit this.</p>`}
    ${!m.user_id ? '<button class="ghost" id="mdel" style="color:var(--red)">Remove from trip</button>' : ''}
    ${isCreator() && m.user_id && m.user_id !== S.user.id ? `<div class="card" style="margin-top:12px"><h3>Reset password</h3>
      <p class="m">If ${esc(m.name)} forgot their password, set a new one here and tell them.</p>
      <input id="npw" type="text" placeholder="New password (min 6)" autocomplete="off" autocapitalize="none"><button class="s" id="rpw" style="width:100%">Set new password</button></div>` : ''}
    <button class="ghost" id="mx">Close</button>`);
  $('#mx', sh).onclick = () => closeSheet();
  const setPic = async (btn, pic) => busy(btn, 'Saving…', async () => {
    await call('set_member_avatar', { p_member: id, p_avatar: pic });
    await closeSheet(); await refreshTrip(); toast(pic ? 'Photo updated' : 'Photo removed');
  });
  if ($('#mpic', sh)) $('#mpic', sh).onclick = (ev) => {
    const btn = ev.currentTarget;
    pickImage(160, true, 0.75).then((pic) => pic && setPic(btn, pic), (e) => toast(e.message, true));
  };
  if ($('#mpicx', sh)) $('#mpicx', sh).onclick = (ev) => setPic(ev.currentTarget, null);
  if ($('#msave', sh)) $('#msave', sh).onclick = (ev) => busy(ev.currentTarget, 'Saving…', async () => {
    await call('update_member', { p_member: id, p_name: $('#mname', sh).value, p_upi: $('#mupi', sh).value });
    await call('set_member_nicknames', { p_member: id, p_nicks: $('#mnick', sh).value.split(',').map((x) => x.trim()).filter(Boolean).join(', ') });
    await closeSheet(); await refreshTrip(); toast('Saved');
  });
  if ($('#mdel', sh)) $('#mdel', sh).onclick = (ev) => {
    if (!confirm(`Remove ${m.name} from this trip?`)) return;
    busy(ev.currentTarget, 'Removing…', async () => { await call('remove_member', { p_member: id }); await closeSheet(); await refreshTrip(); toast('Removed'); });
  };
  if ($('#rpw', sh)) $('#rpw', sh).onclick = (ev) => busy(ev.currentTarget, 'Setting…', async () => {
    const pw = $('#npw', sh).value;
    await call('reset_member_password', { p_member: id, p_password: pw });
    toast(`Done. Tell ${m.name} their new password.`);
    $('#npw', sh).value = '';
  });
}

function bindTab(ents, net) {
  if (S.tab === 'exp') {
    const me = meId();
    const bindList = () => {
      $$('[data-ent]').forEach((el) => { el.onclick = () => entryDetail(el.dataset.ent); });
      if ($('#tgdel')) $('#tgdel').onclick = () => { S.showDeleted = !S.showDeleted; $('#elist').innerHTML = expenseList(viewEntries(), me); bindList(); };
    };
    $('#q').oninput = (ev) => { S.q = ev.target.value; $('#elist').innerHTML = expenseList(viewEntries(), me); bindList(); };
    bindList();
  } else if (S.tab === 'bal') {
    const plan = Balance.simplify(net);
    $$('[data-paid]').forEach((b) => {
      b.onclick = () => { const t = plan[+b.dataset.paid]; entryForm({ kind: 'settlement', title: 'Payment', amount: t.amount, paid_by: t.from, method: 'upi', splits: [{ member_id: t.to, share: t.amount }] }, { prefill: true }); };
    });
    $$('[data-upiask]').forEach((b) => {
      b.onclick = () => {
        const t = plan[+b.dataset.upiask], to = memberById(t.to);
        const id = (prompt(`${to.name} has not added a UPI ID yet.\nType their UPI ID to pay now (or cancel and ask them to add it in People):`) || '').trim();
        if (!/^[\w.\-]{2,}@[\w.\-]{2,}$/.test(id)) { if (id) toast('That does not look like a UPI ID (name@bank)', true); return; }
        S.upiPending = { from: t.from, to: t.to, amount: t.amount, at: Date.now() };
        location.href = upiLink({ ...to, upi: id }, t.amount);
      };
    });
    $$('[data-copy]').forEach((b) => { b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('UPI ID copied'), () => {}); });
    $('#shareplan').onclick = () => shareText(planText(net));
    if ($('#upinudge')) $('#upinudge').onclick = () => memberSheet(meId());
    if ($('#kstart')) $('#kstart').onclick = (ev) => busy(ev.currentTarget, '…', async () => { await call('create_kitty', { p_trip: S.trip.id }); await refreshTrip(); toast('Kitty started'); });
    if ($('#kadd')) $('#kadd').onclick = () => { const k = kittyOf(); entryForm({ kind: 'settlement', title: 'Added to kitty', paid_by: me, method: 'cash', splits: [{ member_id: k.id, share: 0 }] }, { prefill: true }); setTimeout(() => { const a = $('#f-amt'); if (a) a.focus(); }, 300); };
    if ($('#kspend')) $('#kspend').onclick = () => { const k = kittyOf(); entryForm({ kind: 'expense', title: '', paid_by: k.id, method: 'cash', splits: people().map((m) => ({ member_id: m.id, share: 0 })) }, { prefill: true }); };
    if ($('#kedit')) $('#kedit').onclick = () => memberSheet(kittyOf().id);
  } else if (S.tab === 'sum') {
    $('#sharesum').onclick = () => shareText(summaryText(ents, net));
    $('#csv').onclick = () => exportCSV(ents);
  } else {
    $('#invite').onclick = () => {
      const link = `${location.origin}${location.pathname}?join=${S.trip.code}`;
      shareText(`Join our trip "${S.trip.name}" on Split Jugaad to track expenses:\n${link}\n(Trip code: ${S.trip.code})`);
    };
    $$('[data-mem]').forEach((el) => { el.onclick = () => memberSheet(el.dataset.mem); });
    if ($('#myupisave')) $('#myupisave').onclick = (ev) => busy(ev.currentTarget, '…', async () => {
      const mm = memberById(meId());
      await call('update_member', { p_member: mm.id, p_name: mm.name, p_upi: $('#myupi').value });
      await refreshTrip(); toast('UPI ID saved');
    });
    $('#newm').onkeydown = (ev) => { if (ev.key === 'Enter') $('#addm').click(); };
    $('#addm').onclick = (ev) => busy(ev.currentTarget, '…', async () => {
      const n = $('#newm').value.trim();
      if (!n) { toast('Type a name first', true); return; }
      await call('add_member', { p_trip: S.trip.id, p_name: n });
      await refreshTrip(); renderTrip(true); toast(`${n} added`);
    });
    const setTripPic = (btn, pic) => busy(btn, 'Saving…', async () => {
      await call('set_trip_photo', { p_trip: S.trip.id, p_photo: pic });
      LS.del(kTrips()); await refreshTrip(); renderTrip(true); toast(pic ? 'Trip photo updated' : 'Trip photo removed');
    });
    $('#tphoto').onclick = (ev) => { const b = ev.currentTarget; pickImage(960, false, 0.62).then((pic) => pic && setTripPic(b, pic), (e) => toast(e.message, true)); };
    if ($('#tphotox')) $('#tphotox').onclick = (ev) => setTripPic(ev.currentTarget, null);
    $('#ren').onclick = () => {
      const n = prompt('New trip name', S.trip.name);
      if (n && n.trim()) call('rename_trip', { p_trip: S.trip.id, p_name: n }).then(() => refreshTrip(), (e) => toast(errMsg(e), true));
    };
    if ($('#deltrip')) $('#deltrip').onclick = () => {
      if (prompt(`This deletes "${S.trip.name}" and ALL its expenses for everyone. It cannot be undone.\nType DELETE to confirm.`) !== 'DELETE') return;
      call('delete_trip', { p_trip: S.trip.id }).then(() => { LS.del(kTrip(S.trip.id)); LS.del(kTrips()); toast('Trip deleted'); goTrips(); }, (e) => toast(errMsg(e), true));
    };
    $('#chpw').onclick = async () => {
      const pw = prompt('New password (min 6 characters)');
      if (!pw) return;
      if (pw.length < 6) return toast('At least 6 characters', true);
      const { error } = await sb.auth.updateUser({ password: pw });
      toast(error ? errMsg(error) : 'Password changed', !!error);
    };
    $('#lo2').onclick = logout;
    if ($('#tgc')) {
      sb.from('telegram_links').select('notify, daily').maybeSingle().then(({ data }) => {
        const box = $('#tgprefs'); if (!box || !data) return;
        box.innerHTML = `<label class="mrow"><input type="checkbox" id="tgn" ${data.notify ? 'checked' : ''}><span class="nm">Message me when an entry involves me</span></label>
          <label class="mrow"><input type="checkbox" id="tgdaily" ${data.daily ? 'checked' : ''}><span class="nm">Send me a short summary every night (9 pm)</span></label>`;
        const save = async () => { const { error } = await sb.rpc('set_telegram_prefs', { p_notify: $('#tgn').checked, p_daily: $('#tgdaily').checked }); toast(error ? errMsg(error) : 'Saved', !!error); };
        $('#tgn').onchange = save; $('#tgdaily').onchange = save;
      });
      $('#tgc').onclick = async () => {
        const { data, error } = await sb.rpc('make_telegram_code');
        if (error) return toast(errMsg(error), true);
        const bot = String(CONFIG.TELEGRAM_BOT).replace(/^@/, '');
        openSheet(`<h3>Connect Telegram</h3><p>1. Tap the button below (or open <b>@${esc(bot)}</b> in Telegram).<br>2. If it asks, press <b>Start</b>.<br>3. Or just send this code to the bot:</p>
          <div style="font-size:34px;font-weight:800;letter-spacing:6px;text-align:center;margin:14px 0">${esc(data)}</div>
          <a class="p" style="display:block;text-align:center;text-decoration:none;padding:12px;border-radius:12px" href="https://t.me/${esc(bot)}?start=${esc(data)}" target="_blank" rel="noopener">Open Telegram</a>
          <p class="m" style="margin-top:10px">The code works for 10 minutes. The bot needs internet, like the app.</p>`);
      };
      $('#tgd').onclick = async () => { const { error } = await sb.rpc('unlink_telegram'); toast(error ? errMsg(error) : 'Telegram disconnected', !!error); };
    }
    bindInstall();
  }
}

// ---------- entry detail ----------
function entryDetail(id) {
  const e = viewEntries().find((x) => x.id === id);
  if (!e) return;
  const by = e.kind === 'refund' ? 'Refund received by' : 'Paid by';
  const m = openSheet(`<h3>${e.kind === 'settlement' ? '🤝' : e.kind === 'refund' ? '↩️' : (CAT[e.category] || CAT.other).e} ${esc(e.title)}
      <span class="tag">${KIND_LABEL[e.kind]}</span>${e.pending ? '<span class="tag warn">not synced</span>' : ''}${e.deleted_at ? '<span class="tag">deleted</span>' : ''}</h3>
    <div class="bal ${e.kind === 'refund' ? 'pos' : ''}" style="margin-bottom:8px">${e.kind === 'refund' ? '−' : ''}${inr(e.amount)}</div>
    <div class="dr"><span class="m">${e.kind === 'settlement' ? 'From' : by}</span><span>${esc(nm(e.paid_by))}</span></div>
    ${e.kind === 'settlement' ? `<div class="dr"><span class="m">To</span><span>${esc(nm(e.splits[0] && e.splits[0].member_id))}</span></div>` : ''}
    <div class="dr"><span class="m">Method</span><span>${e.method.toUpperCase()}</span></div>
    <div class="dr"><span class="m">Date</span><span>${fmtDay(e.entry_date)}</span></div>
    ${e.kind !== 'settlement' ? `<div class="dr"><span class="m">Category</span><span>${(CAT[e.category] || CAT.other).e} ${(CAT[e.category] || CAT.other).l}</span></div>` : ''}
    ${e.note ? `<div class="dr"><span class="m">Note</span><span>${esc(e.note)}</span></div>` : ''}
    ${e.kind !== 'settlement' ? `<p class="m" style="margin:14px 0 4px">${e.kind === 'refund' ? 'Refund goes back to' : 'Split'}</p>
      ${e.splits.map((s) => `<div class="dr"><span>${esc(nm(s.member_id))}</span><span>${inr(s.share)}</span></div>`).join('')}` : ''}
    <p class="m">${e.created_by ? `Added by ${esc(nameOfUser(e.created_by))}${e.created_at ? ' · ' + fmtTime(e.created_at) : ''}` : ''}
      ${e.updated_by ? `<br>Edited by ${esc(nameOfUser(e.updated_by))} · ${fmtTime(e.updated_at)}` : ''}
      ${e.deleted_at && e.deleted_by ? `<br>Deleted by ${esc(nameOfUser(e.deleted_by))}` : ''}</p>
    <div class="btns">${e.deleted_at ? '<button class="p" id="rs">Restore</button>'
      : '<button class="p" id="ed">Edit</button><button class="p red" id="dl">Delete</button>'}</div>
    <button class="ghost" id="cl">Close</button>`);
  $('#cl', m).onclick = () => closeSheet();
  if ($('#ed', m)) $('#ed', m).onclick = () => entryForm(e, { sheet: m });
  if ($('#dl', m)) $('#dl', m).onclick = () => deleteEntry(e);
  if ($('#rs', m)) $('#rs', m).onclick = async () => {
    enqueue({ op: 'restore', id: e.id, trip: S.trip.id, title: e.title });
    await closeSheet(); renderTrip(true); toast('Restored'); flush();
  };
}

async function deleteEntry(e) {
  if (!confirm(`Delete "${e.title}" (${inr(e.amount)})?\nYou can restore it later from "Show deleted".`)) return;
  enqueue({ op: 'delete', id: e.id, trip: S.trip.id, title: e.title });
  await closeSheet(); renderTrip(true); toast('Deleted'); flush();
}

// ---------- add / edit form ----------
function entryForm(e, opts = {}) {
  const editing = !!(e && e.id && !opts.prefill);
  const ids = people().map((m) => m.id);
  const me = meId() || ids[0];
  const f = {
    kind: (e && e.kind) || 'expense',
    amt: e && e.amount ? String(e.amount / 100) : '',
    title: (e && e.title) || '',
    cat: (e && e.category) || 'food',
    paid_by: (e && e.paid_by) || me,
    method: (e && e.method) || 'upi',
    date: (e && e.entry_date) || today(),
    note: (e && e.note) || '',
    qa: '',
    queue: (e && e._queue) || [],
    mode: 'equal',
    sel: new Set(e && e.kind !== 'settlement' ? e.splits.map((s) => s.member_id) : ids),
    exact: {}, wts: Object.fromEntries(ids.map((i) => [i, '1'])),
    to: e && e.kind === 'settlement' ? e.splits[0] && e.splits[0].member_id : null,
  };
  if (!f.to) f.to = ids.find((i) => i !== f.paid_by) || null;
  if (e && e.kind !== 'settlement') {
    e.splits.forEach((s) => { f.exact[s.member_id] = String(s.share / 100); });
    const eq = Balance.splitEqual(e.amount, e.splits.map((s) => s.member_id));
    if (!eq.every((q) => (e.splits.find((s) => s.member_id === q.member_id) || {}).share === q.share)) f.mode = 'exact';
  }
  let sh;
  if (opts.sheet) { sh = opts.sheet; } else { sh = openSheet(''); }
  const sheetEl = $('.sheet', sh);

  function compute() {
    const amount = Balance.parseAmount(f.amt);
    if (!(amount > 0)) return { err: f.amt.trim() ? 'That amount doesn\'t look right' : 'Enter the amount' };
    if (f.kind === 'settlement') {
      if (!f.to || f.to === f.paid_by) return { amount, err: 'Pick who received the money' };
      return { amount, splits: [{ member_id: f.to, share: amount }] };
    }
    const sel = ids.filter((i) => f.sel.has(i));
    if (!sel.length) return { amount, err: 'Pick at least one person' };
    if (f.mode === 'equal') return { amount, splits: Balance.splitEqual(amount, sel) };
    if (f.mode === 'shares') {
      const w = {};
      for (const i of sel) { const v = Number(String(f.wts[i] || '').trim() || 'x'); if (!(v >= 0)) return { amount, err: 'Shares must be numbers like 1, 2 or 1.5' }; w[i] = v; }
      const sp = Balance.splitWeighted(amount, sel, w);
      return sp ? { amount, splits: sp } : { amount, err: 'Give at least one person a share' };
    }
    const sp = sel.map((i) => ({ member_id: i, share: String(f.exact[i] || '').trim() ? Balance.parseAmount(f.exact[i]) : 0 }));
    if (sp.some((s) => Number.isNaN(s.share))) return { amount, err: 'One of the amounts doesn\'t look right' };
    const sum = sp.reduce((a, s) => a + s.share, 0);
    if (sum !== amount) return { amount, splits: sp, sum, err: sum < amount ? `${inr(amount - sum)} still to assign` : `${inr(sum - amount)} too much` };
    if (!sp.some((s) => s.share > 0)) return { amount, err: 'Give at least one person an amount' };
    return { amount, splits: sp, sum };
  }

  function draw() {
    const isS = f.kind === 'settlement';
    const payerLbl = isS ? 'Who paid' : f.kind === 'refund' ? 'Who got the refund money' : 'Paid by';
    sheetEl.innerHTML = `<h3>${editing ? 'Edit' : 'Add'} ${KIND_LABEL[f.kind].toLowerCase()}</h3>
      ${editing ? '' : `<div class="qa"><label>✨ Quick add: type it like a message</label>
        <div class="row"><input id="f-qa" value="${esc(f.qa)}" autocomplete="off" placeholder="Satkar paid 1200 dinner for all" style="margin:0"><button class="s" id="f-qago">Fill</button></div><div id="f-doubt"></div>
        <div class="m" style="margin-top:6px">e.g. “Hamza paid 600 cab for me and Aditya”, “800 petrol by Pratyush except Hamza”, “Aditya gave Satkar 500 cash”. Hinglish works too: “Hamza ne 600 ka cab kiya, Aditya ko chhod ke”, “maine Satkar ko 500 diye”.</div></div>`}
      ${editing ? '' : '<button class="ghost" id="f-items" type="button" style="margin:0 0 10px">🧾 Split a bill by items (who ate what)</button>'}
      <div class="seg">${['expense', 'refund', 'settlement'].map((k) => `<button data-kind="${k}" class="${f.kind === k ? 'on' : ''}">${KIND_LABEL[k]}</button>`).join('')}</div>
      <p class="m" style="margin:-4px 0 10px">${f.kind === 'expense' ? 'Someone paid for something.'
        : f.kind === 'refund' ? 'Money came back (cancelled ticket, deposit returned). It lowers the cost for the people it belongs to.'
          : 'Someone paid back a friend (UPI or cash).'}</p>
      <label>Amount (₹)${isS ? '' : ' · you can type 450+120+80'}</label>
      <input id="f-amt" class="big" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(f.amt)}">
      <div class="hint" id="f-amt-hint"></div>
      <label>Description</label>
      <input id="f-title" maxlength="120" value="${esc(f.title)}" placeholder="${f.kind === 'refund' ? 'e.g. Train ticket cancelled' : isS ? 'Payment' : 'e.g. Dinner at Kaza, Cab to Manali'}">
      ${isS ? '' : `<div class="chips">${CATS.map(([k, em, l]) => `<button class="chip ${f.cat === k ? 'on' : ''}" data-cat="${k}">${em} ${l}</button>`).join('')}</div>`}
      <label>${payerLbl}</label>
      <select id="f-payer">${S.members.map((m) => `<option value="${m.id}" ${m.id === f.paid_by ? 'selected' : ''}>${esc(nm(m.id))}</option>`).join('')}</select>
      ${isS ? `<label>Paid to</label><select id="f-to">${S.members.filter((m) => m.id !== f.paid_by).map((m) => `<option value="${m.id}" ${m.id === f.to ? 'selected' : ''}>${esc(nm(m.id))}</option>`).join('')}</select>` : `
      <label>${f.kind === 'refund' ? 'Whose cost does it reduce?' : 'Split between'}</label>
      <div class="seg">${[['equal', 'Equally'], ['exact', 'Exact ₹'], ['shares', 'By shares']].map(([k, l]) => `<button data-mode="${k}" class="${f.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="row" style="margin:-4px 0 4px"><span class="m">${f.mode === 'shares' ? 'e.g. 2 for someone who had double' : f.mode === 'exact' ? 'Type each person\'s amount' : 'Untick people who were not part of it'}</span>
        <span><button class="link" id="f-all">All</button> · <button class="link" id="f-none">None</button></span></div>
      ${people().map((m) => `<label class="mrow"><input type="checkbox" data-sel="${m.id}" ${f.sel.has(m.id) ? 'checked' : ''}>
        <span class="nm ell">${esc(nm(m.id))}</span>
        ${f.sel.has(m.id) && f.mode === 'exact' ? `<input class="mini" inputmode="decimal" autocomplete="off" data-exact="${m.id}" value="${esc(f.exact[m.id] || '')}" placeholder="₹">` : ''}
        ${f.sel.has(m.id) && f.mode === 'shares' ? `<input class="mini sm" inputmode="decimal" autocomplete="off" data-wt="${m.id}" value="${esc(f.wts[m.id])}">` : ''}
        ${f.sel.has(m.id) && f.mode !== 'exact' ? `<span class="m" data-prev="${m.id}" style="min-width:70px;text-align:right"></span>` : ''}</label>`).join('')}
      <div class="sumline" id="f-sum"></div>
      ${f.mode === 'exact' ? '<button class="link" id="f-fill">Split what\'s left equally among empty boxes</button>' : ''}`}
      <label style="margin-top:8px">How was it paid?</label>
      <div class="seg">${METHODS.map(([k, l]) => `<button data-method="${k}" class="${f.method === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="row"><div class="grow"><label>Date</label><input id="f-date" type="date" value="${esc(f.date)}"></div></div>
      <label>Note (optional)</label><input id="f-note" maxlength="500" value="${esc(f.note)}">
      <div class="err" id="f-err"></div>
      <button class="p" id="f-save">${editing ? 'Save changes' : 'Save'}</button>
      ${editing ? '<button class="ghost" id="f-del" style="color:var(--red)">Delete</button>' : ''}
      <button class="ghost" id="f-cancel">Cancel</button>`;
    bind();
    update();
  }

  function grab() {
    f.amt = $('#f-amt', sh).value; f.title = $('#f-title', sh).value; f.paid_by = $('#f-payer', sh).value;
    f.date = $('#f-date', sh).value; f.note = $('#f-note', sh).value;
    if ($('#f-qa', sh)) f.qa = $('#f-qa', sh).value;
    if ($('#f-to', sh)) f.to = $('#f-to', sh).value;
    $$('[data-exact]', sh).forEach((i) => { f.exact[i.dataset.exact] = i.value; });
    $$('[data-wt]', sh).forEach((i) => { f.wts[i.dataset.wt] = i.value; });
  }

  function update() {
    grab();
    const r = compute();
    const hint = $('#f-amt-hint', sh);
    hint.textContent = /\+/.test(f.amt) && r.amount > 0 ? `= ${inr(r.amount)}` : '';
    const sum = $('#f-sum', sh);
    $$('[data-prev]', sh).forEach((el) => {
      const s = r.splits && r.splits.find((x) => x.member_id === el.dataset.prev);
      el.textContent = s ? inr(s.share) : '';
    });
    if (sum) {
      if (!(r.amount > 0)) { sum.textContent = ''; }
      else if (f.mode === 'exact') { sum.className = 'sumline ' + (r.err ? 'neg' : 'pos'); sum.textContent = r.err ? `Assigned ${inr(r.sum || 0)} of ${inr(r.amount)}: ${r.err}` : `✓ Adds up to ${inr(r.amount)}`; }
      else { sum.className = 'sumline ' + (r.err ? 'neg' : 'm'); const k = r.err ? 0 : r.splits.filter((s) => s.share > 0).length;
        sum.textContent = r.err || `${k} ${k === 1 ? 'person' : 'people'} · ${f.mode === 'equal' ? inr(r.splits[0].share) + (k === 1 ? '' : ' each') : 'by shares'}`; }
    }
    return r;
  }

  function quickFill() {
    grab();
    f.qa = $('#f-qa', sh).value;
    const q = Balance.parseQuick(f.qa, S.members.map((m) => ({ id: m.id, name: m.name, kitty: !!m.is_kitty, nicks: nicksOf(m) })), me);
    // Not sure who a typed name is? Ask, never guess.
    if (q.doubts && q.doubts.length) {
      const d = q.doubts[0];
      const box = $('#f-doubt', sh);
      if (box) {
        box.innerHTML = `<div class="banner" style="margin:6px 0">Who is “${esc(d.word)}”?</div><div class="chips" style="flex-wrap:wrap">${d.candidates.map((c) => `<button type="button" class="chip" data-who="${c.id}">${esc(c.name)}</button>`).join('')}<button type="button" class="chip" data-who="">Nobody, ignore it</button></div>`;
        $$('[data-who]', box).forEach((b) => {
          b.onclick = () => {
            const id = b.dataset.who, re = new RegExp('\\b' + d.word + '\\b', 'i');
            const m = id && S.members.find((x) => x.id === id);
            f.qa = f.qa.replace(re, m ? m.name : '');
            $('#f-qa', sh).value = f.qa; quickFill();
          };
        });
      }
      return;
    }
    const dbx = $('#f-doubt', sh); if (dbx) dbx.innerHTML = '';
    if (!(q.amount > 0)) { toast('Add an amount, e.g. "Satkar paid 1200 dinner"', true); return; }
    f.kind = q.kind; f.amt = String(q.amount / 100); f.paid_by = q.paid_by || me;
    if (q.title) f.title = q.title; else if (q.kind === 'settlement') f.title = 'Payment';
    f.cat = q.category; if (q.method) f.method = q.method;
    if (q.kind === 'settlement') f.to = q.to; else { f.sel = new Set(q.among); f.mode = 'equal'; if (q.exact) { f.mode = 'exact'; f.exact = Object.fromEntries(Object.entries(q.exact).map(([k, v]) => [k, String(v / 100)])); } }
    if (q.daysAgo) { const d = new Date(Date.now() - q.daysAgo * 864e5); f.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
    f.queue = [];
    if (q.parts && q.parts.length > 1) {
      const mk = (pt) => ({ kind: q.kind, title: f.title || (q.kind === 'settlement' ? 'Payment' : ''), category: f.cat, amount: pt.amount, paid_by: pt.paid_by, method: f.method, entry_date: f.date,
        splits: q.kind === 'settlement' ? [{ member_id: pt.to, share: pt.amount }] : Balance.splitEqual(pt.amount, q.among) });
      const first = q.parts[0]; f.amt = String(first.amount / 100); f.paid_by = first.paid_by; if (q.kind === 'settlement') f.to = first.to;
      const rest = q.parts.slice(1).map(mk); rest.forEach((x, i) => { x._queue = rest.slice(i + 1); }); f.queue = rest;
    }
    draw();
    toast(f.queue.length ? `${f.queue.length + 1} entries. Save this one, the next opens by itself` : q.notes.find((n) => /^(Unequal|"each")/.test(n)) || 'Filled in. Check it, then tap Save');
  }

  function bind() {
    if ($('#f-items', sh)) $('#f-items', sh).onclick = async () => { await closeSheet(); itemsSheet(); };
    if ($('#f-qago', sh)) { $('#f-qago', sh).onclick = quickFill; $('#f-qa', sh).onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); quickFill(); } }; }
    $$('[data-kind]', sh).forEach((b) => { b.onclick = () => { grab(); f.kind = b.dataset.kind; if (f.kind === 'settlement' && (!f.to || f.to === f.paid_by)) f.to = ids.find((i) => i !== f.paid_by); draw(); }; });
    $$('[data-mode]', sh).forEach((b) => { b.onclick = () => { grab(); f.mode = b.dataset.mode; draw(); }; });
    $$('[data-cat]', sh).forEach((b) => { b.onclick = () => { f.cat = b.dataset.cat; $$('[data-cat]', sh).forEach((x) => x.classList.toggle('on', x === b)); }; });
    $$('[data-method]', sh).forEach((b) => { b.onclick = () => { f.method = b.dataset.method; $$('[data-method]', sh).forEach((x) => x.classList.toggle('on', x === b)); }; });
    $$('[data-sel]', sh).forEach((c) => { c.onchange = () => { grab(); if (c.checked) f.sel.add(c.dataset.sel); else f.sel.delete(c.dataset.sel); draw(); }; });
    if ($('#f-all', sh)) $('#f-all', sh).onclick = (ev) => { ev.preventDefault(); grab(); ids.forEach((i) => f.sel.add(i)); draw(); };
    if ($('#f-none', sh)) $('#f-none', sh).onclick = (ev) => { ev.preventDefault(); grab(); f.sel.clear(); draw(); };
    if ($('#f-fill', sh)) $('#f-fill', sh).onclick = () => {
      grab();
      const amount = Balance.parseAmount(f.amt);
      if (!(amount > 0)) return update();
      const sel = ids.filter((i) => f.sel.has(i));
      const empty = sel.filter((i) => !String(f.exact[i] || '').trim());
      const used = sel.filter((i) => !empty.includes(i)).reduce((a, i) => a + (Balance.parseAmount(f.exact[i]) || 0), 0);
      if (!empty.length || amount - used <= 0) return toast('Nothing left to fill', true);
      Balance.splitEqual(amount - used, empty).forEach((s) => { f.exact[s.member_id] = String(s.share / 100); });
      draw();
    };
    $('#f-payer', sh).onchange = () => { grab(); if (f.kind === 'settlement') { if (f.to === f.paid_by) f.to = ids.find((i) => i !== f.paid_by); draw(); } };
    $$('#f-amt, [data-exact], [data-wt]', sh).forEach((i) => { i.oninput = update; });
    $('#f-cancel', sh).onclick = () => closeSheet();
    if ($('#f-del', sh)) $('#f-del', sh).onclick = () => deleteEntry(e);
    $('#f-save', sh).onclick = save;
  }

  async function save() {
    const r = update();
    const er = $('#f-err', sh);
    if (r.err) { er.textContent = r.err; return; }
    if (!f.title.trim()) {
      if (f.kind === 'settlement') f.title = 'Payment';
      else { er.textContent = 'Add a description'; $('#f-title', sh).focus(); return; }
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) f.date = today();
    $('#f-save', sh).disabled = true;
    const args = {
      p_trip: S.trip.id, p_kind: f.kind, p_title: f.title.trim(), p_category: f.kind === 'settlement' ? 'other' : f.cat,
      p_amount: r.amount, p_paid_by: f.paid_by, p_method: f.method, p_note: f.note.trim() || null, p_date: f.date,
      p_splits: r.splits.filter((s) => s.share > 0), p_id: editing ? e.id : null, p_new_id: editing ? null : uuid(),
    };
    enqueue({ op: 'save', trip: S.trip.id, title: args.p_title, args });
    await closeSheet();
    if (S.tab === 'ppl') S.tab = 'exp';
    renderTrip(true);
    toast(navigator.onLine ? 'Saved' : 'Saved on this phone. Will sync when you have signal.');
    flush();
    if (f.queue.length) { const nx = f.queue[0]; setTimeout(() => entryForm(nx, { prefill: true }), 350); }
  }

  draw();
  if (opts.qa) { f.qa = opts.qa; quickFill(); }
  if (!editing && !opts.prefill) setTimeout(() => { const a = $('#f-amt', sh); if (a) a.focus(); }, 250);
}

// ---------- split a bill by items: everyone taps what they ate ----------
function itemsSheet() {
  const ppl = people(), ids = ppl.map((m) => m.id), me = meId() || ids[0];
  const st = { title: '', paid_by: me, extra: '', method: 'upi', date: today(), paste: '', rows: [{ n: '', a: '', c: new Set() }, { n: '', a: '', c: new Set() }, { n: '', a: '', c: new Set() }] };
  const sh = openSheet(''), el = $('.sheet', sh);
  const amt = (x) => { const v = Balance.parseAmount(x); return v > 0 ? v : 0; };
  function calc() {
    const base = Object.fromEntries(ids.map((i) => [i, 0])); let sum = 0;
    st.rows.forEach((r) => {
      const a = amt(r.a); if (!a) return; sum += a;
      const who = r.c.size ? ids.filter((i) => r.c.has(i)) : ids;
      Balance.splitEqual(a, who).forEach((x) => { base[x.member_id] += x.share; });
    });
    const extra = amt(st.extra), shares = { ...base }, act = ids.filter((i) => base[i] > 0);
    if (extra && act.length) { const w = Balance.splitWeighted(extra, act, base); if (w) w.forEach((x) => { shares[x.member_id] += x.share; }); }
    return { sum, extra, total: sum + extra, shares };
  }
  function grab() {
    st.title = $('#i-title', el).value; st.paid_by = $('#i-payer', el).value; st.extra = $('#i-extra', el).value; st.paste = $('#i-paste', el).value;
    $$('[data-in]', el).forEach((i) => { const [k, f] = i.dataset.in.split(':'); st.rows[+k][f] = i.value; });
  }
  function refresh() {
    grab();
    const r = calc(), box = $('#i-sum', el);
    if (!(r.total > 0)) { box.innerHTML = '<span class="m">Add items and prices. Tap names under each item for who had it. Nobody tapped = shared by everyone.</span>'; return r; }
    box.innerHTML = `<div class="m" style="margin-bottom:4px">Items ${inr(r.sum)}${r.extra ? ` + tax/tip ${inr(r.extra)} (shared in proportion)` : ''} = <b>${inr(r.total)}</b></div>`
      + ppl.filter((m) => r.shares[m.id] > 0).map((m) => `<div class="row" style="justify-content:space-between"><span>${esc(m.name)}</span><b>${inr(r.shares[m.id])}</b></div>`).join('');
    return r;
  }
  function fromText(t) {
    const rows = []; let extra = 0, total = 0;
    String(t || '').replace(/₹/g, ' ').replace(/\b(rs|rupees|inr)\b\.?/gi, ' ').split(/[,;\n]+/).forEach((part) => {
      const m = /^\s*(.*?)[\s:=\-]*(\d+(?:\.\d+)?)\s*$/.exec(part); if (!m) return;
      const name = m[1].trim().replace(/\s+/g, ' ');
      if (/^(tax|taxes|gst|tip|service|service charge|sc|cess|vat|packing|delivery|round ?off)$/i.test(name)) extra += parseFloat(m[2]);
      else if (/^(total|bill|grand total)$/i.test(name)) total = parseFloat(m[2]);
      else if (name) rows.push({ n: name.charAt(0).toUpperCase() + name.slice(1), a: m[2], c: new Set() });
    });
    const sum = rows.reduce((a, r) => a + parseFloat(r.a), 0);
    if (total && total > sum + extra) extra = total - sum;
    return { rows, extra };
  }
  function draw() {
    el.innerHTML = `<h3>🧾 Split a bill by items</h3>
      <p class="m" style="margin-top:-6px">For a dinner where everyone ate different things. Enter each item, tap who had it. Tax and tip are shared in proportion.</p>
      <label>What is it</label><input id="i-title" value="${esc(st.title)}" placeholder="Dinner at the dhaba" autocomplete="off">
      <label>Paid by</label><select id="i-payer">${ppl.map((m) => `<option value="${m.id}" ${m.id === st.paid_by ? 'selected' : ''}>${esc(m.name)}${m.id === me ? ' (you)' : ''}</option>`).join('')}</select>
      <div class="qa"><label>✨ Paste the bill</label><div class="row"><input id="i-paste" value="${esc(st.paste)}" placeholder="paneer 320, momos 180, 4 chai 120, tax 50" autocomplete="off" style="margin:0"><button class="s" id="i-pgo">Fill</button></div></div>
      ${st.rows.map((r, i) => `<div class="card" style="padding:10px;margin:0 0 8px">
        <div class="row" style="gap:8px"><input data-in="${i}:n" value="${esc(r.n)}" placeholder="Item" style="margin:0;flex:2" autocomplete="off"><input data-in="${i}:a" value="${esc(r.a)}" inputmode="decimal" placeholder="₹" style="margin:0;flex:1" autocomplete="off"><button class="ghost" data-rm="${i}" style="width:auto;padding:0 12px;margin:0" aria-label="Remove item">✕</button></div>
        <div class="chips" style="flex-wrap:wrap;margin:8px 0 0">${ppl.map((m) => `<button type="button" class="chip ${r.c.has(m.id) ? 'on' : ''}" data-cl="${i}:${m.id}">${esc(m.name.split(' ')[0])}</button>`).join('')}</div>
        ${r.c.size ? '' : '<div class="m" style="margin-top:4px">Nobody tapped: shared by everyone</div>'}</div>`).join('')}
      <button class="ghost" id="i-add" type="button">+ Add item</button>
      <label>Tax / tip / service charge (total ₹, optional)</label><input id="i-extra" value="${esc(st.extra)}" inputmode="decimal" placeholder="0" autocomplete="off">
      <div class="card" id="i-sum" style="margin-top:10px"></div>
      <div class="err" id="i-err"></div>
      <button class="p" id="i-save">Save</button><button class="ghost" id="i-cancel">Cancel</button>`;
    $$('[data-in], #i-extra', el).forEach((i) => { i.oninput = refresh; });
    $$('[data-cl]', el).forEach((b) => { b.onclick = () => { grab(); const [k, id] = b.dataset.cl.split(':'), c = st.rows[+k].c; if (c.has(id)) c.delete(id); else c.add(id); draw(); }; });
    $$('[data-rm]', el).forEach((b) => { b.onclick = () => { grab(); st.rows.splice(+b.dataset.rm, 1); if (!st.rows.length) st.rows.push({ n: '', a: '', c: new Set() }); draw(); }; });
    $('#i-add', el).onclick = () => { grab(); st.rows.push({ n: '', a: '', c: new Set() }); draw(); const l = $$('[data-in$=":n"]', el).pop(); if (l) l.focus(); };
    $('#i-pgo', el).onclick = () => { grab(); const f = fromText(st.paste); if (!f.rows.length) return toast('Try: paneer 320, momos 180, tax 50', true); st.rows = f.rows; if (f.extra) st.extra = String(Math.round(f.extra * 100) / 100); st.paste = ''; draw(); };
    $('#i-cancel', el).onclick = () => closeSheet();
    $('#i-save', el).onclick = save;
    refresh();
  }
  async function save() {
    const r = refresh(), er = $('#i-err', el);
    if (!(r.total > 0)) { er.textContent = 'Add at least one item with a price'; return; }
    if (!st.title.trim()) { er.textContent = 'Add a description'; $('#i-title', el).focus(); return; }
    const splits = ids.filter((i) => r.shares[i] > 0).map((i) => ({ member_id: i, share: r.shares[i] }));
    const tot = splits.reduce((a, x) => a + x.share, 0);
    if (tot !== r.total) { er.textContent = 'Shares do not add up, check the prices'; return; }
    $('#i-save', el).disabled = true;
    const note = 'Split by items: ' + st.rows.filter((x) => amt(x.a)).map((x) => `${x.n || 'item'} ${x.a}`).join(', ') + (r.extra ? `, tax/tip ${st.extra}` : '');
    const args = { p_trip: S.trip.id, p_kind: 'expense', p_title: st.title.trim(), p_category: 'food', p_amount: r.total, p_paid_by: st.paid_by, p_method: st.method, p_note: note.slice(0, 500), p_date: st.date, p_splits: splits, p_id: null, p_new_id: uuid() };
    enqueue({ op: 'save', trip: S.trip.id, title: args.p_title, args });
    await closeSheet();
    renderTrip(true);
    toast(navigator.onLine ? 'Saved' : 'Saved on this phone. Will sync when you have signal.');
    flush();
  }
  draw();
}

// ---------- keep in sync ----------
window.addEventListener('online', () => { S.offline = false; flush(); if (S.view === 'trip') refreshTrip(); });
window.addEventListener('offline', () => { S.offline = true; updateSyncUI(); });
document.addEventListener('click', (ev) => {
  const a = ev.target.closest && ev.target.closest('[data-upipay]');
  if (!a) return;
  const t = Balance.simplify(Balance.computeNet(viewEntries()))[+a.dataset.upipay];
  if (t) S.upiPending = { from: t.from, to: t.to, amount: t.amount, at: Date.now() };
});
document.addEventListener('visibilitychange', () => {
  // Came back from the UPI app: offer to record the payment so balances update.
  const up = S.upiPending;
  if (document.visibilityState === 'visible' && up && Date.now() - up.at < 30 * 60e3 && S.view === 'trip') {
    S.upiPending = null;
    toast(`Paid ${inr(up.amount)} to ${nm(up.to)}? Tap here to record it`, false, () => entryForm({ kind: 'settlement', title: 'Payment', amount: up.amount, paid_by: up.from, method: 'upi', splits: [{ member_id: up.to, share: up.amount }] }, { prefill: true }));
  }
  if (document.visibilityState === 'visible' && S.user) { flush(); if (S.view === 'trip') refreshTrip(); }
});
setInterval(() => {
  if (document.visibilityState === 'visible' && S.user && navigator.onLine) { flush(); if (S.view === 'trip') refreshTrip(true); }
}, 30000);

// The Add button shrinks to a round "+" while you scroll down, and grows back when you scroll up.
let lastY = 0;
window.addEventListener('scroll', () => {
  const y = window.scrollY, b = document.getElementById('add');
  if (Math.abs(y - lastY) < 6) return;
  S.fabMini = y > lastY && y > 60; lastY = y;
  if (b) b.classList.toggle('mini', S.fabMini);
}, { passive: true });

boot();
