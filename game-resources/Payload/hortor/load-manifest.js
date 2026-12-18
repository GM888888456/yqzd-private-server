"use strict";
/**
 * 0.1.78 Manifest 加载：单请求超时 8s / JSON 解析 5s / 每 CDN 2 次 / 全 CDN 失败降级内置 settings。
 * 404 等非 2xx 一律抛错；校验 bundleVers 与版本字段；版本不匹配视为无效清单。
 */
(function () {
    function bd() { return globalThis.BootDiagnostics; }
    function withTimeout(promise, ms, name) {
        return Promise.race([
            promise,
            new Promise(function (_, reject) {
                setTimeout(function () { reject(new Error(name + " timeout")); }, ms);
            })
        ]);
    }
    function requestManifest(url) {
        var b = bd();
        if (b) b.report("MANIFEST_REQUEST", { url: url });
        return withTimeout(fetch(url), 8000, "manifest").then(function (response) {
            if (!response || !response.ok) {
                throw new Error("Manifest HTTP " + (response ? response.status : "null"));
            }
            return withTimeout(Promise.resolve(response.json()), 5000, "manifest-json").then(function (data) {
                if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid manifest");
                if ("error" in data) throw new Error("Manifest error payload: " + JSON.stringify(data.error));
                if (!data.bundleVers || typeof data.bundleVers !== "object") throw new Error("Manifest missing bundleVers");
                var mv = data.version || data.appVersion;
                if (mv && typeof env !== "undefined" && mv !== env.APP_VERSION) {
                    throw new Error("Manifest version mismatch: " + mv + " != " + env.APP_VERSION);
                }
                return data;
            });
        });
    }
    function loadManifest() {
        var b = bd();
        try {
            if (typeof env === "undefined" || !env.APP_MANIFEST_URL) {
                if (b) b.report("MANIFEST_SKIP_NO_URL");
                return Promise.resolve(null);
            }
            var cdns = Array.from(new Set(env.APP_CDNS ? [env.APP_CDN].concat(env.APP_CDNS) : [env.APP_CDN]));
            var MAX_TRY_PER_CDN = 2;
            function attempt(cdnIndex, triesLeft) {
                var cdn = cdns[cdnIndex];
                var manifestUrl = "".concat(cdn, "/").concat(env.APP_MANIFEST_URL, "/").concat(env.APP_VERSION, ".json?random=").concat(Math.random());
                if (b) b.report("MANIFEST_CDN_TRY", { cdn: cdn, url: manifestUrl, triesLeft: triesLeft });
                return requestManifest(manifestUrl).then(function (manifest) {
                    for (var k in env) {
                        if (k in manifest) { env[k] = manifest[k]; }
                    }
                    if (b) b.report("MANIFEST_OK", { cdn: cdn, bundleVersCount: Object.keys(manifest.bundleVers || {}).length });
                    return manifest;
                }, function (e) {
                    if (b) b.error("MANIFEST_ATTEMPT", e);
                    if (triesLeft > 1) return attempt(cdnIndex, triesLeft - 1);
                    if (cdnIndex + 1 < cdns.length) return attempt(cdnIndex + 1, MAX_TRY_PER_CDN);
                    if (b) b.report("MANIFEST_ALL_FAILED", { error: String(e && e.message || e) });
                    if (b) b.report("MANIFEST_DOWNGRADE_BUNDLED");
                    return null;
                });
            }
            return attempt(0, MAX_TRY_PER_CDN);
        } catch (error) {
            if (b) b.error("MANIFEST", error);
            return Promise.resolve(null);
        }
    }
    globalThis.loadManifest = loadManifest;
})();
