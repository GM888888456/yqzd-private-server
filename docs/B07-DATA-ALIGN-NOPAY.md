# B07 数据全对齐 + 关闭充值（2026-12-19）

## 一、角色数据全字段对齐

客户端 `GDRole` 共 **83 个字段**，之前只下发 15 个左右，其余缺失导致各处读 undefined 报错。
现在 `toClientRole()` 一次性下发全部 83 个字段，子结构按客户端类定义填充合法空值：

- 核心：id/uId/sId/userInfo/level/exp/fightPower/bag/gold/diamond/energy
- 进度：stage(levelStage/challengeStage/fivePrison/seasonStageMap)/skill/recruit/guide
- 养成：hero/fashion/equipment/magic/book/roleBase/seasonGrowth/desire
- 玩法：activity(22 子项)/arena/royalBattle/crossArena/treasure/legion(War/Shipping)/mine/artifactMine/subdue/walkIn/season/styxTeam
- 其它：tasks/achievement/reward/hangUp/pushGift/dailyPayment/dailyReward/head/stats/penalty 等

已验证：83 字段经 bon 编码/解码后完整保留。

## 二、鬼仆（Pet）

- 新增 role.pet 结构（initPet/bag/bagId/fightId/formation），含持久化
- 实现 `pet_chooseinitpet`：真正把鬼仆写入 bag + 设置 initPet（客户端要靠 bag 查到才打开界面）
- 补齐 13 个 pet 相关接口（getbornpet/getbornpetall/petlevelup/...）

## 三、关闭充值

1. **配置层**：UnlockCfg 关闭 4 个充值入口
   - 110 首充 / 120 推送礼包 / 123 累充商店 / 128 每日充值 → `close=1`
2. **服务端层**：11 个充值/下单/领奖命令一律返回 `{code:-1, error:"充值功能未开放"}`
   - mall_createorder / mall_buyblackmarket / mall_orderbuy / mall_redeem / mall_getorderreward /
     mall_receive*（4 个）/ pay_createorder / pay_getorder / recharge_createorder
3. **数据层**：chargeTotal / chargeDiamond / shop.chargeTotal / douShop.chargeTotal 全部为 0

## 四、点击延迟修复

根因：诊断日志刷屏——1 分钟 266 条 `/bootlog` 跨境请求阻塞主线程。
修复：main=6585n 诊断默认全关，只保留登录关键事件与错误。
需要排查时：`localStorage.setItem("pvt_diag","1")` 后刷新。

## 五、当前线上

- main=6585n / game=6f564 / resources=4dec6
- 角色 83 字段全下发、鬼仆可选、充值全关
- 服务 pid 3204922
