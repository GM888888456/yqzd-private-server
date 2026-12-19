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
  // 体力上限 = ConstantCfg.strengthMax(60)：新角色从满体力起步，保留正常消耗/恢复的游玩性。
  energy: parseInt(process.env.YQZD_START_ENERGY || "60", 10),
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
    // 关卡进度（对齐客户端 GDStage/GDLevelStage）：clearId=已通关最大章节 stageId，
    // stageWave: Map<stageId,{pass,reward}> 记录每章已通过的最大波次。
    this.stage = { levelStage: { clearId: 0, passId: 0, waveId: 0, lastBattleId: 0, recordId: 0, stageWave: new Map() } };
    // 鬼仆（对齐客户端 GDPet）：initPet=已选初始鬼仆 cfgId；bag=拥有的鬼仆列表
    this.pet = { initPet: 0, bag: [], bagId: 0, fightId: 0, formation: { pets: [] } };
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
    const ls = (this.stage && this.stage.levelStage) || {};
    const petState = this.pet || { initPet: 0, bag: [], bagId: 0, fightId: 0, formation: { pets: [] } };
    // 完整对齐客户端 GDRole 全部字段（缺失字段会让客户端各处读 undefined 报错）。
    return {
      id: this.id, uId: this.uId, sId: this.sId, uKey: "",
      userInfo: { id: this.uId, name: this.name, headImg: "", level: this.level },
      loginPlatformType: "private",
      exp: this.exp, level: this.level,
      fightPower: this.fightPower, fightPowerMax: this.fightPower,
      bag: bagObj,
      gold: this.gold, diamond: this.diamond,
      chargeDiamond: 0, freeDiamond: this.diamond, chargeTotal: 0,
      attrLevel: {}, attrCard: { shopLevel: 0, attrSkill: {}, cardLevel: {}, cardShard: {}, record: {}, times: 0, timesTotal: 0, spTimesTotal: 0, spCards: [] },
      energy: { energyValue: this.energy, dayBuyTimes: [], lastRecoveryTime: 0 },
      tasks: { mainTaskId: 0, workingTask: {}, finishTasks: [] },
      achievement: { cProcess: {}, scores: {}, tasks: {} },
      unlockModuleIds: [],
      recycle: {},
      stage: {
        levelStage: { clearId: ls.clearId || 0, passId: ls.passId || 0, waveId: ls.waveId || 0, lastBattleId: 0, recordId: 0 },
        challengeStage: { battleCnt: 0, lastBattleId: 0, passId: 0, recRewardId: 0, jumpStep: 0 },
        fivePrison: { battleCnt: 0, lastBattleId: 0, passId: 0, recRewardId: 0, jumpStep: 0 },
        activityStage: {}, dayGoldStage: 0, seasonStageMap: {},
      },
      skill: {
        cardSkillLevel: {}, activeSkill: {}, trainSkillLevel: {}, epicSkillLevel: {},
        equipSkill: {}, equipPlanId: 0, equipSkillPlan: {}, planId: 0, planSkill: {},
        score: 0, combine: {}, epicAwakening: {}, planName: {},
      },
      recruit: { items: {}, score: 0, createTime: 0 },
      guide: 0,
      // 充值相关全部归零/关闭（私服无支付通道）
      shop: { firstCharge: 0, limitTypeCount: [], chargeCard: {}, buySaleGiftTime: {}, blackMarket: {}, totalChargeAmount: {}, totalChargeClaimed: {}, redeemLimit: {}, chargeTotal: 0, chargeRewardState: 0, dayCharge: 0, lastTime: 0, shopRefreshTime: 0 },
      douShop: { firstCharge: 0, purchaseMap: {}, chargeTotal: 0, dayCharge: 0, lastTime: 0 },
      simulationPay: { chargeTotal: 0, purchaseMap: {} },
      activity: {
        sign: {}, battlePass: {}, worldBoss: {}, activityBoss: {}, process: {}, lottery: {},
        weekStage: {}, wheel: {}, main: {}, roll: {}, specialPack: {}, weeklyRound: {},
        round: {}, drop: {}, rougeLike: {}, spurtMeet: {}, goldStage: {}, prayer: {},
        petVote: {}, energyFund: {}, endRemind: {}, updateTime: 0,
      },
      reward: { times: {}, array: {}, lastRewardTime: 0 },
      hero: { id: this.hero.id, level: this.hero.level, attribute: {}, fightPower: this.hero.fightPower, pillEatNum: {}, pillEatTime: {} },
      fashion: { onUse: {}, onShow: {}, level: {}, attrSkill: {} },
      hangUp: { lastRewardTime: 0, adSweepTime: 0, sweepNum: 0, rewardItems: {} },
      book: { state: {} },
      pet: {
        initPet: petState.initPet || 0,
        bag: petState.bag || [],
        bagId: petState.bagId || 0,
        fightId: petState.fightId || 0,
        petBox: {}, petSkin: {}, buyBoxNum: 0, diamondBorn: 0,
        borrowPet: {}, borrowNum: 0,
        formation: petState.formation || { pets: [] },
        petBoxExtra: {}, bornList: [], petCollect: {}, skinCollect: {},
        borrowPetMap: {}, borrowNumMap: {}, symbiosis: { lv: 0, formation: {}, symbiosisPets: {} },
      },
      desire: { itemLog: {}, bag: {}, bagId: 0, plan: {}, planOnUsed: 0, composeCnt: 0, cardGame: {}, cardGameCnt: 0, cardGameGuarantyCnt: 0, planName: {} },
      legion: { joinNum: 0, legionId: 0, legionName: "", contrib: 0, curContrib: 0, contribDay: 0, leaveNum: 0, leaveTime: 0, signInTime: 0, joinTime: 0, salary: {}, meal: {}, danRec: 0, bfId: "", groupBuyingBargainNum: 0, groupBuyingBuyNum: 0 },
      legionWar: { warId: 0, bonusNumDay: 0, battleNumDay: 0, scoreMax: 0, scoreRewardRec: 0, rankRewardRec: 0, resultRewardRec: 0 },
      legionShipping: { times: 0, state: 0, scoreMax: 0, awards: {} },
      legionPackageNum: {}, legionPackageItemNum: {},
      vIPState: {},
      head: { active: {}, activeTime: {}, useIcon: [] },
      mine: { siteTime: {}, siteStartTime: {}, members: {}, stageId: 0, digLevel: 0, quickDigDay: 0, quickDigVipDay: 0, digNum: 0, digBaseNum: [], helpNumDay: 0, siteHelpNumDay: 0, battleNumDay: 0, robBattleId: 0, robNum: 0, robedFighterId: 0, robedBattleTime: 0, helper: {}, steal: {}, lastStolenTime: 0 },
      artifactMine: { siteTime: {}, siteStartTime: {}, members: {}, stageId: 0, digLevel: 0, quickDigDay: 0, quickDigVipDay: 0, digNum: 0, helpNumDay: 0, siteHelpNumDay: 0, battleNumDay: 0, digGuaranteed: {}, robBattleId: 0, robNum: 0, robedFighterId: 0, robedBattleTime: 0, helper: {}, steal: {}, lastStolenTime: 0 },
      subdue: { configId: 0, currentBuffId: 0, point: 0, advMaxWave: 0, debuff: {}, pointReward: {}, advancedBattleOpen: false, startTime: 0, endTime: 0, maxPoints: 0 },
      equipment: { slot: {}, bag: {}, suit: {}, plan: {}, usePlan: 0, level: {}, upgradeFail: {} },
      pushGift: { gift: {}, pushTime: {}, dayCount: 0, buy: {} },
      dailyPayment: { dayTime: 0, lResetTime: 0, tiers: {} },
      dailyReward: { reward: {}, lastClaimTime: 0 },
      redeemRecord: {},
      redEnvelope: { recNum: {} },
      team: {},
      treasure: { curId: 0, costEnergy: 0, energy: 0, ticket: 0, recoveryAt: 0, group: {}, curRatio: 0, lastAction: 0, penaltyItems: {} },
      arena: { dayBattleNum: 0, dayRefreshNum: 0, robotList: [], lastRefreshTime: 0, maxRank: 0, weekRank: 0, planConf: {}, weekId: 0, score: 0, curRank: 0, opponentMap: {}, battleLog: [], daySTime: 0, weekSTime: 0 },
      season: { seasonId: 0, hisWarMap: {}, planConf: {}, enterMapId: "", guest: false, flagId: 0 },
      styxTeam: { teams: {}, seasonHis: {} },
      roleBase: { level: 0, skin: 0, collect: 0, skinLevel: {}, skill: {} },
      battlePlanConf: {},
      auction: { buyTimes: {} },
      royalBattle: { seasonId: 0, reissueFlag: false, rated: false, hiddenScore: 0, score: 0, maxScore: 0, randReward: {}, battleTimes: 0 },
      crossArena: { tier: 0, maxTier: 0, lastTier: 0, tierReward: {}, ticket: 0, dayBuyNum: 0, round: {}, preSignUpAt: 0, tierDecayRoundId: 0, joinNum: 0, promotionBlock: 0 },
      magic: { refineLevel: 0, refineExp: 0, onUsePlan: 0, onUseMagic: 0, collectionLevel: 0, refineCount: 0, refineConsume: {}, plan: {}, magicWeapon: {}, gemstone: {}, skin: {} },
      globalSeason: { id: 0, state: 0 },
      seasonGrowth: { flagLevel: 0, flagSkillLv: {}, modulePower: 0, maxModulePower: 0 },
      exchange: {}, retainExchange: {}, adCallBack: {}, retainAd: {}, reviveNum: {}, mergeReward: {}, inviter: {}, inviteCode: {},
      stats: { useItem: {}, fixRecord: {}, dayItemAdd: {}, statistics: {}, battleVerify: {}, mainTheme: {} },
      penalty: { endTime: 0, version: 0 },
      walkIn: { seasonId: 0, crossId: 0 },
      fashionSuit: { level: {}, show: {}, attrSkill: {} },
      createAt: this.createdAt || 0, loginAt: 0, loginOutAt: 0, crossDayAt: 0,
    };
  }

  // 客户端 GDStage 结构（只序列化 levelStage；其余字段由客户端默认值补全）。
  _clientStage() {
    const ls = (this.stage && this.stage.levelStage) || {};
    const wave = {};
    if (ls.stageWave && typeof ls.stageWave.forEach === "function") {
      ls.stageWave.forEach((v, k) => { wave[String(k)] = { pass: (v && v.pass) || 0, reward: (v && v.reward) || 0 }; });
    } else if (ls.stageWave && typeof ls.stageWave === "object") {
      for (const k of Object.keys(ls.stageWave)) { const v = ls.stageWave[k] || {}; wave[String(k)] = { pass: v.pass || 0, reward: v.reward || 0 }; }
    }
    // 注意：不下发 stageWave。客户端 GDLevelStage.stageWave 是 Map，o4e typed setValue
    // 对 object -> Map 的转换不可靠（传 {} 会让 forEach 崩）；保持客户端默认 new Map()，
    // 进度完全由 clearId 决定（getMaxWawe() = getById(clearId).phase 最后一波）。
    return { levelStage: {
      clearId: ls.clearId || 0, passId: ls.passId || 0, waveId: ls.waveId || 0,
      lastBattleId: ls.lastBattleId || 0, recordId: ls.recordId || 0,
    } };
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
  // 新账号使用 pbkdf2-sha256（同步、抗暴力），旧账号保留 sha256 并在登录成功后升级。
  _hashPbkdf2(password, salt) {
    return crypto.pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("hex");
  }
  _validName(username) { return /^[A-Za-z0-9_-]{4,32}$/.test(username); }
  register(username, password) {
    username = String(username || "").trim();
    password = String(password || "");
    if (!username || !password) return { ok: false, error: "用户名或密码为空" };
    if (!this._validName(username)) return { ok: false, error: "账号须为4-32位字母、数字、_或-" };
    if (password.length < 6 || password.length > 64) return { ok: false, error: "密码须为6-64位" };
    if (this.accounts.has(username)) return { ok: false, error: "账号已存在" };
    const salt = crypto.randomBytes(16).toString("hex");
    const acc = {
      passwordAlgo: "pbkdf2", passwordHash: this._hashPbkdf2(password, salt), salt,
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
    const password2 = String(password || "");
    let ok = false;
    if (acc.passwordAlgo === "pbkdf2") {
      const calc = Buffer.from(this._hashPbkdf2(password2, acc.salt), "hex");
      const stored = Buffer.from(acc.passwordHash, "hex");
      ok = calc.length === stored.length && crypto.timingSafeEqual(calc, stored);
    } else {
      // 旧 sha256 记录
      ok = acc.passwordHash === this._hash(password2, acc.salt);
      if (ok) {
        // 登录成功 -> 透明升级为 pbkdf2
        const salt = crypto.randomBytes(16).toString("hex");
        acc.passwordAlgo = "pbkdf2"; acc.salt = salt; acc.passwordHash = this._hashPbkdf2(password2, salt);
        this._save();
      }
    }
    if (!ok) return { ok: false, error: "密码错误" };
    return { ok: true, account: acc, username };
  }
  // 平台登录 token -> 账号（私服把平台登录映射到账号；无则建一个平台账号）
  mapPlatformToken(token, platform) {
    token = String(token || "");
    // 官服注册机账号：ucenter 身份若已是本服账号名，直接复用其角色（三通道同角色）。
    if (this.accounts.has(token)) {
      return { ok: true, account: this.accounts.get(token), username: token };
    }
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
  // 仅用于卡密兑换失败时撤销刚创建的账号（不暴露为公开 HTTP 路由）。
  deleteAccount(username) {
    const name = String(username || "").trim();
    if (!this.accounts.has(name)) return false;
    if ((this.accounts.get(name).roleIds || []).length) return false; // 已有角色的账号不删
    this.accounts.delete(name);
    this._save();
    return true;
  }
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
      pet: role.pet || undefined,
      stage: role.stage ? { levelStage: {
        clearId: role.stage.levelStage.clearId || 0,
        passId: role.stage.levelStage.passId || 0,
        waveId: role.stage.levelStage.waveId || 0,
        lastBattleId: role.stage.levelStage.lastBattleId || 0,
        recordId: role.stage.levelStage.recordId || 0,
        stageWave: (function(){ const o={}; const m=role.stage.levelStage.stageWave; if(m&&m.forEach) m.forEach((v,k)=>{o[String(k)]={pass:(v&&v.pass)||0,reward:(v&&v.reward)||0};}); else if(m) for(const k of Object.keys(m)) o[String(k)]={pass:(m[k]&&m[k].pass)||0,reward:(m[k]&&m[k].reward)||0}; return o; })(),
      } } : undefined,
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
      // 关卡进度：兼容持久化的 object/数组两种 stageWave 形式 -> Map
      const lsIn = rec.stage && rec.stage.levelStage;
      const waveMap = new Map();
      if (lsIn && lsIn.stageWave) {
        if (Array.isArray(lsIn.stageWave)) {
          for (const e of lsIn.stageWave) { if (Array.isArray(e) && e.length >= 2) waveMap.set(Number(e[0]), e[1] || {}); }
        } else if (typeof lsIn.stageWave.forEach === "function") {
          lsIn.stageWave.forEach((v, k) => waveMap.set(Number(k), v || {}));
        } else if (typeof lsIn.stageWave === "object") {
          for (const k of Object.keys(lsIn.stageWave)) waveMap.set(Number(k), lsIn.stageWave[k] || {});
        }
      }
      if (!role.pet || typeof role.pet !== "object") role.pet = { initPet: 0, bag: [], bagId: 0, fightId: 0, formation: { pets: [] } };
      if (!Array.isArray(role.pet.bag)) role.pet.bag = [];
      role.stage = { levelStage: {
        clearId: (lsIn && lsIn.clearId) || 0,
        passId: (lsIn && lsIn.passId) || 0,
        waveId: (lsIn && lsIn.waveId) || 0,
        lastBattleId: (lsIn && lsIn.lastBattleId) || 0,
        recordId: (lsIn && lsIn.recordId) || 0,
        stageWave: waveMap,
      } };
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