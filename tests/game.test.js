'use strict';

const assert = require('assert');
const net = require('net');
const crypto = require('crypto');
const http = require('http');

const { HAND_TYPE } = require('../server/game/constants');
const {
  createDeck,
  shuffleDeck,
  evaluateHand,
  compareHands,
  determineShowdownWinners,
} = require('../server/game/handEvaluator');
const { createAppServer } = require('../server/index');
require('../public/js/qrcode'); // attaches globalThis.MiniQR

// Minimal RFC 6455 test client (masked frames as required by browsers)
class TestWSClient {
  constructor(port) {
    this.port = port;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.messages = [];
    this.waiters = [];
    this.connected = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.createConnection({ host: '127.0.0.1', port: this.port }, () => {
        const req = [
          'GET /ws HTTP/1.1',
          `Host: 127.0.0.1:${this.port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n',
        ].join('\r\n');
        socket.write(req);
      });

      this.socket = socket;
      let handshakeDone = false;

      socket.on('error', reject);
      socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!handshakeDone) {
          const idx = this.buffer.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const headerStr = this.buffer.subarray(0, idx).toString('utf8');
          assert(headerStr.includes('101 Switching Protocols'), 'Expected 101 handshake');
          this.buffer = this.buffer.subarray(idx + 4);
          handshakeDone = true;
          this.connected = true;
          resolve();
        }
        this._parse();
      });
    });
  }

  _parse() {
    while (this.buffer.length >= 2) {
      const opcode = this.buffer[0] & 0x0f;
      let len = this.buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        len = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buffer.length < offset + len) return;
      const payload = this.buffer.subarray(offset, offset + len);
      this.buffer = this.buffer.subarray(offset + len);

      if (opcode === 0x9) {
        // reply pong masked
        this._sendRaw(0xA, payload);
      } else if (opcode === 0x1) {
        const parsed = JSON.parse(payload.toString('utf8'));
        this.messages.push(parsed);
        this._flushWaiters();
      }
    }
  }

  _flushWaiters() {
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const w = this.waiters[i];
      const idx = this.messages.findIndex(w.pred);
      if (idx !== -1) {
        const msg = this.messages.splice(idx, 1)[0];
        this.waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  }

  waitFor(pred, timeoutMs = 4000) {
    const idx = this.messages.findIndex(pred);
    if (idx !== -1) {
      return Promise.resolve(this.messages.splice(idx, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wi = this.waiters.findIndex((w) => w.resolve === resolve);
        if (wi !== -1) this.waiters.splice(wi, 1);
        reject(new Error('Timed out waiting for WS message'));
      }, timeoutMs);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  _sendRaw(opcode, payloadBuf) {
    const mask = crypto.randomBytes(4);
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
    } else {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    }
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) {
      masked[i] = payloadBuf[i] ^ mask[i & 3];
    }
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  sendJSON(obj) {
    this._sendRaw(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  close() {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
  }
}

function c(rank, suit) {
  return { rank, suit };
}

function testHandEvaluator() {
  const deck = createDeck();
  assert.strictEqual(deck.length, 52, 'Deck must have 52 cards');
  assert.strictEqual(shuffleDeck(deck).length, 52, 'Shuffled deck must have 52 cards');

  const baoziA = [c(14, 'S'), c(14, 'H'), c(14, 'D')];
  const baozi2 = [c(2, 'S'), c(2, 'H'), c(2, 'C')];
  const sfQKA = [c(14, 'H'), c(13, 'H'), c(12, 'H')];
  const sf432 = [c(4, 'S'), c(3, 'S'), c(2, 'S')];
  const sfA23 = [c(14, 'C'), c(2, 'C'), c(3, 'C')];
  const flushA = [c(14, 'D'), c(10, 'D'), c(4, 'D')];
  const flush235 = [c(5, 'S'), c(3, 'S'), c(2, 'S')]; // suited 235 is Flush, NOT special 235
  const strQKA = [c(14, 'S'), c(13, 'H'), c(12, 'D')];
  const strA23 = [c(14, 'S'), c(3, 'H'), c(2, 'D')];
  const pairK = [c(13, 'S'), c(13, 'H'), c(9, 'D')];
  const pairKLow = [c(13, 'C'), c(13, 'D'), c(4, 'S')];
  const highA = [c(14, 'S'), c(9, 'H'), c(4, 'D')];
  const special235 = [c(5, 'S'), c(3, 'H'), c(2, 'D')];
  const high632 = [c(6, 'S'), c(3, 'H'), c(2, 'D')];

  assert.strictEqual(evaluateHand(baoziA).type, HAND_TYPE.BAOZI);
  assert.strictEqual(evaluateHand(sfQKA).type, HAND_TYPE.TONGHUASHUN);
  assert.strictEqual(evaluateHand(sfA23).type, HAND_TYPE.TONGHUASHUN);
  assert.strictEqual(evaluateHand(flushA).type, HAND_TYPE.JINHUA);
  assert.strictEqual(evaluateHand(flush235).type, HAND_TYPE.JINHUA);
  assert.strictEqual(evaluateHand(flush235).isSpecial235, false);
  assert.strictEqual(evaluateHand(strA23).type, HAND_TYPE.SHUNZI);
  assert.strictEqual(evaluateHand(pairK).type, HAND_TYPE.DUIZI);
  assert.strictEqual(evaluateHand(special235).type, HAND_TYPE.SANPAI);
  assert.strictEqual(evaluateHand(special235).isSpecial235, true);

  // Strict hierarchy
  assert.strictEqual(compareHands(baozi2, sfQKA).result, 1);
  assert.strictEqual(compareHands(sfQKA, sf432).result, 1);
  assert.strictEqual(compareHands(sf432, sfA23).result, 1);
  assert.strictEqual(compareHands(sfA23, flushA).result, 1);
  assert.strictEqual(compareHands(flushA, strQKA).result, 1);
  assert.strictEqual(compareHands(strQKA, strA23).result, 1);
  assert.strictEqual(compareHands(strA23, pairK).result, 1);
  assert.strictEqual(compareHands(pairK, pairKLow).result, 1);
  assert.strictEqual(compareHands(pairKLow, highA).result, 1);
  assert.strictEqual(compareHands(high632, special235).result, 1);

  // Special 235 vs Baozi
  const s235Win = compareHands(special235, baoziA, { special235BeatsBaozi: true });
  assert.strictEqual(s235Win.result, 1);
  assert.strictEqual(s235Win.special235Win, true);

  const s235Off = compareHands(special235, baoziA, { special235BeatsBaozi: false });
  assert.strictEqual(s235Off.result, -1);

  // Suited 235 is a Flush, loses to Baozi
  assert.strictEqual(compareHands(flush235, baozi2, { special235BeatsBaozi: true }).result, -1);

  // Exact rank tie
  const tieA = [c(14, 'S'), c(10, 'H'), c(7, 'D')];
  const tieB = [c(14, 'C'), c(10, 'D'), c(7, 'S')];
  assert.strictEqual(compareHands(tieA, tieB).result, 0);

  // Multi-way showdown: 235 kills Baozi table
  const multi235 = determineShowdownWinners(
    [
      { id: 'p1', cards: baoziA },
      { id: 'p2', cards: flushA },
      { id: 'p3', cards: special235 },
    ],
    { special235BeatsBaozi: true }
  );
  assert.deepStrictEqual(multi235.winnerIds, ['p3']);
  assert.strictEqual(multi235.special235Win, true);

  // Multi-way showdown tie split
  const multiTie = determineShowdownWinners([
    { id: 'p1', cards: tieA },
    { id: 'p2', cards: tieB },
    { id: 'p3', cards: high632 },
  ]);
  assert.deepStrictEqual(multiTie.winnerIds, ['p1', 'p2']);

  console.log('✓ Hand evaluator & 235 rules passed');
}

function testQRGenerator() {
  const mat1 = globalThis.MiniQR.encodeQRMatrix('http://192.168.1.25:3000/?room=482916');
  assert(mat1.length >= 25 && mat1.length === mat1[0].length, 'QR matrix should be square');
  // Fixed dark module at (size - 8, 8)
  assert.strictEqual(mat1[mat1.length - 8][8], 1, 'QR dark module must be 1');
  // Top-left finder center (3, 3) must be dark
  assert.strictEqual(mat1[3][3], 1, 'QR finder center must be dark');

  const mat2 = globalThis.MiniQR.encodeQRMatrix(
    'https://royal-zha-jin-hua-online-game.example.com/?room=987654&invite=true'
  );
  assert(mat2.length >= 29 && mat2[mat2.length - 8][8] === 1, 'Long URL QR must be valid');
  console.log('✓ Offline QR code encoder passed');
}

async function testWebSocketAndRoomFlow() {
  const server = createAppServer({ port: 0 });
  const { port } = await server.start();

  try {
    // Health HTTP check
    const health = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    assert.strictEqual(health.ok, true);

    const c1 = new TestWSClient(port);
    const c2 = new TestWSClient(port);
    await c1.connect();
    await c2.connect();

    c1.sendJSON({ type: 'auth', nickname: '玩家甲', avatar: '😎' });
    c2.sendJSON({ type: 'auth', nickname: '玩家乙', avatar: '🦊' });

    const auth1 = await c1.waitFor((m) => m.type === 'auth_ok');
    const auth2 = await c2.waitFor((m) => m.type === 'auth_ok');
    assert(auth1.playerId && auth1.token);
    assert(auth2.playerId && auth2.token);

    // Player 1 creates room (no bots, minCompareRound = 0, maxRounds = 3 for deterministic test)
    c1.sendJSON({
      type: 'create_room',
      initialBots: 0,
      config: {
        name: '测试牌桌',
        isPublic: true,
        maxPlayers: 4,
        initialChips: 1000,
        ante: 10,
        maxSingleBet: 100,
        maxRounds: 3,
        minCompareRound: 0,
        special235BeatsBaozi: true,
        turnSeconds: 20,
      },
    });

    const st1 = await c1.waitFor((m) => m.type === 'room_state');
    const roomId = st1.state.roomId;
    assert(/^\d{6}$/.test(roomId), 'Room ID should be 6 digits');

    // Player 2 joins room
    c2.sendJSON({ type: 'join_room', roomId });
    const st2 = await c2.waitFor((m) => m.type === 'room_state' && m.state.roomId === roomId);
    assert.strictEqual(st2.state.seats.filter(Boolean).length, 2);

    // Start game
    c1.sendJSON({ type: 'start_game' });
    const play1 = await c1.waitFor((m) => m.type === 'room_state' && m.state.phase === 'playing');
    const play2 = await c2.waitFor((m) => m.type === 'room_state' && m.state.phase === 'playing');

    // Anti-cheat check: neither sees any cards before looking
    for (const s of play1.state.seats.filter(Boolean)) {
      assert.strictEqual(s.cards, null, 'Cards must remain hidden until looked');
    }
    for (const s of play2.state.seats.filter(Boolean)) {
      assert.strictEqual(s.cards, null, 'Cards must remain hidden until looked');
    }
    assert.strictEqual(play1.state.pot, 20, 'Pot should start with 2x ante = 20');

    // Player 1 looks at own cards
    c1.sendJSON({ type: 'action', action: 'look' });
    const afterLook1 = await c1.waitFor(
      (m) => m.type === 'room_state' && m.state.seats[m.state.mySeatIndex]?.hasSeen === true
    );
    const afterLook2 = await c2.waitFor(
      (m) => m.type === 'room_state' && m.state.seats.some((s) => s && s.playerId === auth1.playerId && s.hasSeen)
    );

    assert.strictEqual(afterLook1.state.seats[afterLook1.state.mySeatIndex].cards.length, 3);
    const p1FromP2View = afterLook2.state.seats.find((s) => s && s.playerId === auth1.playerId);
    assert.strictEqual(p1FromP2View.cards, null, 'Opponent must NEVER receive Player 1 cards');

    // Determine who acts first and check blind vs seen betting math
    const firstTurnIdx = afterLook1.state.turnSeatIndex;
    const p1SeatIdx = afterLook1.state.mySeatIndex;
    const p2SeatIdx = afterLook2.state.mySeatIndex;

    // First actor calls
    const firstClient = firstTurnIdx === p1SeatIdx ? c1 : c2;
    const expectedFirstCost = firstTurnIdx === p1SeatIdx ? 20 : 10; // p1 saw (2x=20), p2 blind (1x=10)
    firstClient.sendJSON({ type: 'action', action: 'call' });

    const afterCall1 = await c1.waitFor(
      (m) => m.type === 'room_state' && m.state.pot === 20 + expectedFirstCost
    );
    assert.strictEqual(afterCall1.state.pot, 20 + expectedFirstCost);

    // Chip conservation check
    const totalChips1 = afterCall1.state.seats.filter(Boolean).reduce((sum, s) => sum + s.chips, 0);
    assert.strictEqual(totalChips1 + afterCall1.state.pot, 2000, 'Total chips + pot must equal 2000');

    // Test active compare tie rule directly on Room instance: initiator loses on exact rank tie!
    const room = server.roomManager.rooms.get(roomId);
    const seat1 = room.getSeatByPlayerId(auth1.playerId);
    const seat2 = room.getSeatByPlayerId(auth2.playerId);
    seat1.cards = [c(12, 'S'), c(12, 'H'), c(7, 'D')];
    seat2.cards = [c(12, 'C'), c(12, 'D'), c(7, 'S')];

    const secondActorIsP1 = afterCall1.state.turnSeatIndex === p1SeatIdx;
    const initiatorClient = secondActorIsP1 ? c1 : c2;
    const initiatorId = secondActorIsP1 ? auth1.playerId : auth2.playerId;
    const targetId = secondActorIsP1 ? auth2.playerId : auth1.playerId;

    initiatorClient.sendJSON({ type: 'action', action: 'compare', targetId });
    const cmpEv = await c1.waitFor((m) => m.type === 'room_event' && m.event === 'compare_result');
    assert.strictEqual(cmpEv.data.isTieLoss, true, 'Exact tie should flag isTieLoss');
    assert.strictEqual(cmpEv.data.loserId, initiatorId, 'Active compare initiator must lose on tie');
    assert.strictEqual(cmpEv.data.winnerId, targetId, 'Defender must win on tie');

    // Wait for showdown settlement
    const showdownState = await c1.waitFor((m) => m.type === 'room_state' && m.state.phase === 'showdown', 3000);
    const totalAfterShowdown = showdownState.state.seats.filter(Boolean).reduce((sum, s) => sum + s.chips, 0);
    assert.strictEqual(totalAfterShowdown, 2000, 'Chips must be conserved after showdown');

    // Reconnection test: Player 1 disconnects and reconnects with same token
    c1.close();
    await new Promise((r) => setTimeout(r, 80));
    const c1Re = new TestWSClient(port);
    await c1Re.connect();
    c1Re.sendJSON({
      type: 'auth',
      playerId: auth1.playerId,
      token: auth1.token,
      nickname: '玩家甲',
      avatar: '😎',
    });
    const reAuth = await c1Re.waitFor((m) => m.type === 'auth_ok');
    assert.strictEqual(reAuth.currentRoomId, roomId, 'Reconnected client must restore roomId');
    const reState = await c1Re.waitFor((m) => m.type === 'room_state' && m.state.roomId === roomId);
    assert.strictEqual(reState.state.seats[reState.state.mySeatIndex].online, true);

    // Add bot and play a full hand where Player 1 leaves mid-game
    c1Re.sendJSON({ type: 'add_bot' });
    await c1Re.waitFor((m) => m.type === 'room_state' && m.state.seats.filter(Boolean).length === 3);

    c1Re.sendJSON({ type: 'start_game' });
    await c1Re.waitFor((m) => m.type === 'room_state' && m.state.phase === 'playing');

    // Player 1 leaves mid-hand -> host transfers to Player 2, game keeps running cleanly
    c1Re.sendJSON({ type: 'leave_room' });
    const leftMsg = await c1Re.waitFor((m) => m.type === 'left_room');
    assert.strictEqual(leftMsg.roomId, roomId);
    const p2AfterLeave = await c2.waitFor((m) => m.type === 'room_state' && m.state.hostId === auth2.playerId);
    assert.strictEqual(p2AfterLeave.state.hostId, auth2.playerId, 'Host must transfer when original host leaves');

    // Test forced max-rounds showdown + All-In + static assets
    const c3 = new TestWSClient(port);
    const c4 = new TestWSClient(port);
    await c3.connect();
    await c4.connect();
    c3.sendJSON({ type: 'auth', nickname: '封顶测试A', avatar: '🐯' });
    c4.sendJSON({ type: 'auth', nickname: '封顶测试B', avatar: '🦁' });
    const a3 = await c3.waitFor((m) => m.type === 'auth_ok');
    const a4 = await c4.waitFor((m) => m.type === 'auth_ok');

    c3.sendJSON({
      type: 'create_room',
      initialBots: 0,
      config: {
        name: '封顶与全押测试',
        isPublic: false,
        maxPlayers: 2,
        initialChips: 1000,
        ante: 10,
        maxSingleBet: 100,
        maxRounds: 3,
        minCompareRound: 1,
        special235BeatsBaozi: true,
        turnSeconds: 20,
      },
    });
    const r3 = await c3.waitFor((m) => m.type === 'room_state');
    const roomId2 = r3.state.roomId;
    c4.sendJSON({ type: 'join_room', roomId: roomId2 });
    await c4.waitFor((m) => m.type === 'room_state' && m.state.roomId === roomId2);

    // 1) Forced max-rounds showdown (3 rounds of calling)
    c3.sendJSON({ type: 'start_game' });
    let curState = (await c3.waitFor((m) => m.type === 'room_state' && m.state.phase === 'playing')).state;
    const room2 = server.roomManager.rooms.get(roomId2);
    // Give p3 Baozi AAA and p4 Special 235 to test forced showdown 235-kills-Baozi!
    room2.getSeatByPlayerId(a3.playerId).cards = [c(14, 'S'), c(14, 'H'), c(14, 'C')];
    room2.getSeatByPlayerId(a4.playerId).cards = [c(5, 'S'), c(3, 'H'), c(2, 'D')];

    for (let step = 0; step < 6; step++) {
      const turnSeat = curState.seats[curState.turnSeatIndex];
      const actorClient = turnSeat.playerId === a3.playerId ? c3 : c4;
      actorClient.sendJSON({ type: 'action', action: 'call' });
      curState = (
        await c3.waitFor(
          (m) =>
            m.type === 'room_state' &&
            (m.state.phase === 'showdown' || m.state.pot > curState.pot)
        )
      ).state;
      if (curState.phase === 'showdown') break;
    }

    assert.strictEqual(curState.phase, 'showdown', 'Must reach forced showdown after maxRounds');
    assert.strictEqual(curState.lastResult.reason, 'forced_showdown');
    assert.strictEqual(curState.lastResult.special235Win, true, '235 must kill Baozi at forced showdown');
    assert.strictEqual(curState.lastResult.winners[0].playerId, a4.playerId);
    const sumAfterForced = curState.seats.filter(Boolean).reduce((s, p) => s + p.chips, 0);
    assert.strictEqual(sumAfterForced, 2000, 'Chips must be conserved after forced showdown');

    // 2) Short-stack All-In (孤注一掷) test
    room2.getSeatByPlayerId(a3.playerId).chips = 15; // after ante 10 -> 5 left < callCost 10
    room2.getSeatByPlayerId(a4.playerId).chips = 1000;
    c3.sendJSON({ type: 'start_game' });
    let allInState = (await c3.waitFor((m) => m.type === 'room_state' && m.state.phase === 'playing')).state;
    // Give short-stack p3 a Baozi and p4 a pair so p3 wins the All-In!
    room2.getSeatByPlayerId(a3.playerId).cards = [c(9, 'S'), c(9, 'H'), c(9, 'D')];
    room2.getSeatByPlayerId(a4.playerId).cards = [c(13, 'S'), c(13, 'H'), c(4, 'D')];

    // If p4 acts first, have p4 call so turn reaches short-stacked p3
    if (allInState.seats[allInState.turnSeatIndex].playerId === a4.playerId) {
      c4.sendJSON({ type: 'action', action: 'call' });
      allInState = (
        await c3.waitFor(
          (m) =>
            m.type === 'room_state' &&
            m.state.turnSeatIndex >= 0 &&
            m.state.seats[m.state.turnSeatIndex]?.playerId === a3.playerId
        )
      ).state;
    }
    assert.strictEqual(allInState.myActions.canAllIn, true, 'Short-stacked player must get canAllIn');
    assert.strictEqual(allInState.myActions.allInAmount, 5);
    c3.sendJSON({ type: 'action', action: 'allin' });

    const afterAllIn = (
      await c3.waitFor((m) => m.type === 'room_state' && m.state.phase === 'showdown', 3000)
    ).state;
    assert.strictEqual(afterAllIn.lastResult.winners[0].playerId, a3.playerId, 'All-In Baozi must win');
    assert.strictEqual(
      afterAllIn.seats.filter(Boolean).reduce((s, p) => s + p.chips, 0),
      1015,
      'Total chips must remain exactly conserved after All-In'
    );

    // 3) Verify static HTTP assets & server-info endpoint
    for (const urlPath of ['/', '/css/style.css', '/js/app.js', '/manifest.json', '/icon.svg', '/api/server-info']) {
      const status = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).on('error', reject);
      });
      assert.strictEqual(status, 200, `Expected 200 for ${urlPath}`);
    }

    c1Re.close();
    c2.close();
    c3.close();
    c4.close();
    console.log('✓ WebSocket protocol, anti-cheat, betting math, tie-compare, forced showdown, All-In, reconnect & static serving passed');
  } finally {
    await server.close();
  }
}

async function main() {
  testHandEvaluator();
  testQRGenerator();
  await testWebSocketAndRoomFlow();
  console.log('\n🎉 ALL TESTS PASSED!');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
