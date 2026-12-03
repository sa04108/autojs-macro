"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  DEFAULT_MAX_WIDTH,
  DEFAULT_JPEG_QUALITY,
  WINDOW_CAPTURE_MIN_SDK,
  selectTargetApplicationWindow,
  shouldUseVisionFallback,
  createVisionCapture
} = require("../src/perception/vision_capture");

test("shouldUseVisionFallback triggers on empty tree or unlabeled canvas views and skips normal labeled trees", () => {
  assert.equal(DEFAULT_MAX_WIDTH, 720);
  assert.equal(DEFAULT_JPEG_QUALITY, 75);

  assert.equal(shouldUseVisionFallback({ nodes: [] }), true);
  assert.equal(
    shouldUseVisionFallback({
      nodes: [{ className: "SurfaceView", text: "", desc: "" }]
    }),
    true
  );
  assert.equal(
    shouldUseVisionFallback({
      nodes: [
        { className: "TextView", text: "김철수", desc: "" },
        { className: "Button", text: "확인", desc: "" }
      ]
    }),
    false
  );
  assert.equal(
    shouldUseVisionFallback({ nodes: [{ className: "TextView", text: "확인" }] }, { forceVision: true }),
    true
  );
});

test("createVisionCapture hides overlay before capture and ALWAYS restores setVisible(true)", () => {
  const events = [];
  const adapter = createAutoJsAdapter({
    sleep: (ms) => events.push(`sleep:${ms}`)
  });
  const overlayController = {
    setVisible: (v) => events.push(`visible:${v}`)
  };

  const vision = createVisionCapture({
    adapter,
    overlayController,
    hideDelayMs: 80,
    requestPermissionFn: () => {
      events.push("request_perm");
      return true;
    },
    captureRawFn: () => {
      events.push("capture");
      return { base64: "AAAA", width: 720, height: 1280 };
    }
  });

  const res = vision.captureScreenBase64();
  assert.equal(res.ok, true);
  assert.equal(res.base64, "AAAA");
  assert.deepEqual(events, [
    "request_perm",
    "visible:false",
    "sleep:80",
    "capture",
    "visible:true"
  ]);
});

test("createVisionCapture restores overlay in finally even when capture throws FLAG_SECURE error", () => {
  const visibilityHistory = [];
  const vision = createVisionCapture({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    overlayController: {
      setVisible: (v) => visibilityHistory.push(v)
    },
    requestPermissionFn: () => true,
    captureRawFn: () => {
      throw new Error("Unable to capture screen: FLAG_SECURE is set");
    }
  });

  const res = vision.captureScreenBase64();
  assert.equal(res.ok, false);
  assert.equal(res.reason, "flag_secure");
  assert.equal(res.fallbackToUiTreeOnly, true);
  assert.deepEqual(visibilityHistory, [false, true]);
});

test("createVisionCapture caches MediaProjection permission denial to avoid repeated system prompts", () => {
  let permPrompts = 0;
  const vision = createVisionCapture({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    requestPermissionFn: () => {
      permPrompts += 1;
      return false;
    }
  });

  const first = vision.captureScreenBase64();
  const second = vision.captureScreenBase64();

  assert.equal(first.ok, false);
  assert.equal(first.reason, "permission_denied");
  assert.equal(first.fallbackToUiTreeOnly, true);

  assert.equal(second.ok, false);
  assert.equal(second.reason, "permission_denied_cached");
  assert.equal(second.fallbackToUiTreeOnly, true);
  assert.equal(permPrompts, 1);
});

test("createVisionCapture propagates CancellationError when sleep throws InterruptedException after cancel and still restores overlay", () => {
  const { createCancellationToken } = require("../src/safety/guardrails");
  const token = createCancellationToken();
  const visibilityHistory = [];

  const vision = createVisionCapture({
    adapter: createAutoJsAdapter({
      sleep: () => {
        token.cancel("stop_during_capture_delay");
        throw new Error("java.lang.InterruptedException");
      }
    }),
    overlayController: {
      setVisible: (v) => visibilityHistory.push(v)
    },
    hideDelayMs: 50,
    requestPermissionFn: () => true,
    captureRawFn: () => ({ base64: "AAAA" })
  });

  assert.throws(
    () => vision.captureScreenBase64({ token }),
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );
  assert.deepEqual(visibilityHistory, [false, true]);
});

test("selectTargetApplicationWindow filters self/system/overlay windows and ranks active highest-layer app window", () => {
  assert.equal(WINDOW_CAPTURE_MIN_SDK, 34);

  const windows = [
    { id: 10, type: 4, layer: 10, active: true, packageName: "io.github.sa04108.autojsmacro", bounds: [0, 0, 1080, 2400] },
    { id: 11, type: 3, layer: 9, active: false, packageName: "com.android.systemui", bounds: [0, 0, 1080, 100] },
    { id: 12, type: 1, layer: 8, active: true, packageName: "io.github.sa04108.autojsmacro", bounds: [10, 10, 400, 400] },
    { id: 13, type: 1, layer: 2, active: false, packageName: "com.example.bg", bounds: [0, 0, 1080, 2400] },
    { id: 14, type: 1, layer: 5, active: true, packageName: "com.example.target", bounds: [0, 100, 1080, 2300] },
    { id: 15, type: 1, layer: 6, active: true, packageName: "com.google.android.inputmethod.latin", bounds: [0, 1500, 1080, 2400] }
  ];

  const selected = selectTargetApplicationWindow(windows, "io.github.sa04108.autojsmacro");
  assert.deepEqual(selected, {
    id: 14,
    packageName: "com.example.target",
    layer: 5,
    active: true,
    bounds: [0, 100, 1080, 2300]
  });

  // Also works with Java AccessibilityWindowInfo-like method objects
  const javaSelected = selectTargetApplicationWindow(
    [
      {
        getId: () => 22,
        getType: () => 1,
        getLayer: () => 3,
        isActive: () => true,
        isFocused: () => true,
        getRoot: () => ({ getPackageName: () => "com.example.javaapp" }),
        bounds: [0, 0, 1080, 2200]
      }
    ],
    "io.github.sa04108.autojsmacro"
  );
  assert.equal(javaSelected.id, 22);
  assert.equal(javaSelected.packageName, "com.example.javaapp");
});

test("createVisionCapture uses AccessibilityService window capture on API 34+ without hiding overlay or prompting MediaProjection", () => {
  const events = [];
  let recycledCount = 0;

  const adapter = createAutoJsAdapter({
    getAndroidSdkInt: () => 34,
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getAccessibilityWindows: () => [
      { id: 77, type: 1, layer: 2, active: true, packageName: "com.example.app", bounds: [0, 100, 1080, 2300] }
    ],
    takeScreenshotOfWindow: (winId) => {
      events.push(`window_capture:${winId}`);
      return {
        ok: true,
        bitmap: {
          tag: "mock_soft_bitmap",
          recycle: () => {
            recycledCount += 1;
          }
        }
      };
    },
    sleep: (ms) => events.push(`sleep:${ms}`)
  });

  const vision = createVisionCapture({
    adapter,
    overlayController: {
      setVisible: (v) => events.push(`visible:${v}`)
    },
    requestPermissionFn: () => {
      events.push("request_perm");
      return true;
    },
    captureRawFn: () => {
      events.push("media_projection");
      return { base64: "FALLBACK" };
    },
    encodeBitmapFn: (raw) => {
      assert.equal(raw.tag, "mock_soft_bitmap");
      return { base64: "WIN_B64", mimeType: "image/jpeg", width: 720, height: 1466 };
    }
  });

  const res = vision.captureScreenBase64();
  assert.equal(res.ok, true);
  assert.equal(res.base64, "WIN_B64");
  assert.equal(res.method, "accessibility_window");
  assert.equal(res.windowId, 77);
  assert.deepEqual(res.windowBounds, [0, 100, 1080, 2300]);
  assert.equal(recycledCount, 1);
  assert.deepEqual(events, ["window_capture:77"]);
});

test("createVisionCapture returns flag_secure immediately without MediaProjection fallback when API 34+ window capture reports FLAG_SECURE", () => {
  const events = [];

  const adapter = createAutoJsAdapter({
    getAndroidSdkInt: () => 35,
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getAccessibilityWindows: () => [
      { id: 88, type: 1, layer: 1, active: true, packageName: "com.bank.secure", bounds: [0, 0, 1080, 2400] }
    ],
    takeScreenshotOfWindow: () => {
      events.push("window_capture");
      return { ok: false, errorCode: 6, reason: "flag_secure" };
    }
  });

  const vision = createVisionCapture({
    adapter,
    overlayController: {
      setVisible: (v) => events.push(`visible:${v}`)
    },
    requestPermissionFn: () => {
      events.push("request_perm");
      return true;
    },
    captureRawFn: () => {
      events.push("media_projection");
      return { base64: "SHOULD_NOT_HAPPEN" };
    }
  });

  const res = vision.captureScreenBase64();
  assert.equal(res.ok, false);
  assert.equal(res.reason, "flag_secure");
  assert.equal(res.fallbackToUiTreeOnly, true);
  assert.equal(res.method, "accessibility_window");
  assert.deepEqual(events, ["window_capture"]);
});

test("createVisionCapture falls back to overlay-hide + MediaProjection when API 34+ window capture fails transiently or finds no target window", () => {
  const events = [];
  let attempt = 0;

  const adapter = createAutoJsAdapter({
    getAndroidSdkInt: () => 34,
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getAccessibilityWindows: () => {
      attempt += 1;
      if (attempt === 1) {
        return [{ id: 91, type: 1, layer: 1, active: true, packageName: "com.example.app", bounds: [0, 0, 1080, 2400] }];
      }
      return [];
    },
    takeScreenshotOfWindow: () => {
      events.push("window_timeout");
      return { ok: false, errorCode: -2, reason: "timeout" };
    },
    sleep: (ms) => events.push(`sleep:${ms}`)
  });

  const vision = createVisionCapture({
    adapter,
    overlayController: {
      setVisible: (v) => events.push(`visible:${v}`)
    },
    hideDelayMs: 60,
    requestPermissionFn: () => {
      events.push("request_perm");
      return true;
    },
    captureRawFn: () => {
      events.push("capture");
      return { base64: "MP_B64", width: 720, height: 1600 };
    }
  });

  const res1 = vision.captureScreenBase64();
  assert.equal(res1.ok, true);
  assert.equal(res1.base64, "MP_B64");
  assert.equal(res1.method, "media_projection");

  const res2 = vision.captureScreenBase64();
  assert.equal(res2.ok, true);
  assert.equal(res2.method, "media_projection");

  assert.deepEqual(events, [
    "window_timeout",
    "request_perm",
    "visible:false",
    "sleep:60",
    "capture",
    "visible:true",
    "visible:false",
    "sleep:60",
    "capture",
    "visible:true"
  ]);
});

test("createVisionCapture caches no_accessibility_access on API 34+ and resetPermissionCache clears it", () => {
  let windowCalls = 0;

  const adapter = createAutoJsAdapter({
    getAndroidSdkInt: () => 34,
    getSelfPackageName: () => "io.github.sa04108.autojsmacro",
    getAccessibilityWindows: () => [
      { id: 55, type: 1, layer: 1, active: true, packageName: "com.example.app", bounds: [0, 0, 1080, 2400] }
    ],
    takeScreenshotOfWindow: () => {
      windowCalls += 1;
      return { ok: false, errorCode: 2, reason: "no_accessibility_access" };
    },
    sleep: () => {}
  });

  const vision = createVisionCapture({
    adapter,
    requestPermissionFn: () => true,
    captureRawFn: () => ({ base64: "MP_OK", width: 720, height: 1280 })
  });

  const r1 = vision.captureScreenBase64();
  const r2 = vision.captureScreenBase64();
  assert.equal(r1.ok, true);
  assert.equal(r1.method, "media_projection");
  assert.equal(r2.ok, true);
  assert.equal(windowCalls, 1);

  vision.resetPermissionCache();
  const r3 = vision.captureScreenBase64();
  assert.equal(r3.ok, true);
  assert.equal(windowCalls, 2);
});

test("createVisionCapture skips window capture on Android 13 (API 33) and uses MediaProjection directly", () => {
  let windowCaptureCalled = false;
  const events = [];

  const adapter = createAutoJsAdapter({
    getAndroidSdkInt: () => 33,
    getAccessibilityWindows: () => {
      windowCaptureCalled = true;
      return [{ id: 1, type: 1, layer: 1, active: true, packageName: "com.example.app" }];
    },
    takeScreenshotOfWindow: () => {
      windowCaptureCalled = true;
      return { ok: true };
    },
    sleep: (ms) => events.push(`sleep:${ms}`)
  });

  const vision = createVisionCapture({
    adapter,
    overlayController: {
      setVisible: (v) => events.push(`visible:${v}`)
    },
    hideDelayMs: 50,
    requestPermissionFn: () => {
      events.push("request_perm");
      return true;
    },
    captureRawFn: () => {
      events.push("capture");
      return { base64: "API33_OK", width: 720, height: 1280 };
    }
  });

  const res = vision.captureScreenBase64();
  assert.equal(windowCaptureCalled, false);
  assert.equal(res.ok, true);
  assert.equal(res.base64, "API33_OK");
  assert.equal(res.method, "media_projection");
  assert.deepEqual(events, ["request_perm", "visible:false", "sleep:50", "capture", "visible:true"]);
});


test("shouldUseVisionFallback detects large empty WebView/Flutter containers even when native chrome has many labels", () => {
  const { evaluateVisionFallback } = require("../src/perception/vision_capture");
  const { compressTree } = require("../src/perception/ui_dumper");

  // 1. Hybrid app: native header + bottom tab bar have 5 labeled nodes, but main WebView (75% area) has 0 children
  const emptyHybridDump = compressTree(
    {
      packageName: "com.example.hybrid",
      className: "android.widget.FrameLayout",
      bounds: [0, 0, 1080, 2400],
      children: [
        { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "뒤로", bounds: [0, 0, 150, 150] },
        { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "식권 결제", bounds: [200, 0, 700, 150] },
        { packageName: "com.example.hybrid", className: "android.webkit.WebView", bounds: [0, 160, 1080, 2100], children: [] },
        { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "홈", bounds: [0, 2150, 360, 2400] },
        { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "내역", bounds: [360, 2150, 720, 2400] },
        { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "설정", bounds: [720, 2150, 1080, 2400] }
      ]
    },
    { screenMetrics: { width: 1080, height: 2400 } }
  );

  const evalEmptyWv = evaluateVisionFallback(emptyHybridDump);
  assert.equal(evalEmptyWv.shouldUse, true);
  assert.equal(evalEmptyWv.reason, "empty_webview_area");
  assert.equal(shouldUseVisionFallback(emptyHybridDump), true);

  // 2. Populated WebView: DOM elements inside WebView are present -> no Vision fallback needed
  const populatedHybridDump = compressTree(
    {
      packageName: "com.example.hybrid",
      className: "android.widget.FrameLayout",
      bounds: [0, 0, 1080, 2400],
      children: [
        { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "식권 결제", bounds: [200, 0, 700, 150] },
        {
          packageName: "com.example.hybrid",
          className: "android.webkit.WebView",
          bounds: [0, 160, 1080, 2100],
          children: [
            { packageName: "com.example.hybrid", className: "android.widget.TextView", text: "결제 금액", bounds: [40, 300, 400, 380] },
            { packageName: "com.example.hybrid", className: "android.widget.Button", text: "직원추가", clickable: true, bounds: [800, 1800, 1020, 2000] }
          ]
        }
      ]
    },
    { screenMetrics: { width: 1080, height: 2400 } }
  );

  assert.equal(shouldUseVisionFallback(populatedHybridDump), false);

  // 3. Small empty banner WebView (<25% area) on a normal native screen -> should NOT trigger Vision
  const smallBannerDump = compressTree(
    {
      packageName: "com.example.app",
      className: "android.widget.FrameLayout",
      bounds: [0, 0, 1080, 2400],
      children: [
        { packageName: "com.example.app", className: "android.webkit.WebView", bounds: [0, 100, 1080, 300], children: [] },
        { packageName: "com.example.app", className: "android.widget.TextView", text: "메인 콘텐츠", bounds: [40, 400, 500, 500] },
        { packageName: "com.example.app", className: "android.widget.Button", text: "확인", clickable: true, bounds: [40, 600, 500, 700] }
      ]
    },
    { screenMetrics: { width: 1080, height: 2400 } }
  );

  assert.equal(shouldUseVisionFallback(smallBannerDump), false);

  // 4. Large empty FlutterView without id/clickable -> still captured in diagnostics and triggers Vision
  const emptyFlutterDump = compressTree(
    {
      packageName: "com.example.flutter",
      className: "android.widget.FrameLayout",
      bounds: [0, 0, 1080, 2400],
      children: [
        { packageName: "com.example.flutter", className: "android.widget.TextView", text: "헤더1", bounds: [0, 0, 200, 100] },
        { packageName: "com.example.flutter", className: "android.widget.TextView", text: "헤더2", bounds: [200, 0, 400, 100] },
        { packageName: "com.example.flutter", className: "io.flutter.embedding.android.FlutterView", bounds: [0, 120, 1080, 2400], children: [] }
      ]
    },
    { screenMetrics: { width: 1080, height: 2400 } }
  );

  const evalFlutter = evaluateVisionFallback(emptyFlutterDump);
  assert.equal(evalFlutter.shouldUse, true);
  assert.equal(evalFlutter.reason, "empty_opaque_view_area");
});
