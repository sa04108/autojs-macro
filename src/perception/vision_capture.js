"use strict";

/**
 * On-demand Hybrid Vision Capture (OpenCV-free)
 * - Android 14+ (API 34+): prefers AccessibilityService.takeScreenshotOfWindow()
 *   so floating overlays stay visible without flicker and no MediaProjection prompt is needed
 * - Android 13 and below (or fallback on window capture failure):
 *   requests MediaProjection permission only on demand (caching denial per session),
 *   hides floating overlay (View.INVISIBLE) before capture and ALWAYS restores in finally
 * - Scales & JPEG-compresses via Android Bitmap.createScaledBitmap + ByteArrayOutputStream
 * - Automatically falls back to UI-tree-only mode on FLAG_SECURE or permission denial
 */

const uiDumper = require("./ui_dumper");
const isSystemUiPackage = uiDumper.isSystemUiPackage;

const DEFAULT_MAX_WIDTH = 720;
const DEFAULT_JPEG_QUALITY = 75;
const DEFAULT_MIN_OPAQUE_AREA_RATIO = 0.25;
const WINDOW_CAPTURE_MIN_SDK = 34;
const ACCESSIBILITY_WINDOW_TYPE_APPLICATION = 1;
const ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS = 2;
const ERROR_TAKE_SCREENSHOT_SECURE_WINDOW = 6;
const DEFAULT_WINDOW_CAPTURE_TIMEOUT_MS = 3000;

function readWindowProp(win, methodName, propName) {
  if (!win || typeof win !== "object") {
    return undefined;
  }
  if (methodName && typeof win[methodName] === "function") {
    try {
      return win[methodName]();
    } catch (err) {
      return undefined;
    }
  }
  if (propName && win[propName] !== undefined) {
    return win[propName];
  }
  return undefined;
}

function readWindowBounds(win) {
  if (!win || typeof win !== "object") {
    return null;
  }
  if (
    typeof win.getBoundsInScreen === "function" &&
    typeof android !== "undefined" &&
    android &&
    android.graphics &&
    android.graphics.Rect
  ) {
    try {
      const rect = new android.graphics.Rect();
      win.getBoundsInScreen(rect);
      return [Number(rect.left) || 0, Number(rect.top) || 0, Number(rect.right) || 0, Number(rect.bottom) || 0];
    } catch (err) {
      // Fall through to plain property check
    }
  }
  const rawBounds = win.bounds !== undefined ? win.bounds : readWindowProp(win, "bounds", "boundsInScreen");
  if (Array.isArray(rawBounds) && rawBounds.length >= 4) {
    return [
      Number(rawBounds[0]) || 0,
      Number(rawBounds[1]) || 0,
      Number(rawBounds[2]) || 0,
      Number(rawBounds[3]) || 0
    ];
  }
  if (rawBounds && typeof rawBounds === "object" && rawBounds.left !== undefined) {
    return [
      Number(rawBounds.left) || 0,
      Number(rawBounds.top) || 0,
      Number(rawBounds.right) || 0,
      Number(rawBounds.bottom) || 0
    ];
  }
  return null;
}

function readWindowPackageName(win) {
  const direct = readWindowProp(win, "getPackageName", "packageName");
  if (direct) {
    return String(direct).trim();
  }
  const root = readWindowProp(win, "getRoot", "root");
  if (root && typeof root === "object") {
    const rootPkg = readWindowProp(root, "getPackageName", "packageName");
    if (rootPkg) {
      return String(rootPkg).trim();
    }
  }
  return "";
}

function selectTargetApplicationWindow(windows, selfPackage) {
  if (!Array.isArray(windows) || windows.length === 0) {
    return null;
  }

  const normalizedSelf = String(selfPackage || "").trim().toLowerCase();
  const candidates = [];

  for (let i = 0; i < windows.length; i += 1) {
    const win = windows[i];
    if (!win || typeof win !== "object") {
      continue;
    }

    const rawType = readWindowProp(win, "getType", "type");
    const winType = rawType !== undefined ? Number(rawType) : NaN;
    if (winType !== ACCESSIBILITY_WINDOW_TYPE_APPLICATION) {
      continue;
    }

    const rawId = readWindowProp(win, "getId", "id");
    const winId = rawId !== undefined ? Number(rawId) : NaN;
    if (!isFinite(winId) || winId < 0) {
      continue;
    }

    const packageName = readWindowPackageName(win);
    const normalizedPkg = packageName.toLowerCase();
    if (normalizedSelf && normalizedPkg === normalizedSelf) {
      continue;
    }
    if (normalizedPkg && isSystemUiPackage(normalizedPkg)) {
      continue;
    }

    const bounds = readWindowBounds(win);
    let area = 0;
    if (bounds) {
      const width = bounds[2] - bounds[0];
      const height = bounds[3] - bounds[1];
      if (width <= 0 || height <= 0) {
        continue;
      }
      area = width * height;
    }

    const active = Boolean(readWindowProp(win, "isActive", "active"));
    const focused = Boolean(readWindowProp(win, "isFocused", "focused"));
    const rawLayer = readWindowProp(win, "getLayer", "layer");
    const layer = rawLayer !== undefined && isFinite(Number(rawLayer)) ? Number(rawLayer) : 0;

    candidates.push({
      id: Math.floor(winId),
      packageName: packageName,
      layer: layer,
      active: active || focused,
      bounds: bounds,
      _area: area
    });
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort(function (a, b) {
    if (a.active !== b.active) {
      return a.active ? -1 : 1;
    }
    if (a.layer !== b.layer) {
      return b.layer - a.layer;
    }
    return b._area - a._area;
  });

  const best = candidates[0];
  return {
    id: best.id,
    packageName: best.packageName,
    layer: best.layer,
    active: best.active,
    bounds: best.bounds
  };
}

function evaluateVisionFallback(screenDump, options) {
  const opts = options || {};
  if (opts.forceVision) {
    return { shouldUse: true, reason: "forced" };
  }
  if (!screenDump || typeof screenDump !== "object") {
    return { shouldUse: true, reason: "invalid_dump" };
  }

  const minOpaqueAreaRatio =
    typeof opts.minOpaqueAreaRatio === "number" &&
    isFinite(opts.minOpaqueAreaRatio) &&
    opts.minOpaqueAreaRatio > 0
      ? opts.minOpaqueAreaRatio
      : DEFAULT_MIN_OPAQUE_AREA_RATIO;

  const nodes = Array.isArray(screenDump.nodes) ? screenDump.nodes : [];
  if (nodes.length === 0) {
    return { shouldUse: true, reason: "empty_tree" };
  }

  // Check visible WebView / opaque containers regardless of native chrome labels (app bars, bottom tabs)
  const containers =
    screenDump.diagnostics && Array.isArray(screenDump.diagnostics.containers)
      ? screenDump.diagnostics.containers
      : [];
  for (let c = 0; c < containers.length; c += 1) {
    const container = containers[c];
    if (!container || typeof container !== "object") {
      continue;
    }
    const labeledInside = Number(container.labeledDescendantCount) || 0;
    const meaningfulInside = Number(container.meaningfulDescendantCount) || 0;
    const areaRatio =
      typeof container.areaRatio === "number" && isFinite(container.areaRatio)
        ? container.areaRatio
        : null;

    const isLargeArea = areaRatio !== null && areaRatio >= minOpaqueAreaRatio;
    const isUnmeasuredEmpty = areaRatio === null && meaningfulInside === 0 && nodes.length <= 2;

    if ((isLargeArea && labeledInside <= 1) || isUnmeasuredEmpty) {
      return {
        shouldUse: true,
        reason: container.kind === "webview" ? "empty_webview_area" : "empty_opaque_view_area",
        container: container
      };
    }
  }

  let labeledCount = 0;
  let canvasLikeCount = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!n) {
      continue;
    }
    if (uiDumper.hasNodeLabel(n)) {
      labeledCount += 1;
    }
    if (uiDumper.isOpaqueViewClass(n.className) || uiDumper.isWebViewClass(n.className)) {
      canvasLikeCount += 1;
    }
  }

  if (labeledCount === 0) {
    return { shouldUse: true, reason: "no_labeled_nodes" };
  }
  if (canvasLikeCount > 0 && labeledCount <= 1) {
    return { shouldUse: true, reason: "canvas_with_few_labels" };
  }
  return { shouldUse: false, reason: "ui_tree_sufficient" };
}

function shouldUseVisionFallback(screenDump, options) {
  return evaluateVisionFallback(screenDump, options).shouldUse;
}

function encodeBitmapOpenCvFree(bitmap, maxWidth, jpegQuality) {
  if (
    typeof android === "undefined" ||
    !android.graphics ||
    !android.graphics.Bitmap ||
    typeof java === "undefined" ||
    !java.io
  ) {
    throw new Error("Android Bitmap APIs are unavailable outside AutoJs6 runtime");
  }

  const origWidth = Number(bitmap.getWidth());
  const origHeight = Number(bitmap.getHeight());
  if (origWidth <= 0 || origHeight <= 0) {
    throw new Error("Captured bitmap has invalid dimensions");
  }

  let targetBitmap = bitmap;
  let scaledBitmap = null;

  try {
    if (origWidth > maxWidth) {
      const targetHeight = Math.max(1, Math.round((origHeight * maxWidth) / origWidth));
      scaledBitmap = android.graphics.Bitmap.createScaledBitmap(
        bitmap,
        maxWidth,
        targetHeight,
        true
      );
      targetBitmap = scaledBitmap;
    }

    const baos = new java.io.ByteArrayOutputStream();
    targetBitmap.compress(
      android.graphics.Bitmap.CompressFormat.JPEG,
      jpegQuality,
      baos
    );
    const bytes = baos.toByteArray();
    const base64 = String(
      android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    );

    return {
      base64: base64,
      mimeType: "image/jpeg",
      width: Number(targetBitmap.getWidth()),
      height: Number(targetBitmap.getHeight())
    };
  } finally {
    if (scaledBitmap && typeof scaledBitmap.recycle === "function") {
      try {
        scaledBitmap.recycle();
      } catch (err) {
        // Ignore recycle error
      }
    }
  }
}

function createVisionCapture(options) {
  const opts = options || {};
  const adapter = opts.adapter || null;
  const overlayController = opts.overlayController || null;
  const maxWidth =
    typeof opts.maxWidth === "number" && opts.maxWidth > 0 ? Math.floor(opts.maxWidth) : DEFAULT_MAX_WIDTH;
  const jpegQuality =
    typeof opts.jpegQuality === "number" && opts.jpegQuality >= 10 && opts.jpegQuality <= 100
      ? Math.floor(opts.jpegQuality)
      : DEFAULT_JPEG_QUALITY;
  const hideDelayMs = typeof opts.hideDelayMs === "number" && opts.hideDelayMs >= 0 ? opts.hideDelayMs : 120;
  const enableWindowCapture = opts.enableWindowCapture !== false;
  const windowCaptureTimeoutMs =
    typeof opts.windowCaptureTimeoutMs === "number" && opts.windowCaptureTimeoutMs > 0
      ? Math.floor(opts.windowCaptureTimeoutMs)
      : DEFAULT_WINDOW_CAPTURE_TIMEOUT_MS;

  let permissionGranted = false;
  let permissionDeniedCached = false;
  let windowCaptureUnsupportedCached = false;

  function getAndroidSdkInt() {
    if (typeof opts.getAndroidSdkIntFn === "function") {
      return Number(opts.getAndroidSdkIntFn()) || 0;
    }
    if (adapter && typeof adapter.getAndroidSdkInt === "function") {
      return Number(adapter.getAndroidSdkInt()) || 0;
    }
    return 0;
  }

  function getAccessibilityWindows() {
    if (typeof opts.getAccessibilityWindowsFn === "function") {
      return opts.getAccessibilityWindowsFn() || [];
    }
    if (adapter && typeof adapter.getAccessibilityWindows === "function") {
      return adapter.getAccessibilityWindows() || [];
    }
    return [];
  }

  function getSelfPackageName() {
    if (opts.selfPackage !== undefined) {
      return String(opts.selfPackage || "");
    }
    if (adapter && typeof adapter.getSelfPackageName === "function") {
      return String(adapter.getSelfPackageName() || "");
    }
    return "";
  }

  function encodeCapturedRaw(rawImage) {
    // Support pre-encoded mock response for Node.js tests
    if (typeof opts.encodeBitmapFn === "function") {
      const encoded = opts.encodeBitmapFn(rawImage, maxWidth, jpegQuality);
      return {
        base64: encoded.base64,
        mimeType: encoded.mimeType || "image/jpeg",
        width: encoded.width,
        height: encoded.height
      };
    }

    if (typeof rawImage.base64 === "string") {
      return {
        base64: rawImage.base64,
        mimeType: rawImage.mimeType || "image/jpeg",
        width: rawImage.width || maxWidth,
        height: rawImage.height || 0
      };
    }

    const bitmap =
      typeof rawImage.getBitmap === "function" ? rawImage.getBitmap() : rawImage;
    return encodeBitmapOpenCvFree(bitmap, maxWidth, jpegQuality);
  }

  function recycleRawSafely(rawImage) {
    if (!rawImage || typeof rawImage !== "object") {
      return;
    }
    if (typeof rawImage.recycle === "function") {
      try {
        rawImage.recycle();
      } catch (recErr) {
        // Ignore recycle error
      }
    }
    if (rawImage.bitmap && typeof rawImage.bitmap.recycle === "function") {
      try {
        rawImage.bitmap.recycle();
      } catch (bitmapRecErr) {
        // Ignore bitmap recycle error
      }
    }
  }

  function tryWindowScreenshot(token) {
    if (!enableWindowCapture || windowCaptureUnsupportedCached) {
      return { handled: false };
    }

    const sdkInt = getAndroidSdkInt();
    if (sdkInt < WINDOW_CAPTURE_MIN_SDK) {
      return { handled: false };
    }

    const windows = getAccessibilityWindows();
    const target = selectTargetApplicationWindow(windows, getSelfPackageName());
    if (!target) {
      return { handled: false };
    }

    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const takeFn =
      typeof opts.takeWindowScreenshotFn === "function"
        ? opts.takeWindowScreenshotFn
        : adapter && typeof adapter.takeScreenshotOfWindow === "function"
          ? function (winId, winOpts) {
              return adapter.takeScreenshotOfWindow(winId, winOpts);
            }
          : null;

    if (!takeFn) {
      return { handled: false };
    }

    let winRes = null;
    try {
      winRes = takeFn(target.id, { timeoutMs: windowCaptureTimeoutMs });
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }

      if (winRes && winRes.ok) {
        const rawPayload = winRes.bitmap !== undefined ? winRes.bitmap : winRes;
        const encoded = encodeCapturedRaw(rawPayload);
        return {
          handled: true,
          response: {
            ok: true,
            base64: encoded.base64,
            mimeType: encoded.mimeType,
            width: encoded.width,
            height: encoded.height,
            fallbackToUiTreeOnly: false,
            method: "accessibility_window",
            windowId: target.id,
            windowBounds: target.bounds
          }
        };
      }

      const errorCode = winRes && winRes.errorCode !== undefined ? Number(winRes.errorCode) : undefined;
      const reason = winRes && winRes.reason ? String(winRes.reason) : "";

      if (reason === "flag_secure" || errorCode === ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) {
        return {
          handled: true,
          response: {
            ok: false,
            reason: "flag_secure",
            errorCode: errorCode,
            fallbackToUiTreeOnly: true,
            method: "accessibility_window"
          }
        };
      }

      if (
        reason === "no_accessibility_access" ||
        reason === "unsupported" ||
        errorCode === ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS
      ) {
        windowCaptureUnsupportedCached = true;
      }

      return { handled: false };
    } catch (err) {
      if (err && err.isCancelledError) {
        throw err;
      }
      if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
        token.throwIfCancelled();
      }
      if (isFlagSecureError(err)) {
        return {
          handled: true,
          response: {
            ok: false,
            reason: "flag_secure",
            fallbackToUiTreeOnly: true,
            method: "accessibility_window"
          }
        };
      }
      return { handled: false };
    } finally {
      recycleRawSafely(winRes);
    }
  }

  function requestCapturePermission() {
    if (permissionGranted) {
      return true;
    }
    if (permissionDeniedCached) {
      return false;
    }

    let granted = false;
    try {
      if (typeof opts.requestPermissionFn === "function") {
        granted = Boolean(opts.requestPermissionFn());
      } else if (typeof images !== "undefined" && images && typeof images.requestScreenCapture === "function") {
        granted = Boolean(images.requestScreenCapture(false));
      } else {
        granted = false;
      }
    } catch (err) {
      granted = false;
    }

    if (granted) {
      permissionGranted = true;
    } else {
      permissionDeniedCached = true;
    }
    return granted;
  }

  function captureRaw() {
    if (typeof opts.captureRawFn === "function") {
      return opts.captureRawFn();
    }
    if (typeof images !== "undefined" && images && typeof images.captureScreen === "function") {
      return images.captureScreen();
    }
    return null;
  }

  function isFlagSecureError(err) {
    const msg = String((err && err.message) || err || "").toLowerCase();
    return msg.indexOf("flag_secure") !== -1 || msg.indexOf("secure") !== -1;
  }

  function captureScreenBase64(callOpts) {
    const cOpts = callOpts || {};
    const token = cOpts.token || cOpts.cancellationToken || null;
    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const winAttempt = tryWindowScreenshot(token);
    if (winAttempt.handled) {
      return winAttempt.response;
    }

    if (permissionDeniedCached) {
      return {
        ok: false,
        reason: "permission_denied_cached",
        fallbackToUiTreeOnly: true
      };
    }

    if (!requestCapturePermission()) {
      return {
        ok: false,
        reason: "permission_denied",
        fallbackToUiTreeOnly: true
      };
    }

    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    let overlayHidden = false;
    let rawImage = null;

    try {
      if (overlayController && typeof overlayController.setVisible === "function") {
        overlayController.setVisible(false);
        overlayHidden = true;
        if (hideDelayMs > 0 && adapter && typeof adapter.sleep === "function") {
          adapter.sleep(hideDelayMs);
        }
      }

      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }

      rawImage = captureRaw();
      if (!rawImage) {
        return {
          ok: false,
          reason: "capture_returned_null",
          fallbackToUiTreeOnly: true
        };
      }

      const encoded = encodeCapturedRaw(rawImage);
      return {
        ok: true,
        base64: encoded.base64,
        mimeType: encoded.mimeType,
        width: encoded.width,
        height: encoded.height,
        fallbackToUiTreeOnly: false,
        method: "media_projection"
      };
    } catch (err) {
      if (err && err.isCancelledError) {
        throw err;
      }
      if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
        token.throwIfCancelled();
      }
      return {
        ok: false,
        reason: isFlagSecureError(err) ? "flag_secure" : "capture_failed",
        error: (err && err.message) || String(err),
        fallbackToUiTreeOnly: true
      };
    } finally {
      recycleRawSafely(rawImage);
      if (overlayHidden && overlayController && typeof overlayController.setVisible === "function") {
        try {
          overlayController.setVisible(true);
        } catch (visErr) {
          // Ignore restore error
        }
      }
    }
  }

  function resetPermissionCache() {
    permissionGranted = false;
    permissionDeniedCached = false;
    windowCaptureUnsupportedCached = false;
  }

  return {
    captureScreenBase64: captureScreenBase64,
    resetPermissionCache: resetPermissionCache,
    isPermissionDeniedCached: function () {
      return permissionDeniedCached;
    }
  };
}

module.exports = {
  DEFAULT_MAX_WIDTH: DEFAULT_MAX_WIDTH,
  DEFAULT_JPEG_QUALITY: DEFAULT_JPEG_QUALITY,
  DEFAULT_MIN_OPAQUE_AREA_RATIO: DEFAULT_MIN_OPAQUE_AREA_RATIO,
  WINDOW_CAPTURE_MIN_SDK: WINDOW_CAPTURE_MIN_SDK,
  selectTargetApplicationWindow: selectTargetApplicationWindow,
  evaluateVisionFallback: evaluateVisionFallback,
  shouldUseVisionFallback: shouldUseVisionFallback,
  createVisionCapture: createVisionCapture
};
