"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  WHITELIST_OPERATIONS,
  waterFillEqualize,
  equalSplit,
  executeCompute
} = require("../src/primitives/compute_sandbox");

test("waterFillEqualize equalizes remaining balances for basic meal-ticket scenario", () => {
  const res = waterFillEqualize({
    balances: [15000, 12000, 8000, 5000],
    totalAmount: 10000,
    unit: 100
  });

  assert.equal(res.totalPaid, 10000);
  // Top 3 have [15000, 12000, 8000], draining 10000 brings them to ~8333 -> [6700, 3300, 0, 0] or [6600, 3400, 0, 0]
  // Exact: 15000-8333=6667 -> 6600, 12000-8333=3667 -> 3600? Wait: 15000+12000-10000=17000 -> 8500 each!
  // 15000-8500=6500, 12000-8500=3500, 8000 stays 8000, 5000 stays 5000!
  assert.deepEqual(res.payments, [6500, 3500, 0, 0]);
  assert.deepEqual(res.remainingBalances, [8500, 8500, 8000, 5000]);
});

test("waterFillEqualize handles T=0 and N=0 edge cases", () => {
  const resZeroT = waterFillEqualize({
    balances: [10000, 5000],
    totalAmount: 0,
    unit: 100
  });
  assert.deepEqual(resZeroT.payments, [0, 0]);
  assert.equal(resZeroT.totalPaid, 0);

  const resEmptyZero = waterFillEqualize({ balances: [], totalAmount: 0 });
  assert.deepEqual(resEmptyZero.payments, []);
  assert.equal(resEmptyZero.totalPaid, 0);

  assert.throws(
    () => waterFillEqualize({ balances: [], totalAmount: 100 }),
    (err) => err && err.code === "EMPTY_PARTICIPANTS"
  );
});

test("waterFillEqualize throws INSUFFICIENT_BALANCE when total exceeds sum of caps", () => {
  assert.throws(
    () =>
      waterFillEqualize({
        balances: [3000, 2000],
        totalAmount: 6000,
        unit: 100
      }),
    (err) => err && err.code === "INSUFFICIENT_BALANCE"
  );
});

test("waterFillEqualize handles full drain (sum(B) === T)", () => {
  const res = waterFillEqualize({
    balances: [4500, 3200, 2300],
    totalAmount: 10000,
    unit: 100
  });
  assert.deepEqual(res.payments, [4500, 3200, 2300]);
  assert.deepEqual(res.remainingBalances, [0, 0, 0]);
  assert.equal(res.totalPaid, 10000);
});

test("waterFillEqualize handles T % U !== 0 across all 3 policies (error / fallback_unit_1 / assign_last)", () => {
  // 1. error (default)
  assert.throws(
    () =>
      waterFillEqualize({
        balances: [1000, 1000],
        totalAmount: 350,
        unit: 100,
        unitRemainderPolicy: "error"
      }),
    (err) => err && err.code === "UNIT_REMAINDER_ERROR"
  );

  // 2. fallback_unit_1
  const resFallback = waterFillEqualize({
    balances: [1000, 1000],
    totalAmount: 350,
    unit: 100,
    unitRemainderPolicy: "fallback_unit_1"
  });
  assert.equal(resFallback.unitUsed, 1);
  assert.deepEqual(resFallback.payments, [175, 175]);
  assert.equal(resFallback.totalPaid, 350);

  // 3. assign_last
  const resAssign = waterFillEqualize({
    balances: [1000, 1000],
    totalAmount: 350,
    unit: 100,
    unitRemainderPolicy: "assign_last"
  });
  assert.equal(resAssign.totalPaid, 350);
  // 300 in 100-unit -> [200, 100] (remaining [800, 900]), then 50 assigned to largest remaining -> [200, 150]
  assert.deepEqual(resAssign.payments, [200, 150]);
  assert.deepEqual(resAssign.remainingBalances, [800, 850]);
});

test("waterFillEqualize handles unit cap insufficiency (B=[150,150], T=300, U=100)", () => {
  assert.throws(
    () =>
      waterFillEqualize({
        balances: [150, 150],
        totalAmount: 300,
        unit: 100,
        unitRemainderPolicy: "error"
      }),
    (err) => err && err.code === "UNIT_CAP_INSUFFICIENT"
  );

  const resFallback = waterFillEqualize({
    balances: [150, 150],
    totalAmount: 300,
    unit: 100,
    unitRemainderPolicy: "fallback_unit_1"
  });
  assert.deepEqual(resFallback.payments, [150, 150]);
  assert.equal(resFallback.unitUsed, 1);

  const resAssign = waterFillEqualize({
    balances: [150, 150],
    totalAmount: 300,
    unit: 100,
    unitRemainderPolicy: "assign_last"
  });
  assert.deepEqual(resAssign.payments, [150, 150]);
  assert.equal(resAssign.totalPaid, 300);
});

test("waterFillEqualize strictly enforces P_i + U <= C_i during remainder distribution", () => {
  // T=2100: optimal water level L=50 -> [200, 1000, 900] (remaining [50, 0, 100])
  const res2100 = waterFillEqualize({
    balances: [250, 1000, 1000],
    totalAmount: 2100,
    unit: 100,
    unitRemainderPolicy: "error"
  });
  assert.equal(res2100.totalPaid, 2100);
  assert.deepEqual(res2100.payments, [200, 1000, 900]);
  assert.deepEqual(res2100.remainingBalances, [50, 0, 100]);

  // T=2200: User 0 still has remaining 50 (>0) after 200, but 200+100=300 > 250 so MUST NOT receive +100
  const res2200 = waterFillEqualize({
    balances: [250, 1000, 1000],
    totalAmount: 2200,
    unit: 100,
    unitRemainderPolicy: "error"
  });
  assert.equal(res2200.totalPaid, 2200);
  assert.deepEqual(res2200.payments, [200, 1000, 1000]);
  assert.deepEqual(res2200.remainingBalances, [50, 0, 0]);
});

test("waterFillEqualize enforces minPay and maxPayPerUser constraints", () => {
  const res = waterFillEqualize({
    balances: [20000, 10000, 8000],
    totalAmount: 12000,
    unit: 100,
    minPay: 2000,
    maxPayPerUser: 6000
  });

  assert.equal(res.totalPaid, 12000);
  for (let i = 0; i < res.payments.length; i += 1) {
    assert.ok(res.payments[i] >= 2000);
    assert.ok(res.payments[i] <= 6000);
  }
  // User 0 capped at 6000 -> remaining 6000 split between User 1 (10000) & User 2 (8000) => 4000 & 2000!
  assert.deepEqual(res.payments, [6000, 4000, 2000]);
});

test("waterFillEqualize applies deterministic tie-break (remaining desc -> original balance desc -> index asc)", () => {
  const res1 = waterFillEqualize({
    balances: [1000, 1000, 1000],
    totalAmount: 100,
    unit: 100
  });
  const res2 = waterFillEqualize({
    balances: [1000, 1000, 1000],
    totalAmount: 100,
    unit: 100
  });
  assert.deepEqual(res1.payments, [100, 0, 0]);
  assert.deepEqual(res1.payments, res2.payments);

  // Keyed map input returns paymentMap matching keys
  const keyed = waterFillEqualize({
    balances: { "김철수::개발팀": 10000, "이영희::기획팀": 6000 },
    totalAmount: 5000,
    unit: 100
  });
  assert.equal(keyed.paymentMap["김철수::개발팀"], 4500);
  assert.equal(keyed.paymentMap["이영희::기획팀"], 500);
});

test("equalSplit and executeCompute whitelist enforcement work properly", () => {
  assert.ok(WHITELIST_OPERATIONS.includes("water_fill_equalize"));
  assert.ok(WHITELIST_OPERATIONS.includes("equal_split"));
  assert.ok(WHITELIST_OPERATIONS.includes("sum"));
  assert.ok(WHITELIST_OPERATIONS.includes("diff"));

  const split = equalSplit({
    totalAmount: 10000,
    participants: ["A", "B", "C"],
    unit: 100,
    unitRemainderPolicy: "error"
  });
  assert.deepEqual(split.payments, [3400, 3300, 3300]);
  assert.equal(split.paymentMap.A, 3400);

  const sumRes = executeCompute({
    expressionType: "sum",
    params: { values: [1000, 2500, 3500] }
  });
  assert.equal(sumRes.result, 7000);

  const diffRes = executeCompute({
    expressionType: "diff",
    params: { a: 15000, b: 6500 }
  });
  assert.equal(diffRes.result, 8500);

  // Reject any non-whitelisted / arbitrary expression
  assert.throws(
    () =>
      executeCompute({
        expressionType: "js_eval",
        params: { code: "1 + 1" }
      }),
    (err) => err && err.code === "UNSUPPORTED_OPERATION"
  );
});

test("waterFillEqualize assign_last + minPay > 0 + U > 1 falls back cleanly to 1-unit equalization when sumUFloors > floorMultiple(T, U)", () => {
  const res = waterFillEqualize({
    balances: [500, 500],
    totalAmount: 350,
    unit: 100,
    minPay: 150,
    unitRemainderPolicy: "assign_last"
  });

  assert.equal(res.totalPaid, 350);
  assert.equal(res.unitUsed, 1);
  assert.deepEqual(res.payments, [175, 175]);
  assert.deepEqual(res.remainingBalances, [325, 325]);
});

