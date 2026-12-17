const B = require('../balance.js');
const M = ['Ajeesh','Satkar','Pratyush','Aditya','Hamza'].map((n) => ({ id: n[0] + n[1], name: n }));
const me = 'Aj';
const cases = [
 ['Satkar paid 1200 for dinner', { kind:'expense', amount:120000, paid_by:'Sa', among:'Aj,Sa,Pr,Ad,Ha', category:'food', title:'Dinner' }],
 ['hamza paid 600 cab for me and aditya', { kind:'expense', paid_by:'Ha', among:'Aj,Ad', category:'travel', title:'Cab' }],
 ['800 petrol by pratyush except hamza', { paid_by:'Pr', among:'Aj,Sa,Pr,Ad', category:'fuel', amount:80000 }],
 ['aditya paid satkar 500 cash', { kind:'settlement', paid_by:'Ad', to:'Sa', method:'cash' }],
 ['I gave Hamza 300', { kind:'settlement', paid_by:'Aj', to:'Ha' }],
 ['refund 400 train for me, satkar', { kind:'refund', paid_by:'Aj', among:'Aj,Sa', category:'travel' }],
 ['paid 2.5k hotel kaza', { amount:250000, paid_by:'Aj', category:'stay', title:'Hotel kaza' }],
 ['Pratyush paid ₹1,450 momos and chai split between satkar pratyush', { amount:145000, among:'Sa,Pr', category:'food' }],
 ['beer 900 satkar paid upi', { paid_by:'Sa', method:'upi', category:'drinks', amount:90000 }],
];
let bad = 0;
for (const [s, exp] of cases) { const r = B.parseQuick(s, M, me); const got = { ...r, among: r.among && r.among.join(',') };
  for (const k in exp) if (got[k] !== exp[k]) { bad++; console.log('FAIL', JSON.stringify(s), k, 'got', got[k], 'want', exp[k]); } }
console.log(bad ? bad + ' failures' : 'quick-add: all ' + cases.length + ' cases pass');
