# O4E 解析器路由规则：`./o4e-core.mjs` 如何变成 URL（或根本不变成 URL）

来源包：`artifacts/legacy107-bootdiag/yqzd_pvt_v1.0.16_b77_internallocal.ipa`
提取件：`Payload/mousegame-mobile.app/{main.js, application.4f911.js, jsb-adapter/engine-adapter.js, src/system.bundle.f45da.js, src/import-map.18174.json, src/chunks/bundle.d7717.js}`（已解到 `/tmp/Payload/mousegame-mobile.app/`）。

## 结论（一句话）

`"./o4e-core.mjs"` **不走 fetch、不走 importMap、也不映射到任何 HTTP URL**：SystemJS 先用纯字符串相对解析（`f()`）把它拼成 **`chunks:///_virtual/o4e-core.mjs`**（父模块 id 的目录 + dep，`..`/`.` 段规整），然后 `instantiate` 直接命中 **`registerRegistry`**——该模块由本地内置的 `src/chunks/bundle.d7717.js` 在 `require` 时以字符串 id `System.register("chunks:///_virtual/o4e-core.mjs", …)` 预注册。**零网络请求**。只有 `no-schema:` 前缀的启动脚本才回落到 `require()`（本地脚本搜索路径）；`chunks:///_virtual/*` 没有任何 HTTP 分支，注册表未命中时直接抛 `Unable to instantiate`。

## 路由管线（4 步，附代码证据）

### 1. 基座：`no-schema:/` 虚拟根 + importMap（main.js）

`main.js`（第 12–20 行）：

```js
window.self = window;
require("src/system.bundle.f45da.js");

const importMapJson = jsb.fileUtils.getStringFromFile("src/import-map.18174.json");
const importMap = JSON.parse(importMapJson);
System.warmup({
    importMap,
    importMapUrl: 'src/import-map.18174.json',
    defaultHandler: (urlNoSchema) => {
        require(urlNoSchema.startsWith('/') ? urlNoSchema.substr(1) : urlNoSchema);
    },
});
System.import('./application.4f911.js')
```

`src/import-map.18174.json` 全文只有一条：`{"imports":{"cc":"./cocos-js/cc.eabdf.js"}}` —— **o4e-core 不在 importMap 里**。

`src/system.bundle.f45da.js` 字节偏移 **7213**（`warmup` 实现）：

```js
M.warmup=function({pathname:e="/",importMap:t,importMapUrl:n,...,defaultHandler:i,handlers:o}){
  const u="no-schema:";
  if(_=`no-schema:${e}`,            // 基址 = "no-schema:/"（pathname 默认 "/"）
     n&&t&&A(t,`no-schema:/${n}`),  // importMap 以 no-schema:/src/import-map.18174.json 为基合并
     ...
     if(i&&k(u,W(i)), ...)}          // defaultHandler 挂到前缀 "no-schema:" 上
```

### 2. 相对依赖 → URL 字符串：`f()` 纯路径规整（system.bundle @496）

`src/system.bundle.f45da.js` 偏移 **496**（`f` = 相对解析器，**没有任何扩展名特判，`.mjs` 与 `.js`/`.ts` 完全同权**）：

```js
function f(e,t){                                  // e=dep, t=parentUrl
  if(-1!==e.indexOf("\\")&&(e=e.replace(c,"/")),
  "/"===e[0]&&"/"===e[1]) return t.slice(0,t.indexOf(":")+1)+e;   // 协议相对
  if("."===e[0]&&("/"===e[1]|| ...)||"/"===e[0]){
    var n,r=t.slice(0,t.indexOf(":")+1);          // scheme，如 "chunks:"
    if(n="/"===t[r.length+1] ? "file:"!==r ? (n=t.slice(r.length+2)).slice(n.indexOf("/")+1) : ...
       : t.slice(r.length+("/"===t[r.length]))), "/"===e[0]) return ...;
    for(var i=n.slice(0,n.lastIndexOf("/")+1)+e, ...  // parentUrl 目录 + dep，逐段弹跳规整 ..
    ... return t.slice(0,t.length-n.length)+o.join("") }   // 拼回完整 URL
```

代入实际值（证据：`resources/game/index.6f563.js` 偏移 **281019**）：

```js
System.register("chunks:///_virtual/battle-data-map-order.ts",
  ["cc","./o4e-core.mjs"], ...)
```

- parentUrl = `chunks:///_virtual/battle-data-map-order.ts`
- `f("./o4e-core.mjs", parent)` → 取 parent 目录 `chunks:///_virtual/` + dep，规整 `./` → **`chunks:///_virtual/o4e-core.mjs`**

### 3. resolve：importMap 未命中 → 含 `:` 的 id 原样放行（system.bundle @6999）

偏移 **6999**：

```js
M.resolve=function(e,t){
  return m(L, f(e,t=t||_)||e, t) ||
    function(e,t){throw new Error(`Unresolved id: ${e} from parentUrl: ${t}`)}(e,t)}
```

`m()`（偏移 2085）最后一级回退：`return d(t,e.imports) || -1!==t.indexOf(":") && t` —— importMap 查不到，但 id 含 `:`（`chunks://...`）→ **原样返回，不加 bundleRoot、不加 remoteServerAddress**。只有不含 `:` 的裸 id 才会走 `f("./"+e,_)` 变成 `no-schema:/...`。

### 4. instantiate：registerRegistry 直取，`no-schema:` 才回落 require（system.bundle @6830 / @8045 / @8077）

偏移 **6830**（`k`：按 scheme 前缀分发的 instantiate 包装，`warmup` 里以 `u="no-schema:"` 注册 defaultHandler）：

```js
function k(e,t){const n=M.instantiate;
  M.instantiate=function(r,i){
    const o=r.substr(0,e.length)===e ? r.substr(e.length) : null;   // 剥掉 "no-schema:"
    return null===o ? n.call(this,r,i) : t.call(this,o,i)}}         // 命中前缀→handler(urlNoSchema)
```

偏移 **8045/8077**（native 补丁层：字符串 id 注册表优先）：

```js
var c=r.instantiate;
r.instantiate=function(e,t){
  var n=this.registerRegistry[e];
  return n ? (this.registerRegistry[e]=null, n) : c.call(this,e,t)};  // 注册表命中→直接返回
// 配套 register 补丁（偏移 7791）：
r.register=function(e,t,r){
  if("string"!=typeof e) return s.apply(this,arguments);
  var i=[t,r];
  return this.registerRegistry[e]=i, ...};
// 配套 resolve 补丁（偏移 7992）：
r.resolve=function(e,t){ try{return l.call(this,e,t)}
  catch(t){ if(e in this.registerRegistry) return e; throw t }};
```

注册表的填充来源（本地内置 chunk 包，`src/chunks/bundle.d7717.js` 偏移 **290865**）：

```js
System.register("chunks:///_virtual/o4e-core.mjs",
  ["./o4e-global.mjs","./lz4.mjs_cjs=&original=.js","./tslib.es6.mjs", ...], ...)
```

即：`chunks/bundle.d7717.js` 被 `require` 执行时，其内部每个字符串 id 的 `System.register` 都进 `registerRegistry`；之后任何模块 import `"./o4e-core.mjs"` 解析出的 `chunks:///_virtual/o4e-core.mjs` 在 instantiate 第一步就被注册表截获，**永远走不到 fetch/require 回退**。若注册表未命中且 id 无 `no-schema:` 前缀，基础 `M.instantiate` 直接 `throw new Error(\`Unable to instantiate ${e} from ${t}\`)`（偏移 5116）——这就是为什么 `chunks:///_virtual/*` 不可能产生 HTTP 请求。

### defaultHandler 回落路径（仅启动脚本走这里）

`main.js` 的 `defaultHandler` 收到剥掉 `no-schema:` 的相对路径后调 **原生 `require()`**（jsb 脚本搜索路径：app 包根 → 缓存目录）。例：`System.import('./application.4f911.js')` → `no-schema:/application.4f911.js` → `require("application.4f911.js")`。这条路径对应真实文件的 HTTP/本地路由见下节。

## 真正产生 HTTP 请求的 URL 模式（engine-adapter.js，仅 bundle 级）

`jsb-adapter/engine-adapter.js`（`downloadBundle`，行 1864–1893）：

```js
function downloadBundle(nameOrUrl, options, onComplete) {
  const bundleName = cc.path.basename(nameOrUrl);
  const version = options.version || downloader.bundleVers[bundleName];
  ...
  } else if (downloader.remoteBundles.indexOf(bundleName) !== -1) {
    url = `${downloader.remoteServerAddress}remote/${bundleName}`;   // ← 远程 bundle 根
    ...
  } else {
    url = `assets/${bundleName}`;                                   // ← 内置 bundle 根
  }
  const config = `${url}/cc.config.${version ? `${version}.` : ''}json`;
  ...
  const js = `${url}/index.${version ? `${version}.` : ''}${out.encrypted ? 'jsc' : `js`}`;
  downloadScript(js, ...);   // 下载后 globalThis.require(本地缓存路径)（行 1738–1743）
```

即远程 bundle 只有两个 HTTP 模式：

- `<remoteServerAddress>remote/<bundleName>/cc.config[.<version>].json`
- `<remoteServerAddress>remote/<bundleName>/index[.<version>].js(.jsc)`

本地内置则 `assets/<bundleName>/...`。**bundle 内部的细粒度脚本（含 `o4e-core.mjs`）不在这套 HTTP 路由里**——它们要么在 `src/chunks/bundle.d7717.js` 里本地预注册，要么随 bundle `index.js` 整包下发。

另一个反证：`engine-adapter.js` 的 `downloader.register` 扩展名表（行 1945–2000）只有 `.js/.jsc/.png/...`，**没有 `.mjs` 条目**——`.mjs` 即使被丢给 assetManager 也只会落 `default: downloadText`（当文本读，不会 require）。所以 `.mjs` 模块的唯一合法供给通道就是 SystemJS `registerRegistry`。

## 偏移证据速查表

| 文件 | 字节偏移 | 内容 |
|---|---|---|
| `src/system.bundle.f45da.js` | 496 | `function f(e,t)` 相对路径解析（无扩展名特判） |
| 同上 | 6295 | `T()`：importMap 值反查（`no-schema:/${e}` 别名去重） |
| 同上 | 6560 | `W()`：defaultHandler 包装（先查注册表再调 handler） |
| 同上 | 6830 | `k()`：`instantiate` 按 `no-schema:` 前缀剥离并分发 |
| 同上 | 6999 | `M.resolve`：importMap → 含 `:` 放行 → 否则抛 Unresolved |
| 同上 | 7213 | `warmup`：`_ = no-schema:/`，importMap 合并，handler 挂载 |
| 同上 | 7791 | register 补丁：字符串 id → `registerRegistry[id]` |
| 同上 | 8045/8077 | instantiate 补丁：`registerRegistry[id]` 命中直接返回 |
| `src/chunks/bundle.d7717.js` | 290865 | `System.register("chunks:///_virtual/o4e-core.mjs",[...])` |
| `resources/game/index.6f563.js` | 281019 | 消费方示例：`["cc","./o4e-core.mjs"]`（parent=`chunks:///_virtual/battle-data-map-order.ts`） |
| `jsb-adapter/engine-adapter.js` | 行 1864–1893 | 远程 bundle URL：`<addr>remote/<bundle>` + `cc.config`/`index` |
| `jsb-adapter/engine-adapter.js` | 行 1945–2000 | 下载器扩展名表（无 `.mjs`） |
| `main.js` | 行 12–20 | `warmup` + `defaultHandler` → 原生 `require()` |

## 对私服镜像的含义

1. 只要 `src/chunks/bundle.d7717.js` 在客户端本地（它确实在 app 包内），`./o4e-core.mjs` 就**永远不会发起请求**——私服无需为它提供任何路由。
2. 若某个远程 bundle 的 `index.js` 里引用了 `chunks:///_virtual/*` 且该模块**不在**本地 chunk 包内，客户端会直接 `Unable to instantiate` 崩溃（不会 404），排查时看 JS 错误而非网络日志。
3. 远程镜像只需保证 bundle 级两个 URL（`remote/<bundle>/cc.config*.json`、`remote/<bundle>/index*.js`）与 `bundleVers` 一致。