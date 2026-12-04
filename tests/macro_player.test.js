"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const { createConfirmDialog } = require("../src/ui/confirm_dialog");
const { playMacro } = require("../src/core/macro_player");

test("playMacro replays saved macro locally with ZERO Gemini API calls and binds params via confirmDialog", () => {
  let typedValue = "";
  let geminiCalls = 0;

  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/et_total",
            editable: true,
            text: typedValue,
            bounds: [100, 200, 600, 300],
            performAction: () => true,
            setText: (v) => {
              typedValue = v;
              return true;
            }
          }
        ]
      }
    ]
  });

  const macro = {
    schemaVersion: 1,
    id: "fast_input",
    name: "총액 입력",
    targetPackage: "com.example.meal",
    params: [{ name: "totalAmount", type: "number", required: true }],
    steps: [
      { type: "input", selector: { id: "et_total" }, value: "{{totalAmount}}", onFailure: "abort" },
      { type: "finish", resultMessage: "입력 완료: {{totalAmount}}" }
    ]
  };

  const confirmDialog = createConfirmDialog({
    uiPresenter: {
      presentInput: () => ({ submitted: true, values: { totalAmount: "12000" } })
    }
  });

  const spyGemini = {
    decide: () => {
      geminiCalls += 1;
      throw new Error("Should not call Gemini on happy path");
    }
  };

  const res = playMacro({
    macro,
    adapter,
    geminiClient: spyGemini,
    confirmDialog
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "finished");
  assert.equal(typedValue, "12000");
  assert.equal(geminiCalls, 0);
  assert.equal(res.healedCount, 0);
});

test("playMacro rejects invalid macro definitions with status invalid_macro", () => {
  const res = playMacro({
    macro: {
      schemaVersion: 1,
      id: "bad",
      name: "volatile",
      steps: [{ type: "tap", selector: { nodeIndex: 1 } }]
    },
    adapter: createAutoJsAdapter({ getWindows: () => [] })
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, "invalid_macro");
  assert.ok(res.errors.length > 0);
});

test("playMacro recovers via onFailure: retry when element appears on 2nd attempt", () => {
  let dumpCalls = 0;
  let clicked = false;

  const adapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => {
      dumpCalls += 1;
      if (dumpCalls === 1) {
        return [{ packageName: "com.example.meal", children: [] }];
      }
      return [
        {
          packageName: "com.example.meal",
          children: [
            {
              packageName: "com.example.meal",
              id: "com.example.meal:id/btn_delayed",
              text: "확인",
              clickable: true,
              bounds: [100, 100, 300, 200],
              click: () => {
                clicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  const macro = {
    schemaVersion: 1,
    id: "retry_test",
    name: "재시도 테스트",
    steps: [
      {
        type: "tap",
        selector: { id: "btn_delayed" },
        onFailure: "retry",
        retryPolicy: { maxRetries: 2, delayMs: 10 }
      }
    ]
  };

  const res = playMacro({ macro, adapter });
  assert.equal(res.ok, true);
  assert.equal(clicked, true);
});

test("playMacro recovers via onFailure: ai_heal by dismissing unexpected popup and re-running step", () => {
  let popupOpen = true;
  let targetClicked = false;

  const adapter = createAutoJsAdapter({
    getWindows: () => {
      if (popupOpen) {
        return [
          {
            packageName: "com.example.meal",
            children: [
              {
                packageName: "com.example.meal",
                text: "광고 닫기",
                clickable: true,
                bounds: [400, 900, 600, 1000],
                click: () => {
                  popupOpen = false;
                  return true;
                }
              }
            ]
          }
        ];
      }
      return [
        {
          packageName: "com.example.meal",
          children: [
            {
              packageName: "com.example.meal",
              id: "com.example.meal:id/btn_next",
              text: "다음",
              clickable: true,
              bounds: [100, 500, 500, 600],
              click: () => {
                targetClicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  const mockGemini = {
    decide: () => ({
      ok: true,
      attempts: 1,
      durationMs: 50,
      answers: {
        recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.92 },
        replaces_failed_step: { type: "noul", noul: 0.1 },
        is_irreversible: { type: "noul", noul: 0.01 }
      }
    })
  };

  const macro = {
    schemaVersion: 1,
    id: "heal_test",
    name: "힐링 테스트",
    steps: [{ type: "tap", selector: { id: "btn_next" }, onFailure: "ai_heal" }]
  };

  const res = playMacro({ macro, adapter, geminiClient: mockGemini });
  assert.equal(res.ok, true);
  assert.equal(targetClicked, true);
  assert.equal(res.healedCount, 1);
});

test("playMacro aborts immediately on onFailure: abort", () => {
  const res = playMacro({
    macro: {
      schemaVersion: 1,
      id: "abort_test",
      name: "중단 테스트",
      steps: [{ type: "tap", selector: { id: "missing_btn" }, onFailure: "abort" }]
    },
    adapter: createAutoJsAdapter({ getWindows: () => [{ packageName: "com.example.meal", children: [] }] })
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, "failed");
  assert.equal(res.failedStepIndex, 0);
});

test("playMacro NEVER retries or ai_heals past Stop-before-pay or blockedPackages", () => {
  let healCalls = 0;
  let payClicks = 0;

  const payAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/btn_pay",
            text: "최종 결제",
            clickable: true,
            bounds: [100, 1800, 900, 1950],
            click: () => {
              payClicks += 1;
              return true;
            }
          }
        ]
      }
    ]
  });

  const confirmDialog = createConfirmDialog({
    uiPresenter: {
      presentApproval: () => ({ approved: false, stoppedBeforePay: true, reason: "stop_before_pay" })
    }
  });

  const spyGemini = {
    decide: () => {
      healCalls += 1;
      return { ok: true, data: { thought: "bypass", action: { type: "back" } } };
    }
  };

  // Even though step.onFailure is "ai_heal", Stop-before-pay MUST halt immediately with 0 heal calls
  const stopRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "pay_guard",
      name: "결제 보호",
      steps: [{ type: "tap", selector: { id: "btn_pay" }, onFailure: "ai_heal" }]
    },
    adapter: payAdapter,
    geminiClient: spyGemini,
    confirmDialog,
    config: { stopBeforePay: true }
  });

  assert.equal(stopRes.ok, false);
  assert.equal(stopRes.status, "stopped_before_pay");
  assert.equal(payClicks, 0);
  assert.equal(healCalls, 0);

  // Blocked targetPackage MUST also halt immediately
  const blockedRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "bank_blocked",
      name: "은행 차단",
      targetPackage: "com.kakaobank.channel",
      steps: [{ type: "tap", selector: { text: "이체" }, onFailure: "retry" }]
    },
    adapter: payAdapter,
    config: { blockedPackages: ["com.kakaobank.channel"] }
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, "blocked");
});

test("playMacro throws CancellationError when CancellationToken is cancelled", () => {
  const token = createCancellationToken();
  token.cancel("user_stop");

  assert.throws(
    () =>
      playMacro({
        macro: {
          schemaVersion: 1,
          id: "cancel_test",
          name: "취소 테스트",
          steps: [{ type: "finish", resultMessage: "done" }]
        },
        adapter: createAutoJsAdapter({ getWindows: () => [] }),
        token
      }),
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );
});

test("playMacro emits onProgress step and step_done events", () => {
  const events = [];
  const res = playMacro({
    macro: {
      schemaVersion: 1,
      id: "progress_test",
      name: "진행률 테스트",
      steps: [{ type: "finish", resultMessage: "ok" }]
    },
    adapter: createAutoJsAdapter({ getWindows: () => [] }),
    onProgress: (evt) => events.push(evt)
  });

  assert.equal(res.ok, true);
  assert.deepEqual(
    events.map((e) => e.phase),
    ["step", "step_done"]
  );
  assert.equal(events[0].source, "macro");
  assert.equal(events[0].macroName, "진행률 테스트");
  assert.equal(events[1].ok, true);
});

test("playMacro detects screen_mismatch, disables blind bounds fallback under ai_heal, and supports replacesFailedStep + multi-step heal", () => {
  // 1. Pre-step anchor mismatch prevents blind bounds tap and routes directly to ai_heal with replacesFailedStep
  let blindCoordClicks = 0;
  let renamedBtnClicks = 0;
  let capturedHealPrompt = "";

  const mismatchAdapter = createAutoJsAdapter({
    clickCoord: () => {
      blindCoordClicks += 1;
      return true;
    },
    getWindows: () => [
      {
        packageName: "com.example.app",
        children: [
          {
            packageName: "com.example.app",
            id: "com.example.app:id/btn_proceed_v2",
            text: "다음으로 이동",
            clickable: true,
            bounds: [100, 100, 400, 200],
            click: () => {
              renamedBtnClicks += 1;
              return true;
            }
          }
        ]
      }
    ]
  });

  const healReplaceGemini = {
    decide: (req) => {
      capturedHealPrompt = req.input;
      return {
        ok: true,
        attempts: 1,
        durationMs: 60,
        answers: {
          recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.91 },
          replaces_failed_step: { type: "noul", noul: 0.9 },
          is_irreversible: { type: "noul", noul: 0.02 }
        }
      };
    }
  };

  const replaceRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "replace_heal_macro",
      name: "화면 변화 복구 테스트",
      steps: [
        {
          type: "tap",
          selector: { text: "확인", bounds: [10, 10, 50, 50] },
          expectedScreenAnchors: ["기존 확인 화면"],
          onFailure: "ai_heal"
        },
        {
          type: "finish",
          resultMessage: "대체 복구 성공"
        }
      ]
    },
    adapter: mismatchAdapter,
    geminiClient: healReplaceGemini
  });

  assert.equal(replaceRes.ok, true);
  assert.equal(replaceRes.resultMessage, "대체 복구 성공");
  assert.equal(blindCoordClicks, 0);
  assert.equal(renamedBtnClicks, 1);
  assert.equal(replaceRes.healedCount, 1);
  assert.equal(capturedHealPrompt.includes("screen_mismatch"), true);
  assert.equal(capturedHealPrompt.includes("[Failed Macro Step]"), true);

  // 2. Multi-step healing (2 blocking overlays dismissed before retrying target step)
  let overlayLayer = 2;
  let finalTargetClicked = false;
  const multiHealAdapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => {
      if (overlayLayer === 2) {
        return [
          {
            packageName: "com.example.app",
            children: [
              {
                packageName: "com.example.app",
                text: "공지 닫기",
                clickable: true,
                bounds: [10, 10, 100, 80],
                click: () => {
                  overlayLayer = 1;
                  return true;
                }
              }
            ]
          }
        ];
      }
      if (overlayLayer === 1) {
        return [
          {
            packageName: "com.example.app",
            children: [
              {
                packageName: "com.example.app",
                text: "쿠폰 닫기",
                clickable: true,
                bounds: [10, 10, 100, 80],
                click: () => {
                  overlayLayer = 0;
                  return true;
                }
              }
            ]
          }
        ];
      }
      return [
        {
          packageName: "com.example.app",
          children: [
            {
              packageName: "com.example.app",
              id: "com.example.app:id/btn_target",
              text: "실행",
              clickable: true,
              bounds: [10, 200, 200, 280],
              click: () => {
                finalTargetClicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  let multiHealTurn = 0;
  const multiHealGemini = {
    decide: () => {
      multiHealTurn += 1;
      return {
        ok: true,
        attempts: 1,
        durationMs: 50,
        answers: {
          recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.93 },
          replaces_failed_step: { type: "noul", noul: 0.1 },
          is_irreversible: { type: "noul", noul: 0.01 }
        }
      };
    }
  };

  const multiRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "multi_heal_macro",
      name: "다단계 복구",
      steps: [
        {
          type: "tap",
          selector: { id: "btn_target" },
          onFailure: "ai_heal"
        }
      ]
    },
    adapter: multiHealAdapter,
    geminiClient: multiHealGemini
  });

  assert.equal(multiRes.ok, true);
  assert.equal(finalTargetClicked, true);
  assert.equal(multiRes.healedCount, 2);

  // 3. Post-step transition_mismatch detection triggers ai_heal when screen does not advance
  let transitioned = false;
  let tapAttempt = 0;
  const transitionAdapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => [
      {
        packageName: "com.example.app",
        children: transitioned
          ? [{ packageName: "com.example.app", text: "완료 화면" }]
          : [
              {
                packageName: "com.example.app",
                id: "com.example.app:id/btn_next",
                text: "다음",
                clickable: true,
                bounds: [10, 100, 200, 180],
                click: () => {
                  tapAttempt += 1;
                  if (tapAttempt >= 3) {
                    transitioned = true;
                  }
                  return true;
                }
              }
            ]
      }
    ]
  });

  let transitionPrompt = "";
  const transitionRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "transition_check",
      name: "전환 검증 테스트",
      steps: [
        {
          type: "tap",
          selector: { id: "btn_next" },
          expectedScreenAnchors: ["다음"],
          expectedNextScreenAnchors: ["완료 화면"],
          onFailure: "ai_heal"
        }
      ]
    },
    adapter: transitionAdapter,
    geminiClient: {
      decide: (req) => {
        transitionPrompt = req.input;
        return {
          ok: true,
          attempts: 1,
          durationMs: 50,
          answers: {
            recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.92 },
            replaces_failed_step: { type: "noul", noul: 0.9 },
            is_irreversible: { type: "noul", noul: 0.01 }
          }
        };
      }
    }
  });

  assert.equal(transitionRes.ok, true);
  assert.equal(transitionPrompt.includes("transition_mismatch"), true);
});

test("playMacro avoids false screen_mismatch on dynamic screens, retries locally before ai_heal, and taps icon buttons by bounds", () => {
  // 1. Dynamic screen where expectedScreenAnchors changed, but strong target selector IS present -> runs with 0 heal calls
  let healCalls1 = 0;
  let strongBtnClicked = false;
  const dynamicAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            text: "잔액 8,500원 (변경됨)",
            bounds: [10, 10, 400, 60]
          },
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/btn_use_ticket",
            text: "식권 사용",
            clickable: true,
            bounds: [100, 400, 500, 480],
            click: () => {
              strongBtnClicked = true;
              return true;
            }
          }
        ]
      }
    ]
  });

  const resDynamic = playMacro({
    macro: {
      schemaVersion: 1,
      id: "dynamic_anchor_ok",
      name: "동적 화면 테스트",
      steps: [
        {
          type: "tap",
          selector: { id: "btn_use_ticket" },
          expectedScreenAnchors: ["잔액 10,000원"],
          onFailure: "ai_heal"
        }
      ]
    },
    adapter: dynamicAdapter,
    geminiClient: {
      generateJson: () => {
        healCalls1 += 1;
        return { ok: true, data: { thought: "unused", action: { type: "back" } } };
      }
    }
  });
  assert.equal(resDynamic.ok, true);
  assert.equal(strongBtnClicked, true);
  assert.equal(healCalls1, 0);

  // 2. Transient node_not_found resolves on pre-heal local retry -> 0 Gemini ai_heal calls
  let dumpSeq = 0;
  let delayedBtnClicked = false;
  let healCalls2 = 0;
  const transientAdapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => {
      dumpSeq += 1;
      if (dumpSeq === 1) {
        return [{ packageName: "com.example.meal", children: [] }];
      }
      return [
        {
          packageName: "com.example.meal",
          children: [
            {
              packageName: "com.example.meal",
              id: "com.example.meal:id/btn_search_member",
              text: "검색",
              clickable: true,
              bounds: [800, 100, 950, 180],
              click: () => {
                delayedBtnClicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  const resPreHeal = playMacro({
    macro: {
      schemaVersion: 1,
      id: "pre_heal_retry_ok",
      name: "지연 재시도 테스트",
      steps: [
        {
          type: "tap",
          selector: { id: "btn_search_member" },
          onFailure: "ai_heal",
          retryPolicy: { maxRetries: 2, delayMs: 10 }
        }
      ]
    },
    adapter: transientAdapter,
    geminiClient: {
      generateJson: () => {
        healCalls2 += 1;
        return { ok: true, data: { thought: "unused", action: { type: "back" } } };
      }
    }
  });
  assert.equal(resPreHeal.ok, true);
  assert.equal(delayedBtnClicked, true);
  assert.equal(healCalls2, 0);
  assert.equal(resPreHeal.healedCount, 0);

  // 3. Unlabeled icon button ({ className: "ImageView", bounds: [...] }) taps right search icon
  let wrongIconClicks = 0;
  let rightIconClicks = 0;
  const iconAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            text: "식권 사용",
            bounds: [40, 40, 200, 90]
          },
          {
            packageName: "com.example.meal",
            className: "android.widget.ImageView",
            clickable: true,
            bounds: [20, 100, 100, 180],
            click: () => {
              wrongIconClicks += 1;
              return true;
            }
          },
          {
            packageName: "com.example.meal",
            className: "android.widget.ImageView",
            clickable: true,
            bounds: [900, 100, 980, 180],
            click: () => {
              rightIconClicks += 1;
              return true;
            }
          }
        ]
      }
    ]
  });

  const resIcon = playMacro({
    macro: {
      schemaVersion: 1,
      id: "icon_bounds_tap",
      name: "검색 아이콘 탭",
      steps: [
        {
          type: "tap",
          selector: { className: "ImageView", clickable: true, bounds: [902, 102, 978, 178] },
          expectedScreenAnchors: ["식권 사용"],
          onFailure: "ai_heal"
        }
      ]
    },
    adapter: iconAdapter,
    geminiClient: {
      generateJson: () => {
        throw new Error("Should not call heal for valid icon bounds tap");
      }
    }
  });
  assert.equal(resIcon.ok, true);
  assert.equal(wrongIconClicks, 0);
  assert.equal(rightIconClicks, 1);
});

test("playMacro waits for user approval and continues remaining steps on approve, and bypasses prompts when skipPermissions=true with stopBeforePay=false", () => {
  const clicked = [];
  const approvalRequests = [];

  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            id: "btn_pay",
            text: "결제하기",
            clickable: true,
            bounds: [0, 0, 200, 80],
            click: () => {
              clicked.push("pay");
              return true;
            }
          },
          {
            packageName: "com.example.meal",
            id: "btn_done",
            text: "영수증 닫기",
            clickable: true,
            bounds: [0, 100, 200, 180],
            click: () => {
              clicked.push("done");
              return true;
            }
          }
        ]
      }
    ]
  });

  const macro = {
    schemaVersion: 1,
    id: "recorded_sensitive_flow",
    name: "직접 녹화 결제 흐름",
    steps: [
      { type: "confirm_user", summaryMessage: "결제 진행 확인", stopBeforeFinalTap: true },
      { type: "tap", selector: { id: "btn_pay" } },
      { type: "tap", selector: { id: "btn_done" } }
    ]
  };

  // 1. Safe mode ON: requests approval with allowOneTimeOverride=true, waits, and continues to remaining steps when user approves
  const approveDialog = createConfirmDialog({
    uiPresenter: {
      presentApproval: (req) => {
        approvalRequests.push(req);
        return { approved: true, stoppedBeforePay: false, reason: "user_approved" };
      }
    }
  });

  const continuedRes = playMacro({
    macro,
    adapter,
    confirmDialog: approveDialog,
    config: { stopBeforePay: true, skipPermissions: false }
  });
  assert.equal(continuedRes.ok, true);
  assert.equal(continuedRes.status, "finished");
  assert.equal(approvalRequests.length, 2);
  assert.equal(approvalRequests[0].allowOneTimeOverride, true);
  assert.equal(approvalRequests[1].allowOneTimeOverride, true);
  assert.deepEqual(clicked, ["pay", "done"]);

  // 2. Safe mode OFF + skipPermissions ON: runs entire macro with 0 approval prompts
  clicked.length = 0;
  approvalRequests.length = 0;
  const skipRes = playMacro({
    macro,
    adapter,
    confirmDialog: approveDialog,
    config: { stopBeforePay: false, skipPermissions: true }
  });
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.status, "finished");
  assert.equal(approvalRequests.length, 0);
  assert.deepEqual(clicked, ["pay", "done"]);

  // 3. Safe mode ON + skipPermissions ON: safe mode wins and still prompts for approval
  clicked.length = 0;
  approvalRequests.length = 0;
  const safeWinsRes = playMacro({
    macro,
    adapter,
    confirmDialog: approveDialog,
    config: { stopBeforePay: true, skipPermissions: true }
  });
  assert.equal(safeWinsRes.ok, true);
  assert.equal(approvalRequests.length, 2);
  assert.deepEqual(clicked, ["pay", "done"]);
});

test("playMacro pauses at step boundary when token is paused and continues after resume", () => {
  const token = createCancellationToken();
  const events = [];
  let pauseSleeps = 0;

  const adapter = createAutoJsAdapter({
    getRootNode: () => ({
    packageName: "com.example.app",
    bounds: [0, 0, 1080, 2400],
    children: [
      {
        text: "첫번째",
        id: "btn_1",
        className: "android.widget.Button",
        clickable: true,
        bounds: [10, 10, 200, 100],
        click: () => {
          events.push("step1");
          // Simulate user touching screen right after step 1
          token.pause("user_input");
          return true;
        }
      },
      {
        text: "두번째",
        id: "btn_2",
        className: "android.widget.Button",
        clickable: true,
        bounds: [10, 120, 200, 220],
        click: () => {
          events.push("step2");
          return true;
        }
      }
    ]
  })
  });

  adapter.sleep = () => {
    if (token.isPaused()) {
      pauseSleeps += 1;
      if (pauseSleeps === 2) {
        events.push("resumed");
        token.resume();
      }
    }
  };

  const macro = {
    schemaVersion: 1,
    id: "m_pause",
    name: "일시중지 테스트",
    params: [],
    steps: [
      { type: "tap", selector: { id: "btn_1" }, onFailure: "abort" },
      { type: "tap", selector: { id: "btn_2" }, onFailure: "abort" },
      { type: "finish", resultMessage: "완료" }
    ]
  };

  const res = playMacro({ macro, adapter, token });
  assert.equal(res.ok, true);
  assert.equal(pauseSleeps, 2);
  assert.deepEqual(events, ["step1", "resumed", "step2"]);
});

test("playMacro uses saved touch bounds on matching screen without calling Decision-1, and tracks heal attempts per step independently", () => {
  // Part 1: Matching screen with missing accessibility ID uses saved bounds fallback (0 Decision-1 calls)
  let coordClicks = [];
  let decideCalls = 0;

  const sameScreenAdapter = createAutoJsAdapter({
    sleep: () => {},
    clickCoord: (x, y) => {
      coordClicks.push([x, y]);
      return true;
    },
    getWindows: () => [
      {
        packageName: "com.example.shop",
        children: [
          { packageName: "com.example.shop", text: "상품 검색", bounds: [0, 0, 1080, 100] }
        ]
      }
    ]
  });

  const boundsRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "bounds_same_screen",
      name: "검색창 탭",
      steps: [
        {
          type: "tap",
          selector: { id: "com.example.shop:id/schKeyword", bounds: [100, 120, 900, 220] },
          expectedScreenAnchors: ["상품 검색"],
          onFailure: "ai_heal"
        }
      ]
    },
    adapter: sameScreenAdapter,
    geminiClient: {
      decide: () => {
        decideCalls += 1;
        return { ok: true, answers: {} };
      }
    }
  });

  assert.equal(boundsRes.ok, true);
  assert.equal(decideCalls, 0);
  assert.deepEqual(coordClicks, [[500, 170]]);

  // Part 2: Per-step heal attempts (Step 1 uses 2 attempts, Step 2 retries after low_confidence on 1/3 and succeeds on 2/3)
  let step1Fixed = false;
  let step2Fixed = false;
  let healCallIndex = 0;
  const healEvents = [];

  const multiStepAdapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => {
      if (!step1Fixed) {
        return [
          {
            packageName: "com.example.shop",
            children: [
              {
                packageName: "com.example.shop",
                text: "팝업1 닫기",
                clickable: true,
                bounds: [10, 10, 100, 80],
                click: () => {
                  if (healCallIndex >= 2) {
                    step1Fixed = true;
                  }
                  return true;
                }
              }
            ]
          }
        ];
      }
      if (!step2Fixed) {
        return [
          {
            packageName: "com.example.shop",
            children: [
              {
                packageName: "com.example.shop",
                id: "com.example.shop:id/btn_step1",
                text: "1단계",
                clickable: true,
                bounds: [10, 100, 200, 180],
                click: () => true
              },
              {
                packageName: "com.example.shop",
                text: "팝업2 닫기",
                clickable: true,
                bounds: [10, 200, 200, 280],
                click: () => {
                  step2Fixed = true;
                  return true;
                }
              }
            ]
          }
        ];
      }
      return [
        {
          packageName: "com.example.shop",
          children: [
            {
              packageName: "com.example.shop",
              id: "com.example.shop:id/btn_step2",
              text: "2단계",
              clickable: true,
              bounds: [10, 300, 200, 380],
              click: () => true
            }
          ]
        }
      ];
    }
  });

  const perStepRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "per_step_heal",
      name: "단계별 복구 테스트",
      steps: [
        { type: "tap", selector: { id: "btn_step1" }, onFailure: "ai_heal" },
        { type: "tap", selector: { id: "btn_step2" }, onFailure: "ai_heal" }
      ]
    },
    adapter: multiStepAdapter,
    config: { maxHealAttempts: 3, decisionConfidenceThreshold: 0.75 },
    geminiClient: {
      decide: () => {
        healCallIndex += 1;
        // Call 1 (Step 1 attempt 1/3): tap popup1 (doesn't clear yet)
        // Call 2 (Step 1 attempt 2/3): tap popup1 (clears!)
        // Call 3 (Step 2 attempt 1/3): low_confidence -> must retry attempt 2/3 instead of aborting!
        // Call 4 (Step 2 attempt 2/3): tap popup2 (clears!)
        if (healCallIndex === 3) {
          return {
            ok: true,
            attempts: 1,
            answers: {
              recovery_action: { choice: "tap_node_2", confidence: 0.45 },
              replaces_failed_step: { noul: 0.1 },
              is_irreversible: { noul: 0.01 }
            }
          };
        }
        return {
          ok: true,
          attempts: 1,
          answers: {
            recovery_action: { choice: healCallIndex <= 2 ? "tap_node_1" : "tap_node_2", confidence: 0.92 },
            replaces_failed_step: { noul: 0.1 },
            is_irreversible: { noul: 0.01 }
          }
        };
      }
    },
    onProgress: (evt) => {
      if (evt && evt.phase === "ai_heal") {
        healEvents.push({ step: evt.step, attempt: evt.attempt, maxAttempts: evt.maxAttempts });
      }
    }
  });

  assert.equal(perStepRes.ok, true);
  assert.deepEqual(healEvents, [
    { step: 1, attempt: 1, maxAttempts: 3 },
    { step: 1, attempt: 2, maxAttempts: 3 },
    { step: 2, attempt: 1, maxAttempts: 3 },
    { step: 2, attempt: 2, maxAttempts: 3 }
  ]);
  assert.equal(perStepRes.stepResults[0].healAttempts, 2);
  assert.equal(perStepRes.stepResults[1].healAttempts, 2);
});

test("playMacro collects durable Decision-1 healPatches (insert_before & replace), strips volatile nodeIndex, and applyHealPatchesToMacro produces a valid patched macro", () => {
  const macroPlayerMod = require("../src/core/macro_player");
  const schemas = require("../src/ai/schemas");

  let screenState = "main"; // "main" -> (tap addUser) -> "search" -> (tap renamed confirm) -> "done"
  let searchBoxTapped = false;
  let renamedConfirmTapped = false;

  const adapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => {
      if (screenState === "main") {
        return [
          {
            packageName: "com.bizplay.bizzeropay",
            children: [
              {
                packageName: "com.bizplay.bizzeropay",
                id: "addUser",
                text: "직원추가",
                className: "android.widget.TextView",
                clickable: true,
                bounds: [804, 1880, 1020, 2102],
                click: () => {
                  screenState = "search";
                  return true;
                }
              }
            ]
          }
        ];
      }
      return [
        {
          packageName: "com.bizplay.bizzeropay",
          children: [
            {
              packageName: "com.bizplay.bizzeropay",
              id: "schKeyword",
              text: "",
              className: "android.widget.EditText",
              clickable: true,
              editable: true,
              bounds: [60, 220, 960, 320],
              click: () => {
                searchBoxTapped = true;
                return true;
              }
            },
            {
              packageName: "com.bizplay.bizzeropay",
              id: "btnApplyNew",
              text: "적용하기",
              className: "android.widget.Button",
              clickable: true,
              bounds: [100, 1900, 980, 2040],
              click: () => {
                renamedConfirmTapped = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  const origMacro = {
    schemaVersion: 1,
    id: "macro_biz_1",
    name: "함께결제 직원추가",
    targetPackage: "com.bizplay.bizzeropay",
    steps: [
      { type: "tap", selector: { id: "schKeyword" }, onFailure: "ai_heal" },
      { type: "tap", selector: { id: "btnNextOld", text: "다음" }, onFailure: "ai_heal" }
    ]
  };

  let decideCall = 0;
  const playRes = playMacro({
    macro: origMacro,
    adapter: adapter,
    config: { maxHealAttempts: 3, decisionConfidenceThreshold: 0.75 },
    geminiClient: {
      decide: () => {
        decideCall += 1;
        if (decideCall === 1) {
          // Missing intermediate step (직원추가) -> insert_before step 0
          return {
            ok: true,
            attempts: 1,
            answers: {
              recovery_action: { choice: "tap_node_1", confidence: 0.94 },
              replaces_failed_step: { noul: 0.1 },
              is_irreversible: { noul: 0.01 }
            }
          };
        }
        // Renamed button (적용하기) -> replace step 1
        return {
          ok: true,
          attempts: 1,
          answers: {
            recovery_action: { choice: "tap_node_2", confidence: 0.91 },
            replaces_failed_step: { noul: 0.92 },
            is_irreversible: { noul: 0.01 }
          }
        };
      }
    }
  });

  assert.equal(playRes.ok, true);
  assert.equal(searchBoxTapped, true);
  assert.equal(renamedConfirmTapped, true);
  assert.equal(playRes.healPatches.length, 2);

  assert.equal(playRes.healPatches[0].stepIndex, 0);
  assert.equal(playRes.healPatches[0].mode, "insert_before");
  assert.equal(playRes.healPatches[0].step.selector.id, "addUser");
  assert.equal(playRes.healPatches[0].step.selector.nodeIndex, undefined);
  assert.deepEqual(playRes.healPatches[0].step.selector.bounds, [804, 1880, 1020, 2102]);

  assert.equal(playRes.healPatches[1].stepIndex, 1);
  assert.equal(playRes.healPatches[1].mode, "replace");
  assert.equal(playRes.healPatches[1].step.selector.id, "btnApplyNew");
  assert.equal(playRes.healPatches[1].step.selector.nodeIndex, undefined);

  const summary = macroPlayerMod.formatHealPatchSummary(playRes.healPatches);
  assert.equal(summary.includes("1단계 앞 추가"), true);
  assert.equal(summary.includes("직원추가"), true);
  assert.equal(summary.includes("2단계 교체"), true);
  assert.equal(summary.includes("적용하기"), true);

  const applied = macroPlayerMod.applyHealPatchesToMacro(origMacro, playRes.healPatches, 1733000000000);
  assert.equal(applied.ok, true);
  assert.equal(applied.appliedCount, 2);
  assert.equal(applied.macro.steps.length, 3);
  assert.equal(applied.macro.steps[0].selector.id, "addUser");
  assert.equal(applied.macro.steps[1].selector.id, "schKeyword");
  assert.equal(applied.macro.steps[2].selector.id, "btnApplyNew");
  assert.equal(schemas.validateMacroDefinition(applied.macro).valid, true);

  // Ephemeral control actions (back, swipe) must NOT be converted into durable patches
  assert.equal(macroPlayerMod.sanitizeHealedActionForMacro({ type: "back", count: 1 }), null);
  assert.equal(macroPlayerMod.sanitizeHealedActionForMacro({ type: "swipe", direction: "up" }), null);
});

test("playMacro upgrades needsUiUpgrade raw-touch steps via Decision-1 into autoUpgradePatches and falls back to raw coordinates without AI", () => {
  const macroPlayerMod = require("../src/core/macro_player");
  const schemas = require("../src/ai/schemas");

  let viewClicked = 0;
  let coordTaps = [];
  const korailAdapter = createAutoJsAdapter({
    sleep: () => {},
    clickCoord: (x, y) => {
      coordTaps.push([x, y]);
      return true;
    },
    getWindows: () => {
      const parentView = {
        packageName: "com.korail.talk",
        className: "android.view.View",
        clickable: true,
        bounds: [60, 1046, 1020, 1190],
        click: () => {
          viewClicked += 1;
          return true;
        },
        children: []
      };
      const childText = {
        packageName: "com.korail.talk",
        className: "android.widget.TextView",
        text: "열차 조회",
        bounds: [452, 1089, 629, 1147],
        parent: parentView
      };
      parentView.children.push(childText);
      return [
        {
          packageName: "com.korail.talk",
          children: [parentView]
        }
      ];
    }
  });

  const rawMacro = {
    schemaVersion: 1,
    id: "korail_raw_upgrade",
    name: "코레일톡 조회",
    targetPackage: "com.korail.talk",
    steps: [
      {
        type: "tap",
        selector: { bounds: [516, 1094, 564, 1142] },
        recordedPoint: [540, 1118],
        needsUiUpgrade: true,
        expectedScreenAnchors: ["열차 조회"],
        onFailure: "ai_heal"
      }
    ]
  };

  let receivedReason = "";
  const playRes = playMacro({
    macro: rawMacro,
    adapter: korailAdapter,
    config: { decisionConfidenceThreshold: 0.75 },
    geminiClient: {
      decide: (req) => {
        if (req.input.includes("raw_gesture_upgrade")) {
          receivedReason = "raw_gesture_upgrade";
        }
        return {
          ok: true,
          attempts: 1,
          answers: {
            recovery_action: { choice: "tap_node_1", confidence: 0.93 },
            replaces_failed_step: { noul: 0.96 },
            is_irreversible: { noul: 0.01 }
          }
        };
      }
    }
  });

  assert.equal(playRes.ok, true);
  assert.equal(receivedReason, "raw_gesture_upgrade");
  assert.equal(viewClicked, 1);
  assert.equal(playRes.autoUpgradePatches.length, 1);
  assert.equal(playRes.healPatches.length, 0);
  assert.equal(playRes.autoUpgradePatches[0].step.selector.text, "열차 조회");
  assert.deepEqual(playRes.autoUpgradePatches[0].step.selector.bounds, [60, 1046, 1020, 1190]);
  assert.equal(playRes.autoUpgradePatches[0].step.needsUiUpgrade, undefined);
  assert.equal(playRes.autoUpgradePatches[0].step.recordedPoint, undefined);

  const applied = macroPlayerMod.applyHealPatchesToMacro(rawMacro, playRes.autoUpgradePatches, 1733000100000);
  assert.equal(applied.ok, true);
  assert.equal(schemas.validateMacroDefinition(applied.macro).valid, true);
  assert.equal(applied.macro.steps[0].selector.text, "열차 조회");
  assert.equal(applied.macro.steps[0].needsUiUpgrade, undefined);

  // Without geminiClient, Stage 2 local deterministic point-to-UI match still upgrades the raw touch!
  const offlineRes = playMacro({
    macro: rawMacro,
    adapter: korailAdapter,
    geminiClient: null
  });
  assert.equal(offlineRes.ok, true);
  assert.equal(offlineRes.autoUpgradePatches.length, 1);
  assert.equal(offlineRes.autoUpgradePatches[0].upgradeSource, "local_ui_match");
  assert.equal(offlineRes.autoUpgradePatches[0].step.selector.text, "열차 조회");
  assert.deepEqual(offlineRes.autoUpgradePatches[0].step.selector.bounds, [60, 1046, 1020, 1190]);
  assert.equal(offlineRes.autoUpgradePatches[0].step.needsUiUpgrade, undefined);

  // On a pure custom canvas with no matching UI node and no AI, Stage 3 falls back to raw coordinate tap
  coordTaps = [];
  const canvasAdapter = createAutoJsAdapter({
    sleep: () => {},
    clickCoord: (x, y) => {
      coordTaps.push([x, y]);
      return true;
    },
    getWindows: () => [{ packageName: "com.example.canvas", children: [] }]
  });
  const canvasRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "canvas_raw",
      name: "캔버스 탭",
      targetPackage: "com.example.canvas",
      steps: [
        {
          type: "tap",
          selector: { bounds: [516, 1094, 564, 1142] },
          recordedPoint: [540, 1118],
          needsUiUpgrade: true,
          onFailure: "ai_heal"
        }
      ]
    },
    adapter: canvasAdapter,
    geminiClient: null
  });
  assert.equal(canvasRes.ok, true);
  assert.equal(canvasRes.autoUpgradePatches.length, 0);
  assert.deepEqual(coordTaps, [[540, 1118]]);
});

test("playMacro falls back to local UI upgrade when Decision-1 fails/throws and preserves autoUpgradePatches on later stopped_before_pay", () => {
  const coordClicks = [];
  const livePatches = [];

  const siblingAdapter = createAutoJsAdapter({
    sleep: () => {},
    clickCoord: (x, y) => {
      coordClicks.push([x, y]);
      return true;
    },
    getWindows: () => [
      {
        packageName: "com.korail.talk",
        children: [
          {
            packageName: "com.korail.talk",
            className: "android.view.View",
            clickable: true,
            bounds: [60, 1046, 1020, 1190]
          },
          {
            packageName: "com.korail.talk",
            className: "android.widget.TextView",
            text: "열차 조회",
            bounds: [452, 1089, 629, 1147]
          },
          {
            packageName: "com.korail.talk",
            className: "android.widget.Button",
            id: "btn_pay_now",
            text: "결제하기",
            clickable: true,
            bounds: [60, 1900, 1020, 2040]
          }
        ]
      }
    ]
  });

  const macro = {
    schemaVersion: 1,
    id: "korail_sibling_upgrade_stop_pay",
    name: "코레일톡 결제 직전 정지",
    targetPackage: "com.korail.talk",
    steps: [
      {
        type: "tap",
        selector: { bounds: [516, 1094, 564, 1142] },
        recordedPoint: [540, 1118],
        needsUiUpgrade: true,
        onFailure: "ai_heal"
      },
      {
        type: "tap",
        selector: { id: "btn_pay_now", text: "결제하기" },
        onFailure: "abort"
      }
    ]
  };

  // Decision-1 throws transient API error -> Stage 2 local upgrade catches sibling "열차 조회" -> step 2 stops before pay
  const res = playMacro({
    macro: macro,
    adapter: siblingAdapter,
    config: { stopBeforePay: true },
    geminiClient: {
      decide: () => {
        throw new Error("HTTP 503 temporary outage");
      }
    },
    onAutoUpgradePatch: (patch) => {
      livePatches.push(patch);
    }
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, "stopped_before_pay");
  assert.equal(livePatches.length, 1);
  assert.equal(res.autoUpgradePatches.length, 1);
  assert.equal(res.autoUpgradePatches[0].step.selector.text, "열차 조회");
  assert.deepEqual(res.autoUpgradePatches[0].step.selector.bounds, [60, 1046, 1020, 1190]);
  assert.equal(coordClicks.length, 1);
});
