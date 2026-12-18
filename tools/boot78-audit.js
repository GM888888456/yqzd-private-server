"use strict";
// 0.1.78 Bundle 资源审计：线上 manifest vs 客户端内置 settings vs 服务器文件可达性
const fs = require("fs");
const path = require("path");
const BASE = process.argv[2] || "http://127.0.0.1:8443";
const SETTINGS = path.join(__dirname, "..", "game-resources", "Payload", "src", "settings.674c3.json");
(async () => {
  const res = await fetch(BASE + "/ios/manifest/ios/0.1.78.json");
  const manifest = await res.json();
  const local = JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
  const mv = manifest.bundleVers || {};
  const lv = (local.assets && local.assets.bundleVers) || {};
  const diff = [];
  const missingLocal = [];
  for (const k of Object.keys(mv)) {
    if (!(k in lv)) missingLocal.push(k);
    else if (lv[k] !== mv[k]) diff.push(k + ": local=" + lv[k] + " manifest=" + mv[k]);
  }
  const unreachable = [];
  let checked = 0;
  for (const k of Object.keys(mv)) {
    const v = mv[k];
    for (const rel of ["cc.config." + v + ".json", "index." + v + ".js"]) {
      const u = BASE + "/ios/remote/" + k + "/" + rel;
      checked++;
      const r = await fetch(u, { method: "HEAD" }).catch(() => null);
      const st = r ? r.status : 0;
      if (!(r && r.ok)) unreachable.push(k + "/" + rel + " -> " + st);
    }
  }
  console.log(JSON.stringify({
    manifestVersionKeys: Object.keys(mv).length,
    localBundleVersKeys: Object.keys(lv).length,
    keysOnlyInManifest: missingLocal,
    versionDiffs: diff.slice(0, 20),
    versionDiffCount: diff.length,
    filesChecked: checked,
    unreachable,
  }, null, 1));
})();
