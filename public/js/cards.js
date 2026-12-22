/**
 * Playing Card HTML rendering utilities for Zha Jin Hua.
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
    const list = Array.isArray(cards) && cards.length === 3 ? cards : [null, null, null];
    return `
      <div class="card-fan ${options.mini ? 'card-fan-mini' : 'card-fan-lg'} ${isDim}">
        ${list
          .map((c, idx) =>
            renderCardHTML(c, {
              mini: options.mini,
              extraClass: `fan-idx-${idx} ${c ? isReveal : ''}`,
            })
          )
          .join('')}
      </div>
    `;
  }

  global.CardUI = {
    SUIT_META,
    RANK_TEXT,
    renderCardHTML,
    renderHandHTML,
  };
})(window);
