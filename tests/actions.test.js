"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const {
  ACCESSIBILITY_ACTIONS,
  getBoundsCenter,
  resolveNode,
  tap,
  inputText,
  pressBack,
  swipeScreen,
  launchApp
} = require("../src/primitives/actions");

test("getBoundsCenter computes center for array and Rect bounds and rejects invalid bounds", () => {
  assert.deepEqual(getBoundsCenter([100, 200, 300, 400]), { x: 200, y: 300 });
  assert.deepEqual(getBoundsCenter({ left: 0, top: 0, right: 100, bottom: 50 }), { x: 50, y: 25 });
  assert.equal(getBoundsCenter([100, 200, 100, 400]), null);
  assert.equal(getBoundsCenter(null), null);
});

test("tap executes direct node_click when target node is clickable", () => {
  let clicked = false;
  const target = {
    packageName: "com.example.meal",
    id: "com.example.meal:id/btn_next",
    text: "다음",
    clickable: true,
    bounds: [100, 100, 300, 200],
    click: () => {
      clicked = true;
      return true;
    }
  };
  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [target] }]
  });

  const res = tap(adapter, { id: "btn_next" });
  assert.equal(res.ok, true);
  assert.equal(res.method, "node_click");
  assert.equal(clicked, true);
});

test("tap falls back to clickable parent_click when target node is not clickable", () => {
  let parentClicked = false;
  const parentContainer = {
    packageName: "com.example.meal",
    clickable: true,
    bounds: [0, 100, 1080, 220],
    click: () => {
      parentClicked = true;
      return true;
    },
    children: []
  };
  const labelChild = {
    packageName: "com.example.meal",
    text: "홍길동",
    clickable: false,
    bounds: [20, 120, 200, 180],
    parent: () => parentContainer
  };
  parentContainer.children.push(labelChild);

  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [parentContainer] }]
  });

  const res = tap(adapter, { text: "홍길동" });
  assert.equal(res.ok, true);
  assert.equal(res.method, "parent_click");
  assert.equal(res.parentDepth, 1);
  assert.equal(parentClicked, true);
});

test("tap falls back to coord_fallback when neither node nor parents are clickable", () => {
  let clickedCoords = null;
  const nonClickable = {
    packageName: "com.example.meal",
    text: "커스텀 버튼",
    clickable: false,
    bounds: [200, 400, 400, 500]
  };
  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [nonClickable] }],
    clickCoord: (x, y) => {
      clickedCoords = { x, y };
      return true;
    }
  });

  const res = tap(adapter, { text: "커스텀 버튼" });
  assert.equal(res.ok, true);
  assert.equal(res.method, "coord_fallback");
  assert.deepEqual(clickedCoords, { x: 300, y: 450 });
});

test("tap blocks sensitive target when guardContext triggers stop_before_pay", () => {
  let clicked = false;
  const payBtn = {
    packageName: "com.example.meal",
    text: "최종 결제하기",
    clickable: true,
    bounds: [100, 1800, 980, 1950],
    click: () => {
      clicked = true;
      return true;
    }
  };
  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [payBtn] }]
  });

  const res = tap(adapter, { text: "최종 결제하기" }, {
    guardContext: {
      currentPackage: "com.example.meal",
      stopBeforePay: true
    }
  });

  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.equal(res.method, "guard_blocked");
  assert.equal(res.guard.decision, "stop_before_pay");
  assert.equal(clicked, false);
});

test("inputText succeeds via set_text with numericCompare verification and dismissKeyboard", () => {
  let currentVal = "1,000";
  let backPressed = 0;

  const makeInputNode = () => ({
    packageName: "com.example.meal",
    id: "com.example.meal:id/et_amount",
    text: currentVal,
    editable: true,
    bounds: [500, 200, 900, 280],
    performAction: () => true,
    setText: (val) => {
      currentVal = val === "" ? "" : "15,000원";
      return true;
    }
  });

  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [makeInputNode()] }],
    back: () => {
      backPressed += 1;
      return true;
    }
  });

  const res = inputText(adapter, { id: "et_amount" }, "15000", {
    numericCompare: true,
    dismissKeyboard: "back"
  });

  assert.equal(res.ok, true);
  assert.equal(res.method, "set_text");
  assert.equal(res.verified, true);
  assert.equal(backPressed, 1);
});

test("inputText falls back to ACTION_PASTE when setText does not reflect and restores clipboard in finally", () => {
  let currentVal = "";
  let clipboard = "ORIGINAL_CLIPBOARD_DATA";

  const makeReactInput = () => ({
    packageName: "com.example.meal",
    id: "com.example.meal:id/et_react",
    text: currentVal,
    editable: true,
    bounds: [500, 200, 900, 280],
    setText: () => {
      // Simulates React Native EditText ignoring setText
      return true;
    },
    performAction: (actionId) => {
      if (actionId === ACCESSIBILITY_ACTIONS.ACTION_FOCUS) {
        return true;
      }
      if (actionId === ACCESSIBILITY_ACTIONS.ACTION_PASTE) {
        currentVal = clipboard;
        return true;
      }
      return false;
    }
  });

  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [makeReactInput()] }],
    getClip: () => clipboard,
    setClip: (txt) => {
      clipboard = txt;
      return true;
    }
  });

  const res = inputText(adapter, { id: "et_react" }, "8500", { numericCompare: true });
  assert.equal(res.ok, true);
  assert.equal(res.method, "paste_fallback");
  assert.equal(res.verified, true);
  // Original clipboard MUST be restored
  assert.equal(clipboard, "ORIGINAL_CLIPBOARD_DATA");
});

test("inputText falls back to adapter.inputText when both setText and ACTION_PASTE fail", () => {
  let currentVal = "";
  const makeCustomInput = () => ({
    packageName: "com.example.meal",
    id: "com.example.meal:id/et_custom",
    text: currentVal,
    editable: true,
    bounds: [500, 200, 900, 280],
    setText: () => false,
    performAction: () => false
  });

  const adapter = createAutoJsAdapter({
    getWindows: () => [{ packageName: "com.example.meal", children: [makeCustomInput()] }],
    clickCoord: () => true,
    getClip: () => "",
    setClip: () => true,
    inputText: (txt) => {
      currentVal = txt;
      return true;
    }
  });

  const res = inputText(adapter, { id: "et_custom" }, "4200");
  assert.equal(res.ok, true);
  assert.equal(res.method, "adapter_input");
  assert.equal(res.verified, true);
});

test("swipeScreen calculates directional coordinates (up/down/left/right) correctly", () => {
  const calls = [];
  const adapter = createAutoJsAdapter({
    getScreenMetrics: () => ({ width: 1000, height: 2000 }),
    swipe: (x1, y1, x2, y2, dur) => {
      calls.push({ x1, y1, x2, y2, dur });
      return true;
    }
  });

  swipeScreen(adapter, { direction: "up" });
  swipeScreen(adapter, { direction: "down" });
  swipeScreen(adapter, { direction: "left" });
  swipeScreen(adapter, { direction: "right" });

  assert.deepEqual(calls[0], { x1: 500, y1: 1400, x2: 500, y2: 600, dur: 350 });
  assert.deepEqual(calls[1], { x1: 500, y1: 600, x2: 500, y2: 1400, dur: 350 });
  assert.deepEqual(calls[2], { x1: 800, y1: 1000, x2: 200, y2: 1000, dur: 350 });
  assert.deepEqual(calls[3], { x1: 200, y1: 1000, x2: 800, y2: 1000, dur: 350 });
});

test("pressBack presses back requested count times and respects cancellation", () => {
  let count = 0;
  const adapter = createAutoJsAdapter({
    back: () => {
      count += 1;
      return true;
    },
    sleep: () => {}
  });

  const res = pressBack(adapter, { count: 2, delayMs: 50 });
  assert.equal(res.ok, true);
  assert.equal(count, 2);

  const token = createCancellationToken();
  token.cancel("stop");
  assert.throws(
    () => pressBack(adapter, { token }),
    (err) => err && err.isCancelledError === true
  );
});

test("launchApp blocks packages in blockedPackages and launches allowed packages", () => {
  let launchedPkg = null;
  const adapter = createAutoJsAdapter({
    launchPackage: (pkg) => {
      launchedPkg = pkg;
      return true;
    }
  });

  const blockedRes = launchApp(adapter, "com.kakaobank.channel", {
    blockedPackages: ["com.kakaobank.channel"]
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.blocked, true);
  assert.equal(launchedPkg, null);

  const okRes = launchApp(adapter, "com.example.meal", {
    blockedPackages: ["com.kakaobank.channel"]
  });
  assert.equal(okRes.ok, true);
  assert.equal(launchedPkg, "com.example.meal");

  // Also test resolveNode helper directly
  const resolved = resolveNode(
    createAutoJsAdapter({ getWindows: () => [] }),
    { id: "missing" }
  );
  assert.equal(resolved.found, false);
});

test("inputText verifies via bounds fallback when nodeIndex shifts after input", () => {
  let currentVal = "";
  let dumpCalls = 0;

  const adapter = createAutoJsAdapter({
    getWindows: () => {
      dumpCalls += 1;
      const inputNode = {
        packageName: "com.example.meal",
        editable: true,
        text: currentVal,
        bounds: [500, 200, 900, 280],
        performAction: () => true,
        setText: (val) => {
          currentVal = val;
          return true;
        }
      };
      // On 2nd dump (verification), an extra banner appears at index 1, shifting inputNode to index 2!
      if (dumpCalls >= 2) {
        return [
          {
            packageName: "com.example.meal",
            children: [
              { packageName: "com.example.meal", text: "IME 도움말", bounds: [0, 0, 1080, 100] },
              inputNode
            ]
          }
        ];
      }
      return [{ packageName: "com.example.meal", children: [inputNode] }];
    }
  });

  const res = inputText(adapter, { nodeIndex: 1 }, "7500");
  assert.equal(res.ok, true);
  assert.equal(res.method, "set_text");
  assert.equal(res.verified, true);
});

test("inputText ACTION_PASTE fallback succeeds even if adapter.getClip throws", () => {
  let currentVal = "";
  let lastSetClip = "";

  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/et_bg_clip",
            text: currentVal,
            editable: true,
            bounds: [500, 200, 900, 280],
            setText: () => true, // ignored by custom view
            performAction: (actionId) => {
              if (actionId === ACCESSIBILITY_ACTIONS.ACTION_FOCUS) {
                return true;
              }
              if (actionId === ACCESSIBILITY_ACTIONS.ACTION_PASTE) {
                currentVal = lastSetClip;
                return true;
              }
              return false;
            }
          }
        ]
      }
    ],
    getClip: () => {
      throw new Error("SecurityException: background clipboard access denied");
    },
    setClip: (txt) => {
      lastSetClip = txt;
      return true;
    }
  });

  const res = inputText(adapter, { id: "et_bg_clip" }, "9900");
  assert.equal(res.ok, true);
  assert.equal(res.method, "paste_fallback");
  assert.equal(res.verified, true);
});

test("tap walks getParent() and uses isClickable() + performAction(ACTION_CLICK) on native AccessibilityNodeInfo", () => {
  let parentClicked = false;
  const nativeParent = {
    isClickable: () => true,
    getParent: () => null,
    performAction: (actionId) => {
      if (actionId === ACCESSIBILITY_ACTIONS.ACTION_CLICK) {
        parentClicked = true;
        return true;
      }
      return false;
    }
  };
  const nativeChild = {
    getPackageName: () => "com.example.meal",
    getClassName: () => "android.widget.TextView",
    getText: () => "항목 선택",
    isClickable: () => false,
    isVisibleToUser: () => true,
    isEnabled: () => true,
    getBoundsInScreen: (r) => {
      r.left = 20;
      r.top = 200;
      r.right = 500;
      r.bottom = 280;
    },
    getParent: () => nativeParent,
    getChildCount: () => 0,
    getChild: () => null
  };

  const adapter = createAutoJsAdapter({
    getWindows: () => [{ getRoot: () => nativeChild }]
  });

  const res = tap(adapter, { text: "항목 선택" });
  assert.equal(res.ok, true);
  assert.equal(res.method, "parent_click");
  assert.equal(parentClicked, true);
});

test("launchApp skips redundant launchPackage when currentPackage already matches", () => {
  let launchCalls = 0;
  const adapter = createAutoJsAdapter({
    getCurrentPackage: () => "com.example.meal",
    launchPackage: () => {
      launchCalls += 1;
      return true;
    }
  });

  const skippedRes = launchApp(adapter, { packageName: "com.example.meal" });
  assert.equal(skippedRes.ok, true);
  assert.equal(skippedRes.alreadyActive, true);
  assert.equal(launchCalls, 0);

  const forcedRes = launchApp(
    adapter,
    { packageName: "com.example.meal" },
    { skipIfAlreadyActive: false }
  );
  assert.equal(forcedRes.ok, true);
  assert.equal(launchCalls, 1);
});


test("inputText with inputMethod='keyboard' types via IME keys without calling setText", () => {
  let fieldText = "";
  let setTextCalled = 0;
  let keyboardVisible = false;

  const inputRaw = {
    text: () => fieldText,
    id: () => "com.example.app:id/et_code",
    className: () => "android.widget.EditText",
    editable: () => true,
    clickable: () => true,
    visibleToUser: () => true,
    bounds: () => [40, 200, 600, 300],
    setText: () => {
      setTextCalled += 1;
      return true;
    },
    performAction: () => false
  };

  const imeRoot = {
    text: "",
    desc: "",
    bounds: [0, 1500, 1080, 2400],
    visibleToUser: true,
    children: [
      { text: "1", desc: "", bounds: [0, 1600, 100, 1700], visibleToUser: true, children: [] },
      { text: "2", desc: "", bounds: [100, 1600, 200, 1700], visibleToUser: true, children: [] }
    ]
  };

  const adapter = createAutoJsAdapter({
    getRootNode: () => ({
      packageName: "com.example.app",
      bounds: [0, 0, 1080, 2400],
      children: [inputRaw]
    }),
    getInputMethodWindowRoots: () => (keyboardVisible ? [imeRoot] : []),
    clickCoord: (x, y) => {
      if (y >= 200 && y <= 300) {
        keyboardVisible = true;
        return true;
      }
      if (y === 1650 && x === 50) {
        fieldText += "1";
        return true;
      }
      if (y === 1650 && x === 150) {
        fieldText += "2";
        return true;
      }
      return false;
    }
  });

  const res = inputText(adapter, { id: "com.example.app:id/et_code" }, "12", {
    inputMethod: "keyboard",
    clearFirst: false,
    keyDelayMs: 0,
    keyboardWaitMs: 200
  });
  assert.equal(res.ok, true);
  assert.equal(res.method, "keyboard");
  assert.equal(res.verified, true);
  assert.equal(fieldText, "12");
  assert.equal(setTextCalled, 0);
});

test("inputText with inputMethod='keyboard' falls back to inject unless keyboardFallback is false", () => {
  let fieldText = "";
  const inputRaw = {
    text: () => fieldText,
    id: () => "com.example.app:id/et_msg",
    className: () => "android.widget.EditText",
    editable: () => true,
    visibleToUser: () => true,
    bounds: () => [40, 200, 600, 300],
    setText: (v) => {
      fieldText = String(v);
      return true;
    },
    performAction: () => true
  };

  let now = 0;
  const adapter = createAutoJsAdapter({
    now: () => now,
    sleep: (ms) => {
      now += ms;
    },
    getRootNode: () => ({
      packageName: "com.example.app",
      bounds: [0, 0, 1080, 2400],
      children: [inputRaw]
    }),
    getInputMethodWindowRoots: () => []
  });

  const strictRes = inputText(adapter, { id: "com.example.app:id/et_msg" }, "hi", {
    inputMethod: "keyboard",
    keyboardFallback: false,
    keyboardWaitMs: 100
  });
  assert.equal(strictRes.ok, false);
  assert.equal(strictRes.reason, "keyboard_not_visible");

  const fallbackRes = inputText(adapter, { id: "com.example.app:id/et_msg" }, "hi", {
    inputMethod: "keyboard",
    keyboardWaitMs: 100
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.method, "set_text");
  assert.equal(fallbackRes.keyboardFallbackReason, "keyboard_not_visible");
  assert.equal(fieldText, "hi");
});
