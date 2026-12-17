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
    food: 'dinner lunch breakfast food maggi chai tea snack snacks dhaba meal momos thali paratha coffee breakfast restaurant cafe biryani khana khaana nashta naashta nasta roti sabzi maggi',
    travel: 'cab taxi bus train flight ticket tickets bike bikes rental toll parking auto metro volvo jeep tempo gaadi gadi kiraya bhada safar',
    stay: 'hotel homestay room rooms stay hostel camp camping tent airbnb kamra kamre',
    fuel: 'fuel petrol diesel',
    activity: 'entry permit rafting trek trekking guide paragliding activity museum monastery',
    drinks: 'beer drinks drink alcohol whisky rum vodka bar booze daru sharab',
    shopping: 'shop shopping souvenir souvenirs market gift gifts',
  };
  const STOP = new Set('i me my we us paid pay gave give sent send spent for by to the a an on of and with split between among all everyone everybody each except but not rs inr rupees cash upi card gpay phonepe paytm refund refunded cancelled canceled got back returned someone equally total in at from yesterday today kal aaj parso day before each every plate plates piece pieces pcs pm am people excluding bina without minus'.split(' '));
  // ---------- Hinglish ----------
  // Rewrites a Hinglish sentence ("Satkar ne Hamza ko 500 diye", "dedh hazaar petrol, Aditya ko chhod ke")
  // into the English form parseQuick already understands. Returns null when the text has no Hinglish
  // markers, so plain English is never touched. Rule-based on purpose: free, offline, predictable.
  const H_MARK = new Set('ne ko se ke ki ka liye lie vaaste waste diye diya dia dediye dediya kiya kiye kharcha kharch kharche sab sabhi sabke sabko sabka sabme chhod chhodke chhodkar chod chodke chodkar bina maine mene humne mujhe mujhko mujhse mereko wapas vapas udhaar udhar udhari hazaar hazar hajar sau dedh dhai dhaai saade rupaye rupay rupaiye rupiye rupya bheje bheja baant barabar mile mila aaye aaya bhare bhara chukaye chukaya lage laga lagaye aur khareeda kharida lautaye lautaya dena dene dunga dungi'.split(' '));
  const H_NUM = { ek:1, do:2, teen:3, char:4, chaar:4, paanch:5, panch:5, chhe:6, chhah:6, che:6, saat:7, sat:7, aath:8, ath:8, nau:9, das:10, gyarah:11, barah:12, terah:13, chaudah:14, pandrah:15, solah:16, satrah:17, atharah:18, unnis:19, bees:20, ikkis:21, bais:22, teis:23, chaubis:24, pachis:25, chhabbis:26, sattais:27, atthais:28, untis:29, tees:30, chalis:40, pachas:50, sattar:70, assi:80, nabbe:90 };
  const H_MULT = { sau: 100, hundred: 100, hazaar: 1000, hazar: 1000, hajar: 1000, hajaar: 1000, thousand: 1000, lakh: 100000, lac: 100000 };
  const H_RUPEE = new Set('rupaye rupay rupaiye rupiye rupya rupees rupee rs inr'.split(' '));
  const H_GIVE = new Set('diye diya dia di de dediye dediya bheje bheja bhej bhejdiya chukaye chukaya chuka lautaye lautaya lauta dena dene dunga dungi denge gave sent transferred settled returned'.split(' '));
  const H_SPEND = new Set('kharcha kharch kharche kharchaa bhare bhara bhari khareeda kharida kharide lagaye lagaya laga lage lagi paid pay pays spent kharchakiya bharwaya bharwaye pilayi pilaya khilaya khilayi kharidi'.split(' '));
  const H_TOOK = new Set('liye liya lia le leliye lelia li lee'.split(' '));
  const H_GOT = new Set('mile mila mili aaye aaya aayi mil'.split(' '));
  const H_ALL = new Set('sab sabhi sabka sabke sabko sabme sabmein barabar equally equal everyone everybody all'.split(' '));
  const H_LIYE = new Set('liye lie vaaste waste vaste naam'.split(' '));
  const H_BINA = new Set('bina alawa ilawa siwa sivay bagair'.split(' '));
  const H_AND = new Set('aur and & ya tatha'.split(' '));
  const H_DROP = new Set('ne ko se ke ki ka kar karke kiya kiye kya hai hain tha thi the ho hua hui hue to toh bhi hi mein pe par ye yeh wo woh ek kuch bas sirf total kul rupaye rupay rupaiye rupiye rupya rupees rupee rs inr ka wapas vapas udhaar udhar udhari loan back hum log paise paisa chhod chhodke chhodkar chod chodke chodkar nahi nai mat do diya dia'.split(' '));
  const H_MY = { maine: 'ne', mene: 'ne', humne: 'ne', mujhe: 'ko', mujhko: 'ko', mereko: 'ko', meko: 'ko', mko: 'ko', mujko: 'ko', muje: 'ko', mujhse: 'se' };
  function hinglish(raw, members, me) {
    let toks = String(raw || '').toLowerCase().replace(/(\d),(?=\d)/g, '$1').replace(/(\d)(rs|rupees|rupee|rupaye|inr)(?![a-z])/g, '$1 $2').replace(/[₹]/g, ' ').replace(/[,;!?()"“”]/g, ' ').split(/\s+/).map((w) => w.replace(/\.$/, '')).filter(Boolean);
    if (!toks.some((w) => H_MARK.has(w))) return null;
    // 1. "2.5k" and number words -> digits ("dedh hazaar" -> 1500, "paanch sau pachas" -> 550).
    toks = toks.map((w) => { const k = /^(\d+(?:\.\d+)?)k$/.exec(w); return k ? String(Math.round(parseFloat(k[1]) * 1000)) : w; });
    const isDig = (w) => /^\d+(\.\d+)?$/.test(w), isVal = (w) => isDig(w) || H_NUM[w] != null || w === 'dedh' || w === 'dhai' || w === 'dhaai' || w === 'saade';
    const nout = [];
    for (let i = 0; i < toks.length;) {
      if (!(isVal(toks[i]) || H_MULT[toks[i]])) { nout.push(toks[i++]); continue; }
      let j = i; while (j < toks.length && (isVal(toks[j]) || H_MULT[toks[j]]) && !(j > i && isDig(toks[j]) && isDig(toks[j - 1]))) j++;
      const run = toks.slice(i, j), hasMult = run.some((w) => H_MULT[w]), hasDig = run.some(isDig), rupee = H_RUPEE.has(toks[j]);
      if (run.length > 1 && (hasMult || hasDig) || run.length === 1 && isDig(run[0]) || rupee || run.some((w) => w === 'dedh' || w === 'dhai' || w === 'dhaai') && hasMult) {
        let total = 0, cur = 0, half = false;
        for (const w of run) {
          if (isDig(w)) cur += parseFloat(w);
          else if (H_NUM[w] != null) { cur += H_NUM[w] + (half ? 0.5 : 0); half = false; }
          else if (w === 'dedh') cur += 1.5; else if (w === 'dhai' || w === 'dhaai') cur += 2.5; else if (w === 'saade') half = true;
          else { total += (cur || 1) * H_MULT[w]; cur = 0; }
        }
        nout.push(String(Math.round((total + cur) * 100) / 100));
      } else run.forEach((w) => nout.push(w));
      i = j;
    }
    toks = nout;
    // 2. Names ("Hamza aur Aditya ko") -> groups with the particle that follows them.
    const alias = {};
    members.forEach((m) => { const n = m.name.toLowerCase().trim(); alias[n.replace(/\s+/g, '')] = m.id; const f = n.split(/\s+/)[0]; if (!(f in alias)) alias[f] = m.id; });
    const nm = (id) => (members.find((m) => m.id === id) || { name: '' }).name;
    const refOf = (w) => alias[w] || (/^(i|me|my|myself|main|mai|mere)$/.test(w) ? me : null);
    const S = { plain: [], amts: [], each: false, sabko: false, nes: [], ne: null, from: null, dat: null, fr: [], ex: [], all: false, give: false, spend: false, took: false, got: false, loan: false, refund: false, method: null, amount: null, words: [] };
    const add = (arr, ids) => ids.forEach((x) => { if (!arr.includes(x)) arr.push(x); });
    for (let i = 0; i < toks.length;) {
      const w = toks[i];
      if (isDig(w)) {
        if (/^(log|logon|people|persons|bande|jane|din|days|day|raat|nights|night)$/.test(toks[i + 1] || '')) { i += 2; continue; }
        if (S.amount == null) S.amount = w; S.amts.push(w); i++; continue;
      }
      const meTok = H_MY[w] ? me : refOf(w);
      if (meTok != null) {
        const ids = [meTok];
        let j = i + 1;
        while (j + 1 < toks.length && H_AND.has(toks[j]) && refOf(toks[j + 1]) != null) { ids.push(refOf(toks[j + 1])); j += 2; }
        let part = H_MY[w] || null;
        const t0 = toks[j], t1 = toks[j + 1], prev = toks[i - 1];
        if (!part) {
          if (t0 === 'ne' || t0 === 'paid' || t0 === 'pays') { part = 'ne'; j++; }
          else if (t0 === 'se') { part = 'se'; j++; }
          else if (t0 === 'ko') { if (/^(chhod|chod|nahi|nai|mat|nikal|nikaal|hata)/.test(t1 || '')) { part = 'ex'; j += 2; } else { part = 'ko'; j++; } }
          else if (t0 === 'ke' && H_LIYE.has(t1)) { part = 'for'; j += 2; }
          else if (t0 === 'ke' && /^(saath|sath|sang)$/.test(t1 || '')) { part = 'for'; j += 2; }
          else if (t0 === 'ke' && H_BINA.has(t1)) { part = 'ex'; j += 2; }
          else if (H_BINA.has(t0)) { part = 'ex'; j++; }
          else if (H_LIYE.has(t0)) { part = 'for'; j++; }
          else if (/^(ka|ki|ke)$/.test(t0 || '')) j++;
          else if (/^(gave|to)$/.test(prev || '')) part = 'ko';
          else if (/^(for|among|between|split|with)$/.test(prev || '')) part = 'for';
          else if (/^(except|without|minus)$/.test(prev || '')) part = 'ex';
          else if (/^(by)$/.test(prev || '')) part = 'ne';
        } else if (toks[j] === 'ne' && part === 'ne') { /* "main ne" */ }
        if (w === 'main' || w === 'mai') { if (toks[i + 1] === 'ne') { part = 'ne'; j = i + 2; } }
        if (part === 'ne') { S.ne = S.ne || ids[0]; ids.forEach((x) => { if (!S.nes.includes(x)) S.nes.push(x); }); }
        else if (part === 'se') S.from = S.from || ids[0];
        else if (part === 'ko') S.dat = S.dat || ids;
        else if (part === 'for') add(S.fr, ids);
        else if (part === 'ex') add(S.ex, ids);
        else if (w !== 'main' && w !== 'mai' && w !== 'mere') add(S.plain, ids);
        i = j; continue;
      }
      if (/^(each|dono|harek)$/.test(w)) { S.each = true; i++; continue; }
      if (w === 'sabko') S.sabko = true;
      if (H_ALL.has(w)) { S.all = true; i++; if (/^(ke|ka|ko|me|mein)$/.test(toks[i] || '')) i++; if (H_LIYE.has(toks[i] || '')) i++; continue; }
      if (H_GIVE.has(w)) { S.give = true; i++; continue; }
      if (H_SPEND.has(w)) { S.spend = true; i++; continue; }
      if (H_TOOK.has(w)) { S.took = true; i++; continue; }
      if (H_GOT.has(w)) { S.got = true; i++; continue; }
      if (/^(udhaar|udhar|udhari|loan)$/.test(w)) { S.loan = true; i++; continue; }
      if (/^(refund|refunded|cancel|cancelled|canceled)$/.test(w)) { S.refund = true; i++; continue; }
      if (/^(cash|naqad|nakad)$/.test(w)) { S.method = 'cash'; i++; continue; }
      if (w === 'card') { S.method = 'card'; i++; continue; }
      if (/^(upi|gpay|phonepe|paytm|online)$/.test(w)) { S.method = 'upi'; i++; continue; }
      if (w === 'wapas' || w === 'vapas') { S.wapas = true; i++; continue; }
      if (H_DROP.has(w) || H_AND.has(w) || H_LIYE.has(w) || H_BINA.has(w) || /^(for|by|to|the|a|an|of|and|with|paid)$/.test(w)) { i++; continue; }
      S.words.push(w); i++;
    }
    if (!S.ne && S.plain.length === 1 && !S.fr.length && !S.ex.length && !S.all && !S.dat) { S.ne = S.plain[0]; S.nes = [S.ne]; } else add(S.fr, S.plain);
    // 3. Decide what the sentence means, then write it in English.
    let kind = 'expense', payer = S.ne || me, to = null;
    if (S.sabko && S.give && !S.dat) S.dat = members.filter((m) => !m.kitty).map((m) => m.id).filter((id) => id !== (S.ne || me));
    if (S.nes.length > 1 && (S.give || S.loan) && S.dat) { kind = 'settlement'; payer = S.nes[0]; to = S.dat[0]; }
    else if (S.took && S.from) { kind = 'settlement'; payer = S.from; to = S.ne || me; }
    else if (S.got && S.from && !S.refund) { kind = 'settlement'; payer = S.from; to = S.ne || me; }
    else if ((S.give || S.loan) && S.dat) { kind = 'settlement'; payer = S.ne || me; to = S.dat[0]; }
    else if (S.refund || S.got && !S.from) kind = 'refund';
    if (S.wapas && !S.got && S.dat && kind === 'expense') { kind = 'settlement'; payer = S.ne || me; to = S.dat[0]; }
    if (kind === 'settlement' && payer === to) kind = 'expense';
    const subj = (id) => (id === me ? 'i' : nm(id)), obj = (id) => (id === me ? 'me' : nm(id));
    const amt = S.amount == null ? '' : S.amount, meth = S.method ? ' ' + S.method : '';
    const amts = S.amts.join(' '), eachW = S.each || S.sabko ? ' each' : '';
    if (kind === 'settlement') return `${(S.nes.length > 1 ? S.nes : [payer]).map(subj).join(' and ')} gave ${(S.dat && S.dat.length > 1 ? S.dat : [to]).map(obj).join(' ')} ${amts || amt}${eachW}${meth}`;
    const who = (ids) => ids.map(obj).join(' ');
    const fr = (S.dat && !S.give ? S.fr.concat(S.dat) : S.fr);
    let tail = '';
    if (!S.all) {
      if (S.ex.length) tail = ' except ' + who(S.ex);
      else if (fr.length) tail = ' for ' + who(fr);
    }
    const head = S.nes.length > 1 ? S.nes.map(subj).join(' and ') + ' paid' : payer !== me ? nm(payer) + ' paid' : 'paid';
    return `${head}${kind === 'refund' ? ' refund' : ''} ${amts || amt}${eachW} ${S.words.join(' ')}${meth}${tail}`.replace(/\s+/g, ' ');
  }


  // ---------- name fixing + several payers ----------
  function lev(a, b) {
    const d = []; for (let i = 0; i <= a.length; i++) { d[i] = [i]; } for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  const KNOWN = new Set([].concat(Object.values(CAT_WORDS).join(' ').split(' '), [...STOP], [...H_MARK], Object.keys(H_NUM), Object.keys(H_MULT), [...H_RUPEE], [...H_GIVE], [...H_SPEND], [...H_TOOK], [...H_GOT], [...H_ALL], [...H_DROP], ['paid', 'paying', 'dinner', 'lunch', 'night', 'nights', 'trip', 'taxi', 'hotel', 'ticket', 'saath', 'sath', 'sang', 'people', 'person', 'yesterday', 'today', 'snacks', 'water', 'ham']));
  function nickMap(members) {
    const a = {};
    members.forEach((m) => (m.nicks || []).forEach((n) => { n = String(n).toLowerCase().trim(); if (n) a[n] = m.id; }));
    return a;
  }
  function aliasMap(members) {
    const a = {};
    members.forEach((m) => { const n = m.name.toLowerCase().trim(); a[n.replace(/\s+/g, '')] = m.id; const f = n.split(/\s+/)[0]; if (!(f in a)) a[f] = m.id; });
    const nk = nickMap(members);
    Object.keys(nk).forEach((n) => { const k = n.replace(/\s+/g, ''); if (!(k in a)) a[k] = nk[n]; });
    return a;
  }
  // How sure are we that a typed word is one of the members? 'sure' (fix silently) or 'ask' (let a person confirm).
  function classify(l, al, keys) {
    const sure = [], ask = [];
    keys.forEach((k) => {
      if (k.length >= 5 && l.length >= 5 && lev(l, k) <= 1) sure.push(k);
      else if (l.length >= 4 && k.length > l.length && k.startsWith(l)) sure.push(k);
      else if (l.length >= 5 && k.length >= 5 && (lev(l, k) === 2 || l.slice(0, 4) === k.slice(0, 4))) ask.push(k);
    });
    const sIds = [...new Set(sure.map((k) => al[k]))], aIds = [...new Set(ask.map((k) => al[k]))];
    if (sIds.length === 1) return { ids: sIds, level: 'sure' };
    const all = [...new Set([...sIds, ...aIds])];
    return all.length ? { ids: all, level: 'ask' } : null;
  }
  // Nicknames ("paaji" = Satkar) and clear typos ("Satkr") become the real name. Unclear ones are NOT guessed:
  // they go into `doubts` so the caller can ask.
  function fixNames(text, members, doubts) {
    const al = aliasMap(members), nick = nickMap(members), keys = Object.keys(al);
    const nameOf = (id) => members.find((m) => m.id === id).name;
    let t = String(text || '');
    t = t.replace(/\b([a-z]{3,})\s+(ji|bhai|bhaiya)\b/ig, (m0, a1, b1) => (nick[(a1 + b1).toLowerCase()] ? a1 + b1 : m0));
    Object.keys(nick).filter((n) => /\s/.test(n)).forEach((n) => { t = t.replace(new RegExp('\\b' + n.replace(/\s+/g, '\\s+') + '\\b', 'ig'), nameOf(nick[n])); });
    return t.replace(/[A-Za-z]{3,}/g, (w) => {
      const l = w.toLowerCase();
      if (nick[l]) return nameOf(nick[l]);
      if (l.length < 4 || al[l] || KNOWN.has(l)) return w;
      const c = classify(l, al, keys);
      if (!c) return w;
      if (c.level === 'sure') return nameOf(c.ids[0]);
      if (doubts && !doubts.some((d) => d.word.toLowerCase() === l)) doubts.push({ word: w, ids: c.ids });
      return w;
    });
  }
  function nameDoubts(text, members) {
    const d = []; fixNames(text, members, d);
    return d.map((x) => ({ word: x.word, candidates: x.ids.map((id) => ({ id, name: members.find((m) => m.id === id).name })) }));
  }
  // "Satkar paid 1000 and Hamza paid 500 for petrol" / "Satkar ne 1000 diye aur Hamza ne 500 diye".
  function splitPayers(text, members) {
    const al = aliasMap(members), keys = Object.keys(al).sort((a, b) => b.length - a.length);
    if (!keys.length) return null;
    const lc = ' ' + String(text || '').toLowerCase().replace(/(\d),(?=\d)/g, '$1').replace(/[₹,]/g, ' ').replace(/\s+/g, ' ') + ' ';
    const re = new RegExp('(\\s)(' + keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\s+(?:ne\\s+|paid\\s+|pays\\s+)(?:rs\\.?\\s*)?(\\d+(?:\\.\\d+)?)(k?)(?:\\s*(?:rs|rupees|rupaye))?(?:\\s+(?:diye|diya|dia|di|paid))?(?=\\s)', 'g');
    const parts = []; let rest = lc, m;
    while ((m = re.exec(lc))) parts.push({ paid_by: al[m[2]], amount: Math.round(parseFloat(m[3]) * (m[4] ? 1000 : 1) * 100), raw: m[0], name: m[2] });
    if (parts.length < 2 || new Set(parts.map((x) => x.paid_by)).size < 2) return null;
    parts.forEach((x) => { rest = rest.replace(x.raw, ' '); });
    const total = parts.reduce((a, x) => a + x.amount, 0) / 100;
    return { text: `${parts[0].name} paid ${total} ${rest}`, parts: parts.map((x) => ({ paid_by: x.paid_by, amount: x.amount })) };
  }
  // Kitty (shared cash pool) phrases -> forms the parser already understands.
  //   "500 petrol from kitty" / "kitty se 500 ka petrol" -> "Kitty paid 500 petrol"
  //   "Satkar put 2000 in kitty" / "kitty me 2000 daale"  -> "Satkar 2000 gave Kitty"
  function kittyRewrite(text, members) {
    const k = members.find((m) => m.kitty);
    if (!k) return text;
    let t = String(text || '');
    const kw = '(?:the\\s+)?kitty';
    const put = new RegExp('\\b(?:put|add|added|deposit|deposited|contribute|contributed|daale|daala|dala|dalo|jama(?:\\s+kiye|\\s+kiya|\\s+karo)?)\\b', 'i');
    if (new RegExp('\\b' + kw + '\\b', 'i').test(t) && put.test(t)) {
      t = t.replace(put, ' ').replace(new RegExp('\\b(?:in|into|to|mein|me|ko|for)?\\s*' + kw + '\\b(?:\\s+(?:mein|me|ko))?', 'i'), ' ').replace(/\s+/g, ' ').trim();
      return t + ' gave ' + k.name;
    }
    const from = new RegExp('\\b(?:from|using|via|se)\\s+' + kw + '\\b(?:\\s+se)?|\\b' + kw + '\\s+se\\b', 'i');
    if (from.test(t)) return k.name + ' paid ' + t.replace(from, ' ').replace(/\s+/g, ' ').trim();
    return t;
  }
  function parseCore(text, members, me) {
    text = fixNames(text, members);
    text = kittyRewrite(text, members);
    { const mp = splitPayers(text, members);
      if (mp) { const r = parseCore(mp.text, members, me); if (r.kind !== 'settlement') { r.parts = mp.parts; r.paid_by = mp.parts[0].paid_by; r.amount = mp.parts[0].amount; r.notes.push('Several people paid: ' + mp.parts.length + ' entries'); } return r; } }
    { const h = hinglish(text, members, me); if (h) text = h; }
    const raw = String(text || '').trim();
    const t = ' ' + raw.replace(/(\d),(?=\d)/g, '$1')
      .toLowerCase().replace(/[₹,]/g, ' ').replace(/(\d)\s*(?:rs|rupees|rupee|rupaye|inr)(?![a-z])/g, '$1 ').replace(/(\d)\/-/g, '$1 ').replace(/(?:^|\s)(?:rs|inr)\.?\s*(?=\d)/g, ' ').replace(/\s+/g, ' ') + ' ';
    const out = { kind: 'expense', amount: NaN, title: '', category: 'other', paid_by: me, to: null, among: null, method: null, notes: [] };
    const nums = [], numAt = [];
    { const re = /(^|[^\w.:])(\d+(?:\.\d{1,2})?)(k?)(?=\s|$)/g; let q;
      while ((q = re.exec(t))) {
        const st = q.index + q[1].length, end = q.index + q[0].length, rest = t.slice(end).trimStart(), prev = t.slice(0, st).trimEnd().split(' ').pop();
        if (/^(people|persons?|log|ppl|pax|guys|members|days?|nights?|din|raat|pm|am|bande)\b|^%/.test(rest) || /^(day|x)$/.test(prev)) continue;
        nums.push(Math.round(parseFloat(q[2]) * (q[3] ? 1000 : 1) * 100)); numAt.push([st, end]); } }
    if (nums.length) out.amount = nums[0];
    const dm = t.match(/ (day before yesterday|yesterday|kal|parso|today|aaj) /);
    if (dm) out.daysAgo = /before|parso/.test(dm[1]) ? 2 : /yesterday|kal/.test(dm[1]) ? 1 : 0;
    if (/\d\s*:\s*\d/.test(t) && !/\d\s*:\s*\d\d\s*(am|pm)/.test(t)) out.notes.push('Unequal split: set the shares in the form');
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
    // "A and B paid me 100 each": several payers -> first one here, the rest in out.also.
    const beforeIds = vAt >= 0 ? [...new Set(found.filter((f) => f.at < vAt).map((f) => f.id))] : [];
    const afterIds = vAt >= 0 ? found.filter((f) => f.at > vAt).map((f) => f.id) : [];
    let multi = null;
    const splitW = / (split|between|among|for|except|excluding|without|bina|minus) /.test(t);
    if (beforeIds.length > 1) {
      if (!afterIds.length || splitW) multi = beforeIds;
      else { const pay = beforeIds.filter((id) => !afterIds.includes(id)); if (pay.length) multi = pay; }
    }
    const before = vAt >= 0 ? found.filter((f) => f.at < vAt).pop() : null;
    if (multi) out.paid_by = multi[0];
    else if (before) out.paid_by = before.id;
    else if (by) { const f = found.find((q) => q.at === by.index + 4); if (f) out.paid_by = f.id; }
    else if (vAt < 0 && !splitW) { const ids = [...new Set(found.filter((f) => !f.isMe).map((f) => f.id))]; if (ids.length === 1) out.paid_by = ids[0]; }
    // Payment: "<A> paid/gave/sent (to) <B> ..." with no split words.
    const afterVerb = vAt >= 0 ? found.find((f) => f.at > vAt && f.id !== out.paid_by) : null;
    if (out.kind === 'expense' && verb && afterVerb && !/ (split|between|among|for|except|everyone|all) /.test(t)) {
      const gap = t.slice(vAt + verb[1].length, afterVerb.at).replace(/(rs\.?\s*)?\d+(\.\d+)?k?/g, ' ');
      if (/^\s*(back\s+)?(to\s+)?$/.test(gap) || /^(gave|sent|transferred|settled|returned)$/.test(verb[1])) { out.kind = 'settlement'; out.to = afterVerb.id; }
    }
    if (out.kind !== 'settlement') {
      const ex = t.match(/ (except|but not|without|minus|excluding|bina) (.*)$/);
      const sp = t.match(/ (for|split|between|among|with) (.*)$/);
      if (ex) {
        const cut = ex.index + ex[1].length + 1;
        const exclude = new Set(found.filter((f) => f.at >= cut).map((f) => f.id));
        out.among = members.filter((m) => !m.kitty).map((m) => m.id).filter((id) => !exclude.has(id));
      } else if (sp && !/ (all|everyone|everybody|sab|sabka) /.test(sp[2] + ' ')) {
        const cut = sp.index + sp[1].length + 1;
        const ids = [...new Set(found.filter((f) => f.at >= cut).map((f) => f.id))];
        if (ids.length) { if (/ (and me|me too|incl|including) /.test(t) && !ids.includes(me)) ids.push(me); out.among = ids; }
      }
      if (!out.among) out.among = members.filter((m) => !m.kitty).map((m) => m.id);
    }
    // Several payers or several recipients -> one entry each (out.parts).
    let list = null, asPayers = false;
    if (multi && multi.length > 1) { list = multi; asPayers = true; }
    else if (out.kind === 'settlement') { const rc = [...new Set(afterIds.filter((id) => id !== out.paid_by))]; if (rc.length > 1) list = rc; }
    if (list && nums.length) {
      const N = list.length; let amts;
      const adj = nums.length >= N && t.slice(numAt[0][1], numAt[N - 1][0]).replace(/\b(and|aur|each|ne|diye|paid|to|ko)\b/g, '').replace(/[\s\-\/+&]/g, '') === '';
      if (adj && N > 1 && (nums.slice(0, N).some((v) => v !== nums[0]) || !/\b(each|har ek|dono|every)\b/.test(t))) amts = list.map((_, i) => nums[i]);
      else if (/\b(each|har ek|dono|every)\b/.test(t)) amts = list.map(() => nums[0]);
      else amts = splitEqual(nums[0], list).map((x) => x.share);
      out.parts = list.map((id, i) => ({ paid_by: asPayers ? id : out.paid_by, to: asPayers ? out.to : id, amount: amts[i] }));
      out.paid_by = out.parts[0].paid_by; out.to = out.parts[0].to; out.amount = out.parts[0].amount;
      out.notes.push(out.parts.length + ' entries');
    } else if (out.kind === 'expense' && out.among && /\b(each|per head|per person|perhead|har ek)\b/.test(t) && out.amount > 0) {
      out.amount *= out.among.length; out.notes.push('"each" read as per person: total for ' + out.among.length + ' people');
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

  // ---------- smarter input: quantities, "+10% tip", dates, percent / ratio shares ----------
  const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  function istToday() { const d = new Date(Date.now() + 19800000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
  function daysFromDate(day, mon) {
    const now = new Date(istToday()), y = now.getUTCFullYear();
    let t = Date.UTC(y, mon, day);
    if (t > istToday()) t = Date.UTC(y - 1, mon, day);
    return Math.round((istToday() - t) / 864e5);
  }
  function pre(text, members, me) {
    let t = ' ' + fixNames(String(text || ''), members).replace(/\s+/g, ' ') + ' ';
    const info = {};
    // quantity x price: "4 x 30 chai", "4 chai at 30", "3 plates momo @ 80 each"
    t = t.replace(/(^|[^\d.])(\d+)\s*(?:x|×|\*)\s*(?:rs\.?\s*|₹\s*)?(\d+(?:\.\d+)?)(?![\d%])/gi, (m, p, q, pr) => p + ' ' + Math.round(q * pr * 100) / 100);
    t = t.replace(/(^|[^\d.])(\d+)\s+([a-z][a-z ]{0,24}?)\s+(?:at|@)\s*(?:rs\.?\s*|₹\s*)?(\d+(?:\.\d+)?)(?:\s*(?:rs|rupees)?\s*(?:each|per\s+\w+))?(?=\s|$)/gi, (m, p, q, name, pr) => /^(people|persons?|ppl|pax|guys|days?|nights?|members)\b/i.test(name) ? m : p + ' ' + name + ' ' + Math.round(q * pr * 100) / 100);
    // surcharge: "1000 + 10% tip", "dinner 1000 with 5% gst", "gst 18% 500"
    let sur = 0;
    t = t.replace(/\s*(?:\+|plus|with|incl(?:uding)?|and|aur)?\s*(\d+(?:\.\d+)?)\s*%\s*(?:tip|gst|tax|service(?:\s*charge)?|sc|cess)\b/gi, (m, v) => { sur += parseFloat(v); return ' '; });
    t = t.replace(/\s*(?:tip|gst|tax|service(?:\s*charge)?)\s*(?:of\s*|@\s*)?(\d+(?:\.\d+)?)\s*%/gi, (m, v) => { sur += parseFloat(v); return ' '; });
    // dates
    let dAgo = null;
    t = t.replace(/\b(\d{1,3})\s*(?:days?|din)\s*(?:ago|pehle|pehele|purane)\b/i, (m, n) => { dAgo = +n; return ' '; });
    t = t.replace(/\b(?:last night|kal raat|kal shaam|last evening)\b/i, () => { dAgo = 1; return ' '; });
    t = t.replace(/\b(?:aaj raat|tonight|this morning|aaj subah|aaj shaam)\b/i, () => { dAgo = 0; return ' '; });
    t = t.replace(/\b(?:on\s+(?:the\s+)?)?(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i, (m, d, mo) => { dAgo = daysFromDate(+d, MONTHS.indexOf(mo.toLowerCase())); return ' '; });
    t = t.replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i, (m, mo, d) => { dAgo = daysFromDate(+d, MONTHS.indexOf(mo.toLowerCase())); return ' '; });
    t = t.replace(/\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)\b|\bon\s+(\d{1,2})(?:st|nd|rd|th)\b/i, (m, a, b) => { const d = +(a || b), now = new Date(istToday()); let mon = now.getUTCMonth(); if (Date.UTC(now.getUTCFullYear(), mon, d) > istToday()) mon -= 1; dAgo = daysFromDate(d, (mon + 12) % 12); return ' '; });
    // percent shares: "Hamza 70%", "Hamza pays 70%"
    const al = aliasMap(members), pct = {};
    t = t.replace(/\b([a-z][a-z.]*)\s*(?:pays|ka|ki|ne|takes|to pay)?\s*(\d+(?:\.\d+)?)\s*%/gi, (m, n, v) => { const id = al[n.toLowerCase()]; if (!id) return m; pct[id] = parseFloat(v); return ' '; });
    // ratio: "2:1:1" (not a time like 5:30pm)
    let ratio = null;
    t = t.replace(/(^|\s)(\d+(?::\d+){1,6})(?!\s*(?:am|pm))(?=\s|$)/i, (m, p, r) => { ratio = r.split(':').map(Number); return p + ' '; });
    return { text: t.replace(/\s+/g, ' ').trim(), surcharge: sur, dAgo, pct, ratio };
  }
  function parseQuick(text, members, me) {
    const P = pre(text, members, me);
    const r = parseCore(P.text, members, me);
    r.doubts = nameDoubts(String(text || ''), members);
    if (r.doubts.length) r.notes.push('Not sure who "' + r.doubts[0].word + '" is: ' + r.doubts[0].candidates.map((x) => x.name).join(' or ') + '?');
    if (P.dAgo != null) r.daysAgo = P.dAgo;
    if (P.surcharge > 0 && r.amount > 0) { r.amount = Math.round(r.amount * (1 + P.surcharge / 100)); if (r.parts) r.parts[0].amount = r.amount; r.notes.push('+' + P.surcharge + '% added'); }
    if (r.kind !== 'settlement' && r.amount > 0 && r.among && !r.parts) {
      const ids = Object.keys(P.pct);
      if (ids.length) {
        const among = [...new Set([...r.among, ...ids])];
        let left = r.amount, exact = {};
        ids.forEach((id) => { exact[id] = Math.round(r.amount * P.pct[id] / 100); left -= exact[id]; });
        const rest = among.filter((id) => !ids.includes(id));
        if (rest.length && left > 0) splitEqual(left, rest).forEach((x) => { exact[x.member_id] = x.share; });
        else if (left !== 0) exact[ids[0]] += left;
        r.among = among.filter((id) => exact[id] > 0); r.exact = exact; r.notes.push('Percent split');
      } else if (P.ratio && P.ratio.length === r.among.length) {
        const w = {}; r.among.forEach((id, i) => { w[id] = P.ratio[i]; });
        const sp = splitWeighted(r.amount, r.among, w);
        if (sp) { r.exact = Object.fromEntries(sp.map((x) => [x.member_id, x.share])); r.notes.push('Ratio ' + P.ratio.join(':') + ' in the order the names were typed'); }
      }
    }
    return r;
  }

  const api = { sign, live, splitEqual, splitWeighted, computeNet, simplify, impact, stats, parseAmount, parseQuick, nameDoubts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Balance = api;
})(this);
