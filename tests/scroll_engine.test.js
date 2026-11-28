"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  parseNumericValue,
  computeOverlapSwipeCoords,
  extractVisibleRows,
  scrollToTop,
  scanScrollList,
  applyScrollInputs
} = require("../src/primitives/scroll_engine");

const ITEM_RULE = {
  fields: {
    name: { id: "tv_name" },
    dept: { id: "tv_dept" },
    balance: { id: "tv_balance" }
  },
  keyFields: ["name", "dept"],
  valueField: "balance",
  inputSelector: { id: "et_amount" }
};

/**
 * Virtual RecyclerView simulator for deterministic scroll testing.
 * - Generates fresh node objects on every dump (testing stale-node safety)
 * - Marks old node objects as stale once scrolled
 */
function createVirtualListEnv(participants, opts) {
  const options = opts || {};
  const pageSize = options.pageSize || 4;
  const scrollStep = options.scrollStep || 2;
  const nativeScrollEnabled = options.nativeScrollEnabled !== undefined ? options.nativeScrollEnabled : true;
  const startOffset = options.startOffset || 0;
  const overrideTotalDisplay = options.overrideTotalDisplay !== undefined ? options.overrideTotalDisplay : null;

  let offset = startOffset;
  let clock = 1000;
  let generation = 0;
  let staleAccessCount = 0;
  const swipeCalls = [];
  const inputState = {};

  function maxOffset() {
    return Math.max(0, participants.length - pageSize);
  }

  function moveForward() {
    const prev = offset;
    offset = Math.min(maxOffset(), offset + scrollStep);
    if (offset !== prev) {
      generation += 1;
    }
    return offset !== prev;
  }

  function moveBackward() {
    const prev = offset;
    offset = Math.max(0, offset - scrollStep);
    if (offset !== prev) {
      generation += 1;
    }
    return offset !== prev;
  }

  function buildCurrentWindow() {
    const myGen = generation;
    const visible = participants.slice(offset, offset + pageSize);
    const rowNodes = visible.map((p, idx) => {
      const top = 200 + idx * 200;
      const bottom = top + 180;
      const compKey = `${p.name}::${p.dept}`;

      return {
        packageName: "com.example.meal",
        className: "android.widget.LinearLayout",
        bounds: [0, top, 1080, bottom],
        children: [
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/tv_name",
            text: p.name,
            bounds: [20, top + 10, 260, top + 70]
          },
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/tv_dept",
            text: p.dept,
            bounds: [20, top + 80, 260, top + 140]
          },
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/tv_balance",
            text: `${p.balance.toLocaleString("en-US")}원`,
            bounds: [300, top + 40, 620, top + 110]
          },
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/et_amount",
            text: inputState[compKey] !== undefined ? String(inputState[compKey]) : "",
            editable: true,
            bounds: [660, top + 30, 1040, top + 130],
            performAction: () => true,
            setText: (val) => {
              if (myGen !== generation) {
                staleAccessCount += 1;
                return false;
              }
              inputState[compKey] = val;
              return true;
            }
          }
        ]
      };
    });

    const sumInputs = Object.keys(inputState).reduce(
      (acc, k) => acc + (Number(inputState[k]) || 0),
      0
    );
    const totalText =
      overrideTotalDisplay !== null
        ? `총 입력 합계: ${overrideTotalDisplay}원`
        : `총 입력 합계: ${sumInputs.toLocaleString("en-US")}원`;

    const recyclerContainer = {
      packageName: "com.example.meal",
      id: "com.example.meal:id/rv_participants",
      className: "androidx.recyclerview.widget.RecyclerView",
      scrollable: true,
      bounds: [0, 200, 1080, 1400],
      scrollForward: () => (nativeScrollEnabled ? moveForward() : false),
      scrollBackward: () => (nativeScrollEnabled ? moveBackward() : false),
      children: rowNodes
    };

    return {
      packageName: "com.example.meal",
      className: "android.widget.FrameLayout",
      bounds: [0, 0, 1080, 2400],
      children: [
        recyclerContainer,
        {
          packageName: "com.example.meal",
          id: "com.example.meal:id/tv_total_sum",
          text: totalText,
          bounds: [0, 1500, 1080, 1620]
        }
      ]
    };
  }

  const adapter = createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
    },
    getWindows: () => [buildCurrentWindow()],
    swipe: (x1, y1, x2, y2, dur) => {
      swipeCalls.push({ x1, y1, x2, y2, dur });
      if (y1 > y2) {
        moveForward();
      } else {
        moveBackward();
      }
      return true;
    },
    back: () => true
  });

  return {
    adapter,
    inputState,
    swipeCalls,
    getStaleAccessCount: () => staleAccessCount,
    getOffset: () => offset
  };
}

function makeTwelveParticipants() {
  return [
    { name: "김철수", dept: "개발팀", balance: 15000 },
    { name: "김철수", dept: "디자인팀", balance: 8000 }, // Same name, different dept!
    { name: "이영희", dept: "기획팀", balance: 12000 },
    { name: "박민수", dept: "개발팀", balance: 9500 },
    { name: "정수진", dept: "마케팅팀", balance: 11000 },
    { name: "최동현", dept: "인사팀", balance: 7500 },
    { name: "한지민", dept: "재무팀", balance: 14000 },
    { name: "오세훈", dept: "개발팀", balance: 6000 },
    { name: "윤서연", dept: "디자인팀", balance: 13500 },
    { name: "강민호", dept: "기획팀", balance: 10000 },
    { name: "임하늘", dept: "보안팀", balance: 16000 },
    { name: "서지우", dept: "운영팀", balance: 8500 }
  ];
}

test("parseNumericValue and computeOverlapSwipeCoords parse numbers and 70%->30% overlap coords", () => {
  assert.equal(parseNumericValue("15,000원"), 15000);
  assert.equal(parseNumericValue("잔액: -2,500원"), -2500);
  assert.equal(parseNumericValue("없음"), null);

  assert.deepEqual(computeOverlapSwipeCoords([0, 200, 1000, 1200], "forward"), {
    x1: 500,
    y1: 900,
    x2: 500,
    y2: 500
  });
  assert.deepEqual(computeOverlapSwipeCoords([0, 200, 1000, 1200], "backward"), {
    x1: 500,
    y1: 500,
    x2: 500,
    y2: 900
  });
});

test("scanScrollList collects all 12 participants with deduplication and distinguishes same-name users via composite key", () => {
  const participants = makeTwelveParticipants();
  const env = createVirtualListEnv(participants, { pageSize: 4, scrollStep: 2 });

  const res = scanScrollList(env.adapter, {
    containerSelector: { id: "rv_participants" },
    itemRule: ITEM_RULE,
    settleOptions: { intervalMs: 10, timeoutMs: 200 }
  });

  assert.equal(res.reachedEnd, true);
  assert.equal(res.orderedKeys.length, 12);
  assert.equal(res.items["김철수::개발팀"].value, 15000);
  assert.equal(res.items["김철수::디자인팀"].value, 8000);
  assert.equal(res.items["서지우::운영팀"].value, 8500);
});

test("scanScrollList throws KEY_COLLISION when duplicate composite key appears on same screen", () => {
  const dupParticipants = [
    { name: "김철수", dept: "개발팀", balance: 15000 },
    { name: "김철수", dept: "개발팀", balance: 9000 }
  ];
  const env = createVirtualListEnv(dupParticipants, { pageSize: 4 });

  assert.throws(
    () =>
      scanScrollList(env.adapter, {
        containerSelector: { id: "rv_participants" },
        itemRule: ITEM_RULE,
        onKeyCollision: "error"
      }),
    (err) => err && err.code === "KEY_COLLISION"
  );
});

test("scanScrollList falls back to 70%->30% overlap swipe when native scrollForward fails", () => {
  const participants = makeTwelveParticipants().slice(0, 8);
  const env = createVirtualListEnv(participants, {
    pageSize: 4,
    scrollStep: 2,
    nativeScrollEnabled: false
  });

  const res = scanScrollList(env.adapter, {
    containerSelector: { id: "rv_participants" },
    itemRule: ITEM_RULE,
    settleOptions: { intervalMs: 10, timeoutMs: 200 }
  });

  assert.equal(res.orderedKeys.length, 8);
  assert.ok(env.swipeCalls.length >= 2);
  // Container bounds are [0, 200, 1080, 1400] -> height=1200 -> 70%=1040, 30%=560
  assert.equal(env.swipeCalls[0].y1, 1040);
  assert.equal(env.swipeCalls[0].y2, 560);
});

test("scrollToTop aligns list from mid-scroll back to offset 0", () => {
  const participants = makeTwelveParticipants();
  const env = createVirtualListEnv(participants, { startOffset: 6, pageSize: 4, scrollStep: 2 });

  const topRes = scrollToTop(
    env.adapter,
    { id: "rv_participants" },
    ITEM_RULE,
    { settleOptions: { intervalMs: 10, timeoutMs: 200 } }
  );

  assert.equal(topRes.reachedTop, true);
  assert.equal(env.getOffset(), 0);
});

test("scanScrollList performs reverse complementary scan when starting mid-list with targetKeys", () => {
  const participants = makeTwelveParticipants().slice(0, 8);
  const env = createVirtualListEnv(participants, { startOffset: 4, pageSize: 4, scrollStep: 2 });

  const res = scanScrollList(env.adapter, {
    containerSelector: { id: "rv_participants" },
    itemRule: ITEM_RULE,
    scrollToTop: false,
    targetKeys: ["김철수::개발팀", "오세훈::개발팀"],
    settleOptions: { intervalMs: 10, timeoutMs: 200 }
  });

  assert.deepEqual(res.missingKeys, []);
  assert.equal(res.items["김철수::개발팀"].value, 15000);
  assert.equal(res.items["오세훈::개발팀"].value, 6000);
});

test("applyScrollInputs fills all visible and scrolled targets with zero stale node access and verifies total sum", () => {
  const participants = makeTwelveParticipants().slice(0, 8);
  const env = createVirtualListEnv(participants, { startOffset: 4, pageSize: 4, scrollStep: 2 });

  const dataMap = {
    "김철수::개발팀": 5000,
    "김철수::디자인팀": 2000,
    "이영희::기획팀": 3000,
    "오세훈::개발팀": 1000
  };

  const res = applyScrollInputs(env.adapter, {
    containerSelector: { id: "rv_participants" },
    itemRule: ITEM_RULE,
    dataMap: dataMap,
    initialDirection: "forward",
    totalSummarySelector: { id: "tv_total_sum" },
    expectedTotal: 11000,
    settleOptions: { intervalMs: 10, timeoutMs: 200 }
  });

  assert.equal(res.ok, true);
  assert.equal(res.appliedKeys.length, 4);
  assert.deepEqual(res.missingKeys, []);
  assert.equal(res.totalVerified, true);
  assert.equal(res.actualTotal, 11000);
  assert.equal(env.getStaleAccessCount(), 0);
});

test("applyScrollInputs fails totalVerified when app displayed sum mismatches expectedTotal", () => {
  const participants = makeTwelveParticipants().slice(0, 4);
  const env = createVirtualListEnv(participants, {
    pageSize: 4,
    overrideTotalDisplay: 9999
  });

  const res = applyScrollInputs(env.adapter, {
    containerSelector: { id: "rv_participants" },
    itemRule: ITEM_RULE,
    dataMap: { "김철수::개발팀": 5000 },
    totalSummarySelector: { id: "tv_total_sum" },
    expectedTotal: 5000,
    settleOptions: { intervalMs: 10, timeoutMs: 200 }
  });

  assert.equal(res.ok, false);
  assert.equal(res.totalVerified, false);
  assert.equal(res.actualTotal, 9999);
  assert.equal(res.expectedTotal, 5000);

  // Also test extractVisibleRows directly on empty dump
  assert.deepEqual(extractVisibleRows(null, { id: "rv" }, ITEM_RULE), []);
});
