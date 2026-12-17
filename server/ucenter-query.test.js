"use strict";
/**
 * C1 回归测试：ucenter GET query 身份提取（阶段四 fix/b15-auth）
 *
 * 背景（实锤根因，docs/PHASE4_FIX_CANDIDATES.md C1）：
 *   build13/14 cave 登录按钮（tools/patch_build13.py L96/L228）发
 *   GET /ucenter-app-server/v1/account/login?accountNum=<账号>&password=<密码>；
 *   旧实现 handleUcenterRequest 的 query 参数传入但从未使用，身份只从 body 提取
 *   -> GET body=0B 落随机 ucenter_anon_<hex>（curl 实锤：accountNum=testcave ->
 *   platformId="ucenter_anon_7840f7a6fc41"，账号密码被完全丢弃，角色永不复用）。
 *
 * 本测试（临时数据目录 + 随机端口，与线上数据隔离）：
 *   query 凭证提取 / 账号复用（同账号同角色）/ query 优先于 body /
 *   body 三级提取回归 / 无凭证匿名兜底回归（不 500）/ 长账号名截断行为。
 * 运行：node --test server/ucenter-query.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-ucenter-"));
process.env.YQZD_DATA_DIR = DATA_DIR;
process.env.PORT = "0";
process.env.HOST = "127.0.0.1";
process.env.LOG_REQUESTS = "0";

const { httpServer } = require("./index");
const { accountManager } = require("./state");

function listenPort() {
  return new Promise((resolve, reject) => {
    const addr = httpServer.address();
    if (addr) return resolve(addr.port);
    httpServer.once("listening", () => resolve(httpServer.address().port));
    httpServer.once("error", reject);
    setTimeout(() => reject(new Error("server listen timeout")), 8000).unref();
  });
}

/** HTTP 请求（Connection: close，避免 keep-alive 挂住测试进程） */
function req(port, method, urlPath, bodyBuf, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({
      host: "127.0.0.1", port, path: urlPath, method,
      headers: { ...headers, Connection: "close" },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    if (bodyBuf) r.write(bodyBuf);
    r.end();
    const t = setTimeout(() => reject(new Error("http timeout: " + urlPath)), 8000);
    if (t.unref) t.unref();
    r.on("close", () => clearTimeout(t));
  });
}

function jsonRes(r) {
  assert.equal(r.status, 200, "HTTP 200, got " + r.status);
  const j = JSON.parse(r.body.toString("utf8"));
  assert.equal(j.code, 0, "envelope code=0");
  assert.equal(j.meta && j.meta.errCode, 0, "meta.errCode=0");
  assert.ok(j.data && typeof j.data === "object", "data 对象存在");
  return j.data;
}

test.after(() => {
  try { httpServer.close(); } catch (e) {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

const UC = "/ucenter-app-server/v1/account/login";

test("C1-a cave 登录：GET query 凭证 -> platformId=accountNum（非随机匿名）", async () => {
  const port = await listenPort();
  // 与 patch_build13.py fmtu 完全同构：?accountNum=%@&password=%@（测试用假密码）
  const d = jsonRes(await req(port, "GET", UC + "?accountNum=b15cave&password=b15-test-pass"));
  assert.equal(d.platformId, "b15cave", "platformId 必须为输入的 accountNum，而非 ucenter_anon_*");
  assert.match(d.platformId, /^(?!ucenter_anon_)/, "不得为随机匿名");
  assert.equal(d.accountId, "ucenter_b15cave", "账号映射稳定（platform_identity）");
  assert.ok(d.roleToken && d.roleToken.startsWith("pvt_"), "返回 roleToken");
});

test("C1-b 同账号两次登录 -> 同一角色（账号/角色复用，不新建）", async () => {
  const port = await listenPort();
  const d1 = jsonRes(await req(port, "GET", UC + "?accountNum=b15reuse&password=p1"));
  const accountsAfter1 = accountManager.accounts.size;
  const d2 = jsonRes(await req(port, "GET", UC + "?accountNum=b15reuse&password=p1"));
  assert.equal(d2.accountId, d1.accountId, "同账号 -> 同 accountId");
  assert.equal(d2.uid, d1.uid, "同账号 -> 同角色 uid（角色复用，不递增新建）");
  assert.equal(d2.platformId, "b15reuse");
  assert.equal(accountManager.accounts.size, accountsAfter1, "第二次登录不得新建账号");
  assert.ok(accountManager.accounts.get("ucenter_b15reuse"), "映射账号存在");
});

test("C1-c query 优先于 body（两者同带时以 query 为准）", async () => {
  const port = await listenPort();
  const body = Buffer.from(JSON.stringify({ accountNum: "b15frombody" }));
  const d = jsonRes(await req(port, "POST", UC + "?accountNum=b15fromquery", body, { "Content-Type": "application/json" }));
  assert.equal(d.platformId, "b15fromquery", "query 提取优先（修复语义）");
});

test("C1-d body 登录路径回归：POST JSON body -> platformId 正常提取", async () => {
  const port = await listenPort();
  const body = Buffer.from(JSON.stringify({ accountNum: "b15bodyonly", password: "x" }));
  const d = jsonRes(await req(port, "POST", UC, body, { "Content-Type": "application/json" }));
  assert.equal(d.platformId, "b15bodyonly", "body 三级提取保留（现有 HSDK 路径不受影响）");
});

test("C1-e 无凭证请求 -> 匿名兜底保留（200，不 500）", async () => {
  const port = await listenPort();
  const d = jsonRes(await req(port, "GET", UC));
  assert.match(d.platformId, /^ucenter_anon_[0-9a-f]{12}$/, "无凭证仍走随机匿名兜底");
});

test("C1-f 长账号名：platformId 全量返回，accountId 按既有规则截断（12 字符）", async () => {
  const port = await listenPort();
  const d = jsonRes(await req(port, "GET", UC + "?accountNum=b15longaccountname123&password=x"));
  assert.equal(d.platformId, "b15longaccountname123", "platformId 全量");
  assert.equal(d.accountId, "ucenter_b15longaccou", "mapPlatformToken 既有截断规则（token.slice(0,12)）");
});
test("强制注册模式：匿名回 40101，显式凭证不受影响；/enroll 注册页可达", async () => {
  const port = await listenPort();
  const prev = process.env.YQZD_REQUIRE_REGISTER;
  process.env.YQZD_REQUIRE_REGISTER = "1";
  try {
    // 匿名 -> 401 + 40101
    const anon = await req(port, "GET", "/ucenter-app-server/v1/account/login", null);
    assert.equal(anon.status, 401);
    const body = JSON.parse(anon.body.toString());
    assert.equal(body.meta.errCode, 40101);
    assert.equal(body.code, 40101);
    // 显式账号凭证 -> 正常签发
    const cred = await req(port, "GET", "/ucenter-app-server/v1/account/login?accountNum=force_reg_user&password=pw123456", null);
    assert.equal(cred.status, 200);
    const cb = JSON.parse(cred.body.toString());
    assert.equal(cb.meta.errCode, 0);
    assert.ok(cb.data.roleToken);
    // /enroll 页
    const page = await req(port, "GET", "/enroll", null);
    assert.equal(page.status, 200);
    const pageText = page.body.toString();
    assert.ok(pageText.includes("<title>游戏管理 - 玩家注册</title>"), "enroll page title");
    assert.ok(pageText.includes("玩家注册"));
  } finally {
    if (prev === undefined) delete process.env.YQZD_REQUIRE_REGISTER;
    else process.env.YQZD_REQUIRE_REGISTER = prev;
  }
  // 关闭开关后匿名恢复兜底
  const anon2 = await req(port, "GET", "/ucenter-app-server/v1/account/login", null);
  assert.equal(anon2.status, 200);
});
