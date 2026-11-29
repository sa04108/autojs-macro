"use strict";

/**
 * Standalone Emergency Recovery & Reinstaller for autojs-macro
 * - Zero dependency on ./src/** so it still runs if main.js or src/ is broken.
 * - Offers:
 *   1) Rollback to .update_backup
 *   2) Force reinstall from Production (GitHub Releases latest)
 *   3) Force reinstall from Development (GitHub Releases development pre-release)
 * - Preserves user data directories (macros/, logs/, dumps/, captures/) and storages.
 */

(function () {
  if (
    typeof engines === "undefined" ||
    typeof dialogs === "undefined" ||
    typeof Packages === "undefined" ||
    typeof java === "undefined"
  ) {
    return;
  }

  const REPO_OWNER = "sa04108";
  const REPO_NAME = "autojs-macro";
  const MANAGED_ITEMS = [
    "project.json",
    "main.js",
    "floating_service.js",
    "updater.js",
    "build_info.json",
    "src"
  ];
  const MANAGED_ROOT_FILES = [
    "project.json",
    "main.js",
    "floating_service.js",
    "updater.js",
    "build_info.json"
  ];
  const STAGING_DIR = ".update_tmp";
  const BACKUP_DIR = ".update_backup";
  const ROLLBACK_TMP_DIR = ".update_rollback_tmp";

  const File = java.io.File;

  function resolveRoot() {
    try {
      const eng = engines.myEngine();
      if (eng && typeof eng.cwd === "function") {
        const c = String(eng.cwd() || "").trim();
        if (c) {
          return c;
        }
      }
    } catch (err) {
      // Fallback to files.cwd()
    }
    if (typeof files !== "undefined" && files && typeof files.cwd === "function") {
      return String(files.cwd() || "");
    }
    return "";
  }

  function joinPath(base, name) {
    return String(new File(String(base), String(name)).getAbsolutePath());
  }

  function deleteRecursive(targetPath) {
    const target = new File(String(targetPath));
    if (!target.exists()) {
      return true;
    }
    if (target.isDirectory()) {
      const children = target.listFiles();
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          deleteRecursive(String(children[i].getAbsolutePath()));
        }
      }
    }
    return Boolean(target.delete());
  }

  function copyFileBinary(srcFile, dstFile) {
    const parent = dstFile.getParentFile();
    if (parent && !parent.exists()) {
      parent.mkdirs();
    }
    const buf = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 8192);
    const input = new java.io.FileInputStream(srcFile);
    const output = new java.io.FileOutputStream(dstFile);
    try {
      let n;
      while ((n = input.read(buf)) !== -1) {
        output.write(buf, 0, n);
      }
      output.flush();
    } finally {
      try {
        input.close();
      } catch (e1) {
        // Ignore
      }
      try {
        output.close();
      } catch (e2) {
        // Ignore
      }
    }
  }

  function copyRecursive(srcPath, dstPath) {
    const src = new File(String(srcPath));
    const dst = new File(String(dstPath));
    if (src.isDirectory()) {
      if (!dst.exists()) {
        dst.mkdirs();
      }
      const children = src.listFiles();
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          const child = children[i];
          copyRecursive(
            String(child.getAbsolutePath()),
            String(new File(dst, child.getName()).getAbsolutePath())
          );
        }
      }
      return;
    }
    copyFileBinary(src, dst);
  }

  function movePath(srcPath, dstPath) {
    const src = new File(String(srcPath));
    const dst = new File(String(dstPath));
    if (!src.exists()) {
      return;
    }
    if (dst.exists()) {
      deleteRecursive(String(dst.getAbsolutePath()));
    }
    const parent = dst.getParentFile();
    if (parent && !parent.exists()) {
      parent.mkdirs();
    }
    if (src.renameTo(dst)) {
      return;
    }
    copyRecursive(String(src.getAbsolutePath()), String(dst.getAbsolutePath()));
    deleteRecursive(String(src.getAbsolutePath()));
  }

  function isAllowedEntry(entryName) {
    const raw = String(entryName || "");
    if (!raw || raw.indexOf("\0") !== -1 || raw.indexOf("\\") !== -1 || raw.charAt(0) === "/") {
      return false;
    }
    const trimmed = raw.replace(/\/+$/, "");
    if (!trimmed) {
      return false;
    }
    const segs = trimmed.split("/");
    for (let i = 0; i < segs.length; i += 1) {
      if (!segs[i] || segs[i] === "." || segs[i] === ".." || segs[i].charAt(0) === ".") {
        return false;
      }
    }
    if (segs.length === 1) {
      return MANAGED_ROOT_FILES.indexOf(segs[0]) !== -1;
    }
    return segs[0] === "src";
  }

  function buildHttpClient() {
    const okhttp3 = Packages.okhttp3;
    const TimeUnit = java.util.concurrent.TimeUnit;
    return new okhttp3.OkHttpClient.Builder()
      .connectTimeout(30000, TimeUnit.MILLISECONDS)
      .readTimeout(30000, TimeUnit.MILLISECONDS)
      .writeTimeout(30000, TimeUnit.MILLISECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .build();
  }

  function fetchJson(client, url) {
    const okhttp3 = Packages.okhttp3;
    const req = new okhttp3.Request.Builder()
      .url(String(url))
      .get()
      .header("Cache-Control", "no-cache")
      .header("User-Agent", "autojs-macro-recovery/1.0")
      .build();
    const res = client.newCall(req).execute();
    try {
      const status = Number(res.code());
      if (status < 200 || status >= 300) {
        throw new Error(`HTTP ${status} (${url})`);
      }
      return JSON.parse(String(res.body().string()));
    } finally {
      res.close();
    }
  }

  function downloadAndVerifySha256(client, url, destPath, expectedSha256) {
    const okhttp3 = Packages.okhttp3;
    const req = new okhttp3.Request.Builder()
      .url(String(url))
      .get()
      .header("User-Agent", "autojs-macro-recovery/1.0")
      .build();
    const res = client.newCall(req).execute();
    try {
      const status = Number(res.code());
      if (status < 200 || status >= 300) {
        throw new Error(`패키지 다운로드 실패 (HTTP ${status})`);
      }
      const destFile = new File(String(destPath));
      const parent = destFile.getParentFile();
      if (parent && !parent.exists()) {
        parent.mkdirs();
      }
      const digest = java.security.MessageDigest.getInstance("SHA-256");
      const buf = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 8192);
      const input = res.body().byteStream();
      const output = new java.io.FileOutputStream(destFile);
      try {
        let n;
        while ((n = input.read(buf)) !== -1) {
          digest.update(buf, 0, n);
          output.write(buf, 0, n);
        }
        output.flush();
      } finally {
        try {
          input.close();
        } catch (e1) {
          // Ignore
        }
        try {
          output.close();
        } catch (e2) {
          // Ignore
        }
      }
      const rawHash = digest.digest();
      const hex = [];
      for (let i = 0; i < rawHash.length; i += 1) {
        const s = (rawHash[i] & 0xff).toString(16);
        hex.push(s.length === 1 ? "0" + s : s);
      }
      const actual = hex.join("").toLowerCase();
      if (actual !== String(expectedSha256 || "").toLowerCase()) {
        throw new Error("SHA-256 무결성 검증 실패");
      }
    } finally {
      res.close();
    }
  }

  function extractZipSafe(zipPath, destDir) {
    const destRoot = new File(String(destDir));
    destRoot.mkdirs();
    const prefix = String(destRoot.getCanonicalPath()) + File.separator;
    const zis = new java.util.zip.ZipInputStream(
      new java.io.BufferedInputStream(new java.io.FileInputStream(String(zipPath)))
    );
    const buf = java.lang.reflect.Array.newInstance(java.lang.Byte.TYPE, 8192);
    let count = 0;
    let totalBytes = 0;

    try {
      let entry;
      while ((entry = zis.getNextEntry()) !== null) {
        try {
          const name = String(entry.getName() || "").replace(/\\/g, "/");
          if (entry.isDirectory()) {
            const clean = name.replace(/\/+$/, "");
            if (clean && !isAllowedEntry(clean)) {
              throw new Error(`허용되지 않은 디렉토리: ${name}`);
            }
            continue;
          }
          count += 1;
          if (count > 300 || !isAllowedEntry(name)) {
            throw new Error(`허용되지 않은 ZIP 항목: ${name}`);
          }
          const outFile = new File(destRoot, name);
          if (String(outFile.getCanonicalPath()).indexOf(prefix) !== 0) {
            throw new Error(`Zip Slip 차단: ${name}`);
          }
          const parent = outFile.getParentFile();
          if (parent && !parent.exists()) {
            parent.mkdirs();
          }
          const fos = new java.io.FileOutputStream(outFile);
          try {
            let len;
            while ((len = zis.read(buf)) !== -1) {
              totalBytes += len;
              if (totalBytes > 20 * 1024 * 1024) {
                throw new Error("ZIP 용량 제한 초과");
              }
              fos.write(buf, 0, len);
            }
            fos.flush();
          } finally {
            try {
              fos.close();
            } catch (e1) {
              // Ignore
            }
          }
        } finally {
          zis.closeEntry();
        }
      }
    } finally {
      try {
        zis.close();
      } catch (e2) {
        // Ignore
      }
    }
  }

  function stopFloatingService() {
    try {
      if (typeof events !== "undefined" && events && events.broadcast) {
        events.broadcast.emit("autojs_macro:service:stop", { source: "updater_recovery" });
        sleep(500);
      }
    } catch (err) {
      // Ignore
    }
  }

  function launchMain(root) {
    const mainPath = joinPath(root, "main.js");
    if (new File(mainPath).exists()) {
      engines.execScriptFile(mainPath, { path: root });
    }
  }

  function runRollback(root) {
    const backupRoot = joinPath(root, BACKUP_DIR);
    if (!new File(joinPath(backupRoot, "main.js")).exists() || !new File(joinPath(backupRoot, "src")).exists()) {
      throw new Error("유효한 .update_backup 백업이 없습니다.");
    }
    stopFloatingService();
    const tmpRoot = joinPath(root, ROLLBACK_TMP_DIR);
    deleteRecursive(tmpRoot);
    new File(tmpRoot).mkdirs();
    try {
      for (let i = 0; i < MANAGED_ITEMS.length; i += 1) {
        const name = MANAGED_ITEMS[i];
        if (new File(joinPath(root, name)).exists()) {
          movePath(joinPath(root, name), joinPath(tmpRoot, name));
        }
      }
      for (let j = 0; j < MANAGED_ITEMS.length; j += 1) {
        const name = MANAGED_ITEMS[j];
        if (new File(joinPath(backupRoot, name)).exists()) {
          movePath(joinPath(backupRoot, name), joinPath(root, name));
        }
      }
    } finally {
      deleteRecursive(tmpRoot);
    }
  }

  function runReinstall(root, channel) {
    const ts = Date.now();
    const manifestUrl =
      channel === "development"
        ? `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/development/manifest.json?t=${ts}`
        : `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest/download/manifest.json?t=${ts}`;

    const client = buildHttpClient();
    const manifest = fetchJson(client, manifestUrl);
    if (!manifest || !manifest.tag || !manifest.zipFile || !manifest.sha256) {
      throw new Error("유효하지 않은 manifest.json 응답");
    }

    const zipUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/${encodeURIComponent(manifest.tag)}/${encodeURIComponent(manifest.zipFile)}`;
    const staging = joinPath(root, STAGING_DIR);
    const zipPath = joinPath(staging, "release.zip");
    const extracted = joinPath(staging, "extracted");
    const backup = joinPath(root, BACKUP_DIR);

    deleteRecursive(staging);
    new File(staging).mkdirs();
    try {
      downloadAndVerifySha256(client, zipUrl, zipPath, manifest.sha256);
      extractZipSafe(zipPath, extracted);

      if (!new File(joinPath(extracted, "main.js")).exists() || !new File(joinPath(extracted, "src")).isDirectory()) {
        throw new Error("압축 해제 패키지에 필수 파일이 누락되었습니다.");
      }

      stopFloatingService();
      deleteRecursive(backup);
      new File(backup).mkdirs();

      try {
        for (let i = 0; i < MANAGED_ITEMS.length; i += 1) {
          const name = MANAGED_ITEMS[i];
          if (new File(joinPath(root, name)).exists()) {
            movePath(joinPath(root, name), joinPath(backup, name));
          }
        }
        for (let j = 0; j < MANAGED_ITEMS.length; j += 1) {
          const name = MANAGED_ITEMS[j];
          if (new File(joinPath(extracted, name)).exists()) {
            movePath(joinPath(extracted, name), joinPath(root, name));
          }
        }
      } catch (swapErr) {
        for (let k = 0; k < MANAGED_ITEMS.length; k += 1) {
          const name = MANAGED_ITEMS[k];
          deleteRecursive(joinPath(root, name));
          if (new File(joinPath(backup, name)).exists()) {
            movePath(joinPath(backup, name), joinPath(root, name));
          }
        }
        throw swapErr;
      }
      return manifest.version;
    } finally {
      deleteRecursive(staging);
    }
  }

  const root = resolveRoot();
  if (!root || !new File(joinPath(root, "project.json")).exists()) {
    dialogs.alert("오류", "autojs-macro 프로젝트 루트 폴더를 찾을 수 없습니다.");
    return;
  }

  const choice = dialogs.select("autojs-macro 비상 복구 / 재설치", [
    "1. 직전 백업으로 롤백 (.update_backup)",
    "2. Production 정식 최신 강제 재설치",
    "3. Development (devel) 최신 강제 재설치",
    "취소"
  ]);

  if (choice < 0 || choice === 3) {
    return;
  }

  threads.start(function () {
    try {
      if (choice === 0) {
        toast("백업 복원 중...");
        runRollback(root);
        dialogs.alert("복구 완료", "이전 버전으로 롤백했습니다. main.js를 실행합니다.");
      } else {
        const ch = choice === 2 ? "development" : "production";
        toast(`${ch} 최신 버전 다운로드 중...`);
        const ver = runReinstall(root, ch);
        dialogs.alert("재설치 완료", `${ch} (${ver}) 설치가 완료되었습니다. main.js를 실행합니다.`);
      }
      launchMain(root);
    } catch (err) {
      dialogs.alert("복구 실패", err && err.message ? err.message : String(err));
    }
  });
})();
