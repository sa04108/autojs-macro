"use strict";

/**
 * AutoJs6 Host Adapter
 * Wraps AutoJs6 / Android Rhino globals behind an injectable interface so
 * core modules can be unit-tested on Node.js without runtime globals.
 */

function isAutoJsRuntime() {
  return (
    typeof engines !== "undefined" &&
    typeof storages !== "undefined" &&
    typeof context !== "undefined"
  );
}

function javaListToArray(list) {
  if (!list) {
    return [];
  }
  if (Array.isArray(list)) {
    return list.slice();
  }
  const result = [];
  if (typeof list.size === "function" && typeof list.get === "function") {
    const len = list.size();
    for (let i = 0; i < len; i += 1) {
      result.push(list.get(i));
    }
    return result;
  }
  if (typeof list.length === "number") {
    for (let j = 0; j < list.length; j += 1) {
      result.push(list[j]);
    }
  }
  return result;
}

function createMemoryStorage() {
  const store = {};
  return {
    get: function (key, defaultValue) {
      if (Object.prototype.hasOwnProperty.call(store, key)) {
        return store[key];
      }
      return defaultValue;
    },
    put: function (key, value) {
      store[key] = value;
    },
    remove: function (key) {
      delete store[key];
    },
    contains: function (key) {
      return Object.prototype.hasOwnProperty.call(store, key);
    },
    clear: function () {
      const keys = Object.keys(store);
      for (let i = 0; i < keys.length; i += 1) {
        delete store[keys[i]];
      }
    }
  };
}

function resolveProjectFilePath(filePath) {
  const raw = String(filePath || "").trim();
  if (!raw) {
    return "";
  }
  if (raw.charAt(0) === "/") {
    return raw;
  }
  let cwd = "";
  try {
    if (typeof engines !== "undefined" && engines && typeof engines.myEngine === "function") {
      const eng = engines.myEngine();
      if (eng && typeof eng.cwd === "function") {
        cwd = String(eng.cwd() || "").trim();
      }
    }
  } catch (err) {
    cwd = "";
  }
  if (!cwd && typeof files !== "undefined" && files && typeof files.cwd === "function") {
    try {
      cwd = String(files.cwd() || "").trim();
    } catch (err2) {
      cwd = "";
    }
  }
  if (cwd) {
    if (typeof files !== "undefined" && files && typeof files.join === "function") {
      try {
        return String(files.join(cwd, raw));
      } catch (err3) {
        // Fall through to simple join
      }
    }
    return cwd.replace(/\/+$/, "") + "/" + raw.replace(/^\/+/, "");
  }
  if (typeof files !== "undefined" && files && typeof files.path === "function") {
    try {
      return String(files.path(raw) || raw);
    } catch (err4) {
      return raw;
    }
  }
  return raw;
}

function createAutoJsAdapter(overrides) {
  const memoryStorages = {};

  const adapter = {
    isAutoJsRuntime: isAutoJsRuntime,

    // --- Context / App ---
    getSelfPackageName: function () {
      if (typeof context !== "undefined" && context && typeof context.getPackageName === "function") {
        return String(context.getPackageName());
      }
      return "io.github.sa04108.autojsmacro";
    },

    getCurrentPackage: function () {
      if (typeof currentPackage === "function") {
        return String(currentPackage() || "");
      }
      return "";
    },

    getCurrentActivity: function () {
      if (typeof currentActivity === "function") {
        return String(currentActivity() || "");
      }
      return "";
    },

    launchPackage: function (packageName) {
      if (typeof app !== "undefined" && app && typeof app.launchPackage === "function") {
        return Boolean(app.launchPackage(packageName));
      }
      return false;
    },

    launchApp: function (appName) {
      if (typeof app !== "undefined" && app && typeof app.launchApp === "function") {
        return Boolean(app.launchApp(appName));
      }
      return false;
    },

    // --- Accessibility / UI Tree ---
    getAndroidSdkInt: function () {
      try {
        if (
          typeof android !== "undefined" &&
          android &&
          android.os &&
          android.os.Build &&
          android.os.Build.VERSION &&
          android.os.Build.VERSION.SDK_INT !== undefined
        ) {
          return Number(android.os.Build.VERSION.SDK_INT) || 0;
        }
      } catch (err) {
        return 0;
      }
      return 0;
    },

    getAccessibilityWindows: function () {
      if (typeof auto !== "undefined" && auto) {
        if (auto.service && typeof auto.service.getWindows === "function") {
          try {
            const serviceWins = javaListToArray(auto.service.getWindows());
            if (serviceWins.length > 0) {
              return serviceWins;
            }
          } catch (err) {
            // Fall back to auto.windows
          }
        }
        if (auto.windows) {
          const wins = javaListToArray(auto.windows);
          if (wins.length > 0) {
            return wins;
          }
        }
      }
      return [];
    },

    takeScreenshotOfWindow: function (windowId, options) {
      const opts = options || {};
      const timeoutMs =
        typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? Math.floor(opts.timeoutMs) : 3000;
      const sdkInt = adapter.getAndroidSdkInt();

      if (
        sdkInt < 34 ||
        typeof auto === "undefined" ||
        !auto ||
        !auto.service ||
        typeof auto.service.takeScreenshotOfWindow !== "function" ||
        typeof android === "undefined" ||
        !android.accessibilityservice ||
        !android.accessibilityservice.AccessibilityService ||
        !android.accessibilityservice.AccessibilityService.TakeScreenshotCallback ||
        !android.graphics ||
        !android.graphics.Bitmap ||
        typeof java === "undefined" ||
        !java.util ||
        !java.util.concurrent ||
        !java.util.concurrent.CountDownLatch
      ) {
        return { ok: false, errorCode: -1, reason: "unsupported" };
      }

      if (typeof windowId !== "number" || !isFinite(windowId) || windowId < 0) {
        return { ok: false, errorCode: -1, reason: "invalid_window_id" };
      }

      const AccessibilityService = android.accessibilityservice.AccessibilityService;
      const secureErrorCode =
        AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW !== undefined
          ? Number(AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW)
          : 6;
      const noAccessErrorCode =
        AccessibilityService.ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS !== undefined
          ? Number(AccessibilityService.ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS)
          : 2;

      const latch = new java.util.concurrent.CountDownLatch(1);
      let timedOut = false;
      let outcome = { ok: false, errorCode: -1, reason: "window_capture_failed" };

      const executor = new java.util.concurrent.Executor({
        execute: function (runnable) {
          runnable.run();
        }
      });

      const callback = new AccessibilityService.TakeScreenshotCallback({
        onSuccess: function (screenshotResult) {
          let hardwareBuffer = null;
          let wrapped = null;
          try {
            hardwareBuffer =
              screenshotResult && typeof screenshotResult.getHardwareBuffer === "function"
                ? screenshotResult.getHardwareBuffer()
                : null;
            if (timedOut) {
              return;
            }
            const colorSpace =
              screenshotResult && typeof screenshotResult.getColorSpace === "function"
                ? screenshotResult.getColorSpace()
                : null;
            if (!hardwareBuffer) {
              outcome = { ok: false, errorCode: -3, reason: "bitmap_copy_failed" };
              return;
            }
            wrapped = android.graphics.Bitmap.wrapHardwareBuffer(hardwareBuffer, colorSpace);
            if (!wrapped) {
              outcome = { ok: false, errorCode: -3, reason: "bitmap_copy_failed" };
              return;
            }
            const softBitmap = wrapped.copy(android.graphics.Bitmap.Config.ARGB_8888, false);
            if (!softBitmap) {
              outcome = { ok: false, errorCode: -3, reason: "bitmap_copy_failed" };
              return;
            }
            outcome = { ok: true, bitmap: softBitmap };
          } catch (err) {
            outcome = {
              ok: false,
              errorCode: -3,
              reason: "bitmap_copy_failed",
              error: (err && err.message) || String(err)
            };
          } finally {
            if (wrapped && typeof wrapped.recycle === "function") {
              try {
                wrapped.recycle();
              } catch (recErr) {
                // Ignore recycle error
              }
            }
            if (hardwareBuffer && typeof hardwareBuffer.close === "function") {
              try {
                hardwareBuffer.close();
              } catch (closeErr) {
                // Ignore HardwareBuffer close error
              }
            }
            latch.countDown();
          }
        },
        onFailure: function (errorCode) {
          const code = Number(errorCode);
          let reason = "window_capture_failed";
          if (code === secureErrorCode) {
            reason = "flag_secure";
          } else if (code === noAccessErrorCode) {
            reason = "no_accessibility_access";
          }
          outcome = { ok: false, errorCode: code, reason: reason };
          latch.countDown();
        }
      });

      try {
        auto.service.takeScreenshotOfWindow(Math.floor(windowId), executor, callback);
        const completed = latch["await"](timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS);
        if (!completed) {
          timedOut = true;
          if (outcome.ok && outcome.bitmap && typeof outcome.bitmap.recycle === "function") {
            try {
              outcome.bitmap.recycle();
            } catch (lateRecErr) {
              // Ignore late bitmap recycle error
            }
          }
          return { ok: false, errorCode: -2, reason: "timeout" };
        }
        return outcome;
      } catch (err2) {
        return {
          ok: false,
          errorCode: -1,
          reason: "window_capture_failed",
          error: (err2 && err2.message) || String(err2)
        };
      }
    },

    getWindows: function () {
      if (typeof auto !== "undefined" && auto) {
        if (auto.windowRoots) {
          const roots = javaListToArray(auto.windowRoots);
          if (roots.length > 0) {
            return roots;
          }
        }
        if (auto.windows) {
          const wins = javaListToArray(auto.windows);
          if (wins.length > 0) {
            return wins;
          }
        }
        if (auto.service && typeof auto.service.getWindows === "function") {
          return javaListToArray(auto.service.getWindows());
        }
      }
      return [];
    },

    getRootNode: function () {
      if (typeof auto !== "undefined" && auto) {
        if (auto.rootInActiveWindow) {
          return auto.rootInActiveWindow;
        }
        if (auto.root) {
          return auto.root;
        }
        if (auto.service && typeof auto.service.getRootInActiveWindow === "function") {
          try {
            return auto.service.getRootInActiveWindow();
          } catch (err) {
            return null;
          }
        }
      }
      return null;
    },

    startAccessibilityEventListener: function (onEvent) {
      if (typeof onEvent !== "function") {
        return null;
      }

      const eventNames = [
        "VIEW_CLICKED",
        "VIEW_LONG_CLICKED",
        "VIEW_TEXT_CHANGED",
        "VIEW_SCROLLED",
        "WINDOW_STATE_CHANGED"
      ];

      function makeDispatchHandler(eventName) {
        return function (rawEvent) {
          try {
            onEvent(rawEvent, eventName);
          } catch (err) {
            // Isolate listener errors from AutoJs6 accessibility callback thread
          }
        };
      }

      if (typeof auto !== "undefined" && auto && typeof auto.registerEvent === "function") {
        const registered = [];
        for (let i = 0; i < eventNames.length; i += 1) {
          const name = eventNames[i];
          const handler = makeDispatchHandler(name);
          const candidates = [name, name.toLowerCase()];
          for (let c = 0; c < candidates.length; c += 1) {
            const candidateName = candidates[c];
            try {
              const handle = auto.registerEvent(candidateName, handler);
              registered.push({ name: candidateName, handle: handle, listener: handler });
              break;
            } catch (err) {
              // Try lowercase fallback or continue registering remaining event types
            }
          }
        }
        if (registered.length > 0) {
          return {
            type: "auto_register",
            entries: registered
          };
        }
      }

      if (typeof events !== "undefined" && events && typeof events.on === "function") {
        try {
          if (typeof events.observeAccessibility === "function") {
            events.observeAccessibility();
          }
          const entries = [];
          for (let j = 0; j < eventNames.length; j += 1) {
            const evtName = eventNames[j];
            const listener = makeDispatchHandler(evtName);
            events.on(evtName, listener);
            entries.push({ name: evtName, listener: listener });
          }
          return {
            type: "events_on",
            entries: entries
          };
        } catch (err2) {
          return null;
        }
      }

      return null;
    },

    stopAccessibilityEventListener: function (subscription) {
      if (!subscription) {
        return false;
      }
      if (typeof subscription === "function") {
        try {
          subscription();
          return true;
        } catch (err) {
          return false;
        }
      }
      if (subscription.type === "auto_register") {
        let removedAny = false;
        const entries = Array.isArray(subscription.entries) ? subscription.entries : [];
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i];
          try {
            if (typeof auto !== "undefined" && auto && typeof auto.removeEvent === "function") {
              auto.removeEvent(entry.name);
              removedAny = true;
            } else if (typeof auto !== "undefined" && auto && typeof auto.unregisterEvent === "function") {
              auto.unregisterEvent(entry.handle || entry.listener);
              removedAny = true;
            } else if (entry.handle && typeof entry.handle.unregister === "function") {
              entry.handle.unregister();
              removedAny = true;
            }
          } catch (err2) {
            // Ignore individual unregister error
          }
        }
        return removedAny;
      }
      if (subscription.type === "events_on" && typeof events !== "undefined" && events) {
        let removedAny2 = false;
        const entries2 = Array.isArray(subscription.entries) ? subscription.entries : [];
        for (let j = 0; j < entries2.length; j += 1) {
          const entry2 = entries2[j];
          try {
            if (typeof events.removeListener === "function") {
              events.removeListener(entry2.name, entry2.listener);
              removedAny2 = true;
            } else if (typeof events.off === "function") {
              events.off(entry2.name, entry2.listener);
              removedAny2 = true;
            }
          } catch (err3) {
            // Ignore individual listener removal error
          }
        }
        return removedAny2;
      }
      return false;
    },

    // --- Actions / Gestures ---
    clickCoord: function (x, y) {
      if (typeof click === "function") {
        return Boolean(click(Math.round(x), Math.round(y)));
      }
      return false;
    },

    longClickCoord: function (x, y, durationMs) {
      const rx = Math.round(x);
      const ry = Math.round(y);
      const dur = typeof durationMs === "number" && durationMs > 0 ? Math.round(durationMs) : 650;
      if (typeof press === "function") {
        return Boolean(press(rx, ry, dur));
      }
      if (typeof longClick === "function") {
        return Boolean(longClick(rx, ry));
      }
      if (typeof click === "function") {
        return Boolean(click(rx, ry));
      }
      return false;
    },

    swipe: function (x1, y1, x2, y2, durationMs) {
      if (typeof swipe === "function") {
        return Boolean(
          swipe(
            Math.round(x1),
            Math.round(y1),
            Math.round(x2),
            Math.round(y2),
            durationMs || 300
          )
        );
      }
      return false;
    },

    back: function () {
      if (typeof back === "function") {
        return Boolean(back());
      }
      return false;
    },

    // --- Soft keyboard (IME) window ---
    getInputMethodWindowRoots: function () {
      const TYPE_INPUT_METHOD = 2; // AccessibilityWindowInfo.TYPE_INPUT_METHOD
      const wins = adapter.getAccessibilityWindows();
      const roots = [];
      for (let i = 0; i < wins.length; i += 1) {
        const w = wins[i];
        if (!w) {
          continue;
        }
        try {
          const type = typeof w.getType === "function" ? Number(w.getType()) : Number(w.type);
          if (type !== TYPE_INPUT_METHOD) {
            continue;
          }
          const root = typeof w.getRoot === "function" ? w.getRoot() : w.root;
          if (root) {
            roots.push(root);
          }
        } catch (err) {
          // Skip windows that disappear mid-enumeration
        }
      }
      return roots;
    },

    // --- Z-order window hit-testing (floating overlay, windowed panel, fullscreen app, IME, system UI) ---
    hitTestWindowAtPoint: function (x, y) {
      const px = Number(x);
      const py = Number(y);
      if (isNaN(px) || isNaN(py)) {
        return null;
      }
      const wins = adapter.getAccessibilityWindows();
      if (!Array.isArray(wins) || wins.length === 0) {
        return null;
      }

      const PLATE_MARKER = "__autojs_macro_touch_plate__";

      function readWinBounds(w, root) {
        try {
          if (typeof w.getBoundsInScreen === "function" && typeof android !== "undefined" && android.graphics && android.graphics.Rect) {
            const rect = new android.graphics.Rect();
            w.getBoundsInScreen(rect);
            const arr = [Number(rect.left) || 0, Number(rect.top) || 0, Number(rect.right) || 0, Number(rect.bottom) || 0];
            if (arr[2] > arr[0] && arr[3] > arr[1]) {
              return arr;
            }
          }
        } catch (err) {
          // Fall through
        }
        const rawB = w.bounds || (root && (typeof root.bounds === "function" ? root.bounds() : root.bounds));
        if (Array.isArray(rawB) && rawB.length >= 4) {
          const arr2 = [Number(rawB[0]) || 0, Number(rawB[1]) || 0, Number(rawB[2]) || 0, Number(rawB[3]) || 0];
          if (arr2[2] > arr2[0] && arr2[3] > arr2[1]) {
            return arr2;
          }
        } else if (rawB && typeof rawB === "object") {
          const arr3 = [Number(rawB.left) || 0, Number(rawB.top) || 0, Number(rawB.right) || 0, Number(rawB.bottom) || 0];
          if (arr3[2] > arr3[0] && arr3[3] > arr3[1]) {
            return arr3;
          }
        }
        try {
          if (root && typeof root.getBoundsInScreen === "function" && typeof android !== "undefined" && android.graphics && android.graphics.Rect) {
            const rect2 = new android.graphics.Rect();
            root.getBoundsInScreen(rect2);
            const arr4 = [Number(rect2.left) || 0, Number(rect2.top) || 0, Number(rect2.right) || 0, Number(rect2.bottom) || 0];
            if (arr4[2] > arr4[0] && arr4[3] > arr4[1]) {
              return arr4;
            }
          }
        } catch (err2) {
          // Ignore
        }
        return null;
      }

      function readRootDesc(root) {
        if (!root || typeof root !== "object") {
          return "";
        }
        try {
          if (typeof root.getContentDescription === "function") {
            const d = root.getContentDescription();
            if (d !== null && d !== undefined) {
              return String(d);
            }
          }
          if (typeof root.desc === "function") {
            const d2 = root.desc();
            if (d2 !== null && d2 !== undefined) {
              return String(d2);
            }
          }
          if (typeof root.contentDescription === "string") {
            return root.contentDescription;
          }
          if (typeof root.desc === "string") {
            return root.desc;
          }
        } catch (err) {
          return "";
        }
        return "";
      }

      function readWinPkg(w, root) {
        try {
          if (typeof w.packageName === "string" && w.packageName.trim()) {
            return w.packageName.trim();
          }
          if (root) {
            if (typeof root.getPackageName === "function") {
              const p = root.getPackageName();
              if (p) {
                return String(p).trim();
              }
            }
            if (typeof root.packageName === "function") {
              const p2 = root.packageName();
              if (p2) {
                return String(p2).trim();
              }
            }
            if (typeof root.packageName === "string" && root.packageName.trim()) {
              return root.packageName.trim();
            }
          }
        } catch (err) {
          return "";
        }
        return "";
      }

      const hits = [];
      for (let i = 0; i < wins.length; i += 1) {
        const w = wins[i];
        if (!w) {
          continue;
        }
        try {
          const root = typeof w.getRoot === "function" ? w.getRoot() : w.root || null;
          if (readRootDesc(root) === PLATE_MARKER) {
            continue;
          }
          const bounds = readWinBounds(w, root);
          if (!bounds) {
            continue;
          }
          if (px < bounds[0] || px > bounds[2] || py < bounds[1] || py > bounds[3]) {
            continue;
          }
          const layer =
            typeof w.getLayer === "function"
              ? Number(w.getLayer()) || 0
              : Number(w.layer) || 0;
          const type =
            typeof w.getType === "function"
              ? Number(w.getType()) || 1
              : Number(w.type) || 1;
          const titleRaw =
            typeof w.getTitle === "function" ? w.getTitle() : w.title;
          const pkg = readWinPkg(w, root);
          const area = (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
          hits.push({
            packageName: pkg,
            type: type,
            layer: layer,
            bounds: bounds,
            title: titleRaw ? String(titleRaw) : "",
            area: area
          });
        } catch (winErr) {
          // Skip transient windows
        }
      }

      if (hits.length === 0) {
        return null;
      }

      hits.sort(function (a, b) {
        if (b.layer !== a.layer) {
          return b.layer - a.layer;
        }
        // Prefer overlays/IME/system over base app when layers tie, then smaller enclosing window
        if ((b.type !== 1) !== (a.type !== 1)) {
          return b.type !== 1 ? 1 : -1;
        }
        return a.area - b.area;
      });

      const top = hits[0];
      return {
        packageName: top.packageName,
        type: top.type,
        layer: top.layer,
        bounds: top.bounds,
        title: top.title
      };
    },

    // --- Outside touch watcher (user input detection without blocking touches) ---
    startOutsideTouchWatcher: function (onTouch) {
      if (typeof onTouch !== "function") {
        return null;
      }
      if (
        typeof android === "undefined" ||
        !android ||
        typeof context === "undefined" ||
        !context ||
        typeof java === "undefined"
      ) {
        return null;
      }
      const handle = { view: null, wm: null, removed: false };
      try {
        const WindowManager = android.view.WindowManager;
        const LayoutParams = WindowManager.LayoutParams;
        const MotionEvent = android.view.MotionEvent;
        const sdkInt = adapter.getAndroidSdkInt();
        const windowType =
          sdkInt >= 26 ? LayoutParams.TYPE_APPLICATION_OVERLAY : LayoutParams.TYPE_PHONE;
        const flags =
          LayoutParams.FLAG_NOT_FOCUSABLE |
          LayoutParams.FLAG_NOT_TOUCH_MODAL |
          LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH |
          LayoutParams.FLAG_LAYOUT_NO_LIMITS;
        const mainHandler = new android.os.Handler(android.os.Looper.getMainLooper());
        mainHandler.post(
          new java.lang.Runnable({
            run: function () {
              if (handle.removed) {
                return;
              }
              try {
                const wm = context.getSystemService(android.content.Context.WINDOW_SERVICE);
                const view = new android.view.View(context);
                view.setOnTouchListener(
                  new android.view.View.OnTouchListener({
                    onTouch: function (v, ev) {
                      try {
                        if (ev.getActionMasked() === MotionEvent.ACTION_OUTSIDE) {
                          onTouch({
                            x: Number(ev.getRawX()) || 0,
                            y: Number(ev.getRawY()) || 0,
                            at: Date.now()
                          });
                        }
                      } catch (cbErr) {
                        // Isolate consumer errors from the UI thread
                      }
                      return false;
                    }
                  })
                );
                const lp = new LayoutParams(1, 1, windowType, flags, android.graphics.PixelFormat.TRANSLUCENT);
                lp.gravity = android.view.Gravity.TOP | android.view.Gravity.LEFT;
                lp.x = 0;
                lp.y = 0;
                lp.alpha = 0;
                wm.addView(view, lp);
                handle.view = view;
                handle.wm = wm;
              } catch (addErr) {
                handle.removed = true;
              }
            }
          })
        );
        handle.mainHandler = mainHandler;
        return handle;
      } catch (err) {
        return null;
      }
    },

    stopOutsideTouchWatcher: function (handle) {
      if (!handle || handle.removed) {
        return false;
      }
      handle.removed = true;
      const removeNow = function () {
        try {
          if (handle.wm && handle.view) {
            handle.wm.removeView(handle.view);
          }
        } catch (err) {
          // Ignore remove errors (window already gone)
        }
        handle.view = null;
        handle.wm = null;
      };
      try {
        if (handle.mainHandler) {
          handle.mainHandler.post(new java.lang.Runnable({ run: removeNow }));
          return true;
        }
      } catch (postErr) {
        // Fall through to direct removal
      }
      removeNow();
      return true;
    },

    // --- Transparent touch capture plate (FRep2 Simple-mode / Clickmate pattern) ---
    // Captures raw touch/swipe coordinates without ADB/root, notifies onGesture BEFORE replaying
    // so the pre-tap UI tree is intact, hides the plate briefly, replays via Accessibility gesture,
    // and restores the plate. Never blocks the UI thread.
    startTouchCapturePlate: function (onGesture, options) {
      if (typeof onGesture !== "function") {
        return null;
      }
      if (
        typeof android === "undefined" ||
        !android ||
        typeof context === "undefined" ||
        !context ||
        typeof java === "undefined"
      ) {
        return null;
      }
      const opts = options || {};
      const getExcludeRects =
        typeof opts.getExcludeRects === "function" ? opts.getExcludeRects : null;
      const hideDelayMs =
        typeof opts.hideDelayMs === "number" && opts.hideDelayMs >= 0 ? opts.hideDelayMs : 45;
      const restoreDelayMs =
        typeof opts.restoreDelayMs === "number" && opts.restoreDelayMs >= 0
          ? opts.restoreDelayMs
          : 60;
      const swipeThresholdPx =
        typeof opts.swipeThresholdPx === "number" && opts.swipeThresholdPx > 0
          ? opts.swipeThresholdPx
          : 24;
      const longPressMs =
        typeof opts.longPressMs === "number" && opts.longPressMs > 0 ? opts.longPressMs : 500;

      const handle = {
        view: null,
        wm: null,
        mainHandler: null,
        removed: false,
        active: true,
        replaying: false
      };

      function isPointInExcludeRects(px, py) {
        if (!getExcludeRects) {
          return false;
        }
        try {
          const rects = getExcludeRects();
          if (!Array.isArray(rects)) {
            return false;
          }
          for (let i = 0; i < rects.length; i += 1) {
            const r = rects[i];
            if (
              Array.isArray(r) &&
              r.length >= 4 &&
              px >= Number(r[0]) &&
              py >= Number(r[1]) &&
              px <= Number(r[2]) &&
              py <= Number(r[3])
            ) {
              return true;
            }
          }
        } catch (err) {
          return false;
        }
        return false;
      }

      try {
        const WindowManager = android.view.WindowManager;
        const LayoutParams = WindowManager.LayoutParams;
        const MotionEvent = android.view.MotionEvent;
        const View = android.view.View;
        const sdkInt = adapter.getAndroidSdkInt();
        const windowType =
          sdkInt >= 26 ? LayoutParams.TYPE_APPLICATION_OVERLAY : LayoutParams.TYPE_PHONE;
        const flags =
          LayoutParams.FLAG_NOT_FOCUSABLE |
          LayoutParams.FLAG_NOT_TOUCH_MODAL |
          LayoutParams.FLAG_LAYOUT_IN_SCREEN |
          LayoutParams.FLAG_LAYOUT_NO_LIMITS;

        const mainHandler = new android.os.Handler(android.os.Looper.getMainLooper());
        handle.mainHandler = mainHandler;

        let stroke = null;

        mainHandler.post(
          new java.lang.Runnable({
            run: function () {
              if (handle.removed) {
                return;
              }
              try {
                const wm = context.getSystemService(android.content.Context.WINDOW_SERVICE);
                const view = new View(context);
                try {
                  view.setContentDescription("__autojs_macro_touch_plate__");
                } catch (descErr) {
                  // Ignore contentDescription error
                }

                // Subtle red border so user clearly sees recording plate is active
                try {
                  if (android.graphics && android.graphics.drawable && android.graphics.drawable.GradientDrawable) {
                    const bg = new android.graphics.drawable.GradientDrawable();
                    bg.setColor(android.graphics.Color.TRANSPARENT);
                    const density =
                      context.getResources && context.getResources().getDisplayMetrics
                        ? Number(context.getResources().getDisplayMetrics().density) || 3
                        : 3;
                    bg.setStroke(Math.max(4, Math.round(2.5 * density)), android.graphics.Color.parseColor("#66EF4444"));
                    view.setBackground(bg);
                  }
                } catch (bgErr) {
                  // Ignore border styling failure
                }

                view.setOnTouchListener(
                  new View.OnTouchListener({
                    onTouch: function (v, ev) {
                      if (handle.removed || !handle.active || handle.replaying) {
                        return false;
                      }
                      try {
                        const action = ev.getActionMasked();
                        const rx = Math.round(Number(ev.getRawX()) || 0);
                        const ry = Math.round(Number(ev.getRawY()) || 0);
                        const nowMs = Date.now();

                        if (action === MotionEvent.ACTION_DOWN) {
                          stroke = {
                            startX: rx,
                            startY: ry,
                            endX: rx,
                            endY: ry,
                            startAt: nowMs
                          };
                          return true;
                        }
                        if (action === MotionEvent.ACTION_MOVE) {
                          if (stroke) {
                            stroke.endX = rx;
                            stroke.endY = ry;
                          }
                          return true;
                        }
                        if (action === MotionEvent.ACTION_UP || action === MotionEvent.ACTION_CANCEL) {
                          const s = stroke;
                          stroke = null;
                          if (!s || action === MotionEvent.ACTION_CANCEL) {
                            return true;
                          }
                          s.endX = rx;
                          s.endY = ry;

                          const dur = Math.max(20, nowMs - s.startAt);
                          const dx = s.endX - s.startX;
                          const dy = s.endY - s.startY;
                          const dist = Math.sqrt(dx * dx + dy * dy);
                          const excluded =
                            isPointInExcludeRects(s.startX, s.startY) ||
                            isPointInExcludeRects(s.endX, s.endY);

                          let gesture;
                          if (dist >= swipeThresholdPx) {
                            const dir =
                              Math.abs(dy) >= Math.abs(dx)
                                ? dy < 0
                                  ? "up"
                                  : "down"
                                : dx < 0
                                  ? "left"
                                  : "right";
                            gesture = {
                              type: "swipe",
                              from: [s.startX, s.startY],
                              to: [s.endX, s.endY],
                              direction: dir,
                              durationMs: Math.min(2000, Math.max(120, dur)),
                              timestamp: s.startAt
                            };
                          } else if (dur >= longPressMs) {
                            gesture = {
                              type: "long_tap",
                              x: s.endX,
                              y: s.endY,
                              durationMs: Math.min(2000, dur),
                              timestamp: s.startAt
                            };
                          } else {
                            gesture = {
                              type: "tap",
                              x: s.endX,
                              y: s.endY,
                              durationMs: dur,
                              timestamp: s.startAt
                            };
                          }

                          handle.replaying = true;
                          try {
                            view.setVisibility(View.GONE);
                          } catch (hideErr) {
                            // Ignore hide error
                          }

                          const runReplay = function () {
                            try {
                              // Wait until WindowManager hides the capture plate so Z-order window
                              // hit-testing sees the real underlying app / floating dock / panel.
                              if (hideDelayMs > 0) {
                                adapter.sleep(hideDelayMs);
                              }
                              const stillExcluded =
                                excluded ||
                                isPointInExcludeRects(s.startX, s.startY) ||
                                isPointInExcludeRects(s.endX, s.endY);
                              if (!stillExcluded) {
                                try {
                                  if (typeof adapter.hitTestWindowAtPoint === "function") {
                                    const primaryX = gesture.type === "swipe" ? s.startX : gesture.x;
                                    const primaryY = gesture.type === "swipe" ? s.startY : gesture.y;
                                    gesture.hitWindow = adapter.hitTestWindowAtPoint(primaryX, primaryY);
                                    const secondaryX = gesture.type === "swipe" ? s.endX : s.startX;
                                    const secondaryY = gesture.type === "swipe" ? s.endY : s.startY;
                                    if (secondaryX !== primaryX || secondaryY !== primaryY) {
                                      gesture.secondaryHitWindow = adapter.hitTestWindowAtPoint(
                                        secondaryX,
                                        secondaryY
                                      );
                                    }
                                  }
                                } catch (hitErr) {
                                  gesture.hitWindow = null;
                                  gesture.secondaryHitWindow = null;
                                }
                                try {
                                  onGesture(gesture);
                                } catch (cbErr) {
                                  // Isolate recorder errors so user touch still replays
                                }
                              }
                              if (gesture.type === "swipe") {
                                adapter.swipe(
                                  gesture.from[0],
                                  gesture.from[1],
                                  gesture.to[0],
                                  gesture.to[1],
                                  gesture.durationMs
                                );
                              } else if (gesture.type === "long_tap") {
                                adapter.longClickCoord(gesture.x, gesture.y, gesture.durationMs);
                              } else {
                                adapter.clickCoord(gesture.x, gesture.y);
                              }
                              if (restoreDelayMs > 0) {
                                adapter.sleep(restoreDelayMs);
                              }
                            } catch (replayErr) {
                              // Ignore replay errors
                            } finally {
                              mainHandler.post(
                                new java.lang.Runnable({
                                  run: function () {
                                    handle.replaying = false;
                                    if (!handle.removed && handle.view) {
                                      try {
                                        handle.view.setVisibility(
                                          handle.active ? View.VISIBLE : View.GONE
                                        );
                                      } catch (showErr) {
                                        // Ignore restore error
                                      }
                                    }
                                  }
                                })
                              );
                            }
                          };

                          const worker = adapter.startThread(runReplay);
                          if (!worker) {
                            // Fallback if threads unavailable (unit test environment)
                            runReplay();
                          }
                          return true;
                        }
                      } catch (touchErr) {
                        stroke = null;
                        handle.replaying = false;
                      }
                      return true;
                    }
                  })
                );

                const lp = new LayoutParams(
                  LayoutParams.MATCH_PARENT,
                  LayoutParams.MATCH_PARENT,
                  windowType,
                  flags,
                  android.graphics.PixelFormat.TRANSLUCENT
                );
                lp.gravity = android.view.Gravity.TOP | android.view.Gravity.LEFT;
                wm.addView(view, lp);
                handle.view = view;
                handle.wm = wm;
                if (!handle.active) {
                  view.setVisibility(View.GONE);
                }
              } catch (addErr) {
                handle.removed = true;
              }
            }
          })
        );

        return handle;
      } catch (err) {
        return null;
      }
    },

    setTouchCapturePlateActive: function (handle, active) {
      if (!handle || handle.removed) {
        return false;
      }
      handle.active = Boolean(active);
      const applyVis = function () {
        if (handle.removed || !handle.view) {
          return;
        }
        try {
          const View =
            typeof android !== "undefined" && android.view && android.view.View
              ? android.view.View
              : null;
          const visibleVal = View ? View.VISIBLE : 0;
          const goneVal = View ? View.GONE : 8;
          handle.view.setVisibility(handle.active && !handle.replaying ? visibleVal : goneVal);
        } catch (err) {
          // Ignore visibility update errors
        }
      };
      try {
        if (handle.mainHandler && typeof java !== "undefined") {
          handle.mainHandler.post(new java.lang.Runnable({ run: applyVis }));
          return true;
        }
      } catch (postErr) {
        // Fall through
      }
      applyVis();
      return true;
    },

    stopTouchCapturePlate: function (handle) {
      if (!handle || handle.removed) {
        return false;
      }
      handle.removed = true;
      handle.active = false;
      const removeNow = function () {
        try {
          if (handle.wm && handle.view) {
            handle.wm.removeView(handle.view);
          }
        } catch (err) {
          // Ignore remove errors
        }
        handle.view = null;
        handle.wm = null;
      };
      try {
        if (handle.mainHandler && typeof java !== "undefined") {
          handle.mainHandler.post(new java.lang.Runnable({ run: removeNow }));
          return true;
        }
      } catch (postErr) {
        // Fall through
      }
      removeNow();
      return true;
    },

    getClip: function () {
      if (typeof getClip === "function") {
        return String(getClip() || "");
      }
      return "";
    },

    setClip: function (text) {
      if (typeof setClip === "function") {
        setClip(String(text || ""));
        return true;
      }
      return false;
    },

    // --- Storage / Files ---
    createStorage: function (name) {
      if (typeof storages !== "undefined" && storages && typeof storages.create === "function") {
        const nativeStorage = storages.create(name);
        return {
          get: function (key, defaultValue) {
            return nativeStorage.get(key, defaultValue);
          },
          put: function (key, value) {
            nativeStorage.put(key, value);
          },
          remove: function (key) {
            nativeStorage.remove(key);
          },
          contains: function (key) {
            return Boolean(nativeStorage.contains(key));
          },
          clear: function () {
            nativeStorage.clear();
          }
        };
      }
      if (!memoryStorages[name]) {
        memoryStorages[name] = createMemoryStorage();
      }
      return memoryStorages[name];
    },

    ensureDir: function (dirPath) {
      const resolved = resolveProjectFilePath(dirPath);
      if (!resolved) {
        return false;
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        try {
          const dirFile = new java.io.File(resolved);
          if (dirFile.exists()) {
            return Boolean(dirFile.isDirectory());
          }
          return Boolean(dirFile.mkdirs());
        } catch (err) {
          // Fall through to AutoJs files API
        }
      }
      if (typeof files !== "undefined" && files) {
        const cleanDir = resolved.replace(/\/+$/, "");
        if (typeof files.ensureDir === "function") {
          // files.ensureDir creates parent directory of given path, so pass a child placeholder
          return Boolean(files.ensureDir(cleanDir + "/.keep"));
        }
        if (typeof files.createWithDirs === "function") {
          return Boolean(files.createWithDirs(cleanDir + "/"));
        }
      }
      return false;
    },

    exists: function (filePath) {
      const resolved = resolveProjectFilePath(filePath);
      if (!resolved) {
        return false;
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        try {
          return Boolean(new java.io.File(resolved).exists());
        } catch (err) {
          // Fall through
        }
      }
      if (typeof files !== "undefined" && files && typeof files.exists === "function") {
        return Boolean(files.exists(resolved));
      }
      return false;
    },

    readFile: function (filePath) {
      const resolved = resolveProjectFilePath(filePath);
      if (!resolved) {
        return "";
      }
      if (typeof files !== "undefined" && files && typeof files.read === "function") {
        try {
          return String(files.read(resolved));
        } catch (err) {
          // Fall through to Java FileInputStream UTF-8 fallback
        }
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File && java.io.FileInputStream) {
        let reader = null;
        try {
          const f = new java.io.File(resolved);
          if (!f.exists() || !f.isFile()) {
            return "";
          }
          reader = new java.io.BufferedReader(
            new java.io.InputStreamReader(new java.io.FileInputStream(f), "UTF-8")
          );
          const lines = [];
          let line;
          while ((line = reader.readLine()) !== null) {
            lines.push(String(line));
          }
          return lines.join("\n");
        } catch (err2) {
          return "";
        } finally {
          if (reader) {
            try {
              reader.close();
            } catch (closeErr) {
              // Ignore reader close error
            }
          }
        }
      }
      return "";
    },

    writeFile: function (filePath, content) {
      const resolved = resolveProjectFilePath(filePath);
      if (!resolved) {
        return false;
      }
      const text = String(content);
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        try {
          const parent = new java.io.File(resolved).getParentFile();
          if (parent && !parent.exists()) {
            parent.mkdirs();
          }
        } catch (err) {
          // Ignore parent mkdir fallback error
        }
      }
      if (typeof files !== "undefined" && files) {
        if (typeof files.ensureDir === "function") {
          try {
            files.ensureDir(resolved);
          } catch (err2) {
            // Ignore ensureDir error
          }
        }
        if (typeof files.write === "function") {
          try {
            files.write(resolved, text);
            return true;
          } catch (err3) {
            // Fall through to Java FileOutputStream UTF-8 fallback
          }
        }
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File && java.io.FileOutputStream) {
        let writer = null;
        try {
          const outFile = new java.io.File(resolved);
          const outParent = outFile.getParentFile();
          if (outParent && !outParent.exists()) {
            outParent.mkdirs();
          }
          writer = new java.io.OutputStreamWriter(new java.io.FileOutputStream(outFile, false), "UTF-8");
          writer.write(text);
          writer.flush();
          return true;
        } catch (err4) {
          return false;
        } finally {
          if (writer) {
            try {
              writer.close();
            } catch (closeErr) {
              // Ignore writer close error
            }
          }
        }
      }
      return false;
    },

    appendFile: function (filePath, content) {
      const resolved = resolveProjectFilePath(filePath);
      if (!resolved) {
        return false;
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        try {
          const parent = new java.io.File(resolved).getParentFile();
          if (parent && !parent.exists()) {
            parent.mkdirs();
          }
        } catch (err) {
          // Ignore parent mkdir fallback error
        }
      }
      if (typeof files !== "undefined" && files) {
        if (typeof files.ensureDir === "function") {
          try {
            files.ensureDir(resolved);
          } catch (err2) {
            // Ignore ensureDir error
          }
        }
        if (typeof files.append === "function") {
          files.append(resolved, String(content));
          return true;
        }
      }
      return false;
    },

    listFiles: function (dirPath) {
      const resolved = resolveProjectFilePath(dirPath);
      if (!resolved) {
        return [];
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        try {
          const dirFile = new java.io.File(resolved);
          if (!dirFile.exists() || !dirFile.isDirectory()) {
            return [];
          }
          const names = dirFile.list();
          return javaListToArray(names).map(function (item) {
            return String(item);
          });
        } catch (err) {
          // Fall through to files.listDir
        }
      }
      if (typeof files !== "undefined" && files && typeof files.listDir === "function") {
        try {
          if (typeof files.exists === "function" && !files.exists(resolved)) {
            return [];
          }
          return javaListToArray(files.listDir(resolved)).map(function (item) {
            return String(item);
          });
        } catch (err2) {
          return [];
        }
      }
      return [];
    },

    getFileSize: function (filePath) {
      const resolved = resolveProjectFilePath(filePath);
      if (!resolved) {
        return 0;
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        const f = new java.io.File(resolved);
        if (f.exists()) {
          return Number(f.length());
        }
      }
      return 0;
    },

    removeFile: function (filePath) {
      const resolved = resolveProjectFilePath(filePath);
      if (!resolved) {
        return false;
      }
      if (typeof files !== "undefined" && files && typeof files.remove === "function") {
        return Boolean(files.remove(resolved));
      }
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        try {
          return Boolean(new java.io.File(resolved)["delete"]());
        } catch (err) {
          return false;
        }
      }
      return false;
    },

    // --- Time / Threads / Engines / Events ---
    now: function () {
      return Date.now();
    },

    sleep: function (ms) {
      if (typeof sleep === "function") {
        sleep(ms);
      }
    },

    startThread: function (fn) {
      if (typeof threads !== "undefined" && threads && typeof threads.start === "function") {
        return threads.start(fn);
      }
      fn();
      return {
        interrupt: function () {},
        isAlive: function () {
          return false;
        }
      };
    },

    interruptThread: function (thread) {
      if (thread && typeof thread.interrupt === "function") {
        try {
          thread.interrupt();
          return true;
        } catch (err) {
          return false;
        }
      }
      return false;
    },

    runOnUi: function (fn) {
      if (typeof ui !== "undefined" && ui && typeof ui.run === "function") {
        ui.run(fn);
        return;
      }
      fn();
    },

    execScriptFile: function (scriptPath, config) {
      if (typeof engines !== "undefined" && engines && typeof engines.execScriptFile === "function") {
        let cwd = "";
        try {
          if (typeof engines.myEngine === "function") {
            const eng = engines.myEngine();
            if (eng && typeof eng.cwd === "function") {
              cwd = String(eng.cwd() || "");
            }
          }
        } catch (err) {
          cwd = "";
        }
        if (!cwd && typeof files !== "undefined" && files && typeof files.cwd === "function") {
          try {
            cwd = String(files.cwd() || "");
          } catch (err2) {
            cwd = "";
          }
        }

        let resolvedScriptPath = String(scriptPath || "");
        if (
          resolvedScriptPath &&
          resolvedScriptPath.charAt(0) !== "/" &&
          typeof files !== "undefined" &&
          files
        ) {
          let candidate = "";
          if (cwd && typeof files.join === "function") {
            candidate = String(files.join(cwd, resolvedScriptPath) || "");
          } else if (typeof files.path === "function") {
            candidate = String(files.path(resolvedScriptPath) || "");
          }
          if (candidate) {
            if (typeof files.exists !== "function" || files.exists(candidate)) {
              resolvedScriptPath = candidate;
            }
          }
        }

        const execConfig = {};
        if (config && typeof config === "object") {
          const configKeys = Object.keys(config);
          for (let i = 0; i < configKeys.length; i += 1) {
            const key = configKeys[i];
            execConfig[key] = config[key];
          }
        }
        if (!execConfig.path && cwd) {
          execConfig.path = cwd;
        }

        return engines.execScriptFile(resolvedScriptPath, execConfig);
      }
      return null;
    },

    getRunningEngines: function () {
      if (typeof engines !== "undefined" && engines && typeof engines.all === "function") {
        return javaListToArray(engines.all());
      }
      return [];
    },

    myEngine: function () {
      if (typeof engines !== "undefined" && engines && typeof engines.myEngine === "function") {
        return engines.myEngine();
      }
      return null;
    },

    keepAlive: function (intervalMs) {
      if (typeof timers !== "undefined" && timers && typeof timers.keepAlive === "function") {
        timers.keepAlive();
        return null;
      }
      if (typeof setInterval === "function") {
        return setInterval(function () {}, intervalMs || 60000);
      }
      return null;
    },

    broadcastEmit: function (eventName, payload) {
      if (
        typeof events !== "undefined" &&
        events &&
        events.broadcast &&
        typeof events.broadcast.emit === "function"
      ) {
        events.broadcast.emit(eventName, payload);
        return true;
      }
      return false;
    },

    broadcastOn: function (eventName, handler) {
      if (
        typeof events !== "undefined" &&
        events &&
        events.broadcast &&
        typeof events.broadcast.on === "function"
      ) {
        events.broadcast.on(eventName, handler);
        return true;
      }
      return false;
    },

    broadcastOff: function (eventName, handler) {
      if (typeof events !== "undefined" && events && events.broadcast) {
        if (typeof events.broadcast.removeListener === "function") {
          events.broadcast.removeListener(eventName, handler);
          return true;
        }
        if (typeof events.broadcast.off === "function") {
          events.broadcast.off(eventName, handler);
          return true;
        }
      }
      return false;
    },

    // --- Permissions / UI ---
    hasAccessibility: function () {
      if (typeof auto !== "undefined" && auto) {
        return Boolean(auto.service);
      }
      return false;
    },

    hasOverlayPermission: function () {
      if (typeof floaty !== "undefined" && floaty && typeof floaty.checkPermission === "function") {
        return Boolean(floaty.checkPermission());
      }
      return false;
    },

    isIgnoringBatteryOptimizations: function () {
      try {
        if (typeof context !== "undefined" && context && typeof android !== "undefined") {
          const pm = context.getSystemService(android.content.Context.POWER_SERVICE);
          if (pm && typeof pm.isIgnoringBatteryOptimizations === "function") {
            return Boolean(pm.isIgnoringBatteryOptimizations(context.getPackageName()));
          }
        }
      } catch (err) {
        return false;
      }
      return false;
    },

    toast: function (message) {
      if (typeof toast === "function") {
        toast(String(message));
      }
    },

    getScreenMetrics: function () {
      try {
        if (
          typeof android !== "undefined" &&
          android &&
          typeof context !== "undefined" &&
          context &&
          typeof context.getSystemService === "function"
        ) {
          const wm = context.getSystemService(android.content.Context.WINDOW_SERVICE);
          if (wm) {
            const sdkInt = adapter.getAndroidSdkInt();
            if (sdkInt >= 30 && typeof wm.getMaximumWindowMetrics === "function") {
              const maxMetrics = wm.getMaximumWindowMetrics();
              const bounds =
                maxMetrics && typeof maxMetrics.getBounds === "function"
                  ? maxMetrics.getBounds()
                  : null;
              if (bounds && Number(bounds.width()) > 0 && Number(bounds.height()) > 0) {
                return {
                  width: Number(bounds.width()),
                  height: Number(bounds.height())
                };
              }
            }
            if (typeof wm.getDefaultDisplay === "function" && android.util && android.util.DisplayMetrics) {
              const display = wm.getDefaultDisplay();
              if (display && typeof display.getRealMetrics === "function") {
                const realDm = new android.util.DisplayMetrics();
                display.getRealMetrics(realDm);
                if (Number(realDm.widthPixels) > 0 && Number(realDm.heightPixels) > 0) {
                  return {
                    width: Number(realDm.widthPixels),
                    height: Number(realDm.heightPixels)
                  };
                }
              }
            }
          }
        }
      } catch (realErr) {
        // Fallback to resources DisplayMetrics below
      }
      try {
        if (
          typeof context !== "undefined" &&
          context &&
          typeof context.getResources === "function"
        ) {
          const dm = context.getResources().getDisplayMetrics();
          if (dm && Number(dm.widthPixels) > 0 && Number(dm.heightPixels) > 0) {
            return {
              width: Number(dm.widthPixels),
              height: Number(dm.heightPixels)
            };
          }
        }
      } catch (err) {
        // Fallback to device metrics below
      }
      if (typeof device !== "undefined" && device) {
        return {
          width: Number(device.width) || 1080,
          height: Number(device.height) || 2400
        };
      }
      return {
        width: 1080,
        height: 2400
      };
    }
  };

  if (overrides && typeof overrides === "object") {
    const keys = Object.keys(overrides);
    for (let i = 0; i < keys.length; i += 1) {
      adapter[keys[i]] = overrides[keys[i]];
    }
  }

  return adapter;
}

module.exports = {
  createAutoJsAdapter: createAutoJsAdapter,
  isAutoJsRuntime: isAutoJsRuntime
};
