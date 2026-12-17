"use strict";
/**
 * 零依赖 WebSocket 服务器（RFC 6455）—— 让私服在任意已有 Node 服务器直接跑，无需 npm install。
 * 负责：HTTP Upgrade 握手、帧解析（客户端掩码/服务端非掩码）、二进制帧、ping/pong/close、分片。
 *
 * 客户端连接（实证）: ws(s)://<APP_SERVER>/agent?p=<connParam JSON>&e=<encoding>&lang=chinese
 *   connParam = {roleToken, version, isRestore, connId}
 * 帧载荷 = bon + "x" 加密的 envelope（由 protocol.js 解）。
 */
const crypto = require("crypto");
const { URL } = require("url");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function computeAccept(key) {
  return crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
}

/** 解析 WS 帧。返回 {fin, opcode, payload(Buffer), totalOp} 或 null（需更多数据） */
function parseFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0], b1 = buf[1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < off + 2) return null;
    len = buf.readUInt16BE(off); off += 2;
  } else if (len === 127) {
    if (buf.length < off + 8) return null;
    const hi = buf.readUInt32BE(off), lo = buf.readUInt32BE(off + 4);
    len = hi * 4294967296 + lo; off += 8;
  }
  let mask = null;
  if (masked) {
    if (buf.length < off + 4) return null;
    mask = buf.subarray(off, off + 4); off += 4;
  }
  if (buf.length < off + len) return null;
  let payload = Buffer.from(buf.subarray(off, off + len));
  if (mask) {
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
  }
  return { fin, opcode, payload, consumed: off + len };
}

/** 构造服务端->客户端帧（非掩码） */
function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  header[0] = 0x80 | opcode; // FIN + opcode
  return Buffer.concat([header, data]);
}

/**
 * 附着 WS 到 http.Server
 * @param {http.Server} server
 * @param {object} opts {path, onConnect(conn, query), onFrame(conn, frameBuffer), onClose(conn)}
 */
function attachWebSocket(server, opts) {
  const wsPath = opts.path || "/agent";
  const connections = new Set();

  server.on("upgrade", (req, socket, head) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname !== wsPath) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (!key) { socket.destroy(); return; }
    const accept = computeAccept(key);
    const headers = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Accept: " + accept,
      "\r\n",
    ].join("\r\n");
    socket.write(headers);
    socket.setNoDelay(true);

    const conn = {
      id: Math.random().toString(36).slice(2),
      socket, query: Object.fromEntries(u.searchParams), buffer: Buffer.alloc(0),
      alive: true, fragments: [], fragOpcode: 0, meta: {},
      send(buf) {
        if (!this.alive) return;
        try { socket.write(encodeFrame(0x2, buf)); } catch (e) { this.alive = false; }
      },
      sendText(str) { this.send(Buffer.from(str, "utf8")); },
      close() { this.alive = false; try { socket.write(encodeFrame(0x8, Buffer.alloc(0))); } catch (e) {} socket.destroy(); },
    };
    connections.add(conn);

    socket.on("data", (chunk) => {
      conn.buffer = Buffer.concat([conn.buffer, chunk]);
      // 处理粘包/半包
      for (;;) {
        const f = parseFrame(conn.buffer);
        if (!f) break;
        conn.buffer = conn.buffer.subarray(f.consumed);
        handleFrame(conn, f);
      }
    });
    const cleanup = () => {
      if (connections.has(conn)) {
        connections.delete(conn);
        conn.alive = false;
        if (opts.onClose) { try { opts.onClose(conn); } catch (e) {} }
      }
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);

    if (opts.onConnect) { try { opts.onConnect(conn); } catch (e) {} }
    // 处理 upgrade 时已到达的 head 数据
    if (head && head.length) {
      conn.buffer = Buffer.concat([conn.buffer, head]);
      for (;;) {
        const f = parseFrame(conn.buffer);
        if (!f) break;
        conn.buffer = conn.buffer.subarray(f.consumed);
        handleFrame(conn, f);
      }
    }
  });

  function handleFrame(conn, f) {
    switch (f.opcode) {
      case 0x0: // continuation
        conn.fragments.push(f.payload);
        if (f.fin) {
          const full = Buffer.concat(conn.fragments);
          const op = conn.fragOpcode;
          conn.fragments = [];
          dispatch(conn, op, full);
        }
        break;
      case 0x1: // text
      case 0x2: // binary
        if (f.fin) dispatch(conn, f.opcode, f.payload);
        else { conn.fragOpcode = f.opcode; conn.fragments = [f.payload]; }
        break;
      case 0x8: { // close
        // 解析客户端 close code/reason（诊断 100ms 关闭循环：谁关的、为什么）
        try {
          const pl = f.payload;
          let code = 1005, reason = "";
          if (pl && pl.length >= 2) { code = pl.readUInt16BE(0); reason = pl.slice(2).toString("utf8"); }
          conn.meta.closeCode = code; conn.meta.closeReason = reason;
        } catch (e) {}
        conn.close();
        break;
      }
      case 0x9: // ping -> pong
        try { conn.socket.write(encodeFrame(0xA, f.payload)); } catch (e) {}
        break;
      case 0xA: // pong
        break;
      default:
        break;
    }
  }

  function dispatch(conn, opcode, payload) {
    if (process.env.YQZD_WS_RAW) {
      const hex = payload.slice(0, 48).toString("hex");
      console.log(new Date().toISOString().slice(11, 23), `[ws-raw] id=${conn.id} op=${opcode} len=${payload.length} ${hex}`);
    }
    if (opcode === 0x2) {
      if (opts.onFrame) { try { opts.onFrame(conn, payload); } catch (e) {} }
    } else if (opcode === 0x1) {
      // 文本帧（理论上客户端用二进制；兜底尝试）
      if (opts.onFrameText) { try { opts.onFrameText(conn, payload.toString("utf8")); } catch (e) {} }
    }
  }

  return { connections, encodeFrame };
}

module.exports = { attachWebSocket, parseFrame, encodeFrame, computeAccept };