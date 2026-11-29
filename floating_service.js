"use strict";

/**
 * Root-level entrypoint for the isolated background floating service engine.
 * Launched from main.js via engines.execScriptFile("floating_service.js").
 * Running from project root keeps files.cwd() at project root and ensures
 * AutoJs6's CommonJS loader resolves ./src/** modules and nested ../ requires
 * without top-level parent-directory resolution errors.
 */
(function () {
  const autojsAdapter = require("./src/adapters/autojs_adapter");
  const floatingService = require("./src/ui/floating_service");

  if (!autojsAdapter.isAutoJsRuntime()) {
    return;
  }

  const adapter = autojsAdapter.createAutoJsAdapter();
  const controller = floatingService.createFloatingServiceController(adapter);
  controller.start();
})();
