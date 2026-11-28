"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  DEFAULT_MAX_WIDTH,
  DEFAULT_JPEG_QUALITY,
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

