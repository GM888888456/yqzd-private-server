# 遗弃之地 Node.js 私服（全功能版）

让已有服务器跑 Node.js、手机直连 `103.149.93.127:<端口>` 玩全功能版的《遗弃之地》私服。
**结算/抽卡/商店/GM 全在私服算**（替代客户端 v3 mock），**资源私服下发**，客户端用 **v1.0.16 瘦客户端（37MB）** 指私服。

## 目录结构

```
yqzd-private-server/
├── server/                    # 私服本体（零依赖，任意 Node≥18 直接跑）
│   ├── index.js               # 入口：一个 http.Server 承载 WS 游戏服 + HTTP 认证/账号/资源
│   ├── ws-server.js           # 零依赖 WebSocket 服务器（RFC6455 握手/帧解析/二进制/心跳）
│   ├── protocol.js            # 消息 envelope（frame <-> 线上字节）
│   ├── bon.js                 # BON 序列化（精确复刻客户端 o4e/bon.esm.mjs）
│   ├── cipher.js              # "x"(xor) / "lx"(lz4+xor) 加密（精确复刻 o4e-core）
│   ├── lz4.js                 # LZ4 frame 编解码（HTTP "lx" 编码用）
│   ├── config-loader.js       # 加载扒下来的 config 数据（v1016 优先 / v107 兜底）
│   ├── game-logic.js          # 结算引擎：抽卡权重 / 奖励展开 / 首通 / 商店扣费入账
│   ├── handlers.js            # service handlers（cmd -> 私服计算）
│   ├── gm-commands.js         # GM 聊天指令系统（/gold /item /pet /book /maxlevel ...）
│   ├── state.js               # 玩家权威状态 + 账号体系（注册/登录/绑手机邮箱，文件持久化）
│   └── http-server.js         # HTTP：authUser + 账号 API + GM 备用通道 + 资源下发(本地+CDN回源)
├── verify/engine-client.js    # 引擎协议验证客户端（复刻 o4e 网络栈，跑核心循环）
├── tools/
│   ├── patch_client_v1016.py  # 客户端 patch（指私服 + bundleID + 版本 + native reachability）
│   ├── find_reachability2.py  # 定位 AppSDK HTAFNetworkReachabilityManager 方法 imp
│   └── capture-resources.js   # 抓取 v1016 全量 bundle 到本地（完全离线用）
├── resources/                 # 资源下发根目录（本地优先；软链到 v4_export；可 capture 全量）
├── data/                      # 账号/角色持久化（accounts.json / role_seq.json）+ server.log
├── docs/                      # 部署 / 验证 / 客户端改动 报告
└── yqzd_pvt_v1.0.16.ipa       # 私服版客户端（v1.0.16 瘦客户端 + 指私服 + bundleID 改号）
```

## 快速开始

```bash
# 1. 启动私服（默认端口 8443，零依赖无需 npm install）
cd server
PORT=8443 \
YQZD_CFG_DIR="/data/ios-build/yqzd_official/v4_export/config数据" \
YQZD_DATA_DIR="../data" \
node index.js

# 2. 验证（另开终端）
node verify/engine-client.js          # 引擎协议核心循环 30 项
curl http://127.0.0.1:8443/health     # 健康检查
```

详细部署见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)；验证证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)；客户端改动见 [docs/CLIENT_PATCH.md](docs/CLIENT_PATCH.md)。

## 协议实现依据（v3 拦截 + 引擎代码实证）

| 层 | 实现 | 来源 |
|----|------|------|
| WS 握手 | `ws(s)://<server>/agent?p=<connParam>&e=x&lang=chinese`，connParam=`{roleToken,version,isRestore,connId}` | 引擎 `WebSocketClient.connect` / `tryConnect` |
| 消息 envelope | frame=`{ack,body,c?,cmd,hint?,seq,time}`；响应 `resp`=请求 seq 关联 | 引擎 `send`/`sendAsync`/`doReceive` |
| 序列化 | BON（type-tag 字节流，tag 0-10/99，varint 长度，string 去重） | `bon.esm.mjs` BonEncoder/BonDecoder |
| 加密(WS) | `"x"`：4 字节头(magic `px`+种子)+逐字节 XOR（密钥 r 嵌头部 bit） | `o4e-core` xorEncode/xorDecode |
| 加密(HTTP) | `"lx"`：LZ4 frame + XOR（magic `pl`） | `o4e-core` lz4XorEncode/Decode + `lz4.js` |
| service 分发 | cmd=`<service>_<method>` 小写（role_recruit / battle_startbattle / mall_buy / game_rolelogin / system_chatsendchannelmsg ...） | `_gs` 注册表 + `sendEx` |
| 响应消费 | `ServiceManager.service`：`code!==0->{err}` 否则 `{resp:getData()}`；UI 读 `resp.baseItems[].data.i/.n` | `service-manager` + UIDrawReward/Congrats |
| 游戏逻辑 | 抽卡 DrawCfg/DrawItemCfg 权重池（DrawNum=[min,max] 区间）、RewardCfg 权重组展开、首通奖励、商店 consume 扣费 | v3 逻辑 + 真实 config 数据结构 |

## 核心能力

- **结算全在私服**：抽卡（真实卡池权重 + 千连抽）、战斗开始/结算（掉落入包 + 首通奖励）、商店（扣费 + 入账）——客户端发请求，私服算好返。
- **GM 聊天指令**：聊天框发 `/gold 999999`、`/item 10051 100`、`/pet 101`、`/book 21000`、`/maxlevel`、`/all`、`/who` 等 → 私服解析发放 + 日志记录。备用通道 `POST /api/gm`。
- **账号体系**：账号密码注册/登录 + 可选绑定手机/邮箱（绑定后可用手机/邮箱登录）；平台登录自动映射账号。
- **资源下发**：`/ios/remote/<bundle>/...` 本地优先 + 官方 CDN 回源；客户端所有资源请求都打到私服。
- **零依赖**：WebSocket/BON/LZ4/加密全自实现，用户已有 Node 服务器直接 `node index.js`。

## 开发分支改进（build15 预备）

分支 `fix/build15-persistence-diagnostics` 增加了：
- 角色与会话持久化：`data/roles.json`、`data/sessions.json`、`data/role_seq.json`；每次游戏 RPC / HTTP GM 操作后保存，重启后恢复账号角色、货币、背包和首通记录。
- 启动资源审计：运行 `node tools/audit-startup-resources.js`，逐个检查客户端 settings 声明的远程 bundle 配置与 preload 脚本，并输出 `startup-resource-audit.json`。可通过 `YQZD_SERVER_URL` 指向本机私服。
- 自动化检查：`node --test server/*.test.js`；GitHub Actions 会运行 Node 语法检查和持久化回归测试。

注意：这组改动先在独立分支验证，不会自动覆盖 main，也不会自动重启线上服务或替换 IPA。它修复的是进度/会话重启丢失，并为资源加载期闪退提供可复现的审计证据；build14 的真机登录前退出问题仍需单独定位。
