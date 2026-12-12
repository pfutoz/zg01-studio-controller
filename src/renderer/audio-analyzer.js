'use strict';

/**
 * リアルタイム 60fps FFT スペクトラム解析 ＆ ワンクリック オートEQ エンジン
 * - Playback 用: Electron WASAPI ループバック（Windows システム再生音）をキャプチャ
 * - Mic 用: ZG01 のマイク入力デバイス（生音）をキャプチャ
 * - Auto-EQ: 3秒間のスペクトラムを平均解析し、ターゲットカーブとの差分を ZG01 EQ へ自動適用
 */
class ZgAudioAnalyzer {
  constructor() {
    this.playback = { ctx: null, stream: null, analyser: null, data: null, active: false };
    this.mic = { ctx: null, stream: null, analyser: null, data: null, active: false };
    this.playbackCanvases = [];
    this.micCanvases = [];
    this.rafId = null;
  }

  attachPlaybackCanvases(canvases) {
    this.playbackCanvases = canvases.filter(Boolean);
  }

  attachMicCanvases(canvases) {
    this.micCanvases = canvases.filter(Boolean);
  }

  /** Windows システム再生音（WASAPI ループバック）の FFT 解析を開始 */
  async startPlayback() {
    if (this.playback.active) return true;
    const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    // 映像トラックは不要なので即座に停止（CPU/GPU節約）
    stream.getVideoTracks().forEach((t) => t.stop());
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      throw new Error('システム音声のループバック取得に失敗しました');
    }

    const ctx = new AudioContext({ sampleRate: 48000 });
    const src = ctx.createMediaStreamSource(new MediaStream(audioTracks));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.78;
    src.connect(analyser);

    this.playback = {
      ctx,
      stream,
      analyser,
      data: new Float32Array(analyser.frequencyBinCount),
      active: true,
    };
    this._ensureLoop();
    return true;
  }

  stopPlayback() {
    if (this.playback.stream) this.playback.stream.getTracks().forEach((t) => t.stop());
    if (this.playback.ctx) this.playback.ctx.close().catch(() => {});
    this.playback = { ctx: null, stream: null, analyser: null, data: null, active: false };
    this.playbackCanvases.forEach((c) => c.setSpectrum(null));
    this._maybeStopLoop();
  }

  /** ZG01 マイク入力の FFT 解析を開始 */
  async startMic() {
    if (this.mic.active) return true;
    // ZG01 入力デバイス（Voice / Streaming）を優先検索
    let deviceId = undefined;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput');
      const zgVoice = inputs.find((d) => /zg01/i.test(d.label) && /voice/i.test(d.label));
      const zgAny = inputs.find((d) => /zg01/i.test(d.label));
      if (zgVoice) deviceId = zgVoice.deviceId;
      else if (zgAny) deviceId = zgAny.deviceId;
    } catch (_) { /* fallback to default */ }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    });

    const ctx = new AudioContext({ sampleRate: 48000 });
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.76;
    src.connect(analyser);

    this.mic = {
      ctx,
      stream,
      analyser,
      data: new Float32Array(analyser.frequencyBinCount),
      active: true,
    };
    this._ensureLoop();
    return true;
  }

  stopMic() {
    if (this.mic.stream) this.mic.stream.getTracks().forEach((t) => t.stop());
    if (this.mic.ctx) this.mic.ctx.close().catch(() => {});
    this.mic = { ctx: null, stream: null, analyser: null, data: null, active: false };
    this.micCanvases.forEach((c) => c.setSpectrum(null));
    this._maybeStopLoop();
  }

  _ensureLoop() {
    if (this.rafId !== null) return;
    const tick = () => {
      if (this.playback.active && this.playback.analyser) {
        this.playback.analyser.getFloatFrequencyData(this.playback.data);
        const sr = this.playback.ctx.sampleRate;
        this.playbackCanvases.forEach((c) => c.setSpectrum(this.playback.data, sr));
      }
      if (this.mic.active && this.mic.analyser) {
        this.mic.analyser.getFloatFrequencyData(this.mic.data);
        const sr = this.mic.ctx.sampleRate;
        this.micCanvases.forEach((c) => c.setSpectrum(this.mic.data, sr));
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _maybeStopLoop() {
    if (!this.playback.active && !this.mic.active && this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * 3秒間スペクトラムをサンプリング解析し、各 EQ バンドの推奨ゲイン (0.1dB 整数) を計算する
   * @param {'playback'|'mic'} sourceKind
   * @param {Array<{freq:number, gainAddr:number, freqAddr?:number}>} bands
   * @param {'flat'|'hifi'|'fps'|'voice-clear'|'voice-warm'} profile
   * @param {(pct:number)=>void} onProgress
   */
  async analyzeAndComputeAutoEq(sourceKind, bands, profile, onProgress) {
    if (sourceKind === 'playback' && !this.playback.active) {
      await this.startPlayback();
    } else if (sourceKind === 'mic' && !this.mic.active) {
      await this.startMic();
    }

    const slot = sourceKind === 'playback' ? this.playback : this.mic;
    const bins = slot.analyser.frequencyBinCount;
    const sr = slot.ctx.sampleRate;
    const nyquist = sr / 2;

    const accum = new Float64Array(bins);
    let validFrames = 0;
    const totalMs = 3000;
    const startTs = performance.now();

    // 3秒間サンプリングして平均スペクトラムを取得
    await new Promise((resolve) => {
      const sampleStep = () => {
        const elapsed = performance.now() - startTs;
        if (onProgress) onProgress(Math.min(100, Math.round((elapsed / totalMs) * 100)));

        slot.analyser.getFloatFrequencyData(slot.data);
        // 無音フレーム（全体が -82dB 以下）は平均から除外
        let maxBin = -120;
        for (let i = 2; i < bins; i++) {
          if (slot.data[i] > maxBin) maxBin = slot.data[i];
        }
        if (maxBin > -78) {
          for (let i = 0; i < bins; i++) {
            accum[i] += Math.max(-100, slot.data[i]);
          }
          validFrames++;
        }

        if (elapsed >= totalMs) {
          resolve();
        } else {
          setTimeout(sampleStep, 45);
        }
      };
      sampleStep();
    });

    if (validFrames < 5) {
      throw new Error(
        sourceKind === 'playback'
          ? '音が検出されませんでした。Windowsで音楽やゲーム音を再生しながら実行してください。'
          : 'マイク音声が検出されませんでした。マイクに向かって話しながら実行してください。'
      );
    }

    const avgDb = new Float32Array(bins);
    for (let i = 0; i < bins; i++) avgDb[i] = accum[i] / validFrames;

    // 指定周波数付近（±0.4オクターブ）の平均レベルを算出
    const bandLevelAt = (centerFreq) => {
      const fLo = centerFreq * 0.76;
      const fHi = centerFreq * 1.32;
      const bLo = Math.max(1, Math.floor((fLo / nyquist) * bins));
      const bHi = Math.min(bins - 1, Math.ceil((fHi / nyquist) * bins));
      let sum = 0;
      let cnt = 0;
      for (let b = bLo; b <= bHi; b++) {
        sum += avgDb[b];
        cnt++;
      }
      return cnt > 0 ? sum / cnt : -70;
    };

    // ピンクノイズ基準（1オクターブごとに -3dB 傾くのが聴感上フラット）＋プロファイル別ターゲットオフセット
    const targetOffsetDb = (f) => {
      const pinkSlope = -3.0 * Math.log2(Math.max(30, f) / 1000);
      switch (profile) {
        case 'hifi': // 音楽ドンシャリ（低域+3.5dB, 高域+3.5dB, 中域ややスッキリ）
          return pinkSlope + (f < 140 ? 3.5 : f > 6000 ? 3.5 : (f > 300 && f < 900 ? -1.5 : 0.5));
        case 'fps': // FPS足音重視（重低音カット、2k〜6kHzブースト）
          return pinkSlope + (f < 100 ? -4.5 : (f >= 1800 && f <= 6500 ? 4.5 : 0));
        case 'voice-clear': // 配信クリアボイス（低音カット、350Hzこもり除去、3k〜10k明瞭度）
          return pinkSlope + (f < 130 ? -5.0 : (f >= 250 && f <= 550 ? -2.5 : (f >= 2500 ? 3.5 : 0)));
        case 'voice-warm': // 暖かみのあるラジオ声（低中域やや豊か、歯擦音6kHz抑えめ）
          return pinkSlope + (f < 90 ? -3.0 : (f >= 120 && f <= 300 ? 2.5 : (f >= 5000 && f <= 8000 ? -2.0 : 1.0)));
        case 'flat':
        default:
          return pinkSlope;
      }
    };

    // 各バンドの測定値とターゲットの相対差を計算（全体平均を0dB基準に正規化）
    const measured = bands.map((b) => bandLevelAt(b.freq));
    const targets = bands.map((b) => targetOffsetDb(b.freq));
    const diffs = bands.map((_, i) => targets[i] - measured[i]);
    const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;

    // 過度な補正を防ぐため補正係数 0.65・範囲 [-8.0dB .. +8.0dB] にクランプ
    return bands.map((b, i) => {
      const rawCorrection = (diffs[i] - meanDiff) * 0.65;
      const clampedDb = Math.max(-8.0, Math.min(8.0, Math.round(rawCorrection * 10) / 10));
      return {
        address: b.gainAddr,
        userValue: Math.round(clampedDb * 10),
        db: clampedDb,
      };
    });
  }
}

window.ZgAudioAnalyzer = ZgAudioAnalyzer;
