/**
 * Resilient WebSocket client with automatic mobile reconnection,
 * session persistence, and application-level keepalive.
 */
(function (global) {
  'use strict';

  class GameClient {
    constructor() {
      this.ws = null;
      this.connected = false;
      this.manualClose = false;
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
      this.pingTimer = null;
      this.listeners = new Map();

      this.profile = this._loadProfile();
    }

    _loadProfile() {
      try {
        const raw = localStorage.getItem('zjh_profile');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') return parsed;
        }
      } catch {
        // ignore
      }
      const randNum = Math.floor(100 + Math.random() * 899);
      const avatars = ['😎', '🦊', '🐯', '🦁', '🐼', '👑', '🍀', '🔥'];
      return {
        playerId: '',
        token: '',
        nickname: `牌友${randNum}`,
        avatar: avatars[Math.floor(Math.random() * avatars.length)],
      };
    }

    saveProfile(patch = {}) {
      this.profile = { ...this.profile, ...patch };
      try {
        localStorage.setItem('zjh_profile', JSON.stringify(this.profile));
      } catch {
        // ignore storage quota error
      }
      return this.profile;
    }

    on(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event).add(fn);
      return () => this.listeners.get(event)?.delete(fn);
    }

    emit(event, data) {
      const set = this.listeners.get(event);
      if (!set) return;
      for (const fn of set) {
        try {
          fn(data);
        } catch (err) {
          console.error('[GameClient listener error]', err);
        }
      }
    }

    getWsUrl() {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${location.host}/ws`;
    }

    connect() {
      this.manualClose = false;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
        return;
      }

      this.emit('status', 'connecting');
      const ws = new WebSocket(this.getWsUrl());
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        this.connected = true;
        this.reconnectAttempts = 0;
        this.emit('status', 'connected');

        this.send({
          type: 'auth',
          playerId: this.profile.playerId,
          token: this.profile.token,
          nickname: this.profile.nickname,
          avatar: this.profile.avatar,
        });

        this._startPing();
      });

      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws) return;
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === 'auth_ok') {
          this.saveProfile({
            playerId: msg.playerId,
            token: msg.token,
            nickname: msg.nickname,
            avatar: msg.avatar,
          });
        }
        if (msg.type === 'kicked_session') {
          this.manualClose = true;
        }
        this.emit('message', msg);
        if (msg.type) {
          this.emit(msg.type, msg);
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.connected = false;
        this._stopPing();
        this.emit('status', 'disconnected');
        if (!this.manualClose) {
          this._scheduleReconnect();
        }
      });

      ws.addEventListener('error', () => {
        // close event will trigger reconnect
      });
    }

    _startPing() {
      this._stopPing();
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.send({ type: 'ping' });
        }
      }, 20000);
    }

    _stopPing() {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
    }

    _scheduleReconnect() {
      this.reconnectAttempts += 1;
      const delay = Math.min(6000, 600 * Math.pow(1.5, Math.min(6, this.reconnectAttempts)));
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, delay);
    }

    send(obj) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      this.ws.send(JSON.stringify(obj));
      return true;
    }
  }

  // Reconnect immediately when mobile browser comes back from background
  const client = new GameClient();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !client.connected && !client.manualClose) {
      client.connect();
    }
  });
  window.addEventListener('online', () => {
    if (!client.connected && !client.manualClose) {
      client.connect();
    }
  });

  global.GameClient = client;
})(window);
