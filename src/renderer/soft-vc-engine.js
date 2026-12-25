'use strict';

// 外部ソフト不要・アプリ単体完結の超低遅延ソフトボイチェンエンジン (v2)
// - AudioWorklet を Blob URL で内蔵ロード（app.asar 環境でも 100% 確実に動作）
// - スピーカー環境でのハウリングを防ぐためモニターはデフォルト OFF
// - 「3秒録音 → ループ変換テスト」搭載（スピーカーのままハウリングゼロで音質調整可能！）

(function (global) {
  const WORKLET_SOURCE = `
class SoftVoiceChangerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'pitchSemitones', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' },
      { name: 'warmth', defaultValue: 0.15, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'breathiness', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'gateDb', defaultValue: -56, minValue: -80, maxValue: -15, automationRate: 'k-rate' },
      { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.bufSize = 8192;
    this.bufMask = this.bufSize - 1;
    this.ring = new Float32Array(this.bufSize);
    this.writeIdx = 0;
    // 32ms デュアルグレイン窓（低遅延＆子音が潰れにくい）
    this.grainSize = Math.max(1024, Math.min(2048, Math.round(sampleRate * 0.032)));
    this.phase = 0;
    this.env = 0;
    this.gateGain = 1;
    this.hpPrevIn = 0;
    this.hpPrevOut = 0;
    this.noiseSeed = 22222;
  }

  _nextNoise() {
    this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
    return (this.noiseSeed / 0xffffffff) * 2 - 1;
  }

  _readLinear(pos) {
    let p = pos % this.bufSize;
    if (p < 0) p += this.bufSize;
    const i0 = p | 0;
    const i1 = (i0 + 1) & this.bufMask;
    const frac = p - i0;
    return this.ring[i0] + (this.ring[i1] - this.ring[i0]) * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) return true;

    const inL = input[0];
    const outL = output[0];
    const outR = output[1];
    const len = inL.length;

    const pitchSt = parameters.pitchSemitones[0];
    const warmth = parameters.warmth[0];
    const breathiness = parameters.breathiness[0];
    const gateDb = parameters.gateDb[0];
    const bypass = parameters.bypass[0] >= 0.5;

    const pitchRatio = Math.pow(2, pitchSt / 12);
    const phaseStep = (1 - pitchRatio) / this.grainSize;
    const gateThresh = Math.pow(10, gateDb / 20);

    for (let i = 0; i < len; i++) {
      const x = inL[i];
      this.ring[this.writeIdx] = x;

      const absX = Math.abs(x);
      this.env = absX > this.env ? this.env * 0.85 + absX * 0.15 : this.env * 0.9992 + absX * 0.0008;
      const targetGate = this.env >= gateThresh ? 1.0 : 0.0;
      this.gateGain += (targetGate - this.gateGain) * (targetGate > this.gateGain ? 0.025 : 0.003);

      let y = x;
      if (!bypass && Math.abs(pitchSt) > 0.05) {
        this.phase += phaseStep;
        if (this.phase >= 1) this.phase -= 1;
        if (this.phase < 0) this.phase += 1;

        const p1 = this.phase;
        let p2 = p1 + 0.5;
        if (p2 >= 1) p2 -= 1;

        const w1 = 0.5 * (1 - Math.cos(2 * Math.PI * p1));
        const w2 = 0.5 * (1 - Math.cos(2 * Math.PI * p2));

        const delay1 = p1 * this.grainSize + 64;
        const delay2 = p2 * this.grainSize + 64;

        const s1 = this._readLinear(this.writeIdx - delay1);
        const s2 = this._readLinear(this.writeIdx - delay2);
        y = s1 * w1 + s2 * w2;
      }

      if (!bypass) {
        if (breathiness > 0.01) {
          const n = this._nextNoise();
          const hp = 0.88 * (this.hpPrevOut + n - this.hpPrevIn);
          this.hpPrevIn = n;
          this.hpPrevOut = hp;
          y += hp * this.env * breathiness * 0.45;
        }
        if (warmth > 0.01) {
          const drive = 1 + warmth * 2.4;
          y = Math.tanh(y * drive) / Math.tanh(drive);
        }
      }

      // プリゲイン補償 (+6dB) + 音割れ防止ソフトクリップ
      y = Math.tanh(y * 1.8 * this.gateGain);
      outL[i] = y;
      if (outR) outR[i] = y;

      this.writeIdx = (this.writeIdx + 1) & this.bufMask;
    }
    return true;
  }
}
registerProcessor('soft-vc-processor', SoftVoiceChangerProcessor);
`;

  const SOFT_VC_PRESETS = [
    {
      id: 'natural-female',
      name: 'ナチュラル女性声',
      sub: 'Pitch +7.0 / Formant +0.65 / 息感あり',
      params: { pitch: 7.0, formant: 0.65, breath: 0.24, warmth: 0.12, reverb: 0.14, gain: 2.8, gateDb: -58 },
    },
    {
      id: 'kawaii-anime',
      name: '高音アニメ・カワボ',
      sub: 'Pitch +10.0 / Formant +0.90 / キラキラ',
      params: { pitch: 10.0, formant: 0.90, breath: 0.28, warmth: 0.10, reverb: 0.16, gain: 3.0, gateDb: -56 },
    },
    {
      id: 'fukuyama-radio',
      name: '福山雅治風（艶・深夜ラジオ）',
      sub: 'Pitch -3.0 / Formant -0.45 / 暖か艶',
      params: { pitch: -3.0, formant: -0.45, breath: 0.18, warmth: 0.40, reverb: 0.16, gain: 2.6, gateDb: -58 },
    },
    {
      id: 'deep-ikebo',
      name: '渋め低音イケボ',
      sub: 'Pitch -5.5 / Formant -0.65 / 太め低音',
      params: { pitch: -5.5, formant: -0.65, breath: 0.08, warmth: 0.45, reverb: 0.12, gain: 2.7, gateDb: -58 },
    },
    {
      id: 'whisper-asmr',
      name: 'ウィスパー＆エア感',
      sub: 'Pitch +5.0 / Formant +0.50 / 息多め',
      params: { pitch: 5.0, formant: 0.50, breath: 0.55, warmth: 0.15, reverb: 0.24, gain: 3.0, gateDb: -60 },
    },
    {
      id: 'demon-boss',
      name: '重低音・魔王系',
      sub: 'Pitch -9.5 / Formant -0.95 / 深リバーブ',
      params: { pitch: -9.5, formant: -0.95, breath: 0.05, warmth: 0.68, reverb: 0.36, gain: 2.8, gateDb: -58 },
    },
    {
      id: 'clean-bypass',
      name: '素の声（バイパス）',
      sub: 'ピッチ・声質変換なし',
      params: { pitch: 0, formant: 0, breath: 0, warmth: 0, reverb: 0, gain: 2.0, gateDb: -65, bypass: true },
    },
  ];

  function createImpulseResponse(ctx, durationSec = 0.7, decay = 2.8) {
    const len = Math.floor(ctx.sampleRate * durationSec);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay) * 0.5;
      }
    }
    return buf;
  }

  class SoftVoiceChangerEngine {
    constructor() {
      this.running = false;
      this.testingLoop = false;
      this.ctx = null;
      this.stream = null;
      this.loopSrc = null;
      this.workletNode = null;
      this.monitorAudioEl = null;
      this.outputAudioEl = null;
      this.recordDest = null;
      this.monitorGain = null;
      this.outGain = null;
      this.dryGain = null;
      this.wetGain = null;
      this.formantNodes = null;
      this.analyser = null;
      this.meterRaf = null;
      this.onMeter = null;

      this.params = {
        pitch: 7.0,
        formant: 0.65,
        breath: 0.24,
        warmth: 0.12,
        reverb: 0.14,
        gain: 2.8,
        gateDb: -58,
        bypass: false,
        monitorEnabled: false, // スピーカーでのハウリング防止のためデフォルト OFF
        inputDeviceId: '',
        outputDeviceId: '',
        monitorDeviceId: '',
      };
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

    async _buildProcessingGraph(sourceNode, routeToSpeakerOnly = false) {
      const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
      const workletUrl = URL.createObjectURL(blob);
      try {
        await this.ctx.audioWorklet.addModule(workletUrl);
      } finally {
        URL.revokeObjectURL(workletUrl);
      }

      const preHpf = this.ctx.createBiquadFilter();
      preHpf.type = 'highpass';
      preHpf.frequency.value = 80;

      this.workletNode = new AudioWorkletNode(this.ctx, 'soft-vc-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });

      const lowShelf = this.ctx.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = 230;

      const f1 = this.ctx.createBiquadFilter();
      f1.type = 'peaking';
      f1.Q.value = 1.6;

      const f2 = this.ctx.createBiquadFilter();
      f2.type = 'peaking';
      f2.Q.value = 1.8;

      const highShelf = this.ctx.createBiquadFilter();
      highShelf.type = 'highshelf';
      highShelf.frequency.value = 3800;

      this.formantNodes = { lowShelf, f1, f2, highShelf };

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 12;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.005;
      comp.release.value = 0.12;

      const convolver = this.ctx.createConvolver();
      convolver.buffer = createImpulseResponse(this.ctx, 0.7, 2.8);
      this.dryGain = this.ctx.createGain();
      this.wetGain = this.ctx.createGain();
      this.outGain = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;

      sourceNode.connect(preHpf);
      preHpf.connect(this.workletNode);
      this.workletNode.connect(lowShelf);
      lowShelf.connect(f1);
      f1.connect(f2);
      f2.connect(highShelf);
      highShelf.connect(comp);

      comp.connect(this.dryGain);
      comp.connect(convolver);
      convolver.connect(this.wetGain);
      // 出力段の安全リミッター（5.0x まで上げても音割れ・クリップさせない）
      const outLimiter = this.ctx.createDynamicsCompressor();
      outLimiter.threshold.value = -3;
      outLimiter.knee.value = 3;
      outLimiter.ratio.value = 16;
      outLimiter.attack.value = 0.001;
      outLimiter.release.value = 0.05;

      this.dryGain.connect(this.outGain);
      this.wetGain.connect(this.outGain);
      this.outGain.connect(outLimiter);
      outLimiter.connect(this.analyser);

      // 録音用タップ（変換後の出力ストリームをそのまま取得可能）
      this.recordDest = this.ctx.createMediaStreamDestination();
      outLimiter.connect(this.recordDest);

      if (routeToSpeakerOnly) {
        // テストループ再生時：マイク停止済みなので安全にモニター先スピーカーへ直接出力
        this.monitorGain = this.ctx.createGain();
        this.monitorGain.gain.value = 1.0;
        outLimiter.connect(this.monitorGain);
        const monDest = this.ctx.createMediaStreamDestination();
        this.monitorGain.connect(monDest);
        this.monitorAudioEl = new Audio();
        this.monitorAudioEl.srcObject = monDest.stream;
        this.monitorAudioEl.autoplay = true;
        if (this.params.monitorDeviceId && typeof this.monitorAudioEl.setSinkId === 'function') {
          try { await this.monitorAudioEl.setSinkId(this.params.monitorDeviceId); } catch (_) { /* ignore */ }
        }
        await this.monitorAudioEl.play().catch(() => {});
      } else {
        // 通常ライブモード：Output (VB-Cable等) + Optional Monitor
        const mainDest = this.ctx.createMediaStreamDestination();
        outLimiter.connect(mainDest);
        this.outputAudioEl = new Audio();
        this.outputAudioEl.srcObject = mainDest.stream;
        this.outputAudioEl.autoplay = true;
        if (this.params.outputDeviceId && typeof this.outputAudioEl.setSinkId === 'function') {
          try { await this.outputAudioEl.setSinkId(this.params.outputDeviceId); } catch (_) { /* ignore */ }
        }
        await this.outputAudioEl.play().catch(() => {});

        this.monitorGain = this.ctx.createGain();
        outLimiter.connect(this.monitorGain);
        const monDest = this.ctx.createMediaStreamDestination();
        this.monitorGain.connect(monDest);
        this.monitorAudioEl = new Audio();
        this.monitorAudioEl.srcObject = monDest.stream;
        this.monitorAudioEl.autoplay = true;
        if (this.params.monitorDeviceId && typeof this.monitorAudioEl.setSinkId === 'function') {
          try { await this.monitorAudioEl.setSinkId(this.params.monitorDeviceId); } catch (_) { /* ignore */ }
        }
        await this.monitorAudioEl.play().catch(() => {});
      }
    }

    async start() {
      this.stop();
      const audioConstraint = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        latency: 0.01,
      };
      if (this.params.inputDeviceId) {
        audioConstraint.deviceId = { exact: this.params.inputDeviceId };
      }

      this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
      const src = this.ctx.createMediaStreamSource(this.stream);
      await this._buildProcessingGraph(src, false);

      this.running = true;
      this.testingLoop = false;
      this.applyParams();
      this._startMeterLoop();
      return true;
    }

    /** 3秒録音 → マイクを切ってからスピーカーで安全に変換ループ再生（ハウリング完全ゼロ！） */
    async recordAndLoopTest(durationMs = 3000) {
      this.stop();
      const audioConstraint = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (this.params.inputDeviceId) {
        audioConstraint.deviceId = { exact: this.params.inputDeviceId };
      }
      const recStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      const recCtx = new AudioContext({ sampleRate: 48000 });
      const src = recCtx.createMediaStreamSource(recStream);
      const chunks = [];
      const proc = recCtx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => {
        chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      const silent = recCtx.createGain();
      silent.gain.value = 0;
      src.connect(proc);
      proc.connect(silent);
      silent.connect(recCtx.destination);

      await new Promise((r) => setTimeout(r, durationMs));
      proc.disconnect();
      src.disconnect();
      recStream.getTracks().forEach((t) => t.stop());
      const sr = recCtx.sampleRate;
      await recCtx.close().catch(() => {});

      const totalLen = chunks.reduce((a, b) => a + b.length, 0);
      if (totalLen < sr * 0.2) throw new Error('録音データが空です');
      const merged = new Float32Array(totalLen);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.length; }

      this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: sr });
      const ab = this.ctx.createBuffer(1, totalLen, sr);
      ab.copyToChannel(merged, 0);
      this.loopSrc = this.ctx.createBufferSource();
      this.loopSrc.buffer = ab;
      this.loopSrc.loop = true;

      await this._buildProcessingGraph(this.loopSrc, true);
      this.loopSrc.start();

      this.running = true;
      this.testingLoop = true;
      this.applyParams();
      this._startMeterLoop();
      return true;
    }

    stop() {
      this.running = false;
      this.testingLoop = false;
      if (this.meterRaf) {
        cancelAnimationFrame(this.meterRaf);
        this.meterRaf = null;
      }
      if (this.loopSrc) {
        try { this.loopSrc.stop(); } catch (_) { /* ignore */ }
        this.loopSrc = null;
      }
      if (this.outputAudioEl) {
        this.outputAudioEl.pause();
        this.outputAudioEl.srcObject = null;
        this.outputAudioEl = null;
      }
      if (this.monitorAudioEl) {
        this.monitorAudioEl.pause();
        this.monitorAudioEl.srcObject = null;
        this.monitorAudioEl = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
      if (this.ctx) {
        this.ctx.close().catch(() => {});
        this.ctx = null;
      }
      this.workletNode = null;
      this.formantNodes = null;
      this.recordDest = null;
      if (this.onMeter) this.onMeter(0);
    }

    getProcessedStream() {
      return this.running && this.recordDest ? this.recordDest.stream : null;
    }

    setParams(patch = {}) {
      Object.assign(this.params, patch);
      this.applyParams();
    }

    applyParams() {
      if (!this.running || !this.ctx || !this.workletNode) return;
      const now = this.ctx.currentTime;
      const p = this.params;

      const setAP = (name, val) => {
        const param = this.workletNode.parameters.get(name);
        if (param) param.setTargetAtTime(val, now, 0.015);
      };
      setAP('pitchSemitones', p.bypass ? 0 : p.pitch);
      setAP('warmth', p.bypass ? 0 : p.warmth);
      setAP('breathiness', p.bypass ? 0 : p.breath);
      setAP('gateDb', this.testingLoop ? -78 : p.gateDb);
      setAP('bypass', p.bypass ? 1 : 0);

      if (this.formantNodes) {
        const fmt = p.bypass ? 0 : p.formant;
        const { lowShelf, f1, f2, highShelf } = this.formantNodes;
        if (fmt >= 0) {
          lowShelf.gain.setTargetAtTime(-fmt * 12.0, now, 0.02);
          f1.frequency.setTargetAtTime(550 + fmt * 380, now, 0.02);
          f1.gain.setTargetAtTime(fmt * 4.5, now, 0.02);
          f2.frequency.setTargetAtTime(1650 + fmt * 1150, now, 0.02);
          f2.gain.setTargetAtTime(fmt * 6.0, now, 0.02);
          highShelf.gain.setTargetAtTime(fmt * 5.0, now, 0.02);
        } else {
          const d = Math.abs(fmt);
          lowShelf.gain.setTargetAtTime(d * 8.5, now, 0.02);
          f1.frequency.setTargetAtTime(360 - d * 120, now, 0.02);
          f1.gain.setTargetAtTime(d * 4.0, now, 0.02);
          f2.frequency.setTargetAtTime(1350 - d * 380, now, 0.02);
          f2.gain.setTargetAtTime(-d * 4.5, now, 0.02);
          highShelf.gain.setTargetAtTime(d * 1.5, now, 0.02);
        }
      }

      const rev = p.bypass ? 0 : p.reverb;
      this.dryGain.gain.setTargetAtTime(1 - rev * 0.35, now, 0.02);
      this.wetGain.gain.setTargetAtTime(rev * 0.65, now, 0.02);
      this.outGain.gain.setTargetAtTime(p.gain, now, 0.02);

      if (this.monitorGain) {
        if (this.testingLoop) {
          this.monitorGain.gain.setTargetAtTime(1.0, now, 0.02);
        } else {
          const sameDevice = p.monitorDeviceId && p.outputDeviceId && p.monitorDeviceId === p.outputDeviceId;
          this.monitorGain.gain.setTargetAtTime(p.monitorEnabled && !sameDevice ? 0.9 : 0, now, 0.02);
        }
      }
    }

    async setOutputDevice(deviceId) {
      this.params.outputDeviceId = deviceId;
      if (this.outputAudioEl && typeof this.outputAudioEl.setSinkId === 'function' && deviceId) {
        try { await this.outputAudioEl.setSinkId(deviceId); } catch (_) { /* ignore */ }
      }
      this.applyParams();
    }

    async setMonitorDevice(deviceId) {
      this.params.monitorDeviceId = deviceId;
      if (this.monitorAudioEl && typeof this.monitorAudioEl.setSinkId === 'function' && deviceId) {
        try { await this.monitorAudioEl.setSinkId(deviceId); } catch (_) { /* ignore */ }
      }
      this.applyParams();
    }

    _startMeterLoop() {
      const data = new Uint8Array(this.analyser.fftSize);
      const tick = () => {
        if (!this.running || !this.analyser) return;
        this.analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        if (this.onMeter) this.onMeter(Math.min(100, Math.round(rms * 380)));
        this.meterRaf = requestAnimationFrame(tick);
      };
      this.meterRaf = requestAnimationFrame(tick);
    }
  }

  global.SoftVoiceChangerEngine = SoftVoiceChangerEngine;
  global.SOFT_VC_PRESETS = SOFT_VC_PRESETS;
})(window);
