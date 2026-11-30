"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_SENSITIVE_KEYWORDS,
  CancellationError,
  createCancellationToken,
  checkSensitiveTarget,
  isBlockedPackage,
  evaluateActionGuard
} = require("../src/safety/guardrails");

test("DEFAULT_SENSITIVE_KEYWORDS contains all 16 Korean and English keywords", () => {
  assert.equal(DEFAULT_SENSITIVE_KEYWORDS.length, 16);
  assert.ok(DEFAULT_SENSITIVE_KEYWORDS.includes("결제"));
  assert.ok(DEFAULT_SENSITIVE_KEYWORDS.includes("송금"));
  assert.ok(DEFAULT_SENSITIVE_KEYWORDS.includes("pay"));
  assert.ok(DEFAULT_SENSITIVE_KEYWORDS.includes("approve"));
});

test("CancellationError exposes isCancelledError and code CANCELLED", () => {
  const err = CancellationError("stop_clicked");
  assert.ok(err instanceof Error);
  assert.equal(err.name, "CancellationError");
  assert.equal(err.isCancelledError, true);
  assert.equal(err.code, "CANCELLED");
  assert.equal(err.reason, "stop_clicked");
});

test("CancellationToken cancels callbacks, registered cancellables, and worker threads safely", () => {
  const token = createCancellationToken();
  assert.equal(token.isCancelled(), false);
  assert.equal(token.getReason(), null);
  token.throwIfCancelled();

  const events = [];
  token.onCancel((reason) => events.push(`cb:${reason}`));
  token.registerCancellable({
    cancel: () => events.push("http_call_cancelled")
  });
  token.registerThread({
    interrupt: () => events.push("thread_interrupted")
  });

  const firstCancel = token.cancel("emergency_stop");
  const secondCancel = token.cancel("duplicate");

  assert.equal(firstCancel, true);
  assert.equal(secondCancel, false);
  assert.equal(token.isCancelled(), true);
  assert.equal(token.getReason(), "emergency_stop");
  assert.deepEqual(events, [
    "http_call_cancelled",
    "thread_interrupted",
    "cb:emergency_stop"
  ]);

  assert.throws(
    () => token.throwIfCancelled(),
    (err) => err.isCancelledError === true && err.code === "CANCELLED"
  );

  // Late registration after cancel triggers immediately
  let lateCalled = false;
  token.onCancel(() => {
    lateCalled = true;
  });
  assert.equal(lateCalled, true);
});

test("checkSensitiveTarget inspects text, desc, and id case-insensitively and supports custom keywords", () => {
  const hitText = checkSensitiveTarget({ text: "최종 결제하기" });
  assert.equal(hitText.isSensitive, true);
  assert.equal(hitText.matchedKeyword, "결제");
  assert.equal(hitText.matchedField, "text");

  const hitId = checkSensitiveTarget({ id: "com.shop:id/BTN_PURCHASE_NOW" });
  assert.equal(hitId.isSensitive, true);
  assert.equal(hitId.matchedKeyword, "purchase");
  assert.equal(hitId.matchedField, "id");

  const hitCustom = checkSensitiveTarget({ desc: "회원탈퇴 진행" }, ["탈퇴"]);
  assert.equal(hitCustom.isSensitive, true);
  assert.equal(hitCustom.matchedKeyword, "탈퇴");

  const safeHit = checkSensitiveTarget({ text: "다음", id: "btn_next" });
  assert.equal(safeHit.isSensitive, false);
});

test("isBlockedPackage and evaluateActionGuard enforce block / stop_before_pay / require_confirm / allow", () => {
  const blocked = ["com.kakaobank.channel", "viva.republica.toss"];
  assert.equal(isBlockedPackage("com.kakaobank.channel", blocked), true);
  assert.equal(isBlockedPackage("com.example.meal", blocked), false);

  // Block on blocked package
  const resBlock = evaluateActionGuard(
    { type: "tap", selector: { text: "확인" } },
    { currentPackage: "com.kakaobank.channel", blockedPackages: blocked }
  );
  assert.equal(resBlock.decision, "block");

  // Stop-before-pay when stopBeforePay=true (default)
  const resStopPay = evaluateActionGuard(
    { type: "tap", selector: { text: "결제하기" } },
    { currentPackage: "com.example.meal", blockedPackages: blocked, stopBeforePay: true }
  );
  assert.equal(resStopPay.decision, "stop_before_pay");

  // Require confirm when stopBeforePay=false
  const resConfirm = evaluateActionGuard(
    { type: "tap", selector: { text: "결제하기" } },
    { currentPackage: "com.example.meal", blockedPackages: blocked, stopBeforePay: false }
  );
  assert.equal(resConfirm.decision, "require_confirm");

  // Allow safe tap
  const resAllow = evaluateActionGuard(
    { type: "tap", selector: { text: "목록 보기" } },
    { currentPackage: "com.example.meal", blockedPackages: blocked, stopBeforePay: true }
  );
  assert.equal(resAllow.decision, "allow");

  // Skip permissions allows sensitive tap and confirm_user when stopBeforePay=false
  const resSkipTap = evaluateActionGuard(
    { type: "tap", selector: { text: "결제하기" } },
    { currentPackage: "com.example.meal", blockedPackages: blocked, stopBeforePay: false, skipPermissions: true }
  );
  assert.equal(resSkipTap.decision, "allow");
  assert.equal(resSkipTap.reason, "skip_permissions");

  const resSkipConfirm = evaluateActionGuard(
    { type: "confirm_user", summaryMessage: "최종 결제 확인", stopBeforeFinalTap: true },
    { currentPackage: "com.example.meal", blockedPackages: blocked, stopBeforePay: false, skipPermissions: true }
  );
  assert.equal(resSkipConfirm.decision, "allow");
  assert.equal(resSkipConfirm.reason, "skip_permissions");

  // Safe mode (stopBeforePay=true) always overrides skipPermissions=true
  const resSafeWins = evaluateActionGuard(
    { type: "tap", selector: { text: "결제하기" } },
    { currentPackage: "com.example.meal", blockedPackages: blocked, stopBeforePay: true, skipPermissions: true }
  );
  assert.equal(resSafeWins.decision, "stop_before_pay");

  // Blocked packages still block even when skipPermissions=true and stopBeforePay=false
  const resSkipBlocked = evaluateActionGuard(
    { type: "tap", selector: { text: "결제하기" } },
    { currentPackage: "com.kakaobank.channel", blockedPackages: blocked, stopBeforePay: false, skipPermissions: true }
  );
  assert.equal(resSkipBlocked.decision, "block");
});

test("CancellationToken supports cooperative pause, resume, epoch tracking, and cancel-while-paused", () => {
  const token = createCancellationToken();
  const events = [];
  token.onPauseChange((isPaused, reason) => {
    events.push({ isPaused: isPaused, reason: reason });
  });

  assert.equal(token.isPaused(), false);
  assert.equal(token.getPauseEpoch(), 0);
  assert.equal(token.waitIfPaused(() => {}), false);

  assert.equal(token.pause("user_input"), true);
  assert.equal(token.pause("user_input"), false); // already paused
  assert.equal(token.isPaused(), true);
  assert.equal(token.getPauseReason(), "user_input");
  assert.equal(token.getPauseEpoch(), 1);

  let ticks = 0;
  const waited = token.waitIfPaused(() => {
    ticks += 1;
    if (ticks === 3) {
      token.resume();
    }
  }, 50);
  assert.equal(waited, true);
  assert.equal(ticks, 3);
  assert.equal(token.isPaused(), false);
  assert.deepEqual(events, [
    { isPaused: true, reason: "user_input" },
    { isPaused: false, reason: null }
  ]);

  // Cancelling while paused throws CancellationError inside waitIfPaused
  token.pause("user_input");
  assert.throws(
    () => {
      token.waitIfPaused(() => {
        token.cancel("stop_clicked");
      }, 50);
    },
    (err) => err && err.isCancelledError === true && err.reason === "stop_clicked"
  );
});
