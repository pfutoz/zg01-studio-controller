'use strict';

// EffeTune 音楽解析ビジュアライザー統合ダッシュボード
// - Chords & Key (リアルタイムコード＆キー表示)
// - NoteColor (12音階カラー音高エネルギーマップ)
// - Fretboard (ギター6弦・15フレット指板リアルタイム点灯)
// - LiveStaff (ト音・ヘ音リアルタイム五線譜)
// - TuningMeter (クロマチックチューナー A4 / セント針)
// - RhythmAnalyzer (リアルタイム BPM ＆ 4拍ビート灯)
// EffeTune WASM DSP 稼働時は C++ SIMD テレメトリを直接描画し、停止時は WASAPI ループバック FFT からフォールバック解析。

(function () {
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const CHORD_QUALITIES = ['', 'm', 'dim', 'aug', 'sus2', 'sus4', '7', 'maj7', 'm7', 'm7b5', 'dim7'];
  const NOTE_COLORS = [
    '#ef4444', // C  Red
    '#f97316', // C# Orange-Red
    '#f59e0b', // D  Amber
    '#eab308', // D# Yellow
    '#84cc16', // E  Lime
    '#22c55e', // F  Green
    '#10b981', // F# Emerald
    '#14b8a6', // G  Teal
    '#06b6d4', // G# Cyan
    '#3b82f6', // A  Blue
    '#8b5cf6', // A# Violet
    '#d946ef', // B  Magenta
  ];
  // ギター標準チューニング (1弦 E4=64 .. 6弦 E2=40)
  const GUITAR_OPEN_MIDI = [64, 59, 55, 50, 45, 40];
  const GUITAR_STRING_NAMES = ['E4', 'B3', 'G3', 'D3', 'A2', 'E2'];
  // 12音階の白鍵ステップ (C=0, D=1, E=2, F=3, G=4, A=5, B=6) とシャープ有無
  const DIATONIC_STEP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
  const IS_SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];

  function formatKeyCode(code) {
    if (code === null || code === undefined || code < 0 || code > 23) return '--';
    const root = NOTE_NAMES[code % 12];
    return code < 12 ? `${root} Major` : `${root} Minor`;
  }

  function formatChord(root, quality, bass) {
    if (root === null || root === undefined || root < 0 || root > 11) return '--';
    const q = CHORD_QUALITIES[quality] ?? '';
    let s = `${NOTE_NAMES[root]}${q}`;
    if (bass !== null && bass !== undefined && bass >= 0 && bass < 12 && bass !== root) {
      s += `/${NOTE_NAMES[bass]}`;
    }
    return s;
  }

  // フォールバック用簡易コードテンプレート（EffeTune DSP 停止時）
  const SIMPLE_CHORDS = [];
  for (let r = 0; r < 12; r++) {
    SIMPLE_CHORDS.push({ root: r, q: 0, tones: [r, (r + 4) % 12, (r + 7) % 12] });
    SIMPLE_CHORDS.push({ root: r, q: 1, tones: [r, (r + 3) % 12, (r + 7) % 12] });
    SIMPLE_CHORDS.push({ root: r, q: 6, tones: [r, (r + 4) % 12, (r + 7) % 12, (r + 10) % 12] });
    SIMPLE_CHORDS.push({ root: r, q: 8, tones: [r, (r + 3) % 12, (r + 7) % 12, (r + 10) % 12] });
  }

  class MusicAiVisualizer {
    constructor(containerEl, opts = {}) {
      this.container = containerEl;
      this.getEffeTune = opts.getEffeTune || (() => null);
      this.getFallbackPlayback = opts.getFallbackPlayback || (() => null);
      this.active = false;
      this._rafId = null;

      // 正規化 88鍵 (MIDI 21..108) & 12音階エネルギー配列
      this.midiLevels = new Float32Array(88);
      this.chroma = new Float32Array(12);
      this.chordText = '--';
      this.chordRoot = -1;
      this.keyText = '--';
      this.tunerCents = 0;
      this.tunerHz = 440;
      this.tunerValid = false;
      this.bpm = 0;
      this.beatIdx = 0;
      this.beatFrac = 0;
      this.sourceMode = 'LOOPBACK';

      this._buildDom();
    }

    _buildDom() {
      if (!this.container) return;
      this.container.innerHTML = `
        <div class="music-viz-grid">
          <!-- 上段左：Chords & Key -->
          <div class="mv-card mv-chord-card">
            <div class="mv-card-head">
              <span>CHORDS &amp; KEY</span>
              <span class="mv-src-badge" id="mv-src-badge">LOOPBACK</span>
            </div>
            <div class="mv-chord-body">
              <div class="mv-chord-main" id="mv-chord-name">--</div>
              <div class="mv-key-sub">
                <span>KEY</span>
                <strong id="mv-key-name">--</strong>
              </div>
            </div>
          </div>

          <!-- 上段右：TuningMeter + RhythmAnalyzer (BPM) -->
          <div class="mv-card mv-tuner-bpm-card">
            <div class="mv-card-head">
              <span>TUNING METER &amp; RHYTHM ANALYZER</span>
              <span class="mono-val" id="mv-bpm-readout">--.- BPM</span>
            </div>
            <div class="mv-tb-body">
              <canvas id="mv-tuner-canvas" width="210" height="72"></canvas>
              <div class="mv-beat-box">
                <div class="mv-beat-leds" id="mv-beat-leds">
                  <span class="mv-beat-dot">1</span>
                  <span class="mv-beat-dot">2</span>
                  <span class="mv-beat-dot">3</span>
                  <span class="mv-beat-dot">4</span>
                </div>
                <div class="mv-a4-label" id="mv-a4-label">A4 = 440.0 Hz</div>
              </div>
            </div>
          </div>

          <!-- 中段左：NoteColor (12音階カラー音高マップ) -->
          <div class="mv-card mv-notecolor-card">
            <div class="mv-card-head"><span>NOTE COLOR（12音階リアルタイムカラー）</span></div>
            <div class="mv-canvas-wrap"><canvas id="mv-notecolor-canvas"></canvas></div>
          </div>

          <!-- 中段右：LiveStaff (リアルタイム五線譜) -->
          <div class="mv-card mv-staff-card">
            <div class="mv-card-head"><span>LIVE STAFF（リアルタイム五線譜）</span></div>
            <div class="mv-canvas-wrap"><canvas id="mv-staff-canvas"></canvas></div>
          </div>

          <!-- 下段全幅：Fretboard (ギター指板) -->
          <div class="mv-card mv-fret-card">
            <div class="mv-card-head"><span>GUITAR FRETBOARD（6弦・15フレット リアルタイム点灯）</span></div>
            <div class="mv-canvas-wrap fret-wrap"><canvas id="mv-fret-canvas"></canvas></div>
          </div>
        </div>
      `;

      this.chordEl = this.container.querySelector('#mv-chord-name');
      this.keyEl = this.container.querySelector('#mv-key-name');
      this.srcBadgeEl = this.container.querySelector('#mv-src-badge');
      this.bpmEl = this.container.querySelector('#mv-bpm-readout');
      this.a4El = this.container.querySelector('#mv-a4-label');
      this.beatDots = Array.from(this.container.querySelectorAll('#mv-beat-leds .mv-beat-dot'));

      this.tunerCanvas = this.container.querySelector('#mv-tuner-canvas');
      this.noteColorCanvas = this.container.querySelector('#mv-notecolor-canvas');
      this.staffCanvas = this.container.querySelector('#mv-staff-canvas');
      this.fretCanvas = this.container.querySelector('#mv-fret-canvas');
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
      for (const c of [this.noteColorCanvas, this.staffCanvas, this.fretCanvas]) {
        if (!c || !c.parentElement) continue;
        const rect = c.parentElement.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) continue;
        c.width = Math.round(rect.width * dpr);
        c.height = Math.round(rect.height * dpr);
        c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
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
        this._updateData();
        this._drawAll();
      };
      this._rafId = requestAnimationFrame(tick);
    }

    _updateData() {
      const et = this.getEffeTune();
      const etTel = et && et.running ? et.telemetry : null;
      const useWasm = Boolean(etTel && (etTel.noteSpectrogram || etTel.noteChordKey || etTel.tuning || etTel.rhythm));
      this.sourceMode = useWasm ? 'EFFETUNE WASM' : 'LOOPBACK FFT';

      if (useWasm) {
        // 1) NoteSpectrogram から 88鍵レベル & 12音階クロマを抽出
        const ns = etTel.noteSpectrogram;
        if (ns && ns.levels) {
          this.chroma.fill(0);
          const firstMidi = ns.firstMidi || 21;
          const div = ns.divisionsPerSemitone || 1;
          const len = ns.levels.length;
          for (let m = 0; m < 88; m++) {
            const midi = 21 + m;
            const idx = Math.round((midi - firstMidi) * div);
            let lv = 0;
            if (idx >= 0 && idx < len) {
              lv = Math.max(0, Math.min(1, (ns.levels[idx] + 64) / 56));
            }
            this.midiLevels[m] = this.midiLevels[m] * 0.55 + lv * 0.45;
            if (this.midiLevels[m] > this.chroma[midi % 12]) {
              this.chroma[midi % 12] = this.midiLevels[m];
            }
          }
        }

        // 2) NoteChordKey テレメトリ
        const ck = etTel.noteChordKey;
        if (ck) {
          const r = ck.confirmedRoot !== null ? ck.confirmedRoot : ck.immediateRoot;
          const q = ck.confirmedQuality !== null ? ck.confirmedQuality : ck.immediateQuality;
          const b = ck.confirmedBass !== null ? ck.confirmedBass : ck.immediateBass;
          this.chordRoot = r !== null ? r : -1;
          this.chordText = formatChord(r, q, b);
          this.keyText = formatKeyCode(ck.localKey !== null ? ck.localKey : ck.overallKey);
        }

        // 3) TuningMeter テレメトリ
        const tn = etTel.tuning;
        if (tn) {
          this.tunerValid = Boolean(tn.valid);
          if (tn.valid) {
            this.tunerCents += (tn.cents - this.tunerCents) * 0.25;
            this.tunerHz = tn.a4Hz || 440;
          }
        }

        // 4) RhythmAnalyzer テレメトリ
        const rh = etTel.rhythm;
        if (rh) {
          const bpm = rh.periodSeconds > 0 ? 60 / rh.periodSeconds : (rh.combBestBpm || 0);
          if (bpm > 35 && bpm < 260) this.bpm = bpm;
          if (Number.isInteger(rh.nextBeatIndex)) {
            this.beatIdx = ((rh.nextBeatIndex % 4) + 4) % 4;
          }
          this.beatFrac = rh.nextBeatFraction || 0;
        }
        return;
      }

      // フォールバック：WASAPI ループバック FFT から 88鍵・クロマ・コード簡易推定
      const pb = this.getFallbackPlayback();
      if (pb && pb.active && pb.analyser && pb.data) {
        pb.analyser.getFloatFrequencyData(pb.data);
        const sr = pb.ctx?.sampleRate || 48000;
        const binHz = sr / pb.analyser.fftSize;
        this.chroma.fill(0);
        let maxNoteEnergy = 0;
        let peakMidi = -1;

        for (let m = 0; m < 88; m++) {
          const midi = 21 + m;
          const hz = 440 * Math.pow(2, (midi - 69) / 12);
          const bin = Math.round(hz / binHz);
          let db = -100;
          if (bin >= 1 && bin < pb.data.length - 1) {
            db = Math.max(pb.data[bin - 1], pb.data[bin], pb.data[bin + 1]);
          }
          const lv = Math.max(0, Math.min(1, (db + 68) / 48));
          this.midiLevels[m] = this.midiLevels[m] * 0.62 + lv * 0.38;
          if (this.midiLevels[m] > this.chroma[midi % 12]) {
            this.chroma[midi % 12] = this.midiLevels[m];
          }
          if (this.midiLevels[m] > maxNoteEnergy) {
            maxNoteEnergy = this.midiLevels[m];
            peakMidi = midi;
          }
        }

        // 簡易コード判定
        if (maxNoteEnergy > 0.25) {
          let bestScore = -1;
          let bestChord = null;
          for (const tpl of SIMPLE_CHORDS) {
            let sc = 0;
            for (const pc of tpl.tones) sc += this.chroma[pc];
            sc /= tpl.tones.length;
            if (sc > bestScore) {
              bestScore = sc;
              bestChord = tpl;
            }
          }
          if (bestChord && bestScore > 0.22) {
            this.chordRoot = bestChord.root;
            this.chordText = formatChord(bestChord.root, bestChord.q, null);
            this.keyText = `${NOTE_NAMES[bestChord.root]} ${bestChord.q === 1 || bestChord.q === 8 ? 'Minor' : 'Major'}`;
          }
          this.tunerValid = peakMidi >= 0;
          this.tunerCents *= 0.85;
        } else {
          this.chordText = '--';
          this.chordRoot = -1;
          this.tunerValid = false;
        }
      }
    }

    _drawAll() {
      // DOM テキスト更新
      if (this.chordEl) {
        this.chordEl.textContent = this.chordText;
        this.chordEl.style.color = this.chordRoot >= 0 ? NOTE_COLORS[this.chordRoot] : '#94a3b8';
      }
      if (this.keyEl) this.keyEl.textContent = this.keyText;
      if (this.srcBadgeEl) {
        this.srcBadgeEl.textContent = this.sourceMode;
        this.srcBadgeEl.classList.toggle('wasm', this.sourceMode === 'EFFETUNE WASM');
      }
      if (this.bpmEl) this.bpmEl.textContent = this.bpm > 0 ? `${this.bpm.toFixed(1)} BPM` : '--.- BPM';
      if (this.a4El) this.a4El.textContent = `A4 = ${this.tunerHz.toFixed(1)} Hz`;
      this.beatDots.forEach((d, i) => d.classList.toggle('lit', this.bpm > 0 && i === this.beatIdx));

      this._drawTuner();
      this._drawNoteColor();
      this._drawLiveStaff();
      this._drawFretboard();
    }

    _drawTuner() {
      const c = this.tunerCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const w = c.width;
      const h = c.height;
      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);

      const cx = w / 2;
      const cy = h - 8;
      const r = h - 18;
      const startA = Math.PI * 1.15;
      const endA = Math.PI * 1.85;

      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, startA, endA);
      ctx.stroke();

      // 中央 ±5¢ グリーンゾーン
      const midA = Math.PI * 1.5;
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, midA - 0.1, midA + 0.1);
      ctx.stroke();

      // 針
      const norm = Math.max(-1, Math.min(1, this.tunerCents / 50));
      const needleA = midA + norm * (endA - startA) * 0.5;
      const inTune = this.tunerValid && Math.abs(this.tunerCents) <= 5;
      ctx.strokeStyle = !this.tunerValid ? '#475569' : (inTune ? '#34d399' : '#f59e0b');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(needleA) * (r - 2), cy + Math.sin(needleA) * (r - 2));
      ctx.stroke();

      ctx.fillStyle = inTune ? '#34d399' : '#cbd5e1';
      ctx.font = '700 10px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(this.tunerValid ? `${this.tunerCents >= 0 ? '+' : ''}${this.tunerCents.toFixed(1)}¢` : '--- ¢', cx, cy - 6);
    }

    _drawNoteColor() {
      const c = this.noteColorCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.width / dpr;
      const h = c.height / dpr;
      if (w < 40 || h < 30) return;

      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);

      const padX = 10;
      const padB = 18;
      const padT = 8;
      const barW = (w - padX * 2) / 12;
      const maxH = h - padT - padB;

      for (let i = 0; i < 12; i++) {
        const lv = this.chroma[i];
        const x = padX + i * barW + 2;
        const bw = Math.max(4, barW - 4);
        const bh = Math.max(3, lv * maxH);
        const y = padT + (maxH - bh);

        ctx.fillStyle = '#141e2e';
        ctx.fillRect(x, padT, bw, maxH);

        ctx.save();
        ctx.fillStyle = NOTE_COLORS[i];
        ctx.globalAlpha = 0.25 + lv * 0.75;
        if (lv > 0.35) {
          ctx.shadowColor = NOTE_COLORS[i];
          ctx.shadowBlur = 8;
        }
        ctx.fillRect(x, y, bw, bh);
        ctx.restore();

        ctx.fillStyle = lv > 0.3 ? '#ffffff' : '#7b8da6';
        ctx.font = '700 9.5px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(NOTE_NAMES[i], x + bw / 2, h - 5);
      }
    }

    _drawLiveStaff() {
      const c = this.staffCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.width / dpr;
      const h = c.height / dpr;
      if (w < 60 || h < 40) return;

      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);

      const stepH = Math.max(4.5, Math.min(7, (h - 24) / 16));
      const midC_Y = h * 0.52;

      // ト音記号 5線 (E4=step+2, G4=+4, B4=+6, D5=+8, F5=+10)
      // ヘ音記号 5線 (A3=-2, F3=-4, D3=-6, B2=-8, G2=-10)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
      ctx.lineWidth = 1;
      const lines = [-10, -8, -6, -4, -2, 2, 4, 6, 8, 10];
      for (const s of lines) {
        const y = midC_Y - s * (stepH * 0.5);
        ctx.beginPath();
        ctx.moveTo(26, y);
        ctx.lineTo(w - 10, y);
        ctx.stroke();
      }

      // 記号ラベル
      ctx.fillStyle = '#64748b';
      ctx.font = '700 10px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillText('G', 10, midC_Y - 4 * (stepH * 0.5) + 3);
      ctx.fillText('F', 10, midC_Y + 4 * (stepH * 0.5) + 3);

      // 発音中の上位 8 音を五線譜上へ描画
      const activeNotes = [];
      for (let m = 0; m < 88; m++) {
        const midi = 21 + m;
        if (midi < 36 || midi > 88) continue;
        if (this.midiLevels[m] > 0.34) {
          activeNotes.push({ midi, lv: this.midiLevels[m] });
        }
      }
      activeNotes.sort((a, b) => b.lv - a.lv);
      const topNotes = activeNotes.slice(0, 8).sort((a, b) => a.midi - b.midi);

      const baseX = 48;
      const spanX = Math.max(40, w - 70);
      topNotes.forEach((n, idx) => {
        const oct = Math.floor(n.midi / 12) - 1; // C4 = 60 -> oct 4
        const pc = n.midi % 12;
        const diaFromC4 = (oct - 4) * 7 + DIATONIC_STEP[pc];
        const y = midC_Y - diaFromC4 * (stepH * 0.5);
        const x = baseX + ((idx + 0.5) / Math.max(1, topNotes.length)) * spanX;

        // 加線 (Middle C 等)
        if (diaFromC4 === 0) {
          ctx.strokeStyle = 'rgba(203, 213, 225, 0.5)';
          ctx.beginPath();
          ctx.moveTo(x - 9, y);
          ctx.lineTo(x + 9, y);
          ctx.stroke();
        }

        ctx.save();
        ctx.fillStyle = NOTE_COLORS[pc];
        ctx.shadowColor = NOTE_COLORS[pc];
        ctx.shadowBlur = 7;
        ctx.beginPath();
        ctx.ellipse(x, y, 5.2, 3.8, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        if (IS_SHARP[pc]) {
          ctx.fillStyle = '#fef3c7';
          ctx.font = '700 10px Consolas, monospace';
          ctx.textAlign = 'right';
          ctx.fillText('#', x - 6, y + 3.5);
        }
      });
    }

    _drawFretboard() {
      const c = this.fretCanvas;
      if (!c) return;
      const ctx = c.getContext('2d');
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.width / dpr;
      const h = c.height / dpr;
      if (w < 120 || h < 50) return;

      // ローズウッド指板ベース
      ctx.fillStyle = '#141114';
      ctx.fillRect(0, 0, w, h);

      const padL = 34;
      const padR = 12;
      const padT = 10;
      const padB = 16;
      const frets = 15;
      const fw = (w - padL - padR) / frets;
      const fh = h - padT - padB;
      const strGap = fh / 5;

      // ポジションマーク (3, 5, 7, 9, 12, 15)
      ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
      for (const f of [3, 5, 7, 9, 12, 15]) {
        const fx = padL + (f - 0.5) * fw;
        if (f === 12) {
          ctx.beginPath();
          ctx.arc(fx, padT + strGap * 1.5, 3.5, 0, Math.PI * 2);
          ctx.arc(fx, padT + strGap * 3.5, 3.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(fx, padT + fh / 2, 3.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // フレット線＋ナット
      for (let f = 0; f <= frets; f++) {
        const x = padL + f * fw;
        ctx.strokeStyle = f === 0 ? '#e2e8f0' : 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = f === 0 ? 3 : 1.2;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + fh);
        ctx.stroke();

        if (f > 0) {
          ctx.fillStyle = '#64748b';
          ctx.font = '600 9px Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(String(f), x - fw / 2, h - 3);
        }
      }

      // 6本の弦 (1弦細め〜6弦太め)
      for (let s = 0; s < 6; s++) {
        const y = padT + s * strGap;
        ctx.strokeStyle = 'rgba(203, 213, 225, 0.45)';
        ctx.lineWidth = 0.9 + s * 0.28;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();

        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 9px Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(GUITAR_STRING_NAMES[s], padL - 6, y + 3);
      }

      // 鳴っている音をギター指板上に NoteColor 点灯
      for (let s = 0; s < 6; s++) {
        const y = padT + s * strGap;
        const openMidi = GUITAR_OPEN_MIDI[s];
        for (let f = 0; f <= frets; f++) {
          const midi = openMidi + f;
          const idx = midi - 21;
          const lv = idx >= 0 && idx < 88 ? this.midiLevels[idx] : 0;
          if (lv < 0.34) continue;
          const pc = midi % 12;
          const x = f === 0 ? padL - 2 : padL + (f - 0.5) * fw;
          const r = 6.5 + lv * 2.2;

          ctx.save();
          ctx.fillStyle = NOTE_COLORS[pc];
          ctx.shadowColor = NOTE_COLORS[pc];
          ctx.shadowBlur = 9;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
          if (pc === this.chordRoot) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
          ctx.restore();

          ctx.fillStyle = '#090d14';
          ctx.font = '800 8px Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(NOTE_NAMES[pc], x, y + 2.8);
        }
      }
    }
  }

  window.MusicAiVisualizer = MusicAiVisualizer;
})();
