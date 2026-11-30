"use strict";

/**
 * Action DSL & Macro JSON Schema Definitions and Runtime Validators.
 * - Enforces whitelist-only compute operations (no dynamic code execution).
 * - Forbids volatile nodeIndex in saved Macro definitions (schemaVersion: 1).
 */

const computeSandbox = require("../primitives/compute_sandbox");

const MACRO_SCHEMA_VERSION = 1;

const ACTION_TYPES = [
  "launch_app",
  "tap",
  "input",
  "back",
  "swipe",
  "wait_for",
  "assert",
  "scan_scroll_list",
  "compute",
  "apply_scroll_inputs",
  "ask_user",
  "confirm_user",
  "finish"
];

const MACRO_ONLY_ACTION_TYPES = ["ai_step"];

const ON_FAILURE_POLICIES = ["retry", "ai_heal", "abort"];

const VALID_SWIPE_DIRECTIONS = ["up", "down", "left", "right"];

const VALID_INPUT_METHODS = ["inject", "keyboard"];

const SELECTOR_KEYS = [
  "id",
  "text",
  "textContains",
  "desc",
  "descContains",
  "className",
  "bounds",
  "nodeIndex",
  "clickable",
  "editable",
  "scrollable",
  "checked",
  "enabled"
];

function buildSelectorSchema() {
  return {
    type: "OBJECT",
    properties: {
      id: { type: "STRING" },
      text: { type: "STRING" },
      textContains: { type: "STRING" },
      desc: { type: "STRING" },
      descContains: { type: "STRING" },
      className: { type: "STRING" },
      bounds: {
        type: "ARRAY",
        items: { type: "INTEGER" }
      },
      nodeIndex: { type: "INTEGER" },
      clickable: { type: "BOOLEAN" },
      editable: { type: "BOOLEAN" },
      scrollable: { type: "BOOLEAN" }
    }
  };
}

function buildAgentStepResponseSchema() {
  return {
    type: "OBJECT",
    properties: {
      thought: {
        type: "STRING",
        description: "Concise reasoning for the next single action"
      },
      needVision: {
        type: "BOOLEAN",
        description: "Set true only if UI tree lacks necessary visual information"
      },
      action: {
        type: "OBJECT",
        properties: {
          type: {
            type: "STRING",
            enum: ACTION_TYPES.slice()
          },
          appName: { type: "STRING" },
          packageName: { type: "STRING" },
          selector: buildSelectorSchema(),
          longClick: { type: "BOOLEAN" },
          containerSelector: buildSelectorSchema(),
          totalSummarySelector: buildSelectorSchema(),
          scrollToTop: { type: "BOOLEAN" },
          expectedTotal: { type: "STRING" },
          value: { type: "STRING" },
          inputMethod: {
            type: "STRING",
            enum: VALID_INPUT_METHODS.slice(),
            description:
              "Use 'keyboard' to tap real soft-keyboard keys when the app ignores direct setText/paste; default 'inject'"
          },
          clearFirst: { type: "BOOLEAN" },
          dismissKeyboard: { type: "BOOLEAN" },
          count: { type: "INTEGER" },
          direction: { type: "STRING", enum: VALID_SWIPE_DIRECTIONS.slice() },
          timeoutMs: { type: "INTEGER" },
          expectedText: { type: "STRING" },
          operator: { type: "STRING" },
          saveAs: { type: "STRING" },
          expressionType: {
            type: "STRING",
            enum: computeSandbox.WHITELIST_OPERATIONS.slice()
          },
          dataVar: { type: "STRING" },
          itemRuleJson: {
            type: "STRING",
            description: "JSON-encoded itemRule object for scan_scroll_list / apply_scroll_inputs"
          },
          inputVarsJson: {
            type: "STRING",
            description: "JSON-encoded inputVars map for compute"
          },
          paramsJson: {
            type: "STRING",
            description: "JSON-encoded params object for compute"
          },
          fields: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                name: { type: "STRING" },
                label: { type: "STRING" },
                type: { type: "STRING" },
                options: {
                  type: "ARRAY",
                  items: { type: "STRING" }
                }
              },
              required: ["name"]
            }
          },
          promptMessage: { type: "STRING" },
          askPurpose: {
            type: "STRING",
            enum: ["clarify_once", "runtime_param"]
          },
          summaryMessage: { type: "STRING" },
          stopBeforeFinalTap: { type: "BOOLEAN" },
          resultMessage: { type: "STRING" }
        },
        required: ["type"]
      }
    },
    required: ["thought", "action"]
  };
}

function buildDemoSummaryResponseSchema() {
  return {
    type: "OBJECT",
    properties: {
      title: {
        type: "STRING",
        description: "Short descriptive Korean title for the recorded demonstration (under 30 characters)"
      },
      userNote: {
        type: "STRING",
        description: "Concise one-line Korean summary of the user's intent and what inputs may vary on future runs"
      }
    },
    required: ["title", "userNote"]
  };
}

function buildHealStepResponseSchema() {
  const base = buildAgentStepResponseSchema();
  base.properties.replacesFailedStep = {
    type: "BOOLEAN",
    description:
      "Set true when this recovery action directly fulfills the failed step on an updated UI so the original failed selector should NOT be retried."
  };
  base.properties.continueHealing = {
    type: "BOOLEAN",
    description:
      "Set true when additional recovery steps are needed after this action before retrying or continuing the macro."
  };
  return base;
}

function buildHybridMacroResponseSchema() {
  return {
    type: "OBJECT",
    properties: {
      name: {
        type: "STRING",
        description: "Concise Korean name for the compiled hybrid macro (under 40 characters)"
      },
      targetPackage: {
        type: "STRING",
        description: "Primary Android package name of the target app"
      },
      params: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING" },
            label: { type: "STRING" },
            type: { type: "STRING" },
            required: { type: "BOOLEAN" },
            default: { type: "STRING" }
          },
          required: ["name"]
        }
      },
      stepsJson: {
        type: "STRING",
        description:
          "JSON-encoded array of Macro Action steps. Deterministic steps use stable selectors (id/text/desc/className, never nodeIndex); AI judgment/adaptation points use type='ai_step'."
      },
      summary: {
        type: "STRING",
        description: "Short Korean summary describing where 0-token steps and ai_step are used"
      }
    },
    required: ["name", "stepsJson"]
  };
}

function normalizeActionJsonFields(action) {
  const errors = [];
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return { action: action, errors: errors };
  }

  const pairs = [
    { jsonKey: "itemRuleJson", targetKey: "itemRule" },
    { jsonKey: "inputVarsJson", targetKey: "inputVars" },
    { jsonKey: "paramsJson", targetKey: "params" }
  ];

  for (let i = 0; i < pairs.length; i += 1) {
    const jsonKey = pairs[i].jsonKey;
    const targetKey = pairs[i].targetKey;
    if (action[targetKey] === undefined && typeof action[jsonKey] === "string" && action[jsonKey].trim()) {
      try {
        const parsed = JSON.parse(action[jsonKey]);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          errors.push(`${jsonKey} must decode to a JSON object`);
        } else {
          action[targetKey] = parsed;
        }
      } catch (err) {
        errors.push(`${jsonKey} is not valid JSON`);
      }
    }
  }

  return { action: action, errors: errors };
}

function validateSelector(selector, options) {
  const opts = options || {};
  const errors = [];

  if (!selector || typeof selector !== "object" || Array.isArray(selector)) {
    return { valid: false, errors: ["selector must be a non-null object"] };
  }

  if (opts.forbidNodeIndex && selector.nodeIndex !== undefined) {
    errors.push("volatile nodeIndex is forbidden in saved macro selectors");
  }

  if (selector.nodeIndex !== undefined) {
    if (
      typeof selector.nodeIndex !== "number" ||
      Math.floor(selector.nodeIndex) !== selector.nodeIndex ||
      selector.nodeIndex < 1
    ) {
      errors.push("selector.nodeIndex must be a positive integer");
    }
  }

  let hasAnyCriterion = false;
  for (let i = 0; i < SELECTOR_KEYS.length; i += 1) {
    const k = SELECTOR_KEYS[i];
    if (selector[k] !== undefined) {
      hasAnyCriterion = true;
      break;
    }
  }

  if (!hasAnyCriterion) {
    errors.push("selector must specify at least one matching criterion");
  }

  return {
    valid: errors.length === 0,
    errors: errors
  };
}

function checkItemRuleForNodeIndex(itemRule, errors) {
  if (!itemRule || typeof itemRule !== "object") {
    return;
  }
  if (itemRule.rowSelector && itemRule.rowSelector.nodeIndex !== undefined) {
    errors.push("volatile nodeIndex is forbidden in itemRule.rowSelector");
  }
  if (itemRule.inputSelector && itemRule.inputSelector.nodeIndex !== undefined) {
    errors.push("volatile nodeIndex is forbidden in itemRule.inputSelector");
  }
  if (itemRule.valueSelector && itemRule.valueSelector.nodeIndex !== undefined) {
    errors.push("volatile nodeIndex is forbidden in itemRule.valueSelector");
  }
  if (itemRule.fields && typeof itemRule.fields === "object") {
    const fieldKeys = Object.keys(itemRule.fields);
    for (let i = 0; i < fieldKeys.length; i += 1) {
      const fSpec = itemRule.fields[fieldKeys[i]];
      if (fSpec && typeof fSpec === "object" && fSpec.nodeIndex !== undefined) {
        errors.push(`volatile nodeIndex is forbidden in itemRule.fields.${fieldKeys[i]}`);
      }
    }
  }
}

function validateAction(action, options) {
  const opts = options || {};
  const errors = [];

  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return { valid: false, errors: ["action must be an object"] };
  }

  const normalized = normalizeActionJsonFields(action);
  for (let n = 0; n < normalized.errors.length; n += 1) {
    errors.push(normalized.errors[n]);
  }

  const type = action.type;
  const allowMacroSteps = Boolean(opts.allowMacroSteps);
  const isAllowedType =
    typeof type === "string" &&
    (ACTION_TYPES.indexOf(type) !== -1 ||
      (allowMacroSteps && MACRO_ONLY_ACTION_TYPES.indexOf(type) !== -1));
  if (!isAllowedType) {
    errors.push(`unsupported action type: ${String(type)}`);
    return { valid: false, errors: errors };
  }

  if (type === "launch_app") {
    const hasApp = typeof action.appName === "string" && action.appName.trim().length > 0;
    const hasPkg = typeof action.packageName === "string" && action.packageName.trim().length > 0;
    if (!hasApp && !hasPkg) {
      errors.push("launch_app requires appName or packageName");
    }
  } else if (type === "tap" || type === "wait_for" || type === "assert") {
    const selRes = validateSelector(action.selector, opts);
    if (!selRes.valid) {
      for (let i = 0; i < selRes.errors.length; i += 1) {
        errors.push(`${type}: ${selRes.errors[i]}`);
      }
    }
  } else if (type === "input") {
    const selRes2 = validateSelector(action.selector, opts);
    if (!selRes2.valid) {
      for (let j = 0; j < selRes2.errors.length; j += 1) {
        errors.push(`input: ${selRes2.errors[j]}`);
      }
    }
    if (action.value === undefined || action.value === null) {
      errors.push("input requires value");
    }
    if (
      action.inputMethod !== undefined &&
      (typeof action.inputMethod !== "string" ||
        VALID_INPUT_METHODS.indexOf(action.inputMethod.toLowerCase()) === -1)
    ) {
      errors.push("input.inputMethod must be 'inject' or 'keyboard'");
    }
  } else if (type === "back") {
    if (
      action.count !== undefined &&
      (typeof action.count !== "number" || action.count < 1 || Math.floor(action.count) !== action.count)
    ) {
      errors.push("back.count must be a positive integer");
    }
  } else if (type === "swipe") {
    const hasDir =
      typeof action.direction === "string" &&
      VALID_SWIPE_DIRECTIONS.indexOf(action.direction.toLowerCase()) !== -1;
    const hasCoords =
      Array.isArray(action.from) &&
      action.from.length >= 2 &&
      Array.isArray(action.to) &&
      action.to.length >= 2;
    if (!hasDir && !hasCoords) {
      errors.push("swipe requires valid direction (up/down/left/right) or from/to coordinates");
    }
    if (action.containerSelector) {
      const cSel = validateSelector(action.containerSelector, opts);
      if (!cSel.valid) {
        errors.push("swipe.containerSelector: " + cSel.errors.join("; "));
      }
    }
  } else if (type === "scan_scroll_list") {
    if (typeof action.saveAs !== "string" || !action.saveAs.trim()) {
      errors.push("scan_scroll_list requires non-empty saveAs");
    }
    if (action.containerSelector) {
      const cSel2 = validateSelector(action.containerSelector, opts);
      if (!cSel2.valid) {
        errors.push("scan_scroll_list.containerSelector: " + cSel2.errors.join("; "));
      }
    }
    if (opts.forbidNodeIndex) {
      checkItemRuleForNodeIndex(action.itemRule, errors);
    }
  } else if (type === "compute") {
    const op = action.expressionType;
    if (typeof op !== "string" || computeSandbox.WHITELIST_OPERATIONS.indexOf(op) === -1) {
      errors.push(`compute.expressionType "${String(op)}" is not in whitelist`);
    }
    if (typeof action.saveAs !== "string" || !action.saveAs.trim()) {
      errors.push("compute requires non-empty saveAs");
    }
  } else if (type === "apply_scroll_inputs") {
    const hasDataVar = typeof action.dataVar === "string" && action.dataVar.trim().length > 0;
    const hasDataMap = action.dataMap && typeof action.dataMap === "object";
    if (!hasDataVar && !hasDataMap) {
      errors.push("apply_scroll_inputs requires dataVar or dataMap");
    }
    if (action.containerSelector) {
      const cSel3 = validateSelector(action.containerSelector, opts);
      if (!cSel3.valid) {
        errors.push("apply_scroll_inputs.containerSelector: " + cSel3.errors.join("; "));
      }
    }
    if (action.totalSummarySelector) {
      const tSel = validateSelector(action.totalSummarySelector, opts);
      if (!tSel.valid) {
        errors.push("apply_scroll_inputs.totalSummarySelector: " + tSel.errors.join("; "));
      }
    }
    if (opts.forbidNodeIndex) {
      checkItemRuleForNodeIndex(action.itemRule, errors);
    }
  } else if (type === "ask_user") {
    const hasPrompt = typeof action.promptMessage === "string" && action.promptMessage.trim().length > 0;
    const hasFields = Array.isArray(action.fields) && action.fields.length > 0;
    if (!hasPrompt && !hasFields) {
      errors.push("ask_user requires promptMessage or fields");
    }
    if (
      action.askPurpose !== undefined &&
      action.askPurpose !== "clarify_once" &&
      action.askPurpose !== "runtime_param"
    ) {
      errors.push(`ask_user.askPurpose "${String(action.askPurpose)}" must be "clarify_once" or "runtime_param"`);
    }
  } else if (type === "confirm_user") {
    if (typeof action.summaryMessage !== "string" || !action.summaryMessage.trim()) {
      errors.push("confirm_user requires non-empty summaryMessage");
    }
  } else if (type === "finish") {
    if (typeof action.resultMessage !== "string" || !action.resultMessage.trim()) {
      errors.push("finish requires non-empty resultMessage");
    }
  } else if (type === "ai_step") {
    if (typeof action.instruction !== "string" || !action.instruction.trim()) {
      errors.push("ai_step requires non-empty instruction");
    }
    if (action.maxSteps !== undefined) {
      if (
        typeof action.maxSteps !== "number" ||
        Math.floor(action.maxSteps) !== action.maxSteps ||
        action.maxSteps < 1 ||
        action.maxSteps > 30
      ) {
        errors.push("ai_step.maxSteps must be an integer between 1 and 30");
      }
    }
    if (action.stopCondition !== undefined && typeof action.stopCondition !== "string") {
      errors.push("ai_step.stopCondition must be a string");
    }
    if (action.saveAs !== undefined && typeof action.saveAs !== "string") {
      errors.push("ai_step.saveAs must be a string");
    }
  }

  return {
    valid: errors.length === 0,
    errors: errors
  };
}

function validateAgentResponse(response) {
  const errors = [];
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    return { valid: false, errors: ["agent response must be a JSON object"] };
  }
  if (typeof response.thought !== "string" || !response.thought.trim()) {
    errors.push("agent response requires non-empty thought string");
  }
  const actRes = validateAction(response.action, { forbidNodeIndex: false });
  if (!actRes.valid) {
    for (let i = 0; i < actRes.errors.length; i += 1) {
      errors.push(actRes.errors[i]);
    }
  }
  return {
    valid: errors.length === 0,
    errors: errors
  };
}

function validateMacroDefinition(macro) {
  const errors = [];
  if (!macro || typeof macro !== "object" || Array.isArray(macro)) {
    return { valid: false, errors: ["macro definition must be an object"] };
  }

  if (macro.schemaVersion !== MACRO_SCHEMA_VERSION) {
    errors.push(
      `unsupported schemaVersion: ${String(macro.schemaVersion)} (expected ${MACRO_SCHEMA_VERSION})`
    );
  }
  if (typeof macro.id !== "string" || !macro.id.trim()) {
    errors.push("macro.id must be a non-empty string");
  }
  if (typeof macro.name !== "string" || !macro.name.trim()) {
    errors.push("macro.name must be a non-empty string");
  }

  if (macro.sourceDemoId !== undefined && typeof macro.sourceDemoId !== "string") {
    errors.push("macro.sourceDemoId must be a string");
  }
  if (macro.aiGuidance !== undefined && typeof macro.aiGuidance !== "string") {
    errors.push("macro.aiGuidance must be a string");
  }

  if (macro.params !== undefined) {
    if (!Array.isArray(macro.params)) {
      errors.push("macro.params must be an array");
    } else {
      for (let p = 0; p < macro.params.length; p += 1) {
        const param = macro.params[p];
        if (!param || typeof param !== "object" || typeof param.name !== "string" || !param.name.trim()) {
          errors.push(`macro.params[${p}] must have a non-empty name`);
        }
      }
    }
  }

  if (!Array.isArray(macro.steps) || macro.steps.length === 0) {
    errors.push("macro.steps must be a non-empty array");
  } else {
    for (let s = 0; s < macro.steps.length; s += 1) {
      const step = macro.steps[s];
      const stepRes = validateAction(step, { forbidNodeIndex: true, allowMacroSteps: true });
      if (!stepRes.valid) {
        for (let e = 0; e < stepRes.errors.length; e += 1) {
          errors.push(`step[${s}]: ${stepRes.errors[e]}`);
        }
      }
      if (step && step.onFailure !== undefined && ON_FAILURE_POLICIES.indexOf(step.onFailure) === -1) {
        errors.push(`step[${s}]: invalid onFailure policy "${String(step.onFailure)}"`);
      }
      if (step && step.timeoutMs !== undefined && (typeof step.timeoutMs !== "number" || step.timeoutMs <= 0)) {
        errors.push(`step[${s}]: timeoutMs must be a positive number`);
      }
      if (step && step.expectedScreenAnchors !== undefined) {
        if (
          !Array.isArray(step.expectedScreenAnchors) ||
          step.expectedScreenAnchors.some(function (a) {
            return typeof a !== "string";
          })
        ) {
          errors.push(`step[${s}]: expectedScreenAnchors must be an array of strings`);
        }
      }
      if (step && step.expectedNextScreenAnchors !== undefined) {
        if (
          !Array.isArray(step.expectedNextScreenAnchors) ||
          step.expectedNextScreenAnchors.some(function (a) {
            return typeof a !== "string";
          })
        ) {
          errors.push(`step[${s}]: expectedNextScreenAnchors must be an array of strings`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors: errors
  };
}

module.exports = {
  MACRO_SCHEMA_VERSION: MACRO_SCHEMA_VERSION,
  ACTION_TYPES: ACTION_TYPES,
  MACRO_ONLY_ACTION_TYPES: MACRO_ONLY_ACTION_TYPES,
  ON_FAILURE_POLICIES: ON_FAILURE_POLICIES,
  VALID_INPUT_METHODS: VALID_INPUT_METHODS,
  buildAgentStepResponseSchema: buildAgentStepResponseSchema,
  buildDemoSummaryResponseSchema: buildDemoSummaryResponseSchema,
  buildHealStepResponseSchema: buildHealStepResponseSchema,
  buildHybridMacroResponseSchema: buildHybridMacroResponseSchema,
  normalizeActionJsonFields: normalizeActionJsonFields,
  validateSelector: validateSelector,
  validateAction: validateAction,
  validateAgentResponse: validateAgentResponse,
  validateMacroDefinition: validateMacroDefinition
};
