// Split Jugaad money maths. All amounts are integer paise (₹1 = 100) so nothing is lost to rounding.
// Entry model: payer (paid_by) put in `amount`; each split row says how much of it one member "used".
//   expense    : payer +amount, each sharer -share
//   refund     : money came BACK to paid_by; it reduces each sharer's cost (a negative expense)
//   settlement : paid_by handed `amount` to the single split member
(function (root) {
  const sign = (kind) => (kind === 'refund' ? -1 : 1);
  const live = (entries) => entries.filter((e) => !e.deleted_at);

  // Equal split; leftover paise go to the first people in the list, so the total is exact.
  function splitEqual(total, ids) {
    const n = ids.length, base = Math.floor(total / n), rem = total - base * n;
    return ids.map((id, i) => ({ member_id: id, share: base + (i < rem ? 1 : 0) }));
  }

  // Split by weights (e.g. 2 : 1 : 1). Largest-remainder rounding keeps the total exact.
  function splitWeighted(total, ids, weights) {
    const W = ids.reduce((a, id) => a + (weights[id] || 0), 0);
    if (!(W > 0)) return null;
    const raw = ids.map((id) => (total * (weights[id] || 0)) / W);
    const base = raw.map(Math.floor);
    let rem = total - base.reduce((a, b) => a + b, 0);
    const order = raw.map((r, i) => [r - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (let k = 0; k < rem; k++) base[order[k % order.length][1]]++;
    return ids.map((id, i) => ({ member_id: id, share: base[i] }));
  }

  // net[member] > 0: gets money back; < 0: owes.
  function computeNet(entries) {
    const net = {};
    const add = (m, v) => { net[m] = (net[m] || 0) + v; };
    for (const e of live(entries)) {
      const s = sign(e.kind);
      add(e.paid_by, s * e.amount);
      for (const sp of e.splits) add(sp.member_id, -s * sp.share);
    }
    return net;
  }

  // Fewest payments that clear every balance (greedy: biggest debtor pays biggest creditor).
  function simplify(net) {
    const cr = [], db = [];
    for (const [m, v] of Object.entries(net)) { if (v > 0) cr.push([m, v]); else if (v < 0) db.push([m, -v]); }
    const byAmt = (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1);
    cr.sort(byAmt); db.sort(byAmt);
    const out = []; let i = 0, j = 0;
    while (i < cr.length && j < db.length) {
      const amt = Math.min(cr[i][1], db[j][1]);
      out.push({ from: db[j][0], to: cr[i][0], amount: amt });
      cr[i][1] -= amt; db[j][1] -= amt;
      if (!cr[i][1]) i++;
      if (!db[j][1]) j++;
    }
    return out;
  }

  // How one entry changes one member's balance (+ = in their favour).
  function impact(e, m) {
    const s = sign(e.kind);
    let v = e.paid_by === m ? s * e.amount : 0;
    const sp = e.splits.find((x) => x.member_id === m);
    if (sp) v -= s * sp.share;
    return { value: v, involved: e.paid_by === m || !!sp };
  }

  // Trip numbers: total cost after refunds, and per member what they paid, used, sent, received.
  function stats(entries) {
    const st = { total: 0, count: 0, paid: {}, share: {}, sent: {}, received: {}, byCat: {}, byDay: {}, byMethod: {} };
    const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
    for (const e of live(entries)) {
      if (e.kind === 'settlement') {
        add(st.sent, e.paid_by, e.amount);
        add(st.received, e.splits[0] && e.splits[0].member_id, e.amount);
        continue;
      }
      const v = sign(e.kind) * e.amount;
      st.total += v; st.count++;
      add(st.paid, e.paid_by, v);
      add(st.byCat, e.category || 'other', v);
      add(st.byDay, e.entry_date, v);
      add(st.byMethod, e.method, v);
      for (const sp of e.splits) add(st.share, sp.member_id, sign(e.kind) * sp.share);
    }
    return st;
  }

  // "1,200.50" / "₹500" / "1200+350.5" -> paise. NaN if not a valid amount.
  function parseAmount(str) {
    const s = String(str == null ? '' : str).replace(/[₹,\s]/g, '');
    if (!s) return NaN;
    let total = 0;
    for (const part of s.split('+')) {
      const m = /^(\d{0,9})(?:\.(\d{0,2}))?$/.exec(part);
      if (!m || (m[1] === '' && !m[2])) return NaN;
      total += Number(m[1] || 0) * 100 + Number(((m[2] || '') + '00').slice(0, 2));
    }
    return total;
  }

  // "Quick add": turn a chat-style sentence into a draft entry. The user always reviews the
  // filled form before saving, so this only has to be good, not perfect.
  //   "Satkar paid 1200 for dinner"            -> expense, all people, equal
  //   "hamza paid 600 cab for me and aditya"   -> expense among Hamza, me, Aditya
  //   "800 petrol by pratyush except hamza"    -> expense among everyone but Hamza
  //   "aditya paid satkar 500 cash"            -> payment Aditya -> Satkar
  //   "refund 400 train for me, satkar"        -> refund received by me
  // members: [{id, name}], me: my member id.
  const CAT_WORDS = {
    food: 'dinner lunch breakfast food maggi chai tea snack snacks dhaba meal momos thali paratha coffee breakfast restaurant cafe biryani',
    travel: 'cab taxi bus train flight ticket tickets bike bikes rental toll parking auto metro volvo jeep tempo',
    stay: 'hotel homestay room rooms stay hostel camp camping tent airbnb',
    fuel: 'fuel petrol diesel',
    activity: 'entry permit rafting trek trekking guide paragliding activity museum monastery',
    drinks: 'beer drinks drink alcohol whisky rum vodka bar booze',
    shopping: 'shop shopping souvenir souvenirs market gift gifts',
  };
  const STOP = new Set('i me my we us paid pay gave give sent send spent for by to the a an on of and with split between among all everyone everybody each except but not rs inr rupees cash upi card gpay phonepe paytm refund refunded cancelled canceled got back returned someone equally total in at from'.split(' '));
  function parseQuick(text, members, me) {
    const raw = String(text || '').trim();
    const t = ' ' + raw.replace(/(\d),(?=\d)/g, '$1').toLowerCase().replace(/[₹,]/g, ' ').replace(/\s+/g, ' ') + ' ';
    const out = { kind: 'expense', amount: NaN, title: '', category: 'other', paid_by: me, to: null, among: null, method: null, notes: [] };
    const am = t.match(/(?:rs\.?\s*)?(\d+(?:\.\d{1,2})?)\s*(k)?\b/);
    if (am) out.amount = Math.round(parseFloat(am[1]) * (am[2] ? 1000 : 1) * 100);
    // Find member mentions (longest names first), plus "i/me/my".
    const found = [];
    const byLen = members.slice().sort((a, b) => b.name.length - a.name.length);
    let scan = t;
    byLen.forEach((m) => {
      const re = new RegExp('(^|[^a-z])' + m.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[^a-z]|$)', 'g');
      let x; while ((x = re.exec(scan))) { found.push({ id: m.id, at: x.index + x[1].length }); }
      scan = scan.replace(re, (s, p) => p + ' '.repeat(s.length - p.length));
    });
    let x; const reMe = /(^|[^a-z])(i|me|my|myself)(?=[^a-z])/g;
    while ((x = reMe.exec(t))) found.push({ id: me, at: x.index + x[1].length, isMe: true });
    found.sort((a, b) => a.at - b.at);
    const verb = t.match(/ (paid|pays|gave|sent|spent|transferred|settled|returned) /);
    const vAt = verb ? verb.index + 1 : -1;
    if (/refund|cancel|got back|money back/.test(t)) out.kind = 'refund';
    // Payer: the name just before the verb, or "by <name>".
    const by = t.match(/ by ([a-z.]+)/);
    const before = vAt >= 0 ? found.filter((f) => f.at < vAt).pop() : null;
    if (before) out.paid_by = before.id;
    else if (by) { const f = found.find((q) => q.at === by.index + 4); if (f) out.paid_by = f.id; }
    // Payment: "<A> paid/gave/sent (to) <B> ..." with no split words.
    const afterVerb = vAt >= 0 ? found.find((f) => f.at > vAt && f.id !== out.paid_by) : null;
    if (out.kind === 'expense' && verb && afterVerb && !/ (split|between|among|for|except|everyone|all) /.test(t)) {
      const gap = t.slice(vAt + verb[1].length, afterVerb.at);
      if (/^\s*(back\s+)?(to\s+)?$/.test(gap) || /^(gave|sent|transferred|settled|returned)$/.test(verb[1])) { out.kind = 'settlement'; out.to = afterVerb.id; }
    }
    if (out.kind !== 'settlement') {
      const ex = t.match(/ (except|but not|without|minus) (.*)$/);
      const sp = t.match(/ (for|split|between|among|with) (.*)$/);
      if (ex) {
        const cut = ex.index + ex[1].length + 1;
        const exclude = new Set(found.filter((f) => f.at >= cut).map((f) => f.id));
        out.among = members.map((m) => m.id).filter((id) => !exclude.has(id));
      } else if (sp && !/ (all|everyone|everybody|sab|sabka) /.test(sp[2] + ' ')) {
        const cut = sp.index + sp[1].length + 1;
        const ids = [...new Set(found.filter((f) => f.at >= cut).map((f) => f.id))];
        if (ids.length) { if (/ (and me|me too|incl|including) /.test(t) && !ids.includes(me)) ids.push(me); out.among = ids; }
      }
      if (!out.among) out.among = members.map((m) => m.id);
    }
    out.method = /\bcash\b/.test(t) ? 'cash' : /\bcard\b/.test(t) ? 'card' : /\b(upi|gpay|phonepe|paytm)\b/.test(t) ? 'upi' : null;
    for (const [k, words] of Object.entries(CAT_WORDS)) { if (words.split(' ').some((w) => t.includes(' ' + w + ' '))) { out.category = k; break; } }
    // Title: the words that are not names, numbers or filler.
    const names = new Set(members.map((m) => m.name.toLowerCase()));
    let words = raw.replace(/(\d),(?=\d)/g, '$1').replace(/[₹,]/g, ' ').split(/\s+/).filter((w) => w && !/^\d/.test(w) && !/^rs\.?$/i.test(w) && !STOP.has(w.toLowerCase()) && !names.has(w.toLowerCase()));
    if (out.kind === 'settlement') words = [];
    out.title = words.join(' ').slice(0, 120);
    if (out.title) out.title = out.title[0].toUpperCase() + out.title.slice(1);
    if (!(out.amount > 0)) out.notes.push('No amount found');
    return out;
  }

  const api = { sign, live, splitEqual, splitWeighted, computeNet, simplify, impact, stats, parseAmount, parseQuick };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Balance = api;
})(this);
