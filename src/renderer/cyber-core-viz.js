'use strict';

// 松本零士風「波動音響艦橋（WAVE MOTION AUDIO BRIDGE）」CRT レーダースコープ ＆ 光流体配管ビジュアライザー
// Canvas 60fps で回転スイープ・音圧波形・エフェクト物理演出を描画し、左右の零士アナログ計器とIN→OUT配管をリアルタイム連動させる。

(function () {
  const PHASE_PALETTES = {
    cyan: { main: '#38e8ff', glow: 'rgba(56, 232, 255, 0.55)', sub: '#fbbf24', grid: 'rgba(56, 232, 255, 0.16)', label: 'WAVE-MOTION CYAN' },
    amber: { main: '#ffb020', glow: 'rgba(255, 176, 32, 0.55)', sub: '#38e8ff', grid: 'rgba(255, 176, 32, 0.16)', label: 'ENGINE AMBER' },
    crimson: { main: '#ff4d4f', glow: 'rgba(255, 77, 79, 0.55)', sub: '#fbbf24', grid: 'rgba(255, 77, 79, 0.16)', label: 'TACTICAL RED' },
    magenta: { main: '#e879f9', glow: 'rgba(232, 121, 249, 0.55)', sub: '#38e8ff', grid: 'rgba(232, 121, 249, 0.16)', label: 'GALAXY VIOLET' },
    emerald: { main: '#34d399', glow: 'rgba(52, 211, 153, 0.55)', sub: '#fbbf24', grid: 'rgba(52, 211, 153, 0.16)', label: 'RADAR GREEN' },
  };

  class LeijiBridgeVisualizer {
    constructor(containerEl, opts = {}) {
      this.container = containerEl;
      this.onNavigateTab = opts.onNavigateTab || (() => {});
      this.phase = 'amber';
      this.sweepAngle = 0;
      this.particlesPhase = 0;

      // リアルタイム状態スナップショット
      this.state = {
        connected: false,
        model: 'ZG01',
        pbLevel: 0,      // 0..1
        micLevel: 0,     // 0..1
        fftBins: null,   // Uint8Array optional
        outMode: 'HP',   // 'HP' | 'SP'
        hdmiCh: 1,
        micMuted: false,
        p48v: false,
        physMicPct: 0,
        pbEngine: 'zg',  // 'zg' | 'gpu'
        gpuEqRunning: false,
        gpuEqPhase: 'linear-fir',
        gpuEqBypass: false,
        gpuEqWidth: 100,
        gpuEqWarmth: 0,
        gpuEqSub: 0,
        gpuEqCrossfeed: 0,
        gpuEqGrDb: 0,
        zgGameFxOn: false,
        zgMonEqOn: false,
        micDspOn: false,
        vfxMode: 'zg',   // 'zg' | 'soft' | 'gpu'
        softVcRunning: false,
        softVcPresetName: '',
        zgVfxOn: false,
        winOutName: '',
        winInName: '',
      };

      this._smoothPb = 0;
      this._smoothMic = 0;
      this._flashAlpha = 0;
      this._rafId = null;

      this._buildDom();
      this._startLoop();
    }

    _buildDom() {
      if (!this.container) return;
      this.container.innerHTML = `
        <div class="bridge-cockpit">
          <!-- 左翼：IN → DSP 機関配管 -->
          <div class="bridge-wing left-wing">
            <div class="bridge-wing-title">SIGNAL INTAKE // 入力・機関部</div>
            <div class="pipe-chain" id="pipe-pb-in">
              <button class="pipe-node" data-jump="quick" title="Windows / HDMI 入力ソース">
                <span class="pn-led on"></span>
                <span class="pn-code">IN-01</span>
                <span class="pn-name" id="bn-pb-in">PC / HDMI 再生音</span>
              </button>
              <div class="pipe-tube" id="pt-pb-1"><div class="pipe-flow"></div></div>
              <button class="pipe-node" data-jump="playback" title="クリックで再生音 DSP / GPU EQ タブへ移動">
                <span class="pn-led" id="led-pb-dsp"></span>
                <span class="pn-code">DSP-A</span>
                <span class="pn-name" id="bn-pb-dsp">ZG01 内蔵 DSP</span>
              </button>
            </div>

            <div class="pipe-chain" id="pipe-mic-in">
              <button class="pipe-node" data-jump="mic-dsp" title="クリックでマイク DSP タブへ移動">
                <span class="pn-led on" id="led-mic-in"></span>
                <span class="pn-code">IN-02</span>
                <span class="pn-name" id="bn-mic-in">ZG01 マイク</span>
              </button>
              <div class="pipe-tube" id="pt-mic-1"><div class="pipe-flow"></div></div>
              <button class="pipe-node" data-jump="fx" title="クリックで Voice FX / ボイチェンタブへ移動">
                <span class="pn-led" id="led-mic-fx"></span>
                <span class="pn-code">FX-B</span>
                <span class="pn-name" id="bn-mic-fx">ボイチェン待機</span>
              </button>
            </div>
          </div>

          <!-- 中央：丸型 CRT 艦橋レーダースコープ -->
          <div class="bridge-crt-bezel">
            <span class="rivet tl"></span><span class="rivet tr"></span>
            <span class="rivet bl"></span><span class="rivet br"></span>
            <div class="crt-top-plate">
              <span class="crt-tag">WAVE MOTION AUDIO RADAR</span>
              <span class="crt-phase-tag" id="crt-phase-label">ENGINE AMBER</span>
            </div>
            <div class="crt-screen-frame">
              <canvas id="bridge-radar-canvas" width="248" height="210"></canvas>
              <div class="crt-scanline-overlay"></div>
              <div class="crt-glass-glare"></div>
            </div>
            <div class="crt-bottom-telemetry">
              <span id="crt-tel-left">SYNC: STANDALONE</span>
              <span id="crt-tel-right">OUTPUT: HP</span>
            </div>
          </div>

          <!-- 右翼：零士アナログ出力計 ＆ OUT 配管 -->
          <div class="bridge-wing right-wing">
            <div class="bridge-wing-title">OUTPUT REACTOR // 出力計・送出</div>
            <div class="bridge-mini-meters">
              <div class="mini-leiji-meter" id="mini-meter-pb">
                <svg viewBox="0 0 100 62" width="108" height="66">
                  <rect x="2" y="2" width="96" height="58" rx="7" class="mlm-bg" />
                  <path d="M 14 48 A 36 36 0 0 1 86 48" class="mlm-arc" />
                  <path d="M 70 20 A 36 36 0 0 1 86 48" class="mlm-arc-red" />
                  <g class="mlm-needle-g" id="mlm-needle-pb" transform="rotate(-65 50 48)">
                    <line x1="50" y1="48" x2="50" y2="14" class="mlm-needle" />
                  </g>
                  <circle cx="50" cy="48" r="4" class="mlm-hub" />
                  <text x="50" y="57" text-anchor="middle" class="mlm-lbl">PLAYBACK LVL</text>
                </svg>
              </div>
              <div class="mini-leiji-meter" id="mini-meter-mic">
                <svg viewBox="0 0 100 62" width="108" height="66">
                  <rect x="2" y="2" width="96" height="58" rx="7" class="mlm-bg" />
                  <path d="M 14 48 A 36 36 0 0 1 86 48" class="mlm-arc" />
                  <path d="M 70 20 A 36 36 0 0 1 86 48" class="mlm-arc-red" />
                  <g class="mlm-needle-g" id="mlm-needle-mic" transform="rotate(-65 50 48)">
                    <line x1="50" y1="48" x2="50" y2="14" class="mlm-needle" />
                  </g>
                  <circle cx="50" cy="48" r="4" class="mlm-hub" />
                  <text x="50" y="57" text-anchor="middle" class="mlm-lbl">MIC PRESSURE</text>
                </svg>
              </div>
            </div>

            <div class="pipe-chain right-out-chain">
              <div class="pipe-tube" id="pt-pb-2"><div class="pipe-flow"></div></div>
              <button class="pipe-node" data-jump="mixer" title="クリックでミキサー＆出力タブへ移動">
                <span class="pn-led on" id="led-pb-out"></span>
                <span class="pn-code">OUT-A</span>
                <span class="pn-name" id="bn-pb-out">HP ヘッドホン出力</span>
              </button>
            </div>
            <div class="pipe-chain right-out-chain">
              <div class="pipe-tube" id="pt-mic-2"><div class="pipe-flow"></div></div>
              <button class="pipe-node" data-jump="mixer" title="クリックでミキサー＆出力タブへ移動">
                <span class="pn-led on" id="led-mic-out"></span>
                <span class="pn-code">OUT-B</span>
                <span class="pn-name" id="bn-mic-out">通話 / 配信ライン</span>
              </button>
            </div>
          </div>
        </div>

        <!-- 誰でも1秒でわかる日本語ステータス電光掲示板 -->
        <div class="bridge-status-ticker">
          <div class="ticker-row">
            <span class="ticker-badge pb">再生音</span>
            <span class="ticker-text" id="ticker-pb-text">PCの再生音 → ZG01 内蔵 DSP → ヘッドホンへ出力中</span>
          </div>
          <div class="ticker-row">
            <span class="ticker-badge mic">マイク</span>
            <span class="ticker-text" id="ticker-mic-text">ZG01 マイク → 通常クリア音声（ボイチェンOFF）→ LINE / Discord へ出力</span>
          </div>
        </div>
      `;

      this.canvas = this.container.querySelector('#bridge-radar-canvas');
      this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

      this.container.querySelectorAll('.pipe-node[data-jump]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.onNavigateTab(btn.dataset.jump);
        });
      });

      // 覚醒・機関始動フラッシュオーバーレイを body に1つ用意
      if (!document.getElementById('bridge-launch-overlay')) {
        const ov = document.createElement('div');
        ov.id = 'bridge-launch-overlay';
        ov.className = 'bridge-launch-overlay hidden';
        ov.innerHTML = `
          <div class="blo-scan"></div>
          <div class="blo-box">
            <div class="blo-code" id="blo-code">// WAVE MOTION ENGINE ENGAGED</div>
            <div class="blo-title" id="blo-title">機関接続完了</div>
          </div>
        `;
        document.body.appendChild(ov);
      }
    }

    setPhase(phaseKey) {
      if (!PHASE_PALETTES[phaseKey]) phaseKey = 'amber';
      this.phase = phaseKey;
      document.body.dataset.bridgePhase = phaseKey;
      const lbl = this.container?.querySelector('#crt-phase-label');
      if (lbl) lbl.textContent = PHASE_PALETTES[phaseKey].label;
    }

    triggerLaunchSequence(title, code, phaseKey) {
      if (phaseKey) this.setPhase(phaseKey);
      this._flashAlpha = 1.0;
      const ov = document.getElementById('bridge-launch-overlay');
      const codeEl = document.getElementById('blo-code');
      const titleEl = document.getElementById('blo-title');
      if (!ov) return;
      if (codeEl) codeEl.textContent = code || '// ENERGY CHARGE 100% — LINK ESTABLISHED';
      if (titleEl) titleEl.textContent = title || '機関設定完了';
      ov.classList.remove('hidden', 'fade-out');
      clearTimeout(this._ovTimer1);
      clearTimeout(this._ovTimer2);
      this._ovTimer1 = setTimeout(() => ov.classList.add('fade-out'), 360);
      this._ovTimer2 = setTimeout(() => ov.classList.add('hidden'), 780);
    }

    updateState(patch) {
      Object.assign(this.state, patch);
      this._refreshDomNodes();
    }

    _refreshDomNodes() {
      if (!this.container) return;
      const s = this.state;

      // 再生音ノード名 & LED
      const pbDspName = s.gpuEqRunning
        ? (s.gpuEqBypass ? 'GPU 31B EQ (BYPASS)' : `GPU 31B ${s.gpuEqPhase === 'linear-fir' ? 'FIR' : 'MIN-PH'}`)
        : (s.zgGameFxOn || s.zgMonEqOn ? 'ZG01 内蔵 EQ 稼働' : 'ZG01 ダイレクト');
      const bnPbDsp = this.container.querySelector('#bn-pb-dsp');
      if (bnPbDsp) bnPbDsp.textContent = pbDspName;

      const ledPbDsp = this.container.querySelector('#led-pb-dsp');
      if (ledPbDsp) {
        ledPbDsp.classList.toggle('on', (s.gpuEqRunning && !s.gpuEqBypass) || s.zgGameFxOn || s.zgMonEqOn);
      }

      // マイクノード名 & LED
      const bnMicIn = this.container.querySelector('#bn-mic-in');
      if (bnMicIn) {
        bnMicIn.textContent = s.micMuted
          ? 'MIC ミュート中'
          : `ZG01 マイク (${s.physMicPct}%)`;
      }
      const ledMicIn = this.container.querySelector('#led-mic-in');
      if (ledMicIn) {
        ledMicIn.classList.toggle('on', !s.micMuted);
        ledMicIn.classList.toggle('danger', s.micMuted);
      }

      const bnMicFx = this.container.querySelector('#bn-mic-fx');
      const ledMicFx = this.container.querySelector('#led-mic-fx');
      const vfxActive = s.softVcRunning || s.zgVfxOn;
      if (bnMicFx) {
        if (s.softVcRunning) bnMicFx.textContent = `ソフトボイチェン (${s.softVcPresetName || 'ON'})`;
        else if (s.zgVfxOn) bnMicFx.textContent = 'ZG01 内蔵ボイチェン';
        else bnMicFx.textContent = '素声（ボイチェンOFF）';
      }
      if (ledMicFx) ledMicFx.classList.toggle('on', vfxActive);

      // 出力先ノード
      const bnPbOut = this.container.querySelector('#bn-pb-out');
      if (bnPbOut) bnPbOut.textContent = s.outMode === 'SP' ? 'SP スピーカー出力' : 'HP ヘッドホン出力';
      const bnMicOut = this.container.querySelector('#bn-mic-out');
      if (bnMicOut) bnMicOut.textContent = s.softVcRunning ? 'CABLE Input → 通話' : 'ZG01 Voice / 配信';

      // CRT 下部テレメトリ
      const telL = this.container.querySelector('#crt-tel-left');
      if (telL) telL.textContent = s.connected ? `LINK: ${s.model} ONLINE` : 'LINK: STANDALONE';
      const telR = this.container.querySelector('#crt-tel-right');
      if (telR) telR.textContent = `OUT: ${s.outMode} · HDMI${s.hdmiCh}${s.p48v ? ' · +48V' : ''}`;

      // 日本語リアルタイム状態電光掲示板
      const tkPb = this.container.querySelector('#ticker-pb-text');
      if (tkPb) {
        const outJp = s.outMode === 'SP' ? 'スピーカー' : 'ヘッドホン';
        if (s.gpuEqRunning && !s.gpuEqBypass) {
          const modeJp = s.gpuEqPhase === 'linear-fir' ? 'Linear-Phase FIR（位相ズレ0）' : 'Min-Phase（極限低遅延）';
          tkPb.textContent = `PC再生音 → GPU 31Band 高音質EQ［${modeJp}］→ ZG01 ${outJp}へ出力中`;
        } else if (s.zgGameFxOn || s.zgMonEqOn) {
          tkPb.textContent = `PC / HDMI再生音 → ZG01 内蔵ハードウェアEQ（0ms）→ ZG01 ${outJp}へ出力中`;
        } else {
          tkPb.textContent = `PC / HDMI再生音 → ストレート出力（EQバイパス）→ ZG01 ${outJp}へ出力中`;
        }
      }

      const tkMic = this.container.querySelector('#ticker-mic-text');
      if (tkMic) {
        if (s.micMuted) {
          tkMic.textContent = '⚠ マイクは現在ミュート（封鎖中）です — 解除するには上部 MIC MUTE を押してください';
        } else if (s.softVcRunning) {
          tkMic.textContent = `ZG01マイク → 内蔵ソフトボイチェン稼働中［${s.softVcPresetName || 'カスタム'}］→ CABLE Input（LINE / Discord マイクは CABLE Output）`;
        } else if (s.zgVfxOn) {
          tkMic.textContent = 'ZG01マイク → ZG01 内蔵 Voice FX（ゼロ遅延）→ LINE / Discord / 配信へ出力中';
        } else {
          tkMic.textContent = 'ZG01マイク → クリア素声（ノイズゲート＆コンプ対応）→ LINE / Discord / 配信へ出力中';
        }
      }
    }

    _startLoop() {
      const tick = () => {
        this._rafId = requestAnimationFrame(tick);
        // トップページが非表示のときは描画負荷を最小化
        const quickView = document.getElementById('view-quick');
        if (!quickView || !quickView.classList.contains('active')) return;
        this._drawFrame();
      };
      this._rafId = requestAnimationFrame(tick);
    }

    _drawFrame() {
      const s = this.state;
      const pal = PHASE_PALETTES[this.phase] || PHASE_PALETTES.amber;

      // スムージング
      this._smoothPb += (s.pbLevel - this._smoothPb) * 0.25;
      this._smoothMic += ((s.micMuted ? 0 : s.micLevel) - this._smoothMic) * 0.28;
      if (this._flashAlpha > 0.01) this._flashAlpha *= 0.90;

      // 左右の零士ミニアナログ指針メーターを更新 (-65deg .. +65deg)
      const pbNeedle = this.container?.querySelector('#mlm-needle-pb');
      if (pbNeedle) {
        const deg = -65 + Math.min(1, this._smoothPb * 1.15) * 130;
        pbNeedle.setAttribute('transform', `rotate(${deg.toFixed(1)} 50 48)`);
      }
      const micNeedle = this.container?.querySelector('#mlm-needle-mic');
      if (micNeedle) {
        const deg = -65 + Math.min(1, this._smoothMic * 1.15) * 130;
        micNeedle.setAttribute('transform', `rotate(${deg.toFixed(1)} 50 48)`);
      }

      // パイプの光流体スピード＆明るさを音圧に連動
      const pbActive = this._smoothPb > 0.02 || s.gpuEqRunning;
      const micActive = !s.micMuted && (this._smoothMic > 0.02 || s.softVcRunning || s.zgVfxOn);
      ['pt-pb-1', 'pt-pb-2'].forEach((id) => {
        const el = this.container?.querySelector(`#${id}`);
        if (el) {
          el.classList.toggle('active', pbActive);
          el.style.setProperty('--pipe-intensity', String(Math.min(1, 0.35 + this._smoothPb * 0.9).toFixed(2)));
        }
      });
      ['pt-mic-1', 'pt-mic-2'].forEach((id) => {
        const el = this.container?.querySelector(`#${id}`);
        if (el) {
          el.classList.toggle('active', micActive);
          el.classList.toggle('sealed', s.micMuted);
          el.style.setProperty('--pipe-intensity', String(Math.min(1, 0.35 + this._smoothMic * 0.9).toFixed(2)));
        }
      });

      if (!this.ctx || !this.canvas) return;
      const ctx = this.ctx;
      const w = this.canvas.width;
      const h = this.canvas.height;
      const cx = w / 2;
      const cy = h / 2;
      const maxR = Math.min(cx, cy) - 12;

      // 背景クリア（深い CRT 暗緑/暗紺）
      ctx.fillStyle = '#040b0e';
      ctx.fillRect(0, 0, w, h);

      // 中心からのほのかな CRT 蛍光グロー
      const bgGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, maxR + 10);
      bgGrad.addColorStop(0, s.gpuEqWarmth > 20 ? 'rgba(255, 130, 30, 0.16)' : 'rgba(20, 60, 70, 0.18)');
      bgGrad.addColorStop(1, 'rgba(2, 6, 9, 0.95)');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 同心円レーダーグリッド
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (let i = 1; i <= 4; i++) {
        ctx.beginPath();
        ctx.arc(cx, cy, (maxR / 4) * i, 0, Math.PI * 2);
        ctx.stroke();
      }
      // 十字照準線＆45度斜線
      for (let a = 0; a < 4; a++) {
        const rad = (a * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(cx - Math.cos(rad) * maxR, cy - Math.sin(rad) * maxR);
        ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR);
        ctx.stroke();
      }

      // 外周コンパス目盛り
      ctx.strokeStyle = pal.main;
      ctx.globalAlpha = 0.45;
      for (let i = 0; i < 36; i++) {
        const rad = (i * 10 * Math.PI) / 180;
        const r1 = i % 3 === 0 ? maxR - 7 : maxR - 3;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
        ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // 回転レーダースイープ残光扇形
      const speed = 0.022 + this._smoothPb * 0.035 + (s.softVcRunning ? 0.015 : 0);
      this.sweepAngle = (this.sweepAngle + speed) % (Math.PI * 2);
      const sweepSpan = 0.65;
      for (let i = 0; i < 12; i++) {
        const a0 = this.sweepAngle - (i / 12) * sweepSpan;
        const a1 = this.sweepAngle - ((i + 1) / 12) * sweepSpan;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, maxR, a1, a0);
        ctx.closePath();
        ctx.fillStyle = pal.main;
        ctx.globalAlpha = (1 - i / 12) * 0.14;
        ctx.fill();
      }
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = pal.main;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(this.sweepAngle) * maxR, cy + Math.sin(this.sweepAngle) * maxR);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // エフェクト物理演出 1: Stereo Width 音場楕円リング
      if (s.gpuEqRunning && s.gpuEqWidth !== 100) {
        const wScale = Math.max(0.4, Math.min(1.32, s.gpuEqWidth / 100));
        ctx.save();
        ctx.strokeStyle = '#38e8ff';
        ctx.globalAlpha = 0.5;
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(cx, cy, maxR * 0.62 * wScale, maxR * 0.56, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // エフェクト物理演出 2: ボイチェン稼働時の二重螺旋フェーズリング
      if (s.softVcRunning || s.zgVfxOn) {
        ctx.save();
        ctx.strokeStyle = '#e879f9';
        ctx.lineWidth = 1.8;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        const pts = 64;
        for (let i = 0; i <= pts; i++) {
          const t = (i / pts) * Math.PI * 2;
          const wave = Math.sin(t * 6 + this.sweepAngle * 4) * (5 + this._smoothMic * 12);
          const r = maxR * 0.42 + wave;
          const x = cx + Math.cos(t) * r;
          const y = cy + Math.sin(t) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }

      // リアルタイム放射状オーディオ波形リング（再生音＋FFT）
      ctx.save();
      ctx.strokeStyle = pal.main;
      ctx.shadowColor = pal.main;
      ctx.shadowBlur = 8;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      const segs = 48;
      const baseR = maxR * 0.52;
      for (let i = 0; i <= segs; i++) {
        const idx = i % segs;
        const rad = (idx / segs) * Math.PI * 2;
        let amp = 0;
        if (s.fftBins && s.fftBins.length > 0 && s.gpuEqRunning) {
          const binIdx = Math.min(s.fftBins.length - 1, Math.floor((idx / segs) * 96));
          amp = (s.fftBins[binIdx] / 255) * 26;
        } else {
          amp = (Math.sin(rad * 5 + this.sweepAngle * 5) * 0.5 + 0.5) * this._smoothPb * 28;
        }
        const r = baseR + amp;
        const x = cx + Math.cos(rad) * r;
        const y = cy + Math.sin(rad) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      // 内側マイク音圧脈動コア
      const coreR = 14 + this._smoothMic * 22;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.strokeStyle = s.micMuted ? '#ef4444' : pal.sub;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.85;
      ctx.stroke();
      ctx.fillStyle = s.micMuted ? 'rgba(239, 68, 68, 0.16)' : 'rgba(251, 191, 36, 0.12)';
      ctx.fill();
      ctx.restore();

      // エフェクト物理演出 3: リミッター作動時の赤い防御シールドフラッシュ
      if (s.gpuEqGrDb < -0.5) {
        ctx.save();
        ctx.strokeStyle = '#ff3b30';
        ctx.lineWidth = 3;
        ctx.globalAlpha = Math.min(0.9, Math.abs(s.gpuEqGrDb) / 8);
        ctx.beginPath();
        ctx.arc(cx, cy, maxR + 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 中央エネルギー充填率テキスト
      const chargePct = Math.round(100 + this._smoothPb * 20);
      ctx.fillStyle = s.micMuted ? '#ff6b6b' : pal.main;
      ctx.font = '700 10px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(s.micMuted ? 'MIC SEALED' : `${chargePct}%`, cx, cy + 3.5);

      // 機関始動フラッシュ残光
      if (this._flashAlpha > 0.02) {
        ctx.fillStyle = pal.main;
        ctx.globalAlpha = this._flashAlpha * 0.25;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;
      }
    }
  }

  window.LeijiBridgeVisualizer = LeijiBridgeVisualizer;
})();
