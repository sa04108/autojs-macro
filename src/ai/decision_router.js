"use strict";

/**
 * Macro Recovery Decision Router powered exclusively by Gemini Decision 1 (Decisions API).
 * - Invoked ONLY when deterministic macro replay fails because the screen layout differs
 *   from the recorded state (popup, renamed/moved button, layout shift, wrong intermediate screen).
 * - Uses classification-only closed-set Choice + Noul questions written in English.
 * - Never falls back to generative token-producing models.
 */

const DEFAULT_CONFIDENCE_THRESHOLD = 0.75;
const MIN_CONFIDENCE_THRESHOLD = 0.3;
const MAX_CONFIDENCE_THRESHOLD = 0.99;
const MAX_NODE_CANDIDATES = 240; // leaves headroom for control choices under 255 API limit

const IRREVERSIBLE_NOUL_THRESHOLD = 0.7;
const REPLACES_STEP_NOUL_THRESHOLD = 0.5;

const CONTROL_CHOICES = {
  scroll_down: "Scroll down to reveal more items below the current screen.",
  scroll_up: "Scroll up to reveal earlier items above the current screen.",
  back: "Press Android Back to dismiss an unexpected overlay, popup, or wrong intermediate screen.",
  confirm_user: "Pause and ask the user for explicit approval before an irreversible payment, money transfer, purchase, or permanent deletion.",
  abort: "Abort macro recovery because the intended step cannot be safely matched or recovered on this screen."
};

function clampConfidenceThreshold(value) {
  const num = Number(value);
  if (isNaN(num) || !isFinite(num)) {
    return DEFAULT_CONFIDENCE_THRESHOLD;
  }
  const clamped = Math.max(MIN_CONFIDENCE_THRESHOLD, Math.min(MAX_CONFIDENCE_THRESHOLD, num));
  return Math.round(clamped * 100) / 100;
}

function isValidBounds(bounds) {
  return (
    Array.isArray(bounds) &&
    bounds.length >= 4 &&
    Number(bounds[2]) > Number(bounds[0]) &&
    Number(bounds[3]) > Number(bounds[1])
  );
}

function isBoundsContainedIn(inner, outer, tolerancePx) {
  if (!isValidBounds(inner) || !isValidBounds(outer)) {
    return false;
  }
  const tol = typeof tolerancePx === "number" && tolerancePx >= 0 ? tolerancePx : 8;
  return (
    Number(inner[0]) >= Number(outer[0]) - tol &&
    Number(inner[1]) >= Number(outer[1]) - tol &&
    Number(inner[2]) <= Number(outer[2]) + tol &&
    Number(inner[3]) <= Number(outer[3]) + tol
  );
}

function pointInBounds(point, bounds, tolerancePx) {
  if (!Array.isArray(point) || point.length < 2 || !isValidBounds(bounds)) {
    return false;
  }
  const px = Number(point[0]);
  const py = Number(point[1]);
  if (isNaN(px) || isNaN(py)) {
    return false;
  }
  const tol = typeof tolerancePx === "number" && tolerancePx >= 0 ? tolerancePx : 6;
  return (
    px >= Number(bounds[0]) - tol &&
    px <= Number(bounds[2]) + tol &&
    py >= Number(bounds[1]) - tol &&
    py <= Number(bounds[3]) + tol
  );
}

function getStepTargetPoint(failedStep) {
  if (!failedStep || typeof failedStep !== "object") {
    return null;
  }
  if (Array.isArray(failedStep.recordedPoint) && failedStep.recordedPoint.length >= 2) {
    const rx = Number(failedStep.recordedPoint[0]);
    const ry = Number(failedStep.recordedPoint[1]);
    if (!isNaN(rx) && !isNaN(ry) && isFinite(rx) && isFinite(ry)) {
      return [rx, ry];
    }
  }
  if (
    failedStep.needsUiUpgrade &&
    failedStep.selector &&
    isValidBounds(failedStep.selector.bounds)
  ) {
    const b = failedStep.selector.bounds;
    return [
      Math.round((Number(b[0]) + Number(b[2])) / 2),
      Math.round((Number(b[1]) + Number(b[3])) / 2)
    ];
  }
  return null;
}

function collectAllDumpNodes(screenDump) {
  const out = [];
  const seenIdx = {};

  function walk(list) {
    if (!Array.isArray(list)) {
      return;
    }
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (!node || typeof node !== "object") {
        continue;
      }
      if (node.nodeIndex !== undefined) {
        if (!seenIdx[node.nodeIndex]) {
          seenIdx[node.nodeIndex] = true;
          out.push(node);
        }
      } else {
        out.push(node);
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children);
      }
    }
  }

  if (screenDump && Array.isArray(screenDump.tree)) {
    walk(screenDump.tree);
  }
  if (screenDump && Array.isArray(screenDump.nodes)) {
    for (let j = 0; j < screenDump.nodes.length; j += 1) {
      const n = screenDump.nodes[j];
      if (!n || typeof n !== "object") {
        continue;
      }
      if (n.nodeIndex !== undefined) {
        if (!seenIdx[n.nodeIndex]) {
          seenIdx[n.nodeIndex] = true;
          out.push(n);
        }
      } else {
        out.push(n);
      }
    }
  }
  return out;
}

function flattenInteractiveNodes(tree, out) {
  const list = Array.isArray(tree) ? tree : [];
  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];
    if (!node || typeof node !== "object") {
      continue;
    }
    if (
      node.nodeIndex !== undefined &&
      node.enabled !== false &&
      (node.clickable || node.editable)
    ) {
      out.push(node);
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      flattenInteractiveNodes(node.children, out);
    }
  }
  return out;
}

function collectDescendantLabels(node) {
  if (!node || typeof node !== "object" || !Array.isArray(node.children) || node.children.length === 0) {
    return { text: "", desc: "" };
  }
  let firstText = "";
  let firstDesc = "";
  let distinctCount = 0;
  const seen = {};

  function walk(list, depth) {
    if (!Array.isArray(list) || depth > 4 || distinctCount > 3) {
      return;
    }
    for (let i = 0; i < list.length && distinctCount <= 3; i += 1) {
      const child = list[i];
      if (!child || typeof child !== "object") {
        continue;
      }
      const t = child.text ? String(child.text).trim() : "";
      const d = child.desc ? String(child.desc).trim() : "";
      if (t) {
        if (!firstText) {
          firstText = t;
        }
        if (!seen["t:" + t]) {
          seen["t:" + t] = true;
          distinctCount += 1;
        }
      }
      if (d) {
        if (!firstDesc) {
          firstDesc = d;
        }
        if (!seen["d:" + d]) {
          seen["d:" + d] = true;
          distinctCount += 1;
        }
      }
      if (Array.isArray(child.children) && child.children.length > 0) {
        walk(child.children, depth + 1);
      }
    }
  }

  walk(node.children, 1);
  if (distinctCount > 3) {
    return { text: "", desc: "" };
  }
  return { text: firstText, desc: firstDesc };
}

/**
 * Collects representative text/desc labels from either direct descendants OR
 * sibling nodes whose bounds are visually contained inside `node.bounds`
 * (common in Jetpack Compose apps where clickable View and TextView/desc are siblings).
 */
function collectContainedOrDescendantLabels(node, allNodes) {
  const direct = collectDescendantLabels(node);
  if (direct.text || direct.desc) {
    return direct;
  }
  if (!node || typeof node !== "object" || !isValidBounds(node.bounds) || !Array.isArray(allNodes) || allNodes.length === 0) {
    return { text: "", desc: "" };
  }

  let firstText = "";
  let firstDesc = "";
  let distinctCount = 0;
  const seen = {};

  for (let i = 0; i < allNodes.length && distinctCount <= 3; i += 1) {
    const cand = allNodes[i];
    if (!cand || typeof cand !== "object" || cand === node) {
      continue;
    }
    if (node.nodeIndex !== undefined && cand.nodeIndex === node.nodeIndex) {
      continue;
    }
    if (!isValidBounds(cand.bounds)) {
      continue;
    }
    const t = cand.text ? String(cand.text).trim() : "";
    const d = cand.desc ? String(cand.desc).trim() : "";
    if (!t && !d) {
      continue;
    }
    if (!isBoundsContainedIn(cand.bounds, node.bounds, 8)) {
      continue;
    }
    if (t) {
      if (!firstText) {
        firstText = t;
      }
      if (!seen["t:" + t]) {
        seen["t:" + t] = true;
        distinctCount += 1;
      }
    }
    if (d) {
      if (!firstDesc) {
        firstDesc = d;
      }
      if (!seen["d:" + d]) {
        seen["d:" + d] = true;
        distinctCount += 1;
      }
    }
  }

  if (distinctCount > 3) {
    return { text: "", desc: "" };
  }
  return { text: firstText, desc: firstDesc };
}

function describeNodeOption(node, failedStep, allNodes) {
  const isInputMatch =
    failedStep && failedStep.type === "input" && Boolean(node.editable);
  const verb = isInputMatch ? "Type recorded value into" : "Tap";
  const parts = [`${verb} [${node.className || "View"}]`];
  let labelText = node.text ? String(node.text).trim() : "";
  let labelDesc = node.desc ? String(node.desc).trim() : "";
  if (!labelText && !labelDesc) {
    const childLabels = collectContainedOrDescendantLabels(node, allNodes);
    labelText = childLabels.text;
    labelDesc = childLabels.desc;
  }
  if (labelText) {
    parts.push(`"${labelText.slice(0, 80)}"`);
  } else if (labelDesc) {
    parts.push(`desc="${labelDesc.slice(0, 80)}"`);
  }
  if (node.id) {
    const idStr = String(node.id);
    const slashIdx = idStr.indexOf("/");
    const shortId = slashIdx !== -1 ? idStr.slice(slashIdx + 1) : idStr;
    parts.push(`(id:${shortId})`);
  }
  if (node.editable) {
    parts.push("(editable)");
  }
  if (isValidBounds(node.bounds)) {
    parts.push(`bounds=[${node.bounds.join(",")}]`);
    const targetPt = getStepTargetPoint(failedStep);
    if (targetPt && pointInBounds(targetPt, node.bounds, 6)) {
      parts.push("(contains recordedPoint)");
    }
  }
  return parts.join(" ");
}

function buildRecoveryCandidates(screenDump, failedStep, options) {
  const opts = options || {};
  const maxNodes =
    typeof opts.maxNodeCandidates === "number" && opts.maxNodeCandidates > 0
      ? Math.min(MAX_NODE_CANDIDATES, Math.floor(opts.maxNodeCandidates))
      : MAX_NODE_CANDIDATES;

  const allNodes = collectAllDumpNodes(screenDump);
  const interactive = flattenInteractiveNodes(screenDump && screenDump.tree, []);
  if (interactive.length === 0 && allNodes.length > 0) {
    for (let k = 0; k < allNodes.length; k += 1) {
      const n = allNodes[k];
      if (n && n.nodeIndex !== undefined && n.enabled !== false && (n.clickable || n.editable)) {
        interactive.push(n);
      }
    }
  }

  // During raw touch upgrade, if no clickable/editable node contains recordedPoint,
  // also expose labeled non-fullscreen nodes containing recordedPoint as candidates.
  const isRawUpgrade =
    opts.failureReason === "raw_gesture_upgrade" || Boolean(failedStep && failedStep.needsUiUpgrade);
  if (isRawUpgrade && allNodes.length > 0) {
    const targetPt = getStepTargetPoint(failedStep);
    if (targetPt) {
      let hasInteractiveHit = false;
      const existingIdx = {};
      for (let m = 0; m < interactive.length; m += 1) {
        const it = interactive[m];
        if (it && it.nodeIndex !== undefined) {
          existingIdx[it.nodeIndex] = true;
        }
        if (it && isValidBounds(it.bounds) && pointInBounds(targetPt, it.bounds, 6)) {
          const iw = Number(it.bounds[2]) - Number(it.bounds[0]);
          const ih = Number(it.bounds[3]) - Number(it.bounds[1]);
          if (iw * ih < 1080 * 2400 * 0.6) {
            hasInteractiveHit = true;
          }
        }
      }
      if (!hasInteractiveHit) {
        const extraLabeled = [];
        for (let a = 0; a < allNodes.length; a += 1) {
          const cand = allNodes[a];
          if (
            !cand ||
            cand.nodeIndex === undefined ||
            existingIdx[cand.nodeIndex] ||
            cand.enabled === false ||
            !isValidBounds(cand.bounds)
          ) {
            continue;
          }
          if (!(cand.id || cand.text || cand.desc)) {
            continue;
          }
          if (!pointInBounds(targetPt, cand.bounds, 6)) {
            continue;
          }
          const cw = Number(cand.bounds[2]) - Number(cand.bounds[0]);
          const ch = Number(cand.bounds[3]) - Number(cand.bounds[1]);
          if (cw * ch >= 1080 * 2400 * 0.6) {
            continue;
          }
          extraLabeled.push({ node: cand, area: cw * ch });
        }
        extraLabeled.sort(function (x, y) {
          return x.area - y.area;
        });
        for (let e = 0; e < extraLabeled.length; e += 1) {
          interactive.push(extraLabeled[e].node);
        }
      }
    }
  }

  const criteria = {};
  const nodeMap = {};
  const inputKeyMap = {};

  const count = Math.min(interactive.length, maxNodes);
  for (let i = 0; i < count; i += 1) {
    const node = interactive[i];
    const isInputMatch =
      failedStep && failedStep.type === "input" && Boolean(node.editable);
    const key = isInputMatch
      ? `input_node_${node.nodeIndex}`
      : `tap_node_${node.nodeIndex}`;
    criteria[key] = describeNodeOption(node, failedStep, allNodes);
    nodeMap[key] = node;
    if (isInputMatch) {
      inputKeyMap[key] = true;
    }
  }

  const ctrlKeys = Object.keys(CONTROL_CHOICES);
  for (let j = 0; j < ctrlKeys.length; j += 1) {
    const ck = ctrlKeys[j];
    criteria[ck] = CONTROL_CHOICES[ck];
  }

  return {
    criteria: criteria,
    nodeMap: nodeMap,
    inputKeyMap: inputKeyMap,
    allNodes: allNodes,
    interactiveCount: count,
    optionCount: Object.keys(criteria).length
  };
}

function compactStepSummary(step) {
  if (!step || typeof step !== "object") {
    return "unknown";
  }
  const parts = [String(step.type || "unknown")];
  if (step.selector && typeof step.selector === "object") {
    const sel = step.selector;
    if (sel.text) {
      parts.push(`text="${String(sel.text).slice(0, 60)}"`);
    }
    if (sel.desc) {
      parts.push(`desc="${String(sel.desc).slice(0, 60)}"`);
    }
    if (sel.id) {
      parts.push(`id="${String(sel.id)}"`);
    }
    if (sel.className) {
      parts.push(`class="${String(sel.className)}"`);
    }
    if (Array.isArray(sel.bounds) && sel.bounds.length === 4) {
      parts.push(`bounds=[${sel.bounds.join(",")}]`);
    }
  }
  if (Array.isArray(step.recordedPoint) && step.recordedPoint.length >= 2) {
    parts.push(`recordedPoint=(${step.recordedPoint[0]},${step.recordedPoint[1]})`);
  }
  if (step.needsUiUpgrade) {
    parts.push("(raw_touch_needs_ui_upgrade)");
  }
  if (step.type === "input" && step.value !== undefined && step.value !== null) {
    parts.push(`value="${String(step.value).slice(0, 40)}"`);
  }
  if (step.direction) {
    parts.push(`direction=${step.direction}`);
  }
  if (step.packageName) {
    parts.push(`package="${step.packageName}"`);
  }
  if (Array.isArray(step.expectedScreenAnchors) && step.expectedScreenAnchors.length > 0) {
    parts.push(`expectedScreen=[${step.expectedScreenAnchors.slice(0, 4).join(", ")}]`);
  }
  if (Array.isArray(step.expectedNextScreenAnchors) && step.expectedNextScreenAnchors.length > 0) {
    parts.push(`expectedNext=[${step.expectedNextScreenAnchors.slice(0, 4).join(", ")}]`);
  }
  return parts.join(" ");
}

function buildRecoveryStateText(params) {
  const opts = params || {};
  const macroName = String(opts.goal || "Recorded Macro");
  const failedStep = opts.failedStep || {};
  const failureReason = String(opts.failureReason || "node_not_found");
  const healAttempt = opts.healAttempt || 1;
  const maxHealAttempts = opts.maxHealAttempts || 3;
  const screenDump = opts.screenDump || {};

  const compactScreen = JSON.stringify({
    packageName: screenDump.packageName || "",
    hasLoadingIndicator: Boolean(screenDump.hasLoadingIndicator),
    tree: Array.isArray(screenDump.tree) ? screenDump.tree : []
  });

  const isRawUpgrade = failureReason === "raw_gesture_upgrade" || Boolean(failedStep.needsUiUpgrade);
  const taskLine = isRawUpgrade
    ? "Task: Upgrade a raw user touch step (recorded by coordinates because no UI selector was available during recording) by selecting the corresponding UI element boundary on [Current Screen UI Tree] that matches the recorded point, bounds, and screen transition."
    : "Task: Recover a failed deterministic Android macro step because the current screen differs from the recorded state.";

  const sections = [
    taskLine,
    `[Macro Name]\n${macroName}`,
    `[Failed Macro Step]\n${compactStepSummary(failedStep)}`,
    `[Failure Reason]\n${failureReason}`,
    `[Recovery Attempt]\nAttempt ${healAttempt} of ${maxHealAttempts}`
  ];

  if (Array.isArray(opts.remainingSteps) && opts.remainingSteps.length > 0) {
    const upcoming = [];
    const limit = Math.min(3, opts.remainingSteps.length);
    for (let i = 0; i < limit; i += 1) {
      upcoming.push(`${i + 1}. ${compactStepSummary(opts.remainingSteps[i])}`);
    }
    sections.push(`[Upcoming Macro Steps]\n${upcoming.join("\n")}`);
  }

  sections.push(`[Current Screen UI Tree]\n${compactScreen}`);
  return sections.join("\n\n");
}

function buildRecoveryQuestions(criteria) {
  return {
    recovery_action: {
      type: "choice",
      instructions:
        "Select the single best recovery action on [Current Screen UI Tree] to resolve [Failed Macro Step]. " +
        "If an unexpected popup, modal, ad, or banner blocks the screen, select its close/dismiss button or 'back'. " +
        "If the intended button or input field moved, was renamed, or was recorded as raw coordinates, select the matching node candidate (strongly prefer candidates marked '(contains recordedPoint)' when upgrading a raw touch). " +
        "Select 'confirm_user' before any irreversible payment, transfer, purchase, or permanent deletion. " +
        "Select 'abort' if the screen is completely unrelated or cannot be safely recovered.",
      criteria: criteria
    },
    replaces_failed_step: {
      type: "noul",
      instructions:
        "Does executing the selected recovery_action directly fulfill [Failed Macro Step] on an updated UI (true), " +
        "or is it only an intermediate step like closing a popup, navigating back, or scrolling before retrying [Failed Macro Step] (false)?",
      criteria: {
        true_description: "The selected node directly performs the same intent as the failed macro step (e.g., renamed/moved button, input field, or upgraded UI boundary for a raw touch).",
        false_description: "Intermediate recovery only (dismissing a popup/dialog, pressing back, or scrolling) so the original failed step should be retried afterward."
      }
    },
    is_irreversible: {
      type: "noul",
      instructions:
        "Would executing the selected recovery action on [Current Screen UI Tree] trigger an irreversible payment, money transfer, order purchase, or permanent deletion?",
      criteria: {
        true_description: "Irreversible financial transaction, purchase confirmation, or permanent data/account deletion.",
        false_description: "Routine UI navigation, popup dismissal, scrolling, text field selection, or reversible interaction."
      }
    }
  };
}

function buildNodeSelector(node, allNodes) {
  const selector = {};
  const ownId = node.id ? String(node.id).trim() : "";
  const ownText = node.text ? String(node.text).trim() : "";
  const ownDesc = node.desc ? String(node.desc).trim() : "";

  if (ownId) {
    selector.id = ownId;
  }

  let usedChildLabel = false;
  if (ownText) {
    selector.text = ownText;
  }
  if (ownDesc) {
    selector.desc = ownDesc;
  }
  if (!ownId && !ownText && !ownDesc) {
    const childLabels = collectContainedOrDescendantLabels(node, allNodes);
    if (childLabels.text) {
      selector.text = childLabels.text;
      usedChildLabel = true;
    } else if (childLabels.desc) {
      selector.desc = childLabels.desc;
      usedChildLabel = true;
    }
  }

  if (!usedChildLabel && node.className) {
    selector.className = String(node.className);
  }
  if (Array.isArray(node.bounds) && node.bounds.length === 4) {
    selector.bounds = node.bounds.slice();
  }
  if (!usedChildLabel && node.nodeIndex !== undefined) {
    selector.nodeIndex = node.nodeIndex;
  }
  return selector;
}

function formatDecisionThought(choice, confidence, noul) {
  const confPct = Math.round((confidence || 0) * 100);
  const parts = [`[Decision1] choice=${choice} (${confPct}%)`];
  if (noul && typeof noul.replaces_failed_step === "number") {
    parts.push(`replaces=${Math.round(noul.replaces_failed_step * 100)}%`);
  }
  if (noul && typeof noul.is_irreversible === "number" && noul.is_irreversible >= 0.3) {
    parts.push(`irrev=${Math.round(noul.is_irreversible * 100)}%`);
  }
  return parts.join(" ");
}

function routeRecoveryDecision(decisionRes, candidates, options) {
  const opts = options || {};
  const threshold = clampConfidenceThreshold(opts.confidenceThreshold);
  const failedStep = opts.failedStep || {};
  const answers = (decisionRes && decisionRes.answers) || {};
  const actAns = answers.recovery_action || {};
  const replacesAns = answers.replaces_failed_step || {};
  const irrevAns = answers.is_irreversible || {};

  const rawChoice = typeof actAns.choice === "string" ? actAns.choice : "";
  const confidence = typeof actAns.confidence === "number" ? actAns.confidence : 0;
  const noul = {
    replaces_failed_step: typeof replacesAns.noul === "number" ? replacesAns.noul : null,
    is_irreversible: typeof irrevAns.noul === "number" ? irrevAns.noul : null
  };

  const baseMeta = {
    rawChoice: rawChoice,
    confidence: confidence,
    noul: noul,
    usage: (decisionRes && decisionRes.usage) || null
  };

  if (!rawChoice) {
    return Object.assign({ ok: false, reason: "missing_choice" }, baseMeta);
  }

  // 1. Safety first: irreversible payment/transfer/delete always pauses for user approval
  if (
    rawChoice === "confirm_user" ||
    (noul.is_irreversible !== null && noul.is_irreversible >= IRREVERSIBLE_NOUL_THRESHOLD)
  ) {
    const goalText = opts.goal ? String(opts.goal).slice(0, 80) : "민감한 작업";
    return Object.assign(
      {
        ok: true,
        routedChoice: "confirm_user",
        replacesFailedStep: false,
        continueHealing: false,
        thought: formatDecisionThought("confirm_user", Math.max(confidence, noul.is_irreversible || 0), noul),
        action: {
          type: "confirm_user",
          summaryMessage: `민감한 동작(결제/송금/삭제 등)이 감지되었습니다. 진행할까요? (${goalText})`
        }
      },
      baseMeta
    );
  }

  // 2. Explicit abort
  if (rawChoice === "abort") {
    return Object.assign({ ok: false, reason: "decision_aborted" }, baseMeta);
  }

  // 3. Confidence gate (classification-only: no generative fallback)
  if (confidence < threshold) {
    return Object.assign({ ok: false, reason: "low_confidence" }, baseMeta);
  }

  // 4. Control navigation choices
  if (rawChoice === "scroll_down") {
    return Object.assign(
      {
        ok: true,
        routedChoice: "scroll_down",
        replacesFailedStep: false,
        continueHealing: false,
        thought: formatDecisionThought("scroll_down", confidence, noul),
        action: { type: "swipe", direction: "up" }
      },
      baseMeta
    );
  }

  if (rawChoice === "scroll_up") {
    return Object.assign(
      {
        ok: true,
        routedChoice: "scroll_up",
        replacesFailedStep: false,
        continueHealing: false,
        thought: formatDecisionThought("scroll_up", confidence, noul),
        action: { type: "swipe", direction: "down" }
      },
      baseMeta
    );
  }

  if (rawChoice === "back") {
    return Object.assign(
      {
        ok: true,
        routedChoice: "back",
        replacesFailedStep: false,
        continueHealing: false,
        thought: formatDecisionThought("back", confidence, noul),
        action: { type: "back" }
      },
      baseMeta
    );
  }

  // 5. UI node candidate selection
  const nodeMap = (candidates && candidates.nodeMap) || {};
  const inputKeyMap = (candidates && candidates.inputKeyMap) || {};
  const allNodes = (candidates && candidates.allNodes) || [];
  const targetNode = nodeMap[rawChoice];

  if (targetNode) {
    if (inputKeyMap[rawChoice] && failedStep.type === "input") {
      const inputAction = {
        type: "input",
        selector: buildNodeSelector(targetNode, allNodes),
        value: failedStep.value !== undefined && failedStep.value !== null ? failedStep.value : ""
      };
      if (failedStep.inputMethod) {
        inputAction.inputMethod = failedStep.inputMethod;
      }
      if (failedStep.clearFirst !== undefined) {
        inputAction.clearFirst = failedStep.clearFirst;
      }
      if (failedStep.dismissKeyboard !== undefined) {
        inputAction.dismissKeyboard = failedStep.dismissKeyboard;
      }
      return Object.assign(
        {
          ok: true,
          routedChoice: rawChoice,
          replacesFailedStep: true,
          continueHealing: false,
          thought: formatDecisionThought(rawChoice, confidence, noul),
          action: inputAction
        },
        baseMeta
      );
    }

    const replaces =
      failedStep.type === "input"
        ? false
        : noul.replaces_failed_step !== null &&
          noul.replaces_failed_step >= REPLACES_STEP_NOUL_THRESHOLD;

    return Object.assign(
      {
        ok: true,
        routedChoice: rawChoice,
        replacesFailedStep: replaces,
        continueHealing: false,
        thought: formatDecisionThought(rawChoice, confidence, noul),
        action: {
          type: "tap",
          selector: buildNodeSelector(targetNode, allNodes)
        }
      },
      baseMeta
    );
  }

  return Object.assign({ ok: false, reason: "unknown_choice" }, baseMeta);
}

function decideRecoveryStep(params) {
  const opts = params || {};
  const geminiClient = opts.geminiClient;
  if (!geminiClient || typeof geminiClient.decide !== "function") {
    return { ok: false, reason: "decide_not_supported" };
  }

  const screenDump = opts.screenDump || {};
  const candidates = buildRecoveryCandidates(screenDump, opts.failedStep, {
    maxNodeCandidates: opts.maxNodeCandidates,
    failureReason: opts.failureReason
  });

  if (candidates.optionCount < 2) {
    return { ok: false, reason: "insufficient_candidates" };
  }

  const stateText = buildRecoveryStateText(opts);
  const questions = buildRecoveryQuestions(candidates.criteria);

  const decisionRes = geminiClient.decide({
    model: opts.decisionModel,
    input: stateText,
    imageBase64: opts.imageBase64,
    imageMimeType: opts.imageMimeType,
    imageResolution: opts.imageResolution || "medium",
    questions: questions,
    token: opts.token,
    onStatus: opts.onStatus
  });

  const routed = routeRecoveryDecision(decisionRes, candidates, {
    confidenceThreshold: opts.confidenceThreshold,
    goal: opts.goal,
    failedStep: opts.failedStep
  });

  routed.attempts = decisionRes.attempts || 1;
  routed.durationMs = decisionRes.durationMs || 0;
  return routed;
}

module.exports = {
  DEFAULT_CONFIDENCE_THRESHOLD: DEFAULT_CONFIDENCE_THRESHOLD,
  MIN_CONFIDENCE_THRESHOLD: MIN_CONFIDENCE_THRESHOLD,
  MAX_CONFIDENCE_THRESHOLD: MAX_CONFIDENCE_THRESHOLD,
  MAX_NODE_CANDIDATES: MAX_NODE_CANDIDATES,
  CONTROL_CHOICES: CONTROL_CHOICES,
  clampConfidenceThreshold: clampConfidenceThreshold,
  buildRecoveryCandidates: buildRecoveryCandidates,
  buildRecoveryStateText: buildRecoveryStateText,
  buildRecoveryQuestions: buildRecoveryQuestions,
  buildNodeSelector: buildNodeSelector,
  routeRecoveryDecision: routeRecoveryDecision,
  decideRecoveryStep: decideRecoveryStep
};
