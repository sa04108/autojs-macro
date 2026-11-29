"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  isTapGesture,
  clampPosition,
  computeEdgeSnap,
  computeDockPositionFromState,
  computePanelPosition,
  computeRunningHudPosition,
  interpolate,
  formatMacroStepLabel,
  formatProgressTicker
} = require("../src/ui/floating_drag");

test("isTapGesture distinguishes short taps from long presses and drags", () => {
  assert.equal(isTapGesture(0, 0, 80), true);
  assert.equal(isTapGesture(10, 10, 200), true); // dist ~14.1 < 24
  assert.equal(isTapGesture(20, 20, 120), false); // dist ~28.3 >= 24
  assert.equal(isTapGesture(3, 4, 420), false); // > 350ms
  assert.equal(isTapGesture(5, 5, 100, 10, 150), true);
});

test("clampPosition keeps windows strictly within safe area insets", () => {
  const insets = { top: 80, bottom: 100, left: 0, right: 0 };

  assert.deepEqual(clampPosition(-50, 10, 180, 120, 1080, 2400, insets), { x: 0, y: 80 });
  assert.deepEqual(clampPosition(1200, 2500, 180, 120, 1080, 2400, insets), { x: 900, y: 2180 });
  assert.deepEqual(clampPosition(300, 500, 180, 120, 1080, 2400, insets), { x: 300, y: 500 });

  // Oversized window falls back safely to top-left inset
  assert.deepEqual(clampPosition(100, 100, 1400, 2600, 1080, 2400, insets), { x: 0, y: 80 });
});

test("computeEdgeSnap snaps left/right by center X and round-trips via yRatio", () => {
  const insets = { top: 80, bottom: 100, left: 0, right: 0 };
  const winW = 180;
  const winH = 120;

  // Left half -> snaps to x = 0
  const leftSnap = computeEdgeSnap(200, 600, winW, winH, 1080, 2400, insets);
  assert.equal(leftSnap.edge, "left");
  assert.equal(leftSnap.x, 0);
  assert.equal(leftSnap.y, 600);

  // Right half -> snaps to x = 1080 - 180 = 900
  const rightSnap = computeEdgeSnap(620, 1500, winW, winH, 1080, 2400, insets);
  assert.equal(rightSnap.edge, "right");
  assert.equal(rightSnap.x, 900);
  assert.equal(rightSnap.y, 1500);

  // Round-trip back from persisted state
  const restored = computeDockPositionFromState(
    rightSnap.edge,
    rightSnap.yRatio,
    winW,
    winH,
    1080,
    2400,
    insets
  );
  assert.equal(restored.edge, "right");
  assert.equal(restored.x, 900);
  assert.ok(Math.abs(restored.y - 1500) <= 2);

  // Orientation change (landscape 2400x1080) preserves relative ratio inside new safe bounds
  const landscape = computeDockPositionFromState(
    rightSnap.edge,
    rightSnap.yRatio,
    winW,
    winH,
    2400,
    1080,
    insets
  );
  assert.equal(landscape.x, 2400 - winW);
  assert.ok(landscape.y >= 80 && landscape.y <= 1080 - 100 - winH);
});

test("computePanelPosition and computeRunningHudPosition center horizontally in top safe area", () => {
  const insets = { top: 90, bottom: 96, left: 0, right: 0 };
  const panelPos = computePanelPosition(960, 900, 1080, 2400, insets, 24);
  assert.deepEqual(panelPos, { x: 60, y: 114 });

  const hudPos = computeRunningHudPosition(912, 156, 1080, 2400, insets, 20);
  assert.deepEqual(hudPos, { x: 84, y: 110 });
});

test("interpolate uses smooth ease-out cubic bounded between start and end", () => {
  assert.equal(interpolate(100, 900, 0), 100);
  assert.equal(interpolate(100, 900, 1), 900);
  const mid = interpolate(0, 1000, 0.5);
  assert.equal(mid, 875); // 1 - 0.5^3 = 0.875
});

test("formatMacroStepLabel and formatProgressTicker format readable Korean descriptions", () => {
  assert.equal(
    formatMacroStepLabel({ type: "tap", selector: { text: "결제하기" } }, 0),
    '1. 탭: "결제하기"'
  );
  assert.equal(
    formatMacroStepLabel({ type: "compute", expressionType: "water_fill_equalize" }, 1),
    "2. 균등 정산 계산"
  );
  assert.equal(
    formatMacroStepLabel({ type: "apply_scroll_inputs" }, 2),
    "3. 정산 금액 입력 및 합계 검증"
  );

  const agentAct = formatProgressTicker({
    source: "agent",
    phase: "act",
    step: 3,
    maxSteps: 25,
    thought: "참여자 선택 버튼을 누릅니다",
    action: { type: "tap", selector: { text: "참여자 선택" } }
  });
  assert.equal(agentAct.title, 'AI 3/25 · "참여자 선택" 탭');
  assert.equal(agentAct.subtitle, "참여자 선택 버튼을 누릅니다");
  assert.equal(agentAct.dotState, "running");

  const macroHeal = formatProgressTicker({
    source: "macro",
    phase: "ai_heal",
    step: 2,
    totalSteps: 4,
    action: { type: "tap", selector: { id: "btn_next" } }
  });
  assert.equal(macroHeal.title, "매크로 2/4 · AI 예외 복구 중");
  assert.equal(macroHeal.dotState, "warning");
});
