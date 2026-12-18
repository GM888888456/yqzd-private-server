"use strict";
/**
 * 遗弃之地 Node.js 私服 — 入口
 * 一个 http.Server 同时承载：WebSocket 游戏服(/agent) + HTTP 认证/账号/资源。
 *
 * 启动: node index.js          （默认端口 8443，可用环境变量 PORT 覆盖）
 * 配置（环境变量）:
 *   PORT            监听端口（默认 8443）
 *   HOST            监听地址（默认 0.0.0.0）
 *   YQZD_CFG_DIR    config 数据目录
 *   YQZD_DATA_DIR   账号/角色持久化目录
 *   YQZD_RESOURCE_ROOT 资源下发根目录
 *   YQZD_CDN_ORIGIN 资源回源 CDN（默认官方）
 *   YQZD_START_GOLD/DIAMOND/ENERGY 初始资源
 *   LOG_REQUESTS=1  打印每条请求/响应
 */
const http = require("http");
const { attachWebSocket } = require("./ws-server");
const { createHttpHandler } = require("./http-server");
const protocol = require("./protocol");
const { handle } = require("./handlers");
const { accountManager, createSession, getSessionByToken, getRoleById, getOrCreateRole, persistRole, persistSessions } = require("./state");

const PORT = parseInt(process.env.PORT || "8443", 10);
const HOST = process.env.HOST || "0.0.0.0";
const LOG_REQUESTS = process.env.LOG_REQUESTS !== "0";

function ts() { return new Date().toISOString().slice(11, 23); }
function log(...a) { console.log(ts(), ...a); }

// FIX(D1/阶段四): 全局 serverSeq -> per-roleToken seq 映射。
// 客户端 RecvQueue（o4e-core bundle Le.prototype.enqueue）要求响应 seq 逐连接连续：
//   seq<=_seq 丢弃；seq>_seq+1 throw "over seq" -> addResp catch -> badResp++ ->
//   changeStateOnError -> Reconnecting -> cleanWS(默认 close 1000) -> isRestore=1 重连
//   -> restore 重发 rolelogin -> 服务器再回跳号 seq -> 再 throw -> 无限循环（卡 100%）。
// 旧实现模块级 `let serverSeq=0` 跨连接共享、永不重置：每条新连接首响应即跳号（实锤复现）。
// 续号规则（与客户端语义对齐）：
//   1) 重连带 &ack=N（isRestore=1，N=客户端 RecvQueue 最后收到的 seq）：从 N+1 续号。
//      ack 是客户端进度的权威下限——服务器重启丢 map 时，客户端 ack 是唯一续号依据；
//      且 ack 恒 <= map 值（客户端只可能收到已发出的号），以 ack 为准可覆盖
//      「服务器已发出但客户端未收到」的在途丢包场景（此时从 ack+1 重发，
//      客户端 _sndQueue.restore 会重发未确认 RPC，无副作用）。
//   2) 无 ack 但同 seqKey 已有发号记录（同 roleToken 重连/模拟续连）：从记录续号。
//   3) 新 roleToken（无记录、无 ack）：从 1 起（客户端 RecvQueue 新建，_seq=0）。
// 匿名连接（无 roleToken）用 "@conn:<id>" 独立键，避免跨连接共享计数器互相跳号；
// onClose 时删除，防无限增长。roleToken 键保留（供重连续号；数量=历史会话数，有界）。
// 纯内存映射，不落盘（data/ 零风险；服务器重启后由客户端 ack 兜底续号）。
const roleSeqMap = new Map();

const httpServer = http.createServer(createHttpHandler());
// B02: startup downloads have 5-10s idle gaps; keep sockets alive across them
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 70000;
httpServer.requestTimeout = 0;
httpServer.timeout = 0;

// ---------------- WebSocket 游戏服 ----------------
const ws = attachWebSocket(httpServer, {
  path: "/agent",

  onConnect(conn) {
    let connParam = {};
    try { connParam = JSON.parse(conn.query.p || "{}"); } catch (e) {}
    const roleToken = connParam.roleToken || "";
    // FIX(D1): 每连接 seq 基线。seqKey: roleToken（重连续号）或匿名连接独立键。
    const seqKey = roleToken || ("@conn:" + conn.id);
    const hasAck = conn.query.ack !== undefined && String(conn.query.ack) !== "";
    const clientAck = parseInt(conn.query.ack || "0", 10) || 0;
    conn.meta.seqKey = seqKey;
    // 带 ack（isRestore=1 重连）：以客户端 RecvQueue 进度为权威下限；
    // 无 ack：新 roleToken 从 0 起（首响应 seq=1），同 roleToken 有记录则续号。
    conn.meta.seqBase = hasAck ? clientAck : (roleSeqMap.get(seqKey) || 0);
    let session = getSessionByToken(roleToken);
    if (!session && roleToken) {
      // 严格模式（审计 P1-01）：未知 roleToken 不再静默降级为 ws_ 身份，立即拒绝连接。
      log(`[ws-auth] REJECT unknown roleToken=${String(roleToken).slice(0, 12)} user=${conn.meta.username || "-"} conn=${conn.id}`);
      conn.meta.seqKey = "@reject:" + conn.id;
      try { conn.socket.destroy(); } catch (e) {}
      return;
    }
    if (!session) {
      // 无 token（显式匿名调试入口）：才建 ws_anon 会话
      const uname = "ws_anon";
      accountManager.mapPlatformToken(uname, "ws");
      session = createSession(uname).session;
      conn.meta.anonymous = true;
      const aliasToken = session.roleToken;
      require("./state").sessions.set(aliasToken, session);
      persistSessions();
    }
    const role = getRoleById(session.roleId);
    conn.meta.session = session;
    conn.meta.role = role;
    conn.meta.username = session.username;
    log(`[ws] connect id=${conn.id} user=${session.username} role=${role ? role.id : "-"} encoding=${conn.query.e || "?"} lang=${conn.query.lang || "?"}`);
  },

  onFrame(conn, payload) {
    // 心跳：1 字节（客户端 Ve=ArrayBuffer(1)）或无法解析 -> 回 1 字节保活（客户端 addResp 会 resetConnectionTimeout）
    if (!payload || payload.length <= 1) {
      try { conn.socket.write(require("./ws-server").encodeFrame(0x2, Buffer.from([0]))); } catch (e) {}
      return;
    }
    let frame;
    try { frame = protocol.decodeFrame(payload); } catch (e) { log(`[ws] decode error id=${conn.id}: ${e}`); return; }
    if (!frame || typeof frame !== "object") {
      try { conn.socket.write(require("./ws-server").encodeFrame(0x2, Buffer.from([0]))); } catch (e) {}
      return;
    }
    const cmd = frame.cmd || "";
    // 系统帧（_sys/ack 等）不回业务响应
    if (cmd.startsWith("_sys/")) {
      if (LOG_REQUESTS) log(`[ws] sys id=${conn.id} cmd=${cmd}`);
      return;
    }
    const params = protocol.decodeBody(frame);
    // FIX: role 守卫——session 异常（如重启后旧 token）时按 username 重建角色，防 handler TypeError
    if (!conn.meta.role && conn.meta.username) {
      try { conn.meta.role = getOrCreateRole(conn.meta.username); } catch (e) { log(`[ws] role rebuild fail: ${e}`); }
    }
    const role = conn.meta.role;
    const ctx = {
      role,
      username: conn.meta.username,
      log,
    };
    let respData;
    let code = 0, error = "";
    try {
      respData = handle(cmd, params, ctx);
      if (respData && typeof respData.code === "number" && respData.code !== 0) {
        code = respData.code; error = respData.error || "";
        respData = { items: [] };
      }
    } catch (e) {
      log(`[ws] handler EXCEPTION cmd=${cmd} role=${role ? role.id : "-"}: ${e && e.stack || e}`);
      respData = { items: [] };
      code = 2; error = "internal handler error: " + String(e && e.message || e).slice(0, 80);
    }
    // 每次业务 RPC 后保存权威角色状态；崩溃/重启不再丢失进度。
    if (role) {
      try { persistRole(role); }
      catch (e) { log(`[state] persist role ${role.id} failed: ${e}`); }
    }
    // FIX(D1): per-connection 续号（原 ++serverSeq 全局共享 -> 新连接首响应跳号）。
    // 每条业务响应递增本连接 seqBase，并把最大值写回 roleSeqMap 供同 roleToken 重连续号。
    const seq = ++conn.meta.seqBase;
    if (conn.meta.seqKey) {
      const prevMax = roleSeqMap.get(conn.meta.seqKey) || 0;
      if (seq > prevMax) roleSeqMap.set(conn.meta.seqKey, seq);
    }
    const outFrame = {
      cmd,
      resp: frame.seq || 0,     // 关联请求 seq（客户端 doReceive 以 resp===sendMsg.seq 回调）
      seq,
      ack: frame.seq || 0,      // FIX(实验): 确认客户端帧（原 ack:0 -> _sndQueue 永不 confirm -> restore 重发 rolelogin）
      code, error,
      body: protocol.encodeBody(respData),
      time: Date.now(),
    };
    const wire = protocol.encodeFrame(outFrame);
    conn.send(wire);
    if (LOG_REQUESTS) {
      const summary = summarize(cmd, params, respData);
      log(`[ws] << id=${conn.id} cmd=${cmd} seq=${frame.seq} resp=${outFrame.resp} code=${code} ${summary}`);
    }
  },

  onClose(conn) {
    // FIX(D1): 匿名连接（@conn: 键）断开即清理，防 roleSeqMap 无限增长；
    // roleToken 键保留（同 roleToken 重连续号依据）。
    if (conn.meta.seqKey && String(conn.meta.seqKey).startsWith("@conn:")) roleSeqMap.delete(conn.meta.seqKey);
    const cc = conn.meta.closeCode !== undefined ? ` closeCode=${conn.meta.closeCode} reason=${JSON.stringify(conn.meta.closeReason || "")}` : " closeCode=(transport,无close帧)";
    log(`[ws] close id=${conn.id} user=${conn.meta.username} role=${conn.meta.role ? conn.meta.role.id : "-"}${cc}`);
  },
});

// 请求摘要（日志用）
function summarize(cmd, params, resp) {
  try {
    if (cmd === "role_recruit") {
      const n = (resp.baseItems || []).length;
      return `pool=${params.recruitId} x${params.recruitNumber} -> ${n}种物品`;
    }
    if (cmd === "battle_endstagebattle") return `stage=${params.stageId} win=${params.win} items=${(resp.items||[]).length}`;
    if (cmd === "mall_buy") return `goods=${params.goodsId} items=${(resp.items||[]).length}`;
    if (cmd === "game_rolelogin") return `role=${resp.role ? resp.role.id : "-"} isNew=${resp.isNew}`;
    if (cmd && cmd.startsWith("system_chat")) return `chat="${String(params.msg|| (params.chatMessage&&params.chatMessage.msg) || "").slice(0,40)}"`;
    return JSON.stringify(params).slice(0, 80);
  } catch (e) { return ""; }
}

// 服务端保活：每 4s 给每条连接发 1 字节，确保客户端 connectionTimeout(10s) 不被触发
setInterval(() => {
  for (const conn of ws.connections) {
    if (conn.alive) { try { conn.socket.write(require("./ws-server").encodeFrame(0x2, Buffer.from([0]))); } catch (e) {} }
  }
}, 4000).unref();

httpServer.listen(PORT, HOST, () => {
  log(`遗弃之地私服启动 http://${HOST}:${PORT}`);
  log(`  WS 游戏服   ws://${HOST}:${PORT}/agent`);
  log(`  认证         POST /login/authuser`);
  log(`  账号 API     /api/account/{register,login,bind}  GM备用通道 /api/gm`);
  log(`  资源下发     /ios/remote/<bundle>/...  (本地优先, 回源 ${require("./http-server").CDN_ORIGIN})`);
  log(`  config 源    ${require("./config-loader").CFG_DIR}`);
  log(`  数据目录     ${require("./state").DATA_DIR}`);
});

httpServer.on("error", (e) => { log("server error", e); process.exit(1); });

module.exports = { httpServer, ws, roleSeqMap };