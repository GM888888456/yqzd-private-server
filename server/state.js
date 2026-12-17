"use strict";
/**
 * 玩家状态 + 账号体系
 *  - RoleState：单角色的服务器权威状态（货币/背包/体力/首通/英雄），私服结算的真相源
 *  - AccountManager：账号密码注册/登录 + 可选绑定手机/邮箱 + 平台 token 映射（文件持久化）
 *
 * 货币映射（v3 实证）：gold<->10003 铜钱；diamond<->10004 黄金
 * 初始资源默认慷慨（私服全功能版），可经环境变量调整。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ITEM } = require("./game-logic");

const DATA_DIR = process.env.YQZD_DATA_DIR || path.join(__dirname, "..", "data");
const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const ROLE_SEQ_FILE = path.join(DATA_DIR, "role_seq.json");
const ROLES_FILE = path.join(DATA_DIR, "roles.json");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");

const START = {
  gold: parseInt(process.env.YQZD_START_GOLD || "100000000", 10),      // 1e8 铜钱
  diamond: parseInt(process.env.YQZD_START_DIAMOND || "100000000", 10), // 1e8 黄金
  energy: parseInt(process.env.YQZD_START_ENERGY || "100000000", 10),
  level: parseInt(process.env.YQZD_START_LEVEL || "1", 10),
};

function ensureDataDir() { try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {} }

// ---------------- RoleState ----------------
let roleSeq = 100000;
function loadRoleSeq() {
  try { const d = JSON.parse(fs.readFileSync(ROLE_SEQ_FILE, "utf8")); if (d.seq) roleSeq = d.seq; } catch (e) {}
}
function saveRoleSeq() {
  ensureDataDir();
  try { fs.writeFileSync(ROLE_SEQ_FILE, JSON.stringify({ seq: roleSeq })); } catch (e) {}
}
loadRoleSeq();

class RoleState {
  constructor(account, name) {
    this.id = ++roleSeq;
    this.uId = this.id;
    this.sId = 1;
    this.account = account;             // 关联账号名
    this.name = name || ("遗弃者" + this.id);
    this.level = START.level;
    this.exp = 0;
    this.fightPower = 1000;
    this.gold = START.gold;             // 10003 铜钱
    this.diamond = START.diamond;       // 10004 黄金
    this.energy = START.energy;
    this.bag = new Map();               // id -> {i,t,n}
    this.clearedStages = new Set();     // 首通记录
    this.hero = { id: 1, level: this.level, fightPower: this.fightPower };
    this.createdAt = Date.now();
  }

  // 货币/物品入账（gold/diamond 进标量，其余进 bag）
  addItem(id, n) {
    if (!(id > 0 && n > 0)) return;
    if (id === ITEM.GOLD) { this.gold += n; return; }
    if (id === ITEM.DIAMOND) { this.diamond += n; return; }
    const cur = this.bag.get(id);
    if (cur) cur.n += n; else this.bag.set(id, { i: id, t: 0, n });
  }
  getItemCount(id) {
    if (id === ITEM.GOLD) return this.gold;
    if (id === ITEM.DIAMOND) return this.diamond;
    const cur = this.bag.get(id);
    return cur ? cur.n : 0;
  }
  canAfford(id, n) { return this.getItemCount(id) >= n; }
  deduct(id, n) {
    if (id === ITEM.GOLD) this.gold = Math.max(0, this.gold - n);
    else if (id === ITEM.DIAMOND) this.diamond = Math.max(0, this.diamond - n);
    else {
      const cur = this.bag.get(id);
      if (cur) { cur.n = Math.max(0, cur.n - n); if (cur.n <= 0) this.bag.delete(id); }
    }
  }
  // 序列化为客户端 role（gs）所需字段子集
  toClientRole() {
    const bagObj = {};
    for (const [id, it] of this.bag) bagObj[String(id)] = { i: it.i, t: it.t, n: it.n };
    return {
      id: this.id, uId: this.uId, sId: this.sId, uKey: "",
      userInfo: { id: this.uId, name: this.name, headImg: "", level: this.level },
      loginPlatformType: "private",
      exp: this.exp, level: this.level,
      fightPower: this.fightPower, fightPowerMax: this.fightPower,
      bag: bagObj,
      gold: this.gold, diamond: this.diamond,
      chargeDiamond: 0, freeDiamond: this.diamond, chargeTotal: 0,
      energy: { energyValue: this.energy, dayBuyTimes: [], lastRecoveryTime: 0 },
      hero: { id: this.hero.id, level: this.hero.level, fightPower: this.hero.fightPower },
    };
  }
}

// ---------------- AccountManager ----------------
class AccountManager {
  constructor() {
    this.accounts = new Map(); // username -> {passwordHash, salt, phone, email, platformTokens:{}, roleIds:[]}
    this._load();
  }
  _load() {
    ensureDataDir();
    try {
      const d = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
      for (const [k, v] of Object.entries(d)) this.accounts.set(k, v);
    } catch (e) { /* 首次运行 */ }
  }
  _save() {
    ensureDataDir();
    const obj = {};
    for (const [k, v] of this.accounts) obj[k] = v;
    try { fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(obj, null, 1)); } catch (e) {}
  }
  _hash(password, salt) {
    return crypto.createHash("sha256").update(salt + ":" + password).digest("hex");
  }
  register(username, password) {
    username = String(username || "").trim();
    if (!username || !password) return { ok: false, error: "用户名或密码为空" };
    if (this.accounts.has(username)) return { ok: false, error: "账号已存在" };
    const salt = crypto.randomBytes(8).toString("hex");
    const acc = {
      passwordHash: this._hash(password, salt), salt,
      phone: null, email: null, platformTokens: {}, roleIds: [],
      createdAt: Date.now(),
    };
    this.accounts.set(username, acc);
    this._save();
    return { ok: true, account: acc, username };
  }
  verify(username, password) {
    const acc = this.accounts.get(String(username || "").trim());
    if (!acc) return { ok: false, error: "账号不存在" };
    if (acc.passwordHash !== this._hash(password, acc.salt)) return { ok: false, error: "密码错误" };
    return { ok: true, account: acc, username };
  }
  // 平台登录 token -> 账号（私服把平台登录映射到账号；无则建一个平台账号）
  mapPlatformToken(token, platform) {
    token = String(token || "");
    for (const [name, acc] of this.accounts) {
      if (acc.platformTokens && acc.platformTokens[token]) return { ok: true, account: acc, username: name };
    }
    // 自动建平台账号
    const uname = (platform || "plat") + "_" + token.slice(0, 12);
    if (!this.accounts.has(uname)) {
      const salt = crypto.randomBytes(8).toString("hex");
      this.accounts.set(uname, {
        passwordHash: this._hash(crypto.randomBytes(16).toString("hex"), salt), salt,
        phone: null, email: null, platformTokens: { [token]: true }, roleIds: [], createdAt: Date.now(),
      });
      this._save();
    }
    const acc = this.accounts.get(uname);
    acc.platformTokens[token] = true;
    this._save();
    return { ok: true, account: acc, username: uname };
  }
  bind(username, field, value) {
    const acc = this.accounts.get(String(username || "").trim());
    if (!acc) return { ok: false, error: "账号不存在" };
    if (field !== "phone" && field !== "email") return { ok: false, error: "仅支持 phone/email" };
    acc[field] = value;
    this._save();
    return { ok: true, account: acc };
  }
  // 用手机号/邮箱登录（绑定后可用）
  loginByIdentifier(identifier, password) {
    identifier = String(identifier || "").trim();
    for (const [name, acc] of this.accounts) {
      if (acc.phone === identifier || acc.email === identifier) return this.verify(name, password);
    }
    return this.verify(identifier, password);
  }
  get(username) { return this.accounts.get(String(username || "").trim()); }
}

const accountManager = new AccountManager();

// 会话：token(roleToken) -> {username, roleIds:[roleId]}；roleId -> RoleState
const sessions = new Map();   // roleToken -> session
const roles = new Map();      // roleId -> RoleState
const userRoles = new Map();  // username -> [roleId]

// ---- 持久化：角色、会话（原版本只保存账号表，重启会丢失角色进度）----
function atomicJsonWrite(file, value) {
  ensureDataDir();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    throw new Error("持久化文件读取失败，拒绝重置数据: " + file + ": " + e.message);
  }
}

function persistRoles() {
  const snapshot = {};
  for (const [id, role] of roles) {
    snapshot[String(id)] = {
      id: role.id, uId: role.uId, sId: role.sId, username: role.username,
      name: role.name, level: role.level, exp: role.exp, fightPower: role.fightPower,
      gold: role.gold, diamond: role.diamond, energy: role.energy,
      bag: [...role.bag.entries()], clearedStages: [...role.clearedStages],
      hero: role.hero, createdAt: role.createdAt,
    };
  }
  atomicJsonWrite(ROLES_FILE, snapshot);
}

function persistRole(role) {
  if (!role || !Number.isFinite(Number(role.id))) return;
  persistRoles();
}

function persistSessions() {
  const snapshot = {};
  for (const [token, session] of sessions) snapshot[token] = session;
  atomicJsonWrite(SESSIONS_FILE, snapshot);
}

function loadRoleStore() {
  const saved = readJsonIfExists(ROLES_FILE);
  if (saved === null) return;
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    throw new Error("角色快照格式错误，拒绝启动以保护已有数据: " + ROLES_FILE);
  }
  for (const rec of Object.values(saved)) {
      if (!rec || !Number.isFinite(Number(rec.id)) || !rec.username) continue;
      const role = Object.create(RoleState.prototype);
      Object.assign(role, rec);
      role.id = Number(rec.id);
      role.uId = Number(rec.uId || rec.id);
      role.sId = Number(rec.sId || 1);
      role.account = accountManager.get(rec.username) || null;
      role.username = rec.username;
      role.bag = new Map(Array.isArray(rec.bag) ? rec.bag : []);
      role.clearedStages = new Set(Array.isArray(rec.clearedStages) ? rec.clearedStages : []);
      role.hero = rec.hero || { id: 1, level: role.level || 1, fightPower: role.fightPower || 1000 };
      roles.set(role.id, role);
      const ids = userRoles.get(role.username) || [];
      if (!ids.includes(role.id)) ids.push(role.id);
      userRoles.set(role.username, ids);
      roleSeq = Math.max(roleSeq, role.id);
    }
    saveRoleSeq();
}

function loadSessions() {
  const saved = readJsonIfExists(SESSIONS_FILE);
  if (saved === null) return;
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    throw new Error("会话快照格式错误，拒绝启动以保护已有数据: " + SESSIONS_FILE);
  }
  for (const [token, session] of Object.entries(saved)) {
    if (session && session.username && Number.isFinite(Number(session.roleId))) {
      sessions.set(token, session);
    }
  }
}

loadRoleStore();
loadSessions();

function getOrCreateRole(username) {
  let ids = userRoles.get(username);
  if (!ids) { ids = []; userRoles.set(username, ids); }
  // 复用该账号已有角色
  for (const rid of ids) { const r = roles.get(rid); if (r) return r; }
  const acc = accountManager.get(username);
  const role = new RoleState(acc, acc && acc.roleNames ? acc.roleNames[0] : undefined);
  role.username = username;
  saveRoleSeq();
  roles.set(role.id, role);
  ids.push(role.id);
  if (acc) { acc.roleIds = ids; accountManager._save(); }
  persistRole(role);
  return role;
}

function createSession(username) {
  const roleToken = "pvt_" + crypto.randomBytes(12).toString("hex");
  const role = getOrCreateRole(username);
  const session = { roleToken, username, roleId: role.id, createdAt: Date.now() };
  sessions.set(roleToken, session);
  persistSessions();
  return { roleToken, session, role };
}

function getSessionByToken(token) { return sessions.get(String(token || "")); }
function getRoleById(id) { return roles.get(id); }

// ---------------- 会话失效（logout，phase23b 必修缺口 #1） ----------------
/**
 * 按 roleToken 失效会话：从 sessions Map 删除并原子落盘 sessions.json。
 * 同一 session 对象的别名 token 一并删除（index.js WS onConnect 会把客户端
 * token 绑定为别名 sessions.set(aliasToken, session)，只删主 token 会留别名）。
 * 返回删除的 token 数（0=未命中；logout 幂等语义，调用方不报错）。
 * 数据保护：仅删会话，不动 accounts/roles（角色存档零影响）。
 */
function deleteSessionByToken(token) {
  const t = String(token || "");
  if (!t) return 0;
  const session = sessions.get(t);
  if (!session) return 0;
  let removed = 0;
  for (const [tok, s] of sessions) {
    if (s === session) { sessions.delete(tok); removed += 1; }
  }
  persistSessions();
  return removed;
}

/**
 * 按账号删除其全部会话（logout 用户名+密码路径）。返回删除的 token 数。
 * 密码校验由调用方（http-server.js handleLogoutRequest）完成，防止仅凭
 * username 的未授权登出。
 */
function deleteSessionsByUsername(username) {
  const u = String(username || "");
  if (!u) return 0;
  let removed = 0;
  for (const [tok, s] of sessions) {
    if (s && s.username === u) { sessions.delete(tok); removed += 1; }
  }
  if (removed > 0) persistSessions();
  return removed;
}

module.exports = {
  RoleState, AccountManager, accountManager,
  createSession, getSessionByToken, getRoleById, getOrCreateRole,
  deleteSessionByToken, deleteSessionsByUsername,
  roles, sessions, userRoles, START, DATA_DIR,
  persistRole, persistRoles, persistSessions, saveRoleSeq,
};