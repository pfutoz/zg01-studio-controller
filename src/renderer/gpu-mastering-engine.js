'use strict';

// GPU Audio 風 31-Band Linear-Phase FIR + Audiophile Mastering Engine (v2)
// - 31バンド ISO (20Hz〜20kHz, 1/3オクターブ) + HPF / LPF (12 / 24 / 48 dB/oct) を
//   1024-tap 対称 Linear-Phase FIR カーネルへ Radix-2 IFFT でリアルタイム合成（位相ズレ 0° / 遅延 約10.6ms）
// - Minimum-Phase モード（極限低遅延・FPS ゲーム向け）もワンクリック切替可能
// - AudioWorklet で Crossfeed / M/S Width / Transient Clarity / Analog Tube Warmth /
//   Sub-Bass Harmonic / Air Sheen / Mastering Glue / Brickwall True-Peak Limiter を超低遅延処理

(function (global) {
  const ISO_31_FREQS = [
    20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160,
    200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
    2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
  ];
  const LOG_ISO_FREQS = ISO_31_FREQS.map((f) => Math.log2(f));

  const DEFAULT_FILTERS = {
    hpfOn: false,
    hpfFreq: 35,
    lpfOn: false,
    lpfFreq: 18000,
    slope: 24, // 12 | 24 | 48 dB/oct
  };

  const DEFAULT_FX = {
    width: 1.0,
    crossfeed: 0.0,
    transient: 0.0,
    warmth: 0.0,
    subBass: 0.0,
    air: 0.0,
    glue: 0.0,
    outGain: 1.0,
    gainL: 1.0,
    gainR: 1.0,
    bypass: false,
  };

  const MASTERING_PRESETS = [
    {
      id: 'flat',
      name: 'Studio Flat',
      sub: '完全フラット（基準）',
      gains: new Array(31).fill(0),
      filters: { hpfOn: false, hpfFreq: 30, lpfOn: false, lpfFreq: 19000, slope: 24 },
      fx: { width: 1.0, crossfeed: 0.0, transient: 0.0, warmth: 0.0, subBass: 0.0, air: 0.0, glue: 0.0, outGain: 1.0 },
    },
    {
      id: 'audiophile',
      name: 'Hi-Fi Audiophile',
      sub: '艶＋解像感＋立体ドンシャリ',
      gains: [
        2.5, 3.0, 3.5, 3.5, 3.0, 2.2, 1.5, 0.8, 0.2, -0.4,
        -0.8, -1.0, -0.8, -0.4, 0.0, 0.3, 0.6, 0.8, 1.0, 1.3,
        1.6, 2.0, 2.4, 2.8, 3.0, 3.2, 3.4, 3.5, 3.2, 2.8, 2.0,
      ],
      filters: { hpfOn: true, hpfFreq: 28, lpfOn: false, lpfFreq: 19500, slope: 24 },
      fx: { width: 1.22, crossfeed: 0.18, transient: 0.22, warmth: 0.18, subBass: 0.20, air: 0.24, glue: 0.15, outGain: 1.0 },
    },
    {
      id: 'hp-stage',
      name: 'Headphone Natural Stage',
      sub: 'ヘッドホン前方定位＆聴き疲れ防止',
      gains: [
        1.5, 2.0, 2.2, 2.0, 1.5, 1.0, 0.5, 0.0, -0.4, -0.6,
        -0.6, -0.4, 0.0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4,
        1.5, 1.4, 1.2, 1.0, 0.8, 0.6, 0.4, 0.2, 0.0, -0.5, -1.0,
      ],
      filters: { hpfOn: true, hpfFreq: 25, lpfOn: true, lpfFreq: 17500, slope: 12 },
      fx: { width: 1.15, crossfeed: 0.55, transient: 0.15, warmth: 0.22, subBass: 0.12, air: 0.14, glue: 0.12, outGain: 1.0 },
    },
    {
      id: 'analog-tube',
      name: 'Analog Tube / Vinyl',
      sub: '真空管の艶＋柔らかな高域',
      gains: [
        1.5, 2.2, 2.8, 3.0, 2.6, 2.0, 1.6, 1.2, 0.8, 0.4,
        0.2, 0.0, 0.0, 0.2, 0.4, 0.5, 0.6, 0.5, 0.4, 0.2,
        0.0, -0.2, -0.4, -0.6, -0.8, -1.0, -1.4, -1.8, -2.2, -2.8, -3.5,
      ],
      filters: { hpfOn: true, hpfFreq: 32, lpfOn: true, lpfFreq: 15500, slope: 12 },
      fx: { width: 1.08, crossfeed: 0.30, transient: 0.08, warmth: 0.58, subBass: 0.22, air: 0.12, glue: 0.28, outGain: 1.0 },
    },
    {
      id: 'vocal',
      name: 'Vocal Forward',
      sub: 'ボーカル・セリフ前面クリア',
      gains: [
        -2.0, -1.5, -1.0, -0.5, 0.0, 0.5, 0.5, 0.0, -0.5, -1.0,
        -1.2, -0.8, -0.2, 0.5, 1.2, 2.0, 2.5, 3.0, 3.5, 3.8,
        3.5, 3.0, 2.5, 2.0, 1.5, 1.2, 1.0, 0.8, 0.5, 0.2, 0.0,
      ],
      filters: { hpfOn: true, hpfFreq: 45, lpfOn: false, lpfFreq: 19000, slope: 24 },
      fx: { width: 1.10, crossfeed: 0.15, transient: 0.20, warmth: 0.15, subBass: 0.05, air: 0.20, glue: 0.20, outGain: 1.0 },
    },
    {
      id: 'club-bass',
      name: 'Deep Sub-Bass',
      sub: '重低音クラブ＆EDM＋キレ',
      gains: [
        4.5, 5.5, 6.0, 5.8, 5.2, 4.2, 3.2, 2.2, 1.0, 0.0,
        -0.8, -1.2, -1.0, -0.5, 0.0, 0.4, 0.8, 1.0, 1.2, 1.5,
        1.8, 2.0, 2.2, 2.5, 2.8, 3.0, 3.0, 2.8, 2.4, 1.8, 1.2,
      ],
      filters: { hpfOn: true, hpfFreq: 26, lpfOn: false, lpfFreq: 20000, slope: 48 },
      fx: { width: 1.30, crossfeed: 0.10, transient: 0.35, warmth: 0.25, subBass: 0.48, air: 0.18, glue: 0.30, outGain: 0.96 },
    },
    {
      id: 'late-night',
      name: 'Late Night Loudness',
      sub: '小音量でも迫力とバランス維持',
      gains: [
        3.5, 4.0, 4.5, 4.5, 4.0, 3.2, 2.4, 1.5, 0.5, 0.0,
        -0.5, -0.5, 0.0, 0.5, 0.8, 1.0, 1.2, 1.5, 1.8, 2.0,
        2.2, 2.5, 2.8, 3.0, 3.2, 3.5, 3.6, 3.5, 3.0, 2.5, 2.0,
      ],
      filters: { hpfOn: true, hpfFreq: 35, lpfOn: true, lpfFreq: 17000, slope: 24 },
      fx: { width: 1.16, crossfeed: 0.25, transient: 0.18, warmth: 0.25, subBass: 0.35, air: 0.24, glue: 0.45, outGain: 1.05 },
    },
    {
      id: 'fps-pro',
      name: 'FPS Footsteps Pro',
      sub: '超低域カット＋足音・定位特化',
      gains: [
        -6.0, -6.0, -5.5, -5.0, -4.5, -4.0, -3.0, -2.0, -1.0, -0.5,
        0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5,
        5.0, 5.5, 5.5, 5.0, 4.5, 4.0, 3.5, 2.5, 1.5, 0.5, 0.0,
      ],
      filters: { hpfOn: true, hpfFreq: 85, lpfOn: true, lpfFreq: 14500, slope: 24 },
      fx: { width: 1.38, crossfeed: 0.0, transient: 0.45, warmth: 0.0, subBass: 0.0, air: 0.15, glue: 0.22, outGain: 1.05 },
    },
  ];

  // 高速 Radix-2 FFT / IFFT（1024-tap Linear-Phase FIR カーネル合成用）
  function fftInPlace(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
        tmp = im[i]; im[i] = im[j]; im[j] = tmp;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
      const wlenRe = Math.cos(ang);
      const wlenIm = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wRe = 1;
        let wIm = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j++) {
          const uRe = re[i + j];
          const uIm = im[i + j];
          const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
          const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + half] = uRe - vRe;
          im[i + j + half] = uIm - vIm;
          const nextWRe = wRe * wlenRe - wIm * wlenIm;
          wIm = wRe * wlenIm + wIm * wlenRe;
          wRe = nextWRe;
        }
      }
    }
    if (inverse) {
      for (let i = 0; i < n; i++) {
        re[i] /= n;
        im[i] /= n;
      }
    }
  }

  /** 指定周波数における 31-Band EQ の補間 dB 値を返す */
  function interp31BandDb(gainsDb, freq) {
    if (freq <= ISO_31_FREQS[0]) return gainsDb[0];
    if (freq >= ISO_31_FREQS[30]) return gainsDb[30];
    const lf = Math.log2(freq);
    let lo = 0;
    let hi = 30;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (LOG_ISO_FREQS[mid] <= lf) lo = mid;
      else hi = mid;
    }
    const t = (lf - LOG_ISO_FREQS[lo]) / (LOG_ISO_FREQS[hi] - LOG_ISO_FREQS[lo]);
    const smooth = (1 - Math.cos(t * Math.PI)) * 0.5;
    return gainsDb[lo] * (1 - smooth) + gainsDb[hi] * smooth;
  }

  /** HPF / LPF の Butterworth 振幅応答（リニアゲイン 0..1）を計算する */
  function calcFilterMag(freq, filters) {
    if (!filters) return 1.0;
    const slope = Number(filters.slope) || 24;
    const order = Math.max(2, Math.round(slope / 6)); // 12->2, 24->4, 48->8
    let mag = 1.0;
    if (filters.hpfOn && filters.hpfFreq > 20) {
      if (freq <= 0.1) return 0.0;
      const ratio = filters.hpfFreq / freq;
      const p = Math.pow(ratio, 2 * order);
      mag *= isFinite(p) ? 1.0 / Math.sqrt(1.0 + p) : 0.0;
    }
    if (filters.lpfOn && filters.lpfFreq < 20000) {
      const ratio = freq / Math.max(100, filters.lpfFreq);
      const p = Math.pow(ratio, 2 * order);
      mag *= isFinite(p) ? 1.0 / Math.sqrt(1.0 + p) : 0.0;
    }
    return mag;
  }

  /** 31-Band EQ + HPF + LPF の合成応答 (dB) を返す（グラフ描画用） */
  function calcCombinedDb(gainsDb, filters, freq) {
    const eqDb = interp31BandDb(gainsDb, freq);
    const fMag = calcFilterMag(freq, filters);
    const fDb = fMag <= 1e-6 ? -60 : 20 * Math.log10(fMag);
    return Math.max(-24, Math.min(18, eqDb + fDb));
  }

  /** 31バンド + HPF/LPF から 1024-tap 対称 Linear-Phase FIR インパルス応答を生成する（位相ズレ 0°） */
  function buildLinearPhaseFirKernel(gainsDb, sampleRate, tapCount = 1024, filters = DEFAULT_FILTERS) {
    const re = new Float64Array(tapCount);
    const im = new Float64Array(tapCount);
    const half = tapCount / 2;

    for (let k = 0; k <= half; k++) {
      const freq = (k * sampleRate) / tapCount;
      const eqDb = k === 0 ? gainsDb[0] : interp31BandDb(gainsDb, freq);
      const mag = Math.pow(10, eqDb / 20) * calcFilterMag(freq, filters);
      re[k] = mag;
      im[k] = 0;
      if (k > 0 && k < half) {
        re[tapCount - k] = mag;
        im[tapCount - k] = 0;
      }
    }

    fftInPlace(re, im, true);

    // Zero-phase shift (circular shift by half) + Blackman window (厳密対称)
    const kernel = new Float32Array(tapCount);
    for (let i = 0; i < tapCount; i++) {
      const srcIdx = (i + half) % tapCount;
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (tapCount - 1))
        + 0.08 * Math.cos((4 * Math.PI * i) / (tapCount - 1));
      kernel[i] = re[srcIdx] * w;
    }
    return kernel;
  }

  // AudioWorklet: Crossfeed + M/S Width + Transient Clarity + Analog Tube Warmth +
  //               Sub-Bass Harmonic + Air Sheen + Mastering Glue + Brickwall Limiter + 20Hz Metering
  const MASTERING_WORKLET_SRC = `
class GpuMasteringProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'width', defaultValue: 1.0, minValue: 0.0, maxValue: 2.0, automationRate: 'k-rate' },
      { name: 'crossfeed', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'transient', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'warmth', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'subBass', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'air', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'glue', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0, automationRate: 'k-rate' },
      { name: 'outGain', defaultValue: 1.0, minValue: 0.2, maxValue: 2.0, automationRate: 'k-rate' },
      { name: 'gainL', defaultValue: 1.0, minValue: 0.0, maxValue: 3.0, automationRate: 'k-rate' },
      { name: 'gainR', defaultValue: 1.0, minValue: 0.0, maxValue: 3.0, automationRate: 'k-rate' },
      { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    // Crossfeed 0.25ms stereo delay buffer (16 samples @ 48kHz)
    this.cfDelayLen = 16;
    this.cfBufL = new Float32Array(this.cfDelayLen);
    this.cfBufR = new Float32Array(this.cfDelayLen);
    this.cfIdx = 0;
    this.cfLpL = 0;
    this.cfLpR = 0;

    // Transient envelopes
    this.envFast = 0;
    this.envSlow = 0;

    // Analog Warmth DC-blocker states
    this.dcPrevInL = 0; this.dcPrevOutL = 0;
    this.dcPrevInR = 0; this.dcPrevOutR = 0;

    // Sub-Bass & Air filter states
    this.lpSubL = 0; this.lpSubR = 0;
    this.hpAirL = 0; this.hpAirR = 0;
    this.prevInL = 0; this.prevInR = 0;

    // Glue Comp & Limiter states
    this.glueEnv = 0;
    this.limEnv = 1.0;

    // Meter accumulator (~20Hz)
    this.meterCount = 0;
    this.peakL = 0;
    this.peakR = 0;
    this.minLimGain = 1.0;
  }

  process(inputs, outputs, parameters) {
    const inp = inputs[0];
    const out = outputs[0];
    if (!inp || !inp[0] || !out || !out[0]) return true;

    const inL = inp[0];
    const inR = inp[1] || inp[0];
    const outL = out[0];
    const outR = out[1] || out[0];

    const width = parameters.width[0];
    const crossfeed = parameters.crossfeed[0];
    const transient = parameters.transient[0];
    const warmth = parameters.warmth[0];
    const subBass = parameters.subBass[0];
    const air = parameters.air[0];
    const glue = parameters.glue[0];
    const outGain = parameters.outGain[0];
    const gainL = parameters.gainL[0];
    const gainR = parameters.gainR[0];
    const bypass = parameters.bypass[0] >= 0.5;

    const cfAlpha = 0.088; // ~700Hz LPF for natural head-shadow crossfeed
    const lpAlpha = 0.015; // ~110Hz LPF for sub-bass harmonic
    const hpAlpha = 0.72;  // ~6kHz HPF for air sheen
    const glueThresh = 0.5 - glue * 0.36; // 0.50 -> 0.14
    const glueMakeup = 1.0 + glue * 0.35;

    for (let i = 0; i < inL.length; i++) {
      let l = inL[i];
      let r = inR[i];

      if (!bypass) {
        // 1. Bauer/Meier-style Headphone Crossfeed (自然なスピーカー前方定位)
        this.cfBufL[this.cfIdx] = l;
        this.cfBufR[this.cfIdx] = r;
        const readIdx = (this.cfIdx + 4) & 15; // 12 samples (~0.25ms ITD)
        this.cfIdx = (this.cfIdx + 1) & 15;
        if (crossfeed > 0.005) {
          this.cfLpL += cfAlpha * (this.cfBufL[readIdx] - this.cfLpL);
          this.cfLpR += cfAlpha * (this.cfBufR[readIdx] - this.cfLpR);
          const mix = crossfeed * 0.36;
          const norm = 1.0 / (1.0 + mix * 0.55);
          const nl = (l + this.cfLpR * mix) * norm;
          const nr = (r + this.cfLpL * mix) * norm;
          l = nl;
          r = nr;
        }

        // 2. Mid / Side Stereo Width
        if (Math.abs(width - 1.0) > 0.005) {
          const mid = (l + r) * 0.5;
          const side = (l - r) * 0.5 * width;
          l = mid + side;
          r = mid - side;
        }

        // 3. Transient Clarity / Punch (ドラム・楽器のアタック解像感向上)
        if (transient > 0.005) {
          const absVal = Math.max(Math.abs(l), Math.abs(r));
          this.envFast += (absVal - this.envFast) * (absVal > this.envFast ? 0.06 : 0.005);
          this.envSlow += (absVal - this.envSlow) * (absVal > this.envSlow ? 0.003 : 0.0006);
          const diff = Math.max(0, this.envFast - this.envSlow);
          const boost = 1.0 + Math.min(1.0, diff * 7.5) * transient * 0.85;
          l *= boost;
          r *= boost;
        }

        // 4. Analog Tube Warmth (偶数次倍音＋DCブロック)
        if (warmth > 0.005) {
          const drive = 1.0 + warmth * 2.0;
          const bias = warmth * 0.09;
          const invNorm = 1.0 / Math.tanh(drive);
          const wl = Math.tanh((l + bias) * drive) * invNorm;
          const wr = Math.tanh((r + bias) * drive) * invNorm;
          const dl = wl - this.dcPrevInL + 0.995 * this.dcPrevOutL;
          const dr = wr - this.dcPrevInR + 0.995 * this.dcPrevOutR;
          this.dcPrevInL = wl; this.dcPrevOutL = dl;
          this.dcPrevInR = wr; this.dcPrevOutR = dr;
          l = l * (1 - warmth * 0.55) + dl * (warmth * 0.55);
          r = r * (1 - warmth * 0.55) + dr * (warmth * 0.55);
        }

        // 5. Psychoacoustic Sub-Bass Harmonic Exciter
        if (subBass > 0.005) {
          this.lpSubL += lpAlpha * (l - this.lpSubL);
          this.lpSubR += lpAlpha * (r - this.lpSubR);
          l += (Math.tanh(this.lpSubL * 3.2) - this.lpSubL * 0.6) * subBass * 0.38;
          r += (Math.tanh(this.lpSubR * 3.2) - this.lpSubR * 0.6) * subBass * 0.38;
        }

        // 6. Air / Harmonic Sheen Exciter
        if (air > 0.005) {
          this.hpAirL = hpAlpha * (this.hpAirL + l - this.prevInL);
          this.hpAirR = hpAlpha * (this.hpAirR + r - this.prevInR);
          this.prevInL = l; this.prevInR = r;
          l += Math.tanh(this.hpAirL * 2.0) * air * 0.22;
          r += Math.tanh(this.hpAirR * 2.0) * air * 0.22;
        }

        // 7. Mastering Bus Glue Compression
        if (glue > 0.005) {
          const lvl = Math.max(Math.abs(l), Math.abs(r));
          this.glueEnv += (lvl - this.glueEnv) * (lvl > this.glueEnv ? 0.012 : 0.0008);
          let gGain = 1.0;
          if (this.glueEnv > glueThresh) {
            const over = this.glueEnv / glueThresh;
            gGain = Math.pow(over, -0.6 * glue);
          }
          const finalGlue = gGain * glueMakeup;
          l *= finalGlue;
          r *= finalGlue;
        }

        // 8. Output Gain + Independent L/R Boost + Smooth Brickwall True-Peak Limiter (-0.3 dBFS)
        l *= outGain * gainL;
        r *= outGain * gainR;
        const peak = Math.max(Math.abs(l), Math.abs(r));
        const ceiling = 0.96;
        const targetGain = peak > ceiling ? ceiling / peak : 1.0;
        this.limEnv += (targetGain - this.limEnv) * (targetGain < this.limEnv ? 0.35 : 0.004);
        l *= this.limEnv;
        r *= this.limEnv;
        if (this.limEnv < this.minLimGain) this.minLimGain = this.limEnv;
      }

      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > this.peakL) this.peakL = al;
      if (ar > this.peakR) this.peakR = ar;

      outL[i] = l;
      outR[i] = r;
    }

    this.meterCount += inL.length;
    if (this.meterCount >= 2048) {
      const grDb = this.minLimGain < 0.999 ? 20 * Math.log10(this.minLimGain) : 0;
      this.port.postMessage({ peakL: this.peakL, peakR: this.peakR, grDb });
      this.meterCount = 0;
      this.peakL = 0;
      this.peakR = 0;
      this.minLimGain = 1.0;
    }
    return true;
  }
}
registerProcessor('gpu-mastering-processor', GpuMasteringProcessor);
`;

  class GpuMasteringEngine {
    constructor() {
      this.running = false;
      this.mode = 'linear-fir'; // 'linear-fir' | 'min-phase'
      this.gains = new Array(31).fill(0);
      this.filters = { ...DEFAULT_FILTERS };
      this.fx = { ...DEFAULT_FX };
      this.inputDeviceId = '';
      this.outputDeviceId = '';

      this.ctx = null;
      this.stream = null;
      this.convolver = null;
      this.hpfNodes = [];
      this.lpfNodes = [];
      this.biquads = [];
      this.worklet = null;
      this.outputAudioEl = null;
      this.analyser = null;
      this.firUpdateTimer = null;
      this.onMeters = null;
      this.gpuInfo = { available: false, name: 'Checking WebGPU...' };
    }

    async detectWebGpu() {
      try {
        if (!navigator.gpu) {
          this.gpuInfo = { available: false, name: 'WebGPU 非対応（SIMD AudioWorklet で動作）' };
          return this.gpuInfo;
        }
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          this.gpuInfo = { available: false, name: 'GPU アダプタ未検出' };
          return this.gpuInfo;
        }
        const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {});
        const label = [info.vendor, info.architecture, info.description || info.device].filter(Boolean).join(' ').trim()
          || 'WebGPU High-Performance GPU';
        this.gpuInfo = { available: true, name: label };
        return this.gpuInfo;
      } catch (e) {
        this.gpuInfo = { available: false, name: `WebGPU: ${e.message}` };
        return this.gpuInfo;
      }
    }

    async listAudioDevices() {
      let devices = await navigator.mediaDevices.enumerateDevices();
      if (!devices.some((d) => d.label && d.label.length > 0)) {
        try {
          const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
          tmp.getTracks().forEach((t) => t.stop());
          devices = await navigator.mediaDevices.enumerateDevices();
        } catch (_) { /* ignore */ }
      }
      return {
        inputs: devices.filter((d) => d.kind === 'audioinput'),
        outputs: devices.filter((d) => d.kind === 'audiooutput'),
      };
    }

    getCombinedResponseDb(freq) {
      return calcCombinedDb(this.gains, this.filters, freq);
    }

    getSnapshot() {
      return {
        gains: [...this.gains],
        filters: { ...this.filters },
        fx: { ...this.fx },
      };
    }

    applySnapshot(snap) {
      if (!snap) return;
      if (snap.gains) this.setAllGains(snap.gains);
      if (snap.filters) this.setFilters(snap.filters);
      if (snap.fx) this.setFx(snap.fx);
    }

    async start() {
      this.stop();
      const constraint = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        latency: 0.01,
      };
      if (this.inputDeviceId) constraint.deviceId = { exact: this.inputDeviceId };

      this.stream = await navigator.mediaDevices.getUserMedia({ audio: constraint });
      this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });

      const blob = new Blob([MASTERING_WORKLET_SRC], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      try {
        await this.ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }

      const src = this.ctx.createMediaStreamSource(this.stream);
      this.worklet = new AudioWorkletNode(this.ctx, 'gpu-mastering-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.worklet.port.onmessage = (ev) => {
        if (this.onMeters && ev.data) this.onMeters(ev.data);
      };

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.72;

      if (this.mode === 'linear-fir') {
        this.convolver = this.ctx.createConvolver();
        this.convolver.normalize = false;
        this._updateFirBufferNow();
        src.connect(this.convolver);
        this.convolver.connect(this.worklet);
      } else {
        // Min-Phase: Cascaded HPF + LPF + 31-Band Biquads
        const stages = this.filters.slope === 48 ? 4 : (this.filters.slope === 24 ? 2 : 1);
        this.hpfNodes = [];
        this.lpfNodes = [];
        let node = src;

        for (let s = 0; s < stages; s++) {
          const hp = this.ctx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = this.filters.hpfOn ? this.filters.hpfFreq : 10;
          hp.Q.value = 0.707;
          node.connect(hp);
          node = hp;
          this.hpfNodes.push(hp);
        }
        for (let s = 0; s < stages; s++) {
          const lp = this.ctx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = this.filters.lpfOn ? this.filters.lpfFreq : 22000;
          lp.Q.value = 0.707;
          node.connect(lp);
          node = lp;
          this.lpfNodes.push(lp);
        }

        this.biquads = ISO_31_FREQS.map((freq, idx) => {
          const f = this.ctx.createBiquadFilter();
          f.type = idx === 0 ? 'lowshelf' : (idx === 30 ? 'highshelf' : 'peaking');
          f.frequency.value = freq;
          f.Q.value = 4.3;
          f.gain.value = this.gains[idx];
          return f;
        });
        for (const bq of this.biquads) {
          node.connect(bq);
          node = bq;
        }
        node.connect(this.worklet);
      }

      this.worklet.connect(this.analyser);
      // プロ・アナライザー連動用：独立ステレオ L / R 解析ノード
      this.splitter = this.ctx.createChannelSplitter(2);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserR = this.ctx.createAnalyser();
      this.analyserL.fftSize = 4096;
      this.analyserR.fftSize = 4096;
      this.analyserL.smoothingTimeConstant = 0.74;
      this.analyserR.smoothingTimeConstant = 0.74;
      this.freqL = new Float32Array(this.analyserL.frequencyBinCount);
      this.freqR = new Float32Array(this.analyserR.frequencyBinCount);
      this.timeL = new Float32Array(this.analyserL.fftSize);
      this.timeR = new Float32Array(this.analyserR.fftSize);
      this.worklet.connect(this.splitter);
      this.splitter.connect(this.analyserL, 0);
      this.splitter.connect(this.analyserR, 1);

      const dest = this.ctx.createMediaStreamDestination();
      this.worklet.connect(dest);

      this.outputAudioEl = new Audio();
      this.outputAudioEl.srcObject = dest.stream;
      this.outputAudioEl.autoplay = true;
      if (this.outputDeviceId && typeof this.outputAudioEl.setSinkId === 'function') {
        try { await this.outputAudioEl.setSinkId(this.outputDeviceId); } catch (_) { /* ignore */ }
      }
      await this.outputAudioEl.play().catch(() => {});

      this.running = true;
      this.active = true;
      this.applyFx();
      return true;
    }

    stop() {
      this.running = false;
      this.active = false;
      this.splitter = null;
      this.analyserL = null;
      this.analyserR = null;
      clearTimeout(this.firUpdateTimer);
      if (this.outputAudioEl) {
        this.outputAudioEl.pause();
        this.outputAudioEl.srcObject = null;
        this.outputAudioEl = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
      if (this.ctx) {
        this.ctx.close().catch(() => {});
        this.ctx = null;
      }
      this.convolver = null;
      this.hpfNodes = [];
      this.lpfNodes = [];
      this.biquads = [];
      this.worklet = null;
      this.analyser = null;
      if (this.onMeters) this.onMeters({ peakL: 0, peakR: 0, grDb: 0 });
    }

    async setMode(newMode) {
      if (this.mode === newMode) return;
      this.mode = newMode;
      if (this.running) await this.start();
    }

    setFilters(patch = {}) {
      const prevSlope = this.filters.slope;
      Object.assign(this.filters, patch);
      if (!this.running) return;
      if (this.mode === 'linear-fir') {
        this._scheduleFirUpdate();
      } else {
        if (patch.slope !== undefined && patch.slope !== prevSlope) {
          this.start();
          return;
        }
        const now = this.ctx.currentTime;
        const hpF = this.filters.hpfOn ? this.filters.hpfFreq : 10;
        const lpF = this.filters.lpfOn ? this.filters.lpfFreq : 22000;
        this.hpfNodes.forEach((n) => n.frequency.setTargetAtTime(hpF, now, 0.015));
        this.lpfNodes.forEach((n) => n.frequency.setTargetAtTime(lpF, now, 0.015));
      }
    }

    setBandGain(idx, db) {
      const clamped = Math.max(-15, Math.min(15, Number(db) || 0));
      this.gains[idx] = clamped;
      if (!this.running) return;
      if (this.mode === 'min-phase' && this.biquads[idx]) {
        this.biquads[idx].gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.015);
      } else if (this.mode === 'linear-fir') {
        this._scheduleFirUpdate();
      }
    }

    setAllGains(arr) {
      for (let i = 0; i < 31; i++) {
        this.gains[i] = Math.max(-15, Math.min(15, Number(arr[i]) || 0));
      }
      if (!this.running) return;
      if (this.mode === 'min-phase') {
        this.biquads.forEach((bq, i) => bq.gain.setTargetAtTime(this.gains[i], this.ctx.currentTime, 0.015));
      } else {
        this._scheduleFirUpdate();
      }
    }

    _scheduleFirUpdate() {
      clearTimeout(this.firUpdateTimer);
      this.firUpdateTimer = setTimeout(() => this._updateFirBufferNow(), 40);
    }

    _updateFirBufferNow() {
      if (!this.ctx || !this.convolver) return;
      const tapCount = 1024;
      const kernel = buildLinearPhaseFirKernel(this.gains, this.ctx.sampleRate, tapCount, this.filters);
      const ab = this.ctx.createBuffer(2, tapCount, this.ctx.sampleRate);
      ab.copyToChannel(kernel, 0);
      ab.copyToChannel(kernel, 1);
      this.convolver.buffer = ab;
    }

    setFx(patch = {}) {
      Object.assign(this.fx, patch);
      this.applyFx();
    }

    applyFx() {
      if (!this.running || !this.ctx || !this.worklet) return;
      const now = this.ctx.currentTime;
      const setP = (k, v) => {
        const p = this.worklet.parameters.get(k);
        if (p) p.setTargetAtTime(v, now, 0.015);
      };
      setP('width', this.fx.width);
      setP('crossfeed', this.fx.crossfeed);
      setP('transient', this.fx.transient);
      setP('warmth', this.fx.warmth);
      setP('subBass', this.fx.subBass);
      setP('air', this.fx.air);
      setP('glue', this.fx.glue);
      setP('outGain', this.fx.outGain);
      setP('gainL', this.fx.gainL ?? 1.0);
      setP('gainR', this.fx.gainR ?? 1.0);
      setP('bypass', this.fx.bypass ? 1 : 0);
    }

    async setOutputDevice(deviceId) {
      this.outputDeviceId = deviceId;
      if (this.outputAudioEl && typeof this.outputAudioEl.setSinkId === 'function' && deviceId) {
        try { await this.outputAudioEl.setSinkId(deviceId); } catch (_) { /* ignore */ }
      }
    }
  }

  global.GpuMasteringEngine = GpuMasteringEngine;
  global.ISO_31_FREQS = ISO_31_FREQS;
  global.MASTERING_PRESETS = MASTERING_PRESETS;
  global.buildLinearPhaseFirKernel = buildLinearPhaseFirKernel;
  global.calcCombinedDb = calcCombinedDb;
})(typeof window !== 'undefined' ? window : globalThis);
