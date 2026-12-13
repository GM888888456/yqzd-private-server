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
const { accountManager, createSession } = require("./state");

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
 *   1) 请求体直接 JSON（明文 JSON 登录）
 *   2) JSON 里疑似 base64 密文段（data/encryptData/content/params/cipher/encryptUserInfo）-> RSA 私钥解密 -> JSON
 *   3) 请求体整体就是 RSA 密文（2048bit -> 256B 二进制）-> 解密 -> JSON
 * 全部失败 -> null（调用方回退匿名/设备身份）。
 */
function extractUcenterIdentity(rawBody) {
  if (!rawBody || !rawBody.length) return null;
  // 1) 明文 JSON
  let direct = tryIdentityFromText(rawBody.toString("utf8"));
  if (direct) return direct;
  // 2) JSON 包密文
  try {
    const outer = JSON.parse(rawBody.toString("utf8"));
    for (const k of ["data", "encryptData", "encryptUserInfo", "content", "params", "cipher", "encryptedData", "sign"]) {
      const v = outer && outer[k];
      if (typeof v === "string" && B64_RE.test(v.replace(/\s+/g, ""))) {
        let b64 = v.replace(/\s+/g, "");
        try {
          const dec = rsaDecryptSafe(Buffer.from(b64, "base64"));
          const inner = tryIdentityFromText(dec);
          if (inner) return inner;
          if (dec && dec.length > 2 && dec[0] !== "{") { /* 解出但非 JSON，继续 */ }
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* 外层非 JSON */ }
  // 3) 整体 RSA 密文
  const dec = rsaDecryptSafe(rawBody);
  if (dec) {
    const inner = tryIdentityFromText(dec);
    if (inner) return inner;
  }
  return null;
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
  if (!identity) identity = "ucenter_anon_" + crypto.randomBytes(6).toString("hex");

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
  const body = {
    meta: { errCode: 0, errMsg: "success" },
    code: 0,
    message: "success",
    data: {
      keyId: kmsKey.keyId,
      algorithm: "RSA",
      keyType: "RSA",
      publicKey: kmsKey.publicB64,
      publicKeyPem: kmsKey.publicPem,
      rsaPublicKey: kmsKey.publicB64,
      pubKey: kmsKey.publicB64,
      key: kmsKey.publicB64,
    },
  };
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Content-Length": buf.length,
    "Access-Control-Allow-Origin": "*",
    "X-Proxy-Source": "platform-auth-kms",
  });
  log(`kms public key -> RSA-2048 b64=${kmsKey.publicB64.length}chars`);
  res.end(buf);
}

module.exports = {
  handleUcenterRequest,
  handleKmsPublic,
  platformFallbackEnvelope,
  KMS_PUBLIC_B64: kmsKey.publicB64,
  KMS_KEY_FILE,
};