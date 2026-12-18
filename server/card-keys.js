"use strict";
/**
 * 卡密（邀请码）系统 —— 仅用于本私服的朋友准入。
 *
 * 设计：
 *   - data/cards.json 只存卡密的 SHA-256 摘要（永不落盘明文），以及创建/过期/使用信息。
 *   - 生成时一次性打印明文（CLI），之后无法从服务器恢复明文。
 *   - 兑换在注册成功后原子提交（先校验再落盘），一码一人，失败不顺延。
 *   - YQZD_REQUIRE_CARDKEY=1 时注册必须提供有效卡密；默认关闭以免锁死现有玩家。
 *
 * 目录约定与 accounts.json 相同：DATA_DIR 由 YQZD_DATA_DIR 指定。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DATA_DIR } = require("./state");

const CARDS_FILE = path.join(DATA_DIR, "cards.json");
const KEY_LEN = 16; // 明文长度（base32 字符数）
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去掉易混淆 0/O/1/I

function log(...a) { console.log(new Date().toISOString(), "[cards]", ...a); }

function digest(key) {
  return crypto.createHash("sha256").update("yqzd-card-v1:" + String(key)).digest("hex");
}

/** 生成 n 个卡密明文，返回 {keys:[明文], records:[摘要记录]}，并原子写入。 */
function generateCards(n = 1, opts = {}) {
  const count = Math.max(1, Math.min(500, parseInt(n, 10) || 1));
  const expiresAt = Number(opts.expiresAt) || 0; // 0 = 永不过期
  let cards = {};
  try { cards = JSON.parse(fs.readFileSync(CARDS_FILE, "utf8")); } catch (e) { cards = {}; }
  if (!cards || typeof cards !== "object" || Array.isArray(cards)) cards = {};
  const plain = [];
  for (let i = 0; i < count; i++) {
    let key;
    do {
      key = Array.from(crypto.randomBytes(KEY_LEN))
        .map((b) => ALPHABET[b % ALPHABET.length]).join("");
    } while (cards[digest(key)]); // 极小概率碰撞，重抽
    cards[digest(key)] = { createdAt: Date.now(), expiresAt, used: false, username: null, usedAt: 0 };
    plain.push(key);
  }
  atomicWrite(CARDS_FILE, cards);
  log(`generated ${count} card(s), total=${Object.keys(cards).length}`);
  return { keys: plain, count };
}

/** 校验卡密：返回 {ok, reason}。不修改状态。 */
function checkCard(key) {
  if (typeof key !== "string" || !key) return { ok: false, reason: "卡密不能为空" };
  const normalized = key.trim().toUpperCase().replace(/[\s-]/g, "");
  let cards = {};
  try { cards = JSON.parse(fs.readFileSync(CARDS_FILE, "utf8")) || {}; } catch (e) { cards = {}; }
  const rec = cards[digest(normalized)];
  if (!rec) return { ok: false, reason: "卡密无效" };
  if (rec.used) return { ok: false, reason: "卡密已被使用" };
  if (rec.expiresAt && Date.now() > rec.expiresAt) return { ok: false, reason: "卡密已过期" };
  return { ok: true, reason: "" };
}

/** 兑换卡密（绑定账号）。调用方须先确认账号已成功创建。 */
function redeemCard(key, username) {
  const normalized = String(key || "").trim().toUpperCase().replace(/[\s-]/g, "");
  let cards = {};
  try { cards = JSON.parse(fs.readFileSync(CARDS_FILE, "utf8")) || {}; } catch (e) { cards = {}; }
  const d = digest(normalized);
  const rec = cards[d];
  if (!rec || rec.used) return { ok: false, reason: rec ? "卡密已被使用" : "卡密无效" };
  if (rec.expiresAt && Date.now() > rec.expiresAt) return { ok: false, reason: "卡密已过期" };
  rec.used = true; rec.username = String(username || ""); rec.usedAt = Date.now();
  atomicWrite(CARDS_FILE, cards);
  log(`redeemed card -> user=${rec.username}`);
  return { ok: true, reason: "" };
}

/** 统计（给管理员看，不泄露摘要）。 */
function cardStats() {
  let cards = {};
  try { cards = JSON.parse(fs.readFileSync(CARDS_FILE, "utf8")) || {}; } catch (e) { cards = {}; }
  const all = Object.values(cards);
  return {
    total: all.length,
    used: all.filter((c) => c.used).length,
    unused: all.filter((c) => !c.used).length,
    expired: all.filter((c) => !c.used && c.expiresAt && Date.now() > c.expiresAt).length,
  };
}

function atomicWrite(file, data) {
  const tmp = file + "." + crypto.randomBytes(8).toString("hex") + ".tmp";
  const json = JSON.stringify(data, null, 1);
  const fd = fs.openSync(tmp, "wx", 0o600);
  try { fs.writeFileSync(fd, json, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/** 注册时必须提供卡密？ */
function requireCardKey() {
  return process.env.YQZD_REQUIRE_CARDKEY === "1";
}

module.exports = { generateCards, checkCard, redeemCard, cardStats, requireCardKey, CARDS_FILE };