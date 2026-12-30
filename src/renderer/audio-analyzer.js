'use strict';

/**
 * リアルタイム 60fps FFT スペクトラム解析 ＆ ワンクリック オートEQ エンジン
 * - Playback 用: Electron WASAPI ループバック（Windows システム再生音）をキャプチャ
 * - Mic 用: ZG01 のマイク入力デバイス（生音）をキャプチャ
 * - Auto-EQ: 3秒間のスペクトラムを平均解析し、ターゲットカーブとの差分を ZG01 EQ へ自動適用
 */
class ZgAudioAnalyzer {
  constructor() {
    this.playback = { ctx: null, stream: null, analyser: null, data: null, active: false, sourceMode: 'loopback' };
    this.playbackSourceMode = 'loopback'; // 'loopback' | 'hdmi'
    this.mic = { ctx: null, stream: null, analyser: null, data: null, active: false };
    this.playbackCanvases = [];
    this.micCanvases = [];
    this.playbackListeners = [];
    this.levelListeners = [];
    this.rafId = null;
  }

  attachPlaybackCanvases(canvases) {
    this.playbackCanvases = canvases.filter(Boolean);
  }

  attachMicCanvases(canvases) {
    this.micCanvases = canvases.filter(Boolean);
  }

  attachPlaybackListener(fn) {
    if (typeof fn === 'function') this.playbackListeners.push(fn);
  }

  attachLevelListener(fn) {
    if (typeof fn === 'function') this.levelListeners.push(fn);
  }

  _calcRmsDb(analyser, buf) {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    if (rms < 1e-6) return -120;
    return Math.max(-120, Math.min(0, 20 * Math.log10(rms)));
  }

  /** Windows システム再生音（WASAPI ループバック）または ZG01 HDMI (Streaming入力) の FFT 解析を開始 */
  async startPlayback(mode = this.playbackSourceMode) {
    const targetMode = mode === 'hdmi' ? 'hdmi' : 'loopback';
    if (this.playback.active && this.playback.sourceMode === targetMode) return true;
    if (this.playback.active) this.stopPlayback();
    this.playbackSourceMode = targetMode;

    let stream;
    let audioStreamForSource;
    if (targetMode === 'hdmi') {
      // ZG01 の HDMI 1/2 音声は USB 録音デバイス "Streaming (Yamaha ZG01)" からステレオ取得できる
      try {
        const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
        tmp.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
      const zgStream = inputs.find((d) => /streaming.*zg0/i.test(d.label))
        || inputs.find((d) => /streaming.*yamaha/i.test(d.label));
      if (!zgStream) {
        throw new Error('Streaming (Yamaha ZG01) 入力デバイスが見つかりません（ZG01 が USB 接続されているか確認してください）');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: { exact: zgStream.deviceId },
          channelCount: 2,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
      audioStreamForSource = stream;
    } else {
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      // 映像トラックは不要なので即座に停止（CPU/GPU節約）
      stream.getVideoTracks().forEach((t) => t.stop());
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        throw new Error('システム音声のループバック取得に失敗しました');
      }
      audioStreamForSource = new MediaStream(audioTracks);
    }

    const ctx = new AudioContext({ sampleRate: 48000 });
    const src = ctx.createMediaStreamSource(audioStreamForSource);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.78;
    src.connect(analyser);

    // プロ・ビジュアライザー用：独立ステレオ L / R 解析ノード（destination には繋がないためハウリングゼロ）
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    analyserL.fftSize = 4096;
    analyserR.fftSize = 4096;
    analyserL.smoothingTimeConstant = 0.74;
    analyserR.smoothingTimeConstant = 0.74;
    src.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    this.playback = {
      ctx,
      stream,
      analyser,
      analyserL,
      analyserR,
      data: new Float32Array(analyser.frequencyBinCount),
      timeData: new Float32Array(analyser.fftSize),
      freqL: new Float32Array(analyserL.frequencyBinCount),
      freqR: new Float32Array(analyserR.frequencyBinCount),
      timeL: new Float32Array(analyserL.fftSize),
      timeR: new Float32Array(analyserR.fftSize),
      active: true,
      sourceMode: targetMode,
    };
    this._ensureLoop();
    return true;
  }

  async switchPlaybackSource(mode) {
    this.playbackSourceMode = mode === 'hdmi' ? 'hdmi' : 'loopback';
    this.stopPlayback();
    return this.startPlayback(this.playbackSourceMode);
  }

  stopPlayback() {
    if (this.playback.stream) this.playback.stream.getTracks().forEach((t) => t.stop());
    if (this.playback.ctx) this.playback.ctx.close().catch(() => {});
    this.playback = { ctx: null, stream: null, analyser: null, data: null, active: false, sourceMode: 'loopback' };
    this.playbackSourceMode = 'loopback'; // 'loopback' | 'hdmi'
    this.playbackCanvases.forEach((c) => c.setSpectrum(null));
    this.playbackListeners.forEach((fn) => fn(null, 48000));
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
      timeData: new Float32Array(analyser.fftSize),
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
      let playbackDb = null;
      let micDb = null;
      if (this.playback.active && this.playback.analyser) {
        this.playback.analyser.getFloatFrequencyData(this.playback.data);
        const sr = this.playback.ctx.sampleRate;
        this.playbackCanvases.forEach((c) => c.setSpectrum(this.playback.data, sr));
        this.playbackListeners.forEach((fn) => fn(this.playback.data, sr));
        if (this.playback.timeData) playbackDb = this._calcRmsDb(this.playback.analyser, this.playback.timeData);
      }
      if (this.mic.active && this.mic.analyser) {
        this.mic.analyser.getFloatFrequencyData(this.mic.data);
        const sr = this.mic.ctx.sampleRate;
        this.micCanvases.forEach((c) => c.setSpectrum(this.mic.data, sr));
        if (this.mic.timeData) micDb = this._calcRmsDb(this.mic.analyser, this.mic.timeData);
      }
      if (this.levelListeners.length > 0 && (playbackDb !== null || micDb !== null)) {
        this.levelListeners.forEach((fn) => fn({ playbackDb, micDb }));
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

  /**
   * リスニングルーム音響自動フラット化 ＆ 左右分離バランス測定
   * 1. 左スピーカー単体 / 右スピーカー単体 (1kHz) を鳴らして L/R 音量差を計測
   * 2. 10周波数のテストトーンを順次再生 → マイク測定 → 逆特性EQ算出
   * @param {Array<{freq:number, gainAddr:number}>} bands
   * @param {(info:{phase:string, index?:number, total?:number, freq?:number})=>void} onStep
   */
  async runRoomCalibration(bands, onStep) {
    if (!this.mic.active) {
      await this.startMic();
    }
    const micSlot = this.mic;
    const bins = micSlot.analyser.frequencyBinCount;
    const sr = micSlot.ctx.sampleRate;
    const nyquist = sr / 2;

    // テストトーン再生用の独立 AudioContext（安全な音量 -16dBFS でサイン波を鳴らす）
    const outCtx = new AudioContext({ sampleRate: 48000 });

    const measureTone = async (freq, pan = 0) => {
      const osc = outCtx.createOscillator();
      const gain = outCtx.createGain();
      const panner = outCtx.createStereoPanner();
      osc.type = 'sine';
      osc.frequency.value = freq;
      panner.pan.value = pan;

      const now = outCtx.currentTime;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.16, now + 0.05);
      gain.gain.setValueAtTime(0.16, now + 0.33);
      gain.gain.linearRampToValueAtTime(0.0001, now + 0.39);

      osc.connect(gain);
      gain.connect(panner);
      panner.connect(outCtx.destination);
      osc.start(now);
      osc.stop(now + 0.40);

      await new Promise((r) => setTimeout(r, 110));
      const targetBin = Math.max(1, Math.min(bins - 2, Math.round((freq / nyquist) * bins)));
      const span = Math.max(1, Math.round(targetBin * 0.06));
      let sumDb = 0;
      const reads = 4;
      for (let k = 0; k < reads; k++) {
        micSlot.analyser.getFloatFrequencyData(micSlot.data);
        let peak = -100;
        for (let b = Math.max(1, targetBin - span); b <= Math.min(bins - 1, targetBin + span); b++) {
          if (micSlot.data[b] > peak) peak = micSlot.data[b];
        }
        sumDb += peak;
        await new Promise((r) => setTimeout(r, 45));
      }
      await new Promise((r) => setTimeout(r, 120));
      return sumDb / reads;
    };

    let leftDb = -100;
    let rightDb = -100;
    const measuredDb = [];

    try {
      // Phase A: 左右分離バランス測定 (L単体 / R単体 @ 1kHz)
      if (onStep) onStep({ phase: 'L', freq: 1000 });
      leftDb = await measureTone(1000, -1);

      if (onStep) onStep({ phase: 'R', freq: 1000 });
      rightDb = await measureTone(1000, 1);

      // Phase B: 10バンド周波数特性測定 (ステレオ)
      for (let i = 0; i < bands.length; i++) {
        const freq = Math.max(35, Math.min(16000, bands[i].freq));
        if (onStep) onStep({ phase: 'EQ', index: i + 1, total: bands.length, freq });
        measuredDb.push(await measureTone(freq, 0));
      }
    } finally {
      outCtx.close().catch(() => {});
    }

    const maxMeasured = Math.max(leftDb, rightDb, ...measuredDb);
    if (maxMeasured < -76) {
      throw new Error('マイクでテストトーンが検出できませんでした。スピーカー音量とマイク入力を確認してください。');
    }

    // L/R バランス差と推奨レベル（Windows サウンド設定 L/R % の目安）を算出
    const lrDiffDb = Math.round((leftDb - rightDb) * 10) / 10; // 正: Lが大きい, 負: Rが大きい
    const linearRatio = Math.pow(10, -Math.abs(lrDiffDb) / 20);
    const recLeftPct = lrDiffDb > 0.3 ? Math.max(40, Math.round(100 * linearRatio)) : 100;
    const recRightPct = lrDiffDb < -0.3 ? Math.max(40, Math.round(100 * linearRatio)) : 100;

    // 10バンドの平均音圧を 0dB 基準として逆特性（フラット化補正）を算出
    const mean = measuredDb.reduce((a, b) => a + b, 0) / measuredDb.length;
    const eqResults = bands.map((b, i) => {
      const diff = (mean - measuredDb[i]) * 0.7;
      const clampedDb = Math.max(-9.0, Math.min(7.5, Math.round(diff * 10) / 10));
      return {
        address: b.gainAddr,
        userValue: Math.round(clampedDb * 10),
        db: clampedDb,
        measured: measuredDb[i],
      };
    });

    return {
      eqResults,
      balance: {
        leftDb: Math.round(leftDb * 10) / 10,
        rightDb: Math.round(rightDb * 10) / 10,
        diffDb: lrDiffDb,
        recLeftPct,
        recRightPct,
      },
    };
  }
}

window.ZgAudioAnalyzer = ZgAudioAnalyzer;

/**
 * 画面下部に常時表示するコンパクト 60fps ミニ・スペクトラムアナライザ (64バンド対数バー)
 */
class MiniSpectrumBar {
  constructor(canvas, barCount = 64) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.barCount = barCount;
    this.peaks = new Float32Array(barCount).fill(0);
    this.levels = new Float32Array(barCount).fill(0);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    if (!this.canvas || !this.canvas.parentElement) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.width = Math.max(200, rect.width);
    this.height = Math.max(28, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw(null);
  }

  draw(floatDbArray, sampleRate = 48000) {
    const ctx = this.ctx;
    if (!ctx || !this.width) return;
    ctx.clearRect(0, 0, this.width, this.height);

    const n = this.barCount;
    const gap = 2;
    const barW = Math.max(2, (this.width - gap * (n - 1)) / n);
    const minF = 30;
    const maxF = 18000;
    const nyquist = sampleRate / 2;

    for (let i = 0; i < n; i++) {
      let norm = 0;
      if (floatDbArray && floatDbArray.length > 0) {
        const f0 = minF * Math.pow(maxF / minF, i / n);
        const f1 = minF * Math.pow(maxF / minF, (i + 1) / n);
        const b0 = Math.max(1, Math.floor((f0 / nyquist) * floatDbArray.length));
        const b1 = Math.min(floatDbArray.length - 1, Math.max(b0, Math.ceil((f1 / nyquist) * floatDbArray.length)));
        let maxDb = -100;
        for (let b = b0; b <= b1; b++) {
          if (floatDbArray[b] > maxDb) maxDb = floatDbArray[b];
        }
        norm = Math.max(0, Math.min(1, (maxDb + 86) / 76));
      }
      // 滑らかな立ち上がり・減衰
      this.levels[i] = norm > this.levels[i] ? norm : Math.max(0, this.levels[i] * 0.86);
      if (this.levels[i] > this.peaks[i]) {
        this.peaks[i] = this.levels[i];
      } else {
        this.peaks[i] = Math.max(0, this.peaks[i] - 0.015);
      }

      const x = i * (barW + gap);
      const barH = Math.max(2, this.levels[i] * (this.height - 4));
      const y = this.height - barH;

      // 周波数帯域に応じてエメラルド → シアン → アンバーへ美しく変化
      const grad = ctx.createLinearGradient(0, this.height, 0, 2);
      grad.addColorStop(0, '#10b981');
      grad.addColorStop(0.65, '#38bdf8');
      grad.addColorStop(1, '#f59e0b');
      ctx.fillStyle = this.levels[i] > 0.02 ? grad : 'rgba(56, 189, 248, 0.14)';
      ctx.fillRect(x, y, barW, barH);

      // ピークホールドドット
      if (this.peaks[i] > 0.04) {
        const py = Math.max(1, this.height - this.peaks[i] * (this.height - 4) - 2);
        ctx.fillStyle = 'rgba(226, 232, 240, 0.8)';
        ctx.fillRect(x, py, barW, 1.5);
      }
    }
  }
}

window.MiniSpectrumBar = MiniSpectrumBar;
