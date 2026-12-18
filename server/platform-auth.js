"use strict";
/**
 * 平台/HSDK 认证实现（私服自有，免回源）——build9+ 登录认证走私服的核心
 *
 * 背景（docs/LOGIN_AUTH_ANALYSIS.md）：
 *   - 客户端 URL 层已全 patch 到私服（31 处），但私服平台代理此前只「回源官方 + 兜底
 *     {code:0,result:{},data:{}} 空数据」——官方 ucenter 已死 404，客户端拿不到
 *     token，登录链路断在认证实现层。
 *   - 客户端期望信封（AppSDK 反汇编实锤）：{meta:{errCode,errMsg}, data:{…}}，
 *     errCode selector @0x119457b；官方 ucenter 根路径 pong 即此信封。
 *   - 客户端解析的 JSON key（AppSDK __cstring 实锤）：
 *     accessToken @0x11c211a/0x12d52b6、token @0x130c66f、userInfo @0x130cbc4、
 *     platformId @0x130c5fe；RSA 加密 bu_rsaEncryptWithString:publicKeyBase64:
 *     @0x122d1bf（公钥为 base64 SPKI，无 PEM 头也可）。
 *   - 客户端运行时拼 ucenter path（二进制无 "/v1/account/login" 整串）：
 *     实测真机请求 POST /ucenter-app-server/v1/account/login（server.log 20:59/21:24）；
 *     另有 /api/v1/login/verify/code、/api/v3/appLoginSwitch/icp、/api/v1/account/bind/try。
 *
 * 本模块实现：
 *   1. /ucenter-app-server/*  —— 回 token 信封：
 *      {meta:{errCode:0,errMsg:"success"}, code:0, message:"success",
 *       data:{token, accessToken, platformId, encryptUserInfo, userInfo{…}}}
 *      token 复用 accountManager.mapPlatformToken + createSession（与 /login/authuser 同款映射）。
 *      凭证尽力解析（JSON / RSA 私钥解密，KMS 公钥即本模块生成的私钥对应公钥），
 *      解析不出身份则按设备头/匿名建平台账号——保证官方 HSDK 登录界面走完全链路。
 *   2. /kms-server/api/v1/key/public —— 回私服自己的 RSA 公钥（2048 位，持久化于
 *      data/kms_keypair.json；不再透传官方「参数错误」）。客户端用它加密凭证，
 *      私服持私钥可解密（best-effort），即使不解密也直接发 token。
 *   3. platformFallbackEnvelope() —— 平台路径兜底信封（超集：code/result/data +
 *      meta.errCode），同时满足「BTRequestManager 看 code」与「AppSDK 看 meta.errCode」两种解析。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { accountManager, createSession, deleteSessionByToken } = require("./state");

const DATA_DIR = process.env.YQZD_DATA_DIR || path.join(__dirname, "..", "data");
const KMS_KEY_FILE = path.join(DATA_DIR, "kms_keypair.json");

function log(...a) { console.log(new Date().toISOString(), "[platform-auth]", ...a); }

// ---------------- KMS RSA 密钥对（持久化，重启不变） ----------------
function loadOrCreateKeyPair() {
  try {
    const d = JSON.parse(fs.readFileSync(KMS_KEY_FILE, "utf8"));
    if (d && d.privatePem && d.publicPem) {
      return {
        privatePem: d.privatePem,
        publicPem: d.publicPem,
        publicB64: String(d.publicB64 || "").replace(/\s+/g, "") ||
          d.publicPem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, ""),
        keyId: d.keyId || "pvt-kms-1",
      };
    }
  } catch (e) { /* 首次运行/损坏 -> 重新生成 */ }
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const publicDerB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const rec = {
    keyId: "pvt-kms-1",
    algorithm: "RSA-2048",
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicPem,
    publicB64: publicDerB64,
    createdAt: Date.now(),
  };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KMS_KEY_FILE, JSON.stringify(rec, null, 1), { mode: 0o600 });
  } catch (e) { log("keypair persist fail:", String(e).slice(0, 120)); }
  log(`generated RSA-2048 keypair -> ${KMS_KEY_FILE}`);
  return rec;
}
const kmsKey = loadOrCreateKeyPair();

/** RSA 私钥解密（PKCS#1 v1.5，iOS 默认填充）；失败返回 null，绝不抛 */
function rsaDecryptSafe(buf) {
  try {
    if (!buf || !buf.length) return null;
    const out = crypto.privateDecrypt(
      { key: kmsKey.privatePem, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.isBuffer(buf) ? buf : Buffer.from(buf),
    );
    return out.toString("utf8");
  } catch (e) { return null; }
}

// ---------------- 平台兜底信封（超集） ----------------
/**
 * 同时兼容两种客户端解析：
 *   - BTRequestManager/游戏侧：HTTP 200 + code==0（build8 弹窗链修复沿用）
 *   - AppSDK/HSDK：meta.errCode==0 + data（LOGIN_AUTH_ANALYSIS §2.3）
 * data 为空对象——纯「此路不通但别弹窗」语义；真认证走 ucenter/kms 专用端点。
 */
function platformFallbackEnvelope() {
  return { code: 0, result: {}, data: {}, meta: { errCode: 0, errMsg: "success" }, message: "success" };
}

// ---------------- 身份提取（ucenter 请求体，best-effort） ----------------
const B64_RE = /^[A-Za-z0-9+/\n\r-_]{16,}={0,2}$/;
const ID_KEYS = ["platformId", "platformid", "uid", "uId", "uniqueId", "accountId", "accountNum",
  "token", "accessToken", "phone", "phoneNumber", "mobile", "openid", "openId", "unionId", "userId"];

function tryIdentityFromText(text) {
  if (!text) return null;
  try {
    const o = JSON.parse(text);
    if (o && typeof o === "object") return o;
  } catch (e) { /* 非 JSON */ }
  return null;
}

/**
 * 从 ucenter 登录请求体提取身份对象。依次尝试：
 *   1) 请求体直接 JSON（明文 JSON 登录）——命中后先 pickIdentityString：
 *      取到身份键才直接返回；为空（如 {"data":"<base64密文>"}）继续第 2 级
 *      字段解密，外层对象降为最后兜底。
 *      （phase23b 必修缺口 #2：旧实现 JSON.parse 成功即 return 外层对象，
 *       第 2 级字段解密成为死代码——第 1 级已拦截全部合法 JSON，第 2 级
 *       JSON.parse 必然同样失败；{"data":b64} 实测短路落匿名
 *       ucenter_anon_*，官方 HSDK UI 加密凭证路径身份不稳定。）
 *   2) JSON 里疑似 base64 密文段（data/encryptData/content/params/cipher/encryptUserInfo）
 *      -> RSA 私钥解密 -> JSON（解密对象同样须含身份键才返回，防第 2 级同型短路）
 *   3) 请求体整体就是 RSA 密文（2048bit -> 256B 二进制）-> 解密 -> JSON
 *   4) 兜底：第 1 级外层 JSON 对象（无身份键也保留 platform/channel 可提取性）
 * 全部失败 -> null（调用方回退匿名/设备身份）。
 */
function extractUcenterIdentity(rawBody) {
  if (!rawBody || !rawBody.length) return null;
  const text = rawBody.toString("utf8");
  // 1) 明文 JSON（命中且含身份键才直接返回）
  const direct = tryIdentityFromText(text);
  if (direct && pickIdentityString(direct)) return direct;
  // 2) JSON 包密文（第 1 级无身份键时在此继续解密，不再短路）
  if (direct) {
    for (const k of ["data", "encryptData", "encryptUserInfo", "content", "params", "cipher", "encryptedData", "sign"]) {
      const v = direct[k];
      if (typeof v === "string" && B64_RE.test(v.replace(/\s+/g, ""))) {
        const b64 = v.replace(/\s+/g, "");
        try {
          const dec = rsaDecryptSafe(Buffer.from(b64, "base64"));
          const inner = tryIdentityFromText(dec);
          if (inner && pickIdentityString(inner)) return inner;
        } catch (e) { /* ignore */ }
      }
    }
  }
  // 3) 整体 RSA 密文
  const dec = rsaDecryptSafe(rawBody);
  if (dec) {
    const inner = tryIdentityFromText(dec);
    if (inner && pickIdentityString(inner)) return inner;
  }
  // 4) 兜底：外层 JSON 对象（可能无身份键，但保留 platform/channel 字段）
  return direct;
}

function pickIdentityString(obj) {
  if (!obj || typeof obj !== "object") return null;
  for (const k of ID_KEYS) {
    const v = obj[k];
    if (v !== undefined && v !== null && String(v).length > 0) return String(v);
  }
  return null;
}

// ---------------- ucenter 认证端点 ----------------
/**
 * POST/GET /ucenter-app-server/*（account/login、login/verify/code、appLoginSwitch、bind/try…）
 * 一律回 token 信封。token 映射与 /login/authuser 同款（mapPlatformToken + createSession）。
 */
async function handleUcenterRequest(req, res, pathname, query) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);

  // phase23b 必修缺口 #1（防御）：ucenter logout path 不再签发新 token。
  // 旧逻辑对 /ucenter-app-server/* 任意 path 一律回 token 信封（含 logout）
  // -> 退出登录反而新建会话（sessions.json 只增不删的另一面）。
  // 此处：识别到的会话失效（best-effort：query/body 的 roleToken/token/accessToken，
  // 解不出则幂等 ok 不建会话），回超集成功信封；X-Proxy-Source 与登录路径区分。
  if (/logout/i.test(pathname)) {
    let token = "";
    try {
      const q = new URLSearchParams(query || "");
      token = String(q.get("roleToken") || q.get("token") || q.get("accessToken") || "").trim();
    } catch (e) { /* query 解析失败 -> 继续 body */ }
    if (!token) {
      try {
        const o = JSON.parse(raw.toString("utf8") || "{}");
        token = String((o && (o.roleToken || o.token || o.accessToken)) || "").trim();
      } catch (e) { /* 非 JSON 体 -> 无 token，幂等 ok */ }
    }
    const removed = token ? deleteSessionByToken(token) : 0;
    const body = {
      meta: { errCode: 0, errMsg: "success" },
      code: 0,
      message: "success",
      data: { ok: true, loggedOut: removed },
    };
    const buf = Buffer.from(JSON.stringify(body));
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": buf.length,
      "Access-Control-Allow-Origin": "*",
      "X-Proxy-Source": "platform-auth-ucenter-logout",
    });
    log(`ucenter logout ${req.method} ${pathname} removed=${removed}`);
    res.end(buf);
    return;
  }

  // FIX(C1/阶段四): query 优先提取身份。build13/14 cave 登录按钮（tools/patch_build13.py
  // L96/L228 fmtu）发 GET /ucenter-app-server/v1/account/login?accountNum=<账号>&password=<密码>
  // ——凭证在 query string；旧实现 handleUcenterRequest 的 query 参数传入但从未使用，
  // 身份只从 body 提取 -> GET body=0B 直接落随机 ucenter_anon_<hex>（curl 实锤复现：
  // 输入 accountNum=testcave 输出 platformId="ucenter_anon_7840f7a6fc41"，账号密码被完全
  // 丢弃，每次登录新建随机匿名账号+新角色，角色永不复用）。
  // 提取顺序：query（cave/运行时拼 path 的 GET 接口）-> body 三级提取 -> 设备头 -> 随机匿名。
  // 注意：password 不作身份键、不入日志。
  let idObj = null;
  let identity = "";
  let idSrc = "anon";
  const QUERY_ID_KEYS = ["accountNum", "username", "account", "phone", "phoneNumber", "mobile",
    "uid", "uId", "userId", "token", "accessToken", "platformId", "openid", "openId"];
  try {
    const q = new URLSearchParams(query || "");
    for (const k of QUERY_ID_KEYS) {
      const v = q.get(k);
      if (v && v.length > 0) { identity = v; idSrc = "query:" + k; break; }
    }
  } catch (e) { /* query 解析失败 -> 继续 body 提取 */ }
  if (!identity) {
    idObj = extractUcenterIdentity(raw);
    identity = pickIdentityString(idObj) || "";
    if (identity) idSrc = "body";
  }
  // 设备头兜底（idfa/deviceToken 等，大小写不敏感）
  if (!identity) {
    const hdr = req.headers || {};
    for (const k of Object.keys(hdr)) {
      if (/^(x-)?(device|idfa|idfv|client)/i.test(k) && hdr[k] && String(hdr[k]).length > 4) {
        identity = String(hdr[k]); idSrc = "header"; break;
      }
    }
  }
  // 官方注册机字段：accountNum / registerName / phoneNum（注册用），或 password。
  // 若请求显式携带账号字段，优先作为稳定身份键（保证同账号同角色，不再随机匿名）。
  const ACCOUNT_ID_KEYS = ["accountNum", "registerName", "phoneNum", "username", "account"];
  try {
    const q2 = new URLSearchParams(query || "");
    const bo = (() => { try { return JSON.parse(raw.toString("utf8") || "{}"); } catch (e) { return null; } })();
    for (const k of ACCOUNT_ID_KEYS) {
      let v = q2.get(k) || (bo && (bo[k] || (bo.account && bo.account[k]))) || "";
      v = String(v || "").trim();
      if (v) { identity = v; idSrc = "account:" + k; break; }
    }
  } catch (e) { /* ignore */ }

  if (!identity) identity = "ucenter_anon_" + crypto.randomBytes(6).toString("hex");

  // 统一账号密码机制：ucenter 登录若携带账号+密码 -> 未注册自动注册、已注册校验密码。
  const qPass = new URLSearchParams(query || "").get("password") || "";
  let boPass = "";
  try { const o = JSON.parse(raw.toString("utf8") || "{}"); boPass = String((o && o.password) || ""); } catch (e) {}
  const password = String(qPass || boPass || "");
  if (idSrc.startsWith("account:") && password) {
    const exists = !!accountManager.get(identity);
    if (!exists) {
      const reg = accountManager.register(identity, password);
      if (!reg.ok) {
        const buf = Buffer.from(JSON.stringify({ meta: { errCode: 40001, errMsg: reg.error }, code: 40001, message: reg.error, data: null }));
        res.writeHead(400, { "Content-Type": "application/json", "Content-Length": buf.length });
        log(`ucenter auto-register FAIL ${identity}: ${reg.error}`); return res.end(buf);
      }
      log(`ucenter auto-register ${identity} -> 新账号`);
    } else {
      const v = accountManager.verify(identity, password);
      if (!v.ok) {
        const buf = Buffer.from(JSON.stringify({ meta: { errCode: 40101, errMsg: "密码错误" }, code: 40101, message: "密码错误", data: null }));
        res.writeHead(401, { "Content-Type": "application/json", "Content-Length": buf.length });
        log(`ucenter login FAIL ${identity}: 密码错误`); return res.end(buf);
      }
    }
  }

  // 强制注册模式（YQZD_REQUIRE_REGISTER=1）：匿名兜底不再自动建号，
  // 回 40101 让客户端走注册流程（/enroll 页或账号密码登录）。
  if (idSrc === "anon" && process.env.YQZD_REQUIRE_REGISTER === "1") {
    const body = {
      meta: { errCode: 40101, errMsg: "registration required" },
      code: 40101, message: "registration required",
      data: null, result: {},
    };
    const buf = Buffer.from(JSON.stringify(body));
    res.writeHead(401, {
      "Content-Type": "application/json",
      "Content-Length": buf.length,
      "Access-Control-Allow-Origin": "*",
      "X-Proxy-Source": "platform-auth-ucenter-require-register",
    });
    log(`ucenter require-register: anonymous ${req.method} ${pathname} -> 40101`);
    res.end(buf);
    return;
  }

  const platform = (idObj && (idObj.platform || idObj.channel || idObj.sdk_channel)) || "ucenter";
  const mapRes = accountManager.mapPlatformToken(identity, platform);
  const username = mapRes.username;
  const { roleToken, role } = createSession(username);
  const uId = role.uId;

  const userInfo = {
    id: uId, uId, uid: uId,
    name: role.name, level: role.level, headImg: "",
    isExist: true, currentUniqueId: identity,
    platformId: identity,
    loginPlatformType: "private",
  };
  const data = {
    token: roleToken,
    accessToken: roleToken,
    platformToken: roleToken,
    roleToken,
    platformId: identity,
    uid: uId, uId,
    accountId: username,
    isExist: true,
    encryptUserInfo: { encryptCombUser: "pvt_fake_comb", platformId: identity },
    userInfo,
    // 登录开关类接口（appLoginSwitch/icp）的宽松字段：客户端若读开关，给「全开」
    switchStatus: 1, enabled: true, open: true,
    gameId: "", packageName: "com.hortor.yqzd.pvt",
  };
  const body = {
    meta: { errCode: 0, errMsg: "success" },
    code: 0,
    message: "success",
    data,
    // Superset: some client response parsers read business fields from `result`
    // instead of `data`. Mirror the payload so either path resolves.
    result: data,
  };
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": buf.length,
    "Access-Control-Allow-Origin": "*",
    "X-Proxy-Source": "platform-auth-ucenter",
  });
  log(`ucenter ${req.method} ${pathname} body=${raw.length}B src=${idSrc} identity=${identity.slice(0, 24)} user=${username} -> token=${roleToken.slice(0, 12)} roleId=${role.id}`);
  res.end(buf);
}

// ---------------- KMS 公钥端点 ----------------
/**
 * GET /kms-server/api/v1/key/public -> 私服自己的 RSA 公钥。
 * data 内多别名字段（publicKey/publicKeyPem/key/rsaPublicKey/pubKey），
 * 客户端无论读哪个 key 名都能拿到；公钥为 base64 SPKI（bu_rsaEncryptWithString:publicKeyBase64: 同款）。
 */
function handleKmsPublic(req, res) {
  const b64 = kmsKey.publicB64;
  const kmsData = {
    keyId: kmsKey.keyId,
    algorithm: "RSA",
    keyType: "RSA",
    // Superset aliases: the client reads the RSA public key from whichever
    // JSON field getCryptParams selects (publicKey / cryptKey / encryptKey /
    // key / public_key / rsaPublicKey). Providing all guarantees the value
    // is found regardless of the exact selector used by this SDK build.
    publicKey: b64,
    publicKeyPem: kmsKey.publicPem,
    publicKeyBase64: b64,
    cryptKey: b64,
    encryptKey: b64,
    public_key: b64,
    rsaPublicKey: b64,
    pubKey: b64,
    key: b64,
  };
  const body = {
    meta: { errCode: 0, errMsg: "success" },
    code: 0,
    message: "success",
    data: kmsData,
    result: kmsData,
  };
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": buf.length,
    "Access-Control-Allow-Origin": "*",
    "X-Proxy-Source": "platform-auth-kms",
  });
  log(`kms public key -> RSA-2048 b64=${b64.length}chars`);
  res.end(buf);
}

module.exports = {
  handleUcenterRequest,
  handleKmsPublic,
  platformFallbackEnvelope,
  KMS_PUBLIC_B64: kmsKey.publicB64,
  KMS_KEY_FILE,
};