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
    revealedCardKeys: new Set(),
    bubbles: new Map(), // playerId -> { text, isEmote, expiresAt }
    pkTimer: null,
  };

  // DOM refs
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
      // fallback below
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

  // ==================== RULES GUIDE CONTENT ====================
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

    // Top HUD
    $('hud-room-id').textContent = room.roomId;
    $('btn-room-settings').classList.toggle('hidden', !isHost || room.phase === 'playing');

    // Center Pot & Rules
    const cfg = room.config;
    $('table-rule-tags').textContent =
      `底注 ${cfg.ante} · 封顶 ${cfg.maxSingleBet}${cfg.special235BeatsBaozi ? ' · 235吃豹子' : ''}`;
    $('pot-amount').textContent = String(room.pot || 0);

    if (room.phase === 'playing') {
      $('round-info').textContent = `第 ${room.round}/${cfg.maxRounds} 轮 · 闷注 ${room.currentStake} / 看牌 ${room.currentStake * 2}`;
    } else if (room.phase === 'showdown') {
      $('round-info').textContent = `第 ${room.handNumber} 局结算中...`;
    } else {
      const occupied = room.seats.filter(Boolean).length;
      $('round-info').textContent = `等待开局 · 已入座 ${occupied}/${cfg.maxPlayers} 人`;
    }

    // Compare mode auto-exit if no longer my turn or invalid
    if (appState.compareSelectMode && (!room.myActions || !room.myActions.canCompare)) {
      appState.compareSelectMode = false;
    }
    $('compare-hint-bar').classList.toggle('hidden', !appState.compareSelectMode);

    // Map relative seats (clockwise from self)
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

        const cardsHtml = seat.hasCards
          ? `
            <div class="opp-cards-wrap">
              ${CardUI.renderHandHTML(seat.cards, { mini: true, dim: dimCards, animateFlip: shouldAnimateFlip })}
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
        room.phase === 'playing' && mySeat.status === 'active' && !mySeat.hasSeen && mySeat.hasCards;
      const dimSelfCards = mySeat.status === 'folded' || mySeat.status === 'lost';
      const selfRevealKey = `${room.handNumber}:${mySeat.playerId}`;
      const selfHasVisible = Array.isArray(mySeat.cards) && mySeat.cards.length === 3;
      if (selfHasVisible) nextRevealedKeys.add(selfRevealKey);
      const shouldAnimateSelfFlip = selfHasVisible && !appState.revealedCardKeys.has(selfRevealKey);

      const selfCardsHtml = mySeat.hasCards
        ? `
          <div class="self-cards-zone ${canTapToPeek ? 'self-cards-clickable' : ''}" ${canTapToPeek ? 'data-tap-look="1"' : ''}>
            ${CardUI.renderHandHTML(mySeat.cards, {
              mini: false,
              dim: dimSelfCards,
              animateFlip: shouldAnimateSelfFlip,
            })}
            ${canTapToPeek ? '<div class="peek-overlay-pill">👁️ 点击看牌</div>' : ''}
            ${
              mySeat.handName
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

    // Render Bottom Control Dock
    renderControlDock(room, mySeat, isHost);

    // Sync local countdown timer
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

    // Playing phase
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

    const lookLabel = act.canLook ? '看牌' : '已看';
    const lookSub = act.canLook ? '翻开手牌' : '双倍注';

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
    if (!room || room.phase !== 'playing' || appState.turnLocalDeadline <= 0) return;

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

    const ring = document.querySelector('[data-turn-ring="1"]');
    if (ring) {
      const circ = 106.8;
      ring.style.strokeDashoffset = String(circ * (1 - ratio));
      ring.classList.toggle('urgent', sec <= 5);
    }
  }

  setInterval(updateCountdownVisuals, 200);

  // ==================== VISUAL EFFECTS (CHIPS & PK) ====================
  function spawnFlyingChipFromSeat(seatIndex, amount) {
    const stage = $('fx-layer');
    const potBox = $('pot-box');
    const sourceEl = document.querySelector(`[data-seat-index="${seatIndex}"]`);
    if (!stage || !potBox || !sourceEl) return;

    const stageRect = stage.getBoundingClientRect();
    const srcRect = sourceEl.getBoundingClientRect();
    const dstRect = potBox.getBoundingClientRect();

    const startX = srcRect.left + srcRect.width / 2 - stageRect.left - 12;
    const startY = srcRect.top + srcRect.height / 2 - stageRect.top - 12;
    const endX = dstRect.left + dstRect.width / 2 - stageRect.left - 12;
    const endY = dstRect.top + dstRect.height / 2 - stageRect.top - 12;

    const chip = document.createElement('div');
    chip.className = 'flying-chip';
    chip.textContent = amount > 999 ? 'K' : String(amount || '');
    chip.style.transform = `translate(${startX}px, ${startY}px) scale(0.85)`;
    stage.appendChild(chip);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        chip.style.transform = `translate(${endX}px, ${endY}px) scale(1.05)`;
        chip.style.opacity = '0.2';
      });
    });

    setTimeout(() => chip.remove(), 520);
  }

  function showPKAnimation(data) {
    const overlay = $('pk-overlay');
    const leftWin = data.winnerId === data.initiatorId;

    $('pk-left').className = `pk-fighter pk-left ${leftWin ? 'pk-win' : 'pk-lose'}`;
    $('pk-left').innerHTML = `
      <div class="pk-avatar">${escapeHtml(data.initiatorAvatar || '😎')}</div>
      <div class="pk-name">${escapeHtml(data.initiatorName || '')}</div>
      <div class="pk-result-tag">${leftWin ? '👑 胜出' : '💥 淘汰'}</div>
    `;

    $('pk-right').className = `pk-fighter pk-right ${!leftWin ? 'pk-win' : 'pk-lose'}`;
    $('pk-right').innerHTML = `
      <div class="pk-avatar">${escapeHtml(data.targetAvatar || '😎')}</div>
      <div class="pk-name">${escapeHtml(data.targetName || '')}</div>
      <div class="pk-result-tag">${!leftWin ? '👑 胜出' : '💥 淘汰'}</div>
    `;

    let sub = data.isAllIn ? '孤注一掷 · 生死对决！' : '狭路相逢 · 比牌见分晓！';
    if (data.special235Win) {
      sub = '🔥 惊天逆转！特殊 235 绝杀豹子！';
    } else if (data.isTieLoss) {
      sub = '双方点数相同 · 主动比牌方判负';
    }
    $('pk-subtitle').textContent = sub;

    overlay.classList.remove('hidden');
    if (appState.pkTimer) clearTimeout(appState.pkTimer);
    appState.pkTimer = setTimeout(() => {
      overlay.classList.add('hidden');
    }, 1650);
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

  // ==================== HISTORY / SCOREBOARD MODAL ====================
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

  // ==================== CHAT POPOVER CONTENT ====================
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

  // ==================== CONFIG MODAL ====================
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

  // ==================== NETWORK EVENTS ====================
  GameClient.on('status', (st) => {
    const badge = $('conn-badge');
    const txt = $('conn-text');
    badge.className = `conn-badge ${st}`;
    txt.textContent = st === 'connected' ? '已连接' : st === 'connecting' ? '连接中' : '重连中';
  });

  GameClient.on('auth_ok', (msg) => {
    renderProfileUI();
    // Auto-join room from URL query param if not already in a room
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
      switchView('room');
      updateUrlRoomParam(msg.state.roomId);
      renderChatPopover();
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
      SoundFX.playDeal();
      return;
    }

    if (event === 'player_action') {
      if (data.action === 'look') {
        SoundFX.playFlip();
      } else if (data.action === 'call') {
        SoundFX.playChip();
        spawnFlyingChipFromSeat(data.seatIndex, data.amount);
      } else if (data.action === 'raise' || data.action === 'allin') {
        SoundFX.playRaise();
        spawnFlyingChipFromSeat(data.seatIndex, data.amount);
      } else if (data.action === 'fold') {
        SoundFX.playFold();
      }
      return;
    }

    if (event === 'compare_result') {
      SoundFX.playCompare();
      showPKAnimation(data);
      return;
    }

    if (event === 'hand_ended') {
      const iWon = (data.winners || []).some((w) => w.playerId === myId);
      const topType = Math.max(0, ...(data.winners || []).map((w) => w.handType || 0));
      if (data.special235Win || topType >= 5) {
        SoundFX.playSpecialWin();
      } else if (iWon) {
        SoundFX.playWin();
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
    // Modal close buttons & backdrop clicks
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    // Sound toggles
    const onToggleSound = () => {
      SoundFX.toggleMute();
      updateSoundButtons();
      showToast(SoundFX.muted ? '已静音' : '音效已开启', false, 1200);
    };
    $('btn-lobby-sound').addEventListener('click', onToggleSound);
    $('btn-room-sound').addEventListener('click', onToggleSound);

    // Rules modal
    const onOpenRules = () => {
      SoundFX.playClick();
      openModal('modal-rules');
    };
    $('btn-lobby-rules').addEventListener('click', onOpenRules);
    $('btn-room-rules').addEventListener('click', onOpenRules);

    // Avatar picker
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

    // Save nickname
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

    // Lobby primary buttons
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

    // Join by room code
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

    // LAN QR button in Lobby
    $('btn-lan-qr').addEventListener('click', () => {
      SoundFX.playClick();
      openInviteModal(null);
    });

    // Refresh lobby list & join room from list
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

    // Create / Edit Room Config Submit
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

    // Room HUD buttons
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

    // Invite copy buttons
    $('btn-copy-link').addEventListener('click', () => {
      const url = $('invite-url-display').dataset.url || $('invite-url-display').textContent;
      copyText(url, '邀请链接已复制，发给好友即可直接进入！');
    });
    $('btn-copy-code').addEventListener('click', () => {
      const code = $('invite-room-code').textContent;
      copyText(code, `房间号 ${code} 已复制`);
    });

    // Table Interactions (opponents click: compare target / kick / quick add bot)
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

    // Self cards direct tap to peek!
    $('self-area').addEventListener('click', (e) => {
      const tapLook = e.target.closest('[data-tap-look]');
      if (tapLook) {
        GameClient.send({ type: 'action', action: 'look' });
      }
    });

    $('btn-cancel-compare').addEventListener('click', () => {
      SoundFX.playClick();
      appState.compareSelectMode = false;
      renderRoom();
    });

    // Waiting Dock Commands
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

    // Playing Dock Commands
    $('action-row').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;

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

    // Chat popover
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
