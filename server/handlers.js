"use strict";
/**
 * 服务 handlers：cmd -> 服务器侧计算（替代客户端 v3 mock，结算全在私服）
 * 每个 handler 返回「响应 body 数据对象」（ws-server 负责包 frame: code/resp/cmd/body）。
 *
 * 覆盖核心循环 + GM 聊天指令 + 登录/世界/心跳等配套服务。
 * 未注册 cmd 走兜底（返回空成功 + 日志），避免客户端因未知响应崩溃。
 */
const game = require("./game-logic");
const gm = require("./gm-commands");
const { getConfig } = require("./config-loader");

// 从聊天 params 提取文本（兼容 channel/private/OIM 三种结构）
function extractChatText(params) {
  if (!params || typeof params !== "object") return "";
  // system_chatsendchannelmsg / privatemsg: params.chatMessage.msg 或 params.msg
  const cm = params.chatMessage || params.chatMsg;
  if (cm && typeof cm === "object") {
    if (typeof cm.msg === "string") return cm.msg;
    if (typeof cm.content === "string") return cm.content;
  }
  if (typeof params.msg === "string") return params.msg;
  if (typeof params.content === "string") return params.content;
  // oim_sendmsg: params.msg.content 或 params.content
  if (params.msg && typeof params.msg === "object" && typeof params.msg.content === "string") return params.msg.content;
  return "";
}

// 构造一条聊天消息回显（System_ChatSendChannelMsgR.chatMessage）
function echoChatMessage(params, text, msgId) {
  const cm = (params && (params.chatMessage || params.chatMsg)) || {};
  return {
    chatMessage: {
      id: msgId || Math.floor(Math.random() * 1e9),
      sender: cm.sender || { id: 0, name: "" },
      channel: cm.channel !== undefined ? cm.channel : 0,
      msgType: cm.msgType !== undefined ? cm.msgType : 0,
      msgState: 1,
      msg: text,
      emojiId: 0,
      createTime: Date.now(),
      extra: [],
    },
  };
}

/**
 * @param {string} cmd 服务命令（小写，如 role_recruit）
 * @param {object} params 请求参数（bon 解码后）
 * @param {object} ctx {role, username, log, sendPush}
 * @returns {object} 响应 body 数据
 */
function handle(cmd, params, ctx) {
  params = params || {};
  const role = ctx.role;
  const log = ctx.log || (() => {});

  switch (cmd) {
    // ---------------- 登录 ----------------
    case "game_rolelogin": {
      // 角色由会话(roleToken)决定；返回角色 + isNew
      if (!role) {
        log(`[login] WARN game_rolelogin without role (user=${ctx.username}); returning empty`);
        return { role: null, isNew: false };
      }
      const isNew = !role._loggedOnce;
      role._loggedOnce = true;
      log(`[login] user=${ctx.username} role=${role.id} name=${role.name} isNew=${isNew} gold=${role.gold} diamond=${role.diamond}`);
      return { role: role.toClientRole(), isNew };
    }
    case "system_getsystemconfig":
      // FIX: System 服务 getSystemConfig RPC（启动流程 s() 在 decodeServerCfg 后调用）
      // 原无 handler -> resp=undefined -> systemConfigDB.setValue(undefined) 下游风险
      return {};
    case "game_rolelist": {
      const { userRoles, roles } = require("./state");
      const ids = (ctx.role && ctx.role.username && userRoles.get(ctx.role.username)) || [];
      const list = [];
      for (const rid of ids) {
        const r = roles.get(rid);
        if (r) list.push(r.toClientRole());
      }
      return { roles: list, serverList: { groups: [{ id: 1, name: "遗弃之地", servers: [{ id: 1, name: "遗弃之地", state: 1 }] }], servers: [] } };
    }
    case "game_getserverinfo":
      // FIX: 客户端 GameLoginState.s() -> decodeServerCfg() 读 resp.serverInfo.{id,name,openTime,groupId}
      // 原 {subServers:[]} 缺 serverInfo -> parseServerId2Name(r.id) 对 undefined 抛 TypeError
      // -> GameLoginState.enter catch -> finishStateNextFrame 不执行 -> 启动卡 GameLogin（"加载卡 100%"）
      return {
        // 开服天数 = getDaysBetween(openTime, serverTime) + 1（客户端 getServerOpenDay）。
        // 目标「第 7 天」：openTime = 今天0点 - 6天。
        // 选 7 天是因为 UnlockCfg 里鬼仆(9)/鬼仆阵法等需要 openDay:3，第7天自然满足，
        // 无需改动 24MB 的客户端配置包（避免重编码风险）。
        serverInfo: { id: 1, name: "遗弃之地", openTime: (function(){ const d = new Date(); d.setHours(0,0,0,0); return d.getTime() - 6 * 86400000; })(), groupId: 1 },
        subServers: [],
      };
    case "game_enterworld":
      return {};
    case "game_ping":
      return {};
    case "game_crossday":
      return {};
    case "game_getredotdata":
      return { redDotData: {} };
    case "game_updaterole": case "game_updateuserinfo": case "game_changerolesname":
      return {};

    // ---------------- 抽卡 ----------------
    case "role_recruit": {
      const recruitId = params.recruitId || params.id || 1;
      const recruitNumber = params.recruitNumber || params.num || 1;
      const result = game.gacha(recruitId, recruitNumber);
      // 入账（私服权威：抽到的物品真正进背包/货币）
      for (const it of result.baseItems) ctx.role.addItem(it.data.i, it.data.n);
      for (const it of result.coinItems) ctx.role.addItem(it.data.i, it.data.n);
      log(`[recruit] user=${ctx.username} pool=${recruitId} x${recruitNumber} -> ${result.baseItems.length}种/${result.coinItems.length}金币组 great=${result.hasGreatReward}`);
      return result;
    }

    // ---------------- 战斗 ----------------
    case "battle_startbattle": {
      // 记录当前战斗 stageId，battle_endstagebattle 用它推进关卡进度
      if (ctx.role && params && params.id) {
        ctx.role._battleStageId = Number(params.id);
        if (params.battleType === 1 || params.battleType === undefined) {
          ctx.role._battleEnterRatio = params.enterRatio;
        }
      }
      const stageId = params.id || params.stageId || 0;
      const battleType = params.battleType || 2;
      if (!(stageId > 0)) {
        // 无 stageId 的战场类调用：安全降级
        return { battleData: null, role: null, attrRate: 0 };
      }
      const bd = buildBattleData(role, stageId, battleType, params);
      log(`[battle.start] user=${ctx.username} stage=${stageId} type=${battleType} battleId=${bd.id}`);
      return { battleData: bd, role: role.toClientRole(), attrRate: 0 };
    }
    case "battle_endstagebattle": {
      const stageId = params.stageId || params.id || 0;
      const win = params.win !== false && params.resultType !== 0;
      const items = [];
      // 1) 战斗采集掉落入包（dropItems: Map/object id->count）
      const drops = params.dropItems;
      if (drops) {
        const entries = drops instanceof Map ? [...drops.entries()]
          : Array.isArray(drops) ? drops.map((d) => [d.i !== undefined ? d.i : d[0], d.n !== undefined ? d.n : d[1]])
          : Object.entries(drops);
        for (const [id, n] of entries) {
          const iid = Number(id), cnt = Number(n);
          if (iid > 0 && cnt > 0) {
            ctx.role.addItem(iid, cnt);
            items.push(game.rewardItem(iid, cnt));
          }
        }
      }
      // 2) 首通奖励
      game.stageFirstClearReward(stageId, role.clearedStages).forEach((x) => items.push(x));
      // 3) 推进关卡进度（对齐客户端 GDLevelStage）
      const wave = Number(params.wave || 0);
      try {
        const ls = role.stage && role.stage.levelStage;
        if (ls && stageId > 0 && win) {
          if (!(ls.stageWave instanceof Map)) ls.stageWave = new Map();
          const prev = ls.stageWave.get(stageId) || { pass: 0, reward: 0 };
          if (wave > (prev.pass || 0)) ls.stageWave.set(stageId, { pass: wave, reward: prev.reward || 0 });
          let stageCfg = null;
          try { stageCfg = getConfig().getById("StagePointCfg", stageId); } catch (e) { stageCfg = null; }
          const phases = (stageCfg && stageCfg.phase) || [];
          const isFinalWave = phases.length > 0 && wave >= phases[phases.length - 1];
          if (isFinalWave) {
            if (stageId > (ls.clearId || 0)) ls.clearId = stageId;
            if (stageId > (ls.passId || 0)) ls.passId = stageId;
          } else if (stageId - 100 > (ls.passId || 0)) {
            ls.passId = stageId - 100;
          }
          if (wave > (ls.waveId || 0)) ls.waveId = wave;
          role.clearedStages.add(stageId);
        }
      } catch (e) { log("[battle.end] stage progress fail: " + (e && e.message)); }
      log("[battle.end] user=" + ctx.username + " stage=" + stageId + " win=" + win + " wave=" + wave + " clearId=" + (role.stage && role.stage.levelStage.clearId));
      return { items, wave, resultType: win ? 2 : 3, stageId };
    }
    case "battle_sweepstage": {
      const stageId = params.stageId || params.id || 0;
      const items = game.stageFirstClearReward(stageId, role.clearedStages);
      log(`[battle.sweep] user=${ctx.username} stage=${stageId} -> ${items.length}项`);
      return { items };
    }
    case "battle_submitstagebattle":
      return { resultType: 2 };
    case "battle_getstageoncereward": case "battle_getstagewavereward":
      return { items: [] };
    case "activity_endbossbattle":
      return { items: [] };

    // ---------------- 商店 ----------------
    case "mall_buy": {
      const goodsId = params.goodsId || params.id || 0;
      const num = params.num || 1;
      const res = game.mallBuy(goodsId, num, ctx.role);
      if (!res.ok) {
        log(`[mall.buy] user=${ctx.username} goods=${goodsId} FAIL: ${res.error}`);
        return { code: -1, error: res.error };
      }
      // 扣费 + 入账
      for (const c of res.consume) ctx.role.deduct(c.i, c.n);
      for (const it of res.items) ctx.role.addItem(it.data.i, it.data.n);
      log(`[mall.buy] user=${ctx.username} goods=${goodsId} x${num} -> ${res.items.length}项 扣费${res.consume.map((c) => c.i + "x" + c.n).join(",")}`);
      return { items: res.items };
    }
    // 私服无支付通道：所有充值/下单/领奖一律拒绝，客户端会提示失败而不是假装成功。
    case "mall_createorder":
    case "mall_buyblackmarket":
    case "mall_orderbuy":
    case "mall_redeem":
    case "mall_receivedailypaymentgrandaward":
    case "mall_receivedailypaymenttaskaward":
    case "mall_receiverechargeaward":
    case "mall_receivecardreward":
    case "mall_getorderreward":
    case "pay_createorder":
    case "pay_getorder":
    case "recharge_createorder":
      log("[pay] blocked (no payment channel): cmd=" + cmd + " user=" + ctx.username);
      return { code: -1, error: "充值功能未开放" };

    // ---------------- 聊天 + GM 指令 ----------------
    case "system_chatsendchannelmsg":
    case "system_chatsendprivatemsg":
    case "oim_sendmsg": {
      const text = extractChatText(params);
      if (text.startsWith("/")) {
        const res = gm.executeCommand(role, text, { username: ctx.username, log });
        // GM 指令：把发放结果作为一条系统聊天回显（用户在聊天框看到确认）
        if (res.handled) {
          return echoChatMessage(params, "[GM] " + res.message, undefined);
        }
      }
      return echoChatMessage(params, text, undefined);
    }
    case "system_chatgetchannelmsg":
      return { messageMap: {} };

    // ---------------- 1.0.16 客户端引导/红点/邮件/任务/排行榜依赖（B05 补实现） ----------------
    case "role_getservertasklist":
      return { taskData: {} };
    case "game_getreddotdata":
      return { redDotData: {} };
    case "mail_getallmails": {
      // 开服赠送邮件：遗弃券 x99 + 全部阴契 x99，只发一次（role._giftMailSent 持久化）。
      const mails = [];
      if (role && !role._giftMailSent) {
        const now = Date.now();
        const attachments = [];
        attachments.push({ type: "item", id: "10051", num: 99, ext: "" });
        for (let i = 400001; i <= 400012; i++) attachments.push({ type: "item", id: String(i), num: 99, ext: "" });
        for (let i = 410003; i <= 410006; i++) attachments.push({ type: "item", id: String(i), num: 99, ext: "" });
        mails.push({
          id: 900001, roleId: role.id, serverId: 1, type: 0, category: 0, fromId: 0,
          from: "遗弃之地", title: "开服大礼包",
          content: "感谢来到遗弃之地私服！赠送遗弃券 x99、全部阴契（含限定）各 x99。祝游戏愉快！",
          createdAt: now, expireAt: now + 30 * 86400000, state: 1,
          haveAttachments: true, attachments, extType: "", ext: "",
        });
        role._giftMailSent = true;
        log("[mail] gift mail created for user=" + ctx.username + " role=" + role.id + " attachments=" + attachments.length);
      }
      return { start: params.start || 0, mails };
    }
    case "skill_skillequipplanset":
      return {};
    case "rank_gettyperank":
      return { ranks: [] };

    // ---------------- 鬼仆（Pet） ----------------
    case "pet_chooseinitpet": {
      // 客户端 selectPet -> chooseInitPet({petId}) -> 成功后从 s.pet.bag 里找该 cfgId -> 打开 UINewPet
      // 所以必须真的把鬼仆写进 bag，并设置 initPet。
      const cfgId = Number(params.petId || params.cfgId || 0);
      if (!(cfgId > 0)) return {};
      if (!role.pet) role.pet = { initPet: 0, bag: [], bagId: 0, fightId: 0, formation: { pets: [] } };
      if (!Array.isArray(role.pet.bag)) role.pet.bag = [];
      let exist = role.pet.bag.find((p) => p && Number(p.cfgId) === cfgId);
      if (!exist) {
        const petId = role.pet.bag.length + 1;
        exist = {
          id: petId, cfgId, quality: 5, level: 1, skin: 0,
          skillLevel: {}, passiveSkill: [], passiveSkillTmp: [],
          refineCount: 0, entry: [], initEntry: [], mergerCount: 0,
          lock: 0, entryUpSeq: [], nextSeqIdx: 0, maxStage: 0,
        };
        role.pet.bag.push(exist);
      }
      role.pet.initPet = cfgId;
      if (!role.pet.fightId) role.pet.fightId = exist.id;
      role.pet.bagId = exist.id;
      log("[pet] chooseInitPet user=" + ctx.username + " role=" + role.id + " cfgId=" + cfgId + " petId=" + exist.id);
      return {};
    }
    case "pet_getbornpet":
      return { items: [] };
    case "pet_getbornpetall":
      return { items: [] };
    case "pet_petlevelup": case "pet_petlock": case "pet_petfight":
    case "pet_changesymformation": case "pet_changeformation":
    case "pet_updateformation": case "pet_updateSymFormation":
    case "pet_petrefine": case "pet_petrefineapply": case "pet_petskilllevelup":
    case "pet_pettrain": case "pet_bornpet": case "pet_resetpet":
      return {};

    // ---------------- 1.0.16 主界面依赖（B06 补实现） ----------------
    case "role_gethangupreward": {
      // 客户端: service(getHangUpReward).resp.items -> Congrats 弹窗
      const items = [];
      try {
        const hangCfg = getConfig().getById("ConstantCfg", 1) || {};
        const rate = 9849; // 第21章挂机铜钱效率（客户端按章节显示）
        const hours = Math.min(7, Number(params.hours || 7));
        const gold = Math.floor(rate * hours);
        if (gold > 0) { role.addItem(10003, gold); items.push(game.rewardItem(10003, gold)); }
        items.push(game.rewardItem(201013, 52));
        items.push(game.rewardItem(201001, 29));
        role.addItem(201013, 52); role.addItem(201001, 29);
      } catch (e) { log("[hangup] reward fail: " + (e && e.message)); }
      return { items };
    }
    case "game_getserverlevel":
      return { level: 1 };
    case "game_getmergeconfig":
      return { mergeConfig: {} };
    case "goodfriend_getgoodfriendinfo":
      return { goodFriend: {} };
    case "goodfriend_getapplylist":
      return { applyList: [] };
    case "goodfriend_getmembershow":
      return { showInfos: [] };
    case "goodfriend_getrecommendedlist":
      return { recommendedList: [], myApply: [] };
    case "goodfriend_getreceivedenergyinfo":
      return { showInfos: [], receivedEnergyIds: [] };
    case "royalbattle_getstateinfo":
      return { stateInfo: {} };
    case "worldboss_getworldbossinfo":
      return { worldBoss: {} };
    case "privilegegift_getpendinggiftlist":
      return { list: [] };
    case "legion_getlegionrank":
      return { rankList: [], me: {} };
    case "rank_gettyperank":
      return { ranks: [], me: {} };
    case "mail_getallmails":
      return { start: params.start || 0, mails: [] };
    case "mail_getmaillistbypage":
      return { page: params.page || 0, size: params.size || 20, mails: [] };

    // ---------------- 其它常见服务（兜底成功，避免客户端中断） ----------------
    default: {
      // 未注册 cmd（审计 P1-02）：明确未实现失败，不再伪装空成功
      log(`[unimplemented] cmd=${cmd} user=${ctx.username} params=${JSON.stringify(params).slice(0, 120)}`);
      return { code: 2, error: "unimplemented command: " + cmd, items: [] };
    }
  }
}

// 由服务器角色状态构造 battleData（结构对齐 v3 mock / BattleData 类）
function buildBattleData(role, stageId, battleType, params) {
  const hero = role.hero || { id: 1, level: role.level || 1, fightPower: role.fightPower || 1000 };
  const attrMap = {}; // 属性 Map（toTyped 会转 Map）；给一个基础属性
  attrMap[7] = 100 + (hero.level || 1) * 10;
  const fighter = {
    id: hero.id || 1,
    level: hero.level || 1,
    skin: "",
    fashion: {},
    attribute: attrMap,
    equipSkills: {},
    skillLevel: {},
    skillCombineLevel: {},
    pet: { cfgId: 0, skin: "" },
    petSkill: {},
  };
  const team = {};
  team[String(fighter.id)] = fighter;
  const leftTeam = {
    roleId: role.id, power: hero.fightPower || 1000, team,
    options: {}, name: role.name || "", headImg: "",
  };
  const rightTeam = { roleId: 0, power: 0, team: {}, options: {}, name: "", headImg: "" };
  return {
    id: Math.floor(Math.random() * 2e9),
    roleId: role.id,
    type: battleType > 0 ? battleType : 2,
    stageId,
    randomSeed: Math.floor(Math.random() * 1e9),
    version: "private-server",
    leftTeam, rightTeam,
    maxRound: 99,
    options: {},
    outputCode: "",
    result: { id: 0, type: 0, isWin: false, seed: 0, totalFrame: 0, version: 0, useTime: 0, battleVersion: "", inputCode: "" },
    fightTime: 0,
    statistic: [],
    extData: {},
  };
}

module.exports = { handle, extractChatText, buildBattleData };