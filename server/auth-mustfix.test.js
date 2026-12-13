"use strict";
/**
 * phase23b 必修缺口回归测试（fix/b15-auth-mustfix）
 *
 * 缺口 #1 logout 未实现且被通用兜底 200 掩盖：
 *   旧行为（prod 实测）：POST /api/account/logout|/logout|/api/logout 均无匹配路由
 *   -> 落通用 POST 兜底（92B 信封 + X-Proxy-Source:platform-fallback），
 *   sessions.json 只增不删（实测 24 会话无删除）。
 *   新行为：真实现——roleToken（body/query/Bearer）或 username+password 定位会话
 *   -> 删 sessions Map + 原子落盘 sessions.json；幂等 ok；再登录复用同账号同角色。
 *
 * 缺口 #2 extractUcenterIdentity JSON 包密文短路：
 *   旧行为（scratch 实测）：body={"data":"<base64 RSA 密文>"} 时第 1 级 JSON.parse
 *   成功即 return 外层对象 -> pickIdentityString 取不到身份键 -> 匿名 ucenter_anon_*；
 *   第 2 级字段解密成死代码（第 1 级拦截全部合法 JSON）。
 *   新行为：第 1 级命中后先 pickIdentityString，空则继续第 2 级字段解密；
 *   {"data":b64} 解出身份；整体密文/明文 JSON 变体保持；无身份键仍匿名兜底不 500。
 *
 * 运行：node --test server/auth-mustfix.test.js
 * 隔离：临时数据目录（YQZD_DATA_DIR）+ 随机端口，与线上 data/ 零接触。
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-mustfix-"));
process.env.YQZD_DATA_DIR = DATA_DIR;
process.env.PORT = "0";
process.env.HOST = "127.0.0.1";
process.env.LOG_REQUESTS = "0";

const { httpServer } = require("./index");
const { accountManager, sessions } = require("./state");

function listenPort() {
  return new Promise((resolve, reject) => {
    const addr = httpServer.address();
    if (addr) return resolve(addr.port);
    httpServer.once("listening", () => resolve(httpServer.address().port));
    httpServer.once("error", reject);
    setTimeout(() => reject(new Error("server listen timeout")), 8000).unref();
  });
}

function req(port, method, urlPath, bodyBuf, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({
      host: "127.0.0.1", port, path: urlPath, method,
      headers: { ...headers, Connection: "close" },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    if (bodyBuf) r.write(bodyBuf);
    r.end();
    const t = setTimeout(() => reject(new Error("http timeout: " + urlPath)), 8000);
    if (t.unref) t.unref();
    r.on("close", () => clearTimeout(t));
  });
}

function sessionsFile() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "sessions.json"), "utf8")); }
  catch (e) { return {}; }
}

/** 账号注册+登录，返回 {roleToken, username, roleId} */
async function accountLogin(port, username, password) {
  await req(port, "POST", "/api/account/register", Buffer.from(JSON.stringify({ username, password })));
  const r = await req(port, "POST", "/api/account/login", Buffer.from(JSON.stringify({ username, password })));
  assert.equal(r.status, 200, "account login 200");
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.ok, true);
  return { roleToken: j.roleToken, username: j.username, roleId: j.roleId };
}

/** 取 KMS 公钥并 RSA-PKCS1 加密（与 rsaDecryptSafe 填充一致） */
let _pubCache = null;
async function rsaEncryptObj(port, obj) {
  if (!_pubCache) {
    const r = await req(port, "GET", "/kms-server/api/v1/key/public");
    const j = JSON.parse(r.body.toString("utf8"));
    _pubCache = crypto.createPublicKey(j.data.publicKeyPem);
  }
  return crypto.publicEncrypt(
    { key: _pubCache, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(JSON.stringify(obj)),
  );
}

test.after(() => {
  try { httpServer.close(); } catch (e) {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

// ================= 缺口 #1：logout 真实现 =================

test("M1-a /api/account/logout：真实现（非兜底），会话删除 + sessions.json 落盘 + 再登录角色复用", async () => {
  const port = await listenPort();
  const acc = await accountLogin(port, "mfix_logout_a", "pw1");
  assert.ok(sessions.has(acc.roleToken), "登录后会话在内存 Map");
  assert.ok(sessionsFile()[acc.roleToken], "登录后会话在 sessions.json");

  const r = await req(port, "POST", "/api/account/logout",
    Buffer.from(JSON.stringify({ roleToken: acc.roleToken })), { "Content-Type": "application/json" });
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-proxy-source"], "platform-auth-logout", "X-Proxy-Source 必须为真实现标识，而非 platform-fallback");
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.ok, true, "幂等 ok");
  assert.equal(j.loggedOut, 1, "删除 1 条会话");
  assert.equal(j.code, 0, "BTRequestManager 解析 code==0");
  assert.equal(j.meta && j.meta.errCode, 0, "AppSDK 解析 meta.errCode==0");

  assert.ok(!sessions.has(acc.roleToken), "登出后内存 Map 无该会话（会话失效）");
  assert.ok(!sessionsFile()[acc.roleToken], "登出后 sessions.json 无该会话（持久化删除）");

  // 再登录正常：同账号同角色复用，新 roleToken，会话重新落盘
  const acc2 = await accountLogin(port, "mfix_logout_a", "pw1");
  assert.equal(acc2.username, acc.username, "再登录同账号");
  assert.equal(acc2.roleId, acc.roleId, "再登录复用同角色（角色存档零影响）");
  assert.notEqual(acc2.roleToken, acc.roleToken, "新会话新 token");
  assert.ok(sessionsFile()[acc2.roleToken], "再登录会话重新落盘");
});

test("M1-b /logout 与 /api/logout 端点：body/query token 定位删除", async () => {
  const port = await listenPort();
  // /logout：body token
  const a = await accountLogin(port, "mfix_logout_b1", "pw1");
  let r = await req(port, "POST", "/logout", Buffer.from(JSON.stringify({ token: a.roleToken })));
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-proxy-source"], "platform-auth-logout");
  assert.equal(JSON.parse(r.body.toString()).loggedOut, 1);
  assert.ok(!sessions.has(a.roleToken));
  // /api/logout：query token
  const b = await accountLogin(port, "mfix_logout_b2", "pw1");
  r = await req(port, "POST", "/api/logout?roleToken=" + encodeURIComponent(b.roleToken), Buffer.alloc(0));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body.toString()).loggedOut, 1);
  assert.ok(!sessions.has(b.roleToken));
});

test("M1-c Authorization Bearer token 登出", async () => {
  const port = await listenPort();
  const acc = await accountLogin(port, "mfix_logout_c", "pw1");
  const r = await req(port, "POST", "/logout", Buffer.alloc(0), { Authorization: "Bearer " + acc.roleToken });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body.toString()).loggedOut, 1);
  assert.ok(!sessions.has(acc.roleToken));
});

test("M1-d 幂等：未知 token / 空 body -> 200 ok loggedOut:0，不 500", async () => {
  const port = await listenPort();
  let r = await req(port, "POST", "/api/account/logout", Buffer.from(JSON.stringify({ roleToken: "pvt_deadbeef" })));
  assert.equal(r.status, 200);
  let j = JSON.parse(r.body.toString());
  assert.equal(j.ok, true);
  assert.equal(j.loggedOut, 0);
  r = await req(port, "POST", "/logout", Buffer.alloc(0));
  assert.equal(r.status, 200);
  j = JSON.parse(r.body.toString());
  assert.equal(j.ok, true);
  assert.equal(j.loggedOut, 0);
});

test("M1-e username+password 登出：删该账号全部会话；仅 username 无密码不删（防未授权）", async () => {
  const port = await listenPort();
  const s1 = await accountLogin(port, "mfix_logout_e", "pw1");
  const s2 = await accountLogin(port, "mfix_logout_e", "pw1"); // 同账号第二次登录（新会话）
  // 仅 username 无密码 -> 不删
  let r = await req(port, "POST", "/api/account/logout", Buffer.from(JSON.stringify({ username: "mfix_logout_e" })));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body.toString()).loggedOut, 0, "无密码不可验证 -> 不删");
  assert.ok(sessions.has(s1.roleToken) && sessions.has(s2.roleToken), "会话仍在");
  // username+正确密码 -> 全删
  r = await req(port, "POST", "/api/account/logout", Buffer.from(JSON.stringify({ username: "mfix_logout_e", password: "pw1" })));
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body.toString());
  assert.ok(j.loggedOut >= 2, "该账号全部会话被删，got " + j.loggedOut);
  assert.ok(!sessions.has(s1.roleToken) && !sessions.has(s2.roleToken));
  // username+错误密码 -> 不删
  const s3 = await accountLogin(port, "mfix_logout_e", "pw1");
  r = await req(port, "POST", "/api/account/logout", Buffer.from(JSON.stringify({ username: "mfix_logout_e", password: "WRONG" })));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body.toString()).loggedOut, 0, "密码错误不删");
  assert.ok(sessions.has(s3.roleToken));
});

test("M1-f ucenter logout path：不签发新 token，会话失效（旧逻辑 logout 反而建新会话）", async () => {
  const port = await listenPort();
  // ucenter 登录（query 明文，cave 同款）拿 token
  let r = await req(port, "GET", "/ucenter-app-server/v1/account/login?accountNum=mfix_uc_logout&password=x");
  let j = JSON.parse(r.body.toString());
  const token = j.data.roleToken;
  assert.ok(token && token.startsWith("pvt_"), "ucenter 登录返回 roleToken");
  assert.ok(sessions.has(token), "会话已建");
  // ucenter logout path：带 token
  r = await req(port, "POST", "/ucenter-app-server/v1/account/logout",
    Buffer.from(JSON.stringify({ roleToken: token })), { "Content-Type": "application/json" });
  assert.equal(r.status, 200);
  assert.equal(r.headers["x-proxy-source"], "platform-auth-ucenter-logout");
  j = JSON.parse(r.body.toString());
  assert.equal(j.code, 0);
  assert.equal(j.meta.errCode, 0);
  assert.ok(!j.data || !j.data.token, "logout 响应不得签发新 token（旧行为会回 token 信封）");
  assert.ok(!sessions.has(token), "会话已失效");
  assert.ok(!sessionsFile()[token], "sessions.json 已删除");
  // 无 token 的 ucenter logout：幂等 ok，且不建新会话
  const before = sessions.size;
  r = await req(port, "POST", "/ucenter-app-server/v1/account/logout", Buffer.alloc(0));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body.toString()).code, 0);
  assert.equal(sessions.size, before, "无 token logout 不得新建会话");
});

// ================= 缺口 #2：JSON 包密文提取短路修复 =================

const UC = "/ucenter-app-server/v1/account/login";

test("M2-a JSON 包密文 {\"data\":b64}：第 2 级字段解密继续，身份正确提取（非 anon）", async () => {
  const port = await listenPort();
  const cipherBuf = await rsaEncryptObj(port, { platformId: "mfix_jsonwrap_a", password: "secret" });
  const body = Buffer.from(JSON.stringify({ data: cipherBuf.toString("base64") }));
  const r = await req(port, "POST", UC, body, { "Content-Type": "application/json" });
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.meta.errCode, 0);
  assert.equal(j.data.platformId, "mfix_jsonwrap_a", "第 1 级 JSON 无身份键 -> 继续第 2 级字段解密取到身份");
  assert.match(j.data.platformId, /^(?!ucenter_anon_)/, "不得落随机匿名");
  // 截断规则（state.js mapPlatformToken）：platform + "_" + identity.slice(0,12)
  assert.equal(j.data.accountId, "ucenter_" + "mfix_jsonwrap_a".slice(0, 12), "账号映射稳定（mapPlatformToken 截断规则）");
});

test("M2-b 整体 RSA 密文变体：仍正常解出身份（回归，rsa_whole_p23b 同款）", async () => {
  const port = await listenPort();
  const cipherBuf = await rsaEncryptObj(port, { platformId: "mfix_whole_b" });
  const r = await req(port, "POST", UC, cipherBuf, { "Content-Type": "application/octet-stream" });
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.data.platformId, "mfix_whole_b", "整体密文第 3 级解密保留");
});

test("M2-c 明文 JSON 身份回归：第 1 级命中即返回（现有 HSDK 路径不受影响）", async () => {
  const port = await listenPort();
  const r = await req(port, "POST", UC, Buffer.from(JSON.stringify({ accountNum: "mfix_plain_c", password: "x" })), { "Content-Type": "application/json" });
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.data.platformId, "mfix_plain_c");
});

test("M2-d 无身份键 JSON：匿名兜底保留（200 不 500；外层对象兜底不崩）", async () => {
  const port = await listenPort();
  const r = await req(port, "POST", UC, Buffer.from(JSON.stringify({ foo: 1 })), { "Content-Type": "application/json" });
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.meta.errCode, 0);
  assert.match(j.data.platformId, /^ucenter_anon_[0-9a-f]{12}$/, "无凭证仍匿名兜底");
});

test("M2-e 密文解出但无身份键：继续尝试不短路，最终匿名兜底（不 500）", async () => {
  const port = await listenPort();
  const cipherBuf = await rsaEncryptObj(port, { foo: 2 }); // 解出 JSON 但无 ID_KEYS
  const body = Buffer.from(JSON.stringify({ data: cipherBuf.toString("base64") }));
  const r = await req(port, "POST", UC, body, { "Content-Type": "application/json" });
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.meta.errCode, 0);
  assert.match(j.data.platformId, /^ucenter_anon_[0-9a-f]{12}$/);
});

test("M2-f JSON 包密文 + 账号复用：同密文身份两次登录同角色（身份稳定性）", async () => {
  const port = await listenPort();
  const cipherBuf = await rsaEncryptObj(port, { platformId: "mfix_reuse_f" });
  const body = Buffer.from(JSON.stringify({ data: cipherBuf.toString("base64") }));
  const r1 = await req(port, "POST", UC, body, { "Content-Type": "application/json" });
  const r2 = await req(port, "POST", UC, body, { "Content-Type": "application/json" });
  const j1 = JSON.parse(r1.body.toString("utf8"));
  const j2 = JSON.parse(r2.body.toString("utf8"));
  assert.equal(j1.data.platformId, "mfix_reuse_f");
  assert.equal(j2.data.platformId, j1.data.platformId, "身份稳定（不再匿名随机）");
  assert.equal(j2.data.uid, j1.data.uid, "同身份 -> 同角色 uid（角色复用）");
});