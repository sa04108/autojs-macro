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
      const wrapped = function (rawEvent) {
        try {
          onEvent(rawEvent);
        } catch (err) {
          // Isolate listener errors from AutoJs6 accessibility callback thread
        }
      };

      if (typeof auto !== "undefined" && auto && typeof auto.registerEvent === "function") {
        try {
          const handle = auto.registerEvent("accessibility_event", wrapped);
          return {
            type: "auto_register",
            handle: handle,
            listener: wrapped
          };
        } catch (err) {
          // Fall through to events.observeAccessibility
        }
      }

      if (typeof events !== "undefined" && events) {
        try {
          if (typeof events.observeAccessibility === "function") {
            events.observeAccessibility();
          }
          if (typeof events.on === "function") {
            events.on("accessibility_event", wrapped);
            return {
              type: "events_on",
              listener: wrapped
            };
          }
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
        try {
          if (typeof auto !== "undefined" && auto && typeof auto.unregisterEvent === "function") {
            auto.unregisterEvent(subscription.handle || subscription.listener);
            return true;
          }
          if (subscription.handle && typeof subscription.handle.unregister === "function") {
            subscription.handle.unregister();
            return true;
          }
        } catch (err2) {
          return false;
        }
      }
      if (subscription.type === "events_on" && typeof events !== "undefined" && events) {
        try {
          if (typeof events.removeListener === "function") {
            events.removeListener("accessibility_event", subscription.listener);
            return true;
          }
          if (typeof events.off === "function") {
            events.off("accessibility_event", subscription.listener);
            return true;
          }
        } catch (err3) {
          return false;
        }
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
      if (typeof files !== "undefined" && files) {
        const normalized = dirPath.endsWith("/") ? dirPath : dirPath + "/";
        if (typeof files.ensureDir === "function") {
          return Boolean(files.ensureDir(normalized));
        }
        if (typeof files.createWithDirs === "function") {
          return Boolean(files.createWithDirs(normalized));
        }
      }
      return false;
    },

    exists: function (filePath) {
      if (typeof files !== "undefined" && files && typeof files.exists === "function") {
        return Boolean(files.exists(filePath));
      }
      return false;
    },

    readFile: function (filePath) {
      if (typeof files !== "undefined" && files && typeof files.read === "function") {
        return String(files.read(filePath));
      }
      return "";
    },

    writeFile: function (filePath, content) {
      if (typeof files !== "undefined" && files && typeof files.write === "function") {
        files.write(filePath, String(content));
        return true;
      }
      return false;
    },

    appendFile: function (filePath, content) {
      if (typeof files !== "undefined" && files && typeof files.append === "function") {
        files.append(filePath, String(content));
        return true;
      }
      return false;
    },

    listFiles: function (dirPath) {
      if (typeof files !== "undefined" && files && typeof files.listDir === "function") {
        return javaListToArray(files.listDir(dirPath)).map(function (item) {
          return String(item);
        });
      }
      return [];
    },

    getFileSize: function (filePath) {
      if (typeof java !== "undefined" && java && java.io && java.io.File) {
        const resolvedPath =
          typeof files !== "undefined" && files && typeof files.path === "function"
            ? files.path(filePath)
            : filePath;
        const f = new java.io.File(resolvedPath);
        if (f.exists()) {
          return Number(f.length());
        }
      }
      return 0;
    },

    removeFile: function (filePath) {
      if (typeof files !== "undefined" && files && typeof files.remove === "function") {
        return Boolean(files.remove(filePath));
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
