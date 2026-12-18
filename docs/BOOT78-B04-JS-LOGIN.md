# B04 服务端热更新：main=6585d（JS 私服登录面板，无需重装）

时间：2026-12-18 22:20（UTC+8）。B03 客户端保持不变；仅服务端下发的新主包 `main=6585d`。

## 1. 背景

- B03（官方 v1.0.16 原版 JS + 新底包 native）已稳定启动到登录阶段（6585c 日志：LAUNCHER_ONLOAD → PLATFORM_INIT → PLATFORM_LOGIN → WEAKLOGIN → 官方 HSDK 登录框）。
- 官方 HSDK 登录框只有 微信/Apple，均依赖真实官方平台/第三方授权，私服无法通过；用户要"我们的注册登录"。
- Qwen 那批旧底包 cave（b16–b64，含账号密码弹窗）存在点击登录/自动登录闪退问题（b64 仍含 b37 "无凭据先匿名 resolve 再弹窗"逻辑；且 native 补丁链复杂）。因此不再回退旧底包 native cave。

## 2. 方案（纯 JS，服务端下发主包）

在官方主包 index.6585a.js 基础上注入并打补丁得到 index.6585d.js（48KB gzip）：
1. 注入 Cocos 登录面板（全局 __pvtLoginUI）：Canvas 上绘制"遗弃之地 · 私服登录"面板——账号 EditBox、密码 EditBox（安全输入）、登录按钮、状态提示。挂在 launcher 场景 Canvas 上，UI_2D 层。
2. 登录流程绕过原生 weakLogin（避免触发 HTMainLoginVC）：
   - 点击登录 → POST /api/account/login {username,password}；
   - 若账号不存在 → POST /api/account/register 自动注册 → 再 POST /api/account/login；
   - 成功 → 保存账号到 localStorage(pvt_acc)，resolve {account,token}。
   - 不把密码写进 URL（POST JSON，服务端 access log 不含 body）。
3. 身份接入：
   - PlatformBase.login → 显示面板、等待登录结果、设置 this.encryptUserInfo={encryptCombUser:账号,platformId:账号,token}；
   - PlatformIOS.getLoginInfo / PlatformBase.getLoginInfo/getPlatformLoginInfo → 返回 {uniqueId:账号,platformId:账号}；
   - authUser 用 platformId=账号 → 服务端 mapPlatformToken(账号) 命中已注册账号 → 同一账号/角色；
   - PlatformSwitches._checkSwitch：已有 __pvtAccount 时跳过 initSwitches（避免 HSDK.gm 不存在导致的 10×1s 重试）。
4. 诊断（保持轻量）：/bootlog v=B03UI 上报 MAIN_BUNDLE_UI_START、PVT_UI_OPEN、PVT_UI_BUILD_OK/ERR、UI_CC_IMPORT_ERR、PVT_UI_LOGIN_START/MISS/REGISTER_OK/OK/ERR、PVT_LOGIN_OK/ERR、CONSOLE_ERROR（过滤 getReportUrl）、WIN_ERROR、UNHANDLED_REJECTION；事件上限 400。

## 3. 账号与密码规则

- 账号：4–20 位字母/数字/下划线；新账号首次登录自动注册；已有账号校验密码（错误提示"密码错误"）。
- 密码：至少 6 位。
- 也可先在 http://103.149.93.127:8443/enroll 注册。
- 角色/进度保存在服务端账号下（与之前 /enroll 账号一致）。

## 4. 验证

- 官方 6585a 锚点各命中 1；node --check 通过；gzip 下发 48,480B。
- Mock cc 环境测试：构建面板（PvtTitle/AccEdit/PwdEdit/PvtBtn 均创建）、短账号校验提示、未知账号 login→register→login 自动注册成功、resolve {account,newuser1 token}、保存 pvt_acc；全部 PASS。
- manifest 0.1.77/0.1.78 → main=6585d；/ios/remote/main/cc.config.6585d.json 200；live pid 2878127。
- 真机：待用户重开 B03 验证（无需重装/重签）。

## 5. 判读（重开 B03 后）

- 有 PVT_UI_BUILD_OK 但没看到面板：Canvas/层级或渲染问题；看 PVT_UI_BUILD_ERR / UI_NO_PARENT / CONSOLE_ERROR。
- PVT_UI_BUILD_ERR 在 UI_ACC_LABEL_ERR/UI_PWD_LABEL_ERR：EditBox 标签细节（不影响面板主体）。
- 点击后 PVT_UI_LOGIN_START/MISS/REGISTER_OK/OK：注册登录链路；PVT_UI_LOGIN_ERR 看 error。
- 登录成功后 PVT_LOGIN_OK → CheckSwitch → LoadGameScene → game bundle → authUser(/login/authuser)→WS /agent→roleLogin。

## 6. 备注

- 若真实 Cocos 环境某 API 差异导致面板不可用，日志会直接给出错误，服务端可继续热更 main 包（每次新版本 6585e…），不用重装。
- 旧的 main 6585a/b/c 保留；B03 IPA 未变；之前为验证 cave 准备的 B04（b64 旧底包）未发布并已删除，避免误装。
