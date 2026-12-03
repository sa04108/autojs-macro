"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  getUiPalette,
  detectDarkTheme,
  computeContrastRatio
} = require("../src/ui/main_theme");

const MOCK_ANDROID = {
  content: {
    res: {
      Configuration: {
        UI_MODE_NIGHT_MASK: 0x30,
        UI_MODE_NIGHT_NO: 0x10,
        UI_MODE_NIGHT_YES: 0x20
      }
    }
  }
};

function makeConfigHolder(uiMode) {
  return {
    getResources: () => ({
      getConfiguration: () => ({ uiMode: uiMode })
    })
  };
}

test("detectDarkTheme resolves dark mode from Activity, AutoJs6 ui.isNightModeEnabled, and Context fallback", () => {
  assert.equal(
    detectDarkTheme({
      activity: makeConfigHolder(0x21),
      android: MOCK_ANDROID
    }),
    true
  );

  assert.equal(
    detectDarkTheme({
      activity: makeConfigHolder(0x11),
      ui: { isNightModeEnabled: () => false },
      android: MOCK_ANDROID
    }),
    false
  );

  // AutoJs6 app-level night mode override even if Activity config reports NIGHT_NO
  assert.equal(
    detectDarkTheme({
      activity: makeConfigHolder(0x11),
      ui: { isNightModeEnabled: () => true },
      android: MOCK_ANDROID
    }),
    true
  );

  // Activity undefined -> falls back to context configuration
  assert.equal(
    detectDarkTheme({
      activity: makeConfigHolder(0x00),
      context: makeConfigHolder(0x20),
      android: MOCK_ANDROID
    }),
    true
  );

  // Missing globals -> safe false
  assert.equal(detectDarkTheme({}), false);
});

test("getUiPalette returns defensive copies and meets WCAG AA (>= 4.5:1) contrast in both dark and light modes", () => {
  const dark = getUiPalette(true);
  const light = getUiPalette(false);

  assert.equal(dark.isDark, true);
  assert.equal(light.isDark, false);

  // Mutating returned object must not affect subsequent calls
  dark.pageBg = "#000000";
  assert.notEqual(getUiPalette(true).pageBg, "#000000");

  for (const mode of [
    { name: "dark", palette: getUiPalette(true) },
    { name: "light", palette: getUiPalette(false) }
  ]) {
    const p = mode.palette;
    const pairs = [
      ["title on pageBg", p.title, p.pageBg],
      ["subtle on pageBg", p.subtle, p.pageBg],
      ["title on cardBg", p.title, p.cardBg],
      ["body on cardBg", p.body, p.cardBg],
      ["muted on cardBg", p.muted, p.cardBg],
      ["subtle on cardBg", p.subtle, p.cardBg],
      ["accentText on cardBg", p.accentText, p.cardBg],
      ["ok on cardBg", p.ok, p.cardBg],
      ["err on cardBg", p.err, p.cardBg],
      ["warnStatus on cardBg", p.warnStatus, p.cardBg],
      ["title on utilityCardBg", p.title, p.utilityCardBg],
      ["body on utilityCardBg", p.body, p.utilityCardBg],
      ["muted on utilityCardBg", p.muted, p.utilityCardBg],
      ["subtle on utilityCardBg", p.subtle, p.utilityCardBg],
      ["body on inputBg", p.body, p.inputBg],
      ["subtle on inputBg", p.subtle, p.inputBg],
      ["body on popupBg", p.body, p.popupBg],
      ["primaryBtnText on primaryBtnBg", p.primaryBtnText, p.primaryBtnBg],
      ["stopBtnText on stopBtnBg", p.stopBtnText, p.stopBtnBg],
      ["secondaryBtnText on secondaryBtnBg", p.secondaryBtnText, p.secondaryBtnBg],
      ["warnText on warnBg", p.warnText, p.warnBg]
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = computeContrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `[${mode.name}] ${label} (${fg} on ${bg}) contrast ${ratio.toFixed(2)} < 4.5`
      );
    }
  }
});

test("main.js applies explicit dark-mode-safe styling to all buttons, inputs, switches, spinner, and status bar", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

  assert.equal(mainSource.includes('require("./src/ui/main_theme")'), true);
  assert.equal(mainSource.includes("applyStatusBarTheme"), true);
  assert.equal(mainSource.includes("applyPrimaryButtonStyle"), true);
  assert.equal(mainSource.includes("applySecondaryButtonStyle"), true);
  assert.equal(mainSource.includes("applyInputStyle"), true);
  assert.equal(mainSource.includes("applySwitchStyle"), true);
  assert.equal(mainSource.includes("applySpinnerStyle"), true);
  assert.equal(mainSource.includes("setButtonEnabledVisual"), true);

  // Every <button .../> in main.js layout must specify an explicit textColor
  const buttonTags = mainSource.match(/<button\b[^>]*>/g) || [];
  assert.ok(buttonTags.length >= 10, `expected >= 10 buttons, found ${buttonTags.length}`);
  for (const tag of buttonTags) {
    assert.equal(
      tag.includes("textColor="),
      true,
      `button missing explicit textColor for dark mode: ${tag}`
    );
  }
});
