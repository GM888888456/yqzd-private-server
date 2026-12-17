"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const OLD_MANIFEST_SHA = "3569b6c56ff04b420d3efb1197765a6ee4b8062cf485fa0688b85bff29cca279";

// Exercise real routing with isolated data; never import the production entry
// point or make an upstream request.
test("0.1.77 preserves local internal and all existing remote bundle versions", async t => {
  const tempRoot = await fs.realpath(os.tmpdir());
  const dataDir = await fs.mkdtemp(path.join(tempRoot, "yqzd-manifest-test-"));
  const previous = process.env.YQZD_DATA_DIR;
  process.env.YQZD_DATA_DIR = dataDir;
  t.after(async () => {
    if (previous === undefined) delete process.env.YQZD_DATA_DIR;
    else process.env.YQZD_DATA_DIR = previous;
    assert.equal(await fs.realpath(dataDir), dataDir);
    assert.equal(path.dirname(dataDir), tempRoot);
    assert.match(path.basename(dataDir), /^yqzd-manifest-test-/);
    await fs.rm(dataDir, { recursive: true });
  });

  const { createHash } = require("node:crypto");
  const { createHttpHandler } = require("./http-server");
  const server = http.createServer(createHttpHandler());
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const root = `http://127.0.0.1:${server.address().port}`;
  const get = (url, method = "GET") => fetch(root + url, {
    method, signal: AbortSignal.timeout(4000),
  });

  const fallback = await get("/manifest/ios/fixture-other-version.json");
  assert.equal(fallback.status, 200);
  const original = await fallback.text();
  assert.equal(createHash("sha256").update(original).digest("hex"), OLD_MANIFEST_SHA);
  const baseline = JSON.parse(original);
  const expected = { ...baseline };
  for (const key of ["bundleVers", "bundleVersion"]) {
    const { internal, ...rest } = baseline[key];
    assert.equal(internal, "fb5c6");
    expected[key] = rest;
  }

  for (const prefix of ["/ios/manifest/ios", "/manifest/ios"]) {
    const v1016 = `${prefix}/0.1.77.json?random=0.123`;
    const response = await get(v1016);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/json/);
    const raw = await response.text();
    const manifest = JSON.parse(raw);
    assert.deepEqual(manifest, expected);
    assert.equal(Object.keys(manifest.bundleVers).length, 66);

    // Mirrors main.js's union+assign using the original 1.0.16 layout.
    const originalRemote = Object.keys(baseline.bundleVers).filter(name => name !== "internal");
    const effectiveRemote = [...new Set([...originalRemote, ...Object.keys(manifest.bundleVers)])];
    const effectiveVers = Object.assign({}, baseline.bundleVers, manifest.bundleVers);
    assert.deepEqual(effectiveRemote, originalRemote);
    assert.equal(effectiveVers.internal, "fb5c6");
    assert.equal(effectiveVers.resources, "4dec6");
    assert.equal(effectiveVers.main, "6585a");

    const head = await get(v1016, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get("content-length")), Buffer.byteLength(raw));
    assert.equal(await head.text(), "");

    const v107 = await get(`${prefix}/0.1.12.json?random=0.123`);
    assert.equal(v107.status, 200);
    assert.deepEqual(await v107.json(), { bundleVers: {} });
  }

  const unchanged = await get("/manifest/ios/fixture-other-version.json");
  assert.equal(await unchanged.text(), original, "compatibility path must not mutate original manifest");
});
