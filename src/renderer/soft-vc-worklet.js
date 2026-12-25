'use strict';

// 超低遅延リアルタイム・ソフトボイチェン AudioWorkletProcessor
// 2系統オーバーラップ・ハニング窓ピッチシフター + ノイズゲート + 暖かみソフトサチュレーション + ブレス感ミキサー

class SoftVoiceChangerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'pitchSemitones', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' },
      { name: 'warmth', defaultValue: 0.15, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'breathiness', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'gateDb', defaultValue: -52, minValue: -80, maxValue: -15, automationRate: 'k-rate' },
      { name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.bufSize = 8192;
    this.bufMask = this.bufSize - 1;
    this.ring = new Float32Array(this.bufSize);
    this.writeIdx = 0;

    // 45ms 程度の滑らかなデュアルグレイン窓（48kHz で約 2160 サンプル）
    this.grainSize = Math.max(1024, Math.min(3072, Math.round(sampleRate * 0.045)));
    this.phase = 0;

    // 簡易ノイズゲートエンベロープ
    this.env = 0;
    this.gateGain = 1;

    // ブレス（息成分）用ハイパスフィルタ状態
    this.hpPrevIn = 0;
    this.hpPrevOut = 0;
    this.noiseSeed = 22222;
  }

  _nextNoise() {
    this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
    return (this.noiseSeed / 0xffffffff) * 2 - 1;
  }

  _readLinear(pos) {
    const p = ((pos % this.bufSize) + this.bufSize) % this.bufSize;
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

      // エンベロープ追従＆ソフトノイズゲート
      const absX = Math.abs(x);
      this.env = absX > this.env ? this.env * 0.85 + absX * 0.15 : this.env * 0.9992 + absX * 0.0008;
      const targetGate = this.env >= gateThresh ? 1.0 : 0.0;
      this.gateGain += (targetGate - this.gateGain) * (targetGate > this.gateGain ? 0.02 : 0.003);

      let y = x;
      if (!bypass && Math.abs(pitchSt) > 0.02) {
        // 2系統 180度位相差のハニング窓ピッチシフト（クリック無し・低遅延）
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
        // ブレス感（声のエンベロープに連動した微細な息成分を混ぜて女性声・ウィスパーの自然さを向上）
        if (breathiness > 0.01) {
          const n = this._nextNoise();
          const hp = 0.88 * (this.hpPrevOut + n - this.hpPrevIn);
          this.hpPrevIn = n;
          this.hpPrevOut = hp;
          y += hp * this.env * breathiness * 0.45;
        }

        // 暖かみチューブ風ソフトサチュレーション（艶・太さ）
        if (warmth > 0.01) {
          const drive = 1 + warmth * 2.2;
          y = Math.tanh(y * drive) / Math.tanh(drive);
        }
      }

      y *= this.gateGain;
      outL[i] = y;
      if (outR) outR[i] = y;

      this.writeIdx = (this.writeIdx + 1) & this.bufMask;
    }

    return true;
  }
}

registerProcessor('soft-vc-processor', SoftVoiceChangerProcessor);
