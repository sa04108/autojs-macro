"use strict";

/**
 * Floating Controller Panel (Mini-bar + Expanded Panel)
 * - Mini-bar mode uses FLAG_NOT_FOCUSABLE (disableFocus) so target app touches,
 *   IME input, and accessibility tree queries are never blocked.
 * - Always keeps a red [■ 정지] button visible for immediate safe cancellation.
 * - Supports setVisible(false/true) via View.INVISIBLE / View.VISIBLE for clean capture.
 */

function formatDumpSummary(dumpResult) {
  if (!dumpResult || typeof dumpResult !== "object") {
    return "덤프 결과가 없습니다.";
  }

  const lines = [];
  lines.push(`패키지: ${dumpResult.packageName || "(알 수 없음)"}`);
  lines.push(`해시: ${dumpResult.screenHash || "-"}`);
  lines.push(
    `노드: ${(dumpResult.nodes && dumpResult.nodes.length) || 0}개` +
      ` (로딩중: ${dumpResult.hasLoadingIndicator ? "예" : "아니오"})`
  );
  if (dumpResult.stats) {
    lines.push(
      `통계: 원본 ${dumpResult.stats.totalRawNodes || 0} / 제외창 ${dumpResult.stats.excludedWindows || 0}`
    );
  }
  lines.push("--- 주요 요소 (최대 30개) ---");

  const nodes = Array.isArray(dumpResult.nodes) ? dumpResult.nodes : [];
  const limit = nodes.length > 30 ? 30 : nodes.length;
  for (let i = 0; i < limit; i += 1) {
    const n = nodes[i];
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
    if (flags.length > 0) {
      parts.push(`(${flags.join(",")})`);
    }
    if (Array.isArray(n.bounds)) {
      parts.push(`[${n.bounds.join(",")}]`);
    }
    lines.push(parts.join(" "));
  }

  if (nodes.length > limit) {
    lines.push(`... 외 ${nodes.length - limit}개 요소`);
  }

  return lines.join("\n");
}

function createFloatingPanel(deps) {
  const options = deps || {};
  const adapter = options.adapter;
  const onStop = typeof options.onStop === "function" ? options.onStop : function () {};
  const onDump = typeof options.onDump === "function" ? options.onDump : function () {};
  const onCommand = typeof options.onCommand === "function" ? options.onCommand : function () {};

  let floatWin = null;
  let currentMode = "mini";
  let isVisible = false;
  let lastStatus = "대기 중";
  let lastDumpText = "";

  function runUi(fn) {
    if (adapter && typeof adapter.runOnUi === "function") {
      adapter.runOnUi(fn);
      return;
    }
    fn();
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
      // Fallback: manipulate WindowManager.LayoutParams FLAG_NOT_FOCUSABLE if available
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

  function attachDragListener(targetView, win) {
    if (!targetView || typeof targetView.setOnTouchListener !== "function" || !win) {
      return;
    }
    let startX = 0;
    let startY = 0;
    let winX = 0;
    let winY = 0;

    targetView.setOnTouchListener(function (view, event) {
      if (!event || typeof event.getAction !== "function") {
        return false;
      }
      const action = event.getAction();
      const ACTION_DOWN = typeof event.ACTION_DOWN === "number" ? event.ACTION_DOWN : 0;
      const ACTION_UP = typeof event.ACTION_UP === "number" ? event.ACTION_UP : 1;
      const ACTION_MOVE = typeof event.ACTION_MOVE === "number" ? event.ACTION_MOVE : 2;
      const ACTION_CANCEL = typeof event.ACTION_CANCEL === "number" ? event.ACTION_CANCEL : 3;

      if (action === ACTION_DOWN) {
        startX = Number(event.getRawX()) || 0;
        startY = Number(event.getRawY()) || 0;
        winX = typeof win.getX === "function" ? Number(win.getX()) || 0 : 0;
        winY = typeof win.getY === "function" ? Number(win.getY()) || 0 : 0;
        return true;
      }

      if (action === ACTION_MOVE) {
        const dx = (Number(event.getRawX()) || 0) - startX;
        const dy = (Number(event.getRawY()) || 0) - startY;
        const metrics =
          adapter && typeof adapter.getScreenMetrics === "function"
            ? adapter.getScreenMetrics()
            : { width: 1080, height: 2400 };
        const maxX = Math.max(0, (Number(metrics.width) || 1080) - 80);
        const maxY = Math.max(0, (Number(metrics.height) || 2400) - 80);
        const nextX = Math.max(0, Math.min(maxX, Math.round(winX + dx)));
        const nextY = Math.max(0, Math.min(maxY, Math.round(winY + dy)));
        if (typeof win.setPosition === "function") {
          win.setPosition(nextX, nextY);
        }
        return true;
      }

      if (action === ACTION_UP || action === ACTION_CANCEL) {
        return true;
      }

      return false;
    });
  }

  function buildNativeWindow() {
    if (typeof floaty === "undefined" || !floaty || typeof floaty.rawWindow !== "function") {
      return null;
    }

    const xml =
      '<frame id="rootBox" bg="#E61E242B" padding="6">' +
      '  <vertical w="auto" h="auto">' +
      '    <horizontal id="miniBar" gravity="center_vertical">' +
      '      <text id="dragHandle" text="⋮⋮" textColor="#9CA3AF" textSize="12sp" paddingLeft="2" paddingRight="4"/>' +
      '      <text id="statusDot" text="●" textColor="#4CAF50" textSize="12sp" marginRight="4"/>' +
      '      <text id="statusText" text="대기 중" textColor="#FFFFFF" textSize="12sp" maxWidth="110dp" singleLine="true" ellipsize="end" marginRight="6"/>' +
      '      <button id="btnExpand" text="열기" h="30" minWidth="0" minHeight="0" paddingLeft="8" paddingRight="8" paddingTop="0" paddingBottom="0" gravity="center" textSize="11sp" textColor="#FFFFFF" bg="#374151" marginRight="4"/>' +
      '      <button id="btnQuickDump" text="덤프" h="30" minWidth="0" minHeight="0" paddingLeft="8" paddingRight="8" paddingTop="0" paddingBottom="0" gravity="center" textSize="11sp" textColor="#FFFFFF" bg="#374151" marginRight="4"/>' +
      '      <button id="btnStopMini" text="■ 정지" h="30" minWidth="0" minHeight="0" paddingLeft="8" paddingRight="8" paddingTop="0" paddingBottom="0" gravity="center" textSize="11sp" textColor="#FFFFFF" bg="#DC2626"/>' +
      "    </horizontal>" +
      '    <vertical id="expandedBox" visibility="gone" w="280" marginTop="6">' +
      '      <input id="cmdInput" hint="자연어 명령을 입력하세요" textColor="#FFFFFF" textColorHint="#9CA3AF" bg="#111827" padding="8" textSize="12sp" singleLine="true"/>' +
      '      <horizontal marginTop="4">' +
      '        <button id="btnRunCmd" text="실행" w="0" layout_weight="1" h="34" minWidth="0" minHeight="0" gravity="center" textSize="11sp" textColor="#FFFFFF" bg="#2563EB" marginRight="4"/>' +
      '        <button id="btnDumpDetail" text="화면 덤프" w="0" layout_weight="1" h="34" minWidth="0" minHeight="0" gravity="center" textSize="11sp" textColor="#FFFFFF" bg="#374151" marginRight="4"/>' +
      '        <button id="btnMinimize" text="축소" w="0" layout_weight="1" h="34" minWidth="0" minHeight="0" gravity="center" textSize="11sp" textColor="#FFFFFF" bg="#4B5563"/>' +
      "      </horizontal>" +
      '      <scroll h="180" marginTop="4" bg="#CC11161C" padding="6">' +
      '        <text id="dumpOutput" text="덤프 버튼을 눌러 현재 화면 UI 트리를 분석하세요." textColor="#E0E0E0" textSize="10sp"/>' +
      "      </scroll>" +
      "    </vertical>" +
      "  </vertical>" +
      "</frame>";

    const created = floaty.rawWindow(xml);
    created.setPosition(24, 180);

    attachDragListener(created.dragHandle, created);
    attachDragListener(created.statusText, created);

    created.btnStopMini.on("click", function () {
      onStop();
    });

    created.btnQuickDump.on("click", function () {
      onDump();
    });

    created.btnDumpDetail.on("click", function () {
      onDump();
    });

    created.btnExpand.on("click", function () {
      setMode(currentMode === "mini" ? "expanded" : "mini");
    });

    created.btnMinimize.on("click", function () {
      setMode("mini");
    });

    created.btnRunCmd.on("click", function () {
      const cmdText = String(created.cmdInput.text() || "").trim();
      setMode("mini");
      onCommand(cmdText);
    });

    return created;
  }

  function show() {
    if (!floatWin) {
      floatWin = buildNativeWindow();
    }
    setMode(currentMode);
    setVisible(true);
    setStatus(lastStatus);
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
    const nextMode = mode === "expanded" ? "expanded" : "mini";
    currentMode = nextMode;

    if (!floatWin) {
      return;
    }

    runUi(function () {
      try {
        if (typeof android !== "undefined" && android.view && android.view.View) {
          const showExpanded = nextMode === "expanded";
          floatWin.expandedBox.setVisibility(
            showExpanded ? android.view.View.VISIBLE : android.view.View.GONE
          );
          floatWin.btnExpand.setText(showExpanded ? "접기" : "열기");
          applyFocusFlag(showExpanded);
        }
      } catch (err) {
        // Ignore mode update error
      }
    });
  }

  function setStatus(text, state) {
    lastStatus = String(text || "대기 중");
    if (!floatWin) {
      return;
    }
    runUi(function () {
      try {
        floatWin.statusText.setText(lastStatus);
        let colorHex = "#4CAF50";
        if (state === "running") {
          colorHex = "#2196F3";
        } else if (state === "stopped" || state === "error") {
          colorHex = "#F44336";
        } else if (state === "warning") {
          colorHex = "#FFC107";
        }
        if (typeof colors !== "undefined" && colors && typeof colors.parseColor === "function") {
          floatWin.statusDot.setTextColor(colors.parseColor(colorHex));
        } else if (typeof android !== "undefined" && android.graphics && android.graphics.Color) {
          floatWin.statusDot.setTextColor(android.graphics.Color.parseColor(colorHex));
        }
      } catch (err) {
        // Ignore status UI update error
      }
    });
  }

  function showDumpResult(dumpResult) {
    lastDumpText = formatDumpSummary(dumpResult);
    setMode("expanded");
    if (!floatWin) {
      return lastDumpText;
    }
    runUi(function () {
      try {
        floatWin.dumpOutput.setText(lastDumpText);
      } catch (err) {
        // Ignore dump text update error
      }
    });
    return lastDumpText;
  }

  function destroy() {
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

  return {
    show: show,
    hide: hide,
    setVisible: setVisible,
    setMode: setMode,
    setStatus: setStatus,
    showDumpResult: showDumpResult,
    destroy: destroy,
    getState: function () {
      return {
        mode: currentMode,
        visible: isVisible,
        status: lastStatus,
        lastDumpText: lastDumpText
      };
    }
  };
}

module.exports = {
  createFloatingPanel: createFloatingPanel,
  formatDumpSummary: formatDumpSummary
};
