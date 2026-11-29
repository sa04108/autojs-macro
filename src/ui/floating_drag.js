"use strict";

/**
 * Pure UI geometry, drag/edge-snap math, and display formatting helpers
 * for the floating service overlay.
 * Zero AutoJs6 runtime globals so Node.js unit tests can verify 100% of logic.
 */

const DEFAULT_TOUCH_SLOP_PX = 24;
const DEFAULT_MAX_TAP_DURATION_MS = 350;
const DEFAULT_SAFE_INSETS = {
  top: 84,
  bottom: 96,
  left: 0,
  right: 0
};

function isTapGesture(dx, dy, durationMs, touchSlopPx, maxTapDurationMs) {
  const slop = typeof touchSlopPx === "number" && touchSlopPx > 0 ? touchSlopPx : DEFAULT_TOUCH_SLOP_PX;
  const maxDur =
    typeof maxTapDurationMs === "number" && maxTapDurationMs > 0
      ? maxTapDurationMs
      : DEFAULT_MAX_TAP_DURATION_MS;
  const numDx = Number(dx) || 0;
  const numDy = Number(dy) || 0;
  const dist = Math.sqrt(numDx * numDx + numDy * numDy);
  const dur = typeof durationMs === "number" && isFinite(durationMs) ? durationMs : 0;
  return dist < slop && dur >= 0 && dur <= maxDur;
}

function normalizeInsets(insets) {
  const src = insets && typeof insets === "object" ? insets : {};
  return {
    top: typeof src.top === "number" && isFinite(src.top) && src.top >= 0 ? src.top : DEFAULT_SAFE_INSETS.top,
    bottom:
      typeof src.bottom === "number" && isFinite(src.bottom) && src.bottom >= 0
        ? src.bottom
        : DEFAULT_SAFE_INSETS.bottom,
    left: typeof src.left === "number" && isFinite(src.left) && src.left >= 0 ? src.left : DEFAULT_SAFE_INSETS.left,
    right:
      typeof src.right === "number" && isFinite(src.right) && src.right >= 0 ? src.right : DEFAULT_SAFE_INSETS.right
  };
}

function clampPosition(x, y, winW, winH, screenW, screenH, insets) {
  const ins = normalizeInsets(insets);
  const sw = Math.max(1, Number(screenW) || 1080);
  const sh = Math.max(1, Number(screenH) || 2400);
  const w = Math.max(1, Number(winW) || 1);
  const h = Math.max(1, Number(winH) || 1);

  const minX = ins.left;
  const maxX = Math.max(minX, sw - ins.right - w);
  const minY = ins.top;
  const maxY = Math.max(minY, sh - ins.bottom - h);

  const nx = Math.max(minX, Math.min(maxX, Number(x) || 0));
  const ny = Math.max(minY, Math.min(maxY, Number(y) || 0));

  return {
    x: Math.round(nx),
    y: Math.round(ny)
  };
}

function computeEdgeSnap(x, y, winW, winH, screenW, screenH, insets) {
  const ins = normalizeInsets(insets);
  const sw = Math.max(1, Number(screenW) || 1080);
  const sh = Math.max(1, Number(screenH) || 2400);
  const w = Math.max(1, Number(winW) || 1);
  const h = Math.max(1, Number(winH) || 1);

  const centerX = (Number(x) || 0) + w / 2;
  const edge = centerX < sw / 2 ? "left" : "right";
  const targetX = edge === "left" ? ins.left : Math.max(ins.left, sw - ins.right - w);

  const minY = ins.top;
  const maxY = Math.max(minY, sh - ins.bottom - h);
  const targetY = Math.round(Math.max(minY, Math.min(maxY, Number(y) || 0)));

  const usableH = maxY - minY;
  const rawRatio = usableH <= 0 ? 0 : (targetY - minY) / usableH;
  const yRatio = Math.max(0, Math.min(1, Math.round(rawRatio * 1000) / 1000));

  return {
    x: Math.round(targetX),
    y: targetY,
    edge: edge,
    yRatio: yRatio
  };
}

function computeDockPositionFromState(edge, yRatio, winW, winH, screenW, screenH, insets) {
  const ins = normalizeInsets(insets);
  const sw = Math.max(1, Number(screenW) || 1080);
  const sh = Math.max(1, Number(screenH) || 2400);
  const w = Math.max(1, Number(winW) || 1);
  const h = Math.max(1, Number(winH) || 1);

  const normalizedEdge = String(edge || "left").toLowerCase() === "right" ? "right" : "left";
  const ratioNum = Number(yRatio);
  const clampedRatio =
    isNaN(ratioNum) || !isFinite(ratioNum) ? 0.22 : Math.max(0, Math.min(1, ratioNum));

  const minY = ins.top;
  const maxY = Math.max(minY, sh - ins.bottom - h);
  const targetY = Math.round(minY + (maxY - minY) * clampedRatio);
  const targetX = normalizedEdge === "left" ? ins.left : Math.max(ins.left, sw - ins.right - w);

  return {
    x: Math.round(targetX),
    y: targetY,
    edge: normalizedEdge,
    yRatio: Math.round(clampedRatio * 1000) / 1000
  };
}

function computePanelPosition(panelW, panelH, screenW, screenH, insets, topOffsetPx) {
  const ins = normalizeInsets(insets);
  const sw = Math.max(1, Number(screenW) || 1080);
  const w = Math.max(1, Number(panelW) || 1);
  const h = Math.max(1, Number(panelH) || 1);
  const offset = typeof topOffsetPx === "number" && isFinite(topOffsetPx) ? topOffsetPx : 24;

  const rawX = Math.round((sw - w) / 2);
  const rawY = Math.round(ins.top + offset);
  return clampPosition(rawX, rawY, w, h, sw, screenH, ins);
}

function computeRunningHudPosition(hudW, hudH, screenW, screenH, insets, topOffsetPx) {
  const offset = typeof topOffsetPx === "number" && isFinite(topOffsetPx) ? topOffsetPx : 20;
  return computePanelPosition(hudW, hudH, screenW, screenH, insets, offset);
}

function interpolate(from, to, t) {
  const clampedT = Math.max(0, Math.min(1, Number(t) || 0));
  const eased = 1 - Math.pow(1 - clampedT, 3);
  const start = Number(from) || 0;
  const end = Number(to) || 0;
  return Math.round(start + (end - start) * eased);
}

function describeSelector(sel) {
  if (!sel || typeof sel !== "object") {
    return "요소";
  }
  if (sel.text) {
    return `"${String(sel.text).slice(0, 24)}"`;
  }
  if (sel.textContains) {
    return `"${String(sel.textContains).slice(0, 24)}"`;
  }
  if (sel.desc) {
    return `"${String(sel.desc).slice(0, 24)}"`;
  }
  if (sel.descContains) {
    return `"${String(sel.descContains).slice(0, 24)}"`;
  }
  if (sel.id) {
    const rawId = String(sel.id);
    const slashIdx = rawId.lastIndexOf("/");
    return slashIdx !== -1 ? rawId.slice(slashIdx + 1) : rawId;
  }
  if (sel.className) {
    const cls = String(sel.className);
    const dotIdx = cls.lastIndexOf(".");
    return dotIdx !== -1 ? cls.slice(dotIdx + 1) : cls;
  }
  if (typeof sel.nodeIndex === "number") {
    return `#${sel.nodeIndex}`;
  }
  return "요소";
}

function formatMacroStepLabel(step, index) {
  const idx = typeof index === "number" && index >= 0 ? index + 1 : 1;
  if (!step || typeof step !== "object") {
    return `${idx}. 알 수 없는 단계`;
  }

  const type = String(step.type || "");
  if (type === "launch_app") {
    return `${idx}. 앱 실행: ${step.appName || step.packageName || "대상 앱"}`;
  }
  if (type === "tap") {
    return `${idx}. 탭: ${describeSelector(step.selector)}`;
  }
  if (type === "input") {
    return `${idx}. 입력: ${describeSelector(step.selector)} ← "${String(step.value || "").slice(0, 20)}"`;
  }
  if (type === "back") {
    return `${idx}. 뒤로 가기${step.count && step.count > 1 ? ` (${step.count}회)` : ""}`;
  }
  if (type === "swipe") {
    return `${idx}. 화면 스크롤 (${step.direction || "사용자 지정"})`;
  }
  if (type === "wait_for") {
    return `${idx}. 대기: ${describeSelector(step.selector)} 출현`;
  }
  if (type === "assert") {
    return `${idx}. 화면 검증: ${describeSelector(step.selector)}`;
  }
  if (type === "scan_scroll_list") {
    return `${idx}. 목록 스크롤 수집`;
  }
  if (type === "compute") {
    if (step.expressionType === "water_fill_equalize") {
      return `${idx}. 균등 정산 계산`;
    }
    if (step.expressionType === "equal_split") {
      return `${idx}. 1/N 균등 분할 계산`;
    }
    return `${idx}. 로컬 계산 (${step.expressionType || "연산"})`;
  }
  if (type === "apply_scroll_inputs") {
    return `${idx}. 정산 금액 입력 및 합계 검증`;
  }
  if (type === "ask_user") {
    return `${idx}. 사용자 입력 요청`;
  }
  if (type === "confirm_user") {
    return `${idx}. 결제/민감 액션 직전 확인`;
  }
  if (type === "finish") {
    return `${idx}. 작업 완료`;
  }
  return `${idx}. ${type || "단계"}`;
}

function formatActionShort(action) {
  if (!action || typeof action !== "object") {
    return "동작";
  }
  const type = String(action.type || "");
  if (type === "launch_app") {
    return `${action.appName || action.packageName || "앱"} 실행`;
  }
  if (type === "tap") {
    return `${describeSelector(action.selector)} 탭`;
  }
  if (type === "input") {
    return `${describeSelector(action.selector)} 입력`;
  }
  if (type === "back") {
    return "뒤로 가기";
  }
  if (type === "swipe") {
    return `${action.direction || "화면"} 스크롤`;
  }
  if (type === "wait_for") {
    return `${describeSelector(action.selector)} 대기`;
  }
  if (type === "assert") {
    return `${describeSelector(action.selector)} 확인`;
  }
  if (type === "scan_scroll_list") {
    return "목록 스크롤 수집";
  }
  if (type === "compute") {
    return "정산 금액 계산";
  }
  if (type === "apply_scroll_inputs") {
    return "항목별 금액 입력";
  }
  if (type === "ask_user") {
    return "사용자 입력 대기";
  }
  if (type === "confirm_user") {
    return "결제 직전 확인";
  }
  if (type === "finish") {
    return "마무리 중";
  }
  return type || "동작";
}

function formatProgressTicker(evt) {
  if (!evt || typeof evt !== "object") {
    return {
      title: "작업 실행 중",
      subtitle: "진행 중...",
      dotState: "running"
    };
  }

  if (evt.title && evt.subtitle) {
    return {
      title: String(evt.title),
      subtitle: String(evt.subtitle),
      dotState: evt.dotState === "warning" ? "warning" : "running"
    };
  }

  const source = evt.source || "task";
  if (source === "agent") {
    const stepText = evt.step ? `${evt.step}${evt.maxSteps ? `/${evt.maxSteps}` : ""}` : "";
    const prefix = stepText ? `AI ${stepText}` : "AI";
    if (evt.phase === "observe") {
      return {
        title: `${prefix} · 화면 읽는 중`,
        subtitle: evt.packageName ? `${evt.packageName} UI 요소 확인` : "현재 화면 구조를 분석하고 있습니다",
        dotState: "running"
      };
    }
    if (evt.phase === "vision") {
      return {
        title: `${prefix} · 화면 이미지 분석`,
        subtitle: "텍스트가 부족해 화면 캡처로 보완합니다",
        dotState: "running"
      };
    }
    if (evt.phase === "think") {
      return {
        title: `${prefix} · 다음 동작 판단 중`,
        subtitle: "Gemini가 최적의 동작을 선택하고 있습니다",
        dotState: "running"
      };
    }
    if (evt.phase === "act") {
      const actionShort = formatActionShort(evt.action);
      const isWaitPrompt =
        evt.action && (evt.action.type === "ask_user" || evt.action.type === "confirm_user");
      return {
        title: `${prefix} · ${actionShort}`,
        subtitle: evt.thought ? String(evt.thought).slice(0, 60) : `${actionShort} 실행 중...`,
        dotState: isWaitPrompt ? "warning" : "running"
      };
    }
    if (evt.phase === "step_done") {
      const actionShort = formatActionShort(evt.action);
      return {
        title: `${prefix} · ${evt.ok ? "완료" : "재시도 준비"}`,
        subtitle: evt.ok
          ? `${actionShort} 완료`
          : `${actionShort} 실패 (${evt.reason || "확인 중"})`,
        dotState: evt.ok ? "running" : "warning"
      };
    }
  }

  if (source === "macro") {
    const stepText = evt.step ? `${evt.step}${evt.totalSteps ? `/${evt.totalSteps}` : ""}` : "";
    const prefix = stepText ? `매크로 ${stepText}` : "매크로";
    const actionShort = formatActionShort(evt.action);
    if (evt.phase === "retry") {
      return {
        title: `${prefix} · 재시도 (${evt.attempt || 1}회)`,
        subtitle: `${actionShort} 대상을 다시 찾는 중...`,
        dotState: "warning"
      };
    }
    if (evt.phase === "ai_heal") {
      return {
        title: `${prefix} · AI 예외 복구 중`,
        subtitle: "화면 변화가 감지되어 AI가 1회 복구를 시도합니다",
        dotState: "warning"
      };
    }
    if (evt.phase === "step_done") {
      return {
        title: `${prefix} · ${evt.ok ? "완료" : "실패"}`,
        subtitle: evt.ok ? `${actionShort} 완료` : `${actionShort} 실패 (${evt.reason || "오류"})`,
        dotState: evt.ok ? "running" : "warning"
      };
    }
    return {
      title: `${prefix} · ${actionShort}`,
      subtitle: evt.macroName ? `${evt.macroName} 실행 중` : `${actionShort} 실행 중...`,
      dotState: "running"
    };
  }

  return {
    title: String(evt.title || "작업 실행 중"),
    subtitle: String(evt.subtitle || "잠시만 기다려 주세요..."),
    dotState: evt.dotState === "warning" ? "warning" : "running"
  };
}

module.exports = {
  DEFAULT_TOUCH_SLOP_PX: DEFAULT_TOUCH_SLOP_PX,
  DEFAULT_MAX_TAP_DURATION_MS: DEFAULT_MAX_TAP_DURATION_MS,
  DEFAULT_SAFE_INSETS: DEFAULT_SAFE_INSETS,
  isTapGesture: isTapGesture,
  normalizeInsets: normalizeInsets,
  clampPosition: clampPosition,
  computeEdgeSnap: computeEdgeSnap,
  computeDockPositionFromState: computeDockPositionFromState,
  computePanelPosition: computePanelPosition,
  computeRunningHudPosition: computeRunningHudPosition,
  interpolate: interpolate,
  formatMacroStepLabel: formatMacroStepLabel,
  formatProgressTicker: formatProgressTicker
};
