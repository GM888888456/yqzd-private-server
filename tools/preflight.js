"use strict";
/**
 * 部署前检查（tools/preflight.js）
 * 验证：Node 版本、配置数据库、资源目录、数据目录可写、端口可用、关键模块可加载。
 * 用法：node tools/preflight.js
 */
const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");

const ROOT = path.join(__dirname, "..");
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "[PASS]" : "[FAIL]"} ${name}${detail ? " - " + detail : ""}`);
}

// 1. Node 版本 >= 18（原生 fetch / AbortController）
const major = parseInt(process.versions.node.split(".")[0], 10);
check("Node >= 18", major >= 18, process.versions.node);

// 2. 配置数据库存在且可解析
const cfgCandidates = [
  process.env.YQZD_CFG_DIR,
  path.join(ROOT, "config数据"),
  path.join(ROOT, "..", "..", "resources", "config数据"),
  "/data/ios-build/yqzd_official/v4_export/config数据",
].filter(Boolean);
let cfgFound = null;
for (const dir of cfgCandidates) {
  for (const f of ["configs_v1016_解包.json", "configs_v107_解包.json"]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) { cfgFound = { dir, file: f, size: fs.statSync(p).size }; break; }
  }
  if (cfgFound) break;
}
check("配置数据库", !!cfgFound, cfgFound ? `${cfgFound.file} (${(cfgFound.size / 1e6).toFixed(1)}MB) @ ${cfgFound.dir}` : `搜索过: ${cfgCandidates.join(", ")}`);
if (cfgFound) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cfgFound.dir, cfgFound.file), "utf8"));
    const tables = Object.keys(raw).length;
    check("配置表数量 > 10", tables > 10, `${tables} tables`);
  } catch (e) {
    check("配置数据库可解析", false, e.message);
  }
}

// 3. 资源目录存在
const resCandidates = [
  process.env.YQZD_RESOURCE_ROOT,
  path.join(ROOT, "resources"),
  path.join(ROOT, "..", "resources"),
].filter(Boolean);
let resFound = null;
for (const dir of resCandidates) {
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) { resFound = dir; break; }
}
check("资源目录", !!resFound, resFound || `搜索过: ${resCandidates.join(", ")}`);

// 4. 数据目录可写
const dataDir = process.env.YQZD_DATA_DIR || path.join(ROOT, "data");
try {
  fs.mkdirSync(dataDir, { recursive: true });
  const testFile = path.join(dataDir, ".preflight-test");
  fs.writeFileSync(testFile, "ok");
  fs.unlinkSync(testFile);
  check("数据目录可写", true, dataDir);
} catch (e) {
  check("数据目录可写", false, `${dataDir}: ${e.message}`);
}

// 5. 端口可用（默认 8443）+ 6. 关键模块可加载 + 汇总（异步收尾）
const port = parseInt(process.env.PORT || "8443", 10);
function checkPort() {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "0.0.0.0");
  });
}
checkPort().then(portOk => {
  if (portOk) {
    check(`端口 ${port} 可用`, true);
  } else {
    // 端口被占用：探测是否已是本服务在运行（视为通过）
    const probe = http.request({ host: "127.0.0.1", port, path: "/health", method: "GET", timeout: 3000 }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const running = res.statusCode === 200;
        check(`端口 ${port}`, running, running ? "已有本服务在运行（视为通过）" : "被其他进程占用");
        finish();
      });
    });
    probe.on("error", () => { check(`端口 ${port}`, false, "被占用且非本服务"); finish(); });
    probe.on("timeout", () => { probe.destroy(); check(`端口 ${port}`, false, "探测超时"); finish(); });
    probe.end();
    return;
  }
  finish();
});

function finish() {
  const modules = ["http-server", "platform-auth", "config-loader", "game-logic", "bon", "cipher", "protocol", "ws-server"];
  for (const mod of modules) {
    try { require(path.join(ROOT, "server", mod)); check(`模块 ${mod}`, true); }
    catch (e) { check(`模块 ${mod}`, false, e.message); }
  }

  const fails = results.filter(r => !r.ok);
  console.log(`\n=== preflight: ${results.length - fails.length}/${results.length} passed ===`);
  if (fails.length) { console.log("FAILED:", fails.map(f => f.name).join(", ")); process.exit(1); }
  console.log("All checks passed. Ready to start: node server/index.js");
}
