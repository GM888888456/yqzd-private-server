'use strict';

(function () {

    const formatValue = (value) => {
        if (typeof value !== "string") return value;
        if (value === "") return value;
        if (value === "false") return false;
        if (value === "true") return true;
        if (value === "null") return null;
        if (value === "undefined") return undefined;
        const numberValue = +value;
        if (numberValue === numberValue) return numberValue;
        const c0 = value[0];
        const cl = value[value.length - 1];

        if (
            (c0 === "[" && cl === "]")
            || (c0 === "{" && cl === "}")
        ) {
            try {
                return JSON.parse(value);
            }
            catch (error) {
                
            }
        }

        return value;
    }

    globalThis.env = Object.create(null);

    env.APP_ENGINE = 'cc3';
    env.APP_HOST = 'native';
    env.APP_PLATFORM = 'ios';
    env.APP_STAGE = 'production';
    env.APP_MODE = 'release';
    env.APP_VERSION = '0.1.78';
    env.PVT_BUILD = 'B02';
    env.APP_HOT_UPDATE_VERSION = '0.0.1';
    env.APP_DEBUG = false;
    env.APP_CDN = 'http://103.149.93.127:8443/ios';
    env.APP_CDNS = ["http://103.149.93.127:8443/ios"];
    env.APP_SERVER = 'http://103.149.93.127:8443';
    env.APP_SERVER_AUDIT = 'http://103.149.93.127:8443';
    env.APP_MANIFEST_URL = 'manifest/ios';
    env.APP_COMMIT_ID = '#68476439a2a3e3f10b148fd6b2cbb0a567bddbe3';
    env.GAME_SERVER_PLATFORM = 'hortor-mix';
    env.GAME_SERVER_DEBUG = false;
    env.BATTLE_VERSION = '0.0.41';
    

    if (typeof localStorage !== "undefined") {
        for (let i = 0, l = localStorage.length;i < l; ++i) {
            const k = localStorage.key(i);

            if (k in env) {
                env[k] = formatValue(localStorage.getItem(k));
            }
        }
    }
    
    if (typeof location !== "undefined" && typeof URLSearchParams !== "undefined") {
        const params = new URLSearchParams(location.search);
        params.forEach((v, k) => {
            if (k in env) {
                env[k] = formatValue(v);
            }
        });
    }
})();
