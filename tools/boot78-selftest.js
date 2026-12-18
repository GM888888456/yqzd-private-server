"use strict";
// 0.1.78 启动链路自检：Manifest 降级矩阵 + HSDK 桥接超时（vm 沙箱模拟，无原生环境）
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const ROOT = path.join(__dirname, "..", "game-resources", "Payload");
const lmSrc = fs.readFileSync(path.join(ROOT, "hortor", "load-manifest.js"), "utf8");
const sdkSrc = fs.readFileSync(path.join(ROOT, "hortor", "sdk.js"), "utf8");
const FN_START = "function _(e){var t=e.action";
const FN_END = "function C(e)";
function extractReqFn(src) {
  const i = src.indexOf(FN_START);
  const j = src.indexOf(FN_END, i);
  if (i < 0 || j < 0) throw new Error("extract _() failed");
  return src.slice(i, j);
}
function makeCtx(fetchStub) {
  const events = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, Math, JSON, Set, Array, Object, String, Number, Boolean, Error, RegExp, Date,
    fetch: fetchStub,
    env: { APP_MANIFEST_URL: "manifest/ios", APP_VERSION: "0.1.78", APP_CDN: "http://cdn-a", APP_CDNS: ["http://cdn-a", "http://cdn-b"], APP_SERVER: "http://srv" },
    localStorage: undefined,
  };
  sandbox.globalThis = sandbox;
  sandbox.BootDiagnostics = {
    report: (stage, detail) => events.push({ stage, detail: String(detail || "") }),
    error: (stage, err) => events.push({ stage: stage + "_ERROR", detail: String(err && err.message || err) }),
    state: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(lmSrc, sandbox);
  return { sandbox, events };
}
const okRes = (body) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
const httpRes = (status) => ({ ok: false, status, json: () => Promise.resolve({}) });

async function caseOk() {
  const { sandbox, events } = makeCtx(() => Promise.resolve(okRes({ bundleVers: { main: "abc123" } })));
  const r = await sandbox.loadManifest();
  return { name: "manifest_ok", resolved: !!(r && r.bundleVers && r.bundleVers.main === "abc123"), events: events.map(e => e.stage) };
}
async function case404() {
  const { sandbox, events } = makeCtx(() => Promise.resolve(httpRes(404)));
  const r = await sandbox.loadManifest();
  return { name: "manifest_http404_all_cdns", resolvedNull: r === null, downgrade: events.some(e => e.stage === "MANIFEST_DOWNGRADE_BUNDLED"), attemptErrors: events.filter(e => e.stage === "MANIFEST_ATTEMPT_ERROR").length };
}
async function caseTimeout() {
  const { sandbox, events } = makeCtx(() => new Promise(() => {}));
  const r = await sandbox.loadManifest();
  return { name: "manifest_timeout_8s", resolvedNull: r === null, timeoutErrors: events.filter(e => e.stage === "MANIFEST_ATTEMPT_ERROR" && /timeout/.test(e.detail)).length };
}
async function caseBadStruct() {
  const { sandbox } = makeCtx(() => Promise.resolve(okRes({ error: "boom" })));
  const r = await sandbox.loadManifest();
  return { name: "manifest_error_payload", resolvedNull: r === null };
}
async function caseVersionMismatch() {
  const { sandbox, events } = makeCtx(() => Promise.resolve(okRes({ version: "9.9.9", bundleVers: { main: "x" } })));
  const r = await sandbox.loadManifest();
  return { name: "manifest_version_mismatch", resolvedNull: r === null, mismatchLogged: events.some(e => /version mismatch/.test(e.detail)) };
}
async function caseMissingVers() {
  const { sandbox } = makeCtx(() => Promise.resolve(okRes({ hello: 1 })));
  const r = await sandbox.loadManifest();
  return { name: "manifest_missing_bundleVers", resolvedNull: r === null };
}
function sdkSandbox() {
  const events = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout,
    Promise, Math, JSON, Set, Array, Object, String, Number, Boolean, Error, RegExp, Date,
  };
  sandbox.globalThis = sandbox;
  sandbox.BootDiagnostics = { report: (s, d) => events.push({ stage: s, detail: String(d || "") }), error: () => {}, state: {} };
  vm.createContext(sandbox);
  vm.runInContext("var I={};var emitted=[];function k(e){emitted.push(e);}", sandbox);
  vm.runInContext(extractReqFn(sdkSrc), sandbox);
  return { sandbox, events };
}
async function sdkRespondTest() {
  const { sandbox } = sdkSandbox();
  const call = vm.runInContext("_", sandbox);
  const t0 = Date.now();
  const pr = call({ action: "test-action", payload: {} });
  setTimeout(() => {
    vm.runInContext("(function(){var l=I['test-action']&&I['test-action'].promiseList;if(l&&l.length){var c=l.shift();if(c.timer)clearTimeout(c.timer);c.resolve({gameID:'g-ok'});}})()", sandbox);
  }, 300);
  try {
    const v = await pr;
    return { name: "hsdk_respond_ok", resolved: !!(v && v.gameID === "g-ok"), ms: Date.now() - t0 };
  } catch (e) {
    return { name: "hsdk_respond_ok", rejectedUnexpected: String(e && e.message), ms: Date.now() - t0 };
  }
}
async function sdkTimeoutTest(action) {
  const { sandbox, events } = sdkSandbox();
  const call = vm.runInContext("_", sandbox);
  const t0 = Date.now();
  try {
    await call({ action, payload: {} });
    return { name: "hsdk_" + action + "_unexpected_resolve", ms: Date.now() - t0 };
  } catch (e) {
    return {
      name: "hsdk_" + action + "_timeout",
      rejected: String(e && e.message),
      ms: Date.now() - t0,
      queueCleaned: vm.runInContext("(I[" + JSON.stringify(action) + "]||{promiseList:[]}).promiseList.length", sandbox) === 0,
      events: events.map(x => x.stage),
    };
  }
}
(async () => {
  const out = [];
  out.push(await caseOk());
  out.push(await case404());
  out.push(await caseBadStruct());
  out.push(await caseMissingVers());
  out.push(await caseVersionMismatch());
  out.push(await caseTimeout());
  out.push(await sdkRespondTest());
  out.push(await sdkTimeoutTest("never-action"));
  console.log(JSON.stringify(out, null, 1));
})();
