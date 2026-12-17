System.register("chunks:///_virtual/o4e-core.mjs", [], (function () {
  var exports = {};
  return {
    setters: [],
    execute: function () {
      exports.StateMachine = class StateMachine {
        constructor() { this.stateMap = new Map(); this.curState = null; this._pending = null; }
        registerState(s) { s.stateMachine = this; this.stateMap.set(s.state, s); }
        getCurState() { return this.stateMap.get(this.curState); }
        getState(n) { return this.stateMap.get(n); }
        changeState(n) {
          const prev = this.getCurState();
          if (prev && typeof prev.exit === "function") { try { prev.exit(); } catch (e) {} }
          const nx = this.stateMap.get(n);
          if (!nx) return;
          this.curState = n; this._pending = null;
          if (typeof nx.enter === "function") { try { const p = nx.enter(); if (p && typeof p.catch === "function") p.catch(() => {}); } catch (e) {} }
        }
        changeStateNextFrame(n) { this._pending = n; }
        finishState() { const s = this.getCurState(); if (s && s.nextState) this.changeState(s.nextState); }
        finishStateNextFrame() { const s = this.getCurState(); if (s && s.nextState) this.changeStateNextFrame(s.nextState); }
        update(dt) {
          if (this._pending != null) { const n = this._pending; this._pending = null; this.changeState(n); }
          const cur = this.getCurState();
          if (cur && typeof cur.update === "function") { try { cur.update(dt); } catch (e) {} }
        }
      };
      exports.isMap = function (v) { return v instanceof Map; };
      exports.waitForCondition = function (fn, opts) {
        const timeout = (opts && opts.timeout) || 10000; const t0 = Date.now();
        return new Promise((resolve, reject) => {
          const poll = () => {
            let ok = false; try { ok = !!fn(); } catch (e) {}
            if (ok) return resolve(true);
            if (Date.now() - t0 > timeout) return reject(new Error("waitForCondition timeout"));
            setTimeout(poll, 100);
          };
          poll();
        });
      };
      exports.WebSocketClientState = { Disconnected: 0, Connecting: 1, Connected: 2, Reconnecting: 3, Closed: 4 };
      exports.EVENT_PRECONNECT = { create() { const subs = []; return { add(f) { subs.push(f); }, remove(f) { const i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }, emit() { for (const f of subs.slice()) try { f(); } catch (e) {} } }; } };
      exports.EVENT_CLOSED = { create() { const subs = []; return { add(f) { subs.push(f); }, remove(f) { const i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }, emit() { for (const f of subs.slice()) try { f(); } catch (e) {} } }; } };
      exports.setSender = function (sender) { exports.__sender = sender; };
      exports.SyncData = class SyncData { constructor() { this.map = new Map(); } set(k, v) { this.map.set(k, v); } get(k) { return this.map.get(k); } };
      exports.HttpDelegate = class HttpDelegate {
        static request(url, opts) {
          return new Promise((resolve) => {
            try {
              const xhr = new XMLHttpRequest();
              xhr.open((opts && opts.method) || "GET", url, true);
              xhr.onload = () => resolve({ status: xhr.status, data: xhr.responseText });
              xhr.onerror = () => resolve({ status: 0, data: "" });
              xhr.send((opts && opts.body) || null);
            } catch (e) { resolve({ status: 0, data: "" }); }
          });
        }
      };
      exports.WebSocketDelegate = class WebSocketDelegate {
        constructor(url) { this.url = url; this.ws = null; }
        connect(handlers) {
          const h = handlers || {};
          try {
            const ws = new WebSocket(this.url);
            ws.binaryType = "arraybuffer";
            ws.onopen = () => { this.ws = ws; h.onopen && h.onopen(); };
            ws.onmessage = (ev) => h.onmessage && h.onmessage(ev.data);
            ws.onclose = (ev) => h.onclose && h.onclose(ev);
            ws.onerror = (ev) => h.onerror && h.onerror(ev);
          } catch (e) { h.onerror && h.onerror(e); }
        }
        send(data) { try { this.ws && this.ws.send(data); } catch (e) {} }
        close() { try { this.ws && this.ws.close(); } catch (e) {} }
      };
      exports.default = exports;
    },
  };
}));
