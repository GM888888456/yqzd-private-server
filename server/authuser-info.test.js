"use strict";
/**
 * C2 回归测试：authUser 解析 info 字段（阶段四 fix/b15-auth）
 *
 * 背景（实锤根因，docs/PHASE4_FIX_CANDIDATES.md C2）：
 *   客户端 login-manager 发 f.authUser({platform:…, info:u, …, platformId:o})，
 *   u=JSON.stringify(encryptUserInfo)（含 {encryptCombUser, platformId}）——
 *   encryptUserInfo 的实际载体是 info 字段；旧实现 server/http-server.js handleAuthUser
 *   只读 encryptUserInfo/userInfo 字段名 -> 匹配失败；叠加真机 getLoginInfo 成功但
 *   platformId 空（已知 bug #4）-> token="anon_"+Date.now() 每次登录随机
 *   （模拟真实客户端参数复现：anon_17971309907 / anon_17971309970 随时间戳变）
 *   -> 每次登录新建账号+角色，进度丢失、角色表膨胀。
 *
 * 本测试（临时数据目录 + 随机端口，与线上数据隔离）：
 *   模拟真实客户端参数（info 字段 + platformId 空）-> token 稳定非 anon /
 *   同 info 两次 -> 同账号同角色 / 显式 platformId 回归 / info 非 JSON 兜底 /
 *   info 为对象（非字符串）兼容。
 * 运行：node --test server/authuser-info.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-authuser-"));
process.env.YQZD_DATA_DIR = DATA_DIR;
process.env.PORT = "0";
process.env.HOST = "127.0.0.1";
process.env.LOG_REQUESTS = "0";

const bon = require("./bon");
const cipher = require("./cipher");
const { httpServer } = require("./index");

function listenPort() {
  return new Promise((resolve, reject) => {
    const addr = httpServer.address();
    if (addr) return resolve(addr.port);
    httpServer.once("listening", () => resolve(httpServer.address().port));
    httpServer.once("error", reject);
    setTimeout(() => reject(new Error("server listen timeout")), 8000).unref();
  });
}

/** 复刻客户端 login-manager：POST /login/authuser body=lx(bon(params))，响应=lx(bon(frame)) */
function authUser(port, params) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(cipher.lxEncrypt(bon.encode(params)));
    const r = http.request({
      host: "127.0.0.1", port, path: "/login/authuser", method: "POST",
      headers: { "Content-Type": "application/octet-stream", "Content-Length": body.length, Connection: "close" },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          const raw = Buffer.concat(chunks);
          const frame = bon.decode(cipher.lxDecrypt(raw));
          const data = (frame && frame.body) ? bon.decode(frame.body) : {};
          resolve({ status: res.statusCode, code: frame && frame.code, data });
        } catch (e) { reject(e); }
      });
    });
    r.on("error", reject);
    r.write(body);
    r.end();
    const t = setTimeout(() => reject(new Error("authuser timeout")), 8000);
    if (t.unref) t.unref();
    r.on("close", () => clearTimeout(t));
  });
}

/** 捕获 console.log（服务端 authUser 日志行），返回捕获到的 authUser 行 */
async function captureAuthUserLog(fn) {
  const logs = [];
  const orig = console.log;
  console.log = (...a) => { logs.push(a.map(String).join(" ")); };
  try { return { result: await fn(), log: logs.find((l) => l.includes("authUser user=")) || "" }; }
  finally { console.log = orig; }
}

test.after(() => {
  try { httpServer.close(); } catch (e) {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test("C2-a 真实客户端参数（info 字段 + platformId 空）-> token 稳定非 anon_<时间戳>", async () => {
  const port = await listenPort();
  // 与 login-manager 同构：info=JSON.stringify(encryptUserInfo{encryptCombUser,platformId})，platformId=""
  const params = {
    platform: "hortor-mix",
    info: JSON.stringify({ encryptCombUser: "pvt_fake_comb", platformId: "pvt_fake_user" }),
    scene: 0, referrerInfo: "", clientInfo: {}, platformId: "",
  };
  const { result, log } = await captureAuthUserLog(() => authUser(port, params));
  assert.equal(result.status, 200);
  assert.equal(result.code, 0);
  assert.ok(result.data.roleToken && String(result.data.roleToken).startsWith("pvt_"), "返回 roleToken");
  assert.ok(log, "服务端应记录 authUser 日志");
  assert.match(log, /token=pvt_fake_user/, "内部 token 必须为 info.platformId（pvt_fake_user），不得为 anon_<时间戳>");
  assert.doesNotMatch(log, /anon_\d{8,}/, "不得回落到随机 anon token");
});

test("C2-b 同 info 两次 authUser -> 同账号同角色（复用，不随时间戳漂移）", async () => {
  const port = await listenPort();
  const mk = () => ({
    platform: "hortor-mix",
    info: JSON.stringify({ encryptCombUser: "b15comb", platformId: "b15stable" }),
    scene: 0, referrerInfo: "", clientInfo: {}, platformId: "",
  });
  const r1 = await authUser(port, mk());
  const r2 = await authUser(port, mk());
  assert.equal(r1.status, 200); assert.equal(r2.status, 200);
  assert.equal(r2.data.roleId, r1.data.roleId, "同身份 -> 同 roleId（角色复用）");
  assert.equal(r2.data.user.id, r1.data.user.id, "user.id 一致");
});

test("C2-c 回归：显式 platformId（engine-client 同款参数）行为不变", async () => {
  const port = await listenPort();
  const params = {
    platformId: "b15-explicit", platform: "private-test", system: "ios", model: "iPhone",
    version: "0.1.12.test", battleVersion: "0.0.1", resVersion: "0.0.1",
    encryptUserInfo: { encryptCombUser: "testcomb" },
  };
  const { result, log } = await captureAuthUserLog(() => authUser(port, params));
  assert.equal(result.status, 200);
  assert.equal(result.code, 0);
  assert.ok(result.data.roleToken, "roleToken 返回");
  assert.match(log, /token=b15-explicit/, "显式 platformId 直接作 token（原行为）");
});

test("C2-d info 非 JSON 且无 platformId -> anon 兜底保留（200，不 500）", async () => {
  const port = await listenPort();
  const r = await authUser(port, { platform: "hortor-mix", info: "not-a-json", platformId: "" });
  assert.equal(r.status, 200, "不得 500");
  assert.equal(r.code, 0);
  assert.ok(r.data.roleToken, "仍返回 roleToken（匿名兜底）");
});

test("C2-e info 为对象（非 JSON 字符串）-> 兼容解析 platformId", async () => {
  const port = await listenPort();
  const { result, log } = await captureAuthUserLog(() =>
    authUser(port, { platform: "hortor-mix", info: { platformId: "b15-objinfo", encryptCombUser: "c" }, platformId: "" }));
  assert.equal(result.status, 200);
  assert.match(log, /token=b15-objinfo/, "对象型 info 也应提取 platformId");
});