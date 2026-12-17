"use strict";
/**
 * 服务端自检（tools/health-check.js）
 * 向运行中的服务端发请求，验证：健康检查、清单、资源、公钥、登录全链。
 * 用法：node tools/health-check.js [host] [port]
 */
const http = require("http");

const HOST = process.argv[2] || "127.0.0.1";
const PORT = parseInt(process.argv[3] || process.env.PORT || "8443", 10);
const results = [];

function request(pathname, method = "GET", body = null) {
  return new Promise((resolve, reject) => {
    const opts = { host: HOST, port: PORT, path: pathname, method, headers: {} };
    if (body) {
      opts.headers["Content-Type"] = "application/json";
      opts.headers["Content-Length"] = Buffer.byteLength(body);
    }
    const req = http.request(opts, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.setTimeout(8000, () => { req.destroy(new Error("timeout")); });
    if (body) req.write(body);
    req.end();
  });
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`[PASS] ${name}${detail ? " - " + detail : ""}`);
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
    console.log(`[FAIL] ${name} - ${e.message}`);
  }
}

(async () => {
  // 1. 健康检查
  await check("GET /health", async () => {
    const r = await request("/health");
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const d = JSON.parse(r.body);
    if (!d.ok) throw new Error("not ok");
    return "200 ok";
  });

  // 2. 清单（0.1.77 应无 internal；0.1.12 应为空 bundleVers）
  await check("manifest 0.1.77 无 internal", async () => {
    const r = await request("/ios/manifest/ios/0.1.77.json");
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const d = JSON.parse(r.body);
    if ("internal" in (d.bundleVers || {})) throw new Error("internal still present");
    return `${Object.keys(d.bundleVers || {}).length} bundles`;
  });

  // 3. 公钥端点（应有超集字段）
  await check("crypt/mix 公钥超集", async () => {
    const r = await request("/comb-login-server/api/v1/login/crypt/mix");
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const d = JSON.parse(r.body);
    if (!d.data || !d.data.publicKey) throw new Error("missing publicKey");
    if (!d.data.cryptKey || !d.data.encryptKey) throw new Error("missing aliases");
    if (!d.result || JSON.stringify(d.result) !== JSON.stringify(d.data)) throw new Error("result mirror missing");
    return "superset ok";
  });

  // 4. ucenter 登录（应返回 token + result 镜像）
  await check("ucenter login 完整", async () => {
    const r = await request("/ucenter-app-server/v1/account/login");
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const d = JSON.parse(r.body);
    if (!d.data || !d.data.token || !d.data.roleToken) throw new Error("missing token");
    if (!d.result) throw new Error("missing result mirror");
    return `token=${d.data.token.slice(0, 12)}...`;
  });

  // 5. 资源（main cc.config 应 200）
  await check("资源 main/cc.config", async () => {
    const r = await request("/ios/remote/main/cc.config.6585a.json");
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    return `${r.body.length}B`;
  });

  // 汇总
  const fails = results.filter(r => !r.ok);
  console.log(`\n=== health-check: ${results.length - fails.length}/${results.length} passed ===`);
  if (fails.length) { console.log("FAILED:", fails.map(f => f.name).join(", ")); process.exit(1); }
  console.log("All health checks passed.");
})().catch(e => { console.error("Fatal:", e); process.exit(1); });
