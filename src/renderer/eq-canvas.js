'use strict';

/**
 * インタラクティブ パラメトリックEQ グラフ描画クラス (Canvas 2D)
 * 4バンド Mic/Monitor EQ および 10バンド Game EQ に対応。
 * RBJ バイカッドフィルタの周波数応答をリアルタイム計算して描画し、
 * マウスドラッグで周波数(Freq)・ゲイン(Gain)、マウスホイールでQ幅を操作できる。
 */
class ParametricEqCanvas {
  constructor(canvas, options) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bands = options.bands || [];
    this.sampleRate = 48000;
    this.minFreq = 20;
    this.maxFreq = 20000;
    this.minDb = -18;
    this.maxDb = 18;
    this.onChange = options.onChange || (() => {});
    this.dragIndex = -1;
    this.hoverIndex = -1;
    this.enabled = true;
    this.spectrumDb = null;     // リアルタイム FFT dB 配列 (Float32Array)
    this.spectrumPeakDb = null; // ピークホールド dB 配列
    this.spectrumSampleRate = 48000;

    this._bindEvents();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /** リアルタイム FFT スペクトラムデータをセットして再描画する */
  setSpectrum(floatDbArray, sampleRate = 48000) {
    this.spectrumSampleRate = sampleRate;
    if (!floatDbArray) {
      this.spectrumDb = null;
      this.spectrumPeakDb = null;
      this.draw();
      return;
    }
    if (!this.spectrumPeakDb || this.spectrumPeakDb.length !== floatDbArray.length) {
      this.spectrumPeakDb = new Float32Array(floatDbArray.length).fill(-120);
    }
    this.spectrumDb = floatDbArray;
    for (let i = 0; i < floatDbArray.length; i++) {
      const v = floatDbArray[i];
      if (v > this.spectrumPeakDb[i]) {
        this.spectrumPeakDb[i] = v;
      } else {
        this.spectrumPeakDb[i] = Math.max(-120, this.spectrumPeakDb[i] - 0.35);
      }
    }
    this.draw();
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this.draw();
  }

  setBands(bands) {
    this.bands = bands;
    this.draw();
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.width = Math.max(300, rect.width);
    this.height = Math.max(120, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  /** 周波数 (20Hz〜20kHz 対数軸) を Canvas の X 座標に変換 */
  freqToX(freq) {
    const padL = 42;
    const padR = 16;
    const w = this.width - padL - padR;
    const norm = Math.log10(Math.max(this.minFreq, Math.min(this.maxFreq, freq)) / this.minFreq) /
      Math.log10(this.maxFreq / this.minFreq);
    return padL + norm * w;
  }

  /** Canvas の X 座標を周波数 (Hz) に逆変換 */
  xToFreq(x) {
    const padL = 42;
    const padR = 16;
    const w = this.width - padL - padR;
    const norm = Math.max(0, Math.min(1, (x - padL) / w));
    return this.minFreq * Math.pow(this.maxFreq / this.minFreq, norm);
  }

  /** ゲイン (-18dB〜+18dB) を Canvas の Y 座標に変換 */
  dbToY(db) {
    const padT = 16;
    const padB = 24;
    const h = this.height - padT - padB;
    const norm = (this.maxDb - Math.max(this.minDb, Math.min(this.maxDb, db))) / (this.maxDb - this.minDb);
    return padT + norm * h;
  }

  /** Canvas の Y 座標をゲイン (dB) に逆変換 */
  yToDb(y) {
    const padT = 16;
    const padB = 24;
    const h = this.height - padT - padB;
    const norm = Math.max(0, Math.min(1, (y - padT) / h));
    return this.maxDb - norm * (this.maxDb - this.minDb);
  }

  /** RBJ Audio EQ Cookbook に基づき、Peaking / LowShelf / HighShelf のバイカッド係数を算出 */
  _biquadCoeffs(type, freq, gainDb, Q) {
    const fs = this.sampleRate;
    const f0 = Math.max(20, Math.min(fs * 0.48, freq));
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * f0) / fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const q = Math.max(0.5, Math.min(16, Q || 1));

    let b0, b1, b2, a0, a1, a2;
    if (type === 'lowshelf') {
      const alpha = (sinW0 / 2) * Math.sqrt((A + 1 / A) * (1 / 0.707 - 1) + 2);
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosW0);
      b2 = A * ((A + 1) - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = (A + 1) + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * ((A - 1) + (A + 1) * cosW0);
      a2 = (A + 1) + (A - 1) * cosW0 - twoSqrtAAlpha;
    } else if (type === 'highshelf') {
      const alpha = (sinW0 / 2) * Math.sqrt((A + 1 / A) * (1 / 0.707 - 1) + 2);
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosW0);
      b2 = A * ((A + 1) + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = (A + 1) - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * ((A - 1) - (A + 1) * cosW0);
      a2 = (A + 1) - (A - 1) * cosW0 - twoSqrtAAlpha;
    } else {
      const alpha = sinW0 / (2 * q);
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
  }

  /** 指定周波数におけるバイカッドフィルタの振幅応答 (dB) を計算 */
  _magDb(coeffs, freq) {
    const w = (2 * Math.PI * freq) / this.sampleRate;
    const phi = Math.sin(w / 2);
    const phi2 = phi * phi;
    const { b0, b1, b2, a1, a2 } = coeffs;
    const num = Math.pow(b0 + b1 + b2, 2) - 4 * (b0 * b1 + 4 * b0 * b2 + b1 * b2) * phi2 + 16 * b0 * b2 * phi2 * phi2;
    const den = Math.pow(1 + a1 + a2, 2) - 4 * (a1 + 4 * a2 + a1 * a2) * phi2 + 16 * a2 * phi2 * phi2;
    const ratio = Math.max(1e-12, num / Math.max(1e-12, den));
    return 10 * Math.log10(ratio);
  }

  /** グリッド・合成EQカーブ・各バンドの操作ポイントを Canvas に描画 */
  draw() {
    const ctx = this.ctx;
    if (!ctx || !this.width) return;

    ctx.clearRect(0, 0, this.width, this.height);

    // Grid lines
    const freqTicks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
    const dbTicks = [-18, -12, -6, 0, 6, 12, 18];

    ctx.font = '10px Consolas, monospace';
    ctx.textAlign = 'center';
    for (const f of freqTicks) {
      const x = this.freqToX(f);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 14);
      ctx.lineTo(x, this.height - 22);
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      const label = f >= 1000 ? `${f / 1000}k` : `${f}`;
      ctx.fillText(label, x, this.height - 8);
    }

    ctx.textAlign = 'right';
    for (const d of dbTicks) {
      const y = this.dbToY(d);
      ctx.strokeStyle = d === 0 ? 'rgba(148, 163, 184, 0.35)' : 'rgba(148, 163, 184, 0.1)';
      ctx.lineWidth = d === 0 ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(40, y);
      ctx.lineTo(this.width - 14, y);
      ctx.stroke();

      ctx.fillStyle = d === 0 ? '#94a3b8' : '#64748b';
      ctx.fillText(`${d > 0 ? '+' : ''}${d}`, 35, y + 3);
    }

    // リアルタイム FFT スペクトラム（FabFilter 風に EQ カーブの背後に重ね描き）
    if (this.spectrumDb && this.spectrumDb.length > 0) {
      const padL = 42;
      const padR = 16;
      const padT = 16;
      const padB = 24;
      const plotW = this.width - padL - padR;
      const plotH = this.height - padT - padB;
      const bottomY = padT + plotH;
      const bins = this.spectrumDb.length;
      const nyquist = this.spectrumSampleRate / 2;
      const specMinDb = -90;
      const specMaxDb = -6;
      const mapSpecY = (db) => {
        const n = Math.max(0, Math.min(1, (db - specMinDb) / (specMaxDb - specMinDb)));
        return bottomY - n * plotH;
      };

      const pts = [];
      const peakPts = [];
      const cols = Math.min(200, Math.floor(plotW / 2));
      for (let i = 0; i <= cols; i++) {
        const x = padL + (i / cols) * plotW;
        const f = this.xToFreq(x);
        const binF = (f / nyquist) * bins;
        const idx0 = Math.max(1, Math.min(bins - 1, Math.floor(binF)));
        const idx1 = Math.min(bins - 1, idx0 + 1);
        const frac = binF - idx0;
        const db = this.spectrumDb[idx0] * (1 - frac) + this.spectrumDb[idx1] * frac;
        const pk = this.spectrumPeakDb[idx0] * (1 - frac) + this.spectrumPeakDb[idx1] * frac;
        pts.push([x, mapSpecY(db)]);
        peakPts.push([x, mapSpecY(pk)]);
      }

      // スペクトラム塗りつぶし（シアン〜パープルの控えめなグラデーション）
      const grad = ctx.createLinearGradient(0, padT, 0, bottomY);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.32)');
      grad.addColorStop(0.55, 'rgba(52, 211, 153, 0.18)');
      grad.addColorStop(1, 'rgba(52, 211, 153, 0.02)');

      ctx.beginPath();
      ctx.moveTo(pts[0][0], bottomY);
      for (const [x, y] of pts) ctx.lineTo(x, y);
      ctx.lineTo(pts[pts.length - 1][0], bottomY);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // スペクトラム輪郭線
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // ピークホールド線
      ctx.beginPath();
      peakPts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }

    // Precompute active biquads
    const activeCoeffs = this.bands.map((b) => {
      if (b.enabled === false) return null;
      return this._biquadCoeffs(b.type || 'peaking', b.freq, b.gainDb, b.q);
    });

    const padL = 42;
    const padR = 16;
    const plotW = this.width - padL - padR;
    const samples = Math.min(280, Math.floor(plotW / 2));
    const zeroY = this.dbToY(0);

    // Draw summed response curve
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const x = padL + (i / samples) * plotW;
      const f = this.xToFreq(x);
      let totalDb = 0;
      for (const c of activeCoeffs) {
        if (c) totalDb += this._magDb(c, f);
      }
      const y = this.dbToY(totalDb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    // Filled area under/over 0dB
    ctx.save();
    ctx.lineTo(padL + plotW, zeroY);
    ctx.lineTo(padL, zeroY);
    ctx.closePath();
    ctx.fillStyle = this.enabled ? 'rgba(56, 189, 248, 0.14)' : 'rgba(148, 163, 184, 0.06)';
    ctx.fill();
    ctx.restore();

    // Curve stroke
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const x = padL + (i / samples) * plotW;
      const f = this.xToFreq(x);
      let totalDb = 0;
      for (const c of activeCoeffs) {
        if (c) totalDb += this._magDb(c, f);
      }
      const y = this.dbToY(totalDb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = this.enabled ? '#38bdf8' : '#64748b';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Draw control points
    this.bands.forEach((b, idx) => {
      const x = this.freqToX(b.freq);
      const y = this.dbToY(b.gainDb);
      const isHot = idx === this.dragIndex || idx === this.hoverIndex;
      const r = isHot ? 8 : 6;

      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = b.enabled === false ? '#334155' : (b.color || '#38bdf8');
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isHot ? '#ffffff' : '#0b0e14';
      ctx.stroke();

      ctx.fillStyle = '#0b0e14';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(idx + 1), x, y + 3);
    });
  }

  /** マウス座標から最も近いEQバンドポイントのインデックスを判定 */
  _hitTest(mx, my) {
    let best = -1;
    let bestDist = 16;
    this.bands.forEach((b, idx) => {
      const dx = this.freqToX(b.freq) - mx;
      const dy = this.dbToY(b.gainDb) - my;
      const d = Math.hypot(dx, dy);
      if (d < bestDist) {
        bestDist = d;
        best = idx;
      }
    });
    return best;
  }

  /** ドラッグ操作（Freq/Gain）およびホイール操作（Q幅）のイベントを登録 */
  _bindEvents() {
    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    this.canvas.addEventListener('mousedown', (e) => {
      const { x, y } = getPos(e);
      const hit = this._hitTest(x, y);
      if (hit >= 0) {
        this.dragIndex = hit;
        this.draw();
      }
    });

    window.addEventListener('mousemove', (e) => {
      const { x, y } = getPos(e);
      if (this.dragIndex >= 0) {
        const b = this.bands[this.dragIndex];
        const newFreq = Math.round(Math.max(b.minFreq || 20, Math.min(b.maxFreq || 20000, this.xToFreq(x))));
        const newGain = Math.round(this.yToDb(y) * 10) / 10;
        b.freq = newFreq;
        b.gainDb = Math.max(-18, Math.min(18, newGain));
        this.draw();
        this.onChange(this.dragIndex, { freq: b.freq, gainDb: b.gainDb, q: b.q });
      } else {
        const hit = this._hitTest(x, y);
        if (hit !== this.hoverIndex) {
          this.hoverIndex = hit;
          this.canvas.style.cursor = hit >= 0 ? 'grab' : 'default';
          this.draw();
        }
      }
    });

    window.addEventListener('mouseup', () => {
      if (this.dragIndex >= 0) {
        this.dragIndex = -1;
        this.draw();
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      const { x, y } = getPos(e);
      const hit = this._hitTest(x, y);
      if (hit >= 0) {
        e.preventDefault();
        const b = this.bands[hit];
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        b.q = Math.max(0.5, Math.min(16, Math.round(b.q * factor * 100) / 100));
        this.draw();
        this.onChange(hit, { freq: b.freq, gainDb: b.gainDb, q: b.q });
      }
    }, { passive: false });
  }
}

window.ParametricEqCanvas = ParametricEqCanvas;
