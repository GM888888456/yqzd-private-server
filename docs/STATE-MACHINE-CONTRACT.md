# StateMachineExt 契约完整性审计（task-8）

审计对象：重写后的 `resources/main/index.6585a.js` 中 `chunks:///_virtual/state-machine-ext.ts`（自包含 `StateMachineExt`，不再继承 `./o4e-core.mjs` 的 `StateMachine`）。
对照基线：`resources/main/index.22b14.js`（旧版，`StateMachineExt extends o4e-core.esm.mjs.StateMachine`）与两个 bundle 中全部调用点。

## 0. 关键结论（TL;DR）

**发现 2 个致命不一致，均在 `update()`：**

1. **`update()` 不转发 dt 参数。** 调用方全部以 `machine.update(dt)` 驱动（ECS `onTick(t)/onUpdate(t)` → `stateMachine.update(t)`，共 30+ 处）。重写版 `update(){...}` 无参。
2. **`update()` 调用 `cur.onUpdate()`，而所有状态类的每帧方法名是 `update(dt)`。** 全仓库（两个 bundle）没有任何状态类定义 `onUpdate`（grep 命中的 `onUpdate` 全部是 ECS system 的 `onUpdate(dt)`，与状态机无关）。后果：战斗/发射器/复活状态的逐帧逻辑永不执行。

**修正建议（唯一需要改的代码）**，把基类 `update` 改为：

```js
update(t){
  if(null!=this._pending){const n=this._pending;this._pending=null;this.changeState(n)}
  const e=this.getCurState();
  if(e&&typeof e.update==="function"){try{e.update(t)}catch(n){}}
}
```

（可选加固：`update` 之后再兼容调一次 `e.onUpdate&&e.onUpdate(t)`；当前无状态类用到，非必需。）

主流程（launcher/platform/game 流）状态类都只定义 `enter()`、不定义 `update()`，所以该 bug **不影响启动流程**，只在战斗内爆发：`BulletEmitterStatePrepare/Interval`（`timer.sub(dt)`）、`ReviveDied/ReviveRevive`（`timer-=dt`）、`BattleStateKO`（`time.add(dt)`）会拿到 `undefined` → `DecimalNumber` 运算 NaN/抛错，或（因 onUpdate 不存在）压根不执行 → 子弹不发射、角色不复活、KO 计时不走。

其余全部兼容，详见下文。

## 1. 基类与调用链总览

- 机器类唯一实现：`StateMachineExt`（main bundle line 107，重写版）。`new StateMachineExt()` 无参构造，4 处实例化：
  - `game-state-manager.ts`（main）：`GameStateManager.onLoad(){this.stateMachine=new StateMachineExt}`，`update(t){this.stateMachine.update()}`（**不传 dt**，但主流程状态无 update 方法，无碍）。`GameStateManager` 经 `CreateMgr`→`PersistComponent` 常驻，跨场景复用同一台机器。
  - `battle-world.ts`（game）：`this.battleState=new StateMachineExt`（`BattleWorld extends ecs.World`）。
  - `emitter-helper.ts`（game）：`createGeneralMachine/createPhaseMachine` 各 `new StateMachineExt`。
  - `cmd-revive.ts`（game，ECS Behavior）：`onStart(){this.stateMachine=new StateMachineExt; ...; this.stateMachine.update(e)}`。
- 状态基类链（全部在 main bundle，game bundle 通过 `cc.config deps:["main","resources"]` 跨包解析，game bundle 自身**不含** `state-machine-ext.ts / base-machine-state.ts / game-state-base.ts` 定义 —— 即重写版对两个 bundle 全局生效）：
  - `BaseMachineState`：成员 `state / stateMachine / nextState`；方法 `changeState(t)→machine.changeStateNextFrame(t)`、`changeStateNextFrame(t)`、`finishState()→nextState?machine.changeState(nextState)`、`finishStateNextFrame()`。**无 enter/exit/onUpdate/update。**
  - `GameStateBase extends BaseMachineState`：静态 `progress`（setter 派发 `GlobalSignal.LoadingProgress`）、`async waitForNetworkReady(retries=300, sec=5)`、构造器 `(nextState)`。
- 重写基类对外 API 覆盖核查（外部实际调用的成员全集）：
  `registerState(s)`（写入 `s.stateMachine=this`，以 `s.state` 为键）、`changeState(name)`、`changeStateNextFrame(name)`、`finishState()`、`update(dt)`、`curState` 属性（battle macro `t.battleState.curState==n` 直接读属性）。`getState/getCurState/stateMap` 无外部调用者。**无 `instanceof StateMachineExt`、无 `.prototype` 依赖。全部覆盖 ✔**

## 2. main bundle 状态类枚举（`resources/main/index.6585a.js`）

| 类 | 基类 | state 键 | 生命周期 | async | Component/node |
|---|---|---|---|---|---|
| `PlatformInitState` (L73) | GameStateBase | `PlatformInit` | `async enter()`：`waitForNetworkReady`→`PlatformManager.init`→`finishStateNextFrame()` | 是 | 否，无 node |
| `PlatformLoginState` (L77) | GameStateBase | `PlatformLogin` | `async enter()`：login 成功→`stateMachine.finishStateNextFrame()`；失败→`showModal`（不转移，卡在本态等重试） | 是 | 否 |
| `PlatformSwitchesState` (L85) | GameStateBase | `CheckSwitch` | `async enter()`→`_checkSwitch`→`stateMachine.finishStateNextFrame()` | 是 | 否 |
| `LoadGameSceneState` (L53) | GameStateBase | `LoadGameScene` | `async enter()`：`TRY_LOAD_ASSET(game,"scenes/game")`→`director.runScene`→`finishStateNextFrame()`（nextState=null，no-op，场景切换接管） | 是 | 否 |
| `BaseMachineState` (L3) | —（根） | 构造期由子类赋 | 仅 4 个委托方法 | 否 | 否 |
| `GameStateBase` (L37) | BaseMachineState | 默认 `GameManifest`（子类均覆盖） | `waitForNetworkReady` + progress | 部分 | 否 |

注册与驱动（`launcher.ts` L49）：`Launcher.onLoad` 中 `window.__pvtSM=t; t.registerState(new PlatformInitState(GameState.PlatformLogin)); ...; t.changeStateNextFrame(GameState.PlatformInit)`。首帧 `update()` 消费 `_pending` → `changeState(PlatformInit)`。✔ 与重写版语义一致。

## 3. game bundle 状态类枚举（`resources/game/index.6f563.js`）

全部 `extends GameStateBase`（跨包来自 main），全部**非** `cc.Component`、`enter()` 中不触碰 `this.node`（一律走 `XxxManager.ins` 单例），因此"基类手动调 enter、状态不挂节点"不会炸。✔

`Game.run()`（L857）在常驻机器上注册：`GameInit→LoadConfig→GameLogin→LoadFeed→Preload→(Agreement→)GameBeforeEnter→GameRunning(null)`，然后 `changeStateNextFrame(GameInit)`。

| 类 | 行 | state 键 | 生命周期 | async |
|---|---|---|---|---|
| `GameInitState` | 847 | `GameInit` | `enter()`（同步）→`finishStateNextFrame()`；附带帧率/特性日志 | 否 |
| `LoadConfigState` | 1155 | `LoadConfig` | `async enter()`→`_loadConfig`→`finishStateNextFrame()`；`_loadConfig` 失败 `throw`（字符串） | 是 |
| `GameLoginState` | 849 | `GameLogin` | `async enter()`：内部 try/catch；成功路径在嵌套 async 闭包 `s()` 里 `finishStateNextFrame()`；失败仅 `gameLogger.error`（→卡加载，见 server/handlers.js L88 注释） | 是 |
| `LoadFeedState` | 1157 | `LoadFeed` | `async enter()`：`wxFeedManager.isOpen()` 时 `enterFeed()`，随后 `finishStateNextFrame()` | 是 |
| `GamePreloadState` | 853 | `Preload`(`GamePreload`) | `async enter()`→`run()`（并行 loadBundle/LOAD_ASSET）→`finishStateNextFrame()`；另有 `preloadAssets` 等辅助 | 是 |
| `GameAgreementState` | 841 | `Agreement` | `enter()`（同步）：免协议→`stateMachine.changeStateNextFrame(nextState)`；否则 `UIManager.open` 回调里再切 | 否 |
| `GameBeforeEnterState` | 843 | `GameBeforeEnter` | `async enter()`→`_initializeModel()`→`finishStateNextFrame()` | 是 |
| `GameRunningState` | 855 | `GameRunning` | `async enter()`：开 UI/引导/断线重连/`enterGame()`→`finishStateNextFrame()`（nextState=null，no-op） | 是 |

战斗侧（`extends BaseMachineState`，机器为 `BattleWorld.battleState`，由 `SystemBattleState.onTick(t)→world.battleState.update(t)` 驱动）：

| 类 | 行 | 生命周期 |
|---|---|---|
| `BattleStateBase` | 171 | `enter()` 包装可选 `onEnter()`（可返回 Promise）；子类 `Init/Ready/Start/Running/Over/Guide/KO/Reward/Result/Revive`。**`BattleStateStart.update(){}`、`BattleStateRunning.update(){...}`、`BattleStateKO.update(t){this.time=this.time.add(t);...}`（DecimalNumber + dt）** |
| `BulletEmitterStateBase` 及 `Init/Prepare/Execute/Interval/Finish/PhaseExecute/PhaseFinish` | 239 | `enter()` 同步；**`Prepare.update(t){this.timer=this.timer.sub(t);...}`、`Interval.update(t){...}`（DecimalNumber + dt）**；`Init.enter()` 同步 `stateMachine.changeState(Prepare)` |
| `ReviveStateBase` 及 `Init/Died/Revive/Finish` | 1907 | `Init.enter()` 同步 `changeState(Died)`；**`Died.update(t){this.timer-=t;...}`、`Revive.update(t){this.timer-=t;...}`（数字 + dt）** |

`system-novice-cine-machine.ts`、`system-battle-arbiter` 等虽名含 machine，均为 ECS system，经 macro（`CHANGE_BATTLE_STATE(_NEXT_FRAME)`、`FINISH_BATTLE_STATE`）操作同一台 `battleState`，不另建基类。✔

## 4. `exit()` / `onUpdate` / super 依赖核查

- **`exit()`**：两个 bundle 中没有任何状态类定义 `exit()`（0 处方法定义；命中的 `exit(` 均为 `PlatformManager.exitGame` 调用）。重写版 `changeState` 对旧态 `typeof n.exit==="function"` + try/catch —— 恒为 no-op，安全，且与"若有则调"的原语义兼容。✔
- **`super.xxx`**：状态类只调用 `this.stateMachine.{changeState,changeStateNextFrame,finishStateNextFrame}` 与自身 `finishState()/finishState()/nextState/waitForNetworkReady`；`BaseMachineState` 的 4 个方法全部委托到重写基类已提供的方法。无对 o4e 基类其它成员的依赖。✔
- **`this.stateMachine` 赋值时机**：`registerState` 内先写 `s.stateMachine=this` 再入 map；`BattleWorld`/`CmdRevive`/`emitterHelper` 均先 `new` 后 `registerState`，与旧版一致。✔

## 5. 其它 StateMachine 使用点核查（task 第 3 条）

- `createPhaseMachine` / `createGeneralMachine`（emitter-helper）与 `CmdRevive`、`BattleWorld.battleState` **全部 `new StateMachineExt`**（game bundle 内 `./state-machine-ext.ts` 解析到 main bundle 的唯一实现）。没有第二个状态机基类。✔ 即：修一处 `update()`，四条链路同时修复。
- 旧版镜像 `index.22b14.js` / `index.9ebbb.js` 各自内嵌旧版 `state-machine-ext`（extends `o4e-core.esm.mjs`/`o4e-core.mjs`），不受本次重写影响；但这两个版本若要运行，仍需 task-7 提供 `o4e-core(.esm).mjs`（其消费面为网络/数据层：`isMap、WebSocketDelegate、HttpDelegate、record、autoProp、DataBase、prop、array_t、map_t、any_t、sendAuto、syncData、WebSocketClientState、EVENT_*、setSender、TimeUtil` 等，与状态机无关）。当前 `index.6585a.js`（main）已无任何 `o4e-core` 引用，`state-machine-ext.ts` 仅依赖 `cc`（cclegacy）。✔ 自包含成立。

## 6. 重写版与旧语义的其余差异（均为安全向，建议保留）

| # | 差异 | 评估 |
|---|---|---|
| 1 | `finishState/finishStateNextFrame` 对 `getCurState()` 加了 null 保护（旧版 `t.nextState&&...` 在无当前态时会抛） | 更安全，兼容 |
| 2 | `changeState` 先 `exit` 旧态、置 `curState`、清 `_pending`，**再**调 `enter()`；`enter()` 返回 Promise 时 `.catch(()=>{})` 吞 rejection | 顺序正确性关键：`enter()` 内同步 `finishStateNextFrame()/changeState()`（如 `BattleStateInit.onEnter` 同步路径、`ReviveInit.enter`、`BulletEmitterStateInit.enter`）依赖 `curState` 已指向新态 —— 重写版满足 ✔。吞 rejection 防崩溃；建议 catch 里加 `console.error` 便于诊断（现 GameLogin 卡死即静默） |
| 3 | `changeState` 清空 `_pending`（立即切换优先于已排队的下帧切换） | 无调用方依赖相反语义；`Game.run`/`Launcher` 均"先 register 后 changeStateNextFrame"，无冲突 |
| 4 | `update()` 内 `onUpdate` try/catch | 改成 `update(t)` 后建议同样 try/catch 保留（防单态异常打断整个 ECS tick） |
| 5 | 不再 `extends o4e-core.StateMachine`，`stateMap` 自持 | 外部无人访问基类内部成员（§1 核查），✔ |

## 7. 修正清单（按优先级）

1. **[致命]** `StateMachineExt.update`：转发 dt 并调用 `cur.update(t)` 而非 `cur.onUpdate()`（见 §0 代码）。不改则战斗内发射器/复活/KO 计时全部失效。
2. **[建议]** `changeState` 中 `enter()` 的 `.catch(()=>{})` 与 `exit/update` 的 catch 内加 `console.error(e)`，保留防崩溃语义同时可诊断。
3. **[提示]** 主流程 `GameStateManager.update(t){this.stateMachine.update()}` 本就不传 dt（原版即如此），主流程状态无 `update()` 方法，无需改动；修 §7.1 后该路径行为不变。
4. **[提示]** `waitForCondition`（game bundle 4 处、main 内联 1 处）来自 `o4e-core.mjs`（task-7 范围），其实现不得依赖 `StateMachineExt.update` 的 dt 语义（现 main 内联版用 `setTimeout` 轮询，无耦合）。

—— 审计完成于重写版 `index.6585a.js` L107 与旧版 `index.22b14.js` L204 对照；除 §7.1/§7.2 外全兼容。