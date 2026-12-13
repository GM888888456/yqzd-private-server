#!/usr/bin/env python3
"""Apply privacy-safe boot telemetry markers to the patched game bundle."""
from pathlib import Path
import sys

TARGET = Path(__file__).resolve().parents[1] / "resources/game/index.6f563.js"

PATCHES = [
    (
        'async enter(){s.time("GameManifestState"),this.progress=.4;const t=o.ins;await t.manifest(),a(i.Loading,{stepStr:"manifest"}),s.timeEnd("GameManifestState"),this.finishStateNextFrame()}',
        'async enter(){globalThis.__pvtBootMark?.("game-manifest-start"),s.time("GameManifestState"),this.progress=.4;const t=o.ins;await t.manifest(),globalThis.__pvtBootMark?.("game-manifest-ok"),a(i.Loading,{stepStr:"manifest"}),s.timeEnd("GameManifestState"),this.finishStateNextFrame()}',
        "GameManifestState",
    ),
    (
        'async enter(){n.time("GameLoginState");let t=f.isNativeAPP||f.isH5;this.progress=t?1:.6,localStorage.removeItem(r.DY_SCAN_LOGIN_RESULT),await this.waitForNetworkReady();const e=o.ins,i=v.loginPlatType;',
        'async enter(){globalThis.__pvtBootMark?.("game-login-start"),n.time("GameLoginState");let t=f.isNativeAPP||f.isH5;this.progress=t?1:.6,localStorage.removeItem(r.DY_SCAN_LOGIN_RESULT),await this.waitForNetworkReady(),globalThis.__pvtBootMark?.("network-ready");const e=o.ins,i=v.loginPlatType;',
        "GameLoginState entry/network",
    ),
    (
        'try{if(y){let t=await a(10,1,e.loginAuthUser,null,e);if(!t)return void n.error("loginAuthUser failed");m.ins.open(S.GameStartUI,(async()=>{await a(10,1,e.login,null,e),s()}),t.getData().user)}else await a(10,1,e.login,null,e),s()}catch(t){return void n.error(t)}',
        'try{if(y){globalThis.__pvtBootMark?.("login-authuser-start");let t=await a(10,1,e.loginAuthUser,null,e);if(!t)return void n.error("loginAuthUser failed");globalThis.__pvtBootMark?.("login-authuser-ok"),m.ins.open(S.GameStartUI,(async()=>{globalThis.__pvtBootMark?.("game-login-start");await a(10,1,e.login,null,e),globalThis.__pvtBootMark?.("game-login-ok"),s()}),t.getData().user)}else{globalThis.__pvtBootMark?.("game-login-start");await a(10,1,e.login,null,e),globalThis.__pvtBootMark?.("game-login-ok"),s()}}catch(t){globalThis.__pvtBootMark?.("game-login-fail");return void n.error(t)}',
        "GameLoginState auth/login",
    ),
    (
        'async authUser(){if(this._authUserResult)return this._authUserResult;const e=v.ins;let t;try{var n;const i=await e.getLoginInfo(),o=',
        'async authUser(){globalThis.__pvtBootMark?.("auth-user-start");if(this._authUserResult)return this._authUserResult;const e=v.ins;let t;try{var n;const i=await e.getLoginInfo();globalThis.__pvtBootMark?.("login-info-ok");const o=',
        "authUser/login-info",
    ),
    (
        't=await f.authUser({platform:env.GAME_SERVER_PLATFORM,info:u,scene:0,referrerInfo:"",clientInfo:s,platformId:o}),console.log("echo>>",o)}',
        'globalThis.__pvtBootMark?.("auth-http-start"),t=await f.authUser({platform:env.GAME_SERVER_PLATFORM,info:u,scene:0,referrerInfo:"",clientInfo:s,platformId:o}),globalThis.__pvtBootMark?.("auth-http-ok"),console.log("echo>>",o)}',
        "authUser HTTP",
    ),
    (
        '}catch(t){throw o.error("authUser error,error=%o, encryptUserInfo=%o",t,e.encryptUserInfo),e.showModal',
        '}catch(t){globalThis.__pvtBootMark?.("auth-user-fail");throw o.error("authUser error,error=%o, encryptUserInfo=%o",t,e.encryptUserInfo),e.showModal',
        "authUser error",
    ),
    (
        'async connectServer(){const e=this._authUserResult;if(!e)throw"authUserResult is null";if(!await w.ins.connect(u,e.rawData.roleToken,i.X))throw' + chr(96) + chr(36) + '{e.code} connect failed' + chr(96) + ';if(!w.ins.isConnected())throw"websocket connect failed";return!0}',
        'async connectServer(){globalThis.__pvtBootMark?.("ws-connect-start");const e=this._authUserResult;if(!e)throw"authUserResult is null";if(!await w.ins.connect(u,e.rawData.roleToken,i.X))throw' + chr(96) + chr(36) + '{e.code} connect failed' + chr(96) + ';if(!w.ins.isConnected())throw"websocket connect failed";globalThis.__pvtBootMark?.("ws-connect-ok");return!0}',
        "connectServer",
    ),
    (
        'async roleLogin(e){const t=await h.roleLogin({});',
        'async roleLogin(e){globalThis.__pvtBootMark?.("role-login-start");const t=await h.roleLogin({});globalThis.__pvtBootMark?.(t.code?"role-login-response-error":"role-login-response-ok");',
        "roleLogin",
    ),
]


def main():
    if not TARGET.is_file():
        raise SystemExit("missing game bundle: " + str(TARGET))
    source = TARGET.read_text(encoding="utf-8")
    applied, already = [], []
    for old, new, label in PATCHES:
        if new in source:
            already.append(label)
            continue
        count = source.count(old)
        if count != 1:
            raise SystemExit("refusing partial patch: " + label + ": found " + str(count) + ", expected exactly 1")
        source = source.replace(old, new, 1)
        applied.append(label)

    if "--check" in sys.argv:
        print("Check mode: all patch anchors verified; no file changed.")
    else:
        temp = TARGET.with_suffix(TARGET.suffix + ".bootdiag.tmp")
        temp.write_text(source, encoding="utf-8")
        temp.replace(TARGET)
    print("Boot diagnostics patched:", len(applied), "; already present:", len(already))
    for label in applied:
        print("  [PATCH]", label)
    for label in already:
        print("  [SKIP] ", label)
    print("Updated:", TARGET)


if __name__ == "__main__":
    main()
