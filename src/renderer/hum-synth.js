'use strict';

/**
 * 鼻歌リアルタイム楽器演奏シンセ (Hum-to-Instrument)
 * - マイク音声から YIN ピッチ検出アルゴリズムで基本周波数 (F0) と音量を超低遅延推定
 * - 音痴補正スケールスナップ (Major / Minor / Pentatonic / Chromatic) で曲に合わせた即興演奏が可能
 * - 5種類の Web Audio 楽器音源 (Electric Guitar / Piano / YMO Analog Synth / Bass / 8-bit Chiptune)
 */
class ZgHumSynth {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.analyser = null;
    this.timeBuf = null;
    this.running = false;
    this.rafId = null;

    // ユーザー設定
    this.instrument = 'guitar'; // guitar | piano | ymo | bass | chip
    this.scale = 'minor-penta'; // chromatic | major | minor | major-penta | minor-penta
    this.rootKey = 0;           // 0=C .. 11=B
    this.octaveShift = 0;       // -2 .. +1
    this.gateThreshold = 0.025; // RMS 発音しきい値
    this.volume = 1.0;          // +3dB 音圧アップ（初期値 100%）

    // 現在鳴っているシンセボイス状態
    this.currentMidi = null;
    this.voice = null;
    this.sfPlayerNote = null;
    this.sfCache = new Map();     // instrumentKey -> Soundfont player
    this.sfLoading = new Map();   // instrumentKey -> Promise
    this.masterGain = null;
    this.reverbNode = null;
    this.delayNode = null;
    this.delayFeedback = null;
    this.onNoteUpdate = () => {};
    this.onStatusText = () => {};
    this.riffTimer = null;
    this.activeRiffId = null;
    this.recNode = null;
    this.recSilent = null;
    this.recChunksL = [];
    this.recChunksR = [];
    this.isRecording = false;
  }

  // 100% オリジナル作曲の著作権フリー・リフ定義（半音オフセット配列、現在選択中の Root Key に自動移調）
  static ORIGINAL_RIFFS = {
    rock: {
      name: 'Hard Rock Riff',
      bpm: 128,
      // [step(16分音符), semitoneOffset, durationSteps, velocity]
      notes: [
        [0, 0, 2, 0.95], [2, 0, 1, 0.75], [3, 3, 2, 0.9], [5, 5, 2, 0.95],
        [8, 0, 2, 0.95], [10, 0, 1, 0.75], [11, 6, 1, 0.9], [12, 5, 3, 1.0],
        [16, 0, 2, 0.95], [18, 0, 1, 0.75], [19, 3, 2, 0.9], [21, 5, 2, 0.95],
        [24, 3, 2, 0.9], [26, 0, 2, 0.85], [28, -2, 2, 0.9], [30, 0, 2, 1.0],
      ],
      totalSteps: 32,
    },
    shred: {
      name: 'Metal Shred Solo',
      bpm: 138,
      notes: [
        [0, 12, 1, 0.95], [1, 15, 1, 0.85], [2, 17, 1, 0.9], [3, 15, 1, 0.85],
        [4, 19, 1, 1.0], [5, 17, 1, 0.9], [6, 15, 1, 0.85], [7, 12, 1, 0.9],
        [8, 15, 1, 0.95], [9, 17, 1, 0.9], [10, 19, 1, 0.95], [11, 22, 1, 1.0],
        [12, 24, 4, 1.0],
        [16, 22, 1, 0.9], [17, 19, 1, 0.85], [18, 17, 1, 0.85], [19, 15, 1, 0.85],
        [20, 17, 2, 0.95], [22, 15, 2, 0.9], [24, 12, 6, 1.0],
      ],
      totalSteps: 32,
    },
    blues: {
      name: 'Blues Rock Lick',
      bpm: 112,
      notes: [
        [0, 0, 2, 0.9], [2, 3, 1, 0.85], [3, 5, 2, 0.95], [5, 6, 1, 0.9],
        [6, 5, 2, 0.9], [8, 3, 2, 0.85], [10, 0, 2, 0.95], [12, -2, 2, 0.85],
        [14, 0, 2, 0.95], [16, 7, 2, 0.95], [18, 10, 2, 0.95], [20, 12, 4, 1.0],
        [24, 10, 2, 0.9], [26, 7, 2, 0.85], [28, 5, 2, 0.9], [30, 0, 2, 1.0],
      ],
      totalSteps: 32,
    },
    techno: {
      name: 'Techno Arp Seq',
      bpm: 126,
      notes: [
        [0, 0, 1, 0.95], [1, 12, 1, 0.75], [2, 0, 1, 0.85], [3, 7, 1, 0.85],
        [4, 10, 1, 0.95], [5, 0, 1, 0.75], [6, 12, 1, 0.9], [7, 7, 1, 0.8],
        [8, 5, 1, 0.95], [9, 17, 1, 0.75], [10, 5, 1, 0.85], [11, 12, 1, 0.85],
        [12, 7, 1, 0.95], [13, 19, 1, 0.8], [14, 10, 1, 0.9], [15, 12, 1, 0.95],
      ],
      totalSteps: 16,
    },
  };

  static SOUNDFONT_MAP = {
    guitar: 'distortion_guitar',
    piano: 'acoustic_grand_piano',
    ymo: 'lead_2_sawtooth',
    bass: 'slap_bass_1',
    // chip は本物の矩形波シンセを使用
  };

  static NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

  static SCALES = {
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    'major-penta': [0, 2, 4, 7, 9],
    'minor-penta': [0, 3, 5, 7, 10],
  };

  _ensureAudioContext() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    this.ctx = new AudioContext({ sampleRate: 48000 });
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.volume;

    // ギター専用のハイゲイン・ディストーションアンプチェーン（プリブースト → 4xオーバーサンプル歪み → キャビネットEQ）
    this.guitarInput = this.ctx.createGain();
    this.guitarInput.gain.value = 3.8; // 強い入力ブーストでゴリゴリに歪ませる
    const gHighPass = this.ctx.createBiquadFilter();
    gHighPass.type = 'highpass';
    gHighPass.frequency.value = 110; // 低域の濁りをカット
    const gDrive = this.ctx.createWaveShaper();
    gDrive.curve = this._makeDistortionCurve(280);
    gDrive.oversample = '4x';
    const gPresence = this.ctx.createBiquadFilter();
    gPresence.type = 'peaking';
    gPresence.frequency.value = 2600;
    gPresence.Q.value = 1.2;
    gPresence.gain.value = 4.5; // 抜けるリードギターのプレゼンス
    const gCabinet = this.ctx.createBiquadFilter();
    gCabinet.type = 'lowpass';
    gCabinet.frequency.value = 4800; // キャビネット特有の耳に痛くないハイカット
    gCabinet.Q.value = 1.1;
    const gOutTrim = this.ctx.createGain();
    gOutTrim.gain.value = 0.62;

    this.guitarInput.connect(gHighPass);
    gHighPass.connect(gDrive);
    gDrive.connect(gPresence);
    gPresence.connect(gCabinet);
    gCabinet.connect(gOutTrim);
    gOutTrim.connect(this.masterGain);

    // クリップ防止マスターリミッター
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2.0;
    this.limiter.knee.value = 6.0;
    this.limiter.ratio.value = 12.0;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.1;

    // コンサートホール風のコンボリューションリバーブ（立体的な生楽器の響きを付加）
    this.reverbNode = this.ctx.createConvolver();
    this.reverbNode.buffer = this._createHallImpulse(1.4, 2.8);
    const reverbWet = this.ctx.createGain();
    reverbWet.gain.value = 0.24;

    // 気持ちいいステレオ感のあるショートディレイ空間
    this.delayNode = this.ctx.createDelay(1.0);
    this.delayNode.delayTime.value = 0.24;
    this.delayFeedback = this.ctx.createGain();
    this.delayFeedback.gain.value = 0.22;
    const delayWet = this.ctx.createGain();
    delayWet.gain.value = 0.16;

    this.masterGain.connect(this.limiter);
    this.masterGain.connect(this.reverbNode);
    this.reverbNode.connect(reverbWet);
    reverbWet.connect(this.limiter);

    this.masterGain.connect(this.delayNode);
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayNode.connect(delayWet);
    delayWet.connect(this.limiter);
    this.limiter.connect(this.ctx.destination);
  }

  /** コンボリューションリバーブ用の自然な減衰インパルス応答を生成 */
  _createHallImpulse(seconds = 1.4, decay = 2.8) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  /** 高品質マルチサンプル音源 (MusyngKite SoundFont) を非同期ロードしてキャッシュ */
  async ensureSoundfont(instKey = this.instrument) {
    const sfName = ZgHumSynth.SOUNDFONT_MAP[instKey];
    if (!sfName || typeof window.Soundfont === 'undefined') return null;
    this._ensureAudioContext();
    if (this.sfCache.has(instKey)) return this.sfCache.get(instKey);
    if (this.sfLoading.has(instKey)) return this.sfLoading.get(instKey);

    this.onStatusText(`音源ロード中 (${sfName})...`);
    const destNode = instKey === 'guitar' ? this.guitarInput : this.masterGain;
    const p = window.Soundfont.instrument(this.ctx, sfName, {
      soundfont: 'MusyngKite',
      destination: destNode,
      gain: instKey === 'guitar' ? 1.9 : 1.85, // +3dB 音圧アップ
    }).then((player) => {
      this.sfCache.set(instKey, player);
      this.sfLoading.delete(instKey);
      this.onStatusText(`生楽器サンプル準備完了 (${sfName})`);
      return player;
    }).catch(() => {
      this.sfLoading.delete(instKey);
      return null;
    });
    this.sfLoading.set(instKey, p);
    return p;
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1.2, v));
    if (this.masterGain) this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
  }

  /** マイク入力から鼻歌リアルタイム演奏を開始する */
  async start() {
    if (this.running) return true;
    this._ensureAudioContext();

    let deviceId = undefined;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput');
      const zg = inputs.find((d) => /zg01/i.test(d.label) && /voice/i.test(d.label)) || inputs.find((d) => /zg01/i.test(d.label));
      if (zg) deviceId = zg.deviceId;
    } catch (_) { /* ignore */ }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    });

    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    src.connect(this.analyser);
    this.timeBuf = new Float32Array(this.analyser.fftSize);
    this.running = true;

    const loop = () => {
      if (!this.running) return;
      this._processFrame();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
    return true;
  }

  stop() {
    this.running = false;
    this.stopRiff();
    if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    this._releaseVoice();
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    this.onNoteUpdate({ midi: null, noteName: '--', freq: 0, rms: 0 });
  }

  /** オリジナル著作権フリー・リフを1ボタンで自動演奏（選択中の楽器・キーに自動連動） */
  async playRiff(riffId, loop = false) {
    const riff = ZgHumSynth.ORIGINAL_RIFFS[riffId];
    if (!riff) return;
    this.stopRiff();
    this._ensureAudioContext();
    await this.ensureSoundfont(this.instrument);

    this.activeRiffId = riffId;
    const stepMs = (60 / riff.bpm / 4) * 1000; // 16分音符の長さ(ms)
    const baseMidi = 48 + this.rootKey + this.octaveShift * 12; // C3基準 + Root Key
    let step = 0;

    const tick = () => {
      if (this.activeRiffId !== riffId) return;
      const hit = riff.notes.find((n) => n[0] === step);
      if (hit) {
        const midi = Math.max(28, Math.min(96, baseMidi + hit[1]));
        const vel = hit[3];
        this._triggerVoice(midi, vel);
        this.onNoteUpdate({ midi, noteName: this.midiToName(midi), freq: this.midiToFreq(midi), rms: vel * 0.65 });
      }
      step++;
      if (step >= riff.totalSteps) {
        if (loop) {
          step = 0;
        } else {
          this.riffTimer = setTimeout(() => this.stopRiff(), stepMs * 2);
          return;
        }
      }
      this.riffTimer = setTimeout(tick, stepMs);
    };
    tick();
  }

  stopRiff() {
    this.activeRiffId = null;
    if (this.riffTimer) {
      clearTimeout(this.riffTimer);
      this.riffTimer = null;
    }
    this._releaseVoice();
    if (!this.running) {
      this.onNoteUpdate({ midi: null, noteName: '--', freq: 0, rms: 0 });
    }
  }

  /** シンセ最終出力（鼻歌演奏・自動リフ・鍵盤演奏）をクリーンに直接録音開始 */
  startRecording() {
    this._ensureAudioContext();
    if (this.isRecording) return;
    this.recChunksL = [];
    this.recChunksR = [];
    const proc = this.ctx.createScriptProcessor(2048, 2, 2);
    const silent = this.ctx.createGain();
    silent.gain.value = 0;

    proc.onaudioprocess = (e) => {
      if (!this.isRecording) return;
      const inL = e.inputBuffer.getChannelData(0);
      const inR = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : inL;
      this.recChunksL.push(new Float32Array(inL));
      this.recChunksR.push(new Float32Array(inR));
    };

    this.limiter.connect(proc);
    proc.connect(silent);
    silent.connect(this.ctx.destination);
    this.recNode = proc;
    this.recSilent = silent;
    this.isRecording = true;
  }

  /** 録音を終了し、ステレオ AudioBuffer として返す */
  stopRecording() {
    if (!this.isRecording) return null;
    this.isRecording = false;
    if (this.recNode) { try { this.recNode.disconnect(); } catch (_) {} this.recNode = null; }
    if (this.recSilent) { try { this.recSilent.disconnect(); } catch (_) {} this.recSilent = null; }

    const totalLen = this.recChunksL.reduce((acc, c) => acc + c.length, 0);
    if (totalLen < 512) return null;

    const ab = this.ctx.createBuffer(2, totalLen, this.ctx.sampleRate);
    const outL = ab.getChannelData(0);
    const outR = ab.getChannelData(1);
    let pos = 0;
    for (let i = 0; i < this.recChunksL.length; i++) {
      outL.set(this.recChunksL[i], pos);
      outR.set(this.recChunksR[i], pos);
      pos += this.recChunksL[i].length;
    }
    this.recChunksL = [];
    this.recChunksR = [];
    return ab;
  }

  /** 画面上のミニ鍵盤をクリックしたときの単音テスト発音 */
  async previewNote(midi, durationMs = 650) {
    this._ensureAudioContext();
    await this.ensureSoundfont(this.instrument);
    this._triggerVoice(midi, 0.85);
    this.onNoteUpdate({ midi, noteName: this.midiToName(midi), freq: this.midiToFreq(midi), rms: 0.5 });
    clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => {
      if (!this.running) {
        this._releaseVoice();
        this.onNoteUpdate({ midi: null, noteName: '--', freq: 0, rms: 0 });
      }
    }, durationMs);
  }

  _processFrame() {
    this.analyser.getFloatTimeDomainData(this.timeBuf);
    // RMS 音量計算
    let sumSq = 0;
    for (let i = 0; i < this.timeBuf.length; i++) sumSq += this.timeBuf[i] * this.timeBuf[i];
    const rms = Math.sqrt(sumSq / this.timeBuf.length);

    if (rms < this.gateThreshold) {
      if (this.currentMidi !== null) {
        this._releaseVoice();
        this.currentMidi = null;
      }
      this.onNoteUpdate({ midi: null, noteName: '--', freq: 0, rms });
      return;
    }

    const freq = this._detectPitchYin(this.timeBuf, this.ctx.sampleRate);
    if (!freq || freq < 65 || freq > 1100) {
      this.onNoteUpdate({ midi: this.currentMidi, noteName: this.currentMidi ? this.midiToName(this.currentMidi) : '--', freq: 0, rms });
      return;
    }

    const rawMidi = Math.round(69 + 12 * Math.log2(freq / 440));
    const snappedMidi = this._snapToScale(rawMidi) + this.octaveShift * 12;
    const clampedMidi = Math.max(28, Math.min(96, snappedMidi));
    const dynGain = Math.min(1.0, Math.max(0.2, (rms - this.gateThreshold) * 6.5));

    if (clampedMidi !== this.currentMidi) {
      this._triggerVoice(clampedMidi, dynGain);
      this.currentMidi = clampedMidi;
    } else if (this.voice && this.voice.envGain) {
      // 持続音（ギター・YMOシンセ・ベース・8bit）は鼻歌の強弱にリアルタイム追従
      if (this.instrument !== 'piano') {
        this.voice.envGain.gain.setTargetAtTime(dynGain * 0.55, this.ctx.currentTime, 0.04);
      }
    }

    this.onNoteUpdate({
      midi: clampedMidi,
      noteName: this.midiToName(clampedMidi),
      freq: this.midiToFreq(clampedMidi),
      rms,
    });
  }

  /** YIN アルゴリズムによる高精度・低遅延な基本周波数 (F0) 検出 */
  _detectPitchYin(buf, sampleRate) {
    const half = Math.floor(buf.length / 2);
    const minTau = Math.floor(sampleRate / 1100);
    const maxTau = Math.min(half - 1, Math.floor(sampleRate / 65));
    const diff = new Float32Array(maxTau + 1);

    for (let tau = minTau; tau <= maxTau; tau++) {
      let sum = 0;
      for (let i = 0; i < half; i += 2) {
        const d = buf[i] - buf[i + tau];
        sum += d * d;
      }
      diff[tau] = sum;
    }

    // Cumulative Mean Normalized Difference Function (CMNDF)
    const cmnd = new Float32Array(maxTau + 1);
    cmnd[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= maxTau; tau++) {
      runningSum += diff[tau];
      cmnd[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
    }

    const threshold = 0.16;
    let bestTau = -1;
    for (let tau = minTau; tau < maxTau; tau++) {
      if (cmnd[tau] < threshold) {
        while (tau + 1 < maxTau && cmnd[tau + 1] < cmnd[tau]) tau++;
        bestTau = tau;
        break;
      }
    }
    if (bestTau === -1) return null;

    // 放物線補間でサブサンプル精度に引き上げ
    const s0 = cmnd[bestTau - 1] ?? cmnd[bestTau];
    const s1 = cmnd[bestTau];
    const s2 = cmnd[bestTau + 1] ?? cmnd[bestTau];
    const denom = 2 * s1 - s2 - s0;
    const betterTau = denom !== 0 ? bestTau + (s2 - s0) / (2 * denom) : bestTau;
    return sampleRate / betterTau;
  }

  /** 選択中のキー＆スケールに最も近い音階へスナップ（音痴補正） */
  _snapToScale(midi) {
    const allowed = ZgHumSynth.SCALES[this.scale] || ZgHumSynth.SCALES.chromatic;
    let bestMidi = midi;
    let bestDist = 99;
    for (let offset = -2; offset <= 2; offset++) {
      const cand = midi + offset;
      const pc = ((cand - this.rootKey) % 12 + 12) % 12;
      if (allowed.includes(pc)) {
        const d = Math.abs(offset);
        if (d < bestDist) {
          bestDist = d;
          bestMidi = cand;
        }
      }
    }
    return bestMidi;
  }

  midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  midiToName(midi) {
    const name = ZgHumSynth.NOTE_NAMES[((midi % 12) + 12) % 12];
    const oct = Math.floor(midi / 12) - 1;
    return `${name}${oct}`;
  }

  /** 選択楽器を発音（SoundFont ロード済みなら本物の生録音サンプルを再生、未ロード/8-bit時はシンセ） */
  _triggerVoice(midi, velocity) {
    this._releaseVoice();
    const sfPlayer = this.sfCache.get(this.instrument);
    if (sfPlayer) {
      this.sfPlayerNote = sfPlayer.play(midi, this.ctx.currentTime, {
        gain: Math.max(0.25, Math.min(1.5, velocity * 1.4)),
        duration: this.instrument === 'piano' ? 2.2 : 3.5,
      });
      return;
    }
    // バックグラウンドで SoundFont をロード開始しておく
    if (ZgHumSynth.SOUNDFONT_MAP[this.instrument]) {
      this.ensureSoundfont(this.instrument);
    }

    const now = this.ctx.currentTime;
    const freq = this.midiToFreq(midi);
    const envGain = this.ctx.createGain();
    const oscs = [];

    if (this.instrument === 'guitar') {
      // エレキギター（ディストーション＋キャビネットLPF）
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc2.type = 'square';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 1.003, now);

      const drive = this.ctx.createWaveShaper();
      drive.curve = this._makeDistortionCurve(110);
      const cab = this.ctx.createBiquadFilter();
      cab.type = 'lowpass';
      cab.frequency.setValueAtTime(2900, now);
      cab.Q.value = 1.4;

      osc1.connect(drive);
      osc2.connect(drive);
      drive.connect(cab);
      cab.connect(envGain);
      envGain.gain.setValueAtTime(0.001, now);
      envGain.gain.linearRampToValueAtTime(velocity * 0.42, now + 0.012);
      envGain.gain.exponentialRampToValueAtTime(velocity * 0.28, now + 0.25);
      oscs.push(osc1, osc2);
    } else if (this.instrument === 'piano') {
      // エレクトリック／グランドピアノ風（倍音＋減衰エンベロープ）
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const osc3 = this.ctx.createOscillator();
      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc3.type = 'sine';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      osc3.frequency.setValueAtTime(freq * 3, now);

      const g2 = this.ctx.createGain(); g2.gain.value = 0.28;
      const g3 = this.ctx.createGain(); g3.gain.value = 0.1;
      const lpf = this.ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(Math.min(8000, freq * 7), now);
      lpf.frequency.exponentialRampToValueAtTime(Math.max(600, freq * 2), now + 0.5);

      osc1.connect(lpf);
      osc2.connect(g2); g2.connect(lpf);
      osc3.connect(g3); g3.connect(lpf);
      lpf.connect(envGain);

      envGain.gain.setValueAtTime(0.001, now);
      envGain.gain.linearRampToValueAtTime(velocity * 0.65, now + 0.008);
      envGain.gain.exponentialRampToValueAtTime(0.001, now + 1.15);
      oscs.push(osc1, osc2, osc3);
    } else if (this.instrument === 'ymo') {
      // YMO風 80年代アナログ・シンセリード（デチューン2鋸波＋レゾナントLPF）
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc2.type = 'sawtooth';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 1.006, now);

      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.Q.value = 5.5;
      flt.frequency.setValueAtTime(freq * 1.5, now);
      flt.frequency.exponentialRampToValueAtTime(Math.min(7500, freq * 6), now + 0.08);
      flt.frequency.exponentialRampToValueAtTime(Math.min(3500, freq * 3), now + 0.35);

      osc1.connect(flt);
      osc2.connect(flt);
      flt.connect(envGain);
      envGain.gain.setValueAtTime(0.001, now);
      envGain.gain.linearRampToValueAtTime(velocity * 0.45, now + 0.015);
      oscs.push(osc1, osc2);
    } else if (this.instrument === 'bass') {
      // 太いシンセベース（1オクターブ下＋パンチLPF）
      const bassFreq = freq * 0.5;
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(bassFreq, now);
      osc2.frequency.setValueAtTime(bassFreq, now);

      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.Q.value = 3.2;
      flt.frequency.setValueAtTime(1400, now);
      flt.frequency.exponentialRampToValueAtTime(280, now + 0.22);

      osc1.connect(flt);
      osc2.connect(envGain);
      flt.connect(envGain);
      envGain.gain.setValueAtTime(0.001, now);
      envGain.gain.linearRampToValueAtTime(velocity * 0.58, now + 0.01);
      oscs.push(osc1, osc2);
    } else {
      // 8-bit ファミコン矩形波
      const osc1 = this.ctx.createOscillator();
      osc1.type = 'square';
      osc1.frequency.setValueAtTime(freq, now);
      osc1.connect(envGain);
      envGain.gain.setValueAtTime(0.001, now);
      envGain.gain.linearRampToValueAtTime(velocity * 0.32, now + 0.005);
      oscs.push(osc1);
    }

    envGain.connect(this.masterGain);
    oscs.forEach((o) => o.start(now));
    this.voice = { oscs, envGain };
  }

  _releaseVoice() {
    if (this.sfPlayerNote) {
      try {
        // ピアノは自然な余韻を残し、ギター/シンセ/ベースはすぐ切る
        if (this.instrument !== 'piano') {
          this.sfPlayerNote.stop(this.ctx.currentTime + 0.08);
        }
      } catch (_) {}
      this.sfPlayerNote = null;
    }
    if (!this.voice || !this.ctx) return;
    const { oscs, envGain } = this.voice;
    const now = this.ctx.currentTime;
    try {
      envGain.gain.cancelScheduledValues(now);
      envGain.gain.setValueAtTime(Math.max(0.001, envGain.gain.value), now);
      envGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      oscs.forEach((o) => o.stop(now + 0.09));
    } catch (_) {}
    this.voice = null;
  }

  _makeDistortionCurve(amount = 80) {
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }
}

window.ZgHumSynth = ZgHumSynth;
