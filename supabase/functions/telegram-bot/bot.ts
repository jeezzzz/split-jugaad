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
  return r.json();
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
/help     this message`;

async function ctxFor(tgUser: number) {
  const links = await db(`telegram_links?tg_user=eq.${tgUser}&select=user_id`);
  if (!links.length) return null;
  const user = links[0].user_id;
  const mine = await db(`members?user_id=eq.${user}&select=id,name,trip_id,trips(name)&order=created_at.desc&limit=1`);
  if (!mine.length) return { user, me: null, trip: null, members: [] as any[] };
  const trip = mine[0].trip_id;
  const members = await db(`members?trip_id=eq.${trip}&select=id,name&order=created_at`);
  return { user, me: mine[0], trip, tripName: mine[0].trips?.name, members };
}
const entriesOf = (trip: string) => db(`entries?trip_id=eq.${trip}&deleted_at=is.null&select=id,kind,title,category,amount,paid_by,method,entry_date,created_by,created_at,splits(member_id,share)&order=created_at.desc`);

async function handle(upd: any) {
  if (upd.callback_query) return onButton(upd.callback_query);
  const msg = upd.message;
  if (!msg || !msg.text || !msg.from || msg.from.is_bot) return;
  const chat = msg.chat.id, from = msg.from.id, group = msg.chat.type !== 'private';
  let text: string = msg.text.trim().replace(/^(\/\w+)@\w+/, '$1');

  const m = /^\/(?:start|link)(?:\s+(\d{6}))?\s*$/i.exec(text) || (/^\d{6}$/.test(text) ? [text, text] : null);
  if (m) {
    if (!m[1]) return say(chat, 'Open Split Jugaad → People → Connect Telegram. It shows a 6-digit code. Send it here.');
    const u = await rpc('bot_link', { p_code: m[1], p_tg: from });
    if (!u) return say(chat, 'That code is wrong or expired. Make a new one in the app.');
    const c = await ctxFor(from);
    return say(chat, `Connected ✅ You are in "${c?.tripName || 'no trip yet'}".\n\n${HELP}`);
  }
  const c = await ctxFor(from);
  if (!c) return say(chat, 'I do not know you yet. In the app go to People → Connect Telegram, then send me the 6-digit code.');
  if (!c.trip || !c.me) return say(chat, 'Join a trip in the app first.');
  const lower = text.toLowerCase();

  if (/^\/help\b/.test(lower)) return say(chat, HELP);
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
  if (group) { if (!/^\/add\b/i.test(text)) return; text = text.replace(/^\/add\b\s*/i, ''); }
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
  const lines = c.members.map((m: any) => { const v = net[m.id] || 0; return `${v > 0 ? '🟢' : v < 0 ? '🔴' : '⚪'} ${m.name}: ${v > 0 ? 'gets ' + inr(v) : v < 0 ? 'owes ' + inr(-v) : 'settled'}`; });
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

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Split Jugaad bot is running');
  if (!WSECRET || req.headers.get('x-telegram-bot-api-secret-token') !== WSECRET) return new Response('forbidden', { status: 403 });
  try { await handle(await req.json()); } catch (e) { console.error('bot error', e); }
  return new Response('ok');
});
