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
  const positions = [];
  const focusEvents = [];
  let closed = false;

  function makeView(name, defaultW, defaultH) {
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
      text: () => textMap[name] || "",
      setTextColor: () => {},
      setBackground: () => {},
      setAlpha: () => {},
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
      viewPanel: makeView("viewPanel", 960, 900),
      panelHeader: makeView("panelHeader", 960, 126),
      panelGrip: makeView("panelGrip", 30, 30),
      panelStatusDot: makeView("panelStatusDot", 20, 20),
      panelTitle: makeView("panelTitle", 400, 40),
      btnCollapsePanel: makeView("btnCollapsePanel", 90, 84),
      btnCloseService: makeView("btnCloseService", 90, 84),
      contextStrip: makeView("contextStrip", 960, 90),
      tvTargetApp: makeView("tvTargetApp", 500, 40),
      tvReadinessBadge: makeView("tvReadinessBadge", 180, 40),
      tabBar: makeView("tabBar", 900, 102),
      tabAi: makeView("tabAi", 280, 84),
      tabMacro: makeView("tabMacro", 280, 84),
      tabAnalysis: makeView("tabAnalysis", 280, 84),
      tabContentAi: makeView("tabContentAi", 900, 500),
      tvAiGuide: makeView("tvAiGuide", 800, 30),
      cmdInput: makeView("cmdInput", 800, 180),
      recentChipsRow: makeView("recentChipsRow", 800, 78),
      tvAiMeta: makeView("tvAiMeta", 600, 30),
      btnOpenSettings: makeView("btnOpenSettings", 80, 30),
      btnClearCmd: makeView("btnClearCmd", 204, 114),
      btnRunAi: makeView("btnRunAi", 600, 114),
      tabContentMacro: makeView("tabContentMacro", 900, 500),
      tvMacroGuide: makeView("tvMacroGuide", 800, 30),
      macroListScroll: makeView("macroListScroll", 800, 400),
      macroListBox: makeView("macroListBox", 800, 400),
      tabContentAnalysis: makeView("tabContentAnalysis", 900, 500),
      btnScanScreen: makeView("btnScanScreen", 320, 102),
      btnToggleLogs: makeView("btnToggleLogs", 260, 102),
      btnCopyOutput: makeView("btnCopyOutput", 180, 102),
      tvAnalysisMeta: makeView("tvAnalysisMeta", 800, 40),
      analysisScroll: makeView("analysisScroll", 800, 360),
      analysisOutput: makeView("analysisOutput", 800, 360),
      viewRunning: makeView("viewRunning", 912, 156),
      runGrip: makeView("runGrip", 30, 30),
      runDot: makeView("runDot", 20, 20),
      runTitle: makeView("runTitle", 500, 40),
      runSubtitle: makeView("runSubtitle", 500, 40),
      btnStopRunning: makeView("btnStopRunning", 198, 102),
      viewResult: makeView("viewResult", 912, 140),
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
    positions,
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

test("floating_panel.js satisfies v2 layout invariants and removes legacy placeholders/duplicates", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "ui", "floating_panel.js"), "utf8");

  // Required 4-state & 3-tab structure
  for (const id of [
    'id="viewDock"',
    'id="viewPanel"',
    'id="viewRunning"',
    'id="viewResult"',
    'id="tabAi"',
    'id="tabMacro"',
    'id="tabAnalysis"',
    'id="btnCollapsePanel"',
    'id="btnCloseService"',
    'id="btnStopRunning"',
    'id="btnScanScreen"',
    'id="btnToggleLogs"',
    'id="btnCopyOutput"'
  ]) {
    assert.equal(src.includes(id), true, `missing ${id}`);
  }

  // Removed legacy placeholders, duplicate controls, and "덤프" jargon
  for (const forbidden of [
    "Phase 3 연동",
    "btnMinimize",
    "btnQuickDump",
    "btnDumpDetail",
    "btnStopMini",
    "덤프"
  ]) {
    assert.equal(src.includes(forbidden), false, `unexpected legacy string: ${forbidden}`);
  }

  // Every weighted horizontal button/tab uses w="0" and singleLine="true"
  assert.equal(src.includes('id="tabAi" text="AI 명령" w="0" layout_weight="1"'), true);
  assert.equal(src.includes('id="btnScanScreen" text="화면 분석" w="0" layout_weight="5"'), true);
  assert.equal(src.includes('id="btnRunAi" text="▶ AI 자동 실행" w="0" layout_weight="1"'), true);

  assert.equal(formatDumpSummary(null), "화면 분석 결과가 없습니다.");
});

test("floating_panel v2 handles dock drag+snap, tap expand, single collapse/close, and running/result transitions", async () => {
  const mock = makeMockPanelRuntime();
  let nowMs = 1000;
  let stopCalls = 0;
  let closeCalls = 0;
  let openCalls = 0;
  let cmdReceived = "";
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
      onPanelOpen: () => {
        openCalls += 1;
      },
      onCommand: (cmd) => {
        cmdReceived = cmd;
      },
      onDockPositionChange: (pos) => {
        dockChanges.push(pos);
      }
    });

    panel.show();
    assert.equal(panel.getState().mode, "dock");
    assert.equal(mock.visibilityMap.viewDock, 0);
    assert.equal(mock.visibilityMap.viewPanel, 8);
    assert.equal(mock.visibilityMap.viewRunning, 8);
    assert.equal(mock.visibilityMap.viewResult, 8);
    assert.equal(mock.focusEvents[mock.focusEvents.length - 1], "win:nofocus");

    // Vision capture hide/show contract
    panel.setVisible(false);
    assert.equal(mock.visibilityMap.rootBox, 4);
    panel.setVisible(true);
    assert.equal(mock.visibilityMap.rootBox, 0);

    // Drag dock bubble across to the right side -> snaps right and persists position
    mock.touchHandlers.viewDock(null, touchEvt(0, 40, 500));
    nowMs += 120;
    mock.touchHandlers.viewDock(null, touchEvt(2, 820, 1200));
    nowMs += 40;
    mock.touchHandlers.viewDock(null, touchEvt(1, 820, 1200));

    assert.equal(dockChanges.length, 1);
    assert.equal(dockChanges[0].edge, "right");
    assert.equal(mock.positions[mock.positions.length - 1][0], 1080 - 186);

    // Short tap on dock bubble -> expands to panel (focusable) & calls onPanelOpen
    mock.touchHandlers.viewDock(null, touchEvt(0, 950, 1200));
    nowMs += 80;
    mock.touchHandlers.viewDock(null, touchEvt(1, 953, 1202));

    assert.equal(panel.getState().mode, "panel");
    assert.equal(openCalls, 1);
    assert.equal(mock.visibilityMap.viewPanel, 0);
    assert.equal(mock.visibilityMap.viewDock, 8);
    assert.equal(mock.focusEvents[mock.focusEvents.length - 1], "win:focus");

    // Tab switching & AI command submission
    panel.setTab("macro");
    assert.equal(mock.visibilityMap.tabContentMacro, 0);
    assert.equal(mock.visibilityMap.tabContentAi, 8);
    panel.setTab("ai");
    mock.textMap.cmdInput = "  정산 금액 입력해줘  ";
    mock.clickHandlers.btnRunAi();
    assert.equal(cmdReceived, "정산 금액 입력해줘");

    // Running HUD mode & single-click stop guard
    panel.updateProgress({
      source: "agent",
      phase: "act",
      step: 2,
      maxSteps: 20,
      thought: "버튼 클릭",
      action: { type: "tap", selector: { text: "확인" } }
    });
    assert.equal(panel.getState().mode, "running");
    assert.equal(mock.visibilityMap.viewRunning, 0);
    assert.equal(mock.focusEvents[mock.focusEvents.length - 1], "win:nofocus");
    assert.equal(mock.textMap.runTitle, 'AI 2/20 · "확인" 탭');

    mock.clickHandlers.btnStopRunning();
    mock.clickHandlers.btnStopRunning(); // duplicate click ignored while stopPending
    assert.equal(stopCalls, 1);
    assert.equal(mock.textMap.btnStopRunning, "중단 중");

    // Transient cancelled pill auto-returns to dock
    panel.showResult({
      type: "cancelled",
      title: "작업이 중단되었습니다",
      subtitle: "잠시 후 대기 탭으로 돌아갑니다",
      autoDismissMs: 25
    });
    assert.equal(panel.getState().mode, "result");
    assert.equal(mock.visibilityMap.viewResult, 0);

    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(panel.getState().mode, "dock");

    // Pinned stop_before_pay result stays until dismissed
    panel.showResult({
      type: "stopped_before_pay",
      title: "결제 직전 안전 정지",
      subtitle: "확인 필요",
      autoDismissMs: 0
    });
    assert.equal(panel.getState().mode, "result");
    mock.clickHandlers.btnResultDismiss();
    assert.equal(panel.getState().mode, "dock");

    // showDumpResult opens panel on analysis tab
    panel.showDumpResult({
      packageName: "com.example.meal",
      screenHash: "abcd1234",
      hasLoadingIndicator: false,
      nodes: [{ nodeIndex: 1, className: "TextView", text: "총액", bounds: [0, 0, 100, 50] }]
    });
    assert.equal(panel.getState().mode, "panel");
    assert.equal(panel.getState().tab, "analysis");
    assert.ok(mock.textMap.analysisOutput.includes("com.example.meal"));

    // Collapse button -> dock; Close button -> onCloseService
    mock.clickHandlers.btnCollapsePanel();
    assert.equal(panel.getState().mode, "dock");
    mock.clickHandlers.btnCloseService();
    assert.equal(closeCalls, 1);

    panel.destroy();
    assert.equal(mock.isClosed(), true);
  } finally {
    mock.restore();
  }
});
