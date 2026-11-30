"use strict";

/**
 * Sliding-history prompt builders for Agent exploration, Self-Healing, and Macro Compilation.
 * - Past steps are compressed to 1-2 line summaries to prevent context bloat.
 * - Only the latest single-step UI tree + compact vars summary are injected.
 */

function compactActionDesc(action) {
  if (!action || typeof action !== "object") {
    return "unknown";
  }
  const parts = [action.type || "unknown"];
  if (action.selector) {
    const sel = action.selector;
    if (sel.text) {
      parts.push(`text="${sel.text}"`);
    } else if (sel.id) {
      parts.push(`id="${sel.id}"`);
    } else if (sel.desc) {
      parts.push(`desc="${sel.desc}"`);
    } else if (sel.nodeIndex !== undefined) {
      parts.push(`nodeIndex=${sel.nodeIndex}`);
    }
  }
  if (action.packageName) {
    parts.push(`pkg="${action.packageName}"`);
  }
  if (action.appName) {
    parts.push(`app="${action.appName}"`);
  }
  if (action.direction) {
    parts.push(`dir=${action.direction}`);
  }
  if (action.expressionType) {
    parts.push(`op=${action.expressionType}`);
  }
  if (action.saveAs) {
    parts.push(`saveAs=${action.saveAs}`);
  }
  return parts.join(" ");
}

function summarizeHistory(history, maxWindow) {
  if (!Array.isArray(history) || history.length === 0) {
    return "No previous steps.";
  }
  const limit = typeof maxWindow === "number" && maxWindow > 0 ? Math.floor(maxWindow) : 8;
  const start = history.length > limit ? history.length - limit : 0;
  const lines = [];

  if (start > 0) {
    lines.push(`(${start} earlier steps omitted)`);
  }

  for (let i = start; i < history.length; i += 1) {
    const item = history[i] || {};
    const stepNum = item.step !== undefined ? item.step : i + 1;
    const actText = compactActionDesc(item.action);
    const status = item.ok === false ? `FAILED(${item.error || item.reason || "err"})` : "OK";
    const hashInfo = item.screenHash ? ` [hash:${item.screenHash}]` : "";
    lines.push(`Step ${stepNum}: ${actText} -> ${status}${hashInfo}`);
  }

  return lines.join("\n");
}

function summarizeVars(vars) {
  if (!vars || typeof vars !== "object") {
    return "{}";
  }
  const keys = Object.keys(vars);
  if (keys.length === 0) {
    return "{}";
  }

  const summary = {};
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const val = vars[k];
    if (val === null || val === undefined || typeof val === "number" || typeof val === "boolean") {
      summary[k] = val;
    } else if (typeof val === "string") {
      summary[k] = val.length > 80 ? val.slice(0, 77) + "..." : val;
    } else if (Array.isArray(val)) {
      summary[k] = {
        type: "array",
        length: val.length,
        preview: val.slice(0, 5)
      };
    } else if (typeof val === "object") {
      const subKeys = Object.keys(val);
      const previewObj = {};
      const maxPreview = subKeys.length > 5 ? 5 : subKeys.length;
      for (let j = 0; j < maxPreview; j += 1) {
        const sk = subKeys[j];
        const sv = val[sk];
        if (sv && typeof sv === "object" && sv.value !== undefined) {
          previewObj[sk] = sv.value;
        } else if (typeof sv === "number" || typeof sv === "string" || typeof sv === "boolean") {
          previewObj[sk] = sv;
        } else {
          previewObj[sk] = "[object]";
        }
      }
      summary[k] = {
        type: "object",
        keyCount: subKeys.length,
        preview: previewObj
      };
    }
  }

  return JSON.stringify(summary);
}

function serializeScreenDump(screenDump) {
  if (!screenDump || typeof screenDump !== "object") {
    return "{}";
  }
  return JSON.stringify({
    packageName: screenDump.packageName || "",
    screenHash: screenDump.screenHash || "",
    hasLoadingIndicator: Boolean(screenDump.hasLoadingIndicator),
    tree: Array.isArray(screenDump.tree) ? screenDump.tree : []
  });
}

function compactSnapshotDesc(snap) {
  if (!snap || typeof snap !== "object") {
    return "";
  }
  const parts = [];
  if (snap.id) {
    parts.push(`id="${snap.id}"`);
  }
  if (snap.text) {
    parts.push(`text="${snap.text}"`);
  }
  if (snap.desc) {
    parts.push(`desc="${snap.desc}"`);
  }
  if (parts.length === 0 && snap.className) {
    parts.push(`class="${snap.className}"`);
  }
  if (Array.isArray(snap.bounds) && snap.bounds.length >= 4) {
    parts.push(`bounds=[${snap.bounds.slice(0, 4).join(",")}]`);
  }
  return parts.join(" ");
}

function summarizeDemonstration(demo, options) {
  if (!demo || typeof demo !== "object" || !Array.isArray(demo.steps) || demo.steps.length === 0) {
    return "";
  }
  const opts = options || {};
  const maxSteps = typeof opts.maxSteps === "number" && opts.maxSteps > 0 ? Math.floor(opts.maxSteps) : 20;
  const lines = [];

  lines.push(`Title: ${demo.title || demo.id || "Recorded Demo"}`);
  if (demo.targetPackage) {
    lines.push(`TargetPackage: ${demo.targetPackage}`);
  }
  if (demo.userNote) {
    lines.push(`IntentNote: ${demo.userNote}`);
  }
  lines.push("Steps:");

  const count = demo.steps.length > maxSteps ? maxSteps : demo.steps.length;
  for (let i = 0; i < count; i += 1) {
    const s = demo.steps[i];
    if (!s) {
      continue;
    }
    const seq = s.seq !== undefined ? s.seq : i + 1;
    const pieces = [`${seq}. ${s.eventType || "unknown"}`];
    const targetText = compactSnapshotDesc(s.targetSnapshot);
    if (targetText) {
      pieces.push(targetText);
    }
    if (s.value !== undefined && s.value !== null && s.value !== "") {
      pieces.push(`value="${String(s.value)}"`);
    }
    if (s.direction) {
      pieces.push(`dir=${s.direction}`);
    }
    if (Array.isArray(s.screenAnchors) && s.screenAnchors.length > 0) {
      pieces.push(`screen=[${s.screenAnchors.slice(0, 3).join(", ")}]`);
    }
    if (Array.isArray(s.nextScreenAnchors) && s.nextScreenAnchors.length > 0) {
      pieces.push(`-> next=[${s.nextScreenAnchors.slice(0, 3).join(", ")}]`);
    }
    lines.push(pieces.join(" "));
  }

  if (demo.steps.length > count) {
    lines.push(`(${demo.steps.length - count} more steps omitted)`);
  }

  return lines.join("\n");
}

function buildAgentStepPrompt(params) {
  const opts = params || {};
  const goal = String(opts.goal || "");
  const stepNumber = opts.stepNumber || 1;
  const maxSteps = opts.maxSteps || 25;
  const historyText = summarizeHistory(opts.history, opts.maxHistoryWindow || 8);
  const varsText = summarizeVars(opts.vars);
  const screenText = serializeScreenDump(opts.screenDump);
  const demoText = opts.demonstration ? summarizeDemonstration(opts.demonstration) : "";

  const rules = [
    "You are an Android UI automation agent running on AutoJs6.",
    "Return ONLY valid JSON matching the requested schema: { thought, action, needVision? }.",
    "Rules:",
    "1. Choose exactly ONE next action from the allowed Action DSL types.",
    "2. Prefer stable selectors (id, text, desc) and use nodeIndex only from the CURRENT screen tree.",
    "3. For math/settlement, ALWAYS use the whitelisted compute action (water_fill_equalize, equal_split, sum, diff). Never write JS code.",
    "4. Before any irreversible payment/transfer/delete action, use confirm_user with a clear summaryMessage.",
    "5. If required information (amount, target person, etc.) is missing or multiple UI choices are ambiguous, DO NOT guess — emit action.type = 'ask_user' with promptMessage, fields (include options array for multiple-choice selections), and askPurpose ('clarify_once' for one-time disambiguation during recording, or 'runtime_param' for values that change on every replay).",
    "6. If the goal is achieved, emit action.type = 'finish' with resultMessage.",
    "7. If a needed icon/button (e.g. search magnifying glass, close X, or unlabeled ImageView) cannot be identified reliably from text/desc in the CURRENT screen tree, set needVision: true or target its bounds from the Reference Demonstration.",
    "8. For action.type = 'input', default is fast direct injection (inputMethod: 'inject'). If the app did not enable the next button/screen after a previous input or requires real keystrokes, set inputMethod: 'keyboard' to tap the soft keyboard keys directly."
  ];

  if (demoText) {
    rules.push(
      "9. A Reference Demonstration recorded by the user is provided. Follow its proven navigation flow and stable selectors (including bounds for unlabeled icon buttons), but adapt values, insert extra steps, or skip steps as needed to satisfy the current Goal using the CURRENT screen tree. If the current screen package does not match TargetPackage, launch TargetPackage first."
    );
  }

  const systemInstruction = rules.join("\n");

  const sections = [
    `[Goal]\n${goal}`,
    `[Progress]\nStep ${stepNumber} of ${maxSteps}`
  ];

  if (demoText) {
    sections.push(`[Reference Demonstration]\n${demoText}`);
  }

  sections.push(
    `[Recent History]\n${historyText}`,
    `[Session Variables]\n${varsText}`,
    `[Current Screen UI Tree]\n${screenText}`
  );

  if (opts.stuckFeedback) {
    sections.push(`[IMPORTANT FEEDBACK - STUCK DETECTED]\n${opts.stuckFeedback}`);
  }

  return {
    systemInstruction: systemInstruction,
    userPrompt: sections.join("\n\n")
  };
}

function buildDemoSummaryPrompt(params) {
  const opts = params || {};
  const demo = opts.demonstration || opts.demo || null;
  const demoText = summarizeDemonstration(demo, { maxSteps: 25 });

  const systemInstruction = [
    "You are an assistant that infers a user's automation intent from a recorded Android UI demonstration.",
    "Return ONLY valid JSON matching { title, userNote }.",
    "Rules:",
    "1. Write concise natural Korean.",
    "2. title: short name under 25 characters (e.g., '정산 금액 입력 시범').",
    "3. userNote: one clear sentence summarizing what the user did and which values/options may change on future runs.",
    "4. Never include sensitive personal data or passwords."
  ].join("\n");

  const userPrompt = [
    `[Recorded Demonstration]\n${demoText || "(empty)"}`
  ].join("\n\n");

  return {
    systemInstruction: systemInstruction,
    userPrompt: userPrompt
  };
}

function summarizeRemainingSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return "";
  }
  const lines = [];
  const limit = steps.length > 5 ? 5 : steps.length;
  for (let i = 0; i < limit; i += 1) {
    lines.push(`${i + 1}. ${compactActionDesc(steps[i])}`);
  }
  return lines.join("\n");
}

function buildHealStepPrompt(params) {
  const opts = params || {};
  const systemInstruction = [
    "You are an Android UI self-healing assistant for a saved macro.",
    "A macro step failed due to a popup, UI layout change, renamed button, or missing element.",
    "Return ONLY valid JSON: { thought, action, replacesFailedStep, continueHealing, needVision? } with ONE recovery action.",
    "Rules:",
    "1. If the failed button/field still exists under a changed label/id/location or a different flow is needed, perform the intended step directly on the CURRENT UI tree and set replacesFailedStep = true so the macro advances to the next step without retrying the stale selector.",
    "2. If a popup/dialog/toast or wrong intermediate screen is blocking the target, emit an action to dismiss/navigate back toward the target screen and set replacesFailedStep = false.",
    "3. Set continueHealing = true only if additional recovery actions will still be required after this one before the macro can proceed or retry."
  ].join("\n");

  const sections = [
    `[Macro Goal]\n${opts.goal || ""}`,
    `[Failed Step]\n${JSON.stringify(opts.failedStep || {})}`,
    `[Failure Reason]\n${opts.failureReason || "element_not_found"}`
  ];

  if (opts.healAttempt && opts.maxHealAttempts) {
    sections.push(`[Heal Attempt]\n${opts.healAttempt} of ${opts.maxHealAttempts}`);
  }
  if (opts.aiGuidance) {
    sections.push(`[User Guidance]\n${String(opts.aiGuidance)}`);
  }
  const demoText = opts.demonstration ? summarizeDemonstration(opts.demonstration, { maxSteps: 20 }) : "";
  if (demoText) {
    sections.push(`[Reference Demonstration]\n${demoText}`);
  }
  const remainingText = summarizeRemainingSteps(opts.remainingSteps);
  if (remainingText) {
    sections.push(`[Remaining Macro Steps]\n${remainingText}`);
  }

  sections.push(
    `[Session Variables]\n${summarizeVars(opts.vars)}`,
    `[Current Screen UI Tree]\n${serializeScreenDump(opts.screenDump)}`
  );

  return {
    systemInstruction: systemInstruction,
    userPrompt: sections.join("\n\n")
  };
}

function buildHybridMacroPrompt(params) {
  const opts = params || {};
  const demo = opts.demonstration || opts.demo || null;
  const demoText = summarizeDemonstration(demo, { maxSteps: 30 });
  const guidance = String(opts.guidance || "").trim();
  const macroName = String(opts.macroName || "").trim();

  const systemInstruction = [
    "You are a hybrid macro architect converting a user's recorded Android demonstration + natural-language guidance into a reusable Hybrid Macro JSON (schemaVersion: 1).",
    "Return ONLY valid JSON matching { name, targetPackage, params, stepsJson, summary }.",
    "CRITICAL RULES:",
    "1. Keep deterministic navigation and fixed clicks/inputs as fast 0-token steps (launch_app, tap, input, swipe, back, wait_for) using stable selectors (id, text, desc, className) from the demonstration. NEVER include 'nodeIndex'. For unlabeled icon buttons (no id/text/desc), preserve className + bounds (or bounds) from the demonstration instead of inventing a nonexistent text selector.",
    "2. Wherever the user's guidance requires AI judgment, dynamic reading/calculation, selection among changing items, or screen adaptation, emit { \"type\": \"ai_step\", \"instruction\": \"...\", \"maxSteps\": 8, \"stopCondition\": \"...\", \"onFailure\": \"abort\" }.",
    "3. For values that change per run (e.g. amount, recipient, keyword), parameterize them with {{paramName}} in step values or ai_step.instruction and declare them in params.",
    "4. Preserve expectedScreenAnchors / expectedNextScreenAnchors arrays from the demonstration on deterministic tap/input/swipe steps when available so screen mismatches are detected immediately.",
    "5. Keep confirm_user before irreversible payment/transfer/delete actions."
  ].join("\n");

  const sections = [];
  if (macroName) {
    sections.push(`[Requested Macro Name]\n${macroName}`);
  }
  sections.push(
    `[User AI Intervention Guidance]\n${guidance || "필요한 판단/변형 구간에만 ai_step을 배치하고 나머지 이동은 0-토큰 고정 스텝으로 유지"}`
  );
  sections.push(`[Recorded Demonstration]\n${demoText || "(empty)"}`);

  return {
    systemInstruction: systemInstruction,
    userPrompt: sections.join("\n\n")
  };
}

function buildMacroCompilePrompt(params) {
  const opts = params || {};
  const systemInstruction = [
    "You are a macro compiler converting a successful execution trace into a reusable Macro JSON (schemaVersion: 1).",
    "CRITICAL RULES:",
    "1. NEVER include volatile 'nodeIndex' in any selector.",
    "2. Normalize selectors using stable attributes (id, text, desc, className) from resolvedNodeSnapshot.",
    "3. Parameterize user-specific inputs (e.g., totalAmount, participants) using {{paramName}} templates.",
    "4. Set appropriate onFailure ('retry' | 'ai_heal' | 'abort') and keep confirm_user before irreversible actions."
  ].join("\n");

  const userPrompt = [
    `[Goal]\n${opts.goal || ""}`,
    `[Target Package]\n${opts.targetPackage || ""}`,
    `[Successful Trace]\n${JSON.stringify(opts.trace || [])}`
  ].join("\n\n");

  return {
    systemInstruction: systemInstruction,
    userPrompt: userPrompt
  };
}

module.exports = {
  summarizeHistory: summarizeHistory,
  summarizeVars: summarizeVars,
  summarizeDemonstration: summarizeDemonstration,
  buildAgentStepPrompt: buildAgentStepPrompt,
  buildDemoSummaryPrompt: buildDemoSummaryPrompt,
  buildHealStepPrompt: buildHealStepPrompt,
  buildHybridMacroPrompt: buildHybridMacroPrompt,
  buildMacroCompilePrompt: buildMacroCompilePrompt
};
