'use strict';

// Yamaha ZG01 リアルタイム・ハードウェア デジタルツイン UI コンポーネント
// メイン画面の右サイドドック表示・独立ポップアウトウィンドウの両方で共通利用できる。

(function (global) {
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function valToPct(v) {
    return Math.round((clamp(Number(v) || 0, 0, 127) / 127) * 100);
  }

  function valToAngle(v) {
    // 0..127 -> -135deg .. +135deg
    return -135 + (clamp(Number(v) || 0, 0, 127) / 127) * 270;
  }

  /** SVG Arc path for rotary knob progress ring */
  function describeKnobArc(cx, cy, r, startDeg, endDeg) {
    const toRad = (d) => ((d - 90) * Math.PI) / 180;
    const x1 = cx + r * Math.cos(toRad(startDeg));
    const y1 = cy + r * Math.sin(toRad(startDeg));
    const x2 = cx + r * Math.cos(toRad(endDeg));
    const y2 = cy + r * Math.sin(toRad(endDeg));
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  }

  function createZg01HardwareView(container, options = {}) {
    const isPopout = Boolean(options.isPopout);
    const onWriteParam = options.onWriteParam || ((addr, val) => window.zg01.setParam(addr, val));
    const onSelectSlot = options.onSelectSlot || ((idx) => window.zg01.selectHwSlot(idx));
    const onSaveSlot = options.onSaveSlot || ((idx) => window.zg01.saveToSlot(idx));
    const onPopoutToggle = options.onPopoutToggle || null;
    const onCloseDock = options.onCloseDock || null;

    let readOnlyLock = options.initialLocked !== undefined ? Boolean(options.initialLocked) : true;
    let alwaysOnTop = Boolean(options.initialAlwaysOnTop);
    let currentValues = { ...(options.initialValues || {}) };
    let isConnected = Boolean(options.initialStatus?.connected);
    let detectedModel = options.initialStatus?.deviceInfo?.model || 'ZG01';
    let manualModel = null; // null = auto follow connected device, 'ZG01' | 'ZG02'
    const getViewModel = () => manualModel || detectedModel || 'ZG01';

    container.innerHTML = `
      <div class="hw-twin-root ${readOnlyLock ? 'is-locked' : 'is-interactive'}">
        <div class="hw-twin-toolbar">
          <div class="hw-twin-title">
            <span class="hw-twin-dot" data-hw-el="conn-dot"></span>
            <span data-hw-el="title-label">ZG01 LIVE VIEW</span>
          </div>
          <div class="hw-twin-actions">
            <div class="seg-switch hw-model-switch" title="表示する本体図を ZG01 / ZG02 で切替">
              <button class="seg-btn active" data-hw-model="ZG01">01</button>
              <button class="seg-btn" data-hw-model="ZG02">02</button>
            </div>
            <button class="btn-mini hw-lock-btn active" data-hw-el="btn-lock" title="表示専用ロック（ON時は誤クリック防止・物理操作のみ追従）">ロック: ON</button>
            ${isPopout
              ? `<button class="btn-mini" data-hw-el="btn-pin" title="常に最前面に表示">最前面: OFF</button>`
              : `<button class="btn-mini" data-hw-el="btn-popout" title="独立した別ウィンドウで横に表示">別窓</button>
                 <button class="btn-mini" data-hw-el="btn-close-dock" title="パネルを閉じる">✕</button>`
            }
          </div>
        </div>

        <div class="hw-twin-stage">
          <!-- ==================== ZG01 TOP PANEL SVG ==================== -->
          <svg class="hw-zg01-svg" data-hw-svg="ZG01" viewBox="0 0 380 510" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="zgChassisGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#1e2533"/>
                <stop offset="50%" stop-color="#151b26"/>
                <stop offset="100%" stop-color="#10151e"/>
              </linearGradient>
              <linearGradient id="zgFaderCapGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#475569"/>
                <stop offset="45%" stop-color="#1e293b"/>
                <stop offset="55%" stop-color="#0f172a"/>
                <stop offset="100%" stop-color="#334155"/>
              </linearGradient>
              <radialGradient id="zgKnobGrad" cx="40%" cy="35%" r="65%">
                <stop offset="0%" stop-color="#334155"/>
                <stop offset="65%" stop-color="#18202e"/>
                <stop offset="100%" stop-color="#0c1018"/>
              </radialGradient>
              <filter id="ledGlowCyan" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="3.5" result="blur"/>
                <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
              </filter>
              <filter id="ledGlowRed" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="3.5" result="blur"/>
                <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
              </filter>
            </defs>

            <!-- Chassis Body -->
            <rect x="10" y="10" width="360" height="490" rx="18" fill="url(#zgChassisGrad)" stroke="#2b374d" stroke-width="2"/>
            <rect x="18" y="18" width="344" height="474" rx="13" fill="none" stroke="rgba(255,255,255,0.04)" stroke-width="1"/>

            <!-- Top Branding & MIC Input Meter -->
            <text x="32" y="42" fill="#94a3b8" font-size="11" font-weight="700" letter-spacing="2.2">YAMAHA</text>
            <text x="100" y="42" fill="#e2e8f0" font-size="12" font-weight="800" letter-spacing="1.2" data-hw-el="svg-model">ZG01</text>

            <!-- MIC IN LED Meter (5 segments) -->
            <text x="218" y="34" fill="#64748b" font-size="8.5" font-weight="700" letter-spacing="0.8">MIC IN LEVEL</text>
            <g data-hw-el="mic-leds">
              <rect x="218" y="39" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="0"/>
              <rect x="244" y="39" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="1"/>
              <rect x="270" y="39" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="2"/>
              <rect x="296" y="39" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="3"/>
              <rect x="322" y="39" width="24" height="6" rx="2" fill="#1e293b" data-led-idx="4"/>
            </g>

            <!-- Divider -->
            <line x1="26" y1="56" x2="354" y2="56" stroke="#232d40" stroke-width="1"/>

            <!-- TOP ROW: +48V, HDMI 1/2, HDMI MUTE, HP/SP -->
            <g class="hw-btn-group" data-hw-action="toggle" data-addr="0" transform="translate(30, 68)">
              <rect width="64" height="36" rx="7" class="hw-pad-rect" data-hw-el="btn-p48v"/>
              <circle cx="14" cy="18" r="3.5" class="hw-led-dot" data-hw-el="led-p48v"/>
              <text x="38" y="21" text-anchor="middle" class="hw-btn-text">+48V</text>
            </g>

            <g class="hw-btn-group hdmi-only" data-hw-action="toggle" data-addr="258" transform="translate(106, 68)">
              <rect width="78" height="36" rx="7" class="hw-pad-rect" data-hw-el="btn-hdmi"/>
              <text x="39" y="15" text-anchor="middle" class="hw-btn-sub">HDMI IN</text>
              <text x="39" y="28" text-anchor="middle" class="hw-btn-text" data-hw-el="txt-hdmi">HDMI 1</text>
            </g>

            <g class="hw-btn-group hdmi-only" data-hw-action="toggle" data-addr="259" transform="translate(194, 68)">
              <rect width="70" height="36" rx="7" class="hw-pad-rect" data-hw-el="btn-hdmi-mute"/>
              <circle cx="13" cy="18" r="3.5" class="hw-led-dot" data-hw-el="led-hdmi-mute"/>
              <text x="42" y="16" text-anchor="middle" class="hw-btn-sub">HDMI</text>
              <text x="42" y="28" text-anchor="middle" class="hw-btn-text">MUTE</text>
            </g>

            <g class="hw-btn-group" data-hw-action="toggle" data-addr="232" transform="translate(274, 68)">
              <rect width="76" height="36" rx="7" class="hw-pad-rect" data-hw-el="btn-hpsp"/>
              <text x="38" y="15" text-anchor="middle" class="hw-btn-sub">OUT SEL</text>
              <text x="38" y="28" text-anchor="middle" class="hw-btn-text" data-hw-el="txt-hpsp">HP</text>
            </g>

            <!-- LEFT SECTION: PHYSICAL MIC FADER (Read-Only Hardware Mirror) -->
            <g transform="translate(28, 122)">
              <rect x="0" y="0" width="98" height="266" rx="12" fill="#0d121b" stroke="#222d40" stroke-width="1.2"/>
              <text x="49" y="20" text-anchor="middle" fill="#38bdf8" font-size="10" font-weight="800" letter-spacing="0.8">MIC FADER</text>
              <text x="49" y="32" text-anchor="middle" fill="#64748b" font-size="8" font-weight="700">PHYS / HW ONLY</text>

              <!-- Fader Scale Ticks -->
              <g stroke="#334155" stroke-width="1">
                <line x1="20" y1="52" x2="32" y2="52"/><line x1="66" y1="52" x2="78" y2="52"/>
                <line x1="23" y1="82" x2="32" y2="82"/><line x1="66" y1="82" x2="75" y2="82"/>
                <line x1="20" y1="112" x2="32" y2="112"/><line x1="66" y1="112" x2="78" y2="112"/>
                <line x1="23" y1="142" x2="32" y2="142"/><line x1="66" y1="142" x2="75" y2="142"/>
                <line x1="20" y1="172" x2="32" y2="172"/><line x1="66" y1="172" x2="78" y2="172"/>
                <line x1="20" y1="202" x2="32" y2="202"/><line x1="66" y1="202" x2="78" y2="202"/>
              </g>
              <text x="15" y="55" text-anchor="end" fill="#475569" font-size="7">100</text>
              <text x="15" y="115" text-anchor="end" fill="#475569" font-size="7">60</text>
              <text x="15" y="205" text-anchor="end" fill="#475569" font-size="7">0</text>

              <!-- Recessed Fader Track -->
              <rect x="44" y="48" width="10" height="158" rx="5" fill="#06080d" stroke="#1e293b" stroke-width="1"/>
              <!-- Active Cyan Glow Fill under Fader -->
              <rect x="46" y="120" width="6" height="84" rx="3" fill="#38bdf8" opacity="0.7" data-hw-el="fader-fill"/>

              <!-- Moving Fader Cap (Y moves from 48 to 176 -> 128px travel) -->
              <g data-hw-el="fader-cap" transform="translate(27, 80)">
                <rect x="0" y="0" width="44" height="28" rx="5" fill="url(#zgFaderCapGrad)" stroke="#64748b" stroke-width="1.2"/>
                <line x1="6" y1="14" x2="38" y2="14" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round"/>
              </g>

              <!-- Live Percentage Value -->
              <text x="49" y="226" text-anchor="middle" fill="#e2e8f0" font-size="13" font-weight="800" font-family="Consolas, monospace" data-hw-el="txt-mic-fader">--%</text>

              <!-- MIC MUTE Button inside Mic strip -->
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="1" transform="translate(12, 234)">
                <rect width="74" height="24" rx="6" class="hw-pad-rect" data-hw-el="btn-mic-mute"/>
                <text x="37" y="15.5" text-anchor="middle" class="hw-btn-text" font-size="9.5">MIC MUTE</text>
              </g>
            </g>

            <!-- RIGHT SECTION: ROTARY KNOBS (VOICE / GAME / OUTPUT / MIC MON) -->
            <g transform="translate(138, 122)">
              <rect x="0" y="0" width="214" height="266" rx="12" fill="#0d121b" stroke="#222d40" stroke-width="1.2"/>
              <text x="107" y="20" text-anchor="middle" fill="#94a3b8" font-size="10" font-weight="800" letter-spacing="0.8">MIX &amp; MONITOR KNOBS</text>

              <!-- Knob 1: VOICE CHAT (addr 235) -->
              <g transform="translate(56, 78)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4" stroke-linecap="round" data-hw-el="arc-bg-voice"/>
                <path d="" fill="none" stroke="#a78bfa" stroke-width="4" stroke-linecap="round" data-hw-el="arc-voice"/>
                <circle cx="0" cy="0" r="24" fill="url(#zgKnobGrad)" stroke="#334155" stroke-width="1.5"/>
                <g data-hw-el="ptr-voice" transform="rotate(0)">
                  <line x1="0" y1="-6" x2="0" y2="-20" stroke="#a78bfa" stroke-width="2.5" stroke-linecap="round"/>
                </g>
                <text x="0" y="40" text-anchor="middle" fill="#94a3b8" font-size="9" font-weight="700">VOICE CHAT</text>
                <text x="0" y="52" text-anchor="middle" fill="#e2e8f0" font-size="10" font-family="Consolas, monospace" data-hw-el="txt-voice">--%</text>
              </g>

              <!-- Knob 2: GAME (addr 236) -->
              <g transform="translate(158, 78)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4" stroke-linecap="round" data-hw-el="arc-bg-game"/>
                <path d="" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linecap="round" data-hw-el="arc-game"/>
                <circle cx="0" cy="0" r="24" fill="url(#zgKnobGrad)" stroke="#334155" stroke-width="1.5"/>
                <g data-hw-el="ptr-game" transform="rotate(0)">
                  <line x1="0" y1="-6" x2="0" y2="-20" stroke="#38bdf8" stroke-width="2.5" stroke-linecap="round"/>
                </g>
                <text x="0" y="40" text-anchor="middle" fill="#94a3b8" font-size="9" font-weight="700">GAME</text>
                <text x="0" y="52" text-anchor="middle" fill="#e2e8f0" font-size="10" font-family="Consolas, monospace" data-hw-el="txt-game">--%</text>
              </g>

              <!-- Knob 3: MIC MONITOR KNOB (addr 368, physical read-only) -->
              <g transform="translate(56, 190)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4" stroke-linecap="round" data-hw-el="arc-bg-micmon"/>
                <path d="" fill="none" stroke="#f59e0b" stroke-width="4" stroke-linecap="round" data-hw-el="arc-micmon"/>
                <circle cx="0" cy="0" r="22" fill="url(#zgKnobGrad)" stroke="#334155" stroke-width="1.5"/>
                <g data-hw-el="ptr-micmon" transform="rotate(0)">
                  <line x1="0" y1="-6" x2="0" y2="-18" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round"/>
                </g>
                <text x="0" y="38" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-weight="700">MIC MON (HW)</text>
                <text x="0" y="50" text-anchor="middle" fill="#e2e8f0" font-size="10" font-family="Consolas, monospace" data-hw-el="txt-micmon">--%</text>
              </g>

              <!-- Knob 4: MASTER OUTPUT VOL (HP addr 233 / SP addr 234) -->
              <g transform="translate(158, 190)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4.5" stroke-linecap="round" data-hw-el="arc-bg-out"/>
                <path d="" fill="none" stroke="#34d399" stroke-width="4.5" stroke-linecap="round" data-hw-el="arc-out"/>
                <circle cx="0" cy="0" r="26" fill="url(#zgKnobGrad)" stroke="#34d399" stroke-opacity="0.45" stroke-width="1.5"/>
                <g data-hw-el="ptr-out" transform="rotate(0)">
                  <line x1="0" y1="-6" x2="0" y2="-22" stroke="#34d399" stroke-width="2.8" stroke-linecap="round"/>
                </g>
                <text x="0" y="40" text-anchor="middle" fill="#34d399" font-size="9" font-weight="800" data-hw-el="lbl-out">HP OUTPUT</text>
                <text x="0" y="52" text-anchor="middle" fill="#e2e8f0" font-size="10" font-family="Consolas, monospace" data-hw-el="txt-out">--%</text>
              </g>
            </g>

            <!-- BOTTOM SECTION: VOICE FX (Left) & GAME EFFECT 1/2/3 BUTTONS (Right) -->
            <g transform="translate(28, 402)">
              <rect x="0" y="0" width="134" height="78" rx="10" fill="#0d121b" stroke="#222d40" stroke-width="1.2"/>
              <text x="67" y="17" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-weight="800" letter-spacing="0.8">VOICE FX</text>

              <g class="hw-btn-group" data-hw-action="toggle" data-addr="44" transform="translate(10, 26)">
                <rect width="34" height="40" rx="6" class="hw-pad-rect" data-hw-el="btn-vfx1"/>
                <text x="17" y="24" text-anchor="middle" class="hw-btn-text" font-size="9">VC</text>
              </g>
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="59" transform="translate(50, 26)">
                <rect width="34" height="40" rx="6" class="hw-pad-rect" data-hw-el="btn-vfx2"/>
                <text x="17" y="24" text-anchor="middle" class="hw-btn-text" font-size="9">FX</text>
              </g>
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="96" transform="translate(90, 26)">
                <rect width="34" height="40" rx="6" class="hw-pad-rect" data-hw-el="btn-vfx3"/>
                <text x="17" y="24" text-anchor="middle" class="hw-btn-text" font-size="9">ECHO</text>
              </g>
            </g>

            <!-- ZG SOUND PROCESSING 1 / 2 / 3 BUTTONS -->
            <g transform="translate(172, 402)">
              <rect x="0" y="0" width="180" height="78" rx="10" fill="#0d121b" stroke="#222d40" stroke-width="1.2"/>
              <text x="90" y="17" text-anchor="middle" fill="#38bdf8" font-size="8.5" font-weight="800" letter-spacing="0.8">ZG PRESET SLOTS [1 / 2 / 3]</text>

              <g class="hw-btn-group" data-hw-action="slot" data-slot="0" transform="translate(12, 26)">
                <rect width="46" height="40" rx="7" class="hw-pad-rect hw-slot-rect" data-hw-el="btn-slot-0"/>
                <text x="23" y="26" text-anchor="middle" class="hw-slot-num">1</text>
              </g>
              <g class="hw-btn-group" data-hw-action="slot" data-slot="1" transform="translate(67, 26)">
                <rect width="46" height="40" rx="7" class="hw-pad-rect hw-slot-rect" data-hw-el="btn-slot-1"/>
                <text x="23" y="26" text-anchor="middle" class="hw-slot-num">2</text>
              </g>
              <g class="hw-btn-group" data-hw-action="slot" data-slot="2" transform="translate(122, 26)">
                <rect width="46" height="40" rx="7" class="hw-pad-rect hw-slot-rect" data-hw-el="btn-slot-2"/>
                <text x="23" y="26" text-anchor="middle" class="hw-slot-num">3</text>
              </g>
            </g>
          </svg>

          <!-- ==================== ZG02 TOP PANEL SVG (3-Knob Compact Layout) ==================== -->
          <svg class="hw-zg01-svg hidden" data-hw-svg="ZG02" viewBox="0 0 380 460" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="zg02ChassisGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#202838"/>
                <stop offset="50%" stop-color="#151b26"/>
                <stop offset="100%" stop-color="#0f141d"/>
              </linearGradient>
              <radialGradient id="zg02KnobGrad" cx="40%" cy="35%" r="65%">
                <stop offset="0%" stop-color="#37475e"/>
                <stop offset="65%" stop-color="#18202e"/>
                <stop offset="100%" stop-color="#0c1018"/>
              </radialGradient>
            </defs>

            <!-- Compact Chassis Body -->
            <rect x="10" y="14" width="360" height="432" rx="20" fill="url(#zg02ChassisGrad)" stroke="#2b374d" stroke-width="2"/>
            <rect x="18" y="22" width="344" height="416" rx="14" fill="none" stroke="rgba(255,255,255,0.04)" stroke-width="1"/>

            <!-- Header & MIC IN Meter -->
            <text x="32" y="48" fill="#94a3b8" font-size="11" font-weight="700" letter-spacing="2.2">YAMAHA</text>
            <text x="100" y="48" fill="#38bdf8" font-size="12.5" font-weight="800" letter-spacing="1.2">ZG02</text>

            <text x="218" y="40" fill="#64748b" font-size="8.5" font-weight="700" letter-spacing="0.8">MIC IN LEVEL</text>
            <g data-hw-el="zg02-mic-leds">
              <rect x="218" y="45" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="0"/>
              <rect x="244" y="45" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="1"/>
              <rect x="270" y="45" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="2"/>
              <rect x="296" y="45" width="22" height="6" rx="2" fill="#1e293b" data-led-idx="3"/>
              <rect x="322" y="45" width="24" height="6" rx="2" fill="#1e293b" data-led-idx="4"/>
            </g>

            <line x1="26" y1="64" x2="354" y2="64" stroke="#232d40" stroke-width="1"/>

            <!-- TOP UTILITY ROW: +48V, HP/SP, OUTPUT KNOB -->
            <g class="hw-btn-group" data-hw-action="toggle" data-addr="0" transform="translate(30, 82)">
              <rect width="74" height="38" rx="8" class="hw-pad-rect" data-hw-el="z2-btn-p48v"/>
              <circle cx="15" cy="19" r="3.5" class="hw-led-dot" data-hw-el="z2-led-p48v"/>
              <text x="44" y="23" text-anchor="middle" class="hw-btn-text">+48V</text>
            </g>

            <g class="hw-btn-group" data-hw-action="toggle" data-addr="232" transform="translate(116, 82)">
              <rect width="102" height="38" rx="8" class="hw-pad-rect" data-hw-el="z2-btn-hpsp"/>
              <text x="51" y="16" text-anchor="middle" class="hw-btn-sub">MONITOR SEL</text>
              <text x="51" y="30" text-anchor="middle" class="hw-btn-text" data-hw-el="z2-txt-hpsp">HEADPHONE</text>
            </g>

            <!-- Compact Output Knob (HP/SP Vol) -->
            <g transform="translate(294, 102)">
              <path d="" fill="none" stroke="#1e293b" stroke-width="4" stroke-linecap="round" data-hw-el="z2-arc-bg-out"/>
              <path d="" fill="none" stroke="#34d399" stroke-width="4" stroke-linecap="round" data-hw-el="z2-arc-out"/>
              <circle cx="0" cy="0" r="21" fill="url(#zg02KnobGrad)" stroke="#34d399" stroke-opacity="0.45" stroke-width="1.4"/>
              <g data-hw-el="z2-ptr-out" transform="rotate(0)">
                <line x1="0" y1="-5" x2="0" y2="-17" stroke="#34d399" stroke-width="2.5" stroke-linecap="round"/>
              </g>
              <text x="0" y="35" text-anchor="middle" fill="#34d399" font-size="8.5" font-weight="800" data-hw-el="z2-lbl-out">HP VOL</text>
              <text x="0" y="46" text-anchor="middle" fill="#e2e8f0" font-size="9.5" font-family="Consolas, monospace" data-hw-el="z2-txt-out">--%</text>
            </g>

            <!-- SIGNATURE 3-KNOB MIX SECTION (MIC / VOICE CHAT / GAME) -->
            <g transform="translate(26, 158)">
              <rect x="0" y="0" width="328" height="148" rx="14" fill="#0d121b" stroke="#222d40" stroke-width="1.3"/>
              <text x="164" y="20" text-anchor="middle" fill="#94a3b8" font-size="9.5" font-weight="800" letter-spacing="1">3-KNOB REALTIME MIX (ZG02)</text>

              <!-- Knob 1: MIC LEVEL (addr 40, physical HW) -->
              <g transform="translate(62, 76)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4.5" stroke-linecap="round" data-hw-el="z2-arc-bg-mic"/>
                <path d="" fill="none" stroke="#f59e0b" stroke-width="4.5" stroke-linecap="round" data-hw-el="z2-arc-mic"/>
                <circle cx="0" cy="0" r="28" fill="url(#zg02KnobGrad)" stroke="#475569" stroke-width="1.6"/>
                <g data-hw-el="z2-ptr-mic" transform="rotate(0)">
                  <line x1="0" y1="-7" x2="0" y2="-23" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
                </g>
                <text x="0" y="44" text-anchor="middle" fill="#f59e0b" font-size="9.5" font-weight="800">MIC (HW)</text>
                <text x="0" y="57" text-anchor="middle" fill="#e2e8f0" font-size="10.5" font-family="Consolas, monospace" data-hw-el="z2-txt-mic">--%</text>
              </g>

              <!-- Knob 2: VOICE CHAT (addr 235) -->
              <g transform="translate(164, 76)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4.5" stroke-linecap="round" data-hw-el="z2-arc-bg-voice"/>
                <path d="" fill="none" stroke="#a78bfa" stroke-width="4.5" stroke-linecap="round" data-hw-el="z2-arc-voice"/>
                <circle cx="0" cy="0" r="28" fill="url(#zg02KnobGrad)" stroke="#475569" stroke-width="1.6"/>
                <g data-hw-el="z2-ptr-voice" transform="rotate(0)">
                  <line x1="0" y1="-7" x2="0" y2="-23" stroke="#a78bfa" stroke-width="3" stroke-linecap="round"/>
                </g>
                <text x="0" y="44" text-anchor="middle" fill="#a78bfa" font-size="9.5" font-weight="800">VOICE CHAT</text>
                <text x="0" y="57" text-anchor="middle" fill="#e2e8f0" font-size="10.5" font-family="Consolas, monospace" data-hw-el="z2-txt-voice">--%</text>
              </g>

              <!-- Knob 3: GAME (addr 236) -->
              <g transform="translate(266, 76)">
                <path d="" fill="none" stroke="#1e293b" stroke-width="4.5" stroke-linecap="round" data-hw-el="z2-arc-bg-game"/>
                <path d="" fill="none" stroke="#38bdf8" stroke-width="4.5" stroke-linecap="round" data-hw-el="z2-arc-game"/>
                <circle cx="0" cy="0" r="28" fill="url(#zg02KnobGrad)" stroke="#475569" stroke-width="1.6"/>
                <g data-hw-el="z2-ptr-game" transform="rotate(0)">
                  <line x1="0" y1="-7" x2="0" y2="-23" stroke="#38bdf8" stroke-width="3" stroke-linecap="round"/>
                </g>
                <text x="0" y="44" text-anchor="middle" fill="#38bdf8" font-size="9.5" font-weight="800">GAME</text>
                <text x="0" y="57" text-anchor="middle" fill="#e2e8f0" font-size="10.5" font-family="Consolas, monospace" data-hw-el="z2-txt-game">--%</text>
              </g>
            </g>

            <!-- BOTTOM ROW: MIC MUTE + 3 DEDICATED EFFECT BUTTONS (VOICE FX x2, GAME FX x1) -->
            <g transform="translate(26, 322)">
              <rect x="0" y="0" width="328" height="106" rx="14" fill="#0d121b" stroke="#222d40" stroke-width="1.3"/>
              <text x="52" y="20" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-weight="800">MUTE</text>
              <text x="208" y="20" text-anchor="middle" fill="#38bdf8" font-size="8.5" font-weight="800" letter-spacing="0.8">EFFECT PRESET BUTTONS (VOICE x2 / GAME x1)</text>

              <!-- MIC MUTE -->
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="1" transform="translate(14, 30)">
                <rect width="76" height="60" rx="9" class="hw-pad-rect" data-hw-el="z2-btn-mic-mute"/>
                <text x="38" y="28" text-anchor="middle" class="hw-btn-sub">MIC</text>
                <text x="38" y="44" text-anchor="middle" class="hw-btn-text">MUTE</text>
              </g>

              <!-- VOICE FX 1 (Voice Changer / Harmony: addr 44) -->
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="44" transform="translate(106, 30)">
                <rect width="64" height="60" rx="9" class="hw-pad-rect" data-hw-el="z2-btn-vfx1"/>
                <text x="32" y="26" text-anchor="middle" class="hw-btn-sub">VOICE</text>
                <text x="32" y="43" text-anchor="middle" class="hw-btn-text">FX 1</text>
              </g>

              <!-- VOICE FX 2 (Radio/Tremolo: addr 59) -->
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="59" transform="translate(178, 30)">
                <rect width="64" height="60" rx="9" class="hw-pad-rect" data-hw-el="z2-btn-vfx2"/>
                <text x="32" y="26" text-anchor="middle" class="hw-btn-sub">VOICE</text>
                <text x="32" y="43" text-anchor="middle" class="hw-btn-text">FX 2</text>
              </g>

              <!-- GAME FX (ZG Surround / Focus / 10B EQ: addr 157) -->
              <g class="hw-btn-group" data-hw-action="toggle" data-addr="157" transform="translate(250, 30)">
                <rect width="64" height="60" rx="9" class="hw-pad-rect" data-hw-el="z2-btn-gfx"/>
                <text x="32" y="26" text-anchor="middle" class="hw-btn-sub">GAME</text>
                <text x="32" y="43" text-anchor="middle" class="hw-btn-text">FX</text>
              </g>
            </g>
          </svg>
        </div>

        <div class="hw-twin-footer">
          <div class="hw-twin-stat">
            <span>HW LINK (MIC)</span>
            <strong data-hw-el="stat-link">OFF</strong>
          </div>
          <div class="hw-twin-stat">
            <span>ACTIVE SLOT</span>
            <strong data-hw-el="stat-slot">SLOT 1</strong>
          </div>
          <button class="btn-mini btn-primary" data-hw-el="btn-save-slot" title="現在選択中のスロットへ本体保存">スロット保存</button>
        </div>
      </div>
    `;

    const q = (name) => container.querySelector(`[data-hw-el="${name}"]`);
    const rootEl = container.querySelector('.hw-twin-root');

    // Initialize static background arcs for knobs (ZG01 & ZG02)
    const bgArc24 = describeKnobArc(0, 0, 30, -135, 135);
    const bgArc22 = describeKnobArc(0, 0, 28, -135, 135);
    const bgArc26 = describeKnobArc(0, 0, 32, -135, 135);
    const bgArc34 = describeKnobArc(0, 0, 34, -135, 135);
    const bgArc27 = describeKnobArc(0, 0, 27, -135, 135);
    q('arc-bg-voice').setAttribute('d', bgArc24);
    q('arc-bg-game').setAttribute('d', bgArc24);
    q('arc-bg-micmon').setAttribute('d', bgArc22);
    q('arc-bg-out').setAttribute('d', bgArc26);
    q('z2-arc-bg-out').setAttribute('d', bgArc27);
    q('z2-arc-bg-mic').setAttribute('d', bgArc34);
    q('z2-arc-bg-voice').setAttribute('d', bgArc34);
    q('z2-arc-bg-game').setAttribute('d', bgArc34);

    function syncModelDisplay() {
      const m = getViewModel();
      const svg01 = container.querySelector('[data-hw-svg="ZG01"]');
      const svg02 = container.querySelector('[data-hw-svg="ZG02"]');
      if (svg01) svg01.classList.toggle('hidden', m === 'ZG02');
      if (svg02) svg02.classList.toggle('hidden', m !== 'ZG02');
      container.querySelectorAll('[data-hw-model]').forEach((b) => {
        b.classList.toggle('active', b.dataset.hwModel === m);
      });
      const title = q('title-label');
      if (title) title.textContent = isConnected ? `${m} LIVE VIEW` : `${m} VIEW (OFFLINE)`;
      const svgModel = q('svg-model');
      if (svgModel) svgModel.textContent = m;
      const saveBtn = q('btn-save-slot');
      if (saveBtn) {
        saveBtn.textContent = m === 'ZG02' ? '本体保存' : 'スロット保存';
      }
      renderValues();
    }

    function setLocked(locked) {
      readOnlyLock = Boolean(locked);
      rootEl.classList.toggle('is-locked', readOnlyLock);
      rootEl.classList.toggle('is-interactive', !readOnlyLock);
      const btn = q('btn-lock');
      if (btn) {
        btn.classList.toggle('active', readOnlyLock);
        btn.textContent = readOnlyLock ? 'ロック: ON' : '操作: ON';
      }
    }

    function setAlwaysOnTop(flag) {
      alwaysOnTop = Boolean(flag);
      const btn = q('btn-pin');
      if (btn) {
        btn.classList.toggle('active', alwaysOnTop);
        btn.textContent = alwaysOnTop ? '最前面: ON' : '最前面: OFF';
      }
    }

    function setStatus(status) {
      isConnected = Boolean(status?.connected);
      detectedModel = status?.deviceInfo?.model || 'ZG01';
      const dot = q('conn-dot');
      if (dot) dot.classList.toggle('online', isConnected);
      rootEl.classList.toggle('model-zg02', detectedModel === 'ZG02');
      syncModelDisplay();
    }

    function getActiveSlot() {
      const s = Number(currentValues[372]);
      if (s === 0 || s === 1 || s === 2) return s;
      if (currentValues[113]) return 1;
      if (currentValues[114]) return 2;
      return 0;
    }

    function renderValues() {
      // 1. Physical MIC Fader (addr 40, 0..127)
      const micVal = clamp(Number(currentValues[40] ?? 103), 0, 127);
      const micRatio = micVal / 127;
      // Travel: top y=48 (100%) to bottom y=176 (0%)
      const capY = 176 - micRatio * 128;
      q('fader-cap').setAttribute('transform', `translate(27, ${capY.toFixed(1)})`);
      const fillTop = capY + 14;
      const fillH = Math.max(0, 204 - fillTop);
      q('fader-fill').setAttribute('y', fillTop.toFixed(1));
      q('fader-fill').setAttribute('height', fillH.toFixed(1));
      q('txt-mic-fader').textContent = `${valToPct(micVal)}%`;

      // 2. Knobs
      const updateKnob = (val, r, ptrName, arcName, txtName) => {
        const v = clamp(Number(val ?? 64), 0, 127);
        const angle = valToAngle(v);
        q(ptrName).setAttribute('transform', `rotate(${angle.toFixed(1)})`);
        q(arcName).setAttribute('d', v > 0 ? describeKnobArc(0, 0, r, -135, angle) : '');
        q(txtName).textContent = `${valToPct(v)}%`;
      };
      updateKnob(currentValues[235] ?? 64, 30, 'ptr-voice', 'arc-voice', 'txt-voice');
      updateKnob(currentValues[236] ?? 64, 30, 'ptr-game', 'arc-game', 'txt-game');
      updateKnob(currentValues[368] ?? 64, 28, 'ptr-micmon', 'arc-micmon', 'txt-micmon');

      const isSp = Boolean(currentValues[232]);
      const outVal = isSp ? (currentValues[234] ?? 55) : (currentValues[233] ?? 55);
      updateKnob(outVal, 32, 'ptr-out', 'arc-out', 'txt-out');
      q('lbl-out').textContent = isSp ? 'SP OUTPUT' : 'HP OUTPUT';

      // 3. LEDs & Buttons
      const setBtnLit = (elName, on, cls = 'lit-cyan') => {
        const el = q(elName);
        if (!el) return;
        el.classList.remove('lit-cyan', 'lit-red', 'lit-amber', 'lit-green', 'lit-purple');
        if (on) el.classList.add(cls);
      };

      const p48 = Boolean(currentValues[0]);
      setBtnLit('btn-p48v', p48, 'lit-amber');
      setBtnLit('led-p48v', p48, 'lit-amber');

      const micMute = Boolean(currentValues[1]);
      setBtnLit('btn-mic-mute', micMute, 'lit-red');

      const hdmiIdx = Number(currentValues[258]) ? 1 : 0;
      q('txt-hdmi').textContent = hdmiIdx ? 'HDMI 2' : 'HDMI 1';
      setBtnLit('btn-hdmi', true, 'lit-cyan');

      const hdmiMute = Boolean(currentValues[259]);
      setBtnLit('btn-hdmi-mute', hdmiMute, 'lit-red');
      setBtnLit('led-hdmi-mute', hdmiMute, 'lit-red');

      q('txt-hpsp').textContent = isSp ? 'SPEAKER' : 'HP';
      setBtnLit('btn-hpsp', true, isSp ? 'lit-amber' : 'lit-green');

      // Voice FX buttons
      setBtnLit('btn-vfx1', Boolean(currentValues[44]), 'lit-purple');
      setBtnLit('btn-vfx2', Boolean(currentValues[59]), 'lit-purple');
      setBtnLit('btn-vfx3', Boolean(currentValues[96]), 'lit-purple');

      // 1 / 2 / 3 Slots (ZG01)
      const slot = getActiveSlot();
      for (let i = 0; i < 3; i++) {
        setBtnLit(`btn-slot-${i}`, slot === i, 'lit-cyan');
      }

      // ---- ZG02 SVG elements ----
      updateKnob(micVal, 34, 'z2-ptr-mic', 'z2-arc-mic', 'z2-txt-mic');
      updateKnob(currentValues[235] ?? 64, 34, 'z2-ptr-voice', 'z2-arc-voice', 'z2-txt-voice');
      updateKnob(currentValues[236] ?? 64, 34, 'z2-ptr-game', 'z2-arc-game', 'z2-txt-game');
      updateKnob(outVal, 27, 'z2-ptr-out', 'z2-arc-out', 'z2-txt-out');
      q('z2-lbl-out').textContent = isSp ? 'SP VOL' : 'HP VOL';
      q('z2-txt-hpsp').textContent = isSp ? 'SPEAKER' : 'HEADPHONE';
      setBtnLit('z2-btn-hpsp', true, isSp ? 'lit-amber' : 'lit-green');
      setBtnLit('z2-btn-p48v', p48, 'lit-amber');
      setBtnLit('z2-led-p48v', p48, 'lit-amber');
      setBtnLit('z2-btn-mic-mute', micMute, 'lit-red');
      setBtnLit('z2-btn-vfx1', Boolean(currentValues[44]), 'lit-purple');
      setBtnLit('z2-btn-vfx2', Boolean(currentValues[59]), 'lit-purple');
      setBtnLit('z2-btn-gfx', Boolean(currentValues[157]), 'lit-cyan');

      const viewM = getViewModel();
      if (viewM === 'ZG02') {
        q('stat-slot').textContent = currentValues[157] ? 'GAME FX: ON' : 'GAME FX: OFF';
      } else {
        q('stat-slot').textContent = `SLOT ${slot + 1}`;
      }
      q('stat-link').textContent = currentValues[371] ? 'ON (連動)' : 'OFF';
      q('stat-link').style.color = currentValues[371] ? '#34d399' : '#94a3b8';
    }

    function updateMeters(meters) {
      if (!meters || !meters.micIn) return;
      const db = meters.micIn.db;
      const thresholds = [-48, -32, -18, -9, -2];
      const colors = ['#34d399', '#34d399', '#a3e635', '#f59e0b', '#f43f5e'];
      const leds = container.querySelectorAll('[data-led-idx]');
      leds.forEach((rect, i) => {
        rect.setAttribute('fill', db >= thresholds[i] ? colors[i] : '#1e293b');
      });
    }

    // Event bindings
    container.querySelectorAll('[data-hw-model]').forEach((b) => {
      b.addEventListener('click', () => {
        manualModel = b.dataset.hwModel;
        syncModelDisplay();
      });
    });
    q('btn-lock')?.addEventListener('click', () => setLocked(!readOnlyLock));
    q('btn-pin')?.addEventListener('click', async () => {
      const next = !alwaysOnTop;
      setAlwaysOnTop(next);
      if (window.zg01?.setHwAlwaysOnTop) await window.zg01.setHwAlwaysOnTop(next);
    });
    q('btn-popout')?.addEventListener('click', () => {
      if (onPopoutToggle) onPopoutToggle();
    });
    q('btn-close-dock')?.addEventListener('click', () => {
      if (onCloseDock) onCloseDock();
    });
    q('btn-save-slot')?.addEventListener('click', async () => {
      const slot = getActiveSlot();
      await onSaveSlot(slot);
    });

    container.querySelectorAll('.hw-btn-group').forEach((grp) => {
      grp.addEventListener('click', () => {
        if (readOnlyLock) return; // ロック中は操作無効
        const action = grp.dataset.hwAction;
        if (action === 'toggle') {
          const addr = Number(grp.dataset.addr);
          const next = currentValues[addr] ? 0 : 1;
          onWriteParam(addr, next);
        } else if (action === 'slot') {
          const idx = Number(grp.dataset.slot);
          onSelectSlot(idx);
        }
      });
    });

    setStatus(options.initialStatus);
    setAlwaysOnTop(alwaysOnTop);
    setLocked(readOnlyLock);
    renderValues();

    return {
      updateValues(patch) {
        Object.assign(currentValues, patch);
        renderValues();
      },
      updateMeters,
      setStatus,
      setLocked,
      setAlwaysOnTop,
    };
  }

  global.createZg01HardwareView = createZg01HardwareView;
})(window);
