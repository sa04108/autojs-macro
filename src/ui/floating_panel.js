"use strict";

/**
 * Macro App Overlay Panel (4-State Overlay)
 * - Mutually exclusive 4 states:
 *   1) "dock": Non-focusable Edge Tab (● 매크로) with drag + left/right magnet snap
 *   2) "panel": Focusable 2-Tab App Sheet (매크로 / 로그) + fullscreen toggle & exit confirm modal
 *   3) "running": Non-focusable top-center HUD with live step ticker & only [■ 중단]
 *   4) "result": Non-focusable transient/pinned outcome pill
 * - Supports setVisible(false/true) via View.INVISIBLE / View.VISIBLE for clean capture.
 */

function requireFloatingDrag() {
  try {
    return require("./floating_drag");
  } catch (primaryErr) {
    return require("./src/ui/floating_drag");
  }
}

const floatingDrag = requireFloatingDrag();

const COLORS = {
  surface: "#EB161B22",
  surfaceFullscreen: "#F5161B22",
  modalCard: "#F21E2530",
  elevated: "#18FFFFFF",
  elevatedStrong: "#24FFFFFF",
  inset: "#73000000",
  border: "#26FFFFFF",
  modalBorder: "#33FFFFFF",
  textPrimary: "#F9FAFB",
  textSecondary: "#9CA3AF",
  textMuted: "#CBD5E1",
  primary: "#2563EB",
  danger: "#DC2626",
  dangerSoft: "#33DC2626",
  dangerText: "#FCA5A5",
  success: "#22C55E",
  successSoft: "#2E22C55E",
  warning: "#F59E0B",
  warningSoft: "#2EF59E0B",
  neutralChip: "#475569",
  blueDot: "#3B82F6"
};

function formatNodeLine(n, detailed) {
  const parts = [`[${n.nodeIndex}]`, n.className || "View"];
  if (n.text) {
    parts.push(`"${n.text}"`);
  }
  if (n.desc) {
    parts.push(`desc="${n.desc}"`);
  }
  if (n.id) {
    parts.push(`id=${n.id}`);
  }
  const flags = [];
  if (n.clickable) {
    flags.push("click");
  }
  if (n.editable) {
    flags.push("edit");
  }
  if (n.scrollable) {
    flags.push("scroll");
  }
  if (detailed) {
    if (n.checkable) {
      flags.push("check");
    }
    if (n.checked) {
      flags.push("checked");
    }
    if (n.enabled === false) {
      flags.push("disabled");
    }
  }
  if (flags.length > 0) {
    parts.push(`(${flags.join(",")})`);
  }
  if (Array.isArray(n.bounds) && n.bounds.length >= 4) {
    parts.push(`[${n.bounds.join(",")}]`);
    if (detailed) {
      const w = Number(n.bounds[2]) - Number(n.bounds[0]);
      const h = Number(n.bounds[3]) - Number(n.bounds[1]);
      if (w > 0 && h > 0) {
        const cx = Math.round((Number(n.bounds[0]) + Number(n.bounds[2])) / 2);
        const cy = Math.round((Number(n.bounds[1]) + Number(n.bounds[3])) / 2);
        parts.push(`${w}x${h}@(${cx},${cy})`);
      }
    }
  }
  return parts.join(" ");
}

function appendDetailedTreeLines(treeNodes, depth, lines) {
  if (!Array.isArray(treeNodes) || treeNodes.length === 0) {
    return;
  }
  let indent = "";
  for (let d = 0; d < depth; d += 1) {
    indent += "  ";
  }
  for (let i = 0; i < treeNodes.length; i += 1) {
    const item = treeNodes[i];
    if (!item || typeof item !== "object") {
      continue;
    }
    if (item.group) {
      const boundsStr =
        Array.isArray(item.bounds) && item.bounds.length >= 4
          ? ` [${item.bounds.join(",")}]`
          : "";
      lines.push(`${indent}▾ ${item.className || "Group"}${boundsStr}`);
      appendDetailedTreeLines(item.children, depth + 1, lines);
    } else {
      lines.push(`${indent}${formatNodeLine(item, true)}`);
      if (Array.isArray(item.children) && item.children.length > 0) {
        appendDetailedTreeLines(item.children, depth + 1, lines);
      }
    }
  }
}

function formatDumpSummary(dumpResult, options) {
  if (!dumpResult || typeof dumpResult !== "object") {
    return "화면 분석 결과가 없습니다.";
  }

  const detailed = Boolean(options && options.detailed);
  const lines = [];
  lines.push(`패키지: ${dumpResult.packageName || "(알 수 없음)"}`);
  lines.push(`화면 해시: ${dumpResult.screenHash || "-"}`);
  lines.push(
    `감지 요소: ${(dumpResult.nodes && dumpResult.nodes.length) || 0}개` +
      ` (로딩 중: ${dumpResult.hasLoadingIndicator ? "예" : "아니오"})`
  );
  if (dumpResult.stats) {
    const truncNote = dumpResult.stats.truncated ? " / 상한 절단" : "";
    lines.push(
      `통계: 전체 ${dumpResult.stats.totalRawNodes || 0} / 제외 창 ${dumpResult.stats.excludedWindows || 0}${truncNote}`
    );
  }

  const nodes = Array.isArray(dumpResult.nodes) ? dumpResult.nodes : [];
  lines.push(
    detailed
      ? `--- 전체 화면 요소 상세 (${nodes.length}개) ---`
      : "--- 주요 화면 요소 (최대 30개) ---"
  );

  if (nodes.length === 0) {
    if (dumpResult.stats && dumpResult.stats.excludedWindows > 0) {
      lines.push(
        "※ 안내: 현재 활성 화면이 설정 앱 또는 시스템 UI로만 감지되어 제외되었습니다. 분석할 대상 앱을 화면에 띄운 상태에서 다시 눌러주세요."
      );
    } else {
      lines.push(
        "※ 안내: 화면 요소를 읽지 못했습니다. 대상 앱이 활성화되어 있는지 확인하거나, 접근성 서비스를 껐다가 다시 켜주세요."
      );
    }
    return lines.join("\n");
  }

  if (detailed) {
    if (Array.isArray(dumpResult.tree) && dumpResult.tree.length > 0) {
      appendDetailedTreeLines(dumpResult.tree, 0, lines);
    } else {
      for (let d = 0; d < nodes.length; d += 1) {
        lines.push(formatNodeLine(nodes[d], true));
      }
    }
    return lines.join("\n");
  }

  const limit = nodes.length > 30 ? 30 : nodes.length;
  for (let i = 0; i < limit; i += 1) {
    lines.push(formatNodeLine(nodes[i], false));
  }

  if (nodes.length > limit) {
    lines.push(`... 외 ${nodes.length - limit}개 요소`);
  }

  return lines.join("\n");
}

function normalizeMode(mode) {
  if (mode === "panel" || mode === "expanded") {
    return "panel";
  }
  if (mode === "running") {
    return "running";
  }
  if (mode === "result") {
    return "result";
  }
  return "dock";
}

function normalizeTab(tab) {
  if (tab === "analysis" || tab === "log") {
    return "analysis";
  }
  return "macro";
}

function createFloatingPanel(deps) {
  const options = deps || {};
  const adapter = options.adapter;
  const onStop = typeof options.onStop === "function" ? options.onStop : function () {};
  const onResume = typeof options.onResume === "function" ? options.onResume : function () {};
  const onDump = typeof options.onDump === "function" ? options.onDump : function () {};
  const onRunMacro = typeof options.onRunMacro === "function" ? options.onRunMacro : function () {};
  const onDeleteMacro =
    typeof options.onDeleteMacro === "function" ? options.onDeleteMacro : function () {};
  const onUpdateMacro =
    typeof options.onUpdateMacro === "function" ? options.onUpdateMacro : function () {};
  const onRenameMacro =
    typeof options.onRenameMacro === "function" ? options.onRenameMacro : function () {};
  const onDuplicateMacro =
    typeof options.onDuplicateMacro === "function" ? options.onDuplicateMacro : function () {};
  const onEditStepValue =
    typeof options.onEditStepValue === "function" ? options.onEditStepValue : function () {};
  const onAppendRecord =
    typeof options.onAppendRecord === "function" ? options.onAppendRecord : function () {};
  const onCloseService =
    typeof options.onCloseService === "function" ? options.onCloseService : function () {};
  const onOpenSettings =
    typeof options.onOpenSettings === "function" ? options.onOpenSettings : function () {};
  const onPanelOpen =
    typeof options.onPanelOpen === "function" ? options.onPanelOpen : function () {};
  const onMacroTabOpen =
    typeof options.onMacroTabOpen === "function" ? options.onMacroTabOpen : function () {};
  const onDockPositionChange =
    typeof options.onDockPositionChange === "function"
      ? options.onDockPositionChange
      : function () {};
  const onCopyText = typeof options.onCopyText === "function" ? options.onCopyText : function () {};
  const onToggleRecord =
    typeof options.onToggleRecord === "function" ? options.onToggleRecord : function () {};
  const onModeChange =
    typeof options.onModeChange === "function" ? options.onModeChange : function () {};
  const decisionAutoLogThresholdMs =
    typeof options.decisionAutoLogThresholdMs === "number" &&
    isFinite(options.decisionAutoLogThresholdMs) &&
    options.decisionAutoLogThresholdMs > 0
      ? options.decisionAutoLogThresholdMs
      : 30000;
  const maxExecutionLogs = 120;

  let floatWin = null;
  let currentMode = "dock";
  let currentTab = "macro";
  let analysisSubView = "log"; // "log" | "analysis"
  let isVisible = false;
  let preferredFullscreen = false;
  let isFullscreen = false;
  let exitConfirmVisible = false;
  let pendingDeleteMacroId = "";
  let isRecordingDemo = false;
  let recordingStepCount = 0;
  let runningProgressRatio = 0;
  let panelBaseWidthDp = 320;
  let hudBaseWidthDp = 328;
  let panelWindowHeightDp = 360;
  let compactPanelMode = false;
  let runningLogScrollHeightDp = 160;
  let macroScrollHeightDp = 200;
  let analysisScrollHeightDp = 152;
  let lastMetricsKey = "";
  let layoutPassSeq = 0;
  let lastStatus = "대기 중";
  let lastStatusState = "idle";
  let dockEdge = options.initialDockEdge === "right" ? "right" : "left";
  let dockYRatio =
    typeof options.initialDockYRatio === "number" && isFinite(options.initialDockYRatio)
      ? Math.max(0, Math.min(1, options.initialDockYRatio))
      : 0.22;

  let lastDumpResult = null;
  let lastDumpText = "";
  let dumpDetailExpanded = false;
  let lastDumpMeta = "하단의 [화면 분석] 버튼을 눌러 UI 요소를 확인하세요";
  let executionLogs = [];
  let macrosList = [];
  let editingMacroId = "";
  let expandedStepIndices = {};
  let openDropdownStepIndex = -1;
  let contextInfo = {
    targetPackage: "",
    hasAccessibility: true,
    hasApiKey: true,
    stopBeforePay: true,
    skipPermissions: false,
    decisionModel: "gemini-decision-1"
  };

  let stopPending = false;
  let paused = false;
  let pauseReason = "";
  let runningLogExpanded = false;
  let runningHudDragged = false;
  let currentResult = null;
  let runningTicker = {
    title: "작업 실행 중",
    subtitle: "잠시만 기다려 주세요...",
    dotState: "running"
  };

  let decisionStartedAt = null;
  let decisionStepKey = null;
  let decisionAutoLogTriggered = false;
  let decisionAutoLogTimer = null;
  let decisionTickTimer = null;

  let idleDimTimer = null;
  let resultDismissTimer = null;
  let snapAnimator = null;
  let highlightWin = null;
  let highlightTimer = null;
  let highlightAnimator = null;
  let highlightDisplayMode = null;
  let highlightingBounds = null;
  let panelHiddenForHighlight = false;
  let configCallbacks = null;

  function runUi(fn) {
    if (adapter && typeof adapter.runOnUi === "function") {
      adapter.runOnUi(fn);
      return;
    }
    fn();
  }

  function getScreenMetrics() {
    if (adapter && typeof adapter.getScreenMetrics === "function") {
      const m = adapter.getScreenMetrics();
      if (m && m.width > 0 && m.height > 0) {
        return { width: Number(m.width), height: Number(m.height) };
      }
    }
    return { width: 1080, height: 2400 };
  }

  function getDensity() {
    try {
      if (typeof context !== "undefined" && context && typeof context.getResources === "function") {
        const dm = context.getResources().getDisplayMetrics();
        if (dm && dm.density > 0) {
          return Number(dm.density);
        }
      }
    } catch (err) {
      // Fallback to standard xxhdpi density
    }
    return 3;
  }

  function dpToPx(dp) {
    return Math.round(Number(dp) * getDensity());
  }

  function readSystemDimenPx(name, fallbackDp) {
    try {
      if (typeof context !== "undefined" && context && typeof context.getResources === "function") {
        const res = context.getResources();
        const resId = res.getIdentifier(name, "dimen", "android");
        if (resId > 0) {
          return Number(res.getDimensionPixelSize(resId)) || dpToPx(fallbackDp);
        }
      }
    } catch (err) {
      // Ignore dimen lookup failure
    }
    return dpToPx(fallbackDp);
  }

  let lastMeasuredWindowOrigin = null;

  function readWindowSystemInsets() {
    try {
      if (
        typeof android === "undefined" ||
        !android ||
        !android.os ||
        !android.os.Build ||
        !android.os.Build.VERSION ||
        Number(android.os.Build.VERSION.SDK_INT) < 30 ||
        typeof context === "undefined" ||
        !context ||
        typeof context.getSystemService !== "function"
      ) {
        return null;
      }
      const wm = context.getSystemService(android.content.Context.WINDOW_SERVICE);
      if (!wm || typeof wm.getCurrentWindowMetrics !== "function") {
        return null;
      }
      const wmMetrics = wm.getCurrentWindowMetrics();
      if (!wmMetrics || typeof wmMetrics.getWindowInsets !== "function") {
        return null;
      }
      const wi = wmMetrics.getWindowInsets();
      if (!wi || typeof wi.getInsetsIgnoringVisibility !== "function") {
        return null;
      }
      const typeMask =
        android.view.WindowInsets.Type.systemBars() |
        android.view.WindowInsets.Type.displayCutout();
      const ins = wi.getInsetsIgnoringVisibility(typeMask);
      if (!ins) {
        return null;
      }
      return {
        top: Math.max(0, Number(ins.top) || 0),
        bottom: Math.max(0, Number(ins.bottom) || 0),
        left: Math.max(0, Number(ins.left) || 0),
        right: Math.max(0, Number(ins.right) || 0)
      };
    } catch (err) {
      return null;
    }
  }

  function getSafeInsets() {
    const metrics = getScreenMetrics();
    const isLandscape = metrics.width > metrics.height;
    const sysInsets = readWindowSystemInsets();
    if (sysInsets) {
      return {
        top: sysInsets.top + dpToPx(4),
        bottom: Math.max(sysInsets.bottom + dpToPx(6), isLandscape ? dpToPx(12) : dpToPx(6)),
        left: sysInsets.left + (isLandscape ? dpToPx(8) : 0),
        right: sysInsets.right + (isLandscape ? dpToPx(8) : 0)
      };
    }
    const statusBarPx = readSystemDimenPx("status_bar_height", 28);
    const navBarPx = readSystemDimenPx("navigation_bar_height", 32);
    return {
      top: statusBarPx + dpToPx(4),
      bottom: isLandscape ? dpToPx(12) : navBarPx + dpToPx(6),
      left: isLandscape ? dpToPx(8) : 0,
      right: isLandscape ? dpToPx(8) : 0
    };
  }

  function measureWindowOriginOffset() {
    if (!floatWin || !isVisible) {
      return null;
    }
    if (typeof floatWin.getX !== "function" || typeof floatWin.getY !== "function") {
      return null;
    }
    const targetView = floatWin.rootBox || floatWin.viewDock || floatWin.viewPanel;
    if (!targetView || typeof targetView.getLocationOnScreen !== "function") {
      return null;
    }
    try {
      if (typeof targetView.getWidth === "function" && Number(targetView.getWidth()) <= 0) {
        return null;
      }
      if (typeof targetView.getHeight === "function" && Number(targetView.getHeight()) <= 0) {
        return null;
      }
      let loc;
      if (typeof java !== "undefined" && java.lang && java.lang.reflect && java.lang.reflect.Array) {
        loc = java.lang.reflect.Array.newInstance(java.lang.Integer.TYPE, 2);
      } else {
        loc = [0, 0];
      }
      targetView.getLocationOnScreen(loc);
      const screenX = Number(loc[0]);
      const screenY = Number(loc[1]);
      const winX = Number(floatWin.getX());
      const winY = Number(floatWin.getY());
      if (!isFinite(screenX) || !isFinite(screenY) || !isFinite(winX) || !isFinite(winY)) {
        return null;
      }
      const ox = Math.round(screenX - winX);
      const oy = Math.round(screenY - winY);
      if (ox < -200 || ox > 400 || oy < -200 || oy > 400) {
        return null;
      }
      lastMeasuredWindowOrigin = { x: ox, y: oy };
      return lastMeasuredWindowOrigin;
    } catch (err) {
      return null;
    }
  }

  function getWindowOriginOffset() {
    const measured = measureWindowOriginOffset();
    if (measured) {
      return measured;
    }
    if (lastMeasuredWindowOrigin) {
      return lastMeasuredWindowOrigin;
    }
    // Before first layout on real Android, floaty.rawWindow coordinates start below the status bar.
    if (
      typeof context !== "undefined" &&
      context &&
      typeof context.getResources === "function"
    ) {
      const metrics = getScreenMetrics();
      const isLandscape = metrics.width > metrics.height;
      const sysInsets = readWindowSystemInsets();
      const topBarPx = sysInsets ? sysInsets.top : readSystemDimenPx("status_bar_height", 28);
      return {
        x: sysInsets ? sysInsets.left : 0,
        y: isLandscape ? 0 : topBarPx
      };
    }
    return { x: 0, y: 0 };
  }

  function parseColorInt(hex) {
    try {
      if (typeof android !== "undefined" && android.graphics && android.graphics.Color) {
        return android.graphics.Color.parseColor(hex);
      }
      if (typeof colors !== "undefined" && colors && typeof colors.parseColor === "function") {
        return colors.parseColor(hex);
      }
    } catch (err) {
      return null;
    }
    return null;
  }

  function setTextColorSafe(view, hex) {
    if (!view || typeof view.setTextColor !== "function" || !hex) {
      return;
    }
    const c = parseColorInt(hex);
    if (c !== null) {
      try {
        view.setTextColor(c);
      } catch (err) {
        // Ignore color apply error
      }
    }
  }

  function createGradientDrawable(bgHex, cornerDpOrRadii, strokeDp, strokeHex) {
    if (
      typeof android === "undefined" ||
      !android.graphics ||
      !android.graphics.drawable ||
      !android.graphics.drawable.GradientDrawable
    ) {
      return null;
    }
    const drawable = new android.graphics.drawable.GradientDrawable();
    const bgInt = parseColorInt(bgHex);
    if (bgInt !== null) {
      drawable.setColor(bgInt);
    }

    if (Array.isArray(cornerDpOrRadii) && cornerDpOrRadii.length === 8) {
      if (typeof java !== "undefined" && java.lang && java.lang.reflect && java.lang.Float) {
        const arr = java.lang.reflect.Array.newInstance(java.lang.Float.TYPE, 8);
        for (let i = 0; i < 8; i += 1) {
          arr[i] = dpToPx(cornerDpOrRadii[i]);
        }
        drawable.setCornerRadii(arr);
      }
    } else if (typeof cornerDpOrRadii === "number") {
      drawable.setCornerRadius(dpToPx(cornerDpOrRadii));
    }

    if (strokeDp && strokeHex) {
      const strokeInt = parseColorInt(strokeHex);
      if (strokeInt !== null) {
        drawable.setStroke(Math.max(1, dpToPx(strokeDp)), strokeInt);
      }
    }
    return drawable;
  }

  function applyBackgroundDrawable(view, bgHex, cornerDpOrRadii, strokeDp, strokeHex) {
    if (!view || typeof view.setBackground !== "function") {
      return;
    }
    try {
      const drawable = createGradientDrawable(bgHex, cornerDpOrRadii, strokeDp, strokeHex);
      if (drawable) {
        view.setBackground(drawable);
      }
    } catch (err) {
      // Ignore drawable styling failure in mocks or restricted skins
    }
  }

  function applyFullscreenIconButton(view, isExitIcon) {
    if (!view) {
      return;
    }
    try {
      if (typeof view.setContentDescription === "function") {
        view.setContentDescription(isExitIcon ? "기본 크기로 복원" : "전체화면 보기");
      }
    } catch (err) {
      // Ignore content description failure
    }

    try {
      if (
        typeof android !== "undefined" &&
        android.graphics &&
        android.graphics.Bitmap &&
        android.graphics.Canvas &&
        android.graphics.Paint &&
        android.graphics.drawable &&
        android.graphics.drawable.BitmapDrawable &&
        android.graphics.drawable.LayerDrawable &&
        typeof context !== "undefined" &&
        context &&
        typeof context.getResources === "function" &&
        typeof view.setBackground === "function"
      ) {
        const bgDrawable = createGradientDrawable(COLORS.elevatedStrong, 8);
        const wPx = Math.max(24, dpToPx(36));
        const hPx = Math.max(24, dpToPx(34));
        const bmp = android.graphics.Bitmap.createBitmap(
          wPx,
          hPx,
          android.graphics.Bitmap.Config.ARGB_8888
        );
        const canvas = new android.graphics.Canvas(bmp);
        const paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        const iconColor = parseColorInt("#E5E7EB");
        if (iconColor !== null) {
          paint.setColor(iconColor);
        }
        paint.setStyle(android.graphics.Paint.Style.STROKE);
        paint.setStrokeWidth(Math.max(2, dpToPx(1.8)));
        paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
        paint.setStrokeJoin(android.graphics.Paint.Join.ROUND);

        const iconSize = dpToPx(14);
        const left = (wPx - iconSize) / 2;
        const top = (hPx - iconSize) / 2;
        const right = left + iconSize;
        const bottom = top + iconSize;

        if (isExitIcon) {
          const cx = wPx / 2;
          const cy = hPx / 2;
          const gap = dpToPx(1.8);
          const x1 = cx - gap;
          const x2 = cx + gap;
          const y1 = cy - gap;
          const y2 = cy + gap;
          // Four inward-facing corner brackets matching 14dp outer bounds
          canvas.drawLine(left, y1, x1, y1, paint);
          canvas.drawLine(x1, y1, x1, top, paint);
          canvas.drawLine(right, y1, x2, y1, paint);
          canvas.drawLine(x2, y1, x2, top, paint);
          canvas.drawLine(left, y2, x1, y2, paint);
          canvas.drawLine(x1, y2, x1, bottom, paint);
          canvas.drawLine(right, y2, x2, y2, paint);
          canvas.drawLine(x2, y2, x2, bottom, paint);
        } else {
          const arm = dpToPx(4.5);
          // Four outward-facing corner brackets
          canvas.drawLine(left, top + arm, left, top, paint);
          canvas.drawLine(left, top, left + arm, top, paint);
          canvas.drawLine(right - arm, top, right, top, paint);
          canvas.drawLine(right, top, right, top + arm, paint);
          canvas.drawLine(left, bottom - arm, left, bottom, paint);
          canvas.drawLine(left, bottom, left + arm, bottom, paint);
          canvas.drawLine(right - arm, bottom, right, bottom, paint);
          canvas.drawLine(right, bottom, right, bottom - arm, paint);
        }

        const iconDrawable = new android.graphics.drawable.BitmapDrawable(
          context.getResources(),
          bmp
        );
        if (bgDrawable) {
          view.setBackground(new android.graphics.drawable.LayerDrawable([bgDrawable, iconDrawable]));
        } else {
          view.setBackground(iconDrawable);
        }
        if (typeof view.setText === "function") {
          view.setText("");
        }
        return;
      }
    } catch (err2) {
      // Fallback to crisp text glyph below
    }

    applyBackgroundDrawable(view, COLORS.elevatedStrong, 8);
    if (typeof view.setText === "function") {
      try {
        view.setText(isExitIcon ? "❐" : "⛶");
      } catch (err3) {
        // Ignore fallback text error
      }
    }
  }

  function applyEditPencilIconButton(view) {
    if (!view) {
      return;
    }
    try {
      if (typeof view.setContentDescription === "function") {
        view.setContentDescription("매크로 이름 변경");
      }
    } catch (err) {
      // Ignore content description failure
    }

    try {
      if (
        typeof android !== "undefined" &&
        android.graphics &&
        android.graphics.Bitmap &&
        android.graphics.Canvas &&
        android.graphics.Paint &&
        android.graphics.Path &&
        android.graphics.drawable &&
        android.graphics.drawable.BitmapDrawable &&
        android.graphics.drawable.LayerDrawable &&
        typeof context !== "undefined" &&
        context &&
        typeof context.getResources === "function" &&
        typeof view.setBackground === "function"
      ) {
        const bgDrawable = createGradientDrawable(COLORS.elevatedStrong, 8);
        const wPx = Math.max(24, dpToPx(32));
        const hPx = Math.max(24, dpToPx(30));
        const bmp = android.graphics.Bitmap.createBitmap(
          wPx,
          hPx,
          android.graphics.Bitmap.Config.ARGB_8888
        );
        const canvas = new android.graphics.Canvas(bmp);
        const paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        const iconColor = parseColorInt("#E5E7EB");
        if (iconColor !== null) {
          paint.setColor(iconColor);
        }
        paint.setStyle(android.graphics.Paint.Style.STROKE);
        paint.setStrokeWidth(Math.max(1.8, dpToPx(1.5)));
        paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
        paint.setStrokeJoin(android.graphics.Paint.Join.ROUND);

        const cx = wPx / 2;
        const cy = hPx / 2;
        const half = dpToPx(6.5);
        const left = cx - half;
        const top = cy - half + dpToPx(0.8);
        const right = cx + half - dpToPx(0.8);
        const bottom = cy + half;

        // Open square box (left, bottom, partial top, partial right)
        const boxPath = new android.graphics.Path();
        boxPath.moveTo(cx + dpToPx(0.8), top);
        boxPath.lineTo(left, top);
        boxPath.lineTo(left, bottom);
        boxPath.lineTo(right, bottom);
        boxPath.lineTo(right, cy - dpToPx(0.4));
        canvas.drawPath(boxPath, paint);

        // Diagonal pencil shaft + tip pointing into the box
        const pTopX = cx + half + dpToPx(0.5);
        const pTopY = cy - half - dpToPx(0.5);
        const pMidX = cx - dpToPx(0.6);
        const pMidY = cy + dpToPx(0.6);
        canvas.drawLine(pTopX, pTopY, pMidX, pMidY, paint);
        // Pencil nib triangle hint
        canvas.drawLine(pMidX, pMidY, pMidX - dpToPx(1.4), pMidY + dpToPx(1.4), paint);

        const iconDrawable = new android.graphics.drawable.BitmapDrawable(
          context.getResources(),
          bmp
        );
        if (bgDrawable) {
          view.setBackground(new android.graphics.drawable.LayerDrawable([bgDrawable, iconDrawable]));
        } else {
          view.setBackground(iconDrawable);
        }
        if (typeof view.setText === "function") {
          view.setText("");
        }
        return;
      }
    } catch (err2) {
      // Fallback to text glyph below
    }

    applyBackgroundDrawable(view, COLORS.elevatedStrong, 8);
    if (typeof view.setText === "function") {
      try {
        view.setText("✎");
      } catch (err3) {
        // Ignore fallback text error
      }
    }
  }

  function applyDuplicateIconButton(view) {
    if (!view) {
      return;
    }
    try {
      if (typeof view.setContentDescription === "function") {
        view.setContentDescription("매크로 복제");
      }
    } catch (err) {
      // Ignore content description failure
    }

    try {
      if (
        typeof android !== "undefined" &&
        android.graphics &&
        android.graphics.Bitmap &&
        android.graphics.Canvas &&
        android.graphics.Paint &&
        android.graphics.Path &&
        android.graphics.RectF &&
        android.graphics.drawable &&
        android.graphics.drawable.BitmapDrawable &&
        android.graphics.drawable.LayerDrawable &&
        typeof context !== "undefined" &&
        context &&
        typeof context.getResources === "function" &&
        typeof view.setBackground === "function"
      ) {
        const bgDrawable = createGradientDrawable(COLORS.elevatedStrong, 8);
        const wPx = Math.max(24, dpToPx(32));
        const hPx = Math.max(24, dpToPx(30));
        const bmp = android.graphics.Bitmap.createBitmap(
          wPx,
          hPx,
          android.graphics.Bitmap.Config.ARGB_8888
        );
        const canvas = new android.graphics.Canvas(bmp);
        const paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        const iconColor = parseColorInt("#E5E7EB");
        if (iconColor !== null) {
          paint.setColor(iconColor);
        }
        paint.setStyle(android.graphics.Paint.Style.STROKE);
        paint.setStrokeWidth(Math.max(1.8, dpToPx(1.5)));
        paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
        paint.setStrokeJoin(android.graphics.Paint.Join.ROUND);

        const cx = wPx / 2;
        const cy = hPx / 2;
        const boxW = dpToPx(9.2);
        const boxH = dpToPx(10.6);
        const shift = dpToPx(2.8);
        const radius = dpToPx(1.6);

        // Front rounded rectangle (bottom-right)
        const fLeft = cx - boxW / 2 + shift / 2;
        const fTop = cy - boxH / 2 + shift / 2;
        const fRight = fLeft + boxW;
        const fBottom = fTop + boxH;
        canvas.drawRoundRect(
          new android.graphics.RectF(fLeft, fTop, fRight, fBottom),
          radius,
          radius,
          paint
        );

        // Back rectangle outline (top-left L-shape behind the front rectangle)
        const bLeft = fLeft - shift;
        const bTop = fTop - shift;
        const bRight = bLeft + boxW;
        const bBottom = bTop + boxH;
        const backPath = new android.graphics.Path();
        backPath.moveTo(bLeft + dpToPx(1.2), bBottom);
        backPath.lineTo(bLeft + radius, bBottom);
        backPath.quadTo(bLeft, bBottom, bLeft, bBottom - radius);
        backPath.lineTo(bLeft, bTop + radius);
        backPath.quadTo(bLeft, bTop, bLeft + radius, bTop);
        backPath.lineTo(bRight - radius, bTop);
        backPath.quadTo(bRight, bTop, bRight, bTop + radius);
        backPath.lineTo(bRight, fTop - dpToPx(0.8));
        canvas.drawPath(backPath, paint);

        const iconDrawable = new android.graphics.drawable.BitmapDrawable(
          context.getResources(),
          bmp
        );
        if (bgDrawable) {
          view.setBackground(new android.graphics.drawable.LayerDrawable([bgDrawable, iconDrawable]));
        } else {
          view.setBackground(iconDrawable);
        }
        if (typeof view.setText === "function") {
          view.setText("");
        }
        return;
      }
    } catch (err2) {
      // Fallback to text glyph below
    }

    applyBackgroundDrawable(view, COLORS.elevatedStrong, 8);
    if (typeof view.setText === "function") {
      try {
        view.setText("⧉");
      } catch (err3) {
        // Ignore fallback text error
      }
    }
  }

  function applyFocusFlag(focusable) {
    if (!floatWin) {
      return;
    }
    try {
      if (focusable) {
        if (typeof floatWin.requestFocus === "function") {
          floatWin.requestFocus();
        }
      } else if (typeof floatWin.disableFocus === "function") {
        floatWin.disableFocus();
      }
    } catch (err) {
      try {
        if (
          typeof android !== "undefined" &&
          android.view &&
          android.view.WindowManager &&
          floatWin.getWindowManager &&
          floatWin.getLayoutParams
        ) {
          const FLAG_NOT_FOCUSABLE = android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
          const lp = floatWin.getLayoutParams();
          if (focusable) {
            lp.flags = lp.flags & ~FLAG_NOT_FOCUSABLE;
          } else {
            lp.flags = lp.flags | FLAG_NOT_FOCUSABLE;
          }
          floatWin.getWindowManager().updateViewLayout(floatWin.getRootView(), lp);
        }
      } catch (err2) {
        // Ignore on unsupported mock environments
      }
    }
  }

  function hideSoftKeyboard() {
    if (!floatWin) {
      return;
    }
    try {
      if (
        typeof context !== "undefined" &&
        context &&
        typeof android !== "undefined" &&
        android.view &&
        android.view.inputmethod &&
        android.view.inputmethod.InputMethodManager
      ) {
        const imm = context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE);
        const tokenView = floatWin.rootBox;
        if (imm && tokenView && typeof tokenView.getWindowToken === "function") {
          imm.hideSoftInputFromWindow(tokenView.getWindowToken(), 0);
        }
      }
    } catch (err) {
      // Ignore keyboard dismiss error
    }
  }

  function clearIdleDimTimer() {
    if (idleDimTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(idleDimTimer);
      idleDimTimer = null;
    }
  }

  function clearResultTimer() {
    if (resultDismissTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(resultDismissTimer);
      resultDismissTimer = null;
    }
  }

  function clearDecisionTimers() {
    if (decisionAutoLogTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(decisionAutoLogTimer);
      decisionAutoLogTimer = null;
    }
    if (decisionTickTimer !== null && typeof clearInterval === "function") {
      clearInterval(decisionTickTimer);
      decisionTickTimer = null;
    }
  }

  function getDecisionElapsedSeconds() {
    if (decisionStartedAt === null) {
      return 0;
    }
    const now = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
    return Math.max(0, Math.floor((now - decisionStartedAt) / 1000));
  }

  function stopDecisionTracking() {
    const wasTracking = decisionStartedAt !== null;
    decisionStartedAt = null;
    decisionStepKey = null;
    decisionAutoLogTriggered = false;
    clearDecisionTimers();
    if (wasTracking && currentMode === "running" && runningLogExpanded) {
      renderRunningLogDrawer();
    }
  }

  function startDecisionTracking(stepKey) {
    const key = String(stepKey || "decision");
    if (decisionStartedAt !== null && decisionStepKey === key) {
      return;
    }
    clearDecisionTimers();
    decisionStartedAt = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
    decisionStepKey = key;
    decisionAutoLogTriggered = false;

    if (typeof setTimeout === "function") {
      decisionAutoLogTimer = setTimeout(function () {
        decisionAutoLogTimer = null;
        if (currentMode !== "running" || decisionStartedAt === null || decisionStepKey !== key) {
          return;
        }
        if (decisionAutoLogTriggered) {
          return;
        }
        decisionAutoLogTriggered = true;
        const secLabel = Math.max(1, Math.round(decisionAutoLogThresholdMs / 1000));
        const timeTag = floatingDrag.formatClockTime(
          adapter && typeof adapter.now === "function" ? adapter.now() : Date.now()
        );
        appendLog(
          `[${timeTag}] [지연] 동작 판단이 ${secLabel}초를 초과하여 로그 보기를 자동으로 열었습니다`
        );
        if (!runningLogExpanded) {
          setRunningLogExpanded(true, { autoOpened: true });
        } else {
          renderRunningLogDrawer();
        }
      }, decisionAutoLogThresholdMs);
    }

    if (typeof setInterval === "function") {
      decisionTickTimer = setInterval(function () {
        if (currentMode !== "running" || decisionStartedAt === null) {
          clearDecisionTimers();
          return;
        }
        if (runningLogExpanded) {
          renderRunningLogDrawer();
        }
      }, 1000);
    }

    if (runningLogExpanded) {
      renderRunningLogDrawer();
    }
  }

  function cancelSnapAnimation() {
    if (snapAnimator) {
      try {
        if (typeof snapAnimator.cancel === "function") {
          snapAnimator.cancel();
        }
      } catch (err) {
        // Ignore animator cancel error
      }
      snapAnimator = null;
    }
  }

  function setDockAlpha(alpha) {
    if (!floatWin || !floatWin.viewDock || typeof floatWin.viewDock.setAlpha !== "function") {
      return;
    }
    try {
      floatWin.viewDock.setAlpha(alpha);
    } catch (err) {
      // Ignore alpha error
    }
  }

  function scheduleIdleDim() {
    clearIdleDimTimer();
    setDockAlpha(1.0);
    if (currentMode !== "dock" || typeof setTimeout !== "function") {
      return;
    }
    idleDimTimer = setTimeout(function () {
      idleDimTimer = null;
      if (currentMode === "dock" && floatWin) {
        runUi(function () {
          setDockAlpha(0.74);
        });
      }
    }, 3000);
  }

  function styleDockEdgeShape(shapeMode) {
    if (!floatWin || !floatWin.viewDock) {
      return;
    }
    let radii = [22, 22, 22, 22, 22, 22, 22, 22];
    if (shapeMode === "left") {
      radii = [0, 0, 22, 22, 22, 22, 0, 0];
    } else if (shapeMode === "right") {
      radii = [22, 22, 0, 0, 0, 0, 22, 22];
    }
    applyBackgroundDrawable(floatWin.viewDock, COLORS.surface, radii, 1, COLORS.border);
  }

  function getViewSize(view, fallbackWdp, fallbackHdp) {
    let w = 0;
    let h = 0;
    if (view) {
      try {
        if (typeof view.getWidth === "function") {
          w = Number(view.getWidth()) || 0;
        }
        if (typeof view.getHeight === "function") {
          h = Number(view.getHeight()) || 0;
        }
      } catch (err) {
        // Fallback below
      }
    }
    return {
      w: w > 0 ? w : dpToPx(fallbackWdp),
      h: h > 0 ? h : dpToPx(fallbackHdp)
    };
  }

  function animateSnapPosition(targetX, targetY) {
    if (!floatWin || typeof floatWin.setPosition !== "function") {
      return;
    }
    cancelSnapAnimation();
    const startX = typeof floatWin.getX === "function" ? Number(floatWin.getX()) || 0 : targetX;
    const startY = typeof floatWin.getY === "function" ? Number(floatWin.getY()) || 0 : targetY;

    if (Math.abs(startX - targetX) <= 2 && Math.abs(startY - targetY) <= 2) {
      floatWin.setPosition(targetX, targetY);
      return;
    }

    try {
      if (
        typeof android !== "undefined" &&
        android.animation &&
        android.animation.ValueAnimator &&
        typeof android.animation.ValueAnimator.ofFloat === "function"
      ) {
        const anim = android.animation.ValueAnimator.ofFloat(0, 1);
        anim.setDuration(180);
        anim.addUpdateListener(function (animation) {
          if (!floatWin) {
            return;
          }
          const fraction = Number(animation.getAnimatedValue()) || 0;
          const nx = floatingDrag.interpolate(startX, targetX, fraction);
          const ny = floatingDrag.interpolate(startY, targetY, fraction);
          floatWin.setPosition(nx, ny);
        });
        snapAnimator = anim;
        anim.start();
        return;
      }
    } catch (err) {
      // Fall back to immediate snap
    }

    floatWin.setPosition(targetX, targetY);
  }

  function requestLayoutSafe(view) {
    if (!view || typeof view.requestLayout !== "function") {
      return;
    }
    try {
      view.requestLayout();
    } catch (err) {
      // Ignore requestLayout failure in mock environments
    }
  }

  function schedulePostLayoutPlacement(expectedMode, expectedFullscreen) {
    layoutPassSeq += 1;
    const seq = layoutPassSeq;
    if (!floatWin || !floatWin.rootBox || typeof floatWin.rootBox.post !== "function") {
      return;
    }
    try {
      floatWin.rootBox.post(function () {
        if (
          !floatWin ||
          seq !== layoutPassSeq ||
          currentMode !== expectedMode ||
          isFullscreen !== expectedFullscreen ||
          isFullscreen
        ) {
          return;
        }
        placeWindowForCurrentMode({ useExpectedSize: false });
      });
    } catch (err) {
      // Ignore post error in mock environments
    }
  }

  function computeCurrentResponsiveLayout() {
    const metrics = getScreenMetrics();
    const insets = getSafeInsets();
    const layout = floatingDrag.computeResponsiveOverlayLayout(
      metrics.width,
      metrics.height,
      getDensity(),
      insets
    );
    panelBaseWidthDp = layout.panelWidthDp;
    hudBaseWidthDp = layout.hudWidthDp;
    panelWindowHeightDp = layout.panelWindowHeightDp;
    compactPanelMode = Boolean(layout.compactPanelMode);
    runningLogScrollHeightDp = layout.runningLogScrollHeightDp;
    macroScrollHeightDp = layout.macroScrollHeightDp;
    analysisScrollHeightDp = layout.analysisScrollHeightDp;
    lastMetricsKey = `${metrics.width}x${metrics.height}`;
    return layout;
  }

  function applyPanelChromeDensity(compact) {
    if (!floatWin) {
      return;
    }
    const isCompact = Boolean(compact);
    const MATCH_PARENT =
      typeof android !== "undefined" && android.view && android.view.ViewGroup
        ? android.view.ViewGroup.LayoutParams.MATCH_PARENT
        : -1;
    const VISIBLE =
      typeof android !== "undefined" && android.view && android.view.View
        ? android.view.View.VISIBLE
        : 0;
    const GONE =
      typeof android !== "undefined" && android.view && android.view.View
        ? android.view.View.GONE
        : 8;

    setLayoutDimsSafe(floatWin.panelHeader, MATCH_PARENT, dpToPx(isCompact ? 32 : 44));
    setLayoutDimsSafe(floatWin.btnOpenSettings, dpToPx(isCompact ? 32 : 36), dpToPx(isCompact ? 26 : 34));
    setLayoutDimsSafe(floatWin.btnToggleFullscreen, dpToPx(isCompact ? 32 : 36), dpToPx(isCompact ? 26 : 34));
    setLayoutDimsSafe(floatWin.btnCollapsePanel, dpToPx(isCompact ? 32 : 36), dpToPx(isCompact ? 26 : 34));

    if (floatWin.contextStrip && typeof floatWin.contextStrip.setVisibility === "function") {
      floatWin.contextStrip.setVisibility(isCompact ? GONE : VISIBLE);
    }
    setLayoutDimsSafe(floatWin.contextStrip, MATCH_PARENT, dpToPx(30));

    setLayoutDimsSafe(floatWin.tabBar, MATCH_PARENT, dpToPx(isCompact ? 26 : 34));
    setLayoutDimsSafe(floatWin.tabMacro, undefined, dpToPx(isCompact ? 22 : 28), undefined);
    setLayoutDimsSafe(floatWin.tabAnalysis, undefined, dpToPx(isCompact ? 22 : 28), undefined);

    const padX = dpToPx(isCompact ? 10 : 12);
    const padY = dpToPx(isCompact ? 6 : 12);
    const padTargets = [floatWin.tabContentMacro, floatWin.tabContentAnalysis];
    for (let i = 0; i < padTargets.length; i += 1) {
      const target = padTargets[i];
      if (target && typeof target.setPadding === "function") {
        try {
          target.setPadding(padX, padY, padX, padY);
        } catch (err) {
          // Ignore padding error in mock environments
        }
      }
    }

    setLayoutDimsSafe(floatWin.analysisSubBar, MATCH_PARENT, dpToPx(isCompact ? 26 : 34));
    setLayoutDimsSafe(floatWin.btnToggleLogs, undefined, dpToPx(isCompact ? 26 : 34), undefined);
    setLayoutDimsSafe(floatWin.btnTestSubTab, undefined, dpToPx(isCompact ? 26 : 34), undefined);
    setLayoutDimsSafe(floatWin.btnCopyOutput, undefined, dpToPx(isCompact ? 26 : 34), undefined);

    if (floatWin.tvAnalysisMeta && typeof floatWin.tvAnalysisMeta.setVisibility === "function") {
      floatWin.tvAnalysisMeta.setVisibility(isCompact ? GONE : VISIBLE);
    }
    const bottomBtnH = dpToPx(isCompact ? 28 : 36);
    setLayoutDimsSafe(floatWin.analysisBottomBar, MATCH_PARENT, bottomBtnH);
    setLayoutDimsSafe(floatWin.btnScanScreen, undefined, bottomBtnH, undefined);
    setLayoutDimsSafe(floatWin.btnToggleDumpDetail, undefined, bottomBtnH, undefined);

    if (floatWin.exitConfirmCard && typeof floatWin.exitConfirmCard.setPadding === "function") {
      try {
        floatWin.exitConfirmCard.setPadding(
          dpToPx(isCompact ? 12 : 16),
          dpToPx(isCompact ? 10 : 16),
          dpToPx(isCompact ? 12 : 16),
          dpToPx(isCompact ? 10 : 16)
        );
      } catch (err2) {
        // Ignore padding error in mock environments
      }
    }
  }

  function syncResponsiveDimensions(force) {
    const metrics = getScreenMetrics();
    const key = `${metrics.width}x${metrics.height}`;
    if (!force && key === lastMetricsKey && floatWin) {
      return false;
    }
    lastMeasuredWindowOrigin = null;
    computeCurrentResponsiveLayout();
    if (!floatWin) {
      return true;
    }

    const MATCH_PARENT =
      typeof android !== "undefined" && android.view && android.view.ViewGroup
        ? android.view.ViewGroup.LayoutParams.MATCH_PARENT
        : -1;
    const WRAP_CONTENT =
      typeof android !== "undefined" && android.view && android.view.ViewGroup
        ? android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        : -2;

    setLayoutDimsSafe(floatWin.viewRunning, dpToPx(hudBaseWidthDp), WRAP_CONTENT);
    setLayoutDimsSafe(floatWin.viewResult, dpToPx(hudBaseWidthDp), WRAP_CONTENT);
    setLayoutDimsSafe(floatWin.runningLogScroll, MATCH_PARENT, dpToPx(runningLogScrollHeightDp));

    if (!isFullscreen) {
      setLayoutDimsSafe(floatWin.panelContainer, dpToPx(panelBaseWidthDp), dpToPx(panelWindowHeightDp));
      setLayoutDimsSafe(floatWin.viewPanel, MATCH_PARENT, MATCH_PARENT);
      setLayoutDimsSafe(floatWin.tabContentMacro, MATCH_PARENT, 0, 1);
      setLayoutDimsSafe(floatWin.tabContentAnalysis, MATCH_PARENT, 0, 1);
      setLayoutDimsSafe(floatWin.macroListScroll, MATCH_PARENT, 0, 1);
      setLayoutDimsSafe(floatWin.analysisScroll, MATCH_PARENT, 0, 1);
      applyPanelChromeDensity(compactPanelMode);
    } else {
      applyPanelChromeDensity(false);
    }

    requestLayoutSafe(floatWin.viewRunning);
    requestLayoutSafe(floatWin.panelContainer);
    requestLayoutSafe(floatWin.rootBox);
    return true;
  }

  function handleConfigurationChange() {
    if (!floatWin) {
      computeCurrentResponsiveLayout();
      return;
    }
    runUi(function () {
      try {
        syncResponsiveDimensions(true);
        if (currentMode === "panel" && isFullscreen) {
          applyFullscreenLayout(true);
        } else {
          placeWindowForCurrentMode({ useExpectedSize: true, preserveRunningPos: false });
          schedulePostLayoutPlacement(currentMode, isFullscreen);
        }
      } catch (err) {
        // Ignore configuration change error
      }
    });
  }

  function placeWindowForCurrentMode(opts) {
    if (!floatWin || typeof floatWin.setPosition !== "function") {
      return;
    }
    syncResponsiveDimensions(false);
    const useExpected = Boolean(opts && opts.useExpectedSize);
    const preserveRunningPos = Boolean(opts && opts.preserveRunningPos);
    const metrics = getScreenMetrics();
    const insets = getSafeInsets();
    const origin = getWindowOriginOffset();

    if (currentMode === "dock") {
      const dockSize = useExpected
        ? { w: dpToPx(62), h: dpToPx(44) }
        : getViewSize(floatWin.viewDock, 62, 44);
      const pos = floatingDrag.computeDockPositionFromState(
        dockEdge,
        dockYRatio,
        dockSize.w,
        dockSize.h,
        metrics.width,
        metrics.height,
        insets
      );
      dockEdge = pos.edge;
      dockYRatio = pos.yRatio;
      styleDockEdgeShape(dockEdge);
      const winPos = floatingDrag.toWindowPosition(pos.x, pos.y, origin);
      floatWin.setPosition(winPos.x, winPos.y);
      return;
    }

    if (currentMode === "panel") {
      if (isFullscreen) {
        floatWin.setPosition(0, 0);
        return;
      }
      const panelW = Math.min(dpToPx(panelBaseWidthDp), Math.max(dpToPx(240), metrics.width - dpToPx(24)));
      const maxCompactH = Math.max(
        dpToPx(120),
        Math.min(
          Math.floor(metrics.height / 2),
          metrics.height - insets.top - insets.bottom - dpToPx(16)
        )
      );
      let targetW = panelW;
      let targetH = Math.min(dpToPx(panelWindowHeightDp), maxCompactH);
      if (!useExpected) {
        const panelSize = getViewSize(
          floatWin.panelContainer || floatWin.viewPanel,
          panelBaseWidthDp,
          panelWindowHeightDp
        );
        targetW = Math.min(panelW, panelSize.w);
        targetH = Math.min(panelSize.h, maxCompactH);
      }
      const pos = floatingDrag.computePanelPosition(
        targetW,
        targetH,
        metrics.width,
        metrics.height,
        insets,
        dpToPx(8)
      );
      const winPos = floatingDrag.toWindowPosition(pos.x, pos.y, origin);
      floatWin.setPosition(winPos.x, winPos.y);
      return;
    }

    if (currentMode === "running") {
      const expectedHdp = runningLogExpanded ? 52 + 44 + runningLogScrollHeightDp : 52;
      const hudSize = useExpected
        ? { w: dpToPx(hudBaseWidthDp), h: dpToPx(expectedHdp) }
        : getViewSize(floatWin.viewRunning, hudBaseWidthDp, expectedHdp);
      if (preserveRunningPos && runningHudDragged && typeof floatWin.getX === "function" && typeof floatWin.getY === "function") {
        const curWinX = Number(floatWin.getX()) || 0;
        const curWinY = Number(floatWin.getY()) || 0;
        const curScreen = floatingDrag.toScreenPosition(curWinX, curWinY, origin);
        const clamped = floatingDrag.clampPosition(
          curScreen.x,
          curScreen.y,
          hudSize.w,
          hudSize.h,
          metrics.width,
          metrics.height,
          insets
        );
        const winPos = floatingDrag.toWindowPosition(clamped.x, clamped.y, origin);
        floatWin.setPosition(winPos.x, winPos.y);
        return;
      }
      const pos = floatingDrag.computeRunningHudPosition(
        hudSize.w,
        hudSize.h,
        metrics.width,
        metrics.height,
        insets,
        dpToPx(8)
      );
      const winPos = floatingDrag.toWindowPosition(pos.x, pos.y, origin);
      floatWin.setPosition(winPos.x, winPos.y);
      return;
    }

    if (currentMode === "result") {
      const resSize = useExpected
        ? { w: dpToPx(hudBaseWidthDp), h: dpToPx(50) }
        : getViewSize(floatWin.viewResult, hudBaseWidthDp, 50);
      const pos = floatingDrag.computeRunningHudPosition(
        resSize.w,
        resSize.h,
        metrics.width,
        metrics.height,
        insets,
        dpToPx(8)
      );
      const winPos = floatingDrag.toWindowPosition(pos.x, pos.y, origin);
      floatWin.setPosition(winPos.x, winPos.y);
    }
  }

  function setLayoutDimsSafe(view, widthPx, heightPx, weightVal) {
    if (!view || typeof view.getLayoutParams !== "function" || typeof view.setLayoutParams !== "function") {
      return;
    }
    try {
      const lp = view.getLayoutParams();
      if (!lp) {
        return;
      }
      if (widthPx !== undefined) {
        lp.width = widthPx;
      }
      if (heightPx !== undefined) {
        lp.height = heightPx;
      }
      if (weightVal !== undefined && lp.weight !== undefined) {
        lp.weight = weightVal;
      }
      view.setLayoutParams(lp);
    } catch (err) {
      // Ignore layout param error in mock environments
    }
  }

  function applyFullscreenLayout(enabled, opts) {
    if (!floatWin) {
      return;
    }
    computeCurrentResponsiveLayout();
    const skipPlace = Boolean(opts && opts.skipPlace);
    const full = Boolean(enabled) && currentMode === "panel";
    const wasFull = isFullscreen;
    isFullscreen = full;

    try {
      if (floatWin.btnToggleFullscreen) {
        applyFullscreenIconButton(floatWin.btnToggleFullscreen, full);
      }

      const MATCH_PARENT =
        typeof android !== "undefined" && android.view && android.view.ViewGroup
          ? android.view.ViewGroup.LayoutParams.MATCH_PARENT
          : -1;
      const WRAP_CONTENT =
        typeof android !== "undefined" && android.view && android.view.ViewGroup
          ? android.view.ViewGroup.LayoutParams.WRAP_CONTENT
          : -2;

      if (full) {
        const insets = getSafeInsets();
        const origin = getWindowOriginOffset();
        setLayoutDimsSafe(floatWin.rootBox, MATCH_PARENT, MATCH_PARENT);
        setLayoutDimsSafe(floatWin.panelContainer, MATCH_PARENT, MATCH_PARENT);
        setLayoutDimsSafe(floatWin.viewPanel, MATCH_PARENT, MATCH_PARENT);
        if (floatWin.viewPanel && typeof floatWin.viewPanel.setPadding === "function") {
          floatWin.viewPanel.setPadding(
            Math.max(0, insets.left - origin.x),
            Math.max(0, insets.top - origin.y),
            insets.right,
            insets.bottom
          );
        }
        applyBackgroundDrawable(floatWin.viewPanel, COLORS.surfaceFullscreen, 0);
        applyBackgroundDrawable(floatWin.panelHeader, COLORS.elevated, 0);

        setLayoutDimsSafe(floatWin.tabContentMacro, MATCH_PARENT, 0, 1);
        setLayoutDimsSafe(floatWin.tabContentAnalysis, MATCH_PARENT, 0, 1);
        setLayoutDimsSafe(floatWin.macroListScroll, MATCH_PARENT, 0, 1);
        setLayoutDimsSafe(floatWin.analysisScroll, MATCH_PARENT, 0, 1);
        applyPanelChromeDensity(false);
      } else {
        setLayoutDimsSafe(floatWin.rootBox, WRAP_CONTENT, WRAP_CONTENT);
        setLayoutDimsSafe(floatWin.panelContainer, dpToPx(panelBaseWidthDp), dpToPx(panelWindowHeightDp));
        setLayoutDimsSafe(floatWin.viewPanel, MATCH_PARENT, MATCH_PARENT);
        if (floatWin.viewPanel && typeof floatWin.viewPanel.setPadding === "function") {
          floatWin.viewPanel.setPadding(0, 0, 0, 0);
        }
        applyBackgroundDrawable(floatWin.viewPanel, COLORS.surface, 16, 1, COLORS.border);
        applyBackgroundDrawable(floatWin.panelHeader, COLORS.elevated, [16, 16, 16, 16, 0, 0, 0, 0]);

        setLayoutDimsSafe(floatWin.tabContentMacro, MATCH_PARENT, 0, 1);
        setLayoutDimsSafe(floatWin.tabContentAnalysis, MATCH_PARENT, 0, 1);
        setLayoutDimsSafe(floatWin.macroListScroll, MATCH_PARENT, 0, 1);
        setLayoutDimsSafe(floatWin.analysisScroll, MATCH_PARENT, 0, 1);
        applyPanelChromeDensity(compactPanelMode);
      }

      if (typeof floatWin.setSize === "function") {
        if (full) {
          floatWin.setSize(-1, -1);
        } else {
          floatWin.setSize(-2, -2);
        }
      }

      requestLayoutSafe(floatWin.panelContainer);
      requestLayoutSafe(floatWin.rootBox);

      if (!skipPlace) {
        if (full) {
          if (typeof floatWin.setPosition === "function") {
            floatWin.setPosition(0, 0);
          }
        } else if (currentMode === "panel") {
          placeWindowForCurrentMode({ useExpectedSize: wasFull });
          schedulePostLayoutPlacement("panel", false);
        }
      }
    } catch (err) {
      // Ignore fullscreen layout toggle error
    }
  }

  function setFullscreen(enabled) {
    preferredFullscreen = Boolean(enabled);
    if (preferredFullscreen && currentMode !== "panel") {
      return;
    }
    isFullscreen = preferredFullscreen && currentMode === "panel";
    if (!floatWin) {
      return;
    }
    runUi(function () {
      applyFullscreenLayout(preferredFullscreen);
    });
  }

  function setExitConfirmVisible(visible) {
    exitConfirmVisible = Boolean(visible);
    if (!exitConfirmVisible) {
      pendingDeleteMacroId = "";
    }
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        if (exitConfirmVisible && !pendingDeleteMacroId) {
          if (floatWin.tvExitConfirmTitle) {
            floatWin.tvExitConfirmTitle.setText("종료하시겠습니까?");
          }
          if (floatWin.tvExitConfirmSub) {
            floatWin.tvExitConfirmSub.setText("실행 중인 작업이 있다면 안전하게 중단됩니다.");
          }
          if (floatWin.btnConfirmExit) {
            floatWin.btnConfirmExit.setText("종료");
          }
        }
        if (
          floatWin.exitConfirmOverlay &&
          typeof android !== "undefined" &&
          android.view &&
          android.view.View
        ) {
          floatWin.exitConfirmOverlay.setVisibility(
            exitConfirmVisible ? android.view.View.VISIBLE : android.view.View.GONE
          );
        }
      } catch (err) {
        // Ignore modal visibility error
      }
    });
  }

  function showDeleteMacroConfirm(macroId) {
    const matched = findMacroById(macroId);
    if (!matched) {
      return false;
    }
    pendingDeleteMacroId = String(matched.id);
    exitConfirmVisible = true;
    if (!floatWin) {
      return true;
    }
    runUi(function () {
      try {
        if (floatWin.tvExitConfirmTitle) {
          floatWin.tvExitConfirmTitle.setText("매크로를 삭제하시겠습니까?");
        }
        if (floatWin.tvExitConfirmSub) {
          floatWin.tvExitConfirmSub.setText(`"${String(matched.name || matched.id)}"은(는) 삭제 후 복구할 수 없습니다.`);
        }
        if (floatWin.btnConfirmExit) {
          floatWin.btnConfirmExit.setText("삭제");
        }
        if (
          floatWin.exitConfirmOverlay &&
          typeof android !== "undefined" &&
          android.view &&
          android.view.View
        ) {
          floatWin.exitConfirmOverlay.setVisibility(android.view.View.VISIBLE);
        }
      } catch (err) {
        // Ignore delete modal error
      }
    });
    return true;
  }

  function attachTouchController(targetView, opts) {
    if (!targetView || typeof targetView.setOnTouchListener !== "function" || !floatWin) {
      return;
    }
    const cfg = opts || {};
    let startRawX = 0;
    let startRawY = 0;
    let winX = 0;
    let winY = 0;
    let downAt = 0;
    let dragged = false;

    targetView.setOnTouchListener(function (view, event) {
      if (!event || typeof event.getAction !== "function") {
        return false;
      }
      if (cfg.disableWhenFullscreen && isFullscreen) {
        return false;
      }
      const action = event.getAction();
      const ACTION_DOWN = typeof event.ACTION_DOWN === "number" ? event.ACTION_DOWN : 0;
      const ACTION_UP = typeof event.ACTION_UP === "number" ? event.ACTION_UP : 1;
      const ACTION_MOVE = typeof event.ACTION_MOVE === "number" ? event.ACTION_MOVE : 2;
      const ACTION_CANCEL = typeof event.ACTION_CANCEL === "number" ? event.ACTION_CANCEL : 3;

      if (action === ACTION_DOWN) {
        cancelSnapAnimation();
        if (cfg.isDock) {
          clearIdleDimTimer();
          setDockAlpha(1.0);
        }
        startRawX = Number(event.getRawX()) || 0;
        startRawY = Number(event.getRawY()) || 0;
        winX = typeof floatWin.getX === "function" ? Number(floatWin.getX()) || 0 : 0;
        winY = typeof floatWin.getY === "function" ? Number(floatWin.getY()) || 0 : 0;
        downAt = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
        dragged = false;
        return true;
      }

      if (action === ACTION_MOVE) {
        const dx = (Number(event.getRawX()) || 0) - startRawX;
        const dy = (Number(event.getRawY()) || 0) - startRawY;
        const now = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();

        if (!dragged && !floatingDrag.isTapGesture(dx, dy, 0, dpToPx(8), 350)) {
          dragged = true;
          if (cfg.isDock) {
            styleDockEdgeShape("free");
          }
        }

        if (!dragged) {
          return true;
        }

        const metrics = getScreenMetrics();
        const insets = getSafeInsets();
        const origin = getWindowOriginOffset();
        const size = getViewSize(
          cfg.measureView || targetView,
          cfg.fallbackWdp || 62,
          cfg.fallbackHdp || 44
        );
        const targetScreen = floatingDrag.toScreenPosition(winX + dx, winY + dy, origin);
        const clampedScreen = floatingDrag.clampPosition(
          targetScreen.x,
          targetScreen.y,
          size.w,
          size.h,
          metrics.width,
          metrics.height,
          insets
        );
        const clampedWin = floatingDrag.toWindowPosition(clampedScreen.x, clampedScreen.y, origin);
        if (typeof floatWin.setPosition === "function") {
          floatWin.setPosition(clampedWin.x, clampedWin.y);
        }
        if (now && cfg.isDock) {
          setDockAlpha(1.0);
        }
        return true;
      }

      if (action === ACTION_UP || action === ACTION_CANCEL) {
        const dx = (Number(event.getRawX()) || 0) - startRawX;
        const dy = (Number(event.getRawY()) || 0) - startRawY;
        const now = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
        const durationMs = Math.max(0, now - downAt);

        if (!dragged && floatingDrag.isTapGesture(dx, dy, durationMs, dpToPx(8), 350)) {
          if (typeof cfg.onTap === "function") {
            cfg.onTap();
          }
          return true;
        }

        const curX = typeof floatWin.getX === "function" ? Number(floatWin.getX()) || 0 : winX + dx;
        const curY = typeof floatWin.getY === "function" ? Number(floatWin.getY()) || 0 : winY + dy;
        const metrics = getScreenMetrics();
        const insets = getSafeInsets();
        const origin = getWindowOriginOffset();
        const curScreen = floatingDrag.toScreenPosition(curX, curY, origin);
        const size = getViewSize(
          cfg.measureView || targetView,
          cfg.fallbackWdp || 62,
          cfg.fallbackHdp || 44
        );

        if (cfg.isDock) {
          const snapped = floatingDrag.computeEdgeSnap(
            curScreen.x,
            curScreen.y,
            size.w,
            size.h,
            metrics.width,
            metrics.height,
            insets
          );
          dockEdge = snapped.edge;
          dockYRatio = snapped.yRatio;
          styleDockEdgeShape(dockEdge);
          const snappedWin = floatingDrag.toWindowPosition(snapped.x, snapped.y, origin);
          animateSnapPosition(snappedWin.x, snappedWin.y);
          scheduleIdleDim();
          onDockPositionChange({
            edge: dockEdge,
            yRatio: dockYRatio
          });
        } else {
          const clampedUp = floatingDrag.clampPosition(
            curScreen.x,
            curScreen.y,
            size.w,
            size.h,
            metrics.width,
            metrics.height,
            insets
          );
          const clampedUpWin = floatingDrag.toWindowPosition(clampedUp.x, clampedUp.y, origin);
          if (typeof floatWin.setPosition === "function") {
            floatWin.setPosition(clampedUpWin.x, clampedUpWin.y);
          }
          if (dragged && typeof cfg.onDragEnd === "function") {
            cfg.onDragEnd(clampedUpWin);
          }
        }
        return true;
      }

      return false;
    });
  }

  function renderContextAndReadiness() {
    if (!floatWin) {
      return;
    }
    const pkg = contextInfo.targetPackage ? String(contextInfo.targetPackage) : "";
    const pkgLabel = pkg ? `대상: ${pkg}` : "대상: 자동화할 앱을 열어주세요";

    const effectiveSkipPermissions = !contextInfo.stopBeforePay && Boolean(contextInfo.skipPermissions);
    let readyDotColor = COLORS.success;
    let badgeText = contextInfo.stopBeforePay
      ? "안전모드 ON"
      : effectiveSkipPermissions
        ? "⚡ Skip permissions"
        : "안전모드 OFF";
    let badgeTextColor = contextInfo.stopBeforePay
      ? "#86EFAC"
      : effectiveSkipPermissions
        ? "#FDE68A"
        : COLORS.textMuted;
    let badgeBg = contextInfo.stopBeforePay
      ? COLORS.successSoft
      : effectiveSkipPermissions
        ? COLORS.warningSoft
        : COLORS.elevated;

    if (!contextInfo.hasAccessibility) {
      readyDotColor = COLORS.warning;
      badgeText = "⚠ 접근성 필요";
      badgeTextColor = "#FDE68A";
      badgeBg = COLORS.warningSoft;
    } else if (!contextInfo.hasApiKey) {
      badgeText = "복구 키 미설정";
      badgeTextColor = COLORS.textMuted;
      badgeBg = COLORS.elevated;
    }

    runUi(function () {
      try {
        if (floatWin.tvTargetApp) {
          floatWin.tvTargetApp.setText(pkgLabel);
        }
        if (floatWin.tvReadinessBadge) {
          floatWin.tvReadinessBadge.setText(badgeText);
          setTextColorSafe(floatWin.tvReadinessBadge, badgeTextColor);
          applyBackgroundDrawable(floatWin.tvReadinessBadge, badgeBg, 6);
        }
        setTextColorSafe(floatWin.dockDot, readyDotColor);
        setTextColorSafe(floatWin.panelStatusDot, readyDotColor);
      } catch (err) {
        // Ignore context render error
      }
    });
  }

  function findMacroById(macroId) {
    const id = String(macroId || "").trim();
    if (!id) {
      return null;
    }
    for (let i = 0; i < macrosList.length; i += 1) {
      if (macrosList[i] && String(macrosList[i].id) === id) {
        return macrosList[i];
      }
    }
    return null;
  }

  function openMacroEditor(macroId) {
    const matched = findMacroById(macroId);
    if (!matched) {
      return false;
    }
    editingMacroId = String(matched.id);
    expandedStepIndices = {};
    openDropdownStepIndex = -1;
    renderMacroList();
    return true;
  }

  function closeMacroEditor() {
    editingMacroId = "";
    expandedStepIndices = {};
    openDropdownStepIndex = -1;
    renderMacroList();
  }

  function toggleEditStepExpanded(stepIndex) {
    const idx = Number(stepIndex);
    if (isNaN(idx) || idx < 0) {
      return;
    }
    expandedStepIndices[idx] = !expandedStepIndices[idx];
    if (!expandedStepIndices[idx] && openDropdownStepIndex === idx) {
      openDropdownStepIndex = -1;
    }
    renderMacroList();
  }

  function updateEditingStepInputMethod(stepIndex, nextMethod) {
    const macro = findMacroById(editingMacroId);
    if (!macro || !Array.isArray(macro.steps)) {
      return false;
    }
    const idx = Number(stepIndex);
    if (isNaN(idx) || idx < 0 || idx >= macro.steps.length) {
      return false;
    }
    const targetStep = macro.steps[idx];
    if (!targetStep || targetStep.type !== "input") {
      return false;
    }
    const normalized = String(nextMethod || "").trim().toLowerCase() === "keyboard" ? "keyboard" : "inject";
    const cloned = JSON.parse(JSON.stringify(macro));
    cloned.steps[idx].inputMethod = normalized;

    for (let i = 0; i < macrosList.length; i += 1) {
      if (macrosList[i] && String(macrosList[i].id) === String(cloned.id)) {
        macrosList[i] = cloned;
        break;
      }
    }
    openDropdownStepIndex = -1;
    onUpdateMacro(cloned);
    renderMacroList();
    return true;
  }

  function moveEditingStep(stepIndex, delta) {
    const macro = findMacroById(editingMacroId);
    if (!macro || !Array.isArray(macro.steps)) {
      return false;
    }
    const idx = Number(stepIndex);
    const targetIdx = idx + Number(delta);
    if (
      isNaN(idx) ||
      isNaN(targetIdx) ||
      idx < 0 ||
      idx >= macro.steps.length ||
      targetIdx < 0 ||
      targetIdx >= macro.steps.length ||
      idx === targetIdx
    ) {
      return false;
    }
    const cloned = JSON.parse(JSON.stringify(macro));
    const moved = cloned.steps.splice(idx, 1)[0];
    cloned.steps.splice(targetIdx, 0, moved);

    for (let i = 0; i < macrosList.length; i += 1) {
      if (macrosList[i] && String(macrosList[i].id) === String(cloned.id)) {
        macrosList[i] = cloned;
        break;
      }
    }
    expandedStepIndices = {};
    expandedStepIndices[targetIdx] = true;
    openDropdownStepIndex = -1;
    onUpdateMacro(cloned);
    renderMacroList();
    return true;
  }

  function deleteEditingStep(stepIndex) {
    const macro = findMacroById(editingMacroId);
    if (!macro || !Array.isArray(macro.steps) || macro.steps.length <= 1) {
      return false;
    }
    const idx = Number(stepIndex);
    if (isNaN(idx) || idx < 0 || idx >= macro.steps.length) {
      return false;
    }
    const cloned = JSON.parse(JSON.stringify(macro));
    cloned.steps.splice(idx, 1);

    for (let i = 0; i < macrosList.length; i += 1) {
      if (macrosList[i] && String(macrosList[i].id) === String(cloned.id)) {
        macrosList[i] = cloned;
        break;
      }
    }
    expandedStepIndices = {};
    openDropdownStepIndex = -1;
    onUpdateMacro(cloned);
    renderMacroList();
    return true;
  }

  function clearHighlightTimer() {
    if (highlightTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
  }

  function stopHighlightAnimator() {
    const targetAnim = highlightAnimator;
    highlightAnimator = null;
    if (!targetAnim) {
      return;
    }
    runUi(function () {
      try {
        if (typeof targetAnim.cancel === "function") {
          targetAnim.cancel();
        }
      } catch (err) {
        // Ignore animator cancel error
      }
    });
  }

  function escapeXmlAttr(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function hideBoundsHighlight(options) {
    const opts = options || {};
    clearHighlightTimer();
    stopHighlightAnimator();
    const targetWin = highlightWin;
    highlightWin = null;
    highlightingBounds = null;
    highlightDisplayMode = null;
    const shouldRestore = panelHiddenForHighlight && opts.restorePanel !== false;
    panelHiddenForHighlight = false;

    if (targetWin) {
      runUi(function () {
        try {
          if (typeof targetWin.close === "function") {
            targetWin.close();
          }
        } catch (err) {
          // Ignore highlight close error
        }
      });
    }
    if (shouldRestore && floatWin) {
      setVisible(true);
    }
  }

  function startHighlightPulseAnimation(targetWin, rect, displayMs) {
    if (!targetWin || !targetWin.highlightBox) {
      return;
    }
    const box = targetWin.highlightBox;
    const pivotX = rect.width / 2;
    const pivotY = rect.height / 2;
    const initialScale = floatingDrag.computeHighlightPulseScale(0);
    try {
      if (typeof box.setPivotX === "function") {
        box.setPivotX(pivotX);
      }
      if (typeof box.setPivotY === "function") {
        box.setPivotY(pivotY);
      }
      if (typeof box.setScaleX === "function") {
        box.setScaleX(initialScale);
      }
      if (typeof box.setScaleY === "function") {
        box.setScaleY(initialScale);
      }
    } catch (initScaleErr) {
      // Ignore scale init error
    }

    if (
      typeof android === "undefined" ||
      !android ||
      !android.animation ||
      !android.animation.ValueAnimator ||
      typeof android.animation.ValueAnimator.ofFloat !== "function"
    ) {
      return;
    }

    try {
      const ValueAnimator = android.animation.ValueAnimator;
      let anim = null;
      if (
        typeof java !== "undefined" &&
        java &&
        java.lang &&
        java.lang.reflect &&
        java.lang.reflect.Array &&
        java.lang.Float
      ) {
        const values = java.lang.reflect.Array.newInstance(java.lang.Float.TYPE, 2);
        values[0] = 0.0;
        values[1] = 1.0;
        anim = ValueAnimator.ofFloat(values);
      } else {
        anim = ValueAnimator.ofFloat(0, 1);
      }
      if (!anim) {
        return;
      }

      const cycleMs = Math.min(900, Math.max(450, Math.floor(displayMs / 2)));
      if (typeof anim.setDuration === "function") {
        anim.setDuration(cycleMs);
      }
      if (typeof anim.setRepeatCount === "function") {
        anim.setRepeatCount(
          typeof ValueAnimator.INFINITE === "number" ? ValueAnimator.INFINITE : -1
        );
      }
      if (typeof anim.setRepeatMode === "function") {
        anim.setRepeatMode(typeof ValueAnimator.RESTART === "number" ? ValueAnimator.RESTART : 1);
      }
      if (
        typeof anim.setInterpolator === "function" &&
        android.view &&
        android.view.animation &&
        android.view.animation.LinearInterpolator
      ) {
        try {
          anim.setInterpolator(new android.view.animation.LinearInterpolator());
        } catch (interpErr) {
          // Ignore interpolator error
        }
      }

      const onUpdate = function (va) {
        try {
          if (!highlightWin || highlightWin !== targetWin || !targetWin.highlightBox) {
            return;
          }
          const rawP = va && typeof va.getAnimatedValue === "function" ? va.getAnimatedValue() : 0;
          const sc = floatingDrag.computeHighlightPulseScale(Number(rawP));
          if (typeof targetWin.highlightBox.setPivotX === "function") {
            targetWin.highlightBox.setPivotX(pivotX);
          }
          if (typeof targetWin.highlightBox.setPivotY === "function") {
            targetWin.highlightBox.setPivotY(pivotY);
          }
          if (typeof targetWin.highlightBox.setScaleX === "function") {
            targetWin.highlightBox.setScaleX(sc);
          }
          if (typeof targetWin.highlightBox.setScaleY === "function") {
            targetWin.highlightBox.setScaleY(sc);
          }
        } catch (frameErr) {
          // Ignore single frame update error
        }
      };

      if (typeof anim.addUpdateListener === "function") {
        if (typeof ValueAnimator.AnimatorUpdateListener === "function") {
          anim.addUpdateListener(
            new ValueAnimator.AnimatorUpdateListener({
              onAnimationUpdate: onUpdate
            })
          );
        } else {
          anim.addUpdateListener({ onAnimationUpdate: onUpdate });
        }
      }

      highlightAnimator = anim;
      if (typeof anim.start === "function") {
        anim.start();
      }
    } catch (animErr) {
      highlightAnimator = null;
    }
  }

  function showBoundsHighlight(bounds, label, durationMs) {
    const metrics = getScreenMetrics();
    const minSizePx = dpToPx(20);
    const rect = floatingDrag.computeBoundsOverlayRect(bounds, metrics.width, metrics.height, {
      minSizePx: minSizePx
    });
    if (!rect) {
      return false;
    }

    const markerDisplay = floatingDrag.resolveHighlightMarkerDisplay(
      rect.width,
      rect.height,
      label,
      getDensity()
    );

    // Measure origin while floatWin is still visible (before setVisible(false))
    const origin = getWindowOriginOffset();
    const highlightPos = floatingDrag.toWindowPosition(rect.left, rect.top, origin);

    hideBoundsHighlight({ restorePanel: false });
    highlightingBounds = [rect.left, rect.top, rect.right, rect.bottom];
    highlightDisplayMode = markerDisplay.mode;

    if (floatWin && isVisible) {
      panelHiddenForHighlight = true;
      setVisible(false);
    }

    const displayMs =
      typeof durationMs === "number" && isFinite(durationMs) && durationMs > 0
        ? Math.floor(durationMs)
        : 2000;

    if (typeof floaty !== "undefined" && floaty && typeof floaty.rawWindow === "function") {
      runUi(function () {
        try {
          const safeMarkerText = escapeXmlAttr(markerDisplay.text);
          const padH = markerDisplay.mode === "icon_only" ? "2" : "4";
          const padV = markerDisplay.mode === "icon_only" ? "0" : "2";
          const visAttr = markerDisplay.mode === "none" ? ' visibility="gone"' : "";
          const created = floaty.rawWindow(
            '<frame id="highlightBox" w="*" h="*" gravity="center">' +
              `  <text id="highlightMarker" text="${safeMarkerText}" textColor="#FFFFFF" textSize="11sp" textStyle="bold" gravity="center" paddingLeft="${padH}" paddingRight="${padH}" paddingTop="${padV}" paddingBottom="${padV}" singleLine="true"${visAttr}/>` +
              "</frame>"
          );
          if (created) {
            highlightWin = created;
            if (typeof created.setTouchable === "function") {
              created.setTouchable(false);
            }
            if (typeof created.disableFocus === "function") {
              created.disableFocus();
            }
            applyBackgroundDrawable(created.highlightBox, "#33EF4444", 6, 3, "#EF4444");
            if (created.highlightMarker) {
              const VIS_VISIBLE =
                typeof android !== "undefined" && android.view && android.view.View
                  ? android.view.View.VISIBLE
                  : 0;
              const VIS_GONE =
                typeof android !== "undefined" && android.view && android.view.View
                  ? android.view.View.GONE
                  : 8;
              if (markerDisplay.mode === "none") {
                if (typeof created.highlightMarker.setVisibility === "function") {
                  created.highlightMarker.setVisibility(VIS_GONE);
                }
              } else {
                applyBackgroundDrawable(created.highlightMarker, "#CCEF4444", 6);
                if (typeof created.highlightMarker.setVisibility === "function") {
                  created.highlightMarker.setVisibility(VIS_VISIBLE);
                }
              }
            }
            if (typeof created.setSize === "function") {
              created.setSize(rect.width, rect.height);
            }
            if (typeof created.setPosition === "function") {
              created.setPosition(highlightPos.x, highlightPos.y);
            }
            startHighlightPulseAnimation(created, rect, displayMs);
          }
        } catch (err) {
          highlightWin = null;
        }
      });
    }

    if (typeof setTimeout === "function") {
      highlightTimer = setTimeout(function () {
        highlightTimer = null;
        hideBoundsHighlight({ restorePanel: true });
      }, displayMs);
    }

    return true;
  }

  function buildMacroCardView(macro, index) {
    const macroId = String((macro && macro.id) || index);
    const steps = macro && Array.isArray(macro.steps) ? macro.steps : [];

    const card = new android.widget.LinearLayout(context);
    card.setOrientation(android.widget.LinearLayout.VERTICAL);
    applyBackgroundDrawable(card, COLORS.elevated, 10, 1, COLORS.border);
    card.setPadding(dpToPx(10), dpToPx(9), dpToPx(10), dpToPx(9));
    const cardLp = new android.widget.LinearLayout.LayoutParams(
      android.view.ViewGroup.LayoutParams.MATCH_PARENT,
      android.view.ViewGroup.LayoutParams.WRAP_CONTENT
    );
    cardLp.setMargins(0, 0, 0, dpToPx(6));
    card.setLayoutParams(cardLp);

    const topRow = new android.widget.LinearLayout(context);
    topRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
    topRow.setGravity(android.view.Gravity.CENTER_VERTICAL);

    const infoCol = new android.widget.LinearLayout(context);
    infoCol.setOrientation(android.widget.LinearLayout.VERTICAL);
    const infoLp = new android.widget.LinearLayout.LayoutParams(
      0,
      android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
      1
    );
    infoLp.setMargins(0, 0, dpToPx(8), 0);
    infoCol.setLayoutParams(infoLp);
    infoCol.setOnClickListener(function () {
      openMacroEditor(macroId);
    });

    const nameTv = new android.widget.TextView(context);
    nameTv.setText(String((macro && macro.name) || macroId));
    nameTv.setTextSize(12);
    nameTv.setTypeface(null, android.graphics.Typeface.BOLD);
    nameTv.setSingleLine(true);
    if (android.text && android.text.TextUtils && android.text.TextUtils.TruncateAt) {
      nameTv.setEllipsize(android.text.TextUtils.TruncateAt.END);
    }
    setTextColorSafe(nameTv, COLORS.textPrimary);

    const metaTv = new android.widget.TextView(context);
    const targetPkgLabel = macro && macro.targetPackage ? `${macro.targetPackage} · ` : "";
    metaTv.setText(`${targetPkgLabel}${steps.length}단계 · 편집 ▸`);
    metaTv.setTextSize(10);
    metaTv.setSingleLine(true);
    if (android.text && android.text.TextUtils && android.text.TextUtils.TruncateAt) {
      metaTv.setEllipsize(android.text.TextUtils.TruncateAt.END);
    }
    setTextColorSafe(metaTv, COLORS.textSecondary);

    infoCol.addView(nameTv);
    infoCol.addView(metaTv);

    const btnPlay = new android.widget.TextView(context);
    btnPlay.setText("▶ 재생");
    btnPlay.setTextSize(11);
    btnPlay.setTypeface(null, android.graphics.Typeface.BOLD);
    btnPlay.setSingleLine(true);
    btnPlay.setGravity(android.view.Gravity.CENTER);
    setTextColorSafe(btnPlay, "#FFFFFF");
    applyBackgroundDrawable(btnPlay, COLORS.primary, 8);
    btnPlay.setLayoutParams(new android.widget.LinearLayout.LayoutParams(dpToPx(64), dpToPx(36)));
    btnPlay.setOnClickListener(function () {
      onRunMacro(macroId);
    });

    topRow.addView(infoCol);
    topRow.addView(btnPlay);
    card.addView(topRow);
    return card;
  }

  function buildEditableStepCardView(step, stepIndex, totalSteps) {
    const isExpanded = Boolean(expandedStepIndices[stepIndex]);
    const isDropdownOpen = openDropdownStepIndex === stepIndex;
    const total = typeof totalSteps === "number" && totalSteps > 0 ? totalSteps : 1;

    const card = new android.widget.LinearLayout(context);
    card.setOrientation(android.widget.LinearLayout.VERTICAL);
    applyBackgroundDrawable(
      card,
      COLORS.elevated,
      10,
      1,
      isExpanded ? COLORS.blueDot : COLORS.border
    );
    card.setPadding(dpToPx(10), dpToPx(8), dpToPx(10), dpToPx(8));
    const cardLp = new android.widget.LinearLayout.LayoutParams(
      android.view.ViewGroup.LayoutParams.MATCH_PARENT,
      android.view.ViewGroup.LayoutParams.WRAP_CONTENT
    );
    cardLp.setMargins(0, 0, 0, dpToPx(6));
    card.setLayoutParams(cardLp);

    const headerRow = new android.widget.LinearLayout(context);
    headerRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
    headerRow.setGravity(android.view.Gravity.CENTER_VERTICAL);
    headerRow.setOnClickListener(function () {
      toggleEditStepExpanded(stepIndex);
    });

    const titleTv = new android.widget.TextView(context);
    titleTv.setText(floatingDrag.formatMacroStepLabel(step, stepIndex));
    titleTv.setTextSize(11);
    titleTv.setTypeface(null, android.graphics.Typeface.BOLD);
    titleTv.setSingleLine(!isExpanded);
    if (!isExpanded && android.text && android.text.TextUtils && android.text.TextUtils.TruncateAt) {
      titleTv.setEllipsize(android.text.TextUtils.TruncateAt.END);
    }
    setTextColorSafe(titleTv, COLORS.textPrimary);
    const titleLp = new android.widget.LinearLayout.LayoutParams(
      0,
      android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
      1
    );
    titleLp.setMargins(0, 0, dpToPx(6), 0);
    titleTv.setLayoutParams(titleLp);

    const arrowTv = new android.widget.TextView(context);
    arrowTv.setText(isExpanded ? "▴" : "▾");
    arrowTv.setTextSize(12);
    setTextColorSafe(arrowTv, COLORS.textSecondary);

    headerRow.addView(titleTv);
    headerRow.addView(arrowTv);
    card.addView(headerRow);

    if (isExpanded) {
      const stepBounds =
        step && step.selector && Array.isArray(step.selector.bounds) && step.selector.bounds.length >= 4
          ? step.selector.bounds
          : null;
      const validRect = stepBounds
        ? floatingDrag.computeBoundsOverlayRect(stepBounds, getScreenMetrics().width, getScreenMetrics().height)
        : null;

      const detailTv = new android.widget.TextView(context);
      detailTv.setText(floatingDrag.formatMacroStepDetails(step, { includeBounds: !validRect }));
      detailTv.setTextSize(10);
      setTextColorSafe(detailTv, COLORS.textMuted);
      applyBackgroundDrawable(detailTv, COLORS.inset, 8, 1, COLORS.border);
      detailTv.setPadding(dpToPx(8), dpToPx(6), dpToPx(8), dpToPx(6));
      const detailLp = new android.widget.LinearLayout.LayoutParams(
        android.view.ViewGroup.LayoutParams.MATCH_PARENT,
        android.view.ViewGroup.LayoutParams.WRAP_CONTENT
      );
      detailLp.setMargins(0, dpToPx(8), 0, 0);
      detailTv.setLayoutParams(detailLp);
      card.addView(detailTv);

      if (validRect) {
        const boundsBtn = new android.widget.TextView(context);
        boundsBtn.setText(
          `📍 위치: [${stepBounds[0]}, ${stepBounds[1]}, ${stepBounds[2]}, ${stepBounds[3]}] (중심 ${validRect.centerX}, ${validRect.centerY}) · 화면에 표시`
        );
        boundsBtn.setTextSize(10);
        boundsBtn.setTypeface(null, android.graphics.Typeface.BOLD);
        setTextColorSafe(boundsBtn, "#93C5FD");
        applyBackgroundDrawable(boundsBtn, COLORS.elevatedStrong, 8, 1, COLORS.blueDot);
        boundsBtn.setPadding(dpToPx(8), dpToPx(6), dpToPx(8), dpToPx(6));
        const boundsBtnLp = new android.widget.LinearLayout.LayoutParams(
          android.view.ViewGroup.LayoutParams.MATCH_PARENT,
          android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        );
        boundsBtnLp.setMargins(0, dpToPx(6), 0, 0);
        boundsBtn.setLayoutParams(boundsBtnLp);
        boundsBtn.setOnClickListener(function () {
          showBoundsHighlight(stepBounds, `${stepIndex + 1}단계`);
        });
        card.addView(boundsBtn);
      }

      if (step && step.type === "input") {
        const currentMethod =
          String(step.inputMethod || "").trim().toLowerCase() === "keyboard" ? "keyboard" : "inject";

        const editRow = new android.widget.LinearLayout(context);
        editRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        editRow.setGravity(android.view.Gravity.CENTER_VERTICAL);
        const editRowLp = new android.widget.LinearLayout.LayoutParams(
          android.view.ViewGroup.LayoutParams.MATCH_PARENT,
          android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        );
        editRowLp.setMargins(0, dpToPx(8), 0, 0);
        editRow.setLayoutParams(editRowLp);

        const labelTv = new android.widget.TextView(context);
        labelTv.setText("입력 방식");
        labelTv.setTextSize(10);
        labelTv.setTypeface(null, android.graphics.Typeface.BOLD);
        setTextColorSafe(labelTv, COLORS.textSecondary);
        const labelLp = new android.widget.LinearLayout.LayoutParams(
          android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
          android.view.ViewGroup.LayoutParams.WRAP_CONTENT
        );
        labelLp.setMargins(0, 0, dpToPx(8), 0);
        labelTv.setLayoutParams(labelLp);

        const dropdownBtn = new android.widget.TextView(context);
        const currentLabel =
          currentMethod === "keyboard" ? "keyboard (소프트키)" : "inject (붙여넣기)";
        dropdownBtn.setText(`${currentLabel} ${isDropdownOpen ? "▴" : "▾"}`);
        dropdownBtn.setTextSize(10);
        dropdownBtn.setTypeface(null, android.graphics.Typeface.BOLD);
        dropdownBtn.setGravity(android.view.Gravity.CENTER_VERTICAL);
        setTextColorSafe(dropdownBtn, "#FFFFFF");
        applyBackgroundDrawable(dropdownBtn, COLORS.elevatedStrong, 8, 1, COLORS.border);
        dropdownBtn.setPadding(dpToPx(10), dpToPx(6), dpToPx(10), dpToPx(6));
        const ddBtnLp = new android.widget.LinearLayout.LayoutParams(
          0,
          android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
          1
        );
        dropdownBtn.setLayoutParams(ddBtnLp);
        dropdownBtn.setOnClickListener(function () {
          openDropdownStepIndex = isDropdownOpen ? -1 : stepIndex;
          renderMacroList();
        });

        editRow.addView(labelTv);
        editRow.addView(dropdownBtn);
        card.addView(editRow);

        if (isDropdownOpen) {
          const menuBox = new android.widget.LinearLayout(context);
          menuBox.setOrientation(android.widget.LinearLayout.VERTICAL);
          applyBackgroundDrawable(menuBox, COLORS.modalCard, 8, 1, COLORS.modalBorder);
          menuBox.setPadding(dpToPx(4), dpToPx(4), dpToPx(4), dpToPx(4));
          const menuLp = new android.widget.LinearLayout.LayoutParams(
            android.view.ViewGroup.LayoutParams.MATCH_PARENT,
            android.view.ViewGroup.LayoutParams.WRAP_CONTENT
          );
          menuLp.setMargins(0, dpToPx(4), 0, 0);
          menuBox.setLayoutParams(menuLp);

          const methodOptions = [
            { value: "keyboard", label: "keyboard (소프트키)" },
            { value: "inject", label: "inject (붙여넣기)" }
          ];
          for (let m = 0; m < methodOptions.length; m += 1) {
            const opt = methodOptions[m];
            const selected = currentMethod === opt.value;
            const optTv = new android.widget.TextView(context);
            optTv.setText((selected ? "✓ " : "   ") + opt.label);
            optTv.setTextSize(10);
            if (selected) {
              optTv.setTypeface(null, android.graphics.Typeface.BOLD);
              applyBackgroundDrawable(optTv, COLORS.primary, 6);
              setTextColorSafe(optTv, "#FFFFFF");
            } else {
              setTextColorSafe(optTv, COLORS.textPrimary);
            }
            optTv.setPadding(dpToPx(8), dpToPx(7), dpToPx(8), dpToPx(7));
            optTv.setOnClickListener(function () {
              updateEditingStepInputMethod(stepIndex, opt.value);
            });
            menuBox.addView(optTv);
          }
          card.addView(menuBox);
        }
      }

      const stepActionRow = new android.widget.LinearLayout(context);
      stepActionRow.setOrientation(android.widget.LinearLayout.HORIZONTAL);
      stepActionRow.setGravity(android.view.Gravity.CENTER_VERTICAL);
      const stepActionLp = new android.widget.LinearLayout.LayoutParams(
        android.view.ViewGroup.LayoutParams.MATCH_PARENT,
        android.view.ViewGroup.LayoutParams.WRAP_CONTENT
      );
      stepActionLp.setMargins(0, dpToPx(8), 0, 0);
      stepActionRow.setLayoutParams(stepActionLp);

      function makeStepActionBtn(text, bgColor, textColor, enabled, onClick) {
        const btn = new android.widget.TextView(context);
        btn.setText(text);
        btn.setTextSize(10);
        btn.setTypeface(null, android.graphics.Typeface.BOLD);
        btn.setSingleLine(true);
        btn.setGravity(android.view.Gravity.CENTER);
        setTextColorSafe(btn, enabled ? textColor : COLORS.textMuted);
        applyBackgroundDrawable(btn, enabled ? bgColor : COLORS.inset, 6);
        btn.setPadding(dpToPx(8), dpToPx(5), dpToPx(8), dpToPx(5));
        const lp = new android.widget.LinearLayout.LayoutParams(0, dpToPx(28), 1);
        lp.setMargins(0, 0, dpToPx(4), 0);
        btn.setLayoutParams(lp);
        if (enabled && typeof onClick === "function") {
          btn.setOnClickListener(onClick);
        }
        return btn;
      }

      stepActionRow.addView(
        makeStepActionBtn("▲ 위로", COLORS.elevatedStrong, COLORS.textPrimary, stepIndex > 0, function () {
          moveEditingStep(stepIndex, -1);
        })
      );
      stepActionRow.addView(
        makeStepActionBtn("▼ 아래", COLORS.elevatedStrong, COLORS.textPrimary, stepIndex < total - 1, function () {
          moveEditingStep(stepIndex, 1);
        })
      );
      if (step && step.type === "input") {
        stepActionRow.addView(
          makeStepActionBtn("값 수정", COLORS.primary, "#FFFFFF", true, function () {
            onEditStepValue(editingMacroId, stepIndex);
          })
        );
      }
      const delBtn = makeStepActionBtn("삭제", COLORS.danger, "#FFFFFF", total > 1, function () {
        deleteEditingStep(stepIndex);
      });
      const delLp = delBtn.getLayoutParams();
      if (delLp && typeof delLp.setMargins === "function") {
        delLp.setMargins(0, 0, 0, 0);
      }
      stepActionRow.addView(delBtn);
      card.addView(stepActionRow);
    }

    return card;
  }

  function renderMacroList() {
    if (!floatWin) {
      return;
    }
    const editingMacro = editingMacroId ? findMacroById(editingMacroId) : null;
    if (editingMacroId && !editingMacro) {
      editingMacroId = "";
      expandedStepIndices = {};
      openDropdownStepIndex = -1;
    }
    const isEditing = Boolean(editingMacro);

    runUi(function () {
      try {
        if (floatWin.tabMacro) {
          floatWin.tabMacro.setText(`매크로 (${macrosList.length})`);
        }

        if (typeof android !== "undefined" && android.view && android.view.View) {
          const VISIBLE = android.view.View.VISIBLE;
          const GONE = android.view.View.GONE;
          const hideTopChrome = currentTab === "macro" && isEditing;
          if (floatWin.contextStrip) {
            floatWin.contextStrip.setVisibility(hideTopChrome ? GONE : VISIBLE);
          }
          if (floatWin.tabBar) {
            floatWin.tabBar.setVisibility(hideTopChrome ? GONE : VISIBLE);
          }
          if (floatWin.macroActionRow) {
            floatWin.macroActionRow.setVisibility(isEditing ? GONE : VISIBLE);
          }
          if (floatWin.macroEditHeader) {
            floatWin.macroEditHeader.setVisibility(isEditing ? VISIBLE : GONE);
          }
        }

        if (isEditing && floatWin.tvEditMacroTitle) {
          floatWin.tvEditMacroTitle.setText(String(editingMacro.name || editingMacro.id));
        }

        const container = floatWin.macroListBox;
        if (
          !container ||
          typeof container.removeAllViews !== "function" ||
          typeof container.addView !== "function" ||
          typeof android === "undefined" ||
          !android.widget ||
          typeof context === "undefined"
        ) {
          return;
        }
        container.removeAllViews();

        if (isEditing) {
          const steps = Array.isArray(editingMacro.steps) ? editingMacro.steps : [];
          if (steps.length === 0) {
            const noStepsTv = new android.widget.TextView(context);
            noStepsTv.setText("저장된 단계가 없습니다.");
            noStepsTv.setTextSize(11);
            setTextColorSafe(noStepsTv, COLORS.textSecondary);
            noStepsTv.setPadding(dpToPx(8), dpToPx(20), dpToPx(8), dpToPx(20));
            noStepsTv.setGravity(android.view.Gravity.CENTER);
            container.addView(noStepsTv);
            return;
          }
          for (let s = 0; s < steps.length; s += 1) {
            try {
              container.addView(buildEditableStepCardView(steps[s], s, steps.length));
            } catch (stepCardErr) {
              appendLog(
                "[UI 오류] 단계 카드 표시 실패: " +
                  ((stepCardErr && stepCardErr.message) || String(stepCardErr))
              );
            }
          }
          return;
        }

        if (macrosList.length === 0) {
          const emptyTv = new android.widget.TextView(context);
          emptyTv.setText(
            "저장된 매크로가 없습니다.\n상단의 [● 녹화] 버튼을 눌러 매크로를 저장하세요."
          );
          emptyTv.setTextSize(11);
          setTextColorSafe(emptyTv, COLORS.textSecondary);
          emptyTv.setPadding(dpToPx(8), dpToPx(20), dpToPx(8), dpToPx(20));
          emptyTv.setGravity(android.view.Gravity.CENTER);
          container.addView(emptyTv);
          return;
        }

        for (let i = 0; i < macrosList.length; i += 1) {
          try {
            container.addView(buildMacroCardView(macrosList[i], i));
          } catch (macroCardErr) {
            appendLog(
              "[UI 오류] 매크로 카드 표시 실패: " +
                ((macroCardErr && macroCardErr.message) || String(macroCardErr))
            );
          }
        }
      } catch (err) {
        appendLog("[UI 오류] 매크로 목록 표시 실패: " + ((err && err.message) || String(err)));
      }
    });
  }

  function getCurrentDumpText() {
    if (lastDumpResult) {
      return formatDumpSummary(lastDumpResult, { detailed: dumpDetailExpanded });
    }
    return lastDumpText;
  }

  function renderAnalysisView() {
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        const isLog = analysisSubView === "log";
        const VISIBLE =
          typeof android !== "undefined" && android.view && android.view.View
            ? android.view.View.VISIBLE
            : 0;
        const GONE =
          typeof android !== "undefined" && android.view && android.view.View
            ? android.view.View.GONE
            : 8;

        if (floatWin.btnToggleLogs) {
          applyBackgroundDrawable(
            floatWin.btnToggleLogs,
            isLog ? COLORS.primary : COLORS.elevatedStrong,
            8
          );
          setTextColorSafe(floatWin.btnToggleLogs, isLog ? "#FFFFFF" : COLORS.textPrimary);
        }
        if (floatWin.btnTestSubTab) {
          applyBackgroundDrawable(
            floatWin.btnTestSubTab,
            isLog ? COLORS.elevatedStrong : COLORS.primary,
            8
          );
          setTextColorSafe(floatWin.btnTestSubTab, isLog ? COLORS.textPrimary : "#FFFFFF");
        }
        if (floatWin.btnCopyOutput) {
          applyBackgroundDrawable(floatWin.btnCopyOutput, COLORS.elevatedStrong, 8);
        }
        if (
          floatWin.analysisBottomBar &&
          typeof floatWin.analysisBottomBar.setVisibility === "function"
        ) {
          floatWin.analysisBottomBar.setVisibility(isLog ? GONE : VISIBLE);
        }
        if (floatWin.btnScanScreen) {
          applyBackgroundDrawable(floatWin.btnScanScreen, COLORS.primary, 8);
          if (typeof floatWin.btnScanScreen.setVisibility === "function") {
            floatWin.btnScanScreen.setVisibility(isLog ? GONE : VISIBLE);
          }
        }
        if (floatWin.btnToggleDumpDetail) {
          const showDetailBtn = !isLog && Boolean(lastDumpResult);
          if (typeof floatWin.btnToggleDumpDetail.setVisibility === "function") {
            floatWin.btnToggleDumpDetail.setVisibility(showDetailBtn ? VISIBLE : GONE);
          }
          if (typeof floatWin.btnToggleDumpDetail.setText === "function") {
            floatWin.btnToggleDumpDetail.setText(dumpDetailExpanded ? "요약 보기" : "자세히 보기");
          }
          applyBackgroundDrawable(
            floatWin.btnToggleDumpDetail,
            dumpDetailExpanded ? COLORS.neutralChip : COLORS.elevatedStrong,
            8
          );
        }

        if (isLog) {
          if (floatWin.tvAnalysisMeta) {
            floatWin.tvAnalysisMeta.setText(`최근 실행 기록 (${executionLogs.length}건)`);
          }
          if (floatWin.analysisOutput) {
            floatWin.analysisOutput.setText(
              executionLogs.length > 0
                ? executionLogs.join("\n")
                : "아직 실행 기록이 없습니다. 매크로를 녹화하거나 실행하면 단계별 로그가 기록됩니다."
            );
          }
        } else {
          if (floatWin.tvAnalysisMeta) {
            floatWin.tvAnalysisMeta.setText(lastDumpMeta);
          }
          if (floatWin.analysisOutput) {
            const displayDump = getCurrentDumpText();
            floatWin.analysisOutput.setText(
              displayDump ||
                "하단의 [화면 분석] 버튼을 눌러 현재 대상 앱에서 읽을 수 있는 버튼과 텍스트를 확인하세요."
            );
          }
        }
        requestLayoutSafe(floatWin.tabContentAnalysis);
      } catch (err) {
        // Ignore analysis view render error
      }
    });
  }

  function renderTabs() {
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        const map = {
          macro: floatWin.tabMacro,
          analysis: floatWin.tabAnalysis
        };
        const keys = ["macro", "analysis"];
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          const btn = map[k];
          if (!btn) {
            continue;
          }
          const active = currentTab === k;
          applyBackgroundDrawable(btn, active ? COLORS.primary : "#00000000", 8);
          setTextColorSafe(btn, active ? "#FFFFFF" : COLORS.textMuted);
        }

        if (typeof android !== "undefined" && android.view && android.view.View) {
          const VISIBLE = android.view.View.VISIBLE;
          const GONE = android.view.View.GONE;
          const isMacroEditing = Boolean(currentTab === "macro" && editingMacroId && findMacroById(editingMacroId));
          if (floatWin.contextStrip) {
            floatWin.contextStrip.setVisibility(isMacroEditing ? GONE : VISIBLE);
          }
          if (floatWin.tabBar) {
            floatWin.tabBar.setVisibility(isMacroEditing ? GONE : VISIBLE);
          }
          if (floatWin.tabContentMacro) {
            floatWin.tabContentMacro.setVisibility(currentTab === "macro" ? VISIBLE : GONE);
          }
          if (floatWin.tabContentAnalysis) {
            floatWin.tabContentAnalysis.setVisibility(currentTab === "analysis" ? VISIBLE : GONE);
          }
        }

        if (currentTab === "analysis") {
          renderAnalysisView();
        } else if (currentTab === "macro") {
          renderMacroList();
        }
      } catch (err) {
        // Ignore tab render error
      }
    });
  }

  function scrollRunningLogToBottom() {
    if (!floatWin || !floatWin.runningLogScroll) {
      return;
    }
    const scrollView = floatWin.runningLogScroll;
    const doScroll = function () {
      try {
        if (
          typeof android !== "undefined" &&
          android.view &&
          android.view.View &&
          typeof scrollView.fullScroll === "function"
        ) {
          const FOCUS_DOWN =
            typeof android.view.View.FOCUS_DOWN === "number" ? android.view.View.FOCUS_DOWN : 130;
          scrollView.fullScroll(FOCUS_DOWN);
        } else if (typeof scrollView.fullScroll === "function") {
          scrollView.fullScroll(130);
        }
      } catch (err) {
        // Ignore auto-scroll error
      }
    };
    if (typeof scrollView.post === "function") {
      try {
        scrollView.post(doScroll);
        return;
      } catch (err2) {
        // Fallback below
      }
    }
    doScroll();
  }

  function renderRunningLogDrawer() {
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        if (floatWin.btnToggleRunLog) {
          floatWin.btnToggleRunLog.setText(runningLogExpanded ? "로그 ▲" : "로그");
          applyBackgroundDrawable(
            floatWin.btnToggleRunLog,
            runningLogExpanded ? COLORS.primary : COLORS.elevatedStrong,
            8
          );
          setTextColorSafe(floatWin.btnToggleRunLog, runningLogExpanded ? "#FFFFFF" : "#E5E7EB");
        }
        if (
          floatWin.runningLogDrawer &&
          typeof android !== "undefined" &&
          android.view &&
          android.view.View
        ) {
          floatWin.runningLogDrawer.setVisibility(
            runningLogExpanded ? android.view.View.VISIBLE : android.view.View.GONE
          );
        }
        if (floatWin.tvRunLogMeta) {
          let metaText = `실행 로그 (${executionLogs.length}건)`;
          if (decisionStartedAt !== null) {
            metaText = `실행 로그 · 복구 판단 ${getDecisionElapsedSeconds()}초 (${executionLogs.length}건)`;
          }
          floatWin.tvRunLogMeta.setText(metaText);
        }
        if (floatWin.runningLogOutput) {
          floatWin.runningLogOutput.setText(
            executionLogs.length > 0
              ? executionLogs.join("\n")
              : "실행 상태 로그가 여기에 실시간으로 표시됩니다."
          );
        }
        if (runningLogExpanded) {
          scrollRunningLogToBottom();
        }
      } catch (err) {
        // Ignore running log drawer render error
      }
    });
  }

  function setRunningLogExpanded(expanded) {
    const next = Boolean(expanded);
    const changed = runningLogExpanded !== next;
    runningLogExpanded = next;
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        syncResponsiveDimensions(false);
        renderRunningLogDrawer();
        if (changed && currentMode === "running") {
          requestLayoutSafe(floatWin.viewRunning);
          requestLayoutSafe(floatWin.rootBox);
          placeWindowForCurrentMode({
            useExpectedSize: true,
            preserveRunningPos: true
          });
          schedulePostLayoutPlacement("running", false);
        }
      } catch (err) {
        // Ignore running log toggle error
      }
    });
  }

  function renderRunningView() {
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        const pausedSubtitle =
          pauseReason === "user_input"
            ? "사용자 입력 감지 · [재개]를 눌러 계속"
            : pauseReason || "[재개]를 눌러 계속";
        if (floatWin.runTitle) {
          floatWin.runTitle.setText(paused ? "일시중지됨" : runningTicker.title || "작업 실행 중");
        }
        if (floatWin.runSubtitle) {
          floatWin.runSubtitle.setText(
            paused ? pausedSubtitle : runningTicker.subtitle || "진행 중..."
          );
        }
        const dotColor =
          paused || runningTicker.dotState === "warning" ? COLORS.warning : COLORS.blueDot;
        setTextColorSafe(floatWin.runDot, dotColor);

        if (floatWin.runProgressFill) {
          const clampedRatio = Math.max(0, Math.min(1, Number(runningProgressRatio) || 0));
          const trackWdp = Math.max(24, hudBaseWidthDp - 24);
          const fillWpx = Math.max(0, Math.round(dpToPx(trackWdp) * clampedRatio));
          setLayoutDimsSafe(floatWin.runProgressFill, fillWpx, undefined, undefined);
        }

        if (
          floatWin.btnResumeRunning &&
          typeof floatWin.btnResumeRunning.setVisibility === "function"
        ) {
          const VISIBLE =
            typeof android !== "undefined" && android.view && android.view.View
              ? android.view.View.VISIBLE
              : 0;
          const GONE =
            typeof android !== "undefined" && android.view && android.view.View
              ? android.view.View.GONE
              : 8;
          floatWin.btnResumeRunning.setVisibility(paused && !stopPending ? VISIBLE : GONE);
        }

        if (floatWin.btnStopRunning) {
          if (stopPending) {
            floatWin.btnStopRunning.setText("중단 중");
            applyBackgroundDrawable(floatWin.btnStopRunning, COLORS.neutralChip, 8);
          } else {
            floatWin.btnStopRunning.setText("■ 중단");
            applyBackgroundDrawable(floatWin.btnStopRunning, COLORS.danger, 8);
          }
        }
        renderRunningLogDrawer();
      } catch (err) {
        // Ignore running HUD render error
      }
    });
  }

  function renderResultView() {
    if (!floatWin || !currentResult) {
      return;
    }
    const type = currentResult.type || "success";
    let iconText = "✓";
    let iconColor = COLORS.success;
    let iconBg = COLORS.successSoft;
    let actionLabel = "기록";

    if (type === "cancelled") {
      iconText = "■";
      iconColor = COLORS.textMuted;
      iconBg = COLORS.elevatedStrong;
      actionLabel = "기록";
    } else if (type === "stopped_before_pay") {
      iconText = "⚠";
      iconColor = COLORS.warning;
      iconBg = COLORS.warningSoft;
      actionLabel = "확인";
    } else if (type === "error") {
      iconText = "✕";
      iconColor = COLORS.dangerText;
      iconBg = COLORS.dangerSoft;
      actionLabel = "기록";
    }
    if (currentResult.actionLabel) {
      actionLabel = String(currentResult.actionLabel);
    }

    runUi(function () {
      try {
        if (floatWin.resultIcon) {
          floatWin.resultIcon.setText(iconText);
          setTextColorSafe(floatWin.resultIcon, iconColor);
          applyBackgroundDrawable(floatWin.resultIcon, iconBg, 11);
        }
        if (floatWin.resultTitle) {
          floatWin.resultTitle.setText(String(currentResult.title || "완료"));
        }
        if (floatWin.resultSub) {
          floatWin.resultSub.setText(String(currentResult.subtitle || ""));
        }
        if (floatWin.btnResultAction) {
          floatWin.btnResultAction.setText(actionLabel);
          applyBackgroundDrawable(floatWin.btnResultAction, COLORS.elevatedStrong, 8);
        }
      } catch (err) {
        // Ignore result pill render error
      }
    });
  }

  function applyStaticThemeDrawables(created) {
    applyBackgroundDrawable(created.viewDock, COLORS.surface, [0, 0, 22, 22, 22, 22, 0, 0], 1, COLORS.border);
    applyBackgroundDrawable(created.viewPanel, COLORS.surface, 16, 1, COLORS.border);
    applyBackgroundDrawable(created.panelHeader, COLORS.elevated, [16, 16, 16, 16, 0, 0, 0, 0]);
    applyBackgroundDrawable(created.btnOpenSettings, COLORS.elevatedStrong, 8);
    applyFullscreenIconButton(created.btnToggleFullscreen, isFullscreen);
    applyBackgroundDrawable(created.btnCollapsePanel, COLORS.elevatedStrong, 8);
    applyBackgroundDrawable(created.tabBar, COLORS.inset, 10, 1, COLORS.border);
    applyBackgroundDrawable(created.btnRecordDemo, COLORS.primary, 10);
    applyBackgroundDrawable(created.btnExitApp, COLORS.danger, 10);
    applyBackgroundDrawable(created.btnEditMacroPlay, COLORS.primary, 8);
    applyEditPencilIconButton(created.btnEditMacroRename);
    applyDuplicateIconButton(created.btnEditMacroDuplicate);
    applyBackgroundDrawable(created.btnEditMacroAppendRecord, COLORS.elevatedStrong, 8);
    applyBackgroundDrawable(created.btnEditMacroDelete, COLORS.danger, 8);
    applyBackgroundDrawable(created.btnEditMacroBack, COLORS.elevatedStrong, 8);
    if (created.tvEditMacroTitle) {
      try {
        if (typeof created.tvEditMacroTitle.setSingleLine === "function") {
          created.tvEditMacroTitle.setSingleLine(true);
        }
        if (
          typeof created.tvEditMacroTitle.setEllipsize === "function" &&
          typeof android !== "undefined" &&
          android.text &&
          android.text.TextUtils &&
          android.text.TextUtils.TruncateAt
        ) {
          created.tvEditMacroTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        }
      } catch (ellipErr) {
        // Ignore ellipsize error outside Android
      }
    }
    applyBackgroundDrawable(created.tvAnalysisMeta, COLORS.elevated, 8);
    applyBackgroundDrawable(created.analysisScroll, COLORS.inset, 10, 1, COLORS.border);
    applyBackgroundDrawable(created.exitConfirmCard, COLORS.modalCard, 14, 1, COLORS.modalBorder);
    if (created.exitConfirmCard && typeof created.exitConfirmCard.getLayoutParams === "function") {
      try {
        const cardLp = created.exitConfirmCard.getLayoutParams();
        if (cardLp) {
          cardLp.height =
            typeof android !== "undefined" && android.view && android.view.ViewGroup
              ? android.view.ViewGroup.LayoutParams.WRAP_CONTENT
              : -2;
          if (typeof android !== "undefined" && android.view && android.view.Gravity) {
            cardLp.gravity = android.view.Gravity.CENTER;
          }
          if (typeof created.exitConfirmCard.setLayoutParams === "function") {
            created.exitConfirmCard.setLayoutParams(cardLp);
          }
        }
      } catch (modalLpErr) {
        // Ignore modal layout param error outside Android
      }
    }
    applyBackgroundDrawable(created.btnCancelExit, COLORS.elevatedStrong, 10);
    applyBackgroundDrawable(created.btnConfirmExit, COLORS.danger, 10);
    applyBackgroundDrawable(created.viewRunning, COLORS.surface, 14, 1, COLORS.border);
    applyBackgroundDrawable(created.runProgressTrack, COLORS.inset, 99);
    applyBackgroundDrawable(created.runProgressFill, COLORS.blueDot, 99);
    applyBackgroundDrawable(created.btnToggleRunLog, COLORS.elevatedStrong, 8);
    applyBackgroundDrawable(created.btnResumeRunning, COLORS.success, 8);
    applyBackgroundDrawable(created.btnStopRunning, COLORS.danger, 8);
    applyBackgroundDrawable(created.btnCopyRunLog, COLORS.elevatedStrong, 6);
    applyBackgroundDrawable(created.runningLogScroll, COLORS.inset, 8, 1, COLORS.border);
    applyBackgroundDrawable(created.viewResult, COLORS.surface, 14, 1, COLORS.border);
    applyBackgroundDrawable(created.btnResultAction, COLORS.elevatedStrong, 8);
    applyBackgroundDrawable(created.btnResultDismiss, COLORS.elevatedStrong, 8);
  }

  function registerOrientationCallbacks() {
    if (configCallbacks) {
      return;
    }
    try {
      if (
        typeof context !== "undefined" &&
        context &&
        typeof context.registerComponentCallbacks === "function" &&
        typeof android !== "undefined" &&
        android.content &&
        android.content.ComponentCallbacks
      ) {
        const cb = new android.content.ComponentCallbacks({
          onConfigurationChanged: function () {
            handleConfigurationChange();
          },
          onLowMemory: function () {}
        });
        context.registerComponentCallbacks(cb);
        configCallbacks = cb;
      }
    } catch (err) {
      configCallbacks = null;
    }
  }

  function unregisterOrientationCallbacks() {
    if (!configCallbacks) {
      return;
    }
    const cb = configCallbacks;
    configCallbacks = null;
    try {
      if (
        typeof context !== "undefined" &&
        context &&
        typeof context.unregisterComponentCallbacks === "function"
      ) {
        context.unregisterComponentCallbacks(cb);
      }
    } catch (err) {
      // Ignore unregister error
    }
  }

  function buildNativeWindow() {
    if (typeof floaty === "undefined" || !floaty || typeof floaty.rawWindow !== "function") {
      return null;
    }

    computeCurrentResponsiveLayout();
    const hudWdp = hudBaseWidthDp;

    const xml =
      '<frame id="rootBox" w="auto" h="auto">' +
      '  <horizontal id="viewDock" h="44" paddingLeft="12" paddingRight="12" gravity="center_vertical">' +
      '    <text id="dockDot" text="●" textColor="#22C55E" textSize="11sp" marginRight="6"/>' +
      '    <text id="dockLabel" text="매크로" textColor="#F9FAFB" textSize="12sp" textStyle="bold" singleLine="true"/>' +
      "  </horizontal>" +
      `  <frame id="panelContainer" visibility="gone" w="${panelBaseWidthDp}" h="${panelWindowHeightDp}">` +
      '    <vertical id="viewPanel" w="*" h="*">' +
      '      <horizontal id="panelHeader" h="44" paddingLeft="12" paddingRight="10" gravity="center_vertical">' +
      '        <text id="panelGrip" text="⋮⋮" textColor="#9CA3AF" textSize="13sp" marginRight="6"/>' +
      '        <text id="panelStatusDot" text="●" textColor="#22C55E" textSize="10sp" marginRight="6"/>' +
      '        <text id="panelTitle" text="매크로" w="0" layout_weight="1" textColor="#F9FAFB" textSize="13sp" textStyle="bold" singleLine="true" ellipsize="end" marginRight="6"/>' +
      '        <text id="btnOpenSettings" text="⚙" w="36" h="34" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="16sp" marginRight="6"/>' +
      '        <text id="btnToggleFullscreen" text="⛶" w="36" h="34" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="16sp" marginRight="6"/>' +
      '        <text id="btnCollapsePanel" text="─" w="36" h="34" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="16sp" textStyle="bold"/>' +
      "      </horizontal>" +
      '      <horizontal id="contextStrip" h="30" paddingLeft="12" paddingRight="12" gravity="center_vertical">' +
      '        <text id="tvTargetApp" text="대상: 확인 중" w="0" layout_weight="1" textColor="#D1D5DB" textSize="11sp" singleLine="true" ellipsize="end" marginRight="6"/>' +
      '        <text id="tvReadinessBadge" text="안전모드 ON" paddingLeft="7" paddingRight="7" paddingTop="2" paddingBottom="2" gravity="center" singleLine="true" clickable="true" textColor="#86EFAC" textSize="10sp" textStyle="bold"/>' +
      "      </horizontal>" +
      '      <horizontal id="tabBar" w="*" h="34" marginLeft="12" marginRight="12" marginTop="6" padding="3" gravity="center_vertical">' +
      '        <text id="tabMacro" text="매크로 (0)" w="0" layout_weight="1" h="28" gravity="center" singleLine="true" ellipsize="end" clickable="true" textColor="#FFFFFF" textSize="11sp" textStyle="bold" marginRight="4"/>' +
      '        <text id="tabAnalysis" text="로그" w="0" layout_weight="1" h="28" gravity="center" singleLine="true" ellipsize="end" clickable="true" textColor="#CBD5E1" textSize="11sp"/>' +
      "      </horizontal>" +
      '      <vertical id="tabContentMacro" w="*" h="0" layout_weight="1" padding="12">' +
      '        <horizontal id="macroActionRow" w="*" h="36" marginBottom="8" gravity="center_vertical">' +
      '          <text id="btnRecordDemo" text="● 녹화" w="0" layout_weight="1" h="36" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="12sp" textStyle="bold" marginRight="6"/>' +
      '          <text id="btnExitApp" text="종료" w="58" h="36" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="12sp" textStyle="bold"/>' +
      "        </horizontal>" +
      '        <vertical id="macroEditHeader" visibility="gone" w="*" marginBottom="8">' +
      '          <horizontal w="*" h="34" gravity="center_vertical">' +
      '            <text id="tvEditMacroTitle" text="" w="0" layout_weight="1" textColor="#F9FAFB" textSize="13sp" textStyle="bold" singleLine="true" ellipsize="end" marginRight="6"/>' +
      '            <text id="btnEditMacroRename" text="✎" w="32" h="30" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="14sp" marginRight="4"/>' +
      '            <text id="btnEditMacroDuplicate" text="⧉" w="32" h="30" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="14sp" marginRight="6"/>' +
      '            <text id="btnEditMacroBack" text="뒤로" w="48" h="30" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="11sp" textStyle="bold"/>' +
      "          </horizontal>" +
      '          <horizontal w="*" h="30" marginTop="6" gravity="center_vertical">' +
      '            <text id="btnEditMacroPlay" text="▶ 재생" w="0" layout_weight="1" h="30" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="10sp" textStyle="bold" marginRight="4"/>' +
      '            <text id="btnEditMacroAppendRecord" text="● 이어서 녹화" w="0" layout_weight="1" h="30" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="10sp" textStyle="bold" marginRight="4"/>' +
      '            <text id="btnEditMacroDelete" text="삭제" w="52" h="30" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="10sp" textStyle="bold"/>' +
      "          </horizontal>" +
      "        </vertical>" +
      '        <scroll id="macroListScroll" w="*" h="0" layout_weight="1">' +
      '          <vertical id="macroListBox" w="*"/>' +
      "        </scroll>" +
      "      </vertical>" +
      '      <vertical id="tabContentAnalysis" visibility="gone" w="*" h="0" layout_weight="1" padding="12">' +
      '        <horizontal id="analysisSubBar" w="*" h="34" gravity="center_vertical">' +
      '          <text id="btnToggleLogs" text="실행 기록" w="0" layout_weight="4" h="34" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="11sp" textStyle="bold" marginRight="6"/>' +
      '          <text id="btnTestSubTab" text="화면 분석" w="0" layout_weight="4" h="34" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="11sp" marginRight="6"/>' +
      '          <text id="btnCopyOutput" text="복사" w="0" layout_weight="3" h="34" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="11sp"/>' +
      "        </horizontal>" +
      '        <text id="tvAnalysisMeta" text="최근 실행 기록 (0건)" w="*" marginTop="6" paddingLeft="8" paddingRight="8" paddingTop="4" paddingBottom="4" textColor="#D1D5DB" textSize="10sp" singleLine="true" ellipsize="end"/>' +
      '        <scroll id="analysisScroll" w="*" h="0" layout_weight="1" marginTop="6" padding="8">' +
      '          <text id="analysisOutput" w="*" text="아직 실행 기록이 없습니다. 매크로를 녹화하거나 실행하면 단계별 로그가 기록됩니다." textColor="#E5E7EB" textSize="10sp"/>' +
      "        </scroll>" +
      '        <horizontal id="analysisBottomBar" visibility="gone" w="*" h="36" marginTop="6" gravity="center_vertical">' +
      '          <text id="btnScanScreen" text="화면 분석" visibility="gone" w="0" layout_weight="3" h="36" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="11sp" textStyle="bold"/>' +
      '          <text id="btnToggleDumpDetail" text="자세히 보기" visibility="gone" w="0" layout_weight="2" h="36" marginLeft="6" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="11sp" textStyle="bold"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </vertical>" +
      '    <frame id="exitConfirmOverlay" visibility="gone" w="*" h="*" bg="#B3000000" clickable="true" gravity="center" padding="10">' +
      '      <vertical id="exitConfirmCard" w="260" h="auto" layout_gravity="center" padding="16" gravity="center_horizontal" clickable="true">' +
      '        <text id="tvExitConfirmTitle" text="종료하시겠습니까?" textColor="#F9FAFB" textSize="14sp" textStyle="bold" gravity="center"/>' +
      '        <text id="tvExitConfirmSub" text="실행 중인 작업이 있다면 안전하게 중단됩니다." textColor="#9CA3AF" textSize="11sp" gravity="center" marginTop="6"/>' +
      '        <horizontal w="*" h="36" marginTop="14" gravity="center_vertical">' +
      '          <text id="btnCancelExit" text="취소" w="0" layout_weight="1" h="36" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="12sp" marginRight="8"/>' +
      '          <text id="btnConfirmExit" text="종료" w="0" layout_weight="1" h="36" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="12sp" textStyle="bold"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </frame>" +
      "  </frame>" +
      `  <vertical id="viewRunning" visibility="gone" w="${hudWdp}">` +
      '    <horizontal id="runningHeaderRow" w="*" h="52" paddingLeft="10" paddingRight="10" gravity="center_vertical">' +
      '      <text id="runGrip" text="⋮⋮" textColor="#9CA3AF" textSize="12sp" marginRight="6"/>' +
      '      <text id="runDot" text="●" textColor="#3B82F6" textSize="10sp" marginRight="6"/>' +
      '      <vertical w="0" layout_weight="1" marginRight="6">' +
      '        <text id="runTitle" text="작업 실행 중" textColor="#F9FAFB" textSize="11sp" textStyle="bold" singleLine="true" ellipsize="end"/>' +
      '        <text id="runSubtitle" text="진행 중..." textColor="#CBD5E1" textSize="10sp" singleLine="true" ellipsize="end"/>' +
      "      </vertical>" +
      '      <text id="btnToggleRunLog" text="로그" w="48" h="32" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="10sp" textStyle="bold" marginRight="6"/>' +
      '      <text id="btnResumeRunning" text="▶ 재개" visibility="gone" w="62" h="32" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="11sp" textStyle="bold" marginRight="6"/>' +
      '      <text id="btnStopRunning" text="■ 중단" w="62" h="32" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#FFFFFF" textSize="11sp" textStyle="bold"/>' +
      "    </horizontal>" +
      '    <frame id="runProgressTrack" w="*" h="4" marginLeft="12" marginRight="12" marginBottom="7">' +
      '      <view id="runProgressFill" w="0" h="4"/>' +
      "    </frame>" +
      '    <vertical id="runningLogDrawer" visibility="gone" w="*" paddingLeft="10" paddingRight="10" paddingBottom="10">' +
      '      <view id="runningLogDivider" w="*" h="1" bg="#26FFFFFF" marginBottom="6"/>' +
      '      <horizontal id="runningLogHeader" w="*" h="26" gravity="center_vertical" marginBottom="6">' +
      '        <text id="tvRunLogMeta" text="실행 로그 (0건)" w="0" layout_weight="1" textColor="#CBD5E1" textSize="10sp" singleLine="true" ellipsize="end" marginRight="6"/>' +
      '        <text id="btnCopyRunLog" text="복사" w="44" h="24" padding="0" includeFontPadding="false" gravity="center" singleLine="true" clickable="true" textColor="#E5E7EB" textSize="10sp"/>' +
      "      </horizontal>" +
      `      <scroll id="runningLogScroll" w="*" h="${runningLogScrollHeightDp}" padding="8">` +
      '        <text id="runningLogOutput" w="*" text="실행 상태 로그가 여기에 실시간으로 표시됩니다." textColor="#E5E7EB" textSize="10sp"/>' +
      "      </scroll>" +
      "    </vertical>" +
      "  </vertical>" +
      `  <horizontal id="viewResult" visibility="gone" w="${hudWdp}" minHeight="46" paddingLeft="10" paddingRight="10" paddingTop="8" paddingBottom="8" gravity="center_vertical">` +
      '    <text id="resultIcon" text="✓" w="22" h="22" gravity="center" singleLine="true" textColor="#22C55E" textSize="12sp" textStyle="bold" marginRight="8"/>' +
      '    <vertical w="0" layout_weight="1" marginRight="6">' +
      '      <text id="resultTitle" text="작업 완료" textColor="#F9FAFB" textSize="11sp" textStyle="bold" singleLine="true" ellipsize="end"/>' +
      '      <text id="resultSub" text="" textColor="#CBD5E1" textSize="10sp" singleLine="true" ellipsize="end"/>' +
      "    </vertical>" +
      '    <text id="btnResultAction" text="기록" h="28" paddingLeft="10" paddingRight="10" gravity="center" singleLine="true" clickable="true" textColor="#F9FAFB" textSize="11sp" marginRight="6"/>' +
      '    <text id="btnResultDismiss" text="×" w="26" h="26" gravity="center" singleLine="true" clickable="true" textColor="#CBD5E1" textSize="13sp" textStyle="bold"/>' +
      "  </horizontal>" +
      "</frame>";

    const created = floaty.rawWindow(xml);
    floatWin = created;
    if (created.aiContentScroll && typeof created.aiContentScroll.setFillViewport === "function") {
      try {
        created.aiContentScroll.setFillViewport(true);
      } catch (err) {
        // Ignore setFillViewport error in mock environments
      }
    }
    applyStaticThemeDrawables(created);
    registerOrientationCallbacks();

    // Drag & tap controllers
    attachTouchController(created.viewDock, {
      isDock: true,
      measureView: created.viewDock,
      fallbackWdp: 62,
      fallbackHdp: 44,
      onTap: function () {
        setMode("panel");
        onPanelOpen();
      }
    });

    attachTouchController(created.panelHeader, {
      isDock: false,
      disableWhenFullscreen: true,
      measureView: created.panelContainer || created.viewPanel,
      fallbackWdp: panelBaseWidthDp,
      fallbackHdp: panelWindowHeightDp
    });

    attachTouchController(created.runningHeaderRow || created.viewRunning, {
      isDock: false,
      measureView: created.viewRunning,
      fallbackWdp: hudWdp,
      fallbackHdp: 52,
      onDragEnd: function () {
        runningHudDragged = true;
      }
    });

    // Header buttons: ⚙ Settings | ⛶ Fullscreen | ─ Minimize
    if (created.btnOpenSettings && typeof created.btnOpenSettings.on === "function") {
      created.btnOpenSettings.on("click", function () {
        onOpenSettings();
      });
    }
    if (created.btnToggleFullscreen && typeof created.btnToggleFullscreen.on === "function") {
      created.btnToggleFullscreen.on("click", function () {
        setFullscreen(!isFullscreen);
      });
    }
    if (created.btnCollapsePanel && typeof created.btnCollapsePanel.on === "function") {
      created.btnCollapsePanel.on("click", function () {
        setMode("dock");
      });
    }

    // Context badge warning shortcut
    if (created.tvReadinessBadge && typeof created.tvReadinessBadge.on === "function") {
      created.tvReadinessBadge.on("click", function () {
        if (!contextInfo.hasAccessibility || !contextInfo.hasApiKey) {
          onOpenSettings();
        }
      });
    }

    // Tab buttons
    if (created.tabMacro && typeof created.tabMacro.on === "function") {
      created.tabMacro.on("click", function () {
        setTab("macro");
        onMacroTabOpen();
      });
    }
    if (created.tabAnalysis && typeof created.tabAnalysis.on === "function") {
      created.tabAnalysis.on("click", function () {
        setTab("analysis");
      });
    }

    if (created.btnRecordDemo && typeof created.btnRecordDemo.on === "function") {
      created.btnRecordDemo.on("click", function () {
        hideSoftKeyboard();
        onToggleRecord();
      });
    }
    if (created.btnExitApp && typeof created.btnExitApp.on === "function") {
      created.btnExitApp.on("click", function () {
        hideSoftKeyboard();
        setExitConfirmVisible(true);
      });
    }

    // Exit confirmation modal buttons & backdrop dismiss
    if (created.exitConfirmOverlay && typeof created.exitConfirmOverlay.on === "function") {
      created.exitConfirmOverlay.on("click", function () {
        setExitConfirmVisible(false);
      });
    }
    if (created.btnCancelExit && typeof created.btnCancelExit.on === "function") {
      created.btnCancelExit.on("click", function () {
        setExitConfirmVisible(false);
      });
    }
    if (created.btnConfirmExit && typeof created.btnConfirmExit.on === "function") {
      created.btnConfirmExit.on("click", function () {
        if (pendingDeleteMacroId) {
          const targetId = pendingDeleteMacroId;
          setExitConfirmVisible(false);
          if (editingMacroId === targetId) {
            closeMacroEditor();
          }
          onDeleteMacro(targetId);
          return;
        }
        setExitConfirmVisible(false);
        preferredFullscreen = false;
        if (isFullscreen) {
          applyFullscreenLayout(false);
        }
        onCloseService();
      });
    }

    // Macro editor header buttons
    if (created.btnEditMacroPlay && typeof created.btnEditMacroPlay.on === "function") {
      created.btnEditMacroPlay.on("click", function () {
        if (editingMacroId) {
          onRunMacro(editingMacroId);
        }
      });
    }
    if (created.btnEditMacroRename && typeof created.btnEditMacroRename.on === "function") {
      created.btnEditMacroRename.on("click", function () {
        if (editingMacroId) {
          onRenameMacro(editingMacroId);
        }
      });
    }
    if (created.btnEditMacroDuplicate && typeof created.btnEditMacroDuplicate.on === "function") {
      created.btnEditMacroDuplicate.on("click", function () {
        if (editingMacroId) {
          onDuplicateMacro(editingMacroId);
        }
      });
    }
    if (created.btnEditMacroAppendRecord && typeof created.btnEditMacroAppendRecord.on === "function") {
      created.btnEditMacroAppendRecord.on("click", function () {
        if (editingMacroId) {
          hideSoftKeyboard();
          onAppendRecord(editingMacroId);
        }
      });
    }
    if (created.btnEditMacroDelete && typeof created.btnEditMacroDelete.on === "function") {
      created.btnEditMacroDelete.on("click", function () {
        if (editingMacroId) {
          showDeleteMacroConfirm(editingMacroId);
        }
      });
    }
    if (created.btnEditMacroBack && typeof created.btnEditMacroBack.on === "function") {
      created.btnEditMacroBack.on("click", function () {
        closeMacroEditor();
      });
    }

    // Log / Test Tab buttons
    if (created.btnToggleLogs && typeof created.btnToggleLogs.on === "function") {
      created.btnToggleLogs.on("click", function () {
        analysisSubView = "log";
        renderAnalysisView();
      });
    }
    if (created.btnTestSubTab && typeof created.btnTestSubTab.on === "function") {
      created.btnTestSubTab.on("click", function () {
        analysisSubView = "analysis";
        renderAnalysisView();
      });
    }
    if (created.btnScanScreen && typeof created.btnScanScreen.on === "function") {
      created.btnScanScreen.on("click", function () {
        analysisSubView = "analysis";
        onDump();
      });
    }
    if (created.btnToggleDumpDetail && typeof created.btnToggleDumpDetail.on === "function") {
      created.btnToggleDumpDetail.on("click", function () {
        if (!lastDumpResult) {
          return;
        }
        dumpDetailExpanded = !dumpDetailExpanded;
        renderAnalysisView();
      });
    }
    if (created.btnCopyOutput && typeof created.btnCopyOutput.on === "function") {
      created.btnCopyOutput.on("click", function () {
        const copyText =
          analysisSubView === "log" ? executionLogs.join("\n") : getCurrentDumpText();
        onCopyText(copyText || "");
      });
    }

    // Running HUD log toggle & copy buttons
    if (created.btnToggleRunLog && typeof created.btnToggleRunLog.on === "function") {
      created.btnToggleRunLog.on("click", function () {
        if (currentMode !== "running") {
          return;
        }
        setRunningLogExpanded(!runningLogExpanded);
      });
    }
    if (created.btnCopyRunLog && typeof created.btnCopyRunLog.on === "function") {
      created.btnCopyRunLog.on("click", function () {
        onCopyText(executionLogs.join("\n"));
      });
    }

    // Running HUD resume button (visible while paused)
    if (created.btnResumeRunning && typeof created.btnResumeRunning.on === "function") {
      created.btnResumeRunning.on("click", function () {
        if (currentMode !== "running" || !paused || stopPending) {
          return;
        }
        try {
          onResume();
        } catch (err) {
          // Ignore resume callback error
        }
      });
    }

    // Running HUD stop button (ONLY visible in running mode)
    if (created.btnStopRunning && typeof created.btnStopRunning.on === "function") {
      created.btnStopRunning.on("click", function () {
        if (currentMode !== "running" || stopPending) {
          return;
        }
        stopPending = true;
        renderRunningView();
        let stopResult;
        try {
          stopResult = onStop();
        } catch (err) {
          stopPending = false;
          showResult({
            type: "cancelled",
            title: "작업이 중단되었습니다",
            subtitle: "잠시 후 대기 탭으로 돌아갑니다",
            autoDismissMs: 2500
          });
          return;
        }
        if (stopResult === false && currentMode === "running") {
          stopPending = false;
          showResult({
            type: "cancelled",
            title: "작업이 중단되었습니다",
            subtitle: "잠시 후 대기 탭으로 돌아갑니다",
            autoDismissMs: 2500
          });
        }
      });
    }

    // Result pill actions
    if (created.btnResultAction && typeof created.btnResultAction.on === "function") {
      created.btnResultAction.on("click", function () {
        clearResultTimer();
        if (currentResult && currentResult.type === "stopped_before_pay") {
          setMode("dock");
          return;
        }
        if (currentResult && currentResult.actionTab === "macro") {
          setTab("macro");
          setMode("panel");
          onPanelOpen();
          onMacroTabOpen();
          return;
        }
        analysisSubView = "log";
        setTab("analysis");
        setMode("panel");
        onPanelOpen();
      });
    }
    if (created.btnResultDismiss && typeof created.btnResultDismiss.on === "function") {
      created.btnResultDismiss.on("click", function () {
        clearResultTimer();
        setMode("dock");
      });
    }

    return created;
  }

  function show() {
    if (!floatWin) {
      floatWin = buildNativeWindow();
    }
    setMode(currentMode);
    setVisible(true);
    renderContextAndReadiness();
    renderMacroList();
    renderTabs();
  }

  function hide() {
    setVisible(false);
  }

  function setVisible(visible) {
    isVisible = Boolean(visible);
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        if (typeof android !== "undefined" && android.view && android.view.View) {
          const vis = isVisible ? android.view.View.VISIBLE : android.view.View.INVISIBLE;
          floatWin.rootBox.setVisibility(vis);
        }
      } catch (err) {
        // Ignore view visibility error
      }
    });
  }

  function setMode(mode) {
    const nextMode = normalizeMode(mode);
    const prevMode = currentMode;
    const wasFullscreen = isFullscreen;
    const targetFullscreen = nextMode === "panel" && preferredFullscreen;
    currentMode = nextMode;
    isFullscreen = targetFullscreen;

    if (nextMode !== "dock") {
      clearIdleDimTimer();
      cancelSnapAnimation();
    }
    if (nextMode !== "result") {
      clearResultTimer();
    }
    if (nextMode !== "running") {
      stopPending = false;
      paused = false;
      pauseReason = "";
      runningLogExpanded = false;
      runningHudDragged = false;
      stopDecisionTracking();
    } else if (prevMode !== "running") {
      runningHudDragged = false;
    }
    if (nextMode !== "panel") {
      exitConfirmVisible = false;
    }

    if (prevMode !== nextMode) {
      try {
        onModeChange(nextMode, prevMode);
      } catch (modeCbErr) {
        // Ignore mode listener error
      }
    }

    if (!floatWin) {
      if (nextMode === "dock") {
        scheduleIdleDim();
      }
      return;
    }

    runUi(function () {
      try {
        if (prevMode === "panel" && nextMode !== "panel") {
          hideSoftKeyboard();
          setExitConfirmVisible(false);
        }
        if (typeof android !== "undefined" && android.view && android.view.View) {
          const VISIBLE = android.view.View.VISIBLE;
          const GONE = android.view.View.GONE;
          if (floatWin.viewDock) {
            floatWin.viewDock.setVisibility(nextMode === "dock" ? VISIBLE : GONE);
          }
          const panelRoot = floatWin.panelContainer || floatWin.viewPanel;
          if (panelRoot) {
            panelRoot.setVisibility(nextMode === "panel" ? VISIBLE : GONE);
          }
          if (floatWin.viewRunning) {
            floatWin.viewRunning.setVisibility(nextMode === "running" ? VISIBLE : GONE);
          }
          if (floatWin.viewResult) {
            floatWin.viewResult.setVisibility(nextMode === "result" ? VISIBLE : GONE);
          }
        }
        applyFullscreenLayout(targetFullscreen, { skipPlace: true });
        applyFocusFlag(nextMode === "panel");
        placeWindowForCurrentMode({
          useExpectedSize: wasFullscreen || prevMode !== nextMode
        });
        if (!targetFullscreen) {
          schedulePostLayoutPlacement(nextMode, false);
        }
        if (nextMode === "dock") {
          scheduleIdleDim();
        } else if (nextMode === "running") {
          renderRunningView();
        } else if (nextMode === "result") {
          renderResultView();
        } else if (nextMode === "panel") {
          renderTabs();
        }
      } catch (err) {
        // Ignore mode update error
      }
    });
  }

  function setTab(tab) {
    currentTab = normalizeTab(tab);
    renderTabs();
  }

  function setStatus(text, state) {
    lastStatus = String(text || "대기 중");
    lastStatusState = state || "idle";

    if (currentMode === "running") {
      runningTicker = {
        title: lastStatus,
        subtitle: runningTicker.subtitle || "진행 중...",
        dotState: state === "warning" || state === "error" ? "warning" : "running"
      };
      renderRunningView();
      return;
    }

    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        let colorHex = COLORS.success;
        if (state === "running") {
          colorHex = COLORS.blueDot;
        } else if (state === "error") {
          colorHex = COLORS.danger;
        } else if (state === "warning") {
          colorHex = COLORS.warning;
        }
        setTextColorSafe(floatWin.dockDot, colorHex);
        setTextColorSafe(floatWin.panelStatusDot, colorHex);
      } catch (err) {
        // Ignore status dot update error
      }
    });
  }

  function updateProgress(evtOrInfo) {
    if (evtOrInfo && typeof evtOrInfo === "object") {
      if (
        typeof evtOrInfo.step === "number" &&
        typeof evtOrInfo.totalSteps === "number" &&
        evtOrInfo.totalSteps > 0
      ) {
        const doneStep = evtOrInfo.phase === "step_done" ? evtOrInfo.step : Math.max(0.15, evtOrInfo.step - 0.5);
        runningProgressRatio = Math.max(0, Math.min(1, doneStep / evtOrInfo.totalSteps));
      } else if (currentMode !== "running") {
        runningProgressRatio = 0;
      }
    }
    const ticker = floatingDrag.formatProgressTicker(evtOrInfo);
    runningTicker = ticker;
    if (currentMode !== "running") {
      stopPending = false;
      setMode("running");
    } else {
      renderRunningView();
    }

    if (evtOrInfo && typeof evtOrInfo === "object") {
      if (
        evtOrInfo.source === "agent" &&
        (evtOrInfo.phase === "think" || evtOrInfo.phase === "think_status")
      ) {
        startDecisionTracking(`agent:${evtOrInfo.step || 0}`);
      } else if (
        evtOrInfo.source === "macro" &&
        (evtOrInfo.phase === "ai_heal" || evtOrInfo.phase === "ai_step")
      ) {
        startDecisionTracking(`macro:${evtOrInfo.phase}:${evtOrInfo.step || 0}`);
      } else if (evtOrInfo.phase) {
        stopDecisionTracking();
      }
    }
  }

  function setPausedState(isPaused, reason) {
    paused = Boolean(isPaused);
    pauseReason = paused ? String(reason || "user_input") : "";
    if (paused) {
      stopDecisionTracking();
    }
    if (currentMode === "running") {
      renderRunningView();
    }
  }

  function showResult(info) {
    const data = info && typeof info === "object" ? info : {};
    clearResultTimer();
    stopPending = false;
    paused = false;
    pauseReason = "";
    stopDecisionTracking();
    currentResult = {
      type: data.type || "success",
      title: String(data.title || "작업 완료"),
      subtitle: String(data.subtitle || ""),
      actionTab: data.actionTab ? String(data.actionTab) : "",
      actionLabel: data.actionLabel ? String(data.actionLabel) : "",
      autoDismissMs:
        typeof data.autoDismissMs === "number" && data.autoDismissMs >= 0
          ? data.autoDismissMs
          : 0
    };
    setMode("result");
    renderResultView();

    if (currentResult.autoDismissMs > 0 && typeof setTimeout === "function") {
      resultDismissTimer = setTimeout(function () {
        resultDismissTimer = null;
        if (currentMode === "result") {
          setMode("dock");
        }
      }, currentResult.autoDismissMs);
    }
  }

  function setContextInfo(ctx) {
    if (!ctx || typeof ctx !== "object") {
      return;
    }
    if (ctx.targetPackage !== undefined) {
      contextInfo.targetPackage = String(ctx.targetPackage || "");
    }
    if (ctx.hasAccessibility !== undefined) {
      contextInfo.hasAccessibility = Boolean(ctx.hasAccessibility);
    }
    if (ctx.hasApiKey !== undefined) {
      contextInfo.hasApiKey = Boolean(ctx.hasApiKey);
    }
    if (ctx.stopBeforePay !== undefined) {
      contextInfo.stopBeforePay = Boolean(ctx.stopBeforePay);
    }
    if (ctx.skipPermissions !== undefined) {
      contextInfo.skipPermissions = Boolean(ctx.skipPermissions);
    }
    if (ctx.decisionModel !== undefined) {
      contextInfo.decisionModel = String(ctx.decisionModel || "gemini-decision-1");
    }
    renderContextAndReadiness();
  }

  function setMacros(macros) {
    macrosList = Array.isArray(macros) ? macros.slice() : [];
    renderMacroList();
  }


  function appendLog(line) {
    const text = String(line || "").trim();
    if (!text) {
      return;
    }
    executionLogs.push(text);
    if (executionLogs.length > maxExecutionLogs) {
      executionLogs = executionLogs.slice(executionLogs.length - maxExecutionLogs);
    }
    if (currentMode === "panel" && currentTab === "analysis" && analysisSubView === "log") {
      renderAnalysisView();
    } else if (currentMode === "running") {
      renderRunningLogDrawer();
    }
  }

  function setDumpDetailExpanded(expanded) {
    if (!lastDumpResult) {
      dumpDetailExpanded = false;
      return;
    }
    dumpDetailExpanded = Boolean(expanded);
    renderAnalysisView();
  }

  function showDumpResult(dumpResult) {
    lastDumpResult = dumpResult && typeof dumpResult === "object" ? dumpResult : null;
    dumpDetailExpanded = false;
    lastDumpText = formatDumpSummary(dumpResult, { detailed: false });
    if (lastDumpResult) {
      const pkg = lastDumpResult.packageName || "(알 수 없음)";
      const count = (lastDumpResult.nodes && lastDumpResult.nodes.length) || 0;
      const stateLabel = lastDumpResult.hasLoadingIndicator ? "로딩 중" : "안정됨";
      lastDumpMeta = `${pkg} · ${count}개 요소 · ${stateLabel}`;
    } else {
      lastDumpMeta = "화면 분석 결과";
    }
    analysisSubView = "analysis";
    currentTab = "analysis";
    setMode("panel");
    renderAnalysisView();
    return lastDumpText;
  }

  function setDockPosition(edge, yRatio) {
    dockEdge = String(edge || "left").toLowerCase() === "right" ? "right" : "left";
    const num = Number(yRatio);
    if (!isNaN(num) && isFinite(num)) {
      dockYRatio = Math.max(0, Math.min(1, num));
    }
    if (floatWin && currentMode === "dock") {
      runUi(function () {
        placeWindowForCurrentMode();
      });
    }
  }

  function destroy() {
    hideBoundsHighlight({ restorePanel: false });
    clearIdleDimTimer();
    clearResultTimer();
    stopDecisionTracking();
    cancelSnapAnimation();
    unregisterOrientationCallbacks();
    preferredFullscreen = false;
    isFullscreen = false;
    exitConfirmVisible = false;
    runningLogExpanded = false;
    runningHudDragged = false;
    if (!floatWin) {
      return;
    }
    const target = floatWin;
    floatWin = null;
    isVisible = false;
    runUi(function () {
      try {
        if (typeof target.close === "function") {
          target.close();
        }
      } catch (err) {
        // Ignore close error
      }
    });
  }

  function setRecordingState(recording, stepCount) {
    isRecordingDemo = Boolean(recording);
    recordingStepCount =
      typeof stepCount === "number" && stepCount >= 0 ? Math.floor(stepCount) : 0;

    if (isRecordingDemo) {
      setStatus(`녹화 중 (${recordingStepCount})`, "error");
    } else {
      setStatus("대기 중", "idle");
    }

    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        if (floatWin && floatWin.dockLabel && typeof floatWin.dockLabel.setText === "function") {
          floatWin.dockLabel.setText(isRecordingDemo ? `녹화 ${recordingStepCount}` : "매크로");
        }
        if (floatWin && floatWin.dockDot) {
          setTextColorSafe(floatWin.dockDot, isRecordingDemo ? COLORS.danger : COLORS.success);
        }
        if (floatWin && floatWin.btnRecordDemo) {
          if (typeof floatWin.btnRecordDemo.setText === "function") {
            floatWin.btnRecordDemo.setText(
              isRecordingDemo
                ? `■ 녹화 종료 (${recordingStepCount}단계)`
                : "● 녹화"
            );
          }
          applyBackgroundDrawable(
            floatWin.btnRecordDemo,
            isRecordingDemo ? COLORS.danger : COLORS.primary,
            10
          );
        }
        if (floatWin && floatWin.btnEditMacroAppendRecord) {
          if (typeof floatWin.btnEditMacroAppendRecord.setText === "function") {
            floatWin.btnEditMacroAppendRecord.setText(
              isRecordingDemo
                ? `■ 녹화 종료 (${recordingStepCount})`
                : "● 이어서 녹화"
            );
          }
          applyBackgroundDrawable(
            floatWin.btnEditMacroAppendRecord,
            isRecordingDemo ? COLORS.danger : COLORS.elevatedStrong,
            8
          );
        }
      } catch (err) {
        // Ignore recording button UI update error
      }
    });
  }

  return {
    show: show,
    hide: hide,
    setVisible: setVisible,
    setMode: setMode,
    setTab: setTab,
    setFullscreen: setFullscreen,
    setExitConfirmVisible: setExitConfirmVisible,
    showDeleteMacroConfirm: showDeleteMacroConfirm,
    setRunningLogExpanded: setRunningLogExpanded,
    handleConfigurationChange: handleConfigurationChange,
    setStatus: setStatus,
    setPausedState: setPausedState,
    setRecordingState: setRecordingState,
    updateProgress: updateProgress,
    showResult: showResult,
    setContextInfo: setContextInfo,
    setMacros: setMacros,
    openMacroEditor: openMacroEditor,
    closeMacroEditor: closeMacroEditor,
    toggleEditStepExpanded: toggleEditStepExpanded,
    updateEditingStepInputMethod: updateEditingStepInputMethod,
    moveEditingStep: moveEditingStep,
    deleteEditingStep: deleteEditingStep,
    showBoundsHighlight: showBoundsHighlight,
    hideBoundsHighlight: hideBoundsHighlight,
    appendLog: appendLog,
    getLogs: function () {
      return executionLogs.slice();
    },
    showDumpResult: showDumpResult,
    setDumpDetailExpanded: setDumpDetailExpanded,
    setDockPosition: setDockPosition,
    getWindowBounds: function (boundsOpts) {
      if (!floatWin || !isVisible) {
        return null;
      }
      try {
        const metrics = getScreenMetrics();
        const bOpts = boundsOpts && typeof boundsOpts === "object" ? boundsOpts : {};
        let padPx = 0;
        if (typeof bOpts.padPx === "number" && isFinite(bOpts.padPx) && bOpts.padPx > 0) {
          padPx = Math.round(bOpts.padPx);
        } else if (typeof bOpts.padDp === "number" && isFinite(bOpts.padDp) && bOpts.padDp > 0) {
          padPx = dpToPx(bOpts.padDp);
        }

        if (currentMode === "panel" && isFullscreen) {
          return [0, 0, metrics.width, metrics.height];
        }

        let left = null;
        let top = null;
        let right = null;
        let bottom = null;

        const targetView =
          currentMode === "dock"
            ? floatWin.viewDock || floatWin.rootBox
            : floatWin.rootBox || floatWin.viewPanel;

        if (targetView && typeof targetView.getLocationOnScreen === "function") {
          let loc;
          if (
            typeof java !== "undefined" &&
            java &&
            java.lang &&
            java.lang.reflect &&
            java.lang.reflect.Array &&
            java.lang.Integer
          ) {
            loc = java.lang.reflect.Array.newInstance(java.lang.Integer.TYPE, 2);
          } else {
            loc = [0, 0];
          }
          targetView.getLocationOnScreen(loc);
          const w =
            typeof targetView.getWidth === "function" ? Number(targetView.getWidth()) : 0;
          const h =
            typeof targetView.getHeight === "function" ? Number(targetView.getHeight()) : 0;
          const sx = Number(loc[0]);
          const sy = Number(loc[1]);
          if (w > 0 && h > 0 && isFinite(sx) && isFinite(sy)) {
            left = Math.round(sx);
            top = Math.round(sy);
            right = Math.round(sx + w);
            bottom = Math.round(sy + h);
          }
        }

        if (left === null) {
          const rawX = typeof floatWin.getX === "function" ? Number(floatWin.getX()) || 0 : 0;
          const rawY = typeof floatWin.getY === "function" ? Number(floatWin.getY()) || 0 : 0;
          const origin = getWindowOriginOffset();
          const screenPos = floatingDrag.toScreenPosition(rawX, rawY, origin);
          const w2 = dpToPx(
            currentMode === "dock" ? 80 : currentMode === "running" ? hudBaseWidthDp : panelBaseWidthDp
          );
          const h2 = dpToPx(
            currentMode === "dock" ? 44 : currentMode === "running" ? 56 : panelWindowHeightDp
          );
          left = screenPos.x;
          top = screenPos.y;
          right = screenPos.x + w2;
          bottom = screenPos.y + h2;
        }

        const clampedL = Math.max(0, left - padPx);
        const clampedT = Math.max(0, top - padPx);
        const clampedR = Math.min(metrics.width, right + padPx);
        const clampedB = Math.min(metrics.height, bottom + padPx);
        return [clampedL, clampedT, clampedR, clampedB];
      } catch (err) {
        return null;
      }
    },
    destroy: destroy,
    getState: function () {
      return {
        mode: currentMode,
        tab: currentTab,
        analysisSubView: analysisSubView,
        visible: isVisible,
        preferredFullscreen: preferredFullscreen,
        fullscreen: isFullscreen,
        exitConfirmVisible: exitConfirmVisible,
        pendingDeleteMacroId: pendingDeleteMacroId,
        runningProgressRatio: runningProgressRatio,
        runningLogExpanded: runningLogExpanded,
        decisionTracking: decisionStartedAt !== null,
        hudWidthDp: hudBaseWidthDp,
        panelWidthDp: panelBaseWidthDp,
        panelWindowHeightDp: panelWindowHeightDp,
        compactPanelMode: compactPanelMode,
        runningLogScrollHeightDp: runningLogScrollHeightDp,
        status: lastStatus,
        statusState: lastStatusState,
        paused: paused,
        pauseReason: pauseReason,
        recording: isRecordingDemo,
        recordingStepCount: recordingStepCount,
        dockEdge: dockEdge,
        dockYRatio: dockYRatio,
        lastDumpText: lastDumpText,
        dumpDetailExpanded: dumpDetailExpanded,
        logCount: executionLogs.length,
        macroCount: macrosList.length,
        editingMacroId: editingMacroId,
        expandedStepIndices: Object.assign({}, expandedStepIndices),
        highlightingBounds: highlightingBounds ? highlightingBounds.slice() : null,
        highlightDisplayMode: highlightDisplayMode,
        stopPending: stopPending,
        result: currentResult
      };
    }
  };
}

module.exports = {
  createFloatingPanel: createFloatingPanel,
  formatDumpSummary: formatDumpSummary
};
