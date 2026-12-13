"use strict";
/**
 *
 * @returns
 */
function loadManifest() {
    try {
        if (!env.APP_MANIFEST_URL)
            return Promise.resolve(null);
        var cdns_1 = Array.from(new Set(env.APP_CDNS ? [env.APP_CDN].concat(env.APP_CDNS) : [env.APP_CDN]));
        var loadManifest_1 = function (cdnIndex, tryCount) {
            var cdn = cdns_1[cdnIndex];
            var manifestUrl = "".concat(cdn, "/").concat(env.APP_MANIFEST_URL, "/").concat(env.APP_VERSION, ".json?random=").concat(Math.random());
            console.info("Load manifest:", manifestUrl);
            return fetch(manifestUrl)
                .then(function (v) { if (!v.ok) throw new Error("manifest http " + v.status); return v.json(); })
                .then(function (v) {
                var manifest = v || {};
                // build6 用户补丁：错误 JSON（{error:...}）/非预期结构 -> 视为无 Manifest（null）。
                // 不做 env 覆盖、不交给 main.js delegate，避免 Object.keys(undefined) TypeError。
                if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)
                    || "error" in manifest
                    || !manifest.bundleVers || typeof manifest.bundleVers !== "object") {
                    console.warn("Load manifest: invalid structure, use bundled settings");
                    return null;
                }
                for (var k in env) {
                    if (k in manifest) {
                        env[k] = manifest[k];
                    }
                }
                console.info("Load manifest complete:", manifest);
                return manifest;
            })
                .catch(function (e) {
                if (--tryCount >= 0) {
                    return loadManifest_1(cdnIndex, tryCount);
                }
                else if (++cdnIndex < cdns_1.length) {
                    return loadManifest_1(cdnIndex, 3);
                }
                else {
                    console.error("Load manifest error:", e);
                    return null;
                }
            });
        };
        return loadManifest_1(0, 3);
    }
    catch (error) {
        console.error("Load manifest error:", error);
        return Promise.resolve(null);
    }
}
globalThis.loadManifest = loadManifest;
