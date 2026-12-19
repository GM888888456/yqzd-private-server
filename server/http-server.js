"use strict";
/**
 * HTTP 服务：登录认证(authUser) + 账号体系 API + GM 备用通道 + 资源下发（config/data）
 *
 * 认证（客户端 Login 服务，HTTP，默认 "lx" 编码）:
 *   POST /login/authuser      -> Login_AuthUserR {user, roleToken, roleId}
 *   POST /login/serverslist   -> Login_ServerListR {serverList}
 *   POST /login/choiceserver  -> Login_ChooseServerR {user, roleToken, roleId}
 *   请求体 = encrypt(bon(params))；编码按 magic 自动识别（pl=lx / px=x / 无=明文），响应回同编码。
 *
 * 账号体系 API（JSON，备用通道 / 账号密码登录）:
 *   POST /api/account/register {username,password}
 *   POST /api/account/login    {username,password}
 *   POST /api/account/bind     {username,field:phone|email,value}
 *   POST /api/gm               {username,password,command}  —— GM 指令备用通道（聊天框之外的任何通道）
 *
 * 平台/HSDK 认证（build9+，官方 ucenter 已死，私服直接实现；server/platform-auth.js）:
 *   POST /ucenter-app-server/*         -> {meta:{errCode:0},data:{token,accessToken,platformId,userInfo}} token 信封
 *   GET  /kms-server/api/v1/key/public -> 私服 RSA-2048 公钥（私钥留存 data/kms_keypair.json）
 *   其余平台前缀 -> 回源官方 + 超集兜底信封（code/result/data + meta.errCode）
 *
 * 资源下发（客户端 remoteServerAddress / assets.server 指私服）:
 *   /ios/remote/<bundle>/<file> | /remote/<bundle>/<file> | /ios/<file> | /<file>
 *   本地 RESOURCE_ROOT 命中即返回；未命中回源官方 CDN（sw-yqzd-res.hortorgames.com）兜底，
 *   保证客户端所有资源请求都打到私服（103.149.93.127），由私服决定本地/回源。
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const bon = require("./bon");
const cipher = require("./cipher");
const { accountManager, createSession, getRoleById, persistRole, deleteSessionByToken, deleteSessionsByUsername } = require("./state");
const { executeCommand } = require("./gm-commands");
const { handleUcenterRequest, handleKmsPublic, platformFallbackEnvelope } = require("./platform-auth");
const { NAMESPACE: LEGACY_RESOURCE_NAMESPACE, createLegacyResourceHandler } = require("./legacy-resources");

const serveLegacyResource = createLegacyResourceHandler();
// ---- 测速页缓冲（确定性伪随机，禁缓存，便于真实测 手机->VPS 链路） ----
const SPEEDTEST_HTML = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>遗弃之地私服 · 下载测速</title><style>body{margin:0;background:#0f1117;color:#e8edf6;font-family:-apple-system,BlinkMacSystemFont,\"PingFang SC\",sans-serif;padding:22px 16px;line-height:1.6}h1{font-size:20px;margin:0 0 6px}p.tip{font-size:13px;color:#9aa8bf;margin:0 0 16px}button{display:inline-block;font-size:16px;padding:11px 16px;margin:0 8px 10px 0;border:0;border-radius:10px;background:#2e68d6;color:#fff}button.alt{background:#39465c}pre#out{white-space:pre-wrap;font-size:15px;background:#171b24;border:1px solid #2a3242;border-radius:12px;padding:14px;min-height:110px;margin-top:8px}</style></head><body><h1>私服下载测速</h1><p class=\"tip\">测的是“当前手机网络 → 103.149.93.127:8443”的下载速度，和游戏下载走同一条链路。请分别在不开/开加速器时各测一次对比。</p><div><button onclick=\"run(1)\">测 1MB</button><button onclick=\"run(4)\">测 4MB</button><button onclick=\"run(8)\">测 8MB</button><button class=\"alt\" onclick=\"parallel()\">并发 4×1MB</button></div><pre id=\"out\">点击按钮开始测速...</pre><script>\nfunction fmt(mb,sec){var mbs=mb/sec;return \"下载 \"+mb+\"MB，用时 \"+sec.toFixed(2)+\" 秒\\n≈ \"+mbs.toFixed(2)+\" MB/s ≈ \"+(mbs*8).toFixed(1)+\" Mbps\";}\nasync function run(mb){var out=document.getElementById('out');out.textContent='正在下载 '+mb+'MB...';try{var t0=performance.now();var r=await fetch('/speedtest.bin?mb='+mb+'&t='+Date.now(),{cache:'no-store'});var b=await r.arrayBuffer();var sec=(performance.now()-t0)/1000;out.textContent=fmt(mb,sec);}catch(e){out.textContent='失败: '+e;}}\nasync function parallel(){var out=document.getElementById('out');out.textContent='正在并发 4×1MB...';try{var t0=performance.now();await Promise.all([0,1,2,3].map(function(i){return fetch('/speedtest.bin?mb=1&i='+i+'&t='+Date.now(),{cache:'no-store'}).then(function(r){return r.arrayBuffer();});}));var sec=(performance.now()-t0)/1000;out.textContent=fmt(4,sec)+\"\\n（4 条并发连接合计）\";}catch(e){out.textContent='失败: '+e;}}\n</script></body></html>\n";
const speedtestBuffer = (function(){ var cache={}; return function(n){ if(cache[n]) return cache[n]; var b=Buffer.allocUnsafe(n); var x=123456789; for(var i=0;i<n;i++){ x=(Math.imul(x,1103515245)+12345)>>>0; b[i]=(x>>>16)&255; } cache[n]=b; return b; }; })();


const CDN_ORIGIN = process.env.YQZD_CDN_ORIGIN || "https://sw-yqzd-res.hortorgames.com";
const RESOURCE_ROOT = process.env.YQZD_RESOURCE_ROOT || path.join(__dirname, "..", "resources");
// 私服 manifest 响应：只含 bundleVers（空对象）。
// 刻意不含 APP_HOT_UPDATE_VERSION / BATTLE_VERSION 等 env 键——load-manifest.js 会把
// manifest 中与 env 同名的键拷入 env；保持空可让客户端沿用内置 env.js（已指私服）。
// bundleVers:{} 使 main.js delegate 的 Object.assign(bundled, {}) 成为 no-op，
// 客户端继续使用内置 settings.674c3.json 的 bundleVers（main=6585a，对应本地 patched main bundle）。
const MANIFEST_RESPONSE = {"bundleVers":{"audio":"8ff9b","auto_ui":"fcf40","battle":"c6c21","battle_skill":"8e064","battle_suits":"202ca","bullet":"947f7","common":"e8a72","config":"3953e","effect":"fb63e","feed_res":"12083","feed_v1":"cb87e","feed1":"a5bc8","feed2":"4d7bb","game":"6f564","handbook_icon":"56e73","icons":"4b351","internal":"fb5c6","item_dynamic_res":"65203","main":"6585o","main_bg":"81c92","main_scene":"0e652","monster":"789cb","pet_dynamic_res":"17ded","player":"20578","res_movie_clip":"7c949","res_remote":"50311","resources":"4dec6","season":"33127","ui_achieve":"03c4b","ui_activity":"f89b1","ui_arena":"626fd","ui_battle":"5ea06","ui_common":"aabe6","ui_desire":"fa387","ui_dragon_boat_festival":"5e144","ui_equipment":"61b0d","ui_first_anniv":"1e656","ui_fisher_dead":"33b22","ui_hyakki":"959d4","ui_invitation":"6ec44","ui_legion":"1416f","ui_legion_shipping":"274f5","ui_legion_theater":"66d00","ui_limit_pack":"e7fe9","ui_magic_artifact":"26e76","ui_merge_server":"1aa4e","ui_mine":"64f95","ui_national_festival":"d927c","ui_new_year":"70148","ui_pay_gift":"43d89","ui_pet":"23763","ui_pill":"dc212","ui_platform":"de0f8","ui_prayer":"f4a26","ui_privilege_giving":"a4fb7","ui_royal_battle":"9665b","ui_season":"50dde","ui_season_stage":"57d89","ui_special_evolution":"4840a","ui_spring_festival":"81907","ui_stitch_soul":"27470","ui_time_limit_sign_in":"37fb3","ui_treasure_action":"9c104","ui_walkin":"241e4","ui_weekend":"e8bdf","ui_weekly_activity":"6ca69","ui_wheel":"3f0b0"},"bundleVersion":{"audio":"8ff9b","auto_ui":"fcf40","battle":"c6c21","battle_skill":"8e064","battle_suits":"202ca","bullet":"947f7","common":"e8a72","config":"3953e","effect":"fb63e","feed_res":"12083","feed_v1":"cb87e","feed1":"a5bc8","feed2":"4d7bb","game":"6f564","handbook_icon":"56e73","icons":"4b351","internal":"fb5c6","item_dynamic_res":"65203","main":"6585o","main_bg":"81c92","main_scene":"0e652","monster":"789cb","pet_dynamic_res":"17ded","player":"20578","res_movie_clip":"7c949","res_remote":"50311","resources":"4dec6","season":"33127","ui_achieve":"03c4b","ui_activity":"f89b1","ui_arena":"626fd","ui_battle":"5ea06","ui_common":"aabe6","ui_desire":"fa387","ui_dragon_boat_festival":"5e144","ui_equipment":"61b0d","ui_first_anniv":"1e656","ui_fisher_dead":"33b22","ui_hyakki":"959d4","ui_invitation":"6ec44","ui_legion":"1416f","ui_legion_shipping":"274f5","ui_legion_theater":"66d00","ui_limit_pack":"e7fe9","ui_magic_artifact":"26e76","ui_merge_server":"1aa4e","ui_mine":"64f95","ui_national_festival":"d927c","ui_new_year":"70148","ui_pay_gift":"43d89","ui_pet":"23763","ui_pill":"dc212","ui_platform":"de0f8","ui_prayer":"f4a26","ui_privilege_giving":"a4fb7","ui_royal_battle":"9665b","ui_season":"50dde","ui_season_stage":"57d89","ui_special_evolution":"4840a","ui_spring_festival":"81907","ui_stitch_soul":"27470","ui_time_limit_sign_in":"37fb3","ui_treasure_action":"9c104","ui_walkin":"241e4","ui_weekend":"e8bdf","ui_weekly_activity":"6ca69","ui_wheel":"3f0b0"}};

const MIME = {
  ".json": "application/json", ".js": "application/javascript", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".mp3": "audio/mpeg", ".mp4": "video/mp4",
  ".bin": "application/octet-stream", ".astc": "application/octet-stream", ".txt": "text/plain",
  ".atlas": "text/plain", ".plist": "text/plain", ".mjs": "application/javascript", ".jsc": "application/javascript",
};

function log(...a) { console.log(new Date().toISOString(), "[http]", ...a); }

// ---- HTTP body 编解码（自动识别编码） ----
function detectEncoding(bytes) {
  if (bytes.length > 4 && bytes[0] === 112 && bytes[1] === 108) return "lx";
  if (bytes.length > 4 && bytes[0] === 112 && bytes[1] === 120) return "x";
  return "plain";
}
function decodeHttpBody(bytes) {
  const enc = detectEncoding(bytes);
  let plain;
  if (enc === "lx") plain = cipher.lxDecrypt(bytes);
  else if (enc === "x") plain = cipher.xorDecode(bytes);
  else plain = bytes;
  try { return { frame: bon.decode(plain), encoding: enc }; } catch (e) { return { frame: null, encoding: enc }; }
}
function encodeHttpFrame(frame, encoding) {
  const body = bon.encode(frame);
  if (encoding === "lx") return Buffer.from(cipher.lxEncrypt(body));
  if (encoding === "x") return Buffer.from(cipher.xorEncode(body));
  return Buffer.from(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", () => resolve(Buffer.alloc(0)));
  });
}
function sendJson(res, code, obj, extraHeaders) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { "Content-Type": "application/json", "Content-Length": b.length, "Access-Control-Allow-Origin": "*", ...(extraHeaders || {}) });
  res.end(b);
}
// ---- gzip 下发（对齐官方 CDN：content-encoding: gzip + vary: Accept-Encoding）----
const GZIP_EXT = new Set([".json", ".js", ".mjs", ".jsc", ".plist", ".txt", ".xml", ".atlas", ".skel", ".csv", ".fnt", ".ccon"]);
const gzipCache = new Map();
function wantsGzip(req) {
  const ae = String((req && req.headers && req.headers["accept-encoding"]) || "").toLowerCase();
  return ae.indexOf("gzip") !== -1;
}
function gzipBuffer(key, buf) {
  if (!buf || buf.length < 512) return null;
  const hit = gzipCache.get(key);
  if (hit) return hit;
  try {
    const gz = zlib.gzipSync(buf, { level: 6 });
    if (gzipCache.size > 24) gzipCache.clear();
    gzipCache.set(key, gz);
    return gz;
  } catch (e) {
    return null;
  }
}
function sendResourceBuffer(req, res, data, opts) {
  const headers = { "Content-Type": opts.contentType, "Cache-Control": opts.cacheControl || "public, max-age=3600", "X-Proxy-Source": opts.source };
  if (opts.ext && GZIP_EXT.has(opts.ext) && wantsGzip(req)) {
    const gz = gzipBuffer(opts.cacheKey || (opts.source + ":" + opts.ext + ":" + data.length), data);
    if (gz) {
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
      data = gz;
    }
  }
  headers["Content-Length"] = data.length;
  res.writeHead(opts.status || 200, headers);
  if (req.method === "HEAD") return res.end();
  return res.end(data);
}


// 认证：平台/账号 token -> 私服账号 -> 会话 roleToken
function handleAuthUser(params) {
  // 客户端平台登录信息（platformId / encryptUserInfo / device）映射为账号
  let platformId = (params && (params.platformId || params.platformid || params.uid)) || "";
  let encUser = (params && (params.encryptUserInfo || params.userInfo)) || "";
  // FIX(C2/阶段四): 客户端把 encryptUserInfo 放在 info 字段（login-manager：
  // f.authUser({platform:…, info:u, …, platformId:o})，u=JSON.stringify(encryptUserInfo)，
  // 含 {encryptCombUser, platformId}）。旧实现只读 encryptUserInfo/userInfo 字段名 ->
  // 匹配失败；叠加真机 getLoginInfo 成功但 platformId 空（已知 bug #4）->
  // token="anon_"+Date.now() 每次登录随机（模拟真实客户端参数复现：anon_17971309907/
  // anon_17971309970 随时间戳变）-> 每次登录新建账号+角色，进度丢失、角色表膨胀。
  // 解析 info（JSON 字符串或对象）取 platformId/encryptCombUser；与 C3（客户端假身份
  // 补全）联动，此为服务端兜底，双保险。解析失败/缺失 -> 维持原 anon 兜底（不 500）。
  if ((!platformId || !encUser) && params && params.info != null) {
    let infoObj = null;
    try {
      infoObj = (typeof params.info === "string") ? JSON.parse(params.info) : params.info;
    } catch (e) { infoObj = null; /* info 非 JSON -> 忽略 */ }
    if (infoObj && typeof infoObj === "object") {
      if (!platformId && infoObj.platformId) platformId = String(infoObj.platformId);
      if (!encUser) encUser = infoObj.encryptCombUser ? String(infoObj.encryptCombUser) : JSON.stringify(infoObj);
    }
  }
  const token = String(platformId || encUser || "anon_" + Date.now());
  // B04: build42+ cave 会把 ucenter 返回的 roleToken 作为 platformId/encryptCombUser 回传；
  // 若该 token 命中已有会话，直接复用其账号/角色，避免每次登录新建 hortor-mix_<token> 账号。
  if (token && typeof getSessionByToken === "function") {
    const sessTok = getSessionByToken(token);
    if (sessTok) {
      const roleTok = getRoleById(sessTok.roleId);
      if (roleTok) {
        log("authUser reuse cave session token -> user=" + sessTok.username + " roleId=" + roleTok.id);
        return { user: roleTok.toClientRole(), roleToken: token, roleId: roleTok.id };
      }
    }
  }
  const mapRes = accountManager.mapPlatformToken(token, params && params.platform);
  const username = mapRes.username;
  const { roleToken, role } = createSession(username);
  log(`authUser user=${username} token=${token.slice(0, 16)} -> roleToken=${roleToken.slice(0, 12)} roleId=${role.id}`);
  // build9 候选修复：user 给完整角色对象（客户端 c.setValue(rawData.user) 下游需要；原版太瘦）
  return {
    user: role.toClientRole(),
    roleToken, roleId: role.id,
  };
}

/**
 * 退出登录（phase23b 必修缺口 #1 真实现，/api/account/logout|/logout|/api/logout 共用）。
 *
 * 旧行为（实测，prod server.log）：三端点均无匹配路由 -> 落文末通用 POST 兜底
 * （92B 超集信封 + X-Proxy-Source:platform-fallback）-> 客户端以为退出成功，
 * roleToken 实际永久有效，sessions.json 只增不删（实测 24 会话无删除）。
 *
 * 新行为：
 *   1) roleToken 定位（优先序：body.roleToken/token/accessToken -> query roleToken/token
 *      -> Authorization: Bearer）-> state.deleteSessionByToken：删 sessions Map
 *      （含指向同一会话的别名 token）+ 原子落盘 sessions.json。
 *   2) 无 token -> username+password（verify 通过）-> deleteSessionsByUsername
 *      删该账号全部会话；仅 username 无密码 -> 不删（防未授权登出），仍回幂等 ok。
 *   3) 幂等：未命中任何会话也回 200 ok（loggedOut:0），不泄露账号存在性。
 * 响应为超集信封（BTRequestManager 看 code==0、AppSDK 看 meta.errCode==0 均过），
 * X-Proxy-Source:platform-auth-logout —— 与 platform-fallback（兜底掩盖）区分，
 * access log 可直接核对「真实实现而非兜底」。
 * 数据保护：仅删会话；accounts/roles 零触碰（再登录复用同账号同角色）。
 */
async function handleLogoutRequest(req, res, u) {
  const raw = await readBody(req);
  let body = {};
  try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch (e) { /* 非 JSON 体 -> 仅从 query/header 取 token */ }
  let token = String((body && (body.roleToken || body.token || body.accessToken)) || "").trim();
  let via = token ? "body" : "none";
  if (!token) {
    token = String(u.searchParams.get("roleToken") || u.searchParams.get("token") || "").trim();
    if (token) via = "query";
  }
  if (!token) {
    const m = String(req.headers["authorization"] || "").match(/^Bearer\s+(.+)$/i);
    if (m) { token = m[1].trim(); via = "bearer"; }
  }
  let removed = 0;
  if (token) {
    removed = deleteSessionByToken(token);
  } else {
    const username = String((body && body.username) || u.searchParams.get("username") || "").trim();
    if (username) {
      const password = (body && body.password != null) ? String(body.password) : null;
      if (password === null) {
        via = "username:nopass"; // 无密码不可验证 -> 不删（防仅凭 username 的未授权登出）
      } else {
        const v = accountManager.verify(username, password);
        via = v.ok ? "username" : "username:badpass";
        if (v.ok) removed = deleteSessionsByUsername(username);
      }
    }
  }
  log(`logout ${req.method} ${req.url} via=${via} removed=${removed}`);
  return sendJson(res, 200, {
    ok: true, loggedOut: removed,
    code: 0, message: "success", result: {}, data: { ok: true, loggedOut: removed },
    meta: { errCode: 0, errMsg: "success" },
  }, { "X-Proxy-Source": "platform-auth-logout" });
}

async function handleHttpRequest(req, res) {
  const u = new URL(req.url, "http://localhost");
  const p = u.pathname;

  // ---- 全量访问日志（Phase1-T2 可观测性：manifest/资源/平台/登录每条都可见）----
  // finish 时 res.getHeaders() 已清空 -> 在 writeHead 时抓取 X-Proxy-Source
  let proxySource = "";
  let responseBytes = "";
  let responseType = "";
  let responseEncoding = "";
  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = function (statusCode, headers, ...rest) {
    if (headers && typeof headers === "object") {
      if (headers["X-Proxy-Source"]) proxySource = String(headers["X-Proxy-Source"]);
      if (headers["Content-Length"] !== undefined) responseBytes = String(headers["Content-Length"]);
      if (headers["Content-Type"]) responseType = String(headers["Content-Type"]);
      if (headers["Content-Encoding"]) responseEncoding = String(headers["Content-Encoding"]);
    }
    return origWriteHead(statusCode, headers, ...rest);
  };
  res.on("finish", () => {
    try {
      log(`[access] ${req.method} ${req.url} -> ${res.statusCode}${proxySource ? " src=" + proxySource : ""}${responseBytes ? " bytes=" + responseBytes : ""}${responseType ? " type=" + responseType : ""}${responseEncoding ? " enc=" + responseEncoding : ""}${p.indexOf("/ios/") === 0 ? " ae=" + String(req.headers["accept-encoding"] || "").slice(0, 40) : ""}`);
    } catch (_) {}
  });

  // CORS 预检
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST,GET,OPTIONS", "Access-Control-Allow-Headers": "*" }); return res.end(); }

  // Isolated legacy mirror. Match the raw path before URL normalization and
  // never let this namespace fall through to the shared CDN or auth handlers.
  const rawPath = req.url.split("?", 1)[0];
  if (rawPath.startsWith(LEGACY_RESOURCE_NAMESPACE) || p.startsWith(LEGACY_RESOURCE_NAMESPACE)) {
    return serveLegacyResource(req, res, rawPath);
  }

  // ---- 健康检查 ----
  if (p === "/health" || p === "/") {
    return sendJson(res, 200, { ok: true, service: "yqzd-private-server", time: Date.now() });
  }

  // ---- 客户端启动阶段回报（只接收固定 stage 标签，不接收账号/设备信息）----
  // APP_CDN 带 /ios 前缀，故同时接受 /debug/boot 与 /ios/debug/boot。
  if ((p === "/debug/boot" || p === "/ios/debug/boot") && req.method === "GET") {
    const stage = String(u.searchParams.get("stage") || "");
    if (!/^[a-z0-9-]{1,48}$/.test(stage)) {
      res.writeHead(400, { "Cache-Control": "no-store" });
      return res.end();
    }
    log(`[boot] stage=${stage}`);
    res.writeHead(204, {
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end();
  }

  // ---- 登录认证（HTTP，bon+加密） ----
  if (p === "/login/authuser" || p === "/login/choiceserver") {
    const raw = await readBody(req);
    const { frame, encoding } = decodeHttpBody(raw);
    const params = (frame && frame.body) ? safeDecodeBody(frame.body) : (frame || {});
    const data = handleAuthUser(params);
    const respFrame = { cmd: p.split("/")[2] === "authuser" ? "login_authuser" : "login_choiceserver", code: 0, error: "", body: bon.encode(data), seq: (frame && frame.seq) || 1, time: Date.now() };
    const out = encodeHttpFrame(respFrame, encoding);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": out.length });
    return res.end(out);
  }
  if (p === "/login/serverslist") {
    const raw = await readBody(req);
    const { frame, encoding } = decodeHttpBody(raw);
    const data = { serverList: { groups: [{ id: 1, name: "私服", servers: [{ id: 1, name: "遗弃之地", state: 1 }] }], servers: [] } };
    const respFrame = { cmd: "login_serverslist", code: 0, error: "", body: bon.encode(data), seq: (frame && frame.seq) || 1, time: Date.now() };
    const out = encodeHttpFrame(respFrame, encoding);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": out.length });
    return res.end(out);
  }

  // ---- 退出登录（phase23b 必修缺口 #1：真实现，不再被通用 POST 兜底 200 掩盖） ----
  // 三端点统一入口（见 handleLogoutRequest 注释）；必须置于 /api/account/ 前缀块之前，
  // 否则 /api/account/logout 会落该块内无匹配分支继续下坠到通用兜底（旧缺陷路径）。
  if (p === "/logout" || p === "/api/logout" || p === "/api/account/logout") {
    return await handleLogoutRequest(req, res, u);
  }

  // ---- 账号体系 API（JSON） ----
  if (p.startsWith("/api/account/")) {
    const raw = await readBody(req);
    let body = {}; try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch (e) {}
    if (p === "/api/account/register") {
      const r = accountManager.register(body.username, body.password);
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    if (p === "/api/account/login") {
      const r = accountManager.loginByIdentifier(body.username, body.password);
      if (r.ok) { const { roleToken, role } = createSession(r.username); log(`account.login user=${r.username} -> roleToken=${roleToken.slice(0,12)}`); return sendJson(res, 200, { ok: true, username: r.username, roleToken, roleId: role.id }); }
      return sendJson(res, 401, r);
    }
    if (p === "/api/account/bind") {
      const r = accountManager.bind(body.username, body.field, body.value);
      log(`account.bind user=${body.username} ${body.field}=${body.value} ok=${r.ok}`);
      return sendJson(res, r.ok ? 200 : 400, r);
    }
  }

  // ---- GM 备用通道（聊天框之外的通道收指令） ----
  if (p === "/api/gm") {
    const raw = await readBody(req);
    let body = {}; try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch (e) {}
    const r = accountManager.verify(body.username, body.password);
    if (!r.ok) return sendJson(res, 401, r);
    const { getOrCreateRole } = require("./state");
    const role = getOrCreateRole(r.username);
    const cmdText = body.command || body.text || "";
    const result = executeCommand(role, cmdText.startsWith("/") ? cmdText : "/" + cmdText, { username: r.username, log });
    persistRole(role);
    log(`[GM-http] user=${r.username} cmd=${cmdText} -> ${result.message}`);
    return sendJson(res, 200, { ok: result.handled, message: result.message, items: result.items, role: role.toClientRole() });
  }

  // ---- 私服自有平台认证实现（build9+：登录认证真走私服，不再回源官方） ----
  // 官方 ucenter 已死（404）、kms 透传「参数错误」（LOGIN_AUTH_ANALYSIS §2.2/§4），
  // 客户端拿不到 token -> 登录断。以下两端点由私服直接实现（server/platform-auth.js）：
  //   /ucenter-app-server/*            -> {meta:{errCode:0},data:{token,accessToken,platformId,userInfo…}} token 信封
  //   /kms-server/api/v1/key/public    -> 私服自己的 RSA-2048 公钥（私钥留存可解密客户端凭证）
  if (p === "/ucenter-app-server" || p.startsWith("/ucenter-app-server/")) {
    return await handleUcenterRequest(req, res, p, u.search);
  }
  if (p === "/kms-server/api/v1/key/public" || p === "/kms-server/api/v1/key/public/") {
    return handleKmsPublic(req, res);
  }
  // getCryptParams 走 comb-login-server crypt/mix 取 RSA 公钥；官方已死，直接回私服 KMS 公钥
  // （与 authUser 的 rsaDecryptSafe 私钥配对），保证客户端能加密登录凭证。
  if (p === "/comb-login-server/api/v1/login/crypt/mix" || p.endsWith("/login/crypt/mix")) {
    log(`[platform-auth] crypt/mix -> 回私服 KMS 公钥`);
    return handleKmsPublic(req, res);
  }

  // ---- 平台/HSDK 原生请求代理（AppSDK URL 已指私服；此处日志 + 回源官方 + 兜底成功） ----
  // 已知平台路径前缀 -> 官方 host（保留 path 回源）；其余平台样式路径 -> 日志 + 通用成功
  // 兜底信封 platformFallbackEnvelope()：code/result/data + meta.errCode 超集
  // （BTRequestManager 看 code==0、AppSDK 看 meta.errCode==0，两种解析都过）。
  const PLATFORM_PROXY = {
    "/kms-server/": "https://kms-server.hortorgames.com",
    "/ucenter-app-admin/": "https://ucenter-app-admin.hortorgames.com",
    "/ucenter-app-server/": "https://ucenter-app-server.hortorgames.com",
    "/sapi/": "https://sapi.hortorgames.com",
    "/push-message/": "https://push-message.hortorgames.com",
    "/customer-service/": "https://customer-service.hortorgames.com",
    "/ios-app/": "https://ios-app.hortorgames.com",
    // build6 排查补充：AppSDK 28 URL 原地改写保留原 path，以下 path 不带对应前缀，
    // 旧版会落到 serveResource -> CDN 回源 404 -> HTTP 失败计数（弹窗触发点 b）。
    "/push_message/": "https://push-message.hortorgames.com",          // push_message/v1/push_message/detail（下划线）
    "/gmv2-privacy-policy/": "https://ios-app.hortorgames.com",        // 隐私政策页（ios-app host 的 path）
    "/gmv2-user-policy/": "https://ios-app.hortorgames.com",           // 用户政策页
    // build9 登录认证补全（LOGIN_AUTH_ANALYSIS §2.4）：运行时拼 path 的平台服务前缀。
    // 官方 host 多已死，回源失败/非 200 走超集兜底信封；GET 也不再落 serveResource->404。
    "/comb-platform/": "https://comb-platform.hortorgames.com",
    "/comb-login-server/": "https://comb-login-server.hortorgames.com",
    "/platform-stat/": "https://platform-stat.hortorgames.com",
    "/platform-apm/": "https://platform-apm.hortorgames.com",
    "/platform/": "https://platform.hortorgames.com",
    "/community-server/": "https://community-server.hortorgames.com",
    "/wxlog/": "https://wxlog.hortorgames.com",
    "/group-chat-server/": "https://group-chat-server.hortorgames.com",
    "/capi/": "https://capi.hortorgames.com",
    "/external/": "https://external.hortorgames.com",
    "/comb-share/": "https://comb-share.hortorgames.com",
  };
  for (const [prefix, host] of Object.entries(PLATFORM_PROXY)) {
    if (p.startsWith(prefix)) {
      log(`[platform] ${req.method} ${p} -> 回源 ${host}`);
      const proxyBody = (req.method === "POST" || req.method === "PUT" || req.method === "PATCH")
        ? await readBody(req) : undefined;
      const proxyHeaders = { Authorization: req.headers.authorization, "Content-Type": req.headers["content-type"] };
      try {
        const up = await fetch(host + p + (u.search || ""), { method: req.method === "OPTIONS" ? "GET" : req.method, redirect: "follow", headers: proxyHeaders, body: proxyBody });
        // build8: 回源非 200（如官方 404 /sapi/test）-> 通用成功兜底，不透传错误状态
        // （BTRequestManager 按响应判失败 -> 计数器 -> showNoNetworkAlert 弹窗链）
        if (up.status !== 200) {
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
        }
        const buf = Buffer.from(await up.arrayBuffer());
        // build9: 回源 200 但业务信封出错（meta.errCode!=0，如 community-server「参数错误」、
        // kms「参数错误」）-> 同样走兜底信封。与 build8 同理：透传官方错误体会破坏客户端
        // 解析链（AppSDK 读 meta.errCode!=0 -> 登录/配置失败 -> 弹窗链）；HSDB 多数接口仅需 200+成功。
        let outBuf = buf;
        const ct = (up.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("json")) {
          try {
            const o = JSON.parse(buf.toString("utf8"));
            if (o && o.meta && typeof o.meta.errCode === "number" && o.meta.errCode !== 0) {
              log(`[platform-fallback] ${req.method} ${p} 回源 ${host} -> 200 但 meta.errCode=${o.meta.errCode} -> 兜底信封`);
              outBuf = Buffer.from(JSON.stringify(platformFallbackEnvelope()));
            }
          } catch (e) { /* 非 JSON 体 -> 原样透传 */ }
        }
        res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") || "application/json", "Content-Length": outBuf.length, "X-Proxy-Source": "platform-cdn" });
        return res.end(req.method === "HEAD" ? undefined : outBuf);
      } catch (e) {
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
      }
    }
  }

  // The startup script treats each bundleVers key as a remote bundle. Keep
  // packaged bundles local: 1.0.7 needs no overrides; 1.0.16 ships internal.
  if (p.startsWith("/manifest/") || p.startsWith("/ios/manifest")) {
    const isLegacy107 = p === "/ios/manifest/ios/0.1.12.json" || p === "/manifest/ios/0.1.12.json";
    const isV1016 = p === "/ios/manifest/ios/0.1.77.json" || p === "/manifest/ios/0.1.77.json" || p === "/ios/manifest/ios/0.1.78.json" || p === "/manifest/ios/0.1.78.json";
    let manifest = MANIFEST_RESPONSE;
    if (isLegacy107) {
      manifest = { bundleVers: {} };
    } else if (isV1016) {
      const bundleVers = { ...manifest.bundleVers };
      const bundleVersion = { ...manifest.bundleVersion };
      delete bundleVers.internal;
      delete bundleVersion.internal;
      manifest = { ...manifest, bundleVers, bundleVersion };
    }
    let body = Buffer.from(JSON.stringify(manifest));
    const mh = { "Content-Type": "application/json", "Cache-Control": "no-cache" };
    if (wantsGzip(req)) {
      const gz = gzipBuffer("manifest:" + p + ":" + body.length, body);
      if (gz) { body = gz; mh["Content-Encoding"] = "gzip"; mh["Vary"] = "Accept-Encoding"; }
    }
    mh["Content-Length"] = body.length;
    res.writeHead(200, mh);
    return res.end(req.method === "HEAD" ? undefined : body);
  }

  // ---- 客户端启动诊断上报（/bootlog）----
  if (p.startsWith("/bootlog")) {
    const qp = u.searchParams;
    const name = String(qp.get("name") || qp.get("ev") || "").slice(0, 64);
    const detail = String(qp.get("detail") || "").slice(0, 600);
    const dev = String(qp.get("id") || "").slice(0, 64);
    const ver = String(qp.get("v") || "").slice(0, 32);
    const sid = String(qp.get("sid") || "").slice(0, 32);
    const ip = (req.socket && req.socket.remoteAddress) || "?";
    const nowMs = Date.now();
    const rlMap = globalThis.__bootlogRl || (globalThis.__bootlogRl = new Map());
    let rl = rlMap.get(ip);
    if (!rl || nowMs - rl.w > 60000) { rl = { w: nowMs, n: 0 }; rlMap.set(ip, rl); }
    rl.n++;
    if (rl.n > 600) {
      const rlb = Buffer.from(JSON.stringify({ ok: false, reason: "rate-limited" }));
      res.writeHead(429, { "Content-Type": "application/json", "Content-Length": rlb.length });
      return res.end(rlb);
    }
    const line = JSON.stringify({ ts: new Date().toISOString(), t: qp.get("t") || "", sid, dev, ver, name, detail });
    try {
      const dir = require("path").join(__dirname, "..", "data");
      require("fs").mkdirSync(dir, { recursive: true });
      const f = require("path").join(dir, "bootlog-" + new Date().toISOString().slice(0, 10) + ".log");
      try { const st = require("fs").statSync(f); if (st.size > 5 * 1024 * 1024) require("fs").renameSync(f, f + ".1"); } catch (_) {}
      require("fs").appendFileSync(f, line + "\n");
    } catch (_) {}
    log(`[bootlog] dev=${dev} ver=${ver} sid=${sid} ${name} ${detail.slice(0, 200)}`);
    const b = Buffer.from(JSON.stringify({ ok: true }));
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length });
    return res.end(b);
  }

  // ---- 下载测速（/speedtest）：手机 Safari 直连测 手机->VPS 链路，与加速器对比 ----
  if ((p === "/speedtest" || p === "/speedtest/") && (req.method === "GET" || req.method === "HEAD")) {
    const b = Buffer.from(SPEEDTEST_HTML);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": b.length, "Cache-Control": "no-store" });
    return res.end(req.method === "HEAD" ? undefined : b);
  }
  if (p === "/speedtest.bin" && (req.method === "GET" || req.method === "HEAD")) {
    let mb = parseInt(u.searchParams.get("mb") || "4", 10);
    if (!(mb >= 1 && mb <= 32)) mb = 4;
    const b = speedtestBuffer(mb * 1024 * 1024);
    log(`[speedtest] ${req.method} ${mb}MB from ${(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?")}`);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": b.length, "Cache-Control": "no-store", "Content-Disposition": "inline" });
    return res.end(req.method === "HEAD" ? undefined : b);
  }
  // ---- 玩家注册页（/enroll）：仿主流私服注册卡片，POST /api/account/register ----
  if ((p === "/enroll" || p === "/enroll/") && (req.method === "GET" || req.method === "HEAD")) {
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>游戏管理 - 玩家注册</title>
<style>:root{--p:#2563eb;--bg:#f7f9fc;--card:#fff;--tx:#0f1f3d;--tx2:#6b7a90;--bd:#e6ebf2;--ok:#0e9f6e;--er:#e0475b}*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;background:var(--bg);color:var(--tx);min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px}.card{background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:28px 24px;width:100%;max-width:360px}h1{font-size:18px;margin:0 0 4px}p.sub{font-size:12px;color:var(--tx2);margin:0 0 18px}label{display:block;font-size:12px;color:var(--tx2);margin:10px 0 4px}input{width:100%;padding:9px 10px;border:1px solid var(--bd);border-radius:8px;font-size:14px}button{margin-top:16px;width:100%;padding:10px;border:0;border-radius:8px;background:var(--p);color:#fff;font-size:14px;cursor:pointer}button:hover{background:#1d4ed8}.msg{margin-top:12px;font-size:12px;white-space:pre-wrap;word-break:break-all}.ok{color:var(--ok)}.err{color:var(--er)}.hint{margin-top:10px;font-size:11px;color:var(--tx2)}</style></head>
<body><div class="card"><h1>遗弃之地 · 玩家注册</h1><p class="sub">注册后即可使用账号密码登录游戏</p>
<label>账号（4-20 位字母数字）</label><input id="u" maxlength="20" autocomplete="username">
<label>密码（至少 6 位）</label><input id="p" type="password" maxlength="32" autocomplete="new-password">
<button id="go">立即注册</button>
<div class="msg" id="msg"></div>
<div class="hint">注册成功后回到游戏，在登录界面使用同一账号密码登录。</div></div>
<script>
document.getElementById('go').onclick=async function(){
  var u=document.getElementById('u').value.trim(),p=document.getElementById('p').value,m=document.getElementById('msg');
  m.className='msg';m.textContent='注册中…';
  try{
    var r=await fetch('/api/account/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});
    var d=await r.json();
    if(d&&d.ok){m.className='msg ok';m.textContent='注册成功：'+u+'\\n请回到游戏用该账号密码登录。';}
    else{m.className='msg err';m.textContent=(d&&(d.msg||d.message))||'注册失败';}
  }catch(e){m.className='msg err';m.textContent='网络错误：'+e.message;}
};
</script></body></html>`;
    const buf = Buffer.from(html);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": buf.length, "Cache-Control": "no-cache" });
    return res.end(req.method === "HEAD" ? undefined : buf);
  }

  // ---- Optional client auxiliary protocols (local fallbacks, no 404 error paths) ----
  if (req.method === "GET" || req.method === "HEAD") {
    // Watermark resource /ios/5/wm/... -> 1x1 transparent PNG
    if (/^\/ios\/5\/wm\//.test(p)) {
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "public, max-age=86400" });
      return res.end(req.method === "HEAD" ? undefined : png);
    }
    // Baidu location SDK -> generic success envelope
    if (/^\/ios\/baidu\/lbs-geolocation/.test(p)) {
      const b = Buffer.from(JSON.stringify({ status: 0, message: "Success", result: { city: "上海", loc: { name: "private", lat: 31.23, lng: 121.47 } } }));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": b.length });
      return res.end(req.method === "HEAD" ? undefined : b);
    }
  }

  // ---- 资源下发（本地优先 + CDN 回源） ----
  if (req.method === "GET" || req.method === "HEAD") {
    return serveResource(req, res, p);
  }

  // ---- 未匹配的 POST（平台样式 API 兜底）----
  // AppSDK 根 host 类 URL（platform/comb-platform/platform-stat/platform-apm/community-server 等）
  // 在运行时拼接 path，静态前缀无法穷举；未匹配 POST 记日志 + 回通用成功
  // （HSDB 多数接口仅需 200 + code:0；避免 errCode!=0 计入 HTTP 失败 -> 弹窗触发点 b）。
  if (req.method === "POST") {
    log(`[platform-unimplemented] POST ${p} body=${(req.headers['content-length'] || 0)}B -> 404 UNIMPLEMENTED`);
    const b = Buffer.from(JSON.stringify({
      meta: { errCode: 40401, errMsg: "unimplemented platform endpoint" },
      code: 40401, message: "unimplemented", data: null, result: {},
    }));
    res.writeHead(404, { "Content-Type": "application/json", "Content-Length": b.length, "X-Proxy-Source": "unimplemented" });
    return res.end(b);
  }

  sendJson(res, 404, { error: "not found", path: p });
}

function safeDecodeBody(body) {
  if (body instanceof Uint8Array) { try { return bon.decode(body); } catch (e) { return {}; } }
  return body && typeof body === "object" ? body : {};
}

// 资源路径 -> 本地文件；未命中回源 CDN（用原始路径，含 /ios/ 前缀）
async function serveResource(req, res, p) {
  // 本地映射：剥离 /ios 前缀与 remote/ 前缀 -> <bundle>/<file> 或 <file>
  let rel = p;
  if (rel.startsWith("/ios/")) rel = rel.slice(5);            // /ios/remote/config/x -> remote/config/x（"/ios/"=5 字符）
  let localRel = rel;
  if (localRel.startsWith("/")) localRel = localRel.slice(1); // 去可能残留的前导斜杠
  if (localRel.startsWith("remote/")) localRel = localRel.slice(7); // remote/config/x -> config/x
  let localPath = path.normalize(path.join(RESOURCE_ROOT, localRel));
  if (!localPath.startsWith(path.normalize(RESOURCE_ROOT))) {
    return sendJson(res, 403, { error: "forbidden" });
  }
  if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
    const ext = path.extname(localPath).toLowerCase();
    const st = fs.statSync(localPath);
    const data = fs.readFileSync(localPath);
    return sendResourceBuffer(req, res, data, { contentType: MIME[ext] || "application/octet-stream", source: "local", ext, cacheKey: "local:" + localPath + ":" + st.size + ":" + st.mtimeMs });
  }
  // 本地未命中 -> 回源官方 CDN（用原始路径 p，保持客户端只连私服）
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    let upstream;
    try {
      upstream = await fetch(CDN_ORIGIN + p, { method: req.method === "HEAD" ? "HEAD" : "GET", redirect: "follow", signal: ctl.signal });
    } finally { clearTimeout(timer); }
    const buf = Buffer.from(await upstream.arrayBuffer());
    const ext = path.extname(p).toLowerCase();
    return sendResourceBuffer(req, res, buf, { status: upstream.status, contentType: MIME[ext] || upstream.headers.get("content-type") || "application/octet-stream", source: "cdn", ext, cacheKey: "cdn:" + p + ":" + buf.length });
  } catch (e) {
    log(`[cdn-origin-fail] ${p} 回源失败: ${String(e).slice(0, 160)}`);
    return sendJson(res, 404, { error: "resource not found locally and CDN unreachable", path: p, detail: String(e).slice(0, 120) });
  }
}

function createHttpHandler() {
  return (req, res) => { handleHttpRequest(req, res).catch((e) => { log("error", e); try { sendJson(res, 500, { error: String(e) }); } catch (_) {} }); };
}

module.exports = { createHttpHandler, RESOURCE_ROOT, CDN_ORIGIN };