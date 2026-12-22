'use strict';

const crypto = require('crypto');
const {
  SUITS,
  SUIT_WEIGHT,
  RANKS,
  RANK_LABEL,
  HAND_TYPE,
  HAND_TYPE_NAME,
} = require('./constants');

function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

function shuffleDeck(deck) {
  const arr = deck.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Evaluate a 3-card Zha Jin Hua hand.
 * @param {Array<{suit: string, rank: number}>} cards
 */
function evaluateHand(cards) {
  if (!Array.isArray(cards) || cards.length !== 3) {
    throw new Error('Zha Jin Hua hand must contain exactly 3 cards');
  }

  const sorted = cards
    .slice()
    .sort((a, b) => b.rank - a.rank || SUIT_WEIGHT[b.suit] - SUIT_WEIGHT[a.suit]);

  const [c0, c1, c2] = sorted;
  const r0 = c0.rank;
  const r1 = c1.rank;
  const r2 = c2.rank;

  const isFlush = c0.suit === c1.suit && c1.suit === c2.suit;
  const isBaozi = r0 === r1 && r1 === r2;

  const isRegularStraight = r0 === r1 + 1 && r1 === r2 + 1;
  const isA23Straight = r0 === 14 && r1 === 3 && r2 === 2;
  const isStraight = isRegularStraight || isA23Straight;

  const isPair = !isBaozi && (r0 === r1 || r1 === r2);
  const isSpecial235 = !isFlush && r0 === 5 && r1 === 3 && r2 === 2;

  let type;
  let compareRanks;
  let detailName;

  if (isBaozi) {
    type = HAND_TYPE.BAOZI;
    compareRanks = [r0];
    detailName = `豹子 ${RANK_LABEL[r0]}${RANK_LABEL[r0]}${RANK_LABEL[r0]}`;
  } else if (isFlush && isStraight) {
    type = HAND_TYPE.TONGHUASHUN;
    compareRanks = isA23Straight ? [3, 2, 1] : [r0, r1, r2];
    detailName = isA23Straight
      ? '同花顺 A-2-3'
      : `同花顺 ${RANK_LABEL[r0]}-${RANK_LABEL[r1]}-${RANK_LABEL[r2]}`;
  } else if (isFlush) {
    type = HAND_TYPE.JINHUA;
    compareRanks = [r0, r1, r2];
    detailName = `金花 ${RANK_LABEL[r0]}大`;
  } else if (isStraight) {
    type = HAND_TYPE.SHUNZI;
    compareRanks = isA23Straight ? [3, 2, 1] : [r0, r1, r2];
    detailName = isA23Straight
      ? '顺子 A-2-3'
      : `顺子 ${RANK_LABEL[r0]}-${RANK_LABEL[r1]}-${RANK_LABEL[r2]}`;
  } else if (isPair) {
    type = HAND_TYPE.DUIZI;
    const pairRank = r0 === r1 ? r0 : r1;
    const kickerRank = r0 === r1 ? r2 : r0;
    compareRanks = [pairRank, kickerRank];
    detailName = `对${RANK_LABEL[pairRank]} 带${RANK_LABEL[kickerRank]}`;
  } else {
    type = HAND_TYPE.SANPAI;
    compareRanks = [r0, r1, r2];
    detailName = isSpecial235 ? '特殊 235' : `散牌 ${RANK_LABEL[r0]}大`;
  }

  return {
    type,
    typeName: HAND_TYPE_NAME[type],
    detailName,
    compareRanks,
    isSpecial235,
    sortedCards: sorted,
  };
}

function compareRankArrays(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i] || 0;
    const vb = b[i] || 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

/**
 * Compare two hands A and B.
 * Returns { result: 1 (A wins) | -1 (B wins) | 0 (exact rank tie), special235Win: boolean, evalA, evalB }
 */
function compareHands(cardsA, cardsB, options = {}) {
  const special235BeatsBaozi = options.special235BeatsBaozi !== false;
  const evalA = evaluateHand(cardsA);
  const evalB = evaluateHand(cardsB);

  if (special235BeatsBaozi) {
    if (evalA.isSpecial235 && evalB.type === HAND_TYPE.BAOZI) {
      return { result: 1, special235Win: true, evalA, evalB };
    }
    if (evalB.isSpecial235 && evalA.type === HAND_TYPE.BAOZI) {
      return { result: -1, special235Win: true, evalA, evalB };
    }
  }

  if (evalA.type !== evalB.type) {
    return {
      result: evalA.type > evalB.type ? 1 : -1,
      special235Win: false,
      evalA,
      evalB,
    };
  }

  const cmp = compareRankArrays(evalA.compareRanks, evalB.compareRanks);
  return { result: cmp, special235Win: false, evalA, evalB };
}

/**
 * Resolve multi-way showdown among 2+ remaining players.
 * entries: Array<{ id: string, cards: Array }>
 * Returns { winnerIds: string[], special235Win: boolean, evaluations: Map<id, eval> }
 */
function determineShowdownWinners(entries, options = {}) {
  const special235BeatsBaozi = options.special235BeatsBaozi !== false;
  const evaluated = entries.map((e) => ({
    id: e.id,
    cards: e.cards,
    eval: evaluateHand(e.cards),
  }));

  const evaluations = new Map();
  for (const item of evaluated) {
    evaluations.set(item.id, item.eval);
  }

  if (evaluated.length === 0) {
    return { winnerIds: [], special235Win: false, evaluations };
  }
  if (evaluated.length === 1) {
    return { winnerIds: [evaluated[0].id], special235Win: false, evaluations };
  }

  const hasBaozi = evaluated.some((item) => item.eval.type === HAND_TYPE.BAOZI);
  const special235Entries = evaluated.filter((item) => item.eval.isSpecial235);

  if (special235BeatsBaozi && hasBaozi && special235Entries.length > 0) {
    return {
      winnerIds: special235Entries.map((item) => item.id),
      special235Win: true,
      evaluations,
    };
  }

  let best = [evaluated[0]];
  for (let i = 1; i < evaluated.length; i++) {
    const cur = evaluated[i];
    const cmp = compareHands(cur.cards, best[0].cards, { special235BeatsBaozi: false });
    if (cmp.result > 0) {
      best = [cur];
    } else if (cmp.result === 0) {
      best.push(cur);
    }
  }

  return {
    winnerIds: best.map((item) => item.id),
    special235Win: false,
    evaluations,
  };
}

/**
 * Returns a normalized strength score in [0, 1] for AI decision-making.
 */
function estimateHandStrength(cards) {
  const ev = evaluateHand(cards);
  switch (ev.type) {
    case HAND_TYPE.BAOZI:
      return 0.96 + (ev.compareRanks[0] / 14) * 0.04;
    case HAND_TYPE.TONGHUASHUN:
      return 0.91 + (ev.compareRanks[0] / 14) * 0.05;
    case HAND_TYPE.JINHUA:
      return 0.78 + (ev.compareRanks[0] / 14) * 0.12;
    case HAND_TYPE.SHUNZI:
      return 0.68 + (ev.compareRanks[0] / 14) * 0.09;
    case HAND_TYPE.DUIZI:
      return 0.40 + (ev.compareRanks[0] / 14) * 0.25 + (ev.compareRanks[1] / 14) * 0.02;
    case HAND_TYPE.SANPAI:
    default: {
      if (ev.isSpecial235) return 0.22; // Slight value for Baozi hunting
      const high = ev.compareRanks[0];
      const mid = ev.compareRanks[1];
      return Math.min(0.38, 0.06 + ((high - 5) / 9) * 0.24 + (mid / 14) * 0.06);
    }
  }
}

module.exports = {
  createDeck,
  shuffleDeck,
  evaluateHand,
  compareHands,
  determineShowdownWinners,
  estimateHandStrength,
};
