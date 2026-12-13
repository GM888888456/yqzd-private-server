"use strict";
/**
 * 游戏结算逻辑（私服侧计算，替代客户端 v3 mock）
 * 算法对齐 v3_local_settle_patch.py + 引擎配置类，但改用真实 config 数据结构：
 *   - DrawItemCfg.DrawNum = [min,max] 区间（v3 mock 误当单值）→ 随机取区间
 *   - RewardCfg.content = [{weight:[{type,code,amount}]}] 权重组 → 按 randomType 选组
 *   - 奖励物品 shape = { data:{i,t,n} }（RewardItem.data=any，UI 读 item.data.i/.n 实证）
 *
 * 货币映射（v3 patch 实证）：ROLE.gold<->10003 铜钱；ROLE.diamond<->10004 黄金
 */
const { getConfig } = require("./config-loader");

// 货币/物品 id（实证）
const ITEM = {
  GOLD: 10003,      // 铜钱 (ROLE.gold)
  DIAMOND: 10004,   // 黄金 (ROLE.diamond)
  GUAZHI: 10005,    // 卦纸
  WUDIQIAN: 10006,  // 五帝钱
};
const TYPE_SKILL_SP_PIECE = 10; // ItemType.SKILL_SP_PIECE 天书碎片
const REWARD_TYPE_NESTED = 9;   // RewardDataMap.type=9 嵌套奖励

function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }

function itemType(id) {
  const c = getConfig().getById("ItemCfg", id);
  return c && c.type ? c.type : 0;
}
function itemQuality(id) {
  const c = getConfig().getById("ItemCfg", id);
  return c && c.quality ? c.quality : 0;
}

// 奖励物品 -> UI shape { data:{i,t,n} }（RewardItem.data=any）
function rewardItem(id, n) {
  return { data: { i: id, t: itemType(id), n: n }, rewardType: 0 };
}

/**
 * 抽卡（role_recruit）
 * @param {number} recruitId 卡池 id
 * @param {number} recruitNumber 抽卡次数
 * @returns {{baseItems,coinItems,drawList,hasGreatReward}}
 */
function gacha(recruitId, recruitNumber) {
  const cfg = getConfig();
  let num = Math.max(1, parseInt(recruitNumber) || 1);
  if (num > 100000) num = 100000;

  const poolCfg = cfg.getById("DrawCfg", recruitId);
  // 权重池：三组条目各自权重字段
  const pool = [];
  let totalW = 0;
  const addEntry = (entId, weightField) => {
    const ent = cfg.getById("DrawItemCfg", entId);
    if (!ent || !(ent.Drawid > 0)) return;
    const w = ent[weightField] > 0 ? ent[weightField] : (ent.DrawWeightbase > 0 ? ent.DrawWeightbase : 1);
    pool.push({ id: ent.Drawid, numRange: ent.DrawNum, w });
    totalW += w;
  };
  if (poolCfg) {
    (poolCfg.baseList || []).forEach((id) => addEntry(id, "DrawWeightbase"));
    (poolCfg.basePrizeList || []).forEach((id) => addEntry(id, "DrawWeightbasePrize"));
    (poolCfg.guarantList || []).forEach((id) => addEntry(id, "DrawWeightguarant"));
  }
  // 兜底1：全量 DrawItemCfg
  if (!pool.length) {
    for (const ent of cfg.list("DrawItemCfg")) {
      if (ent && ent.Drawid > 0) {
        const w = ent.DrawWeightbase > 0 ? ent.DrawWeightbase : 1;
        pool.push({ id: ent.Drawid, numRange: ent.DrawNum, w });
        totalW += w;
      }
    }
  }
  // 兜底2：全量 ItemCfg 均匀
  if (!pool.length) {
    for (const it of cfg.list("ItemCfg")) {
      if (it && it.id > 0) { pool.push({ id: it.id, numRange: [1, 1], w: 1 }); totalW += 1; }
    }
  }

  // 抽取 num 次，按物品聚合
  const counts = new Map();
  if (pool.length && totalW > 0) {
    for (let k = 0; k < num; k++) {
      let r = Math.random() * totalW, acc = 0, pick = pool[0];
      for (const p of pool) { acc += p.w; if (r <= acc) { pick = p; break; } }
      let cnt;
      if (Array.isArray(pick.numRange) && pick.numRange.length === 2) cnt = randInt(pick.numRange[0], pick.numRange[1]);
      else if (typeof pick.numRange === "number" && pick.numRange > 0) cnt = pick.numRange;
      else cnt = 1;
      counts.set(pick.id, (counts.get(pick.id) || 0) + cnt);
    }
  }

  // baseCoinList -> coinItems（每池一次定额，不随连抽放大；v3 实证语义）
  const coinCounts = new Map();
  try {
    if (poolCfg && Array.isArray(poolCfg.baseCoinList)) {
      for (const cid of poolCfg.baseCoinList) {
        const ent = cfg.getById("DrawItemCfg", cid);
        if (ent && ent.Drawid > 0) {
          let cnt;
          if (Array.isArray(ent.DrawNum) && ent.DrawNum.length === 2) cnt = randInt(ent.DrawNum[0], ent.DrawNum[1]);
          else cnt = ent.DrawNum > 0 ? ent.DrawNum : 1;
          coinCounts.set(ent.Drawid, (coinCounts.get(ent.Drawid) || 0) + cnt);
        }
      }
    }
  } catch (e) { /* 忽略 */ }

  // hasGreatReward 安全判定（避免 DrawSpecialBook 空列表除零崩溃）
  let hasSkillPiece = false;
  for (const id of counts.keys()) if (itemType(id) === TYPE_SKILL_SP_PIECE) hasSkillPiece = true;
  let hasGreatReward = false;
  if (hasSkillPiece && poolCfg && Array.isArray(poolCfg.basePrizeList)) {
    for (const pid of poolCfg.basePrizeList) {
      const ent = cfg.getById("DrawItemCfg", pid);
      if (ent && ent.DrawItemType === 4 && ent.Drawid > 0) {
        const it = cfg.getById("ItemCfg", ent.Drawid);
        const bookId = it && Array.isArray(it.param) && it.param[0];
        if (bookId && cfg.getById("SkillBookCfg", bookId)) { hasGreatReward = true; break; }
      }
    }
  }

  const baseItems = [];
  for (const [id, n] of counts) baseItems.push(rewardItem(id, n));
  const coinItems = [];
  for (const [id, n] of coinCounts) coinItems.push(rewardItem(id, n));

  return { baseItems, coinItems, drawList: [], hasGreatReward };
}

/**
 * 奖励展开（RewardCfg -> items[]）
 * content = [{weightStr:[{type,code,amount}]}]；randomType: Once2 等随机选一组，Fixed 全给
 * RewardDataMap.type=9 -> 嵌套奖励（code 为 rewardId，递归）
 */
function expandReward(rewardId, depth = 0) {
  const out = [];
  if (depth > 6) return out;
  const cfg = getConfig();
  const rc = cfg.getReward(rewardId);
  if (!rc || !rc.content) return out;

  const pushDataMap = (dm) => {
    if (!dm || typeof dm !== "object") return;
    if (dm.type === REWARD_TYPE_NESTED) {
      expandReward(dm.code, depth + 1).forEach((x) => out.push(x));
      return;
    }
    if (dm.code > 0 && dm.amount > 0) out.push(rewardItem(dm.code, dm.amount));
  };

  const content = rc.content;
  // content 为权重组数组 [{weight:[RewardDataMap]}]
  if (Array.isArray(content)) {
    // 收集 (weight, dataMaps[])
    const groups = [];
    let totalW = 0;
    for (const g of content) {
      if (g && typeof g === "object" && !Array.isArray(g)) {
        for (const [wStr, items] of Object.entries(g)) {
          const w = parseInt(wStr) || 0;
          groups.push({ w, items: Array.isArray(items) ? items : [items] });
          totalW += w;
        }
      } else if (Array.isArray(g)) {
        groups.push({ w: 0, items: g });
      }
    }
    const isRandom = rc.randomType && rc.randomType !== "Fixed";
    if (isRandom && totalW > 0 && groups.length > 1) {
      // 随机选一组
      let r = Math.random() * totalW, acc = 0, chosen = groups[0];
      for (const g of groups) { acc += g.w; if (r <= acc) { chosen = g; break; } }
      chosen.items.forEach(pushDataMap);
    } else {
      // Fixed / 单组 / 无权重：全给
      groups.forEach((g) => g.items.forEach(pushDataMap));
    }
  } else if (content && typeof content === "object") {
    // 兜底：单对象
    Object.values(content).forEach((items) => {
      (Array.isArray(items) ? items : [items]).forEach(pushDataMap);
    });
  }
  return out;
}

/** 关卡首通奖励（StagePointCfg.onceStageRewardId -> RewardCfg） */
function stageFirstClearReward(stageId, clearedSet) {
  const out = [];
  const sc = getConfig().getById("StagePointCfg", stageId);
  if (!sc || !(sc.onceStageRewardId > 0)) return out;
  const key = "stage_" + stageId;
  if (clearedSet && clearedSet.has(key)) return out; // 已首通
  expandReward(sc.onceStageRewardId).forEach((x) => out.push(x));
  if (clearedSet) clearedSet.add(key);
  return out;
}

/**
 * 商店购买（mall_buy）
 * MallConfig.consume=[itemId,count]；c_item_reward->RewardCfg
 * @returns {{ok,items,consume,error}}
 */
function mallBuy(goodsId, num, roleState) {
  num = Math.max(1, parseInt(num) || 1);
  const goods = getConfig().getById("MallConfig", goodsId);
  if (!goods) return { ok: false, error: "goods not found: " + goodsId, items: [], consume: [] };
  const consume = [];
  // 扣费校验 + 记录
  const cost = goods.consume;
  if (Array.isArray(cost) && cost.length >= 2) {
    const itemId = cost[0], each = cost[1];
    const need = each * num;
    if (roleState && !roleState.canAfford(itemId, need)) {
      return { ok: false, error: "insufficient " + itemId, items: [], consume: [] };
    }
    consume.push({ i: itemId, t: itemType(itemId), n: need });
  }
  // 奖励
  const items = [];
  if (goods.c_item_reward > 0) expandReward(goods.c_item_reward).forEach((x) => items.push(x));
  for (let i = 0; i < num - 1; i++) {
    if (goods.c_item_reward > 0) expandReward(goods.c_item_reward).forEach((x) => items.push(x));
  }
  return { ok: true, items, consume };
}

module.exports = {
  ITEM, gacha, expandReward, stageFirstClearReward, mallBuy,
  itemType, itemQuality, rewardItem, randInt,
};