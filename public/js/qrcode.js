/**
 * Compact ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level M, Versions 1..10)
 * Zero dependencies, works completely offline on LAN.
 */
(function (global) {
  'use strict';

  // GF(256) lookup tables for Reed-Solomon (primitive polynomial 0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      EXP[i] = EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEC(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.subarray(data.length);
  }

  // Version specifications for Error Correction Level M (ISO 18004 Table 9)
  // [version, totalDataBytes, ecPerBlock, [[numBlocks, dataPerBlock], ...], alignmentCoords]
  const VERSION_SPECS = [
    null,
    [1, 16, 10, [[1, 16]], []],
    [2, 28, 16, [[1, 28]], [6, 18]],
    [3, 44, 26, [[1, 44]], [6, 22]],
    [4, 64, 18, [[2, 32]], [6, 26]],
    [5, 86, 24, [[2, 43]], [6, 30]],
    [6, 108, 16, [[4, 27]], [6, 34]],
    [7, 124, 18, [[4, 31]], [6, 22, 38]],
    [8, 154, 22, [[2, 38], [2, 39]], [6, 24, 42]],
    [9, 182, 22, [[3, 36], [2, 37]], [6, 26, 46]],
    [10, 216, 26, [[4, 43], [1, 44]], [6, 28, 50]],
  ];

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return bytes;
  }

  function pushBits(bits, value, count) {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  }

  function computeFormatBits(mask) {
    // EC Level M = 00
    const data = (0b00 << 3) | (mask & 7);
    let rem = data << 10;
    for (let i = 4; i >= 0; i--) {
      if ((rem >>> (i + 10)) & 1) {
        rem ^= 0x537 << i;
      }
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    let rem = version << 12;
    for (let i = 5; i >= 0; i--) {
      if ((rem >>> (i + 12)) & 1) {
        rem ^= 0x1f25 << i;
      }
    }
    return (version << 12) | rem;
  }

  function encodeQRMatrix(text) {
    const bytes = toUtf8Bytes(String(text || ''));
    let spec = null;
    for (let v = 1; v < VERSION_SPECS.length; v++) {
      const s = VERSION_SPECS[v];
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + bytes.length * 8;
      if (neededBits <= s[1] * 8) {
        spec = s;
        break;
      }
    }
    if (!spec) {
      throw new Error('QR content too long');
    }

    const [version, totalDataBytes, ecPerBlock, blockGroups, alignCoords] = spec;
    const size = version * 4 + 17;

    // 1. Build data bitstream (Byte mode = 0100)
    const bits = [];
    pushBits(bits, 0b0100, 4);
    pushBits(bits, bytes.length, version <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(bits, b, 8);

    const capacityBits = totalDataBytes * 8;
    const termLen = Math.min(4, capacityBits - bits.length);
    pushBits(bits, 0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCodewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      dataCodewords.push(byte);
    }
    let padToggle = 0;
    while (dataCodewords.length < totalDataBytes) {
      dataCodewords.push(padToggle === 0 ? 0xec : 0x11);
      padToggle ^= 1;
    }

    // 2. Split blocks & compute RS error correction
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [count, dataLen] of blockGroups) {
      for (let b = 0; b < count; b++) {
        const block = new Uint8Array(dataCodewords.slice(offset, offset + dataLen));
        offset += dataLen;
        dataBlocks.push(block);
        ecBlocks.push(rsComputeEC(block, ecPerBlock));
      }
    }

    // Interleave data codewords, then EC codewords
    const finalBytes = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) {
        if (i < blk.length) finalBytes.push(blk[i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (const ec of ecBlocks) {
        finalBytes.push(ec[i]);
      }
    }

    // 3. Build base matrix + function mask
    const matrix = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunc(r, c, val) {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      matrix[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }

    function drawFinder(top, left) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          const dark = dist !== 2 && dist !== 4;
          setFunc(r, c, dark);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    for (const r of alignCoords) {
      for (const c of alignCoords) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) {
          continue;
        }
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(r + dr, c + dc, dist !== 1);
          }
        }
      }
    }

    // Dark module & reserve format info areas
    setFunc(size - 8, 8, 1);
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        isFunc[8][i] = 1;
        isFunc[i][8] = 1;
      }
    }
    for (let i = size - 8; i < size; i++) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }

    // Version info for v >= 7
    if (version >= 7) {
      const vBits = computeVersionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = (vBits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // 4. Place data bits in zigzag columns
    let bitIdx = 0;
    const totalBits = finalBytes.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let vert = 0; vert < size; vert++) {
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (isFunc[r][c]) continue;
          let dark = 0;
          if (bitIdx < totalBits) {
            dark = (finalBytes[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          matrix[r][c] = dark;
        }
      }
    }

    // 5. Try all 8 masks & pick lowest penalty
    const maskFns = [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    function applyFormat(mat, mask) {
      const fBits = computeFormatBits(mask);
      for (let i = 0; i <= 5; i++) mat[8][i] = (fBits >>> (14 - i)) & 1;
      mat[8][7] = (fBits >>> 8) & 1;
      mat[8][8] = (fBits >>> 7) & 1;
      mat[7][8] = (fBits >>> 6) & 1;
      for (let i = 9; i < 15; i++) mat[14 - i][8] = (fBits >>> (14 - i)) & 1;

      for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = (fBits >>> (14 - i)) & 1;
      mat[size - 8][8] = 1;
      for (let i = 7; i < 15; i++) mat[8][size - 15 + i] = (fBits >>> (14 - i)) & 1;
    }

    function calcPenalty(mat) {
      let penalty = 0;
      // Adjacent runs
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (mat[r][c] === mat[r][c - 1]) {
            run++;
            if (run === 5) penalty += 3;
            else if (run > 5) penalty += 1;
          } else run = 1;
        }
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (mat[r][c] === mat[r - 1][c]) {
            run++;
            if (run === 5) penalty += 3;
            else if (run > 5) penalty += 1;
          } else run = 1;
        }
      }
      // 2x2 blocks
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = mat[r][c];
          if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
            penalty += 3;
          }
        }
      }
      // Balance
      let darkCount = 0;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) darkCount += mat[r][c];
      }
      const k = Math.floor(Math.abs((darkCount * 100) / (size * size) - 50) / 5);
      penalty += k * 10;
      return penalty;
    }

    let bestMatrix = null;
    let bestScore = Infinity;

    for (let m = 0; m < 8; m++) {
      const cand = matrix.map((row) => row.slice());
      const fn = maskFns[m];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && fn(r, c)) {
            cand[r][c] ^= 1;
          }
        }
      }
      applyFormat(cand, m);
      const score = calcPenalty(cand);
      if (score < bestScore) {
        bestScore = score;
        bestMatrix = cand;
      }
    }

    return bestMatrix;
  }

  function renderQRToCanvas(canvas, text, options = {}) {
    const pixelSize = options.size || 200;
    const quiet = options.quietZone || 4;
    const darkColor = options.darkColor || '#0f172a';
    const lightColor = options.lightColor || '#ffffff';

    const matrix = encodeQRMatrix(text);
    const count = matrix.length;
    const totalModules = count + quiet * 2;
    const scale = Math.max(2, Math.floor(pixelSize / totalModules));
    const dim = totalModules * scale;

    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = lightColor;
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = darkColor;

    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (matrix[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return matrix;
  }

  global.MiniQR = { encodeQRMatrix, renderQRToCanvas };
})(typeof window !== 'undefined' ? window : globalThis);
