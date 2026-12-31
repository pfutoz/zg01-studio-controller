'use strict';

// プロマスタリング・ステレオビジュアライザー (EffeTune-inspired 3-Panel Suite)
// 1) 左: デュアル L/R スムース対数スペクトラム (20Hz-20kHz, -84..0 dB) + ピークホールド細線
// 2) 右上: ステレオ・ベクタースコープ (L+/R+/R-/L-) + LR Correlation 縦相関バー + LR Balance (dB)
// 3) 右下: LUFS ラウドネス・アナログアークメーター 2連 (Momentary 400ms / Short-Term 3s, -32..-8 LUFS)

(function () {
  const MIN_HZ = 20;
  const MAX_HZ = 20000;
  const MIN_DB = -84;
  const MAX_DB = 0;
  const FREQ_TICKS = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const DB_TICKS = [-12, -24, -36, -48, -60, -72, -84];

  function hzToNorm(hz) {
    return Math.log10(Math.max(MIN_HZ, Math.min(MAX_HZ, hz)) / MIN_HZ) / Math.log10(MAX_HZ / MIN_HZ);
  }

  function normToHz(t) {
    return MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, t);
  }

  function fmtHz(hz) {
    return hz >= 1000 ? `${hz / 1000}k` : String(hz);
  }

  class ProMasteringVisualizer {
    constructor(containerEl, opts = {}) {
      this.container = containerEl;
      this.getStereoSource = opts.getStereoSource || (() => null);
      this.onResync = opts.onResync || null;
      this.active = false;
      this._rafId = null;

      // スムース対数スペクトラム用 220 点グリッド
      this.numPts = 220;
      this.smoothL = new Float32Array(this.numPts).fill(MIN_DB);
      this.smoothR = new Float32Array(this.numPts).fill(MIN_DB);
      this.peakL = new Float32Array(this.numPts).fill(MIN_DB);
      this.peakR = new Float32Array(this.numPts).fill(MIN_DB);

      // ステレオ相関・バランス・LUFS 状態
      this.corrSmooth = 1.0;
      this.balDbSmooth = 0.0;
      this.momentaryBuf = []; // ~24 frames (400ms @ 60fps)
      this.shortTermBuf = []; // ~180 frames (3.0s @ 60fps)
      this.lufsM = -60;
      this.lufsS = -60;
      this.lufsMPeak = -60;
      this.lufsSPeak = -60;
      this.peakDecayHold = true;

      this._buildDom();
    }

    _buildDom() {
      if (!this.container) return;
      this.container.innerHTML = `
        <div class="pro-viz-layout">
          <!-- 左パネル：デュアル L/R スムース対数スペクトラム -->
          <div class="pro-viz-card pro-viz-spec-card">
            <div class="pro-viz-card-head">
              <span class="pv-title">DUAL L/R SPECTRUM ANALYZER</span>
              <div class="pv-legend">
                <span class="pv-leg-l">● L Ch</span>
                <span class="pv-leg-r">● R Ch</span>
                <button type="button" class="btn-mini" id="btn-pv-resync" title="Windows 出力変更後などに波形が止まったら再取得">Re-sync</button>
                <button type="button" class="btn-mini" id="btn-pv-reset-peak" title="ピークホールド曲線をリセット">Peak Clear</button>
              </div>
            </div>
            <div class="pro-viz-canvas-wrap spec-wrap">
              <canvas id="pv-spectrum-canvas"></canvas>
            </div>
          </div>

          <!-- 右カラム：ベクタースコープ + LUFS メーター -->
          <div class="pro-viz-right-col">
            <!-- 右上：ステレオ・ベクタースコープ (Goniometer + Correlation + Balance) -->
            <div class="pro-viz-card pro-viz-stereo-card">
              <div class="pro-viz-canvas-wrap stereo-wrap">
                <canvas id="pv-stereo-canvas"></canvas>
              </div>
            </div>

            <!-- 右下：LUFS ラウドネス・アークメーター 2連 -->
            <div class="pro-viz-card pro-viz-lufs-card">
              <div class="pro-viz-canvas-wrap lufs-wrap">
                <canvas id="pv-lufs-canvas"></canvas>
              </div>
            </div>
          </div>
        </div>
      `;

      this.specCanvas = this.container.querySelector('#pv-spectrum-canvas');
      this.stereoCanvas = this.container.querySelector('#pv-stereo-canvas');
      this.lufsCanvas = this.container.querySelector('#pv-lufs-canvas');

      this.container.querySelector('#btn-pv-reset-peak')?.addEventListener('click', () => {
        this.peakL.fill(MIN_DB);
        this.peakR.fill(MIN_DB);
        this.lufsMPeak = -60;
        this.lufsSPeak = -60;
      });
      this.container.querySelector('#btn-pv-resync')?.addEventListener('click', () => {
        if (typeof this.onResync === 'function') this.onResync();
      });
    }

    setActive(flag) {
      this.active = Boolean(flag);
      if (this.active) {
        this.resize();
        if (!this._rafId) this._startLoop();
      } else if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const c of [this.specCanvas, this.stereoCanvas, this.lufsCanvas]) {
        if (!c || !c.parentElement) continue;
        const rect = c.parentElement.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) continue;
        c.width = Math.round(rect.width * dpr);
        c.height = Math.round(rect.height * dpr);
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    _startLoop() {
      const tick = () => {
        if (!this.active) {
          this._rafId = null;
          return;
        }
        this._rafId = requestAnimationFrame(tick);
        const quickView = document.getElementById('view-quick');
        if (!quickView || !quickView.classList.contains('active')) return;
        this._updateAndDraw();
      };
      this._rafId = requestAnimationFrame(tick);
    }

    _sampleLogSpectrum(freqDb, sampleRate, outArr) {
      const bins = freqDb.length;
      const nyq = sampleRate / 2;
      const binHz = nyq / bins;
      for (let i = 0; i < this.numPts; i++) {
        const t = i / (this.numPts - 1);
        const hz = normToHz(t);
        // 対数周波数上のガウス幅 (約 1/12 オクターブ) で滑らかに平均化
        const halfOct = Math.pow(2, 1 / 18);
        const loBin = Math.max(1, Math.floor((hz / halfOct) / binHz));
        const hiBin = Math.min(bins - 1, Math.ceil((hz * halfOct) / binHz));
        let sumPow = 0;
        let cnt = 0;
        for (let b = loBin; b <= hiBin; b++) {
          const db = freqDb[b];
          if (Number.isFinite(db) && db > -130) {
            sumPow += Math.pow(10, db / 10);
          }
          cnt++;
        }
        const avgDb = cnt > 0 && sumPow > 1e-14 ? 10 * Math.log10(sumPow / cnt) : MIN_DB - 12;
        outArr[i] = Math.max(MIN_DB - 10, Math.min(MAX_DB, avgDb));
      }
      // 3点移動平均でさらに美しいアナライザー曲線に整形
      for (let pass = 0; pass < 2; pass++) {
        let prev = outArr[0];
        for (let i = 1; i < this.numPts - 1; i++) {
          const cur = outArr[i];
          outArr[i] = prev * 0.25 + cur * 0.5 + outArr[i + 1] * 0.25;
          prev = cur;
        }
      }
    }

    _updateAndDraw() {
      const src = this.getStereoSource();
      let hasData = false;
      let timeL = null;
      let timeR = null;

      if (src && src.active && src.analyserL && src.analyserR) {
        hasData = true;
        src.analyserL.getFloatFrequencyData(src.freqL);
        src.analyserR.getFloatFrequencyData(src.freqR);
        src.analyserL.getFloatTimeDomainData(src.timeL);
        src.analyserR.getFloatTimeDomainData(src.timeR);
        timeL = src.timeL;
        timeR = src.timeR;

        const sr = src.ctx?.sampleRate || 48000;
        this._sampleLogSpectrum(src.freqL, sr, this.smoothL);
        this._sampleLogSpectrum(src.freqR, sr, this.smoothR);

        // ピークホールド更新（ゆっくり減衰）
        for (let i = 0; i < this.numPts; i++) {
          this.peakL[i] = Math.max(this.smoothL[i], this.peakL[i] - 0.14);
          this.peakR[i] = Math.max(this.smoothR[i], this.peakR[i] - 0.14);
        }

        // 相関・左右バランス・LUFS 計算
        let sumL2 = 0;
        let sumR2 = 0;
        let sumLR = 0;
        const n = Math.min(timeL.length, 1024);
        for (let i = 0; i < n; i++) {
          const l = timeL[i];
          const r = timeR[i];
          sumL2 += l * l;
          sumR2 += r * r;
          sumLR += l * r;
        }
        const rmsL = Math.sqrt(sumL2 / n);
        const rmsR = Math.sqrt(sumR2 / n);
        const energy = (sumL2 + sumR2) / (2 * n);

        if (sumL2 > 1e-9 && sumR2 > 1e-9) {
          const corr = sumLR / Math.sqrt(sumL2 * sumR2);
          this.corrSmooth += (corr - this.corrSmooth) * 0.2;
        } else {
          this.corrSmooth += (1.0 - this.corrSmooth) * 0.08;
        }

        if (rmsL > 1e-5 || rmsR > 1e-5) {
          const balDb = Math.max(-12, Math.min(12, 20 * Math.log10((rmsR + 1e-6) / (rmsL + 1e-6))));
          this.balDbSmooth += (balDb - this.balDbSmooth) * 0.18;
        } else {
          this.balDbSmooth *= 0.9;
        }

        // LUFS 近似 (ITU-R BS.1770: -0.691 + 10*log10(mean_square))
        this.momentaryBuf.push(energy);
        if (this.momentaryBuf.length > 24) this.momentaryBuf.shift();
        this.shortTermBuf.push(energy);
        if (this.shortTermBuf.length > 180) this.shortTermBuf.shift();

        const avgM = this.momentaryBuf.reduce((a, b) => a + b, 0) / this.momentaryBuf.length;
        const avgS = this.shortTermBuf.reduce((a, b) => a + b, 0) / this.shortTermBuf.length;
        const targetM = avgM > 1e-10 ? -0.691 + 10 * Math.log10(avgM) : -60;
        const targetS = avgS > 1e-10 ? -0.691 + 10 * Math.log10(avgS) : -60;
        this.lufsM += (targetM - this.lufsM) * 0.25;
        this.lufsS += (targetS - this.lufsS) * 0.12;
        this.lufsMPeak = Math.max(this.lufsM, this.lufsMPeak - 0.06);
        this.lufsSPeak = Math.max(this.lufsS, this.lufsSPeak - 0.04);
      } else {
        for (let i = 0; i < this.numPts; i++) {
          this.smoothL[i] += (MIN_DB - 6 - this.smoothL[i]) * 0.12;
          this.smoothR[i] += (MIN_DB - 6 - this.smoothR[i]) * 0.12;
          this.peakL[i] = Math.max(MIN_DB - 6, this.peakL[i] - 0.25);
          this.peakR[i] = Math.max(MIN_DB - 6, this.peakR[i] - 0.25);
        }
        this.lufsM += (-60 - this.lufsM) * 0.1;
        this.lufsS += (-60 - this.lufsS) * 0.08;
      }

      this._drawSpectrum(hasData);
      this._drawStereoScope(timeL, timeR, hasData);
      this._drawLufsMeters();
    }

    _drawSpectrum(hasData) {
      const c = this.specCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.width / dpr;
      const h = c.height / dpr;
      if (w < 40 || h < 40) return;

      const padL = 44;
      const padR = 14;
      const padT = 10;
      const padB = 26;
      const gw = w - padL - padR;
      const gh = h - padT - padB;

      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);

      // グリッド（縦：周波数 / 横：dB）
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      ctx.font = '600 10px Consolas, monospace';
      ctx.fillStyle = '#7b8da6';

      for (const db of DB_TICKS) {
        const y = padT + ((MAX_DB - db) / (MAX_DB - MIN_DB)) * gh;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + gw, y);
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.fillText(String(db), padL - 6, y + 3.5);
      }

      for (const hz of FREQ_TICKS) {
        const x = padL + hzToNorm(hz) * gw;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + gh);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillText(fmtHz(hz), x, h - 10);
      }

      // 軸ラベル
      ctx.save();
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 10px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Frequency (Hz)', padL + gw / 2, h - 1);
      ctx.translate(12, padT + gh / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText('Level (dB)', 0, 0);
      ctx.restore();

      // クリッピング領域内で 4 本の滑らかカーブを描画（Peak L/R 細線 + Live L/R 太線）
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, gw, gh);
      ctx.clip();

      const drawCurve = (arr, color, lineWidth, alpha = 1) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.globalAlpha = alpha;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let i = 0; i < this.numPts; i++) {
          const x = padL + (i / (this.numPts - 1)) * gw;
          const db = Math.max(MIN_DB - 4, Math.min(MAX_DB, arr[i]));
          const y = padT + ((MAX_DB - db) / (MAX_DB - MIN_DB)) * gh;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      };

      drawCurve(this.peakL, '#f59e0b', 1.1, 0.55);
      drawCurve(this.peakR, '#67e8f9', 1.1, 0.65);
      drawCurve(this.smoothL, '#f97316', 2.0, 0.92);
      drawCurve(this.smoothR, '#38bdf8', 2.1, 0.98);
      ctx.restore();

      if (!hasData) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
        ctx.font = '600 11px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('FFT を ON にすると再生音の L/R スペクトラムが表示されます', padL + gw / 2, padT + gh / 2);
      }
    }

    _drawStereoScope(timeL, timeR, hasData) {
      const c = this.stereoCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.width / dpr;
      const h = c.height / dpr;
      if (w < 60 || h < 60) return;

      // 残光を残しつつ暗転クリア
      ctx.fillStyle = 'rgba(9, 13, 20, 0.42)';
      ctx.fillRect(0, 0, w, h);

      // 左側：LR Correlation 縦バー領域
      const corrX = 12;
      const corrW = 10;
      const corrTop = 14;
      const corrH = h - 42;
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(corrX, corrTop, corrW, corrH);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.strokeRect(corrX, corrTop, corrW, corrH);

      const midY = corrTop + corrH / 2;
      const corrClamped = Math.max(-1, Math.min(1, this.corrSmooth));
      const barY = midY - corrClamped * (corrH / 2);
      ctx.fillStyle = corrClamped < -0.1 ? '#ef4444' : (corrClamped < 0.25 ? '#f59e0b' : '#2563eb');
      if (corrClamped >= 0) {
        ctx.fillRect(corrX + 1, barY, corrW - 2, midY - barY);
      } else {
        ctx.fillRect(corrX + 1, midY, corrW - 2, barY - midY);
      }

      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 9px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(' 0.5', corrX + 14, corrTop + corrH * 0.25 + 3);
      ctx.fillText(' 0.0', corrX + 14, midY + 3);
      ctx.fillText('-0.5', corrX + 14, corrTop + corrH * 0.75 + 3);

      // 縦ラベル "LR Correlation"
      ctx.save();
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 9px "Segoe UI", sans-serif';
      ctx.translate(8, corrTop + corrH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.fillText('Correlation', 0, 0);
      ctx.restore();

      // 中央〜右：ひし形ゴニオメーター (L+ / R+ / R- / L-)
      const cx = (w + 42) / 2;
      const cy = (h - 28) / 2 + 4;
      const rad = Math.min((w - 64) / 2, (h - 46) / 2) - 4;

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, cy - rad);
      ctx.lineTo(cx + rad, cy);
      ctx.lineTo(cx, cy + rad);
      ctx.lineTo(cx - rad, cy);
      ctx.closePath();
      ctx.stroke();

      // 対角軸
      ctx.beginPath();
      ctx.moveTo(cx - rad * 0.78, cy - rad * 0.78);
      ctx.lineTo(cx + rad * 0.78, cy + rad * 0.78);
      ctx.moveTo(cx + rad * 0.78, cy - rad * 0.78);
      ctx.lineTo(cx - rad * 0.78, cy + rad * 0.78);
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 10px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('L+', cx - rad * 0.52, cy - rad * 0.45);
      ctx.fillText('R+', cx + rad * 0.52, cy - rad * 0.45);
      ctx.fillText('R-', cx - rad * 0.52, cy + rad * 0.55);
      ctx.fillText('L-', cx + rad * 0.52, cy + rad * 0.55);

      // リサージュ波形プロット
      if (hasData && timeL && timeR) {
        ctx.save();
        ctx.strokeStyle = '#38e8ff';
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 4;
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        const step = 3;
        const count = Math.min(timeL.length, 900);
        for (let i = 0; i < count; i += step) {
          const l = timeL[i];
          const r = timeR[i];
          const sx = (r - l) * 0.7071 * rad * 1.65;
          const sy = -(l + r) * 0.7071 * rad * 1.65;
          const px = cx + Math.max(-rad, Math.min(rad, sx));
          const py = cy + Math.max(-rad, Math.min(rad, sy));
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }

      // 下部：LR Balance (dB) スケール (-12 .. +12)
      const balY = h - 18;
      const balW = Math.min(180, w - 76);
      const balX0 = cx - balW / 2;
      ctx.fillStyle = '#7b8da6';
      ctx.font = '600 9px Consolas, monospace';
      ctx.textAlign = 'center';
      [-12, -6, 0, 6, 12].forEach((v) => {
        const x = balX0 + ((v + 12) / 24) * balW;
        ctx.fillText(String(v), x, balY);
      });
      const balPos = balX0 + ((this.balDbSmooth + 12) / 24) * balW;
      ctx.fillStyle = '#38e8ff';
      ctx.fillRect(Math.min(cx, balPos), balY - 12, Math.max(2, Math.abs(balPos - cx)), 3);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 9px "Segoe UI", sans-serif';
      ctx.fillText('LR Balance (dB)', cx, h - 4);
    }

    _drawLufsMeters() {
      const c = this.lufsCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.width / dpr;
      const h = c.height / dpr;
      if (w < 80 || h < 50) return;

      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);

      const drawArcMeter = (cx, title, sub, valLufs, peakLufs) => {
        const cy = h - 10;
        const r = Math.min(w * 0.21, h - 28);
        const startA = Math.PI * 1.12;
        const endA = Math.PI * 1.88;
        const minL = -32;
        const maxL = -8;
        const valToAngle = (v) => {
          const frac = Math.max(0, Math.min(1, (v - minL) / (maxL - minL)));
          return startA + frac * (endA - startA);
        };

        // タイトル
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '700 10.5px "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(title, cx - r - 12, 13);
        ctx.fillStyle = '#64748b';
        ctx.font = '600 9.5px "Segoe UI", sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(sub, cx + r + 12, 13);

        // ベースアーク
        ctx.strokeStyle = '#1e293b';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(cx, cy, r, startA, endA);
        ctx.stroke();

        // 値アーク（-14 LUFS 超えはアンバー/レッド）
        const curA = valToAngle(valLufs);
        if (valLufs > minL) {
          ctx.strokeStyle = valLufs > -11 ? '#ef4444' : (valLufs > -14 ? '#f59e0b' : '#38bdf8');
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.arc(cx, cy, r, startA, curA);
          ctx.stroke();
        }

        // 目盛り (-32, -26, -20, -14, -8)
        const marks = [-32, -26, -20, -14, -8];
        ctx.font = '700 8.5px Consolas, monospace';
        ctx.textAlign = 'center';
        for (const m of marks) {
          const a = valToAngle(m);
          const x1 = cx + Math.cos(a) * (r - 5);
          const y1 = cy + Math.sin(a) * (r - 5);
          const x2 = cx + Math.cos(a) * (r + 4);
          const y2 = cy + Math.sin(a) * (r + 4);
          ctx.strokeStyle = m === -14 ? '#fbbf24' : '#64748b';
          ctx.lineWidth = m === -14 ? 2 : 1;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          const tx = cx + Math.cos(a) * (r + 13);
          const ty = cy + Math.sin(a) * (r + 13) + 3;
          ctx.fillStyle = m === -14 ? '#ffffff' : '#7b8da6';
          ctx.fillText(String(m), tx, ty);
        }

        // 指針
        const nx = cx + Math.cos(curA) * (r - 2);
        const ny = cy + Math.sin(curA) * (r - 2);
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(nx, ny);
        ctx.stroke();

        // デジタル LUFS 値
        ctx.fillStyle = '#38e8ff';
        ctx.font = '700 10px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(valLufs <= -55 ? '--.- LUFS' : `${valLufs.toFixed(1)} LUFS`, cx, cy - 4);
      };

      drawArcMeter(w * 0.26, 'Program', 'Momentary', this.lufsM, this.lufsMPeak);
      drawArcMeter(w * 0.74, 'Short-Term', '3s Avg', this.lufsS, this.lufsSPeak);
    }
  }

  window.ProMasteringVisualizer = ProMasteringVisualizer;
})();
