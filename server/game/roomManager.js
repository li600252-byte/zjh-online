'use strict';

const crypto = require('crypto');
const {
  DEFAULT_ROOM_CONFIG,
  BOT_PERSONAS,
  QUICK_CHATS,
  QUICK_EMOJIS,
} = require('./constants');
const {
  createDeck,
  shuffleDeck,
  evaluateHand,
  compareHands,
  determineShowdownWinners,
} = require('./handEvaluator');
const { decideBotAction } = require('./botAI');

const DISCONNECT_LEAVE_MS = 180000; // 3 minutes grace period for mobile app-switch/lock
const EMPTY_ROOM_TTL_MS = 600000;   // 10 minutes before garbage-collecting empty room
const SHOWDOWN_HOLD_MS = 5200;      // Showdown celebration window before next ready state

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function sanitizeText(str, maxLen) {
  return String(str || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeConfig(input = {}, base = DEFAULT_ROOM_CONFIG) {
  const ante = clampInt(input.ante, 1, 1000, base.ante);
  const maxSingleBetRaw = clampInt(input.maxSingleBet, ante, ante * 50, Math.max(ante * 10, base.maxSingleBet));
  const maxSingleBet = Math.max(ante, maxSingleBetRaw);
  const initialChips = clampInt(
    input.initialChips,
    Math.max(100, ante * 10),
    100000,
    Math.max(ante * 20, base.initialChips)
  );
  return {
    name: sanitizeText(input.name || base.name, 18) || DEFAULT_ROOM_CONFIG.name,
    isPublic: typeof input.isPublic === 'boolean' ? input.isPublic : base.isPublic,
    maxPlayers: clampInt(input.maxPlayers, 2, 6, base.maxPlayers),
    initialChips,
    ante,
    maxSingleBet,
    maxRounds: clampInt(input.maxRounds, 3, 30, base.maxRounds),
    minCompareRound: clampInt(input.minCompareRound, 0, 5, base.minCompareRound),
    special235BeatsBaozi:
      typeof input.special235BeatsBaozi === 'boolean'
        ? input.special235BeatsBaozi
        : base.special235BeatsBaozi,
    turnSeconds: clampInt(input.turnSeconds, 10, 60, base.turnSeconds),
  };
}

class Room {
  constructor(id, hostInfo, config, manager) {
    this.id = id;
    this.manager = manager;
    this.config = sanitizeConfig(config);
    this.hostId = hostInfo.playerId;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();

    // Fixed seat slots 0..maxPlayers-1
    this.seats = new Array(this.config.maxPlayers).fill(null);

    // Game state
    this.phase = 'waiting'; // 'waiting' | 'playing' | 'showdown'
    this.handNumber = 0;
    this.pot = 0;
    this.round = 0;
    this.currentStake = this.config.ante; // blind call unit
    this.dealerSeatIndex = -1;
    this.turnSeatIndex = -1;
    this.turnDeadline = 0;
    this.actedInRound = new Set();
    this.lastResult = null;
    this.history = []; // Recent hand summaries (max 20)
    this.canShowHandPlayerId = null; // Winner by fold may flex cards

    // Timers
    this._turnTimer = null;
    this._botTimer = null;
    this._phaseTimer = null;
    this._disconnectTimers = new Map();
  }

  destroy() {
    this.clearTimers();
    for (const t of this._disconnectTimers.values()) {
      clearTimeout(t);
    }
    this._disconnectTimers.clear();
  }

  clearTimers() {
    if (this._turnTimer) {
      clearTimeout(this._turnTimer);
      this._turnTimer = null;
    }
    if (this._botTimer) {
      clearTimeout(this._botTimer);
      this._botTimer = null;
    }
    if (this._phaseTimer) {
      clearTimeout(this._phaseTimer);
      this._phaseTimer = null;
    }
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  getOccupiedSeats() {
    return this.seats.filter(Boolean);
  }

  getHumanSeats() {
    return this.seats.filter((s) => s && !s.isBot);
  }

  getOnlineHumanSeats() {
    return this.seats.filter((s) => s && !s.isBot && s.online);
  }

  getSeatByPlayerId(playerId) {
    return this.seats.find((s) => s && s.playerId === playerId) || null;
  }

  getActiveSeats() {
    return this.seats.filter((s) => s && s.status === 'active');
  }

  getSummary() {
    const occupied = this.getOccupiedSeats();
    const botCount = occupied.filter((s) => s.isBot).length;
    return {
      id: this.id,
      name: this.config.name,
      isPublic: this.config.isPublic,
      phase: this.phase,
      playerCount: occupied.length,
      humanCount: occupied.length - botCount,
      botCount,
      maxPlayers: this.config.maxPlayers,
      ante: this.config.ante,
      maxSingleBet: this.config.maxSingleBet,
      maxRounds: this.config.maxRounds,
      special235BeatsBaozi: this.config.special235BeatsBaozi,
      handNumber: this.handNumber,
    };
  }

  addPlayer(player, ws) {
    this.touch();
    const existing = this.getSeatByPlayerId(player.playerId);
    if (existing) {
      existing.online = true;
      existing.nickname = player.nickname;
      existing.avatar = player.avatar;
      if (this._disconnectTimers.has(player.playerId)) {
        clearTimeout(this._disconnectTimers.get(player.playerId));
        this._disconnectTimers.delete(player.playerId);
      }
      this.broadcastState();
      return { ok: true, seat: existing, reconnected: true };
    }

    const emptyIdx = this.seats.findIndex((s) => s === null);
    if (emptyIdx === -1) {
      return { ok: false, error: '房间已满' };
    }

    const seat = {
      seatIndex: emptyIdx,
      playerId: player.playerId,
      nickname: player.nickname,
      avatar: player.avatar,
      isBot: false,
      botStyle: null,
      online: Boolean(ws),
      chips: this.config.initialChips,
      totalBuyIn: this.config.initialChips,
      ready: true,
      // Per-hand fields
      status: this.phase === 'playing' ? 'spectating' : 'waiting', // 'waiting' | 'spectating' | 'active' | 'folded' | 'lost'
      cards: null,
      hasSeen: false,
      roundBet: 0,
      lastAction: null,
      showedCards: false,
      comparedWith: new Set(),
      leaveAfterHand: false,
    };

    this.seats[emptyIdx] = seat;

    // If room had no human host, assign host
    if (!this.getSeatByPlayerId(this.hostId)) {
      this.hostId = seat.playerId;
    }

    this.broadcastEvent('system_notice', { text: `${seat.nickname} 加入了牌桌` });
    this.broadcastState();
    return { ok: true, seat, reconnected: false };
  }

  addBot(requesterId) {
    if (requesterId !== this.hostId) {
      return { ok: false, error: '只有房主可以添加机器人' };
    }
    // Prefer balanced visual seat placement across the oval table (while keeping clockwise turns)
    const maxP = this.seats.length;
    const preferredOrder =
      maxP === 6
        ? [2, 4, 3, 1, 5, 0]
        : maxP === 5
          ? [2, 3, 1, 4, 0]
          : maxP === 4
            ? [1, 3, 2, 0]
            : Array.from({ length: maxP }, (_, i) => i);
    const emptyIdx = preferredOrder.find((idx) => idx < maxP && this.seats[idx] === null) ?? -1;
    if (emptyIdx === -1) {
      return { ok: false, error: '座位已满，无法添加机器人' };
    }

    const usedNames = new Set(this.getOccupiedSeats().map((s) => s.nickname));
    const available = BOT_PERSONAS.filter((p) => !usedNames.has(p.name));
    const persona =
      available.length > 0
        ? available[Math.floor(Math.random() * available.length)]
        : {
            name: `AI牌手${Math.floor(10 + Math.random() * 89)}`,
            avatar: '🤖',
            style: 'balanced',
          };

    const botId = `bot_${crypto.randomBytes(4).toString('hex')}`;
    const seat = {
      seatIndex: emptyIdx,
      playerId: botId,
      nickname: persona.name,
      avatar: persona.avatar,
      isBot: true,
      botStyle: persona.style,
      online: true,
      chips: this.config.initialChips,
      totalBuyIn: this.config.initialChips,
      ready: true,
      status: this.phase === 'playing' ? 'spectating' : 'waiting',
      cards: null,
      hasSeen: false,
      roundBet: 0,
      lastAction: null,
      showedCards: false,
      comparedWith: new Set(),
      leaveAfterHand: false,
    };

    this.seats[emptyIdx] = seat;
    this.touch();
    this.broadcastEvent('system_notice', { text: `AI 机器人「${seat.nickname}」入座` });
    this.broadcastState();
    return { ok: true, seat };
  }

  removeSeatByHost(requesterId, targetPlayerId) {
    if (requesterId !== this.hostId) {
      return { ok: false, error: '只有房主可以操作' };
    }
    const seat = this.getSeatByPlayerId(targetPlayerId);
    if (!seat) return { ok: false, error: '玩家不在房间内' };
    if (seat.playerId === this.hostId) {
      return { ok: false, error: '不能移除房主自己' };
    }

    if (this.phase === 'playing' && seat.status === 'active') {
      if (seat.isBot) {
        seat.leaveAfterHand = true;
        this.broadcastEvent('system_notice', { text: `${seat.nickname} 将在本局结束后离座` });
        this.broadcastState();
        return { ok: true };
      }
      return { ok: false, error: '对局进行中无法移出正在打牌的玩家' };
    }

    return this.removePlayer(targetPlayerId, 'kicked');
  }

  removePlayer(playerId, reason = 'left') {
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat) return { ok: false, error: '玩家不在房间内' };

    if (this._disconnectTimers.has(playerId)) {
      clearTimeout(this._disconnectTimers.get(playerId));
      this._disconnectTimers.delete(playerId);
    }

    // If currently active in a hand, fold them first so game state never breaks
    const wasPlayingActive = this.phase === 'playing' && seat.status === 'active';
    const wasCurrentTurn = this.phase === 'playing' && this.turnSeatIndex === seat.seatIndex;
    const savedSeatIndex = seat.seatIndex;
    if (wasPlayingActive) {
      this._foldSeat(seat, true);
    }

    this.seats[seat.seatIndex] = null;
    this.manager.onPlayerLeftRoom(playerId, this.id, reason);

    // Reassign host if needed
    if (this.hostId === playerId) {
      const nextHuman = this.getHumanSeats()[0];
      this.hostId = nextHuman ? nextHuman.playerId : null;
      if (nextHuman) {
        this.broadcastEvent('system_notice', { text: `${nextHuman.nickname} 成为新房主` });
      }
    }

    const verb = reason === 'kicked' ? '被请出牌桌' : '离开了房间';
    this.broadcastEvent('system_notice', { text: `${seat.nickname} ${verb}` });

    // If no humans remain, remove room immediately
    if (this.getHumanSeats().length === 0) {
      this.manager.deleteRoom(this.id);
      return { ok: true };
    }

    if (wasPlayingActive) {
      const remaining = this.getActiveSeats();
      if (remaining.length <= 1) {
        this._finishHandByLastStanding();
        return { ok: true };
      }
      if (wasCurrentTurn) {
        this._afterAction({ seatIndex: savedSeatIndex });
        return { ok: true };
      }
    }

    this.broadcastState();
    return { ok: true };
  }

  handleDisconnect(playerId) {
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat || seat.isBot) return;
    seat.online = false;
    this.broadcastState();

    if (this._disconnectTimers.has(playerId)) {
      clearTimeout(this._disconnectTimers.get(playerId));
    }
    const timer = setTimeout(() => {
      this._disconnectTimers.delete(playerId);
      const currentSeat = this.getSeatByPlayerId(playerId);
      if (currentSeat && !currentSeat.online) {
        this.removePlayer(playerId, 'timeout');
      }
    }, DISCONNECT_LEAVE_MS);
    if (timer.unref) timer.unref();
    this._disconnectTimers.set(playerId, timer);
  }

  updateConfig(requesterId, patch) {
    if (requesterId !== this.hostId) {
      return { ok: false, error: '只有房主可以修改规则' };
    }
    if (this.phase === 'playing') {
      return { ok: false, error: '对局进行中无法修改规则' };
    }

    const occupiedCount = this.getOccupiedSeats().length;
    const nextConfig = sanitizeConfig(patch, this.config);
    if (nextConfig.maxPlayers < occupiedCount) {
      return { ok: false, error: `当前已有 ${occupiedCount} 位玩家，人数上限不能小于当前人数` };
    }

    // Resize seats array while preserving seated players
    if (nextConfig.maxPlayers !== this.seats.length) {
      const occupied = this.getOccupiedSeats();
      const newSeats = new Array(nextConfig.maxPlayers).fill(null);
      occupied.forEach((s, idx) => {
        s.seatIndex = idx;
        newSeats[idx] = s;
      });
      this.seats = newSeats;
    }

    this.config = nextConfig;
    this.touch();
    this.broadcastEvent('system_notice', { text: '房主更新了房间规则' });
    this.broadcastState();
    return { ok: true };
  }

  setReady(playerId, ready) {
    if (this.phase === 'playing') {
      return { ok: false, error: '牌局已开始' };
    }
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat) return { ok: false, error: '未入座' };
    if (ready && seat.chips < this.config.ante) {
      return { ok: false, error: '筹码不足底注，请先补充筹码' };
    }
    seat.ready = Boolean(ready);
    this.touch();
    this.broadcastState();
    return { ok: true };
  }

  rebuy(playerId) {
    if (this.phase === 'playing') {
      const seat = this.getSeatByPlayerId(playerId);
      if (seat && seat.status === 'active') {
        return { ok: false, error: '本局结束后才能补充筹码' };
      }
    }
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat) return { ok: false, error: '未入座' };
    if (seat.chips >= this.config.initialChips) {
      return { ok: false, error: '当前筹码充足，无需补充' };
    }
    const added = this.config.initialChips - seat.chips;
    seat.chips = this.config.initialChips;
    seat.totalBuyIn += added;
    seat.ready = true;
    this.touch();
    this.broadcastEvent('system_notice', { text: `${seat.nickname} 补充了 ${added} 筹码` });
    this.broadcastState();
    return { ok: true };
  }

  startGame(requesterId) {
    if (requesterId && requesterId !== this.hostId) {
      return { ok: false, error: '只有房主可以开始牌局' };
    }
    if (this.phase === 'playing') {
      return { ok: false, error: '牌局正在进行中' };
    }

    // Clear any lingering showdown hold timer
    this.clearTimers();

    // Auto-rebuy bots that are low on chips
    for (const s of this.getOccupiedSeats()) {
      if (s.isBot && s.chips < this.config.ante) {
        const added = this.config.initialChips - s.chips;
        s.chips = this.config.initialChips;
        s.totalBuyIn += added;
        s.ready = true;
      }
    }

    const eligible = this.getOccupiedSeats().filter(
      (s) => s.chips >= this.config.ante && (s.isBot || (s.online && s.ready))
    );

    if (eligible.length < 2) {
      return { ok: false, error: '至少需要 2 位已准备且筹码充足的玩家才能开局（可添加 AI 机器人）' };
    }

    this._beginHand(eligible);
    return { ok: true };
  }

  _beginHand(eligibleSeats) {
    this.clearTimers();
    this.touch();
    this.phase = 'playing';
    this.handNumber += 1;
    this.pot = 0;
    this.round = 1;
    this.currentStake = this.config.ante;
    this.actedInRound = new Set();
    this.lastResult = null;
    this.canShowHandPlayerId = null;

    const eligibleIds = new Set(eligibleSeats.map((s) => s.playerId));
    const deck = shuffleDeck(createDeck());

    for (const seat of this.getOccupiedSeats()) {
      seat.cards = null;
      seat.hasSeen = false;
      seat.roundBet = 0;
      seat.lastAction = null;
      seat.showedCards = false;
      seat.comparedWith = new Set();

      if (eligibleIds.has(seat.playerId)) {
        seat.status = 'active';
        seat.cards = [deck.pop(), deck.pop(), deck.pop()];
        const antePaid = Math.min(seat.chips, this.config.ante);
        seat.chips -= antePaid;
        seat.roundBet += antePaid;
        this.pot += antePaid;
      } else {
        seat.status = 'spectating';
      }
    }

    // Rotate dealer clockwise among active seats
    const nextDealer = this._findNextActiveSeatIndex(this.dealerSeatIndex);
    this.dealerSeatIndex = nextDealer;

    // First actor is next active seat clockwise after dealer
    const firstTurn = this._findNextActiveSeatIndex(this.dealerSeatIndex);
    this.turnSeatIndex = firstTurn;

    this.broadcastEvent('hand_started', {
      handNumber: this.handNumber,
      ante: this.config.ante,
      pot: this.pot,
      dealerSeatIndex: this.dealerSeatIndex,
      activePlayerIds: eligibleSeats.map((s) => s.playerId),
    });

    this._startTurn();
  }

  _findNextActiveSeatIndex(fromIndex) {
    const len = this.seats.length;
    const start = fromIndex < 0 ? 0 : (fromIndex + 1) % len;
    for (let offset = 0; offset < len; offset++) {
      const idx = (start + offset) % len;
      const seat = this.seats[idx];
      if (seat && seat.status === 'active') {
        return idx;
      }
    }
    return -1;
  }

  getCallCost(seat) {
    return seat.hasSeen ? this.currentStake * 2 : this.currentStake;
  }

  getCompareCost(seat) {
    return this.getCallCost(seat);
  }

  canSeatCompare(seat) {
    if (!seat || seat.status !== 'active') return false;
    if (this.getActiveSeats().length < 2) return false;
    return this.round > this.config.minCompareRound;
  }

  getRaiseOptions(seat) {
    if (!seat || seat.status !== 'active') return [];
    const { ante, maxSingleBet } = this.config;
    const multipliers = [1, 2, 3, 5, 8, 10, 15, 20, 30, 50];
    const candidates = new Set();
    for (const m of multipliers) {
      const val = ante * m;
      if (val > this.currentStake && val <= maxSingleBet) {
        candidates.add(val);
      }
    }
    if (maxSingleBet > this.currentStake) {
      candidates.add(maxSingleBet);
    }

    const factor = seat.hasSeen ? 2 : 1;
    const sorted = Array.from(candidates)
      .sort((a, b) => a - b)
      .filter((blindStake) => blindStake * factor <= seat.chips);

    // Keep up to 4 clean options (including max affordable cap)
    if (sorted.length <= 4) return sorted;
    return [sorted[0], sorted[1], sorted[Math.floor(sorted.length / 2)], sorted[sorted.length - 1]];
  }

  _startTurn() {
    this.clearTimers();
    const active = this.getActiveSeats();
    if (active.length <= 1) {
      this._finishHandByLastStanding();
      return;
    }

    const currentSeat = this.seats[this.turnSeatIndex];
    if (!currentSeat || currentSeat.status !== 'active') {
      this.turnSeatIndex = this._findNextActiveSeatIndex(this.turnSeatIndex);
    }

    const actor = this.seats[this.turnSeatIndex];
    if (!actor) {
      this._finishHandByLastStanding();
      return;
    }

    this.turnDeadline = Date.now() + this.config.turnSeconds * 1000;
    this.broadcastState();

    // Schedule timeout auto-fold (for humans or fallback)
    this._turnTimer = setTimeout(() => {
      this._turnTimer = null;
      if (this.phase === 'playing' && this.turnSeatIndex === actor.seatIndex && actor.status === 'active') {
        this.broadcastEvent('system_notice', { text: `${actor.nickname} 超时自动弃牌` });
        this._foldSeat(actor, false);
        this._afterAction(actor);
      }
    }, this.config.turnSeconds * 1000);
    if (this._turnTimer.unref) this._turnTimer.unref();

    // Schedule bot decision if actor is a bot
    if (actor.isBot) {
      const delayMs = 950 + Math.floor(Math.random() * 1100);
      this._botTimer = setTimeout(() => {
        this._botTimer = null;
        this._runBotTurn(actor);
      }, delayMs);
      if (this._botTimer.unref) this._botTimer.unref();
    }
  }

  _runBotTurn(actor) {
    if (this.phase !== 'playing' || this.turnSeatIndex !== actor.seatIndex || actor.status !== 'active') {
      return;
    }

    const opponents = this.getActiveSeats().filter((s) => s.playerId !== actor.playerId);
    if (opponents.length === 0) return;

    const decision = decideBotAction({
      seat: actor,
      round: this.round,
      currentStake: this.currentStake,
      maxSingleBet: this.config.maxSingleBet,
      ante: this.config.ante,
      activeOpponents: opponents,
      canCompare: this.canSeatCompare(actor),
      raiseOptions: this.getRaiseOptions(actor),
      callCost: this.getCallCost(actor),
      compareCost: this.getCompareCost(actor),
    });

    if (decision.chat) {
      this.broadcastEvent('chat', {
        playerId: actor.playerId,
        nickname: actor.nickname,
        avatar: actor.avatar,
        text: decision.chat,
      });
    }

    if (decision.action === 'look') {
      this.handleAction(actor.playerId, { action: 'look' });
      // After peeking, think briefly then make betting decision
      const followUpMs = 800 + Math.floor(Math.random() * 900);
      this._botTimer = setTimeout(() => {
        this._botTimer = null;
        this._runBotTurn(actor);
      }, followUpMs);
      if (this._botTimer.unref) this._botTimer.unref();
      return;
    }

    const res = this.handleAction(actor.playerId, decision);
    if (!res.ok) {
      // Safe fallback so bot never hangs
      const fallbackCall = this.handleAction(actor.playerId, { action: 'call' });
      if (!fallbackCall.ok) {
        this.handleAction(actor.playerId, { action: 'fold' });
      }
    }
  }

  handleAction(playerId, payload = {}) {
    if (this.phase !== 'playing') {
      return { ok: false, error: '当前不在对局中' };
    }
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat || seat.status !== 'active') {
      return { ok: false, error: '您不在当前局游戏中' };
    }

    const action = payload.action;
    this.touch();

    // Looking at cards is allowed anytime while active!
    if (action === 'look') {
      if (seat.hasSeen) return { ok: true };
      seat.hasSeen = true;
      seat.lastAction = '看牌';
      this.broadcastEvent('player_action', {
        playerId: seat.playerId,
        seatIndex: seat.seatIndex,
        action: 'look',
        label: '看牌',
      });
      this.broadcastState();
      return { ok: true };
    }

    // All other actions require it to be the player's turn
    if (this.turnSeatIndex !== seat.seatIndex) {
      return { ok: false, error: '还没轮到您行动' };
    }

    if (action === 'fold') {
      this._foldSeat(seat, false);
      this._afterAction(seat);
      return { ok: true };
    }

    if (action === 'call') {
      const cost = this.getCallCost(seat);
      if (seat.chips < cost) {
        return { ok: false, error: '筹码不足以跟注，请选择「孤注一掷」或「弃牌」' };
      }
      seat.chips -= cost;
      seat.roundBet += cost;
      this.pot += cost;
      seat.lastAction = seat.hasSeen ? `跟注 ${cost}` : `闷跟 ${cost}`;
      this.actedInRound.add(seat.playerId);

      this.broadcastEvent('player_action', {
        playerId: seat.playerId,
        seatIndex: seat.seatIndex,
        action: 'call',
        amount: cost,
        label: seat.lastAction,
      });
      this._afterAction(seat);
      return { ok: true };
    }

    if (action === 'raise') {
      const targetStake = Number(payload.stake);
      const validOptions = this.getRaiseOptions(seat);
      if (!validOptions.includes(targetStake)) {
        return { ok: false, error: '无效的加注额度' };
      }
      const cost = seat.hasSeen ? targetStake * 2 : targetStake;
      if (seat.chips < cost) {
        return { ok: false, error: '筹码不足以加注' };
      }
      this.currentStake = targetStake;
      seat.chips -= cost;
      seat.roundBet += cost;
      this.pot += cost;
      seat.lastAction = seat.hasSeen ? `加注 ${cost}` : `闷加 ${cost}`;
      this.actedInRound.add(seat.playerId);

      this.broadcastEvent('player_action', {
        playerId: seat.playerId,
        seatIndex: seat.seatIndex,
        action: 'raise',
        amount: cost,
        stake: targetStake,
        label: seat.lastAction,
      });
      this._afterAction(seat);
      return { ok: true };
    }

    if (action === 'compare') {
      if (!this.canSeatCompare(seat)) {
        return {
          ok: false,
          error: `第 ${this.config.minCompareRound + 1} 轮起才能比牌`,
        };
      }
      const cost = this.getCompareCost(seat);
      if (seat.chips < cost) {
        return { ok: false, error: '筹码不足以比牌，可选择「孤注一掷」' };
      }

      const opponents = this.getActiveSeats().filter((s) => s.playerId !== seat.playerId);
      let target = null;
      if (opponents.length === 1) {
        target = opponents[0];
      } else {
        target = opponents.find((s) => s.playerId === payload.targetId);
      }
      if (!target) {
        return { ok: false, error: '请选择要比牌的对手' };
      }

      seat.chips -= cost;
      seat.roundBet += cost;
      this.pot += cost;
      this.actedInRound.add(seat.playerId);

      const cmp = compareHands(seat.cards, target.cards, {
        special235BeatsBaozi: this.config.special235BeatsBaozi,
      });

      // Classic rule: exact rank tie -> active initiator LOSES
      const initiatorWins = cmp.result > 0;
      const winner = initiatorWins ? seat : target;
      const loser = initiatorWins ? target : seat;

      loser.status = 'lost';
      loser.lastAction = '比牌失败';
      winner.lastAction = cmp.special235Win ? '235吃豹子!' : '比牌胜出';

      seat.comparedWith.add(target.playerId);
      target.comparedWith.add(seat.playerId);

      this.broadcastEvent('compare_result', {
        initiatorId: seat.playerId,
        initiatorName: seat.nickname,
        initiatorAvatar: seat.avatar,
        targetId: target.playerId,
        targetName: target.nickname,
        targetAvatar: target.avatar,
        winnerId: winner.playerId,
        loserId: loser.playerId,
        cost,
        special235Win: cmp.special235Win,
        isTieLoss: cmp.result === 0,
      });

      // Short pause so clients can watch the PK clash animation before next turn/showdown
      this.clearTimers();
      this.turnSeatIndex = -1;
      this.turnDeadline = 0;
      this.lastCompareSpecial235 = Boolean(cmp.special235Win);
      this.broadcastState();
      const remaining = this.getActiveSeats();
      const pauseMs = remaining.length <= 1 ? 1500 : 1800;
      this._phaseTimer = setTimeout(() => {
        this._phaseTimer = null;
        if (this.phase === 'playing') {
          this._afterAction(seat);
        }
      }, pauseMs);
      if (this._phaseTimer.unref) this._phaseTimer.unref();

      return { ok: true };
    }

    if (action === 'allin') {
      const cost = this.getCallCost(seat);
      if (seat.chips >= cost) {
        return { ok: false, error: '当前筹码充足，可直接跟注或比牌' };
      }

      const shoved = seat.chips;
      seat.chips = 0;
      seat.roundBet += shoved;
      this.pot += shoved;
      seat.lastAction = `孤注一掷 ${shoved}`;
      this.actedInRound.add(seat.playerId);

      this.broadcastEvent('player_action', {
        playerId: seat.playerId,
        seatIndex: seat.seatIndex,
        action: 'allin',
        amount: shoved,
        label: seat.lastAction,
      });

      // Sequentially compare clockwise against all other active players
      const opponents = [];
      const len = this.seats.length;
      for (let offset = 1; offset < len; offset++) {
        const idx = (seat.seatIndex + offset) % len;
        const s = this.seats[idx];
        if (s && s.status === 'active' && s.playerId !== seat.playerId) {
          opponents.push(s);
        }
      }

      let defeatedBy = null;
      let special235Win = false;
      for (const opp of opponents) {
        seat.comparedWith.add(opp.playerId);
        opp.comparedWith.add(seat.playerId);
        const cmp = compareHands(seat.cards, opp.cards, {
          special235BeatsBaozi: this.config.special235BeatsBaozi,
        });
        if (cmp.result > 0) {
          opp.status = 'lost';
          opp.lastAction = '被全押淘汰';
          if (cmp.special235Win) special235Win = true;
        } else {
          seat.status = 'lost';
          seat.lastAction = '孤注一掷失败';
          defeatedBy = opp;
          if (cmp.special235Win) special235Win = true;
          break;
        }
      }

      this.broadcastEvent('compare_result', {
        initiatorId: seat.playerId,
        initiatorName: seat.nickname,
        initiatorAvatar: seat.avatar,
        targetId: defeatedBy ? defeatedBy.playerId : opponents[opponents.length - 1]?.playerId,
        targetName: defeatedBy ? defeatedBy.nickname : opponents[opponents.length - 1]?.nickname,
        targetAvatar: defeatedBy ? defeatedBy.avatar : opponents[opponents.length - 1]?.avatar,
        winnerId: defeatedBy ? defeatedBy.playerId : seat.playerId,
        loserId: defeatedBy ? seat.playerId : opponents[opponents.length - 1]?.playerId,
        cost: shoved,
        isAllIn: true,
        special235Win,
      });

      this.clearTimers();
      this.turnSeatIndex = -1;
      this.turnDeadline = 0;
      this.lastCompareSpecial235 = Boolean(special235Win);
      this.broadcastState();
      this._phaseTimer = setTimeout(() => {
        this._phaseTimer = null;
        if (this.phase === 'playing') {
          this._afterAction(seat);
        }
      }, 1700);
      if (this._phaseTimer.unref) this._phaseTimer.unref();

      return { ok: true };
    }

    return { ok: false, error: '未知操作' };
  }

  _foldSeat(seat, silent) {
    seat.status = 'folded';
    seat.lastAction = '弃牌';
    if (!silent) {
      this.broadcastEvent('player_action', {
        playerId: seat.playerId,
        seatIndex: seat.seatIndex,
        action: 'fold',
        label: '弃牌',
      });
    }
  }

  _afterAction(actorSeat) {
    const active = this.getActiveSeats();
    if (active.length <= 1) {
      this._finishHandByLastStanding();
      return;
    }

    // Check if every remaining active player has acted in this round
    const allActed = active.every((s) => this.actedInRound.has(s.playerId));
    if (allActed) {
      this.actedInRound.clear();
      this.round += 1;

      if (this.round > this.config.maxRounds) {
        this._finishHandByForcedShowdown();
        return;
      }

      this.broadcastEvent('round_advanced', {
        round: this.round,
        maxRounds: this.config.maxRounds,
        compareUnlocked: this.round > this.config.minCompareRound,
      });
    }

    this.turnSeatIndex = this._findNextActiveSeatIndex(actorSeat.seatIndex);
    this._startTurn();
  }

  _finishHandByLastStanding() {
    this.clearTimers();
    const active = this.getActiveSeats();
    const winner = active[0];
    if (!winner) {
      this.phase = 'waiting';
      this.broadcastState();
      return;
    }

    const totalPot = this.pot;
    winner.chips += totalPot;

    // Determine whether winner won purely by folds (so cards stay secret unless winner chooses to flex!)
    const hadAnyCompare = this.getOccupiedSeats().some((s) => s.comparedWith && s.comparedWith.size > 0);
    if (!hadAnyCompare) {
      this.canShowHandPlayerId = winner.playerId;
    } else {
      // Winner won via final compare -> reveal winner's hand to everyone or compared players
      winner.showedCards = true;
    }

    const winnerEval = winner.cards ? evaluateHand(winner.cards) : null;
    const special235Win = Boolean(this.lastCompareSpecial235 && winnerEval && winnerEval.isSpecial235);
    this.lastCompareSpecial235 = false;
    const summary = {
      handNumber: this.handNumber,
      reason: hadAnyCompare ? 'compare' : 'fold',
      reasonText: special235Win
        ? '235 绝杀豹子胜出！'
        : hadAnyCompare
          ? '比牌胜出'
          : '其余玩家弃牌',
      pot: totalPot,
      special235Win,
      winners: [
        {
          playerId: winner.playerId,
          nickname: winner.nickname,
          avatar: winner.avatar,
          amount: totalPot,
          handName: hadAnyCompare && winnerEval ? winnerEval.detailName : '未亮牌',
          handType: hadAnyCompare && winnerEval ? winnerEval.type : null,
        },
      ],
      timestamp: Date.now(),
    };

    this._enterShowdown(summary);
  }

  _finishHandByForcedShowdown() {
    this.clearTimers();
    const active = this.getActiveSeats();
    const entries = active.map((s) => ({ id: s.playerId, cards: s.cards }));
    const res = determineShowdownWinners(entries, {
      special235BeatsBaozi: this.config.special235BeatsBaozi,
    });

    // Reveal all forced showdown contenders
    for (const s of active) {
      s.showedCards = true;
    }

    const totalPot = this.pot;
    const winnerCount = res.winnerIds.length;
    const baseShare = Math.floor(totalPot / winnerCount);
    let remainder = totalPot - baseShare * winnerCount;

    const winners = [];
    for (const wid of res.winnerIds) {
      const seat = this.getSeatByPlayerId(wid);
      if (!seat) continue;
      const bonus = remainder > 0 ? 1 : 0;
      remainder -= bonus;
      const wonAmount = baseShare + bonus;
      seat.chips += wonAmount;
      const ev = res.evaluations.get(wid);
      winners.push({
        playerId: seat.playerId,
        nickname: seat.nickname,
        avatar: seat.avatar,
        amount: wonAmount,
        handName: ev ? ev.detailName : '',
        handType: ev ? ev.type : null,
      });
    }

    const summary = {
      handNumber: this.handNumber,
      reason: 'forced_showdown',
      reasonText: res.special235Win
        ? '封顶开牌 · 235 绝杀豹子！'
        : `满 ${this.config.maxRounds} 轮强制全员开牌`,
      pot: totalPot,
      special235Win: res.special235Win,
      winners,
      timestamp: Date.now(),
    };

    this._enterShowdown(summary);
  }

  _enterShowdown(summary) {
    this.phase = 'showdown';
    this.turnSeatIndex = -1;
    this.turnDeadline = 0;
    this.lastResult = summary;

    this.history.unshift(summary);
    if (this.history.length > 20) {
      this.history.pop();
    }

    this.broadcastEvent('hand_ended', summary);
    this.broadcastState();

    // After celebration window, transition cleanly into waiting phase
    this._phaseTimer = setTimeout(() => {
      this._phaseTimer = null;
      if (this.phase !== 'showdown') return;

      // Remove bots scheduled to leave
      for (const s of this.getOccupiedSeats()) {
        if (s.leaveAfterHand) {
          this.seats[s.seatIndex] = null;
        } else {
          if (s.isBot && s.chips < this.config.ante) {
            const added = this.config.initialChips - s.chips;
            s.chips = this.config.initialChips;
            s.totalBuyIn += added;
          }
          s.ready = s.chips >= this.config.ante;
        }
      }

      this.phase = 'waiting';
      this.pot = 0;
      this.broadcastState();
    }, SHOWDOWN_HOLD_MS);
    if (this._phaseTimer.unref) this._phaseTimer.unref();
  }

  showHand(playerId) {
    if (this.phase !== 'showdown' && this.phase !== 'waiting') {
      return { ok: false, error: '只能在结算时亮牌' };
    }
    if (this.canShowHandPlayerId !== playerId) {
      return { ok: false, error: '当前无法亮牌' };
    }
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat || !seat.cards) return { ok: false, error: '无牌可亮' };

    seat.showedCards = true;
    this.canShowHandPlayerId = null;
    const ev = evaluateHand(seat.cards);

    if (this.lastResult && this.lastResult.winners?.[0]?.playerId === playerId) {
      this.lastResult.winners[0].handName = ev.detailName;
      this.lastResult.winners[0].handType = ev.type;
    }

    this.broadcastEvent('hand_shown', {
      playerId,
      nickname: seat.nickname,
      cards: seat.cards,
      handName: ev.detailName,
    });
    this.broadcastState();
    return { ok: true };
  }

  handleChat(playerId, payload = {}) {
    const seat = this.getSeatByPlayerId(playerId);
    if (!seat) return { ok: false, error: '未在房间内' };
    this.touch();

    if (payload.emoji && QUICK_EMOJIS.includes(payload.emoji)) {
      this.broadcastEvent('emote', {
        playerId: seat.playerId,
        seatIndex: seat.seatIndex,
        nickname: seat.nickname,
        emoji: payload.emoji,
      });
      return { ok: true };
    }

    const text = sanitizeText(payload.text, 50);
    if (!text) return { ok: false, error: '消息不能为空' };

    this.broadcastEvent('chat', {
      playerId: seat.playerId,
      seatIndex: seat.seatIndex,
      nickname: seat.nickname,
      avatar: seat.avatar,
      text,
    });
    return { ok: true };
  }

  getStateForPlayer(viewerId) {
    const viewerSeat = this.getSeatByPlayerId(viewerId);
    const isMyTurn =
      this.phase === 'playing' &&
      viewerSeat &&
      viewerSeat.status === 'active' &&
      this.turnSeatIndex === viewerSeat.seatIndex;

    const serializedSeats = this.seats.map((seat) => {
      if (!seat) return null;

      let visibleCards = null;
      let handEval = null;

      if (seat.cards) {
        const isSelf = seat.playerId === viewerId;
        if (this.phase === 'playing') {
          if (isSelf && seat.hasSeen) {
            visibleCards = seat.cards;
            handEval = evaluateHand(seat.cards);
          }
        } else {
          // showdown or waiting (showing previous hand)
          const comparedWithViewer = seat.comparedWith && seat.comparedWith.has(viewerId);
          if (isSelf || seat.showedCards || comparedWithViewer) {
            visibleCards = seat.cards;
            handEval = evaluateHand(seat.cards);
          }
        }
      }

      return {
        seatIndex: seat.seatIndex,
        playerId: seat.playerId,
        nickname: seat.nickname,
        avatar: seat.avatar,
        isBot: seat.isBot,
        online: seat.online,
        chips: seat.chips,
        totalBuyIn: seat.totalBuyIn,
        netProfit: seat.chips - seat.totalBuyIn,
        ready: seat.ready,
        status: seat.status,
        hasCards: Boolean(seat.cards),
        hasSeen: seat.hasSeen,
        roundBet: seat.roundBet,
        lastAction: seat.lastAction,
        showedCards: seat.showedCards,
        cards: visibleCards,
        handName: handEval ? handEval.detailName : null,
        handType: handEval ? handEval.type : null,
        isSpecial235: handEval ? handEval.isSpecial235 : false,
      };
    });

    let myActions = null;
    if (viewerSeat && this.phase === 'playing' && viewerSeat.status === 'active') {
      const callCost = this.getCallCost(viewerSeat);
      const compareCost = this.getCompareCost(viewerSeat);
      const canCompare = this.canSeatCompare(viewerSeat);
      const raiseOptions = this.getRaiseOptions(viewerSeat);
      const activeOpponents = this.getActiveSeats()
        .filter((s) => s.playerId !== viewerId)
        .map((s) => ({
          playerId: s.playerId,
          seatIndex: s.seatIndex,
          nickname: s.nickname,
        }));

      myActions = {
        isMyTurn,
        canLook: !viewerSeat.hasSeen,
        canFold: isMyTurn,
        canCall: isMyTurn && viewerSeat.chips >= callCost,
        callCost,
        canRaise: isMyTurn && raiseOptions.length > 0,
        raiseOptions: raiseOptions.map((blindStake) => ({
          stake: blindStake,
          cost: viewerSeat.hasSeen ? blindStake * 2 : blindStake,
        })),
        canCompare: isMyTurn && canCompare && viewerSeat.chips >= compareCost && activeOpponents.length > 0,
        compareCost,
        compareUnlockRound: this.config.minCompareRound + 1,
        compareTargets: activeOpponents,
        canAllIn: isMyTurn && viewerSeat.chips < callCost,
        allInAmount: viewerSeat.chips,
      };
    }

    return {
      roomId: this.id,
      hostId: this.hostId,
      config: this.config,
      phase: this.phase,
      handNumber: this.handNumber,
      pot: this.pot,
      round: this.round,
      currentStake: this.currentStake,
      dealerSeatIndex: this.dealerSeatIndex,
      turnSeatIndex: this.turnSeatIndex,
      turnRemainingMs: this.turnDeadline > 0 ? Math.max(0, this.turnDeadline - Date.now()) : 0,
      turnSeconds: this.config.turnSeconds,
      seats: serializedSeats,
      mySeatIndex: viewerSeat ? viewerSeat.seatIndex : -1,
      myActions,
      canShowHand: this.canShowHandPlayerId === viewerId,
      lastResult: this.lastResult,
      history: this.history.slice(0, 12),
      quickChats: QUICK_CHATS,
      quickEmojis: QUICK_EMOJIS,
    };
  }

  broadcastState() {
    for (const seat of this.getHumanSeats()) {
      const ws = this.manager.getSocket(seat.playerId);
      if (ws) {
        ws.sendJSON({
          type: 'room_state',
          state: this.getStateForPlayer(seat.playerId),
        });
      }
    }
  }

  broadcastEvent(eventType, data) {
    for (const seat of this.getHumanSeats()) {
      const ws = this.manager.getSocket(seat.playerId);
      if (ws) {
        ws.sendJSON({
          type: 'room_event',
          event: eventType,
          data,
        });
      }
    }
  }
}

class RoomManager {
  constructor() {
    this.rooms = new Map();       // roomId -> Room
    this.players = new Map();     // playerId -> { playerId, token, nickname, avatar, roomId, ws }
    this.socketToPlayer = new Map(); // ws.id -> playerId

    this._gcTimer = setInterval(() => this._garbageCollect(), 60000);
    if (this._gcTimer.unref) this._gcTimer.unref();
  }

  destroy() {
    clearInterval(this._gcTimer);
    for (const room of this.rooms.values()) {
      room.destroy();
    }
    this.rooms.clear();
  }

  _garbageCollect() {
    const now = Date.now();
    for (const [id, room] of this.rooms.entries()) {
      if (room.getOnlineHumanSeats().length === 0 && now - room.lastActivityAt > EMPTY_ROOM_TTL_MS) {
        room.destroy();
        this.rooms.delete(id);
      }
    }
  }

  _generateRoomId() {
    for (let i = 0; i < 50; i++) {
      const id = String(crypto.randomInt(100000, 999999));
      if (!this.rooms.has(id)) return id;
    }
    return String(crypto.randomInt(1000000, 9999999));
  }

  getSocket(playerId) {
    const p = this.players.get(playerId);
    return p && p.ws && p.ws.readyState === 1 ? p.ws : null;
  }

  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (room.config.isPublic) {
        list.push(room.getSummary());
      }
    }
    list.sort((a, b) => b.humanCount - a.humanCount || b.playerCount - a.playerCount);
    return list;
  }

  broadcastLobbyList() {
    const rooms = this.getPublicRooms();
    for (const p of this.players.values()) {
      if (!p.roomId && p.ws && p.ws.readyState === 1) {
        p.ws.sendJSON({ type: 'lobby_rooms', rooms });
      }
    }
  }

  authenticate(ws, payload = {}) {
    const requestedId = sanitizeText(payload.playerId, 48);
    const requestedToken = sanitizeText(payload.token, 64);
    const nickname = sanitizeText(payload.nickname, 14) || `牌友${crypto.randomInt(100, 999)}`;
    const avatar = sanitizeText(payload.avatar, 8) || '😎';

    let player = null;
    if (requestedId && requestedToken && this.players.has(requestedId)) {
      const existing = this.players.get(requestedId);
      if (existing.token === requestedToken) {
        player = existing;
        // Close previous socket cleanly if replaced
        if (player.ws && player.ws !== ws && player.ws.readyState === 1) {
          this.socketToPlayer.delete(player.ws.id);
          player.ws.sendJSON({ type: 'kicked_session', message: '您的账号在其他窗口登录' });
          player.ws.close(4001, 'Replaced');
        }
        player.nickname = nickname;
        player.avatar = avatar;
        player.ws = ws;
      }
    }

    if (!player) {
      const playerId = `p_${crypto.randomBytes(6).toString('hex')}`;
      const token = crypto.randomBytes(16).toString('hex');
      player = {
        playerId,
        token,
        nickname,
        avatar,
        roomId: null,
        ws,
      };
      this.players.set(playerId, player);
    }

    this.socketToPlayer.set(ws.id, player.playerId);

    // Check if player is still seated in a live room
    if (player.roomId && !this.rooms.has(player.roomId)) {
      player.roomId = null;
    }

    ws.sendJSON({
      type: 'auth_ok',
      playerId: player.playerId,
      token: player.token,
      nickname: player.nickname,
      avatar: player.avatar,
      currentRoomId: player.roomId,
    });

    if (player.roomId) {
      const room = this.rooms.get(player.roomId);
      if (room && room.getSeatByPlayerId(player.playerId)) {
        room.addPlayer(player, ws);
      } else {
        player.roomId = null;
        ws.sendJSON({ type: 'lobby_rooms', rooms: this.getPublicRooms() });
      }
    } else {
      ws.sendJSON({ type: 'lobby_rooms', rooms: this.getPublicRooms() });
    }

    return player;
  }

  handleDisconnect(ws) {
    const playerId = this.socketToPlayer.get(ws.id);
    if (!playerId) return;
    this.socketToPlayer.delete(ws.id);

    const player = this.players.get(playerId);
    if (!player) return;
    if (player.ws === ws) {
      player.ws = null;
    }

    if (player.roomId) {
      const room = this.rooms.get(player.roomId);
      if (room) {
        room.handleDisconnect(playerId);
      }
    }
  }

  onPlayerLeftRoom(playerId, roomId, reason) {
    const player = this.players.get(playerId);
    if (!player) return;
    if (player.roomId === roomId) {
      player.roomId = null;
    }
    if (player.ws && player.ws.readyState === 1) {
      player.ws.sendJSON({
        type: 'left_room',
        roomId,
        reason,
      });
      player.ws.sendJSON({
        type: 'lobby_rooms',
        rooms: this.getPublicRooms(),
      });
    }
    this.broadcastLobbyList();
  }

  deleteRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.destroy();
    this.rooms.delete(roomId);
    this.broadcastLobbyList();
  }

  handleMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      ws.sendJSON({ type: 'error', message: '消息格式错误' });
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      ws.sendJSON({ type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'auth') {
      this.authenticate(ws, msg);
      return;
    }

    const playerId = this.socketToPlayer.get(ws.id);
    const player = playerId ? this.players.get(playerId) : null;
    if (!player) {
      ws.sendJSON({ type: 'error', message: '请先连接认证' });
      return;
    }

    if (msg.type === 'update_profile') {
      if (msg.nickname) player.nickname = sanitizeText(msg.nickname, 14) || player.nickname;
      if (msg.avatar) player.avatar = sanitizeText(msg.avatar, 8) || player.avatar;
      if (player.roomId) {
        const room = this.rooms.get(player.roomId);
        const seat = room?.getSeatByPlayerId(player.playerId);
        if (seat) {
          seat.nickname = player.nickname;
          seat.avatar = player.avatar;
          room.broadcastState();
        }
      }
      ws.sendJSON({
        type: 'profile_updated',
        nickname: player.nickname,
        avatar: player.avatar,
      });
      return;
    }

    if (msg.type === 'list_rooms') {
      ws.sendJSON({ type: 'lobby_rooms', rooms: this.getPublicRooms() });
      return;
    }

    if (msg.type === 'create_room') {
      if (player.roomId && this.rooms.has(player.roomId)) {
        this.rooms.get(player.roomId).removePlayer(player.playerId, 'switched');
      }
      const roomId = this._generateRoomId();
      const room = new Room(roomId, player, msg.config || {}, this);
      this.rooms.set(roomId, room);
      player.roomId = roomId;
      room.addPlayer(player, ws);

      // Optional initial bots requested on room creation
      const initialBots = clampInt(msg.initialBots, 0, room.config.maxPlayers - 1, 0);
      for (let i = 0; i < initialBots; i++) {
        room.addBot(player.playerId);
      }

      this.broadcastLobbyList();
      return;
    }

    if (msg.type === 'join_room') {
      const targetId = sanitizeText(msg.roomId, 12);
      const room = this.rooms.get(targetId);
      if (!room) {
        ws.sendJSON({ type: 'error', message: `房间 ${targetId} 不存在或已解散` });
        return;
      }
      if (player.roomId && player.roomId !== targetId && this.rooms.has(player.roomId)) {
        this.rooms.get(player.roomId).removePlayer(player.playerId, 'switched');
      }
      const res = room.addPlayer(player, ws);
      if (!res.ok) {
        ws.sendJSON({ type: 'error', message: res.error });
        return;
      }
      player.roomId = targetId;
      this.broadcastLobbyList();
      return;
    }

    // Room-scoped commands
    const room = player.roomId ? this.rooms.get(player.roomId) : null;
    if (!room) {
      ws.sendJSON({ type: 'error', message: '您当前不在房间内' });
      return;
    }

    let result = { ok: true };
    switch (msg.type) {
      case 'leave_room':
        result = room.removePlayer(player.playerId, 'left');
        break;
      case 'add_bot':
        result = room.addBot(player.playerId);
        if (result.ok) this.broadcastLobbyList();
        break;
      case 'remove_seat':
        result = room.removeSeatByHost(player.playerId, msg.targetPlayerId);
        if (result.ok) this.broadcastLobbyList();
        break;
      case 'update_config':
        result = room.updateConfig(player.playerId, msg.config);
        if (result.ok) this.broadcastLobbyList();
        break;
      case 'set_ready':
        result = room.setReady(player.playerId, msg.ready);
        break;
      case 'rebuy':
        result = room.rebuy(player.playerId);
        break;
      case 'start_game':
        result = room.startGame(player.playerId);
        if (result.ok) this.broadcastLobbyList();
        break;
      case 'action':
        result = room.handleAction(player.playerId, msg);
        break;
      case 'show_hand':
        result = room.showHand(player.playerId);
        break;
      case 'chat':
        result = room.handleChat(player.playerId, msg);
        break;
      default:
        result = { ok: false, error: '未知指令' };
    }

    if (!result.ok && result.error) {
      ws.sendJSON({ type: 'error', message: result.error });
    }
  }
}

module.exports = { RoomManager, Room, sanitizeConfig };
