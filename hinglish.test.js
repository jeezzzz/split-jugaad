const B = require('./balance.js');
const M = ['Ajeesh','Satkar','Pratyush','Aditya','Hamza'].map((n) => ({ id: n[0] + n[1], name: n }));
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
// multi-payer
{ const t = (s, me, exp) => { const r = B.parseQuick(s, M, me); const g = { paid_by: r.paid_by, to: r.to, also: (r.also || []).join(','), kind: r.kind };
    for (const k in exp) if (g[k] !== exp[k]) { console.log('FAIL', s, me, k, g[k], exp[k]); process.exitCode = 1; } };
  t('Ajeesh and Satkar paid me 100 each', 'Sa', { paid_by: 'Aj', to: 'Sa', also: '', kind: 'settlement' });
  t('Satkar and Hamza paid me 100 each', 'Aj', { paid_by: 'Sa', to: 'Aj', also: 'Ha', kind: 'settlement' });
  t('Satkar aur Hamza ne mujhe 100 100 diye', 'Aj', { paid_by: 'Sa', to: 'Aj', also: 'Ha', kind: 'settlement' });
  console.log('multi-payer checked'); }
