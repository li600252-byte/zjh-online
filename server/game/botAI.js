'use strict';

const { estimateHandStrength, evaluateHand } = require('./handEvaluator');

function rand() {
  return Math.random();
}

function pickRandom(arr) {
  return arr[Math.floor(rand() * arr.length)];
}

/**
 * Decide the next action for a bot player.
 * Returns { action: 'look' | 'call' | 'raise' | 'compare' | 'fold' | 'allin', stake?: number, targetId?: string, chat?: string }
 */
function decideBotAction(ctx) {
  const {
    seat,
    round,
    currentStake,
    maxSingleBet,
    ante,
    activeOpponents,
    canCompare,
    raiseOptions,
    callCost,
    compareCost,
  } = ctx;

  const style = seat.botStyle || 'balanced';
  const hasSeen = seat.hasSeen;

  // Short-stack check: cannot afford callCost
  if (seat.chips < callCost) {
    if (!hasSeen) {
      return { action: 'look' };
    }
    const strength = estimateHandStrength(seat.cards);
    const threshold = style === 'aggressive' ? 0.32 : style === 'tight' ? 0.52 : 0.42;
    if (strength >= threshold || (seat.chips <= ante * 2 && strength >= 0.25)) {
      return { action: 'allin', chat: rand() < 0.45 ? '拼了，孤注一掷！' : null };
    }
    return { action: 'fold' };
  }

  // Phase 1: Currently blind (闷牌)
  if (!hasSeen) {
    const stakeRatio = currentStake / Math.max(1, maxSingleBet);
    let stayBlindProb = 0.55;
    if (style === 'blind_lover') stayBlindProb = round <= 3 ? 0.85 : 0.45;
    else if (style === 'aggressive') stayBlindProb = round <= 2 ? 0.72 : 0.3;
    else if (style === 'bluffer') stayBlindProb = round <= 2 ? 0.68 : 0.35;
    else if (style === 'tight') stayBlindProb = round === 1 ? 0.35 : 0.1;

    if (stakeRatio >= 0.5) stayBlindProb *= 0.4;
    if (round >= 5) stayBlindProb *= 0.35;

    if (rand() < stayBlindProb) {
      // Act blind!
      if (canCompare && round >= 3 && activeOpponents.length === 1 && rand() < 0.28 && seat.chips >= compareCost) {
        return {
          action: 'compare',
          targetId: activeOpponents[0].playerId,
          chat: rand() < 0.35 ? '盲开！看看谁大！' : null,
        };
      }
      if (raiseOptions.length > 0 && rand() < (style === 'aggressive' ? 0.38 : 0.18)) {
        const chosen = raiseOptions[Math.min(raiseOptions.length - 1, rand() < 0.7 ? 0 : 1)];
        return {
          action: 'raise',
          stake: chosen,
          chat: rand() < 0.25 ? '闷一手加注！' : null,
        };
      }
      return {
        action: 'call',
        chat: rand() < 0.12 && round === 1 ? '先闷一把~' : null,
      };
    }

    // Decide to peek first (the room will re-trigger bot decision shortly after looking)
    return { action: 'look' };
  }

  // Phase 2: Has seen cards
  const strength = estimateHandStrength(seat.cards);
  const ev = evaluateHand(seat.cards);
  const stakeRatio = currentStake / Math.max(1, maxSingleBet);
  const pickTarget = () => {
    // Prefer comparing against seen opponents or low-chip opponents slightly
    const seenOps = activeOpponents.filter((o) => o.hasSeen);
    if (seenOps.length > 0 && rand() < 0.65) {
      return pickRandom(seenOps).playerId;
    }
    return pickRandom(activeOpponents).playerId;
  };

  // Monster hand: Baozi, Tonghuashun, high Jinhua
  if (strength >= 0.78) {
    if (raiseOptions.length > 0) {
      const raiseProb = style === 'tight' ? 0.45 : 0.68;
      if (rand() < raiseProb) {
        const idx =
          strength >= 0.92 && raiseOptions.length > 1 && rand() < 0.5
            ? Math.min(raiseOptions.length - 1, 2)
            : Math.min(raiseOptions.length - 1, rand() < 0.6 ? 0 : 1);
        return {
          action: 'raise',
          stake: raiseOptions[idx],
          chat: rand() < 0.2 ? '敢不敢再加一点？' : null,
        };
      }
    }
    if (canCompare && round >= 6 && seat.chips >= compareCost && rand() < 0.35) {
      return { action: 'compare', targetId: pickTarget() };
    }
    return { action: 'call' };
  }

  // Good hand: Shunzi or strong Pair (99+)
  if (strength >= 0.56) {
    if (canCompare && seat.chips >= compareCost) {
      const cmpProb = round >= 4 ? 0.45 : round >= 2 ? 0.25 : 0.12;
      if (rand() < cmpProb) {
        return { action: 'compare', targetId: pickTarget() };
      }
    }
    if (raiseOptions.length > 0 && stakeRatio < 0.5 && rand() < (style === 'aggressive' ? 0.32 : 0.14)) {
      return { action: 'raise', stake: raiseOptions[0] };
    }
    if (stakeRatio >= 0.8 && style === 'tight' && strength < 0.64 && rand() < 0.4) {
      return canCompare && seat.chips >= compareCost
        ? { action: 'compare', targetId: pickTarget() }
        : { action: 'fold' };
    }
    return { action: 'call' };
  }

  // Medium hand: low/mid Pair (22-88)
  if (strength >= 0.40) {
    if (stakeRatio >= 0.6 && round >= 3) {
      if (canCompare && seat.chips >= compareCost && rand() < 0.55) {
        return { action: 'compare', targetId: pickTarget() };
      }
      return rand() < 0.65 ? { action: 'fold' } : { action: 'call' };
    }
    if (canCompare && round >= 2 && seat.chips >= compareCost && rand() < 0.38) {
      return { action: 'compare', targetId: pickTarget() };
    }
    if (style === 'bluffer' && raiseOptions.length > 0 && round <= 2 && rand() < 0.2) {
      return { action: 'raise', stake: raiseOptions[0] };
    }
    if (rand() < (style === 'tight' ? 0.35 : 0.15) && stakeRatio >= 0.3) {
      return { action: 'fold' };
    }
    return { action: 'call' };
  }

  // Weak hand: High card (Sanpai)
  // Special 235 check: if stake is very high (someone might have Baozi!), hang on a little longer
  if (ev.isSpecial235 && stakeRatio >= 0.5 && canCompare && seat.chips >= compareCost && rand() < 0.5) {
    return {
      action: 'compare',
      targetId: pickTarget(),
      chat: rand() < 0.5 ? '我有预感对面是豹子！' : null,
    };
  }

  // Bluff opportunity
  const bluffProb =
    style === 'bluffer' ? 0.24 : style === 'aggressive' ? 0.16 : style === 'balanced' ? 0.06 : 0.02;
  if (round <= 2 && stakeRatio < 0.4 && rand() < bluffProb) {
    if (raiseOptions.length > 0 && rand() < 0.55) {
      return {
        action: 'raise',
        stake: raiseOptions[0],
        chat: rand() < 0.25 ? '这把稳了，跟不跟？' : null,
      };
    }
    return { action: 'call' };
  }

  // Cheap call with Ace/King high on round 1
  if (strength >= 0.28 && round <= 2 && stakeRatio <= 0.2 && rand() < 0.35) {
    return { action: 'call' };
  }

  if (canCompare && activeOpponents.length === 1 && strength >= 0.30 && seat.chips >= compareCost && rand() < 0.2) {
    return { action: 'compare', targetId: activeOpponents[0].playerId };
  }

  return { action: 'fold' };
}

module.exports = { decideBotAction };
