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

// 可移植回退搜索路径：优先仓库自带 config数据，其次老 VPS 绝对路径
const CFG_CANDIDATES = [
  process.env.YQZD_CFG_DIR,
  path.join(__dirname, "..", "config数据"),
  path.join(__dirname, "..", "..", "resources", "config数据"),
  "/data/ios-build/yqzd_official/v4_export/config数据",
].filter(Boolean);

function resolveConfigDir() {
  for (const dir of CFG_CANDIDATES) {
    if (fs.existsSync(path.join(dir, "configs_v1016_解包.json")) ||
        fs.existsSync(path.join(dir, "configs_v107_解包.json"))) {
      return dir;
    }
  }
  return CFG_CANDIDATES[0]; // 默认返回第一项供报错使用
}

const CFG_DIR = resolveConfigDir();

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
        // v1016 部分表是嵌套 sheet 结构（如 StagePointCfg: {stagePointCfgN:{id:entry},...}），
        // 顶层值不带 .id；若首层索引不到任何数字 id，则下钻一层展平嵌套 sheet。
        const hasNumeric = [...m.keys()].some(k => typeof k === "number");
        if (!hasNumeric) {
          for (const [sheetKey, sheet] of Object.entries(entries)) {
            if (sheet && typeof sheet === "object" && !Array.isArray(sheet)) {
              for (const [sk, sv] of Object.entries(sheet)) {
                if (sv && typeof sv === "object") {
                  const sid = sv.id !== undefined ? sv.id : sv.Id;
                  if (sid !== undefined) m.set(Number(sid), sv);
                  m.set(sk, sv);
                }
              }
            }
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