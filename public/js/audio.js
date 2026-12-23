/**
 * Zero-dependency Web Audio API procedural sound effects for Zha Jin Hua.
 * Includes card deal slides, card-squeeze paper rub, chip cascades, PK thunder, and All-In stingers.
 */
(function (global) {
  'use strict';

  class SoundFX {
    constructor() {
      this.ctx = null;
      this.muted = localStorage.getItem('zjh_muted') === '1';
      this._lastRubAt = 0;
      this._boundUnlock = () => this.unlock();
      window.addEventListener('pointerdown', this._boundUnlock, { passive: true });
      window.addEventListener('touchstart', this._boundUnlock, { passive: true });
    }

    unlock() {
      if (this.muted) return;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      localStorage.setItem('zjh_muted', this.muted ? '1' : '0');
    }

    toggleMute() {
      this.setMuted(!this.muted);
      if (!this.muted) {
        this.unlock();
        this.playClick();
      }
      return this.muted;
    }

    _ready() {
      if (this.muted) return null;
      if (!this.ctx) this.unlock();
      if (!this.ctx || this.ctx.state === 'suspended') return null;
      return this.ctx;
    }

    _tone(freq, startOffset, duration, type = 'sine', peakGain = 0.14, endFreq = null) {
      const ctx = this._ready();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peakGain, now + Math.min(0.015, duration * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    _noise(startOffset, duration, filterFreq, gainVal = 0.08, q = 1.2) {
      const ctx = this._ready();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const sampleRate = ctx.sampleRate;
      const length = Math.max(1, Math.floor(sampleRate * duration));
      const buffer = ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / length);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(filterFreq, now);
      filter.Q.setValueAtTime(q, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(now);
    }

    playClick() {
      this._tone(680, 0, 0.045, 'triangle', 0.08, 480);
    }

    playDealSingle(stepIdx = 0) {
      const freq = 1750 + (stepIdx % 6) * 140;
      this._noise(0, 0.055, freq, 0.095, 1.5);
      this._tone(380 + (stepIdx % 3) * 45, 0, 0.038, 'triangle', 0.045, 220);
    }

    playDeal() {
      for (let i = 0; i < 3; i++) {
        this._noise(i * 0.09, 0.065, 1900 + i * 240, 0.09);
      }
    }

    playRub() {
      const now = Date.now();
      if (now - this._lastRubAt < 75) return;
      this._lastRubAt = now;
      this._noise(0, 0.045, 1250 + Math.random() * 450, 0.055, 2.2);
    }

    playFlip() {
      this._noise(0, 0.055, 2700, 0.11, 1.4);
      this._tone(540, 0.01, 0.075, 'sine', 0.085, 820);
    }

    playSqueezeReveal(isBigHand = false) {
      this.playFlip();
      if (isBigHand) {
        this._tone(659.25, 0.04, 0.18, 'triangle', 0.11);
        this._tone(880, 0.11, 0.22, 'triangle', 0.12);
        this._tone(1318.5, 0.19, 0.28, 'sine', 0.1);
      } else {
        this._tone(740, 0.03, 0.09, 'triangle', 0.07, 920);
      }
    }

    playChip() {
      this._tone(2350, 0, 0.07, 'sine', 0.1, 2100);
      this._tone(3620, 0.018, 0.06, 'triangle', 0.07, 3300);
    }

    playPotSweep() {
      for (let i = 0; i < 6; i++) {
        const t = i * 0.055;
        this._tone(2100 + i * 190, t, 0.07, 'sine', 0.08, 1900 + i * 170);
        this._tone(3400 + i * 150, t + 0.015, 0.055, 'triangle', 0.05);
      }
    }

    playRaise() {
      this.playChip();
      this._tone(587, 0.04, 0.1, 'triangle', 0.09);
      this._tone(880, 0.11, 0.14, 'triangle', 0.1);
    }

    playAllIn() {
      this._tone(120, 0, 0.42, 'sawtooth', 0.14, 55);
      this._tone(240, 0.04, 0.35, 'triangle', 0.11, 480);
      this._tone(523.25, 0.1, 0.28, 'triangle', 0.1);
      this._noise(0.02, 0.2, 1100, 0.12);
    }

    playFold() {
      this._noise(0, 0.11, 900, 0.08);
      this._tone(310, 0, 0.13, 'sine', 0.08, 160);
    }

    playCompare() {
      // Dramatic clash + impact boom
      this._noise(0, 0.14, 2400, 0.11);
      this._tone(420, 0, 0.18, 'sawtooth', 0.08, 180);
      this._tone(145, 0.36, 0.34, 'sawtooth', 0.15, 48);
      this._tone(720, 0.38, 0.22, 'triangle', 0.11, 290);
      this._noise(0.36, 0.22, 1650, 0.14);
    }

    playWin() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => {
        this._tone(n, i * 0.085, 0.26, 'triangle', 0.12);
      });
    }

    playSpecialWin() {
      const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
      notes.forEach((n, i) => {
        this._tone(n, i * 0.075, 0.34, 'triangle', 0.14);
        this._tone(n * 1.5, i * 0.075 + 0.02, 0.24, 'sine', 0.065);
      });
    }

    playLose() {
      this._tone(260, 0, 0.18, 'triangle', 0.1, 180);
      this._tone(190, 0.14, 0.24, 'sine', 0.1, 120);
    }

    playTick() {
      this._tone(980, 0, 0.035, 'sine', 0.07);
    }
  }

  global.SoundFX = new SoundFX();
})(window);
