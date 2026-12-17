"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");

const NAMESPACE = "/ios/legacy/";
const REVISION = "0c6ea66d2a69";
const PREFIX = `${NAMESPACE}0.1.12/${REVISION}/remote/`;
const REVISION_ROOT = path.join(__dirname, "..", "resources-legacy107", "0.1.12", REVISION);
const MIME = Object.freeze({
  ".astc": "application/octet-stream", ".atlas": "text/plain", ".bin": "application/octet-stream",
  ".jpg": "image/jpeg", ".js": "application/javascript", ".json": "application/json",
  ".mp4": "video/mp4", ".plist": "text/plain", ".png": "image/png", ".ttf": "font/ttf",
});

function reject(res, status, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", "Content-Length": "0", ...headers });
  res.end();
}

function createLegacyResourceHandler(root = REVISION_ROOT) {
  return async (req, res, rawPath) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return reject(res, 405, { Allow: "GET, HEAD" });
    }
    if (!rawPath.startsWith(PREFIX)) return reject(res, 404);
    let parts;
    try {
      parts = rawPath.slice(PREFIX.length).split("/").map(decodeURIComponent);
    } catch {
      return reject(res, 400);
    }
    if (parts.length < 2 || parts.some(part => !/^[A-Za-z0-9_@-][A-Za-z0-9._@-]*$/.test(part))) {
      return reject(res, 400);
    }
    const type = MIME[path.extname(parts[parts.length - 1])];
    if (!type) return reject(res, 404);

    let handle;
    try {
      const canonicalRoot = await fs.promises.realpath(root);
      const candidate = path.join(canonicalRoot, ...parts);
      // Do not serve symlinks, even if they happen to point inside this revision.
      if (await fs.promises.realpath(candidate) !== candidate) return reject(res, 404);
      handle = await fs.promises.open(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const info = await handle.stat();
      if (!info.isFile()) return reject(res, 404);
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": String(info.size),
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
        "X-Proxy-Source": "legacy107",
      });
      if (req.method === "HEAD") return res.end();
      await pipeline(handle.createReadStream({ autoClose: false }), res);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy(error);
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return reject(res, 404);
      throw error;
    } finally {
      if (handle) await handle.close();
    }
  };
}

module.exports = { NAMESPACE, PREFIX, REVISION_ROOT, createLegacyResourceHandler };
