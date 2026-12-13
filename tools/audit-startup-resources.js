#!/usr/bin/env node
"use strict";

/**
 * 审计私服启动阶段会使用的 Cocos bundle 入口资源。
 *
 * 用法：
 *   YQZD_SERVER_URL=http://127.0.0.1:8443 node tools/audit-startup-resources.js
 *
 * 检查 settings 中每个 remoteBundle 的 cc.config 与 preload index.js，
 * 同时检查私服 manifest。输出 startup-resource-audit.json。
 * 不修改服务器文件、不触发游戏 RPC、不访问账号数据。
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const SETTINGS_FILE = process.env.YQZD_SETTINGS ||
  path.join(ROOT, "game-resources/Payload/src/settings.674c3.json");
const ENV_FILE = process.env.YQZD_ENV_FILE ||
  path.join(ROOT, "game-resources/Payload/hortor/env.js");
const RESOURCE_ROOT = path.resolve(process.env.YQZD_RESOURCE_ROOT ||
  path.join(ROOT, "resources"));
const SERVER = (process.env.YQZD_SERVER_URL || "http://127.0.0.1:8443").replace(/\/$/, "");
const OUTPUT = process.env.YQZD_AUDIT_OUTPUT ||
  path.join(ROOT, "startup-resource-audit.json");
const CONCURRENCY = Math.max(1, Math.min(16, Number(process.env.YQZD_AUDIT_CONCURRENCY) || 6));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}
function localFile(bundle, file) {
  return path.join(RESOURCE_ROOT, bundle, file);
}
async function request(url) {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20000) });
  const body = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    type: response.headers.get("content-type") || "",
    source: response.headers.get("x-proxy-source") || "",
    bytes: body.length,
    sha256: sha256(body),
    body,
  };
}
function inspectPayload(result, kind, expectedName) {
  const problems = [];
  if (result.status !== 200) problems.push("HTTP_" + result.status);
  if (/text\/html/i.test(result.type) || /^\s*<!doctype html|^\s*<html/i.test(result.body.toString("utf8", 0, 256))) {
    problems.push("HTML_INSTEAD_OF_" + kind.toUpperCase());
  }
  if (kind === "config" && result.status === 200 && !problems.length) {
    try {
      const config = JSON.parse(result.body.toString("utf8"));
      if (config.name && config.name !== expectedName) problems.push("BUNDLE_NAME_MISMATCH:" + config.name);
      if (!config || typeof config !== "object" || Array.isArray(config)) problems.push("INVALID_CONFIG_JSON");
      return { problems, config };
    } catch (e) {
      problems.push("INVALID_CONFIG_JSON:" + e.message);
    }
  }
  return { problems, config: null };
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await fn(items[index]);
    }
  }));
  return out;
}

async function main() {
  if (!fs.existsSync(SETTINGS_FILE)) throw new Error("settings not found: " + SETTINGS_FILE);
  const settings = readJson(SETTINGS_FILE);
  const envText = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
  const versionMatch = envText.match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
  const manifestPathMatch = envText.match(/APP_MANIFEST_URL\s*=\s*['"]([^'"]+)['"]/);
  const appVersion = versionMatch ? versionMatch[1] : "0.1.77";
  const manifestPath = manifestPathMatch ? manifestPathMatch[1] : "manifest/ios";
  const cdnMatch = envText.match(/env\\.APP_CDN\\s*=\\s*['"]([^'"]+)['"]/);
  const appCdn = cdnMatch ? cdnMatch[1].replace(/\\/$/, "") : null;
  const settingsServer = settings.assets && settings.assets.server
    ? String(settings.assets.server).replace(/\\/$/, "") : null;
  const settingsProblems = [];
  if (appCdn && settingsServer && appCdn !== settingsServer) {
    settingsProblems.push("APP_CDN_SETTINGS_SERVER_MISMATCH");
  }
  if (!appCdn) settingsProblems.push("APP_CDN_NOT_FOUND_IN_ENV");
  if (!settingsServer) settingsProblems.push("ASSETS_SERVER_NOT_FOUND_IN_SETTINGS");

  const manifestUrl = `${SERVER}/${manifestPath}/${appVersion}.json?random=resource-audit`;
  let manifest;
  const manifestResult = await request(manifestUrl);
  const manifestProblems = [];
  if (manifestResult.status !== 200) manifestProblems.push("HTTP_" + manifestResult.status);
  try {
    manifest = JSON.parse(manifestResult.body.toString("utf8"));
    if (!manifest || typeof manifest.bundleVers !== "object" || Array.isArray(manifest.bundleVers)) {
      manifestProblems.push("INVALID_MANIFEST_SHAPE");
    }
  } catch (e) {
    manifestProblems.push("INVALID_MANIFEST_JSON:" + e.message);
  }

  const assets = settings.assets || {};
  const versions = assets.bundleVers || {};
  const bundles = [...new Set(assets.remoteBundles || [])].filter(name => name !== "internal");
  const preloadBundles = (assets.preloadBundles || []).map(item => typeof item === "string" ? item : item.bundle).filter(Boolean);
  for (const bundle of preloadBundles) {
    if (!bundles.includes(bundle)) settingsProblems.push("PRELOAD_BUNDLE_NOT_REMOTE:" + bundle);
    if (!versions[bundle]) settingsProblems.push("PRELOAD_BUNDLE_VERSION_MISSING:" + bundle);
  }
  const jobs = [];
  for (const bundle of bundles) {
    const version = versions[bundle];
    if (!version) {
      jobs.push({ bundle, kind: "config", file: "", error: "NO_BUNDLE_VERSION" });
      continue;
    }
    jobs.push({ bundle, kind: "config", file: `cc.config.${version}.json` });
  }

  const results = await mapLimit(jobs, CONCURRENCY, async job => {
    if (job.error) return job;
    const url = `${SERVER}/ios/remote/${job.bundle}/${job.file}`;
    try {
      const result = await request(url);
      const inspected = inspectPayload(result, "config", job.bundle);
      const local = localFile(job.bundle, job.file);
      const localExists = fs.existsSync(local);
      const localHash = localExists ? sha256(fs.readFileSync(local)) : null;
      const record = {
        bundle: job.bundle, kind: "config", url, status: result.status,
        contentType: result.type, source: result.source || (localExists ? "unknown-local" : "unknown-cdn"),
        bytes: result.bytes, sha256: result.sha256, localExists, localSha256: localHash,
        problems: inspected.problems,
      };
      const config = inspected.config;
      if (config && config.hasPreloadScript) {
        const indexFile = `index.${versions[job.bundle]}.js`;
        try {
          const indexUrl = `${SERVER}/ios/remote/${job.bundle}/${indexFile}`;
          const index = await request(indexUrl);
          const indexProblems = [];
          if (index.status !== 200) indexProblems.push("HTTP_" + index.status);
          if (/text\/html/i.test(index.type) || /^\s*<!doctype html|^\s*<html/i.test(index.body.toString("utf8", 0, 256))) {
            indexProblems.push("HTML_INSTEAD_OF_JS");
          }
          const indexLocal = localFile(job.bundle, indexFile);
          const indexLocalExists = fs.existsSync(indexLocal);
          const indexLocalHash = indexLocalExists ? sha256(fs.readFileSync(indexLocal)) : null;
          record.preloadScript = {
            url: indexUrl, status: index.status, contentType: index.type,
            source: index.source, bytes: index.bytes, sha256: index.sha256,
            localExists: indexLocalExists, localSha256: indexLocalHash,
            problems: indexProblems,
          };
        } catch (e) {
          record.preloadScript = { problems: [String(e)] };
        }
      }
      return record;
    } catch (e) {
      return { bundle: job.bundle, kind: "config", url, problems: [String(e)] };
    }
  });

  const failures = [];
  if (settingsProblems.length) failures.push({ resource: "client-settings", problems: settingsProblems });
  if (manifestProblems.length) failures.push({ resource: "manifest", problems: manifestProblems });
  for (const item of results) {
    if (item.error || (item.problems && item.problems.length)) failures.push({ resource: item.bundle, problems: item.problems || [item.error] });
    if (item.preloadScript && item.preloadScript.problems.length) failures.push({ resource: item.bundle + "/index.js", problems: item.preloadScript.problems });
  }
  const report = {
    generatedAt: new Date().toISOString(),
    server: SERVER,
    settings: SETTINGS_FILE,
    appVersion,
    clientSettings: {
      assetsServer: settingsServer,
      appCdn,
      remoteBundleCount: bundles.length,
      preloadBundles,
      preloadBundleVersions: Object.fromEntries(preloadBundles.map(name => [name, versions[name] || null])),
      problems: settingsProblems,
    },
    manifest: {
      url: manifestUrl, status: manifestResult.status, contentType: manifestResult.type,
      bytes: manifestResult.bytes, sha256: manifestResult.sha256,
      bundleVersKeys: manifest && manifest.bundleVers ? Object.keys(manifest.bundleVers).length : 0,
      note: "私服 manifest 的空 bundleVers 是有意设计，客户端沿用内置 settings 版本。",
      problems: manifestProblems,
    },
    checkedBundles: results.length,
    checkedPreloadScripts: results.filter(x => x.preloadScript).length,
    failures,
    results,
  };
  fs.writeFileSync(OUTPUT, JSON.stringify(report, null, 2));
  console.log(`Manifest: HTTP ${manifestResult.status}; bundles: ${report.checkedBundles}; preload scripts: ${report.checkedPreloadScripts}`);
  console.log(`Failures: ${failures.length}; report: ${OUTPUT}`);
  if (failures.length) {
    for (const failure of failures.slice(0, 30)) console.log(` - ${failure.resource}: ${failure.problems.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("All bundle configs and preload scripts passed the startup-resource audit.");
  }
}

main().catch(error => {
  console.error("resource audit failed:", error);
  process.exitCode = 1;
});
