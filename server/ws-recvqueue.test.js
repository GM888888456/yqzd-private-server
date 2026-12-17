"use strict";
/**
 * D1 回归测试：WebSocket 响应 seq 续号语义（阶段四 fix/b15-websocket）
 *
 * 背景（实锤根因，docs/PHASE4_FIX_CANDIDATES.md D1）：
 *   客户端 o4e-core RecvQueue（bundle.d7717.js Le.prototype.enqueue）要求响应 seq
 *   逐连接连续：seq<=_seq 丢弃；seq>_seq+1 throw "over seq" -> addResp catch ->
 *   badResp++ -> changeStateOnError -> Reconnecting -> cleanWS(close 1000) ->
 *   isRestore=1 重连 -> restore 重发 rolelogin -> 服务器再回跳号 -> 无限循环（卡 100%）。
 *   旧实现 server/index.js `let serverSeq=0` 模块级全局、跨连接共享、永不重置，
 *   每条新连接首响应即跳号（本地 18443 复现实验：conn1 fresh => seq:12 THROW）。
 *
 * 本测试：
 *   - 起真实服务端（临时 YQZD_DATA_DIR + PORT=0，与线上/仓库数据完全隔离）；
 *   - 逐字复刻客户端 Le.enqueue 语义（含 "over seq" throw）；
 *   - 覆盖：新 roleToken 从 1 起 / 同 roleToken 重连续号 / 并发 interleaving 各自连续 /
 *     服务器"重启"(map 清空)后带 &ack=N 重连续号 / 在途丢包(map>ack)以 ack 为权威 /
 *     匿名连接独立编号 + @conn 键断开清理。
 * 运行：node --test server/ws-recvqueue.test.js（CI: node --test server/*.test.js）
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

// ---- 隔离环境：临时数据目录 + 随机端口（必须在 require 服务端之前设置）----
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yqzd-ws-recvqueue-"));
process.env.YQZD_DATA_DIR = DATA_DIR;
process.env.PORT = "0";
process.env.HOST = "127.0.0.1";
process.env.LOG_REQUESTS = "0";

const protocol = require("./protocol");
const bon = require("./bon");
const { httpServer, roleSeqMap } = require("./index");

// ---- 客户端 RecvQueue 逐字复刻（bundle.d7717.js Le.prototype.enqueue，反混淆）----
class RecvQueue {
  constructor() { this._seq = 0; this._arr = []; }
  get seq() { return this._seq; }
  enqueue(e) {
    if (~~e.seq > 0) {
      if (e.seq <= this._seq) return;                                  // 旧/重号 -> 丢弃
      if (e.seq > this._seq + 1) throw new Error("over seq: " + e.seq + " > " + (this._seq + 1));
      this._seq = e.seq;
    }
    this._arr.push(e);
  }
}

function listenPort() {
  return new Promise((resolve, reject) => {
    const addr = httpServer.address();
    if (addr) return resolve(addr.port);
    httpServer.once("listening", () => resolve(httpServer.address().port));
    httpServer.once("error", reject);
    setTimeout(() => reject(new Error("server listen timeout")), 8000).unref();
  });
}

/**
 * WS 客户端（复刻引擎 o4e 网络栈关键语义）：
 *   - URL: /agent?p=<connParam>&e=x&lang=chinese[&ack=N]（isRestore=1 时客户端拼 ack=recQueue.seq）
 *   - 响应入 RecvQueue（enqueue throw 即客户端 badResp++ 重连路径，这里记录 overSeqError）
 *   - opts.queue 可跨重连复用（真实客户端 restore 时 _recQueue 实例保留、_seq 不清零）
 */
function connect(port, roleToken, opts = {}) {
  return new Promise((resolve, reject) => {
    const connParam = { roleToken: roleToken || "", isRestore: opts.ack !== undefined ? 1 : 0, connId: Date.now() };
    let url = `ws://127.0.0.1:${port}/agent?p=${encodeURIComponent(JSON.stringify(connParam))}&e=x&lang=chinese`;
    if (opts.ack !== undefined) url += `&ack=${opts.ack}`;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const client = {
      ws, queue: opts.queue || new RecvQueue(), overSeqError: null, seq: 0, pending: new Map(),
    };
    ws.onmessage = (ev) => {
      let data = ev.data;
      if (data instanceof ArrayBuffer) data = Buffer.from(data);
      else if (ArrayBuffer.isView(data)) data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      if (!data || data.length <= 1) return; // 1 字节保活帧（客户端 addResp 直接 return）
      let frame;
      try { frame = protocol.decodeFrame(data); } catch (e) { return; }
      if (!frame || typeof frame !== "object") return;
      try { client.queue.enqueue(frame); } catch (e) { client.overSeqError = e; }
      const p = client.pending.get(frame.resp || 0);
      if (p) { client.pending.delete(frame.resp || 0); p(frame); }
    };
    ws.onopen = () => resolve(client);
    ws.onerror = (e) => reject(e);
    client.send = (cmd, params = {}) => new Promise((res2, rej) => {
      const s = ++client.seq;
      const wire = protocol.encodeFrame({ ack: 0, body: bon.encode(params), cmd, seq: s, time: Date.now() });
      ws.send(wire);
      const timer = setTimeout(() => { client.pending.delete(s); rej(new Error("resp timeout: " + cmd)); }, 8000);
      client.pending.set(s, (f) => { clearTimeout(timer); res2(f); });
    });
    client.close = () => { try { ws.close(); } catch (e) {} };
    const t = setTimeout(() => reject(new Error("ws open timeout")), 8000);
    if (t.unref) t.unref();
    ws.addEventListener("open", () => clearTimeout(t));
  });
}


/** Strict-mode: obtain a REAL session roleToken via HTTP before WS connect. */
async function newSessionToken(port) {
  const uname = "d1_" + Math.random().toString(36).slice(2);
  const post = (path, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST", headers: { "Content-Type": "application/json", Connection: "close" } }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch (e) { reject(e); } });
    });
    req.on("error", reject);
    req.write(JSON.stringify(body));
    req.end();
  });
  await post("/api/account/register", { username: uname, password: "pw1" });
  const login = await post("/api/account/login", { username: uname, password: "pw1" });
  if (!login.roleToken) throw new Error("no roleToken from login");
  return login.roleToken;
}

const clients = [];
function track(c) { clients.push(c); return c; }

test.after(() => {
  for (const c of clients) { try { c.close(); } catch (e) {} }
  try { httpServer.close(); } catch (e) {}
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
});

test("D1-a 新 roleToken：首响应 seq=1，后续连续（旧全局 seq 此处必跳号）", async () => {
  const port = await listenPort();
  const token = await newSessionToken(port);
  const c = track(await connect(port, token));
  const f1 = await c.send("game_rolelogin", {});
  assert.equal(f1.seq, 1, "新 roleToken 首响应必须 seq=1（客户端 RecvQueue _seq=0）");
  assert.equal(c.overSeqError, null, "首响应不得触发 over seq");
  const f2 = await c.send("game_rolelogin", {});
  assert.equal(f2.seq, 2, "第二条响应 seq=2 连续");
  assert.equal(c.queue.seq, 2);
  assert.equal(c.overSeqError, null);
  c.close();
});

test("D1-b 同 roleToken 重连（无 ack，RecvQueue 跨重连保留）：续号不跳", async () => {
  const port = await listenPort();
  const token = await newSessionToken(port);
  const queue = new RecvQueue(); // 模拟真实客户端：重连时 _recQueue 实例保留、_seq 不清零
  const c1 = track(await connect(port, token, { queue }));
  await c1.send("game_rolelogin", {});   // seq=1
  await c1.send("game_rolelogin", {});   // seq=2 -> map[token]=2
  assert.equal(queue.seq, 2);
  c1.close();
  // 重连：同 roleToken、无 ack（验证 roleSeqMap 续号路径；真实 restore 会带 ack，见 D1-d/e）
  const c2 = track(await connect(port, token, { queue }));
  const f = await c2.send("game_rolelogin", {});
  assert.equal(f.seq, 3, "同 roleToken 重连应从 map 记录续号（2+1=3），而非从 1 重开");
  assert.equal(c2.overSeqError, null, "续号后 RecvQueue 不得 throw over seq");
  assert.equal(queue.seq, 3);
  c2.close();
});

test("D1-c 两连接并发 interleaving：各自连续（旧全局 seq 共享计数器必致一方跳号）", async () => {
  const port = await listenPort();
  const [tokA, tokB] = await Promise.all([newSessionToken(port), newSessionToken(port)]);
  const cA = track(await connect(port, tokA));
  const cB = track(await connect(port, tokB));
  // 交替发送（interleaving）：旧实现下响应 seq 交错分配，任一方的 RecvQueue 都会 throw
  for (let i = 0; i < 3; i++) {
    await Promise.all([cA.send("game_rolelogin", {}), cB.send("game_rolelogin", {})]);
  }
  assert.equal(cA.overSeqError, null, "连接 A 不得 over seq");
  assert.equal(cB.overSeqError, null, "连接 B 不得 over seq");
  assert.equal(cA.queue.seq, 3, "连接 A 自己视角 seq 连续 1,2,3");
  assert.equal(cB.queue.seq, 3, "连接 B 自己视角 seq 连续 1,2,3");
  cA.close(); cB.close();
});

test("D1-d 服务器重启（roleSeqMap 清空）后带 &ack=N 重连：从 N+1 续号", async () => {
  const port = await listenPort();
  const token = await newSessionToken(port);
  const queue = new RecvQueue();
  const c1 = track(await connect(port, token, { queue }));
  for (let i = 0; i < 3; i++) await c1.send("game_rolelogin", {});  // seq 1..3, map=3
  assert.equal(roleSeqMap.get(token), 3);
  assert.equal(queue.seq, 3);
  c1.close();
  roleSeqMap.clear(); // 模拟服务器重启：内存映射丢失
  // 客户端 restore：isRestore=1 + &ack=3（客户端最后收到的 seq），RecvQueue 保留 _seq=3
  const c2 = track(await connect(port, token, { queue, ack: 3 }));
  const f = await c2.send("game_rolelogin", {});
  assert.ok(f.seq >= 4, `map 清空后带 ack=3 重连，首响应应 >= 4（实得 ${f.seq}）`);
  assert.equal(c2.overSeqError, null, "ack 续号后不得 over seq");
  assert.equal(queue.seq, f.seq);
  c2.close();
});

test("D1-e 在途丢包（服务器已发号 > 客户端已收，map>ack）：以客户端 ack 为权威续号", async () => {
  const port = await listenPort();
  const token = await newSessionToken(port);
  const queue = new RecvQueue(); // _seq 停在 1
  const c1 = track(await connect(port, token, { queue }));
  await c1.send("game_rolelogin", {});            // seq=1
  roleSeqMap.set(token, 5);                        // 模拟服务器已发出 2..5 但客户端在途丢失（只收到 1）
  c1.close();
  // restore 重连：ack=1（客户端 RecvQueue 真实进度）。若取 max(map,ack)=5 -> 发 6 -> 客户端 throw（死循环回归）；
  // 以 ack 为权威 -> 发 2 -> 客户端 RecvQueue 接受（未确认 RPC 由客户端 _sndQueue.restore 重发，无副作用）。
  const c2 = track(await connect(port, token, { queue, ack: 1 }));
  const f = await c2.send("game_rolelogin", {});
  assert.equal(f.seq, 2, "map>ack 时应以客户端 ack 为权威（ack=1 -> 首响应 2）");
  assert.equal(c2.overSeqError, null, "在途丢包恢复后不得 over seq（旧 max 语义此处会死循环）");
  c2.close();
});

test("D1-f 匿名连接（无 roleToken）：独立从 1 编号，断开后 @conn 键清理", async () => {
  const port = await listenPort();
  const c1 = track(await connect(port, ""));       // p={roleToken:""}，无 ack
  const f1 = await c1.send("game_rolelogin", {});
  assert.equal(f1.seq, 1, "匿名新连接首响应 seq=1");
  assert.equal(c1.overSeqError, null);
  const before = [...roleSeqMap.keys()].filter((k) => String(k).startsWith("@conn:")).length;
  assert.ok(before >= 1, "匿名连接应使用 @conn:<id> 独立键");
  c1.close();
  // 等待服务端 onClose 清理（轮询最多 2s）
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const now = [...roleSeqMap.keys()].filter((k) => String(k).startsWith("@conn:")).length;
    if (now === before - 1) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const after = [...roleSeqMap.keys()].filter((k) => String(k).startsWith("@conn:")).length;
  assert.equal(after, before - 1, "匿名连接断开后 @conn 键应被清理（防 roleSeqMap 无限增长）");
});