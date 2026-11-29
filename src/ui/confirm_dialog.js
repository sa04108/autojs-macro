"use strict";

/**
 * Sensitive Action Approval & User Input Dialog
 * - Strictly forbids auto-approval timers; requires explicit user tap.
 * - Supports Stop-before-pay default safety mode.
 * - Integrates CancellationToken to dismiss immediately on emergency stop.
 * - Supports injectable uiPresenter for deterministic PC (Node.js) testing.
 */

function createConfirmDialog(options) {
  const opts = options || {};
  const adapter = opts.adapter || null;
  const uiPresenter = opts.uiPresenter || null;

  function presentNativeApproval(params, token) {
    if (typeof dialogs === "undefined" || !dialogs || typeof dialogs.build !== "function") {
      return {
        approved: false,
        stoppedBeforePay: Boolean(params.stopBeforePay),
        reason: "no_dialog_runtime"
      };
    }

    let decided = false;
    let result = {
      approved: false,
      stoppedBeforePay: Boolean(params.stopBeforePay),
      reason: "user_rejected"
    };
    let nativeDialog = null;

    const latch =
      typeof java !== "undefined" && java.util && java.util.concurrent
        ? new java.util.concurrent.CountDownLatch(1)
        : null;

    function finish(res) {
      if (decided) {
        return;
      }
      decided = true;
      result = res;
      if (latch) {
        latch.countDown();
      }
    }

    const runUi =
      adapter && typeof adapter.runOnUi === "function"
        ? adapter.runOnUi
        : function (fn) {
            fn();
          };

    const unsubscribe =
      token && typeof token.onCancel === "function"
        ? token.onCancel(function (reason) {
            if (nativeDialog && typeof nativeDialog.dismiss === "function") {
              runUi(function () {
                try {
                  nativeDialog.dismiss();
                } catch (err) {
                  // Ignore dismiss error
                }
              });
            }
            finish({
              approved: false,
              cancelled: true,
              reason: reason || "cancelled"
            });
          })
        : null;

    const title = params.title || (params.stopBeforePay ? "최종 확인 (결제 직전 정지)" : "민감 액션 승인 요청");
    const content =
      String(params.summaryMessage || "민감한 동작을 실행하려 합니다.") +
      (params.matchedKeyword ? `\n\n감지 키워드: ${params.matchedKeyword}` : "") +
      (params.stopBeforePay
        ? "\n\n※ 안전 모드(Stop-before-pay)가 활성화되어 있습니다. 화면 내용을 직접 확인해 주세요."
        : "");

    const buildOpts = {
      title: title,
      content: content,
      cancelable: false,
      negative: params.stopBeforePay ? "직접 확인 후 종료" : "취소"
    };

    if (!params.stopBeforePay || params.allowOneTimeOverride) {
      buildOpts.positive = "이번 1회 승인 실행";
    }

    runUi(function () {
      try {
        nativeDialog = dialogs
          .build(buildOpts)
          .on("positive", function () {
            finish({ approved: true, stoppedBeforePay: false, reason: "user_approved" });
          })
          .on("negative", function () {
            finish({
              approved: false,
              stoppedBeforePay: Boolean(params.stopBeforePay),
              reason: params.stopBeforePay ? "stop_before_pay" : "user_rejected"
            });
          })
          .show();
      } catch (err) {
        finish({ approved: false, reason: "dialog_error" });
      }
    });

    if (latch) {
      try {
        latch["await"]();
      } catch (interrupted) {
        finish({ approved: false, cancelled: true, reason: "interrupted" });
      }
    }

    if (unsubscribe) {
      unsubscribe();
    }

    return result;
  }

  function requestSensitiveApproval(params) {
    const req = params || {};
    const token = req.token || req.cancellationToken || null;
    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    if (uiPresenter && typeof uiPresenter.presentApproval === "function") {
      const res = uiPresenter.presentApproval(req);
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }
      return res || { approved: false, reason: "user_rejected" };
    }

    // Default Stop-before-pay when no presenter or native dialogs available
    if (typeof dialogs === "undefined") {
      return {
        approved: false,
        stoppedBeforePay: Boolean(req.stopBeforePay),
        reason: req.stopBeforePay ? "stop_before_pay" : "no_presenter"
      };
    }

    return presentNativeApproval(req, token);
  }

  function requestUserInput(params) {
    const req = params || {};
    const token = req.token || req.cancellationToken || null;
    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    if (uiPresenter && typeof uiPresenter.presentInput === "function") {
      const res = uiPresenter.presentInput(req);
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }
      return res || { submitted: false, values: {} };
    }

    if (
      typeof dialogs === "undefined" ||
      !dialogs ||
      (typeof dialogs.rawInput !== "function" && typeof dialogs.select !== "function")
    ) {
      return {
        submitted: false,
        values: {},
        reason: "no_dialog_runtime"
      };
    }

    const fields = Array.isArray(req.fields) && req.fields.length > 0
      ? req.fields
      : [{ name: "value", label: req.promptMessage || "값 입력" }];
    const promptPrefix =
      typeof req.promptMessage === "string" && req.promptMessage.trim()
        ? req.promptMessage.trim()
        : "";
    const values = {};

    for (let i = 0; i < fields.length; i += 1) {
      if (token && typeof token.throwIfCancelled === "function") {
        token.throwIfCancelled();
      }
      const field = fields[i];
      const fieldName = typeof field === "string" ? field : field.name || `field_${i}`;
      const baseLabel =
        typeof field === "string"
          ? field
          : field.label || field.prompt || promptPrefix || fieldName;
      const title =
        promptPrefix && baseLabel !== promptPrefix
          ? `${promptPrefix}\n(${baseLabel})`
          : baseLabel;

      const rawOptions =
        field && typeof field === "object" && Array.isArray(field.options)
          ? field.options
          : null;
      const normalizedOptions = [];
      if (rawOptions) {
        for (let k = 0; k < rawOptions.length; k += 1) {
          const optText = String(rawOptions[k] !== undefined && rawOptions[k] !== null ? rawOptions[k] : "").trim();
          if (optText) {
            normalizedOptions.push(optText);
          }
        }
      }

      if (normalizedOptions.length > 0 && typeof dialogs.select === "function") {
        const selectedIdx = dialogs.select(title, normalizedOptions);
        if (typeof selectedIdx !== "number" || selectedIdx < 0 || selectedIdx >= normalizedOptions.length) {
          return {
            submitted: false,
            cancelled: true,
            values: values,
            reason: "user_cancelled_input"
          };
        }
        values[fieldName] = normalizedOptions[selectedIdx];
        continue;
      }

      if (typeof dialogs.rawInput !== "function") {
        return {
          submitted: false,
          values: values,
          reason: "no_dialog_runtime"
        };
      }

      const defaultVal =
        typeof field === "object" && field.default !== undefined ? String(field.default) : "";

      const entered = dialogs.rawInput(title, defaultVal);
      if (entered === null || entered === undefined) {
        return {
          submitted: false,
          cancelled: true,
          values: values,
          reason: "user_cancelled_input"
        };
      }
      values[fieldName] = String(entered).trim();
    }

    return {
      submitted: true,
      values: values
    };
  }

  return {
    requestSensitiveApproval: requestSensitiveApproval,
    requestUserInput: requestUserInput
  };
}

module.exports = {
  createConfirmDialog: createConfirmDialog
};
