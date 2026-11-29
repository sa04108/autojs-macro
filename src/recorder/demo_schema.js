"use strict";

/**
 * Demonstration Trace Protocol Schema & Validator (demoSchemaVersion: 1)
 * - Represents a normalized, privacy-safe recording of user interactions.
 * - Compatible with AutoJs6 / Mozilla Rhino (ES5 + basic ES6, CommonJS).
 */

const DEMO_SCHEMA_VERSION = 1;

const DEMO_EVENT_TYPES = [
  "launch_app",
  "tap",
  "long_tap",
  "input",
  "swipe",
  "back",
  "screen_transition"
];

const VALID_SWIPE_DIRECTIONS = ["up", "down", "left", "right"];

function validateTargetSnapshot(snapshot, stepPrefix, errors) {
  if (snapshot === null || snapshot === undefined) {
    return;
  }
  if (typeof snapshot !== "object" || Array.isArray(snapshot)) {
    errors.push(`${stepPrefix}: targetSnapshot must be an object or null`);
    return;
  }
  if (snapshot.bounds !== undefined && snapshot.bounds !== null) {
    if (!Array.isArray(snapshot.bounds) || snapshot.bounds.length < 4) {
      errors.push(`${stepPrefix}: targetSnapshot.bounds must be a 4-number array`);
    }
  }
}

function validateDemoStep(step, index) {
  const errors = [];
  const prefix = `steps[${index}]`;

  if (!step || typeof step !== "object" || Array.isArray(step)) {
    return { valid: false, errors: [`${prefix}: step must be an object`] };
  }

  if (typeof step.eventType !== "string" || DEMO_EVENT_TYPES.indexOf(step.eventType) === -1) {
    errors.push(`${prefix}: unsupported eventType "${String(step.eventType)}"`);
  }

  if (step.seq !== undefined && (typeof step.seq !== "number" || step.seq < 1 || Math.floor(step.seq) !== step.seq)) {
    errors.push(`${prefix}: seq must be a positive integer`);
  }

  if (step.timestamp !== undefined && typeof step.timestamp !== "number") {
    errors.push(`${prefix}: timestamp must be a number`);
  }

  if (step.packageName !== undefined && typeof step.packageName !== "string") {
    errors.push(`${prefix}: packageName must be a string`);
  }

  if (step.screenAnchors !== undefined && !Array.isArray(step.screenAnchors)) {
    errors.push(`${prefix}: screenAnchors must be an array`);
  }

  if (step.nextScreenAnchors !== undefined && !Array.isArray(step.nextScreenAnchors)) {
    errors.push(`${prefix}: nextScreenAnchors must be an array`);
  }

  validateTargetSnapshot(step.targetSnapshot, prefix, errors);

  if (step.eventType === "swipe" && step.direction !== undefined && step.direction !== null) {
    if (
      typeof step.direction !== "string" ||
      VALID_SWIPE_DIRECTIONS.indexOf(step.direction.toLowerCase()) === -1
    ) {
      errors.push(`${prefix}: swipe direction must be one of up/down/left/right`);
    }
  }

  if (step.eventType === "input" && (step.value === undefined || step.value === null)) {
    errors.push(`${prefix}: input step requires value`);
  }

  return {
    valid: errors.length === 0,
    errors: errors
  };
}

function validateDemonstration(demo) {
  const errors = [];
  if (!demo || typeof demo !== "object" || Array.isArray(demo)) {
    return { valid: false, errors: ["demonstration must be an object"] };
  }

  if (demo.demoSchemaVersion !== DEMO_SCHEMA_VERSION) {
    errors.push(
      `unsupported demoSchemaVersion: ${String(demo.demoSchemaVersion)} (expected ${DEMO_SCHEMA_VERSION})`
    );
  }

  if (typeof demo.id !== "string" || !demo.id.trim()) {
    errors.push("demo.id must be a non-empty string");
  }

  if (typeof demo.title !== "string" || !demo.title.trim()) {
    errors.push("demo.title must be a non-empty string");
  }

  if (demo.userNote !== undefined && typeof demo.userNote !== "string") {
    errors.push("demo.userNote must be a string");
  }

  if (demo.targetPackage !== undefined && typeof demo.targetPackage !== "string") {
    errors.push("demo.targetPackage must be a string");
  }

  if (demo.packages !== undefined && !Array.isArray(demo.packages)) {
    errors.push("demo.packages must be an array");
  }

  if (!Array.isArray(demo.steps) || demo.steps.length === 0) {
    errors.push("demo.steps must be a non-empty array");
  } else {
    for (let i = 0; i < demo.steps.length; i += 1) {
      const stepRes = validateDemoStep(demo.steps[i], i);
      if (!stepRes.valid) {
        for (let j = 0; j < stepRes.errors.length; j += 1) {
          errors.push(stepRes.errors[j]);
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
  DEMO_SCHEMA_VERSION: DEMO_SCHEMA_VERSION,
  DEMO_EVENT_TYPES: DEMO_EVENT_TYPES,
  VALID_SWIPE_DIRECTIONS: VALID_SWIPE_DIRECTIONS,
  validateDemoStep: validateDemoStep,
  validateDemonstration: validateDemonstration
};
