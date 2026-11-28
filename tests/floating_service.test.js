"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  BROADCAST_EVENTS,
  isAnotherServiceRunning,
  createFloatingServiceController
} = require("../src/ui/floating_service");

test("isAnotherServiceRunning handles reference equality, equals(), getId(), and id", () => {
  // 1. Same reference (no id/getId) -> NOT another service
  const selfRef = {
    getSource: () => "/sdcard/scripts/src/ui/floating_service.js"
  };
  const adapterRef = createAutoJsAdapter({
    myEngine: () => selfRef,
    getRunningEngines: () => [selfRef]
  });
  assert.equal(isAnotherServiceRunning(adapterRef), false);

  // 2. Java-style equals() returning true -> NOT another service
  const selfEquals = {
    getSource: () => "src/ui/floating_service.js",
    equals: () => true
  };
  const wrapperCopy = {
    getSource: () => "src/ui/floating_service.js",
    equals: (other) => other === selfEquals
  };
  const adapterEquals = createAutoJsAdapter({
    myEngine: () => selfEquals,
    getRunningEngines: () => [wrapperCopy]
  });
  assert.equal(isAnotherServiceRunning(adapterEquals), false);

  // 3. Matching getId() -> NOT another service; different getId() -> IS another service
  const selfByGetId = {
    getId: () => 42,
    getSource: () => "src/ui/floating_service.js"
  };
  const sameIdEngine = {
    getId: () => 42,
    getSource: () => "src/ui/floating_service.js"
  };
  const otherIdEngine = {
    getId: () => 99,
    getSource: () => "src/ui/floating_service.js"
  };

  assert.equal(
    isAnotherServiceRunning(
      createAutoJsAdapter({
        myEngine: () => selfByGetId,
        getRunningEngines: () => [sameIdEngine]
      })
    ),
    false
  );

  assert.equal(
    isAnotherServiceRunning(
      createAutoJsAdapter({
        myEngine: () => selfByGetId,
        getRunningEngines: () => [sameIdEngine, otherIdEngine]
      })
    ),
    true
  );
});

test("createFloatingServiceController prevents duplicate start and emits SHOW broadcast", () => {
  const emitted = [];
  const adapter = createAutoJsAdapter({
    myEngine: () => ({ id: 1, getSource: () => "src/ui/floating_service.js" }),
    getRunningEngines: () => [
      { id: 1, getSource: () => "src/ui/floating_service.js" },
      { id: 2, getSource: () => "src/ui/floating_service.js" }
    ],
    broadcastEmit: (evt, payload) => {
      emitted.push({ evt, payload });
      return true;
    },
    toast: () => {}
  });

  const controller = createFloatingServiceController(adapter);
  const started = controller.start();

  assert.equal(started, false);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].evt, BROADCAST_EVENTS.SHOW);
});

test("runInWorker cancels previous task on supersede, normalizes InterruptedException, and avoids stale activeWorker", () => {
  const toasts = [];
  const interruptedThreads = [];
  const pendingRunners = [];

  const adapter = createAutoJsAdapter({
    toast: (msg) => toasts.push(msg),
    startThread: (fn) => {
      const fakeThread = {
        id: pendingRunners.length + 1,
        interrupt: () => interruptedThreads.push(fakeThread.id)
      };
      pendingRunners.push({ fn, thread: fakeThread });
      return fakeThread;
    },
    interruptThread: (th) => {
      if (th && typeof th.interrupt === "function") {
        th.interrupt();
        return true;
      }
      return false;
    }
  });

  const controller = createFloatingServiceController(adapter);

  // Start task 1 (async worker not executed yet)
  const token1 = controller.runInWorker("task1", (token) => {
    // Simulate Java InterruptedException thrown after cancel
    assert.equal(token.isCancelled(), true);
    throw new Error("java.lang.InterruptedException");
  });

  // Start task 2 -> should supersede & cancel task 1 and interrupt thread 1
  const token2 = controller.runInWorker("task2", () => {
    // Completes cleanly
  });

  assert.equal(token1.isCancelled(), true);
  assert.ok(interruptedThreads.includes(1));

  // Execute task 1's deferred body: InterruptedException with token1.isCancelled() must NOT trigger error toast
  pendingRunners[0].fn();
  assert.equal(toasts.length, 0);

  // Execute task 2
  pendingRunners[1].fn();
  assert.equal(token2.isCancelled(), false);

  // Verify synchronous worker completion does not leave stale activeWorker behind
  let syncInterrupted = 0;
  const syncAdapter = createAutoJsAdapter({
    startThread: (fn) => {
      fn();
      return {
        interrupt: () => {
          syncInterrupted += 1;
        }
      };
    },
    interruptThread: (th) => {
      if (th && typeof th.interrupt === "function") {
        th.interrupt();
      }
      return true;
    }
  });

  const syncController = createFloatingServiceController(syncAdapter);
  syncController.runInWorker("fast_sync_task", () => {});
  // Calling stopCurrentTask after fast_sync_task already finished must NOT interrupt the finished worker
  syncController.stopCurrentTask("after_finish");
  assert.equal(syncInterrupted, 0);
});
