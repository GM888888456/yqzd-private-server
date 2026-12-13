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

let serverSeq = 0;

const httpServer = http.createServer(createHttpHandler());

// ---------------- WebSocket 游戏服 ----------------
const ws = attachWebSocket(httpServer, {
  path: "/agent",

  onConnect(conn) {
    let connParam = {};
    try { connParam = JSON.parse(conn.query.p || "{}"); } catch (e) {}
    const roleToken = connParam.roleToken || "";
    let session = getSessionByToken(roleToken);
    if (!session) {
      // 直连/未经 authUser：以 roleToken 为身份建账号+会话，并把客户端 token 绑定到会话
      const uname = "ws_" + String(roleToken || "anon").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 20) || "ws_anon";
      accountManager.mapPlatformToken(roleToken || uname, "ws");
      session = createSession(uname).session;   // FIX: createSession 返回 {roleToken,session,role} 包装，取 .session（原 bug：赋包装对象 -> username/roleId undefined -> handler TypeError）
      if (roleToken) { conn.meta.clientRoleToken = roleToken; }
      // 让客户端持有的 roleToken 也能命中该会话
      const aliasToken = roleToken || session.roleToken;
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
      log(`[ws] handler error cmd=${cmd}: ${e}`);
      respData = { items: [] }; code = 0;
    }
    // 每次业务 RPC 后保存权威角色状态；崩溃/重启不再丢失进度。
    if (role) {
      try { persistRole(role); }
      catch (e) { log(`[state] persist role ${role.id} failed: ${e}`); }
    }
    const seq = ++serverSeq;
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

module.exports = { httpServer, ws };