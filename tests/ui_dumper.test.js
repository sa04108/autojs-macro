"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  SYSTEM_UI_PACKAGES,
  maskPiiText,
  isSystemUiPackage,
  isMeaningfulNode,
  isProgressIndicator,
  computeStructureHash,
  normalizeRawNode,
  compressTree,
  dumpCurrentScreen
} = require("../src/perception/ui_dumper");

function makeUiObjectMock(spec) {
  const children = (spec.children || []).map(makeUiObjectMock);
  return {
    text: () => (spec.text !== undefined ? spec.text : ""),
    desc: () => (spec.desc !== undefined ? spec.desc : ""),
    id: () => (spec.id !== undefined ? spec.id : ""),
    className: () => spec.className || "android.view.View",
    packageName: () => spec.packageName || "com.example.meal",
    clickable: () => Boolean(spec.clickable),
    editable: () => Boolean(spec.editable),
    scrollable: () => Boolean(spec.scrollable),
    checkable: () => Boolean(spec.checkable),
    checked: () => Boolean(spec.checked),
    enabled: () => (spec.enabled === undefined ? true : Boolean(spec.enabled)),
    visibleToUser: () => (spec.visibleToUser === undefined ? true : Boolean(spec.visibleToUser)),
    bounds: () => {
      const b = spec.bounds || [0, 0, 100, 50];
      return { left: b[0], top: b[1], right: b[2], bottom: b[3] };
    },
    childCount: () => children.length,
    child: (i) => children[i]
  };
}

test("maskPiiText masks RRN, card, phone, and account numbers while preserving prices", () => {
  assert.equal(maskPiiText("주민번호 900101-1234567 확인"), "주민번호 [MASKED_RRN] 확인");
  assert.equal(maskPiiText("카드 1234-5678-9012-3456 결제"), "카드 [MASKED_CARD] 결제");
  assert.equal(maskPiiText("연락처 010-1234-5678"), "연락처 [MASKED_PHONE]");
  assert.equal(maskPiiText("계좌 110-123-456789 입금"), "계좌 [MASKED_ACCOUNT] 입금");
  assert.equal(maskPiiText("잔액 12,500원 / 결제 8,000원"), "잔액 12,500원 / 결제 8,000원");
});

test("isSystemUiPackage identifies Android System UI and IME packages", () => {
  assert.ok(Array.isArray(SYSTEM_UI_PACKAGES) && SYSTEM_UI_PACKAGES.length > 0);
  assert.equal(isSystemUiPackage("com.android.systemui"), true);
  assert.equal(isSystemUiPackage("com.samsung.android.honeyboard"), true);
  assert.equal(isSystemUiPackage("com.example.mealapp"), false);
});

test("normalizeRawNode supports both AutoJs6 method-based UiObject and plain JS objects", () => {
  const methodNode = makeUiObjectMock({
    text: "홍길동",
    id: "com.example.meal:id/tv_name",
    className: "android.widget.TextView",
    clickable: true,
    bounds: [10, 20, 200, 80]
  });

  const normalizedMethod = normalizeRawNode(methodNode);
  assert.equal(normalizedMethod.text, "홍길동");
  assert.equal(normalizedMethod.id, "com.example.meal:id/tv_name");
  assert.equal(normalizedMethod.clickable, true);
  assert.deepEqual(normalizedMethod.bounds, [10, 20, 200, 80]);
  assert.equal(normalizedMethod._raw, methodNode);

  const plainNode = {
    text: "결제하기",
    desc: "결제 버튼",
    clickable: true,
    bounds: [0, 2000, 1080, 2200]
  };
  const normalizedPlain = normalizeRawNode(plainNode);
  assert.equal(normalizedPlain.text, "결제하기");
  assert.equal(normalizedPlain.desc, "결제 버튼");
  assert.equal(normalizedPlain.visibleToUser, true);
  assert.deepEqual(normalizedPlain.bounds, [0, 2000, 1080, 2200]);
  assert.equal(normalizedPlain._raw, plainNode);
});

test("isMeaningfulNode and isProgressIndicator classify nodes accurately", () => {
  assert.equal(isMeaningfulNode({ text: "", desc: "", id: "", clickable: false }), false);
  assert.equal(isMeaningfulNode({ text: "확인", desc: "", id: "", clickable: false }), true);
  assert.equal(isMeaningfulNode({ text: "", desc: "", id: "", editable: true }), true);
  assert.equal(isProgressIndicator({ className: "android.widget.ProgressBar", visibleToUser: true }), true);
  assert.equal(isProgressIndicator({ className: "android.widget.ProgressBar", visibleToUser: false }), false);
  assert.equal(isProgressIndicator({ className: "android.widget.TextView", text: "완료" }), false);
});

test("compressTree excludes self package and system UI, preserves row hierarchy, assigns 1-based nodeIndex and rawNodeMap", () => {
  const selfOverlayWindow = {
    packageName: "io.github.sa04108.autojsmacro",
    className: "android.widget.FrameLayout",
    children: [{ text: "■ 정지", clickable: true, packageName: "io.github.sa04108.autojsmacro" }]
  };

  const systemUiWindow = {
    packageName: "com.android.systemui",
    className: "android.widget.FrameLayout",
    children: [{ text: "12:34", packageName: "com.android.systemui" }]
  };

  const nameNode = {
    text: "김철수",
    className: "android.widget.TextView",
    packageName: "com.example.meal",
    bounds: [20, 100, 200, 150]
  };
  const deptNode = {
    text: "개발팀 010-9999-8888",
    className: "android.widget.TextView",
    packageName: "com.example.meal",
    bounds: [20, 155, 400, 195]
  };
  const balanceNode = {
    text: "15,000원",
    className: "android.widget.TextView",
    packageName: "com.example.meal",
    bounds: [500, 100, 700, 150]
  };
  const amountInput = {
    id: "com.example.meal:id/et_amount",
    className: "android.widget.EditText",
    packageName: "com.example.meal",
    editable: true,
    bounds: [720, 100, 1020, 160]
  };

  const targetAppWindow = {
    packageName: "com.example.meal",
    className: "android.widget.FrameLayout",
    children: [
      {
        // Single-child wrapper that should be flattened
        packageName: "com.example.meal",
        className: "android.widget.LinearLayout",
        children: [
          {
            // Row container with multiple meaningful children -> preserved as group
            packageName: "com.example.meal",
            className: "android.widget.LinearLayout",
            bounds: [0, 90, 1080, 210],
            children: [nameNode, deptNode, balanceNode, amountInput]
          }
        ]
      }
    ]
  };

  const result = compressTree([selfOverlayWindow, systemUiWindow, targetAppWindow], {
    selfPackage: "io.github.sa04108.autojsmacro",
    maskPii: true
  });

  assert.equal(result.packageName, "com.example.meal");
  assert.equal(result.stats.excludedWindows, 2);
  assert.equal(result.nodes.length, 4);
  assert.equal(result.hasLoadingIndicator, false);

  // 1-based nodeIndex and rawNodeMap
  assert.equal(result.nodes[0].nodeIndex, 1);
  assert.equal(result.nodes[0].text, "김철수");
  assert.equal(result.rawNodeMap[1], nameNode);

  // PII masking applied
  assert.equal(result.nodes[1].text, "개발팀 [MASKED_PHONE]");
  assert.equal(result.nodes[2].text, "15,000원");
  assert.equal(result.nodes[3].nodeIndex, 4);
  assert.equal(result.nodes[3].editable, true);
  assert.equal(result.rawNodeMap[4], amountInput);

  // Row hierarchy preserved as a group containing all 4 row items
  assert.equal(result.tree.length, 1);
  assert.equal(result.tree[0].group, true);
  assert.equal(result.tree[0].children.length, 4);
});

test("computeStructureHash is deterministic and changes when UI structure changes", () => {
  const nodesA = [
    { nodeIndex: 1, text: "확인", clickable: true, bounds: [0, 0, 100, 50] }
  ];
  const nodesB = [
    { nodeIndex: 1, text: "취소", clickable: true, bounds: [0, 0, 100, 50] }
  ];

  const hash1 = computeStructureHash(nodesA, { packageName: "com.example.app" });
  const hash2 = computeStructureHash(nodesA, { packageName: "com.example.app" });
  const hash3 = computeStructureHash(nodesB, { packageName: "com.example.app" });

  assert.equal(hash1.length, 8);
  assert.equal(hash1, hash2);
  assert.notEqual(hash1, hash3);
});

test("dumpCurrentScreen detects loading indicators and uses adapter windows", () => {
  const winWithLoader = makeUiObjectMock({
    packageName: "com.example.meal",
    className: "android.widget.FrameLayout",
    children: [
      {
        packageName: "com.example.meal",
        className: "android.widget.ProgressBar",
        visibleToUser: true,
        bounds: [480, 1000, 600, 1120]
      }
    ]
  });

  const adapter = createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getWindows: () => [{ getRoot: () => winWithLoader }],
    now: () => 1700000000000
  });

  const dump = dumpCurrentScreen(adapter);
  assert.equal(dump.hasLoadingIndicator, true);
  assert.equal(dump.packageName, "com.example.meal");
  assert.equal(dump.timestamp, 1700000000000);
});

test("compressTree assigns nodeIndex in pre-order and truncates early at maxNodes", () => {
  const tree = {
    packageName: "com.example.meal",
    className: "android.widget.LinearLayout",
    id: "com.example.meal:id/parent_card",
    clickable: true,
    bounds: [0, 0, 1080, 300],
    children: [
      {
        packageName: "com.example.meal",
        className: "android.widget.TextView",
        text: "첫번째 자식",
        bounds: [10, 10, 500, 100]
      },
      {
        packageName: "com.example.meal",
        className: "android.widget.TextView",
        text: "두번째 자식",
        bounds: [10, 110, 500, 200]
      },
      {
        packageName: "com.example.meal",
        className: "android.widget.TextView",
        text: "세번째 자식 (절단 대상)",
        bounds: [10, 210, 500, 290]
      }
    ]
  };

  const result = compressTree(tree, { maxNodes: 3 });

  assert.equal(result.nodes.length, 3);
  assert.equal(result.stats.truncated, true);
  // Pre-order: parent gets index 1, children get 2 and 3
  assert.equal(result.nodes[0].nodeIndex, 1);
  assert.equal(result.nodes[0].id, "com.example.meal:id/parent_card");
  assert.equal(result.nodes[1].nodeIndex, 2);
  assert.equal(result.nodes[1].text, "첫번째 자식");
  assert.equal(result.nodes[2].nodeIndex, 3);
  assert.equal(result.nodes[2].text, "두번째 자식");
  assert.equal(result.tree[0].nodeIndex, 1);
  assert.equal(result.tree[0].children.length, 2);
});

test("dumpCurrentScreen traverses native Android AccessibilityNodeInfo (getChildCount/getChild/getBoundsInScreen/getViewIdResourceName)", () => {
  function makeNativeA11yNode(opts) {
    const children = opts.children || [];
    return {
      getText: () => (opts.text !== undefined ? opts.text : null),
      getContentDescription: () => (opts.desc !== undefined ? opts.desc : null),
      getViewIdResourceName: () => (opts.id !== undefined ? opts.id : null),
      getClassName: () => opts.className || "android.view.View",
      getPackageName: () => opts.packageName || "com.example.meal",
      isClickable: () => Boolean(opts.clickable),
      isEditable: () => Boolean(opts.editable),
      isScrollable: () => Boolean(opts.scrollable),
      isCheckable: () => Boolean(opts.checkable),
      isChecked: () => Boolean(opts.checked),
      isEnabled: () => (opts.enabled !== undefined ? opts.enabled : true),
      isVisibleToUser: () => (opts.visibleToUser !== undefined ? opts.visibleToUser : true),
      getBoundsInScreen: (rect) => {
        const b = opts.bounds || [0, 0, 1080, 100];
        rect.left = b[0];
        rect.top = b[1];
        rect.right = b[2];
        rect.bottom = b[3];
      },
      getChildCount: () => children.length,
      getChild: (idx) => children[idx] || null
    };
  }

  const nativeRoot = makeNativeA11yNode({
    className: "android.widget.FrameLayout",
    bounds: [0, 0, 1080, 2400],
    children: [
      makeNativeA11yNode({
        className: "android.widget.TextView",
        id: "com.example.meal:id/tv_header",
        text: "식권 정산",
        bounds: [40, 100, 400, 180]
      }),
      makeNativeA11yNode({
        className: "android.widget.EditText",
        id: "com.example.meal:id/et_amount",
        desc: "금액 입력",
        editable: true,
        clickable: true,
        bounds: [500, 300, 960, 400]
      })
    ]
  });

  const adapter = createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getWindows: () => [{ getRoot: () => nativeRoot }]
  });

  const dump = dumpCurrentScreen(adapter);
  assert.equal(dump.packageName, "com.example.meal");
  assert.equal(dump.nodes.length, 2);
  assert.equal(dump.nodes[0].id, "com.example.meal:id/tv_header");
  assert.equal(dump.nodes[0].text, "식권 정산");
  assert.deepEqual(dump.nodes[0].bounds, [40, 100, 400, 180]);
  assert.equal(dump.nodes[1].editable, true);
  assert.equal(dump.nodes[1].clickable, true);
  assert.equal(dump.nodes[1].desc, "금액 입력");
});

test("dumpCurrentScreen falls back to adapter.getRootNode() when getWindows() only yields excluded or empty windows", () => {
  const selfWindow = {
    getRoot: () => ({
      getPackageName: () => "io.github.sa04108.autojsmacro",
      getClassName: () => "android.widget.FrameLayout",
      getChildCount: () => 0,
      getChild: () => null
    })
  };
  const activeFallbackRoot = {
    packageName: () => "com.example.meal",
    className: () => "android.widget.FrameLayout",
    childCount: () => 1,
    child: () => ({
      packageName: () => "com.example.meal",
      className: () => "android.widget.Button",
      text: () => "결제하기",
      clickable: () => true,
      bounds: () => [100, 1800, 980, 1950],
      childCount: () => 0,
      child: () => null
    })
  };

  const adapter = createAutoJsAdapter({
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getWindows: () => [selfWindow],
    getRootNode: () => activeFallbackRoot
  });

  const dump = dumpCurrentScreen(adapter);
  assert.equal(dump.packageName, "com.example.meal");
  assert.equal(dump.nodes.length, 1);
  assert.equal(dump.nodes[0].text, "결제하기");
});

