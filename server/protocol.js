"use strict";
/**
 * 消息 envelope：frame <-> 线上字节
 * 客户端路径: wsDelegate.send -> Ce(frame,enc)=xorEncode(bon.encode(frame)) -> ws.send(ArrayBuffer)
 *             ws.onmessage -> addResp -> Re(data,enc)=new ReceiveMsgImpl(bon.decode(xorDecode(data)))
 *
 * 请求 frame（客户端发）: { ack, body:Uint8Array(=bon(params)), c?, cmd, hint?, seq, time }
 * 响应 frame（私服回）  : { ack, body:Uint8Array(=bon(respData)), cmd, resp:<请求seq>, seq, code, error, time }
 *   - resp = 请求的 seq（客户端 doReceive 以 e.resp===sendMsg.seq 关联异步回调）
 *   - code = 0 成功；<0 客户端进入 Error 态；>=0 非 0 客户端 toast(error)
 *   - body 为嵌套 bon 字节（客户端 Ee.rawData = bon.decode(frame.body)）
 */
const bon = require("./bon");
const cipher = require("./cipher");

function encodeFrame(frame) {
  return cipher.xorEncode(bon.encode(frame));
}

function decodeFrame(bytes) {
  const plain = cipher.autoDetectDecrypt(bytes);
  return bon.decode(plain);
}

// 解析请求 body（frame.body 为 Uint8Array）
function decodeBody(frame) {
  if (frame && frame.body instanceof Uint8Array) {
    try { return bon.decode(frame.body); } catch (e) { return null; }
  }
  if (frame && frame.body && typeof frame.body === "object") return frame.body;
  return {};
}

// 构造响应 body（自动 bon 编码为 Uint8Array）
function encodeBody(respData) {
  return bon.encode(respData == null ? {} : respData);
}

module.exports = { encodeFrame, decodeFrame, decodeBody, encodeBody };