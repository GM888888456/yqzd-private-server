#!/usr/bin/env python3
"""Patch the live server files according to the systematic review spec (idempotent-safe)."""
import re
from pathlib import Path

srv = Path('/data/ios-build/yqzd-private-server/server')

# ---------------- 1) http-server.js: P0-01 proxy method/body/headers + P0-02 unknown POST ----------------
p = srv/'http-server.js'
t = p.read_text()

old_proxy = """      try {
        const up = await fetch(host + p + (u.search || ""), { method: req.method === "HEAD" ? "HEAD" : "GET", redirect: "follow" });"""
new_proxy = """      const proxyBody = (req.method === "POST" || req.method === "PUT" || req.method === "PATCH")
        ? await readBody(req) : undefined;
      const proxyHeaders = { Authorization: req.headers.authorization, "Content-Type": req.headers["content-type"] };
      try {
        const up = await fetch(host + p + (u.search || ""), { method: req.method === "OPTIONS" ? "GET" : req.method, redirect: "follow", headers: proxyHeaders, body: proxyBody });"""
if old_proxy in t:
    t = t.replace(old_proxy, new_proxy)

old_404 = """        if (up.status !== 200) {
          log(`[platform-fallback] ${req.method} ${p} 回源 ${host} -> ${up.status} -> 通用成功`);
          const b = Buffer.from(JSON.stringify(platformFallbackEnvelope()));
          res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "platform-fallback" });
          return res.end(req.method === "HEAD" ? undefined : b);
        }"""
new_404 = """        if (up.status !== 200) {
          // GET: 兼容兜底（历史 HSDK 探测依赖）；POST/PUT/PATCH: 保留失败状态（审计 P0-03）
          const isRead = req.method === "GET" || req.method === "HEAD";
          if (isRead) {
            log(`[platform-fallback] ${req.method} ${p} 回源 ${host} -> ${up.status} -> 通用成功`);
            const b = Buffer.from(JSON.stringify(platformFallbackEnvelope()));
            res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "platform-fallback" });
            return res.end(req.method === "HEAD" ? undefined : b);
          }
          log(`[platform-upstream-error] ${req.method} ${p} 回源 ${host} -> ${up.status}`);
          const errBody = Buffer.from(JSON.stringify({
            meta: { errCode: 502, errMsg: "upstream error" },
            code: 502, message: "upstream error", data: null, result: {},
          }));
          res.writeHead(up.status, { "Content-Type": "application/json", "Content-Length": errBody.length, "X-Proxy-Source": "platform-error" });
          return res.end(errBody);
        }"""
if old_404 in t:
    t = t.replace(old_404, new_404)

old_catch = """      } catch (e) {
        // 回源失败 -> 通用成功兜底（HSDB 多数接口仅需 200）
        const b = Buffer.from(JSON.stringify(platformFallbackEnvelope()));
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "platform-fallback" });
        return res.end(b);
      }"""
new_catch = """      } catch (e) {
        const isRead = req.method === "GET" || req.method === "HEAD";
        if (isRead) {
          const b = Buffer.from(JSON.stringify(platformFallbackEnvelope()));
          res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "platform-fallback" });
          return res.end(b);
        }
        log(`[platform-upstream-unreachable] ${req.method} ${p}: ${String(e).slice(0, 120)}`);
        const errBody = Buffer.from(JSON.stringify({
          meta: { errCode: 504, errMsg: "upstream unreachable" },
          code: 504, message: "upstream unreachable", data: null, result: {},
        }));
        res.writeHead(504, { "Content-Type": "application/json", "Content-Length": errBody.length, "X-Proxy-Source": "platform-unreachable" });
        return res.end(errBody);
      }"""
if old_catch in t:
    t = t.replace(old_catch, new_catch)

old_unknown_post = """  if (req.method === "POST") {
    log(`[platform-fallback] POST ${p} -> 通用成功`);
    const b = Buffer.from(JSON.stringify(platformFallbackEnvelope()));
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "platform-fallback" });
    return res.end(b);
  }"""
new_unknown_post = """  if (req.method === "POST") {
    log(`[platform-unimplemented] POST ${p} body=${(req.headers['content-length'] || 0)}B -> 404 UNIMPLEMENTED`);
    const b = Buffer.from(JSON.stringify({
      meta: { errCode: 40401, errMsg: "unimplemented platform endpoint" },
      code: 40401, message: "unimplemented", data: null, result: {},
    }));
    res.writeHead(404, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "unimplemented" });
    return res.end(b);
  }"""
if old_unknown_post in t:
    t = t.replace(old_unknown_post, new_unknown_post)
p.write_text(t)

# ---------------- 2) index.js: strict WS token (P1-01) + handler exception codes (P1-02) ----------------
p = srv/'index.js'
t = p.read_text()

old_ws_connect = """    let session = getSessionByToken(roleToken);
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
    }"""
new_ws_connect = """    let session = getSessionByToken(roleToken);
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
    }"""
if old_ws_connect in t:
    t = t.replace(old_ws_connect, new_ws_connect)

old_handler_err = """      if (respData && typeof respData.code === "number" && respData.code !== 0) {
        code = respData.code; error = respData.error || "";
        respData = { items: [] };
      }
    } catch (e) {
      log(`[ws] handler error cmd=${cmd}: ${e}`);
      respData = { items: [] }; code = 0;
    }"""
new_handler_err = """      if (respData && typeof respData.code === "number" && respData.code !== 0) {
        code = respData.code; error = respData.error || "";
        respData = { items: [] };
      }
    } catch (e) {
      log(`[ws] handler EXCEPTION cmd=${cmd} role=${role ? role.id : "-"}: ${e && e.stack || e}`);
      respData = { items: [] };
      code = 2; error = "internal handler error: " + String(e && e.message || e).slice(0, 80);
    }"""
if old_handler_err in t:
    t = t.replace(old_handler_err, new_handler_err)
p.write_text(t)

# ---------------- 3) handlers.js: rolelist 真实角色 + unknown cmd 明确失败 ----------------
p = srv/'handlers.js'
t = p.read_text()
old_rl = """    case "game_rolelist":
      return { roles: [], serverList: { groups: [], servers: [] } };"""
new_rl = """    case "game_rolelist": {
      const { userRoles, roles } = require("./state");
      const ids = (ctx.role && ctx.role.username && userRoles.get(ctx.role.username)) || [];
      const list = [];
      for (const rid of ids) {
        const r = roles.get(rid);
        if (r) list.push(r.toClientRole());
      }
      return { roles: list, serverList: { groups: [{ id: 1, name: "遗弃之地", servers: [{ id: 1, name: "遗弃之地", state: 1 }] }], servers: [] } };
    }"""
if old_rl in t:
    t = t.replace(old_rl, new_rl)

old_default = """    default: {
      // 未注册 cmd：返回空成功 + 日志（多数 UI 对空奖励静默跳过）
      log(`[unhandled] cmd=${cmd} user=${ctx.username} params=${JSON.stringify(params).slice(0, 120)}`);
      return { items: [] };
    }"""
new_default = """    default: {
      // 未注册 cmd（审计 P1-02）：明确未实现失败，不再伪装空成功
      log(`[unimplemented] cmd=${cmd} user=${ctx.username} params=${JSON.stringify(params).slice(0, 120)}`);
      return { code: 2, error: "unimplemented command: " + cmd, items: [] };
    }"""
if old_default in t:
    t = t.replace(old_default, new_default)
p.write_text(t)
print("Patches applied successfully")
