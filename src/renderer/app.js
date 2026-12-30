'use strict';

// ZG01 Studio Controller レンダラーメインロジック
// 各タブのUI構築、双方向パラメータ同期、リアルタイム20Hz VUメーター描画、プリセット管理を担当

(async function () {
  // Main プロセスから全375パラメータ定義・現在値・接続状態を取得
  const init = await window.zg01.getInitData();
  const controls = init.controls;
  const controlMap = new Map(controls.map((c) => [c.address, c]));
  const values = { ...init.values };

  // EQバンドごとの識別カラー（4バンド用／10バンド用）
  const BAND_COLORS_4 = ['#38bdf8', '#34d399', '#f59e0b', '#f472b6'];
  const BAND_COLORS_10 = [
    '#38bdf8', '#22d3ee', '#2dd4bf', '#34d399', '#a3e635',
    '#facc15', '#fb923c', '#f87171', '#f472b6', '#a78bfa',
  ];

  // 同一アドレスに紐づく複数UI部品を双方向同期するためのバインディング管理
  const bindings = new Map(); // address -> Array<fn(val)>
  function bindAddress(address, updater) {
    if (!bindings.has(address)) bindings.set(address, []);
    bindings.get(address).push(updater);
    if (values[address] !== undefined) updater(values[address]);
  }

  let micEqCanvas = null;
  let monEqCanvas = null;
  let gameEqCanvas = null;
  let hwDockView = null;
  let slotMappings = {
    enabled: false,
    slots: {
      0: { type: 'none', id: '', label: '' },
      1: { type: 'none', id: '', label: '' },
      2: { type: 'none', id: '', label: '' },
    },
  };
  let lastAppliedMappedSlot = -1;
  let lastMappedTriggerTs = 0;

  function getActiveHwSlot() {
    const v = Number(values[372]);
    if (v === 0 || v === 1 || v === 2) return v;
    if (values[113]) return 1;
    if (values[114]) return 2;
    return 0;
  }

  function refreshHwSlotButtons() {
    const active = getActiveHwSlot();
    document.querySelectorAll('[data-hw-slot]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.hwSlot) === active);
    });
    const saveBtn = document.getElementById('btn-save');
    if (saveBtn) {
      saveBtn.title = `選択中の本体スロット (SLOT ${active + 1}) にフラッシュ保存`;
    }
  }

  /** ローカル値を更新し、紐づく全UI部品およびEQグラフを再描画する */
  function notifyBindings(address, val) {
    values[address] = val;
    const list = bindings.get(address);
    if (list) list.forEach((fn) => fn(val));
    if (hwDockView) hwDockView.updateValues({ [address]: val });
    if (address === 372 || address === 112 || address === 113 || address === 114) {
      refreshHwSlotButtons();
    }
    if ((address >= 288 && address <= 307) || address === 17) refreshMicEqCanvas();
    if ((address >= 348 && address <= 367) || address === 238) refreshMonEqCanvas();
    if ((address >= 308 && address <= 347) || address === 213 || address === 157) refreshGameEqCanvas();
  }

  /** パラメータをUIに反映しつつ、IPC経由で ZG01 実機へリアルタイム送信する */
  async function writeParam(address, userValue) {
    notifyBindings(address, userValue);
    await window.zg01.setParam(address, userValue);
  }

  /** 画面右下に一時的なトースト通知を表示する */
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  /** パラメータの単位（dB / Hz / Q / ON・OFF）に合わせて表示文字列を整形する */
  function formatVal(ctrl, val) {
    if (!ctrl) return String(val);
    if (ctrl.type === 'boolean') return val ? 'ON' : 'OFF';
    if (ctrl.conv === 'gain') return `${val > 0 ? '+' : ''}${(val / 10).toFixed(1)} dB`;
    if (ctrl.conv === 'freq') return val >= 1000 ? `${(val / 1000).toFixed(2)} kHz` : `${val} Hz`;
    if (ctrl.conv === 'q') return `Q ${(val / 100).toFixed(2)}`;
    return String(val);
  }

  // ---- ヘッダー・接続ステータス管理（ZG01 / ZG02 / Standalone Mode 対応） ----
  let lastStatusObj = init.status;
  function updateStatus(s) {
    lastStatusObj = s;
    const dot = document.getElementById('conn-dot');
    const txt = document.getElementById('conn-text');
    const titleEl = document.getElementById('brand-title');
    if (s && s.connected) {
      dot.classList.add('online');
      dot.classList.remove('standalone');
      document.body.classList.remove('standalone-mode');
      const model = s.deviceInfo?.model || 'ZG01';
      const name = s.deviceInfo?.name || `Yamaha ${model}`;
      if (titleEl) titleEl.textContent = `${model} STUDIO`;
      document.body.classList.toggle('model-zg02', model === 'ZG02');
      document.title = `${model} Studio Controller`;
      txt.textContent = window.zgI18n.t('conn.connected', { name });
    } else {
      dot.classList.remove('online');
      dot.classList.add('standalone');
      document.body.classList.add('standalone-mode');
      if (titleEl) titleEl.textContent = 'ZG STUDIO';
      document.title = 'ZG Studio Controller (Standalone)';
      txt.textContent = window.zgI18n.t('conn.disconnected');
    }
    if (hwDockView) hwDockView.setStatus(s);
  }
  updateStatus(init.status);
  window.zg01.onStatus(updateStatus);

  // 全画面の統一ベクター SVG アイコンを適用
  if (window.applyDomIcons) window.applyDomIcons(document);

  // 日本語 / EN 言語切替スイッチの初期化
  document.querySelectorAll('.lang-btn[data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.zgI18n.setLang(btn.dataset.lang);
      updateStatus(lastStatusObj);
    });
  });
  window.zgI18n.applyDomI18n(document);

  window.zg01.onStateUpdated((updates) => {
    for (const [addrStr, val] of Object.entries(updates)) {
      notifyBindings(Number(addrStr), val);
    }
    if (window.__appSettings?.showSyncToast) {
      showToast(`ZG01 本体から ${Object.keys(updates).length} 項目を同期しました`);
    }
  });

  // 物理操作（フェーダー・ノブ・1/2/3ボタン）や別ウィンドウからのリアルタイム変更を無音同期
  window.zg01.onParamChanged(({ updates, source }) => {
    if (!updates) return;
    let hwSlotChanged = null;
    for (const [addrStr, val] of Object.entries(updates)) {
      const addr = Number(addrStr);
      const prev = values[addr];
      notifyBindings(addr, val);
      if (source === 'hardware' && addr === 372 && prev !== val) {
        hwSlotChanged = Number(val);
      } else if (source === 'hardware' && (addr === 112 || addr === 113 || addr === 114) && val === 1 && prev !== 1) {
        hwSlotChanged = addr - 112;
      }
    }
    if (hwSlotChanged !== null && slotMappings.enabled) {
      triggerMappedSlotAction(hwSlotChanged, true);
    }
  });

  // Check official Yamaha ZG Controller
  async function checkOfficialApp() {
    const res = await window.zg01.checkOfficialApp();
    const banner = document.getElementById('official-app-banner');
    banner.classList.toggle('hidden', !res.running);
  }
  checkOfficialApp();
  document.getElementById('btn-recheck-official').addEventListener('click', async () => {
    await checkOfficialApp();
    await window.zg01.connect();
  });

  // Tab switching
  document.querySelectorAll('#main-tabs .tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#main-tabs .tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`view-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'mic-dsp' && micEqCanvas) setTimeout(() => micEqCanvas.resize(), 20);
      if (btn.dataset.tab === 'playback') {
        setTimeout(() => {
          if (monEqCanvas) monEqCanvas.resize();
          if (gameEqCanvas) gameEqCanvas.resize();
        }, 20);
      }
    });
  });

  // Topbar buttons
  function bindToggleButton(el, address) {
    el.addEventListener('click', () => {
      const next = values[address] ? 0 : 1;
      writeParam(address, next);
    });
    bindAddress(address, (v) => el.classList.toggle('active', Boolean(v)));
  }

  bindToggleButton(document.getElementById('btn-mic-mute'), 1);
  bindToggleButton(document.getElementById('btn-p48v'), 0);

  document.getElementById('btn-state-read').addEventListener('click', async () => {
    if (!lastStatusObj?.connected) {
      showToast('ZG01 / ZG02 が未接続のため本体同期はスキップされました（USB接続で自動復帰）');
      return;
    }
    await window.zg01.requestStateRead();
    showToast('ZG01 / ZG02 本体の状態同期を要求しました');
  });
  document.getElementById('btn-save').addEventListener('click', async () => {
    if (!lastStatusObj?.connected) {
      showToast('Standalone Mode：本体保存は ZG01 / ZG02 接続時に有効です（プリセットタブでPCへ保存できます）');
      return;
    }
    const slot = getActiveHwSlot();
    const r = await window.zg01.saveToSlot(slot);
    showToast(r.ok ? `SLOT ${slot + 1} を含む現在の設定を本体フラッシュメモリに保存しました` : '保存に失敗しました');
  });

  // ヘッダー＆プリセット画面の 1 / 2 / 3 スロット切替ボタン
  document.querySelectorAll('[data-hw-slot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.hwSlot);
      await window.zg01.selectHwSlot(idx);
      showToast(`ZG01 本体スロット [${idx + 1}] を選択しました`);
      if (slotMappings.enabled) {
        await triggerMappedSlotAction(idx, false);
      }
    });
  });

  // プリセット画面の各スロット個別「1/2/3に本体保存」ボタン
  document.querySelectorAll('[data-slot-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!lastStatusObj?.connected) {
        showToast('ZG01 / ZG02 が未接続のため本体保存できません');
        return;
      }
      const idx = Number(btn.dataset.slotSave);
      await window.zg01.selectHwSlot(idx);
      const r = await window.zg01.saveToSlot(idx);
      showToast(r.ok ? `現在の設定を本体 SLOT ${idx + 1} にフラッシュ保存しました` : '本体保存に失敗しました');
    });
  });

  // 右サイドドック ZG01 ビジュアルパネル & 独立ポップアウトウィンドウ制御
  const hwDockPanel = document.getElementById('hw-dock-panel');
  const btnHwDockToggle = document.getElementById('btn-hw-dock-toggle');
  const btnHwPopout = document.getElementById('btn-hw-popout');

  function setHwDockOpen(open) {
    hwDockPanel.classList.toggle('hidden', !open);
    btnHwDockToggle.classList.toggle('active', open);
    setTimeout(() => {
      if (micEqCanvas) micEqCanvas.resize();
      if (monEqCanvas) monEqCanvas.resize();
      if (gameEqCanvas) gameEqCanvas.resize();
    }, 30);
  }

  if (window.createZg01HardwareView) {
    hwDockView = window.createZg01HardwareView(hwDockPanel, {
      isPopout: false,
      initialLocked: true,
      initialValues: values,
      initialStatus: init.status,
      onWriteParam: (addr, val) => writeParam(addr, val),
      onSelectSlot: async (idx) => {
        await window.zg01.selectHwSlot(idx);
        showToast(`ZG01 本体スロット [${idx + 1}] を選択しました`);
        if (slotMappings.enabled) await triggerMappedSlotAction(idx, false);
      },
      onSaveSlot: async (idx) => {
        if (!lastStatusObj?.connected) {
          showToast('ZG01 / ZG02 未接続のため本体保存できません');
          return;
        }
        const r = await window.zg01.saveToSlot(idx);
        showToast(r.ok ? `SLOT ${idx + 1} を本体フラッシュに保存しました` : '保存に失敗しました');
      },
      onPopoutToggle: async () => {
        setHwDockOpen(false);
        await window.zg01.openHwWindow();
      },
      onCloseDock: () => setHwDockOpen(false),
    });
  }

  btnHwDockToggle.addEventListener('click', () => {
    setHwDockOpen(hwDockPanel.classList.contains('hidden'));
  });
  btnHwPopout.addEventListener('click', async () => {
    const st = await window.zg01.getHwWindowState();
    if (st.open) {
      await window.zg01.closeHwWindow();
    } else {
      await window.zg01.openHwWindow();
    }
  });
  window.zg01.onHwWindowState((st) => {
    btnHwPopout.classList.toggle('active', Boolean(st?.open));
  });
  refreshHwSlotButtons();
  document.getElementById('btn-reset').addEventListener('click', async () => {
    if (!lastStatusObj?.connected) {
      showToast('ZG01 / ZG02 が未接続のためリセットはスキップされました');
      return;
    }
    const r = await window.zg01.resetDevice();
    showToast(r.ok ? '本体に保存されている設定へ戻しました' : 'リセットに失敗しました');
  });
  document.getElementById('btn-reconnect').addEventListener('click', async () => {
    const r = await window.zg01.connect();
    await checkOfficialApp();
    showToast(r.ok ? `${r.status?.deviceInfo?.name || 'Yamaha ZG'} に再接続しました` : 'ZG01 / ZG02 が見つかりませんでした（Standalone Mode で動作中）');
  });

  // Bind all inline checkboxes with data-addr
  document.querySelectorAll('input[type="checkbox"][data-addr]').forEach((cb) => {
    const addr = Number(cb.dataset.addr);
    cb.addEventListener('change', () => writeParam(addr, cb.checked ? 1 : 0));
    bindAddress(addr, (v) => { cb.checked = Boolean(v); });
  });

  // Bind signal chain nodes
  document.querySelectorAll('.chain-node.toggleable[data-addr]').forEach((btn) => {
    bindToggleButton(btn, Number(btn.dataset.addr));
  });

  // セグメント切替スイッチ（HP/SP, HDMI 1/2 など）を双方向バインド
  function bindSegmentedButtons(root = document) {
    root.querySelectorAll('.seg-btn[data-seg-addr]').forEach((btn) => {
      const addr = Number(btn.dataset.segAddr);
      const targetVal = Number(btn.dataset.segVal);
      btn.addEventListener('click', () => writeParam(addr, targetVal));
      bindAddress(addr, (v) => btn.classList.toggle('active', Number(v) === targetVal));
    });
  }
  bindSegmentedButtons(document);

  // 汎用：水平スライダー行を生成（ダブルクリックでデフォルト値へリセット）
  function createSliderRow(label, address, customFmt) {
    const ctrl = controlMap.get(address);
    const min = ctrl ? ctrl.min : 0;
    const max = ctrl ? ctrl.max : 100;
    const defVal = ctrl ? (ctrl.conv === 'gain' ? 0 : ctrl.def) : 0;

    const row = document.createElement('div');
    row.className = 'param-row';
    const head = document.createElement('div');
    head.className = 'param-row-head';
    const lbl = document.createElement('span');
    lbl.className = 'param-label';
    lbl.textContent = label;
    const valEl = document.createElement('span');
    valEl.className = 'param-val';

    head.append(lbl, valEl);
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'h-slider';
    input.min = min;
    input.max = max;
    input.step = 1;

    input.addEventListener('input', () => writeParam(address, Number(input.value)));
    input.addEventListener('dblclick', () => writeParam(address, defVal));

    bindAddress(address, (v) => {
      input.value = v;
      valEl.textContent = customFmt ? customFmt(v) : formatVal(ctrl, v);
    });

    row.append(head, input);
    return row;
  }

  // =========================================================================
  // TAB 0: かんたん配信一発設定（Steam PC配信 / PS5・Switch HDMI配信 / 普段使い）
  // =========================================================================
  let selectedConsoleHdmi = 0; // 0: HDMI 1, 1: HDMI 2
  document.querySelectorAll('#console-hdmi-picker .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedConsoleHdmi = Number(btn.dataset.consoleHdmi);
      document.querySelectorAll('#console-hdmi-picker .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  async function applyScenePreset(cardId, label, items) {
    const res = await window.zg01.setParamsBatch(items);
    if (res && res.updates) {
      Object.entries(res.updates).forEach(([a, v]) => notifyBindings(Number(a), v));
    }
    document.querySelectorAll('.scene-card').forEach((c) => c.classList.remove('applied'));
    const card = document.getElementById(cardId);
    if (card) card.classList.add('applied');
    showToast(`${label} を適用しました (${items.length}項目)`);
  }

  // 1. Steam / PCゲーム配信（USBゲーム音＋マイク＋Discord → Streaming Out）
  document.getElementById('btn-scene-steam').addEventListener('click', () => {
    applyScenePreset('scene-card-steam', 'Steam / PCゲーム配信', [
      { address: 232, userValue: 0 },   // HP出力（ハウリング防止）
      { address: 259, userValue: 1 },   // HDMIミュート（不要音混入防止）
      { address: 280, userValue: 1 },   // USB Stream Out ON
      { address: 281, userValue: 0 },   // HDMI Stream Out OFF
      { address: 269, userValue: 103 }, // Game Level 0dB基準
      { address: 272, userValue: 0 },   // Game Mute OFF
      { address: 271, userValue: 103 }, // Mic Level 0dB基準
      { address: 274, userValue: 0 },   // Mic Mute OFF
      { address: 270, userValue: 88 },  // Voice (Discord) Level
      { address: 273, userValue: 0 },   // Voice Mute OFF
      { address: 275, userValue: 0 },   // Stream Out Mute OFF
      { address: 374, userValue: 0 },   // To PC Streaming Mute OFF
      { address: 373, userValue: 0 },   // To PC Voice Mute OFF
      { address: 1, userValue: 0 },     // Mic Mute OFF
      { address: 2, userValue: 1 },     // Mic Gate ON
      { address: 9, userValue: 1 },     // Mic Comp ON
      { address: 33, userValue: 1 },    // Mic Limiter ON
    ]);
  });

  // 2. PS5 / Switch（HDMI接続）配信
  document.getElementById('btn-scene-console').addEventListener('click', () => {
    const includeUsb = document.getElementById('console-include-usb').checked ? 1 : 0;
    const portLabel = selectedConsoleHdmi === 0 ? 'HDMI 1' : 'HDMI 2';
    applyScenePreset('scene-card-console', `PS5 / Switch 配信 (${portLabel})`, [
      { address: 232, userValue: 0 },                  // HP出力
      { address: 258, userValue: selectedConsoleHdmi }, // HDMI 1 or HDMI 2
      { address: 259, userValue: 0 },                  // HDMIミュート解除
      { address: 281, userValue: 1 },                  // HDMI Stream Out ON
      { address: 280, userValue: includeUsb },         // PC USB音（BGM等）を乗せるか
      { address: 269, userValue: 103 },                // Game Level 0dB基準
      { address: 272, userValue: 0 },                  // Game Mute OFF
      { address: 271, userValue: 103 },                // Mic Level 0dB基準
      { address: 274, userValue: 0 },                  // Mic Mute OFF
      { address: 270, userValue: 88 },                 // Voice Level
      { address: 273, userValue: 0 },                  // Voice Mute OFF
      { address: 275, userValue: 0 },                  // Stream Out Mute OFF
      { address: 374, userValue: 0 },                  // To PC Streaming Mute OFF
      { address: 373, userValue: 0 },                  // To PC Voice Mute OFF
      { address: 1, userValue: 0 },                    // Mic Mute OFF
      { address: 2, userValue: 1 },                    // Mic Gate ON
      { address: 9, userValue: 1 },                    // Mic Comp ON
      { address: 33, userValue: 1 },                   // Mic Limiter ON
    ]);
  });

  // 3. 普段使い・音楽 / 動画鑑賞
  document.getElementById('btn-scene-daily').addEventListener('click', () => {
    applyScenePreset('scene-card-daily', '普段使い・音楽 / 動画鑑賞', [
      { address: 259, userValue: 0 }, // HDMIミュート解除
      { address: 280, userValue: 0 }, // USB Stream Out OFF
      { address: 281, userValue: 0 }, // HDMI Stream Out OFF
      { address: 275, userValue: 1 }, // Stream Out Mute ON
      { address: 374, userValue: 1 }, // To PC Streaming Mute ON
      { address: 373, userValue: 0 }, // 通話用マイクはON維持
    ]);
  });

  // 4. LINE / Discord ボイチェン通話（一発自動セット＆起動）
  document.getElementById('btn-scene-vc-call')?.addEventListener('click', async () => {
    await applyScenePreset('scene-card-vc-call', 'LINE / Discord ボイチェン通話', [
      { address: 232, userValue: 0 }, // HP出力（ハウリング防止）
      { address: 1, userValue: 0 },   // Mic Mute OFF
      { address: 373, userValue: 0 }, // To PC Voice Mute OFF
      { address: 2, userValue: 1 },   // Mic Gate ON
      { address: 9, userValue: 1 },   // Mic Comp ON
      { address: 33, userValue: 1 },  // Mic Limiter ON
      { address: 44, userValue: 0 },  // ZG01 内蔵 Voice FX バイパス
      { address: 47, userValue: 0 },
      { address: 59, userValue: 0 },
      { address: 66, userValue: 0 },
      { address: 76, userValue: 0 },
    ]);
    // Voice FX タブ → 内蔵ソフトボイチェンへ切替＆選択声で自動 START
    document.querySelector('#main-tabs .tab[data-tab="fx"]')?.click();
    await setVfxEngineMode('soft');
    const chosenId = document.getElementById('scene-vc-preset-picker')?.value || 'fukuyama-radio';
    const targetBtn = document.querySelector(`#soft-vc-preset-grid .vfx-variant-btn[data-soft-preset="${chosenId}"]`);
    if (targetBtn) {
      targetBtn.click();
    } else if (softVc && !softVc.running) {
      btnSoftVcToggle?.click();
    }
  });

  // =========================================================================
  // TAB 1: MIXER & ROUTING
  // =========================================================================
  const streamStrips = [
    { id: 'mic', title: 'MIC', sub: 'Stream Send', levelAddr: 271, muteAddr: 274, fxAddr: null, meterIdx: [0, 1] },
    { id: 'voice', title: 'VOICE', sub: 'Chat / Discord', levelAddr: 270, muteAddr: 273, fxAddr: 277, meterIdx: [2, 3] },
    { id: 'game', title: 'GAME', sub: 'PC / HDMI Game', levelAddr: 269, muteAddr: 272, fxAddr: 276, meterIdx: [4, 5] },
    { id: 'out', title: 'STREAM OUT', sub: 'Master Bus', levelAddr: null, muteAddr: 275, fxAddr: null, meterIdx: [6, 7] },
  ];

  const meterDom = {}; // key -> { fill, peak }
  const faderBank = document.getElementById('stream-fader-bank');
  const hwLockChk = document.getElementById('chk-hw-lock-mode');
  let micStripEl = null;
  let micFaderEl = null;
  let micValLabelEl = null;

  function syncMicPhysicalLockState() {
    if (!micStripEl) return;
    const lockModeOn = hwLockChk ? hwLockChk.checked : false;
    micStripEl.classList.toggle('hw-locked', lockModeOn);
    if (lockModeOn && values[40] !== undefined) {
      const phys = Number(values[40]);
      // 物理フェーダー追従モードON時は、実際の配信MIC音量 (addr 271) も実機物理位置へ同期する
      if (Number(values[271]) !== phys) {
        writeParam(271, phys);
      }
    }
    if (micFaderEl && values[271] !== undefined) {
      const v = Number(values[271]);
      micFaderEl.value = v;
      if (micValLabelEl) {
        micValLabelEl.textContent = lockModeOn
          ? `SYNC ${Math.round((v / 127) * 100)}% (${v})`
          : `${Math.round((v / 127) * 100)}% (${v})`;
      }
    }
  }
  if (hwLockChk) hwLockChk.addEventListener('change', syncMicPhysicalLockState);

  for (const s of streamStrips) {
    const strip = document.createElement('div');
    strip.className = 'channel-strip';

    const title = document.createElement('div');
    title.className = 'strip-title';
    title.textContent = s.title;
    const sub = document.createElement('div');
    sub.className = 'strip-sub';
    sub.textContent = s.sub;

    let physBox = null;
    if (s.id === 'mic') {
      micStripEl = strip;
      physBox = document.createElement('div');
      physBox.className = 'hw-phys-strip-box';
      physBox.title = 'ZG01 本体の物理マイクフェーダー位置 (addr 40・読み取り専用)';
      physBox.innerHTML = `
        <div class="hw-phys-strip-head">
          <span>PHYS MIC</span>
          <span class="hw-lock-pill">LOCK</span>
          <span id="mixer-phys-mic-pct">--%</span>
        </div>
        <div class="hw-phys-bar-track"><div class="hw-phys-bar-fill" id="mixer-phys-mic-fill"></div></div>
      `;
      const pctEl = physBox.querySelector('#mixer-phys-mic-pct');
      const fillEl = physBox.querySelector('#mixer-phys-mic-fill');
      bindAddress(40, (v) => {
        const pct = Math.round((Math.max(0, Math.min(127, Number(v) || 0)) / 127) * 100);
        pctEl.textContent = `${pct}%`;
        fillEl.style.width = `${pct}%`;
        syncMicPhysicalLockState();
      });
    }

    const body = document.createElement('div');
    body.className = 'strip-body';

    const valLabel = document.createElement('div');
    valLabel.className = 'strip-val';
    valLabel.textContent = s.levelAddr ? '0' : 'MASTER';

    if (s.levelAddr !== null) {
      const fWrap = document.createElement('div');
      fWrap.className = 'v-fader-wrap';
      const fader = document.createElement('input');
      fader.type = 'range';
      fader.className = 'v-fader';
      fader.min = 0;
      fader.max = 127;
      fader.addEventListener('input', () => {
        if (s.id === 'mic' && strip.classList.contains('hw-locked')) return;
        writeParam(s.levelAddr, Number(fader.value));
      });
      fader.addEventListener('dblclick', () => {
        if (s.id === 'mic' && strip.classList.contains('hw-locked')) return;
        writeParam(s.levelAddr, 103);
      });
      if (s.id === 'mic') {
        micFaderEl = fader;
        micValLabelEl = valLabel;
      }
      bindAddress(s.levelAddr, (v) => {
        fader.value = v;
        if (s.id === 'mic' && strip.classList.contains('hw-locked')) {
          valLabel.textContent = `SYNC ${Math.round((v / 127) * 100)}% (${v})`;
        } else {
          valLabel.textContent = `${Math.round((v / 127) * 100)}% (${v})`;
        }
      });
      fWrap.appendChild(fader);
      body.appendChild(fWrap);
    }

    // Stereo vertical VU meters
    const metersWrap = document.createElement('div');
    metersWrap.className = 'v-meters';
    ['L', 'R'].forEach((ch, idx) => {
      const track = document.createElement('div');
      track.className = 'v-meter-track';
      const fill = document.createElement('div');
      fill.className = 'v-meter-fill';
      const peak = document.createElement('div');
      peak.className = 'v-meter-peak';
      track.append(fill, peak);
      metersWrap.appendChild(track);
      meterDom[`stream_${s.meterIdx[idx]}`] = { fill, peak, vertical: true };
    });
    body.appendChild(metersWrap);

    const btns = document.createElement('div');
    btns.className = 'strip-btns';
    if (s.id === 'mic') {
      const linkBtn = document.createElement('button');
      linkBtn.className = 'strip-btn link';
      linkBtn.textContent = 'HW LINK';
      linkBtn.title = '物理マイクフェーダーと配信ミキサー音量をハードウェア連動 (addr 371)';
      bindToggleButton(linkBtn, 371);
      bindAddress(371, () => syncMicPhysicalLockState());
      btns.appendChild(linkBtn);
    }
    if (s.muteAddr !== null) {
      const mBtn = document.createElement('button');
      mBtn.className = 'strip-btn mute';
      mBtn.textContent = 'MUTE';
      bindToggleButton(mBtn, s.muteAddr);
      btns.appendChild(mBtn);
    }
    if (s.fxAddr !== null) {
      const fxBtn = document.createElement('button');
      fxBtn.className = 'strip-btn fx';
      fxBtn.textContent = 'FX';
      bindToggleButton(fxBtn, s.fxAddr);
      btns.appendChild(fxBtn);
    }

    if (physBox) strip.append(title, sub, physBox, body, valLabel, btns);
    else strip.append(title, sub, body, valLabel, btns);
    faderBank.appendChild(strip);
  }
  syncMicPhysicalLockState();

  // Monitor & Routing Side Panel
  const monPanel = document.getElementById('monitor-routing-panel');

  // ハードウェアボタン相当のソフトスイッチ（スピーカー/ヘッドフォン切替 & HDMI 1/2 切替）
  const hwSwitchWrap = document.createElement('div');
  hwSwitchWrap.className = 'side-stack';
  hwSwitchWrap.innerHTML = `
    <div class="seg-group-label">Output Select (HP / Speaker)</div>
    <div class="seg-switch seg-wide">
      <button class="seg-btn" data-seg-addr="232" data-seg-val="0">HEADPHONE</button>
      <button class="seg-btn" data-seg-addr="232" data-seg-val="1">SPEAKER</button>
    </div>
    <div class="seg-group-label hdmi-only">HDMI Input Select</div>
    <div class="seg-switch seg-wide hdmi-only">
      <button class="seg-btn" data-seg-addr="258" data-seg-val="0">HDMI 1</button>
      <button class="seg-btn" data-seg-addr="258" data-seg-val="1">HDMI 2</button>
    </div>
  `;
  bindSegmentedButtons(hwSwitchWrap);

  monPanel.append(
    hwSwitchWrap,
    createSliderRow('Headphone Monitor Vol', 233, (v) => `${Math.round((v / 127) * 100)}%`),
    createSliderRow('Speaker Monitor Vol', 234, (v) => `${Math.round((v / 127) * 100)}%`),
    createSliderRow('Monitor Voice Mix', 235, (v) => `${Math.round((v / 127) * 100)}%`),
    createSliderRow('Monitor Game Mix', 236, (v) => `${Math.round((v / 127) * 100)}%`),
  );

  const tGrid = document.createElement('div');
  tGrid.className = 'toggle-grid';
  const routingToggles = [
    { label: 'Monitor EQ', addr: 238 },
    { label: 'HDMI Mute', addr: 259, hdmiOnly: true },
    { label: 'To PC Voice Mute', addr: 373 },
    { label: 'To PC Stream Mute', addr: 374 },
    { label: 'LED High Bright', addr: 260 },
  ];
  for (const rt of routingToggles) {
    const b = document.createElement('button');
    b.className = `toggle-btn${rt.hdmiOnly ? ' hdmi-only' : ''}`;
    b.textContent = rt.label;
    bindToggleButton(b, rt.addr);
    tGrid.appendChild(b);
  }
  monPanel.appendChild(tGrid);

  // Bus Horizontal Meters
  const busMetersEl = document.getElementById('bus-meters');
  const busList = [
    { key: 'micIn', label: 'MIC IN' },
    { key: 'micOut', label: 'MIC OUT' },
    { key: 'pcIn', label: 'PC IN' },
    { key: 'hdmiIn', label: 'HDMI IN' },
    { key: 'gameMix', label: 'GAME MIX' },
  ];
  for (const bm of busList) {
    const wrap = document.createElement('div');
    wrap.className = 'mini-meter-wrap';
    const lbl = document.createElement('span');
    lbl.textContent = bm.label;
    const track = document.createElement('div');
    track.className = 'h-meter';
    const fill = document.createElement('div');
    fill.className = 'h-meter-fill';
    track.appendChild(fill);
    const valEl = document.createElement('span');
    valEl.className = 'mono-val';
    valEl.textContent = '-∞ dB';
    wrap.append(lbl, track, valEl);
    busMetersEl.appendChild(wrap);
    meterDom[bm.key] = { fill, valEl, vertical: false };
  }

  // =========================================================================
  // TAB 2: MIC DSP STUDIO
  // =========================================================================
  const micEqBandDefs = [
    { name: 'Band 1 (Low)', onf: 288, gain: 296, freq: 300, q: 304, shape: 292, shelfType: 'lowshelf', color: BAND_COLORS_4[0] },
    { name: 'Band 2 (Low-Mid)', onf: 289, gain: 297, freq: 301, q: 305, shape: null, shelfType: 'peaking', color: BAND_COLORS_4[1] },
    { name: 'Band 3 (High-Mid)', onf: 290, gain: 298, freq: 302, q: 306, shape: null, shelfType: 'peaking', color: BAND_COLORS_4[2] },
    { name: 'Band 4 (High)', onf: 291, gain: 299, freq: 303, q: 307, shape: 295, shelfType: 'highshelf', color: BAND_COLORS_4[3] },
  ];

  function getMicEqBandsState() {
    return micEqBandDefs.map((b) => {
      const fCtrl = controlMap.get(b.freq);
      const isShelf = b.shape !== null && Boolean(values[b.shape]);
      return {
        enabled: Boolean(values[b.onf] ?? 1),
        type: isShelf ? b.shelfType : 'peaking',
        freq: values[b.freq] ?? 1000,
        gainDb: (values[b.gain] ?? 0) / 10,
        q: (values[b.q] ?? 100) / 100,
        minFreq: fCtrl?.min || 20,
        maxFreq: fCtrl?.max || 20000,
        color: b.color,
      };
    });
  }

  function refreshMicEqCanvas() {
    if (!micEqCanvas) return;
    micEqCanvas.setEnabled(Boolean(values[17]));
    micEqCanvas.setBands(getMicEqBandsState());
  }

  micEqCanvas = new ParametricEqCanvas(document.getElementById('mic-eq-canvas'), {
    bands: getMicEqBandsState(),
    onChange: (idx, { freq, gainDb, q }) => {
      const b = micEqBandDefs[idx];
      writeParam(b.freq, Math.round(freq));
      writeParam(b.gain, Math.round(gainDb * 10));
      writeParam(b.q, Math.round(q * 100));
    },
  });
  refreshMicEqCanvas();

  // Mic EQ Band Cards
  const micEqBandsEl = document.getElementById('mic-eq-bands');
  micEqBandDefs.forEach((b) => {
    const card = document.createElement('div');
    card.className = 'eq-band-card';
    const title = document.createElement('div');
    title.className = 'eq-band-title';
    title.innerHTML = `<span><span class="band-dot" style="background:${b.color}"></span>${b.name}</span>`;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', () => writeParam(b.onf, cb.checked ? 1 : 0));
    bindAddress(b.onf, (v) => { cb.checked = Boolean(v); });
    title.appendChild(cb);

    card.append(
      title,
      createSliderRow('Frequency', b.freq),
      createSliderRow('Gain', b.gain),
      createSliderRow('Q Width', b.q),
    );
    micEqBandsEl.appendChild(card);
  });

  document.getElementById('btn-mic-eq-flat').addEventListener('click', async () => {
    const batch = micEqBandDefs.map((b) => ({ address: b.gain, userValue: 0 }));
    await window.zg01.setParamsBatch(batch);
    batch.forEach((x) => notifyBindings(x.address, 0));
    showToast('Mic EQ flattened to 0.0 dB');
  });

  // Helper to build a Dynamics / FX card
  function buildParamCard(containerId, title, badgeText, switchAddr, mainSliders, subSliders) {
    const el = document.getElementById(containerId);
    const hdr = document.createElement('div');
    hdr.className = 'panel-header';
    hdr.innerHTML = `<h2>${title} ${badgeText ? `<span class="badge">${badgeText}</span>` : ''}</h2>`;
    if (switchAddr !== null) {
      const lbl = document.createElement('label');
      lbl.className = 'inline-switch';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.addEventListener('change', () => writeParam(switchAddr, cb.checked ? 1 : 0));
      bindAddress(switchAddr, (v) => { cb.checked = Boolean(v); });
      const sp = document.createElement('span');
      sp.textContent = 'Enable';
      lbl.append(cb, sp);
      hdr.appendChild(lbl);
    }
    el.appendChild(hdr);

    for (const s of mainSliders) {
      el.appendChild(createSliderRow(s.label, s.addr, s.fmt));
    }
    if (subSliders && subSliders.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'dyn-sub-grid';
      for (const s of subSliders) {
        grid.appendChild(createSliderRow(s.label, s.addr, s.fmt));
      }
      el.appendChild(grid);
    }
  }

  buildParamCard(
    'card-gate', 'NOISE GATE', 'FULL DSP', 2,
    [{ label: 'Simple Level', addr: 3, fmt: (v) => `${v}%` }],
    [
      { label: 'Threshold', addr: 4 },
      { label: 'Range', addr: 5 },
      { label: 'Attack', addr: 6 },
      { label: 'Hold', addr: 7 },
      { label: 'Decay', addr: 8 },
    ]
  );

  buildParamCard(
    'card-comp', 'COMPRESSOR', 'FULL DSP', 9,
    [{ label: 'Simple Level', addr: 10, fmt: (v) => `${v}%` }],
    [
      { label: 'Threshold', addr: 11 },
      { label: 'Ratio', addr: 12 },
      { label: 'Attack', addr: 13 },
      { label: 'Release', addr: 14 },
      { label: 'Knee (0-2)', addr: 15, fmt: (v) => ['Hard', 'Med', 'Soft'][v] || String(v) },
      { label: 'Out Gain', addr: 16 },
    ]
  );

  buildParamCard(
    'card-limiter', 'LIMITER', 'FULL DSP', 33,
    [{ label: 'Simple Level', addr: 34, fmt: (v) => `${v}%` }],
    [
      { label: 'Threshold', addr: 35 },
      { label: 'Attack', addr: 36 },
      { label: 'Release', addr: 37 },
      { label: 'Knee (0-2)', addr: 38, fmt: (v) => ['Hard', 'Med', 'Soft'][v] || String(v) },
      { label: 'Out Gain', addr: 39 },
    ]
  );

  // =========================================================================
  // TAB 2: PLAYBACK / MONITOR DSP (Monitor 4-Band EQ + Game 10-Band EQ + 3D + De-Esser)
  // =========================================================================
  const monEqBandDefs = [
    { name: 'Band 1 (Low)', onf: 348, gain: 356, freq: 360, q: 364, shape: 352, shelfType: 'lowshelf', color: BAND_COLORS_4[0] },
    { name: 'Band 2 (Low-Mid)', onf: 349, gain: 357, freq: 361, q: 365, shape: null, shelfType: 'peaking', color: BAND_COLORS_4[1] },
    { name: 'Band 3 (High-Mid)', onf: 350, gain: 358, freq: 362, q: 366, shape: null, shelfType: 'peaking', color: BAND_COLORS_4[2] },
    { name: 'Band 4 (High)', onf: 351, gain: 359, freq: 363, q: 367, shape: 355, shelfType: 'highshelf', color: BAND_COLORS_4[3] },
  ];

  function getMonEqBandsState() {
    return monEqBandDefs.map((b) => {
      const fCtrl = controlMap.get(b.freq);
      const isShelf = b.shape !== null && Boolean(values[b.shape]);
      return {
        enabled: Boolean(values[b.onf] ?? 1),
        type: isShelf ? b.shelfType : 'peaking',
        freq: values[b.freq] ?? 1000,
        gainDb: (values[b.gain] ?? 0) / 10,
        q: (values[b.q] ?? 100) / 100,
        minFreq: fCtrl?.min || 20,
        maxFreq: fCtrl?.max || 20000,
        color: b.color,
      };
    });
  }

  function refreshMonEqCanvas() {
    if (!monEqCanvas) return;
    monEqCanvas.setEnabled(Boolean(values[238]));
    monEqCanvas.setBands(getMonEqBandsState());
  }

  monEqCanvas = new ParametricEqCanvas(document.getElementById('mon-eq-canvas'), {
    bands: getMonEqBandsState(),
    onChange: (idx, { freq, gainDb, q }) => {
      const b = monEqBandDefs[idx];
      writeParam(b.freq, Math.round(freq));
      writeParam(b.gain, Math.round(gainDb * 10));
      writeParam(b.q, Math.round(q * 100));
    },
  });
  refreshMonEqCanvas();

  const monEqBandsEl = document.getElementById('mon-eq-bands');
  monEqBandDefs.forEach((b) => {
    const card = document.createElement('div');
    card.className = 'eq-band-card';
    const title = document.createElement('div');
    title.className = 'eq-band-title';
    title.innerHTML = `<span><span class="band-dot" style="background:${b.color}"></span>${b.name}</span>`;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.addEventListener('change', () => writeParam(b.onf, cb.checked ? 1 : 0));
    bindAddress(b.onf, (v) => { cb.checked = Boolean(v); });
    title.appendChild(cb);

    card.append(
      title,
      createSliderRow('Frequency', b.freq),
      createSliderRow('Gain', b.gain),
      createSliderRow('Q Width', b.q),
    );
    monEqBandsEl.appendChild(card);
  });

  document.getElementById('btn-mon-eq-flat').addEventListener('click', async () => {
    const batch = monEqBandDefs.map((b) => ({ address: b.gain, userValue: 0 }));
    await window.zg01.setParamsBatch(batch);
    batch.forEach((x) => notifyBindings(x.address, 0));
    showToast('Monitor EQ flattened to 0.0 dB');
  });

  buildParamCard(
    'card-binaural-game', '3D BINAURAL & SPATIAL REVERB', 'GAME / PLAYBACK', 137,
    [{ label: '3D Reverb Level', addr: 140 }],
    [
      { label: 'Reverb Type (0-4)', addr: 139 },
      { label: 'Reverb Time', addr: 143 },
      { label: 'Init Delay', addr: 144 },
      { label: 'Diffusion', addr: 147 },
      { label: 'Early Room Size', addr: 151 },
      { label: 'Early Feedback', addr: 154 },
    ]
  );

  buildParamCard(
    'card-game-deesser', 'GAME DE-ESSER (MID / SIDE)', 'HARSHNESS CONTROL', 159,
    [{ label: 'Game FX Preset Type', addr: 158 }],
    [
      { label: 'Mid Threshold', addr: 162 },
      { label: 'Mid Ratio', addr: 163 },
      { label: 'Mid Attack', addr: 164 },
      { label: 'Mid Release', addr: 165 },
      { label: 'Side Threshold', addr: 170 },
      { label: 'Side Ratio', addr: 171 },
    ]
  );

  // =========================================================================
  // TAB 3: VOICE & GAME FX (10-Band Game EQ + Voice Effects)
  // =========================================================================
  const gameEqBandDefs = [];
  for (let i = 0; i < 10; i++) {
    gameEqBandDefs.push({
      idx: i,
      onf: 308 + i,
      gain: 318 + i,
      freq: 328 + i,
      q: 338 + i,
      color: BAND_COLORS_10[i],
    });
  }

  function getGameEqBandsState() {
    return gameEqBandDefs.map((b) => {
      const fCtrl = controlMap.get(b.freq);
      return {
        enabled: Boolean(values[b.onf] ?? 1),
        type: 'peaking',
        freq: values[b.freq] ?? 1000,
        gainDb: (values[b.gain] ?? 0) / 10,
        q: (values[b.q] ?? 100) / 100,
        minFreq: fCtrl?.min || 20,
        maxFreq: fCtrl?.max || 20000,
        color: b.color,
      };
    });
  }

  function refreshGameEqCanvas() {
    if (!gameEqCanvas) return;
    gameEqCanvas.setEnabled(Boolean(values[213]));
    gameEqCanvas.setBands(getGameEqBandsState());
  }

  gameEqCanvas = new ParametricEqCanvas(document.getElementById('game-eq-canvas'), {
    bands: getGameEqBandsState(),
    onChange: (idx, { freq, gainDb, q }) => {
      const b = gameEqBandDefs[idx];
      writeParam(b.freq, Math.round(freq));
      writeParam(b.gain, Math.round(gainDb * 10));
      writeParam(b.q, Math.round(q * 100));
    },
  });
  refreshGameEqCanvas();

  const gameEqStrip = document.getElementById('game-eq-bands');
  const gameEqColEls = [];
  let selectedGameBandIdx = 0;

  const geqSelLabel = document.getElementById('geq-sel-label');
  const geqOnf = document.getElementById('geq-ed-onf');
  const geqFreq = document.getElementById('geq-ed-freq');
  const geqFreqNum = document.getElementById('geq-ed-freq-num');
  const geqGain = document.getElementById('geq-ed-gain');
  const geqGainNum = document.getElementById('geq-ed-gain-num');
  const geqQ = document.getElementById('geq-ed-q');
  const geqQNum = document.getElementById('geq-ed-q-num');

  function syncGameEqEditor() {
    const b = gameEqBandDefs[selectedGameBandIdx];
    const fCtrl = controlMap.get(b.freq);
    const fMin = fCtrl?.min || 20;
    const fMax = fCtrl?.max || 20000;
    const curFreq = values[b.freq] ?? 1000;
    const curGain = values[b.gain] ?? 0;
    const curQ = values[b.q] ?? 100;
    const curOnf = Boolean(values[b.onf] ?? 1);

    geqSelLabel.textContent = `Band ${selectedGameBandIdx + 1}`;
    geqSelLabel.style.color = b.color;
    geqOnf.checked = curOnf;
    geqFreq.min = fMin; geqFreq.max = fMax; geqFreq.value = curFreq;
    geqFreqNum.min = fMin; geqFreqNum.max = fMax; geqFreqNum.value = curFreq;
    geqGain.value = curGain;
    geqGainNum.value = (curGain / 10).toFixed(1);
    geqQ.value = curQ;
    geqQNum.value = (curQ / 100).toFixed(2);

    gameEqColEls.forEach((el, idx) => el.classList.toggle('selected', idx === selectedGameBandIdx));
  }

  gameEqBandDefs.forEach((b, idx) => {
    const col = document.createElement('div');
    col.className = 'game-eq-col';
    col.addEventListener('mousedown', () => {
      selectedGameBandIdx = idx;
      syncGameEqEditor();
    });

    const fLbl = document.createElement('div');
    fLbl.style.color = b.color;
    fLbl.style.fontWeight = '700';

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = -180;
    slider.max = 180;
    slider.addEventListener('input', () => {
      selectedGameBandIdx = idx;
      writeParam(b.gain, Number(slider.value));
      syncGameEqEditor();
    });
    slider.addEventListener('dblclick', () => {
      writeParam(b.gain, 0);
      syncGameEqEditor();
    });

    const gLbl = document.createElement('div');
    gLbl.className = 'mono-val';

    bindAddress(b.freq, (v) => {
      fLbl.textContent = v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}`;
      if (idx === selectedGameBandIdx) syncGameEqEditor();
    });
    bindAddress(b.gain, (v) => {
      slider.value = v;
      gLbl.textContent = `${v > 0 ? '+' : ''}${(v / 10).toFixed(1)}`;
      if (idx === selectedGameBandIdx) syncGameEqEditor();
    });
    bindAddress(b.q, () => {
      if (idx === selectedGameBandIdx) syncGameEqEditor();
    });
    bindAddress(b.onf, () => {
      if (idx === selectedGameBandIdx) syncGameEqEditor();
    });

    col.append(fLbl, slider, gLbl);
    gameEqStrip.appendChild(col);
    gameEqColEls.push(col);
  });

  syncGameEqEditor();

  // 精密バンドエディタの入力イベント
  geqOnf.addEventListener('change', () => writeParam(gameEqBandDefs[selectedGameBandIdx].onf, geqOnf.checked ? 1 : 0));
  geqFreq.addEventListener('input', () => writeParam(gameEqBandDefs[selectedGameBandIdx].freq, Number(geqFreq.value)));
  geqFreqNum.addEventListener('change', () => writeParam(gameEqBandDefs[selectedGameBandIdx].freq, Number(geqFreqNum.value)));
  geqGain.addEventListener('input', () => writeParam(gameEqBandDefs[selectedGameBandIdx].gain, Number(geqGain.value)));
  geqGainNum.addEventListener('change', () => writeParam(gameEqBandDefs[selectedGameBandIdx].gain, Math.round(Number(geqGainNum.value) * 10)));
  geqQ.addEventListener('input', () => writeParam(gameEqBandDefs[selectedGameBandIdx].q, Number(geqQ.value)));
  geqQNum.addEventListener('change', () => writeParam(gameEqBandDefs[selectedGameBandIdx].q, Math.round(Number(geqQNum.value) * 100)));
  document.getElementById('geq-ed-reset').addEventListener('click', () => writeParam(gameEqBandDefs[selectedGameBandIdx].gain, 0));

  // 14-Band 直列モード一発ON（Game FX Master + Game 10-Band EQ + Monitor 4-Band EQ）
  document.getElementById('btn-14band-on').addEventListener('click', async () => {
    const batch = [
      { address: 157, userValue: 1 },
      { address: 213, userValue: 1 },
      { address: 238, userValue: 1 },
    ];
    await window.zg01.setParamsBatch(batch);
    batch.forEach((x) => notifyBindings(x.address, 1));
    showToast('⚡ 14-Band ゼロ遅延直列EQ（Game 10-Band + Monitor 4-Band）をONにしました！');
  });

  document.getElementById('btn-game-eq-flat').addEventListener('click', async () => {
    const batch = gameEqBandDefs.map((b) => ({ address: b.gain, userValue: 0 }));
    await window.zg01.setParamsBatch(batch);
    batch.forEach((x) => notifyBindings(x.address, 0));
    showToast('Game 10-Band EQ flattened to 0.0 dB');
  });

  // =========================================================================
  // TAB 4: VOICE FX ワンクリック・ボイチェンプリセット ＆ バリエーション ＆ 詳細コントロール
  // =========================================================================
  const makeTone = (on, loDb = 0, mdDb = 0, hiDb = 0) => [
    { address: 76, userValue: on ? 1 : 0 },
    { address: 77, userValue: 1 }, { address: 78, userValue: 1 }, { address: 79, userValue: Math.round(hiDb * 10) },
    { address: 82, userValue: 1 }, { address: 83, userValue: Math.round(mdDb * 10) },
    { address: 86, userValue: 1 }, { address: 87, userValue: 1 }, { address: 88, userValue: Math.round(loDb * 10) },
  ];

  const makeHarmonyVariant = (id, name, sub, { trn, fmt, corr = 64, lvl = 127, wet = 0, revType = 0, revTime = 18, tone = null, radio = null }) => {
    const params = [
      { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
      { address: 47, userValue: 1 }, { address: 48, userValue: 0 },
      { address: 49, userValue: 64 + trn },
      { address: 50, userValue: 64 + fmt },
      { address: 51, userValue: lvl },
      { address: 52, userValue: corr },
      { address: 284, userValue: 45 }, // Harmony Out +4.5dB（変換時の音量低下を補償）
      { address: 59, userValue: radio ? 1 : 0 },
      { address: 66, userValue: wet > 0 ? 1 : 0 },
      { address: 67, userValue: Math.max(1, wet) },
      { address: 68, userValue: revType },
      { address: 69, userValue: revTime },
      ...makeTone(Boolean(tone), tone?.lo || 0, tone?.md || 0, tone?.hi || 0),
    ];
    if (radio) {
      params.push(
        { address: 60, userValue: 0 },
        { address: 61, userValue: radio.cut ?? 72 },
        { address: 62, userValue: radio.drv ?? 10 },
        { address: 63, userValue: radio.lpf ?? 48 },
      );
    }
    return { id, name, sub, params };
  };

  const voiceFxPresets = [
    {
      id: 'off',
      name: 'OFF（通常ボイス）',
      sub: '全Voice FXをバイパス',
      params: [
        { address: 44, userValue: 0 },
        { address: 45, userValue: 0 },
        { address: 47, userValue: 0 },
        { address: 59, userValue: 0 },
        { address: 66, userValue: 0 },
        { address: 76, userValue: 0 },
      ],
      variants: [],
    },
    {
      id: 'm2f-natural',
      name: '男子 → 女子（自然め）',
      sub: '6タイプから声質・音程を選択',
      defaultVariant: 'm2f-b',
      variants: [
        makeHarmonyVariant('m2f-a', 'A: ちょい高め（違和感最小）', '音程+4 / 声質+14 / こもり除去', { trn: 4, fmt: 14, corr: 56, wet: 10, tone: { lo: -4, md: 0, hi: 2.5 } }),
        makeHarmonyVariant('m2f-b', 'B: 標準バランス（おすすめ）', '音程+6 / 声質+18 / クリアEQ', { trn: 6, fmt: 18, corr: 64, wet: 14, tone: { lo: -6, md: 1, hi: 3.5 } }),
        makeHarmonyVariant('m2f-c', 'C: フォルマント重視（低音話し向け）', '音程+4 / 声質+26 / ローカット強', { trn: 4, fmt: 26, corr: 64, wet: 14, tone: { lo: -8, md: 1.5, hi: 4 } }),
        makeHarmonyVariant('m2f-d', 'D: ピッチ高め（お姉さん系）', '音程+8 / 声質+20 / ハイ強め', { trn: 8, fmt: 20, corr: 64, wet: 16, tone: { lo: -6, md: 0, hi: 4.5 } }),
        makeHarmonyVariant('m2f-e', 'E: ウィスパー＆エア感', '音程+6 / 声質+22 / リバーブ薄め', { trn: 6, fmt: 22, corr: 58, wet: 24, revTime: 22, tone: { lo: -7, md: -1, hi: 5 } }),
        makeHarmonyVariant('m2f-f', 'F: ケロケロ強め（加工感あり）', '音程+7 / 声質+24 / 補正92', { trn: 7, fmt: 24, corr: 92, wet: 18, tone: { lo: -5, md: 1, hi: 3 } }),
      ],
    },
    {
      id: 'm2f-kawaii',
      name: '男子 → 高音カワボ',
      sub: '5タイプ（控えめ〜超高音）',
      defaultVariant: 'kaw-b',
      variants: [
        makeHarmonyVariant('kaw-a', 'A: 控えめアニメ声', '音程+8 / 声質+24 / 自然寄り', { trn: 8, fmt: 24, corr: 64, wet: 14, tone: { lo: -6, md: 1, hi: 3.5 } }),
        makeHarmonyVariant('kaw-b', 'B: 王道カワボ（おすすめ）', '音程+10 / 声質+30 / キラキラEQ', { trn: 10, fmt: 30, corr: 68, wet: 18, tone: { lo: -8, md: 1.5, hi: 4.5 } }),
        makeHarmonyVariant('kaw-c', 'C: 声質全振り（破綻しにくい）', '音程+7 / 声質+38 / ローカット強', { trn: 7, fmt: 38, corr: 66, wet: 16, tone: { lo: -9, md: 1, hi: 4 } }),
        makeHarmonyVariant('kaw-d', 'D: 超高音マスコット系', '音程+12 / 声質+36 / 明るめ', { trn: 12, fmt: 36, corr: 72, wet: 20, tone: { lo: -9, md: 2, hi: 5 } }),
        makeHarmonyVariant('kaw-e', 'E: ケロケロアイドル風', '音程+10 / 声質+32 / 補正96', { trn: 10, fmt: 32, corr: 96, wet: 22, tone: { lo: -7, md: 1, hi: 4 } }),
      ],
    },
    {
      id: 'f2m-deep',
      name: '低音イケボ（福山風あり）',
      sub: '6タイプ（爽やか〜福山風〜魔王系）',
      defaultVariant: 'f2m-b',
      variants: [
        makeHarmonyVariant('f2m-a', 'A: ちょい低め（爽やか系）', '音程-4 / 声質-12 / ナチュラル', { trn: -4, fmt: -12, corr: 60, wet: 8, tone: { lo: 2, md: 0, hi: 1 } }),
        makeHarmonyVariant('f2m-b', 'B: 標準イケボ（おすすめ）', '音程-6 / 声質-18 / 太さ強調', { trn: -6, fmt: -18, corr: 64, wet: 10, tone: { lo: 4, md: -1, hi: 1 } }),
        makeHarmonyVariant('f2m-c', 'C: 福山雅治風（艶・低音ラジオ）', '音程-3 / 声質-12 / 暖か低音+艶ハイ+薄ルーム', { trn: -3, fmt: -12, corr: 48, wet: 14, revType: 1, revTime: 16, tone: { lo: 4.5, md: -1.5, hi: 2.0 } }),
        makeHarmonyVariant('f2m-d', 'D: 渋めダンディ', '音程-8 / 声質-24 / 低音+5.5dB', { trn: -8, fmt: -24, corr: 64, wet: 14, tone: { lo: 5.5, md: -2, hi: 0 } }),
        makeHarmonyVariant('f2m-e', 'E: 超重低音・魔王系', '音程-12 / 声質-34 / リバーブ深め', { trn: -12, fmt: -34, corr: 70, wet: 34, revTime: 30, tone: { lo: 7, md: -2, hi: -1 } }),
        makeHarmonyVariant('f2m-f', 'F: 無線渋ボイス（映画風）', '音程-7 / 声質-20 + Radio', { trn: -7, fmt: -20, corr: 64, wet: 8, radio: { cut: 68, drv: 11, lpf: 48 } }),
      ],
    },
    {
      id: 'ymo-vocoder',
      name: 'テクノ / YMOボコーダー風',
      sub: '5タイプ（薄め〜厚め和音）',
      defaultVariant: 'ymo-b',
      variants: [
        {
          id: 'ymo-a', name: 'A: 薄めダブリング', sub: '原音+微デチューン（聞きやすい）',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 64 }, { address: 54, userValue: 74 }, { address: 55, userValue: 110 },
            { address: 56, userValue: 64 }, { address: 57, userValue: 54 }, { address: 58, userValue: 95 },
            { address: 59, userValue: 0 }, { address: 66, userValue: 1 }, { address: 67, userValue: 18 }, { address: 68, userValue: 0 }, { address: 69, userValue: 16 },
            ...makeTone(false),
          ],
        },
        {
          id: 'ymo-b', name: 'B: 王道5度和音（おすすめ）', sub: '+7半音 + 軽めRadio + Reverb',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 64 }, { address: 54, userValue: 76 }, { address: 55, userValue: 118 },
            { address: 56, userValue: 71 }, { address: 57, userValue: 64 }, { address: 58, userValue: 96 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 }, { address: 61, userValue: 70 }, { address: 62, userValue: 10 }, { address: 63, userValue: 49 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 26 }, { address: 68, userValue: 0 }, { address: 69, userValue: 20 },
            ...makeTone(false),
          ],
        },
        {
          id: 'ymo-c', name: 'C: オクターブ厚めシンセ', sub: '-12半音 + +7半音',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 52 }, { address: 54, userValue: 64 }, { address: 55, userValue: 105 },
            { address: 56, userValue: 71 }, { address: 57, userValue: 64 }, { address: 58, userValue: 100 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 }, { address: 61, userValue: 74 }, { address: 62, userValue: 12 }, { address: 63, userValue: 47 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 30 }, { address: 68, userValue: 0 }, { address: 69, userValue: 22 },
            ...makeTone(false),
          ],
        },
        {
          id: 'ymo-d', name: 'D: レトロ無線ボコーダー', sub: 'Radio強め・帯域狭め',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 64 }, { address: 54, userValue: 72 }, { address: 55, userValue: 118 },
            { address: 56, userValue: 71 }, { address: 57, userValue: 64 }, { address: 58, userValue: 92 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 }, { address: 61, userValue: 82 }, { address: 62, userValue: 16 }, { address: 63, userValue: 43 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 18 }, { address: 68, userValue: 0 }, { address: 69, userValue: 14 },
            ...makeTone(false),
          ],
        },
        {
          id: 'ymo-e', name: 'E: 宇宙シンセ（深め空間）', sub: '+7 / +12 和音 + 深めリバーブ',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 71 }, { address: 54, userValue: 68 }, { address: 55, userValue: 100 },
            { address: 56, userValue: 76 }, { address: 57, userValue: 60 }, { address: 58, userValue: 90 },
            { address: 59, userValue: 0 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 52 }, { address: 68, userValue: 0 }, { address: 69, userValue: 36 },
            ...makeTone(false),
          ],
        },
      ],
    },
    {
      id: 'kraftwerk',
      name: 'クラフトワーク風 Robot',
      sub: '5タイプ（軽め〜機械強め）',
      defaultVariant: 'rob-b',
      variants: [
        {
          id: 'rob-a', name: 'A: 軽めアンドロイド', sub: '聞き取りやすい浅めTremolo',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 62 }, { address: 54, userValue: 64 }, { address: 55, userValue: 112 },
            { address: 56, userValue: 64 }, { address: 57, userValue: 64 }, { address: 58, userValue: 70 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 1 }, { address: 64, userValue: 108 }, { address: 65, userValue: 55 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 14 }, { address: 68, userValue: 1 }, { address: 69, userValue: 10 },
            ...makeTone(false),
          ],
        },
        {
          id: 'rob-b', name: 'B: 王道Robot（おすすめ）', sub: '低音2ボイス + 高速Tremolo',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 59 }, { address: 54, userValue: 64 }, { address: 55, userValue: 120 },
            { address: 56, userValue: 52 }, { address: 57, userValue: 64 }, { address: 58, userValue: 92 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 1 }, { address: 64, userValue: 122 }, { address: 65, userValue: 95 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 16 }, { address: 68, userValue: 1 }, { address: 69, userValue: 12 },
            ...makeTone(false),
          ],
        },
        {
          id: 'rob-c', name: 'C: 超高速リングモジュ風', sub: 'Tremolo 127 / Depth 120',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 64 }, { address: 54, userValue: 64 }, { address: 55, userValue: 120 },
            { address: 56, userValue: 57 }, { address: 57, userValue: 64 }, { address: 58, userValue: 95 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 1 }, { address: 64, userValue: 127 }, { address: 65, userValue: 120 },
            { address: 66, userValue: 0 }, ...makeTone(false),
          ],
        },
        {
          id: 'rob-d', name: 'D: 巨大メカ重低音', sub: '-7 / -12半音 + 深めルーム',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 57 }, { address: 54, userValue: 64 }, { address: 55, userValue: 120 },
            { address: 56, userValue: 52 }, { address: 57, userValue: 64 }, { address: 58, userValue: 110 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 1 }, { address: 64, userValue: 118 }, { address: 65, userValue: 85 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 26 }, { address: 68, userValue: 1 }, { address: 69, userValue: 20 },
            ...makeTone(true, 4, 0, -2),
          ],
        },
        {
          id: 'rob-e', name: 'E: 高音ドロイド', sub: '+5 / +12半音 + 高速Tremolo',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 },
            { address: 47, userValue: 1 }, { address: 48, userValue: 1 },
            { address: 53, userValue: 69 }, { address: 54, userValue: 64 }, { address: 55, userValue: 115 },
            { address: 56, userValue: 76 }, { address: 57, userValue: 64 }, { address: 58, userValue: 85 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 1 }, { address: 64, userValue: 124 }, { address: 65, userValue: 90 },
            { address: 66, userValue: 0 }, ...makeTone(false),
          ],
        },
      ],
    },
    {
      id: 'radio',
      name: '無線 / ラジオボイス',
      sub: '5タイプ（電話〜メガホン）',
      defaultVariant: 'rad-b',
      variants: [
        {
          id: 'rad-a', name: 'A: クリア電話（聞きやすい）', sub: 'Cutoff 68 / Drive 6 / LPF 50',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 },
            { address: 61, userValue: 68 }, { address: 62, userValue: 6 }, { address: 63, userValue: 50 },
            { address: 66, userValue: 0 }, ...makeTone(false),
          ],
        },
        {
          id: 'rad-b', name: 'B: 王道トランシーバー', sub: 'Cutoff 78 / Drive 14 / LPF 44',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 },
            { address: 61, userValue: 78 }, { address: 62, userValue: 14 }, { address: 63, userValue: 44 },
            { address: 66, userValue: 0 }, ...makeTone(false),
          ],
        },
        {
          id: 'rad-c', name: 'C: 航空無線（細め・高域寄り）', sub: 'Cutoff 90 / Drive 12 / LPF 46',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 },
            { address: 61, userValue: 90 }, { address: 62, userValue: 12 }, { address: 63, userValue: 46 },
            { address: 66, userValue: 0 }, ...makeTone(false),
          ],
        },
        {
          id: 'rad-d', name: 'D: 昔のAMラジオ', sub: 'Cutoff 74 / Drive 10 / LPF 38',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 },
            { address: 61, userValue: 74 }, { address: 62, userValue: 10 }, { address: 63, userValue: 38 },
            { address: 66, userValue: 0 }, ...makeTone(false),
          ],
        },
        {
          id: 'rad-e', name: 'E: 拡声器 / メガホン歪み', sub: 'Cutoff 84 / Drive 22 / LPF 45',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 },
            { address: 59, userValue: 1 }, { address: 60, userValue: 0 },
            { address: 61, userValue: 84 }, { address: 62, userValue: 22 }, { address: 63, userValue: 45 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 18 }, { address: 68, userValue: 1 }, { address: 69, userValue: 14 },
            ...makeTone(false),
          ],
        },
      ],
    },
    {
      id: 'hall-reverb',
      name: 'カラオケ / ホールリバーブ',
      sub: '5タイプ（部屋鳴り〜大聖堂）',
      defaultVariant: 'rev-c',
      variants: [
        {
          id: 'rev-a', name: 'A: うっすら部屋鳴り', sub: 'Room / Wet 22 / Time 14',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 }, { address: 59, userValue: 0 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 22 }, { address: 68, userValue: 1 }, { address: 69, userValue: 14 }, { address: 70, userValue: 10 },
            ...makeTone(false),
          ],
        },
        {
          id: 'rev-b', name: 'B: ライブハウス', sub: 'Stage / Wet 42 / Time 24',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 }, { address: 59, userValue: 0 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 42 }, { address: 68, userValue: 2 }, { address: 69, userValue: 24 }, { address: 70, userValue: 16 },
            ...makeTone(false),
          ],
        },
        {
          id: 'rev-c', name: 'C: 王道カラオケホール', sub: 'Hall / Wet 58 / Time 32',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 }, { address: 59, userValue: 0 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 58 }, { address: 68, userValue: 0 }, { address: 69, userValue: 32 }, { address: 70, userValue: 20 },
            ...makeTone(false),
          ],
        },
        {
          id: 'rev-d', name: 'D: 大聖堂（超深め）', sub: 'Hall / Wet 84 / Time 48',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 }, { address: 59, userValue: 0 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 84 }, { address: 68, userValue: 0 }, { address: 69, userValue: 48 }, { address: 70, userValue: 28 },
            ...makeTone(false),
          ],
        },
        {
          id: 'rev-e', name: 'E: お風呂場（ショート残響強）', sub: 'Plate / Wet 72 / Time 20',
          params: [
            { address: 44, userValue: 1 }, { address: 277, userValue: 1 }, { address: 47, userValue: 0 }, { address: 59, userValue: 0 },
            { address: 66, userValue: 1 }, { address: 67, userValue: 72 }, { address: 68, userValue: 3 }, { address: 69, userValue: 20 }, { address: 70, userValue: 8 },
            ...makeTone(false),
          ],
        },
      ],
    },
  ];

  const vfxGrid = document.getElementById('vfx-preset-grid');
  const vfxVariantsBox = document.getElementById('vfx-variants-box');
  const vfxVariantsTitle = document.getElementById('vfx-variants-title');
  const vfxVariantGrid = document.getElementById('vfx-variant-grid');
  const vfxLiveReadout = document.getElementById('vfx-live-readout');

  function updateVfxLiveReadout() {
    if (!vfxLiveReadout) return;
    const trn = (Number(values[49] ?? 64) - 64);
    const fmt = (Number(values[50] ?? 64) - 64);
    const corr = Number(values[52] ?? 64);
    const wet = values[66] ? Number(values[67] ?? 0) : 0;
    const sign = (n) => (n > 0 ? `+${n}` : `${n}`);
    vfxLiveReadout.textContent = `Trn: ${sign(trn)} / Fmt: ${sign(fmt)} / Corr: ${corr} / Wet: ${wet}`;
  }
  [49, 50, 52, 66, 67].forEach((a) => bindAddress(a, updateVfxLiveReadout));

  async function applyVfxBatch(params, toastMsg) {
    const res = await window.zg01.setParamsBatch(params);
    if (res && res.updates) {
      Object.entries(res.updates).forEach(([a, v]) => notifyBindings(Number(a), v));
    }
    updateVfxLiveReadout();
    if (toastMsg) showToast(toastMsg);
  }

  function renderVfxVariants(preset, activeVariantId) {
    if (!preset.variants || preset.variants.length === 0) {
      vfxVariantsBox.classList.add('hidden');
      return;
    }
    vfxVariantsBox.classList.remove('hidden');
    vfxVariantsTitle.textContent = `${preset.name} — バリエーション選択（クリックで即切替）`;
    vfxVariantGrid.innerHTML = '';
    preset.variants.forEach((v) => {
      const vb = document.createElement('button');
      vb.className = `vfx-variant-btn${v.id === activeVariantId ? ' active' : ''}`;
      vb.innerHTML = `<span class="vfx-var-name">${v.name}</span><span class="vfx-var-sub">${v.sub}</span>`;
      vb.addEventListener('click', async () => {
        await applyVfxBatch(v.params, `Voice FX: 「${preset.name} / ${v.name}」を適用`);
        vfxVariantGrid.querySelectorAll('.vfx-variant-btn').forEach((b) => b.classList.remove('active'));
        vb.classList.add('active');
      });
      vfxVariantGrid.appendChild(vb);
    });
  }

  voiceFxPresets.forEach((vp) => {
    const btn = document.createElement('button');
    btn.className = 'vfx-preset-btn';
    btn.innerHTML = `<span class="vfx-preset-name">${vp.name}</span><span class="vfx-preset-sub">${vp.sub}</span>`;
    btn.addEventListener('click', async () => {
      vfxGrid.querySelectorAll('.vfx-preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (vp.variants && vp.variants.length > 0) {
        const defVar = vp.variants.find((x) => x.id === vp.defaultVariant) || vp.variants[0];
        renderVfxVariants(vp, defVar.id);
        await applyVfxBatch(defVar.params, `Voice FX: 「${vp.name} (${defVar.name})」を適用`);
      } else {
        renderVfxVariants(vp, null);
        await applyVfxBatch(vp.params, `Voice FX: 「${vp.name}」を適用`);
      }
    });
    vfxGrid.appendChild(btn);
  });

  // 要素別クイック微調整パッド（音程 / 声質 / 補正 / Voice Tone EQ / リバーブ）
  const vfxTweakRows = document.getElementById('vfx-tweak-rows');
  if (vfxTweakRows) {
    const addTweakRow = (label, chips) => {
      const row = document.createElement('div');
      row.className = 'vfx-tweak-row';
      const lbl = document.createElement('span');
      lbl.className = 'vfx-tweak-label';
      lbl.textContent = label;
      const wrap = document.createElement('div');
      wrap.className = 'vfx-tweak-chips';
      chips.forEach((ch) => {
        const b = document.createElement('button');
        b.className = 'btn-mini vfx-chip-btn';
        b.textContent = ch.label;
        b.addEventListener('click', ch.onClick);
        wrap.appendChild(b);
      });
      row.append(lbl, wrap);
      vfxTweakRows.appendChild(row);
    };

    const stepParam = (addr, delta, min, max, label) => async () => {
      const cur = Number(values[addr] ?? 64);
      const next = Math.max(min, Math.min(max, cur + delta));
      await writeParam(addr, next);
      showToast(`${label}: ${next - 64 > 0 ? '+' : ''}${next - 64} (raw ${next})`);
    };

    addTweakRow('音程 (Transpose)', [
      { label: '-4', onClick: stepParam(49, -4, 28, 100, 'Transpose') },
      { label: '-2', onClick: stepParam(49, -2, 28, 100, 'Transpose') },
      { label: '-1', onClick: stepParam(49, -1, 28, 100, 'Transpose') },
      { label: '±0', onClick: () => writeParam(49, 64) },
      { label: '+1', onClick: stepParam(49, 1, 28, 100, 'Transpose') },
      { label: '+2', onClick: stepParam(49, 2, 28, 100, 'Transpose') },
      { label: '+4', onClick: stepParam(49, 4, 28, 100, 'Transpose') },
    ]);

    addTweakRow('声質 (Formant)', [
      { label: '-10', onClick: stepParam(50, -10, 2, 126, 'Formant') },
      { label: '-5', onClick: stepParam(50, -5, 2, 126, 'Formant') },
      { label: '-2', onClick: stepParam(50, -2, 2, 126, 'Formant') },
      { label: '±0', onClick: () => writeParam(50, 64) },
      { label: '+2', onClick: stepParam(50, 2, 2, 126, 'Formant') },
      { label: '+5', onClick: stepParam(50, 5, 2, 126, 'Formant') },
      { label: '+10', onClick: stepParam(50, 10, 2, 126, 'Formant') },
    ]);

    addTweakRow('補正 / ケロケロ', [
      { label: '0 自然', onClick: () => writeParam(52, 0) },
      { label: '40 弱', onClick: () => writeParam(52, 40) },
      { label: '64 標準', onClick: () => writeParam(52, 64) },
      { label: '85 強', onClick: () => writeParam(52, 85) },
      { label: '100 最大', onClick: () => writeParam(52, 100) },
    ]);

    addTweakRow('声の抜け EQ', [
      { label: 'OFF', onClick: () => applyVfxBatch(makeTone(false), 'Voice Tone EQ: OFF') },
      { label: 'こもり除去', onClick: () => applyVfxBatch(makeTone(true, -5, 0, 2.5), 'Voice Tone: こもり除去') },
      { label: '女性声キラキラ', onClick: () => applyVfxBatch(makeTone(true, -8, 1.5, 4.5), 'Voice Tone: 女性声キラキラ') },
      { label: '男性声太め', onClick: () => applyVfxBatch(makeTone(true, 4.5, -1, 1), 'Voice Tone: 男性声太め') },
      { label: '通話クリア', onClick: () => applyVfxBatch(makeTone(true, -6, 3, 2), 'Voice Tone: 通話クリア') },
    ]);

    addTweakRow('リバーブ量', [
      { label: 'OFF', onClick: () => applyVfxBatch([{ address: 66, userValue: 0 }], 'Reverb: OFF') },
      { label: '12 うっすら', onClick: () => applyVfxBatch([{ address: 66, userValue: 1 }, { address: 67, userValue: 12 }], 'Reverb Wet: 12') },
      { label: '24 自然', onClick: () => applyVfxBatch([{ address: 66, userValue: 1 }, { address: 67, userValue: 24 }], 'Reverb Wet: 24') },
      { label: '42 広め', onClick: () => applyVfxBatch([{ address: 66, userValue: 1 }, { address: 67, userValue: 42 }], 'Reverb Wet: 42') },
      { label: '68 深い', onClick: () => applyVfxBatch([{ address: 66, userValue: 1 }, { address: 67, userValue: 68 }], 'Reverb Wet: 68') },
    ]);
  }

  // =========================================================================
  // GPU AI ボイチェンモード（RTX / w-okada VCClient / Beatrice / RVC 連携）
  // =========================================================================
  const gpuVcPanel = document.getElementById('gpu-vc-panel');
  const zgDspVfxContainer = document.getElementById('zg-dsp-vfx-container');
  const chkGpuAutoBypass = document.getElementById('chk-gpu-autobypass');
  const gpuUrlInput = document.getElementById('gpu-vc-url');
  const gpuExeLabel = document.getElementById('gpu-vc-exe-label');
  const gpuSlotsEl = document.getElementById('gpu-vc-slots');
  const btnGpuPassThrough = document.getElementById('btn-gpu-vc-passthrough');
  const gpuSliderTran = document.getElementById('gpu-slider-tran');
  const gpuValTran = document.getElementById('gpu-val-tran');
  const gpuSliderFmt = document.getElementById('gpu-slider-fmt');
  const gpuValFmt = document.getElementById('gpu-val-fmt');
  const gpuSelChunk = document.getElementById('gpu-sel-chunk');
  const gpuSliderOutGain = document.getElementById('gpu-slider-outgain');
  const gpuValOutGain = document.getElementById('gpu-val-outgain');

  let gpuVcPassThrough = false;
  let gpuVcActiveSlot = 0;

  async function refreshGpuEnv() {
    if (!window.zg01?.gpuVc) return;
    const env = await window.zg01.gpuVc.detectEnv();
    const dotHw = document.getElementById('gpu-dot-hw');
    const nameEl = document.getElementById('gpu-env-name');
    if (env.gpu?.found) {
      dotHw.classList.add('online');
      nameEl.textContent = `${env.gpu.name}${env.gpu.vram ? ` (${env.gpu.vram})` : ''}`;
    } else {
      dotHw.classList.remove('online');
      nameEl.textContent = env.gpu?.name || 'NVIDIA GPU 未検出';
    }

    const dotCable = document.getElementById('gpu-dot-cable');
    const cableEl = document.getElementById('gpu-env-cable');
    if (env.virtualAudio?.found) {
      dotCable.classList.add('online');
      cableEl.textContent = env.virtualAudio.devices[0];
    } else {
      dotCable.classList.remove('online');
      cableEl.textContent = '未検出（VB-Cable 推奨）';
    }
  }

  function renderGpuSlots(slots, activeIdx) {
    gpuSlotsEl.innerHTML = '';
    if (!slots || slots.length === 0) {
      gpuSlotsEl.innerHTML = '<div class="gpu-slots-empty">AI モデルスロットが見つかりません。VCClient 側で Beatrice / RVC モデルを読み込んでから「サーバー接続 / 更新」を押してください。</div>';
      return;
    }
    slots.forEach((s) => {
      const idx = Number(s.slotIndex ?? 0);
      const btn = document.createElement('button');
      btn.className = `gpu-slot-card${idx === activeIdx ? ' active' : ''}`;
      const modelTitle = s.name || s.modelFile || `Slot ${idx}`;
      const engineType = s.voiceChangerType || 'AI';
      btn.innerHTML = `<span class="gpu-slot-idx">#${idx}</span><span class="gpu-slot-name">${escapeHtml(modelTitle)}</span><span class="gpu-slot-type">${escapeHtml(engineType)}</span>`;
      btn.addEventListener('click', async () => {
        const r = await window.zg01.gpuVc.updateSetting('modelSlotIndex', idx);
        if (r.ok) {
          gpuVcActiveSlot = idx;
          gpuSlotsEl.querySelectorAll('.gpu-slot-card').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          showToast(`GPU AI 声モデル: [${idx}] ${modelTitle} に切替`);
        } else {
          showToast(`切替エラー: ${r.error}`);
        }
      });
      gpuSlotsEl.appendChild(btn);
    });
  }

  function updatePassThroughBtn() {
    if (!btnGpuPassThrough) return;
    btnGpuPassThrough.classList.toggle('btn-primary', !gpuVcPassThrough);
    btnGpuPassThrough.classList.toggle('btn-danger-toggle', gpuVcPassThrough);
    btnGpuPassThrough.classList.toggle('active', gpuVcPassThrough);
    btnGpuPassThrough.textContent = gpuVcPassThrough
      ? 'AI 変換: バイパス中（素の声）— クリックで再開'
      : 'AI 変換: ON（クリックで素声バイパス）';
  }

  async function refreshGpuServerInfo(silent = false) {
    if (!window.zg01?.gpuVc) return;
    const url = gpuUrlInput.value.trim() || 'http://127.0.0.1:18888';
    await window.zg01.gpuVc.saveConfig({ serverUrl: url });
    const res = await window.zg01.gpuVc.getInfo();
    const dotSrv = document.getElementById('gpu-dot-srv');
    const srvEl = document.getElementById('gpu-env-srv');

    if (res.ok && res.online) {
      dotSrv.classList.add('online');
      const info = res.info || {};
      srvEl.textContent = `ONLINE (${info.voiceChangerType || 'VCClient'})`;
      gpuVcActiveSlot = Number(info.modelSlotIndex ?? 0);
      gpuVcPassThrough = Boolean(info.passThrough);
      updatePassThroughBtn();
      renderGpuSlots(res.slots, gpuVcActiveSlot);

      if (info.tran !== undefined) {
        gpuSliderTran.value = Number(info.tran);
        gpuValTran.textContent = `${Number(info.tran) > 0 ? '+' : ''}${info.tran} st`;
      }
      if (info.formantShift !== undefined) {
        const f = Number(info.formantShift);
        gpuSliderFmt.value = Math.round(f * 10);
        gpuValFmt.textContent = f.toFixed(1);
      }
      if (info.serverReadChunkSize !== undefined) {
        gpuSelChunk.value = String(info.serverReadChunkSize);
      }
      if (info.outputAudioGain !== undefined) {
        const g = Number(info.outputAudioGain);
        gpuSliderOutGain.value = Math.round(g * 100);
        gpuValOutGain.textContent = `${g.toFixed(2)}x`;
      }
      if (!silent) showToast(`GPU AI サーバーに接続しました（モデル ${res.slots.length} 件）`);
    } else {
      dotSrv.classList.remove('online');
      srvEl.textContent = 'OFFLINE（未起動）';
      if (!silent) showToast(`GPU AI サーバー未接続: ${res.error || '起動を確認してください'}`);
    }
  }

  const softVcPanel = document.getElementById('soft-vc-panel');
  const softVc = window.SoftVoiceChangerEngine ? new window.SoftVoiceChangerEngine() : null;
  const softVcInSel = document.getElementById('soft-vc-in-sel');
  const softVcOutSel = document.getElementById('soft-vc-out-sel');
  const softVcMonSel = document.getElementById('soft-vc-mon-sel');
  const btnSoftVcToggle = document.getElementById('btn-soft-vc-toggle');
  const softVcMonChk = document.getElementById('soft-vc-monitor-chk');
  const softVcMeterBar = document.getElementById('soft-vc-meter-bar');
  const softVcPresetGrid = document.getElementById('soft-vc-preset-grid');

  const softSliders = {
    pitch: { el: document.getElementById('soft-sl-pitch'), val: document.getElementById('soft-val-pitch'), fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} st`, scale: 10 },
    formant: { el: document.getElementById('soft-sl-formant'), val: document.getElementById('soft-val-formant'), fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`, scale: 100 },
    breath: { el: document.getElementById('soft-sl-breath'), val: document.getElementById('soft-val-breath'), fmt: (v) => `${Math.round(v * 100)}%`, scale: 100 },
    warmth: { el: document.getElementById('soft-sl-warmth'), val: document.getElementById('soft-val-warmth'), fmt: (v) => `${Math.round(v * 100)}%`, scale: 100 },
    reverb: { el: document.getElementById('soft-sl-reverb'), val: document.getElementById('soft-val-reverb'), fmt: (v) => `${Math.round(v * 100)}%`, scale: 100 },
    gain: { el: document.getElementById('soft-sl-gain'), val: document.getElementById('soft-val-gain'), fmt: (v) => `${v.toFixed(2)}x`, scale: 100 },
  };

  function syncSoftVcSlidersFromEngine() {
    if (!softVc) return;
    for (const [k, cfg] of Object.entries(softSliders)) {
      if (!cfg.el || !cfg.val) continue;
      const v = Number(softVc.params[k] ?? 0);
      cfg.el.value = Math.round(v * cfg.scale);
      cfg.val.textContent = cfg.fmt(v);
    }
  }

  async function populateSoftVcDevices() {
    if (!softVc || !softVcInSel) return;
    const { inputs, outputs } = await softVc.listAudioDevices();
    const fill = (sel, list, preferredRegex) => {
      const realList = list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
      const targetList = realList.length > 0 ? realList : list;
      const prev = sel.value;
      sel.innerHTML = '';
      targetList.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `${d.kind} (${d.deviceId.slice(0, 6)})`;
        sel.appendChild(opt);
      });
      if (prev && targetList.some((d) => d.deviceId === prev)) {
        sel.value = prev;
      } else {
        const match = targetList.find((d) => preferredRegex.test(d.label || ''));
        if (match) sel.value = match.deviceId;
      }
    };
    fill(softVcInSel, inputs, /^voice.*zg0/i);
    if (!/voice.*zg0/i.test(softVcInSel.options[softVcInSel.selectedIndex]?.textContent || '')) {
      const m2 = inputs.find((d) => /voice.*yamaha|voice.*zg/i.test(d.label || '') && !/streaming/i.test(d.label || ''));
      if (m2) softVcInSel.value = m2.deviceId;
    }
    fill(softVcOutSel, outputs, /cable input/i);
    if (!/cable input/i.test(softVcOutSel.options[softVcOutSel.selectedIndex]?.textContent || '')) {
      const mOut = outputs.find((d) => /vb-audio/i.test(d.label || '') && !/16ch/i.test(d.label || ''));
      if (mOut) softVcOutSel.value = mOut.deviceId;
    }
    fill(softVcMonSel, outputs, /スピーカー.*zg0|speakers.*zg0|yamaha zg/i);
    softVc.setParams({
      inputDeviceId: softVcInSel.value,
      outputDeviceId: softVcOutSel.value,
      monitorDeviceId: softVcMonSel.value,
    });
  }

  if (softVc) {
    softVc.onMeter = (pct) => {
      if (softVcMeterBar) softVcMeterBar.style.width = `${pct}%`;
    };

    const softVcStatusBadge = document.getElementById('soft-vc-status-badge');
    const updateSoftVcUiState = () => {
      const running = Boolean(softVc && softVc.running && !softVc.testingLoop);
      if (btnSoftVcToggle) {
        btnSoftVcToggle.textContent = running ? 'ソフトボイチェン STOP' : 'ソフトボイチェン START';
        btnSoftVcToggle.classList.toggle('btn-danger-toggle', running);
        btnSoftVcToggle.classList.toggle('active', running);
        btnSoftVcToggle.classList.toggle('btn-primary', !running);
      }
      if (softVcStatusBadge) {
        if (softVc && softVc.testingLoop) {
          softVcStatusBadge.textContent = '● 3秒テストループ再生中';
          softVcStatusBadge.style.color = '#f59e0b';
        } else if (running) {
          const outName = softVcOutSel?.options[softVcOutSel.selectedIndex]?.textContent || '出力先';
          softVcStatusBadge.textContent = `● 稼働中 → ${outName.split('(')[0].trim()}`;
          softVcStatusBadge.style.color = '#34d399';
        } else {
          softVcStatusBadge.textContent = '停止中（プリセット選択で自動START）';
          softVcStatusBadge.style.color = '';
        }
      }
    };

    async function ensureSoftVcStarted() {
      if (!softVc || (softVc.running && !softVc.testingLoop)) return true;
      if (!softVcInSel.options.length) await populateSoftVcDevices();
      softVc.setParams({
        inputDeviceId: softVcInSel.value,
        outputDeviceId: softVcOutSel.value,
        monitorDeviceId: softVcMonSel.value,
        monitorEnabled: softVcMonChk ? softVcMonChk.checked : false,
      });
      await softVc.start();
      updateSoftVcUiState();
      return true;
    }

    (window.SOFT_VC_PRESETS || []).forEach((pr, idx) => {
      const b = document.createElement('button');
      b.className = `vfx-variant-btn${idx === 0 ? ' active' : ''}`;
      b.dataset.softPreset = pr.id;
      b.innerHTML = `<span class="vfx-var-name">${pr.name}</span><span class="vfx-var-sub">${pr.sub}</span>`;
      b.addEventListener('click', async () => {
        softVc.setParams({ bypass: false, ...pr.params });
        syncSoftVcSlidersFromEngine();
        softVcPresetGrid.querySelectorAll('.vfx-variant-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        // 停止中にプリセットを選んだら自動で START（押し忘れ防止！）
        if (!softVc.running && pr.id !== 'clean-bypass') {
          try {
            await ensureSoftVcStarted();
            showToast(`内蔵ボイチェン自動START: 「${pr.name}」`);
            return;
          } catch (e) {
            showToast(`自動開始エラー: ${e.message}`);
            return;
          }
        }
        showToast(`内蔵ボイチェン: 「${pr.name}」を適用`);
      });
      softVcPresetGrid?.appendChild(b);
    });

    for (const [k, cfg] of Object.entries(softSliders)) {
      cfg.el?.addEventListener('input', () => {
        const v = Number(cfg.el.value) / cfg.scale;
        cfg.val.textContent = cfg.fmt(v);
        softVc.setParams({ [k]: v, bypass: false });
      });
    }

    softVcMonChk?.addEventListener('change', () => {
      softVc.setParams({ monitorEnabled: softVcMonChk.checked });
    });
    softVcInSel?.addEventListener('change', async () => {
      softVc.setParams({ inputDeviceId: softVcInSel.value });
      if (softVc.running) {
        softVc.stop();
        await softVc.start();
      }
    });
    softVcOutSel?.addEventListener('change', () => softVc.setOutputDevice(softVcOutSel.value));
    softVcMonSel?.addEventListener('change', () => softVc.setMonitorDevice(softVcMonSel.value));
    document.getElementById('btn-soft-vc-rescan-dev')?.addEventListener('click', populateSoftVcDevices);

    const btnSoftVcTest = document.getElementById('btn-soft-vc-test');
    btnSoftVcTest?.addEventListener('click', async () => {
      if (softVc.running && softVc.testingLoop) {
        softVc.stop();
        btnSoftVcTest.textContent = '3秒録音テスト';
        btnSoftVcTest.classList.remove('active');
        showToast('テストループ再生を停止しました');
        return;
      }
      try {
        if (!softVcInSel.options.length) await populateSoftVcDevices();
        softVc.setParams({
          inputDeviceId: softVcInSel.value,
          outputDeviceId: softVcOutSel.value,
          monitorDeviceId: softVcMonSel.value,
        });
        btnSoftVcToggle.textContent = 'ソフトボイチェン START';
        btnSoftVcToggle.classList.remove('btn-danger-toggle', 'active');
        btnSoftVcToggle.classList.add('btn-primary');
        btnSoftVcTest.textContent = '録音中 (3秒)...';
        btnSoftVcTest.classList.add('active');
        showToast('3秒間マイクに向かって喋ってください！（録音後に変換ループ再生します）');
        await softVc.recordAndLoopTest(3000);
        btnSoftVcTest.textContent = 'テスト停止';
        showToast('変換ループ再生中！プリセットや Pitch / Formant を動かして音を確認できます');
      } catch (e) {
        btnSoftVcTest.textContent = '3秒録音テスト';
        btnSoftVcTest.classList.remove('active');
        showToast(`テスト録音エラー: ${e.message}`);
      }
    });

    btnSoftVcToggle?.addEventListener('click', async () => {
      if (softVc.running) {
        softVc.stop();
        if (btnSoftVcTest) {
          btnSoftVcTest.textContent = '3秒録音テスト';
          btnSoftVcTest.classList.remove('active');
        }
        updateSoftVcUiState();
        showToast('内蔵ソフトボイチェンを停止しました');
      } else {
        try {
          await ensureSoftVcStarted();
          showToast('内蔵ソフトボイチェンを開始しました！');
        } catch (e) {
          showToast(`開始エラー: ${e.message}`);
        }
      }
    });
    updateSoftVcUiState();
    syncSoftVcSlidersFromEngine();
  }

  let currentVfxEngineMode = 'dsp';

  async function setVfxEngineMode(mode) {
    currentVfxEngineMode = mode;
    const isSoft = mode === 'soft';
    const isGpu = mode === 'gpu';
    document.querySelectorAll('#vfx-engine-switch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.vfxEngine === mode);
    });
    softVcPanel?.classList.toggle('hidden', !isSoft);
    gpuVcPanel.classList.toggle('hidden', !isGpu);
    zgDspVfxContainer.classList.toggle('hidden', isSoft || isGpu);
    updateVfxRecSourceBadge();

    if ((isSoft || isGpu) && chkGpuAutoBypass && chkGpuAutoBypass.checked) {
      await applyVfxBatch([
        { address: 44, userValue: 0 },
        { address: 45, userValue: 0 },
        { address: 47, userValue: 0 },
        { address: 59, userValue: 0 },
        { address: 66, userValue: 0 },
        { address: 76, userValue: 0 },
      ], `${isSoft ? '内蔵ソフト' : 'GPU AI'} モード: ZG01 内蔵 Voice FX をバイパスしました`);
    }
    if (isSoft) {
      populateSoftVcDevices();
    } else if (isGpu) {
      refreshGpuEnv();
      refreshGpuServerInfo(true);
    }
  }

  // ---- Voice FX 共通 ボイスチェック録音＆再生＆WAV保存 ----
  const btnVfxRecToggle = document.getElementById('btn-vfx-rec-toggle');
  const btnVfxRecPlay = document.getElementById('btn-vfx-rec-play');
  const btnVfxRecSave = document.getElementById('btn-vfx-rec-save');
  const chkVfxRecLoop = document.getElementById('chk-vfx-rec-loop');
  const vfxRecTimeEl = document.getElementById('vfx-rec-time');
  const vfxRecMeterEl = document.getElementById('vfx-rec-meter');
  const vfxRecSrcBadge = document.getElementById('vfx-rec-src-badge');

  let vfxRecActive = false;
  let vfxRecCtx = null;
  let vfxRecStream = null;
  let vfxRecOwnStream = false;
  let vfxRecProc = null;
  let vfxRecChunks = [];
  let vfxRecSampleRate = 48000;
  let vfxRecStartTs = 0;
  let vfxRecTimer = null;
  let vfxRecordedWavBlob = null;
  let vfxPlayAudioEl = null;

  function updateVfxRecSourceBadge() {
    if (!vfxRecSrcBadge) return;
    if (currentVfxEngineMode === 'soft') {
      vfxRecSrcBadge.textContent = '録音元: 内蔵ソフト変換後';
    } else if (currentVfxEngineMode === 'gpu') {
      vfxRecSrcBadge.textContent = '録音元: CABLE Output (GPU AI)';
    } else {
      vfxRecSrcBadge.textContent = '録音元: ZG01 内蔵DSP後 (Voice)';
    }
  }
  updateVfxRecSourceBadge();

  function encodeFloat32ToWav(samples, sampleRate) {
    const numSamples = samples.length;
    const buf = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function stopVfxPlayback() {
    if (vfxPlayAudioEl) {
      vfxPlayAudioEl.pause();
      if (vfxPlayAudioEl._url) URL.revokeObjectURL(vfxPlayAudioEl._url);
      vfxPlayAudioEl = null;
    }
    if (btnVfxRecPlay) {
      btnVfxRecPlay.textContent = '▶ 再生';
      btnVfxRecPlay.classList.remove('active');
    }
  }

  async function stopVfxRecording() {
    if (!vfxRecActive) return;
    vfxRecActive = false;
    clearInterval(vfxRecTimer);
    if (vfxRecProc) { vfxRecProc.disconnect(); vfxRecProc = null; }
    if (vfxRecOwnStream && vfxRecStream) {
      vfxRecStream.getTracks().forEach((t) => t.stop());
    }
    vfxRecStream = null;
    vfxRecOwnStream = false;
    if (vfxRecCtx) { await vfxRecCtx.close().catch(() => {}); vfxRecCtx = null; }
    if (vfxRecMeterEl) vfxRecMeterEl.style.width = '0%';

    btnVfxRecToggle.textContent = '● 録音 START';
    btnVfxRecToggle.classList.remove('active');

    const totalLen = vfxRecChunks.reduce((a, b) => a + b.length, 0);
    if (totalLen > vfxRecSampleRate * 0.15) {
      const merged = new Float32Array(totalLen);
      let off = 0;
      for (const c of vfxRecChunks) { merged.set(c, off); off += c.length; }
      vfxRecordedWavBlob = encodeFloat32ToWav(merged, vfxRecSampleRate);
      btnVfxRecPlay.disabled = false;
      btnVfxRecSave.disabled = false;
      showToast(`録音完了 (${(totalLen / vfxRecSampleRate).toFixed(1)}秒) — 「▶ 再生」で確認できます`);
    } else {
      showToast('録音時間が短すぎます');
    }
  }

  btnVfxRecToggle?.addEventListener('click', async () => {
    if (vfxRecActive) {
      await stopVfxRecording();
      return;
    }
    stopVfxPlayback();
    try {
      let stream = null;
      let ownStream = false;

      if (currentVfxEngineMode === 'soft' && softVc) {
        if (!softVc.running) {
          if (!softVcInSel.options.length) await populateSoftVcDevices();
          softVc.setParams({
            inputDeviceId: softVcInSel.value,
            outputDeviceId: softVcOutSel.value,
            monitorDeviceId: softVcMonSel.value,
            monitorEnabled: softVcMonChk ? softVcMonChk.checked : false,
          });
          await softVc.start();
          btnSoftVcToggle.textContent = 'ソフトボイチェン STOP';
          btnSoftVcToggle.classList.remove('btn-primary');
          btnSoftVcToggle.classList.add('btn-danger-toggle', 'active');
        }
        stream = softVc.getProcessedStream();
      } else {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        let target = null;
        if (currentVfxEngineMode === 'gpu') {
          target = inputs.find((d) => /cable output|vb-audio/i.test(d.label || ''));
        } else {
          target = inputs.find((d) => /^voice.*zg0/i.test(d.label || ''))
            || inputs.find((d) => /voice.*yamaha|voice.*zg/i.test(d.label || '') && !/streaming/i.test(d.label || ''));
        }
        const constraint = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
        if (target?.deviceId) constraint.deviceId = { exact: target.deviceId };
        stream = await navigator.mediaDevices.getUserMedia({ audio: constraint });
        ownStream = true;
      }

      if (!stream) throw new Error('録音ストリームを取得できませんでした');

      vfxRecStream = stream;
      vfxRecOwnStream = ownStream;
      vfxRecCtx = new AudioContext({ sampleRate: 48000 });
      vfxRecSampleRate = vfxRecCtx.sampleRate;
      vfxRecChunks = [];

      const src = vfxRecCtx.createMediaStreamSource(stream);
      const proc = vfxRecCtx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => {
        if (!vfxRecActive) return;
        const ch = ev.inputBuffer.getChannelData(0);
        vfxRecChunks.push(new Float32Array(ch));
        let sum = 0;
        for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
        const rms = Math.sqrt(sum / ch.length);
        if (vfxRecMeterEl) vfxRecMeterEl.style.width = `${Math.min(100, Math.round(rms * 420))}%`;
      };
      const silent = vfxRecCtx.createGain();
      silent.gain.value = 0;
      src.connect(proc);
      proc.connect(silent);
      silent.connect(vfxRecCtx.destination);
      vfxRecProc = proc;

      vfxRecActive = true;
      vfxRecStartTs = Date.now();
      btnVfxRecToggle.textContent = '■ 録音停止';
      btnVfxRecToggle.classList.add('active');
      vfxRecTimer = setInterval(() => {
        const sec = (Date.now() - vfxRecStartTs) / 1000;
        if (vfxRecTimeEl) vfxRecTimeEl.textContent = `00:${String(Math.floor(sec)).padStart(2, '0')}`;
        if (sec >= 30) stopVfxRecording();
      }, 200);
      showToast('ボイスチェック録音を開始しました（喋り終わったら「■ 録音停止」を押してください）');
    } catch (e) {
      showToast(`録音開始エラー: ${e.message}`);
    }
  });

  btnVfxRecPlay?.addEventListener('click', async () => {
    if (vfxPlayAudioEl) {
      stopVfxPlayback();
      return;
    }
    if (!vfxRecordedWavBlob) return;
    const url = URL.createObjectURL(vfxRecordedWavBlob);
    const audio = new Audio(url);
    audio._url = url;
    audio.loop = Boolean(chkVfxRecLoop?.checked);
    audio.addEventListener('ended', () => {
      if (!audio.loop) stopVfxPlayback();
    });
    vfxPlayAudioEl = audio;
    btnVfxRecPlay.textContent = '■ 停止';
    btnVfxRecPlay.classList.add('active');
    await audio.play().catch((e) => {
      stopVfxPlayback();
      showToast(`再生エラー: ${e.message}`);
    });
  });

  chkVfxRecLoop?.addEventListener('change', () => {
    if (vfxPlayAudioEl) vfxPlayAudioEl.loop = chkVfxRecLoop.checked;
  });

  btnVfxRecSave?.addEventListener('click', () => {
    if (!vfxRecordedWavBlob) return;
    const url = URL.createObjectURL(vfxRecordedWavBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zg01-voice-check-${Date.now()}.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('録音データを WAV ファイルとして保存しました');
  });

  // =========================================================================
  // Shazam 風 楽曲認識 & Amazon Music リンク
  // =========================================================================
  const songModal = document.getElementById('song-id-modal');
  const btnSongOpen = document.getElementById('btn-song-id-open');
  const btnSongClose = document.getElementById('btn-song-id-close');
  const btnSongListen = document.getElementById('btn-song-listen');
  const songProgressWrap = document.getElementById('song-progress-wrap');
  const songProgressText = document.getElementById('song-progress-text');
  const songProgressPct = document.getElementById('song-progress-pct');
  const songProgressFill = document.getElementById('song-progress-fill');
  const songResultCard = document.getElementById('song-result-card');
  const songHistoryList = document.getElementById('song-history-list');

  let songSourceMode = 'loopback'; // 'loopback' (PC playback) | 'mic'
  let songRecognizing = false;
  let lastRecognizedTrack = null;

  document.querySelectorAll('#song-src-switch .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      songSourceMode = b.dataset.songSrc;
      document.querySelectorAll('#song-src-switch .seg-btn').forEach((x) => {
        x.classList.toggle('active', x === b);
      });
    });
  });

  function renderSongTrackResult(track) {
    if (!track) return;
    lastRecognizedTrack = track;
    songResultCard.classList.remove('hidden');
    const cover = document.getElementById('song-res-cover');
    cover.src = track.coverArt || '';
    cover.style.display = track.coverArt ? 'block' : 'none';
    document.getElementById('song-res-title').textContent = track.title || 'Unknown';
    document.getElementById('song-res-artist').textContent = track.artist || '';
    const metaParts = [track.album, track.released, track.genre].filter(Boolean);
    document.getElementById('song-res-meta').textContent = metaParts.join(' · ');
  }

  function renderSongHistory(list) {
    if (!songHistoryList) return;
    songHistoryList.innerHTML = '';
    if (!list || list.length === 0) {
      songHistoryList.innerHTML = '<div class="song-history-empty">まだ検索履歴はありません。「♪ いま流れている曲を探す」を押してみてください。</div>';
      return;
    }
    list.forEach((tr) => {
      const row = document.createElement('div');
      row.className = 'song-history-item';
      row.innerHTML = `
        ${tr.coverArt ? `<img class="song-hist-thumb" src="${escapeHtml(tr.coverArt)}" alt="" />` : '<div class="song-hist-thumb song-hist-placeholder">♪</div>'}
        <div class="song-hist-info">
          <div class="song-hist-title">${escapeHtml(tr.title)}</div>
          <div class="song-hist-artist">${escapeHtml(tr.artist)}</div>
        </div>
        <div class="song-hist-actions">
          <button class="btn-mini btn-amazon-mini">Amazon Music</button>
          <button class="btn-mini btn-yt-mini">YouTube</button>
        </div>
      `;
      row.querySelector('.song-hist-info').addEventListener('click', () => renderSongTrackResult(tr));
      row.querySelector('.btn-amazon-mini').addEventListener('click', () => window.zg01.openExternal(tr.amazonMusicUrl));
      row.querySelector('.btn-yt-mini').addEventListener('click', () => window.zg01.openExternal(tr.youtubeUrl));
      songHistoryList.appendChild(row);
    });
  }

  async function loadSongHistory() {
    if (!window.zg01?.songId) return;
    const list = await window.zg01.songId.getHistory();
    renderSongHistory(list);
    if (list && list.length > 0 && !lastRecognizedTrack) {
      renderSongTrackResult(list[0]);
    }
  }

  btnSongOpen?.addEventListener('click', () => {
    songModal.classList.remove('hidden');
    loadSongHistory();
  });
  btnSongClose?.addEventListener('click', () => songModal.classList.add('hidden'));
  songModal?.addEventListener('click', (e) => {
    if (e.target === songModal) songModal.classList.add('hidden');
  });

  document.getElementById('btn-song-amazon')?.addEventListener('click', () => {
    if (lastRecognizedTrack?.amazonMusicUrl) window.zg01.openExternal(lastRecognizedTrack.amazonMusicUrl);
  });
  document.getElementById('btn-song-youtube')?.addEventListener('click', () => {
    if (lastRecognizedTrack?.youtubeUrl) window.zg01.openExternal(lastRecognizedTrack.youtubeUrl);
  });
  document.getElementById('btn-song-shazam')?.addEventListener('click', () => {
    if (lastRecognizedTrack?.shazamUrl) window.zg01.openExternal(lastRecognizedTrack.shazamUrl);
  });
  document.getElementById('btn-song-copy')?.addEventListener('click', async () => {
    if (!lastRecognizedTrack) return;
    const text = `${lastRecognizedTrack.artist} - ${lastRecognizedTrack.title}`;
    try {
      await navigator.clipboard.writeText(text);
      showToast(`コピーしました: ${text}`);
    } catch (_) {
      showToast(text);
    }
  });
  document.getElementById('btn-song-clear-history')?.addEventListener('click', async () => {
    await window.zg01.songId.clearHistory();
    renderSongHistory([]);
    showToast('検索履歴をクリアしました');
  });

  /** Float32 PCM (任意サンプルレート) を 16kHz モノラル 16-bit WAV Uint8Array へ変換 */
  function downsampleToWav16k(floatSamples, srcRate) {
    const targetRate = 16000;
    const ratio = srcRate / targetRate;
    const outLen = Math.floor(floatSamples.length / ratio);
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(floatSamples.length - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = floatSamples[i0] + (floatSamples[i1] - floatSamples[i0]) * frac;
    }
    const buf = new ArrayBuffer(44 + outLen * 2);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + outLen * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, outLen * 2, true);
    let off = 44;
    for (let i = 0; i < outLen; i++) {
      const s = Math.max(-1, Math.min(1, out[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
    return new Uint8Array(buf);
  }

  btnSongListen?.addEventListener('click', async () => {
    if (songRecognizing) return;
    songRecognizing = true;
    btnSongListen.disabled = true;
    btnSongListen.textContent = '♪ 聴き取り中...';
    songProgressWrap.classList.remove('hidden');
    songProgressText.textContent = songSourceMode === 'loopback'
      ? 'PC 再生音を聴き取り中（6秒）...'
      : 'マイク入力を聴き取り中（6秒）...';
    songProgressPct.textContent = '0%';
    songProgressFill.style.width = '0%';

    let stream = null;
    let ctx = null;
    let timer = null;
    try {
      if (songSourceMode === 'loopback') {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        stream.getVideoTracks().forEach((t) => t.stop());
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      }
      if (!stream.getAudioTracks().length) {
        throw new Error('音声トラックを取得できませんでした');
      }

      ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const chunks = [];
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (ev) => {
        chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      const silent = ctx.createGain();
      silent.gain.value = 0;
      src.connect(proc);
      proc.connect(silent);
      silent.connect(ctx.destination);

      const durationMs = 6000;
      const startTs = Date.now();
      timer = setInterval(() => {
        const pct = Math.min(100, Math.round(((Date.now() - startTs) / durationMs) * 100));
        songProgressPct.textContent = `${pct}%`;
        songProgressFill.style.width = `${pct}%`;
      }, 100);

      await new Promise((r) => setTimeout(r, durationMs));
      clearInterval(timer);
      proc.disconnect();
      src.disconnect();
      const sr = ctx.sampleRate;
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close().catch(() => {});
      stream = null;
      ctx = null;

      songProgressText.textContent = 'Shazam エンジンで楽曲照合中...';
      songProgressPct.textContent = '100%';
      songProgressFill.style.width = '100%';

      const totalLen = chunks.reduce((a, b) => a + b.length, 0);
      const merged = new Float32Array(totalLen);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.length; }

      const wav16k = downsampleToWav16k(merged, sr);
      const res = await window.zg01.songId.recognize(wav16k);
      if (res && res.ok && res.found && res.track) {
        renderSongTrackResult(res.track);
        if (res.history) renderSongHistory(res.history);
        showToast(`曲を発見しました: ${res.track.artist} - ${res.track.title}`);
      } else {
        showToast(res?.error || '曲が見つかりませんでした');
      }
    } catch (e) {
      showToast(`曲検索エラー: ${e.message}`);
    } finally {
      if (timer) clearInterval(timer);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (ctx) ctx.close().catch(() => {});
      songRecognizing = false;
      btnSongListen.disabled = false;
      btnSongListen.textContent = '♪ いま流れている曲を探す（6秒）';
      songProgressWrap.classList.add('hidden');
    }
  });

  // =========================================================================
  // 再生音 DSP: GPU マスタリング 31-Band Linear-Phase FIR EQ UI
  // =========================================================================
  const gpuEqPanel = document.getElementById('gpu-eq-panel');
  const zgPbDspContainer = document.getElementById('zg-pb-dsp-container');
  const chkPbGpuAutoBypass = document.getElementById('chk-pb-gpu-autobypass');
  const gpuEqEngine = window.GpuMasteringEngine ? new window.GpuMasteringEngine() : null;
  const gpuEqInSel = document.getElementById('gpu-eq-in-sel');
  const gpuEqOutSel = document.getElementById('gpu-eq-out-sel');
  const gpuEqStatusTxt = document.getElementById('gpu-eq-status-txt');
  const gpuEqWebGpuBadge = document.getElementById('gpu-eq-webgpu-badge');
  const btnGpuEqToggle = document.getElementById('btn-gpu-eq-toggle');
  const btnGpuEqBypass = document.getElementById('btn-gpu-eq-bypass');
  const gpuEqCanvas = document.getElementById('gpu-eq-canvas');
  const gpuEqPresetGrid = document.getElementById('gpu-eq-presets');

  if (gpuEqEngine && gpuEqCanvas) {
    const freqs = window.ISO_31_FREQS || [];
    const fmtFreq = (f) => (f >= 1000 ? `${(f / 1000).toFixed(f % 1000 === 0 ? 0 : 1)}k` : `${f}`);

    gpuEqEngine.detectWebGpu().then((info) => {
      if (gpuEqWebGpuBadge) {
        gpuEqWebGpuBadge.textContent = info.available ? `WebGPU ACTIVE · ${info.name}` : info.name;
        if (info.available) gpuEqWebGpuBadge.style.color = '#34d399';
      }
    });

    async function populateGpuEqDevices() {
      const { inputs, outputs } = await gpuEqEngine.listAudioDevices();
      const fill = (sel, list, prefRe, excludeRe = null) => {
        const realList = list.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
        const targetList = realList.length > 0 ? realList : list;
        const prev = sel.value;
        sel.innerHTML = '';
        targetList.forEach((d) => {
          const opt = document.createElement('option');
          opt.value = d.deviceId;
          opt.textContent = d.label || `${d.kind}`;
          sel.appendChild(opt);
        });
        if (prev && targetList.some((d) => d.deviceId === prev)) {
          sel.value = prev;
        } else {
          const m = targetList.find((d) => prefRe.test(d.label || '') && (!excludeRe || !excludeRe.test(d.label || '')));
          if (m) sel.value = m.deviceId;
        }
      };
      fill(gpuEqInSel, inputs, /cable output|vb-audio/i);
      fill(gpuEqOutSel, outputs, /スピーカー.*zg0|speakers.*zg0|yamaha zg/i, /voice|cable/i);
      gpuEqEngine.inputDeviceId = gpuEqInSel.value;
      gpuEqEngine.outputDeviceId = gpuEqOutSel.value;
    }

    // 31-Band Drag-to-Draw + 2048-pt FFT Canvas Renderer
    let gpuEqRaf = null;
    let draggingBand = false;
    const fftData = new Uint8Array(1024);

    function drawGpuEqCanvas() {
      const rect = gpuEqCanvas.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.round(rect.width * dpr);
        const h = Math.round(rect.height * dpr);
        if (gpuEqCanvas.width !== w || gpuEqCanvas.height !== h) {
          gpuEqCanvas.width = w;
          gpuEqCanvas.height = h;
        }
        const ctx = gpuEqCanvas.getContext('2d');
        ctx.save();
        ctx.scale(dpr, dpr);
        const W = rect.width;
        const H = rect.height;
        const padL = 36, padR = 12, padT = 14, padB = 26;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;

        ctx.fillStyle = '#080c14';
        ctx.fillRect(0, 0, W, H);

        // Horizontal dB grid (+15, +10, +5, 0, -5, -10, -15)
        ctx.font = '10px Consolas, monospace';
        ctx.textAlign = 'right';
        for (let db = -15; db <= 15; db += 5) {
          const y = padT + ((15 - db) / 30) * plotH;
          ctx.strokeStyle = db === 0 ? 'rgba(56,189,248,0.35)' : 'rgba(148,163,184,0.12)';
          ctx.lineWidth = db === 0 ? 1.4 : 1;
          ctx.beginPath();
          ctx.moveTo(padL, y);
          ctx.lineTo(W - padR, y);
          ctx.stroke();
          ctx.fillStyle = db === 0 ? '#38bdf8' : '#64748b';
          ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padL - 5, y + 3.5);
        }

        // Background live 2048-pt FFT spectrum
        if (gpuEqEngine.running && gpuEqEngine.analyser) {
          gpuEqEngine.analyser.getByteFrequencyData(fftData);
          const sr = gpuEqEngine.ctx?.sampleRate || 48000;
          const binHz = sr / gpuEqEngine.analyser.fftSize;
          ctx.beginPath();
          const logMin = Math.log2(20);
          const logMax = Math.log2(20000);
          for (let i = 1; i < fftData.length; i++) {
            const hz = i * binHz;
            if (hz < 20 || hz > 20000) continue;
            const x = padL + ((Math.log2(hz) - logMin) / (logMax - logMin)) * plotW;
            const y = padT + plotH - (fftData[i] / 255) * plotH * 0.92;
            if (i === 1) ctx.moveTo(x, padT + plotH);
            ctx.lineTo(x, y);
          }
          ctx.lineTo(W - padR, padT + plotH);
          ctx.closePath();
          const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
          grad.addColorStop(0, 'rgba(52, 211, 153, 0.36)');
          grad.addColorStop(1, 'rgba(56, 189, 248, 0.04)');
          ctx.fillStyle = grad;
          ctx.fill();
        }

        // 31 Bars + Smooth Curve
        const stepW = plotW / 31;
        const zeroY = padT + plotH * 0.5;
        ctx.textAlign = 'center';

        const pts = [];
        for (let i = 0; i < 31; i++) {
          const cx = padL + (i + 0.5) * stepW;
          const g = gpuEqEngine.gains[i];
          const cy = padT + ((15 - g) / 30) * plotH;
          pts.push({ x: cx, y: cy });

          // Bar from 0dB line
          const barW = Math.max(4, stepW * 0.58);
          ctx.fillStyle = g >= 0 ? 'rgba(56, 189, 248, 0.28)' : 'rgba(244, 114, 182, 0.28)';
          ctx.fillRect(cx - barW / 2, Math.min(zeroY, cy), barW, Math.abs(cy - zeroY));

          // Freq labels (every 2nd band for readability)
          if (i % 2 === 0) {
            ctx.fillStyle = '#64748b';
            ctx.font = '9px Consolas, monospace';
            ctx.fillText(fmtFreq(freqs[i]), cx, H - 8);
          }
        }

        // Glowing EQ curve (31-Band + HPF/LPF combined smooth response)
        const logMin = Math.log2(20);
        const logMax = Math.log2(20000);
        const flt = gpuEqEngine.filters;

        // Shade HPF / LPF cutoff regions softly
        if (flt.hpfOn && flt.hpfFreq > 20) {
          const hx = padL + ((Math.log2(flt.hpfFreq) - logMin) / (logMax - logMin)) * plotW;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.10)';
          ctx.fillRect(padL, padT, Math.max(0, hx - padL), plotH);
          ctx.strokeStyle = 'rgba(244, 63, 94, 0.65)';
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(hx, padT);
          ctx.lineTo(hx, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (flt.lpfOn && flt.lpfFreq < 20000) {
          const lx = padL + ((Math.log2(flt.lpfFreq) - logMin) / (logMax - logMin)) * plotW;
          ctx.fillStyle = 'rgba(245, 158, 11, 0.10)';
          ctx.fillRect(lx, padT, Math.max(0, (W - padR) - lx), plotH);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(lx, padT);
          ctx.lineTo(lx, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Combined HPF + 31-Band + LPF curve
        ctx.beginPath();
        const curveSteps = 160;
        for (let s = 0; s <= curveSteps; s++) {
          const frac = s / curveSteps;
          const f = Math.pow(2, logMin + frac * (logMax - logMin));
          const db = gpuEqEngine.getCombinedResponseDb(f);
          const cx = padL + frac * plotW;
          const cy = Math.max(padT, Math.min(padT + plotH, padT + ((15 - db) / 30) * plotH));
          if (s === 0) ctx.moveTo(cx, cy);
          else ctx.lineTo(cx, cy);
        }
        ctx.strokeStyle = gpuEqEngine.fx.bypass ? '#64748b' : '#38bdf8';
        ctx.lineWidth = 2.4;
        ctx.stroke();

        // Band handles
        pts.forEach((p, i) => {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = gpuEqEngine.gains[i] === 0 ? '#94a3b8' : '#38bdf8';
          ctx.fill();
        });

        ctx.restore();
      }
      if (!gpuEqPanel.classList.contains('hidden')) {
        gpuEqRaf = requestAnimationFrame(drawGpuEqCanvas);
      } else {
        gpuEqRaf = null;
      }
    }

    function applyPointerToBand(ev, resetToZero = false) {
      const rect = gpuEqCanvas.getBoundingClientRect();
      const padL = 36, padR = 12, padT = 14, padB = 26;
      const plotW = rect.width - padL - padR;
      const plotH = rect.height - padT - padB;
      const x = ev.clientX - rect.left - padL;
      const y = ev.clientY - rect.top - padT;
      const idx = Math.max(0, Math.min(30, Math.floor((x / plotW) * 31)));
      const db = resetToZero ? 0 : Math.round((15 - (y / plotH) * 30) * 2) / 2;
      gpuEqEngine.setBandGain(idx, db);
    }

    gpuEqCanvas.addEventListener('mousedown', (ev) => { draggingBand = true; applyPointerToBand(ev); });
    window.addEventListener('mousemove', (ev) => { if (draggingBand) applyPointerToBand(ev); });
    window.addEventListener('mouseup', () => { draggingBand = false; });
    gpuEqCanvas.addEventListener('dblclick', (ev) => applyPointerToBand(ev, true));

    // FX Sliders (8 Audiophile Mastering Controls)
    const fmtLrBoost = (v) => {
      if (v <= 0.001) return 'MUTE (-∞ dB)';
      const db = 20 * Math.log10(v);
      return `${v.toFixed(2)}x (${db > 0 ? '+' : ''}${db.toFixed(1)} dB)`;
    };
    const fxSliders = {
      width: { el: document.getElementById('gpueq-sl-width'), val: document.getElementById('gpueq-val-width'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      crossfeed: { el: document.getElementById('gpueq-sl-crossfeed'), val: document.getElementById('gpueq-val-crossfeed'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      transient: { el: document.getElementById('gpueq-sl-transient'), val: document.getElementById('gpueq-val-transient'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      warmth: { el: document.getElementById('gpueq-sl-warmth'), val: document.getElementById('gpueq-val-warmth'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      subBass: { el: document.getElementById('gpueq-sl-sub'), val: document.getElementById('gpueq-val-sub'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      air: { el: document.getElementById('gpueq-sl-air'), val: document.getElementById('gpueq-val-air'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      glue: { el: document.getElementById('gpueq-sl-glue'), val: document.getElementById('gpueq-val-glue'), scale: 100, fmt: (v) => `${Math.round(v * 100)}%` },
      outGain: { el: document.getElementById('gpueq-sl-gain'), val: document.getElementById('gpueq-val-gain'), scale: 100, fmt: (v) => `${v.toFixed(2)}x` },
      gainL: { el: document.getElementById('gpueq-sl-gainl'), val: document.getElementById('gpueq-val-gainl'), scale: 100, fmt: fmtLrBoost, def: 1.0 },
      gainR: { el: document.getElementById('gpueq-sl-gainr'), val: document.getElementById('gpueq-val-gainr'), scale: 100, fmt: fmtLrBoost, def: 1.0 },
    };

    // HPF / LPF Filter Controls
    const hpfOnChk = document.getElementById('gpueq-hpf-on');
    const hpfFreqSl = document.getElementById('gpueq-hpf-freq');
    const hpfValEl = document.getElementById('gpueq-hpf-val');
    const lpfOnChk = document.getElementById('gpueq-lpf-on');
    const lpfFreqSl = document.getElementById('gpueq-lpf-freq');
    const lpfValEl = document.getElementById('gpueq-lpf-val');

    const syncGpuEqFilterUi = () => {
      const f = gpuEqEngine.filters;
      if (hpfOnChk) hpfOnChk.checked = Boolean(f.hpfOn);
      if (hpfFreqSl) hpfFreqSl.value = Math.round(f.hpfFreq);
      if (hpfValEl) hpfValEl.textContent = `${Math.round(f.hpfFreq)} Hz`;
      if (lpfOnChk) lpfOnChk.checked = Boolean(f.lpfOn);
      if (lpfFreqSl) lpfFreqSl.value = Math.round(f.lpfFreq);
      if (lpfValEl) lpfValEl.textContent = `${(f.lpfFreq / 1000).toFixed(1)} kHz`;
      document.querySelectorAll('#gpueq-slope-switch .seg-btn').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.eqSlope) === Number(f.slope));
      });
    };

    hpfOnChk?.addEventListener('change', () => gpuEqEngine.setFilters({ hpfOn: hpfOnChk.checked }));
    hpfFreqSl?.addEventListener('input', () => {
      const v = Number(hpfFreqSl.value);
      if (hpfValEl) hpfValEl.textContent = `${v} Hz`;
      if (hpfOnChk && !hpfOnChk.checked) hpfOnChk.checked = true;
      gpuEqEngine.setFilters({ hpfOn: true, hpfFreq: v });
    });
    lpfOnChk?.addEventListener('change', () => gpuEqEngine.setFilters({ lpfOn: lpfOnChk.checked }));
    lpfFreqSl?.addEventListener('input', () => {
      const v = Number(lpfFreqSl.value);
      if (lpfValEl) lpfValEl.textContent = `${(v / 1000).toFixed(1)} kHz`;
      if (lpfOnChk && !lpfOnChk.checked) lpfOnChk.checked = true;
      gpuEqEngine.setFilters({ lpfOn: true, lpfFreq: v });
    });
    document.querySelectorAll('#gpueq-slope-switch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slope = Number(btn.dataset.eqSlope);
        gpuEqEngine.setFilters({ slope });
        syncGpuEqFilterUi();
      });
    });

    // A / B Instant Comparison (with explicit A→B & B→A buttons)
    let activeAbSlot = 'A';
    const abSnapshots = {
      A: gpuEqEngine.getSnapshot(),
      B: gpuEqEngine.getSnapshot(),
    };
    document.querySelectorAll('#gpueq-ab-switch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSlot = btn.dataset.eqAb;
        if (nextSlot === activeAbSlot) return;
        abSnapshots[activeAbSlot] = gpuEqEngine.getSnapshot();
        activeAbSlot = nextSlot;
        gpuEqEngine.applySnapshot(abSnapshots[activeAbSlot]);
        syncGpuEqFxUi();
        syncGpuEqFilterUi();
        document.querySelectorAll('#gpueq-ab-switch .seg-btn').forEach((x) => x.classList.toggle('active', x === btn));
        showToast(`スロット ${activeAbSlot} に切り替えました`);
      });
    });
    document.getElementById('btn-gpueq-copy-a2b')?.addEventListener('click', () => {
      abSnapshots[activeAbSlot] = gpuEqEngine.getSnapshot();
      abSnapshots.B = JSON.parse(JSON.stringify(abSnapshots.A));
      if (activeAbSlot === 'B') {
        gpuEqEngine.applySnapshot(abSnapshots.B);
        syncGpuEqFxUi();
        syncGpuEqFilterUi();
      }
      showToast('スロット A の設定を B にコピーしました (A→B)');
    });
    document.getElementById('btn-gpueq-copy-b2a')?.addEventListener('click', () => {
      abSnapshots[activeAbSlot] = gpuEqEngine.getSnapshot();
      abSnapshots.A = JSON.parse(JSON.stringify(abSnapshots.B));
      if (activeAbSlot === 'A') {
        gpuEqEngine.applySnapshot(abSnapshots.A);
        syncGpuEqFxUi();
        syncGpuEqFilterUi();
      }
      showToast('スロット B の設定を A にコピーしました (B→A)');
    });

    // Live Stereo L/R & Limiter Gain Reduction Meters
    const meterLEl = document.getElementById('gpueq-meter-l');
    const meterREl = document.getElementById('gpueq-meter-r');
    const meterGrEl = document.getElementById('gpueq-meter-gr');
    gpuEqEngine.onMeters = ({ peakL, peakR, grDb }) => {
      if (meterLEl) meterLEl.style.width = `${Math.min(100, Math.round(peakL * 105))}%`;
      if (meterREl) meterREl.style.width = `${Math.min(100, Math.round(peakR * 105))}%`;
      if (meterGrEl) {
        meterGrEl.textContent = `${grDb.toFixed(1)}dB`;
        meterGrEl.style.color = grDb < -0.5 ? '#f59e0b' : 'var(--muted)';
      }
      if (window.__bridgeViz && gpuEqEngine.running) {
        window.__bridgeViz.state.pbLevel = Math.max(peakL, peakR);
        window.__bridgeViz.state.gpuEqGrDb = grDb;
      }
    };

    const syncGpuEqFxUi = () => {
      for (const [k, cfg] of Object.entries(fxSliders)) {
        const v = Number(gpuEqEngine.fx[k] ?? 0);
        if (cfg.el) cfg.el.value = Math.round(v * cfg.scale);
        if (cfg.val) cfg.val.textContent = cfg.fmt(v);
      }
    };
    for (const [k, cfg] of Object.entries(fxSliders)) {
      cfg.el?.addEventListener('input', () => {
        const v = Number(cfg.el.value) / cfg.scale;
        cfg.val.textContent = cfg.fmt(v);
        gpuEqEngine.setFx({ [k]: v });
      });
      if (cfg.def !== undefined) {
        cfg.el?.addEventListener('dblclick', () => {
          cfg.el.value = Math.round(cfg.def * cfg.scale);
          cfg.val.textContent = cfg.fmt(cfg.def);
          gpuEqEngine.setFx({ [k]: cfg.def });
        });
      }
    }

    // Presets
    (window.MASTERING_PRESETS || []).forEach((pr, idx) => {
      const b = document.createElement('button');
      b.className = `vfx-variant-btn${idx === 0 ? ' active' : ''}`;
      b.innerHTML = `<span class="vfx-var-name">${pr.name}</span><span class="vfx-var-sub">${pr.sub}</span>`;
      b.addEventListener('click', () => {
        gpuEqEngine.setAllGains(pr.gains);
        if (pr.filters) gpuEqEngine.setFilters(pr.filters);
        gpuEqEngine.setFx({ ...pr.fx, bypass: false });
        syncGpuEqFxUi();
        syncGpuEqFilterUi();
        gpuEqPresetGrid.querySelectorAll('.vfx-variant-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        showToast(`31-Band EQ: 「${pr.name}」を適用`);
      });
      gpuEqPresetGrid?.appendChild(b);
    });
    syncGpuEqFxUi();
    syncGpuEqFilterUi();

    document.getElementById('btn-gpu-eq-flat')?.addEventListener('click', () => {
      gpuEqEngine.setAllGains(new Array(31).fill(0));
      showToast('31-Band EQ をフラット (0 dB) に戻しました');
    });

    btnGpuEqBypass?.addEventListener('click', () => {
      const next = !gpuEqEngine.fx.bypass;
      gpuEqEngine.setFx({ bypass: next });
      btnGpuEqBypass.textContent = next ? 'Bypass: ON' : 'Bypass: OFF';
      btnGpuEqBypass.classList.toggle('active', next);
    });

    document.querySelectorAll('#gpu-eq-phase-switch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.eqPhase;
        document.querySelectorAll('#gpu-eq-phase-switch .seg-btn').forEach((x) => x.classList.toggle('active', x === btn));
        await gpuEqEngine.setMode(mode);
        showToast(mode === 'linear-fir' ? 'Linear-Phase FIR（位相ズレ 0）に切替' : 'Minimum-Phase（極限低遅延）に切替');
      });
    });

    gpuEqInSel?.addEventListener('change', async () => {
      gpuEqEngine.inputDeviceId = gpuEqInSel.value;
      if (gpuEqEngine.running) await gpuEqEngine.start();
    });
    gpuEqOutSel?.addEventListener('change', () => gpuEqEngine.setOutputDevice(gpuEqOutSel.value));
    document.getElementById('btn-gpu-eq-rescan')?.addEventListener('click', populateGpuEqDevices);

    const chkPbGpuAutoRoute = document.getElementById('chk-pb-gpu-autoroute');

    btnGpuEqToggle?.addEventListener('click', async () => {
      if (gpuEqEngine.running) {
        gpuEqEngine.stop();
        btnGpuEqToggle.textContent = 'マスタリング EQ START';
        btnGpuEqToggle.classList.remove('btn-danger-toggle', 'active');
        btnGpuEqToggle.classList.add('btn-primary');
        gpuEqStatusTxt.textContent = '停止中';
        gpuEqStatusTxt.style.color = 'var(--muted)';
        if (chkPbGpuAutoRoute?.checked && window.zg01?.winAudio) {
          const r = await window.zg01.winAudio.gpuEqOff();
          refreshWinAudioSelectors();
          showToast(r.ok ? `停止＆Windows出力を「${r.restoredTo}」へ戻しました` : 'GPU マスタリング EQ を停止しました');
        } else {
          showToast('GPU マスタリング EQ を停止しました');
        }
      } else {
        try {
          if (!gpuEqInSel.options.length) await populateGpuEqDevices();
          gpuEqEngine.inputDeviceId = gpuEqInSel.value;
          gpuEqEngine.outputDeviceId = gpuEqOutSel.value;
          await gpuEqEngine.start();
          let extraMsg = '';
          if (chkPbGpuAutoRoute?.checked && window.zg01?.winAudio) {
            const r = await window.zg01.winAudio.gpuEqOn();
            refreshWinAudioSelectors();
            if (r.ok) extraMsg = '（Windows 出力を CABLE Input へ自動切替済み）';
          }
          btnGpuEqToggle.textContent = 'マスタリング EQ STOP';
          btnGpuEqToggle.classList.remove('btn-primary');
          btnGpuEqToggle.classList.add('btn-danger-toggle', 'active');
          gpuEqStatusTxt.textContent = gpuEqEngine.mode === 'linear-fir' ? '● 稼働中 (Linear-Phase FIR)' : '● 稼働中 (Min-Phase)';
          gpuEqStatusTxt.style.color = '#34d399';
          showToast(`GPU マスタリング 31-Band EQ を開始しました！${extraMsg}`);
        } catch (e) {
          showToast(`開始エラー: ${e.message}`);
        }
      }
    });

    const effetuneDspPanel = document.getElementById('effetune-dsp-panel');
    document.querySelectorAll('#pb-engine-switch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.pbEngine;
        const isGpu = mode === 'gpu';
        const isEt = mode === 'effetune';
        document.querySelectorAll('#pb-engine-switch .seg-btn').forEach((x) => x.classList.toggle('active', x === btn));
        gpuEqPanel.classList.toggle('hidden', !isGpu);
        if (effetuneDspPanel) effetuneDspPanel.classList.toggle('hidden', !isEt);
        zgPbDspContainer.classList.toggle('hidden', isGpu || isEt);
        if (isGpu || isEt) {
          if (chkPbGpuAutoBypass?.checked) {
            await window.zg01.setParamsBatch([
              { address: 238, userValue: 0 }, // Monitor 4B EQ OFF
              { address: 213, userValue: 0 }, // Game 10B EQ OFF
            ]);
            notifyBindings(238, 0);
            notifyBindings(213, 0);
          }
          if (isGpu) {
            populateGpuEqDevices();
            if (!gpuEqRaf) drawGpuEqCanvas();
          } else if (isEt && window.__populateEffeTuneDevices) {
            window.__populateEffeTuneDevices();
          }
        } else {
          setTimeout(() => {
            if (monEqCanvas) monEqCanvas.resize();
            if (gameEqCanvas) gameEqCanvas.resize();
          }, 20);
        }
      });
    });
  }

  // =========================================================================
  // ? アイコン：IN / OUT 配線＆デバイス解説ガイド モーダル
  // =========================================================================
  const helpModal = document.getElementById('help-guide-modal');
  const btnHelpClose = document.getElementById('btn-help-close');

  function openHelpModal(paneName = 'devices') {
    if (!helpModal) return;
    helpModal.classList.remove('hidden');
    document.querySelectorAll('#help-tab-switch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.helpPane === paneName);
    });
    document.querySelectorAll('.help-pane[data-help-content]').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.helpContent !== paneName);
    });
  }

  document.querySelectorAll('[data-help-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openHelpModal(btn.dataset.helpTab || 'devices'));
  });
  document.getElementById('btn-full-help-open')?.addEventListener('click', () => {
    window.zg01.openHelpManual();
  });
  // F1 キーでどこからでも総合 HELP を即呼び出し
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F1') {
      e.preventDefault();
      window.zg01.openHelpManual();
    }
  });
  document.querySelectorAll('#help-tab-switch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => openHelpModal(btn.dataset.helpPane));
  });
  btnHelpClose?.addEventListener('click', () => helpModal?.classList.add('hidden'));
  helpModal?.addEventListener('click', (e) => {
    if (e.target === helpModal) helpModal.classList.add('hidden');
  });

  // =========================================================================
  // Windows 既定オーディオ IN / OUT 切替バー
  // =========================================================================
  const winOutSel = document.getElementById('win-out-select');
  const winInSel = document.getElementById('win-in-select');
  let winAudioDevicesCache = { playback: [], capture: [] };

  async function refreshWinAudioSelectors() {
    if (!window.zg01?.winAudio || !winOutSel || !winInSel) return;
    const res = await window.zg01.winAudio.list();
    if (!res || !res.ok) return;
    winAudioDevicesCache = res;

    const fillWinSel = (sel, list) => {
      sel.innerHTML = '';
      list.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.id;
        opt.textContent = d.name;
        if (d.isDefault) opt.selected = true;
        sel.appendChild(opt);
      });
    };
    fillWinSel(winOutSel, res.playback || []);
    fillWinSel(winInSel, res.capture || []);
  }

  winOutSel?.addEventListener('change', async () => {
    const id = winOutSel.value;
    const name = winOutSel.options[winOutSel.selectedIndex]?.textContent || '';
    const r = await window.zg01.winAudio.setDefault(id, false);
    showToast(r.ok ? `Windows 出力を「${name}」へ切り替えました` : `切替エラー: ${r.error}`);
  });

  winInSel?.addEventListener('change', async () => {
    const id = winInSel.value;
    const name = winInSel.options[winInSel.selectedIndex]?.textContent || '';
    const r = await window.zg01.winAudio.setDefault(id, true);
    showToast(r.ok ? `Windows 入力を「${name}」へ切り替えました` : `切替エラー: ${r.error}`);
  });

  document.getElementById('btn-win-audio-zg-default')?.addEventListener('click', async () => {
    await refreshWinAudioSelectors();
    const sp = (winAudioDevicesCache.playback || []).find((d) => /スピーカー.*zg0|speakers.*zg0/i.test(d.name));
    if (sp) {
      await window.zg01.winAudio.setDefault(sp.id, false);
      await refreshWinAudioSelectors();
      showToast(`Windows 出力を「${sp.name}」へ戻しました`);
    } else {
      showToast('スピーカー (Yamaha ZG01) が見つかりませんでした');
    }
  });

  document.getElementById('btn-win-audio-refresh')?.addEventListener('click', async () => {
    await refreshWinAudioSelectors();
    showToast('Windows オーディオ一覧を更新しました');
  });

  refreshWinAudioSelectors();

  document.querySelectorAll('#vfx-engine-switch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => setVfxEngineMode(btn.dataset.vfxEngine));
  });

  if (window.zg01?.gpuVc) {
    window.zg01.gpuVc.getConfig().then((cfg) => {
      if (cfg.serverUrl) gpuUrlInput.value = cfg.serverUrl;
      if (chkGpuAutoBypass && cfg.autoBypassZgDsp !== undefined) {
        chkGpuAutoBypass.checked = Boolean(cfg.autoBypassZgDsp);
      }
      if (cfg.executablePath) {
        gpuExeLabel.textContent = `実行ファイル: ${cfg.executablePath}`;
      }
    });
  }

  chkGpuAutoBypass?.addEventListener('change', () => {
    window.zg01.gpuVc.saveConfig({ autoBypassZgDsp: chkGpuAutoBypass.checked });
  });
  document.getElementById('btn-gpu-vc-rescan')?.addEventListener('click', refreshGpuEnv);
  document.getElementById('btn-gpu-vc-refresh')?.addEventListener('click', () => refreshGpuServerInfo(false));
  document.getElementById('btn-gpu-vc-pick-exe')?.addEventListener('click', async () => {
    const r = await window.zg01.gpuVc.pickExecutable();
    if (r.ok && r.path) {
      gpuExeLabel.textContent = `実行ファイル: ${r.path}`;
      showToast('VCClient の起動ファイルを登録しました');
    }
  });
  document.getElementById('btn-gpu-vc-launch')?.addEventListener('click', async () => {
    const r = await window.zg01.gpuVc.launch();
    if (r.ok) {
      showToast(r.alreadyRunning ? 'AI サーバーはすでに起動中です' : 'AI サーバーを起動しました（起動完了まで数秒待ってから更新を押してください）');
      setTimeout(() => refreshGpuServerInfo(true), 4000);
    } else {
      showToast(`起動エラー: ${r.error}`);
    }
  });
  document.getElementById('btn-gpu-vc-stop')?.addEventListener('click', async () => {
    const r = await window.zg01.gpuVc.stop();
    showToast(r.stopped ? 'AI サーバーを停止しました' : 'アプリから起動中のサーバーはありません');
    setTimeout(() => refreshGpuServerInfo(true), 600);
  });
  document.getElementById('btn-gpu-vc-open-ui')?.addEventListener('click', () => {
    const url = gpuUrlInput.value.trim() || 'http://127.0.0.1:18888';
    window.zg01.openExternal(url);
  });
  document.getElementById('btn-dl-vcclient')?.addEventListener('click', () => {
    window.zg01.openExternal('https://huggingface.co/wok000/vcclient000/tree/main');
  });
  document.getElementById('btn-dl-vbcable')?.addEventListener('click', () => {
    window.zg01.openExternal('https://vb-audio.com/Cable/');
  });

  btnGpuPassThrough?.addEventListener('click', async () => {
    const next = !gpuVcPassThrough;
    const r = await window.zg01.gpuVc.updateSetting('passThrough', next);
    if (r.ok) {
      gpuVcPassThrough = next;
      updatePassThroughBtn();
    } else {
      showToast(`送信エラー: ${r.error}`);
    }
  });

  const applyGpuTran = async (v) => {
    gpuSliderTran.value = v;
    gpuValTran.textContent = `${v > 0 ? '+' : ''}${v} st`;
    await window.zg01.gpuVc.updateSetting('tran', v);
  };
  gpuSliderTran?.addEventListener('input', () => applyGpuTran(Number(gpuSliderTran.value)));
  document.querySelectorAll('[data-gpu-tran]').forEach((b) => {
    b.addEventListener('click', () => applyGpuTran(Number(b.dataset.gpuTran)));
  });

  gpuSliderFmt?.addEventListener('input', async () => {
    const v = Number(gpuSliderFmt.value) / 10;
    gpuValFmt.textContent = v.toFixed(1);
    await window.zg01.gpuVc.updateSetting('formantShift', v);
  });

  gpuSelChunk?.addEventListener('change', async () => {
    const v = Number(gpuSelChunk.value);
    const r = await window.zg01.gpuVc.updateSetting('serverReadChunkSize', v);
    if (r.ok) showToast(`GPU Chunk Size: ${v} に変更`);
  });

  gpuSliderOutGain?.addEventListener('input', async () => {
    const v = Number(gpuSliderOutGain.value) / 100;
    gpuValOutGain.textContent = `${v.toFixed(2)}x`;
    await window.zg01.gpuVc.updateSetting('outputAudioGain', v);
  });

  buildParamCard(
    'card-voice-trans', 'VOICE TRANSFORMER', 'PITCH / HARMONY', 47,
    [{ label: 'Mode (0: Harmony / 1: Pitch)', addr: 48, fmt: (v) => v ? 'Pitch' : 'Harmony' }],
    [
      { label: 'Harmony Transpose (音程)', addr: 49 },
      { label: 'Harmony Formant (声質)', addr: 50 },
      { label: 'Harmony Correct (補正/ケロケロ)', addr: 52 },
      { label: 'Harmony Level', addr: 51 },
      { label: 'Pitch 1', addr: 53 },
      { label: 'Pitch 1 Fine', addr: 54 },
      { label: 'Pitch 1 Level', addr: 55 },
      { label: 'Pitch 2', addr: 56 },
      { label: 'Pitch 2 Fine', addr: 57 },
      { label: 'Pitch 2 Level', addr: 58 },
      { label: 'Harmony Out dB', addr: 284 },
    ]
  );

  buildParamCard(
    'card-voice-fx', 'VOICE FX (RADIO / TREMOLO)', 'DSP FX', 59,
    [{ label: 'FX Type (0: Radio / 1: Tremolo)', addr: 60, fmt: (v) => v ? 'Tremolo' : 'Radio' }],
    [
      { label: 'Radio Cutoff', addr: 61 },
      { label: 'Radio Drive', addr: 62 },
      { label: 'Radio LPF', addr: 63 },
      { label: 'Tremolo Speed', addr: 64 },
      { label: 'Tremolo Depth', addr: 65 },
      { label: 'Radio Out dB', addr: 286 },
    ]
  );

  buildParamCard(
    'card-voice-rev', 'VOICE REVERB', 'DSP REVERB', 66,
    [{ label: 'Reverb Wet', addr: 67 }],
    [
      { label: 'Reverb Type (0-4)', addr: 68 },
      { label: 'Reverb Time', addr: 69 },
      { label: 'Init Delay', addr: 70 },
    ]
  );

  // Find Echo / Beeper / Binaural switches from controlMap dynamically
  const findAddr = (devName) => controls.find((c) => c.device_name === devName)?.address ?? null;
  const seOnf = findAddr('se_onf');
  const echOn = findAddr('ech_on');
  const binaG = findAddr('bina_g_onf');
  const binaV = findAddr('bina_v_onf');

  const spatialSubs = [];
  if (findAddr('se_level') !== null) spatialSubs.push({ label: 'Beeper Level', addr: findAddr('se_level') });
  if (findAddr('se_freq') !== null) spatialSubs.push({ label: 'Beeper Freq', addr: findAddr('se_freq') });
  if (findAddr('ech_time') !== null) spatialSubs.push({ label: 'Echo Time', addr: findAddr('ech_time') });
  if (findAddr('ech_feed') !== null) spatialSubs.push({ label: 'Echo Feedback', addr: findAddr('ech_feed') });

  buildParamCard('card-game-spatial', 'ECHO / BEEPER / 3D SPATIAL', 'EXTRA DSP', echOn, [], spatialSubs);
  const spCard = document.getElementById('card-game-spatial');
  const spToggles = document.createElement('div');
  spToggles.className = 'toggle-grid';
  [
    { label: 'Beeper (SE) ON', addr: seOnf },
    { label: '3D Game Binaural', addr: binaG },
    { label: '3D Voice Binaural', addr: binaV },
  ].forEach((t) => {
    if (t.addr === null) return;
    const b = document.createElement('button');
    b.className = 'toggle-btn';
    b.textContent = t.label;
    bindToggleButton(b, t.addr);
    spToggles.appendChild(b);
  });
  spCard.appendChild(spToggles);

  // =========================================================================
  // TAB 4: PRESETS & ALL 375 PARAMETER INSPECTOR
  // =========================================================================
  async function refreshPresets() {
    const { user, factory } = await window.zg01.listPresets();
    const uList = document.getElementById('user-preset-list');
    const fList = document.getElementById('factory-preset-list');
    uList.innerHTML = '';
    fList.innerHTML = '';

    if (user.length === 0) {
      uList.innerHTML = '<div class="preset-item-meta" style="padding:8px">まだユーザープリセットがありません。上のフォームから保存できます。</div>';
    } else {
      for (const p of user) {
        const row = document.createElement('div');
        row.className = 'preset-item';
        row.innerHTML = `
          <div>
            <div class="preset-item-name">${escapeHtml(p.name)}</div>
            <div class="preset-item-meta">${escapeHtml(p.category)} · ${p.paramCount} params</div>
          </div>
          <div class="preset-item-actions">
            <button class="btn-mini btn-primary">Load</button>
            <button class="btn-mini">Delete</button>
          </div>
        `;
        const [loadBtn, delBtn] = row.querySelectorAll('button');
        loadBtn.addEventListener('click', async () => {
          const r = await window.zg01.loadPreset(p.id);
          if (r.ok) {
            Object.entries(r.updates || {}).forEach(([a, v]) => notifyBindings(Number(a), v));
            showToast(`Loaded "${p.name}" (${r.applied} params)`);
          }
        });
        delBtn.addEventListener('click', async () => {
          await window.zg01.deletePreset(p.id);
          refreshPresets();
          showToast(`Deleted "${p.name}"`);
        });
        uList.appendChild(row);
      }
    }

    if (factory.length === 0) {
      fList.innerHTML = '<div class="preset-item-meta" style="padding:8px">Yamaha .zgpreset が見つかりませんでした。「Import .zgpreset...」から読み込めます。</div>';
    } else {
      for (const p of factory) {
        const row = document.createElement('div');
        row.className = 'preset-item';
        row.innerHTML = `
          <div>
            <div class="preset-item-name">${escapeHtml(p.name)}</div>
            <div class="preset-item-meta">${escapeHtml(p.category)} · ${p.paramCount} params (.zgpreset)</div>
          </div>
          <div class="preset-item-actions">
            <button class="btn-mini btn-primary">Apply</button>
          </div>
        `;
        row.querySelector('button').addEventListener('click', async () => {
          const r = await window.zg01.applyZgPresetFile(p.filePath);
          if (r.ok) {
            Object.entries(r.updates || {}).forEach(([a, v]) => notifyBindings(Number(a), v));
            showToast(`Applied .zgpreset "${r.name}" (${r.applied} params)`);
          } else {
            showToast(`Error: ${r.error}`);
          }
        });
        fList.appendChild(row);
      }
    }
    renderSlotMappingSelects(user || []);
  }

  // ---- ZG01 本体 [1 / 2 / 3] ボタン アプリ連動マッピング ----
  let cachedUserPresets = [];
  function renderSlotMappingSelects(userPresets) {
    cachedUserPresets = userPresets;
    const selects = document.querySelectorAll('.slot-map-select[data-slot-map]');
    selects.forEach((sel) => {
      const slotIdx = Number(sel.dataset.slotMap);
      const cur = slotMappings.slots?.[slotIdx] || { type: 'none', id: '' };
      const curKey = cur.type === 'none' ? 'none' : `${cur.type}:${cur.id}`;
      sel.innerHTML = '';

      const addOpt = (val, text) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        sel.appendChild(opt);
      };
      addOpt('none', '本体保存のみ（Game FX 切替）');
      addOpt('scene:steam', 'シーン: Steam / PCゲーム配信');
      addOpt('scene:console', 'シーン: PS5 / Switch (HDMI) 配信');
      addOpt('scene:daily', 'シーン: 普段使い・音楽 / 動画鑑賞');
      for (const p of userPresets) {
        addOpt(`user:${p.id}`, `プリセット: ${p.name}`);
      }
      sel.value = Array.from(sel.options).some((o) => o.value === curKey) ? curKey : 'none';
    });
  }

  async function triggerMappedSlotAction(slotIdx, fromHardware) {
    const now = Date.now();
    if (fromHardware && slotIdx === lastAppliedMappedSlot && now - lastMappedTriggerTs < 500) return;
    const entry = slotMappings.slots?.[slotIdx];
    if (!entry || entry.type === 'none') return;
    lastAppliedMappedSlot = slotIdx;
    lastMappedTriggerTs = now;

    if (entry.type === 'scene') {
      if (entry.id === 'steam') document.getElementById('btn-scene-steam')?.click();
      else if (entry.id === 'console') document.getElementById('btn-scene-console')?.click();
      else if (entry.id === 'daily') document.getElementById('btn-scene-daily')?.click();
      return;
    }
    if (entry.type === 'user' && entry.id) {
      const r = await window.zg01.loadPreset(entry.id);
      if (r.ok) {
        Object.entries(r.updates || {}).forEach(([a, v]) => notifyBindings(Number(a), v));
        showToast(`SLOT ${slotIdx + 1} 連動: プリセット「${r.name}」を適用しました`);
      }
    }
  }

  const chkSlotAppLink = document.getElementById('chk-slot-app-link');
  window.zg01.getSlotMappings().then((m) => {
    slotMappings = m;
    if (chkSlotAppLink) chkSlotAppLink.checked = Boolean(slotMappings.enabled);
    renderSlotMappingSelects(cachedUserPresets);
  });

  if (chkSlotAppLink) {
    chkSlotAppLink.addEventListener('change', async () => {
      slotMappings.enabled = chkSlotAppLink.checked;
      await window.zg01.setSlotMappings(slotMappings);
      showToast(slotMappings.enabled ? '物理 1/2/3 ボタンのアプリ連動を ON にしました' : '物理 1/2/3 ボタンのアプリ連動を OFF にしました');
    });
  }

  document.querySelectorAll('.slot-map-select[data-slot-map]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const slotIdx = Number(sel.dataset.slotMap);
      const val = sel.value;
      if (val === 'none') {
        slotMappings.slots[slotIdx] = { type: 'none', id: '', label: '' };
      } else {
        const sep = val.indexOf(':');
        const type = val.slice(0, sep);
        const id = val.slice(sep + 1);
        slotMappings.slots[slotIdx] = { type, id, label: sel.options[sel.selectedIndex]?.textContent || '' };
      }
      await window.zg01.setSlotMappings(slotMappings);
      showToast(`SLOT ${slotIdx + 1} の連動設定を保存しました`);
    });
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  document.getElementById('btn-save-preset').addEventListener('click', async () => {
    const nameInput = document.getElementById('preset-name-input');
    const cat = document.getElementById('preset-cat-select').value;
    const name = nameInput.value.trim() || `Preset ${new Date().toLocaleTimeString()}`;

    let subset = {};
    if (cat === 'MIC DSP') {
      for (const c of controls) {
        if (c.writable && (c.address <= 39 || (c.address >= 288 && c.address <= 307))) {
          subset[c.address] = values[c.address];
        }
      }
    } else if (cat === 'GAME FX') {
      for (const c of controls) {
        if (c.writable && (c.address === 213 || (c.address >= 308 && c.address <= 347))) {
          subset[c.address] = values[c.address];
        }
      }
    } else {
      subset = { ...values };
    }

    await window.zg01.savePreset(name, cat, subset);
    nameInput.value = '';
    refreshPresets();
    showToast(`Saved preset "${name}"`);
  });

  document.getElementById('btn-import-zgpreset').addEventListener('click', async () => {
    const r = await window.zg01.importZgPresetDialog();
    if (r.canceled) return;
    if (r.ok) {
      Object.entries(r.updates || {}).forEach(([a, v]) => notifyBindings(Number(a), v));
      showToast(`Imported .zgpreset "${r.name}" (${r.applied} applied, ${r.skipped} skipped)`);
    } else {
      showToast(`Import error: ${r.error}`);
    }
  });

  refreshPresets();

  // Raw Inspector Table
  const inspectorTbody = document.getElementById('inspector-tbody');
  const inspectorSearch = document.getElementById('inspector-search');

  function renderInspector(filterText = '') {
    const q = filterText.trim().toLowerCase();
    const list = controls.filter((c) => {
      if (!q) return true;
      return (
        String(c.address).includes(q) ||
        (c.device_name || '').toLowerCase().includes(q) ||
        (c.control_name || '').toLowerCase().includes(q)
      );
    }).slice(0, 120);

    inspectorTbody.innerHTML = '';
    for (const c of list) {
      const tr = document.createElement('tr');
      const val = values[c.address] ?? c.def;
      tr.innerHTML = `
        <td class="mono-val" style="text-align:left">${c.address}</td>
        <td style="font-family:var(--font-mono);font-size:11px;color:#93c5fd">${escapeHtml(c.device_name)}</td>
        <td>${escapeHtml(c.control_name || '')}</td>
        <td class="inspector-val-cell"></td>
      `;
      const cell = tr.querySelector('.inspector-val-cell');
      if (!c.writable) {
        cell.innerHTML = `<span class="mono-val" style="color:var(--muted)">RO (${val})</span>`;
      } else if (c.type === 'boolean') {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(val);
        cb.addEventListener('change', () => writeParam(c.address, cb.checked ? 1 : 0));
        cell.appendChild(cb);
      } else {
        const range = document.createElement('input');
        range.type = 'range';
        range.min = c.min;
        range.max = Math.min(c.max, 20000);
        range.value = val;
        const txt = document.createElement('span');
        txt.className = 'mono-val';
        txt.textContent = formatVal(c, val);
        range.addEventListener('input', () => {
          const nv = Number(range.value);
          txt.textContent = formatVal(c, nv);
          writeParam(c.address, nv);
        });
        cell.append(range, txt);
      }
      inspectorTbody.appendChild(tr);
    }
  }
  renderInspector();
  inspectorSearch.addEventListener('input', () => renderInspector(inspectorSearch.value));

  // =========================================================================
  // リアルタイム 20Hz VUメーター描画（ZG01 Bulk IN からのプッシュ受信）
  // =========================================================================
  function dbToPct(db) {
    // -60dB〜0dB の範囲を 0%〜100% のバー長へマッピング
    if (db <= -60) return 0;
    if (db >= 0) return 100;
    return ((db + 60) / 60) * 100;
  }

  function fmtDb(db) {
    return db <= -90 ? '-∞ dB' : `${db.toFixed(1)} dB`;
  }

  const dspMeterIn = document.getElementById('dsp-meter-in');
  const dspMeterInVal = document.getElementById('dsp-meter-in-val');
  const dspMeterOut = document.getElementById('dsp-meter-out');
  const dspMeterOutVal = document.getElementById('dsp-meter-out-val');

  let lastHwMeterTs = 0;

  window.zg01.onMeters((m) => {
    lastHwMeterTs = Date.now();
    if (hwDockView) hwDockView.updateMeters(m);
    // Stream Mix vertical stereo strips
    // MIC ストリップ (0/1) は Stream Send フェーダーが 0 のときでも入力が確認できるよう micIn / micOut もフォールバック表示
    for (let i = 0; i < 8; i++) {
      const dom = meterDom[`stream_${i}`];
      const ch = m.streamMix[i];
      if (dom && ch) {
        let db = ch.db;
        let peakDb = ch.peakDb;
        if (i === 0 && m.micIn) {
          db = Math.max(db, m.micIn.db);
          peakDb = Math.max(peakDb, m.micIn.peakDb);
        } else if (i === 1 && m.micOut) {
          db = Math.max(db, m.micOut.db);
          peakDb = Math.max(peakDb, m.micOut.peakDb);
        }
        dom.fill.style.height = `${dbToPct(db).toFixed(1)}%`;
        dom.peak.style.bottom = `${dbToPct(peakDb).toFixed(1)}%`;
      }
    }

    // Horizontal bus meters
    const setH = (key, db) => {
      const dom = meterDom[key];
      if (!dom) return;
      dom.fill.style.width = `${dbToPct(db).toFixed(1)}%`;
      dom.valEl.textContent = fmtDb(db);
    };
    setH('micIn', m.micIn.db);
    setH('micOut', m.micOut.db);
    setH('pcIn', Math.max(m.pcIn[0].db, m.pcIn[1].db));
    setH('hdmiIn', Math.max(m.hdmiIn[0].db, m.hdmiIn[1].db));
    setH('gameMix', Math.max(m.gameMix[0].db, m.gameMix[1].db));

    // Mic DSP Studio live in/out bar
    dspMeterIn.style.width = `${dbToPct(m.micIn.db).toFixed(1)}%`;
    dspMeterInVal.textContent = fmtDb(m.micIn.db);
    dspMeterOut.style.width = `${dbToPct(m.micOut.db).toFixed(1)}%`;
    dspMeterOutVal.textContent = fmtDb(m.micOut.db);

    if (window.__bridgeViz) {
      const pbDb = Math.max(m.pcIn[0].db, m.pcIn[1].db, m.hdmiIn[0].db, m.hdmiIn[1].db, m.gameMix[0].db, m.gameMix[1].db);
      window.__bridgeViz.state.pbLevel = dbToPct(pbDb) / 100;
      window.__bridgeViz.state.micLevel = dbToPct(m.micIn.db) / 100;
    }
  });

  // =========================================================================
  // リアルタイム 60fps FFT スペクトラム（デフォルトON＋下部ミニスペアナ）＆ AI オートEQ ＆ ルーム音響補正
  // =========================================================================
  const analyzer = new window.ZgAudioAnalyzer();
  analyzer.attachPlaybackCanvases([monEqCanvas, gameEqCanvas]);
  analyzer.attachMicCanvases([micEqCanvas]);

  const miniSpecBar = new window.MiniSpectrumBar(document.getElementById('mini-spectrum-canvas'), 64);
  analyzer.attachPlaybackListener((dbArr, sr) => miniSpecBar.draw(dbArr, sr));

  const btnFftPlayback = document.getElementById('btn-fft-playback');
  const btnFftFooter = document.getElementById('btn-fft-footer');
  const footerFftDot = document.getElementById('footer-fft-dot');

  function syncPlaybackFftUi() {
    const on = analyzer.playback.active;
    const ico = window.zgIcon('activity');
    btnFftPlayback.classList.toggle('active', on);
    btnFftPlayback.innerHTML = `${ico}<span>FFT Spectrum: ${on ? 'ON' : 'OFF'}</span>`;
    btnFftFooter.classList.toggle('active', on);
    btnFftFooter.innerHTML = `${ico}<span>FFT: ${on ? 'ON' : 'OFF'}</span>`;
    footerFftDot.classList.toggle('active', on);
  }

  async function togglePlaybackFft(silent = false) {
    if (analyzer.playback.active) {
      analyzer.stopPlayback();
      syncPlaybackFftUi();
    } else {
      try {
        await analyzer.startPlayback();
        syncPlaybackFftUi();
        if (!silent) showToast('Windows 再生音のリアルタイム FFT スペクトラムを開始しました');
      } catch (e) {
        syncPlaybackFftUi();
        if (!silent) showToast(`FFT 開始エラー: ${e.message}`);
      }
    }
  }

  btnFftPlayback.addEventListener('click', () => togglePlaybackFft(false));
  btnFftFooter.addEventListener('click', () => togglePlaybackFft(false));

  // 起動時にデフォルトで FFT Spectrum（再生音）＆ マイクメーターを自動 ON にする（Live Spectrum 設定 OFF 時は開始しない）
  setTimeout(() => {
    if (window.__appSettings?.showLiveSpectrum !== false && !analyzer.playback.active) {
      togglePlaybackFft(true);
    }
    if (!analyzer.mic.active) {
      analyzer.startMic().then(() => {
        btnFftMic.classList.add('active');
        btnFftMic.innerHTML = `${window.zgIcon('activity')}<span>Mic FFT: ON</span>`;
      }).catch(() => {});
    }
  }, 500);

  // ハードウェア 20Hz メーターが未着/休止中のときは、Web Audio 60fps RMS で全VUメーターをリアルタイム駆動
  let peakMicHold = -120;
  let peakPlayHold = -120;
  analyzer.attachLevelListener(({ playbackDb, micDb }) => {
    if (Date.now() - lastHwMeterTs < 1000) return; // ハードウェアメーターが生きている間はそちらを優先

    if (micDb !== null) {
      peakMicHold = micDb > peakMicHold ? micDb : Math.max(-120, peakMicHold - 0.6);
      const pct = dbToPct(micDb).toFixed(1);
      const pkPct = dbToPct(peakMicHold).toFixed(1);
      for (const idx of [0, 1]) {
        const dom = meterDom[`stream_${idx}`];
        if (dom) {
          dom.fill.style.height = `${pct}%`;
          dom.peak.style.bottom = `${pkPct}%`;
        }
      }
      ['micIn', 'micOut'].forEach((k) => {
        const dom = meterDom[k];
        if (dom) { dom.fill.style.width = `${pct}%`; dom.valEl.textContent = fmtDb(micDb); }
      });
      dspMeterIn.style.width = `${pct}%`;
      dspMeterInVal.textContent = fmtDb(micDb);
      dspMeterOut.style.width = `${pct}%`;
      dspMeterOutVal.textContent = fmtDb(micDb);
    }

    if (playbackDb !== null) {
      peakPlayHold = playbackDb > peakPlayHold ? playbackDb : Math.max(-120, peakPlayHold - 0.6);
      const pct = dbToPct(playbackDb).toFixed(1);
      const pkPct = dbToPct(peakPlayHold).toFixed(1);
      for (const idx of [4, 5]) {
        const dom = meterDom[`stream_${idx}`];
        if (dom) {
          dom.fill.style.height = `${pct}%`;
          dom.peak.style.bottom = `${pkPct}%`;
        }
      }
      ['pcIn', 'gameMix'].forEach((k) => {
        const dom = meterDom[k];
        if (dom) { dom.fill.style.width = `${pct}%`; dom.valEl.textContent = fmtDb(playbackDb); }
      });
    }

    // STREAM OUT (6/7) は MIC と GAME の合成目安を表示
    const sumDb = Math.max(micDb ?? -120, playbackDb ?? -120);
    const sumPct = dbToPct(sumDb).toFixed(1);
    const sumPk = dbToPct(Math.max(peakMicHold, peakPlayHold)).toFixed(1);
    for (const idx of [6, 7]) {
      const dom = meterDom[`stream_${idx}`];
      if (dom) {
        dom.fill.style.height = `${sumPct}%`;
        dom.peak.style.bottom = `${sumPk}%`;
      }
    }
  });

  const btnFftMic = document.getElementById('btn-fft-mic');
  btnFftMic.addEventListener('click', async () => {
    const ico = window.zgIcon('activity');
    if (analyzer.mic.active) {
      analyzer.stopMic();
      btnFftMic.classList.remove('active');
      btnFftMic.innerHTML = `${ico}<span>Mic FFT: OFF</span>`;
    } else {
      try {
        await analyzer.startMic();
        btnFftMic.classList.add('active');
        btnFftMic.innerHTML = `${ico}<span>Mic FFT: ON</span>`;
        showToast('マイク入力のリアルタイム FFT スペクトラムを開始しました');
      } catch (e) {
        showToast(`Mic FFT エラー: ${e.message}`);
      }
    }
  });

  // 汎用 3秒オートEQ 実行ヘルパー
  async function triggerAutoEq(btn, sourceKind, eqDefs, enableAddrs, profileSelectId, label) {
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    try {
      const profile = document.getElementById(profileSelectId).value;
      const bands = eqDefs.map((b) => ({
        freq: values[b.freq] ?? 1000,
        gainAddr: b.gain,
      }));
      const results = await analyzer.analyzeAndComputeAutoEq(sourceKind, bands, profile, (pct) => {
        btn.innerHTML = `${window.zgIcon('sparkles')}<span>解析中 ${pct}%...</span>`;
      });
      // 対象 EQ スイッチも自動で ON にして一括適用
      const batch = [
        ...enableAddrs.map((addr) => ({ address: addr, userValue: 1 })),
        ...results.map((r) => ({ address: r.address, userValue: r.userValue })),
      ];
      const res = await window.zg01.setParamsBatch(batch);
      if (res && res.updates) {
        Object.entries(res.updates).forEach(([a, v]) => notifyBindings(Number(a), v));
      }
      if (sourceKind === 'playback') syncPlaybackFftUi();
      else if (sourceKind === 'mic' && analyzer.mic.active) {
        btnFftMic.classList.add('active');
        btnFftMic.innerHTML = `${window.zgIcon('activity')}<span>Mic FFT: ON</span>`;
      }
      showToast(`${label} を自動最適化しました`);
    } catch (e) {
      showToast(`Auto-EQ: ${e.message}`);
    } finally {
      btn.innerHTML = origHtml;
      btn.disabled = false;
    }
  }

  document.getElementById('btn-autoeq-mon').addEventListener('click', (e) => {
    triggerAutoEq(e.currentTarget, 'playback', monEqBandDefs, [238], 'autoeq-playback-profile', 'Monitor 4-Band EQ');
  });

  document.getElementById('btn-autoeq-game').addEventListener('click', (e) => {
    triggerAutoEq(e.currentTarget, 'playback', gameEqBandDefs, [157, 213], 'autoeq-playback-profile', 'Game 10-Band EQ');
  });

  document.getElementById('btn-autoeq-mic').addEventListener('click', (e) => {
    triggerAutoEq(e.currentTarget, 'mic', micEqBandDefs, [17], 'autoeq-mic-profile', 'Mic 4-Band EQ');
  });

  // リスニングルーム音響自動フラット化 ＆ 左右分離バランス測定
  document.getElementById('btn-room-calib').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    try {
      const bands = gameEqBandDefs.map((b) => ({
        freq: values[b.freq] ?? 1000,
        gainAddr: b.gain,
      }));
      const { eqResults, balance } = await analyzer.runRoomCalibration(bands, (step) => {
        if (step.phase === 'L') btn.innerHTML = `${window.zgIcon('radio')}<span>左(L) 測定中...</span>`;
        else if (step.phase === 'R') btn.innerHTML = `${window.zgIcon('radio')}<span>右(R) 測定中...</span>`;
        else btn.innerHTML = `${window.zgIcon('radio')}<span>${step.freq}Hz (${step.index}/${step.total})</span>`;
      });
      const batch = [
        { address: 157, userValue: 1 },
        { address: 213, userValue: 1 },
        ...eqResults.map((r) => ({ address: r.address, userValue: r.userValue })),
      ];
      const res = await window.zg01.setParamsBatch(batch);
      if (res && res.updates) {
        Object.entries(res.updates).forEach(([a, v]) => notifyBindings(Number(a), v));
      }
      const lrMsg = Math.abs(balance.diffDb) <= 0.4
        ? `左右バランス良好 (${balance.diffDb > 0 ? '+' : ''}${balance.diffDb}dB)`
        : `L/R差 ${balance.diffDb > 0 ? '+' : ''}${balance.diffDb}dB (推奨バランス L:${balance.recLeftPct}% / R:${balance.recRightPct}%)`;
      showToast(`ルーム音響フラット化完了！ ${lrMsg}`);
    } catch (err) {
      showToast(`ルーム測定エラー: ${err.message}`);
    } finally {
      btn.innerHTML = origHtml;
      btn.disabled = false;
    }
  });

  // =========================================================================
  // TAB 5: 16パッド・ローリングサンプラー ＆ 鼻歌リアルタイム楽器シンセ
  // =========================================================================
  const PAD_KEYS = ['1', '2', '3', '4', 'Q', 'W', 'E', 'R', 'A', 'S', 'D', 'F', 'Z', 'X', 'C', 'V'];
  const sampler = new window.ZgSamplerEngine();
  let selectedPadIdx = 0;

  const padGridEl = document.getElementById('sampler-pad-grid');
  const padEls = [];

  function renderPadCell(idx) {
    const pad = sampler.pads[idx];
    const el = padEls[idx];
    if (!el) return;
    el.classList.toggle('loaded', Boolean(pad.buffer));
    el.classList.toggle('selected', idx === selectedPadIdx);
    el.classList.toggle('playing', pad.activeSources.size > 0);
    const dur = pad.buffer ? `${pad.buffer.duration.toFixed(2)}s` : 'EMPTY';
    const flags = [
      pad.loop ? '🔁' : '',
      pad.reverse ? '◀' : '',
      pad.pitch !== 0 ? `${pad.pitch > 0 ? '+' : ''}${pad.pitch}st` : '',
    ].filter(Boolean).join(' ');
    el.innerHTML = `
      <div class="pad-top">
        <span class="pad-key">${PAD_KEYS[idx]}</span>
        <span>${flags || dur}</span>
      </div>
      <div class="pad-name">${escapeHtml(pad.name)}</div>
      <div class="pad-meta">${pad.buffer ? dur : '未割当'}</div>
    `;
  }

  function syncPadEditor() {
    const pad = sampler.pads[selectedPadIdx];
    document.getElementById('sel-pad-badge').textContent = `PAD ${selectedPadIdx + 1} (${PAD_KEYS[selectedPadIdx]})`;
    document.getElementById('pad-edit-name').value = pad.name;
    document.getElementById('pad-edit-pitch').value = pad.pitch;
    document.getElementById('pad-pitch-val').textContent = `${pad.pitch > 0 ? '+' : ''}${pad.pitch} st`;
    document.getElementById('pad-edit-vol').value = Math.round(pad.volume * 100);
    document.getElementById('pad-vol-val').textContent = `${Math.round(pad.volume * 100)}%`;
    document.getElementById('pad-edit-loop').innerHTML = `${window.zgIcon('repeat')}<span>Loop: ${pad.loop ? 'ON' : 'OFF'}</span>`;
    document.getElementById('pad-edit-loop').classList.toggle('btn-primary', pad.loop);
    document.getElementById('pad-edit-rev').innerHTML = `${window.zgIcon('rewind')}<span>Reverse: ${pad.reverse ? 'ON' : 'OFF'}</span>`;
    document.getElementById('pad-edit-rev').classList.toggle('btn-primary', pad.reverse);
    padEls.forEach((_, i) => renderPadCell(i));
  }

  for (let i = 0; i < 16; i++) {
    const btn = document.createElement('button');
    btn.className = 'sampler-pad';
    btn.addEventListener('mousedown', () => {
      selectedPadIdx = i;
      syncPadEditor();
      sampler.triggerPad(i);
    });
    padGridEl.appendChild(btn);
    padEls.push(btn);
  }

  sampler.onPadStateChange = (idx) => {
    renderPadCell(idx);
    if (idx === selectedPadIdx) {
      document.getElementById('pad-edit-name').value = sampler.pads[idx].name;
    }
  };

  // 初期状態ですぐ叩いて遊べるよう内蔵キットを自動装填
  sampler.loadBuiltInKit();
  syncPadEditor();

  // ローリング録音トグル（再生音 / マイク）
  const btnRollPlay = document.getElementById('btn-roll-playback');
  const btnRollMic = document.getElementById('btn-roll-mic');

  function updateRollButtons() {
    btnRollPlay.classList.toggle('active', sampler.captureKind === 'playback');
    btnRollPlay.innerHTML = `${window.zgIcon('record')}<span>再生音15秒録音: ${sampler.captureKind === 'playback' ? 'ON' : 'OFF'}</span>`;
    btnRollMic.classList.toggle('active', sampler.captureKind === 'mic');
    btnRollMic.innerHTML = `${window.zgIcon('mic')}<span>マイク15秒録音: ${sampler.captureKind === 'mic' ? 'ON' : 'OFF'}</span>`;
  }

  btnRollPlay.addEventListener('click', async () => {
    if (sampler.captureKind === 'playback') {
      sampler.stopRollingCapture();
      updateRollButtons();
    } else {
      try {
        await sampler.startRollingCapture('playback');
        updateRollButtons();
        showToast('再生音の常時15秒ローリング録音を開始しました！「直近○秒を録る」で即サンプリングできます');
      } catch (e) {
        showToast(`録音開始エラー: ${e.message}`);
      }
    }
  });

  btnRollMic.addEventListener('click', async () => {
    if (sampler.captureKind === 'mic') {
      sampler.stopRollingCapture();
      updateRollButtons();
    } else {
      try {
        await sampler.startRollingCapture('mic');
        updateRollButtons();
        showToast('マイクの常時15秒ローリング録音を開始しました！');
      } catch (e) {
        showToast(`マイク録音エラー: ${e.message}`);
      }
    }
  });

  document.getElementById('btn-load-kit').addEventListener('click', () => {
    sampler.loadBuiltInKit();
    syncPadEditor();
    showToast('内蔵ドラム＆配信SEキット (PAD 1〜8) を装填しました！');
  });

  document.getElementById('btn-sampler-stop-all').addEventListener('click', () => {
    sampler.stopAll();
    showToast('全パッドの再生を停止しました');
  });

  [
    { id: 'btn-cap-2s', sec: 2 },
    { id: 'btn-cap-5s', sec: 5 },
    { id: 'btn-cap-10s', sec: 10 },
  ].forEach(({ id, sec }) => {
    document.getElementById(id).addEventListener('click', () => {
      try {
        sampler.captureRecentToPad(selectedPadIdx, sec, true);
        syncPadEditor();
        showToast(`直近 ${sec}秒を PAD ${selectedPadIdx + 1} へサンプリング（自動無音トリム済）！`);
      } catch (e) {
        showToast(e.message);
      }
    });
  });

  document.getElementById('sampler-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const ab = await file.arrayBuffer();
      await sampler.loadFileToPad(selectedPadIdx, ab, file.name);
      syncPadEditor();
      showToast(`"${file.name}" を PAD ${selectedPadIdx + 1} へ読み込みました`);
    } catch (err) {
      showToast(`ファイル読込エラー: ${err.message}`);
    }
    e.target.value = '';
  });

  // 選択中パッドのエディタ操作
  document.getElementById('pad-edit-name').addEventListener('input', (e) => {
    sampler.pads[selectedPadIdx].name = e.target.value || `PAD ${selectedPadIdx + 1}`;
    renderPadCell(selectedPadIdx);
  });
  document.getElementById('pad-edit-pitch').addEventListener('input', (e) => {
    const p = Number(e.target.value);
    sampler.pads[selectedPadIdx].pitch = p;
    document.getElementById('pad-pitch-val').textContent = `${p > 0 ? '+' : ''}${p} st`;
    renderPadCell(selectedPadIdx);
  });
  document.getElementById('pad-edit-pitch').addEventListener('dblclick', () => {
    sampler.pads[selectedPadIdx].pitch = 0;
    syncPadEditor();
  });
  document.getElementById('pad-edit-vol').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    sampler.pads[selectedPadIdx].volume = v / 100;
    document.getElementById('pad-vol-val').textContent = `${v}%`;
  });
  document.getElementById('pad-edit-loop').addEventListener('click', () => {
    sampler.pads[selectedPadIdx].loop = !sampler.pads[selectedPadIdx].loop;
    syncPadEditor();
  });
  document.getElementById('pad-edit-rev').addEventListener('click', () => {
    sampler.pads[selectedPadIdx].reverse = !sampler.pads[selectedPadIdx].reverse;
    syncPadEditor();
  });
  document.getElementById('pad-edit-trim').addEventListener('click', () => {
    if (sampler.autoTrimPad(selectedPadIdx)) {
      syncPadEditor();
      showToast(`PAD ${selectedPadIdx + 1} の無音をトリミングしました`);
    }
  });
  document.getElementById('pad-edit-clear').addEventListener('click', () => {
    sampler.clearPad(selectedPadIdx);
    syncPadEditor();
  });

  // キーボードで 16 パッド演奏（サンプラータブ表示中＆入力欄フォーカス外）
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (!document.getElementById('view-sampler').classList.contains('active')) return;
    if (!document.getElementById('sampler-kbd-enable').checked) return;
    const idx = PAD_KEYS.indexOf(e.key.toUpperCase());
    if (idx >= 0) {
      selectedPadIdx = idx;
      syncPadEditor();
      sampler.triggerPad(idx);
    }
  });

  // ---- 鼻歌リアルタイム楽器シンセ (Hum-to-Instrument) ----
  const humSynth = new window.ZgHumSynth();
  humSynth.onStatusText = (msg) => showToast(msg);
  const btnHumToggle = document.getElementById('btn-hum-toggle');
  const humNoteNameEl = document.getElementById('hum-note-name');
  const humFreqValEl = document.getElementById('hum-freq-val');
  const humRmsBarEl = document.getElementById('hum-rms-bar');

  // 2オクターブのミニ鍵盤 (C3=48 .. B4=71) を構築
  const miniPianoEl = document.getElementById('hum-mini-piano');
  const pianoKeyMap = new Map();
  const blackOffsets = new Set([1, 3, 6, 8, 10]);
  for (let midi = 48; midi <= 71; midi++) {
    const isBlack = blackOffsets.has(midi % 12);
    const keyBtn = document.createElement('button');
    keyBtn.className = `piano-key${isBlack ? ' black' : ''}`;
    keyBtn.textContent = midi % 12 === 0 ? `C${Math.floor(midi / 12) - 1}` : '';
    keyBtn.addEventListener('mousedown', () => humSynth.previewNote(midi));
    miniPianoEl.appendChild(keyBtn);
    pianoKeyMap.set(midi, keyBtn);
  }

  humSynth.onNoteUpdate = ({ midi, noteName, freq, rms }) => {
    humNoteNameEl.textContent = noteName;
    humFreqValEl.textContent = freq > 0 ? `${freq.toFixed(1)} Hz` : '0 Hz';
    humRmsBarEl.style.width = `${Math.min(100, Math.round(rms * 420))}%`;
    pianoKeyMap.forEach((el, m) => el.classList.toggle('active', m === midi));
  };

  btnHumToggle.addEventListener('click', async () => {
    if (humSynth.running) {
      humSynth.stop();
      btnHumToggle.innerHTML = `${window.zgIcon('mic')}<span>鼻歌演奏 START</span>`;
      btnHumToggle.classList.remove('btn-danger-toggle', 'active');
      btnHumToggle.classList.add('btn-primary');
    } else {
      try {
        await humSynth.start();
        btnHumToggle.innerHTML = `${window.zgIcon('stop')}<span>鼻歌演奏 STOP</span>`;
        btnHumToggle.classList.remove('btn-primary');
        btnHumToggle.classList.add('btn-danger-toggle', 'active');
        showToast('鼻歌リアルタイム演奏を開始しました！マイクに向かって歌ってみてください');
      } catch (e) {
        showToast(`マイク取得エラー: ${e.message}`);
      }
    }
  });

  document.querySelectorAll('#hum-inst-grid .inst-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#hum-inst-grid .inst-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      humSynth.instrument = btn.dataset.inst;
      humSynth.previewNote(60, 260); // 選んだ音色を C4 で軽くプレビュー
    });
  });

  document.getElementById('hum-key-select').addEventListener('change', (e) => {
    humSynth.rootKey = Number(e.target.value);
  });
  document.getElementById('hum-scale-select').addEventListener('change', (e) => {
    humSynth.scale = e.target.value;
  });
  document.getElementById('hum-oct-slider').addEventListener('input', (e) => {
    humSynth.octaveShift = Number(e.target.value);
    document.getElementById('hum-oct-val').textContent = `${humSynth.octaveShift > 0 ? '+' : ''}${humSynth.octaveShift}`;
  });
  document.getElementById('hum-gate-slider').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    humSynth.gateThreshold = v / 1000;
    document.getElementById('hum-gate-val').textContent = String(v);
  });
  document.getElementById('hum-vol-slider').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    humSynth.setVolume(v / 100);
    document.getElementById('hum-vol-val').textContent = `${v}%`;
  });

  // 1ボタン・オリジナル自動リフ演奏（著作権フリー）
  document.querySelectorAll('#hum-riff-bar [data-riff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const loop = document.getElementById('hum-riff-loop').checked;
      humSynth.playRiff(btn.dataset.riff, loop);
    });
  });
  document.getElementById('btn-riff-stop').addEventListener('click', () => {
    humSynth.stopRiff();
  });

  // 鼻歌・リフ演奏を直接録音 → 左の選択中パッドへ自動無音トリムして格納！
  const btnHumRecPad = document.getElementById('btn-hum-rec-pad');
  const instLabelMap = { guitar: 'GUITAR', piano: 'PIANO', ymo: 'YMO', bass: 'BASS', chip: '8-BIT' };
  btnHumRecPad.addEventListener('click', () => {
    if (!humSynth.isRecording) {
      humSynth.startRecording();
      btnHumRecPad.classList.add('active');
      btnHumRecPad.innerHTML = `${window.zgIcon('stop')}<span>録音終了 → PAD ${selectedPadIdx + 1}</span>`;
      showToast(`PAD ${selectedPadIdx + 1} へシンセ録音開始！鼻歌やリフを弾いて、終わったらもう一度押してください`);
    } else {
      const ab = humSynth.stopRecording();
      btnHumRecPad.classList.remove('active');
      btnHumRecPad.innerHTML = `${window.zgIcon('record')}<span>パッドへ録音</span>`;
      if (ab) {
        const tag = instLabelMap[humSynth.instrument] || 'HUM';
        sampler.assignExternalBuffer(selectedPadIdx, ab, `${tag} RIFF`, true);
        syncPadEditor();
        showToast(`演奏を PAD ${selectedPadIdx + 1} へ取り込みました（Loop ON で無限セッション可能）`);
      } else {
        showToast('録音データが短すぎるため取り込めませんでした');
      }
    }
  });
  // =========================================================================
  // アナログコンソール テーマ・CRTスコープ・物理計器・10パターン連携
  // =========================================================================
  const THEME_STORAGE_KEY = 'zg_theme_mode';
  function applyThemeMode(mode) {
    const isBridge = mode !== 'std';
    document.body.classList.toggle('theme-bridge', isBridge);
    document.querySelectorAll('#theme-mode-switch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.themeMode === (isBridge ? 'bridge' : 'std'));
    });
    try { localStorage.setItem(THEME_STORAGE_KEY, isBridge ? 'bridge' : 'std'); } catch (_) {}
  }
  applyThemeMode(localStorage.getItem(THEME_STORAGE_KEY) || 'bridge');
  document.querySelectorAll('#theme-mode-switch .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyThemeMode(btn.dataset.themeMode);
      showToast(btn.dataset.themeMode === 'bridge' ? 'アナログコンソールモード (ANALOG)' : '標準ダークテーマ (STD)');
    });
  });

  // 1) トップページ中央：CRT オーディオスコープ / プロ・アナライザー / 音楽解析（3切替対応）
  const bridgeRadarContainer = document.getElementById('bridge-radar-container');
  const proVizContainer = document.getElementById('pro-visualizer-container');
  const musicVizContainer = document.getElementById('music-visualizer-container');
  const bridgeViz = (bridgeRadarContainer && window.LeijiBridgeVisualizer)
    ? new window.LeijiBridgeVisualizer(bridgeRadarContainer, {
        onNavigateTab: (tabId) => {
          document.querySelector(`#main-tabs .tab[data-tab="${tabId}"]`)?.click();
        },
      })
    : null;
  window.__bridgeViz = bridgeViz;

  const proViz = (proVizContainer && window.ProMasteringVisualizer)
    ? new window.ProMasteringVisualizer(proVizContainer, {
        getStereoSource: () => (window.__effetuneDsp?.running ? window.__effetuneDsp : analyzer?.playback) || null,
      })
    : null;

  const musicViz = (musicVizContainer && window.MusicAiVisualizer)
    ? new window.MusicAiVisualizer(musicVizContainer, {
        getEffeTune: () => window.__effetuneDsp || null,
        getFallbackPlayback: () => analyzer?.playback || null,
      })
    : null;

  const TOP_VIZ_STORAGE_KEY = 'zg_top_viz_mode';
  function applyTopVizMode(mode) {
    const m = (mode === 'pro' || mode === 'music') ? mode : 'crt';
    bridgeRadarContainer?.classList.toggle('hidden', m !== 'crt');
    proVizContainer?.classList.toggle('hidden', m !== 'pro');
    musicVizContainer?.classList.toggle('hidden', m !== 'music');
    document.querySelectorAll('#top-viz-mode-switch [data-top-viz]').forEach((b) => {
      b.classList.toggle('active', b.dataset.topViz === m);
    });
    if (proViz) {
      proViz.setActive(m === 'pro');
      if (m === 'pro') setTimeout(() => proViz.resize(), 20);
    }
    if (musicViz) {
      musicViz.setActive(m === 'music');
      if (m === 'music') setTimeout(() => musicViz.resize(), 20);
    }
    if ((m === 'pro' || m === 'music') && !analyzer.playback.active) {
      togglePlaybackFft(true);
    }
    try { localStorage.setItem(TOP_VIZ_STORAGE_KEY, m); } catch (_) {}
  }
  document.querySelectorAll('#top-viz-mode-switch [data-top-viz]').forEach((btn) => {
    btn.addEventListener('click', () => applyTopVizMode(btn.dataset.topViz));
  });

  // ビジュアライザー解析ソース切替：PC再生音 (WASAPI ループバック) / HDMI (ZG01 Streaming 入力)
  async function applyVizSourceMode(srcMode, userTriggered = false) {
    const mode = srcMode === 'hdmi' ? 'hdmi' : 'loopback';
    document.querySelectorAll('#top-viz-src-switch [data-viz-src]').forEach((b) => {
      b.classList.toggle('active', b.dataset.vizSrc === mode);
    });
    try {
      if (mode === 'hdmi') {
        // ZG01 本体の HDMI → USB Streaming 送りを有効化（ミュート解除）
        await window.zg01.setParamsBatch([
          { address: 259, userValue: 0 }, // HDMI Mute OFF
          { address: 281, userValue: 1 }, // HDMI Stream Out ON
          { address: 275, userValue: 0 }, // Stream Out Mute OFF
          { address: 374, userValue: 0 }, // To PC Streaming Mute OFF
        ]);
        notifyBindings(259, 0);
        notifyBindings(281, 1);
        notifyBindings(275, 0);
        notifyBindings(374, 0);
      }
      await analyzer.switchPlaybackSource(mode);
      if (userTriggered) {
        showToast(mode === 'hdmi'
          ? '解析ソース：HDMI (ZG01 Streaming) に切替しました（HDMI 1/2 の波形・コードを表示）'
          : '解析ソース：PC 再生音 (WASAPI ループバック) に切替しました');
      }
    } catch (err) {
      if (userTriggered) showToast(`解析ソース切替エラー: ${err.message}`);
    }
  }
  document.querySelectorAll('#top-viz-src-switch [data-viz-src]').forEach((btn) => {
    btn.addEventListener('click', () => applyVizSourceMode(btn.dataset.vizSrc, true));
  });
  window.addEventListener('resize', () => {
    if (proViz && proViz.active) proViz.resize();
    if (musicViz && musicViz.active) musicViz.resize();
  });
  applyTopVizMode(localStorage.getItem(TOP_VIZ_STORAGE_KEY) || 'crt');

  const bridgeFftBuf = new Uint8Array(128);
  function syncBridgeTelemetry() {
    if (!bridgeViz) return;
    let fftBins = null;
    if (gpuEqEngine && gpuEqEngine.running && gpuEqEngine.analyser) {
      gpuEqEngine.analyser.getByteFrequencyData(bridgeFftBuf);
      fftBins = bridgeFftBuf;
    }
    const activeSoftPresetBtn = document.querySelector('#soft-vc-preset-grid .vfx-variant-btn.active .vfx-var-name');
    bridgeViz.updateState({
      connected: Boolean(lastStatusObj?.connected),
      model: lastStatusObj?.deviceInfo?.model || 'ZG01',
      outMode: values[232] ? 'SP' : 'HP',
      hdmiCh: values[258] ? 2 : 1,
      micMuted: Boolean(values[1]),
      p48v: Boolean(values[0]),
      physMicPct: Math.round(((Number(values[40]) || 0) / 127) * 100),
      gpuEqRunning: Boolean(gpuEqEngine && gpuEqEngine.running),
      gpuEqPhase: gpuEqEngine?.mode || 'linear-fir',
      gpuEqBypass: Boolean(gpuEqEngine?.fx?.bypass),
      gpuEqWidth: Number(gpuEqEngine?.fx?.stereoWidth ?? 100),
      gpuEqWarmth: Number(gpuEqEngine?.fx?.warmth ?? 0),
      gpuEqSub: Number(gpuEqEngine?.fx?.subBass ?? 0),
      gpuEqCrossfeed: Number(gpuEqEngine?.fx?.crossfeed ?? 0),
      zgGameFxOn: Boolean(values[157]),
      zgMonEqOn: Boolean(values[238]),
      softVcRunning: Boolean(softVc && softVc.running && !softVc.testingLoop),
      softVcPresetName: activeSoftPresetBtn?.textContent || '',
      zgVfxOn: Boolean(values[44] || values[47] || values[59] || values[66] || values[76]),
      fftBins,
    });
  }
  setInterval(syncBridgeTelemetry, 180);
  syncBridgeTelemetry();

  // 2) トップページ・クイック音量スロットル4連 (HP / SP / VOICE / GAME)
  const quickKnobBindings = [
    { id: 'qk-hp-vol', valId: 'qk-hp-val', addr: 233, label: 'HP 音量', def: 80 },
    { id: 'qk-sp-vol', valId: 'qk-sp-val', addr: 234, label: 'SP 音量', def: 80 },
    { id: 'qk-voice-vol', valId: 'qk-voice-val', addr: 235, label: '通話 VOICE', def: 88 },
    { id: 'qk-game-vol', valId: 'qk-game-val', addr: 236, label: 'ゲーム GAME', def: 103 },
  ];
  for (const qk of quickKnobBindings) {
    const inputEl = document.getElementById(qk.id);
    const lblEl = document.getElementById(qk.valId);
    if (!inputEl) continue;
    inputEl.addEventListener('input', () => writeParam(qk.addr, Number(inputEl.value)));
    bindAddress(qk.addr, (v) => {
      const nv = Number(v) || 0;
      inputEl.value = String(nv);
      if (lblEl) lblEl.textContent = `${qk.label} (${Math.round((nv / 127) * 100)}%)`;
    });
    if (window.LeijiControls) {
      window.LeijiControls.attachLeijiMeterKnob(inputEl, {
        defaultValue: qk.def,
        redZonePct: 0.82,
        size: 88,
        compact: true,
        formatLcd: (v) => `${Math.round((v / 127) * 100)}%`,
      });
    }
  }

  // 3) アプリ全タブのフェーダー・スライダー・チェックボックスをカスタム物理計器へ一括変換
  if (window.LeijiControls) {
    window.LeijiControls.upgradeAllControls(document);
  }

  // 4) ワンクリック 10 パターンシーンプリセット
  async function launchGpuEqPresetScene({ cardId, title, code, phase, presetName, eqPhaseMode, extraFx, hpOnly }) {
    document.querySelectorAll('.scene-card').forEach((c) => c.classList.remove('active-scene'));
    document.getElementById(cardId)?.classList.add('active-scene');
    if (hpOnly) await writeParam(232, 0);
    if (document.getElementById('chk-pb-gpu-autobypass')?.checked) {
      await writeParam(157, 0);
      await writeParam(238, 0);
    }
    const gpuTabBtn = document.querySelector('#pb-engine-switch .seg-btn[data-pb-engine="gpu"]');
    if (gpuTabBtn) gpuTabBtn.click();
    if (eqPhaseMode) {
      const phBtn = document.querySelector(`#gpu-eq-phase-switch .seg-btn[data-eq-phase="${eqPhaseMode}"]`);
      if (phBtn) phBtn.click();
    }
    const prBtns = Array.from(document.querySelectorAll('#gpu-eq-presets .vfx-variant-btn'));
    const matchBtn = prBtns.find((b) => (b.textContent || '').includes(presetName));
    if (matchBtn) matchBtn.click();
    if (extraFx && gpuEqEngine) {
      gpuEqEngine.setFx(extraFx);
    }
    if (gpuEqEngine && !gpuEqEngine.running) {
      document.getElementById('btn-gpu-eq-toggle')?.click();
    }
    bridgeViz?.triggerLaunchSequence(title, code, phase);
    showToast(`適用完了：${title}`);
  }

  document.getElementById('btn-scene-hifi')?.addEventListener('click', () => {
    launchGpuEqPresetScene({
      cardId: 'scene-card-hifi',
      title: '極上 Hi-Fi 音楽鑑賞',
      code: '// LINEAR-PHASE FIR 1024-TAP ACTIVE',
      phase: 'cyan',
      presetName: 'Hi-Fi Audiophile',
      eqPhaseMode: 'linear-fir',
    });
  });

  document.getElementById('btn-scene-fps')?.addEventListener('click', () => {
    launchGpuEqPresetScene({
      cardId: 'scene-card-fps',
      title: 'FPS ガチ足音モード',
      code: '// MIN-PHASE FOOTSTEPS PRO ACTIVE',
      phase: 'crimson',
      presetName: 'FPS Footsteps Pro',
      eqPhaseMode: 'min-phase',
      hpOnly: true,
    });
  });

  document.getElementById('btn-scene-cinema')?.addEventListener('click', () => {
    launchGpuEqPresetScene({
      cardId: 'scene-card-cinema',
      title: '深夜シネマ / 小音量リッチ',
      code: '// CROSSFEED + LOUDNESS ACTIVE',
      phase: 'emerald',
      presetName: 'Late Night Loudness',
      eqPhaseMode: 'linear-fir',
      extraFx: { crossfeed: 35 },
      hpOnly: true,
    });
  });

  document.getElementById('btn-scene-edm')?.addEventListener('click', () => {
    launchGpuEqPresetScene({
      cardId: 'scene-card-edm',
      title: '重低音クラブ / EDM',
      code: '// SUB-BASS HARMONIC ACTIVE',
      phase: 'amber',
      presetName: 'Deep Sub-Bass',
      eqPhaseMode: 'linear-fir',
    });
  });

  document.getElementById('btn-scene-fukuyama')?.addEventListener('click', async () => {
    const picker = document.getElementById('scene-vc-preset-picker');
    if (picker) picker.value = 'fukuyama-radio';
    document.getElementById('btn-scene-vc-call')?.click();
    document.querySelectorAll('.scene-card').forEach((c) => c.classList.remove('active-scene'));
    document.getElementById('scene-card-fukuyama')?.classList.add('active-scene');
    bridgeViz?.triggerLaunchSequence('福山雅治風ボイチェン稼働', '// SOFT VOICE CHANGER : RADIO IKEBO', 'magenta');
  });

  document.getElementById('btn-scene-reset-all')?.addEventListener('click', async () => {
    document.querySelectorAll('.scene-card').forEach((c) => c.classList.remove('active-scene'));
    document.getElementById('scene-card-reset-all')?.classList.add('active-scene');
    if (gpuEqEngine && gpuEqEngine.running) {
      document.getElementById('btn-gpu-eq-toggle')?.click();
    }
    if (softVc && softVc.running) {
      document.getElementById('btn-soft-vc-toggle')?.click();
    }
    await writeParam(1, 0);
    await writeParam(44, 0);
    await writeParam(47, 0);
    await writeParam(59, 0);
    await writeParam(66, 0);
    await writeParam(76, 0);
    if (window.zg01?.winAudio?.setZg01Default) {
      await window.zg01.winAudio.setZg01Default();
    }
    bridgeViz?.triggerLaunchSequence('通常状態へ完全復帰', '// ALL SYSTEMS NORMALIZED : ZG01 DIRECT', 'emerald');
    showToast('全エフェクトを停止し、Windows 出力を スピーカー (Yamaha ZG01) へ戻しました');
  });

  document.getElementById('btn-scene-steam')?.addEventListener('click', () => {
    bridgeViz?.triggerLaunchSequence('Steam / PC ゲーム配信', '// STREAM MIX : PC GAME + MIC + DISCORD', 'amber');
  });
  document.getElementById('btn-scene-console')?.addEventListener('click', () => {
    bridgeViz?.triggerLaunchSequence('PS5 / Switch HDMI 配信', '// HDMI STREAM READY', 'cyan');
  });
  document.getElementById('btn-scene-daily')?.addEventListener('click', () => {
    bridgeViz?.triggerLaunchSequence('普段使い・音楽 / 動画鑑賞', '// PLAYBACK & MONITOR MODE', 'emerald');
  });
  document.getElementById('btn-scene-vc-call')?.addEventListener('click', () => {
    bridgeViz?.triggerLaunchSequence('ボイチェン通話モード', '// VOICE CHANGER : CABLE INPUT ACTIVE', 'magenta');
  });

  // =========================================================================
  // ライトデザイン設定画面（終了動作・常駐・外観・言語・Live Spectrum・アップデート）
  // =========================================================================
  const settingsModal = document.getElementById('settings-modal');
  const btnSettingsOpen = document.getElementById('btn-settings-open');
  const btnSettingsClose = document.getElementById('btn-settings-close');
  const lsUpdDot = document.getElementById('ls-upd-dot');
  const chkSetShowSyncToast = document.getElementById('set-show-sync-toast');
  const chkSetLiveSpectrum = document.getElementById('set-live-spectrum');
  const chkSetAutoUpdate = document.getElementById('set-auto-update');

  window.__appSettings = {
    closeBehavior: 'ask',
    autoCheckUpdate: true,
    showLiveSpectrum: true,
    showSyncToast: false,
    themeMode: localStorage.getItem(THEME_STORAGE_KEY) || 'bridge',
    lang: window.zgI18n?.getLang?.() || 'ja',
  };

  function switchSettingsTab(tabKey) {
    settingsModal?.querySelectorAll('.ls-nav-btn[data-set-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.setTab === tabKey);
    });
    settingsModal?.querySelectorAll('.ls-pane[data-set-pane]').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.setPane !== tabKey);
    });
  }

  function openSettingsModal(initialTab = 'general') {
    switchSettingsTab(initialTab);
    settingsModal?.classList.remove('hidden');
    window.zg01?.updater?.getState().then((st) => {
      if (typeof renderUpdaterState === 'function') renderUpdaterState(st);
    });
  }

  function applyLiveSpectrumSetting(enabled) {
    const on = enabled !== false;
    document.body.classList.toggle('hide-live-spectrum', !on);
    if (chkSetLiveSpectrum) chkSetLiveSpectrum.checked = on;
    if (on && !analyzer.playback.active) {
      togglePlaybackFft(true);
    } else if (!on && analyzer.playback.active) {
      togglePlaybackFft(true);
    }
  }

  function syncSettingsUi(st) {
    if (!st) return;
    window.__appSettings = { ...window.__appSettings, ...st };
    document.querySelectorAll('input[name="set-close-behavior"]').forEach((r) => {
      r.checked = r.value === (st.closeBehavior || 'ask');
    });
    if (chkSetShowSyncToast) chkSetShowSyncToast.checked = Boolean(st.showSyncToast);
    if (chkSetAutoUpdate) chkSetAutoUpdate.checked = st.autoCheckUpdate !== false;
    const tm = st.themeMode === 'std' ? 'std' : 'bridge';
    applyThemeMode(tm);
    document.querySelectorAll('#set-theme-switch [data-theme-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.themeMode === tm);
    });
    if (st.lang && window.zgI18n) {
      window.zgI18n.setLang(st.lang);
      updateStatus(lastStatusObj);
    }
    document.querySelectorAll('#set-lang-switch [data-lang]').forEach((b) => {
      b.classList.toggle('active', b.dataset.lang === (st.lang || 'ja'));
    });
    applyLiveSpectrumSetting(st.showLiveSpectrum !== false);
  }

  if (window.zg01?.settings) {
    window.zg01.settings.get().then(syncSettingsUi);
  }

  btnSettingsOpen?.addEventListener('click', () => openSettingsModal('general'));
  btnSettingsClose?.addEventListener('click', () => settingsModal?.classList.add('hidden'));
  settingsModal?.addEventListener('click', (e) => {
    if (e.target === settingsModal) settingsModal.classList.add('hidden');
  });
  settingsModal?.querySelectorAll('.ls-nav-btn[data-set-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.setTab));
  });
  window.zg01?.onOpenSettings?.(() => openSettingsModal('general'));

  document.querySelectorAll('input[name="set-close-behavior"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      window.__appSettings.closeBehavior = radio.value;
      window.zg01?.settings?.save({ closeBehavior: radio.value });
    });
  });
  chkSetShowSyncToast?.addEventListener('change', () => {
    window.__appSettings.showSyncToast = chkSetShowSyncToast.checked;
    window.zg01?.settings?.save({ showSyncToast: chkSetShowSyncToast.checked });
  });
  chkSetAutoUpdate?.addEventListener('change', () => {
    window.__appSettings.autoCheckUpdate = chkSetAutoUpdate.checked;
    window.zg01?.settings?.save({ autoCheckUpdate: chkSetAutoUpdate.checked });
  });
  chkSetLiveSpectrum?.addEventListener('change', () => {
    const on = chkSetLiveSpectrum.checked;
    window.__appSettings.showLiveSpectrum = on;
    applyLiveSpectrumSetting(on);
    window.zg01?.settings?.save({ showLiveSpectrum: on });
  });
  document.querySelectorAll('#set-theme-switch [data-theme-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.themeMode;
      applyThemeMode(mode);
      document.querySelectorAll('#set-theme-switch [data-theme-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.themeMode === mode);
      });
      window.__appSettings.themeMode = mode;
      window.zg01?.settings?.save({ themeMode: mode });
      showToast(mode === 'bridge' ? 'アナログコンソールモード (ANALOG)' : '標準ダークテーマ (STD)');
    });
  });
  document.querySelectorAll('#set-lang-switch [data-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lang = btn.dataset.lang;
      window.zgI18n.setLang(lang);
      updateStatus(lastStatusObj);
      document.querySelectorAll('#set-lang-switch [data-lang]').forEach((b) => {
        b.classList.toggle('active', b.dataset.lang === lang);
      });
      window.__appSettings.lang = lang;
      window.zg01?.settings?.save({ lang });
    });
  });

  // 閉じる (×) 確認ダイアログ（ライトデザイン）
  const closeConfirmModal = document.getElementById('close-confirm-modal');
  const chkCloseRemember = document.getElementById('chk-close-remember');
  window.zg01?.onAskCloseAction?.(() => {
    if (chkCloseRemember) chkCloseRemember.checked = false;
    closeConfirmModal?.classList.remove('hidden');
  });
  document.getElementById('btn-close-to-tray')?.addEventListener('click', async () => {
    const remember = Boolean(chkCloseRemember?.checked);
    closeConfirmModal?.classList.add('hidden');
    if (remember) {
      window.__appSettings.closeBehavior = 'tray';
      document.querySelectorAll('input[name="set-close-behavior"]').forEach((r) => { r.checked = r.value === 'tray'; });
    }
    await window.zg01.appCloseAction('tray', remember);
  });
  document.getElementById('btn-close-quit')?.addEventListener('click', async () => {
    const remember = Boolean(chkCloseRemember?.checked);
    closeConfirmModal?.classList.add('hidden');
    await window.zg01.appCloseAction('quit', remember);
  });
  document.getElementById('btn-close-cancel')?.addEventListener('click', () => {
    closeConfirmModal?.classList.add('hidden');
  });
  closeConfirmModal?.addEventListener('click', (e) => {
    if (e.target === closeConfirmModal) closeConfirmModal.classList.add('hidden');
  });

  // =========================================================================
  // 自動・手動アップデート（GitHub Releases）UI 連携（設定画面内へ統合）
  // =========================================================================
  let renderUpdaterState = () => {};
  if (window.zg01?.updater) {
    const ubBanner = document.getElementById('update-banner');
    const ubMsg = document.getElementById('ub-msg');
    const ubProg = document.getElementById('ub-progress');
    const ubProgFill = document.getElementById('ub-progress-fill');
    const btnUbAction = document.getElementById('btn-ub-action');
    const btnUbRelease = document.getElementById('btn-ub-release');
    const btnUbDismiss = document.getElementById('btn-ub-dismiss');
    const updModalStatus = document.getElementById('upd-modal-status');
    const updModalProg = document.getElementById('upd-modal-progress');
    const updModalProgFill = document.getElementById('upd-modal-progress-fill');
    const btnUpdManualCheck = document.getElementById('btn-upd-manual-check');
    const btnUpdModalAction = document.getElementById('btn-upd-modal-action');
    const btnUpdOpenReleases = document.getElementById('btn-upd-open-releases');
    const btnUpdManualExe = document.getElementById('btn-upd-manual-exe');
    const brandVerEl = document.getElementById('brand-ver');
    const brandNewVerBtn = document.getElementById('brand-new-ver');

    let latestUpdaterState = null;
    let manualCheckRequested = false;

    renderUpdaterState = function (st) {
      if (!st) return;
      latestUpdaterState = st;
      const hasNew = st.status === 'available' || st.status === 'downloaded' || st.status === 'downloading';
      if (brandVerEl && st.currentVersion) {
        brandVerEl.textContent = `v${st.currentVersion}`;
      }
      if (brandNewVerBtn) {
        brandNewVerBtn.classList.toggle('hidden', !hasNew);
        if (hasNew && st.latestVersion) {
          brandNewVerBtn.textContent = st.status === 'downloading'
            ? `DL ${st.progress || 0}%`
            : `NEW v${st.latestVersion}`;
          brandNewVerBtn.title = `新バージョン v${st.latestVersion} が利用可能です — クリックして設定のアップデートを開く`;
        }
      }
      if (btnSettingsOpen) {
        btnSettingsOpen.classList.toggle('has-update', st.status === 'available' || st.status === 'downloaded');
      }
      if (lsUpdDot) {
        lsUpdDot.classList.toggle('hidden', !(st.status === 'available' || st.status === 'downloaded'));
      }

      // モーダル内のステータス同期
      if (updModalStatus) {
        if (st.status === 'checking') {
          updModalStatus.textContent = `現在 v${st.currentVersion} — GitHub Releases を確認中...`;
          updModalProg?.classList.add('hidden');
          btnUpdModalAction?.classList.add('hidden');
        } else if (st.status === 'available') {
          updModalStatus.textContent = `現在 v${st.currentVersion} → 新バージョン v${st.latestVersion} が利用可能です！`;
          updModalProg?.classList.add('hidden');
          if (btnUpdModalAction) {
            btnUpdModalAction.classList.remove('hidden');
            btnUpdModalAction.disabled = false;
            btnUpdModalAction.textContent = st.downloadUrl ? '今すぐダウンロード＆更新' : 'ダウンロードページを開く';
          }
        } else if (st.status === 'downloading') {
          updModalStatus.textContent = `v${st.latestVersion} をダウンロード中... (${st.progress || 0}%)`;
          updModalProg?.classList.remove('hidden');
          if (updModalProgFill) updModalProgFill.style.width = `${st.progress || 0}%`;
          if (btnUpdModalAction) {
            btnUpdModalAction.classList.remove('hidden');
            btnUpdModalAction.disabled = true;
            btnUpdModalAction.textContent = `取得中 ${st.progress || 0}%`;
          }
        } else if (st.status === 'downloaded') {
          updModalStatus.textContent = `v${st.latestVersion} のダウンロード完了！再起動して上書きインストールできます。`;
          updModalProg?.classList.remove('hidden');
          if (updModalProgFill) updModalProgFill.style.width = '100%';
          if (btnUpdModalAction) {
            btnUpdModalAction.classList.remove('hidden');
            btnUpdModalAction.disabled = false;
            btnUpdModalAction.textContent = '再起動してインストール';
          }
        } else if (st.status === 'up-to-date') {
          updModalStatus.textContent = `最新バージョンです（現在 v${st.currentVersion} / GitHub 公開最新 v${st.latestVersion || st.currentVersion}）`;
          updModalProg?.classList.add('hidden');
          btnUpdModalAction?.classList.add('hidden');
        } else if (st.status === 'error') {
          updModalStatus.textContent = `現在 v${st.currentVersion} — 確認エラー: ${st.error || 'オフラインまたは接続失敗'}`;
          updModalProg?.classList.add('hidden');
          btnUpdModalAction?.classList.add('hidden');
        } else {
          updModalStatus.textContent = `現在バージョン：v${st.currentVersion}（「今すぐ最新を手動確認」でオンライン確認できます）`;
          updModalProg?.classList.add('hidden');
          btnUpdModalAction?.classList.add('hidden');
        }
      }

      if (st.status === 'available') {
        ubBanner?.classList.remove('hidden');
        ubProg?.classList.add('hidden');
        if (ubMsg) ubMsg.textContent = `新バージョン v${st.latestVersion} が公開されています（現在 v${st.currentVersion}）`;
        if (btnUbAction) {
          btnUbAction.disabled = false;
          btnUbAction.textContent = st.downloadUrl ? '今すぐダウンロード＆更新' : 'ダウンロードページを開く';
        }
      } else if (st.status === 'downloading') {
        ubBanner?.classList.remove('hidden');
        ubProg?.classList.remove('hidden');
        if (ubProgFill) ubProgFill.style.width = `${st.progress || 0}%`;
        if (ubMsg) ubMsg.textContent = `v${st.latestVersion} をダウンロード中... (${st.progress || 0}%)`;
        if (btnUbAction) {
          btnUbAction.disabled = true;
          btnUbAction.textContent = `取得中 ${st.progress || 0}%`;
        }
      } else if (st.status === 'downloaded') {
        ubBanner?.classList.remove('hidden');
        ubProg?.classList.remove('hidden');
        if (ubProgFill) ubProgFill.style.width = '100%';
        if (ubMsg) ubMsg.textContent = `v${st.latestVersion} の準備が完了しました。再起動して上書きインストールします。`;
        if (btnUbAction) {
          btnUbAction.disabled = false;
          btnUbAction.textContent = '再起動してインストール';
        }
      } else if (st.status === 'up-to-date') {
        ubBanner?.classList.add('hidden');
        if (manualCheckRequested) {
          manualCheckRequested = false;
          showToast(`最新バージョンです (現在 v${st.currentVersion} / 公開最新 v${st.latestVersion || st.currentVersion})`);
        }
      } else if (st.status === 'error') {
        if (manualCheckRequested || !ubBanner?.classList.contains('hidden')) {
          manualCheckRequested = false;
          showToast(`アップデート確認エラー: ${st.error || 'ネットワークを確認してください'}`);
        }
        if (btnUbAction) btnUbAction.disabled = false;
      }
    }

    window.zg01.updater.onState(renderUpdaterState);
    window.zg01.updater.getState().then(renderUpdaterState);

    const runUpdatePrimaryAction = async () => {
      if (!latestUpdaterState) return;
      if (latestUpdaterState.status === 'downloaded') {
        const res = await window.zg01.updater.install();
        if (!res?.ok) showToast(`インストール起動失敗: ${res?.error || ''}`);
      } else if (latestUpdaterState.downloadUrl) {
        await window.zg01.updater.download();
      } else if (latestUpdaterState.releaseUrl) {
        window.zg01.openExternal(latestUpdaterState.releaseUrl);
      }
    };

    brandNewVerBtn?.addEventListener('click', () => {
      openSettingsModal('update');
    });

    btnUpdManualCheck?.addEventListener('click', async () => {
      manualCheckRequested = true;
      await window.zg01.updater.check();
    });
    btnUpdModalAction?.addEventListener('click', runUpdatePrimaryAction);
    btnUbAction?.addEventListener('click', runUpdatePrimaryAction);

    btnUpdOpenReleases?.addEventListener('click', () => {
      window.zg01.openExternal(latestUpdaterState?.releaseUrl || 'https://github.com/pfutoz/zg01-studio-controller/releases');
    });

    btnUpdManualExe?.addEventListener('click', async () => {
      const res = await window.zg01.updater.installManualExe();
      if (!res?.ok && !res?.canceled) {
        showToast(`手動アップデート起動エラー: ${res?.error || ''}`);
      }
    });

    btnUbRelease?.addEventListener('click', () => {
      if (latestUpdaterState?.releaseUrl) {
        window.zg01.openExternal(latestUpdaterState.releaseUrl);
      }
    });

    btnUbDismiss?.addEventListener('click', () => {
      ubBanner?.classList.add('hidden');
    });
  }

  // =========================================================================
  // EffeTune C++ SIMD WASM DSP エンジン UI 連携
  // =========================================================================
  function initEffeTuneDspUi() {
    if (!window.EffeTuneDspEngine || window.__effetuneDsp) return;
    const et = new window.EffeTuneDspEngine();
    window.__effetuneDsp = et;

    const etInSel = document.getElementById('et-in-sel');
    const etOutSel = document.getElementById('et-out-sel');
    const etStatusTxt = document.getElementById('et-status-txt');
    const btnEtToggle = document.getElementById('btn-et-toggle');
    const btnEtBypass = document.getElementById('btn-et-bypass');
    const etPresetsGrid = document.getElementById('et-presets-grid');
    const chkAutoRoute = document.getElementById('chk-pb-gpu-autoroute');

    async function populateEtDevices() {
      if (!etInSel || !etOutSel) return;
      const { inputs, outputs } = await et.listAudioDevices();
      const fill = (sel, list, prefRe, excludeRe) => {
        const prev = sel.value;
        sel.innerHTML = '';
        for (const d of list) {
          const opt = document.createElement('option');
          opt.value = d.deviceId;
          opt.textContent = d.label || d.deviceId;
          sel.appendChild(opt);
        }
        if (prev && list.some((d) => d.deviceId === prev)) {
          sel.value = prev;
        } else if (prefRe) {
          const hit = list.find((d) => prefRe.test(d.label) && (!excludeRe || !excludeRe.test(d.label)));
          if (hit) sel.value = hit.deviceId;
        }
      };
      fill(etInSel, inputs, /cable output/i);
      fill(etOutSel, outputs, /スピーカー.*zg0|speakers.*zg0/i, /cable|voice/i);
      et.inputDeviceId = etInSel.value;
      et.outputDeviceId = etOutSel.value;
    }
    window.__populateEffeTuneDevices = populateEtDevices;
    populateEtDevices();

    const etSliders = {
      bass: { el: document.getElementById('et-sl-bass'), val: document.getElementById('et-val-bass'), fmt: (v) => `${v}%` },
      exciter: { el: document.getElementById('et-sl-exciter'), val: document.getElementById('et-val-exciter'), fmt: (v) => `${v}%` },
      tube: { el: document.getElementById('et-sl-tube'), val: document.getElementById('et-val-tube'), fmt: (v) => `${v}%` },
      reverb: { el: document.getElementById('et-sl-reverb'), val: document.getElementById('et-val-reverb'), fmt: (v) => `${v}%` },
      crossfeed: { el: document.getElementById('et-sl-crossfeed'), val: document.getElementById('et-val-crossfeed'), fmt: (v) => (v <= -28 ? 'OFF' : `${v} dB`) },
      volume: { el: document.getElementById('et-sl-volume'), val: document.getElementById('et-val-volume'), fmt: (v) => `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(1)} dB` },
      pitchShift: { el: document.getElementById('et-sl-pitch'), val: document.getElementById('et-val-pitch'), fmt: (v) => `${v > 0 ? '+' : ''}${v} st` },
      fineTune: { el: document.getElementById('et-sl-fine'), val: document.getElementById('et-val-fine'), fmt: (v) => `${v > 0 ? '+' : ''}${v} ¢` },
      swing8: { el: document.getElementById('et-sl-sw8'), val: document.getElementById('et-val-sw8'), fmt: (v) => `${v > 0 ? '+' : ''}${v}%` },
      swing16: { el: document.getElementById('et-sl-sw16'), val: document.getElementById('et-val-sw16'), fmt: (v) => `${v > 0 ? '+' : ''}${v}%` },
    };

    const chkMs = document.getElementById('et-chk-modeswap');
    const chkJi = document.getElementById('et-chk-justint');
    const chkSw = document.getElementById('et-chk-swing');
    const chkMetro = document.getElementById('et-chk-metro');
    const chkHeq = document.getElementById('et-chk-heq');
    const heqCanvas = document.getElementById('et-heq-canvas');

    function drawHeqCanvas() {
      if (!heqCanvas) return;
      const ctx = heqCanvas.getContext('2d');
      const w = heqCanvas.width;
      const h = heqCanvas.height;
      ctx.fillStyle = '#090d14';
      ctx.fillRect(0, 0, w, h);
      const midY = h / 2;
      ctx.strokeStyle = 'rgba(148,163,184,0.22)';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();
      const gains = et.params.harmonicGains || new Array(16).fill(0);
      const bw = w / 16;
      for (let i = 0; i < 16; i++) {
        const g = Math.max(-12, Math.min(12, gains[i] || 0));
        const bh = (g / 12) * (h * 0.42);
        ctx.fillStyle = g >= 0 ? '#38bdf8' : '#f43f5e';
        ctx.fillRect(i * bw + 3, g >= 0 ? midY - bh : midY, bw - 6, Math.max(2, Math.abs(bh)));
        ctx.fillStyle = '#7b8da6';
        ctx.font = '600 8px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`H${i + 1}`, i * bw + bw / 2, h - 2);
      }
    }

    if (heqCanvas) {
      let heqDragging = false;
      const updateHeqAt = (e) => {
        const rect = heqCanvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const idx = Math.max(0, Math.min(15, Math.floor((x / rect.width) * 16)));
        const db = Math.round(Math.max(-12, Math.min(12, ((0.5 - y / rect.height) / 0.42) * 12)) * 2) / 2;
        const next = [...et.params.harmonicGains];
        next[idx] = db;
        et.setParams({ harmonicGains: next });
        drawHeqCanvas();
      };
      heqCanvas.addEventListener('pointerdown', (e) => { heqDragging = true; heqCanvas.setPointerCapture(e.pointerId); updateHeqAt(e); });
      heqCanvas.addEventListener('pointermove', (e) => { if (heqDragging) updateHeqAt(e); });
      heqCanvas.addEventListener('pointerup', () => { heqDragging = false; });
      heqCanvas.addEventListener('pointercancel', () => { heqDragging = false; });
      document.getElementById('btn-et-heq-flat')?.addEventListener('click', () => {
        et.setParams({ harmonicGains: new Array(16).fill(0) });
        drawHeqCanvas();
      });
    }

    function syncEtSliders() {
      for (const [k, cfg] of Object.entries(etSliders)) {
        const v = Number(et.params[k] ?? 0);
        if (cfg.el) cfg.el.value = String(v);
        if (cfg.val) cfg.val.textContent = cfg.fmt(v);
      }
      if (chkMs) chkMs.checked = Boolean(et.params.modeSwapOn);
      if (chkJi) chkJi.checked = Boolean(et.params.justIntOn);
      if (chkSw) chkSw.checked = Boolean(et.params.swingOn);
      if (chkMetro) chkMetro.checked = Boolean(et.params.metronomeClick);
      if (chkHeq) chkHeq.checked = Boolean(et.params.harmonicEqOn);
      drawHeqCanvas();
      if (window.LeijiControls) window.LeijiControls.syncAll();
    }

    chkMs?.addEventListener('change', () => et.setParams({ modeSwapOn: chkMs.checked }));
    document.getElementById('et-sel-ms-input')?.addEventListener('change', (e) => et.setParams({ modeSwapInput: e.target.value }));
    document.getElementById('et-sel-ms-key')?.addEventListener('change', (e) => et.setParams({ modeSwapKey: e.target.value }));
    document.getElementById('et-sel-ms-minor')?.addEventListener('change', (e) => et.setParams({ modeSwapMinor: e.target.value }));
    chkJi?.addEventListener('change', () => et.setParams({ justIntOn: chkJi.checked }));
    document.getElementById('et-sel-ji-mode')?.addEventListener('change', (e) => et.setParams({ justIntMode: e.target.value }));
    document.getElementById('et-sel-ji-key')?.addEventListener('change', (e) => et.setParams({ justIntKey: e.target.value }));
    chkSw?.addEventListener('change', () => et.setParams({ swingOn: chkSw.checked }));
    chkMetro?.addEventListener('change', () => et.setParams({ metronomeClick: chkMetro.checked }));
    chkHeq?.addEventListener('change', () => et.setParams({ harmonicEqOn: chkHeq.checked }));

    for (const [k, cfg] of Object.entries(etSliders)) {
      cfg.el?.addEventListener('input', () => {
        const v = Number(cfg.el.value);
        if (cfg.val) cfg.val.textContent = cfg.fmt(v);
        et.setParams({ [k]: v });
      });
    }

    (window.EFFETUNE_PRESETS || []).forEach((pr, idx) => {
      const b = document.createElement('button');
      b.className = `vfx-variant-btn${idx === 0 ? ' active' : ''}`;
      b.innerHTML = `<span class="vfx-var-name">${pr.name}</span><span class="vfx-var-sub">${pr.sub}</span>`;
      b.addEventListener('click', async () => {
        etPresetsGrid?.querySelectorAll('.vfx-variant-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        et.presetId = pr.id;
        await et.setParams(pr.params);
        syncEtSliders();
        showToast(`EffeTune DSP: 「${pr.name}」を適用`);
      });
      etPresetsGrid?.appendChild(b);
    });
    syncEtSliders();

    etInSel?.addEventListener('change', async () => {
      et.inputDeviceId = etInSel.value;
      if (et.running) await et.start();
    });
    etOutSel?.addEventListener('change', () => et.setOutputDevice(etOutSel.value));
    document.getElementById('btn-et-rescan')?.addEventListener('click', populateEtDevices);

    btnEtBypass?.addEventListener('click', async () => {
      const next = !et.bypass;
      await et.setBypass(next);
      btnEtBypass.textContent = next ? 'Bypass: ON' : 'Bypass: OFF';
      btnEtBypass.classList.toggle('active', next);
    });

    btnEtToggle?.addEventListener('click', async () => {
      if (et.running) {
        et.stop();
        btnEtToggle.textContent = 'EffeTune DSP START';
        btnEtToggle.classList.remove('btn-danger-toggle', 'active');
        btnEtToggle.classList.add('btn-primary');
        if (etStatusTxt) {
          etStatusTxt.textContent = '停止中';
          etStatusTxt.style.color = 'var(--muted)';
        }
        if (chkAutoRoute?.checked && window.zg01?.winAudio) {
          const r = await window.zg01.winAudio.gpuEqOff();
          refreshWinAudioSelectors();
          showToast(r.ok ? `EffeTune DSP 停止＆Windows出力を「${r.restoredTo}」へ戻しました` : 'EffeTune DSP を停止しました');
        }
      } else {
        try {
          // GPU EQ が動いていたら競合防止で停止
          if (gpuEqEngine && gpuEqEngine.running) {
            gpuEqEngine.stop();
            const bGpu = document.getElementById('btn-gpu-eq-toggle');
            if (bGpu) {
              bGpu.textContent = 'マスタリング EQ START';
              bGpu.classList.remove('btn-danger-toggle', 'active');
              bGpu.classList.add('btn-primary');
            }
          }
          if (chkAutoRoute?.checked && window.zg01?.winAudio) {
            await window.zg01.winAudio.gpuEqOn();
            refreshWinAudioSelectors();
          }
          await populateEtDevices();
          et.inputDeviceId = etInSel?.value || '';
          et.outputDeviceId = etOutSel?.value || '';
          if (etStatusTxt) {
            etStatusTxt.textContent = 'WASM エンジン起動中...';
            etStatusTxt.style.color = '#fbbf24';
          }
          const res = await et.start();
          btnEtToggle.textContent = 'EffeTune DSP STOP';
          btnEtToggle.classList.remove('btn-primary');
          btnEtToggle.classList.add('btn-danger-toggle', 'active');
          if (etStatusTxt) {
            etStatusTxt.textContent = `● 稼働中 (EffeTune SIMD WASM · 遅延 ${res.latencyMs}ms)`;
            etStatusTxt.style.color = '#34d399';
          }
          showToast(`EffeTune WASM DSP を起動しました (遅延 ${res.latencyMs}ms)`);
        } catch (err) {
          if (etStatusTxt) {
            etStatusTxt.textContent = `エラー: ${err.message}`;
            etStatusTxt.style.color = '#f43f5e';
          }
          showToast(`EffeTune DSP 起動失敗: ${err.message}`);
        }
      }
    });
  }

  if (window.EffeTuneDspEngine) {
    initEffeTuneDspUi();
  } else {
    window.addEventListener('effetune-dsp-ready', initEffeTuneDspUi, { once: true });
  }
})();
