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
      negative: params.negativeText || (params.stopBeforePay ? "직접 확인 후 종료" : "취소")
    };

    if (!params.stopBeforePay || params.allowOneTimeOverride) {
      buildOpts.positive = params.positiveText || "승인 후 계속 진행";
    }

    const rejectResult = {
      approved: false,
      stoppedBeforePay: Boolean(params.stopBeforePay),
      reason: params.stopBeforePay ? "stop_before_pay" : "user_rejected"
    };

    runUi(function () {
      try {
        nativeDialog = dialogs
          .build(buildOpts)
          .on("positive", function () {
            finish({ approved: true, stoppedBeforePay: false, reason: "user_approved" });
          })
          .on("negative", function () {
            finish(rejectResult);
          })
          .on("cancel", function () {
            finish(rejectResult);
          })
          .on("dismiss", function () {
            finish(rejectResult);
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
        if (nativeDialog && typeof nativeDialog.dismiss === "function") {
          runUi(function () {
            try {
              nativeDialog.dismiss();
            } catch (err2) {
              // Ignore dismiss error
            }
          });
        }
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

  let activeFormDialog = null;

  function dismissActiveFormDialog(runUi) {
    if (!activeFormDialog) {
      return;
    }
    const stale = activeFormDialog;
    activeFormDialog = null;
    runUi(function () {
      try {
        if (typeof stale.dismiss === "function") {
          stale.dismiss();
        }
      } catch (err) {
        // Ignore stale dismiss error
      }
    });
  }

  function hasFormFieldOptions(fields) {
    for (let i = 0; i < fields.length; i += 1) {
      const f = fields[i];
      if (f && typeof f === "object" && Array.isArray(f.options) && f.options.length > 0) {
        return true;
      }
    }
    return false;
  }

  function shouldUseMultilineFormDialog(req, fields) {
    if (
      typeof dialogs === "undefined" ||
      !dialogs ||
      typeof dialogs.build !== "function" ||
      typeof android === "undefined" ||
      !android.widget ||
      typeof context === "undefined"
    ) {
      return false;
    }
    if (hasFormFieldOptions(fields)) {
      return false;
    }
    if (req.useFormDialog) {
      return true;
    }
    if (fields.length > 1) {
      return true;
    }
    for (let i = 0; i < fields.length; i += 1) {
      if (fields[i] && typeof fields[i] === "object" && fields[i].multiline) {
        return true;
      }
    }
    return false;
  }

  function presentNativeFormInput(req, fields, token) {
    let decided = false;
    let result = {
      submitted: false,
      cancelled: true,
      values: {},
      reason: "user_cancelled_input"
    };
    let nativeDialog = null;
    const editViews = {};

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
      if (activeFormDialog === nativeDialog) {
        activeFormDialog = null;
      }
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

    // Ensure any previous stale dialog is closed before opening a new one
    dismissActiveFormDialog(runUi);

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
              submitted: false,
              cancelled: true,
              values: {},
              reason: reason || "cancelled"
            });
          })
        : null;

    const dialogTitle = req.title || "입력 확인";
    const promptText =
      typeof req.promptMessage === "string" && req.promptMessage.trim()
        ? req.promptMessage.trim()
        : "";
    const positiveLabel = req.positiveText || "저장";
    const negativeLabel = req.negativeText || "취소";

    runUi(function () {
      try {
        const density =
          context && context.getResources && context.getResources().getDisplayMetrics
            ? Number(context.getResources().getDisplayMetrics().density) || 2
            : 2;
        const dp = function (v) {
          return Math.round(v * density);
        };

        const scrollView = new android.widget.ScrollView(context);
        const container = new android.widget.LinearLayout(context);
        container.setOrientation(android.widget.LinearLayout.VERTICAL);
        container.setPadding(dp(18), dp(12), dp(18), dp(8));

        if (promptText) {
          const guideTv = new android.widget.TextView(context);
          guideTv.setText(promptText);
          guideTv.setTextSize(12);
          guideTv.setPadding(0, 0, 0, dp(10));
          container.addView(guideTv);
        }

        for (let i = 0; i < fields.length; i += 1) {
          const field = fields[i];
          const fieldName = typeof field === "string" ? field : field.name || `field_${i}`;
          const label =
            typeof field === "string" ? field : field.label || field.prompt || fieldName;
          const defaultVal =
            typeof field === "object" && field.default !== undefined ? String(field.default) : "";
          const isMultiline = Boolean(field && typeof field === "object" && field.multiline);

          const labelTv = new android.widget.TextView(context);
          labelTv.setText(label);
          labelTv.setTextSize(12);
          labelTv.setPadding(0, i === 0 ? 0 : dp(8), 0, dp(4));
          container.addView(labelTv);

          const et = new android.widget.EditText(context);
          et.setText(defaultVal);
          et.setTextSize(13);
          if (field && typeof field === "object" && field.hint) {
            et.setHint(String(field.hint));
          }
          if (isMultiline) {
            et.setSingleLine(false);
            et.setMinLines(field.minLines || 3);
            et.setMaxLines(field.maxLines || 6);
            et.setGravity(android.view.Gravity.TOP | android.view.Gravity.START);
            if (android.text && android.text.InputType) {
              et.setInputType(
                android.text.InputType.TYPE_CLASS_TEXT |
                  android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE
              );
            }
          } else {
            et.setSingleLine(true);
          }
          container.addView(et);
          editViews[fieldName] = et;
        }

        scrollView.addView(container);

        const builder = dialogs.build({
          title: dialogTitle,
          customView: scrollView,
          positive: positiveLabel,
          negative: negativeLabel,
          cancelable: true
        });

        builder
          .on("positive", function () {
            const values = {};
            const keys = Object.keys(editViews);
            for (let k = 0; k < keys.length; k += 1) {
              const name = keys[k];
              try {
                values[name] = String(editViews[name].getText() || "").trim();
              } catch (readErr) {
                values[name] = "";
              }
            }
            finish({
              submitted: true,
              values: values
            });
          })
          .on("negative", function () {
            finish({
              submitted: false,
              cancelled: true,
              values: {},
              reason: "user_cancelled_input"
            });
          })
          .on("cancel", function () {
            finish({
              submitted: false,
              cancelled: true,
              values: {},
              reason: "user_cancelled_input"
            });
          })
          .on("dismiss", function () {
            finish({
              submitted: false,
              cancelled: true,
              values: {},
              reason: "user_cancelled_input"
            });
          });

        nativeDialog = builder.show();
        activeFormDialog = nativeDialog;
      } catch (err) {
        finish({
          submitted: false,
          cancelled: true,
          values: {},
          reason: "dialog_error"
        });
      }
    });

    if (latch) {
      try {
        latch["await"]();
      } catch (interrupted) {
        if (nativeDialog && typeof nativeDialog.dismiss === "function") {
          runUi(function () {
            try {
              nativeDialog.dismiss();
            } catch (err2) {
              // Ignore dismiss error
            }
          });
        }
        finish({
          submitted: false,
          cancelled: true,
          values: {},
          reason: "interrupted"
        });
      }
    }

    if (unsubscribe) {
      unsubscribe();
    }

    return result;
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

    const fields =
      Array.isArray(req.fields) && req.fields.length > 0
        ? req.fields
        : [{ name: "value", label: req.promptMessage || "값 입력" }];

    if (shouldUseMultilineFormDialog(req, fields)) {
      return presentNativeFormInput(req, fields, token);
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
