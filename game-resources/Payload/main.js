
// Hortor
require('./hortor/polyfill.js');
// Hortor
require('./hortor/env.js');

globalThis.__pvtBootMark = function (stage) {
    try {
        const base = (globalThis.env && globalThis.env.APP_SERVER) || "http://103.149.93.127:8443";
        const url = base.replace(/\/$/, "") + "/debug/boot?stage=" + encodeURIComponent(String(stage).slice(0, 48));
        if (typeof fetch === "function") fetch(url, { method: "GET", cache: "no-store" }).catch(() => {});
    } catch (_) {}
};
globalThis.__pvtBootMark("main-js-enter");
// Hortor
require('./hortor/load-manifest.js');
// Hortor
globalThis.hortorRequire = null;



// SystemJS support.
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

globalThis.__pvtBootMark("system-import-start");
System.import('./application.4f911.js')
.then(({ Application }) => {
    globalThis.__pvtBootMark("application-module-ok");
    return new Application();
}).then((application) => {
    return System.import('cc').then((cc) => {
        globalThis.__pvtBootMark("engine-import-ok");
        require('jsb-adapter/engine-adapter.js');
        const initialized = application.init(cc);
        globalThis.__pvtBootMark("application-init-ok");
        return initialized;
    }).then(() => {
        // Hortor
        require('./hortor/sdk.js');
        cc.game.onPostBaseInitDelegate.add(() => {
            globalThis.__pvtBootMark("post-base-init");
            const result = globalThis.fsUtils.readJsonSync(application.settingsPath);
            if (!result || !result.assets) return;
            globalThis.__pvtBootMark("manifest-start");
            return globalThis.loadManifest().then((overrideSettings) => {
                globalThis.__pvtBootMark(overrideSettings ? "manifest-ok" : "manifest-null");
                if (!overrideSettings || !overrideSettings.bundleVers) return;
                globalThis.builtinVers = Object.assign({}, result.assets.bundleVers);
                const remoteBundles = [...new Set([...result.assets.remoteBundles, ...Object.keys(overrideSettings.bundleVers)])];
                const bundleVers = Object.assign(result.assets.bundleVers, overrideSettings.bundleVers);
                cc.settings.overrideSettings("assets", "remoteBundles", remoteBundles);
                cc.settings.overrideSettings("assets", "bundleVers", bundleVers);
                // 超时
                cc.settings.overrideSettings('assets', 'jsbDownloaderTimeout', 60);
            });
        });
        globalThis.__pvtBootMark("hsdk-init-start");
        globalThis.HSDK.initPromise = globalThis.HSDK ? globalThis.HSDK.init(globalThis.HSDK.initOpt) : Promise.resolve();
        return globalThis.HSDK.initPromise.then(
            () => globalThis.__pvtBootMark("hsdk-init-ok"),
            (error) => {
                globalThis.__pvtBootMark("hsdk-init-fail");
                throw error;
            }
        ).finally();
    }).then(() => {
        globalThis.__pvtBootMark("application-start");
        return application.start().then((value) => {
            globalThis.__pvtBootMark("application-start-ok");
            return value;
        });
    });
}).catch((err) => {
    globalThis.__pvtBootMark("main-catch");
    console.error(err.toString() + ', stack: ' + err.stack);
});
