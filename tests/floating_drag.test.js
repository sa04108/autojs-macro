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
  computeResponsiveOverlayLayout,
  interpolate,
  formatClockTime,
  formatMacroStepLabel,
  formatRunningLogEntry,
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
  assert.equal(macroHeal.title, "매크로 2/4 · Decision-1 복구 중");
  assert.equal(macroHeal.dotState, "warning");
});

test("computeResponsiveOverlayLayout adapts HUD, panel, and scroll heights safely for portrait and landscape", () => {
  // Portrait 1080x2400 @ 3x (360x800dp)
  const portrait = computeResponsiveOverlayLayout(1080, 2400, 3, { top: 96, bottom: 114, left: 0, right: 0 });
  assert.equal(portrait.isLandscape, false);
  assert.equal(portrait.panelWidthDp, 320);
  assert.equal(portrait.hudWidthDp, 328);
  assert.equal(portrait.panelWindowHeightDp, 400);
  assert.equal(portrait.compactPanelMode, false);
  assert.equal(portrait.runningLogScrollHeightDp, 160);
  assert.equal(portrait.cmdInputMinHeightDp, 66);

  // Landscape 2400x1080 @ 3x (800x360dp)
  const landscape = computeResponsiveOverlayLayout(2400, 1080, 3, { top: 96, bottom: 36, left: 24, right: 24 });
  assert.equal(landscape.isLandscape, true);
  assert.equal(landscape.panelWidthDp, 360);
  assert.equal(landscape.hudWidthDp, 420);
  assert.equal(landscape.panelWindowHeightDp, 180);
  assert.equal(landscape.compactPanelMode, true);
  assert.equal(landscape.cmdInputMinHeightDp, 44);
  assert.ok(52 + 49 + landscape.runningLogScrollHeightDp <= landscape.usableHdp);

  // Pixel landscape 2400x1080 @ 2.625x (~914x411dp)
  const pixelLand = computeResponsiveOverlayLayout(2400, 1080, 2.625, { top: 84, bottom: 24, left: 24, right: 24 });
  assert.equal(pixelLand.isLandscape, true);
  assert.equal(pixelLand.panelWindowHeightDp, 205);
  assert.equal(pixelLand.compactPanelMode, true);
  assert.ok(pixelLand.panelWindowHeightDp <= Math.floor(pixelLand.screenHdp / 2));

  // Very short landscape 1600x720 @ 3x (533x240dp)
  const shortLand = computeResponsiveOverlayLayout(1600, 720, 3, { top: 84, bottom: 36, left: 24, right: 24 });
  assert.equal(shortLand.isLandscape, true);
  assert.equal(shortLand.panelWindowHeightDp, 120);
  assert.equal(shortLand.compactPanelMode, true);
  assert.ok(shortLand.runningLogScrollHeightDp >= 72);
  assert.ok(52 + 49 + shortLand.runningLogScrollHeightDp <= shortLand.usableHdp);
});

test("formatRunningLogEntry and formatProgressTicker handle AI decision and retry lifecycle events", () => {
  const ts = new Date(2026, 0, 1, 9, 5, 3).getTime();
  assert.equal(formatClockTime(ts), "09:05:03");

  const obsLine = formatRunningLogEntry(
    { source: "agent", phase: "observe", step: 1, maxSteps: 10, packageName: "com.app", nodeCount: 14 },
    ts
  );
  assert.ok(obsLine.includes("[09:05:03] [AI 1/10]"));
  assert.ok(obsLine.includes("요소 14개"));

  const retryEvt = {
    source: "agent",
    phase: "think_status",
    step: 1,
    maxSteps: 10,
    apiEvent: { type: "request_retry", model: "gemini-2.5-flash", attempt: 1, maxAttempts: 4, code: "HTTP_429", delayMs: 2000 }
  };
  const retryLine = formatRunningLogEntry(retryEvt, ts);
  assert.ok(retryLine.includes("API 재시도 대기 2.0초"));
  assert.ok(retryLine.includes("HTTP_429"));
  const retryTicker = formatProgressTicker(retryEvt);
  assert.equal(retryTicker.dotState, "warning");
  assert.ok(retryTicker.subtitle.includes("HTTP_429"));

  const doneLine = formatRunningLogEntry(
    {
      source: "agent",
      phase: "think_done",
      step: 1,
      maxSteps: 10,
      durationMs: 4250,
      valid: true,
      thought: "확인 버튼을 누릅니다",
      action: { type: "tap", selector: { text: "확인" } }
    },
    ts
  );
  assert.ok(doneLine.includes("판단 완료 (4.3초)"));
  assert.ok(doneLine.includes('"확인" 탭'));
});

test("formatMacroStepDetails formats selector id, bounds center, value, and inputMethod cleanly", () => {
  const { formatMacroStepDetails } = require("../src/ui/floating_drag");
  const details = formatMacroStepDetails({
    type: "input",
    selector: {
      id: "com.example.shop:id/schKeyword",
      className: "EditText",
      bounds: [100, 120, 900, 220]
    },
    value: "아메리카노",
    inputMethod: "keyboard",
    onFailure: "ai_heal"
  });
  assert.equal(details.includes("동작: input"), true);
  assert.equal(details.includes("ID: com.example.shop:id/schKeyword"), true);
  assert.equal(details.includes("위치(bounds): [100, 120, 900, 220] (중심 500, 170)"), true);
  assert.equal(details.includes('입력값: "아메리카노"'), true);
  assert.equal(details.includes("입력 방식: keyboard (소프트키)"), true);
});

test("computeBoundsOverlayRect clamps bounds to screen and rejects invalid rects", () => {
  const { computeBoundsOverlayRect } = require("../src/ui/floating_drag");
  assert.equal(computeBoundsOverlayRect(null, 1080, 2400), null);
  assert.equal(computeBoundsOverlayRect([200, 200, 100, 300], 1080, 2400), null);

  const rect = computeBoundsOverlayRect([100, 120, 900, 220], 1080, 2400);
  assert.deepEqual(rect, {
    left: 100,
    top: 120,
    right: 900,
    bottom: 220,
    width: 800,
    height: 100,
    centerX: 500,
    centerY: 170
  });

  const clamped = computeBoundsOverlayRect([-50, 2350, 1200, 2500], 1080, 2400);
  assert.equal(clamped.left, 0);
  assert.equal(clamped.right, 1080);
  assert.equal(clamped.bottom, 2400);
});

test("toWindowPosition and toScreenPosition convert cleanly between physical screen space and floaty window space", () => {
  const { normalizeOrigin, toWindowPosition, toScreenPosition } = require("../src/ui/floating_drag");

  assert.deepEqual(normalizeOrigin(null), { x: 0, y: 0 });
  assert.deepEqual(normalizeOrigin({ x: 0, y: 108.4 }), { x: 0, y: 108 });

  const origin = { x: 0, y: 108 };
  const winPos = toWindowPosition(100, 500, origin);
  assert.deepEqual(winPos, { x: 100, y: 392 });
  assert.deepEqual(toScreenPosition(winPos.x, winPos.y, origin), { x: 100, y: 500 });
});

test("computeBoundsOverlayRect enforces minimum touch highlight size centered and clamped to screen", () => {
  const { computeBoundsOverlayRect } = require("../src/ui/floating_drag");

  // Tiny center box expands symmetrically around center to minSizePx=60
  const expanded = computeBoundsOverlayRect([530, 1110, 550, 1130], 1080, 2400, { minSizePx: 60 });
  assert.equal(expanded.width, 60);
  assert.equal(expanded.height, 60);
  assert.equal(expanded.left, 510);
  assert.equal(expanded.top, 1090);
  assert.equal(expanded.right, 570);
  assert.equal(expanded.bottom, 1150);

  // Tiny corner box expands to minSizePx=60 while staying clamped within screen edges
  const topLeft = computeBoundsOverlayRect([2, 4, 14, 16], 1080, 2400, { minSizePx: 60 });
  assert.equal(topLeft.left, 0);
  assert.equal(topLeft.top, 0);
  assert.equal(topLeft.width, 60);
  assert.equal(topLeft.height, 60);

  const bottomRight = computeBoundsOverlayRect([1066, 2386, 1078, 2398], 1080, 2400, { minSizePx: 60 });
  assert.equal(bottomRight.right, 1080);
  assert.equal(bottomRight.bottom, 2400);
  assert.equal(bottomRight.width, 60);
  assert.equal(bottomRight.height, 60);
});

test("resolveHighlightMarkerDisplay clips strictly in text -> icon order based on touch area size", () => {
  const { resolveHighlightMarkerDisplay } = require("../src/ui/floating_drag");

  // Large area (360x144px = 120x48dp @ 3x): fits both icon and text
  const large = resolveHighlightMarkerDisplay(360, 144, "1단계", 3);
  assert.equal(large.mode, "icon_text");
  assert.equal(large.showIcon, true);
  assert.equal(large.showText, true);
  assert.equal(large.text, "● 1단계");

  // Medium/icon button (72x72px = 24x24dp @ 3x): too narrow for text -> clips text first, keeps icon
  const medium = resolveHighlightMarkerDisplay(72, 72, "1단계", 3);
  assert.equal(medium.mode, "icon_only");
  assert.equal(medium.showIcon, true);
  assert.equal(medium.showText, false);
  assert.equal(medium.text, "●");

  // Wide but short strip (300x72px = 100x24dp @ 3x): too short for full text badge -> clips text first, keeps icon
  const shortStrip = resolveHighlightMarkerDisplay(300, 72, "1단계", 3);
  assert.equal(shortStrip.mode, "icon_only");
  assert.equal(shortStrip.text, "●");

  // Very small / minimum 20dp box (60x60px = 20x20dp @ 3x): clips icon second -> border-only box
  const tiny = resolveHighlightMarkerDisplay(60, 60, "1단계", 3);
  assert.equal(tiny.mode, "none");
  assert.equal(tiny.showIcon, false);
  assert.equal(tiny.showText, false);
  assert.equal(tiny.text, "");
});

test("computeHighlightPulseScale smoothly expands then shrinks without exceeding 1.0", () => {
  const { computeHighlightPulseScale } = require("../src/ui/floating_drag");

  const s0 = computeHighlightPulseScale(0);
  const sMidExpand = computeHighlightPulseScale(0.2);
  const sPeak = computeHighlightPulseScale(0.45);
  const sMidShrink = computeHighlightPulseScale(0.72);
  const sEnd = computeHighlightPulseScale(1.0);

  assert.equal(s0 < sMidExpand, true);
  assert.equal(sMidExpand < sPeak, true);
  assert.equal(sPeak, 1);
  assert.equal(sMidShrink < sPeak, true);
  assert.equal(sEnd < sMidShrink, true);
  assert.equal(sEnd >= 0.78 && sEnd <= 0.85, true);
});
