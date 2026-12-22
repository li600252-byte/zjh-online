'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { SimpleWSServer } = require('./wsServer');
const { RoomManager } = require('./game/roomManager');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function getLanIPv4Addresses() {
  const ifaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push({ name, address: info.address });
      }
    }
  }
  // Prefer typical Wi-Fi/LAN subnets (192.168.x.x, 10.x.x.x) first
  addresses.sort((a, b) => {
    const score = (ip) => (ip.startsWith('192.168.') ? 3 : ip.startsWith('10.') ? 2 : 1);
    return score(b.address) - score(a.address);
  });
  return addresses;
}

function createAppServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const roomManager = new RoomManager();

  const httpServer = http.createServer((req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          rooms: roomManager.rooms.size,
          players: roomManager.players.size,
          uptimeSec: Math.floor(process.uptime()),
        })
      );
      return;
    }

    if (pathname === '/api/server-info') {
      const actualPort = httpServer.address()?.port || port;
      const lanAddresses = getLanIPv4Addresses().map((item) => ({
        name: item.name,
        ip: item.address,
        url: `http://${item.address}:${actualPort}`,
      }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          port: actualPort,
          lanAddresses,
        })
      );
      return;
    }

    // Static file serving with path-traversal protection
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.resolve(PUBLIC_DIR, `.${filePath}`);
    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(resolved, (err, stat) => {
      if (err || !stat.isFile()) {
        // Fallback to index.html for SPA routes
        const fallback = path.join(PUBLIC_DIR, 'index.html');
        fs.readFile(fallback, (fbErr, data) => {
          if (fbErr) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
          });
          res.end(data);
        });
        return;
      }

      const ext = path.extname(resolved).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      fs.readFile(resolved, (readErr, data) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Internal Server Error');
          return;
        }
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
        });
        res.end(data);
      });
    });
  });

  const wsServer = new SimpleWSServer(httpServer, {
    heartbeatIntervalMs: options.heartbeatIntervalMs || 25000,
  });

  wsServer.on('connection', (ws) => {
    ws.on('message', (data) => {
      if (typeof data === 'string') {
        roomManager.handleMessage(ws, data);
      }
    });
    ws.on('close', () => {
      roomManager.handleDisconnect(ws);
    });
  });

  function start() {
    return new Promise((resolve) => {
      httpServer.listen(port, host, () => {
        const addr = httpServer.address();
        resolve({ port: addr.port, host: addr.address });
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      roomManager.destroy();
      wsServer.close();
      httpServer.close(() => resolve());
    });
  }

  return { httpServer, wsServer, roomManager, start, close };
}

if (require.main === module) {
  const app = createAppServer();
  app.start().then(({ port }) => {
    const lan = getLanIPv4Addresses();
    console.log('');
    console.log('===============================================');
    console.log('  🃏 炸金花联网对战服务器已启动！');
    console.log(`  本机访问:   http://localhost:${port}`);
    if (lan.length > 0) {
      lan.forEach((item, idx) => {
        const prefix = idx === 0 ? '  手机局域网: ' : '             ';
        console.log(`${prefix}http://${item.address}:${port}  (${item.name})`);
      });
    } else {
      console.log('  手机局域网: 未检测到局域网 IPv4（请连接 Wi-Fi）');
    }
    console.log('===============================================');
    console.log('  提示: 同一 Wi-Fi 下手机打开上方局域网地址或扫码即可一起玩！');
    console.log('');
  });
}

module.exports = { createAppServer, getLanIPv4Addresses };
