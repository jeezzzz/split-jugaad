const B = require('../balance.js');
const M = ['Ajeesh','Satkar','Pratyush','Aditya','Hamza'].map((n) => ({ id: n[0] + n[1], name: n }));
const MK = M.concat([{ id: 'Ki', name: 'Kitty', kitty: true }]);
const me = 'Aj';
const ALL = 'Aj,Sa,Pr,Ad,Ha';
const cases = [
 ['Satkar ne 1200 ka dinner kiya', { kind:'expense', amount:120000, paid_by:'Sa', among:ALL, category:'food', title:'Dinner' }],
 ['Satkar ne Hamza ko 500 diye', { kind:'settlement', amount:50000, paid_by:'Sa', to:'Ha' }],
 ['maine Hamza ko 300 diye', { kind:'settlement', paid_by:'Aj', to:'Ha', amount:30000 }],
 ['Hamza ne mujhe 700 diye cash', { kind:'settlement', paid_by:'Ha', to:'Aj', method:'cash' }],
 ['Satkar ne petrol ke 600 diye, Aditya ko chhod ke', { kind:'expense', paid_by:'Sa', among:'Aj,Sa,Pr,Ha', category:'fuel', amount:60000 }],
 ['dedh hazaar hotel Pratyush ne diye', { amount:150000, paid_by:'Pr', category:'stay', among:ALL }],
 ['Hamza ne 2.5k ka cab kiya mere aur Aditya ke liye', { amount:250000, paid_by:'Ha', among:'Aj,Ad', category:'travel' }],
 ['paanch sau pachas rupaye chai maine diye sabke liye', { amount:55000, paid_by:'Aj', among:ALL, category:'food' }],
 ['Aditya ne Satkar se 400 liye', { kind:'settlement', paid_by:'Sa', to:'Ad', amount:40000 }],
 ['Pratyush se 1000 mile', { kind:'settlement', paid_by:'Pr', to:'Aj' }],
 ['Satkar ne mujhe 250 wapas kiye', { kind:'settlement', paid_by:'Sa', to:'Aj' }],
 ['dhai hazaar camping Satkar aur Hamza ke liye maine bhare', { amount:250000, paid_by:'Aj', among:'Sa,Ha', category:'stay' }],
 ['saade teen sau rupaye momos Hamza ne, Satkar ke bina', { amount:35000, paid_by:'Ha', among:'Aj,Pr,Ad,Ha', category:'food' }],
 ['4 log ke liye 2000 ka khana Aditya ne diya', { amount:200000, paid_by:'Ad', category:'food' }],
 ['1 lakh 20 hazaar hotel Satkar ne kharcha kiya', { amount:12000000, paid_by:'Sa' }],
 ['Hamza ko 500 udhaar diye', { kind:'settlement', paid_by:'Aj', to:'Ha' }],
 ['refund 400 train wapas mile Satkar ke liye', { kind:'refund', amount:40000, among:'Sa', category:'travel' }],
 ['Satkar ne 900 beer pe kharcha kiya upi se', { paid_by:'Sa', amount:90000, method:'upi', category:'drinks' }],
];
let bad = 0;
for (const [s, exp] of cases) { const r = B.parseQuick(s, M, me); const got = { ...r, among: r.among && r.among.join(',') };
  for (const k in exp) if (got[k] !== exp[k]) { bad++; console.log('FAIL', JSON.stringify(s), k, 'got', got[k], 'want', exp[k], '| ->', JSON.stringify(got)); } }
console.log(bad ? bad + ' failures' : 'hinglish: all ' + cases.length + ' cases pass');
// wide set: [sentence, me, expectations]. parts shown as "paid_by>to:amount" list.
{ const P = (r) => (r.parts || []).map((x) => x.paid_by + (x.to ? '>' + x.to : '') + ':' + x.amount / 100).join(' ');
  const wide = [
   ['Ajeesh and Satkar paid me 100 each', 'Sa', { paid_by: 'Aj', to: 'Sa', kind: 'settlement' }],
   ['Satkar and Hamza paid me 100 each', 'Aj', { kind: 'settlement', P: 'Sa>Aj:100 Ha>Aj:100' }],
   ['Satkar aur Hamza ne mujhe 100 100 diye', 'Aj', { kind: 'settlement', P: 'Sa>Aj:100 Ha>Aj:100' }],
   ['Satkar and Hamza paid 1000 for dinner', 'Aj', { kind: 'expense', P: 'Sa:500 Ha:500', category: 'food' }],
   ['Satkar and Hamza paid 500 each for dinner', 'Aj', { P: 'Sa:500 Ha:500' }],
   ['Satkar paid 1000 and Hamza paid 500 for petrol', 'Aj', { P: 'Sa:1000 Ha:500', category: 'fuel' }],
   ['Satkar ne 1000 diye aur Hamza ne 500 diye petrol ke liye', 'Aj', { P: 'Sa:1000 Ha:500', category: 'fuel' }],
   ['Hamza paid 300 to Satkar', 'Aj', { kind: 'settlement', paid_by: 'Ha', to: 'Sa', amount: 30000 }],
   ['Hamza paid 300 to Satkar and Aditya', 'Aj', { kind: 'settlement', P: 'Ha>Sa:150 Ha>Ad:150' }],
   ['I paid Satkar and Hamza 200 each', 'Aj', { P: 'Aj>Sa:200 Aj>Ha:200' }],
   ['maine sabko 100 diye', 'Aj', { P: 'Aj>Sa:100 Aj>Pr:100 Aj>Ad:100 Aj>Ha:100' }],
   ['Satkar aur Hamza ne 1000 ka petrol bharwaya', 'Aj', { P: 'Sa:500 Ha:500', category: 'fuel' }],
   ['1200rs dinner Satkar paid', 'Aj', { amount: 120000, paid_by: 'Sa' }],
   ['dinner 1200/- Satkar', 'Aj', { amount: 120000, paid_by: 'Sa' }],
   ['hamza 300 chai', 'Aj', { paid_by: 'Ha', amount: 30000 }],
   ['day 3 dinner 1200 Satkar paid', 'Aj', { amount: 120000, paid_by: 'Sa' }],
   ['Satkr paid 800 for Hamz', 'Aj', { paid_by: 'Sa', among: 'Ha' }],
   ['Pratyus paid 400 chai', 'Aj', { paid_by: 'Pr', category: 'food' }],
   ['Satkar paid 1200 for dinner yesterday', 'Aj', { daysAgo: 1, title: 'Dinner' }],
   ['kal ka khana 900 Hamza ne diya', 'Aj', { daysAgo: 1, paid_by: 'Ha', category: 'food' }],
   ['Satkar ne 4 log ke liye 2000 ka khana liya', 'Aj', { amount: 200000, paid_by: 'Sa' }],
  ];
  for (const [s, me2, exp] of wide) { const r = B.parseQuick(s, M, me2); const g = { ...r, among: r.among && r.among.join(','), P: P(r) };
    for (const k in exp) if (g[k] !== exp[k]) { console.log('FAIL', s, '|', k, 'got', g[k], 'want', exp[k]); process.exitCode = 1; } }
  console.log('wide set checked: ' + wide.length); }

{ const K = (s, me2, exp) => { const r = B.parseQuick(s, MK, me2); const g = { ...r, among: r.among && r.among.join(',') };
    for (const k in exp) if (g[k] !== exp[k]) { console.log('FAIL kitty', s, '|', k, 'got', g[k], 'want', exp[k]); process.exitCode = 1; } };
  K('800 petrol from kitty', 'Aj', { paid_by: 'Ki', kind: 'expense', amount: 80000, among: 'Aj,Sa,Pr,Ad,Ha', category: 'fuel' });
  K('kitty se 500 ka dinner', 'Aj', { paid_by: 'Ki', amount: 50000, category: 'food' });
  K('Satkar put 2000 in kitty', 'Aj', { kind: 'settlement', paid_by: 'Sa', to: 'Ki', amount: 200000 });
  K('I added 1500 to kitty', 'Aj', { kind: 'settlement', paid_by: 'Aj', to: 'Ki' });
  K('Satkar ne kitty me 2000 daale', 'Aj', { kind: 'settlement', paid_by: 'Sa', to: 'Ki', amount: 200000 });
  K('maine kitty mein 1000 jama kiye', 'Aj', { kind: 'settlement', paid_by: 'Aj', to: 'Ki' });
  K('Hamza paid 600 cab', 'Aj', { paid_by: 'Ha', among: 'Aj,Sa,Pr,Ad,Ha' });
  console.log('kitty cases checked'); }

// regression: failures seen in the Telegram group ("21rs" glued, "meko" = to me)
{
  const M2 = [{ id: 'a', name: 'Ajeesh' }, { id: 's', name: 'Satkar' }, { id: 'p', name: 'Pratyush' }];
  const a = B.parseQuick('satkar ne pratyush ko 21rs diye', M2, 'a');
  const b = B.parseQuick('satkar ne meko 100rs diye', M2, 'a');
  if (a.amount !== 2100 || a.kind !== 'settlement' || a.to !== 'p') { console.error('FAIL 21rs', a); process.exit(1); }
  if (b.kind !== 'settlement' || b.to !== 'a' || b.paid_by !== 's') { console.error('FAIL meko', b); process.exit(1); }
  console.log('group regressions checked');
}

// smarter input: quantity, surcharge, dates, percent / ratio, exclusions
{
  const M3 = [{ id: 'a', name: 'Ajeesh' }, { id: 's', name: 'Satkar' }, { id: 'd', name: 'Aditya' }, { id: 'h', name: 'Hamza' }];
  const chk = (t, f, msg) => { const r = B.parseQuick(t, M3, 'a'); if (!f(r)) { console.error('FAIL', msg, t, JSON.stringify(r)); process.exit(1); } };
  chk('4 chai at 30', (r) => r.amount === 12000 && r.title === 'Chai', 'qty at');
  chk('4 x 30 chai', (r) => r.amount === 12000, 'qty x');
  chk('dinner 1000 + 10% tip', (r) => r.amount === 110000, 'tip');
  chk('satkar paid 500 chai last night', (r) => r.daysAgo === 1 && r.paid_by === 's', 'last night');
  chk('chai 60 3 days ago', (r) => r.daysAgo === 3 && r.amount === 6000, 'days ago');
  chk('dinner 1000 Hamza 70%', (r) => r.exact && r.exact.h === 70000 && Object.values(r.exact).reduce((x, y) => x + y, 0) === 100000, 'percent');
  chk('satkar paid 900 cab between Satkar Hamza Aditya 2:1:1', (r) => r.exact && r.exact.s === 45000 && r.exact.h === 22500, 'ratio');
  chk('dinner 1000 excluding aditya', (r) => !r.among.includes('d') && r.among.length === 3, 'excluding');
  chk('satkar paid 600 lunch at 5:30 pm', (r) => r.amount === 60000, 'time not ratio');
  console.log('smart input checked');
}

// nicknames and typo confidence
{
  const M4 = [{ id: 'a', name: 'Ajeesh' }, { id: 's', name: 'Satkar', nicks: ['sardarji', 'paaji', 'paji', 'tesu', 'sardar ji'] }, { id: 'p', name: 'Pratyush' }, { id: 'h', name: 'Hamza' }];
  const q = (t) => B.parseQuick(t, M4, 'a');
  const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } };
  ok(q('paaji paid 1200 dinner').paid_by === 's', 'nickname payer');
  ok(q('tesu ne 500 diye hamza ko').paid_by === 's' && q('tesu ne 500 diye hamza ko').to === 'h', 'hinglish nickname');
  ok(q('sardar ji paid 300 chai').paid_by === 's', 'two-word nickname');
  ok(q('satkr paid 500 petrol').paid_by === 's' && q('satkr paid 500 petrol').doubts.length === 0, 'clear typo fixed silently');
  ok(q('prateek paid 500 petrol').doubts.length === 1 && q('prateek paid 500 petrol').doubts[0].candidates[0].name === 'Pratyush', 'unclear typo is asked, not guessed');
  ok(q('dinner 1200 hotel').doubts.length === 0, 'ordinary words never asked');
  console.log('nicknames and doubts checked');
}

// "600 was paid, 120 each" must never become two entries (bot reply corrections are covered by the bot mock tests)
{
  const M5 = [{ id: 'a', name: 'Ajeesh' }, { id: 's', name: 'Satkar' }];
  const r = B.parseQuick('600 was paid', M5, 'a');
  if (r.title && /was|paid/.test(r.title)) { console.error('FAIL junk title', r.title); process.exit(1); }
  console.log('reply text not mistaken for an entry checked');
}
