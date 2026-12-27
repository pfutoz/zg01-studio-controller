'use strict';

// レトロアナログ・スタジオ計器コンポーネント群
// 既存の <input type="range"> / <input type="checkbox"> と完全双方向同期し、
// ANALOG テーマ時に標準フォーム要素を「水平レベルスロットル」「メカニカル縦フェーダー」「セグメントバー」「金属トグル＋パイロットランプ」へ置換する。

(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const registry = []; // { input, syncFn }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function snapToStep(val, min, max, step) {
    const s = Number(step) > 0 ? Number(step) : 1;
    const snapped = Math.round((val - min) / s) * s + min;
    const dec = (String(s).split('.')[1] || '').length;
    return clamp(Number(snapped.toFixed(dec)), min, max);
  }

  function emitInputChange(el, val) {
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function describeArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToCartesian(cx, cy, r, endDeg);
    const end = polarToCartesian(cx, cy, r, startDeg);
    const largeArc = endDeg - startDeg <= 180 ? '0' : '1';
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  /**
   * 1. 水平「レベルスロットル＆ゲージ」（クリック一発移動＋横ドラッグ＋両端 − / ＋ 微調整ボタン）
   * リベット留めハウジング + アナログ目盛り＆RED ZONE + 発光レベルバー + 金属ハンドル + ピークLED
   */
  function attachLeijiMeterKnob(inputEl, opts = {}) {
    if (!inputEl || inputEl.dataset.leijiUpgraded) return null;
    inputEl.dataset.leijiUpgraded = 'throttle';
    inputEl.classList.add('leiji-native-hidden');

    const min = Number(inputEl.min ?? 0);
    const max = Number(inputEl.max ?? 100);
    const step = Number(inputEl.step || 1);
    const defVal = opts.defaultValue !== undefined ? Number(opts.defaultValue) : Number(inputEl.defaultValue ?? inputEl.value ?? min);
    const redZonePct = opts.redZonePct !== undefined ? opts.redZonePct : 0.78;
    const valEl = opts.valEl || null;
    const fineStep = Math.max(step, snapToStep(min + (max - min) * 0.04, min, max, step) - min);

    const wrap = document.createElement('div');
    wrap.className = 'leiji-throttle-unit';
    wrap.title = opts.title || 'クリック位置へ一発移動 / 横ドラッグ / −・＋で微調整 / ダブルクリックで初期値リセット';

    // 上部アナログ圧力目盛り（21本）
    let ticksHtml = '';
    const tickCount = 20;
    for (let i = 0; i <= tickCount; i++) {
      const frac = i / tickCount;
      const isMajor = i % 5 === 0;
      const isRed = frac >= redZonePct;
      ticksHtml += `<span class="lth-tick${isMajor ? ' major' : ''}${isRed ? ' red' : ''}" style="left:${(frac * 100).toFixed(1)}%"></span>`;
    }

    wrap.innerHTML = `
      <button type="button" class="lth-step-btn lth-minus" title="少し下げる">−</button>
      <div class="lth-housing">
        <div class="lth-scale-row">
          <div class="lth-ticks">${ticksHtml}</div>
          <span class="lth-warn-led" title="RED ZONE / OVERDRIVE 警告灯"></span>
        </div>
        <div class="lth-track">
          <div class="lth-redzone" style="left:${(redZonePct * 100).toFixed(1)}%"></div>
          <div class="lth-plasma"></div>
          <div class="lth-handle">
            <span class="lth-handle-slit"></span>
          </div>
        </div>
      </div>
      <button type="button" class="lth-step-btn lth-plus" title="少し上げる">＋</button>
    `;

    const trackEl = wrap.querySelector('.lth-track');
    const plasmaEl = wrap.querySelector('.lth-plasma');
    const handleEl = wrap.querySelector('.lth-handle');
    const warnLedEl = wrap.querySelector('.lth-warn-led');
    const btnMinus = wrap.querySelector('.lth-minus');
    const btnPlus = wrap.querySelector('.lth-plus');

    function sync() {
      const raw = Number(inputEl.value);
      const frac = max > min ? clamp((raw - min) / (max - min), 0, 1) : 0;
      const pct = frac * 100;
      plasmaEl.style.width = `${pct.toFixed(1)}%`;
      handleEl.style.left = `calc(${pct.toFixed(1)}% - 8px)`;
      const isOverdrive = frac >= redZonePct;
      wrap.classList.toggle('overdrive', isOverdrive);
      if (warnLedEl) warnLedEl.classList.toggle('lit', isOverdrive);
    }

    function updateFromPointer(clientX) {
      const rect = trackEl.getBoundingClientRect();
      const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
      const next = snapToStep(min + frac * (max - min), min, max, step);
      if (next !== Number(inputEl.value)) {
        emitInputChange(inputEl, next);
        sync();
      }
    }

    // クリック一発移動＆横ドラッグ
    let dragging = false;
    trackEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      wrap.classList.add('dragging');
      trackEl.setPointerCapture(e.pointerId);
      updateFromPointer(e.clientX);
      e.preventDefault();
    });
    trackEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      updateFromPointer(e.clientX);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove('dragging');
    };
    trackEl.addEventListener('pointerup', endDrag);
    trackEl.addEventListener('pointercancel', endDrag);

    // − / ＋ 微調整ボタン（Shift押下で最小ステップ）
    const nudge = (dir, e) => {
      const delta = (e && e.shiftKey) ? step : fineStep;
      const next = snapToStep(Number(inputEl.value) + dir * delta, min, max, step);
      emitInputChange(inputEl, next);
      sync();
    };
    btnMinus.addEventListener('click', (e) => nudge(-1, e));
    btnPlus.addEventListener('click', (e) => nudge(1, e));

    // ホイール微調整
    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      nudge(e.deltaY < 0 ? 1 : -1, e);
    }, { passive: false });

    // トラックのダブルクリックで初期値リセット
    trackEl.addEventListener('dblclick', () => {
      inputEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      emitInputChange(inputEl, defVal);
      sync();
    });

    inputEl.addEventListener('input', sync);
    inputEl.addEventListener('change', sync);

    inputEl.parentNode.insertBefore(wrap, inputEl.nextSibling);
    sync();
    registry.push({ input: inputEl, syncFn: sync });
    return { wrap, sync };
  }

  /**
   * 2. メカニカル縦フェーダー（ミキサー縦フェーダー置換）
   */
  function attachThrustFader(inputEl) {
    if (!inputEl || inputEl.dataset.leijiUpgraded) return null;
    inputEl.dataset.leijiUpgraded = 'thrust';
    inputEl.classList.add('leiji-native-hidden');

    const min = Number(inputEl.min ?? 0);
    const max = Number(inputEl.max ?? 127);
    const step = Number(inputEl.step || 1);

    const wrap = document.createElement('div');
    wrap.className = 'leiji-thrust-fader';
    wrap.title = '上下ドラッグ / ホイールで出力調整・ダブルクリックで 0dB (103) へリセット';

    // 左右アナログ目盛り生成
    let scaleHtml = '';
    for (let i = 0; i <= 10; i++) {
      const pct = i * 10;
      const isZero = i === 8; // ~81% = 103/127
      scaleHtml += `<div class="lt-tick${isZero ? ' zero-db' : ''}" style="bottom:${pct}%"></div>`;
    }

    wrap.innerHTML = `
      <div class="lt-scale left">${scaleHtml}</div>
      <div class="lt-track">
        <div class="lt-glass-tube">
          <div class="lt-plasma-fill"></div>
        </div>
        <div class="lt-slot"></div>
        <div class="lt-handle">
          <div class="lt-handle-grip"></div>
          <div class="lt-handle-slit"></div>
          <div class="lt-handle-grip"></div>
        </div>
      </div>
      <div class="lt-scale right">${scaleHtml}</div>
      <div class="lt-lock-shutter"><span>SEALED</span></div>
    `;

    const trackEl = wrap.querySelector('.lt-track');
    const fillEl = wrap.querySelector('.lt-plasma-fill');
    const handleEl = wrap.querySelector('.lt-handle');

    function sync() {
      const raw = Number(inputEl.value);
      const frac = max > min ? clamp((raw - min) / (max - min), 0, 1) : 0;
      const pct = frac * 100;
      fillEl.style.height = `${pct.toFixed(1)}%`;
      handleEl.style.bottom = `calc(${pct.toFixed(1)}% - 12px)`;
      wrap.classList.toggle('overdrive', frac >= 0.86);
    }

    function updateFromPointer(clientY) {
      const strip = inputEl.closest('.channel-strip');
      if (strip && strip.classList.contains('hw-locked')) return;
      const rect = trackEl.getBoundingClientRect();
      const frac = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
      const next = snapToStep(min + frac * (max - min), min, max, step);
      if (next !== Number(inputEl.value)) {
        emitInputChange(inputEl, next);
        sync();
      }
    }

    let dragging = false;
    trackEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      wrap.classList.add('dragging');
      trackEl.setPointerCapture(e.pointerId);
      updateFromPointer(e.clientY);
      e.preventDefault();
    });
    trackEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      updateFromPointer(e.clientY);
    });
    const endDrag = () => {
      dragging = false;
      wrap.classList.remove('dragging');
    };
    trackEl.addEventListener('pointerup', endDrag);
    trackEl.addEventListener('pointercancel', endDrag);

    wrap.addEventListener('wheel', (e) => {
      const strip = inputEl.closest('.channel-strip');
      if (strip && strip.classList.contains('hw-locked')) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = snapToStep(Number(inputEl.value) + dir * 3, min, max, step);
      emitInputChange(inputEl, next);
      sync();
    }, { passive: false });

    wrap.addEventListener('dblclick', () => {
      inputEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      sync();
    });

    inputEl.addEventListener('input', sync);
    inputEl.addEventListener('change', sync);

    inputEl.parentNode.insertBefore(wrap, inputEl.nextSibling);
    sync();
    registry.push({ input: inputEl, syncFn: sync });
    return { wrap, sync };
  }

  /**
   * 3. 真空管・圧力バーゲージ（その他の横スライダー全般を置換）
   */
  function attachPressureBar(inputEl) {
    if (!inputEl || inputEl.dataset.leijiUpgraded) return null;
    inputEl.dataset.leijiUpgraded = 'pbar';
    inputEl.classList.add('leiji-native-hidden');

    const min = Number(inputEl.min ?? 0);
    const max = Number(inputEl.max ?? 100);
    const step = Number(inputEl.step || 1);
    const defVal = Number(inputEl.defaultValue ?? inputEl.value ?? min);

    const wrap = document.createElement('div');
    wrap.className = 'leiji-pbar';
    wrap.title = '左右ドラッグ / クリック / ホイールで調整・ダブルクリックでリセット';

    let segsHtml = '';
    for (let i = 0; i < 20; i++) {
      segsHtml += `<span class="lp-cell${i >= 16 ? ' red' : ''}"></span>`;
    }

    wrap.innerHTML = `
      <div class="lp-bezel">
        <div class="lp-cells">${segsHtml}</div>
        <div class="lp-fill"></div>
        <div class="lp-cursor"></div>
      </div>
    `;

    const bezelEl = wrap.querySelector('.lp-bezel');
    const fillEl = wrap.querySelector('.lp-fill');
    const cursorEl = wrap.querySelector('.lp-cursor');
    const cells = Array.from(wrap.querySelectorAll('.lp-cell'));

    function sync() {
      const raw = Number(inputEl.value);
      const frac = max > min ? clamp((raw - min) / (max - min), 0, 1) : 0;
      const pct = frac * 100;
      fillEl.style.width = `${pct.toFixed(1)}%`;
      cursorEl.style.left = `calc(${pct.toFixed(1)}% - 5px)`;
      const litCount = Math.round(frac * cells.length);
      cells.forEach((c, idx) => c.classList.toggle('lit', idx < litCount));
      wrap.classList.toggle('overdrive', frac >= 0.82);
    }

    function updateFromPointer(clientX) {
      const rect = bezelEl.getBoundingClientRect();
      const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
      const next = snapToStep(min + frac * (max - min), min, max, step);
      if (next !== Number(inputEl.value)) {
        emitInputChange(inputEl, next);
        sync();
      }
    }

    let dragging = false;
    bezelEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      wrap.classList.add('dragging');
      bezelEl.setPointerCapture(e.pointerId);
      updateFromPointer(e.clientX);
      e.preventDefault();
    });
    bezelEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      updateFromPointer(e.clientX);
    });
    const endDrag = () => {
      dragging = false;
      wrap.classList.remove('dragging');
    };
    bezelEl.addEventListener('pointerup', endDrag);
    bezelEl.addEventListener('pointercancel', endDrag);

    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const mult = Math.max(1, Math.round((max - min) / (step * 30)));
      const next = snapToStep(Number(inputEl.value) + dir * step * mult, min, max, step);
      emitInputChange(inputEl, next);
      sync();
    }, { passive: false });

    wrap.addEventListener('dblclick', () => {
      inputEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      emitInputChange(inputEl, defVal);
      sync();
    });

    inputEl.addEventListener('input', sync);
    inputEl.addEventListener('change', sync);

    inputEl.parentNode.insertBefore(wrap, inputEl.nextSibling);
    sync();
    registry.push({ input: inputEl, syncFn: sync });
    return { wrap, sync };
  }

  /**
   * 4. 六角ナット固定・アルミ金属トグルスイッチ ＆ 宝石カットガラス電球パイロットランプ
   */
  function attachMetalToggle(checkboxEl) {
    if (!checkboxEl || checkboxEl.dataset.leijiUpgraded) return null;
    checkboxEl.dataset.leijiUpgraded = 'toggle';
    checkboxEl.classList.add('leiji-native-chk-hidden');

    const wrap = document.createElement('span');
    wrap.className = 'leiji-toggle-switch';
    wrap.innerHTML = `
      <span class="ltg-plate">
        <span class="ltg-hex"></span>
        <span class="ltg-bat"></span>
      </span>
      <span class="ltg-lamp"></span>
    `;

    function sync() {
      wrap.classList.toggle('on', Boolean(checkboxEl.checked));
    }

    // 親が <label> でない場合のみクリックを転送（<label> なら自動でチェックボックスが反転）
    wrap.addEventListener('click', (e) => {
      if (!checkboxEl.closest('label')) {
        e.preventDefault();
        checkboxEl.checked = !checkboxEl.checked;
        checkboxEl.dispatchEvent(new Event('change', { bubbles: true }));
        sync();
      }
    });

    checkboxEl.addEventListener('change', sync);
    checkboxEl.parentNode.insertBefore(wrap, checkboxEl.nextSibling);
    sync();
    registry.push({ input: checkboxEl, syncFn: sync });
    return { wrap, sync };
  }

  /**
   * アプリ全体の標準スライダー・縦フェーダー・チェックボックスを一括でアナログ計器へ変換
   */
  function upgradeAllControls(root = document) {
    // 1) GPU マスタリング EQ の FX & L/R Boost スライダー → 水平レベルスロットル化
    const gpuEqKnobConfigs = [
      { id: 'gpueq-sl-width', valId: 'gpueq-val-width', def: 100, redZonePct: 0.72 },
      { id: 'gpueq-sl-crossfeed', valId: 'gpueq-val-crossfeed', def: 0, redZonePct: 0.85 },
      { id: 'gpueq-sl-transient', valId: 'gpueq-val-transient', def: 0, redZonePct: 0.80 },
      { id: 'gpueq-sl-warmth', valId: 'gpueq-val-warmth', def: 0, redZonePct: 0.80 },
      { id: 'gpueq-sl-sub', valId: 'gpueq-val-sub', def: 0, redZonePct: 0.78 },
      { id: 'gpueq-sl-air', valId: 'gpueq-val-air', def: 0, redZonePct: 0.80 },
      { id: 'gpueq-sl-glue', valId: 'gpueq-val-glue', def: 0, redZonePct: 0.80 },
      { id: 'gpueq-sl-gain', valId: 'gpueq-val-gain', def: 100, redZonePct: 0.65 },
      { id: 'gpueq-sl-gainl', valId: 'gpueq-val-gainl', def: 100, redZonePct: 0.50 },
      { id: 'gpueq-sl-gainr', valId: 'gpueq-val-gainr', def: 100, redZonePct: 0.50 },
    ];
    for (const cfg of gpuEqKnobConfigs) {
      const el = document.getElementById(cfg.id);
      if (el) {
        const valEl = document.getElementById(cfg.valId);
        attachLeijiMeterKnob(el, {
          defaultValue: cfg.def,
          redZonePct: cfg.redZonePct,
          valEl,
          size: 86,
          compact: true,
        });
        el.closest('.param-row')?.classList.add('leiji-knob-card');
      }
    }

    // 2) 内蔵ソフトボイチェンの 6 パラメータ → 水平レベルスロットル化
    const softVcKnobConfigs = [
      { id: 'soft-vc-pitch', valId: 'soft-vc-pitch-val', def: 0, redZonePct: 0.82 },
      { id: 'soft-vc-formant', valId: 'soft-vc-formant-val', def: 0, redZonePct: 0.82 },
      { id: 'soft-vc-breath', valId: 'soft-vc-breath-val', def: 12, redZonePct: 0.80 },
      { id: 'soft-vc-warmth', valId: 'soft-vc-warmth-val', def: 20, redZonePct: 0.80 },
      { id: 'soft-vc-reverb', valId: 'soft-vc-reverb-val', def: 10, redZonePct: 0.80 },
      { id: 'soft-vc-gain', valId: 'soft-vc-gain-val', def: 200, redZonePct: 0.72 },
    ];
    for (const cfg of softVcKnobConfigs) {
      const el = document.getElementById(cfg.id);
      if (el) {
        attachLeijiMeterKnob(el, {
          defaultValue: cfg.def,
          redZonePct: cfg.redZonePct,
          valEl: document.getElementById(cfg.valId),
          size: 86,
          compact: true,
        });
        el.closest('.param-row')?.classList.add('leiji-knob-card');
      }
    }

    // 3) ミキサーの縦フェーダー → メカニカル縦フェーダー化
    root.querySelectorAll('input[type="range"].v-fader').forEach((el) => {
      attachThrustFader(el);
    });

    // 4) 残りの横スライダーすべて → 真空管・圧力バーゲージ化（ライト設定画面内は除外）
    root.querySelectorAll('input[type="range"]').forEach((el) => {
      if (el.closest('.light-settings-modal, .light-dialog-backdrop')) return;
      if (!el.dataset.leijiUpgraded) {
        attachPressureBar(el);
      }
    });

    // 5) 全チェックボックス → 六角ナット金属トグル＋電球ランプ化（ライト設定画面・確認ダイアログ内は除外）
    root.querySelectorAll('input[type="checkbox"]').forEach((el) => {
      if (el.closest('.light-settings-modal, .light-dialog-backdrop')) return;
      if (!el.dataset.leijiUpgraded) {
        attachMetalToggle(el);
      }
    });
  }

  function syncAll() {
    for (const item of registry) {
      item.syncFn();
    }
  }

  // プリセット切替や外部からのプログラム値変更にも自動追従（軽量 250ms ポーリング）
  setInterval(syncAll, 250);

  window.LeijiControls = {
    attachLeijiMeterKnob,
    attachThrustFader,
    attachPressureBar,
    attachMetalToggle,
    upgradeAllControls,
    syncAll,
  };
})();
