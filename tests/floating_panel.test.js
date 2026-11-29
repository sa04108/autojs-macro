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
  const sizes = [];
  const focusEvents = [];
  let closed = false;

  function makeView(name, defaultW, defaultH) {
    const lp = { width: defaultW || 0, height: defaultH || 0, weight: 0 };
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
      setPadding: () => {},
      getLayoutParams: () => lp,
      setLayoutParams: () => {},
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
      tvAiGuide: makeView("tvAiGuide", 800, 30),
      cmdInput: makeView("cmdInput", 800, 180),
      recentChipsRow: makeView("recentChipsRow", 800, 78),
      tvAiMeta: makeView("tvAiMeta", 600, 30),
      btnClearCmd: makeView("btnClearCmd", 162, 114),
      btnRunAi: makeView("btnRunAi", 480, 114),
      btnExitApp: makeView("btnExitApp", 174, 114),
      tabContentMacro: makeView("tabContentMacro", 900, 500),
      tvMacroGuide: makeView("tvMacroGuide", 600, 30),
      btnRefreshMacros: makeView("btnRefreshMacros", 160, 78),
      macroListScroll: makeView("macroListScroll", 800, 400),
      macroListBox: makeView("macroListBox", 800, 400),
      tabContentAnalysis: makeView("tabContentAnalysis", 900, 500),
      btnScanScreen: makeView("btnScanScreen", 320, 102),
      btnToggleLogs: makeView("btnToggleLogs", 260, 102),
      btnCopyOutput: makeView("btnCopyOutput", 180, 102),
      tvAnalysisMeta: makeView("tvAnalysisMeta", 800, 40),
      analysisScroll: makeView("analysisScroll", 800, 360),
      analysisOutput: makeView("analysisOutput", 800, 360),
      exitConfirmOverlay: makeView("exitConfirmOverlay", 960, 900),
      exitConfirmCard: makeView("exitConfirmCard", 780, 400),
      tvExitConfirmTitle: makeView("tvExitConfirmTitle", 600, 60),
      tvExitConfirmSub: makeView("tvExitConfirmSub", 600, 60),
      btnCancelExit: makeView("btnCancelExit", 300, 108),
      btnConfirmExit: makeView("btnConfirmExit", 300, 108),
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
    'id="tabAi"',
    'id="tabMacro"',
    'id="tabAnalysis"',
    'id="btnOpenSettings"',
    'id="btnToggleFullscreen"',
    'id="btnCollapsePanel"',
    'id="btnRunAi"',
    'id="btnExitApp"',
    'id="exitConfirmOverlay"',
    'id="btnCancelExit"',
    'id="btnConfirmExit"',
    'id="btnRefreshMacros"',
    'id="btnStopRunning"',
    'id="btnScanScreen"',
    'id="btnToggleLogs"',
    'id="btnCopyOutput"'
  ]) {
    assert.equal(src.includes(id), true, `missing ${id}`);
  }

  assert.equal(src.includes("종료하시겠습니까?"), true);
  assert.equal(src.includes('text="⚙"'), true);
  assert.equal(src.includes('text="⛶"'), true);
  assert.equal(src.includes('text="─"'), true);

  // Header close button & legacy jargon must NOT exist
  for (const forbidden of [
    "btnCloseService",
    "Phase 3 연동",
    "btnMinimize",
    "btnQuickDump",
    "btnDumpDetail",
    "btnStopMini",
    "덤프"
  ]) {
    assert.equal(src.includes(forbidden), false, `unexpected legacy string: ${forbidden}`);
  }

  // Zero "플로팅" terminology across all user-facing runtime modules
  assert.equal(src.includes("플로팅"), false);
  assert.equal(svcSrc.includes("플로팅"), false);
  assert.equal(otaSrc.includes("플로팅"), false);
  assert.equal(mainSrc.includes("플로팅"), false);

  // Weighted horizontal buttons use w="0" and singleLine="true"
  assert.equal(src.includes('id="tabAi" text="AI 명령" w="0" layout_weight="1"'), true);
  assert.equal(src.includes('id="btnScanScreen" text="화면 분석" w="0" layout_weight="5"'), true);
  assert.equal(src.includes('id="btnRunAi" text="▶ AI 자동 실행" w="0" layout_weight="1"'), true);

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
      onOpenSettings: () => {
        settingsCalls += 1;
      },
      onRefreshMacros: () => {
        refreshMacroCalls += 1;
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
    assert.equal(mock.textMap.btnToggleFullscreen, "⤡");
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-1, -1]);
    assert.deepEqual(mock.positions[mock.positions.length - 1], [0, 0]);

    // Fullscreen toggle OFF -> setSize(-2, -2)
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, false);
    assert.equal(mock.textMap.btnToggleFullscreen, "⛶");
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);

    // Collapsing while fullscreen automatically restores non-fullscreen
    mock.clickHandlers.btnToggleFullscreen();
    assert.equal(panel.getState().fullscreen, true);
    mock.clickHandlers.btnCollapsePanel();
    assert.equal(panel.getState().mode, "dock");
    assert.equal(panel.getState().fullscreen, false);
    assert.deepEqual(mock.sizes[mock.sizes.length - 1], [-2, -2]);

    // Re-open panel and verify macro refresh + AI command
    panel.setMode("panel");
    panel.setTab("macro");
    mock.clickHandlers.btnRefreshMacros();
    assert.equal(refreshMacroCalls, 1);

    panel.setTab("ai");
    mock.textMap.cmdInput = "정산 금액 입력해줘";
    mock.clickHandlers.btnRunAi();
    assert.equal(cmdReceived, "정산 금액 입력해줘");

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
