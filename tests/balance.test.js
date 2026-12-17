// Run: node tests/balance.test.js
const assert = require('assert');
const B = require('../balance.js');
let n = 0; const t = (name, fn) => { fn(); n++; };

const ids = ['a', 'b', 'c', 'd', 'e'];
const sum = (xs) => xs.reduce((x, y) => x + y, 0);

t('equal split is exact', () => {
  assert.deepStrictEqual(B.splitEqual(100, ['x', 'y', 'z']).map((s) => s.share), [34, 33, 33]);
  assert.strictEqual(sum(B.splitEqual(100001, ids).map((s) => s.share)), 100001);
});

t('weighted split', () => {
  const sp = B.splitWeighted(100000, ['a', 'b', 'c'], { a: 2, b: 1, c: 1 });
  assert.deepStrictEqual(sp.map((s) => s.share), [50000, 25000, 25000]);
  const sp2 = B.splitWeighted(100, ['a', 'b', 'c'], { a: 1, b: 1, c: 1 });
  assert.strictEqual(sum(sp2.map((s) => s.share)), 100);
  const sp3 = B.splitWeighted(1000, ['a', 'b'], { a: 1.5, b: 0 });
  assert.deepStrictEqual(sp3.map((s) => s.share), [1000, 0]);
  assert.strictEqual(B.splitWeighted(1000, ['a'], { a: 0 }), null);
});

t('scenario matches database test numbers', () => {
  const E = [
    { kind: 'expense', amount: 300000, paid_by: 'a', splits: B.splitEqual(300000, ['a', 'b', 'c', 'd']) },
    { kind: 'expense', amount: 100000, paid_by: 'b', splits: [{ member_id: 'a', share: 20000 }, { member_id: 'c', share: 80000 }] },
    { kind: 'refund', amount: 40000, paid_by: 'a', splits: [{ member_id: 'a', share: 20000 }, { member_id: 'b', share: 20000 }] },
    { kind: 'settlement', amount: 50000, paid_by: 'c', splits: [{ member_id: 'a', share: 50000 }] },
    { kind: 'expense', amount: 99999, paid_by: 'd', splits: [{ member_id: 'a', share: 99999 }], deleted_at: '2026-01-01' },
  ];
  const net = B.computeNet(E);
  assert.deepStrictEqual(net, { a: 135000, b: 45000, c: -105000, d: -75000 });
  const st = B.stats(E);
  assert.strictEqual(st.total, 300000 + 100000 - 40000);
  assert.strictEqual(st.paid.a, 300000 - 40000);
  assert.strictEqual(st.share.a, 75000 + 20000 - 20000);
  assert.strictEqual(st.sent.c, 50000);
  assert.strictEqual(st.received.a, 50000);
  // paid - share + sent - received == net, for everyone
  for (const m of ['a', 'b', 'c', 'd']) {
    assert.strictEqual((st.paid[m] || 0) - (st.share[m] || 0) + (st.sent[m] || 0) - (st.received[m] || 0), net[m], m);
  }
  assert.deepStrictEqual(B.impact(E[0], 'a'), { value: 225000, involved: true });
  assert.deepStrictEqual(B.impact(E[2], 'b'), { value: 20000, involved: true });
  assert.deepStrictEqual(B.impact(E[1], 'd'), { value: 0, involved: false });
});

t('random trips: nets sum to zero and the settle-up plan clears everything', () => {
  let seed = 42; const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  for (let trip = 0; trip < 2000; trip++) {
    const E = [];
    for (let i = 0; i < 1 + rnd(40); i++) {
      const kind = ['expense', 'expense', 'expense', 'refund', 'settlement'][rnd(5)];
      const amount = 1 + rnd(5000000);
      const payer = ids[rnd(5)];
      let splits;
      if (kind === 'settlement') splits = [{ member_id: ids.filter((x) => x !== payer)[rnd(4)], share: amount }];
      else {
        const sel = ids.filter(() => rnd(3) > 0); if (!sel.length) sel.push(ids[0]);
        splits = rnd(2) ? B.splitEqual(amount, sel) : B.splitWeighted(amount, sel, Object.fromEntries(sel.map((s) => [s, 1 + rnd(4)])));
      }
      assert.strictEqual(sum(splits.map((s) => s.share)), amount);
      E.push({ kind, amount, paid_by: payer, splits, deleted_at: rnd(10) === 0 ? 'x' : null });
    }
    const net = B.computeNet(E);
    assert.strictEqual(sum(Object.values(net)), 0);
    const plan = B.simplify(net);
    assert(plan.length <= 4, 'at most n-1 payments');
    const after = { ...net };
    for (const p of plan) { assert(p.amount > 0); after[p.from] += p.amount; after[p.to] -= p.amount; }
    assert(Object.values(after).every((v) => v === 0));
  }
});

t('amount parsing', () => {
  assert.strictEqual(B.parseAmount('1200'), 120000);
  assert.strictEqual(B.parseAmount('1,200.5'), 120050);
  assert.strictEqual(B.parseAmount('₹ 99.99'), 9999);
  assert.strictEqual(B.parseAmount('1200+350.5+.5'), 155100);
  assert.strictEqual(B.parseAmount('.75'), 75);
  for (const bad of ['', 'abc', '1.234', '-5', '12+', '1..2', '.', '+']) assert(Number.isNaN(B.parseAmount(bad)), bad);
});

console.log(`balance tests: ${n} groups passed`);
