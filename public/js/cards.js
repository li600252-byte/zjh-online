/**
 * Playing Card HTML rendering utilities for Zha Jin Hua.
 * Supports mini table cards, large player hand fans, partial deal counts,
 * and oversized dual-corner cards for interactive 搓牌 (card squeezing).
 */
(function (global) {
  'use strict';

  const SUIT_META = {
    S: { symbol: '♠', color: 'black' },
    H: { symbol: '♥', color: 'red' },
    C: { symbol: '♣', color: 'black' },
    D: { symbol: '♦', color: 'red' },
  };

  const RANK_TEXT = {
    2: '2',
    3: '3',
    4: '4',
    5: '5',
    6: '6',
    7: '7',
    8: '8',
    9: '9',
    10: '10',
    11: 'J',
    12: 'Q',
    13: 'K',
    14: 'A',
  };

  function renderCardHTML(card, options = {}) {
    const sizeClass = options.mini ? 'card-mini' : 'card-lg';
    const extraClass = options.extraClass || '';
    if (!card) {
      return `
        <div class="playing-card card-back ${sizeClass} ${extraClass}">
          <div class="card-back-inner"></div>
        </div>
      `;
    }
    const meta = SUIT_META[card.suit] || SUIT_META.S;
    const rank = RANK_TEXT[card.rank] || String(card.rank);
    return `
      <div class="playing-card card-face card-${meta.color} ${sizeClass} ${extraClass}">
        <div class="card-corner">
          <span class="card-rank">${rank}</span>
          <span class="card-suit-sm">${meta.symbol}</span>
        </div>
        <div class="card-center-suit">${meta.symbol}</div>
      </div>
    `;
  }

  function renderHandHTML(cards, options = {}) {
    const isDim = options.dim ? 'cards-dim' : '';
    const isReveal = options.animateFlip ? 'card-flip-in' : '';
    const isDealPop = options.dealPop ? 'card-deal-land' : '';
    const fullList = Array.isArray(cards) && cards.length === 3 ? cards : [null, null, null];
    const count =
      typeof options.visibleCount === 'number'
        ? Math.max(0, Math.min(3, options.visibleCount))
        : 3;

    if (count === 0) {
      return `<div class="card-fan ${options.mini ? 'card-fan-mini' : 'card-fan-lg'}"></div>`;
    }

    const list = fullList.slice(0, count);
    return `
      <div class="card-fan ${options.mini ? 'card-fan-mini' : 'card-fan-lg'} ${isDim}">
        ${list
          .map((c, idx) =>
            renderCardHTML(c, {
              mini: options.mini,
              extraClass: `fan-idx-${idx} ${c ? isReveal : ''} ${isDealPop}`,
            })
          )
          .join('')}
      </div>
    `;
  }

  /**
   * Oversized card face with BOTH top-left and bottom-right corner indices
   * so squeezing/peeling from any direction reveals rank & suit first!
   */
  function renderSqueezeCardFaceHTML(card) {
    const meta = SUIT_META[card.suit] || SUIT_META.S;
    const rank = RANK_TEXT[card.rank] || String(card.rank);
    const isCourt = card.rank >= 11;
    const courtIcon =
      card.rank === 14
        ? meta.symbol
        : card.rank === 13
          ? '♔'
          : card.rank === 12
            ? '♕'
            : card.rank === 11
              ? '♘'
              : meta.symbol;
    return `
      <div class="squeeze-face-card card-${meta.color} ${isCourt ? 'is-court' : ''}">
        <div class="sq-corner sq-corner-tl">
          <span class="sq-rank">${rank}</span>
          <span class="sq-suit">${meta.symbol}</span>
        </div>
        <div class="sq-center-frame">
          <div class="sq-center-art">${courtIcon}</div>
          <div class="sq-center-sub">${meta.symbol}</div>
        </div>
        <div class="sq-corner sq-corner-br">
          <span class="sq-rank">${rank}</span>
          <span class="sq-suit">${meta.symbol}</span>
        </div>
      </div>
    `;
  }

  global.CardUI = {
    SUIT_META,
    RANK_TEXT,
    renderCardHTML,
    renderHandHTML,
    renderSqueezeCardFaceHTML,
  };
})(window);
