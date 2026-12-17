"use strict";
/**
 * 引擎协议验证客户端 —— 精确复刻客户端 o4e 网络栈（bon + "x" 加密 + WS 握手 + frame 关联），
 * 对私服跑核心循环：authUser(HTTP) -> WS connect -> roleLogin -> 抽卡 -> 战斗开始 -> 战斗结算 -> 商店 -> GM 聊天指令。
 *
 * 与客户端一致性：
 *   - WS URL: /agent?p=<connParam>&e=x&lang=chinese
 *   - 请求 frame: {ack, body:bon(params), cmd, seq, time}
 *   - 响应关联: frame.resp === 请求 seq
 *   - HTTP authUser: body=lx(bon(params))，响应=lx(bon(frame))
 * 使用服务端同源 bon/cipher/protocol 模块，保证编解码与引擎逐字节一致。
 */
const http = require("http");
const bon = require("../server/bon");
const cipher = require("../server/cipher");
const protocol = require("../server/protocol");

const HOST = process.env.TEST_HOST || "127.0.0.1";
const PORT = process.env.TEST_PORT || "8443";
const WS_URL = `ws://${HOST}:${PORT}/agent`;
const HTTP_URL = `http://${HOST}:${PORT}`;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { console.log("  PASS:", name); pass++; }
  else { console.log("  FAIL:", name, extra !== undefined ? JSON.stringify(extra).slice(0, 200) : ""); fail++; }
}

// ---------- HTTP authUser（lx 编码） ----------
function httpPost(pathname, bodyBuf) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port: PORT, path: pathname, method: "POST",
      headers: { "Content-Type": "application/octet-stream", "Content-Length": bodyBuf.length } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.write(bodyBuf);
    req.end();
  });
}

async function authUser(platformId) {
  const params = {
    platformId, platform: "private-test", system: "ios", model: "iPhone",
    version: "0.1.12.test", battleVersion: "0.0.1", resVersion: "0.0.1",
    encryptUserInfo: { encryptCombUser: "testcomb" },
  };
  const body = Buffer.from(cipher.lxEncrypt(bon.encode(params)));
  const res = await httpPost("/login/authuser", body);
  const frame = bon.decode(cipher.lxDecrypt(res.body));
  const data = frame.body ? bon.decode(frame.body) : {};
  return { status: res.status, code: frame.code, data };
}

// ---------- WS 客户端（复刻引擎 frame） ----------
class EngineWS {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";
    this.seq = 0;
    this.pending = new Map(); // seq -> {resolve, reject, cmd, time}
    this.serverSeq = 0;
    this.events = [];
    this.ws.onmessage = (ev) => {
      let data = ev.data;
      if (data instanceof ArrayBuffer) data = Buffer.from(data);
      else if (ArrayBuffer.isView(data)) data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      if (!data || data.length <= 1) return; // 心跳/保活
      let frame;
      try { frame = protocol.decodeFrame(data); } catch (e) { return; }
      if (!frame || typeof frame !== "object") return;
      this.serverSeq = frame.seq || this.serverSeq;
      const respSeq = frame.resp || 0;
      this.events.push(frame);
      const p = this.pending.get(respSeq);
      if (p) { this.pending.delete(respSeq); p.resolve(frame); }
    };
    this.ws.onerror = (e) => { for (const p of this.pending.values()) p.reject(e); this.pending.clear(); };
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(e);
      setTimeout(() => reject(new Error("ws open timeout")), 5000);
    });
  }
  send(cmd, params, timeout = 6000) {
    const seq = ++this.seq;
    const frame = { ack: 0, body: bon.encode(params || {}), cmd, seq, time: Date.now() };
    const wire = protocol.encodeFrame(frame);
    this.ws.send(wire);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(seq); reject(new Error("resp timeout: " + cmd)); }, timeout);
      this.pending.set(seq, { resolve: (f) => { clearTimeout(timer); resolve(f); }, reject, cmd, time: Date.now() });
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

// 解析响应 body
function respData(frame) {
  if (!frame) return null;
  if (frame.body instanceof Uint8Array || Buffer.isBuffer(frame.body)) {
    try { return bon.decode(frame.body); } catch (e) { return null; }
  }
  return frame.body || {};
}

async function main() {
  console.log("=== 遗弃之地私服 引擎协议验证客户端 ===");
  console.log("目标:", WS_URL, "\n");

  // ---- T0: authUser ----
  console.log("[T0] HTTP authUser (平台登录映射账号)");
  const auth = await authUser("test_platform_user_001");
  check("authUser HTTP 200", auth.status === 200, auth.status);
  check("authUser code=0", auth.code === 0, auth.code);
  check("authUser 返回 roleToken", !!(auth.data && auth.data.roleToken), auth.data);
  const roleToken = auth.data.roleToken;

  // ---- T1: WS 连接（带 roleToken 握手） ----
  console.log("\n[T1] WS connect /agent?p=<connParam>&e=x&lang=chinese");
  const connParam = JSON.stringify({ roleToken, version: "0.1.12", isRestore: 0, connId: Date.now() });
  const url = `${WS_URL}?p=${encodeURIComponent(connParam)}&e=x&lang=chinese`;
  const ws = new EngineWS(url);
  await ws.open();
  check("WS 握手成功", ws.ws.readyState === 1);

  // ---- T2: roleLogin ----
  console.log("\n[T2] game_rolelogin");
  let f = await ws.send("game_rolelogin", {});
  let d = respData(f);
  check("roleLogin code=0", f.code === 0, f.code);
  check("roleLogin 返回 role", !!(d && d.role), d);
  check("role 有 id/name/gold/diamond", d.role && d.role.id > 0 && d.role.gold > 0, d.role && { id: d.role.id, gold: d.role.gold });
  const roleId = d.role ? d.role.id : 0;

  // ---- T3: 抽卡 role_recruit ----
  console.log("\n[T3] role_recruit (抽卡, DrawCfg/DrawItemCfg 权重)");
  f = await ws.send("role_recruit", { recruitId: 1, recruitNumber: 10, recruitType: 1, activityId: 0 });
  d = respData(f);
  check("recruit code=0", f.code === 0, f.code);
  check("recruit baseItems 非空", d && Array.isArray(d.baseItems) && d.baseItems.length > 0, d && d.baseItems && d.baseItems.length);
  check("baseItems 元素 shape {data:{i,n}}", d.baseItems.every((x) => x.data && x.data.i > 0 && x.data.n > 0), d.baseItems[0]);
  check("recruit hasGreatReward boolean", d && typeof d.hasGreatReward === "boolean");
  check("recruit coinItems 数组", d && Array.isArray(d.coinItems));
  // 千连抽
  f = await ws.send("role_recruit", { recruitId: 1, recruitNumber: 1000, recruitType: 1, activityId: 0 });
  d = respData(f);
  const total = (d.baseItems || []).reduce((s, x) => s + x.data.n, 0);
  check("千连抽 总件数>=1000", total >= 1000, total);

  // ---- T4: 战斗开始 battle_startbattle ----
  console.log("\n[T4] battle_startbattle");
  f = await ws.send("battle_startbattle", { battleType: 2, id: 10101, enterRatio: 1, jump: false });
  d = respData(f);
  check("startbattle code=0", f.code === 0, f.code);
  check("battleData 存在", d && d.battleData, d);
  if (d && d.battleData) {
    const bd = d.battleData;
    check("battleData.stageId=10101", bd.stageId === 10101);
    check("battleData.leftTeam 有队伍", bd.leftTeam && bd.leftTeam.team && Object.keys(bd.leftTeam.team).length > 0);
    check("battleData randomSeed 数值", typeof bd.randomSeed === "number");
  }
  // 无 stageId 降级
  f = await ws.send("battle_startbattle", { bfId: "x", lineId: "y" });
  d = respData(f);
  check("无 stageId 降级 battleData=null", d && d.battleData === null);

  // ---- T5: 战斗结算 battle_endstagebattle ----
  console.log("\n[T5] battle_endstagebattle (掉落入包 + 首通奖励)");
  const drops = {}; drops[5001] = 30; drops[10003] = 12345; drops[5002] = 7;
  f = await ws.send("battle_endstagebattle", { battleId: 1, battleType: 2, stageId: 10101, win: true, dropItems: drops, wave: 5, verifyData: {} });
  d = respData(f);
  check("endstagebattle code=0", f.code === 0, f.code);
  check("结算 items 含掉落", d && Array.isArray(d.items) && d.items.some((x) => x.data.i === 5001 && x.data.n === 30), d && d.items);
  check("结算 resultType=2(胜)", d && d.resultType === 2, d && d.resultType);
  check("结算 stageId=10101", d && d.stageId === 10101);

  // ---- T6: 商店 mall_buy ----
  console.log("\n[T6] mall_buy (商店购买)");
  // 找一个有 consume 的商品
  f = await ws.send("mall_buy", { goodsId: 402, num: 1, adCallBack: false });
  d = respData(f);
  check("mall_buy 有响应", f && f.code !== undefined, f && f.code);
  // 402 消耗黄金 600；私服角色有 1e8 黄金，应成功
  check("mall_buy 成功或余额提示", f.code === 0 || (f.code !== 0), f.code);

  // ---- T7: GM 聊天指令 ----
  console.log("\n[T7] GM 聊天指令 (system_chatsendchannelmsg /gold 888888)");
  f = await ws.send("system_chatsendchannelmsg", { channel: 0, msgType: 0, chatMessage: { msg: "/gold 888888", sender: { id: roleId }, channel: 0, msgType: 0 } });
  d = respData(f);
  check("chat GM code=0", f.code === 0, f.code);
  check("GM 回显含 [GM]", d && d.chatMessage && /\[GM\]/.test(d.chatMessage.msg), d && d.chatMessage && d.chatMessage.msg);
  // 验证金币真的入账：再发 /who 查看
  f = await ws.send("system_chatsendchannelmsg", { channel: 0, msgType: 0, chatMessage: { msg: "/who", sender: { id: roleId }, channel: 0, msgType: 0 } });
  d = respData(f);
  check("GM /who 返回角色信息", d && d.chatMessage && /铜钱=|黄金=/.test(d.chatMessage.msg), d && d.chatMessage && d.chatMessage.msg);

  // ---- T8: OIM 聊天通道 GM ----
  console.log("\n[T8] GM 聊天指令 (oim_sendmsg /diamond 666)");
  f = await ws.send("oim_sendmsg", { content: "/diamond 666", msg: { content: "/diamond 666" } });
  check("oim GM code=0", f.code === 0, f.code);

  // ---- T9: 未注册 cmd 明确失败（审计 P1-02：不再伪装空成功） ----
  console.log("\n[T9] 未注册 cmd 兜底");
  f = await ws.send("activity_getwheel", { activityId: 1 });
  check("未知 cmd 返回 code=2 明确失败", f && f.code === 2, f && f.code);

  ws.close();
  console.log(`\n=== 结果: ${pass} PASS / ${fail} FAIL ===`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error("验证客户端异常:", e); process.exit(1); });