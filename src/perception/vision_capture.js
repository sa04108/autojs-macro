"use strict";

/**
 * On-demand Vision Capture (OpenCV-free)
 * - Requests MediaProjection permission only on demand and caches denial per session
 * - Hides floating overlay (View.INVISIBLE) before capture and ALWAYS restores in finally
 * - Scales & JPEG-compresses via Android Bitmap.createScaledBitmap + ByteArrayOutputStream
 * - Automatically falls back to UI-tree-only mode on FLAG_SECURE or permission denial
 */

const DEFAULT_MAX_WIDTH = 720;
const DEFAULT_JPEG_QUALITY = 75;

function shouldUseVisionFallback(screenDump, options) {
  const opts = options || {};
  if (opts.forceVision) {
    return true;
  }
  if (!screenDump || typeof screenDump !== "object") {
    return true;
  }
  const nodes = Array.isArray(screenDump.nodes) ? screenDump.nodes : [];
  if (nodes.length === 0) {
    return true;
  }

  let labeledCount = 0;
  let canvasLikeCount = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!n) {
      continue;
    }
    if ((n.text && n.text.trim()) || (n.desc && n.desc.trim())) {
      labeledCount += 1;
    }
    const cls = String(n.className || "").toLowerCase();
    if (
      cls.indexOf("surfaceview") !== -1 ||
      cls.indexOf("textureview") !== -1 ||
      cls.indexOf("flutterview") !== -1 ||
      cls.indexOf("canvas") !== -1
    ) {
      canvasLikeCount += 1;
    }
  }

  if (labeledCount === 0) {
    return true;
  }
  if (canvasLikeCount > 0 && labeledCount <= 1) {
    return true;
  }
  return false;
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

  let permissionGranted = false;
  let permissionDeniedCached = false;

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

      // Support pre-encoded mock response for Node.js tests
      if (typeof opts.encodeBitmapFn === "function") {
        const encoded = opts.encodeBitmapFn(rawImage, maxWidth, jpegQuality);
        return {
          ok: true,
          base64: encoded.base64,
          mimeType: encoded.mimeType || "image/jpeg",
          width: encoded.width,
          height: encoded.height,
          fallbackToUiTreeOnly: false
        };
      }

      if (typeof rawImage.base64 === "string") {
        return {
          ok: true,
          base64: rawImage.base64,
          mimeType: rawImage.mimeType || "image/jpeg",
          width: rawImage.width || maxWidth,
          height: rawImage.height || 0,
          fallbackToUiTreeOnly: false
        };
      }

      const bitmap =
        typeof rawImage.getBitmap === "function" ? rawImage.getBitmap() : rawImage;
      const encodedNative = encodeBitmapOpenCvFree(bitmap, maxWidth, jpegQuality);
      return {
        ok: true,
        base64: encodedNative.base64,
        mimeType: encodedNative.mimeType,
        width: encodedNative.width,
        height: encodedNative.height,
        fallbackToUiTreeOnly: false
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
      if (rawImage && typeof rawImage.recycle === "function") {
        try {
          rawImage.recycle();
        } catch (recErr) {
          // Ignore recycle error
        }
      }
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
  shouldUseVisionFallback: shouldUseVisionFallback,
  createVisionCapture: createVisionCapture
};
