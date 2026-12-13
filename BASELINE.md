# 遗弃之地私服版 — 基线版本说明（BASELINE）

> 归档时间：2026-12-13 · 归档目的：后续开发/维护基线
> 本次只整理源码 + 资源 + 上传，未修改服务器运行状态、未重启服务、未删除文件。

---

## 一、项目概述

遗弃之地（mousegame-mobile，com.hortor.yqzd.pvt，v1.0.16）私服版：官方 IPA 客户端 + AppSDK/main bundle 二进制 patch + Node.js 私服（HTTP + WS + 资源下发 + 平台代理 + 引擎协议 + GM）。客户端连私服 `103.149.93.127:8443`，资源本地优先 + CDN 回源，登录走私服 ucenter/kms 认证。

- **服务端**：纯 Node.js 内置模块（http/fs/path/crypto），**零 npm 依赖**，无 package.json。`server/` 13 文件 2317 行。
- **客户端适配**：`tools/patch_build*.py`（build6-14 二进制 patch）+ `resources/`（patched bundles，本地下发）。
- **完整游戏资源**：`game-resources/Payload/mousegame-mobile.app/`（官方 IPA 提取，96M/351 文件，保留原结构）。

---

## 二、当前运行状态（归档时快照，未改动）

| 项 | 值 |
|---|---|
| 进程 | `node index.js`，pid 623397（父 623382 ack 实验 bash wrapper），etime ~1h11m，RSS ~177MB |
| 监听 | `0.0.0.0:8443`（LISTEN，HTTP + WS `/agent`） |
| health | `GET /health` → 200 |
| Node.js | v24.22.2 |
| npm | 11.19.1（项目零 npm 依赖，未使用） |
| 引擎协议回归 | 30/30 PASS（verify/engine-client.js） |
| 数据目录 | `data/`（accounts.json / role_seq.json / kms_keypair.json / server.log / server.pid，运行时生成，不入库） |

启动：`cd server && node index.js`（默认 PORT=8443 HOST=0.0.0.0，见 `.env.example`）。

---

## 三、已完成功能

### 服务端（server/）
1. **HTTP 服务**（http-server.js）：资源下发 `/ios/remote/<bundle>/...`（本地 `resources/` 优先，缺失回源 CDN `sw-yqzd-res.hortorgames.com`）；平台代理 `/kms-server`、`/ucenter-app-server`、`/sapi`、`/comb-*` 等 11 前缀（回源 + 兜底 `{meta:{errCode:0},code:0,data:{}}` 超集信封）。
2. **WS 服务**（ws-server.js + protocol.js）：自实现 WebSocket（RFC6455 帧编解码），connVer=2 协议（onopen 直接 Running，无 [3] 握手；1 字节保活 [0]）。
3. **引擎协议**（handlers.js + game-logic.js + protocol.js）：`game_rolelogin`、`game_getserverinfo`、`system_getsystemconfig`、游戏 RPC（抽卡/战斗/商店/关卡等）、GM 指令（gm-commands.js：gold/level/unlock/spawn/win/killall/give/seed/help）。
4. **账号/角色持久化**（state.js）：accounts.json（username→passwordHash/salt/platformTokens/roleIds）、role_seq.json、session 管理、roleToken 映射。
5. **平台登录认证**（platform-auth.js）：`/ucenter-app-server/*` 回 `{meta:{errCode:0},data:{token,platformId,userInfo}}`（token 复用 mapPlatformToken+createSession）；`/kms-server/api/v1/key/public` 回私服 RSA-2048 公钥（kms_keypair.json 持久化）；身份三级 best-effort（明文 JSON→base64 密文 RSA 解密→整体密文解密→设备头/匿名兜底）。
6. **配置加载**（config-loader.js）：从 `YQZD_CFG_DIR` 读 configs_v1016_解包.json（抽卡池/物品/奖励/关卡/商店/天书/鬼仆表），建 getById 查询结构。
7. **cipher.js / lz4.js / bon.js**：客户端协议加解密 + lz4 压缩 + bon 序列化（与客户端二进制对齐）。

### 客户端适配（tools/ + resources/）
1. **URL patch**（patch_appsdk_urls.py / patch_client_v1016.py）：AppSDK 28 处官方 URL → 私服（hortorgames 残留=0）。
2. **弹窗源头击杀**（patch_build8.py P3）：`showNoNetworkAlert` IMP 0x790a8 首指令→ret（弹窗永不创建，exit 崩溃路径死代码）。build7 P1（isReachable 恒可达）+ P2（viewDidLoad 门跳过）保留。
3. **manifest 防御**（build6 JS）：loadManifest v.ok + 结构校验 + delegate 守卫（防 TypeError init 链 reject）。
4. **fakeonline**（patch_main_bundle_fakeonline.py）：main bundle weakLogin/HSDK.init/getLoginInfo 假成功 → pvt_fake_user（匿名登录兜底）。
5. **账号密码登录 UI**（patch_build13.py）：HTLoginUtils pushLoginVCisOutOPen 门（0x5e5e8）→ cave → UIAlertController 私服登录 UI（账号+密码），官方同款 getTopViewController presenter 弹出；字符串构造改手动静态 CFString 结构体（零 CF 函数调用，根治 b9-12 四次崩）。
6. **resources/**（patched bundles）：game/index.6f563.js（roleLogin 成功路径 try/catch + business/share 假掉）、main/index.6585a.js（fakeonline）等，本地 src=local 下发。

### 验证
- **verify/engine-client.js**：引擎协议回归 30/30 PASS。
- **curl 实测**：ucenter login → token+userInfo；kms 公钥 → RSA-2048；RSA 往返（公钥加密→私钥解出 identity→回 token）。

---

## 四、未完成功能

1. **build13/14 SIGKILL（登录前终止）未解决**——见"已知 Bug"。
2. **账号/角色持久化加固**——当前内存态（session/role 不持久化），私服重启即丢，客户端需走兜底重建（不崩但角色重置）。state.js 的 `saveRoleSeq()` 定义但从未调用 → 重启后 roleId 从 100001 重发。加固项：RoleState 构造后补 `saveRoleSeq()`。
3. **真机登录全链路 NOT TESTED**——静态/curl/反汇编级 PASS，真机未测（无 iOS 设备）。
4. **游戏资源 CDN 回源内容匹配**——resources 包 src=cdn（回源 hortorgames.com），私服版拉官方 CDN 资源，内容是否匹配私服待查。

---

## 五、已知 Bug

1. **build13/14 SIGKILL（0x8BADF00D watchdog，登录前终止）**——`.ips` termination reason `0x8BADF00D "Failed to terminate gracefully after 5.0s"` + `WatchdogEvent: process-exit`。app 主动发起终止，cocos 引擎关闭挂起 >5s，FrontBoard 强杀。服务器日志：资源加载全 200 但**从未建 WS 连接**，登录 cave 根本没 reaching。**非登录 cave 问题**（b9-12 死在登录，b13 死在资源加载期）。主二进制与 build8 未动。**疑似服务器/资源/环境侧**（server 08:54 重启副作用？资源完整性？CDN 内容？）。build14 修不了（SIGKILL 在登录前）。
2. **"卡 100%"（WS close 循环）**——rolelogin code=0 后客户端 ~100ms 主动关 WS（closeCode=1000）→ 重连 → 循环。ack 实验（pid 623397，ack=frame.seq 确认帧）已部署，待真机验证是否断根。
3. **官方第三方登录（Apple/微信）私服环境不可用**——定向官方平台，私服环境做不了。需私服账号密码登录（build13/14 cave UI）或匿名兜底。
4. **authUser platformId 空**——fakeonline getLoginInfo 假成功只在 catch 时生效，真机 getLoginInfo 成功返回但 platformId 空 → 走 anon 分支。不影响流程（anon 账号照常 rolelogin）。

---

## 六、最近一次失败操作

**build13/14 真机闪退（SIGKILL，09:31/09:45 本地）**——用户装 build13（presenter 加固版）/build14，加载完鼠玩工作室 logo → 资源加载页面 → 立马闪退。`.ips`（0931.ips）实锤：EXC_CRASH/SIGKILL，termination `0x8BADF00D`，app 主动终止（process-exit），cocos 引擎关闭挂起 >5s。**服务器日志：资源加载全 200 但从未建 WS 连接，登录 cave 没 reaching**。yqzd-loginui 结论：SIGKILL 是登录前终止（服务器/资源/环境侧），非登录 cave，build14 修不了。**未解决**——需服务器/资源侧深挖（游戏逻辑 fatal / 资源完整性校验 / CDN 内容 / server 重启副作用）。

---

## 七、WebSocket 实现与排查

### 实现
- **ws-server.js**：自实现 WebSocket（RFC6455 帧编解码，encodeFrame/decodeFrame），无 ws 库依赖。
- **协议**：connVer=2（game bundle NetworkManager.connect @3091165 实锤）。onopen 直接 changeState(Running)，无 [3] 握手（connVer>=3 才需）。onRunningEnter：connVer===2 → doSend(ze)，ze=1 字节 [0]（心跳）→ 服务器回 1 字节保活 [0] → 客户端 addResp: byteLength<=1 → return 忽略。
- **端点**：`ws://HOST:PORT/agent`。
- **ack 实验**（pid 623397）：index.js onFrame 响应 `ack: frame.seq`（原 ack:0 → _sndQueue 永不 confirm → restore 重发 rolelogin）。

### 排查
- **WS close 循环**（closeCode=1000）：rolelogin code=0 后客户端 ~100ms 主动关 WS → RPC 层 changeStateOnError→Reconnecting → connectRetryMinInterval:1e3（1s）→ 重连 → _sndQueue.restore 重发 rolelogin seq=1 → 循环。closeCode=1000（正常关闭）= 客户端游戏层主动关，非传输错误/非协议问题。
- **ack 实验**：消除 _sndQueue 未确认重发（ack=0→restore）。待真机验证是否断根。
- **o4e-core 反混淆**（src/chunks/bundle.d7717.js）：socket.close()/cleanWS() 默认码 1000；connect() 先关旧 socket；RPC 重连 connectRetryMinInterval=1s。

---

## 八、登录接口实现与排查

### 实现
- **官方登录界面**：HTMainLoginVC（原生 VC，用户 agreement checkbox + 微信/Apple 登录按钮）。唯一显示门 = `-[HTLoginUtils pushLoginVCisOutOPen:withHandler:]` IMP 0x5e5e8（全二进制唯一收敛点）。
- **私服账号密码登录**（build13/14）：patch 门 0x5e5e8 → cave（__text 0xcbe1e8 死区）→ UIAlertController「Private Server Login / Account & Password」+ 账号/密码输入框 + Login/Cancel。官方同款 `[HTUtills getTopViewController]` presenter 弹出。登录 → GET `/ucenter-app-server/v1/account/login?accountNum=&password=` + 原生桥 sendMessage("user-visitorlogin", errCode=0) → JS weakLogin resolve → 进游戏。取消 → 匿名身份防卡死。
- **字符串构造**：手动静态 CFString 结构体 {isa,flags,chars,length}（零 CF 函数调用零 stub 零 ObjC 派发，根治 b9-12 四次崩）。
- **私服认证端点**（platform-auth.js）：`/ucenter-app-server/*` 回 token 信封；`/kms-server/api/v1/key/public` 回 RSA-2048 公钥。

### 排查
- **build9-12 四次崩**（已根治）：b9 双重解引用到 metaclass / b10 allocWithZone: unrecognized selector / b11 stub 误用 CFStringGetCStringPtr（PAC trap）/ b12 stub 误用 CFRunLoopRemoveObserver（PAC 签名校验失败）。b13 改手动静态 CFString 结构体根治。
- **build13/14 SIGKILL**（未解决）：登录前终止（0x8BADF00D），非登录 cave，见"已知 Bug"。
- **官方 Apple/微信登录**：私服环境不可用（定向官方平台）。
- **真机登录全链路**：NOT TESTED（无 iOS 设备）。

---

## 九、游戏 API 实现与排查

### 实现
- **引擎协议**（handlers.js + game-logic.js）：game_rolelogin、game_getserverinfo、system_getsystemconfig、游戏 RPC（抽卡/战斗/商店/关卡/GM）。
- **decodeServerCfg 修复**：game_getserverinfo → `{serverInfo:{id:1,name:"遗弃之地",openTime,groupId:1}, subServers:[]}`（原 {subServers:[]} 无 serverInfo → r.id TypeError → 状态机卡 GameLogin）。
- **GameRunning business 预防性假掉**：GameRunningState.enter novice 路径 `I.ins.business(GameCharacterCreatedFistTime)` 假掉（无 try/catch 保护，fake HSDK 下可能 throw）。
- **GM 指令**（gm-commands.js）：gold/level/unlock/spawn/win/killall/give/seed/help，战斗内即时生效。

### 排查
- **"卡 100%"**：启动状态机 GameManifest→GameLogin→LoadFeed→LoadConfig→Preload→Agreement→GameBeforeEnter→GameRunning。GameLogin 的 s()（decodeServerCfg）崩 = 卡 GameLogin。已修（game_getserverinfo → serverInfo）。
- **roleLogin 成功路径**：login-manager.ts，c.setValue(rawData.user) + v.ins.role=l + EventLogin.emit(e,n) + return true。Patch A try/catch 兜住 throw。
- **引擎协议回归**：30/30 PASS。

---

## 十、数据依赖（运行时生成，不入库）

| 文件 | 位置 | 说明 |
|---|---|---|
| accounts.json | `data/accounts.json` | 账号表（username→passwordHash/salt/phone/email/platformTokens/roleIds） |
| role_seq.json | `data/role_seq.json` | 角色序号自增 |
| kms_keypair.json | `data/kms_keypair.json` | RSA-2048 密钥对（**私钥留存，不上传**，公钥下发客户端） |
| server.log | `data/server.log` | 运行日志 |
| server.pid | `data/server.pid` | 进程 pid |

环境变量 `YQZD_DATA_DIR` 控制（默认 `../data`）。

---

## 十一、资源依赖

| 依赖 | 位置 | 说明 |
|---|---|---|
| 游戏配置数据 | `YQZD_CFG_DIR`（默认 `/data/ios-build/yqzd_official/v4_export/config数据`） | configs_v1016_解包.json（抽卡/物品/奖励/关卡/商店/天书/鬼仆表），从官方 IPA 提取 |
| 官方 IPA 源 | `/data/ios-build/yqzd_official/v1016.ipa` | 游戏资源提取源（本归档 game-resources/ 即从此提取） |
| patched bundles | `resources/`（本归档含） | game/index.6f563.js、main/index.6585a.js 等，本地 src=local 下发 |
| CDN 回源 | `YQZD_CDN_ORIGIN`（默认 `https://sw-yqzd-res.hortorgames.com`） | 本地资源缺失时回源官方 CDN |

---

## 十二、归档清单

- `server/`（13 .js，服务端源码）
- `tools/`（25 文件，patch/分析脚本）
- `verify/`（engine-client.js，验证客户端）
- `docs/`（5 .md，排查/验证文档）
- `resources/`（9.7M，patched bundles，客户端适配）
- `game-resources/Payload/mousegame-mobile.app/`（96M/351 文件，完整游戏资源，保留原结构）
- `.env.example`（配置模板）
- `MANIFEST.md`（资源清单：相对路径/大小/类型/SHA256）
- `BASELINE.md`（本文件）
- `README.md`（项目说明）

**排除**：node_modules（无）、data/（运行时数据）、__pycache__、*.ipa（大二进制，见 game-resources/ LFS）、*.log、*.pid、*.b5-backup。

**大二进制（Git LFS）**：AppSDK 48M、mousegame-mobile 22M、GDTMobSDK 11M、Tquic 4.9M、Assets.car 2.8M、cc.eabdf.js 1.3M、LitemizeSDK 1.1M（>1M 文件走 LFS）。

---

## 十三、build15 预备分支改动（2026-12-13）

分支：`fix/build15-persistence-diagnostics`（基于 main 的 build14 基线，不覆盖 main）。

### 已修改
1. `server/state.js`：新增 `roles.json` 角色快照与 `sessions.json` 会话映射，原子写入；启动时恢复角色、背包、货币、首通记录与 roleToken。
2. `server/index.js`：每次业务 RPC 完成后保存角色状态。
3. `server/http-server.js`：HTTP GM 指令完成后保存角色状态；访问日志补充响应字节数与 Content-Type，便于辨别“HTTP 200 但内容错误”。
4. `server/state.persistence.test.js`：跨 Node 进程重启验证角色与会话恢复。
5. `tools/audit-startup-resources.js`：逐项检查 settings 声明的 remoteBundles 配置和 preload index 脚本，记录来源、状态、字节数、SHA256 与 bundle 名称；输出 `startup-resource-audit.json`。
6. `.github/workflows/node-checks.yml`：自动执行 Node 语法检查与持久化测试。

### 验证状态
- GitHub 文件写入成功；独立分支已建立。
- GitHub Actions 已通过：Node 语法检查 + 跨进程角色/会话恢复测试 + 损坏快照保护测试（最新验证见 PR checks）。
- **未部署到线上、未重启现有服务、未替换 build14 IPA**。
- 持久化改动解决重启丢角色/进度的问题，但**不解决 build13/14 在 WebSocket 连接前 SIGKILL 的启动阻塞**。
- 静态资源盘点：settings 声明 66 个 remoteBundles（含 internal），启动预加载 `resources`、`main`；仓库本地可见 `main/cc.config.6585a.json`、`main/index.6585a.js`、`game/index.6f563.js`，`resources` 预加载资源及多数其他 bundle 仍需检查 CDN 回源。HTTP 200 不能证明内容版本匹配。
- 下一步：在 VPS 上执行 `node tools/audit-startup-resources.js`，并结合下一次真机启动的 access log 对照资源字节数/类型/来源。只在确认启动阻塞根因后再制作 build15 IPA。
