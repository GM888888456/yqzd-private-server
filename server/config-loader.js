"use strict";
/**
 * 配置加载器：读取扒下来的 config 数据（v4_export/config数据/），构建 getById 查询结构。
 * 优先 v1.0.16（configs_v1016_解包.json，客户端基包对应版本），缺失回退 v1.0.7。
 *
 * 关键表（规模实证）：
 *   DrawCfg / DrawItemCfg  抽卡池/条目（DrawWeightbase/Prize/guarant 权重，DrawNum=[min,max]）
 *   ItemCfg                物品（id/type/quality/param）；货币 10003铜钱 10004黄金 10005卦纸 10006五帝钱
 *   RewardCfg              奖励（rewardCfgNormal + rewardCfgStage 双 sheet；content=[{weight:[{type,code,amount}]}]）
 *   StagePointCfg          关卡（stamina / onceStageRewardId 首通奖励）
 *   MallConfig             商店（consume=[itemId,count] / c_item_reward 奖励id）
 *   SkillBookCfg / PetCfg  天书 / 鬼仆（GM 指令用）
 */
const fs = require("fs");
const path = require("path");

const CFG_DIR = process.env.YQZD_CFG_DIR ||
  "/data/ios-build/yqzd_official/v4_export/config数据";

function loadJson(name) {
  const p = path.join(CFG_DIR, name);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return null; }
}

// 候选文件：v1016 优先，v107 兜底
const FILES = ["configs_v1016_解包.json", "configs_v107_解包.json"];

class ConfigStore {
  constructor() {
    this.raw = null;
    this.source = null;
    this.maps = {};       // tableName -> Map(id -> entry)
    this._load();
  }
  _load() {
    for (const f of FILES) {
      const d = loadJson(f);
      if (d && Object.keys(d).length > 10) { this.raw = d; this.source = f; break; }
    }
    if (!this.raw) throw new Error("未找到 config 数据文件于 " + CFG_DIR);
    // 为每个表建 Map（键可能是 string id）
    for (const [table, entries] of Object.entries(this.raw)) {
      if (entries && typeof entries === "object" && !Array.isArray(entries)) {
        const m = new Map();
        for (const [k, v] of Object.entries(entries)) {
          if (v && typeof v === "object") {
            const id = v.id !== undefined ? v.id : v.Id;
            if (id !== undefined) m.set(Number(id), v);
            m.set(k, v); // 同时保留字符串键
          }
        }
        this.maps[table] = m;
      }
    }
  }
  table(name) { return this.maps[name] || new Map(); }
  getById(table, id) {
    const m = this.maps[table];
    if (!m) return undefined;
    return m.get(id) || m.get(String(id));
  }
  list(table) {
    const m = this.maps[table];
    if (!m) return [];
    const out = [];
    const seen = new Set();
    for (const v of m.values()) {
      if (v && typeof v === "object" && !seen.has(v)) { seen.add(v); out.push(v); }
    }
    return out;
  }
  // RewardCfg 是双 sheet（rewardCfgNormal + rewardCfgStage）
  getReward(id) {
    const rc = this.raw.RewardCfg;
    if (!rc) return undefined;
    for (const sheet of ["rewardCfgNormal", "rewardCfgStage"]) {
      const s = rc[sheet];
      if (s) {
        const e = s[id] || s[String(id)];
        if (e) return e;
      }
    }
    // 直接顶层查找兜底
    return rc[id] || rc[String(id)];
  }
}

let _instance = null;
function getConfig() {
  if (!_instance) _instance = new ConfigStore();
  return _instance;
}

module.exports = { getConfig, ConfigStore, CFG_DIR };