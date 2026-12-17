# 服务端接口对账与公钥字段修复（A60 登录链）

更新时间：2026-12-17 15:45（UTC+8）。本轮按"停服游戏复活指南"方法论（抓官服接口→私服复刻→超集信封）完成服务端对账，定位并修复登录加密的字段名问题。

## 一、官服 vs 私服接口对账（无参 GET）

| 接口 | 官服响应 | 私服响应 | 结论 |
|---|---|---|---|
| `/comb-login-server/api/v1/login` | 404 | 200 超集信封 | 官服需 POST+签名；私服兜底成功即可 |
| `/comb-login-server/api/v1/login/check` | 404 | 200 超集信封 | 同上 |
| `/comb-login-server/api/v1/version/upgrade` | 404 | 200 超集信封 | 同上 |
| `/ucenter-app-server/v1/account/login` | 404 | 200 + token 信封 | 私服真实现，结构含 token/accessToken |
| `/platform/api/v1/config` | 404 (Kong) | 200 超集信封 | 同上 |
| `/community-server/api/v1/notice` | 404 | 200 超集信封 | 同上 |
| `/comb-login-server/api/v1/login/crypt/mix` | 200 `{"meta":{"errCode":10001}}`（无参） | 200 + 公钥超集 | **见下，字段名已修复** |
| `/kms-server/api/v1/key/public` | 200 `{"meta":{"errCode":10001}}`（无参） | 200 + 公钥超集 | 同上 |

官服对无参 GET 回 404 或 `errCode:10001 参数错误`，证明真接口需要参数/签名。私服无需复刻校验，只要客户端解析通过。

## 二、定位到的真问题：公钥字段名

逆向 `+[BTRequestManager getCryptParams:]`（IMP `0x791bc`）成功路径（`0x79554+`）：

1. 调 `_objc_msgSend$data` 取响应的 `data` 字段；
2. 对 `data` 连续多次 `objectForKey:`（字符串在 `0x163d000+0xdd0/0xdf0/0xe10/0xe30/0xe50` 的 CFString）取加密参数；
3. 结果存入 ivar `encryptKey`，随后用 `bu_rsaEncryptWithString:publicKeyBase64:` 加密登录凭证。

AppSDK 字符串表中**不存在独立的 `publicKey` JSON 键**（之前的命中是 selector `douyin_encryptString:publicKey:` 的子串）。真实候选字段为 `cryptKey`、`encryptKey`、`key` 等。旧私服只回 `data.publicKey`，客户端若读 `data.cryptKey`/`data.encryptKey` 会取到 nil → 加密失败 → 登录断。

## 三、修复：公钥超集信封

`server/platform-auth.js` 的 `handleKmsPublic`（crypt/mix 与 kms key/public 共用）在 `data` 中同时写入全部别名，值一致：

`publicKey`、`publicKeyPem`、`publicKeyBase64`、`cryptKey`、`encryptKey`、`public_key`、`rsaPublicKey`、`pubKey`、`key`。

部署后核验：两接口 8 个别名全部存在且值相同，`meta.errCode=0`。无论客户端 `getCryptParams` 选哪个字段都能取到真公钥，且该公钥与 `authUser` 的 `rsaDecryptSafe` 私钥配对。

## 四、回归与状态

- `node --check` 通过；服务 `yqzd.service` active。
- 清单修复（`0.1.77` 去 `internal`）仍在线，66 项。
- 资源闭包（main/resources/game/config）已核对完整，config 无需额外 import/native（数据内嵌或 `loadDir` 兜底）。

## 五、真机判定（同一 A60 冷启动）

预期日志顺序：
1. `GET /ios/manifest/ios/0.1.77.json` 200（66 项，无 internal）。
2. 不再请求 `/ios/remote/internal/...`。
3. `main`/`resources` config+index 200。
4. `GET /comb-login-server/api/v1/login/crypt/mix` 200（公钥超集）。
5. `POST /login/authuser` 200。
6. WS `/agent` → `game_rolelogin` → `game_enterworld`。

若第 4 步后 `authUser` 仍失败：取 .ips 或控制台，看加密是否因字段仍不匹配报错；若第 6 步 WS 连上但 `enterworld` 无响应，则是游戏初始化 RPC，按 handlers 补字段。

## 六、追加修复（15:50）：ucenter 登录重试与 result 镜像

真机日志（07:32–07:36）显示：crypt/mix 已返回超集公钥（3868B），客户端继续请求 `comb-login-server/login`、`/login/check`、`/version/upgrade`、`/ucenter-app-server/v1/account/login`（anon，GET body=0B）、`/platform/config`、`/community/notice`，随后以约 60–120s 间隔反复重试 ucenter 登录，**未继续 `POST /login/authuser`**。对比 06:24 成功会话（直接 authUser→WS→游戏 RPC，无 ucenter），真机走的是 HSDK 平台登录分支。

判定：客户端解析平台响应时，部分代码路径从 `result` 而非 `data` 取业务字段（AppSDK 中 `result` 字符串出现 18 次）。旧私服 `result:{}` 为空，导致客户端取不到 token/userInfo，判定登录未完成并重试。

修复：`handleUcenterRequest` 与 `handleKmsPublic` 的响应在保留 `data` 的同时，新增 `result`（与 `data` 同内容）。部署后核验两接口 `result==data`、`errCode=0`；`auth-mustfix` 回归 12/12 通过。

待真机验证：ucenter 登录后应继续 `POST /login/authuser` → WS `/agent` → `game_rolelogin` → `game_enterworld`。若仍重试，取 .ips 看客户端在 ucenter 响应后读取的具体字段与判定分支。
