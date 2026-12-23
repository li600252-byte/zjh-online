(function () {
  'use strict';

  const AVATAR_OPTIONS = ['😎', '🦊', '🐯', '🦁', '🐼', '👑', '🍀', '🔥', '🐲', '🎩', '💎', '🐱'];

  const appState = {
    view: 'lobby', // 'lobby' | 'room'
    lobbyRooms: [],
    room: null,
    serverInfo: null,
    configMode: 'create', // 'create' | 'edit'
    raiseOpen: false,
    compareSelectMode: false,
    pendingRoomFromUrl: null,
    turnLocalDeadline: 0,
    lastTickSecond: -1,
    lastPot: 0,
    revealedCardKeys: new Set(),
    bubbles: new Map(), // playerId -> { text, isEmote, expiresAt }
    pkTimers: [],
    // Dealing animation state
    dealing: {
      active: false,
      counts: new Map(), // playerId -> visible card count 0..3
      timers: [],
    },
    // Interactive 搓牌 (card squeeze) state
    pendingSqueezeOnLook: false,
    squeeze: {
      active: false,
      cards: [],
      handName: '',
      handType: 1,
      isSpecial235: false,
      index: 0,
      revealedCount: 0,
      locked: false,
      timers: [],
    },
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(text, isError = false, duration = 2600) {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${isError ? 'error' : ''}`;
    el.textContent = text;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  function switchView(viewName) {
    appState.view = viewName;
    $('view-lobby').classList.toggle('active', viewName === 'lobby');
    $('view-room').classList.toggle('active', viewName === 'room');
    if (viewName === 'lobby') {
      cancelDealAnimation();
      closeSqueezeOverlay(true);
      clearPKOverlay();
      appState.room = null;
      appState.raiseOpen = false;
      appState.compareSelectMode = false;
      $('chat-popover').classList.add('hidden');
      $('winner-banner').classList.add('hidden');
      updateUrlRoomParam(null);
    }
  }

  function updateUrlRoomParam(roomId) {
    try {
      const url = new URL(location.href);
      if (roomId) {
        url.searchParams.set('room', roomId);
      } else {
        url.searchParams.delete('room');
      }
      history.replaceState(null, '', url.toString());
    } catch {
      // ignore
    }
  }

  function updateSoundButtons() {
    const icon = SoundFX.muted ? '🔇' : '🔊';
    $('btn-lobby-sound').textContent = icon;
    $('btn-room-sound').textContent = icon;
  }

  // ==================== SHARE / LAN HELPERS ====================
  async function loadServerInfo() {
    try {
      const res = await fetch('/api/server-info');
      if (!res.ok) return;
      appState.serverInfo = await res.json();
      renderLanCard();
    } catch {
      // ignore
    }
  }

  function getPreferredShareBaseUrl() {
    const host = location.hostname;
    const isLocalhost = host === 'localhost' || host === '127.0.0.1';
    if (isLocalhost && appState.serverInfo?.lanAddresses?.length > 0) {
      return appState.serverInfo.lanAddresses[0].url;
    }
    return location.origin;
  }

  function isLocalOrLanHost(host) {
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  }

  function renderLanCard() {
    const lanCard = $('lan-card');
    const lanList = appState.serverInfo?.lanAddresses || [];
    if (lanList.length === 0 || !isLocalOrLanHost(location.hostname)) {
      lanCard.classList.add('hidden');
      return;
    }
    $('lan-url-text').textContent = lanList[0].url;
    lanCard.classList.remove('hidden');
  }

  function openInviteModal(roomId) {
    const base = getPreferredShareBaseUrl();
    const shareUrl = roomId ? `${base}/?room=${encodeURIComponent(roomId)}` : base;

    $('invite-modal-title').textContent = roomId ? '邀请好友加入牌桌' : '同 Wi-Fi 手机扫码进入';
    $('invite-room-code-box').classList.toggle('hidden', !roomId);
    $('btn-copy-code').classList.toggle('hidden', !roomId);
    if (roomId) {
      $('invite-room-code').textContent = roomId;
    }

    $('invite-url-display').textContent = shareUrl;
    $('invite-url-display').dataset.url = shareUrl;

    const isLocalhost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    const lanNote = $('invite-lan-note');
    if (isLocalhost && appState.serverInfo?.lanAddresses?.length > 0) {
      lanNote.textContent = '已自动切换为本机局域网地址：手机连接同一 Wi-Fi 后直接扫码即可开玩！';
      lanNote.classList.remove('hidden');
    } else if (isLocalhost) {
      lanNote.textContent = '当前为本机 localhost 地址，手机扫码请先将电脑与手机连接同一 Wi-Fi 或部署到公网。';
      lanNote.classList.remove('hidden');
    } else {
      lanNote.classList.add('hidden');
    }

    const canvas = $('invite-qr-canvas');
    try {
      MiniQR.renderQRToCanvas(canvas, shareUrl, { size: 220, quietZone: 4 });
    } catch {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    openModal('modal-invite');
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(successMsg);
        return;
      }
    } catch {
      // fallback
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg);
    } catch {
      showToast('复制失败，请手动长按链接复制', true);
    }
    ta.remove();
  }

  // ==================== RULES GUIDE ====================
  function renderRulesModalContent() {
    const examples = [
      {
        name: '1. 豹子（最大）',
        desc: '三张点数相同的牌，AAA 最大，222 最小',
        cards: [
          { suit: 'S', rank: 14 },
          { suit: 'H', rank: 14 },
          { suit: 'D', rank: 14 },
        ],
      },
      {
        name: '2. 同花顺',
        desc: '花色相同的顺子，Q-K-A 最大，A-2-3 最小',
        cards: [
          { suit: 'H', rank: 14 },
          { suit: 'H', rank: 13 },
          { suit: 'H', rank: 12 },
        ],
      },
      {
        name: '3. 金花（同花）',
        desc: '三张花色相同但不成顺子，按最大牌依次比点',
        cards: [
          { suit: 'S', rank: 14 },
          { suit: 'S', rank: 11 },
          { suit: 'S', rank: 7 },
        ],
      },
      {
        name: '4. 顺子',
        desc: '三张点数相连、花色不全相同的牌',
        cards: [
          { suit: 'S', rank: 10 },
          { suit: 'H', rank: 9 },
          { suit: 'C', rank: 8 },
        ],
      },
      {
        name: '5. 对子',
        desc: '两张同点数加一张单牌，先比对子再比单牌',
        cards: [
          { suit: 'D', rank: 13 },
          { suit: 'S', rank: 13 },
          { suit: 'H', rank: 9 },
        ],
      },
      {
        name: '6. 散牌 / 特殊 235',
        desc: '普通单牌按点数比大小；不同花色 2-3-5 可反杀豹子！',
        cards: [
          { suit: 'S', rank: 5 },
          { suit: 'H', rank: 3 },
          { suit: 'C', rank: 2 },
        ],
      },
    ];

    $('rules-hand-list').innerHTML = examples
      .map(
        (ex) => `
        <div class="rule-hand-row">
          <div>
            <strong>${ex.name}</strong>
            <small>${ex.desc}</small>
          </div>
          ${CardUI.renderHandHTML(ex.cards, { mini: true })}
        </div>
      `
      )
      .join('');
  }

  // ==================== LOBBY RENDERING ====================
  function renderProfileUI() {
    $('profile-avatar').textContent = GameClient.profile.avatar || '😎';
    $('input-nickname').value = GameClient.profile.nickname || '';
  }

  function renderAvatarPicker() {
    const current = GameClient.profile.avatar;
    $('avatar-grid').innerHTML = AVATAR_OPTIONS.map(
      (av) => `
      <button class="avatar-opt ${av === current ? 'selected' : ''}" data-avatar="${av}">${av}</button>
    `
    ).join('');
  }

  function renderLobbyRooms() {
    const list = $('lobby-room-list');
    const rooms = appState.lobbyRooms;
    if (!rooms || rooms.length === 0) {
      list.innerHTML = '<div class="empty-state">暂无公开房间，点击上方「创建房间」或「快速开桌」吧！</div>';
      return;
    }

    list.innerHTML = rooms
      .map(
        (r) => `
      <div class="room-item">
        <div class="room-item-info">
          <div class="room-item-title">
            <span>${escapeHtml(r.name)}</span>
            <span class="tag-pill ${r.phase === 'playing' ? 'playing' : 'waiting'}">
              ${r.phase === 'playing' ? '对局中' : '等待中'}
            </span>
          </div>
          <div class="room-item-meta">
            <span class="tag-pill">房号 ${escapeHtml(r.id)}</span>
            <span class="tag-pill">👥 ${r.playerCount}/${r.maxPlayers}</span>
            <span class="tag-pill">底${r.ante} · 顶${r.maxSingleBet}</span>
            ${r.special235BeatsBaozi ? '<span class="tag-pill special">235吃豹子</span>' : ''}
          </div>
        </div>
        <button class="btn-outline-gold" data-join-room="${escapeHtml(r.id)}">加入</button>
      </div>
    `
      )
      .join('');
  }

  // ==================== POT CHIP STACK VISUAL ====================
  function renderPotChipStack(pot, ante) {
    const container = $('pot-chip-stack');
    if (!container) return;
    if (!pot || pot <= 0) {
      container.innerHTML = '<div class="pot-disc c-gold" style="bottom:2px"></div>';
      return;
    }
    const ratio = pot / Math.max(1, ante || 10);
    const count = Math.max(1, Math.min(6, Math.ceil(Math.log2(ratio + 1))));
    const palette = ['c-emerald', 'c-blue', 'c-red', 'c-gold', 'c-red', 'c-gold'];
    let html = '';
    for (let i = 0; i < count; i++) {
      html += `<div class="pot-disc ${palette[i]}" style="bottom:${i * 3}px"></div>`;
    }
    container.innerHTML = html;
  }

  function pulsePotBox() {
    const box = $('pot-box');
    if (!box) return;
    box.classList.remove('pot-bump');
    void box.offsetWidth;
    box.classList.add('pot-bump');
    setTimeout(() => box.classList.remove('pot-bump'), 220);
  }

  function pulseTableRim(variant) {
    const tbl = $('felt-table');
    if (!tbl) return;
    const cls = variant === 'crimson' ? 'table-pulse-crimson' : 'table-pulse-gold';
    tbl.classList.remove('table-pulse-gold', 'table-pulse-crimson');
    void tbl.offsetWidth;
    tbl.classList.add(cls);
    setTimeout(() => tbl.classList.remove(cls), 560);
  }

  function flashTableBanner(text) {
    const el = $('action-flash-banner');
    if (!el) return;
    el.textContent = text;
    el.classList.remove('hidden');
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    setTimeout(() => el.classList.add('hidden'), 1280);
  }

  // ==================== DYNAMIC DEALING ANIMATION ====================
  function cancelDealAnimation() {
    for (const t of appState.dealing.timers) {
      clearTimeout(t);
    }
    appState.dealing.timers = [];
    appState.dealing.active = false;
    appState.dealing.counts.clear();
    const deck = $('dealer-deck');
    if (deck) deck.classList.add('hidden');
  }

  function spawnFlyingDealCard(seatIndex, cardIdx) {
    const stage = $('fx-layer');
    const deck = $('dealer-deck');
    const targetEl = document.querySelector(`[data-seat-index="${seatIndex}"]`);
    if (!stage || !deck || !targetEl) return;

    const stageRect = stage.getBoundingClientRect();
    const deckRect = deck.getBoundingClientRect();
    const dstRect = targetEl.getBoundingClientRect();

    const startX = deckRect.left + deckRect.width / 2 - stageRect.left - 17;
    const startY = deckRect.top + deckRect.height / 2 - stageRect.top - 24;
    const endX = dstRect.left + dstRect.width / 2 - stageRect.left - 17 + (cardIdx - 1) * 10;
    const endY = dstRect.top + dstRect.height / 2 - stageRect.top - 24;
    const rot = (cardIdx - 1) * 8;

    const card = document.createElement('div');
    card.className = 'flying-deal-card';
    card.style.transform = `translate(${startX}px, ${startY}px) scale(0.7) rotate(-18deg)`;
    stage.appendChild(card);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        card.style.transform = `translate(${endX}px, ${endY}px) scale(1) rotate(${rot}deg)`;
        card.style.opacity = '0.25';
      });
    });

    setTimeout(() => card.remove(), 370);
  }

  function startDealAnimation(data) {
    cancelDealAnimation();
    const room = appState.room;
    const activeIds = Array.isArray(data?.activePlayerIds) ? data.activePlayerIds : [];
    if (!room || activeIds.length === 0) {
      SoundFX.playDeal();
      return;
    }

    appState.dealing.active = true;
    appState.dealing.counts.clear();
    for (const pid of activeIds) {
      appState.dealing.counts.set(pid, 0);
    }

    const deck = $('dealer-deck');
    if (deck) deck.classList.remove('hidden');
    renderRoom();

    // Build clockwise dealing order starting after dealer
    const orderedSeats = [];
    const total = room.seats.length;
    const startIdx = (typeof data.dealerSeatIndex === 'number' && data.dealerSeatIndex >= 0)
      ? (data.dealerSeatIndex + 1) % total
      : 0;
    for (let offset = 0; offset < total; offset++) {
      const idx = (startIdx + offset) % total;
      const s = room.seats[idx];
      if (s && activeIds.includes(s.playerId)) {
        orderedSeats.push(s);
      }
    }

    // Fire ante chips from all active seats immediately
    const anteTimer = setTimeout(() => {
      SoundFX.playChip();
      for (const s of orderedSeats) {
        spawnFlyingChipsFromSeat(s.seatIndex, data.ante || room.config.ante, 'gold', 1);
      }
      pulsePotBox();
    }, 30);
    appState.dealing.timers.push(anteTimer);

    const stepMs = orderedSeats.length <= 3 ? 85 : orderedSeats.length <= 4 ? 72 : 58;
    let step = 0;

    for (let roundCard = 0; roundCard < 3; roundCard++) {
      for (const s of orderedSeats) {
        const currentStep = step++;
        const cardNum = roundCard + 1;
        const launchAt = 80 + currentStep * stepMs;

        const tLaunch = setTimeout(() => {
          SoundFX.playDealSingle(currentStep);
          spawnFlyingDealCard(s.seatIndex, roundCard);
        }, launchAt);

        const tLand = setTimeout(() => {
          if (!appState.dealing.active) return;
          appState.dealing.counts.set(s.playerId, cardNum);
          renderRoom();
        }, launchAt + 240);

        appState.dealing.timers.push(tLaunch, tLand);
      }
    }

    const totalMs = 80 + step * stepMs + 340;
    const tDone = setTimeout(() => {
      appState.dealing.active = false;
      appState.dealing.counts.clear();
      appState.dealing.timers = [];
      if (deck) deck.classList.add('hidden');
      renderRoom();
    }, totalMs);
    appState.dealing.timers.push(tDone);
  }

  // ==================== INTERACTIVE 搓牌 (CARD SQUEEZE) ====================
  function clearSqueezeTimers() {
    for (const t of appState.squeeze.timers) {
      clearTimeout(t);
    }
    appState.squeeze.timers = [];
  }

  function closeSqueezeOverlay(silent = false) {
    clearSqueezeTimers();
    const wasActive = appState.squeeze.active;
    appState.squeeze.active = false;
    appState.squeeze.locked = false;
    appState.pendingSqueezeOnLook = false;
    $('squeeze-overlay').classList.add('hidden');
    $('squeeze-result-badge').classList.add('hidden');
    if (wasActive && !silent && appState.view === 'room') {
      renderRoom();
    }
  }

  function openSqueezeOverlay(mySeat) {
    if (!mySeat || !Array.isArray(mySeat.cards) || mySeat.cards.length !== 3) return;
    clearSqueezeTimers();

    appState.squeeze = {
      active: true,
      cards: mySeat.cards.slice(),
      handName: mySeat.handName || '',
      handType: mySeat.handType || 1,
      isSpecial235: Boolean(mySeat.isSpecial235),
      index: 0,
      revealedCount: 0,
      locked: false,
      timers: [],
    };

    $('squeeze-result-badge').classList.add('hidden');
    $('squeeze-overlay').classList.remove('hidden');
    renderSqueezeStep(true);
    updateCountdownVisuals();
  }

  function renderSqueezeTray() {
    const sq = appState.squeeze;
    const slots = [0, 1, 2].map((idx) => {
      if (idx < sq.revealedCount) {
        return `<div class="squeeze-tray-slot filled">${CardUI.renderCardHTML(sq.cards[idx], { extraClass: 'card-flip-in' })}</div>`;
      }
      return `<div class="squeeze-tray-slot">${idx + 1}</div>`;
    });
    $('squeeze-tray').innerHTML = slots.join('');
  }

  function renderSqueezeStep(animateEntry = false) {
    const sq = appState.squeeze;
    const idx = sq.index;
    $('squeeze-step-label').textContent = `搓第 ${idx + 1} / 3 张`;

    const dots = $('squeeze-dots').querySelectorAll('.sq-dot');
    dots.forEach((dot, i) => {
      dot.className = `sq-dot ${i < sq.revealedCount ? 'done' : i === idx ? 'active' : ''}`;
    });

    renderSqueezeTray();

    const faceSlot = $('squeeze-face-slot');
    faceSlot.innerHTML = CardUI.renderSqueezeCardFaceHTML(sq.cards[idx]);

    const cover = $('squeeze-cover');
    cover.className = 'squeeze-cover';
    cover.style.transform = 'translate(0px, 0px) rotate(0deg)';
    cover.style.opacity = '1';

    if (animateEntry) {
      const box = $('squeeze-card-box');
      box.classList.remove('card-enter');
      void box.offsetWidth;
      box.classList.add('card-enter');
    }
  }

  function revealCurrentSqueezeCard(dx = 120, dy = -140) {
    const sq = appState.squeeze;
    if (!sq.active || sq.locked) return;
    sq.locked = true;

    const cover = $('squeeze-cover');
    const dist = Math.hypot(dx, dy);
    let flyX = 160;
    let flyY = -200;
    if (dist >= 16) {
      flyX = (dx / dist) * 280;
      flyY = (dy / dist) * 280;
    }

    cover.classList.remove('snap-back');
    cover.classList.add('peel-away');
    cover.style.transform = `translate(${flyX}px, ${flyY}px) rotate(${flyX * 0.09}deg)`;
    cover.style.opacity = '0';

    const isLast = sq.index === 2;
    const isBigHand = sq.handType >= 3 || sq.isSpecial235;
    SoundFX.playSqueezeReveal(isLast && isBigHand);

    sq.revealedCount = sq.index + 1;
    renderSqueezeTray();

    const dots = $('squeeze-dots').querySelectorAll('.sq-dot');
    dots.forEach((dot, i) => {
      dot.className = `sq-dot ${i < sq.revealedCount ? 'done' : ''}`;
    });

    if (!isLast) {
      const tNext = setTimeout(() => {
        if (!appState.squeeze.active) return;
        appState.squeeze.index += 1;
        appState.squeeze.locked = false;
        renderSqueezeStep(true);
      }, 480);
      sq.timers.push(tNext);
    } else {
      // All 3 cards squeezed -> flash hand result badge!
      const badge = $('squeeze-result-badge');
      const prefix = sq.isSpecial235
        ? '🔥 特殊反杀 · '
        : sq.handType >= 5
          ? '⚡ 极品大牌 · '
          : sq.handType >= 3
            ? '✨ 好牌 · '
            : '🃏 ';
      badge.textContent = `${prefix}${sq.handName || '看牌完成'}`;
      badge.className = `squeeze-result-badge ${sq.isSpecial235 || sq.handType >= 5 ? 'special' : ''}`;

      if (isBigHand) {
        spawnSparkleBurst(50, 50, sq.handType >= 5 || sq.isSpecial235 ? 24 : 14);
      }

      const tClose = setTimeout(() => {
        closeSqueezeOverlay(false);
      }, 920);
      sq.timers.push(tClose);
    }
  }

  function initSqueezeGestures() {
    const cover = $('squeeze-cover');
    if (!cover) return;

    let dragging = false;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lastDx = 0;
    let lastDy = 0;

    cover.addEventListener('pointerdown', (e) => {
      if (!appState.squeeze.active || appState.squeeze.locked) return;
      dragging = true;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startTime = Date.now();
      lastDx = 0;
      lastDy = 0;
      cover.classList.remove('snap-back', 'peel-away');
      try {
        cover.setPointerCapture(pointerId);
      } catch {
        // ignore
      }
    });

    cover.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== pointerId || appState.squeeze.locked) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      lastDx = dx;
      lastDy = dy;

      const dist = Math.hypot(dx, dy);
      if (dist > 10) {
        SoundFX.playRub();
      }
      const rot = Math.max(-28, Math.min(28, dx * 0.1));
      cover.style.transform = `translate(${dx}px, ${dy}px) rotate(${rot}deg)`;
      cover.style.opacity = '1';

      // Auto-peel once dragged far enough!
      if (dist >= 122) {
        dragging = false;
        revealCurrentSqueezeCard(dx, dy);
      }
    });

    const onEnd = (e) => {
      if (!dragging || e.pointerId !== pointerId) return;
      dragging = false;
      const dist = Math.hypot(lastDx, lastDy);
      const elapsed = Date.now() - startTime;

      // Tap (<12px) or dragged >= 78px -> reveal card!
      if (dist >= 78 || (dist < 12 && elapsed < 320)) {
        revealCurrentSqueezeCard(lastDx, lastDy);
      } else {
        // Snap smoothly back so user can peek again!
        cover.classList.add('snap-back');
        cover.style.transform = 'translate(0px, 0px) rotate(0deg)';
        cover.style.opacity = '1';
      }
    };

    cover.addEventListener('pointerup', onEnd);
    cover.addEventListener('pointercancel', onEnd);

    $('btn-squeeze-reveal-all').addEventListener('click', () => {
      SoundFX.playFlip();
      closeSqueezeOverlay(false);
    });
  }

  // ==================== ROOM TABLE RENDERING ====================
  function getOpponentSlotClasses(opponentCount) {
    switch (opponentCount) {
      case 1:
        return ['slot-top'];
      case 2:
        return ['slot-left-top', 'slot-right-top'];
      case 3:
        return ['slot-left-mid', 'slot-top', 'slot-right-mid'];
      case 4:
        return ['slot-left-bottom', 'slot-left-top', 'slot-right-top', 'slot-right-bottom'];
      default:
        return ['slot-left-bottom', 'slot-left-top', 'slot-top', 'slot-right-top', 'slot-right-bottom'];
    }
  }

  function renderBubbleHTML(playerId) {
    const b = appState.bubbles.get(playerId);
    if (!b || Date.now() > b.expiresAt) return '';
    return `<div class="bubble-msg ${b.isEmote ? 'emote' : ''}">${escapeHtml(b.text)}</div>`;
  }

  function getSeatStatusChip(seat, room) {
    if (!seat.online && !seat.isBot) return '<span class="status-chip offline">离线</span>';
    if (room.phase === 'waiting') {
      if (seat.chips < room.config.ante) return '<span class="status-chip fold">筹码不足</span>';
      return seat.ready
        ? '<span class="status-chip ready">已准备</span>'
        : '<span class="status-chip">未准备</span>';
    }
    if (seat.status === 'spectating') return '<span class="status-chip">观战中</span>';
    if (seat.status === 'folded') return '<span class="status-chip fold">已弃牌</span>';
    if (seat.status === 'lost') return '<span class="status-chip lost">比牌败</span>';

    const chips = [];
    if (seat.status === 'active') {
      chips.push(
        seat.hasSeen
          ? '<span class="status-chip seen">已看牌</span>'
          : '<span class="status-chip blind">闷牌</span>'
      );
    }
    if (seat.lastAction) {
      chips.push(`<span class="status-chip action">${escapeHtml(seat.lastAction)}</span>`);
    }
    return chips.join('');
  }

  function renderRoom() {
    const room = appState.room;
    if (!room) return;

    const myId = GameClient.profile.playerId;
    const isHost = room.hostId === myId;
    const mySeat = room.seats[room.mySeatIndex] || null;
    const winnerIds = new Set((room.lastResult?.winners || []).map((w) => w.playerId));

    // Close squeeze overlay automatically if hand ended or player no longer active
    if (appState.squeeze.active && (room.phase !== 'playing' || !mySeat || mySeat.status !== 'active')) {
      closeSqueezeOverlay(true);
    }

    // Top HUD
    $('hud-room-id').textContent = room.roomId;
    $('btn-room-settings').classList.toggle('hidden', !isHost || room.phase === 'playing');

    // Center Pot & Rules
    const cfg = room.config;
    $('table-rule-tags').textContent =
      `底注 ${cfg.ante} · 封顶 ${cfg.maxSingleBet}${cfg.special235BeatsBaozi ? ' · 235吃豹子' : ''}`;
    $('pot-amount').textContent = String(room.pot || 0);
    renderPotChipStack(room.pot || 0, cfg.ante);
    if ((room.pot || 0) > appState.lastPot) {
      pulsePotBox();
    }
    appState.lastPot = room.pot || 0;

    if (room.phase === 'playing') {
      $('round-info').textContent = `第 ${room.round}/${cfg.maxRounds} 轮 · 闷注 ${room.currentStake} / 看牌 ${room.currentStake * 2}`;
    } else if (room.phase === 'showdown') {
      $('round-info').textContent = `第 ${room.handNumber} 局结算中...`;
    } else {
      const occupied = room.seats.filter(Boolean).length;
      $('round-info').textContent = `等待开局 · 已入座 ${occupied}/${cfg.maxPlayers} 人`;
    }

    if (appState.compareSelectMode && (!room.myActions || !room.myActions.canCompare)) {
      appState.compareSelectMode = false;
    }
    $('compare-hint-bar').classList.toggle('hidden', !appState.compareSelectMode);

    // Relative clockwise seats
    const totalSlots = room.seats.length;
    const anchor = room.mySeatIndex >= 0 ? room.mySeatIndex : 0;
    const oppSlots = [];
    for (let offset = 1; offset < totalSlots; offset++) {
      const idx = (anchor + offset) % totalSlots;
      oppSlots.push({ seatIndex: idx, seat: room.seats[idx] });
    }
    const slotClasses = getOpponentSlotClasses(oppSlots.length);
    const compareTargetIds = new Set((room.myActions?.compareTargets || []).map((t) => t.playerId));
    const nextRevealedKeys = new Set();

    // Render opponents
    $('opponents-layer').innerHTML = oppSlots
      .map((item, i) => {
        const slotCls = slotClasses[i] || 'slot-top';
        const seat = item.seat;

        if (!seat) {
          if (room.phase === 'waiting' && isHost) {
            return `
              <div class="opp-seat ${slotCls}">
                <button class="empty-seat-btn" data-quick-add-bot="1">
                  <span>＋</span>
                  <span>加机器人</span>
                </button>
              </div>
            `;
          }
          return '';
        }

        const isTurn = room.phase === 'playing' && room.turnSeatIndex === seat.seatIndex;
        const isWinner = room.phase === 'showdown' && winnerIds.has(seat.playerId);
        const isDealer = room.dealerSeatIndex === seat.seatIndex && room.phase !== 'waiting';
        const isTarget = appState.compareSelectMode && compareTargetIds.has(seat.playerId);
        const dimCards = seat.status === 'folded' || seat.status === 'lost';
        const showKick = isHost && room.phase === 'waiting' && seat.playerId !== myId;

        const revealKey = `${room.handNumber}:${seat.playerId}`;
        const hasVisibleCards = Array.isArray(seat.cards) && seat.cards.length === 3;
        if (hasVisibleCards) nextRevealedKeys.add(revealKey);
        const shouldAnimateFlip = hasVisibleCards && !appState.revealedCardKeys.has(revealKey);

        const dealVisCount =
          appState.dealing.active && appState.dealing.counts.has(seat.playerId)
            ? appState.dealing.counts.get(seat.playerId)
            : 3;

        const cardsHtml = seat.hasCards
          ? `
            <div class="opp-cards-wrap">
              ${CardUI.renderHandHTML(seat.cards, {
                mini: true,
                dim: dimCards,
                animateFlip: shouldAnimateFlip,
                visibleCount: dealVisCount,
                dealPop: appState.dealing.active,
              })}
              ${seat.handName ? `<div class="opp-hand-badge">${escapeHtml(seat.handName)}</div>` : ''}
            </div>
          `
          : '';

        return `
          <div class="opp-seat ${slotCls} ${seat.status === 'folded' ? 'is-folded' : ''} ${seat.status === 'lost' ? 'is-lost' : ''} ${isTarget ? 'is-compare-target' : ''}"
               data-seat-index="${seat.seatIndex}"
               data-player-id="${escapeHtml(seat.playerId)}"
               ${isTarget ? `data-compare-target="${escapeHtml(seat.playerId)}"` : ''}>
            ${renderBubbleHTML(seat.playerId)}
            ${isTarget ? '<div class="compare-cta-tag">⚔️ 点我比牌</div>' : ''}
            <div class="seat-pod ${isTurn ? 'is-turn' : ''} ${isWinner ? 'is-winner' : ''}">
              ${showKick ? `<button class="kick-seat-btn" data-kick-id="${escapeHtml(seat.playerId)}" title="移出座位">×</button>` : ''}
              <div class="avatar-wrap">
                ${
                  isTurn
                    ? `<svg class="turn-ring-svg" viewBox="0 0 40 40">
                         <circle class="turn-ring-bg" cx="20" cy="20" r="17"></circle>
                         <circle class="turn-ring-fg" data-turn-ring="1" cx="20" cy="20" r="17" stroke-dasharray="106.8" stroke-dashoffset="0"></circle>
                       </svg>`
                    : ''
                }
                <div class="avatar-circle">${escapeHtml(seat.avatar)}</div>
                ${isDealer ? '<span class="dealer-badge">庄</span>' : ''}
                ${seat.isBot ? '<span class="bot-badge">AI</span>' : ''}
              </div>
              <div class="seat-meta">
                <div class="seat-name">${seat.playerId === room.hostId ? '👑' : ''}${escapeHtml(seat.nickname)}</div>
                <div class="seat-chips">🪙 ${seat.chips}</div>
              </div>
            </div>
            <div class="seat-sub-row">${getSeatStatusChip(seat, room)}</div>
            ${cardsHtml}
          </div>
        `;
      })
      .join('');

    // Render Self Seat
    if (mySeat) {
      const isMyTurn = room.phase === 'playing' && room.turnSeatIndex === mySeat.seatIndex;
      const isWinner = room.phase === 'showdown' && winnerIds.has(mySeat.playerId);
      const isDealer = room.dealerSeatIndex === mySeat.seatIndex && room.phase !== 'waiting';
      const canTapToPeek =
        room.phase === 'playing' &&
        mySeat.status === 'active' &&
        !mySeat.hasSeen &&
        mySeat.hasCards &&
        !appState.dealing.active;
      const dimSelfCards = mySeat.status === 'folded' || mySeat.status === 'lost';

      // While squeezing, mask un-squeezed cards behind the overlay so nothing spoils early
      const tableCards = appState.squeeze.active
        ? mySeat.cards?.map((c, idx) => (idx < appState.squeeze.revealedCount ? c : null))
        : mySeat.cards;

      const selfRevealKey = `${room.handNumber}:${mySeat.playerId}`;
      const selfHasVisible = Array.isArray(tableCards) && tableCards.every(Boolean);
      if (selfHasVisible) nextRevealedKeys.add(selfRevealKey);
      const shouldAnimateSelfFlip = selfHasVisible && !appState.revealedCardKeys.has(selfRevealKey);

      const selfDealCount =
        appState.dealing.active && appState.dealing.counts.has(mySeat.playerId)
          ? appState.dealing.counts.get(mySeat.playerId)
          : 3;

      const selfCardsHtml = mySeat.hasCards
        ? `
          <div class="self-cards-zone ${canTapToPeek ? 'self-cards-clickable' : ''}" ${canTapToPeek ? 'data-tap-look="1"' : ''}>
            ${CardUI.renderHandHTML(tableCards, {
              mini: false,
              dim: dimSelfCards,
              animateFlip: shouldAnimateSelfFlip,
              visibleCount: selfDealCount,
              dealPop: appState.dealing.active,
            })}
            ${canTapToPeek ? '<div class="peek-overlay-pill">✋ 点击搓牌</div>' : ''}
            ${
              mySeat.handName && !appState.squeeze.active
                ? `<div class="self-hand-pill ${mySeat.isSpecial235 ? 'special-235' : ''}">${escapeHtml(mySeat.handName)}</div>`
                : ''
            }
          </div>
        `
        : '';

      $('self-area').innerHTML = `
        ${selfCardsHtml}
        <div class="self-info-bar ${isMyTurn ? 'is-turn' : ''} ${isWinner ? 'is-winner' : ''}" data-seat-index="${mySeat.seatIndex}">
          ${renderBubbleHTML(mySeat.playerId)}
          <div class="avatar-wrap">
            <div class="avatar-circle">${escapeHtml(mySeat.avatar)}</div>
            ${isDealer ? '<span class="dealer-badge">庄</span>' : ''}
          </div>
          <div class="self-text">
            <span class="self-name">${isHost ? '👑' : ''}${escapeHtml(mySeat.nickname)}</span>
            <span class="self-chips">🪙 ${mySeat.chips}</span>
            ${getSeatStatusChip(mySeat, room)}
            ${isMyTurn ? '<span id="self-turn-sec" class="turn-timer-pill">--s</span>' : ''}
          </div>
        </div>
      `;
    } else {
      $('self-area').innerHTML = '';
    }

    appState.revealedCardKeys = nextRevealedKeys;

    // Winner Banner
    const wb = $('winner-banner');
    const showWinner = room.phase === 'showdown' && Boolean(room.lastResult);
    $('table-center').classList.toggle('dimmed-for-winner', showWinner);
    if (showWinner) {
      const r = room.lastResult;
      const names = (r.winners || []).map((w) => `${w.avatar || ''} ${w.nickname}`).join(' & ');
      const handText = (r.winners || [])
        .map((w) => w.handName)
        .filter(Boolean)
        .join(' / ');
      wb.className = `winner-banner ${r.special235Win ? 'special-235' : ''}`;
      wb.innerHTML = `
        <div class="winner-title">🏆 ${escapeHtml(names)} 胜出！</div>
        <div class="winner-sub">${escapeHtml(r.reasonText)}${handText ? ` · ${escapeHtml(handText)}` : ''}</div>
        <div class="winner-pot-gain">+${r.pot} 筹码</div>
      `;
    } else {
      wb.classList.add('hidden');
    }

    renderControlDock(room, mySeat, isHost);

    if (room.phase === 'playing' && room.turnRemainingMs > 0) {
      appState.turnLocalDeadline = Date.now() + room.turnRemainingMs;
    } else {
      appState.turnLocalDeadline = 0;
    }
    updateCountdownVisuals();
  }

  function renderControlDock(room, mySeat, isHost) {
    const dockWaiting = $('dock-waiting');
    const dockPlaying = $('dock-playing');

    if (room.phase !== 'playing') {
      appState.raiseOpen = false;
      dockPlaying.classList.add('hidden');
      dockWaiting.classList.remove('hidden');

      const buttons = [];
      const occupied = room.seats.filter(Boolean);
      const hasEmptySeat = occupied.length < room.config.maxPlayers;
      const needRebuy = mySeat && mySeat.chips < room.config.ante;

      if (room.canShowHand) {
        buttons.push(`
          <button class="dock-btn purple" data-cmd="show_hand">
            🃏 亮牌炫耀
            <small>公开本局手牌</small>
          </button>
        `);
      }

      if (needRebuy) {
        buttons.push(`
          <button class="dock-btn gold" data-cmd="rebuy">
            💰 免费补筹码
            <small>补足至 ${room.config.initialChips}</small>
          </button>
        `);
      }

      if (isHost) {
        if (hasEmptySeat) {
          buttons.push(`
            <button class="dock-btn blue" data-cmd="add_bot">
              🤖 + 机器人
              <small>凑桌陪玩</small>
            </button>
          `);
        }
        buttons.push(`
          <button class="dock-btn" data-cmd="open_invite">
            📤 邀请好友
            <small>房号 ${room.roomId}</small>
          </button>
        `);

        const eligibleCount = occupied.filter(
          (s) => s.isBot || (s.online && s.ready && s.chips >= room.config.ante)
        ).length;
        const canStart = eligibleCount >= 2;
        buttons.push(`
          <button class="dock-btn gold" data-cmd="start_game" ${canStart ? '' : 'disabled'}>
            ${room.handNumber > 0 ? '🔥 再来一局' : '🚀 开始游戏'}
            <small>${canStart ? `${eligibleCount} 人就绪` : '需至少 2 人'}</small>
          </button>
        `);
      } else if (mySeat) {
        buttons.push(`
          <button class="dock-btn" data-cmd="open_invite">
            📤 邀请好友
            <small>房号 ${room.roomId}</small>
          </button>
        `);
        if (!needRebuy) {
          buttons.push(`
            <button class="dock-btn ${mySeat.ready ? '' : 'emerald'}" data-cmd="toggle_ready">
              ${mySeat.ready ? '✅ 已准备' : '✋ 准备开局'}
              <small>${mySeat.ready ? '等待房主开始' : '点击准备'}</small>
            </button>
          `);
        }
      }

      dockWaiting.innerHTML = buttons.join('');
      return;
    }

    dockWaiting.classList.add('hidden');
    dockPlaying.classList.remove('hidden');

    const act = room.myActions;
    const raiseDrawer = $('raise-drawer');
    const actionRow = $('action-row');

    if (!act) {
      raiseDrawer.classList.add('hidden');
      const statusText =
        mySeat?.status === 'folded'
          ? '本局已弃牌，正在观战...'
          : mySeat?.status === 'lost'
            ? '比牌淘汰，等待本局结算...'
            : '正在观战，下一局自动上桌！';
      actionRow.style.gridTemplateColumns = '1fr';
      actionRow.innerHTML = `<button class="dock-btn" disabled>${statusText}</button>`;
      return;
    }

    actionRow.style.gridTemplateColumns = 'repeat(5, 1fr)';

    if (appState.raiseOpen && act.canRaise && act.raiseOptions.length > 0) {
      raiseDrawer.classList.remove('hidden');
      raiseDrawer.innerHTML = act.raiseOptions
        .map(
          (opt) => `
          <button class="raise-chip-btn" data-raise-stake="${opt.stake}">+${opt.cost}</button>
        `
        )
        .join('');
    } else {
      appState.raiseOpen = false;
      raiseDrawer.classList.add('hidden');
    }

    const lookLabel = act.canLook ? '搓牌' : '已看';
    const lookSub = act.canLook ? '逐张翻看' : '双倍注';

    const compareSub = act.canCompare
      ? `🪙${act.compareCost}`
      : room.round < act.compareUnlockRound
        ? `第${act.compareUnlockRound}轮`
        : '不可用';

    let callBtnHtml;
    if (act.canAllIn) {
      callBtnHtml = `
        <button class="dock-btn allin" data-action="allin">
          孤注一掷
          <small>全押 ${act.allInAmount}</small>
        </button>
      `;
    } else {
      const callTitle = mySeat?.hasSeen ? '跟注' : '闷跟';
      callBtnHtml = `
        <button class="dock-btn emerald" data-action="call" ${act.canCall ? '' : 'disabled'}>
          ${callTitle}
          <small>🪙${act.callCost}</small>
        </button>
      `;
    }

    actionRow.innerHTML = `
      <button class="dock-btn red" data-action="fold" ${act.canFold ? '' : 'disabled'}>
        弃牌
        <small>认输</small>
      </button>
      <button class="dock-btn blue" data-action="look" ${act.canLook ? '' : 'disabled'}>
        ${lookLabel}
        <small>${lookSub}</small>
      </button>
      <button class="dock-btn amber" data-action="compare" ${act.canCompare ? '' : 'disabled'}>
        比牌
        <small>${compareSub}</small>
      </button>
      <button class="dock-btn purple" data-action="toggle_raise" ${act.canRaise ? '' : 'disabled'}>
        加注
        <small>${act.canRaise ? (appState.raiseOpen ? '收起' : '选注额') : '已封顶'}</small>
      </button>
      ${callBtnHtml}
    `;
  }

  // ==================== COUNTDOWN RING LOOP ====================
  function updateCountdownVisuals() {
    const room = appState.room;
    if (!room || room.phase !== 'playing' || appState.turnLocalDeadline <= 0) {
      const sqTimer = $('squeeze-turn-timer');
      if (sqTimer) sqTimer.classList.add('hidden');
      return;
    }

    const totalMs = (room.turnSeconds || 25) * 1000;
    const remMs = Math.max(0, appState.turnLocalDeadline - Date.now());
    const sec = Math.ceil(remMs / 1000);
    const ratio = Math.max(0, Math.min(1, remMs / totalMs));

    const selfSecEl = $('self-turn-sec');
    if (selfSecEl) {
      selfSecEl.textContent = `${sec}s`;
      selfSecEl.classList.toggle('urgent', sec <= 5);
      if (sec <= 5 && sec > 0 && sec !== appState.lastTickSecond) {
        appState.lastTickSecond = sec;
        SoundFX.playTick();
      }
    }

    // Mirror countdown inside 搓牌 overlay when it's your turn!
    const sqTimer = $('squeeze-turn-timer');
    if (sqTimer) {
      const isMyTurn = room.mySeatIndex >= 0 && room.turnSeatIndex === room.mySeatIndex;
      sqTimer.classList.toggle('hidden', !isMyTurn);
      if (isMyTurn) {
        sqTimer.textContent = `你的回合 ${sec}s`;
        sqTimer.classList.toggle('urgent', sec <= 5);
      }
    }

    const ring = document.querySelector('[data-turn-ring="1"]');
    if (ring) {
      const circ = 106.8;
      ring.style.strokeDashoffset = String(circ * (1 - ratio));
      ring.classList.toggle('urgent', sec <= 5);
    }
  }

  setInterval(updateCountdownVisuals, 200);

  // ==================== CHIPS, CALLOUTS, SPARKLES & PK FX ====================
  function getSeatCenterInStage(seatIndex) {
    const stage = $('fx-layer');
    const sourceEl = document.querySelector(`[data-seat-index="${seatIndex}"]`);
    if (!stage || !sourceEl) return null;
    const stageRect = stage.getBoundingClientRect();
    const srcRect = sourceEl.getBoundingClientRect();
    return {
      x: srcRect.left + srcRect.width / 2 - stageRect.left,
      y: srcRect.top + srcRect.height / 2 - stageRect.top,
    };
  }

  function spawnFlyingChipsFromSeat(seatIndex, amount, color = 'gold', count = 2) {
    const stage = $('fx-layer');
    const potBox = $('pot-box');
    const start = getSeatCenterInStage(seatIndex);
    if (!stage || !potBox || !start) return;

    const stageRect = stage.getBoundingClientRect();
    const dstRect = potBox.getBoundingClientRect();
    const baseEndX = dstRect.left + dstRect.width / 2 - stageRect.left - 12;
    const baseEndY = dstRect.top + dstRect.height / 2 - stageRect.top - 12;

    for (let i = 0; i < count; i++) {
      setTimeout(() => {
        const chip = document.createElement('div');
        chip.className = `flying-chip ${color === 'red' ? 'chip-red' : color === 'purple' ? 'chip-purple' : ''}`;
        chip.textContent = i === 0 ? (amount > 999 ? 'K' : String(amount || '')) : '★';
        const sx = start.x - 12 + (Math.random() - 0.5) * 14;
        const sy = start.y - 12 + (Math.random() - 0.5) * 10;
        const ex = baseEndX + (Math.random() - 0.5) * 20;
        const ey = baseEndY + (Math.random() - 0.5) * 12;
        chip.style.transform = `translate(${sx}px, ${sy}px) scale(0.8)`;
        stage.appendChild(chip);

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            chip.style.transform = `translate(${ex}px, ${ey}px) scale(1.05) rotate(${180 + i * 90}deg)`;
            chip.style.opacity = '0.2';
          });
        });

        setTimeout(() => chip.remove(), 520);
      }, i * 55);
    }
  }

  function spawnPotSweepToWinners(winners) {
    const stage = $('fx-layer');
    const potBox = $('pot-box');
    const room = appState.room;
    if (!stage || !potBox || !room || !Array.isArray(winners)) return;

    const stageRect = stage.getBoundingClientRect();
    const potRect = potBox.getBoundingClientRect();
    const startX = potRect.left + potRect.width / 2 - stageRect.left - 12;
    const startY = potRect.top + potRect.height / 2 - stageRect.top - 12;

    SoundFX.playPotSweep();

    winners.forEach((w) => {
      const seat = room.seats.find((s) => s && s.playerId === w.playerId);
      if (!seat) return;
      const dst = getSeatCenterInStage(seat.seatIndex);
      if (!dst) return;

      for (let i = 0; i < 7; i++) {
        setTimeout(() => {
          const chip = document.createElement('div');
          chip.className = `flying-chip ${i % 3 === 0 ? 'chip-red' : ''}`;
          chip.textContent = '🪙';
          chip.style.transform = `translate(${startX + (Math.random() - 0.5) * 22}px, ${startY + (Math.random() - 0.5) * 14}px) scale(0.95)`;
          stage.appendChild(chip);

          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              chip.style.transform = `translate(${dst.x - 12 + (Math.random() - 0.5) * 18}px, ${dst.y - 12 + (Math.random() - 0.5) * 12}px) scale(0.75) rotate(${240 + i * 40}deg)`;
              chip.style.opacity = '0.15';
            });
          });
          setTimeout(() => chip.remove(), 540);
        }, i * 52);
      }

      setTimeout(() => {
        spawnSeatCallout(seat.seatIndex, `+${w.amount}`, 'gain');
      }, 280);
    });
  }

  function spawnFoldToss(seatIndex) {
    const stage = $('fx-layer');
    const potBox = $('pot-box');
    const start = getSeatCenterInStage(seatIndex);
    if (!stage || !potBox || !start) return;

    const stageRect = stage.getBoundingClientRect();
    const potRect = potBox.getBoundingClientRect();
    const endX = potRect.left + potRect.width / 2 - stageRect.left - 15;
    const endY = potRect.top + potRect.height / 2 - stageRect.top - 22;

    const card = document.createElement('div');
    card.className = 'flying-deal-card';
    card.style.opacity = '0.75';
    card.style.filter = 'grayscale(0.7)';
    card.style.transform = `translate(${start.x - 17}px, ${start.y - 24}px) scale(0.9)`;
    stage.appendChild(card);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        card.style.transform = `translate(${endX}px, ${endY}px) scale(0.45) rotate(130deg)`;
        card.style.opacity = '0';
      });
    });
    setTimeout(() => card.remove(), 380);
  }

  function spawnSeatCallout(seatIndex, text, kind = 'call') {
    const stage = $('fx-layer');
    const pos = getSeatCenterInStage(seatIndex);
    if (!stage || !pos) return;

    const el = document.createElement('div');
    el.className = `action-callout ${kind}`;
    el.textContent = text;
    el.style.left = `${pos.x}px`;
    el.style.top = `${Math.max(24, pos.y - 34)}px`;
    stage.appendChild(el);
    setTimeout(() => el.remove(), 1100);
  }

  function spawnSparkleBurst(pctX = 50, pctY = 42, count = 18) {
    const stage = $('fx-layer');
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const ox = (rect.width * pctX) / 100;
    const oy = (rect.height * pctY) / 100;
    const colors = ['#fde047', '#f59e0b', '#fb7185', '#34d399', '#fff7cc'];

    for (let i = 0; i < count; i++) {
      const p = document.createElement('div');
      p.className = 'gold-sparkle';
      p.style.background = colors[i % colors.length];
      p.style.left = `${ox}px`;
      p.style.top = `${oy}px`;
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const radius = 55 + Math.random() * 105;
      const dx = Math.cos(angle) * radius;
      const dy = Math.sin(angle) * radius - 20;
      p.style.transform = 'translate(0, 0) scale(1)';
      stage.appendChild(p);

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          p.style.transform = `translate(${dx}px, ${dy}px) rotate(${180 + Math.random() * 360}deg) scale(0.3)`;
          p.style.opacity = '0';
        });
      });
      setTimeout(() => p.remove(), 900);
    }
  }

  function clearPKOverlay() {
    for (const t of appState.pkTimers) {
      clearTimeout(t);
    }
    appState.pkTimers = [];
    $('pk-overlay').classList.add('hidden');
  }

  function showPKAnimation(data) {
    clearPKOverlay();
    const overlay = $('pk-overlay');
    const stage = overlay.querySelector('.pk-stage');
    const leftWin = data.winnerId === data.initiatorId;

    $('pk-banner-top').textContent = data.isAllIn
      ? '🔥 孤注一掷 · 终极对决'
      : '⚔️ 狭路相逢 · 比牌见分晓';

    const crackSvg = `
      <svg class="pk-crack-svg" viewBox="0 0 140 180" preserveAspectRatio="none">
        <path d="M22 8 L64 62 L44 82 L88 128 L66 174 M72 18 L54 58 L98 92 L126 150"
              stroke="#fb7185" stroke-width="3.5" fill="none" stroke-linecap="round" opacity="0.9"/>
      </svg>
    `;

    // Stage 1: Dramatic slide-in before outcome reveals
    $('pk-left').className = 'pk-fighter pk-left enter-slide';
    $('pk-left').innerHTML = `
      <div class="pk-avatar">${escapeHtml(data.initiatorAvatar || '😎')}</div>
      <div class="pk-name">${escapeHtml(data.initiatorName || '')}</div>
      <div class="pk-mini-cards">${CardUI.renderHandHTML(null, { mini: true })}</div>
      <div class="pk-result-tag">${leftWin ? '👑 胜出' : '💥 淘汰'}</div>
    `;

    $('pk-right').className = 'pk-fighter pk-right enter-slide';
    $('pk-right').innerHTML = `
      <div class="pk-avatar">${escapeHtml(data.targetAvatar || '😎')}</div>
      <div class="pk-name">${escapeHtml(data.targetName || '')}</div>
      <div class="pk-mini-cards">${CardUI.renderHandHTML(null, { mini: true })}</div>
      <div class="pk-result-tag">${!leftWin ? '👑 胜出' : '💥 淘汰'}</div>
    `;

    $('pk-subtitle').textContent = '⚡ 双方亮刃比拼中...';
    stage.classList.remove('clash-shake');
    overlay.classList.remove('hidden');

    // Stage 2: Impact clash shake + sparks
    const tImpact = setTimeout(() => {
      stage.classList.add('clash-shake');
      spawnSparkleBurst(50, 48, 20);
    }, 390);

    // Stage 3: Outcome verdict stamp + loser crack!
    const tVerdict = setTimeout(() => {
      $('pk-left').className = `pk-fighter pk-left ${leftWin ? 'pk-win' : 'pk-lose'}`;
      $('pk-right').className = `pk-fighter pk-right ${!leftWin ? 'pk-win' : 'pk-lose'}`;
      if (!leftWin) $('pk-left').insertAdjacentHTML('beforeend', crackSvg);
      else $('pk-right').insertAdjacentHTML('beforeend', crackSvg);

      let sub = `${leftWin ? data.initiatorName : data.targetName} 技高一筹！`;
      if (data.special235Win) {
        sub = '🔥 惊天逆转！特殊 235 绝杀豹子！';
      } else if (data.isTieLoss) {
        sub = '⚖️ 双方点数相同 · 主动比牌方判负';
      }
      $('pk-subtitle').textContent = sub;
    }, 760);

    const tEnd = setTimeout(() => {
      clearPKOverlay();
    }, 1820);

    appState.pkTimers.push(tImpact, tVerdict, tEnd);
  }

  function showBubble(playerId, text, isEmote = false) {
    appState.bubbles.set(playerId, {
      text,
      isEmote,
      expiresAt: Date.now() + 3400,
    });
    renderRoom();
    setTimeout(() => {
      const b = appState.bubbles.get(playerId);
      if (b && Date.now() >= b.expiresAt - 50) {
        appState.bubbles.delete(playerId);
        if (appState.view === 'room') renderRoom();
      }
    }, 3500);
  }

  // ==================== HISTORY / SCOREBOARD ====================
  function renderHistoryModal() {
    const room = appState.room;
    if (!room) return;

    const seated = room.seats
      .filter(Boolean)
      .slice()
      .sort((a, b) => b.netProfit - a.netProfit);

    $('scoreboard-list').innerHTML = seated
      .map((s, idx) => {
        const net = s.netProfit;
        const netClass = net > 0 ? 'net-pos' : net < 0 ? 'net-neg' : 'net-zero';
        const netStr = net > 0 ? `+${net}` : String(net);
        return `
          <div class="score-row">
            <div class="score-player">
              <span>${idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}.`}</span>
              <span>${escapeHtml(s.avatar)} ${escapeHtml(s.nickname)}${s.isBot ? ' (AI)' : ''}</span>
            </div>
            <div class="score-nums">
              <div>🪙 ${s.chips}</div>
              <small class="${netClass}">盈亏 ${netStr}</small>
            </div>
          </div>
        `;
      })
      .join('');

    const hist = room.history || [];
    if (hist.length === 0) {
      $('hand-history-list').innerHTML = '<div class="empty-state">暂无已完成牌局</div>';
    } else {
      $('hand-history-list').innerHTML = hist
        .map((h) => {
          const winners = (h.winners || []).map((w) => `${w.nickname}(${w.handName || '胜'})`).join('、');
          return `
            <div class="history-row">
              <div class="history-top">
                <span>第 ${h.handNumber} 局 · 底池 ${h.pot}</span>
                <span>${escapeHtml(h.reasonText)}</span>
              </div>
              <div class="history-sub">胜者：${escapeHtml(winners)}</div>
            </div>
          `;
        })
        .join('');
    }
  }

  function renderChatPopover() {
    const room = appState.room;
    if (!room) return;
    $('chat-emoji-grid').innerHTML = (room.quickEmojis || [])
      .map((em) => `<button class="emoji-btn" data-send-emoji="${em}">${em}</button>`)
      .join('');
    $('chat-phrase-list').innerHTML = (room.quickChats || [])
      .map((ph) => `<button class="phrase-btn" data-send-phrase="${escapeHtml(ph)}">${escapeHtml(ph)}</button>`)
      .join('');
  }

  function openConfigModal(mode) {
    appState.configMode = mode;
    const isEdit = mode === 'edit' && appState.room;
    $('config-modal-title').textContent = isEdit ? '修改房间规则' : '创建炸金花房间';
    $('btn-submit-config').textContent = isEdit ? '保存房间规则' : '确认创建房间';
    $('cfg-bots-wrap').classList.toggle('hidden', isEdit);

    if (isEdit) {
      const c = appState.room.config;
      $('cfg-name').value = c.name;
      $('cfg-max-players').value = String(c.maxPlayers);
      $('cfg-initial-chips').value = String(c.initialChips);
      $('cfg-ante').value = String(c.ante);
      const mult = Math.max(5, Math.round(c.maxSingleBet / Math.max(1, c.ante)));
      $('cfg-cap-mult').value = ['5', '10', '20'].includes(String(mult)) ? String(mult) : '10';
      $('cfg-max-rounds').value = String(c.maxRounds);
      $('cfg-min-compare').value = String(c.minCompareRound);
      $('cfg-turn-sec').value = String(c.turnSeconds);
      $('cfg-235').checked = Boolean(c.special235BeatsBaozi);
      $('cfg-public').checked = Boolean(c.isPublic);
    }

    openModal('modal-room-config');
  }

  function requestLookWithSqueeze() {
    const mySeat = appState.room?.seats?.[appState.room.mySeatIndex];
    if (!mySeat || mySeat.hasSeen || appState.room?.phase !== 'playing') return;
    appState.pendingSqueezeOnLook = true;
    GameClient.send({ type: 'action', action: 'look' });
  }

  // ==================== NETWORK EVENTS ====================
  GameClient.on('status', (st) => {
    const badge = $('conn-badge');
    const txt = $('conn-text');
    badge.className = `conn-badge ${st}`;
    txt.textContent = st === 'connected' ? '已连接' : st === 'connecting' ? '连接中' : '重连中';
  });

  GameClient.on('auth_ok', (msg) => {
    renderProfileUI();
    if (!msg.currentRoomId && appState.pendingRoomFromUrl) {
      const target = appState.pendingRoomFromUrl;
      appState.pendingRoomFromUrl = null;
      GameClient.send({ type: 'join_room', roomId: target });
    }
  });

  GameClient.on('lobby_rooms', (msg) => {
    appState.lobbyRooms = msg.rooms || [];
    renderLobbyRooms();
  });

  GameClient.on('room_state', (msg) => {
    const firstEnter = appState.view !== 'room' || appState.room?.roomId !== msg.state.roomId;
    appState.room = msg.state;
    if (firstEnter) {
      appState.revealedCardKeys.clear();
      appState.bubbles.clear();
      appState.lastPot = msg.state.pot || 0;
      cancelDealAnimation();
      closeSqueezeOverlay(true);
      switchView('room');
      updateUrlRoomParam(msg.state.roomId);
      renderChatPopover();
    }

    // Trigger interactive 搓牌 overlay as soon as server returns our cards!
    const mySeat = msg.state.seats[msg.state.mySeatIndex];
    if (
      appState.pendingSqueezeOnLook &&
      msg.state.phase === 'playing' &&
      mySeat?.hasSeen &&
      Array.isArray(mySeat.cards) &&
      mySeat.cards.length === 3
    ) {
      appState.pendingSqueezeOnLook = false;
      openSqueezeOverlay(mySeat);
    }

    renderRoom();
  });

  GameClient.on('left_room', (msg) => {
    if (msg.reason === 'kicked') {
      showToast('您已被房主请出房间', true);
    } else if (msg.reason === 'timeout') {
      showToast('断线超时，已返回大厅');
    }
    switchView('lobby');
  });

  GameClient.on('error', (msg) => {
    appState.pendingSqueezeOnLook = false;
    showToast(msg.message || '操作失败', true);
  });

  GameClient.on('kicked_session', (msg) => {
    showToast(msg.message || '账号在其他窗口登录', true, 5000);
  });

  GameClient.on('room_event', (msg) => {
    const { event, data } = msg;
    const myId = GameClient.profile.playerId;

    if (event === 'hand_started') {
      appState.revealedCardKeys.clear();
      appState.raiseOpen = false;
      appState.compareSelectMode = false;
      appState.pendingSqueezeOnLook = false;
      closeSqueezeOverlay(true);
      // Defer 30ms so room_state updates seats before launching flying deal cards
      setTimeout(() => startDealAnimation(data), 30);
      return;
    }

    if (event === 'player_action') {
      if (data.action === 'look') {
        SoundFX.playFlip();
        if (data.playerId !== myId) {
          spawnSeatCallout(data.seatIndex, '👁️ 看牌', 'look');
        }
      } else if (data.action === 'call') {
        SoundFX.playChip();
        spawnFlyingChipsFromSeat(data.seatIndex, data.amount, 'gold', 2);
        spawnSeatCallout(data.seatIndex, data.label || `跟注 ${data.amount}`, 'call');
      } else if (data.action === 'raise') {
        SoundFX.playRaise();
        pulseTableRim('gold');
        spawnFlyingChipsFromSeat(data.seatIndex, data.amount, 'purple', 3);
        spawnSeatCallout(data.seatIndex, `🔥 ${data.label || `加注 ${data.amount}`}`, 'raise');
      } else if (data.action === 'allin') {
        SoundFX.playAllIn();
        pulseTableRim('crimson');
        flashTableBanner(`🔥 孤注一掷！全押 ${data.amount} 筹码！`);
        spawnFlyingChipsFromSeat(data.seatIndex, data.amount, 'red', 5);
        spawnSeatCallout(data.seatIndex, '⚡ ALL IN!', 'allin');
      } else if (data.action === 'fold') {
        SoundFX.playFold();
        spawnFoldToss(data.seatIndex);
        spawnSeatCallout(data.seatIndex, '弃牌', 'fold');
      }
      return;
    }

    if (event === 'compare_result') {
      SoundFX.playCompare();
      pulseTableRim('crimson');
      showPKAnimation(data);
      return;
    }

    if (event === 'hand_ended') {
      closeSqueezeOverlay(true);
      const iWon = (data.winners || []).some((w) => w.playerId === myId);
      const topType = Math.max(0, ...(data.winners || []).map((w) => w.handType || 0));

      spawnPotSweepToWinners(data.winners || []);

      if (data.special235Win || topType >= 5) {
        SoundFX.playSpecialWin();
        spawnSparkleBurst(50, 42, 30);
        pulseTableRim('gold');
      } else if (iWon) {
        SoundFX.playWin();
        spawnSparkleBurst(50, 44, 20);
        pulseTableRim('gold');
      } else {
        SoundFX.playLose();
      }
      return;
    }

    if (event === 'hand_shown') {
      SoundFX.playFlip();
      showToast(`${data.nickname} 亮出了手牌：${data.handName}`);
      return;
    }

    if (event === 'round_advanced') {
      if (data.compareUnlocked && data.round === (appState.room?.config?.minCompareRound || 1) + 1) {
        showToast(`进入第 ${data.round} 轮，已解锁「比牌」！`);
      }
      return;
    }

    if (event === 'system_notice' && data?.text) {
      showToast(data.text, false, 2000);
      return;
    }

    if (event === 'chat' && data?.playerId) {
      showBubble(data.playerId, data.text, false);
      return;
    }

    if (event === 'emote' && data?.playerId) {
      SoundFX.playClick();
      showBubble(data.playerId, data.emoji, true);
    }
  });

  // ==================== UI EVENT BINDINGS ====================
  function bindEvents() {
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    const onToggleSound = () => {
      SoundFX.toggleMute();
      updateSoundButtons();
      showToast(SoundFX.muted ? '已静音' : '音效已开启', false, 1200);
    };
    $('btn-lobby-sound').addEventListener('click', onToggleSound);
    $('btn-room-sound').addEventListener('click', onToggleSound);

    const onOpenRules = () => {
      SoundFX.playClick();
      openModal('modal-rules');
    };
    $('btn-lobby-rules').addEventListener('click', onOpenRules);
    $('btn-room-rules').addEventListener('click', onOpenRules);

    $('btn-pick-avatar').addEventListener('click', () => {
      SoundFX.playClick();
      renderAvatarPicker();
      openModal('modal-avatar');
    });
    $('avatar-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-avatar]');
      if (!btn) return;
      SoundFX.playClick();
      const avatar = btn.dataset.avatar;
      GameClient.saveProfile({ avatar });
      renderProfileUI();
      GameClient.send({ type: 'update_profile', avatar });
      closeModal('modal-avatar');
    });

    const saveNickname = () => {
      const name = $('input-nickname').value.trim().slice(0, 14);
      if (!name) {
        showToast('请输入有效昵称', true);
        return;
      }
      GameClient.saveProfile({ nickname: name });
      GameClient.send({ type: 'update_profile', nickname: name });
      showToast('昵称已更新');
    };
    $('btn-save-profile').addEventListener('click', saveNickname);
    $('input-nickname').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveNickname();
    });

    $('btn-open-create').addEventListener('click', () => {
      SoundFX.playClick();
      openConfigModal('create');
    });

    $('btn-quick-solo').addEventListener('click', () => {
      SoundFX.playClick();
      GameClient.send({
        type: 'create_room',
        initialBots: 2,
        config: {
          name: `${GameClient.profile.nickname}的牌桌`,
          isPublic: true,
          maxPlayers: 6,
          initialChips: 1000,
          ante: 10,
          maxSingleBet: 100,
          maxRounds: 15,
          minCompareRound: 1,
          special235BeatsBaozi: true,
          turnSeconds: 25,
        },
      });
    });

    const doJoinByInput = () => {
      const roomId = $('input-room-id').value.trim();
      if (!roomId) {
        showToast('请输入 6 位房间号', true);
        return;
      }
      SoundFX.playClick();
      GameClient.send({ type: 'join_room', roomId });
    };
    $('btn-join-room').addEventListener('click', doJoinByInput);
    $('input-room-id').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doJoinByInput();
    });

    $('btn-lan-qr').addEventListener('click', () => {
      SoundFX.playClick();
      openInviteModal(null);
    });

    $('btn-refresh-rooms').addEventListener('click', () => {
      SoundFX.playClick();
      GameClient.send({ type: 'list_rooms' });
    });
    $('lobby-room-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-join-room]');
      if (!btn) return;
      SoundFX.playClick();
      GameClient.send({ type: 'join_room', roomId: btn.dataset.joinRoom });
    });

    $('form-room-config').addEventListener('submit', (e) => {
      e.preventDefault();
      SoundFX.playClick();
      const ante = Number($('cfg-ante').value);
      const capMult = Number($('cfg-cap-mult').value);
      const config = {
        name: $('cfg-name').value.trim() || '经典炸金花房',
        maxPlayers: Number($('cfg-max-players').value),
        initialChips: Number($('cfg-initial-chips').value),
        ante,
        maxSingleBet: ante * capMult,
        maxRounds: Number($('cfg-max-rounds').value),
        minCompareRound: Number($('cfg-min-compare').value),
        turnSeconds: Number($('cfg-turn-sec').value),
        special235BeatsBaozi: $('cfg-235').checked,
        isPublic: $('cfg-public').checked,
      };

      if (appState.configMode === 'edit') {
        GameClient.send({ type: 'update_config', config });
      } else {
        const initialBots = Number($('cfg-initial-bots').value);
        GameClient.send({ type: 'create_room', config, initialBots });
      }
      closeModal('modal-room-config');
    });

    $('btn-leave-room').addEventListener('click', () => {
      SoundFX.playClick();
      const room = appState.room;
      const mySeat = room?.seats?.[room.mySeatIndex];
      if (room?.phase === 'playing' && mySeat?.status === 'active') {
        if (!confirm('当前对局正在进行中，离开将自动弃牌，确定离开吗？')) return;
      }
      GameClient.send({ type: 'leave_room' });
    });

    const onOpenRoomInvite = () => {
      SoundFX.playClick();
      if (appState.room) openInviteModal(appState.room.roomId);
    };
    $('btn-room-invite').addEventListener('click', onOpenRoomInvite);
    $('btn-room-invite-pill').addEventListener('click', onOpenRoomInvite);

    $('btn-room-settings').addEventListener('click', () => {
      SoundFX.playClick();
      openConfigModal('edit');
    });

    $('btn-room-history').addEventListener('click', () => {
      SoundFX.playClick();
      renderHistoryModal();
      openModal('modal-history');
    });

    $('btn-copy-link').addEventListener('click', () => {
      const url = $('invite-url-display').dataset.url || $('invite-url-display').textContent;
      copyText(url, '邀请链接已复制，发给好友即可直接进入！');
    });
    $('btn-copy-code').addEventListener('click', () => {
      const code = $('invite-room-code').textContent;
      copyText(code, `房间号 ${code} 已复制`);
    });

    $('opponents-layer').addEventListener('click', (e) => {
      const kickBtn = e.target.closest('[data-kick-id]');
      if (kickBtn) {
        e.stopPropagation();
        SoundFX.playClick();
        GameClient.send({ type: 'remove_seat', targetPlayerId: kickBtn.dataset.kickId });
        return;
      }

      const addBotBtn = e.target.closest('[data-quick-add-bot]');
      if (addBotBtn) {
        SoundFX.playClick();
        GameClient.send({ type: 'add_bot' });
        return;
      }

      const targetEl = e.target.closest('[data-compare-target]');
      if (targetEl && appState.compareSelectMode) {
        SoundFX.playClick();
        appState.compareSelectMode = false;
        GameClient.send({
          type: 'action',
          action: 'compare',
          targetId: targetEl.dataset.compareTarget,
        });
        renderRoom();
      }
    });

    // Self cards direct tap opens 搓牌!
    $('self-area').addEventListener('click', (e) => {
      const tapLook = e.target.closest('[data-tap-look]');
      if (tapLook) {
        requestLookWithSqueeze();
      }
    });

    $('btn-cancel-compare').addEventListener('click', () => {
      SoundFX.playClick();
      appState.compareSelectMode = false;
      renderRoom();
    });

    $('dock-waiting').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cmd]');
      if (!btn || btn.disabled) return;
      SoundFX.playClick();
      const cmd = btn.dataset.cmd;
      if (cmd === 'start_game') {
        GameClient.send({ type: 'start_game' });
      } else if (cmd === 'add_bot') {
        GameClient.send({ type: 'add_bot' });
      } else if (cmd === 'rebuy') {
        GameClient.send({ type: 'rebuy' });
      } else if (cmd === 'show_hand') {
        GameClient.send({ type: 'show_hand' });
      } else if (cmd === 'open_invite') {
        if (appState.room) openInviteModal(appState.room.roomId);
      } else if (cmd === 'toggle_ready') {
        const mySeat = appState.room?.seats?.[appState.room.mySeatIndex];
        GameClient.send({ type: 'set_ready', ready: !mySeat?.ready });
      }
    });

    $('action-row').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;

      if (action === 'look') {
        requestLookWithSqueeze();
        return;
      }

      if (action === 'toggle_raise') {
        SoundFX.playClick();
        appState.raiseOpen = !appState.raiseOpen;
        appState.compareSelectMode = false;
        renderRoom();
        return;
      }

      if (action === 'compare') {
        SoundFX.playClick();
        const targets = appState.room?.myActions?.compareTargets || [];
        if (targets.length === 1) {
          GameClient.send({ type: 'action', action: 'compare', targetId: targets[0].playerId });
        } else if (targets.length > 1) {
          appState.raiseOpen = false;
          appState.compareSelectMode = true;
          renderRoom();
        }
        return;
      }

      appState.raiseOpen = false;
      appState.compareSelectMode = false;
      GameClient.send({ type: 'action', action });
    });

    $('raise-drawer').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-raise-stake]');
      if (!btn) return;
      const stake = Number(btn.dataset.raiseStake);
      appState.raiseOpen = false;
      GameClient.send({ type: 'action', action: 'raise', stake });
    });

    $('btn-toggle-chat').addEventListener('click', () => {
      SoundFX.playClick();
      $('chat-popover').classList.toggle('hidden');
    });
    $('btn-close-chat').addEventListener('click', () => {
      $('chat-popover').classList.add('hidden');
    });
    $('chat-emoji-grid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-send-emoji]');
      if (!btn) return;
      GameClient.send({ type: 'chat', emoji: btn.dataset.sendEmoji });
      $('chat-popover').classList.add('hidden');
    });
    $('chat-phrase-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-send-phrase]');
      if (!btn) return;
      GameClient.send({ type: 'chat', text: btn.dataset.sendPhrase });
      $('chat-popover').classList.add('hidden');
    });
    $('chat-custom-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('input-chat-text');
      const text = input.value.trim();
      if (!text) return;
      GameClient.send({ type: 'chat', text });
      input.value = '';
      $('chat-popover').classList.add('hidden');
    });

    initSqueezeGestures();
  }

  // ==================== BOOTSTRAP ====================
  function init() {
    const params = new URLSearchParams(location.search);
    const roomFromUrl = params.get('room');
    if (roomFromUrl) {
      appState.pendingRoomFromUrl = roomFromUrl.trim();
    }

    updateSoundButtons();
    renderProfileUI();
    renderRulesModalContent();
    bindEvents();
    loadServerInfo();
    GameClient.connect();
  }

  init();
})();
