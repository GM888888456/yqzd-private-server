# 阶段四：针对性修复候选清单（A/B/C/D/E）

> 生成：2026-12-13 · 分支基线：`fix/build15-persistence-diagnostics`（ec53f6c）
> 状态：**候选，未实施**。待 build15 诊断 IPA 真机阶段日志确认根因后，按置信度实施。
> 本次准备过程中在本地 18443 端口起了临时私服（YQZD_DATA_DIR=/tmp/yqzd-test-data）做复现实验，
> 所有"复现实验"均在本机完成、可重跑；未触碰线上 8443 服务、未改动任何服务端/客户端文件。

---

## 总览（按置信度与优先级）

| ID | 方向 | 候选 | 置信度 | 证据级别 |
|----|------|------|--------|----------|
| **D1** | WebSocket | 全局 serverSeq → 客户端 RecvQueue "over seq" 异常 → close(1000) 循环/卡100% | **极高（已复现）** | 本地复现实验 + 双端代码实锤 |
| C1 | HSDK/平台认证 | ucenter GET query 身份提取缺失 → cave 登录账号密码被丢弃 → 随机匿名账号 | **高（已复现）** | curl 复现 + 代码实锤 |
| C2 | HSDK/平台认证 | authUser 不读 `info` 字段 → token=anon_<时间戳> 随机 | **高（已复现）** | 模拟客户端复现 + 代码实锤 |
| C3 | HSDK/平台认证 | getLoginInfo 假成功只在 catch 生效（platformId 空 → anon，已知 bug #4） | 中 | BASELINE 已知 bug + patch 代码 |
| A1 | 原生启动/JS引擎 | main.js 启动链无兜底（System.import/adapter/import-map 失败即死） | 低-中 | 待诊断阶段标记定位 |
| A2 | 原生启动/JS引擎 | 0x8BADF00D watchdog：app 主动终止 + cocos 关闭挂起 >5s | 低 | 待诊断（exit 触发点不明） |
| B1 | Manifest/资源 | 资源链当前可用但"HTTP 200 ≠ 版本匹配"；game config(CDN)+index(本地) 混源 | 中 | 审计报告 + BASELINE |
| B2 | Manifest/资源 | capture-resources.js 全量本地化（脱离官方 CDN） | 中 | 工具已存在 |
| E1 | 角色登录 | roleLogin 响应 {role,isNew} 与客户端 RPC respType 兼容性未验证 | 低 | bon 跨实现已验证兼容 |
| E2 | 角色登录 | 角色/会话持久化（诊断分支已加固）+ isNew 语义 | 低 | state.persistence.test.js 通过 |

---

## D1 · WebSocket 全局 seq → 客户端 RecvQueue 异常（最高优先级，根因已实锤）

### 故障证据（本次复现实验 + 双端代码实锤）

**服务端**（`server/index.js`）：
- L31 `let serverSeq = 0;` —— **模块级全局**，跨所有连接共享、永不重置。
- L108 `const seq = ++serverSeq;` —— 每条业务响应递增（1 字节保活帧与 `_sys/` 帧提前 return 不计）。

**客户端**（`game-resources/Payload/src/chunks/bundle.d7717.js`，o4e-core 反混淆）：
- `Le.prototype.enqueue`（RecvQueue）：
  ```js
  e.prototype.enqueue=function(e){if(~~e.seq>0){if(e.seq<=this._seq)return;
    if(e.seq>this._seq+1)throw new Error("over seq: ".concat(e.seq," > ").concat(this._seq+1));
    this._seq=e.seq}this._arr.push(e)}
  ```
  客户端要求服务器响应 seq **逐连接连续**（首响应=1，之后 +1）；跳号即 throw。
- `addResp`：`this._recQueue.enqueue(t)` 在 try 内 → throw 落入 catch →
  `badResp++`（<3）→ `changeStateOnError()` → `isDirect=false`（connect options 无 sid）→
  **Reconnecting** → `onReconnectingEnter` → `cleanWS()` → `this._ws.close()`（**默认码 1000**）→
  `tryConnect()`（isRestore=1）→ `_sndQueue.restore()` 重发 rolelogin → 服务器回 seq+1 → 再 throw → **无限循环**。
- badResp 每轮在 Ce 成功后重置 0 → 永远到不了 3 → 不会进 Error 态 → **静默重连循环**（与实机"closeCode=1000 循环"一致）。

**复现实验**（本机 18443 临时私服，模拟客户端 RecvQueue 语义）：
```
conn1 fresh            => [{cmd:"game_rolelogin",seq:12,...},{THROW:"over seq: 12 > 1"}]
conn2 reconnect same   => [{cmd:"game_rolelogin",seq:13,...},{THROW:"over seq: 13 > 1"}]
conn3 reconnect x2     => [{cmd:"game_rolelogin",seq:14,...},{THROW:"over seq: 14 > 1"}]
conn4 other-client     => [{cmd:"game_rolelogin",seq:15,...},{THROW:"over seq: 15 > 1"}]
```
（服务器全局 seq 已因历史流量到 11+，每条新连接首响应即跳号。）

**与既有证据吻合**：
- BASELINE 已知 bug #2："rolelogin code=0 后客户端 ~100ms 主动关 WS（closeCode=1000）→ 重连 → 循环"——服务器日志 code=0 是**服务端自身**处理结果；客户端在 RecvQueue.enqueue 处 throw，**从未处理该响应**（doReceive 不会执行）→ 游戏卡 100%。
- "ack 实验已部署待验证"——ack 修的是 `_sndQueue.confirm`（restore 重发），与 RecvQueue throw 无关，**不能断根**（本候选解释了为何 ack 实验大概率无效）。
- 客户端重连时发 `&ack=<recQueue.seq>`（tryConnect 拼接 URL），说明协议本意就是**服务器按客户端进度续号**——私服全局 seq 是已知不兼容简化。

### 修改原因

服务器 seq 必须与客户端 RecvQueue 语义对齐：同一客户端（同 roleToken）重连时 seq 续接（客户端 `_recQueue._seq` 跨重连保留，cleanWS 不重置）；新客户端（新 roleToken）从 1 起。全局共享计数器在并发连接/重连/服务器重启后必然跳号。

### 修改文件列表

- `server/index.js`（onConnect + onFrame）

### 修复前后差异

**前**（index.js L31/L108）：
```js
let serverSeq = 0;
...
const seq = ++serverSeq;
```

**后**（候选实现，per-roleToken 续号 + 客户端 ack 作下限）：
```js
// 模块级：roleToken -> 上次发出的 seq（跨重连续号；新 roleToken 从 0 起）
const roleSeqMap = new Map();
...
onConnect(conn) {
  ...
  const roleToken = connParam.roleToken || "";
  // 客户端重连时带 &ack=<recQueue.seq>（最后收到的服务器 seq）；服务器重启后 map 丢失时用它兜底
  const clientAck = parseInt(conn.query.ack || "0", 10) || 0;
  const prev = roleSeqMap.get(roleToken) || 0;
  conn.meta.seqBase = Math.max(prev, clientAck);   // 下一响应从 seqBase+1 起
  ...
},
onFrame(conn, payload) {
  ...
  const seq = ++conn.meta.seqBase;
  roleSeqMap.set(connParam.roleToken || conn.meta.username, conn.meta.seqBase);
  ...
}
```
（可选加固：`roleSeqMap` 持久化到 data/ 防服务器重启丢号；或 onConnect 时若 map 无记录且客户端 ack>0 则以 ack 为基。）

### 回归测试

1. **新增 RecvQueue 语义测试**（`server/ws-recvqueue.test.js`，node:test）：复刻客户端 `Le.enqueue`（≤_seq 丢弃 / >_seq+1 throw），断言：
   - 新连接首响应 seq=1；
   - 同 roleToken 重连后续号（2,3,…）；
   - 两连接并发 interleaving 各自连续；
   - 服务器"重启"（map 清空）后客户端带 `&ack=N` 重连 → 首响应 ≥ N+1。
2. `verify/engine-client.js` 30/30 PASS 保持（本候选不改响应内容，仅改 seq 来源）。
3. 真机：装 b15 诊断 IPA → 服务器日志应出现 rolelogin 后**不再**有 close(1000) 循环；boot 标记应推进到 `role-login-response-ok` → `game-login-ok`。

### 可回滚方案

单文件改动：`git revert` 该 commit 或 `git checkout main -- server/index.js` 后重启（`systemctl restart yqzd` / nohup 重拉）。数据无迁移（seq map 纯内存/可选文件，删除 data/role_seq_map.json 即可）。

---

## C1 · ucenter GET query 身份提取缺失（cave 登录账号密码被丢弃）

### 故障证据（curl 复现 + 代码实锤）

**复现实验**（本机 18443）：
```
$ curl "http://127.0.0.1:18443/ucenter-app-server/v1/account/login?accountNum=testcave&password=secret123"
→ data.platformId = "ucenter_anon_7840f7a6fc41"   ← 随机匿名！
服务器日志: ucenter GET ... body=0B identity=ucenter_anon_7840f7a6fc4 user=ucenter_ucenter_anon
accounts.json 新增: "ucenter_ucenter_anon"          ← 账号名也是随机的
```
输入 `accountNum=testcave&password=secret123`，输出身份与输入**完全无关**。

**代码实锤**（`server/platform-auth.js` L164-180）：
- `handleUcenterRequest(req, res, pathname, query)` —— `query` 参数**传入但从未使用**；
- 身份提取只读请求体 `rawBody`：明文 JSON → JSON 内 base64 密文 RSA 解密 → 整体 RSA 密文 → 设备头 → **随机 `ucenter_anon_<hex>`**。
- GET 请求 body=0B → 直接落到随机匿名。

**cave 登录链路**（`tools/patch_build13.py` L96/L228）：build13/14 私服账号密码 UI 的登录按钮发
`GET /ucenter-app-server/v1/account/login?accountNum=%@&password=%@` —— **凭证在 query string，私服完全无视**。
后果：用户输入的账号/密码被丢弃，每次 cave 登录创建**新的随机匿名账号+新角色**（roleId 递增），"账号密码登录"名存实亡。

### 修改原因

cave 登录是 build13/14 设计的私服登录入口，其凭证走 query；私服 ucenter 端点必须从 query（及 body）提取身份，否则登录映射到随机账号，角色永不复用。

### 修改文件列表

- `server/platform-auth.js`（handleUcenterRequest）

### 修复前后差异

**前**：
```js
const idObj = extractUcenterIdentity(raw);
let identity = pickIdentityString(idObj);
// ...设备头兜底... 
if (!identity) identity = "ucenter_anon_" + crypto.randomBytes(6).toString("hex");
```

**后**（候选）：
```js
// 1) query 优先（cave GET 登录 / 运行时拼 path 的 GET 接口）
const q = new URLSearchParams(query || "");
for (const k of ["accountNum", "username", "account", "phone", "phoneNumber", "uid", "userId", "token", "platformId"]) {
  const v = q.get(k);
  if (v && v.length > 0) { identity = v; break; }
}
// 2) body 三级提取（现有逻辑保留）
if (!identity) { const idObj = extractUcenterIdentity(raw); identity = pickIdentityString(idObj); }
// 3) 设备头兜底（保留）…… 4) 随机匿名（保留，最后手段）
```
（可选：query 里同时有 accountNum+password 时记日志便于核对；password 不入日志。）

### 回归测试

1. curl 复测：`GET /ucenter-app-server/v1/account/login?accountNum=testcave&password=secret123` →
   `data.platformId="testcave"`、`data.accountId` 稳定、accounts.json 出现 `ucenter_testcave`（或映射到已有账号）。
2. 同账号两次登录 → 同一 roleId（角色复用）。
3. POST body 登录（现有路径）不受影响（回归：VERIFICATION.md 十六节 curl 用例）。
4. 无凭证请求仍走匿名兜底（不 500）。

### 可回滚方案

单文件：`git checkout main -- server/platform-auth.js` 重启。账号数据无破坏（只影响新登录映射）。

---

## C2 · authUser 不读 `info` 字段 → 随机 anon token

### 故障证据（模拟真实客户端复现 + 代码实锤）

**复现实验**（本机 18443，按 login-manager 真实参数构造）：
```
请求: POST /login/authuser  body=lx(bon({platform:"hortor-mix",
      info:JSON.stringify({encryptCombUser:"pvt_fake_comb",platformId:"pvt_fake_user"}),
      scene:0, referrerInfo:"", clientInfo:{...}, platformId:""}))
服务器日志: authUser user=hortor-mix_anon_1797130 token=anon_17971309907 -> roleId=100003
（第二次）  token=anon_17971309970 -> roleId=100003     ← token 随时间戳变化！
```
客户端把 `encryptUserInfo` 放在 **`info`** 字段（login-manager：`f.authUser({platform:…, info:u, …, platformId:o})`，u=JSON.stringify(encryptUserInfo)），
而 `server/http-server.js` handleAuthUser L92-94 只读：
```js
const platformId = (params && (params.platformId || params.platformid || params.uid)) || "";
const encUser = (params && (params.encryptUserInfo || params.userInfo)) || "";
const token = String(platformId || encUser || "anon_" + Date.now());
```
→ `platformId=""`（真机 getLoginInfo 成功但 platformId 空，已知 bug #4）且 `encryptUserInfo` 字段名不匹配（客户端叫 `info`）→ **token = "anon_"+时间戳，每次登录随机**。

### 修改原因

authUser 是游戏 JS 登录主通道（LoginService）。身份必须稳定（同一设备/平台 → 同一账号 → 同一角色），否则每次登录新建账号+角色，进度丢失、角色表膨胀。`info` 字段是客户端 encryptUserInfo 的实际载体，必须解析。

### 修改文件列表

- `server/http-server.js`（handleAuthUser）

### 修复前后差异

**前**：
```js
const platformId = (params && (params.platformId || params.platformid || params.uid)) || "";
const encUser = (params && (params.encryptUserInfo || params.userInfo)) || "";
const token = String(platformId || encUser || "anon_" + Date.now());
```

**后**（候选）：
```js
const platformId = (params && (params.platformId || params.platformid || params.uid)) || "";
// 客户端 encryptUserInfo 实际在 info 字段（JSON 字符串）；兼容 encryptUserInfo/userInfo 对象
let encUser = (params && (params.encryptUserInfo || params.userInfo)) || "";
if ((!platformId || !encUser) && params && typeof params.info === "string") {
  try {
    const o = JSON.parse(params.info);
    if (o && typeof o === "object") {
      if (!platformId && o.platformId) platformId = String(o.platformId);
      if (!encUser) encUser = JSON.stringify(o);   // 或 o.encryptCombUser
    }
  } catch (e) { /* info 非 JSON -> 忽略 */ }
}
const token = String(platformId || encUser || "anon_" + Date.now());
```
（与 C3 联动：C3 修客户端让 platformId 非空后，此处的 info 解析是服务端兜底，双保险。）

### 回归测试

1. 模拟真实客户端 authUser（info 字段 + platformId=""）→ 日志 `token=pvt_fake_user`（或解析出的 platformId），**不再** `anon_<时间戳>`。
2. 同一 info 两次 authUser → 同一账号/roleId。
3. 现有 verify/engine-client.js authUser 用例（platformId 显式传入）不受影响。
4. info 非 JSON / 缺失 → 回退 anon（不 500）。

### 可回滚方案

单文件：`git checkout main -- server/http-server.js` 重启。

---

## C3 · getLoginInfo 假成功只在 catch 生效（platformId 空 → anon，已知 bug #4）

### 故障证据

- BASELINE 已知 bug #4："fakeonline getLoginInfo 假成功只在 catch 时生效，真机 getLoginInfo 成功返回但 platformId 空 → 走 anon 分支"。
- `tools/patch_main_bundle_fakeonline.py` E1/E2：`getLoginInfo(){return o.getLoginInfo().catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}` —— 仅**原生调用 reject** 时才返回假身份；原生成功但 platformId 空时假身份不生效。
- 后果：authUser 收到 platformId="" → 与 C2 叠加 → 随机 anon 账号。

### 修改原因

让假身份在"原生成功但字段空"时也生效，platformId 稳定为 `pvt_fake_user`（或 cave 登录的真实账号），登录链路身份唯一。

### 修改文件列表

- `resources/main/index.6585a.js`（E1/E2 patch 升级；或 `tools/patch_main_bundle_fakeonline.py` 重新生成）
- 联动：C2（服务端 info 解析兜底）

### 修复前后差异

**前**（E1）：
```js
getLoginInfo(){return o.getLoginInfo().catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}
```
**后**（候选：成功但空字段也覆盖）：
```js
getLoginInfo(){return o.getLoginInfo().then((r=>(r&&r.platformId)||(r&&r.rawInfo&&r.rawInfo.platformId)?r:{platformId:"pvt_fake_user",rawInfo:{}})).catch((()=>({platformId:"pvt_fake_user",rawInfo:{}})))}
```
（注意：需保持 bundle 语法；改后 `node --check resources/main/index.6585a.js` + 重新下发资源，**免重装 IPA**。）

### 回归测试

1. `node --check` 通过；patch 锚点唯一性（仿 patch_boot_diagnostics.py --check 模式）。
2. 真机：authUser 日志 platformId=pvt_fake_user（或 cave 账号），非空。
3. 与 C2 叠加验证：连续登录同一账号。

### 可回滚方案

资源文件回退：`git checkout <基线commit> -- resources/main/index.6585a.js` 后重启私服（资源即时下发生效，客户端无需重装）。

---

## A1 · main.js 启动链无兜底（SIGKILL 排查方向，待诊断定位）

### 故障证据

- build13/14 SIGKILL（0x8BADF00D，登录前终止）：资源加载全 200、**从未建 WS**、登录 cave 未 reaching（BASELINE 已知 bug #1 / VERIFICATION.md 二十三）。
- 诊断分支已加 [boot] 阶段标记（`game-resources/Payload/main.js`：main-js-enter → system-import-start → application-module-ok → engine-import-ok → application-init-ok → post-base-init → manifest-start → hsdk-init-start/ok → application-start → application-start-ok；游戏侧 8 个标记由 `tools/patch_boot_diagnostics.py` 注入，CI `--check` 锚点已验证）。
- **当前 main.js 的失败面**：`System.import('./application.4f911.js')` / `System.import('cc')` / `require('jsb-adapter/engine-adapter.js')` / `application.init(cc)` / `application.start()` 任一同步 throw 或 reject 都只进最外层 `.catch`（console.error），**无重试、无降级、无错误上报**；`require()` 同步异常（如文件缺失）甚至不会进 promise 链。
- import-map 仅 `{"imports":{"cc":"./cocos-js/cc.eabdf.js"}}`——`application.4f911.js`/`system.bundle` 等靠 SystemJS warmup defaultHandler 解析，解析失败即断。

### 修改原因

SIGKILL 发生在登录前，需要诊断标记先定位断点阶段；main.js 是 JS 启动唯一入口，其失败面（import/adapter/init）是 A 方向第一嫌疑。加兜底+错误上报可把"静默死亡"变成"可见错误"。

### 修改文件列表

- `game-resources/Payload/main.js`（诊断 IPA 已含标记；候选再加错误上报）

### 修复前后差异（候选，示意）

**前**（现有 catch）：
```js
}).catch((err) => {
    globalThis.__pvtBootMark("main-catch");
    console.error(err.toString() + ', stack: ' + err.stack);
});
```
**后**（候选：错误标签上报 + require 兜底）：
```js
}).catch((err) => {
    globalThis.__pvtBootMark("main-catch");
    try { globalThis.__pvtBootMark("main-catch-" + String(err && err.name || "err").slice(0, 24)); } catch (_) {}
    console.error(err.toString() + ', stack: ' + err.stack);
});
// require 兜底：System.import 前对关键模块做存在性检查/降级（候选，视诊断结果决定）
```
（注：__pvtBootMark 只接受 [a-z0-9-]{1,48}，错误标签需 sanitize。）

### 回归测试

1. `node --check game-resources/Payload/main.js`；CI node-checks 保持绿。
2. 诊断 IPA 真机：服务器日志 [boot] 序列定位最后阶段；若 main-catch 出现，错误标签指明断点。
3. 现有 build-b15-diagnostic-ipa.yml 构建链路不变（main.js 替换逻辑已校验基线一致）。

### 可回滚方案

main.js 属 IPA 内文件：回退 = 用基线 main.js 重新打包（build_b15_diagnostic_ipa.sh 已校验原始 main.js 与基线一致，可复用其校验逻辑还原）。

---

## A2 · 0x8BADF00D watchdog（app 主动终止 + cocos 关闭挂起 >5s，待诊断）

### 故障证据

- `.ips`：EXC_CRASH/SIGKILL，termination `0x8BADF00D "Failed to terminate gracefully after 5.0s"` + `WatchdogEvent: process-exit`——**app 主动发起终止**，cocos 引擎关闭挂起 >5s，FrontBoard 强杀（VERIFICATION.md 二十三）。
- 触发点不明：游戏层 exitGame/exit（错误路径 showModal 回调里有 `e.exitGame()`）、原生层、或 JS 致命错误后的退出链。b9-12 死在登录 cave（已根治），b13/14 死在资源加载期（登录前）。

### 修改原因

SIGKILL 是"app 决定退出但引擎关不掉"——需要先定位**谁发起退出**（诊断标记 + .ips 时间线），再决定：(a) 阻断退出触发点（如错误路径不 exit）；(b) 原生侧退出抑制/cocos 关闭超时修复（AppSDK 二进制 patch，成本高）；(c) 若退出由 JS 异常触发，修异常源（回到 A1/B/E）。

### 修改文件列表（视诊断结果）

- 候选1：`resources/game/index.6f563.js`（错误路径 exitGame 拦截）
- 候选2：AppSDK 二进制（原生退出抑制）——需 capstone 定位，成本高，最后手段

### 修复前后差异

待诊断。方向：在 exitGame/exit 调用点加 boot 标记或拦截（`__pvtBootMark("exitgame-call")`），先看清退出发起方。

### 回归测试

真机 .ips + [boot] 日志对照；退出触发点定位后按对应候选回归。

### 可回滚方案

同 A1（资源/IPA 文件级回退）。

---

## B1 · 资源链"HTTP 200 ≠ 版本匹配"（加固候选，非当前故障根因）

### 故障证据

- 本次审计（`tools/audit-startup-resources.js` 对本机 18443）：**66 bundle 全 200，0 failures**——资源链当前**可用**（CDN 回源活着）。
- 但：`main`→local（patched 158972B）、`game`→**config 来自 CDN（官方 867B）+ index 来自本地（patched 9.9MB）**、`resources`（preload！）→**全 CDN**（config 446KB + index 605B）。
- BASELINE："HTTP 200 不能证明内容版本匹配"；"resources 预加载资源及多数其他 bundle 仍需检查 CDN 回源"。
- `game` 的 cc.config 来自官方 CDN、index 来自本地 patched——版本一致性目前**仅靠文件名同 hash（6f563）维持**，无内容级校验。
- SIGKILL 排查方向之一（VERIFICATION.md 建议②）："resources 包 src=cdn 内容是否匹配私服"。

### 修改原因

若 CDN 内容与 settings 声明版本不符（或 CDN 死亡/限流），启动资源加载失败 → 卡死/闪退。私服版应**内容可控**：关键 bundle（至少 preload 的 resources/main/game）本地化或内容校验。

### 修改文件列表

- 候选1：`resources/`（用 `tools/capture-resources.js` 全量抓取本地化，脱离官方 CDN）
- 候选2：`tools/audit-startup-resources.js`（增强：内容哈希 vs settings 版本校验、CDN 不可达告警）
- 候选3：`server/http-server.js`（serveResource：CDN 回源失败时的本地兜底/明确错误）

### 修复前后差异（候选1 示意）

```bash
node tools/capture-resources.js ../resources   # 全量 bundle 抓到本地
# 之后 serveResource 本地优先命中，CDN 仅作补充
```
（注意：capture 后 main/game 的 patched 文件需保留本地版本，capture 脚本会覆盖——需排除或合并。）

### 回归测试

1. 审计工具重跑：所有 bundle `source=local`、0 failures。
2. 断开 CDN（改 YQZD_CDN_ORIGIN 为不可达地址）→ 审计仍 0 failures（纯本地）。
3. 真机启动资源加载全 200 且字节数与本地一致。

### 可回滚方案

资源目录级回退：恢复 capture 前的 resources/（git 或备份）；serveResource 改动单文件 revert。

---

## B2 · manifest {bundleVers:{}} 设计确认（保持，不修）

### 故障证据

- `server/http-server.js` L38-43：MANIFEST_RESPONSE={bundleVers:{}} 是**有意设计**——避免 load-manifest 把官方 bundleVers/env 拷入客户端（丢 fakeonline patch、引向官方版本）。
- build6 已修 load-manifest 404/畸形 manifest 的 TypeError 链（VERIFICATION.md 十：10/10 PASS）。
- 本次审计：manifest 200、bundleVersKeys=0、客户端沿用内置 settings（main=6585a patched）。

### 修改原因

无需修改。列为候选仅防"有人把 manifest 改成真实版本清单"回退此设计。

### 修改文件列表

- 无（保持现状）

### 回归测试

审计工具 manifest 检查（INVALID_MANIFEST_SHAPE 不触发）。

### 可回滚方案

N/A（无改动）。

---

## E1 · roleLogin 响应与客户端 RPC respType 兼容性（待诊断）

### 故障证据

- 服务器 `game_rolelogin` 返回 `{role: toClientRole(), isNew}`（handlers.js L60-66）；`game_getserverinfo` 已修 serverInfo（L73-80，decodeServerCfg 修复在位）。
- **bon 跨实现兼容已验证**（本次实验）：服务端 bon.js 与客户端 bundle.d7717.js bon.mjs **字节级一致**（role 对象双向 round-trip SEMANTIC OK，byte-level identical；Map/Date/负数/大数/浮点全兼容）。
- 但客户端 `getData()` 的 **toTyped 类型转换**（`be(rawData, e, t)`，按 RPC respType 转换）未验证；login-manager roleLogin 成功路径有 `[b6]` try/catch 兜底（throw 被吞、return true）——即使响应结构不完全匹配，客户端也不会崩，但可能**静默拿到错误数据**。
- D1 修复前，客户端根本处理不到 roleLogin 响应（RecvQueue throw）——E1 的验证依赖 D1 先修。

### 修改原因

D1 修复后若客户端仍卡（role-login-response-ok 后无 game-login-ok），嫌疑转向响应结构/类型转换。候选：按客户端 RPC respType 补全响应字段（如 userInfo.img、uKey、缺失的顶层字段）。

### 修改文件列表

- `server/handlers.js`（game_rolelogin 响应体）
- `server/state.js`（toClientRole 字段）

### 修复前后差异

待诊断。方向：toClientRole 补齐客户端期望字段（对照客户端 RoleLoginR/角色模型反混淆），或响应加 `user` 字段（客户端 `c.setValue(rawData.user)` 用的是 authUser 的 user，但 roleLogin 响应可能也被下游读取）。

### 回归测试

1. D1 修复 + 真机：boot 标记推进到 game-login-ok。
2. verify/engine-client.js 30/30 保持。
3. 若改 toClientRole：跨实现 bon round-trip 测试（复用本次 /tmp/client-bon.cjs 方法）。

### 可回滚方案

单文件 revert（handlers.js/state.js）。

---

## E2 · 角色/会话持久化 + isNew 语义（诊断分支已加固，低优先级）

### 故障证据

- 诊断分支已实现 roles.json/sessions.json 原子持久化 + 启动恢复 + 损坏快照 fail-closed（state.js L191-274；state.persistence.test.js 跨进程恢复测试 + 损坏保护测试，CI 绿）。
- 残留：`isNew = !role._loggedOnce`（内存态）——服务器重启后 isNew 重置为 true（角色数据仍在，仅标志位）；`saveRoleSeq()` 在 getOrCreateRole 中调用（BASELINE 旧 bug 已修）。
- 本次复现：临时数据目录下角色创建/会话正常（roleId 100001+ 递增）。

### 修改原因

低风险加固项：isNew 语义可改为持久化（roles.json 记 loggedOnce）；非当前故障根因。

### 修改文件列表

- `server/state.js`（RoleState 增加 loggedOnce 持久化字段）
- `server/handlers.js`（isNew 读取持久化字段）

### 修复前后差异

**前**：`const isNew = !role._loggedOnce; role._loggedOnce = true;`（内存态）
**后**：`const isNew = !role.loggedOnce; role.loggedOnce = true;`（persistRoles 快照含 loggedOnce）

### 回归测试

state.persistence.test.js 扩展：重启后 isNew=false；现有测试保持。

### 可回滚方案

单文件 revert + 删除 data/roles.json 中新增字段（无破坏）。

---

## 实施顺序建议（待诊断确认后）

1. **D1**（实锤根因，服务器单文件，免重装）→ 真机验证 close 循环是否断根、boot 标记是否推进。
2. **C1 + C2**（实锤 bug，服务器侧，免重装）→ cave 登录账号复用 + authUser 身份稳定。
3. 按诊断结果：A1/A2（若 SIGKILL 仍在）或 E1（若 roleLogin 后仍卡）。
4. C3（客户端 bundle，需资源下发生效）与 B1（资源本地化）按需。

## 附：本次准备过程的验证记录（可重跑）

- 临时私服：`YQZD_DATA_DIR=/tmp/yqzd-test-data PORT=18443 node server/index.js`（未触碰线上 8443）。
- `TEST_HOST=127.0.0.1 TEST_PORT=18443 node verify/engine-client.js` → **30 PASS / 0 FAIL**。
- `YQZD_SERVER_URL=http://127.0.0.1:18443 node tools/audit-startup-resources.js` → 66 bundle / 0 failures（65 cdn + 1 local）。
- bon 跨实现兼容：服务端 bon.js vs 客户端 bundle.d7717.js bon.mjs → 字节级一致（role 对象双向 SEMANTIC OK）。
- RecvQueue seq 复现：4 连接均 THROW "over seq"（见 D1）。
- ucenter GET query / authUser info 复现：见 C1/C2。
- `python3 tools/patch_boot_diagnostics.py --check` → 8 锚点全部验证（未写入，deploy 时应用）。
- CI（GitHub Actions）：fix/build15-persistence-diagnostics 分支 Node.js checks + b15 IPA 构建 **success**。