"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const {
  matchesSelector,
  findMatchingNodes,
  areBoundsEqual,
  waitForScreenSettle,
  checkCondition,
  verifyPreCondition,
  verifyPostCondition
} = require("../src/primitives/waiter");

function createSequenceAdapter(frames) {
  let clock = 1000;
  let frameIndex = 0;

  return createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
    },
    getWindows: () => {
      const idx = frameIndex < frames.length ? frameIndex : frames.length - 1;
      frameIndex += 1;
      return [frames[idx]];
    }
  });
}

test("matchesSelector, findMatchingNodes, and areBoundsEqual work accurately", () => {
  const node = {
    nodeIndex: 2,
    id: "com.example.meal:id/btn_next",
    text: "다음 단계",
    desc: "진행",
    className: "Button",
    clickable: true,
    enabled: true,
    bounds: [100, 200, 500, 300]
  };

  assert.equal(matchesSelector(node, { id: "btn_next", clickable: true }), true);
  assert.equal(matchesSelector(node, { textContains: "다음" }), true);
  assert.equal(matchesSelector(node, { text: "이전" }), false);
  assert.equal(areBoundsEqual([100, 200, 500, 300], [100, 200, 500, 300]), true);
  assert.equal(areBoundsEqual([100, 200, 500, 300], [102, 200, 500, 300], 2), true);
  assert.equal(areBoundsEqual([100, 200, 500, 300], [105, 200, 500, 300], 2), false);

  const matched = findMatchingNodes({ nodes: [node] }, { id: "btn_next" });
  assert.equal(matched.length, 1);
  assert.equal(matched[0].nodeIndex, 2);
});

test("waitForScreenSettle waits through loading indicator and settles after 2 identical hashes", () => {
  const loadingFrame = {
    packageName: "com.example.meal",
    children: [
      { packageName: "com.example.meal", className: "android.widget.ProgressBar", visibleToUser: true }
    ]
  };
  const readyFrame = {
    packageName: "com.example.meal",
    children: [
      { packageName: "com.example.meal", text: "정산 화면", bounds: [0, 0, 500, 100] }
    ]
  };

  const adapter = createSequenceAdapter([loadingFrame, loadingFrame, readyFrame, readyFrame]);
  const res = waitForScreenSettle(adapter, {
    intervalMs: 100,
    timeoutMs: 2000
  });

  assert.equal(res.settled, true);
  assert.equal(res.reason, "screen_hash_stable");
  assert.equal(res.attempts, 4);
});

test("waitForScreenSettle early-exits on expectedSelector even while dynamic timer changes screenHash", () => {
  const makeTickingFrame = (sec, targetBounds) => ({
    packageName: "com.example.meal",
    children: [
      { packageName: "com.example.meal", text: `남은시간 00:${sec}`, bounds: [0, 0, 300, 60] },
      {
        packageName: "com.example.meal",
        id: "com.example.meal:id/btn_pay_ready",
        text: "입력 완료",
        clickable: true,
        bounds: targetBounds
      }
    ]
  });

  // Frame 1: target animating; Frame 2 & 3: target bounds stable while clock still ticks
  const adapter = createSequenceAdapter([
    makeTickingFrame("59", [100, 900, 900, 1000]),
    makeTickingFrame("58", [100, 800, 900, 900]),
    makeTickingFrame("57", [100, 800, 900, 900])
  ]);

  const res = waitForScreenSettle(adapter, {
    intervalMs: 100,
    timeoutMs: 5000,
    expectedSelector: { id: "btn_pay_ready" }
  });

  assert.equal(res.settled, true);
  assert.equal(res.reason, "expected_selector_stable");
  assert.equal(res.matchedNode.text, "입력 완료");
  assert.equal(res.attempts, 3);
});

test("waitForScreenSettle respects minSettleMs and timeoutMs", () => {
  const stableFrame = {
    packageName: "com.example.meal",
    children: [{ packageName: "com.example.meal", text: "고정 화면", bounds: [0, 0, 200, 50] }]
  };

  const adapterMin = createSequenceAdapter([stableFrame]);
  const minRes = waitForScreenSettle(adapterMin, {
    intervalMs: 100,
    minSettleMs: 300,
    timeoutMs: 2000
  });
  assert.equal(minRes.settled, true);
  assert.ok(minRes.elapsedMs >= 300);

  const loadingForever = {
    packageName: "com.example.meal",
    children: [{ packageName: "com.example.meal", className: "android.widget.ProgressBar" }]
  };
  const adapterTimeout = createSequenceAdapter([loadingForever]);
  const timeoutRes = waitForScreenSettle(adapterTimeout, {
    intervalMs: 100,
    timeoutMs: 250
  });
  assert.equal(timeoutRes.settled, false);
  assert.equal(timeoutRes.reason, "loading_timeout");
});

test("waitForScreenSettle throws CancellationError by default (throwOnCancel: true) and returns cancelled when false", () => {
  const frame = {
    packageName: "com.example.meal",
    children: [{ packageName: "com.example.meal", text: "로딩", className: "android.widget.ProgressBar" }]
  };

  // Default throwOnCancel: true
  const token1 = createCancellationToken();
  token1.cancel("user_stop");
  const adapter1 = createSequenceAdapter([frame]);

  assert.throws(
    () => {
      waitForScreenSettle(adapter1, { token: token1 });
    },
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );

  // Explicit throwOnCancel: false
  const token2 = createCancellationToken();
  token2.cancel("user_stop");
  const adapter2 = createSequenceAdapter([frame]);

  const res = waitForScreenSettle(adapter2, {
    token: token2,
    throwOnCancel: false
  });
  assert.equal(res.settled, false);
  assert.equal(res.reason, "cancelled");
});

test("checkCondition, verifyPreCondition, and verifyPostCondition validate expected screen state", () => {
  const frame = {
    packageName: "com.example.meal",
    children: [
      {
        packageName: "com.example.meal",
        id: "com.example.meal:id/total_sum",
        text: "합계: 32,000원",
        enabled: true,
        bounds: [0, 1500, 1080, 1600]
      }
    ]
  };

  const adapter = createSequenceAdapter([frame, frame]);
  const pre = verifyPreCondition(adapter, {
    selector: { id: "total_sum" },
    enabled: true,
    expectedText: "32,000원",
    operator: "contains"
  });
  assert.equal(pre.passed, true);

  const post = verifyPostCondition(
    adapter,
    {
      selector: { id: "total_sum" },
      expectedText: "합계: 32,000원"
    },
    { intervalMs: 50, timeoutMs: 500 }
  );
  assert.equal(post.passed, true);
  assert.equal(post.settleResult.settled, true);

  const absentCheck = checkCondition(pre.dump, {
    selector: { text: "오류 팝업" },
    exists: false
  });
  assert.equal(absentCheck.passed, true);
});

test("waitForScreenSettle normalizes InterruptedException thrown by sleep when token is cancelled", () => {
  const loadingFrame = {
    packageName: "com.example.meal",
    children: [{ packageName: "com.example.meal", className: "android.widget.ProgressBar" }]
  };

  // throwOnCancel: true -> throws CancellationError
  const token1 = createCancellationToken();
  const adapter1 = createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    now: () => 1000,
    getWindows: () => [loadingFrame],
    sleep: () => {
      token1.cancel("interrupted_stop");
      throw new Error("java.lang.InterruptedException");
    }
  });

  assert.throws(
    () => waitForScreenSettle(adapter1, { token: token1, intervalMs: 100, timeoutMs: 2000 }),
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );

  // throwOnCancel: false -> returns { settled: false, reason: "cancelled" }
  const token2 = createCancellationToken();
  const adapter2 = createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    now: () => 1000,
    getWindows: () => [loadingFrame],
    sleep: () => {
      token2.cancel("interrupted_stop");
      throw new Error("java.lang.InterruptedException");
    }
  });

  const res = waitForScreenSettle(adapter2, {
    token: token2,
    throwOnCancel: false,
    intervalMs: 100,
    timeoutMs: 2000
  });
  assert.equal(res.settled, false);
  assert.equal(res.reason, "cancelled");
});

test("findMatchingNodes supports bounds-only/icon selectors with proximity matching and closest-distance sorting", () => {
  const dump = {
    nodes: [
      {
        nodeIndex: 1,
        className: "ImageView",
        clickable: true,
        bounds: [50, 100, 150, 200]
      },
      {
        nodeIndex: 2,
        className: "ImageView",
        clickable: true,
        bounds: [870, 90, 970, 190]
      },
      {
        nodeIndex: 3,
        className: "ImageView",
        clickable: true,
        bounds: [905, 105, 995, 195]
      }
    ]
  };

  // className + bounds matches only nearby search icon (not left-side ImageView) and sorts closest first
  const iconMatches = findMatchingNodes(dump, {
    className: "ImageView",
    clickable: true,
    bounds: [904, 104, 996, 196]
  });
  assert.equal(iconMatches.length, 2);
  assert.equal(iconMatches[0].nodeIndex, 3);
  assert.equal(iconMatches[1].nodeIndex, 2);

  // bounds-only selector also matches nearby node
  const boundsOnly = findMatchingNodes(dump, { bounds: [45, 95, 155, 205] });
  assert.equal(boundsOnly.length, 1);
  assert.equal(boundsOnly[0].nodeIndex, 1);
});

