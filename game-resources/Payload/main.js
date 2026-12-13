
// Hortor
require('./hortor/polyfill.js');
// Hortor
require('./hortor/env.js');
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

System.import('./application.4f911.js')
.then(({ Application }) => {
    return new Application();
}).then((application) => {
    return System.import('cc').then((cc) => {
        require('jsb-adapter/engine-adapter.js');
        return application.init(cc);
    }).then(() => {
        // Hortor
        require('./hortor/sdk.js');
        cc.game.onPostBaseInitDelegate.add(() => {
            const result = globalThis.fsUtils.readJsonSync(application.settingsPath);
            if (!result || !result.assets) return;
            return globalThis.loadManifest().then((overrideSettings) => {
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
        globalThis.HSDK.initPromise = globalThis.HSDK ? globalThis.HSDK.init(globalThis.HSDK.initOpt) : Promise.resolve();
        return globalThis.HSDK.initPromise.catch().finally();
    }).then(() => {
        return application.start();
    });
}).catch((err) => {
    console.error(err.toString() + ', stack: ' + err.stack);
});
