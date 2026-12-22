'use strict';

const SUITS = ['S', 'H', 'C', 'D']; // Spades, Hearts, Clubs, Diamonds
const SUIT_WEIGHT = { S: 4, H: 3, C: 2, D: 1 };
const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦' };

const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]; // 11=J, 12=Q, 13=K, 14=A
const RANK_LABEL = {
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

const HAND_TYPE = {
  SANPAI: 1,       // 散牌
  DUIZI: 2,        // 对子
  SHUNZI: 3,       // 顺子
  JINHUA: 4,       // 金花（同花）
  TONGHUASHUN: 5,  // 同花顺
  BAOZI: 6,        // 豹子
};

const HAND_TYPE_NAME = {
  [HAND_TYPE.SANPAI]: '散牌',
  [HAND_TYPE.DUIZI]: '对子',
  [HAND_TYPE.SHUNZI]: '顺子',
  [HAND_TYPE.JINHUA]: '金花',
  [HAND_TYPE.TONGHUASHUN]: '同花顺',
  [HAND_TYPE.BAOZI]: '豹子',
};

const DEFAULT_ROOM_CONFIG = {
  name: '经典炸金花房',
  isPublic: true,
  maxPlayers: 6,
  initialChips: 1000,
  ante: 10,                // 底注
  maxSingleBet: 100,       // 闷注单注封顶（看牌封顶为其2倍）
  maxRounds: 15,           // 最大轮数，满轮强制全员开牌
  minCompareRound: 1,      // 第几轮后可比牌（1 表示首轮可看牌，满1轮后/第2轮起可比牌；0表示随时可比牌）
  special235BeatsBaozi: true, // 235 吃豹子
  turnSeconds: 25,         // 单步操作倒计时（秒）
};

const BOT_PERSONAS = [
  { name: '赌圣阿星', avatar: '🕶️', style: 'aggressive', bio: '最爱闷牌加注' },
  { name: '稳健老王', avatar: '🎩', style: 'tight', bio: '没大牌绝不恋战' },
  { name: '心理战大师', avatar: '🦊', style: 'bluffer', bio: '真真假假虚实难测' },
  { name: '幸运锦鲤', avatar: '🍀', style: 'balanced', bio: '手气好到爆' },
  { name: '雀神小美', avatar: '👑', style: 'balanced', bio: '算牌冷静果断' },
  { name: '豪气大亨', avatar: '💎', style: 'aggressive', bio: '筹码多就是任性' },
  { name: '闷牌侠', avatar: '🥷', style: 'blind_lover', bio: '不到最后不看牌' },
  { name: '摸鱼小哥', avatar: '🐱', style: 'tight', bio: '随缘跟注' },
];

const QUICK_CHATS = [
  '快点吧，我等到花儿都谢了！',
  '闷一手，谁怕谁！',
  '牌太好了，根本停不下来~',
  '敢不敢再加一点？',
  '哈哈，偷鸡成功！',
  '手气背，下把一定赢回来！',
  '这牌怎么敢跟的呀？',
  '大佬轻点锤！',
];

const QUICK_EMOJIS = ['😎', '🔥', '😂', '😱', '💰', '👍', '🤡', '🙏'];

module.exports = {
  SUITS,
  SUIT_WEIGHT,
  SUIT_SYMBOL,
  RANKS,
  RANK_LABEL,
  HAND_TYPE,
  HAND_TYPE_NAME,
  DEFAULT_ROOM_CONFIG,
  BOT_PERSONAS,
  QUICK_CHATS,
  QUICK_EMOJIS,
};
