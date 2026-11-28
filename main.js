"ui";
"use strict";

/**
 * autojs-macro Main Configuration UI (AutoJs6 UI Engine)
 * - Checks & guides Accessibility (+ Android 13+ Restricted Settings),
 *   Overlay, and Battery Optimization permissions.
 * - Stores Gemini API key strictly in autojs_macro_secrets storage.
 * - Launches/stops src/ui/floating_service.js in an isolated background engine.
 * - Never executes blocking calls (sleep/waitFor/http/accessibility) on UI thread.
 */

const autojsAdapterModule = require("./src/adapters/autojs_adapter");
const settingsModule = require("./src/config/settings");
const macroRepoModule = require("./src/store/macro_repo");
const floatingServiceModule = require("./src/ui/floating_service");

const SERVICE_SCRIPT_NAME = floatingServiceModule.SERVICE_SCRIPT_NAME;
const BROADCAST_EVENTS = floatingServiceModule.BROADCAST_EVENTS;

const adapter = autojsAdapterModule.createAutoJsAdapter();
const settingsStore = settingsModule.createSettingsStore(adapter);
const macroRepo = macroRepoModule.createMacroRepo(adapter);

const MODEL_OPTIONS = ["gemini-2.5-flash", "gemini-2.5-pro"];

function openAndroidIntent(actionName, withPackageUri) {
  try {
    if (typeof android === "undefined" || typeof app === "undefined") {
      return false;
    }
    const Intent = android.content.Intent;
    const Uri = android.net.Uri;
    const intent = new Intent(actionName);
    if (withPackageUri) {
      intent.setData(Uri.parse("package:" + adapter.getSelfPackageName()));
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    app.startActivity(intent);
    return true;
  } catch (err) {
    adapter.toast("설정 화면을 열 수 없습니다.");
    return false;
  }
}

function renderMainUi() {
  if (typeof ui === "undefined" || !ui || typeof ui.layout !== "function") {
    return;
  }

  ui.layout(
    '<scroll>' +
      '  <vertical padding="16">' +
      '    <text text="autojs-macro 설정" textSize="22sp" textStyle="bold" textColor="#111827" marginBottom="4"/>' +
      '    <text text="Phase 1: 권한 진단 · 보안 설정 · 분리된 플로팅 서비스" textSize="12sp" textColor="#6B7280" marginBottom="16"/>' +
      "" +
      '    <card cardCornerRadius="8" cardElevation="2" marginBottom="12">' +
      '      <vertical padding="12">' +
      '        <text text="1. 필수 권한 체크" textSize="16sp" textStyle="bold" marginBottom="8"/>' +
      '        <horizontal gravity="center_vertical" marginBottom="6">' +
      '          <text id="tvAccessStatus" text="접근성 서비스: 확인 중..." layout_weight="1" textSize="13sp"/>' +
      '          <button id="btnAccessSettings" text="설정 열기" style="Widget.AppCompat.Button.Colored"/>' +
      "        </horizontal>" +
      '        <text text="※ Android 13+ 안내: 접근성이 차단된 경우 [설정 &gt; 앱 &gt; AutoJs6 &gt; 우측 상단 ⋮ &gt; 제한된 설정 허용]을 먼저 활성화한 뒤 접근성을 켜세요." textSize="11sp" textColor="#B45309" bg="#FEF3C7" padding="8" marginBottom="8"/>' +
      '        <horizontal gravity="center_vertical" marginBottom="6">' +
      '          <text id="tvOverlayStatus" text="다른 앱 위에 표시: 확인 중..." layout_weight="1" textSize="13sp"/>' +
      '          <button id="btnOverlaySettings" text="권한 허용"/>' +
      "        </horizontal>" +
      '        <horizontal gravity="center_vertical" marginBottom="6">' +
      '          <text id="tvBatteryStatus" text="배터리 최적화 제외: 확인 중..." layout_weight="1" textSize="13sp"/>' +
      '          <button id="btnBatterySettings" text="제외 설정"/>' +
      "        </horizontal>" +
      '        <button id="btnRefreshPerm" text="권한 상태 새로고침" marginTop="4"/>' +
      "      </vertical>" +
      "    </card>" +
      "" +
      '    <card cardCornerRadius="8" cardElevation="2" marginBottom="12">' +
      '      <vertical padding="12">' +
      '        <text text="2. Gemini API 키 (로컬 보안 저장소)" textSize="16sp" textStyle="bold" marginBottom="4"/>' +
      '        <text id="tvApiKeyStatus" text="저장 상태: 확인 중..." textSize="12sp" textColor="#4B5563" marginBottom="6"/>' +
      '        <input id="etApiKey" hint="Gemini API 키 입력 (autojs_macro_secrets에만 저장)" inputType="textPassword" singleLine="true"/>' +
      '        <horizontal marginTop="6">' +
      '          <button id="btnSaveApiKey" text="API 키 저장" layout_weight="1" marginRight="6" style="Widget.AppCompat.Button.Colored"/>' +
      '          <button id="btnClearApiKey" text="키 삭제" layout_weight="1"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "" +
      '    <card cardCornerRadius="8" cardElevation="2" marginBottom="12">' +
      '      <vertical padding="12">' +
      '        <text text="3. 실행 및 안전 설정" textSize="16sp" textStyle="bold" marginBottom="8"/>' +
      '        <text text="기본 탐색 모델" textSize="13sp" marginBottom="4"/>' +
      '        <spinner id="spModel" entries="gemini-2.5-flash|gemini-2.5-pro" marginBottom="8"/>' +
      '        <text text="thinkingBudget (정수, 0=최소 지연)" textSize="13sp" marginBottom="4"/>' +
      '        <input id="etThinkingBudget" inputType="number" singleLine="true" marginBottom="8"/>' +
      '        <Switch id="swPiiMasking" text="PII 마스킹 활성화 (계좌·카드·전화·주민번호)" marginBottom="6"/>' +
      '        <Switch id="swStopBeforePay" text="Stop-before-pay 안전 모드 (결제/송금 직전 정지)" marginBottom="8"/>' +
      '        <button id="btnSaveConfig" text="설정 저장" style="Widget.AppCompat.Button.Colored"/>' +
      "      </vertical>" +
      "    </card>" +
      "" +
      '    <card cardCornerRadius="8" cardElevation="2" marginBottom="12">' +
      '      <vertical padding="12">' +
      '        <text text="4. 백그라운드 플로팅 서비스" textSize="16sp" textStyle="bold" marginBottom="8"/>' +
      '        <button id="btnStartService" text="플로팅 서비스 시작" style="Widget.AppCompat.Button.Colored" marginBottom="6"/>' +
      '        <horizontal>' +
      '          <button id="btnRequestDump" text="현재 화면 분석 덤프" layout_weight="1" marginRight="6"/>' +
      '          <button id="btnStopService" text="서비스 중지" layout_weight="1"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "" +
      '    <card cardCornerRadius="8" cardElevation="2" marginBottom="16">' +
      '      <vertical padding="12">' +
      '        <text text="5. 저장된 매크로 (고속 재생)" textSize="16sp" textStyle="bold" marginBottom="6"/>' +
      '        <text id="tvMacroSummary" text="저장된 매크로가 없습니다." textSize="12sp" textColor="#4B5563" marginBottom="6"/>' +
      '        <spinner id="spSavedMacros" marginBottom="8"/>' +
      '        <horizontal>' +
      '          <button id="btnRunMacro" text="실행" layout_weight="1" marginRight="4" style="Widget.AppCompat.Button.Colored"/>' +
      '          <button id="btnDeleteMacro" text="삭제" layout_weight="1" marginRight="4"/>' +
      '          <button id="btnRefreshMacros" text="새로고침" layout_weight="1"/>' +
      "        </horizontal>" +
      "      </vertical>" +
      "    </card>" +
      "  </vertical>" +
      "</scroll>"
  );

  function refreshPermissionStatus() {
    const hasAccess = adapter.hasAccessibility();
    const hasOverlay = adapter.hasOverlayPermission();
    const hasBattery = adapter.isIgnoringBatteryOptimizations();

    ui.tvAccessStatus.setText("접근성 서비스: " + (hasAccess ? "활성화됨" : "미허용 (필수)"));
    ui.tvOverlayStatus.setText("다른 앱 위에 표시: " + (hasOverlay ? "허용됨" : "미허용 (필수)"));
    ui.tvBatteryStatus.setText("배터리 최적화 제외: " + (hasBattery ? "설정됨" : "권장 (미설정)"));
  }

  function refreshApiKeyStatus() {
    const saved = settingsStore.hasApiKey();
    ui.tvApiKeyStatus.setText(
      saved
        ? "저장 상태: 저장됨 (autojs_macro_secrets)"
        : "저장 상태: 미설정"
    );
  }

  function loadConfigToUi() {
    const cfg = settingsStore.getConfig();
    const modelIdx = MODEL_OPTIONS.indexOf(cfg.model);
    ui.spModel.setSelection(modelIdx >= 0 ? modelIdx : 0);
    ui.etThinkingBudget.setText(String(cfg.thinkingBudget));
    ui.swPiiMasking.setChecked(Boolean(cfg.piiMaskingEnabled));
    ui.swStopBeforePay.setChecked(Boolean(cfg.stopBeforePay));
  }

  ui.btnRefreshPerm.on("click", function () {
    refreshPermissionStatus();
    adapter.toast("권한 상태를 갱신했습니다.");
  });

  ui.btnAccessSettings.on("click", function () {
    openAndroidIntent("android.settings.ACCESSIBILITY_SETTINGS", false);
  });

  ui.btnOverlaySettings.on("click", function () {
    if (typeof floaty !== "undefined" && floaty && typeof floaty.requestPermission === "function") {
      floaty.requestPermission();
      return;
    }
    openAndroidIntent("android.settings.action.MANAGE_OVERLAY_PERMISSION", true);
  });

  ui.btnBatterySettings.on("click", function () {
    openAndroidIntent("android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", true);
  });

  ui.btnSaveApiKey.on("click", function () {
    const inputVal = String(ui.etApiKey.text() || "").trim();
    if (!inputVal) {
      adapter.toast("API 키를 입력해 주세요.");
      return;
    }
    settingsStore.setApiKey(inputVal);
    ui.etApiKey.setText("");
    refreshApiKeyStatus();
    adapter.toast("API 키를 보안 저장소에 저장했습니다.");
  });

  ui.btnClearApiKey.on("click", function () {
    settingsStore.clearApiKey();
    ui.etApiKey.setText("");
    refreshApiKeyStatus();
    adapter.toast("저장된 API 키를 삭제했습니다.");
  });

  ui.btnSaveConfig.on("click", function () {
    const selectedIdx = Number(ui.spModel.getSelectedItemPosition()) || 0;
    const selectedModel = MODEL_OPTIONS[selectedIdx] || MODEL_OPTIONS[0];
    const parsedBudget = parseInt(String(ui.etThinkingBudget.text() || "0"), 10);
    const budget = isNaN(parsedBudget) || parsedBudget < 0 ? 0 : parsedBudget;

    settingsStore.updateConfig({
      model: selectedModel,
      thinkingBudget: budget,
      piiMaskingEnabled: Boolean(ui.swPiiMasking.isChecked()),
      stopBeforePay: Boolean(ui.swStopBeforePay.isChecked())
    });

    adapter.broadcastEmit(BROADCAST_EVENTS.RELOAD_CONFIG, { updatedAt: adapter.now() });
    adapter.toast("설정을 저장했습니다.");
  });

  ui.btnStartService.on("click", function () {
    if (!adapter.hasOverlayPermission()) {
      adapter.toast("먼저 '다른 앱 위에 표시' 권한을 허용해 주세요.");
      return;
    }
    adapter.execScriptFile(SERVICE_SCRIPT_NAME);
    adapter.toast("플로팅 서비스를 시작합니다.");
  });

  ui.btnRequestDump.on("click", function () {
    adapter.broadcastEmit(BROADCAST_EVENTS.DUMP_SCREEN, { source: "main_ui" });
    adapter.toast("현재 화면 분석 덤프를 요청했습니다.");
  });

  ui.btnStopService.on("click", function () {
    adapter.broadcastEmit(BROADCAST_EVENTS.STOP_SERVICE, { source: "main_ui" });
    adapter.toast("플로팅 서비스 중지를 요청했습니다.");
  });

  let cachedMacros = [];

  function refreshSavedMacros() {
    cachedMacros = macroRepo.list();
    if (cachedMacros.length === 0) {
      ui.tvMacroSummary.setText("저장된 매크로가 없습니다. AI 실행 성공 시 자동 저장됩니다.");
      if (typeof android !== "undefined" && android.widget && android.widget.ArrayAdapter) {
        const emptyAdapter = new android.widget.ArrayAdapter(
          activity,
          android.R.layout.simple_spinner_dropdown_item,
          ["(저장된 매크로 없음)"]
        );
        ui.spSavedMacros.setAdapter(emptyAdapter);
      }
      return;
    }

    ui.tvMacroSummary.setText(`총 ${cachedMacros.length}개의 저장된 매크로 (로컬 고속 재생 지원)`);
    const labels = [];
    for (let i = 0; i < cachedMacros.length; i += 1) {
      const m = cachedMacros[i];
      labels.push(`${m.name} (${m.steps.length}단계)`);
    }
    if (typeof android !== "undefined" && android.widget && android.widget.ArrayAdapter) {
      const listAdapter = new android.widget.ArrayAdapter(
        activity,
        android.R.layout.simple_spinner_dropdown_item,
        labels
      );
      ui.spSavedMacros.setAdapter(listAdapter);
    }
  }

  function getSelectedMacro() {
    if (cachedMacros.length === 0) {
      return null;
    }
    const idx = Number(ui.spSavedMacros.getSelectedItemPosition()) || 0;
    return cachedMacros[idx] || null;
  }

  ui.btnRunMacro.on("click", function () {
    const selected = getSelectedMacro();
    if (!selected) {
      adapter.toast("실행할 저장된 매크로가 없습니다.");
      return;
    }
    adapter.broadcastEmit(BROADCAST_EVENTS.RUN_MACRO, {
      macroId: selected.id
    });
    adapter.toast(`매크로 실행 요청: ${selected.name}`);
  });

  ui.btnDeleteMacro.on("click", function () {
    const selected = getSelectedMacro();
    if (!selected) {
      adapter.toast("삭제할 매크로가 없습니다.");
      return;
    }
    macroRepo.remove(selected.id);
    refreshSavedMacros();
    adapter.toast(`매크로를 삭제했습니다: ${selected.name}`);
  });

  ui.btnRefreshMacros.on("click", function () {
    refreshSavedMacros();
    adapter.toast("저장된 매크로 목록을 갱신했습니다.");
  });

  ui.emitter.on("resume", function () {
    refreshPermissionStatus();
    refreshSavedMacros();
  });

  refreshPermissionStatus();
  refreshApiKeyStatus();
  loadConfigToUi();
  refreshSavedMacros();
}

renderMainUi();
