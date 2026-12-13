"use strict";
/**
 * GM 聊天指令系统（类部落冲突：聊天框发 `/指令` → 私服解析 → 发资源 → 日志记录）
 *
 * 触发通道（客户端聊天服务，任一即可）：
 *   system_chatsendchannelmsg   params.chatMessage.msg / params.msg
 *   system_chatsendprivatemsg  同上
 *   oim_sendmsg                params.content / params.msg.content
 * 消息文本以 "/" 开头即被解析为 GM 指令。
 *
 * 指令集（给货币/物品/鬼仆/天书/满级 等）：
 *   /help                 列出指令
 *   /gold <n>  /money <n> 给铜钱(10003)
 *   /diamond <n>          给黄金(10004)
 *   /ticket <n>           给卦纸/遗弃券(10005)
 *   /wudi <n>             给五帝钱(10006)
 *   /energy <n>           给体力
 *   /item <id> [n]        给任意物品（默认 1 个）
 *   /pet <cfgId> [n]      给鬼仆（写入角色鬼仆表 + 日志）
 *   /book <id> [n]        给天书（写入角色天书表 + 日志）
 *   /level <n> | /maxlevel 设置等级 / 满级
 *   /all                  新手全家桶（货币 + 常用材料）
 *   /who                  查看当前角色资源
 *
 * 每次指令使用均记入私服日志（log）。
 */
const { ITEM } = require("./game-logic");
const { getConfig } = require("./config-loader");

const MAX_LEVEL = 999;

function num(v, def) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : def; }

// 给物品（货币进标量，其余进 bag），返回实际入账描述
function grant(role, id, n, note) {
  role.addItem(id, n);
  const c = getConfig().getById("ItemCfg", id);
  const nm = c ? c.name : ("item#" + id);
  return `${nm} x${n}`;
}

/**
 * 解析并执行 GM 指令
 * @param {RoleState} role 当前角色
 * @param {string} text 聊天文本（以 / 开头）
 * @param {object} ctx {username, log}
 * @returns {{handled:boolean, message:string, items:Array}}
 */
function executeCommand(role, text, ctx) {
  ctx = ctx || {};
  const log = ctx.log || (() => {});
  const username = ctx.username || (role && role.account) || "?";
  const raw = String(text || "").trim();
  if (!raw.startsWith("/")) return { handled: false, message: "", items: [] };

  const parts = raw.slice(1).split(/\s+/);
  const cmd = (parts[0] || "").toLowerCase();
  const args = parts.slice(1);
  const items = [];
  let message = "";

  const rec = (result) => {
    log(`[GM] user=${username} role=${role ? role.id : "-"} cmd=/${cmd} args=[${args.join(" ")}] -> ${result}`);
  };

  switch (cmd) {
    case "help":
    case "?":
      message = "GM指令: /gold <n> /diamond <n> /ticket <n> /wudi <n> /energy <n> /item <id> [n] /pet <cfgId> [n] /book <id> [n] /level <n>|/maxlevel /all /who";
      rec("help");
      break;

    case "gold": case "money": case "coin": {
      const n = num(args[0], 1000000);
      message = grant(role, ITEM.GOLD, n);
      items.push({ i: ITEM.GOLD, t: 2, n });
      rec("+" + n + " 铜钱");
      break;
    }
    case "diamond": case "gem": {
      const n = num(args[0], 1000000);
      message = grant(role, ITEM.DIAMOND, n);
      items.push({ i: ITEM.DIAMOND, t: 3, n });
      rec("+" + n + " 黄金");
      break;
    }
    case "ticket": case "voucher": {
      const n = num(args[0], 100);
      message = grant(role, ITEM.GUAZHI, n);
      items.push({ i: ITEM.GUAZHI, t: 5, n });
      rec("+" + n + " 卦纸/遗弃券");
      break;
    }
    case "wudi": {
      const n = num(args[0], 100);
      message = grant(role, ITEM.WUDIQIAN, n);
      items.push({ i: ITEM.WUDIQIAN, t: 0, n });
      rec("+" + n + " 五帝钱");
      break;
    }
    case "energy": case "stamina": {
      const n = num(args[0], 1000);
      role.energy = (role.energy || 0) + n;
      message = "体力 +" + n;
      rec("+" + n + " 体力");
      break;
    }
    case "item": {
      const id = num(args[0], 0);
      const n = num(args[1], 1);
      if (id <= 0) { message = "用法: /item <id> [n]"; rec("bad args"); break; }
      message = grant(role, id, n);
      items.push({ i: id, t: 0, n });
      rec("+" + n + " item#" + id);
      break;
    }
    case "pet": {
      const cfgId = num(args[0], 0);
      const n = num(args[1], 1);
      const pc = getConfig().getById("PetCfg", cfgId);
      if (!role.pets) role.pets = [];
      for (let i = 0; i < n; i++) role.pets.push({ cfgId, level: 1 });
      message = pc ? `鬼仆·${pc.name} x${n}` : `鬼仆#${cfgId} x${n}`;
      rec("+" + n + " pet#" + cfgId + (pc ? "(" + pc.name + ")" : ""));
      break;
    }
    case "book": case "tianshu": {
      const id = num(args[0], 0);
      const n = num(args[1], 1);
      const sc = getConfig().getById("SkillBookCfg", id);
      if (!role.books) role.books = [];
      for (let i = 0; i < n; i++) role.books.push({ id, level: 1 });
      message = sc ? `天书·${sc.name} x${n}` : `天书#${id} x${n}`;
      rec("+" + n + " book#" + id + (sc ? "(" + sc.name + ")" : ""));
      break;
    }
    case "level": {
      const n = Math.min(MAX_LEVEL, num(args[0], MAX_LEVEL));
      role.level = n;
      if (role.hero) role.hero.level = n;
      message = "等级设为 " + n;
      rec("level=" + n);
      break;
    }
    case "maxlevel": case "max": {
      role.level = MAX_LEVEL;
      if (role.hero) role.hero.level = MAX_LEVEL;
      message = "已满级 (" + MAX_LEVEL + ")";
      rec("maxlevel");
      break;
    }
    case "all": {
      const gs = [];
      gs.push(grant(role, ITEM.GOLD, 100000000));
      gs.push(grant(role, ITEM.DIAMOND, 100000000));
      gs.push(grant(role, ITEM.GUAZHI, 10000));
      gs.push(grant(role, ITEM.WUDIQIAN, 10000));
      role.energy = (role.energy || 0) + 100000;
      // 常用材料（按 ItemCfg 前若干普通材料兜底）
      const mats = getConfig().list("ItemCfg").filter((x) => x && x.type === 1).slice(0, 20);
      for (const m of mats) { grant(role, m.id, 100); }
      message = "全家桶: " + gs.join(", ") + " + 材料x" + mats.length;
      rec("all pack");
      break;
    }
    case "who": {
      message = `角色#${role.id} ${role.name} Lv.${role.level} 铜钱=${role.gold} 黄金=${role.diamond} 卦纸=${role.getItemCount(ITEM.GUAZHI)} 五帝钱=${role.getItemCount(ITEM.WUDIQIAN)} 体力=${role.energy}`;
      rec("who");
      break;
    }
    default:
      message = "未知指令 /" + cmd + "（/help 查看列表）";
      rec("unknown cmd");
  }

  return { handled: true, message, items };
}

module.exports = { executeCommand, MAX_LEVEL };