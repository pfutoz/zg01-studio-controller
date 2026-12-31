// EffeTune C++ SIMD WASM DSP リアルタイム再生＆音楽解析エンジン（@effetune/dsp AudioWorklet 統合）
// 搭載カーネル:
//   [音楽変換] PitchShifterHQ / ModeSwap / JustIntonation / RhythmAnalyzer → Swing / HarmonicEQ (16倍音)
//   [マスタリング] BassExtender / Exciter / TubeSimulator / DattorroPlateReverb / CrossfeedFilter / Volume / BrickwallLimiter
//   [リアルタイム解析テレメトリ] NoteSpectrogram (NoteColor / Chords&Key / Fretboard / LiveStaff) / TuningMeter / RhythmAnalyzer

import { EffeTuneNode } from './vendor/effetune-dsp/worklet.js';

export const EFFETUNE_PRESETS = [
  {
    id: 'hifi-tube',
    name: 'Hi-Fi 真空管マスタリング',
    sub: 'TubeSimulator (12AX7/EL84) + Exciter + Crossfeed',
    params: {
      bass: 18, exciter: 22, tube: 42, reverb: 0, crossfeed: -6, volume: 0,
      pitchShift: 0, fineTune: 0, modeSwapOn: false, justIntOn: false, swingOn: false, harmonicEqOn: false,
    },
  },
  {
    id: 'mode-swap-demo',
    name: '長調↔短調 リアルタイム変換',
    sub: 'ModeSwap (Auto Swap) + Hi-Fi 真空管',
    params: {
      bass: 12, exciter: 15, tube: 25, reverb: 10, crossfeed: -10, volume: 0,
      pitchShift: 0, fineTune: 0, modeSwapOn: true, justIntOn: false, swingOn: false, harmonicEqOn: false,
    },
  },
  {
    id: 'swing-jazz',
    name: 'ジャズ・スウィング変換',
    sub: 'RhythmAnalyzer → Swing (8分+24%) + 真空管',
    params: {
      bass: 14, exciter: 16, tube: 36, reverb: 18, crossfeed: -8, volume: 0,
      pitchShift: 0, fineTune: 0, modeSwapOn: false, justIntOn: false, swingOn: true, swing8: 10, swing16: 0, harmonicEqOn: false,
    },
  },
  {
    id: 'just-intonation',
    name: '純正律ハーモニー＆倍音艶',
    sub: 'JustIntonation (Auto) + HarmonicEQ + Tube',
    params: {
      bass: 10, exciter: 14, tube: 30, reverb: 16, crossfeed: -6, volume: 0,
      pitchShift: 0, fineTune: 0, modeSwapOn: false, justIntOn: true, swingOn: false, harmonicEqOn: true,
    },
  },
  {
    id: 'warm-hall',
    name: 'コンサートホール ＆ 艶',
    sub: 'DattorroPlateReverb + TubeSimulator + Exciter',
    params: {
      bass: 15, exciter: 20, tube: 35, reverb: 26, crossfeed: -8, volume: 0,
      pitchShift: 0, fineTune: 0, modeSwapOn: false, justIntOn: false, swingOn: false, harmonicEqOn: false,
    },
  },
  {
    id: 'pure-direct',
    name: 'ダイレクト（解析のみ・原音）',
    sub: 'エフェクト全バイパス・リアルタイム音楽解析のみ稼働',
    params: {
      bass: 0, exciter: 0, tube: 0, reverb: 0, crossfeed: -30, volume: 0,
      pitchShift: 0, fineTune: 0, modeSwapOn: false, justIntOn: false, swingOn: false, harmonicEqOn: false,
    },
  },
];

class EffeTuneDspEngine {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.source = null;
    this.etNode = null;
    this.dest = null;
    this.audioEl = null;
    this.splitter = null;
    this.analyserL = null;
    this.analyserR = null;
    this.freqL = null;
    this.freqR = null;
    this.timeL = null;
    this.timeR = null;
    this._unsubTelemetry = null;

    this.running = false;
    this.active = false;
    this._starting = false;
    this.bypass = false;
    this.inputDeviceId = '';
    this.outputDeviceId = '';
    this.latencySamples = 0;
    this.presetId = 'hifi-tube';

    // 最新テレメトリ（Music AI ビジュアライザーへ供給）
    this.telemetry = {
      noteSpectrogram: null,
      noteChordKey: null,
      tuning: null,
      rhythm: null,
      updatedAt: 0,
    };

    this.params = {
      // マスタリング系
      bass: 18,
      exciter: 22,
      tube: 42,
      reverb: 0,
      crossfeed: -6,
      volume: 0,
      // 音楽変換系 (PitchShifterHQ / ModeSwap / JustIntonation / Swing / HarmonicEQ)
      pitchShift: 0,       // -12 .. +12 semitones
      fineTune: 0,         // -50 .. +50 cents
      modeSwapOn: false,
      modeSwapInput: 'Auto', // Auto | Major | Minor
      modeSwapKey: 'C',
      modeSwapMinor: 'Natural', // Natural | Harmonic | Melodic
      justIntOn: false,
      justIntKey: 'C',
      justIntMode: 'Auto', // Auto | Major | Minor
      swingOn: false,
      swing8: 10,          // -12.5 .. +12.5
      swing16: 0,          // -12.5 .. +12.5
      metronomeClick: false,
      harmonicEqOn: false,
      harmonicGains: [0, 1.5, 2.0, 1.2, 0.8, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // 16倍音 (-12..+12 dB)
      referenceA4: 440,
    };
  }

  _buildChainDocument() {
    const p = this.params;
    const fxActive = !this.bypass;
    const pitchActive = fxActive && (p.pitchShift !== 0 || p.fineTune !== 0);

    return {
      version: 1,
      chain: [
        // --- 音楽変換 DSP 段 ---
        {
          id: 'pitchhq',
          type: 'PitchShifterHQ',
          enabled: pitchActive,
          parameters: { pitchShift: p.pitchShift, fineTune: p.fineTune },
        },
        {
          id: 'modeswap',
          type: 'ModeSwap',
          enabled: fxActive && Boolean(p.modeSwapOn),
          parameters: {
            inputMode: p.modeSwapInput || 'Auto',
            key: p.modeSwapKey || 'C',
            minorScale: p.modeSwapMinor || 'Natural',
            conversion: 'Swap',
          },
        },
        {
          id: 'justint',
          type: 'JustIntonation',
          enabled: fxActive && Boolean(p.justIntOn),
          parameters: {
            key: p.justIntKey || 'C',
            mode: p.justIntMode || 'Auto',
          },
        },
        // RhythmAnalyzer は常時解析 + Swing の上流ソース
        {
          id: 'rhythm',
          type: 'RhythmAnalyzer',
          enabled: true,
          parameters: {
            minimumBpm: 40,
            maximumBpm: 240,
            metronomeClick: Boolean(p.metronomeClick),
            displayMode: 'band',
          },
        },
        {
          id: 'swing',
          type: 'Swing',
          enabled: fxActive && Boolean(p.swingOn),
          parameters: {
            quarterNote: 0,
            eighthNote: Number(p.swing8) || 0,
            sixteenthNote: Number(p.swing16) || 0,
            phase: 0,
          },
        },
        {
          id: 'harmoniceq',
          type: 'HarmonicEQ',
          enabled: fxActive && Boolean(p.harmonicEqOn),
          parameters: {
            harmonicGain: (p.harmonicGains || new Array(16).fill(0)).slice(0, 16),
          },
        },

        // --- マスタリング DSP 段 ---
        {
          id: 'bass',
          type: 'BassExtender',
          enabled: fxActive && p.bass > 0,
          parameters: { amount: p.bass, outputGain: 0 },
        },
        {
          id: 'exciter',
          type: 'Exciter',
          enabled: fxActive && p.exciter > 0,
          parameters: { highPassFrequency: 3200, drive: 3, mix: p.exciter },
        },
        {
          id: 'tube',
          type: 'TubeSimulator',
          enabled: fxActive && p.tube > 0,
          parameters: { tube: '12AX7', powerTube: 'EL84', mix: p.tube, autoGainReduction: true },
        },
        {
          id: 'reverb',
          type: 'DattorroPlateReverb',
          enabled: fxActive && p.reverb > 0,
          parameters: { preDelay: 12, decay: 0.48, wetMix: p.reverb, dryMix: 100 },
        },
        {
          id: 'crossfeed',
          type: 'CrossfeedFilter',
          enabled: fxActive && p.crossfeed > -28,
          parameters: { level: p.crossfeed, delay: 0.3, lowPassFrequency: 700 },
        },
        {
          id: 'volume',
          type: 'Volume',
          enabled: true,
          parameters: { volume: fxActive ? p.volume : 0 },
        },
        {
          id: 'limiter',
          type: 'BrickwallLimiter',
          enabled: true,
          parameters: { threshold: 0, margin: -0.5, lookahead: 2, release: 80 },
        },

        // --- 出力段リアルタイム解析テレメトリ（音に影響しないパススルー） ---
        {
          id: 'notespec',
          type: 'NoteSpectrogram',
          enabled: true,
          parameters: { minimumMidi: 28, maximumMidi: 91, timbreEnabled: false, chordKeyEnabled: true },
        },
        {
          id: 'tuner',
          type: 'TuningMeter',
          enabled: true,
          parameters: { referenceA4: Number(p.referenceA4) || 440, averagingSeconds: 4 },
        },
      ],
    };
  }

  _bindTelemetry(node) {
    if (this._unsubTelemetry) {
      try { this._unsubTelemetry(); } catch (_) {}
      this._unsubTelemetry = null;
    }
    if (!node || typeof node.onTelemetry !== 'function') return;
    this._unsubTelemetry = node.onTelemetry((frame) => {
      if (!frame) return;
      this.telemetry.updatedAt = performance.now();
      if (frame.type === 'noteSpectrogram') {
        this.telemetry.noteSpectrogram = frame;
      } else if (frame.type === 'noteChordKey') {
        this.telemetry.noteChordKey = frame;
      } else if (frame.type === 'tuning') {
        this.telemetry.tuning = frame;
      } else if (frame.type === 'rhythmAnalyzer') {
        this.telemetry.rhythm = frame;
      }
    });
  }

  async listAudioDevices() {
    try {
      const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
      tmp.getTracks().forEach((t) => t.stop());
    } catch (_) {}
    const all = await navigator.mediaDevices.enumerateDevices();
    const isReal = (d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications';
    return {
      inputs: all.filter((d) => d.kind === 'audioinput' && isReal(d)),
      outputs: all.filter((d) => d.kind === 'audiooutput' && isReal(d)),
    };
  }

  async start() {
    if (this._starting) return { ok: false, latencyMs: '0.0' };
    this._starting = true;
    this.stop();

    try {
      const constraints = {
        audio: {
          deviceId: this.inputDeviceId ? { exact: this.inputDeviceId } : undefined,
          channelCount: 2,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      };

      this.stream = await navigator.mediaDevices.getUserMedia(constraints);

      // AudioContext へ直接 sinkId を指定（MediaStreamDestination + <audio> による余分な遅延や
      // setSinkId 失敗時の CABLE Input フィードバックループを根本防止）
      const ctxOpts = { sampleRate: 48000, latencyHint: 'interactive' };
      if (this.outputDeviceId) ctxOpts.sinkId = this.outputDeviceId;
      try {
        this.ctx = new AudioContext(ctxOpts);
      } catch (_) {
        this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
        if (this.outputDeviceId && typeof this.ctx.setSinkId === 'function') {
          await this.ctx.setSinkId(this.outputDeviceId);
        } else if (this.outputDeviceId) {
          throw new Error('出力デバイス (sinkId) の設定に失敗しました（ループ防止のため起動を中止）');
        }
      }
      await this.ctx.resume();

      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.etNode = await EffeTuneNode.create(this.ctx, this._buildChainDocument(), {
        channels: 2,
        seed: 0,
        variant: 'auto',
      });
      this._bindTelemetry(this.etNode);
      this.latencySamples = this.etNode.latencySamples || 0;

      // ステレオ L / R 解析ノード（プロ・アナライザー連動用）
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

      this.source.connect(this.etNode);
      this.etNode.connect(this.ctx.destination);
      this.etNode.connect(this.splitter);
      this.splitter.connect(this.analyserL, 0);
      this.splitter.connect(this.analyserR, 1);

      this.running = true;
      this.active = true;
      return { ok: true, latencyMs: (this.latencySamples / 48).toFixed(1) };
    } catch (err) {
      this.stop();
      throw err;
    } finally {
      this._starting = false;
    }
  }

  async setOutputDevice(deviceId) {
    this.outputDeviceId = deviceId || '';
    if (this.ctx && this.outputDeviceId && typeof this.ctx.setSinkId === 'function') {
      try {
        await this.ctx.setSinkId(this.outputDeviceId);
      } catch (e) {
        console.warn('[EffeTuneDsp] ctx.setSinkId failed:', e);
      }
    }
  }

  async _rebuildNodeInPlace() {
    if (!this.running || !this.ctx || !this.source) return;
    const oldNode = this.etNode;
    const newNode = await EffeTuneNode.create(this.ctx, this._buildChainDocument(), {
      channels: 2,
      seed: 0,
      variant: 'auto',
    });
    this._bindTelemetry(newNode);
    this.source.disconnect();
    this.source.connect(newNode);
    newNode.connect(this.ctx.destination);
    if (this.splitter) newNode.connect(this.splitter);
    if (oldNode) {
      try { oldNode.disconnect(); } catch (_) {}
      try { oldNode.close(); } catch (_) {}
    }
    this.etNode = newNode;
    this.latencySamples = newNode.latencySamples || 0;
  }

  async setParams(patch) {
    const prev = { ...this.params };
    if (patch.harmonicGains) {
      this.params.harmonicGains = [...patch.harmonicGains];
    }
    Object.assign(this.params, patch || {});
    if (!this.running || !this.etNode) return;

    const prevPitchOn = prev.pitchShift !== 0 || prev.fineTune !== 0;
    const nextPitchOn = this.params.pitchShift !== 0 || this.params.fineTune !== 0;

    const needsRebuild =
      prevPitchOn !== nextPitchOn ||
      Boolean(prev.modeSwapOn) !== Boolean(this.params.modeSwapOn) ||
      Boolean(prev.justIntOn) !== Boolean(this.params.justIntOn) ||
      Boolean(prev.swingOn) !== Boolean(this.params.swingOn) ||
      Boolean(prev.harmonicEqOn) !== Boolean(this.params.harmonicEqOn) ||
      (prev.bass === 0) !== (this.params.bass === 0) ||
      (prev.exciter === 0) !== (this.params.exciter === 0) ||
      (prev.tube === 0) !== (this.params.tube === 0) ||
      (prev.reverb === 0) !== (this.params.reverb === 0) ||
      (prev.crossfeed <= -28) !== (this.params.crossfeed <= -28);

    if (needsRebuild) {
      await this._rebuildNodeInPlace();
      return;
    }

    if (this.bypass) return;
    try {
      if (patch.pitchShift !== undefined && nextPitchOn) await this.etNode.setParam('pitchhq', 'pitchShift', this.params.pitchShift);
      if (patch.fineTune !== undefined && nextPitchOn) await this.etNode.setParam('pitchhq', 'fineTune', this.params.fineTune);
      if (this.params.modeSwapOn) {
        if (patch.modeSwapInput !== undefined) await this.etNode.setParam('modeswap', 'inputMode', this.params.modeSwapInput);
        if (patch.modeSwapKey !== undefined) await this.etNode.setParam('modeswap', 'key', this.params.modeSwapKey);
        if (patch.modeSwapMinor !== undefined) await this.etNode.setParam('modeswap', 'minorScale', this.params.modeSwapMinor);
      }
      if (this.params.justIntOn) {
        if (patch.justIntKey !== undefined) await this.etNode.setParam('justint', 'key', this.params.justIntKey);
        if (patch.justIntMode !== undefined) await this.etNode.setParam('justint', 'mode', this.params.justIntMode);
      }
      if (this.params.swingOn) {
        if (patch.swing8 !== undefined) await this.etNode.setParam('swing', 'eighthNote', this.params.swing8);
        if (patch.swing16 !== undefined) await this.etNode.setParam('swing', 'sixteenthNote', this.params.swing16);
      }
      if (patch.metronomeClick !== undefined) await this.etNode.setParam('rhythm', 'metronomeClick', Boolean(this.params.metronomeClick));
      if (patch.harmonicGains !== undefined && this.params.harmonicEqOn) await this.etNode.setParam('harmoniceq', 'harmonicGain', this.params.harmonicGains);
      if (patch.referenceA4 !== undefined) await this.etNode.setParam('tuner', 'referenceA4', Number(this.params.referenceA4));

      if (patch.bass !== undefined && this.params.bass > 0) await this.etNode.setParam('bass', 'amount', this.params.bass);
      if (patch.exciter !== undefined && this.params.exciter > 0) await this.etNode.setParam('exciter', 'mix', this.params.exciter);
      if (patch.tube !== undefined && this.params.tube > 0) await this.etNode.setParam('tube', 'mix', this.params.tube);
      if (patch.reverb !== undefined && this.params.reverb > 0) await this.etNode.setParam('reverb', 'wetMix', this.params.reverb);
      if (patch.crossfeed !== undefined && this.params.crossfeed > -28) await this.etNode.setParam('crossfeed', 'level', this.params.crossfeed);
      if (patch.volume !== undefined) await this.etNode.setParam('volume', 'volume', this.params.volume);
    } catch (e) {
      console.warn('[EffeTuneDsp] setParam fallback rebuild:', e);
      await this._rebuildNodeInPlace();
    }
  }

  async setBypass(flag) {
    this.bypass = Boolean(flag);
    if (this.running) await this._rebuildNodeInPlace();
  }

  stop() {
    this.running = false;
    this.active = false;
    if (this._unsubTelemetry) {
      try { this._unsubTelemetry(); } catch (_) {}
      this._unsubTelemetry = null;
    }
    if (this.audioEl) {
      try { this.audioEl.pause(); this.audioEl.srcObject = null; } catch (_) {}
      this.audioEl = null;
    }
    if (this.etNode) {
      try { this.etNode.disconnect(); } catch (_) {}
      try { this.etNode.close(); } catch (_) {}
      this.etNode = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.source = null;
    this.dest = null;
    this.splitter = null;
    this.analyserL = null;
    this.analyserR = null;
    this.telemetry = { noteSpectrogram: null, noteChordKey: null, tuning: null, rhythm: null, updatedAt: 0 };
  }
}

window.EffeTuneDspEngine = EffeTuneDspEngine;
window.EFFETUNE_PRESETS = EFFETUNE_PRESETS;
window.dispatchEvent(new Event('effetune-dsp-ready'));
