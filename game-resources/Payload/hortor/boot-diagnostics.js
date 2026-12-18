"use strict";
/**
 * 0.1.78 启动链路诊断系统（P0）
 * - 统一阶段日志：本地 console 独立于网络上报，网络失败不影响启动。
 * - 上报：GET {APP_SERVER}/bootlog?ev=stage&name=&detail=&t=&id=&v=&sid=
 * - 网络探针：fetch / XMLHttpRequest 拦截，产出 BUNDLE_* 事件。
 * - 游戏侧钩子：globalThis.__pvtBootMark(name) 供游戏 bundle 打点。
 */
(function () {
    var startedAt = Date.now();
    var state = {
        version: (typeof env !== "undefined" && env.APP_VERSION) || "0.1.78",
        build: (typeof env !== "undefined" && env.PVT_BUILD) || "B02",
        stage: "BOOT_START",
        errors: [],
        history: []
    };
    function deviceId() {
        try {
            var k = "pvt_boot_dev_id";
            var v = localStorage.getItem(k);
            if (!v) {
                v = "dev-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
                localStorage.setItem(k, v);
            }
            return v;
        } catch (e) { return "dev-nostore"; }
    }
    var deviceId = deviceId();
    var sid = "s" + startedAt.toString(36);
    function serializeDetail(detail) {
        if (detail == null) return "";
        if (typeof detail === "string") return detail.slice(0, 900);
        try { return JSON.stringify(detail).slice(0, 900); } catch (e) { return String(detail).slice(0, 900); }
    }
    function beacon(stage, detail) {
        try {
            if (typeof fetch !== "function") return;
            var server = (typeof env !== "undefined" && env.APP_SERVER) ? env.APP_SERVER : "";
            if (!server) return;
            var url = server + "/bootlog?ev=stage&name=" + encodeURIComponent(stage) +
                "&detail=" + encodeURIComponent(serializeDetail(detail).slice(0, 600)) +
                "&t=" + Date.now() +
                "&id=" + encodeURIComponent(deviceId) +
                "&v=" + encodeURIComponent(state.version) +
                "&sid=" + encodeURIComponent(sid);
            fetch(url, { method: "GET" }).catch(function () {});
        } catch (e) { /* 上报失败绝不影响启动 */ }
    }
    function report(stage, detail) {
        var event = {
            stage: stage,
            detail: serializeDetail(detail),
            elapsed: Date.now() - startedAt,
            timestamp: Date.now(),
            sid: sid
        };
        state.stage = stage;
        state.history.push(event);
        if (state.history.length > 400) state.history.shift();
        try { console.log("[BOOT] " + JSON.stringify(event)); } catch (e) {}
        beacon(stage, event.detail);
        return event;
    }
    function error(stage, err) {
        var message = err && err.stack ? err.stack : (typeof err === "string" ? err : serializeDetail(err));
        state.errors.push({ stage: stage, message: message });
        report(stage + "_ERROR", message);
    }
    globalThis.BootDiagnostics = {
        report: report,
        error: error,
        state: state,
        deviceId: deviceId,
        sid: sid
    };
    // 游戏 bundle 侧打点钩子（index.6f563.js 中已埋 __pvtBootMark 调用）
    globalThis.__pvtBootMark = function (name) {
        try { report("GAME:" + name); } catch (e) {}
    };

    // ---- 网络探针：远程 Bundle 下载诊断 ----
    function classify(url) {
        try {
            var u = String(url || "");
            var m = u.match(/\/remote\/([^\/?#]+)/);
            var bundle = m ? m[1] : "";
            var kind = "other";
            if (/cc\.config\.|config\.json(\?|$)/i.test(u)) kind = "config";
            else if (/index\.[0-9a-f]+\.js(\?|$)|index\.js(\?|$)/i.test(u)) kind = "script";
            else if (bundle) kind = "asset";
            return { bundle: bundle, kind: kind };
        } catch (e) { return { bundle: "", kind: "other" }; }
    }
    function installNetProbe() {
        if (globalThis.__pvtNetProbeInstalled) return;
        globalThis.__pvtNetProbeInstalled = true;
        var of = typeof fetch === "function" ? fetch : null;
        if (of && typeof window !== "undefined" && !of.__pvtWrapped) {
            var fw = function (input, init) {
                var url = typeof input === "string" ? input : (input && input.url) || "";
                var c = classify(url);
                var t0 = Date.now();
                if (c.bundle) report("BUNDLE_REQUEST", { url: url, bundle: c.bundle, kind: c.kind });
                return of.call(window, input, init).then(function (res) {
                    var st = res && res.status;
                    if (c.bundle) {
                        report(st && st < 400 ? "BUNDLE_RESPONSE" : "BUNDLE_DOWNLOAD_FAILED",
                            { url: url, bundle: c.bundle, status: st, ms: Date.now() - t0 });
                        if (st && st < 400) {
                            if (c.kind === "config") report("BUNDLE_PARSE_SUCCESS", { url: url, bundle: c.bundle });
                            else report("BUNDLE_DOWNLOAD_SUCCESS", { url: url, bundle: c.bundle, status: st, ms: Date.now() - t0 });
                        }
                    }
                    return res;
                }, function (err) {
                    if (c.bundle) report("BUNDLE_DOWNLOAD_FAILED", { url: url, bundle: c.bundle, error: String(err && err.message || err), ms: Date.now() - t0 });
                    throw err;
                });
            };
            fw.__pvtWrapped = true;
            window.fetch = fw;
        }
        var XP = typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype;
        if (XP && XP.open && XP.send && !XP.__pvtWrapped) {
            var oo = XP.open, os = XP.send;
            XP.open = function (m, u) {
                try { this.__pvtUrl = u; this.__pvtT0 = Date.now(); } catch (e) {}
                return oo.apply(this, arguments);
            };
            XP.send = function (body) {
                try {
                    var u = this.__pvtUrl || "";
                    var c = classify(u);
                    if (c.bundle) {
                        report("BUNDLE_REQUEST", { url: u, bundle: c.bundle, kind: c.kind, xhr: true });
                        var self = this;
                        self.addEventListener("loadend", function () {
                            var st = self.status;
                            var ms = Date.now() - (self.__pvtT0 || Date.now());
                            var bytes = 0;
                            try { bytes = (self.response && self.response.length) || 0; } catch (e) {}
                            if (st && st < 400) {
                                report("BUNDLE_DOWNLOAD_SUCCESS", { url: u, bundle: c.bundle, status: st, ms: ms, bytes: bytes });
                                if (c.kind === "config") report("BUNDLE_PARSE_SUCCESS", { url: u, bundle: c.bundle });
                            } else {
                                report("BUNDLE_DOWNLOAD_FAILED", { url: u, bundle: c.bundle, status: st, ms: ms });
                            }
                        });
                    }
                } catch (e) {}
                return os.apply(this, arguments);
            };
            XP.__pvtWrapped = true;
        }
    }
    installNetProbe();


    // 全局 JS 错误捕获：悬挂的 Promise 链常以未处理拒绝形式出现
    try {
        if (typeof window !== "undefined") {
            window.addEventListener("error", function (ev) {
                try { report("WINDOW_ERROR", (ev && ev.message) + " @" + (ev && ev.filename) + ":" + (ev && ev.lineno)); } catch (e) {}
            });
            window.addEventListener("unhandledrejection", function (ev) {
                try {
                    var r = ev && ev.reason;
                    report("UNHANDLED_REJECTION", (r && (r.stack || r.message)) || String(r));
                } catch (e) {}
            });
        }
    } catch (e) {}

    report("BOOT_DIAG_READY", { version: state.version, build: state.build });
    // 引擎（jsb-adapter）加载完成后 XHR 类才挂载；供 main.js 在 cc 导入后补装探针
    globalThis.__pvtInstallNetProbe = installNetProbe;
})();
