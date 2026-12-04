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
    if (step.unidentified) {
      if (step.recordedEventType === "screen_transition") {
        const nextHint =
          Array.isArray(step.expectedNextScreenAnchors) && step.expectedNextScreenAnchors.length > 0
            ? ` (→ ${String(step.expectedNextScreenAnchors[0]).slice(0, 18)})`
            : "";
        return `${idx}. [화면 전환] 미식별 동작${nextHint}`;
      }
      return `${idx}. [미식별] 탭${step.longClick ? " (길게)" : ""}`;
    }
    return `${idx}. 탭: ${describeSelector(step.selector)}`;
  }
  if (type === "input") {
    if (step.unidentified) {
      return `${idx}. [미식별] 입력 ← "${String(step.value || "").slice(0, 20)}"`;
    }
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

function formatMacroStepDetails(step, options) {
  if (!step || typeof step !== "object") {
    return "상세 정보 없음";
  }
  const opts = options || {};
  const includeBounds = opts.includeBounds !== false;
  const lines = [];
  const type = String(step.type || "unknown");
  lines.push(`동작: ${type}${step.longClick ? " (길게 누르기)" : ""}`);
  if (step.unidentified) {
    lines.push(
      step.recordedEventType === "screen_transition"
        ? "상태: 화면 전환만 감지됨 (실행 시 Decision-1 복구 대상)"
        : "상태: 요소 식별 정보 없음 (실행 시 Decision-1 복구 대상)"
    );
  }

  if (step.packageName) {
    lines.push(`패키지: ${step.packageName}`);
  }
  if (step.appName) {
    lines.push(`앱 이름: ${step.appName}`);
  }
  if (step.selector && typeof step.selector === "object") {
    const sel = step.selector;
    if (sel.id) {
      lines.push(`ID: ${sel.id}`);
    }
    if (sel.text) {
      lines.push(`텍스트: "${sel.text}"`);
    }
    if (sel.textContains) {
      lines.push(`텍스트 포함: "${sel.textContains}"`);
    }
    if (sel.desc) {
      lines.push(`설명(desc): "${sel.desc}"`);
    }
    if (sel.descContains) {
      lines.push(`설명 포함: "${sel.descContains}"`);
    }
    if (sel.className) {
      lines.push(`클래스: ${sel.className}`);
    }
    if (includeBounds && Array.isArray(sel.bounds) && sel.bounds.length >= 4) {
      const b = sel.bounds;
      const cx = Math.round((Number(b[0]) + Number(b[2])) / 2);
      const cy = Math.round((Number(b[1]) + Number(b[3])) / 2);
      lines.push(`위치(bounds): [${b[0]}, ${b[1]}, ${b[2]}, ${b[3]}] (중심 ${cx}, ${cy})`);
    }
  }
  if (type === "input") {
    const valStr = step.value !== undefined && step.value !== null ? String(step.value) : "";
    lines.push(`입력값: "${valStr}"`);
    const methodLabel =
      String(step.inputMethod || "").toLowerCase() === "keyboard"
        ? "keyboard (소프트키)"
        : "inject (붙여넣기)";
    lines.push(`입력 방식: ${methodLabel}`);
  }
  if (step.direction) {
    lines.push(`방향: ${step.direction}`);
  }
  if (step.onFailure) {
    lines.push(`실패 시: ${step.onFailure}`);
  }
  if (Array.isArray(step.expectedScreenAnchors) && step.expectedScreenAnchors.length > 0) {
    lines.push(`화면 앵커: ${step.expectedScreenAnchors.join(", ")}`);
  }
  if (Array.isArray(step.expectedNextScreenAnchors) && step.expectedNextScreenAnchors.length > 0) {
    lines.push(`다음 화면 앵커: ${step.expectedNextScreenAnchors.join(", ")}`);
  }
  return lines.join("\n");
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
  if (type === "ai_step") {
    return "AI 간섭 실행";
  }
  if (type === "finish") {
    return "마무리 중";
  }
  return type || "동작";
}

function computeResponsiveOverlayLayout(screenW, screenH, density, insets) {
  const ins = normalizeInsets(insets);
  const sw = Math.max(1, Number(screenW) || 1080);
  const sh = Math.max(1, Number(screenH) || 2400);
  const dens = typeof density === "number" && isFinite(density) && density > 0 ? density : 3;
  const isLandscape = sw > sh;

  const screenWdp = sw / dens;
  const screenHdp = sh / dens;
  const usableWdp = Math.max(200, (sw - ins.left - ins.right) / dens);
  const usableHdp = Math.max(180, (sh - ins.top - ins.bottom) / dens);

  const panelWidthDp = isLandscape
    ? Math.min(360, Math.max(260, Math.floor(usableWdp) - 48))
    : Math.min(320, Math.max(240, Math.floor(usableWdp) - 24));

  const hudWidthDp = isLandscape
    ? Math.min(420, Math.max(260, Math.floor(usableWdp) - 48))
    : Math.min(328, Math.max(240, Math.floor(usableWdp) - 24));

  const runningLogScrollHeightDp = Math.max(72, Math.min(160, Math.floor(usableHdp - 110)));
  const halfScreenHdp = Math.floor(screenHdp / 2);
  const maxSafePanelHdp = Math.max(120, Math.floor(usableHdp - 12));
  const panelWindowHeightDp = Math.max(120, Math.min(halfScreenHdp, maxSafePanelHdp));
  const compactPanelMode = panelWindowHeightDp <= 230;
  const chromeHdp = compactPanelMode ? 60 : 114;
  const bodyHdp = Math.max(60, panelWindowHeightDp - chromeHdp);
  const macroScrollHeightDp = Math.max(48, bodyHdp - (compactPanelMode ? 36 : 56));
  const analysisScrollHeightDp = Math.max(32, bodyHdp - (compactPanelMode ? 44 : 86));
  const cmdInputMinHeightDp = isLandscape && usableHdp < 340 ? 44 : 66;

  return {
    isLandscape: isLandscape,
    screenWdp: Math.round(screenWdp),
    screenHdp: Math.round(screenHdp),
    usableWdp: Math.round(usableWdp),
    usableHdp: Math.round(usableHdp),
    panelWidthDp: panelWidthDp,
    hudWidthDp: hudWidthDp,
    panelWindowHeightDp: panelWindowHeightDp,
    compactPanelMode: compactPanelMode,
    runningLogScrollHeightDp: runningLogScrollHeightDp,
    macroScrollHeightDp: macroScrollHeightDp,
    analysisScrollHeightDp: analysisScrollHeightDp,
    cmdInputMinHeightDp: cmdInputMinHeightDp
  };
}

function padTwo(n) {
  const num = Math.floor(Number(n) || 0);
  return num < 10 ? "0" + String(num) : String(num);
}

function formatClockTime(tsMs) {
  const d = typeof tsMs === "number" && isFinite(tsMs) ? new Date(tsMs) : new Date();
  return `${padTwo(d.getHours())}:${padTwo(d.getMinutes())}:${padTwo(d.getSeconds())}`;
}

function formatDurationSeconds(ms) {
  const val = Number(ms);
  if (!isFinite(val) || val < 0) {
    return "0.0초";
  }
  return `${(val / 1000).toFixed(1)}초`;
}

function formatRunningLogEntry(evt, tsMs) {
  if (!evt || typeof evt !== "object") {
    return "";
  }
  const timeTag = `[${formatClockTime(tsMs)}]`;
  const source = evt.source || "task";

  if (source === "agent") {
    const stepText = evt.step ? `${evt.step}${evt.maxSteps ? `/${evt.maxSteps}` : ""}` : "";
    const prefix = stepText ? `[AI ${stepText}]` : "[AI]";

    if (evt.phase === "observe") {
      const pkg = evt.packageName ? `${evt.packageName} · ` : "";
      const nodes = typeof evt.nodeCount === "number" ? `요소 ${evt.nodeCount}개` : "화면 구조 수집";
      const loading = evt.hasLoadingIndicator ? " (로딩 감지)" : "";
      return `${timeTag} ${prefix} 화면 분석 완료 (${pkg}${nodes}${loading})`;
    }
    if (evt.phase === "vision") {
      return `${timeTag} ${prefix} 화면 이미지 캡처 시도 중...`;
    }
    if (evt.phase === "vision_done") {
      return evt.ok
        ? `${timeTag} ${prefix} 화면 이미지 캡처 완료`
        : `${timeTag} ${prefix} 이미지 캡처 생략 (${evt.reason || "텍스트 모드 유지"})`;
    }
    if (evt.phase === "think") {
      const modelLabel = evt.model ? evt.model : "Gemini";
      const imgLabel = evt.hasImage ? " + 이미지" : "";
      return `${timeTag} ${prefix} 동작 판단 시작 (${modelLabel}${imgLabel})`;
    }
    if (evt.phase === "think_status" && evt.apiEvent) {
      const api = evt.apiEvent;
      const attemptLabel =
        api.attempt && api.maxAttempts ? `시도 ${api.attempt}/${api.maxAttempts}` : "요청";
      if (api.type === "request_start") {
        return `${timeTag} ${prefix} API 요청 전송 (${api.model || "Gemini"} · ${attemptLabel})`;
      }
      if (api.type === "request_retry") {
        const waitSec = formatDurationSeconds(api.delayMs || 0);
        const reason = api.code || (api.status ? `HTTP_${api.status}` : "네트워크 오류");
        return `${timeTag} ${prefix} API 재시도 대기 ${waitSec} (${reason} · ${attemptLabel})`;
      }
      if (api.type === "request_done") {
        return `${timeTag} ${prefix} API 응답 수신 (${formatDurationSeconds(api.durationMs)})`;
      }
      if (api.type === "request_error") {
        const errCode = api.code || (api.status ? `HTTP_${api.status}` : "오류");
        return `${timeTag} ${prefix} API 요청 실패 (${errCode} · ${formatDurationSeconds(api.durationMs)})`;
      }
      return "";
    }
    if (evt.phase === "think_done") {
      const dur = formatDurationSeconds(evt.durationMs);
      if (evt.valid === false) {
        const errs = Array.isArray(evt.errors) ? evt.errors.join(", ") : "형식 오류";
        return `${timeTag} ${prefix} 응답 형식 오류 (${dur}): ${errs}`;
      }
      const actionShort = formatActionShort(evt.action);
      const thoughtText = evt.thought ? ` — ${String(evt.thought).slice(0, 80)}` : "";
      return `${timeTag} ${prefix} 판단 완료 (${dur}): ${actionShort}${thoughtText}`;
    }
    if (evt.phase === "stuck") {
      const actionShort = formatActionShort(evt.action);
      return evt.shouldAbort
        ? `${timeTag} ${prefix} 반복 정체 감지로 작업 중단 (${actionShort})`
        : `${timeTag} ${prefix} 동일 화면 반복 감지, 다른 전략 재시도 (${actionShort})`;
    }
    if (evt.phase === "act") {
      const actionShort = formatActionShort(evt.action);
      return `${timeTag} ${prefix} 동작 실행: ${actionShort}`;
    }
    if (evt.phase === "step_done") {
      const actionShort = formatActionShort(evt.action);
      const dur = typeof evt.durationMs === "number" ? ` (${formatDurationSeconds(evt.durationMs)})` : "";
      return evt.ok
        ? `${timeTag} ${prefix} 단계 완료: ${actionShort}${dur}`
        : `${timeTag} ${prefix} 단계 실패: ${actionShort} (${evt.reason || "확인 중"})${dur}`;
    }
  }

  if (source === "macro") {
    const stepText = evt.step ? `${evt.step}${evt.totalSteps ? `/${evt.totalSteps}` : ""}` : "";
    const prefix = stepText ? `[매크로 ${stepText}]` : "[매크로]";
    const actionShort = formatActionShort(evt.action);
    if (evt.phase === "retry") {
      return `${timeTag} ${prefix} 대상 재시도 (${evt.attempt || 1}회): ${actionShort}`;
    }
    if (evt.phase === "ai_heal") {
      const attemptLabel =
        evt.attempt && evt.maxAttempts ? ` (${evt.attempt}/${evt.maxAttempts})` : "";
      return `${timeTag} ${prefix} Decision-1 복구 요청${attemptLabel}: ${actionShort}`;
    }
    if (evt.phase === "step_done") {
      return evt.ok
        ? `${timeTag} ${prefix} 단계 완료: ${actionShort}`
        : `${timeTag} ${prefix} 단계 실패: ${actionShort} (${evt.reason || "오류"})`;
    }
    return `${timeTag} ${prefix} 실행: ${actionShort}`;
  }

  return "";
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
    if (evt.phase === "vision_done") {
      return {
        title: `${prefix} · 화면 분석 준비`,
        subtitle: evt.ok ? "캡처 이미지로 판단을 준비합니다" : "UI 텍스트 기반으로 판단을 진행합니다",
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
    if (evt.phase === "think_status" && evt.apiEvent) {
      const api = evt.apiEvent;
      if (api.type === "request_retry") {
        const waitSec = formatDurationSeconds(api.delayMs || 0);
        return {
          title: `${prefix} · API 재시도 대기`,
          subtitle: `${api.code || "일시 오류"} · ${waitSec} 후 재시도 (${api.attempt || 1}/${api.maxAttempts || 1})`,
          dotState: "warning"
        };
      }
      if (api.type === "request_start" && api.attempt > 1) {
        return {
          title: `${prefix} · 다음 동작 판단 중`,
          subtitle: `Gemini 재요청 중 (${api.attempt}/${api.maxAttempts})`,
          dotState: "running"
        };
      }
      return {
        title: `${prefix} · 다음 동작 판단 중`,
        subtitle: "Gemini 응답을 기다리고 있습니다",
        dotState: "running"
      };
    }
    if (evt.phase === "think_done") {
      if (evt.valid === false) {
        return {
          title: `${prefix} · 응답 재확인`,
          subtitle: "응답 형식을 보정해 다시 판단합니다",
          dotState: "warning"
        };
      }
      const actionShort = formatActionShort(evt.action);
      return {
        title: `${prefix} · 판단 완료`,
        subtitle: evt.thought ? String(evt.thought).slice(0, 60) : `${actionShort} 준비 중`,
        dotState: "running"
      };
    }
    if (evt.phase === "stuck") {
      return {
        title: `${prefix} · 전략 변경 중`,
        subtitle: "동일 화면 반복이 감지되어 다른 방법을 시도합니다",
        dotState: "warning"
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
      const attemptInfo =
        evt.attempt && evt.maxAttempts ? ` (${evt.attempt}/${evt.maxAttempts})` : "";
      return {
        title: `${prefix} · Decision-1 복구 중${attemptInfo}`,
        subtitle: "화면 변화가 감지되어 Decision-1이 복구를 시도합니다",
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

const DEFAULT_HIGHLIGHT_MIN_SIZE_PX = 48;

function computeBoundsOverlayRect(bounds, screenW, screenH, options) {
  if (!Array.isArray(bounds) || bounds.length < 4) {
    return null;
  }
  const rawL = Number(bounds[0]);
  const rawT = Number(bounds[1]);
  const rawR = Number(bounds[2]);
  const rawB = Number(bounds[3]);
  if (
    isNaN(rawL) ||
    isNaN(rawT) ||
    isNaN(rawR) ||
    isNaN(rawB) ||
    !isFinite(rawL) ||
    !isFinite(rawT) ||
    !isFinite(rawR) ||
    !isFinite(rawB) ||
    rawR <= rawL ||
    rawB <= rawT
  ) {
    return null;
  }

  const opts = options && typeof options === "object" ? options : {};
  const sw = Math.max(1, Number(screenW) || 1080);
  const sh = Math.max(1, Number(screenH) || 2400);
  const minSizeRaw =
    typeof opts.minSizePx === "number" && isFinite(opts.minSizePx) && opts.minSizePx > 0
      ? Math.round(opts.minSizePx)
      : DEFAULT_HIGHLIGHT_MIN_SIZE_PX;
  const minW = Math.min(sw, Math.max(12, minSizeRaw));
  const minH = Math.min(sh, Math.max(12, minSizeRaw));

  let left = Math.max(0, Math.min(sw - 1, Math.round(rawL)));
  let top = Math.max(0, Math.min(sh - 1, Math.round(rawT)));
  let right = Math.max(left + 1, Math.min(sw, Math.round(rawR)));
  let bottom = Math.max(top + 1, Math.min(sh, Math.round(rawB)));
  const centerX = Math.round((rawL + rawR) / 2);
  const centerY = Math.round((rawT + rawB) / 2);

  if (right - left < minW) {
    const halfW = Math.floor(minW / 2);
    left = Math.max(0, Math.min(sw - minW, centerX - halfW));
    right = Math.min(sw, left + minW);
  }
  if (bottom - top < minH) {
    const halfH = Math.floor(minH / 2);
    top = Math.max(0, Math.min(sh - minH, centerY - halfH));
    bottom = Math.min(sh, top + minH);
  }

  return {
    left: left,
    top: top,
    right: right,
    bottom: bottom,
    width: Math.max(12, right - left),
    height: Math.max(12, bottom - top),
    centerX: centerX,
    centerY: centerY
  };
}

/**
 * Determines which highlight badge elements fit inside a touch area.
 * Clips strictly in order: text first -> icon second -> border-only box.
 */
function resolveHighlightMarkerDisplay(rectWidth, rectHeight, label, density) {
  const dens = typeof density === "number" && isFinite(density) && density > 0 ? density : 3;
  const wDp = Math.max(0, Number(rectWidth) || 0) / dens;
  const hDp = Math.max(0, Number(rectHeight) || 0) / dens;
  const cleanLabel = label === undefined || label === null ? "" : String(label).trim();

  if (cleanLabel) {
    let labelUnits = 0;
    for (let i = 0; i < cleanLabel.length; i += 1) {
      labelUnits += cleanLabel.charCodeAt(i) <= 0x7f ? 0.62 : 1.05;
    }
    const minIconTextWidthDp = Math.ceil(16 + labelUnits * 11 + 12);
    const minIconTextHeightDp = 26;
    if (wDp >= minIconTextWidthDp && hDp >= minIconTextHeightDp) {
      return {
        mode: "icon_text",
        showIcon: true,
        showText: true,
        text: `● ${cleanLabel}`
      };
    }
  }

  const minIconOnlyWidthDp = 24;
  const minIconOnlyHeightDp = 24;
  if (wDp >= minIconOnlyWidthDp && hDp >= minIconOnlyHeightDp) {
    return {
      mode: "icon_only",
      showIcon: true,
      showText: false,
      text: "●"
    };
  }

  return {
    mode: "none",
    showIcon: false,
    showText: false,
    text: ""
  };
}

/**
 * Computes expand -> shrink pulse scale in [0.78, 1.0] for normalized progress t in [0, 1].
 * Stays <= 1.0 so Android WindowManager never clips the highlight border.
 */
function computeHighlightPulseScale(progress) {
  const raw = Number(progress);
  const p = isNaN(raw) || !isFinite(raw) ? 0 : Math.max(0, Math.min(1, raw));
  const minScale = 0.78;
  const peakScale = 1.0;
  const endScale = 0.8;
  const peakT = 0.45;

  let scale;
  if (p <= peakT) {
    const u = p / peakT;
    const eased = 1 - Math.pow(1 - u, 3);
    scale = minScale + (peakScale - minScale) * eased;
  } else {
    const u2 = (p - peakT) / (1 - peakT);
    const eased2 = u2 < 0.5 ? 2 * u2 * u2 : 1 - Math.pow(-2 * u2 + 2, 2) / 2;
    scale = peakScale - (peakScale - endScale) * eased2;
  }
  return Math.round(scale * 10000) / 10000;
}

function normalizeOrigin(origin) {
  const src = origin && typeof origin === "object" ? origin : {};
  const ox = Number(src.x);
  const oy = Number(src.y);
  return {
    x: isFinite(ox) ? Math.round(ox) : 0,
    y: isFinite(oy) ? Math.round(oy) : 0
  };
}

function toWindowPosition(screenX, screenY, origin) {
  const o = normalizeOrigin(origin);
  return {
    x: Math.round((Number(screenX) || 0) - o.x),
    y: Math.round((Number(screenY) || 0) - o.y)
  };
}

function toScreenPosition(winX, winY, origin) {
  const o = normalizeOrigin(origin);
  return {
    x: Math.round((Number(winX) || 0) + o.x),
    y: Math.round((Number(winY) || 0) + o.y)
  };
}

module.exports = {
  DEFAULT_TOUCH_SLOP_PX: DEFAULT_TOUCH_SLOP_PX,
  DEFAULT_MAX_TAP_DURATION_MS: DEFAULT_MAX_TAP_DURATION_MS,
  DEFAULT_SAFE_INSETS: DEFAULT_SAFE_INSETS,
  DEFAULT_HIGHLIGHT_MIN_SIZE_PX: DEFAULT_HIGHLIGHT_MIN_SIZE_PX,
  isTapGesture: isTapGesture,
  normalizeInsets: normalizeInsets,
  normalizeOrigin: normalizeOrigin,
  toWindowPosition: toWindowPosition,
  toScreenPosition: toScreenPosition,
  clampPosition: clampPosition,
  computeEdgeSnap: computeEdgeSnap,
  computeDockPositionFromState: computeDockPositionFromState,
  computePanelPosition: computePanelPosition,
  computeRunningHudPosition: computeRunningHudPosition,
  computeResponsiveOverlayLayout: computeResponsiveOverlayLayout,
  computeBoundsOverlayRect: computeBoundsOverlayRect,
  resolveHighlightMarkerDisplay: resolveHighlightMarkerDisplay,
  computeHighlightPulseScale: computeHighlightPulseScale,
  interpolate: interpolate,
  formatClockTime: formatClockTime,
  formatMacroStepLabel: formatMacroStepLabel,
  formatMacroStepDetails: formatMacroStepDetails,
  formatRunningLogEntry: formatRunningLogEntry,
  formatProgressTicker: formatProgressTicker
};
