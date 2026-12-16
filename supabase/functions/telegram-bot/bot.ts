// Split Jugaad Telegram bot (Supabase Edge Function, Deno). Single file after tools/build-bot.js bundles balance.js.
// Secrets needed: TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET. SUPABASE_URL and the service key are provided by Supabase.
// deno-lint-ignore-file no-explicit-any
const TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') || '';
const WSECRET = Deno.env.get('TELEGRAM_WEBHOOK_SECRET') || '';
const SB = Deno.env.get('SUPABASE_URL') || '';
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

async function db(path: string, init: any = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const txt = await r.text();
  if (!r.ok) throw new Error(txt || r.statusText);
  return txt ? JSON.parse(txt) : null;
}
const rpc = (fn: string, args: any) => db(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
async function tg(method: string, body: any) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json(); if (!j.ok) console.error('telegram error', method, JSON.stringify(j).slice(0, 300)); return j;
}
const say = (chat: number, text: string, extra: any = {}) => tg('sendMessage', { chat_id: chat, text, ...extra });
const inr = (p: number) => (p < 0 ? '-' : '') + '₹' + (Math.abs(p) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const CAT_EMOJI: any = { food: '🍜', travel: '🚕', stay: '🏨', fuel: '⛽', activity: '🏔️', drinks: '🍺', shopping: '🛍️', other: '🧾' };

const HELP = `Split Jugaad bot 🏔️
Type an expense like a message (English or Hinglish):
• Satkar paid 1200 dinner
• Hamza ne 600 ka cab kiya, Aditya ko chhod ke
• maine Satkar ko 500 diye
• dedh hazaar hotel Pratyush ne diye

I show what I understood, you tap Save. In a group chat, start with /add.
/balance  who owes whom
/list     last 5 entries
/undo     delete the last entry you added
/kitty    shared cash pool balance
/backup   send me a CSV of the whole trip now
/notify on|off   pings when an entry involves you (default on)
/daily on|off    a short summary every night at 9 pm (default off)
/help     this message`;

async function ctxFor(tgUser: number) {
  const links = await db(`telegram_links?tg_user=eq.${tgUser}&select=user_id`);
  if (!links.length) return null;
  const user = links[0].user_id;
  const mine = await db(`members?user_id=eq.${user}&select=id,name,trip_id,trips(name)&order=created_at.desc&limit=1`);
  if (!mine.length) return { user, me: null, trip: null, members: [] as any[] };
  const trip = mine[0].trip_id;
  const members = (await db(`members?trip_id=eq.${trip}&select=id,name,is_kitty,user_id&order=created_at`)).map((m: any) => ({ ...m, kitty: !!m.is_kitty }));
  return { user, me: mine[0], trip, tripName: mine[0].trips?.name, members };
}
const entriesOf = (trip: string) => db(`entries?trip_id=eq.${trip}&deleted_at=is.null&select=id,kind,title,category,amount,paid_by,method,entry_date,created_by,created_at,splits(member_id,share)&order=created_at.desc`);

async function handle(upd: any) {
  if (upd.callback_query) return onButton(upd.callback_query);
  const msg = upd.message;
  if (!msg || !msg.text || !msg.from || msg.from.is_bot) return;
  const chat = msg.chat.id, from = msg.from.id, group = msg.chat.type !== 'private';
  let text: string = msg.text.trim().replace(/^(\/\w+)@\w+/, '$1');
  const mentioned = /@split_jugaad_bot/i.test(text) || msg.reply_to_message?.from?.is_bot === true;
  text = text.replace(/@split_jugaad_bot/ig, ' ').replace(/\s+/g, ' ').trim();

  const m = /^\/(?:start|link)(?:\s+(\d{6}))?\s*$/i.exec(text) || (/^\d{6}$/.test(text) ? [text, text] : null);
  if (m) {
    if (!m[1]) return say(chat, 'Open Split Jugaad → People → Connect Telegram. It shows a 6-digit code. Send it here.');
    const u = await rpc('bot_link', { p_code: m[1], p_tg: from });
    if (!u) return say(chat, 'That code is wrong or expired. Make a new one in the app.');
    const c = await ctxFor(from);
    return say(chat, `Connected ✅ You are in "${c?.tripName || 'no trip yet'}".\nI will message you when an entry involves you (/notify off to stop). Want a short summary every night? Send /daily on.\n\n${HELP}`);
  }
  const c = await ctxFor(from);
  if (!c) return say(chat, 'I do not know you yet. In the app go to People → Connect Telegram, then send me the 6-digit code.');
  if (!c.trip || !c.me) return say(chat, 'Join a trip in the app first.');
  const lower = text.toLowerCase();

  if (/^\/help\b/.test(lower)) return say(chat, HELP);
  const pref = /^\/(notify|daily)(?:\s+(on|off))?\s*$/.exec(lower);
  if (pref) {
    if (!pref[2]) return say(chat, `Send /${pref[1]} on or /${pref[1]} off`);
    await db(`telegram_links?tg_user=eq.${from}`, { method: 'PATCH', body: JSON.stringify({ [pref[1]]: pref[2] === 'on' }) });
    return say(chat, pref[1] === 'notify' ? (pref[2] === 'on' ? 'I will message you when an entry involves you.' : 'Entry pings are off.') : (pref[2] === 'on' ? 'Nightly summary is on (9 pm).' : 'Nightly summary is off.'));
  }
  if (/^\/kitty\b|^kitty$/.test(lower)) {
    const k = c.members.find((m: any) => m.kitty);
    if (!k) return say(chat, 'No kitty yet. Start one in the app (Balances tab).');
    const net = (globalThis as any).Balance.computeNet(await entriesOf(c.trip));
    const held = -(net[k.id] || 0);
    return say(chat, held >= 0 ? `💰 Kitty holds ${inr(held)}` : `💰 Kitty is short by ${inr(-held)}. Add money: "I put 2000 in kitty"`);
  }
  if (/^\/backup\b/.test(lower)) { await sendBackup(c.trip, chat); return; }
  if (/^(undo|delete last|remove last|last (entry |wala )?(delete|hata\w*|undo)|undo karo|hatao)$/.test(lower)) text = '/undo';
  if (/^\/undo\b/.test(text)) { /* handled below */ }
  if (/^\/(balance|bal|hisab)\b|^(balance|hisab|hisaab|hisaab batao|kitna.*|mera hisab|my balance|who owes.*)$/.test(lower)) return showBalance(chat, c);
  if (/^\/list\b/.test(lower)) {
    const es = (await entriesOf(c.trip)).slice(0, 5), nm = (id: string) => c.members.find((x: any) => x.id === id)?.name || '?';
    return say(chat, es.length ? es.map((e: any) => `${CAT_EMOJI[e.category] || '🧾'} ${e.title} ${inr(e.amount)} · ${nm(e.paid_by)}${e.kind === 'refund' ? ' (refund)' : e.kind === 'settlement' ? ' (payment)' : ''}`).join('\n') : 'No entries yet.');
  }
  if (/^\/undo\b/.test(text.toLowerCase())) {
    const es = (await entriesOf(c.trip)).filter((e: any) => e.created_by === c.user);
    if (!es.length) return say(chat, 'Nothing of yours to undo.');
    await rpc('bot_delete_entry', { p_user: c.user, p_id: es[0].id });
    return say(chat, `Deleted: ${es[0].title} ${inr(es[0].amount)}. You can restore it from the app (Deleted).`);
  }
  if (group) { if (!mentioned && !/^\/add\b/i.test(text)) return; text = text.replace(/^\/add\b\s*/i, ''); }
  else text = text.replace(/^\/add\b\s*/i, '');
  if (!text) return say(chat, 'Write the expense after /add, e.g. /add Satkar paid 1200 dinner');
  if (text.startsWith('/')) return say(chat, HELP);

  const B = (globalThis as any).Balance;
  const p = B.parseQuick(text, c.members, c.me.id);
  if (!(p.amount > 0)) return say(chat, 'I could not find an amount 🤔\nTry: Satkar paid 1200 dinner  /  Hamza ne 600 ka cab kiya');
  const nm = (id: string) => (id === c.me.id ? 'You' : c.members.find((x: any) => x.id === id)?.name || '?');
  let title = p.title, splits: any[] = [], line: string, pts: any[] = p.parts || [{ paid_by: p.paid_by, amount: p.amount }];
  if (p.kind === 'settlement') {
    if (!p.to) return say(chat, 'Who got the money? Try: maine Satkar ko 500 diye');
    splits = [{ member_id: p.to, share: p.amount }];
    title = 'Payment';
    pts = p.parts || [{ paid_by: p.paid_by, to: p.to, amount: p.amount }];
    pts.forEach((x: any) => { x.splits = [{ member_id: x.to, share: x.amount }]; });
    line = pts.map((x: any) => `💸 ${nm(x.paid_by)} paid ${nm(x.to)} ${inr(x.amount)}${p.method ? ' (' + p.method + ')' : ''}`).join('\n');
  } else {
    pts.forEach((x: any) => { x.splits = B.splitEqual(x.amount, p.among); });
    title = title || (p.category !== 'other' ? p.category[0].toUpperCase() + p.category.slice(1) : p.kind === 'refund' ? 'Refund' : 'Expense');
    const names = p.among.length === c.members.length ? 'everyone' : p.among.map(nm).join(', ');
    const tot = pts.reduce((a: number, x: any) => a + x.amount, 0);
    line = `${CAT_EMOJI[p.category] || '🧾'} ${title}\n${pts.map((x: any) => `${p.kind === 'refund' ? '↩️ Refund ' : ''}${inr(x.amount)} ${p.kind === 'refund' ? 'received by' : 'paid by'} ${nm(x.paid_by)}`).join('\n')}${p.method ? ' (' + p.method + ')' : ''}\nSplit equally: ${names} (${inr(Math.floor(tot / p.among.length))} each)${p.daysAgo ? '\nDate: ' + p.daysAgo + ' day(s) ago' : ''}`;
  }
  const dt = p.daysAgo ? new Date(Date.now() - p.daysAgo * 864e5 + 19800000).toISOString().slice(0, 10) : null;
  const items = pts.map((x: any) => ({ kind: p.kind, title, category: p.category, amount: x.amount, paid_by: x.paid_by, method: p.method || 'upi', splits: x.splits, date: dt, new_id: crypto.randomUUID() }));
  const payload = { trip: c.trip, items, chat };
  const [row] = await db('telegram_pending', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ tg_user: from, payload }) });
  return say(chat, `${line}\n\nSave this?`, { reply_markup: { inline_keyboard: [[{ text: '✅ Save', callback_data: 'ok:' + row.id }, { text: '❌ Cancel', callback_data: 'no:' + row.id }]] } });
}

async function showBalance(chat: number, c: any) {
  const es = await entriesOf(c.trip), B = (globalThis as any).Balance;
  const net = B.computeNet(es), nm = (id: string) => c.members.find((x: any) => x.id === id)?.name || '?';
  const lines = c.members.map((m: any) => { const v = net[m.id] || 0; if (m.kitty) return `💰 Kitty: ${v <= 0 ? 'holds ' + inr(-v) : 'short by ' + inr(v)}`; return `${v > 0 ? '🟢' : v < 0 ? '🔴' : '⚪'} ${m.name}: ${v > 0 ? 'gets ' + inr(v) : v < 0 ? 'owes ' + inr(-v) : 'settled'}`; });
  const plan = B.simplify(net).map((s: any) => `${nm(s.from)} → ${nm(s.to)}  ${inr(s.amount)}`);
  return say(chat, `${c.tripName}\n\n${lines.join('\n')}${plan.length ? '\n\nTo settle up:\n' + plan.join('\n') : '\n\nAll settled 🎉'}`);
}

async function onButton(q: any) {
  const [act, id] = String(q.data || '').split(':'), from = q.from.id, chat = q.message?.chat?.id;
  await tg('answerCallbackQuery', { callback_query_id: q.id });
  const edit = (text: string, extra: any = {}) => tg('editMessageText', { chat_id: chat, message_id: q.message.message_id, text, ...extra });
  const c = await ctxFor(from);
  if (!c) return;
  if (act === 'undo') {
    await rpc('bot_delete_entry', { p_user: c.user, p_id: id });
    return edit('↩️ Deleted. You can restore it from the app (Deleted).');
  }
  const rows = await db(`telegram_pending?id=eq.${id}&tg_user=eq.${from}&select=payload`);
  if (!rows.length) return edit('This one was already handled.');
  await db(`telegram_pending?id=eq.${id}`, { method: 'DELETE' });
  if (act === 'no') return edit('Cancelled.');
  const p = rows[0].payload;
  try {
    let eid = '';
    for (const it of p.items) eid = await rpc('bot_save_entry', { p_user: c.user, p_trip: p.trip, p_kind: it.kind, p_title: it.title, p_category: it.category, p_amount: it.amount, p_paid_by: it.paid_by, p_method: it.method, p_note: 'via Telegram', p_date: it.date || null, p_splits: it.splits, p_new_id: it.new_id });
    const es = await entriesOf(c.trip), v = (((globalThis as any).Balance.computeNet(es))[c.me.id]) || 0;
    const one = p.items.length === 1;
    return edit(`Saved ✅  ${one ? p.items[0].title + ' ' + inr(p.items[0].amount) : p.items.length + ' payments'}\nYour balance: ${v > 0 ? 'you get ' + inr(v) : v < 0 ? 'you owe ' + inr(-v) : 'settled'}${one ? '' : '\n(/undo removes the last one)'}`, one ? { reply_markup: { inline_keyboard: [[{ text: '↩️ Undo', callback_data: 'undo:' + eid }]] } } : {});
  } catch (e) { return edit('Could not save: ' + String((e as Error).message).slice(0, 200)); }
}

// ---------- scheduled / pushed jobs (called by pg_cron and the database, signed with the same secret) ----------
const todayIST = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
const csvCell = (v: any) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };

async function sendBackup(tripId: string, chat: number) {
  const [trip] = await db(`trips?id=eq.${tripId}&select=name,code`);
  const members = await db(`members?trip_id=eq.${tripId}&select=id,name,upi,is_kitty&order=created_at`);
  const es = await db(`entries?trip_id=eq.${tripId}&select=id,kind,title,category,amount,paid_by,method,note,entry_date,created_at,deleted_at,splits(member_id,share)&order=entry_date.asc,created_at.asc`);
  const nmOf = (id: string) => members.find((m: any) => m.id === id)?.name || '?';
  const head = ['Date', 'Type', 'Description', 'Category', 'Amount (Rs)', 'Paid/received by', 'Method', 'Note', 'Deleted', 'Saved at', ...members.map((m: any) => m.name + ' share (Rs)')];
  const rows = es.map((e: any) => [e.entry_date, e.kind, e.title, e.category, (e.amount / 100).toFixed(2), nmOf(e.paid_by), e.method, e.note || '', e.deleted_at ? 'yes' : '', e.created_at,
    ...members.map((m: any) => { const sp = e.splits.find((x: any) => x.member_id === m.id); return sp ? (sp.share / 100).toFixed(2) : ''; })]);
  const csv = '﻿' + [head, ...rows].map((r: any[]) => r.map(csvCell).join(',')).join('\n');
  const fd = new FormData();
  fd.append('chat_id', String(chat));
  fd.append('caption', `Backup: ${trip.name} (${es.length} entries, ${todayIST()})`);
  fd.append('document', new Blob([csv], { type: 'text/csv' }), `split-jugaad-${trip.code}-${todayIST()}.csv`);
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendDocument`, { method: 'POST', body: fd });
  const j = await r.json(); if (!j.ok) console.error('backup send failed', JSON.stringify(j).slice(0, 200));
}

async function runJob(b: any) {
  const B = (globalThis as any).Balance;
  if (b.job === 'backup') {
    const trips = await db('trips?select=id,created_by');
    for (const t of trips) {
      const l = await db(`telegram_links?user_id=eq.${t.created_by}&select=tg_user`);
      if (l.length) await sendBackup(t.id, l[0].tg_user);
    }
    return;
  }
  if (b.job === 'daily') {
    const links = await db('telegram_links?daily=eq.true&select=tg_user');
    const since = new Date(Date.now() + 19800000 - 3 * 864e5).toISOString().slice(0, 10);
    for (const l of links) {
      const c: any = await ctxFor(l.tg_user);
      if (!c || !c.trip) continue;
      const es = await entriesOf(c.trip), today = todayIST();
      const day = es.filter((e: any) => e.entry_date === today && e.kind !== 'settlement');
      if (!day.length && !es.some((e: any) => e.entry_date >= since)) continue;
      const net = B.computeNet(es), v = net[c.me.id] || 0, nm = (id: string) => (id === c.me.id ? 'You' : c.members.find((x: any) => x.id === id)?.name || '?');
      const total = day.reduce((a: number, e: any) => a + (e.kind === 'refund' ? -e.amount : e.amount), 0);
      const mine = B.simplify(net).filter((x: any) => x.from === c.me.id || x.to === c.me.id).map((x: any) => `${nm(x.from)} → ${nm(x.to)}  ${inr(x.amount)}`);
      await say(l.tg_user, `🌙 ${c.tripName}: today\n${day.length ? `${day.length} entries, ${inr(total)}` : 'No entries today'}\nYour balance: ${v > 0 ? 'you get ' + inr(v) : v < 0 ? 'you owe ' + inr(-v) : 'settled'}${mine.length ? '\n\nTo settle:\n' + mine.join('\n') : ''}\n\n(/daily off to stop)`);
    }
    return;
  }
  if (b.job === 'notify') {
    const [e] = await db(`entries?id=eq.${b.entry}&select=id,trip_id,kind,title,amount,paid_by,created_by,splits(member_id,share)`);
    if (!e) return;
    const members = await db(`members?trip_id=eq.${e.trip_id}&select=id,name,user_id,is_kitty`);
    const nameOf = (id: string) => members.find((m: any) => m.id === id)?.name || '?';
    const actor = members.find((m: any) => m.user_id === b.actor);
    const involved = new Set<string>([e.paid_by, ...e.splits.map((s: any) => s.member_id)]);
    for (const m of members) {
      if (!involved.has(m.id) || !m.user_id || m.user_id === b.actor) continue;
      const l = await db(`telegram_links?user_id=eq.${m.user_id}&notify=eq.true&select=tg_user`);
      if (!l.length) continue;
      const share = e.splits.find((s: any) => s.member_id === m.id)?.share || 0, who = actor?.name || 'Someone', verb = b.is_new ? 'added' : 'edited';
      let text: string;
      if (e.kind === 'settlement') text = e.paid_by === m.id ? `💸 ${who} recorded: you paid ${nameOf(e.splits[0].member_id)} ${inr(e.amount)}` : `💸 ${nameOf(e.paid_by)} paid you ${inr(e.amount)} (${who} ${verb} it)`;
      else if (e.kind === 'refund') text = `↩️ ${who} ${verb} a refund: ${e.title} ${inr(e.amount)}${share ? '\nIt lowers your cost by ' + inr(share) : ''}`;
      else text = `🧾 ${who} ${verb}: ${e.title} ${inr(e.amount)} (paid by ${e.paid_by === m.id ? 'you' : nameOf(e.paid_by)})${share ? '\nYour share: ' + inr(share) : ''}`;
      await say(l[0].tg_user, text);
    }
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Split Jugaad bot is running');
  if (!WSECRET || req.headers.get('x-telegram-bot-api-secret-token') !== WSECRET) return new Response('forbidden', { status: 403 });
  try { const body = await req.json(); if (body && body.job) await runJob(body); else await handle(body); } catch (e) { console.error('bot error', String((e as Error).message || e).slice(0, 400)); }
  return new Response('ok');
});
