"use strict";

/**
 * Whitelist-only Computation Sandbox
 * - Strictly forbids dynamic code execution; only registered expressionTypes run.
 * - Implements exact integer O(N log N) event-sweep Water-filling equalization
 *   with zero floating-point binary search.
 */

const WHITELIST_OPERATIONS = [
  "water_fill_equalize",
  "equal_split",
  "sum",
  "diff"
];

function ComputeError(code, message, details) {
  const err = new Error(message || code);
  err.name = "ComputeError";
  err.code = code || "COMPUTE_ERROR";
  if (details !== undefined) {
    err.details = details;
  }
  return err;
}

function isSafeInt(val) {
  return (
    typeof val === "number" &&
    isFinite(val) &&
    Math.floor(val) === val &&
    Math.abs(val) <= 9007199254740991
  );
}

function normalizeParticipants(balancesInput) {
  const list = [];
  let isKeyed = false;

  if (Array.isArray(balancesInput)) {
    for (let i = 0; i < balancesInput.length; i += 1) {
      const item = balancesInput[i];
      if (typeof item === "number") {
        list.push({ index: i, key: null, balance: item });
      } else if (item && typeof item === "object") {
        isKeyed = true;
        const key =
          item.key !== undefined
            ? String(item.key)
            : item.id !== undefined
              ? String(item.id)
              : item.name !== undefined
                ? String(item.name)
                : String(i);
        list.push({ index: i, key: key, balance: item.balance });
      } else {
        throw ComputeError("INVALID_INPUT", `Invalid balance entry at index ${i}`);
      }
    }
  } else if (balancesInput && typeof balancesInput === "object") {
    isKeyed = true;
    const keys = Object.keys(balancesInput);
    for (let j = 0; j < keys.length; j += 1) {
      list.push({ index: j, key: keys[j], balance: balancesInput[keys[j]] });
    }
  } else {
    throw ComputeError("INVALID_INPUT", "balances must be an array or map object");
  }

  return { list: list, isKeyed: isKeyed };
}

function ceilMultiple(value, unit) {
  if (unit <= 1) {
    return value;
  }
  const rem = value % unit;
  return rem === 0 ? value : value + (unit - rem);
}

function floorMultiple(value, unit) {
  if (unit <= 1) {
    return value;
  }
  return Math.floor(value / unit) * unit;
}

/**
 * Exact integer O(N log N) event sweep to find integer water level L_q
 * such that sum_i clamp(B_i - L, F_i, C_i) crosses targetSum.
 */
function findIntegerWaterLevel(balances, floors, caps, targetSum) {
  const n = balances.length;
  let minPossible = 0;
  let maxHi = -Infinity;
  let minLo = Infinity;
  const events = [];

  for (let i = 0; i < n; i += 1) {
    const f = floors[i];
    const c = caps[i];
    minPossible += f;
    if (c > f) {
      const hi = balances[i] - f;
      const lo = balances[i] - c;
      if (hi > maxHi) {
        maxHi = hi;
      }
      if (lo < minLo) {
        minLo = lo;
      }
      events.push({ level: hi, delta: 1 });
      events.push({ level: lo, delta: -1 });
    }
  }

  if (targetSum <= minPossible || events.length === 0) {
    return maxHi === -Infinity ? 0 : maxHi;
  }

  // Sort events by level descending
  events.sort(function (a, b) {
    return b.level - a.level;
  });

  let currentSum = minPossible;
  let activeCount = 0;
  let idx = 0;

  while (idx < events.length) {
    const currLevel = events[idx].level;
    while (idx < events.length && events[idx].level === currLevel) {
      activeCount += events[idx].delta;
      idx += 1;
    }

    if (idx >= events.length) {
      return currLevel;
    }

    const nextLevel = events[idx].level;
    const span = currLevel - nextLevel;

    if (activeCount > 0 && span > 0) {
      const maxGain = activeCount * span;
      if (currentSum + maxGain >= targetSum) {
        const needed = targetSum - currentSum;
        const drop = Math.floor(needed / activeCount);
        return currLevel - drop;
      }
      currentSum += maxGain;
    }
  }

  return minLo === Infinity ? 0 : minLo;
}

function compareRemainderCandidate(a, b) {
  // 1. Larger post-payment remaining balance first
  if (b.remaining !== a.remaining) {
    return b.remaining - a.remaining;
  }
  // 2. Larger original balance first
  if (b.balance !== a.balance) {
    return b.balance - a.balance;
  }
  // 3. Earlier original input index first
  return a.index - b.index;
}

function compareReduceCandidate(a, b) {
  // Opposite of remainder candidate: smaller remaining balance first
  if (a.remaining !== b.remaining) {
    return a.remaining - b.remaining;
  }
  if (a.balance !== b.balance) {
    return a.balance - b.balance;
  }
  return b.index - a.index;
}

function solveUnitQuantized(balances, floors, caps, targetSum, unit) {
  const n = balances.length;
  const uFloors = [];
  const uCaps = [];

  for (let i = 0; i < n; i += 1) {
    uFloors.push(ceilMultiple(floors[i], unit));
    uCaps.push(floorMultiple(caps[i], unit));
  }

  const targetLevel = findIntegerWaterLevel(balances, uFloors, uCaps, targetSum);
  const payments = [];
  let sumPaid = 0;

  for (let j = 0; j < n; j += 1) {
    const rawPay = balances[j] - targetLevel;
    let clamped = rawPay;
    if (clamped < uFloors[j]) {
      clamped = uFloors[j];
    }
    if (clamped > uCaps[j]) {
      clamped = uCaps[j];
    }
    const quantized = Math.max(uFloors[j], Math.min(uCaps[j], floorMultiple(clamped, unit)));
    payments.push(quantized);
    sumPaid += quantized;
  }

  // Adjust downward if quantized sum exceeded targetSum
  while (sumPaid > targetSum) {
    let best = null;
    for (let r = 0; r < n; r += 1) {
      if (payments[r] - unit >= uFloors[r]) {
        const cand = {
          index: r,
          balance: balances[r],
          remaining: balances[r] - payments[r]
        };
        if (!best || compareReduceCandidate(cand, best) < 0) {
          best = cand;
        }
      }
    }
    if (!best) {
      break;
    }
    payments[best.index] -= unit;
    sumPaid -= unit;
  }

  // Distribute remaining U-chunks while strictly enforcing P_i + U <= uCaps[i] <= C_i
  while (targetSum - sumPaid >= unit) {
    let bestAdd = null;
    for (let k = 0; k < n; k += 1) {
      if (payments[k] + unit <= uCaps[k]) {
        const cand = {
          index: k,
          balance: balances[k],
          remaining: balances[k] - payments[k]
        };
        if (!bestAdd || compareRemainderCandidate(cand, bestAdd) < 0) {
          bestAdd = cand;
        }
      }
    }
    if (!bestAdd) {
      break;
    }
    payments[bestAdd.index] += unit;
    sumPaid += unit;
  }

  return {
    payments: payments,
    sumPaid: sumPaid,
    targetLevel: targetLevel
  };
}

function waterFillEqualize(input) {
  const opts = input || {};
  const normalized = normalizeParticipants(opts.balances);
  const participants = normalized.list;
  const n = participants.length;

  const totalAmount =
    opts.totalAmount !== undefined
      ? opts.totalAmount
      : opts.total !== undefined
        ? opts.total
        : opts.T;
  const unit = opts.unit !== undefined ? opts.unit : opts.U !== undefined ? opts.U : 1;
  const minPay = opts.minPay !== undefined ? opts.minPay : 0;
  const maxPayPerUser =
    opts.maxPayPerUser !== undefined && opts.maxPayPerUser !== null ? opts.maxPayPerUser : null;
  const policy = opts.unitRemainderPolicy || "error";

  if (!isSafeInt(totalAmount) || totalAmount < 0) {
    throw ComputeError("INVALID_INPUT", "totalAmount must be a non-negative integer");
  }
  if (!isSafeInt(unit) || unit < 1) {
    throw ComputeError("INVALID_INPUT", "unit must be a positive integer");
  }
  if (!isSafeInt(minPay) || minPay < 0) {
    throw ComputeError("INVALID_INPUT", "minPay must be a non-negative integer");
  }
  if (maxPayPerUser !== null && (!isSafeInt(maxPayPerUser) || maxPayPerUser < 0)) {
    throw ComputeError("INVALID_INPUT", "maxPayPerUser must be null or a non-negative integer");
  }
  if (policy !== "error" && policy !== "fallback_unit_1" && policy !== "assign_last") {
    throw ComputeError("INVALID_INPUT", `Unsupported unitRemainderPolicy: ${policy}`);
  }

  if (n === 0) {
    if (totalAmount === 0) {
      return {
        payments: [],
        paymentMap: {},
        remainingBalances: [],
        totalPaid: 0,
        unitUsed: unit,
        targetLevel: 0
      };
    }
    throw ComputeError("EMPTY_PARTICIPANTS", "Cannot settle non-zero total with 0 participants");
  }

  const balances = [];
  const floors = [];
  const caps = [];
  let sumFloors = 0;
  let sumCaps = 0;

  for (let i = 0; i < n; i += 1) {
    const b = participants[i].balance;
    if (!isSafeInt(b) || b < 0) {
      throw ComputeError("INVALID_INPUT", `Balance at index ${i} must be a non-negative integer`);
    }
    const c = maxPayPerUser !== null ? Math.min(b, maxPayPerUser) : b;
    if (minPay > c) {
      throw ComputeError(
        "INVALID_CONSTRAINTS",
        `minPay (${minPay}) exceeds participant ${i} cap (${c})`
      );
    }
    balances.push(b);
    floors.push(minPay);
    caps.push(c);
    sumFloors += minPay;
    sumCaps += c;
  }

  if (sumFloors > totalAmount) {
    throw ComputeError(
      "MIN_PAY_EXCEEDS_TOTAL",
      `Sum of minPay (${sumFloors}) exceeds totalAmount (${totalAmount})`
    );
  }

  if (sumCaps < totalAmount) {
    throw ComputeError(
      "INSUFFICIENT_BALANCE",
      `Total payable cap (${sumCaps}) is less than totalAmount (${totalAmount})`,
      { totalCap: sumCaps, totalAmount: totalAmount }
    );
  }

  // Fast path: T === 0
  if (totalAmount === 0) {
    const zeroPayments = [];
    const paymentMap0 = {};
    for (let z = 0; z < n; z += 1) {
      zeroPayments.push(0);
      if (normalized.isKeyed && participants[z].key !== null) {
        paymentMap0[participants[z].key] = 0;
      }
    }
    return {
      payments: zeroPayments,
      paymentMap: paymentMap0,
      remainingBalances: balances.slice(),
      totalPaid: 0,
      unitUsed: unit,
      targetLevel: Math.max.apply(null, balances)
    };
  }

  // Check pure unit-U feasibility
  let sumUFloors = 0;
  let sumUCaps = 0;
  let unitIntervalsValid = true;
  for (let u = 0; u < n; u += 1) {
    const uf = ceilMultiple(floors[u], unit);
    const uc = floorMultiple(caps[u], unit);
    if (uf > uc) {
      unitIntervalsValid = false;
    }
    sumUFloors += uf;
    sumUCaps += uc;
  }

  const isDivisibleByUnit = totalAmount % unit === 0;
  const isPureUnitFeasible =
    isDivisibleByUnit &&
    unitIntervalsValid &&
    sumUFloors <= totalAmount &&
    sumUCaps >= totalAmount;

  let payments = [];
  let unitUsed = unit;
  let targetLevel = 0;

  if (isPureUnitFeasible) {
    const solved = solveUnitQuantized(balances, floors, caps, totalAmount, unit);
    payments = solved.payments;
    targetLevel = solved.targetLevel;
  } else if (policy === "error") {
    if (!isDivisibleByUnit) {
      throw ComputeError(
        "UNIT_REMAINDER_ERROR",
        `totalAmount (${totalAmount}) is not divisible by unit (${unit})`
      );
    }
    throw ComputeError(
      "UNIT_CAP_INSUFFICIENT",
      `Participants cannot satisfy totalAmount (${totalAmount}) in multiples of unit (${unit})`,
      { maxUnitTotal: sumUCaps, totalAmount: totalAmount, unit: unit }
    );
  } else if (policy === "fallback_unit_1") {
    unitUsed = 1;
    const solvedFallback = solveUnitQuantized(balances, floors, caps, totalAmount, 1);
    payments = solvedFallback.payments;
    targetLevel = solvedFallback.targetLevel;
  } else {
    // policy === "assign_last"
    // Step 1: Allocate as much as possible in multiples of unit U
    const flooredTotal = floorMultiple(totalAmount, unit);
    if (unitIntervalsValid && sumUFloors <= sumUCaps && sumUFloors <= flooredTotal) {
      const targetUnitPart = Math.max(
        sumUFloors,
        Math.min(flooredTotal, sumUCaps)
      );
      const solvedUnit = solveUnitQuantized(balances, floors, caps, targetUnitPart, unit);
      payments = solvedUnit.payments;
      targetLevel = solvedUnit.targetLevel;
    } else {
      // No feasible U-multiple base satisfies floors & flooredTotal:
      // equalize at 1-unit precision so both equalization and sum invariants hold.
      unitUsed = 1;
      const solvedExact = solveUnitQuantized(balances, floors, caps, totalAmount, 1);
      payments = solvedExact.payments;
      targetLevel = solvedExact.targetLevel;
    }

    // Step 2: Assign remaining difference in 1-unit precision respecting P_i <= C_i
    let paidSoFar = 0;
    for (let p = 0; p < n; p += 1) {
      paidSoFar += payments[p];
    }
    let remainder = totalAmount - paidSoFar;

    if (remainder > 0) {
      const candidates = [];
      for (let cIdx = 0; cIdx < n; cIdx += 1) {
        if (payments[cIdx] < caps[cIdx]) {
          candidates.push({
            index: cIdx,
            balance: balances[cIdx],
            remaining: balances[cIdx] - payments[cIdx]
          });
        }
      }
      candidates.sort(compareRemainderCandidate);

      for (let m = 0; m < candidates.length && remainder > 0; m += 1) {
        const idx = candidates[m].index;
        const headroom = caps[idx] - payments[idx];
        const add = Math.min(remainder, headroom);
        payments[idx] += add;
        remainder -= add;
      }
    }
  }

  // Final strict invariant verification
  let finalSum = 0;
  const remainingBalances = [];
  const paymentMap = {};

  for (let v = 0; v < n; v += 1) {
    const pay = payments[v];
    if (!isSafeInt(pay) || pay < floors[v] || pay > caps[v] || caps[v] > balances[v]) {
      throw ComputeError(
        "INVARIANT_VIOLATION",
        `Payment invariant violated at index ${v}: pay=${pay}, floor=${floors[v]}, cap=${caps[v]}, balance=${balances[v]}`
      );
    }
    finalSum += pay;
    remainingBalances.push(balances[v] - pay);
    if (normalized.isKeyed && participants[v].key !== null) {
      paymentMap[participants[v].key] = pay;
    }
  }

  if (finalSum !== totalAmount) {
    throw ComputeError(
      "INVARIANT_VIOLATION",
      `Sum invariant violated: sum(payments)=${finalSum} !== totalAmount=${totalAmount}`
    );
  }

  return {
    payments: payments,
    paymentMap: paymentMap,
    remainingBalances: remainingBalances,
    totalPaid: finalSum,
    unitUsed: unitUsed,
    targetLevel: targetLevel
  };
}

function equalSplit(input) {
  const opts = input || {};
  const totalAmount =
    opts.totalAmount !== undefined
      ? opts.totalAmount
      : opts.total !== undefined
        ? opts.total
        : opts.T;
  const unit = opts.unit !== undefined ? opts.unit : 1;
  const policy = opts.unitRemainderPolicy || "error";
  const keys = Array.isArray(opts.participants) ? opts.participants : null;
  const count = keys ? keys.length : opts.count;

  if (!isSafeInt(totalAmount) || totalAmount < 0) {
    throw ComputeError("INVALID_INPUT", "totalAmount must be a non-negative integer");
  }
  if (!isSafeInt(count) || count < 0) {
    throw ComputeError("INVALID_INPUT", "count must be a non-negative integer");
  }
  if (!isSafeInt(unit) || unit < 1) {
    throw ComputeError("INVALID_INPUT", "unit must be a positive integer");
  }
  if (count === 0) {
    if (totalAmount === 0) {
      return { payments: [], paymentMap: {}, totalPaid: 0, unitUsed: unit };
    }
    throw ComputeError("EMPTY_PARTICIPANTS", "Cannot split non-zero total among 0 participants");
  }

  let effectiveUnit = unit;
  let baseTotal = totalAmount;
  let tailRemainder = 0;

  if (totalAmount % unit !== 0) {
    if (policy === "error") {
      throw ComputeError(
        "UNIT_REMAINDER_ERROR",
        `totalAmount (${totalAmount}) is not divisible by unit (${unit})`
      );
    } else if (policy === "fallback_unit_1") {
      effectiveUnit = 1;
    } else if (policy === "assign_last") {
      baseTotal = floorMultiple(totalAmount, unit);
      tailRemainder = totalAmount - baseTotal;
    } else {
      throw ComputeError("INVALID_INPUT", `Unsupported unitRemainderPolicy: ${policy}`);
    }
  }

  const totalChunks = Math.floor(baseTotal / effectiveUnit);
  const baseChunks = Math.floor(totalChunks / count);
  const extraChunks = totalChunks % count;
  const payments = [];
  const paymentMap = {};
  let sum = 0;

  for (let i = 0; i < count; i += 1) {
    const pay = (baseChunks + (i < extraChunks ? 1 : 0)) * effectiveUnit;
    payments.push(pay);
    sum += pay;
  }

  if (tailRemainder > 0) {
    payments[count - 1] += tailRemainder;
    sum += tailRemainder;
  }

  if (keys) {
    for (let k = 0; k < keys.length; k += 1) {
      paymentMap[String(keys[k])] = payments[k];
    }
  }

  if (sum !== totalAmount) {
    throw ComputeError("INVARIANT_VIOLATION", "equalSplit sum invariant failed");
  }

  return {
    payments: payments,
    paymentMap: paymentMap,
    totalPaid: sum,
    unitUsed: effectiveUnit
  };
}

function executeCompute(spec) {
  if (!spec || typeof spec !== "object") {
    throw ComputeError("INVALID_INPUT", "Compute spec must be an object");
  }
  const op = String(spec.expressionType || "");
  if (WHITELIST_OPERATIONS.indexOf(op) === -1) {
    throw ComputeError("UNSUPPORTED_OPERATION", `Operation "${op}" is not in whitelist`);
  }

  const params = spec.params || {};
  const inputVars = spec.inputVars || {};

  if (op === "water_fill_equalize") {
    return waterFillEqualize({
      balances: params.balances !== undefined ? params.balances : inputVars.balances,
      totalAmount:
        params.totalAmount !== undefined
          ? params.totalAmount
          : inputVars.totalAmount !== undefined
            ? inputVars.totalAmount
            : params.total,
      unit: params.unit !== undefined ? params.unit : inputVars.unit,
      minPay: params.minPay !== undefined ? params.minPay : inputVars.minPay,
      maxPayPerUser:
        params.maxPayPerUser !== undefined ? params.maxPayPerUser : inputVars.maxPayPerUser,
      unitRemainderPolicy:
        params.unitRemainderPolicy !== undefined
          ? params.unitRemainderPolicy
          : inputVars.unitRemainderPolicy
    });
  }

  if (op === "equal_split") {
    return equalSplit({
      totalAmount:
        params.totalAmount !== undefined ? params.totalAmount : inputVars.totalAmount,
      count: params.count !== undefined ? params.count : inputVars.count,
      participants:
        params.participants !== undefined ? params.participants : inputVars.participants,
      unit: params.unit !== undefined ? params.unit : inputVars.unit,
      unitRemainderPolicy:
        params.unitRemainderPolicy !== undefined
          ? params.unitRemainderPolicy
          : inputVars.unitRemainderPolicy
    });
  }

  if (op === "sum") {
    const rawValues = params.values !== undefined ? params.values : inputVars.values;
    const values = Array.isArray(rawValues)
      ? rawValues
      : rawValues && typeof rawValues === "object"
        ? Object.keys(rawValues).map(function (k) {
            return rawValues[k];
          })
        : null;
    if (!values) {
      throw ComputeError("INVALID_INPUT", "sum requires an array or map of numbers");
    }
    let total = 0;
    for (let i = 0; i < values.length; i += 1) {
      const num = Number(values[i]);
      if (isNaN(num) || !isFinite(num)) {
        throw ComputeError("INVALID_INPUT", `Invalid numeric value at index ${i}`);
      }
      total += num;
    }
    return { result: total, count: values.length };
  }

  // op === "diff"
  const a = Number(params.a !== undefined ? params.a : inputVars.a);
  const b = Number(params.b !== undefined ? params.b : inputVars.b);
  if (isNaN(a) || !isFinite(a) || isNaN(b) || !isFinite(b)) {
    throw ComputeError("INVALID_INPUT", "diff requires finite numeric a and b");
  }
  return { result: a - b };
}

module.exports = {
  ComputeError: ComputeError,
  WHITELIST_OPERATIONS: WHITELIST_OPERATIONS,
  waterFillEqualize: waterFillEqualize,
  equalSplit: equalSplit,
  executeCompute: executeCompute
};
