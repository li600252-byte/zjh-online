'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 1024 * 1024; // 1MB guard

const READY_STATE = {
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
};

function encodeFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer)
    ? payloadBuffer
    : Buffer.from(String(payloadBuffer || ''), 'utf8');
  const len = payload.length;

  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

class WSConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.id = crypto.randomUUID();
    this.socket = socket;
    this.req = req;
    this.readyState = READY_STATE.OPEN;
    this.isAlive = true;
    this._buffer = Buffer.alloc(0);
    this._fragmentOpcode = null;
    this._fragmentChunks = [];
    this._fragmentSize = 0;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      this._cleanup(1006, 'Socket error');
    });
    socket.on('close', () => {
      this._cleanup(1006, 'Connection closed');
    });
    socket.on('end', () => {
      this._cleanup(1000, 'Connection ended');
    });
  }

  _onData(chunk) {
    if (this.readyState === READY_STATE.CLOSED) return;
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk]);
    this._parseFrames();
  }

  _parseFrames() {
    while (this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < offset + 2) return;
        payloadLen = this._buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this._buffer.length < offset + 8) return;
        const bigLen = this._buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }

      let maskKey = null;
      if (masked) {
        if (this._buffer.length < offset + 4) return;
        maskKey = this._buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      if (this._buffer.length < offset + payloadLen) return;

      const rawPayload = this._buffer.subarray(offset, offset + payloadLen);
      this._buffer = this._buffer.subarray(offset + payloadLen);

      let payload;
      if (masked && maskKey) {
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = rawPayload[i] ^ maskKey[i & 3];
        }
      } else {
        payload = Buffer.from(rawPayload);
      }

      this._handleFrame(fin, opcode, payload);
      if (this.readyState !== READY_STATE.OPEN) return;
    }
  }

  _handleFrame(fin, opcode, payload) {
    this.isAlive = true;

    // Control frames (Close, Ping, Pong)
    if (opcode === 0x8) {
      let code = 1000;
      let reason = '';
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        reason = payload.subarray(2).toString('utf8');
      }
      if (this.readyState === READY_STATE.OPEN) {
        this.close(code, reason);
      } else {
        this._cleanup(code, reason);
      }
      return;
    }

    if (opcode === 0x9) {
      // Ping -> respond with Pong
      this._writeRaw(encodeFrame(0xA, payload));
      return;
    }

    if (opcode === 0xA) {
      // Pong
      this.emit('pong', payload);
      return;
    }

    // Data frames
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        this._emitMessage(opcode, payload);
      } else {
        this._fragmentOpcode = opcode;
        this._fragmentChunks = [payload];
        this._fragmentSize = payload.length;
      }
      return;
    }

    if (opcode === 0x0) {
      if (this._fragmentOpcode === null) {
        this.close(1002, 'Unexpected continuation frame');
        return;
      }
      this._fragmentSize += payload.length;
      if (this._fragmentSize > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Fragmented message too large');
        return;
      }
      this._fragmentChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this._fragmentChunks);
        const op = this._fragmentOpcode;
        this._fragmentOpcode = null;
        this._fragmentChunks = [];
        this._fragmentSize = 0;
        this._emitMessage(op, full);
      }
    }
  }

  _emitMessage(opcode, payload) {
    if (opcode === 0x1) {
      this.emit('message', payload.toString('utf8'));
    } else {
      this.emit('message', payload);
    }
  }

  _writeRaw(buf) {
    if (this.readyState === READY_STATE.CLOSED || this.socket.destroyed || !this.socket.writable) {
      return false;
    }
    try {
      this.socket.write(buf);
      return true;
    } catch {
      this._cleanup(1006, 'Write failed');
      return false;
    }
  }

  send(data) {
    if (this.readyState !== READY_STATE.OPEN) return false;
    const isBuf = Buffer.isBuffer(data);
    return this._writeRaw(encodeFrame(isBuf ? 0x2 : 0x1, isBuf ? data : String(data)));
  }

  sendJSON(obj) {
    return this.send(JSON.stringify(obj));
  }

  ping(data = '') {
    if (this.readyState !== READY_STATE.OPEN) return false;
    return this._writeRaw(encodeFrame(0x9, Buffer.from(data)));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === READY_STATE.CLOSED) return;
    const wasOpen = this.readyState === READY_STATE.OPEN;
    this.readyState = READY_STATE.CLOSING;
    if (wasOpen && this.socket.writable) {
      const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this._writeRaw(encodeFrame(0x8, payload));
    }
    try {
      this.socket.end();
    } catch {
      // ignore
    }
    this._cleanup(code, reason);
  }

  terminate() {
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
    this._cleanup(1006, 'Terminated');
  }

  _cleanup(code, reason) {
    if (this.readyState === READY_STATE.CLOSED) return;
    this.readyState = READY_STATE.CLOSED;
    this._buffer = Buffer.alloc(0);
    this._fragmentChunks = [];
    this.emit('close', code, reason);
  }
}

class SimpleWSServer extends EventEmitter {
  constructor(httpServer, options = {}) {
    super();
    this.clients = new Set();
    this.heartbeatIntervalMs = options.heartbeatIntervalMs || 25000;
    this._onUpgrade = this._handleUpgrade.bind(this);
    httpServer.on('upgrade', this._onUpgrade);

    this._heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping('hb');
      }
    }, this.heartbeatIntervalMs);
    if (this._heartbeatTimer.unref) {
      this._heartbeatTimer.unref();
    }
  }

  _handleUpgrade(req, socket, head) {
    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    if (upgrade !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC_GUID)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n');

    socket.write(headers);

    const conn = new WSConnection(socket, req);
    this.clients.add(conn);
    conn.on('close', () => {
      this.clients.delete(conn);
    });

    this.emit('connection', conn, req);

    if (head && head.length > 0) {
      conn._onData(head);
    }
  }

  close() {
    clearInterval(this._heartbeatTimer);
    for (const client of this.clients) {
      client.close(1001, 'Server shutting down');
    }
    this.clients.clear();
  }
}

module.exports = { SimpleWSServer, WSConnection, READY_STATE, encodeFrame };
