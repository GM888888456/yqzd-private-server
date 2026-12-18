
// Hortor
require('./hortor/polyfill.js');
// Hortor
require('./hortor/env.js');
// Hortor 0.1.78：启动诊断系统（必须早于 manifest / sdk / 引擎）
require('./hortor/boot-diagnostics.js');
// Hortor
require('./hortor/load-manifest.js');
// Hortor
globalThis.hortorRequire = null;

const BD = globalThis.BootDiagnostics;
function stage(name, detail) { try { BD && BD.report(name, detail); } catch (e) {} }
function fail(name, err) {
    try { BD && BD.error(name, err); } catch (e) {}
    console.error("[BOOT_FATAL] " + name + ", " + (err && err.stack || err));
}
function isHsdkFallbackEnabled() {
    try {
        if (typeof env !== "undefined" && env.APP_DEBUG === true) return true;
        if (typeof localStorage !== "undefined" && localStorage.getItem("PVT_HSDK_FALLBACK") === "1") return true;
    } catch (e) {}
    return false;
}

// SystemJS support.
window.self = window;
stage("SYSTEM_INIT");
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

function installEngineProbes(cc) {
    try {
        const am = cc.assetManager;
        if (am && typeof am.loadBundle === "function") {
            const ol = am.loadBundle.bind(am);
            am.loadBundle = function () {
                const arg0 = arguments[0];
                const name = (arg0 && typeof arg0 === "object" && arg0.bundle) || arg0;
                const label = String(name == null ? "?" : name);
                stage("BUNDLE_INIT_START", { bundle: label });
                const t0 = Date.now();
                let reported = false;
                const ok = () => { if (!reported) { reported = true; stage("BUNDLE_INIT_SUCCESS", { bundle: label, ms: Date.now() - t0 }); } };
                const ko = (err) => { if (!reported) { reported = true; stage("BUNDLE_INIT_FAILED", { bundle: label, ms: Date.now() - t0, error: String(err && err.message || err) }); } };
                const args = Array.prototype.slice.call(arguments);
                let cbIdx = -1;
                for (let i = 0; i < args.length; i++) { if (typeof args[i] === "function") { cbIdx = i; } }
                if (cbIdx >= 0) {
                    const origCb = args[cbIdx];
                    args[cbIdx] = function (err) { if (err) { ko(err); } else { ok(); } return origCb.apply(null, arguments); };
                }
                const ret = ol.apply(null, args);
                if (ret && typeof ret.then === "function") {
                    return ret.then(
                        (b) => { ok(); return b; },
                        (err) => { ko(err); throw err; }
                    );
                }
                return ret;
            };
        }
        if (typeof globalThis.__pvtInstallNetProbe === "function") {
            globalThis.__pvtInstallNetProbe();
            stage("NET_PROBE_REINSTALLED");
        }
        const D = cc.director;
        if (D) {
            if (D.EVENT_BEFORE_SCENE_LAUNCH) D.on(D.EVENT_BEFORE_SCENE_LAUNCH, (s) => stage("SCENE_LOAD_START", { scene: s && s.name }));
            if (D.EVENT_AFTER_SCENE_LAUNCH) D.on(D.EVENT_AFTER_SCENE_LAUNCH, (s) => stage("SCENE_ENTER", { scene: s && s.name }));
            const oldLoad = D.loadScene.bind(D);
            D.loadScene = function (name, onLaunched) {
                stage("SCENE_LOAD_REQUEST", { scene: name });
                return oldLoad(name, onLaunched);
            };
            let poll = 0;
            const ptimer = setInterval(() => {
                poll++;
                try {
                    const sc = D.getScene && D.getScene();
                    const bundles = [];
                    if (am && am.bundles) { try { am.bundles.forEach((b, k) => bundles.push(k)); } catch (e) {} if (!bundles.length && am.bundles._map) { try { Object.keys(am.bundles._map).forEach((k) => bundles.push(k)); } catch (e) {} } }
                    stage("ASSET_STATE", { bundles: bundles.join(","), scene: (sc && sc.name) || "", poll });
                } catch (e) {}
                if (poll >= 45) clearInterval(ptimer);
            }, 2000);
        }
        // 登录界面可见性探针：轮询场景树中的登录 UI 节点
        let tries = 0;
        const timer = setInterval(() => {
            tries++;
            try {
                const sc = D && D.getScene && D.getScene();
                if (sc) {
                    const hit = findUi(sc, /GameStartUI|LoginUI/i);
                    if (hit) {
                        clearInterval(timer);
                        stage("LOGIN_UI_VISIBLE", { node: hit.name });
                        return;
                    }
                }
            } catch (e) {}
            if (tries > 240) { clearInterval(timer); stage("LOGIN_UI_VISIBLE_TIMEOUT", { seconds: 120 }); }
        }, 500);
        function findUi(node, re) {
            if (!node) return null;
            if (re.test(node.name || "") && node.activeInHierarchy) return node;
            const ch = node.children || [];
            for (let i = 0; i < ch.length; i++) { const r = findUi(ch[i], re); if (r) return r; }
            return null;
        }
    } catch (e) { fail("ENGINE_PROBE", e); }
}

let appStarted = false;
async function boot() {
    const bootT0 = Date.now();
    stage("BOOT_START");
    const { Application } = await System.import('./application.4f911.js');
    const application = new Application();
    stage("CC_IMPORT");
    const cc = await System.import('cc');
    require('jsb-adapter/engine-adapter.js');
    await application.init(cc);
    stage("APPLICATION_INIT");
    installEngineProbes(cc);

    // Hortor
    require('./hortor/sdk.js');
    stage("HSDK_LOAD");

    cc.game.onPostBaseInitDelegate.add(() => {
        try {
            stage("MANIFEST_DELEGATE_START");
            const result = globalThis.fsUtils.readJsonSync(application.settingsPath);
            if (!result || !result.assets) { stage("MANIFEST_DELEGATE_NO_SETTINGS"); return; }
            return globalThis.loadManifest().then((overrideSettings) => {
                if (!overrideSettings || !overrideSettings.bundleVers) { stage("MANIFEST_DELEGATE_SKIPPED"); return; }
                globalThis.builtinVers = Object.assign({}, result.assets.bundleVers);
                const remoteBundles = [...new Set([...result.assets.remoteBundles, ...Object.keys(overrideSettings.bundleVers)])].filter(b => b !== "internal");
                const bundleVers = Object.assign(result.assets.bundleVers, overrideSettings.bundleVers);
                const diff = [];
                for (const k of Object.keys(overrideSettings.bundleVers)) {
                    const lv = result.assets.bundleVers[k];
                    if (lv !== undefined && lv !== overrideSettings.bundleVers[k]) diff.push(k + ":" + lv + "->" + overrideSettings.bundleVers[k]);
                }
                cc.settings.overrideSettings("assets", "remoteBundles", remoteBundles);
                cc.settings.overrideSettings("assets", "bundleVers", bundleVers);
                // 超时
                cc.settings.overrideSettings('assets', 'jsbDownloaderTimeout', 60);
                stage("MANIFEST_DELEGATE_APPLIED", { remote: remoteBundles.length, vers: Object.keys(bundleVers).length, versionDiff: diff.slice(0, 12), versionDiffCount: diff.length });
            }, (e) => { fail("MANIFEST_DELEGATE", e); });
        } catch (e) { fail("MANIFEST_DELEGATE", e); }
    });

    stage("HSDK_INIT_START");
    const rawInit = globalThis.HSDK ? globalThis.HSDK.init(globalThis.HSDK.initOpt) : Promise.resolve();
    try {
        await rawInit;
        stage("HSDK_INIT_SUCCESS");
    } catch (e) {
        fail("HSDK_INIT", e);
        if (isHsdkFallbackEnabled()) {
            stage("HSDK_INIT_FALLBACK", { reason: String(e && e.message || e), note: "diagnostic mode only; native protocol skipped" });
        } else {
            throw e;
        }
    }

    stage("APPLICATION_START");
    const stallDetail = () => {
        try {
            const am2 = cc.assetManager;
            const names = [];
            if (am2 && am2.bundles) {
                try { am2.bundles.forEach((b, k) => names.push(k)); } catch (e) {}
                if (!names.length && am2.bundles._map) { try { Object.keys(am2.bundles._map).forEach((k) => names.push(k)); } catch (e) {} }
            }
            const sc = cc.director && cc.director.getScene && cc.director.getScene();
            return { elapsedMs: Date.now() - bootT0, stage: (BD && BD.state && BD.state.stage) || "", bundles: names.join(","), scene: (sc && sc.name) || "" };
        } catch (e) { return { error: String(e) }; }
    };
    [15000, 30000, 45000].forEach((ms) => setTimeout(() => { if (!appStarted) stage("BOOT_STALL", Object.assign({ afterMs: ms }, stallDetail())); }, ms));
    await application.start();
    appStarted = true;
    stage("APPLICATION_STARTED");
}

boot().then(() => stage("BOOT_DONE"), (e) => fail("BOOT", e));
