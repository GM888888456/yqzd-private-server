#!/usr/bin/env node
"use strict";
/**
 * 资源抓取脚本 —— 把 v1.0.16 瘦客户端所需的全部远程 bundle 从官方 CDN 抓到本地 resources/，
 * 使私服可完全离线下发（不依赖官方 CDN）。
 *
 * 用法: node tools/capture-resources.js [输出目录=../resources]
 * 依据: x_v1016 settings.674c3.json 的 assets.bundleVers + remoteBundles
 * 每 bundle 抓: cc.config.<ver>.json / index.<ver>.js / import/<..> / native/<..>
 *
 * 说明: cocos bundle 的 import 文件按 pack 组织（packs 键 -> import/<id前2位>/<id>.<hash>.json）。
 *       本脚本按 manifest 解析并抓取；个别无法推断路径的文件会记录到 capture-report.json 供人工补抓。
 */
const fs = require("fs");
const path = require("path");

const SETTINGS = process.env.YQZD_V1016_SETTINGS ||
  "/data/ios-build/yqzd_official/x_v1016/Payload/mousegame-mobile.app/src/settings.674c3.json";
const CDN = process.env.YQZD_CDN_ORIGIN || "https://sw-yqzd-res.hortorgames.com";
const OUT = process.argv[2] || path.join(__dirname, "..", "resources");

async function fetchBuf(url) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return Buffer.from(await r.arrayBuffer());
}

async function main() {
  const settings = JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
  const bundleVers = settings.assets.bundleVers || {};
  const remote = new Set(settings.assets.remoteBundles || []);
  fs.mkdirSync(OUT, { recursive: true });
  const report = { captured: [], failed: [], skipped: [] };

  for (const [bundle, ver] of Object.entries(bundleVers)) {
    if (bundle === "internal") { report.skipped.push(bundle); continue; } // internal 随包
    const base = `${CDN}/ios/remote/${bundle}`;
    try {
      // 1) manifest
      const man = await fetchBuf(`${base}/cc.config.${ver}.json`);
      fs.mkdirSync(path.join(OUT, bundle), { recursive: true });
      fs.writeFileSync(path.join(OUT, bundle, `cc.config.${ver}.json`), man);
      const md = JSON.parse(man.toString("utf8"));
      report.captured.push(`${bundle}/cc.config.${ver}.json`);

      // 2) index.js（预加载脚本）
      if (md.hasPreloadScript) {
        try {
          const idx = await fetchBuf(`${base}/index.${ver}.js`);
          fs.writeFileSync(path.join(OUT, bundle, `index.${ver}.js`), idx);
          report.captured.push(`${bundle}/index.${ver}.js`);
        } catch (e) { report.failed.push(`${bundle}/index.${ver}.js (${e.message})`); }
      }

      // 3) import 文件（按 packs / versions 推断）
      const packs = md.packs || {};
      const verImport = (md.versions && md.versions.import) || [];
      // 若 versions.import 为 [totalCount, hash]（全 pack），hash 用于所有 pack 文件
      const packHash = (verImport.length === 2 && typeof verImport[1] === "string") ? verImport[1] : null;
      for (const packId of Object.keys(packs)) {
        const h = packHash || verImport[1];
        if (!h) { report.failed.push(`${bundle} import pack ${packId} (无版本哈希)`); continue; }
        const rel = `import/${packId.slice(0, 2)}/${packId}.${h}.json`;
        try {
          const buf = await fetchBuf(`${base}/${rel}`);
          fs.mkdirSync(path.dirname(path.join(OUT, bundle, rel)), { recursive: true });
          fs.writeFileSync(path.join(OUT, bundle, rel), buf);
          report.captured.push(`${bundle}/${rel}`);
        } catch (e) { report.failed.push(`${bundle}/${rel} (${e.message})`); }
      }

      // 4) native 文件（versions.native 为 [idx, hash, ...] 逐资产）
      const verNative = (md.versions && md.versions.native) || [];
      const uuids = md.uuids || [];
      for (let i = 0; i + 1 < verNative.length; i += 2) {
        const idx = verNative[i], h = verNative[i + 1];
        const uuid = uuids[idx];
        if (!uuid || typeof h !== "string") continue;
        // native 资产路径不直接可得（依赖 paths/type），此处记录待人工补抓
        report.failed.push(`${bundle} native[${idx}] hash=${h} (需按 paths 解析补抓)`);
      }
    } catch (e) {
      report.failed.push(`${bundle}/cc.config.${ver}.json (${e.message})`);
    }
    process.stdout.write(`\r[${report.captured.length} 文件] 当前 bundle=${bundle}`);
  }
  console.log("");
  fs.writeFileSync(path.join(OUT, "capture-report.json"), JSON.stringify(report, null, 1));
  console.log(`完成: 抓取 ${report.captured.length} 文件, 失败/待补 ${report.failed.length}, 跳过 ${report.skipped.length}`);
  console.log(`报告: ${path.join(OUT, "capture-report.json")}`);
  if (report.failed.length) {
    console.log("待人工补抓示例（前 10）:");
    report.failed.slice(0, 10).forEach((x) => console.log("  -", x));
  }
}

main().catch((e) => { console.error("capture failed:", e); process.exit(1); });