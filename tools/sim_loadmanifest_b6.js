// 模拟 load-manifest.js + main.js delegate 在 6 种服务器响应下的行为
// 用真实文件代码（非复制品）：load-manifest.js 直接 require；delegate 从 main.js 源码提取 eval
const fs = require("fs");
const B6 = "/data/ios-build/yqzd_official/v_pvt_work_x1016_b6/Payload/mousegame-mobile.app";
const B5 = "/data/ios-build/yqzd_official/v_pvt_work_x1016/Payload/mousegame-mobile.app";

function makeEnv() {
  globalThis.env = Object.create(null);
  Object.assign(globalThis.env, {
    APP_ENGINE: "cc3", APP_HOST: "native", APP_PLATFORM: "ios", APP_STAGE: "production",
    APP_MODE: "release", APP_VERSION: "0.1.77", APP_HOT_UPDATE_VERSION: "0.0.1", APP_DEBUG: false,
    APP_CDN: "http://103.149.93.127:8443/ios", APP_CDNS: ["http://103.149.93.127:8443/ios"],
    APP_SERVER: "http://103.149.93.127:8443", APP_SERVER_AUDIT: "http://103.149.93.127:8443",
    APP_MANIFEST_URL: "manifest/ios", APP_COMMIT_ID: "#x", GAME_SERVER_PLATFORM: "hortor-mix",
    GAME_SERVER_DEBUG: false, BATTLE_VERSION: "0.0.41",
  });
}

// 从 main.js 提取 onPostBaseInitDelegate 回调源码（真实代码）
function extractDelegate(mainjsPath) {
  const src = fs.readFileSync(mainjsPath, "utf8");
  const start = src.indexOf("cc.game.onPostBaseInitDelegate.add(() => {");
  if (start < 0) throw new Error("delegate not found");
  // 找到配对的 "});" —— 简单括号计数（回调体内无模板串含括号风险，此文件简单）
  let i = src.indexOf("{", start), depth = 0, end = -1;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) { end = i; break; } }
  }
  return src.slice(start + "cc.game.onPostBaseInitDelegate.add(".length, end + 1); // "(() => {...})"
}

function runDelegate(delegateSrc, settingsJson) {
  const overrides = [];
  const cc = { game: {}, settings: { overrideSettings: (...a) => overrides.push(a) } };
  const application = { settingsPath: "src/settings.674c3.json" };
  globalThis.fsUtils = { readJsonSync: () => settingsJson };
  globalThis.builtinVers = undefined;
  const fn = eval("(" + delegateSrc + ")");
  return Promise.resolve()
    .then(() => fn())
    .then(() => ({ ok: true, overrides, builtinVers: globalThis.builtinVers }))
    .catch((e) => ({ ok: false, err: String(e && e.message || e) }));
}

const SETTINGS = { assets: { bundleVers: { main: "6585a", game: "6f563" }, remoteBundles: ["main", "game"], jsbDownloaderTimeout: 10 } };

async function scenario(name, manifestPath, mainjsPath, fetchImpl, expect) {
  makeEnv();
  globalThis.fetch = fetchImpl;
  delete require.cache[require.resolve(manifestPath)];
  require(manifestPath); // 定义 globalThis.loadManifest
  const delegateSrc = extractDelegate(mainjsPath);
  const r = await runDelegate(delegateSrc, SETTINGS);
  const pass = expect(r);
  console.log(`${pass ? "PASS" : "FAIL"} | ${name} | delegate ${r.ok ? "resolve(游戏可继续)" : "REJECT: " + r.err} | env.APP_HOT_UPDATE_VERSION=${globalThis.env.APP_HOT_UPDATE_VERSION} env.BATTLE_VERSION=${globalThis.env.BATTLE_VERSION} | overrides=${r.ok ? r.overrides.length : "-"}`);
  return pass;
}

const ok200 = (obj) => () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(obj) });
const e404 = (obj) => () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(obj) });
const badJson = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error("not json")) });
const netErr = () => Promise.reject(new Error("network down"));

(async () => {
  let allPass = true;
  const LM6 = B6 + "/hortor/load-manifest.js", LM5 = B5 + "/hortor/load-manifest.js";
  const MJ6 = B6 + "/main.js", MJ5 = B5 + "/main.js";

  console.log("=== build6 代码（J1 v.ok + 结构校验 + J2 守卫）===");
  allPass &= await scenario("S1 私服现状 200 {bundleVers:{}}", LM6, MJ6, ok200({ bundleVers: {} }),
    (r) => r.ok && r.overrides.length === 3 && r.builtinVers && r.builtinVers.main === "6585a");
  allPass &= await scenario("S2 旧私服 404 {error:...}", LM6, MJ6, e404({ error: "manifest disabled" }),
    (r) => r.ok && r.overrides.length === 0 && r.builtinVers === undefined); // null -> 干净早退
  allPass &= await scenario("S3 假想 200 {error:...}（用户补丁场景）", LM6, MJ6, ok200({ error: "boom" }),
    (r) => r.ok && r.overrides.length === 0); // 结构校验拒绝 -> null
  allPass &= await scenario("S4 官方完整 manifest", LM6, MJ6, ok200({ APP_HOT_UPDATE_VERSION: "0.0.7", BATTLE_VERSION: "0.0.43", bundleVers: { main: "145d7" } }),
    (r) => r.ok && r.overrides.length === 3 && globalThis.env.APP_HOT_UPDATE_VERSION === "0.0.7" && globalThis.env.BATTLE_VERSION === "0.0.43");
  allPass &= await scenario("S5 网络错误", LM6, MJ6, netErr, (r) => r.ok && r.overrides.length === 0);
  allPass &= await scenario("S6 200 非 JSON 体", LM6, MJ6, badJson, (r) => r.ok && r.overrides.length === 0);
  allPass &= await scenario("S7 200 数组体", LM6, MJ6, ok200([1, 2]), (r) => r.ok && r.overrides.length === 0);

  console.log("\n=== build5 代码（对照：复现原 bug）===");
  allPass &= await scenario("B5-S1 私服现状 200 {bundleVers:{}}（服务器已修，b5 也能过）", LM5, MJ5, ok200({ bundleVers: {} }),
    (r) => r.ok);
  allPass &= await scenario("B5-S2 旧私服 404 {error:...}（原 bug：应 REJECT TypeError）", LM5, MJ5, e404({ error: "manifest disabled" }),
    (r) => !r.ok && /Cannot convert undefined or null to object|TypeError/.test(r.err));
  allPass &= await scenario("B5-S3 假想 200 {error:...}（b5 无结构校验：应 REJECT）", LM5, MJ5, ok200({ error: "boom" }),
    (r) => !r.ok);

  console.log(`\n=== 总结: ${allPass ? "ALL PASS" : "HAS FAIL"} ===`);
  process.exit(allPass ? 0 : 1);
})();
