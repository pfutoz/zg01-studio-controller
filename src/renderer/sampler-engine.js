'use strict';

/**
 * 16パッド・ローリングサンプラーエンジン (SP-404 風)
 * - Windows 再生音 (WASAPI ループバック) またはマイク音を常時15秒リングバッファ録音
 * - 直近 2秒 / 5秒 / 10秒 をワンクリックで切り出し＋自動無音トリミングしてパッドへ割当
 * - 各パッド独立の Pitch (-12..+12半音) / Volume / Loop / Reverse 再生に対応
 * - 録音前でもすぐ遊べる内蔵シンセドラム＆配信SEキット生成機能付き
 */
class ZgSamplerEngine {
  constructor() {
    this.ctx = new AudioContext({ sampleRate: 48000 });
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1.2; // +3dB 音圧アップ
    // 音割れ防止のマスターリミッター
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2.0;
    this.limiter.knee.value = 6.0;
    this.limiter.ratio.value = 12.0;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.1;
    this.masterGain.connect(this.limiter);
    this.limiter.connect(this.ctx.destination);

    // 15秒間のステレオ・ローリング録音バッファ
    this.ringSeconds = 15;
    this.ringLength = this.ctx.sampleRate * this.ringSeconds;
    this.ringL = new Float32Array(this.ringLength);
    this.ringR = new Float32Array(this.ringLength);
    this.ringWritePos = 0;
    this.ringFilled = 0;

    this.captureStream = null;
    this.captureNode = null;
    this.captureSource = null;
    this.captureKind = null; // 'playback' | 'mic' | null

    // 16パッドのデータ構造
    this.pads = Array.from({ length: 16 }, (_, i) => ({
      index: i,
      name: `PAD ${i + 1}`,
      buffer: null,
      reversedBuffer: null,
      pitch: 0,       // 半音 (-12 .. +12)
      volume: 1.0,    // 0.0 .. 1.5
      loop: false,
      reverse: false,
      activeSources: new Set(),
    }));

    this.onPadStateChange = () => {};
  }

  async ensureRunning() {
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  /** ローリング録音（再生音 または マイク）を開始する */
  async startRollingCapture(kind = 'playback') {
    await this.ensureRunning();
    this.stopRollingCapture();

    let stream;
    if (kind === 'playback') {
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      stream.getVideoTracks().forEach((t) => t.stop());
      const aTracks = stream.getAudioTracks();
      if (aTracks.length === 0) throw new Error('システム音声の取得に失敗しました');
      stream = new MediaStream(aTracks);
    } else {
      let deviceId = undefined;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        const zg = inputs.find((d) => /zg01/i.test(d.label) && /voice/i.test(d.label)) || inputs.find((d) => /zg01/i.test(d.label));
        if (zg) deviceId = zg.deviceId;
      } catch (_) { /* ignore */ }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
    }

    const src = this.ctx.createMediaStreamSource(stream);
    // 静音ダミーノード経由で ScriptProcessorNode を駆動（スピーカー二重出力を防止）
    const proc = this.ctx.createScriptProcessor(2048, 2, 2);
    const silentGain = this.ctx.createGain();
    silentGain.gain.value = 0;

    proc.onaudioprocess = (e) => {
      const inL = e.inputBuffer.getChannelData(0);
      const inR = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : inL;
      for (let i = 0; i < inL.length; i++) {
        this.ringL[this.ringWritePos] = inL[i];
        this.ringR[this.ringWritePos] = inR[i];
        this.ringWritePos = (this.ringWritePos + 1) % this.ringLength;
        if (this.ringFilled < this.ringLength) this.ringFilled++;
      }
    };

    src.connect(proc);
    proc.connect(silentGain);
    silentGain.connect(this.ctx.destination);

    this.captureStream = stream;
    this.captureSource = src;
    this.captureNode = proc;
    this.captureKind = kind;
    return true;
  }

  stopRollingCapture() {
    if (this.captureNode) { try { this.captureNode.disconnect(); } catch (_) {} this.captureNode = null; }
    if (this.captureSource) { try { this.captureSource.disconnect(); } catch (_) {} this.captureSource = null; }
    if (this.captureStream) { this.captureStream.getTracks().forEach((t) => t.stop()); this.captureStream = null; }
    this.captureKind = null;
  }

  /**
   * リングバッファから直近 seconds 秒分を切り出し、自動無音トリミングして指定パッドに格納する
   */
  captureRecentToPad(padIndex, seconds = 5, autoTrim = true) {
    const pad = this.pads[padIndex];
    if (!pad) return null;
    const reqSamples = Math.min(this.ringFilled, Math.floor(seconds * this.ctx.sampleRate));
    if (reqSamples < 1024) {
      throw new Error('録音バッファにまだ音が溜まっていません。ローリング録音を開始して音を流してください。');
    }

    const outL = new Float32Array(reqSamples);
    const outR = new Float32Array(reqSamples);
    let readPos = (this.ringWritePos - reqSamples + this.ringLength) % this.ringLength;
    for (let i = 0; i < reqSamples; i++) {
      outL[i] = this.ringL[readPos];
      outR[i] = this.ringR[readPos];
      readPos = (readPos + 1) % this.ringLength;
    }

    let start = 0;
    let end = reqSamples;
    if (autoTrim) {
      const trimmed = this._findTrimBounds(outL, outR);
      start = trimmed.start;
      end = trimmed.end;
    }

    const len = Math.max(512, end - start);
    const ab = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    ab.getChannelData(0).set(outL.subarray(start, start + len));
    ab.getChannelData(1).set(outR.subarray(start, start + len));

    this._assignBuffer(padIndex, ab, `${this.captureKind === 'mic' ? 'MIC' : 'REC'} ${seconds}s`);
    return pad;
  }

  /** 音声ファイル (WAV/MP3/OGG 等) をデコードしてパッドに割り当てる */
  async loadFileToPad(padIndex, arrayBuffer, fileName) {
    await this.ensureRunning();
    const decoded = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    const cleanName = (fileName || `PAD ${padIndex + 1}`).replace(/\.[^.]+$/, '').slice(0, 18);
    this._assignBuffer(padIndex, decoded, cleanName);
    return this.pads[padIndex];
  }

  /** 外部 AudioBuffer（鼻歌シンセ録音等）を自動無音トリムしてパッドへ割り当てる */
  assignExternalBuffer(padIndex, srcBuffer, name, autoTrim = true) {
    if (!srcBuffer) return null;
    const chL = srcBuffer.getChannelData(0);
    const chR = srcBuffer.numberOfChannels > 1 ? srcBuffer.getChannelData(1) : chL;
    let start = 0;
    let end = chL.length;
    if (autoTrim) {
      const trimmed = this._findTrimBounds(chL, chR);
      start = trimmed.start;
      end = trimmed.end;
    }
    const len = Math.max(512, end - start);
    const ab = this.ctx.createBuffer(2, len, srcBuffer.sampleRate);
    ab.getChannelData(0).set(chL.subarray(start, start + len));
    ab.getChannelData(1).set(chR.subarray(start, start + len));
    this._assignBuffer(padIndex, ab, name || `HUM ${padIndex + 1}`);
    return this.pads[padIndex];
  }

  /** 指定パッドの先頭・末尾の無音を自動トリミングする */
  autoTrimPad(padIndex) {
    const pad = this.pads[padIndex];
    if (!pad || !pad.buffer) return false;
    const ch0 = pad.buffer.getChannelData(0);
    const ch1 = pad.buffer.numberOfChannels > 1 ? pad.buffer.getChannelData(1) : ch0;
    const { start, end } = this._findTrimBounds(ch0, ch1);
    const len = Math.max(512, end - start);
    const ab = this.ctx.createBuffer(pad.buffer.numberOfChannels, len, pad.buffer.sampleRate);
    for (let c = 0; c < pad.buffer.numberOfChannels; c++) {
      ab.getChannelData(c).set(pad.buffer.getChannelData(c).subarray(start, start + len));
    }
    this._assignBuffer(padIndex, ab, pad.name);
    return true;
  }

  _findTrimBounds(chL, chR) {
    const threshold = 0.015;
    let start = 0;
    while (start < chL.length - 1 && Math.max(Math.abs(chL[start]), Math.abs(chR[start])) < threshold) {
      start++;
    }
    let end = chL.length;
    while (end > start + 512 && Math.max(Math.abs(chL[end - 1]), Math.abs(chR[end - 1])) < threshold) {
      end--;
    }
    // アタックを切らないよう 2ms ほど余裕を残す
    start = Math.max(0, start - 96);
    end = Math.min(chL.length, end + 960);
    return { start, end };
  }

  _assignBuffer(padIndex, audioBuffer, name) {
    const pad = this.pads[padIndex];
    this.stopPad(padIndex);
    pad.buffer = audioBuffer;
    pad.reversedBuffer = this._createReversedBuffer(audioBuffer);
    if (name) pad.name = name;
    this.onPadStateChange(padIndex);
  }

  _createReversedBuffer(src) {
    const rev = this.ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let c = 0; c < src.numberOfChannels; c++) {
      const s = src.getChannelData(c);
      const d = rev.getChannelData(c);
      for (let i = 0, j = s.length - 1; i < s.length; i++, j--) {
        d[i] = s[j];
      }
    }
    return rev;
  }

  /** パッドをトリガー再生する（ループ中はトグル停止） */
  async triggerPad(padIndex) {
    await this.ensureRunning();
    const pad = this.pads[padIndex];
    if (!pad || !pad.buffer) return false;

    if (pad.loop && pad.activeSources.size > 0) {
      this.stopPad(padIndex);
      return false;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = pad.reverse ? pad.reversedBuffer : pad.buffer;
    src.playbackRate.value = Math.pow(2, pad.pitch / 12);
    src.loop = pad.loop;

    const gain = this.ctx.createGain();
    gain.gain.value = pad.volume;
    src.connect(gain);
    gain.connect(this.masterGain);

    pad.activeSources.add(src);
    this.onPadStateChange(padIndex);

    src.onended = () => {
      pad.activeSources.delete(src);
      this.onPadStateChange(padIndex);
    };
    src.start();
    return true;
  }

  stopPad(padIndex) {
    const pad = this.pads[padIndex];
    if (!pad) return;
    for (const s of pad.activeSources) {
      try { s.stop(); } catch (_) {}
    }
    pad.activeSources.clear();
    this.onPadStateChange(padIndex);
  }

  stopAll() {
    for (let i = 0; i < this.pads.length; i++) this.stopPad(i);
  }

  clearPad(padIndex) {
    const pad = this.pads[padIndex];
    if (!pad) return;
    this.stopPad(padIndex);
    pad.buffer = null;
    pad.reversedBuffer = null;
    pad.name = `PAD ${padIndex + 1}`;
    pad.pitch = 0;
    pad.loop = false;
    pad.reverse = false;
    this.onPadStateChange(padIndex);
  }

  /** 録音前でも即座に叩いて遊べる内蔵ドラム＆配信SEキット (8音) をロードする */
  loadBuiltInKit() {
    const sr = this.ctx.sampleRate;
    const makeBuf = (sec, fn) => {
      const len = Math.floor(sr * sec);
      const ab = this.ctx.createBuffer(2, len, sr);
      const l = ab.getChannelData(0);
      const r = ab.getChannelData(1);
      for (let i = 0; i < len; i++) {
        const v = fn(i / sr, i, len);
        l[i] = v;
        r[i] = v;
      }
      return ab;
    };

    // PAD 1: 808 Kick
    this._assignBuffer(0, makeBuf(0.42, (t) => {
      const freq = 155 * Math.exp(-t * 28) + 42;
      return Math.tanh(Math.sin(2 * Math.PI * freq * t) * 1.8) * Math.exp(-t * 7.5);
    }), '808 KICK');

    // PAD 2: Snare
    this._assignBuffer(1, makeBuf(0.26, (t) => {
      const noise = (Math.random() * 2 - 1) * Math.exp(-t * 18);
      const tone = Math.sin(2 * Math.PI * (190 * Math.exp(-t * 14) + 110) * t) * Math.exp(-t * 22);
      return (noise * 0.7 + tone * 0.55);
    }), 'SNARE');

    // PAD 3: Closed Hi-Hat
    this._assignBuffer(2, makeBuf(0.08, (t) => {
      return (Math.random() * 2 - 1) * Math.exp(-t * 55) * 0.55;
    }), 'HI-HAT');

    // PAD 4: Clap
    this._assignBuffer(3, makeBuf(0.28, (t) => {
      const burst = (t < 0.035 && Math.floor(t * 100) % 2 === 0) ? 1.0 : 0.7;
      return (Math.random() * 2 - 1) * burst * Math.exp(-t * 16) * 0.7;
    }), 'CLAP');

    // PAD 5: Synth Stab (YMO風コード)
    this._assignBuffer(4, makeBuf(0.45, (t) => {
      const s = Math.sin(2 * Math.PI * 261.6 * t) + Math.sin(2 * Math.PI * 329.6 * t) + Math.sin(2 * Math.PI * 392.0 * t) + 0.5 * Math.sin(2 * Math.PI * 523.2 * t);
      return Math.tanh(s * 0.45) * Math.exp(-t * 6.5);
    }), 'SYNTH STAB');

    // PAD 6: 808 Sub Bass
    this._assignBuffer(5, makeBuf(0.6, (t) => {
      return Math.tanh(Math.sin(2 * Math.PI * 55 * t) * 1.5) * Math.exp(-t * 4.0);
    }), 'SUB BASS');

    // PAD 7: 配信 ピー音 (1kHz Censor Beep)
    this._assignBuffer(6, makeBuf(0.55, (t) => {
      return Math.sin(2 * Math.PI * 1000 * t) * 0.45 * (t < 0.5 ? 1 : Math.max(0, 1 - (t - 0.5) * 20));
    }), 'BEEP (ピー音)');

    // PAD 8: 決定 / チャイム SE
    this._assignBuffer(7, makeBuf(0.45, (t) => {
      const f = t < 0.12 ? 880 : 1318.5;
      return Math.sin(2 * Math.PI * f * t) * Math.exp(-(t < 0.12 ? t : t - 0.12) * 9) * 0.5;
    }), 'CHIME SE');
  }
}

window.ZgSamplerEngine = ZgSamplerEngine;
