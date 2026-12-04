"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createFloatingPanel, formatDumpSummary } = require("../src/ui/floating_panel");

function makeMockPanelRuntime() {
  const prevFloaty = Object.getOwnPropertyDescriptor(globalThis, "floaty");
  const prevAndroid = Object.getOwnPropertyDescriptor(globalThis, "android");

  const views = {};
  const clickHandlers = {};
  const touchHandlers = {};
  const visibilityMap = {};
  const textMap = {};
  const layoutParamsMap = {};
  const postQueue = [];
  const layoutRequests = [];
  const positions = [];
  const sizes = [];
  const focusEvents = [];
  let closed = false;

  function makeView(name, defaultW, defaultH) {
    const lp = { width: defaultW || 0, height: defaultH || 0, weight: 0 };
    layoutParamsMap[name] = lp;
    const v = {
      on: (evt, fn) => {
        if (evt === "click") {
          clickHandlers[name] = fn;
        }
      },
      setOnTouchListener: (fn) => {
        touchHandlers[name] = fn;
      },
      setText: (txt) => {
        textMap[name] = String(txt);
      },
      setContentDescription: () => {},
      text: () => textMap[name] || "",
      setTextColor: () => {},
      setBackground: () => {},
      setAlpha: () => {},
      setPadding: () => {},
      getLayoutParams: () => lp,
      setLayoutParams: () => {},
      requestLayout: () => {
        layoutRequests.push(name);
      },
      post: (fn) => {
        postQueue.push(fn);
      },
      setVisibility: (vis) => {
        visibilityMap[name] = vis;
      },
      requestFocus: () => {
        focusEvents.push("view:" + name);
      },
      getWidth: () => defaultW || 0,
      getHeight: () => defaultH || 0
    };
    views[name] = v;
    return v;
  }

  globalThis.android = {
    view: {
      View: {
        VISIBLE: 0,
        INVISIBLE: 4,
        GONE: 8
      },
      ViewGroup: {
        LayoutParams: {
          MATCH_PARENT: -1,
          WRAP_CONTENT: -2
        }
      }
    }
  };

  let curX = 0;
  let curY = 200;

  globalThis.floaty = {
    rawWindow: () => ({
      rootBox: makeView("rootBox", 300, 300),
      viewDock: makeView("viewDock", 186, 132),
      dockDot: makeView("dockDot", 20, 20),
      dockLabel: makeView("dockLabel", 60, 40),
      panelContainer: makeView("panelContainer", 960, 900),
      viewPanel: makeView("viewPanel", 960, 900),
      panelHeader: makeView("panelHeader", 960, 132),
      panelGrip: makeView("panelGrip", 30, 30),
      panelStatusDot: makeView("panelStatusDot", 20, 20),
      panelTitle: makeView("panelTitle", 400, 40),
      btnOpenSettings: makeView("btnOpenSettings", 108, 102),
      btnToggleFullscreen: makeView("btnToggleFullscreen", 108, 102),
      btnCollapsePanel: makeView("btnCollapsePanel", 108, 102),
      contextStrip: makeView("contextStrip", 960, 90),
      tvTargetApp: makeView("tvTargetApp", 500, 40),
      tvReadinessBadge: makeView("tvReadinessBadge", 180, 40),
      tabBar: makeView("tabBar", 900, 102),
      tabAi: makeView("tabAi", 280, 84),
      tabMacro: makeView("tabMacro", 280, 84),
      tabAnalysis: makeView("tabAnalysis", 280, 84),
      tabContentAi: makeView("tabContentAi", 900, 500),
      aiContentScroll: makeView("aiContentScroll", 900, 480),
      aiContentInner: makeView("aiContentInner", 900, 480),
      tvAiGuide: makeView("tvAiGuide", 800, 30),
      linkedDemoBar: makeView("linkedDemoBar", 800, 84),
      tvLinkedDemoLabel: makeView("tvLinkedDemoLabel", 700, 40),
      btnClearLinkedDemo: makeView("btnClearLinkedDemo", 66, 60),
      cmdInput: makeView("cmdInput", 800, 180),
      tvCmdFeedback: makeView("tvCmdFeedback", 800, 60),
      recentChipsRow: makeView("recentChipsRow", 800, 78),
      tvAiMeta: makeView("tvAiMeta", 600, 30),
      btnClearCmd: makeView("btnClearCmd", 162, 114),
      btnRunAi: makeView("btnRunAi", 480, 114),
      macroActionRow: makeView("macroActionRow", 800, 108),
      macroGuideRow: makeView("macroGuideRow", 800, 78),
      macroEditHeader: makeView("macroEditHeader", 800, 108),
      tvEditMacroTitle: makeView("tvEditMacroTitle", 600, 78),
      btnEditMacroRename: makeView("btnEditMacroRename", 96, 90),
      btnEditMacroDuplicate: makeView("btnEditMacroDuplicate", 96, 90),
      btnEditMacroPlay: makeView("btnEditMacroPlay", 280, 90),
      btnEditMacroAppendRecord: makeView("btnEditMacroAppendRecord", 280, 90),
      btnEditMacroDelete: makeView("btnEditMacroDelete", 156, 90),
      btnEditMacroBack: makeView("btnEditMacroBack", 168, 96),
      btnRecordDemo: makeView("btnRecordDemo", 480, 108),
      btnExitApp: makeView("btnExitApp", 174, 114),
      tabContentMacro: makeView("tabContentMacro", 900, 500),
      tvMacroGuide: makeView("tvMacroGuide", 600, 30),
      btnRefreshMacros: makeView("btnRefreshMacros", 160, 78),
      macroListScroll: makeView("macroListScroll", 800, 400),
      macroListBox: makeView("macroListBox", 800, 400),
      tabContentAnalysis: makeView("tabContentAnalysis", 900, 500),
      analysisSubBar: makeView("analysisSubBar", 800, 102),
      btnToggleLogs: makeView("btnToggleLogs", 260, 102),
      btnTestSubTab: makeView("btnTestSubTab", 260, 102),
      btnCopyOutput: makeView("btnCopyOutput", 180, 102),
      tvAnalysisMeta: makeView("tvAnalysisMeta", 800, 40),
      analysisScroll: makeView("analysisScroll", 800, 360),
      analysisOutput: makeView("analysisOutput", 800, 360),
      analysisBottomBar: makeView("analysisBottomBar", 800, 108),
      btnScanScreen: makeView("btnScanScreen", 480, 108),
      btnToggleDumpDetail: makeView("btnToggleDumpDetail", 320, 108),
      exitConfirmOverlay: makeView("exitConfirmOverlay", 960, 900),
      exitConfirmCard: makeView("exitConfirmCard", 780, 400),
      tvExitConfirmTitle: makeView("tvExitConfirmTitle", 600, 60),
      tvExitConfirmSub: makeView("tvExitConfirmSub", 600, 60),
      btnCancelExit: makeView("btnCancelExit", 300, 108),
      btnConfirmExit: makeView("btnConfirmExit", 300, 108),
      viewRunning: makeView("viewRunning", 984, 156),
      runningHeaderRow: makeView("runningHeaderRow", 984, 156),
      runGrip: makeView("runGrip", 30, 30),
      runDot: makeView("runDot", 20, 20),
      runTitle: makeView("runTitle", 500, 40),
      runSubtitle: makeView("runSubtitle", 500, 40),
      btnToggleRunLog: makeView("btnToggleRunLog", 144, 96),
      btnResumeRunning: makeView("btnResumeRunning", 186, 96),
      btnStopRunning: makeView("btnStopRunning", 186, 96),
      runningLogDrawer: makeView("runningLogDrawer", 984, 540),
      runningLogDivider: makeView("runningLogDivider", 984, 3),
      runningLogHeader: makeView("runningLogHeader", 924, 78),
      tvRunLogMeta: makeView("tvRunLogMeta", 600, 40),
      btnCopyRunLog: makeView("btnCopyRunLog", 132, 72),
      runningLogScroll: Object.assign(makeView("runningLogScroll", 924, 480), {
        fullScrollCalls: [],
        fullScroll(dir) {
          this.fullScrollCalls.push(dir);
        }
      }),
      runningLogOutput: makeView("runningLogOutput", 900, 460),
      viewResult: makeView("viewResult", 984, 140),
      resultIcon: makeView("resultIcon", 66, 66),
      resultTitle: makeView("resultTitle", 400, 40),
      resultSub: makeView("resultSub", 400, 40),
      btnResultAction: makeView("btnResultAction", 120, 84),
      btnResultDismiss: makeView("btnResultDismiss", 78, 78),
      getX: () => curX,
      getY: () => curY,
      setPosition: (nx, ny) => {
        curX = nx;
        curY = ny;
        positions.push([nx, ny]);
      },
      setSize: (w, h) => {
        sizes.push([w, h]);
      },
      requestFocus: () => {
        focusEvents.push("win:focus");
      },
      disableFocus: () => {
        focusEvents.push("win:nofocus");
      },
      close: () => {
        closed = true;
      }
    })
  };

  function restore() {
    if (prevFloaty) {
      Object.defineProperty(globalThis, "floaty", prevFloaty);
    } else {
      delete globalThis.floaty;
    }
    if (prevAndroid) {
      Object.defineProperty(globalThis, "android", prevAndroid);
    } else {
      delete globalThis.android;
    }
  }

  return {
    views,
    clickHandlers,
    touchHandlers,
    visibilityMap,
    textMap,
    layoutParamsMap,
    postQueue,
    flushPosts: () => {
      while (postQueue.length > 0) {
        const fn = postQueue.shift();
        if (typeof fn === "function") {
          fn();
        }
      }
    },
    layoutRequests,
    positions,
    sizes,
    focusEvents,
    isClosed: () => closed,
    restore
  };
}

function touchEvt(action, rawX, rawY) {
  return {
    ACTION_DOWN: 0,
    ACTION_UP: 1,
    ACTION_MOVE: 2,
    ACTION_CANCEL: 3,
    getAction: () => action,
    getRawX: () => rawX,
    getRawY: () => rawY
  };
}

test("floating_panel.js satisfies v2 layout invariants, header icons, exit modal, and zero 플로팅/덤프 strings", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "ui", "floating_panel.js"), "utf8");
  const svcSrc = fs.readFileSync(
    path.join(__dirname, "..", "src", "ui", "floating_service.js"),
    "utf8"
  );
  const otaSrc = fs.readFileSync(
    path.join(__dirname, "..", "src", "updater", "ota_updater.js"),
    "utf8"
  );
  const mainSrc = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

  // Required structure
  for (const id of [
    'id="viewDock"',
    'id="panelContainer"',
    'id="viewPanel"',
    'id="viewRunning"',
    'id="viewResult"',
    'id="tabMacro"',
    'id="tabAnalysis"',
    'id="btnOpenSettings"',
    'id="btnToggleFullscreen"',
    'id="btnCollapsePanel"',
    'id="btnRecordDemo"',
    'id="btnExitApp"',
    'id="exitConfirmOverlay"',
    'id="btnCancelExit"',
    'id="btnConfirmExit"',
    'id="btnEditMacroPlay"',
    'id="btnEditMacroRename"',
    'id="btnEditMacroDuplicate"',
    'id="btnEditMacroAppendRecord"',
    'id="btnEditMacroDelete"',
    'id="btnEditMacroBack"',
    'id="runProgressTrack"',
    'id="runProgressFill"',
    'id="btnStopRunning"',
    'id="btnToggleLogs"',
    'id="btnTestSubTab"',
    'id="btnCopyOutput"',
    'id="btnScanScreen"',
    'id="analysisSubBar"'
  ]) {
    assert.equal(src.includes(id), true, `missing ${id}`);
  }

  assert.equal(src.includes("종료하시겠습니까?"), true);
  assert.equal(src.includes('text="⚙"'), true);
  assert.equal(src.includes('text="⛶"'), true);
  assert.equal(src.includes('text="─"'), true);
  assert.equal(src.includes("⤡"), false, "tiny ⤡ glyph must not be used");
  assert.equal(src.includes('id="exitConfirmCard" w="260" h="auto" layout_gravity="center"'), true);
  assert.equal(
    src.includes('id="btnToggleFullscreen" text="⛶" w="36" h="34" padding="0" includeFontPadding="false"'),
    true
  );

  // Header close button, manual refresh, hybrid macro builder, & legacy jargon must NOT exist
  for (const forbidden of [
    "btnCloseService",
    "btnRefreshMacros",
    "Phase 3 연동",
    "btnMinimize",
    "btnQuickDump",
    "btnDumpDetail",
    "btnStopMini",
    "덤프",
    "AI 매크로 만들기",
    "btnBuildAiMacro",
    "tabAi",
    "btnRunAi",
    "직접 녹화",
    "AI 자동 실행",
    "linkedDemoBar"
  ]) {
    assert.equal(src.includes(forbidden), false, `unexpected legacy string: ${forbidden}`);
  }

  // Zero "플로팅" terminology across all user-facing runtime modules
  assert.equal(src.includes("플로팅"), false);
  assert.equal(svcSrc.includes("플로팅"), false);
  assert.equal(otaSrc.includes("플로팅"), false);
  assert.equal(mainSrc.includes("플로팅"), false);

  // 2-Tab (매크로 / 로그) layout invariants & ordering
  assert.equal(src.includes('id="tabMacro" text="매크로 (0)" w="0" layout_weight="1"'), true);
  assert.equal(src.includes('id="tabAnalysis" text="로그" w="0" layout_weight="1"'), true);
  assert.equal(src.includes('id="btnRecordDemo" text="● 녹화" w="0" layout_weight="1"'), true);
  assert.equal(src.includes('id="btnToggleLogs" text="실행 기록" w="0" layout_weight="4"'), true);
  assert.equal(src.includes('id="btnTestSubTab" text="화면 분석" w="0" layout_weight="4"'), true);
  assert.equal(src.includes('id="btnCopyOutput" text="복사" w="0" layout_weight="3"'), true);
  assert.equal(src.includes('id="btnScanScreen" text="화면 분석" visibility="gone"'), true);

  const logsBtnIdx = src.indexOf('id="btnToggleLogs"');
  const testBtnIdx = src.indexOf('id="btnTestSubTab"');
  const copyBtnIdx = src.indexOf('id="btnCopyOutput"');
  const analysisScrollIdx = src.indexOf('id="analysisScroll"');
  const scanBtnIdx = src.indexOf('id="btnScanScreen"');
  assert.ok(logsBtnIdx > 0 && testBtnIdx > logsBtnIdx && copyBtnIdx > testBtnIdx);
  assert.ok(analysisScrollIdx > 0 && scanBtnIdx > analysisScrollIdx);

  // Delete buttons must use opaque COLORS.danger instead of semi-transparent COLORS.dangerSoft
  assert.equal(src.includes("applyBackgroundDrawable(created.btnEditMacroDelete, COLORS.danger, 8)"), true);
  assert.equal(src.includes("applyBackgroundDrawable(btnDelete, COLORS.dangerSoft"), false);

  assert.equal(formatDumpSummary(null), "화면 분석 결과가 없습니다.");
});

test("floating_panel handles fullscreen toggle, settings gear, bottom exit confirm popup, and macro refresh", async () => {
  const mock = makeMockPanelRuntime();
  let nowMs = 1000;
  let stopCalls = 0;
  let closeCalls = 0;
  let settingsCalls = 0;
  let refreshMacroCalls = 0;
  let openCalls = 0;
  let recordToggleCalls = 0;
  const dockChanges = [];

  try {
    const adapter = createAutoJsAdapter({
      now: () => nowMs,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });

    const panel = createFloatingPanel({
      adapter,
      initialDockEdge: "left",
      initialDockYRatio: 0.25,
      onStop: () => {
        stopCalls += 1;
      },
      onCloseService: () => {
        closeCalls += 1;
      },
      onOpenSettings: () => {
        settingsCalls += 1;
      },
      onRefreshMacros: () => {
        refreshMacroCalls += 1;
      },
      onPanelOpen: () => {
        openCalls += 1;
      },
      onToggleRecord: () => {
        recordToggleCalls += 1;
      },
      onDockPositionChange: (pos) => {
        dockChanges.push(pos);
      }
    });

    panel.show();
    assert.equal(panel.getState().mode, "dock");
    assert.equal(mock.visibilityMap.viewDock, 0);
    assert.equal(mock.visibilityMap.panelContainer, 8);
    assert.equal(mock.focusEvents[mock.focusEvents.length - 1], "win:nofocus");

    // Vision capture hide/show contract
    panel.setVisible(false);
    assert.equal(mock.visibilityMap.rootBox, 4);
    panel.setVisible(true);
    assert.equal(mock.visibilityMap.rootBox, 0);

    // Drag dock bubble across to right edge
    mock.touchHandlers.viewDock(null, touchEvt(0, 40, 500));
    nowMs += 120;
    mock.touchHandlers.viewDock(null, touchEvt(2, 820, 1200));
    nowMs += 40;
    mock.touchHandlers.viewDock(null, touchEvt(1, 820, 1200));
    assert.equal(dockChanges[0].edge, "right");
    assert.equal(mock.positions[mock.positions.length - 1][0], 1080 - 186);

    // Short tap opens panel
    mock.touchHandlers.viewDock(null, touchEvt(0, 950, 1200));
    nowMs += 80;
    mock.touchHandlers.viewDock(null, touchEvt(1, 953, 1202));
    assert.equal(panel.getState().mode, "panel");
    assert.equal(openCalls, 1);

    // Header gear icon invokes onOpenSettings
    mock.clickHandlers.btnOpenSettings();
    assert.equal(settingsCalls, 1);

    // Fullscreen toggle ON -> setSize(-1, -1) and (0, 0)
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, true);
    assert.equal(panel.getState().preferredFullscreen, true);
    assert.equal(mock.textMap.btnToggleFullscreen, "❐");
    assert.equal(mock.layoutParamsMap.rootBox.width, -1);
    assert.equal(mock.layoutParamsMap.rootBox.height, -1);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-1, -1]);
    assert.deepEqual(mock.positions[mock.positions.length - 1], [0, 0]);

    // Fullscreen toggle OFF -> setSize(-2, -2) & rootBox WRAP_CONTENT & non-0 centered position
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, false);
    assert.equal(panel.getState().preferredFullscreen, false);
    assert.equal(mock.textMap.btnToggleFullscreen, "⛶");
    assert.equal(mock.layoutParamsMap.rootBox.width, -2);
    assert.equal(mock.layoutParamsMap.rootBox.height, -2);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);
    assert.notEqual(mock.positions[mock.positions.length - 1][1], 0);
    mock.flushPosts();

    // Collapsing while fullscreen suspends fullscreen in dock, and restoring panel brings fullscreen back
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, true);
    mock.clickHandlers.btnCollapsePanel();
    assert.equal(panel.getState().mode, "dock");
    assert.equal(panel.getState().fullscreen, false);
    assert.equal(panel.getState().preferredFullscreen, true);
    assert.equal(mock.layoutParamsMap.rootBox.width, -2);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);

    // Re-open panel -> restores fullscreen automatically; turn off for compact checks
    panel.setMode("panel");
    assert.equal(panel.getState().fullscreen, true);
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, false);
    panel.setTab("macro");

    assert.equal(panel.getState().tab, "macro");
    mock.clickHandlers.btnRecordDemo();
    assert.equal(recordToggleCalls, 1);

    // Exit button opens confirmation modal WITHOUT immediately closing service
    mock.clickHandlers.btnExitApp();
    assert.equal(panel.getState().exitConfirmVisible, true);
    assert.equal(mock.visibilityMap.exitConfirmOverlay, 0);
    assert.equal(closeCalls, 0);

    // Cancel closes modal only
    mock.clickHandlers.btnCancelExit();
    assert.equal(panel.getState().exitConfirmVisible, false);
    assert.equal(mock.visibilityMap.exitConfirmOverlay, 8);
    assert.equal(closeCalls, 0);

    // Confirm closes modal and calls onCloseService
    mock.clickHandlers.btnExitApp();
    mock.clickHandlers.btnConfirmExit();
    assert.equal(panel.getState().exitConfirmVisible, false);
    assert.equal(closeCalls, 1);

    // Running HUD & stop guard + transient result auto-dismiss
    panel.updateProgress({
      source: "agent",
      phase: "act",
      step: 2,
      maxSteps: 20,
      thought: "버튼 클릭",
      action: { type: "tap", selector: { text: "확인" } }
    });
    assert.equal(panel.getState().mode, "running");
    mock.clickHandlers.btnStopRunning();
    mock.clickHandlers.btnStopRunning();
    assert.equal(stopCalls, 1);
    assert.equal(mock.textMap.btnStopRunning, "중단 중");

    panel.showResult({
      type: "cancelled",
      title: "작업이 중단되었습니다",
      subtitle: "잠시 후 대기 탭으로 돌아갑니다",
      autoDismissMs: 25
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(panel.getState().mode, "dock");

    panel.destroy();
    assert.equal(mock.isClosed(), true);
  } finally {
    mock.restore();
  }
});

test("floating_panel preserves fullscreen across screen analysis and task runs without stale snapping", async () => {
  const mock = makeMockPanelRuntime();
  try {
    const adapter = createAutoJsAdapter({
      now: () => 2000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });

    const panel = createFloatingPanel({
      adapter,
      initialDockEdge: "left",
      initialDockYRatio: 0.3
    });

    panel.show();
    // Simulate stale fullscreen measurements returned synchronously before Android layout pass finishes
    mock.views.panelContainer.getWidth = () => 1080;
    mock.views.panelContainer.getHeight = () => 2400;
    panel.setMode("panel");
    panel.setFullscreen(true);
    assert.equal(panel.getState().fullscreen, true);
    assert.equal(panel.getState().preferredFullscreen, true);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-1, -1]);
    assert.deepEqual(mock.positions[mock.positions.length - 1], [0, 0]);

    // Explicit exit fullscreen: even with stale 1080x2400 panelContainer size, position must NOT snap to (0, 0)
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, false);
    assert.equal(panel.getState().preferredFullscreen, false);
    assert.equal(mock.layoutParamsMap.rootBox.width, -2);
    assert.equal(mock.layoutParamsMap.rootBox.height, -2);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);
    const exitedPos = mock.positions[mock.positions.length - 1];
    assert.equal(exitedPos[0] > 0, true);
    assert.equal(exitedPos[1] > 0, true);
    assert.equal(mock.postQueue.length > 0, true);
    mock.flushPosts();

    // Re-enter fullscreen, then trigger 화면 분석 (running -> showDumpResult)
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, true);

    panel.updateProgress({
      title: "화면 분석 중",
      subtitle: "UI 요소를 읽고 있습니다",
      dotState: "running"
    });
    assert.equal(panel.getState().mode, "running");
    assert.equal(panel.getState().fullscreen, false);
    assert.equal(panel.getState().preferredFullscreen, true);
    assert.equal(mock.visibilityMap.panelContainer, 8);
    assert.equal(mock.visibilityMap.viewRunning, 0);
    assert.equal(mock.layoutParamsMap.rootBox.width, -2);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);
    const hudPos = mock.positions[mock.positions.length - 1];
    assert.equal(hudPos[0] > 0, true);
    assert.equal(hudPos[1] > 0 && hudPos[1] < 400, true);

    panel.showDumpResult({
      packageName: "com.example.target",
      screenHash: "abc123",
      hasLoadingIndicator: false,
      nodes: [{ nodeIndex: 0, className: "Button", text: "확인", clickable: true, bounds: [10, 10, 100, 60] }]
    });
    assert.equal(panel.getState().mode, "panel");
    assert.equal(panel.getState().tab, "analysis");
    assert.equal(panel.getState().fullscreen, true);
    assert.equal(panel.getState().preferredFullscreen, true);
    assert.equal(mock.layoutParamsMap.rootBox.width, -1);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-1, -1]);
    assert.deepEqual(mock.positions[mock.positions.length - 1], [0, 0]);

    // Running a macro / AI task from fullscreen -> running -> result -> dock -> panel restores fullscreen
    panel.updateProgress({
      source: "macro",
      phase: "act",
      step: 1,
      maxSteps: 3,
      action: { type: "tap", selector: { text: "확인" } }
    });
    assert.equal(panel.getState().mode, "running");
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);
    assert.equal(mock.layoutParamsMap.rootBox.width, -2);

    panel.showResult({
      type: "success",
      title: "매크로 실행 완료",
      subtitle: "완료",
      autoDismissMs: 20
    });
    assert.equal(panel.getState().mode, "result");
    assert.equal(panel.getState().fullscreen, false);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);
    const resPos = mock.positions[mock.positions.length - 1];
    assert.equal(resPos[0] > 0, true);
    assert.equal(resPos[1] > 0 && resPos[1] < 400, true);

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(panel.getState().mode, "dock");
    assert.equal(panel.getState().fullscreen, false);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);
    const dockPos = mock.positions[mock.positions.length - 1];
    assert.equal(dockPos[0], 0);
    assert.equal(dockPos[1] > 0, true);

    panel.setMode("panel");
    assert.equal(panel.getState().fullscreen, true);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-1, -1]);
    assert.deepEqual(mock.positions[mock.positions.length - 1], [0, 0]);

    panel.destroy();
    assert.equal(panel.getState().preferredFullscreen, false);
    assert.equal(panel.getState().fullscreen, false);
  } finally {
    mock.restore();
  }
});

test("floating_panel running log drawer: button alignment left of Stop, toggle/scroll/copy, 30s auto-expand, and stop recovery", async () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "ui", "floating_panel.js"), "utf8");
  // Alignment & order invariants: btnToggleRunLog MUST be left of btnStopRunning with identical height & center alignment
  const toggleIdx = src.indexOf('id="btnToggleRunLog"');
  const stopIdx = src.indexOf('id="btnStopRunning"');
  assert.ok(toggleIdx > 0 && stopIdx > toggleIdx, "btnToggleRunLog must precede btnStopRunning");
  assert.equal(
    src.includes('id="btnToggleRunLog" text="로그" w="48" h="32" padding="0" includeFontPadding="false" gravity="center" singleLine="true"'),
    true
  );
  assert.equal(
    src.includes('id="btnStopRunning" text="■ 중단" w="62" h="32" padding="0" includeFontPadding="false" gravity="center" singleLine="true"'),
    true
  );
  assert.equal(src.includes('id="runningLogDrawer"'), true);
  assert.equal(src.includes('id="runningLogScroll"'), true);
  assert.equal(src.includes('id="btnCopyRunLog"'), true);

  const mock = makeMockPanelRuntime();
  let copiedText = "";
  let stopReturnVal = undefined;

  try {
    const adapter = createAutoJsAdapter({
      now: () => 5000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });

    const panel = createFloatingPanel({
      adapter,
      decisionAutoLogThresholdMs: 35,
      onCopyText: (txt) => {
        copiedText = txt;
      },
      onStop: () => stopReturnVal
    });

    panel.show();
    // Drag controller attached to runningHeaderRow, NOT viewRunning, so drawer scroll/copy won't conflict
    assert.equal(typeof mock.touchHandlers.runningHeaderRow, "function");
    assert.equal(mock.touchHandlers.viewRunning, undefined);

    // Enter running mode via think event -> starts auto-log timer
    panel.appendLog("[10:00:00] [AI 1/5] 화면 분석 완료");
    panel.updateProgress({
      source: "agent",
      phase: "think",
      step: 1,
      maxSteps: 5,
      decisionModel: "gemini-decision-1"
    });
    assert.equal(panel.getState().mode, "running");
    assert.equal(panel.getState().runningLogExpanded, false);
    assert.equal(panel.getState().decisionTracking, true);
    assert.equal(mock.visibilityMap.runningLogDrawer, 8);
    assert.equal(mock.textMap.btnToggleRunLog, "로그");

    // Wait past 35ms threshold -> auto-expands log drawer
    await new Promise((resolve) => setTimeout(resolve, 65));
    assert.equal(panel.getState().runningLogExpanded, true);
    assert.equal(mock.visibilityMap.runningLogDrawer, 0);
    assert.equal(mock.textMap.btnToggleRunLog, "로그 ▲");
    assert.ok(mock.textMap.runningLogOutput.includes("초과하여 로그 보기를 자동으로 열었습니다"));
    mock.flushPosts();
    assert.ok(mock.views.runningLogScroll.fullScrollCalls.length > 0);

    // Copy button copies live logs
    mock.clickHandlers.btnCopyRunLog();
    assert.ok(copiedText.includes("[10:00:00] [AI 1/5] 화면 분석 완료"));

    // Manual toggle closes and reopens drawer
    mock.clickHandlers.btnToggleRunLog();
    assert.equal(panel.getState().runningLogExpanded, false);
    assert.equal(mock.visibilityMap.runningLogDrawer, 8);
    assert.equal(mock.textMap.btnToggleRunLog, "로그");

    // Transition to act stops decision tracking; next fast think_done must NOT auto-open
    panel.updateProgress({
      source: "agent",
      phase: "act",
      step: 1,
      maxSteps: 5,
      action: { type: "tap", selector: { text: "확인" } }
    });
    assert.equal(panel.getState().decisionTracking, false);

    panel.updateProgress({ source: "agent", phase: "think", step: 2, maxSteps: 5 });
    panel.updateProgress({
      source: "agent",
      phase: "think_done",
      step: 2,
      maxSteps: 5,
      durationMs: 100,
      valid: true,
      action: { type: "finish" }
    });
    await new Promise((resolve) => setTimeout(resolve, 55));
    assert.equal(panel.getState().runningLogExpanded, false);

    // If onStop returns false while HUD is running, panel recovers cleanly instead of locking in "중단 중"
    stopReturnVal = false;
    mock.clickHandlers.btnStopRunning();
    assert.equal(panel.getState().mode, "result");
    assert.equal(panel.getState().stopPending, false);
    assert.equal(mock.textMap.resultTitle, "작업이 중단되었습니다");

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel adapts widths, scroll heights, and positions cleanly on landscape orientation change", () => {
  const mock = makeMockPanelRuntime();
  let screen = { width: 1080, height: 2400 };

  try {
    const adapter = createAutoJsAdapter({
      now: () => 6000,
      getScreenMetrics: () => screen
    });

    const panel = createFloatingPanel({
      adapter,
      initialDockEdge: "right",
      initialDockYRatio: 0.5
    });

    panel.show();
    assert.equal(panel.getState().hudWidthDp, 328);
    assert.equal(panel.getState().panelWidthDp, 320);

    // Rotate to Landscape 2400x1080 while in dock mode -> right edge snaps to 2400 - left/right inset - dockW
    screen = { width: 2400, height: 1080 };
    panel.handleConfigurationChange();
    const dockLandscapePos = mock.positions[mock.positions.length - 1];
    assert.ok(dockLandscapePos[0] > 2000, "dock should snap to right edge in landscape");
    assert.ok(dockLandscapePos[1] >= 80 && dockLandscapePos[1] <= 1080 - 132);
    assert.equal(panel.getState().hudWidthDp, 420);
    assert.equal(panel.getState().panelWidthDp, 360);

    // Running mode with expanded log drawer in short landscape 1600x720
    screen = { width: 1600, height: 720 };
    panel.updateProgress({ source: "agent", phase: "think", step: 1, maxSteps: 5 });
    panel.setRunningLogExpanded(true);
    panel.handleConfigurationChange();
    assert.ok(panel.getState().runningLogScrollHeightDp >= 72);
    assert.ok(panel.getState().runningLogScrollHeightDp < 160);
    const hudPos = mock.positions[mock.positions.length - 1];
    assert.ok(hudPos[0] >= 0 && hudPos[0] < 1600);
    assert.ok(hudPos[1] >= 0 && hudPos[1] < 720);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel triggers onMacroTabOpen on tab click and routes result pill actionTab=macro to macro tab", () => {
  const mock = makeMockPanelRuntime();
  let macroTabOpens = 0;
  let panelOpens = 0;

  try {
    const adapter = createAutoJsAdapter({
      now: () => 7000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });

    const panel = createFloatingPanel({
      adapter,
      onPanelOpen: () => {
        panelOpens += 1;
      },
      onMacroTabOpen: () => {
        macroTabOpens += 1;
      }
    });

    panel.show();
    mock.clickHandlers.tabMacro();
    assert.equal(panel.getState().tab, "macro");
    assert.equal(macroTabOpens, 1);

    panel.showResult({
      type: "success",
      title: "AI 작업 완료",
      subtitle: "매크로로 자동 저장되었습니다",
      actionTab: "macro",
      actionLabel: "매크로",
      autoDismissMs: 0
    });
    assert.equal(mock.textMap.btnResultAction, "매크로");

    mock.clickHandlers.btnResultAction();
    assert.equal(panel.getState().mode, "panel");
    assert.equal(panel.getState().tab, "macro");
    assert.equal(panelOpens, 1);
    assert.equal(macroTabOpens, 2);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel updates recording button and dock label cleanly without 직접 wording", () => {
  const mock = makeMockPanelRuntime();
  try {
    const adapter = createAutoJsAdapter({
      now: () => 8000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({ adapter });
    panel.show();

    panel.setRecordingState(true, 3);
    assert.equal(panel.getState().recording, true);
    assert.equal(panel.getState().recordingStepCount, 3);
    assert.equal(mock.textMap.dockLabel, "녹화 3");
    assert.equal(mock.textMap.btnRecordDemo, "■ 녹화 종료 (3단계)");

    panel.setRecordingState(false, 0);
    assert.equal(panel.getState().recording, false);
    assert.equal(mock.textMap.dockLabel, "매크로");
    assert.equal(mock.textMap.btnRecordDemo, "● 녹화");

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel log/test sub-tabs, half-screen panel height cap, and landscape compact chrome", () => {
  const mock = makeMockPanelRuntime();
  let screen = { width: 1080, height: 2400 };
  let dumpCalls = 0;

  try {
    const adapter = createAutoJsAdapter({
      now: () => 9000,
      getScreenMetrics: () => screen,
      getDensity: () => 3
    });

    const panel = createFloatingPanel({
      adapter,
      onDump: () => {
        dumpCalls += 1;
      }
    });

    panel.show();
    panel.setMode("panel");

    // Portrait 1080x2400 @ 3x: panel height capped at 400dp (1200px = screenH / 2), all tabs stretch
    assert.equal(panel.getState().panelWindowHeightDp, 400);
    assert.equal(panel.getState().compactPanelMode, false);
    assert.equal(mock.layoutParamsMap.panelContainer.height, 1200);
    assert.equal(mock.layoutParamsMap.tabContentMacro.weight, 1);
    assert.equal(mock.layoutParamsMap.tabContentAnalysis.weight, 1);
    assert.equal(mock.layoutParamsMap.macroListScroll.weight, 1);
    assert.equal(mock.layoutParamsMap.analysisScroll.weight, 1);

    // Log tab defaults to "log" sub-view -> btnScanScreen hidden
    panel.setTab("log");
    assert.equal(panel.getState().tab, "analysis");
    assert.equal(panel.getState().analysisSubView, "log");
    assert.equal(mock.visibilityMap.btnScanScreen, 8);

    // Clicking 테스트 button reveals btnScanScreen without triggering onDump immediately
    mock.clickHandlers.btnTestSubTab();
    assert.equal(panel.getState().analysisSubView, "analysis");
    assert.equal(mock.visibilityMap.btnScanScreen, 0);
    assert.equal(dumpCalls, 0);

    // Clicking bottom 화면 분석 button runs onDump
    mock.clickHandlers.btnScanScreen();
    assert.equal(dumpCalls, 1);

    // Switching back to 실행 기록 hides btnScanScreen again
    mock.clickHandlers.btnToggleLogs();
    assert.equal(panel.getState().analysisSubView, "log");
    assert.equal(mock.visibilityMap.btnScanScreen, 8);

    // Rotate to Landscape 2400x1080 @ 3x -> panel height capped at 180dp (540px = screenH / 2), compact chrome ON
    screen = { width: 2400, height: 1080 };
    panel.handleConfigurationChange();
    assert.equal(panel.getState().panelWindowHeightDp, 180);
    assert.equal(panel.getState().compactPanelMode, true);
    assert.equal(mock.layoutParamsMap.panelContainer.height, 540);
    assert.equal(mock.visibilityMap.contextStrip, 8);
    assert.equal(mock.visibilityMap.tvAnalysisMeta, 8);
    assert.equal(mock.layoutParamsMap.panelHeader.height, 96);
    assert.equal(mock.layoutParamsMap.tabBar.height, 78);

    // Fullscreen restores normal chrome visibility & MATCH_PARENT, exiting fullscreen restores compact height
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, true);
    assert.equal(mock.layoutParamsMap.panelContainer.height, -1);
    assert.equal(mock.visibilityMap.contextStrip, 0);
    assert.equal(mock.visibilityMap.tvAnalysisMeta, 0);

    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, false);
    assert.equal(mock.layoutParamsMap.panelContainer.height, 540);
    assert.equal(mock.visibilityMap.contextStrip, 8);
    assert.equal(mock.visibilityMap.tvAnalysisMeta, 8);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel renders Skip permissions badge when stopBeforePay is false and skipPermissions is true", () => {
  const mock = makeMockPanelRuntime();
  try {
    const adapter = createAutoJsAdapter({ now: () => 10000 });
    const panel = createFloatingPanel({ adapter });
    panel.show();
    panel.setMode("panel");

    panel.setContextInfo({
      hasAccessibility: true,
      hasApiKey: true,
      stopBeforePay: false,
      skipPermissions: true,
      model: "gemini-2.5-flash"
    });
    assert.equal(mock.textMap.tvReadinessBadge, "⚡ Skip permissions");

    // Safe mode ON takes precedence over skipPermissions
    panel.setContextInfo({
      stopBeforePay: true,
      skipPermissions: true
    });
    assert.equal(mock.textMap.tvReadinessBadge, "안전모드 ON");

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel shows paused HUD with [▶ 재개] button and triggers onResume callback", () => {
  const mock = makeMockPanelRuntime();
  let resumeClicks = 0;
  try {
    const adapter = createAutoJsAdapter({
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({
      adapter,
      onResume: () => {
        resumeClicks += 1;
      }
    });
    panel.show();
    panel.updateProgress({ title: "매크로 재생", subtitle: "1/3 단계", dotState: "running" });

    assert.equal(panel.getState().paused, false);
    assert.equal(mock.visibilityMap.btnResumeRunning, globalThis.android.view.View.GONE);

    panel.setPausedState(true, "user_input");
    assert.equal(panel.getState().paused, true);
    assert.equal(mock.textMap.runTitle, "일시중지됨");
    assert.equal(mock.textMap.runSubtitle.includes("사용자 입력"), true);
    assert.equal(mock.visibilityMap.btnResumeRunning, globalThis.android.view.View.VISIBLE);

    // Click [▶ 재개] button
    mock.clickHandlers.btnResumeRunning();
    assert.equal(resumeClicks, 1);

    // Clearing paused state hides [▶ 재개]
    panel.setPausedState(false);
    assert.equal(panel.getState().paused, false);
    assert.equal(mock.visibilityMap.btnResumeRunning, globalThis.android.view.View.GONE);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel macro editor hides record/exit bar, shows title + 뒤로, expands steps, and updates inputMethod", () => {
  const mock = makeMockPanelRuntime();
  const updatedMacros = [];

  try {
    const adapter = createAutoJsAdapter({
      now: () => 11000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });

    const panel = createFloatingPanel({
      adapter,
      onUpdateMacro: (m) => {
        updatedMacros.push(m);
      }
    });

    panel.show();
    panel.setMode("panel");
    panel.setMacros([
      {
        schemaVersion: 1,
        id: "macro_search_1",
        name: "검색 자동화",
        targetPackage: "com.example.shop",
        steps: [
          { type: "tap", selector: { id: "com.example.shop:id/schKeyword", bounds: [100, 120, 900, 220] } },
          {
            type: "input",
            selector: { id: "com.example.shop:id/schKeyword", bounds: [100, 120, 900, 220] },
            value: "아메리카노",
            inputMethod: "keyboard"
          }
        ]
      }
    ]);

    // Initially in macro list view
    assert.equal(panel.getState().editingMacroId, "");
    assert.equal(mock.visibilityMap.contextStrip, 0);
    assert.equal(mock.visibilityMap.tabBar, 0);
    assert.equal(mock.visibilityMap.macroActionRow, 0);
    assert.equal(mock.visibilityMap.macroEditHeader, 8);

    // Open editor -> hides contextStrip, tabBar, record/exit row; shows editor header
    assert.equal(panel.openMacroEditor("macro_search_1"), true);
    assert.equal(panel.getState().editingMacroId, "macro_search_1");
    assert.equal(mock.visibilityMap.contextStrip, 8);
    assert.equal(mock.visibilityMap.tabBar, 8);
    assert.equal(mock.visibilityMap.macroActionRow, 8);
    assert.equal(mock.visibilityMap.macroEditHeader, 0);
    assert.equal(mock.textMap.tvEditMacroTitle, "검색 자동화");

    // Expand step 1 (input step)
    panel.toggleEditStepExpanded(1);
    assert.equal(panel.getState().expandedStepIndices[1], true);

    // Toggle inputMethod from keyboard -> inject -> keyboard
    assert.equal(panel.updateEditingStepInputMethod(1, "inject"), true);
    assert.equal(updatedMacros.length, 1);
    assert.equal(updatedMacros[0].steps[1].inputMethod, "inject");

    assert.equal(panel.updateEditingStepInputMethod(1, "keyboard"), true);
    assert.equal(updatedMacros.length, 2);
    assert.equal(updatedMacros[1].steps[1].inputMethod, "keyboard");

    // Non-input step returns false
    assert.equal(panel.updateEditingStepInputMethod(0, "inject"), false);

    // Reorder steps: move step 1 up to index 0
    assert.equal(panel.moveEditingStep(1, -1), true);
    assert.equal(updatedMacros[2].steps[0].type, "input");
    assert.equal(updatedMacros[2].steps[1].type, "tap");

    // Delete step 1 -> leaves 1 step; cannot delete last remaining step
    assert.equal(panel.deleteEditingStep(1), true);
    assert.equal(updatedMacros[3].steps.length, 1);
    assert.equal(panel.deleteEditingStep(0), false);

    // Delete macro confirmation modal
    assert.equal(panel.showDeleteMacroConfirm("macro_search_1"), true);
    assert.equal(panel.getState().exitConfirmVisible, true);
    assert.equal(panel.getState().pendingDeleteMacroId, "macro_search_1");
    panel.setExitConfirmVisible(false);
    assert.equal(panel.getState().pendingDeleteMacroId, "");

    // Running HUD progress bar ratio
    panel.updateProgress({ source: "macro", phase: "step_done", step: 2, totalSteps: 4, ok: true });
    assert.equal(panel.getState().runningProgressRatio, 0.5);

    // Regression: after running from macro editor and tapping Result [기록], top tabs must be visible on log tab
    panel.showResult({ type: "success", title: "매크로 실행 완료", actionLabel: "기록" });
    mock.clickHandlers.btnResultAction();
    assert.equal(panel.getState().mode, "panel");
    assert.equal(panel.getState().tab, "analysis");
    assert.equal(mock.visibilityMap.tabBar, 0);
    assert.equal(mock.visibilityMap.contextStrip, 0);

    // Switching back to macro tab and clicking 뒤로 returns to macro list view
    panel.setTab("macro");
    mock.clickHandlers.btnEditMacroBack();
    assert.equal(panel.getState().editingMacroId, "");
    assert.equal(mock.visibilityMap.contextStrip, 0);
    assert.equal(mock.visibilityMap.tabBar, 0);
    assert.equal(mock.visibilityMap.macroActionRow, 0);
    assert.equal(mock.visibilityMap.macroEditHeader, 8);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel showBoundsHighlight hides panel temporarily, renders highlight overlay at bounds, and restores panel", async () => {
  const mock = makeMockPanelRuntime();
  const prevRawWindow = globalThis.floaty.rawWindow;
  const highlightCalls = { created: 0, touchable: null, size: null, pos: null, closed: false };

  globalThis.floaty.rawWindow = (xml) => {
    if (String(xml || "").includes('id="highlightBox"')) {
      highlightCalls.created += 1;
      return {
        highlightBox: { setBackground: () => {} },
        highlightMarker: { setBackground: () => {}, setText: () => {} },
        setTouchable: (v) => {
          highlightCalls.touchable = v;
        },
        disableFocus: () => {},
        setSize: (w, h) => {
          highlightCalls.size = [w, h];
        },
        setPosition: (x, y) => {
          highlightCalls.pos = [x, y];
        },
        close: () => {
          highlightCalls.closed = true;
        }
      };
    }
    return prevRawWindow(xml);
  };

  try {
    const adapter = createAutoJsAdapter({
      now: () => 12000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({ adapter });
    panel.show();
    panel.setMode("panel");

    // Invalid bounds rejected without hiding panel
    assert.equal(panel.showBoundsHighlight([200, 200, 100, 300], "1단계", 25), false);
    assert.equal(mock.visibilityMap.rootBox, 0);

    // Valid bounds hides panel temporarily and shows non-touchable highlight at exact rect
    assert.equal(panel.showBoundsHighlight([100, 120, 900, 220], "1단계", 25), true);
    assert.deepEqual(panel.getState().highlightingBounds, [100, 120, 900, 220]);
    assert.equal(mock.visibilityMap.rootBox, 4); // INVISIBLE during highlight
    assert.equal(highlightCalls.created, 1);
    assert.equal(highlightCalls.touchable, false);
    assert.deepEqual(highlightCalls.size, [800, 100]);
    assert.deepEqual(highlightCalls.pos, [100, 120]);

    // After duration elapses, highlight closes and panel becomes visible again
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(highlightCalls.closed, true);
    assert.equal(panel.getState().highlightingBounds, null);
    assert.equal(mock.visibilityMap.rootBox, 0); // VISIBLE restored

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel compensates for status-bar WindowManager origin offset in showBoundsHighlight and dock drag clamping", async () => {
  const mock = makeMockPanelRuntime();
  const prevRawWindow = globalThis.floaty.rawWindow;
  const STATUS_BAR_OFFSET_Y = 108;
  const highlightCalls = { pos: null, size: null };
  let mainWinRef = null;

  globalThis.floaty.rawWindow = (xml) => {
    if (String(xml || "").includes('id="highlightBox"')) {
      return {
        highlightBox: { setBackground: () => {} },
        highlightMarker: { setBackground: () => {}, setText: () => {} },
        setTouchable: () => {},
        disableFocus: () => {},
        setSize: (w, h) => {
          highlightCalls.size = [w, h];
        },
        setPosition: (x, y) => {
          highlightCalls.pos = [x, y];
        },
        close: () => {}
      };
    }
    const win = prevRawWindow(xml);
    mainWinRef = win;
    // Simulate Android floaty.rawWindow whose window y=0 starts at physical y=108 (below status bar)
    win.rootBox.getWidth = () => 186;
    win.rootBox.getHeight = () => 132;
    win.rootBox.getLocationOnScreen = (out) => {
      out[0] = win.getX();
      out[1] = win.getY() + STATUS_BAR_OFFSET_Y;
    };
    return win;
  };

  try {
    const adapter = createAutoJsAdapter({
      now: () => 20000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({ adapter });
    panel.show();
    panel.setMode("panel");

    // 1. Highlight box for physical bounds [100, 500, 900, 620] must be placed at window y = 500 - 108 = 392
    assert.equal(panel.showBoundsHighlight([100, 500, 900, 620], "2단계", 15), true);
    assert.deepEqual(highlightCalls.size, [800, 120]);
    assert.deepEqual(highlightCalls.pos, [100, 392]);
    await new Promise((r) => setTimeout(r, 30));

    // 2. Dock drag clamping must keep physical dock bottom within screen height (2400 - bottomInset)
    panel.setMode("dock");
    const dockTouch = mock.touchHandlers.viewDock;
    assert.equal(typeof dockTouch, "function");

    // Drag way past bottom of screen
    dockTouch(mainWinRef.viewDock, { getAction: () => 0, getRawX: () => 50, getRawY: () => 500 });
    dockTouch(mainWinRef.viewDock, { getAction: () => 2, getRawX: () => 50, getRawY: () => 4000 });
    const maxWinY = mainWinRef.getY();
    const dockH = 132; // dpToPx(44) at density=3
    const bottomInset = 96 + 18; // fallback navBarPx(32dp=96) + 6dp(18) = 114
    const physicalBottom = maxWinY + STATUS_BAR_OFFSET_Y + dockH;
    assert.equal(physicalBottom, 2400 - bottomInset);
    assert.equal(physicalBottom <= 2400, true);

    // Drag way past top of screen
    dockTouch(mainWinRef.viewDock, { getAction: () => 2, getRawX: () => 50, getRawY: () => -2000 });
    const minWinY = mainWinRef.getY();
    const topInset = 84 + 12; // fallback statusBarPx(28dp=84) + 4dp(12) = 96
    const physicalTop = minWinY + STATUS_BAR_OFFSET_Y;
    assert.equal(physicalTop, topInset);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel btnEditMacroDuplicate invokes onDuplicateMacro with editingMacroId and can switch editor to copy", () => {
  const mock = makeMockPanelRuntime();
  const duplicatedIds = [];
  const macros = [
    {
      schemaVersion: 1,
      id: "macro_orig",
      name: "원본 매크로",
      targetPackage: "com.example.app",
      createdAt: "2026-12-01T00:00:00.000Z",
      params: [],
      steps: [{ type: "tap", selector: { text: "확인" }, onFailure: "ai_heal" }]
    }
  ];

  try {
    const adapter = createAutoJsAdapter({
      now: () => 30000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({
      adapter,
      onDuplicateMacro: (macroId) => {
        duplicatedIds.push(macroId);
        const copy = {
          schemaVersion: 1,
          id: "macro_orig_copy_1",
          name: "원본 매크로 (복사본)",
          targetPackage: "com.example.app",
          createdAt: "2026-12-02T00:00:00.000Z",
          params: [],
          steps: [{ type: "tap", selector: { text: "확인" }, onFailure: "ai_heal" }]
        };
        macros.unshift(copy);
        panel.setMacros(macros);
        panel.openMacroEditor(copy.id);
      }
    });

    panel.show();
    panel.setMode("panel");
    panel.setMacros(macros);
    panel.openMacroEditor("macro_orig");
    assert.equal(panel.getState().editingMacroId, "macro_orig");

    assert.equal(typeof mock.clickHandlers.btnEditMacroDuplicate, "function");
    mock.clickHandlers.btnEditMacroDuplicate();

    assert.deepEqual(duplicatedIds, ["macro_orig"]);
    assert.equal(panel.getState().editingMacroId, "macro_orig_copy_1");
    assert.equal(mock.textMap.tvEditMacroTitle, "원본 매크로 (복사본)");

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("formatDumpSummary detailed mode renders all nodes with tree hierarchy, flags, and dimensions", () => {
  const nodes = [];
  for (let i = 1; i <= 35; i += 1) {
    nodes.push({
      nodeIndex: i,
      className: i % 2 === 0 ? "TextView" : "View",
      text: i === 2 ? "열차 조회" : i === 35 ? "하단 항목 35" : "",
      desc: i === 3 ? "출발역 서울 선택됨" : "",
      clickable: i % 2 === 1,
      checkable: i === 4,
      checked: i === 4,
      enabled: i !== 5,
      bounds: [10, i * 40, 210, i * 40 + 30]
    });
  }
  const dump = {
    packageName: "com.korail.talk",
    screenHash: "6a6a6c87",
    hasLoadingIndicator: false,
    stats: { totalRawNodes: 80, excludedWindows: 0, truncated: false },
    nodes: nodes,
    tree: [
      {
        group: true,
        className: "ScrollView",
        bounds: [0, 0, 1080, 2000],
        children: [
          {
            nodeIndex: 1,
            className: "View",
            clickable: true,
            bounds: [60, 1046, 1020, 1190],
            children: [
              {
                nodeIndex: 2,
                className: "TextView",
                text: "열차 조회",
                bounds: [452, 1089, 629, 1147]
              }
            ]
          },
          nodes[3],
          nodes[4],
          nodes[34]
        ]
      }
    ]
  };

  // Summary mode caps at 30 items and shows overflow notice
  const summary = formatDumpSummary(dump);
  assert.equal(summary.includes("--- 주요 화면 요소 (최대 30개) ---"), true);
  assert.equal(summary.includes("... 외 5개 요소"), true);
  assert.equal(summary.includes("하단 항목 35"), false);

  // Detailed mode renders tree hierarchy, all items beyond 30, extra flags, and WxH@(cx,cy)
  const detailed = formatDumpSummary(dump, { detailed: true });
  assert.equal(detailed.includes("--- 전체 화면 요소 상세 (35개) ---"), true);
  assert.equal(detailed.includes("... 외 5개 요소"), false);
  assert.equal(detailed.includes("▾ ScrollView [0,0,1080,2000]"), true);
  assert.equal(detailed.includes("  [1] View (click) [60,1046,1020,1190] 960x144@(540,1118)"), true);
  assert.equal(detailed.includes('    [2] TextView "열차 조회" [452,1089,629,1147] 177x58@(541,1118)'), true);
  assert.equal(detailed.includes("(check,checked)"), true);
  assert.equal(detailed.includes("(click,disabled)"), true);
  assert.equal(detailed.includes("하단 항목 35"), true);

  // Fallback when tree is absent: renders flat list of all nodes in detailed format
  const flatDetailed = formatDumpSummary(
    {
      packageName: "com.korail.talk",
      screenHash: "flat1234",
      hasLoadingIndicator: false,
      nodes: nodes
    },
    { detailed: true }
  );
  assert.equal(flatDetailed.includes("--- 전체 화면 요소 상세 (35개) ---"), true);
  assert.equal(flatDetailed.includes("하단 항목 35"), true);
  assert.equal(flatDetailed.includes("200x30@(110,"), true);
});

test("floating_panel 자세히 보기 button toggles between summary and detailed dump and copies active view", () => {
  const mock = makeMockPanelRuntime();
  const copiedTexts = [];

  try {
    const adapter = createAutoJsAdapter({
      now: () => 40000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({
      adapter,
      onCopyText: (txt) => {
        copiedTexts.push(txt);
      }
    });

    panel.show();
    panel.setMode("panel");
    panel.setTab("analysis");

    // In default log sub-view, bottom bar & detail toggle are hidden
    assert.equal(panel.getState().analysisSubView, "log");
    assert.equal(mock.visibilityMap.analysisBottomBar, 8);
    assert.equal(mock.visibilityMap.btnToggleDumpDetail, 8);

    // Switch to analysis sub-view before any dump -> scan visible, detail toggle still hidden
    mock.clickHandlers.btnTestSubTab();
    assert.equal(panel.getState().analysisSubView, "analysis");
    assert.equal(mock.visibilityMap.analysisBottomBar, 0);
    assert.equal(mock.visibilityMap.btnScanScreen, 0);
    assert.equal(mock.visibilityMap.btnToggleDumpDetail, 8);

    // Provide a 35-node dump result -> summary shown, detail button appears with "자세히 보기"
    const nodes = [];
    for (let i = 1; i <= 35; i += 1) {
      nodes.push({
        nodeIndex: i,
        className: "TextView",
        text: `항목 ${i}`,
        bounds: [20, i * 50, 300, i * 50 + 40]
      });
    }
    panel.showDumpResult({
      packageName: "com.korail.talk",
      screenHash: "abc12345",
      hasLoadingIndicator: false,
      stats: { totalRawNodes: 40, excludedWindows: 0 },
      nodes: nodes
    });

    assert.equal(panel.getState().dumpDetailExpanded, false);
    assert.equal(mock.visibilityMap.btnToggleDumpDetail, 0);
    assert.equal(mock.textMap.btnToggleDumpDetail, "자세히 보기");
    assert.equal(mock.textMap.analysisOutput.includes("... 외 5개 요소"), true);
    assert.equal(mock.textMap.analysisOutput.includes("항목 35"), false);

    // Click "자세히 보기" -> expands to full detailed view and changes label to "요약 보기"
    mock.clickHandlers.btnToggleDumpDetail();
    assert.equal(panel.getState().dumpDetailExpanded, true);
    assert.equal(mock.textMap.btnToggleDumpDetail, "요약 보기");
    assert.equal(mock.textMap.analysisOutput.includes("--- 전체 화면 요소 상세 (35개) ---"), true);
    assert.equal(mock.textMap.analysisOutput.includes("항목 35"), true);

    // Copy button copies the currently displayed detailed text
    mock.clickHandlers.btnCopyOutput();
    assert.equal(copiedTexts.length, 1);
    assert.equal(copiedTexts[0].includes("--- 전체 화면 요소 상세 (35개) ---"), true);
    assert.equal(copiedTexts[0].includes("항목 35"), true);

    // Click "요약 보기" -> collapses back to 30-item summary
    mock.clickHandlers.btnToggleDumpDetail();
    assert.equal(panel.getState().dumpDetailExpanded, false);
    assert.equal(mock.textMap.btnToggleDumpDetail, "자세히 보기");
    assert.equal(mock.textMap.analysisOutput.includes("... 외 5개 요소"), true);

    // Switching to log sub-view hides bottom bar & detail button; switching back restores them
    mock.clickHandlers.btnToggleLogs();
    assert.equal(mock.visibilityMap.analysisBottomBar, 8);
    assert.equal(mock.visibilityMap.btnToggleDumpDetail, 8);

    mock.clickHandlers.btnTestSubTab();
    assert.equal(mock.visibilityMap.analysisBottomBar, 0);
    assert.equal(mock.visibilityMap.btnToggleDumpDetail, 0);

    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel getWindowBounds accurately reports dock, windowed panel with padding, and fullscreen bounds", () => {
  const mock = makeMockPanelRuntime();
  const prevRawWindow = globalThis.floaty.rawWindow;
  let mainWinRef = null;

  globalThis.floaty.rawWindow = (xml) => {
    const win = prevRawWindow(xml);
    mainWinRef = win;
    win.viewDock.getWidth = () => 186;
    win.viewDock.getHeight = () => 132;
    win.viewDock.getLocationOnScreen = (out) => {
      out[0] = 0;
      out[1] = 560;
    };
    win.rootBox.getWidth = () => 960;
    win.rootBox.getHeight = () => 1020;
    win.rootBox.getLocationOnScreen = (out) => {
      out[0] = 60;
      out[1] = 220;
    };
    return win;
  };

  try {
    const adapter = createAutoJsAdapter({
      now: () => 40000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({ adapter });
    panel.show();
    panel.setMode("dock");

    // Dock mode exact bounds & padded bounds (padDp=8 -> 24px at density=3)
    assert.deepEqual(panel.getWindowBounds(), [0, 560, 186, 692]);
    assert.deepEqual(panel.getWindowBounds({ padDp: 8 }), [0, 536, 210, 716]);

    // Windowed panel mode bounds
    panel.setMode("panel");
    panel.setFullscreen(false);
    assert.deepEqual(panel.getWindowBounds(), [60, 220, 1020, 1240]);
    assert.deepEqual(panel.getWindowBounds({ padDp: 8 }), [36, 196, 1044, 1264]);

    // Fullscreen panel mode covers full screen
    panel.setFullscreen(true);
    assert.deepEqual(panel.getWindowBounds(), [0, 0, 1080, 2400]);

    assert.ok(mainWinRef);
    panel.destroy();
  } finally {
    mock.restore();
  }
});

test("floating_panel showBoundsHighlight enforces min size, drops text -> icon in order, and drives expand->shrink ValueAnimator", async () => {
  const mock = makeMockPanelRuntime();
  const prevRawWindow = globalThis.floaty.rawWindow;
  const prevAndroid = globalThis.android;

  const events = {
    xmls: [],
    sizes: [],
    markerVis: [],
    scales: [],
    animStarted: 0,
    animCancelled: 0,
    updateListener: null
  };

  globalThis.android = Object.assign({}, prevAndroid || {}, {
    animation: {
      ValueAnimator: {
        INFINITE: -1,
        RESTART: 1,
        ofFloat: () => ({
          setDuration: () => {},
          setRepeatCount: () => {},
          setRepeatMode: () => {},
          setInterpolator: () => {},
          addUpdateListener: (listener) => {
            events.updateListener = listener;
          },
          start: () => {
            events.animStarted += 1;
          },
          cancel: () => {
            events.animCancelled += 1;
          }
        })
      }
    }
  });

  globalThis.floaty.rawWindow = (xml) => {
    if (String(xml || "").includes('id="highlightBox"')) {
      events.xmls.push(String(xml));
      return {
        highlightBox: {
          setBackground: () => {},
          setPivotX: () => {},
          setPivotY: () => {},
          setScaleX: (v) => {
            events.scales.push(v);
          },
          setScaleY: () => {}
        },
        highlightMarker: {
          setBackground: () => {},
          setText: () => {},
          setVisibility: (v) => {
            events.markerVis.push(v);
          }
        },
        setTouchable: () => {},
        disableFocus: () => {},
        setSize: (w, h) => {
          events.sizes.push([w, h]);
        },
        setPosition: () => {},
        close: () => {}
      };
    }
    return prevRawWindow(xml);
  };

  try {
    const adapter = createAutoJsAdapter({
      now: () => 50000,
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({ adapter });
    panel.show();
    panel.setMode("panel");

    // 1. Medium 72x72 icon button -> drops text first, keeps "●" (icon_only)
    assert.equal(panel.showBoundsHighlight([504, 542, 576, 614], "1단계", 500), true);
    assert.equal(panel.getState().highlightDisplayMode, "icon_only");
    assert.equal(events.xmls[0].includes('text="●"'), true);
    assert.deepEqual(events.sizes[0], [72, 72]);
    assert.equal(events.animStarted, 1);

    // Simulate animator progress frames: 0.45 (expand peak = 1.0) -> 1.0 (shrink = 0.8)
    assert.equal(typeof events.updateListener.onAnimationUpdate, "function");
    events.updateListener.onAnimationUpdate({ getAnimatedValue: () => 0.45 });
    events.updateListener.onAnimationUpdate({ getAnimatedValue: () => 1.0 });
    assert.equal(events.scales[0], 0.78);
    assert.equal(events.scales[1], 1);
    assert.equal(events.scales[2], 0.8);

    // 2. Tiny 16x16 touch target -> expanded to min size 60x60 (20dp @ 3x) & drops icon too (none, GONE)
    assert.equal(panel.showBoundsHighlight([200, 300, 216, 316], "2단계", 500), true);
    assert.equal(events.animCancelled, 1); // previous animator cancelled cleanly
    assert.equal(panel.getState().highlightDisplayMode, "none");
    assert.deepEqual(events.sizes[1], [60, 60]);
    assert.equal(events.markerVis[events.markerVis.length - 1], 8); // View.GONE

    panel.hideBoundsHighlight({ restorePanel: true });
    assert.equal(events.animCancelled, 2);
    assert.equal(panel.getState().highlightDisplayMode, null);

    panel.destroy();
  } finally {
    globalThis.android = prevAndroid;
    mock.restore();
  }
});
