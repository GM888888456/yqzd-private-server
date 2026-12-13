# build17-cave（遗弃之地 1.16 A1 · 账号密码登录版 · build16 崩溃修复）重签指引

> 产物：`yqzd_pvt_v1.0.16_b17_cave.ipa`（**未签名**，签名残留已剥离）
> sha256：`7bb7dcaca00bc0ffb44c1616ce5f2d745c7afbf6e365c543793fbd3d8806f2a3`
> 版本：1.0.16(**17**) · BundleID `com.hortor.yqzd.pvt` · MinimumOSVersion 13.0
> 登录方式：**cave 账号密码登录**（UIAlertController 账号+密码 → 私服 ucenter 认证）
> **本版修复 build16 真机崩溃**（`-[UIAlertController addTextFieldWithConfigurationHandler:] unrecognized selector`，.ips 0802F19E）

## 0. build16 → build17 变化（仅客户端 cave 登录路径）

| 项 | build16（崩溃） | build17（修复） |
|---|---|---|
| cave msgSend 的 SEL | **裸 char\* 串**（cave 数据区）→ objc 指针键查找不命中 → unrecognized selector 崩溃 | 从二进制现成 `__objc_selrefs` 槽 `adrp+ldr` 加载 **interned SEL**（dyld 启动期绑定）|
| `textFields` 获取 | `[alert textFields]`（无 selref/stub，裸串）| `[alert valueForKey:@"textFields"]`（KVC，valueForKey: selref 在位）+ 现成 `objectAtIndexedSubscript:` stub |
| 其余 | gate 构造/alert/action/present/send 均现成 stub | **不变**（b13 手动 CFString 结构体、getTopViewController presenter、ucenter query 登录全保留）|

> 崩溃根因详见 `VERIFICATION-LOG.md` §1。**receiver（UIAlertController 0x112eade00）与方法（addTextFieldWithConfigurationHandler:）本身都合法**——纯粹是 SEL 未 intern。b13 cave 从未真机运行过（build13/14/16 均登录前终止），故此潜伏 bug 到 build16 才暴露。

## 1. 下载地址（任选）

| 途径 | 位置 |
|---|---|
| **GitHub release 直链（推荐）** | https://github.com/GM888888456/yqzd-private-server/releases/download/pvt-v1.0.16-b17-cave/yqzd_pvt_v1.0.16_b17_cave.ipa |
| GitHub Actions artifact（90 天） | https://github.com/GM888888456/yqzd-private-server/actions/runs/49070535880 → artifact `yqzd-b17-cave-unsigned` |
| VPS 归档 | `/root/yqzd-b17-cave-release/yqzd_pvt_v1.0.16_b17_cave.ipa`（+ `.sha256` sidecar）；scp/rsync 取回 |

下载后先校验：`sha256sum yqzd_pvt_v1.0.16_b17_cave.ipa` == 上面的 sha256（`7bb7dcac…`）。
CI 复现产物内容树与 VPS 归档/release 逐字节一致（仅 zip 时间戳不同，sha256 相异属正常）。

## 2. 路线 A（推荐，非越狱真机）：全能签 / 轻松签

沿用 b13/b14/b16 已走通流程：

1. 导入 `yqzd_pvt_v1.0.16_b17_cave.ipa`。
2. **用户证书**签名（工具自动处理主程序 + AppSDK/GDTMobSDK/LitemizeSDK/Tquic 四框架 + entitlements）。
3. **保持 BundleID `com.hortor.yqzd.pvt`**（与证书 profile 匹配，勿改）。
4. 签名后安装。
5. 首次启动若提示未信任：**设置 → 通用 → VPN与设备管理 → 信任对应描述文件**。
6. 版本号应显示 **1.0.16(17)**。

### ⚠️ 免费证书 7 天过期

免费 Apple ID 证书签的名 **7 天后过期无法启动**；过期后**重签同一 IPA 即可**（账号数据在服务端，重登即回）。付费证书 1 年。

## 3. 路线 B（备用，越狱机/脚本化）：ldid ad-hoc

**非越狱设备不能直装** ad-hoc 包。VPS `/data/ios-build/tp-ldid/ldid` 已实测跑通：

```bash
unzip yqzd_pvt_v1.0.16_b17_cave.ipa -d unpacked
APP=unpacked/Payload/mousegame-mobile.app
L=/data/ios-build/tp-ldid/ldid
$L -S "$APP/mousegame-mobile"
for fw in AppSDK GDTMobSDK LitemizeSDK Tquic; do $L -S "$APP/Frameworks/$fw.framework/$fw"; done
$L -d "$APP/mousegame-mobile" | grep CDHash=
cd unpacked && zip -X -qry ../b17cave-ldid-signed.ipa Payload
```

## 4. 真机验证清单（重签安装后）

1. **登录 UI 应正常弹出**（build16 崩溃点已修）：标题 "Private Server Login" + 账号/密码两输入框 + Login/Cancel。**不再闪退**。
2. 输入私服账号密码 → Login → 进游戏（ucenter 认证，C1+C2：同账号角色复用）。
3. Cancel = 匿名身份进游戏（pvt_fake_comb/pvt_fake_user 兜底）。
4. 进游戏无 close(1000) 循环（D1）。
5. 重启不丢进度（持久化）。
6. 版本号 **1.0.16(17)**。
7. 记录：沿用 `/root/yqzd-b15-prep/PHASE3_REALDEVICE_PREP.md` §6 模板，版本换 **1.0.16(17)**，sha256 换 **7bb7dcac…**。

### ⚠️ 登录路径说明

- 账号密码弹窗出现 ⇔ 登录流程走到原生存入口。**服务端 fakeonline 兜底**（`resources/main/index.6585a.js`，pvt_fake ×4）可能在 JS 层短路平台登录（匿名进游戏）而不弹 cave。build16 崩溃说明本次 cave UI **已被触达**（fakeonline 已被回退/绕过，见 `yqzd-fakeonline-rollback`）——build17 在同一触达路径上修复了崩溃。
- 若真机仍闪退：采集新 `.ips`。build17 已修 atcf 崩溃点；若崩溃点转移（如 login 按钮点击后），属新路径问题，按 .ips 定位（cave 函数地址 0xCBE1E8-0xCBEAE8）。

## 5. 回退

真机失败 → 回装 build14：`/data/ios-build/yqzd-private-server/yqzd_pvt_v1.0.16_b14.ipa`（sha256 `3706ecb2…`）。客户端回退零数据风险（账号数据全在服务端）。
> 注意：build14 含 build13 cave（同样有 atcf 裸串 SEL bug）——回装 build14 会重现 build16 崩溃（若 cave UI 被触达）。build17 是修复版，优先用 build17。