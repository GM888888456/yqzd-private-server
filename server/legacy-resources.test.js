"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { PREFIX, createLegacyResourceHandler } = require("./legacy-resources");

async function withFixture(run) {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "yqzd-legacy107-http-"));
  const root = path.join(fixture, "mirror");
  const outside = path.join(fixture, "outside");
  const server = http.createServer((req, res) => {
    serve(req, res, req.url.split("?", 1)[0]).catch(error => {
      res.destroy(error);
    });
  });
  const serve = createLegacyResourceHandler(root);
  try {
    const body = Buffer.from([0x00, 0xff, 0xab]);
    await fs.mkdir(path.join(root, "main"), { recursive: true });
    await fs.mkdir(outside);
    await fs.writeFile(path.join(root, "main", "abc@def.astc"), body);
    await fs.writeFile(path.join(root, ".inventory.json"), "{}");
    await fs.writeFile(path.join(outside, "outside.json"), '{"test":true}');
    await fs.symlink(outside, path.join(root, "link"));
    await fs.symlink(path.join(outside, "outside.json"), path.join(root, "main", "link.json"));
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const request = (target, method = "GET") => new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: server.address().port, path: target, method, agent: false }, res => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.setTimeout(4000, () => req.destroy(new Error("test request timed out")));
      req.end();
    });
    await run(request, body);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (path.dirname(fixture) === os.tmpdir() && path.basename(fixture).startsWith("yqzd-legacy107-http-")) {
      await fs.rm(fixture, { recursive: true, force: true });
    }
  }
}

test("GET and HEAD return exact asset bytes and immutable cache headers", async () => {
  await withFixture(async (request, body) => {
    const get = await request(PREFIX + "main/abc%40def.astc?v=1");
    assert.equal(get.status, 200);
    assert.equal(get.headers["x-proxy-source"], "legacy107");
    assert.equal(get.headers["content-type"], "application/octet-stream");
    assert.match(get.headers["cache-control"], /\bimmutable\b/);
    assert.deepEqual(get.body, body);
    const head = await request(PREFIX + "main/abc@def.astc", "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers["content-length"], String(body.length));
    assert.equal(head.body.length, 0);
  });
});

test("rejects paths outside the revision and excludes links and metadata", async () => {
  await withFixture(async request => {
    const cases = [
      [PREFIX + "main/no-such-file.json", 404],
      [PREFIX + "main/link.json", 404],
      [PREFIX + "link/outside.json", 404],
      [PREFIX + ".inventory.json", 400],
      [PREFIX + "main/../main/abc@def.astc", 400],
      [PREFIX + "main/%2e%2e/abc@def.astc", 400],
      [PREFIX + "main%2fabc@def.astc", 400],
      [PREFIX + "main/%GG.astc", 400],
      [PREFIX.replace("0c6ea66d2a69", "000000000000") + "main/abc@def.astc", 404],
    ];
    for (const [target, status] of cases) {
      const out = await request(target);
      assert.equal(out.status, status, target);
      assert.equal(out.headers["cache-control"], "no-store");
    }
    const denied = await request(PREFIX + "main/abc@def.astc", "POST");
    assert.equal(denied.status, 405);
    assert.equal(denied.headers.allow, "GET, HEAD");
  });
});
