"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const keyboardTyper = require("../src/primitives/keyboard_typer");
const guardrails = require("../src/safety/guardrails");

function makeKeyNode(text, bounds, extra) {
  return Object.assign(
    {
      text: text || "",
      desc: "",
      id: "",
      className: "android.widget.Button",
      bounds: bounds,
      visibleToUser: true,
      children: []
    },
    extra || {}
  );
}

function makeLayoutRoot(keys) {
  return {
    text: "",
    desc: "",
    id: "ime_root",
    className: "android.widget.FrameLayout",
    bounds: [0, 1500, 1080, 2400],
    visibleToUser: true,
    children: keys
  };
}

test("decomposeToKeystrokes decomposes Hangul syllables into 2-beolsik jamo", () => {
  const strokes = keyboardTyper.decomposeToKeystrokes("한글a1");
  const chars = strokes.map(function (s) {
    return s.char;
  });
  assert.deepEqual(chars, ["ㅎ", "ㅏ", "ㄴ", "ㄱ", "ㅡ", "ㄹ", "a", "1"]);
});

test("decomposeToKeystrokes splits compound vowels and compound finals", () => {
  const strokes = keyboardTyper.decomposeToKeystrokes("값의");
  const chars = strokes.map(function (s) {
    return s.char;
  });
  // 값 = ㄱ + ㅏ + ㅄ(ㅂ,ㅅ), 의 = ㅇ + ㅢ(ㅡ,ㅣ)
  assert.deepEqual(chars, ["ㄱ", "ㅏ", "ㅂ", "ㅅ", "ㅇ", "ㅡ", "ㅣ"]);
});

test("typeTextWithKeyboard taps keys across shift and symbol layers", () => {
  let layer = "lower"; // lower | upper | symbols
  const typed = [];
  let now = 1000;

  const layouts = {
    lower: makeLayoutRoot([
      makeKeyNode("a", [0, 1600, 100, 1700]),
      makeKeyNode("b", [100, 1600, 200, 1700]),
      makeKeyNode("", [0, 1800, 120, 1900], { desc: "Shift" }),
      makeKeyNode("?123", [0, 1900, 140, 2000]),
      makeKeyNode("", [200, 1900, 600, 2000], { desc: "Space" })
    ]),
    upper: makeLayoutRoot([
      makeKeyNode("A", [0, 1600, 100, 1700]),
      makeKeyNode("B", [100, 1600, 200, 1700]),
      makeKeyNode("", [0, 1800, 120, 1900], { desc: "Shift" }),
      makeKeyNode("?123", [0, 1900, 140, 2000]),
      makeKeyNode("", [200, 1900, 600, 2000], { desc: "Space" })
    ]),
    symbols: makeLayoutRoot([
      makeKeyNode("1", [0, 1600, 100, 1700]),
      makeKeyNode("2", [100, 1600, 200, 1700]),
      makeKeyNode("ABC", [0, 1900, 140, 2000]),
      makeKeyNode("", [200, 1900, 600, 2000], { desc: "Space" })
    ])
  };

  const adapter = {
    now: function () {
      return now;
    },
    sleep: function (ms) {
      now += ms;
    },
    getInputMethodWindowRoots: function () {
      return [layouts[layer]];
    },
    clickCoord: function (x, y) {
      if (y === 1850 && x === 60) {
        layer = layer === "lower" ? "upper" : "lower";
        return true;
      }
      if (y === 1950 && x === 70) {
        layer = layer === "symbols" ? "lower" : "symbols";
        return true;
      }
      if (y === 1950 && x === 400) {
        typed.push(" ");
        return true;
      }
      if (y === 1650 && x === 50) {
        typed.push(layer === "upper" ? "A" : layer === "symbols" ? "1" : "a");
        if (layer === "upper") {
          layer = "lower"; // auto-unshift like real IME
        }
        return true;
      }
      if (y === 1650 && x === 150) {
        typed.push(layer === "upper" ? "B" : layer === "symbols" ? "2" : "b");
        if (layer === "upper") {
          layer = "lower";
        }
        return true;
      }
      return false;
    }
  };

  const res = keyboardTyper.typeTextWithKeyboard(adapter, "Ab 12", {
    keyDelayMs: 10,
    toggleDelayMs: 20
  });
  assert.equal(res.ok, true);
  assert.equal(res.typedCount, 5);
  assert.equal(typed.join(""), "Ab 12");
});

test("typeTextWithKeyboard supports blind shift when keyboard keeps lowercase labels", () => {
  let shifted = false;
  const typed = [];
  const root = makeLayoutRoot([
    makeKeyNode("ㄱ", [0, 1600, 100, 1700]),
    makeKeyNode("ㅏ", [100, 1600, 200, 1700]),
    makeKeyNode("", [0, 1800, 120, 1900], { desc: "시프트" })
  ]);

  const adapter = {
    now: function () {
      return 1000;
    },
    sleep: function () {},
    getInputMethodWindowRoots: function () {
      return [root];
    },
    clickCoord: function (x, y) {
      if (y === 1850 && x === 60) {
        shifted = true;
        return true;
      }
      if (y === 1650 && x === 50) {
        typed.push(shifted ? "ㄲ" : "ㄱ");
        shifted = false;
        return true;
      }
      if (y === 1650 && x === 150) {
        typed.push("ㅏ");
        return true;
      }
      return false;
    }
  };

  const res = keyboardTyper.typeTextWithKeyboard(adapter, "까", {
    keyDelayMs: 0,
    toggleDelayMs: 0
  });
  assert.equal(res.ok, true);
  assert.deepEqual(typed, ["ㄲ", "ㅏ"]);
});

test("typeTextWithKeyboard returns keyboard_not_visible on timeout", () => {
  let now = 0;
  const adapter = {
    now: function () {
      return now;
    },
    sleep: function (ms) {
      now += ms;
    },
    getInputMethodWindowRoots: function () {
      return [];
    },
    clickCoord: function () {
      return true;
    }
  };

  const res = keyboardTyper.typeTextWithKeyboard(adapter, "hi", { waitTimeoutMs: 300 });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "keyboard_not_visible");
});

test("typeTextWithKeyboard respects cancellation token", () => {
  const token = guardrails.createCancellationToken();
  token.cancel("user_stop");
  const adapter = {
    now: function () {
      return 0;
    },
    sleep: function () {},
    getInputMethodWindowRoots: function () {
      return [makeLayoutRoot([makeKeyNode("a", [0, 1600, 100, 1700])])];
    },
    clickCoord: function () {
      return true;
    }
  };

  assert.throws(
    function () {
      keyboardTyper.typeTextWithKeyboard(adapter, "a", { token: token });
    },
    function (err) {
      return err && err.isCancelledError === true;
    }
  );
});
