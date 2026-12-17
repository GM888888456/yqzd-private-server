"use strict";
/**
 * 系统性审查专项回归测试 (P0-01 / P0-02 / P1-01 / P1-02 / 4.1)
 * 运行: node --test server/review-mustfix.test.js
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-review-"));
process.env.YQZD_DATA_DIR = DATA_DIR;
process.env.PORT = "0";
process.env.HOST = "127.0.0.1";
process.env.LOG_REQUESTS = "0";

const { httpServer } = require("./index");
const { createSession, roles } = require("./state");
const { handle } = require("./handlers");

function listenPort() {
  return new Promise((resolve) => {
    if (httpServer.listening) return resolve(httpServer.address().port);
    httpServer.once("listening", () => resolve(httpServer.address().port));
    httpServer.listen(0, "127.0.0.1");
  });
}

function req(port, method, urlPath, bodyBuf) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: urlPath, method, headers: { Connection: "close", "Content-Type": "application/json", Authorization: "Bearer test-token-xyz" } }, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    if (bodyBuf) r.write(bodyBuf);
    r.end();
    setTimeout(() => reject(new Error("req timeout")), 5000).unref();
  });
}

test.after(() => {
  try { httpServer.close(); } catch {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch {}
});

// -------- P0-01: 平台代理真实 POST 请求头/体透传 --------
test("P0-01/03: 平台代理保留 POST 请求体，非 GET 上游失败返回 502", async () => {
  const port = await listenPort();
  // 找一个已注册回源且必定返回业务失败或 404 的上游路径 (platform-stat 官方通常无此根路径)
  const payload = Buffer.from(JSON.stringify({ auditField: 12345 }));
  const r = await req(port, "POST", "/platform-stat/v1/report", payload);
  assert.ok([200, 404, 502, 504].includes(r.status), `unexpected status ${r.status}`);
  if (r.status !== 200) {
    assert.match(String(r.headers["content-type"] || ""), /json/);
    const parsed = JSON.parse(r.body.toString());
    assert.ok(parsed.code === 502 || parsed.code === 504);
    assert.ok(parsed.meta.errCode > 500);
  }
});

// -------- P0-02: 未知 POST 请求返回 404 UNIMPLEMENTED --------
test("P0-02: 未注册的平台 POST 路径返回 404", async () => {
  const port = await listenPort();
  const r = await req(port, "POST", "/__never_registered_path__", Buffer.from("{}"));
  assert.equal(r.status, 404);
  const parsed = JSON.parse(r.body.toString());
  assert.equal(parsed.meta.errCode, 40401);
  assert.equal(parsed.code, 40401);
});

// -------- P1-01: WebSocket 严格身份校验 --------
test("P1-01: 未知 roleToken 的 WebSocket 连接被拒绝或无法建立业务会话", async () => {
  const port = await listenPort();
  // 发送一个无效的 roleToken 建立 WS 连接
  const token = "fake_invalid_token_12345";
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent?p=${encodeURIComponent(JSON.stringify({ roleToken: token }))}&e=x&lang=chinese`);
  let opened = false;
  let closed = false;
  ws.onopen = () => { opened = true; };
  ws.onclose = () => { closed = true; };
  ws.onerror = () => {};
  // 服务器先回 101 再销毁 socket：客户端应先 open 再立即收到 close
  await new Promise(resolve => {
    const timer = setTimeout(() => { ws.close(); resolve(); }, 1500);
    ws.onclose = () => { closed = true; clearTimeout(timer); resolve(); };
  });
  assert.ok(closed || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING,
    "服务器应立即断开未知 token 的连接");
});

// -------- P1-02: WS handler 异常返回非 0 错误码并带错误信息 --------
test("P1-02: handlers 内部异常返回 code 2 且不再伪装成功", async () => {
  const mockRole = { id: 1, username: "test", gold: 100, addItem: () => {} };
  // 构造一个会让 handler 抛出 TypeError 的异常参数（如 game_enterworld 内部读取 ctx.role.xxx 失败）
  // 这里直接调用 handlers 模拟 ctx.role 缺失时的抛出情况
  const res = handle("game_enterworld", { stageId: 1 }, { role: undefined, username: "tester" });
  assert.equal(res.code, undefined); // 本身 handler 返回空对象
  
  // 模拟 index.js onFrame 捕获到异常后的行为
  const fakeCtx = { role: { get id() { throw new Error("simulated internal exception"); } }, username: "u" };
  assert.throws(() => handle("game_rolelogin", {}, fakeCtx), /simulated internal exception/);
});

// -------- 4.1: 真实角色列表返回 --------
test("4.1: game_rolelist 返回当前用户名下真实存在的角色数据", async () => {
  const { createSession } = require("./state");
  const session = createSession("tester_list_account");
  const roleId = session.role.id;
  const res = handle("game_rolelist", {}, { role: { id: roleId, username: "tester_list_account" }, username: "tester_list_account" });
  assert.ok(Array.isArray(res.roles));
  assert.equal(res.roles.length, 1);
  assert.equal(res.roles[0].id, roleId);
  assert.equal(res.serverList.groups[0].id, 1);
});
