'use strict';

// Electron メインプロセス エントリポイント
// ウィンドウ管理、ZG01ハードウェア通信、プリセット保存/読込、IPCハンドラを統括する

const path = require('path');
const fs = require('fs');
const http = require('http');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, desktopCapturer, session, shell, Tray, Menu } = require('electron');
const { YsusbTransport } = require('./ysusb-transport');
const protocol = require('./zg01-protocol');
const { parseZgPresetFile } = require('./zgpreset-parser');
const { GpuVcBridge } = require('./gpu-vc-bridge');
const { SongRecognizer } = require('./song-recognizer');
const { WinAudioRouter } = require('./win-audio-router');
const { AppAutoUpdater } = require('./auto-updater');

// ---- 二重起動抑止（Single-Instance Lock）----
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// 全375パラメータのアドレス・型・範囲マップを読み込み、アドレス引き辞書を作成
const controlMap = require('../shared/control-map-zg01.json');
const controlByAddress = new Map();
for (const c of controlMap) {
  controlByAddress.set(c.address, c);
}

// 各パラメータの現在値キャッシュ（キー: アドレス, 値: UI表示単位の値）
const stateValues = {};
for (const c of controlMap) {
  // gain と q は control-map 上の dev_default を UI 単位へ変換して初期化する
  if (c.conv === 'gain' || c.conv === 'q') {
    stateValues[c.address] = protocol.devToUser(c.conv, c.dev_default);
  } else {
    stateValues[c.address] = c.def;
  }
}

let mainWindow = null;
let hardwareWindow = null;
let helpManualWindow = null;
let tray = null;
let isQuitting = false;
let trayNotifiedOnce = false;
let hwAlwaysOnTop = false;

const DEFAULT_APP_SETTINGS = {
  closeBehavior: 'ask', // 'ask' | 'tray' | 'quit'
  autoCheckUpdate: true,
  showLiveSpectrum: true,
  showSyncToast: false,
  themeMode: 'bridge', // 'bridge' | 'std'
  lang: 'ja', // 'ja' | 'en'
};

function getAppSettingsPath() {
  return path.join(app.getPath('userData'), 'app-settings.json');
}

function loadAppSettings() {
  try {
    const p = getAppSettingsPath();
    if (!fs.existsSync(p)) return { ...DEFAULT_APP_SETTINGS };
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { ...DEFAULT_APP_SETTINGS, ...(raw || {}) };
  } catch (_) {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

let appSettings = { ...DEFAULT_APP_SETTINGS };

function saveAppSettings(patch) {
  appSettings = { ...appSettings, ...(patch || {}) };
  try {
    fs.writeFileSync(getAppSettingsPath(), JSON.stringify(appSettings, null, 2), 'utf8');
  } catch (_) {}
  return appSettings;
}

function showMainWindowFromTray() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray;
  tray = new Tray(getIconPath());
  tray.setToolTip('ZG01 Studio Controller');
  const rebuildMenu = () => {
    const micMuted = Boolean(stateValues[1]);
    const menu = Menu.buildFromTemplate([
      { label: 'ZG01 Studio を開く', click: () => showMainWindowFromTray() },
      {
        label: '設定を開く',
        click: () => {
          showMainWindowFromTray();
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('zg01:open-settings');
          }
        },
      },
      { type: 'separator' },
      {
        label: micMuted ? '✓ MIC ミュート中（クリックで解除）' : 'MIC ミュート',
        click: () => {
          const next = stateValues[1] ? 0 : 1;
          stateValues[1] = next;
          transport.writeParam(1, next);
          broadcastToWindows('zg01:param-changed', { updates: { 1: next }, source: 'app' });
          rebuildMenu();
        },
      },
      { type: 'separator' },
      {
        label: '完全終了',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  };
  rebuildMenu();
  tray.on('click', () => showMainWindowFromTray());
  tray.on('double-click', () => showMainWindowFromTray());
  tray.on('right-click', () => rebuildMenu());
  return tray;
}

function hideToTray() {
  ensureTray();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide();
  }
  if (!trayNotifiedOnce && tray && typeof tray.displayBalloon === 'function') {
    trayNotifiedOnce = true;
    try {
      tray.displayBalloon({
        title: 'ZG01 Studio Controller',
        content: 'タスクトレイに常駐しました。アイコンをクリックすると画面を再表示できます。',
      });
    } catch (_) {}
  }
}
let gpuVcBridge = null;
let songRecognizer = null;
const winAudioRouter = new WinAudioRouter();
const transport = new YsusbTransport();
let lastStatus = { connected: false, error: null, deviceInfo: null };

const autoUpdater = new AppAutoUpdater({
  currentVersion: app.getVersion(),
  onStateChange: (st) => {
    broadcastToWindows('zg01:updater-state', st);
  },
});

function getGpuVcBridge() {
  if (!gpuVcBridge) {
    gpuVcBridge = new GpuVcBridge(app.getPath('userData'));
  }
  return gpuVcBridge;
}

function getSongRecognizer() {
  if (!songRecognizer) {
    songRecognizer = new SongRecognizer(app.getPath('userData'));
  }
  return songRecognizer;
}

/** 開いている全ウィンドウ（メイン＋独立ZG01ビジュアル）へ安全に IPC 送信する */
function broadcastToWindows(channel, payload) {
  for (const win of [mainWindow, hardwareWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

/** 1/2/3 ボタンのアプリ連動マッピング設定ファイルのパスを返す */
function getSlotMappingsPath() {
  return path.join(app.getPath('userData'), 'slot-mappings.json');
}

function loadSlotMappings() {
  const defaults = {
    enabled: false,
    slots: {
      0: { type: 'none', id: '', label: '' },
      1: { type: 'none', id: '', label: '' },
      2: { type: 'none', id: '', label: '' },
    },
  };
  try {
    const p = getSlotMappingsPath();
    if (!fs.existsSync(p)) return defaults;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      enabled: Boolean(raw.enabled),
      slots: {
        0: { ...defaults.slots[0], ...(raw.slots?.[0] || {}) },
        1: { ...defaults.slots[1], ...(raw.slots?.[1] || {}) },
        2: { ...defaults.slots[2], ...(raw.slots?.[2] || {}) },
      },
    };
  } catch (_) {
    return defaults;
  }
}

function saveSlotMappings(data) {
  fs.writeFileSync(getSlotMappingsPath(), JSON.stringify(data, null, 2), 'utf8');
}

/** ユーザープリセット（JSON）の保存先ディレクトリを取得・作成する */
function getUserPresetsDir() {
  const dir = path.join(app.getPath('userData'), 'presets');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Yamaha 公式フォルダ等に配置されている .zgpreset ファイルを自動検出する */
function getFactoryZgPresets() {
  const roots = [
    'C:\\Program Files\\Yamaha\\ZG\\Presets',
    path.join(app.getPath('documents'), 'Yamaha', 'ZG Controller'),
  ];
  const results = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.toLowerCase().endsWith('.zgpreset')) {
        try {
          const parsed = parseZgPresetFile(full);
          results.push({
            id: `zgpreset:${full}`,
            kind: 'zgpreset',
            filePath: full,
            name: parsed.displayName || path.basename(full, '.zgpreset'),
            category: parsed.blockLabel || 'ZGPRESET',
            paramCount: parsed.params.length,
          });
        } catch (_) {
          // ignore unreadable preset
        }
      }
    }
  };
  for (const r of roots) walk(r);
  return results;
}

/** 保存済みのユーザープリセット（JSON）一覧を更新日時降順で取得する */
function getUserPresets() {
  const dir = getUserPresetsDir();
  const results = [];
  for (const fname of fs.readdirSync(dir)) {
    if (!fname.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, fname), 'utf8'));
      results.push({
        id: fname,
        kind: 'user',
        name: data.name || fname.replace(/\.json$/, ''),
        category: data.category || 'USER',
        updatedAt: data.updatedAt || null,
        paramCount: Object.keys(data.values || {}).length,
      });
    } catch (_) { /* ignore */ }
  }
  return results.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

/** ASAR パッケージ化後でも正しく読み込めるアイコンパスを返す */
function getIconPath() {
  const raw = path.join(__dirname, '../../assets/icon.ico');
  return raw.replace('app.asar', 'app.asar.unpacked');
}

/** 独立した ZG01 リアルタイムビジュアルウィンドウを生成する */
function createHardwareWindow() {
  if (hardwareWindow && !hardwareWindow.isDestroyed()) {
    hardwareWindow.show();
    hardwareWindow.focus();
    return;
  }

  let x;
  let y;
  if (mainWindow && !mainWindow.isDestroyed()) {
    const b = mainWindow.getBounds();
    x = b.x + b.width + 12;
    y = b.y;
  }

  hardwareWindow = new BrowserWindow({
    width: 450,
    height: 700,
    minWidth: 360,
    minHeight: 540,
    x,
    y,
    backgroundColor: '#0b0e14',
    title: 'ZG01 Live Hardware View',
    icon: getIconPath(),
    autoHideMenuBar: true,
    alwaysOnTop: hwAlwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  hardwareWindow.loadFile(path.join(__dirname, '../renderer/hardware-window.html'));
  hardwareWindow.on('closed', () => {
    hardwareWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('zg01:hw-window-state', { open: false, alwaysOnTop: hwAlwaysOnTop });
    }
  });

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('zg01:hw-window-state', { open: true, alwaysOnTop: hwAlwaysOnTop });
  }
}

/** 全機能 HTML 総合マニュアルウィンドウを生成する */
function createHelpManualWindow() {
  if (helpManualWindow && !helpManualWindow.isDestroyed()) {
    helpManualWindow.show();
    helpManualWindow.focus();
    return;
  }
  helpManualWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: '#0a0e16',
    title: 'ZG01 / ZG02 Studio Controller — 総合 HELP マニュアル',
    icon: getIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  helpManualWindow.loadFile(path.join(__dirname, '../renderer/help-manual.html'));
  helpManualWindow.on('closed', () => {
    helpManualWindow = null;
  });
}

/** メインウィンドウを生成する */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#0e1116',
    title: 'ZG01 Studio Controller',
    icon: getIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    if (appSettings.closeBehavior === 'tray') {
      e.preventDefault();
      hideToTray();
      return;
    }
    if (appSettings.closeBehavior === 'ask') {
      e.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('zg01:ask-close-action');
      }
      return;
    }
    // 'quit'
    isQuitting = true;
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (hardwareWindow && !hardwareWindow.isDestroyed()) {
      hardwareWindow.close();
    }
    if (helpManualWindow && !helpManualWindow.isDestroyed()) {
      helpManualWindow.close();
    }
  });
}

// ハードウェア通信イベントを Renderer プロセスへ転送
transport.on('error', () => {
  // USB抜線時などに未処理エラーダイアログが出ないよう安全に吸収
});

transport.on('status', (s) => {
  lastStatus = s;
  broadcastToWindows('zg01:status', s);
});

transport.on('meters', (m) => {
  broadcastToWindows('zg01:meters', m);
});

transport.on('stateDump', (fields) => {
  const updates = {};
  for (const { address, val } of fields) {
    const ctrl = controlByAddress.get(address);
    if (!ctrl) continue;
    const userVal = protocol.devToUser(ctrl.conv, val);
    stateValues[address] = userVal;
    updates[address] = userVal;
  }
  broadcastToWindows('zg01:state-updated', updates);
});

transport.on('paramChange', ({ address, devValue }) => {
  const ctrl = controlByAddress.get(address);
  if (!ctrl) return;
  const userVal = protocol.devToUser(ctrl.conv, devValue);
  stateValues[address] = userVal;
  broadcastToWindows('zg01:param-changed', {
    updates: { [address]: userVal },
    source: 'hardware',
  });
});

// ---- IPC ハンドラ登録（Renderer からの要求を処理） ----
ipcMain.handle('zg01:get-init-data', () => ({
  status: lastStatus,
  controls: controlMap,
  values: stateValues,
}));

ipcMain.handle('zg01:connect', () => {
  const ok = transport.connect();
  return { ok, status: lastStatus };
});

ipcMain.handle('zg01:disconnect', () => {
  transport.disconnect();
  lastStatus = { connected: false, error: null, deviceInfo: null };
  return { ok: true };
});

ipcMain.handle('zg01:set-param', (_, { address, userValue }) => {
  const ctrl = controlByAddress.get(address);
  if (!ctrl || !ctrl.writable) return { ok: false, error: 'Read-only or unknown address' };
  const clamped = Math.max(ctrl.min, Math.min(ctrl.max, Math.round(userValue)));
  const devVal = protocol.userToDev(ctrl.conv, clamped);
  stateValues[address] = clamped;
  const ok = transport.writeParam(address, devVal);
  broadcastToWindows('zg01:param-changed', {
    updates: { [address]: clamped },
    source: 'app',
  });
  return { ok, address, userValue: clamped, devVal };
});

ipcMain.handle('zg01:set-param-dev', (_, { address, devValue }) => {
  const ctrl = controlByAddress.get(address);
  if (!ctrl || !ctrl.writable) return { ok: false, error: 'Read-only or unknown address' };
  const userVal = protocol.devToUser(ctrl.conv, devValue);
  stateValues[address] = userVal;
  const ok = transport.writeParam(address, devValue);
  broadcastToWindows('zg01:param-changed', {
    updates: { [address]: userVal },
    source: 'app',
  });
  return { ok, address, userValue: userVal, devValue };
});

ipcMain.handle('zg01:set-params-batch', (_, items) => {
  let applied = 0;
  const updates = {};
  for (const { address, userValue } of items) {
    const ctrl = controlByAddress.get(address);
    if (!ctrl || !ctrl.writable) continue;
    const clamped = Math.max(ctrl.min, Math.min(ctrl.max, Math.round(userValue)));
    const devVal = protocol.userToDev(ctrl.conv, clamped);
    stateValues[address] = clamped;
    updates[address] = clamped;
    if (transport.writeParam(address, devVal)) applied++;
  }
  if (Object.keys(updates).length > 0) {
    broadcastToWindows('zg01:param-changed', { updates, source: 'app' });
  }
  return { ok: true, applied, updates };
});

ipcMain.handle('zg01:save-to-device', () => ({ ok: transport.saveToDevice() }));
ipcMain.handle('zg01:reset-device', () => ({ ok: transport.resetDevice() }));
ipcMain.handle('zg01:request-state-read', () => {
  const ok1 = transport.requestStateRead();
  const ok2 = transport.syncHardwareState();
  return { ok: ok1 || ok2 };
});

/** ZG01 本体の 1 / 2 / 3 スロット (0/1/2) を切り替える */
ipcMain.handle('zg01:select-hw-slot', (_, slotIndex) => {
  const idx = Math.max(0, Math.min(2, Number(slotIndex) || 0));
  const items = [
    { address: 372, userValue: idx },
    { address: 112, userValue: idx === 0 ? 1 : 0 },
    { address: 113, userValue: idx === 1 ? 1 : 0 },
    { address: 114, userValue: idx === 2 ? 1 : 0 },
  ];
  const updates = {};
  for (const { address, userValue } of items) {
    stateValues[address] = userValue;
    updates[address] = userValue;
    transport.writeParam(address, userValue);
  }
  broadcastToWindows('zg01:param-changed', { updates, source: 'app' });
  // スロット切替後に Game FX の状態を本体から再同期
  setTimeout(() => {
    if (transport.connected) {
      transport.readParam(157);
      transport.readParam(213);
      transport.readParam(137);
      transport.readParam(138);
    }
  }, 150);
  return { ok: true, slotIndex: idx, updates };
});

/** 指定した本体スロット (1/2/3 -> 0/1/2) を選択状態にしてフラッシュへ永続保存する */
ipcMain.handle('zg01:save-to-slot', (_, slotIndex) => {
  if (!transport.connected) return { ok: false, error: 'Not connected' };
  const idx = Math.max(0, Math.min(2, Number(slotIndex) || 0));
  if (stateValues[372] !== idx) {
    stateValues[372] = idx;
    transport.writeParam(372, idx);
    broadcastToWindows('zg01:param-changed', { updates: { 372: idx }, source: 'app' });
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({ ok: transport.saveToDevice(), slotIndex: idx });
      }, 80);
    });
  }
  return { ok: transport.saveToDevice(), slotIndex: idx };
});

ipcMain.handle('zg01:get-slot-mappings', () => loadSlotMappings());
ipcMain.handle('zg01:set-slot-mappings', (_, data) => {
  saveSlotMappings(data);
  broadcastToWindows('zg01:slot-mappings-updated', data);
  return { ok: true };
});

ipcMain.handle('zg01:open-hw-window', () => {
  createHardwareWindow();
  return { ok: true, open: true, alwaysOnTop: hwAlwaysOnTop };
});
ipcMain.handle('zg01:open-help-manual', () => {
  createHelpManualWindow();
  return { ok: true };
});

// ---- GPU AI ボイチェン（RTX 5070 / VCClient 連携）IPC ----
ipcMain.handle('zg01:gpu-vc-env', () => getGpuVcBridge().detectEnvironment());
ipcMain.handle('zg01:gpu-vc-get-config', () => getGpuVcBridge().getConfig());
ipcMain.handle('zg01:gpu-vc-save-config', (_, patch) => ({ ok: true, config: getGpuVcBridge().saveConfig(patch) }));
ipcMain.handle('zg01:gpu-vc-info', () => getGpuVcBridge().getInfo());
ipcMain.handle('zg01:gpu-vc-update', (_, { key, val }) => getGpuVcBridge().updateSetting(key, val));
ipcMain.handle('zg01:gpu-vc-launch', (_, customPath) => getGpuVcBridge().launchServer(customPath));
ipcMain.handle('zg01:gpu-vc-stop', () => getGpuVcBridge().stopServer());
ipcMain.handle('zg01:gpu-vc-pick-exe', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'VCClient (w-okada Voice Changer) の起動ファイルを選択',
    filters: [
      { name: 'Executable / Batch', extensions: ['exe', 'bat', 'cmd'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
  const cfg = getGpuVcBridge().saveConfig({ executablePath: res.filePaths[0] });
  return { ok: true, path: res.filePaths[0], config: cfg };
});
ipcMain.handle('zg01:open-external', (_, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
    return { ok: true };
  }
  return { ok: false };
});

// ---- Shazam 風 楽曲認識 & Amazon Music リンク ----
ipcMain.handle('zg01:song-recognize', (_, wavUint8) => {
  return getSongRecognizer().recognizeWavBuffer(wavUint8);
});
ipcMain.handle('zg01:song-history', () => {
  return getSongRecognizer().getHistory();
});
ipcMain.handle('zg01:song-clear-history', () => {
  return getSongRecognizer().clearHistory();
});

// ---- Windows 既定オーディオ IN / OUT 切替 ----
ipcMain.handle('zg01:win-audio-list', () => winAudioRouter.listDevices());
ipcMain.handle('zg01:win-audio-set-default', (_, { deviceId, setComm }) => {
  return winAudioRouter.setDefaultDevice(deviceId, Boolean(setComm));
});
ipcMain.handle('zg01:win-audio-gpu-eq-on', () => winAudioRouter.switchPlaybackToCableForGpuEq());
ipcMain.handle('zg01:win-audio-gpu-eq-off', () => winAudioRouter.restorePlaybackFromGpuEq());
ipcMain.handle('zg01:close-hw-window', () => {
  if (hardwareWindow && !hardwareWindow.isDestroyed()) {
    hardwareWindow.close();
  }
  return { ok: true, open: false, alwaysOnTop: hwAlwaysOnTop };
});
ipcMain.handle('zg01:get-hw-window-state', () => ({
  open: Boolean(hardwareWindow && !hardwareWindow.isDestroyed()),
  alwaysOnTop: hwAlwaysOnTop,
}));
ipcMain.handle('zg01:set-hw-always-on-top', (_, flag) => {
  hwAlwaysOnTop = Boolean(flag);
  if (hardwareWindow && !hardwareWindow.isDestroyed()) {
    hardwareWindow.setAlwaysOnTop(hwAlwaysOnTop);
  }
  broadcastToWindows('zg01:hw-window-state', {
    open: Boolean(hardwareWindow && !hardwareWindow.isDestroyed()),
    alwaysOnTop: hwAlwaysOnTop,
  });
  return { ok: true, alwaysOnTop: hwAlwaysOnTop };
});

ipcMain.handle('zg01:check-official-app', () => {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq Yamaha ZG Controller.exe', '/NH'], (err, stdout) => {
      if (err) return resolve({ running: false });
      const running = stdout.toLowerCase().includes('yamaha zg controller.exe');
      resolve({ running });
    });
  });
});

ipcMain.handle('zg01:list-presets', () => ({
  user: getUserPresets(),
  factory: getFactoryZgPresets(),
}));

ipcMain.handle('zg01:save-preset', (_, { name, category, values }) => {
  const safeName = (name || 'Untitled').replace(/[<>:"/\\|?*]+/g, '_').trim() || 'Untitled';
  const id = `${Date.now()}_${safeName}.json`;
  const payload = {
    name: name || safeName,
    category: category || 'FULL',
    updatedAt: new Date().toISOString(),
    values: values || stateValues,
  };
  fs.writeFileSync(path.join(getUserPresetsDir(), id), JSON.stringify(payload, null, 2), 'utf8');
  return { ok: true, id };
});

ipcMain.handle('zg01:delete-preset', (_, id) => {
  const safeId = path.basename(id);
  const full = path.join(getUserPresetsDir(), safeId);
  if (fs.existsSync(full)) fs.unlinkSync(full);
  return { ok: true };
});

ipcMain.handle('zg01:load-preset', (_, id) => {
  const safeId = path.basename(id);
  const full = path.join(getUserPresetsDir(), safeId);
  if (!fs.existsSync(full)) return { ok: false, error: 'Preset not found' };
  const data = JSON.parse(fs.readFileSync(full, 'utf8'));
  let applied = 0;
  const updates = {};
  for (const [addrStr, userVal] of Object.entries(data.values || {})) {
    const address = Number(addrStr);
    const ctrl = controlByAddress.get(address);
    if (!ctrl || !ctrl.writable) continue;
    const clamped = Math.max(ctrl.min, Math.min(ctrl.max, Math.round(userVal)));
    const devVal = protocol.userToDev(ctrl.conv, clamped);
    stateValues[address] = clamped;
    updates[address] = clamped;
    if (transport.writeParam(address, devVal)) applied++;
  }
  if (Object.keys(updates).length > 0) {
    broadcastToWindows('zg01:param-changed', { updates, source: 'app' });
  }
  return { ok: true, applied, name: data.name, updates };
});

/** 指定した .zgpreset ファイルを解析し、書き込み可能な全パラメータを ZG01 へ適用する */
function applyZgPresetFromPath(filePath) {
  const parsed = parseZgPresetFile(filePath);
  let applied = 0;
  let skipped = 0;
  const updates = {};
  for (const { address, devValue } of parsed.params) {
    const ctrl = controlByAddress.get(address);
    if (!ctrl || !ctrl.writable) {
      skipped++;
      continue;
    }
    const userVal = protocol.devToUser(ctrl.conv, devValue);
    if (userVal < ctrl.min || userVal > ctrl.max) {
      skipped++;
      continue;
    }
    stateValues[address] = userVal;
    updates[address] = userVal;
    if (transport.writeParam(address, devValue)) applied++;
  }
  if (Object.keys(updates).length > 0) {
    broadcastToWindows('zg01:param-changed', { updates, source: 'app' });
  }
  return {
    ok: true,
    name: parsed.displayName,
    blockLabel: parsed.blockLabel,
    applied,
    skipped,
    updates,
  };
}

ipcMain.handle('zg01:apply-zgpreset-file', (_, filePath) => {
  try {
    return applyZgPresetFromPath(filePath);
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('zg01:import-zgpreset-dialog', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Yamaha .zgpreset ファイルを開く',
    filters: [{ name: 'Yamaha ZG Preset', extensions: ['zgpreset'] }],
    properties: ['openFile'],
  });
  if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
  try {
    return applyZgPresetFromPath(res.filePaths[0]);
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---- DeckForge / 外部コントローラー連携用 ローカル HTTP ブリッジ (127.0.0.1:28197) ----
let controlBridgeServer = null;
const BRIDGE_PORT = 28197;
const BRIDGE_STATUS_ADDRESSES = [1, 59, 157, 232, 233, 234, 235, 236, 238, 258, 272, 273, 274, 372];

function startControlBridgeServer() {
  if (controlBridgeServer) return;
  controlBridgeServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const sendJson = (code, obj) => {
      res.statusCode = code;
      res.end(JSON.stringify(obj));
    };

    if (req.method === 'GET' && req.url === '/api/status') {
      const vals = {};
      for (const addr of BRIDGE_STATUS_ADDRESSES) {
        if (stateValues[addr] !== undefined) vals[String(addr)] = stateValues[addr];
      }
      return sendJson(200, {
        ok: true,
        connected: Boolean(lastStatus.connected),
        deviceName: lastStatus.deviceInfo?.productName || 'Yamaha ZG01',
        values: vals,
      });
    }

    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let data = {};
        try { data = body ? JSON.parse(body) : {}; } catch (_) {}

        if (req.url === '/api/set-param') {
          const address = Number(data.address);
          const ctrl = controlByAddress.get(address);
          if (!ctrl || !ctrl.writable) return sendJson(400, { ok: false, error: 'Invalid address' });
          let targetVal = data.userValue !== undefined ? Number(data.userValue) : Number(stateValues[address] || 0);
          if (data.delta !== undefined) {
            targetVal = Number(stateValues[address] || 0) + Number(data.delta);
          }
          const clamped = Math.max(ctrl.min, Math.min(ctrl.max, Math.round(targetVal)));
          const devVal = protocol.userToDev(ctrl.conv, clamped);
          stateValues[address] = clamped;
          const ok = transport.writeParam(address, devVal);
          broadcastToWindows('zg01:param-changed', { updates: { [address]: clamped }, source: 'app' });
          return sendJson(200, { ok, address, userValue: clamped });
        }

        if (req.url === '/api/toggle-param') {
          const address = Number(data.address);
          const ctrl = controlByAddress.get(address);
          if (!ctrl || !ctrl.writable) return sendJson(400, { ok: false, error: 'Invalid address' });
          const nextVal = Number(stateValues[address] || 0) ? 0 : 1;
          const devVal = protocol.userToDev(ctrl.conv, nextVal);
          stateValues[address] = nextVal;
          const ok = transport.writeParam(address, devVal);
          broadcastToWindows('zg01:param-changed', { updates: { [address]: nextVal }, source: 'app' });
          return sendJson(200, { ok, address, userValue: nextVal });
        }

        if (req.url === '/api/select-slot') {
          const idx = Math.max(0, Math.min(2, Number(data.slotIndex) || 0));
          const items = [
            { address: 372, userValue: idx },
            { address: 112, userValue: idx === 0 ? 1 : 0 },
            { address: 113, userValue: idx === 1 ? 1 : 0 },
            { address: 114, userValue: idx === 2 ? 1 : 0 },
          ];
          const updates = {};
          for (const it of items) {
            stateValues[it.address] = it.userValue;
            updates[it.address] = it.userValue;
            transport.writeParam(it.address, it.userValue);
          }
          broadcastToWindows('zg01:param-changed', { updates, source: 'app' });
          return sendJson(200, { ok: true, slotIndex: idx });
        }

        if (req.url === '/api/focus') {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
          return sendJson(200, { ok: true });
        }

        return sendJson(404, { ok: false, error: 'Not found' });
      });
      return;
    }

    sendJson(404, { ok: false, error: 'Not found' });
  });
  controlBridgeServer.on('error', () => { /* ポート競合時は静かに無視 */ });
  controlBridgeServer.listen(BRIDGE_PORT, '127.0.0.1');
}

if (gotSingleInstanceLock) {
app.whenReady().then(() => {
  appSettings = loadAppSettings();
  startControlBridgeServer();
  // Windows システム再生音（WASAPI ループバック）をダイアログ無しで Web Audio API へ渡す設定
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      if (sources.length > 0) {
        callback({ video: sources[0], audio: 'loopback' });
      } else {
        callback({});
      }
    } catch (_) {
      callback({});
    }
  });

  createWindow();
  // Auto-connect to ZG01 on startup
  setTimeout(() => transport.connect(), 300);
  // 起動 4 秒後にバックグラウンドで静かに最新リリースを確認（設定が ON の場合のみ）
  setTimeout(() => {
    if (appSettings.autoCheckUpdate !== false) {
      autoUpdater.checkForUpdates({ silent: true });
    }
  }, 4000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
}

// 2つ目のインスタンス起動を検知したら既存ウィンドウを前面へ復帰させる
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// ---- アプリ設定 ＆ 終了動作 IPC ハンドラ ----
ipcMain.handle('zg01:settings-get', () => appSettings);
ipcMain.handle('zg01:settings-save', (_e, patch) => {
  const next = saveAppSettings(patch);
  if (next.closeBehavior === 'tray') ensureTray();
  return next;
});
ipcMain.handle('zg01:app-close-action', (_e, { action, remember }) => {
  if (remember && (action === 'tray' || action === 'quit')) {
    saveAppSettings({ closeBehavior: action });
  }
  if (action === 'tray') {
    hideToTray();
    return { ok: true, action: 'tray' };
  }
  if (action === 'quit') {
    isQuitting = true;
    app.quit();
    return { ok: true, action: 'quit' };
  }
  return { ok: false };
});

// ---- 自動アップデート IPC ハンドラ ----
ipcMain.handle('zg01:updater-get-state', () => autoUpdater.getState());
ipcMain.handle('zg01:updater-check', async () => autoUpdater.checkForUpdates({ silent: false }));
ipcMain.handle('zg01:updater-download', async () => autoUpdater.downloadUpdate());
ipcMain.handle('zg01:updater-install', () => {
  const res = autoUpdater.installDownloadedUpdate(() => {
    isQuitting = true;
    winAudioRouter.restoreSyncOnQuit();
    transport.disconnect();
    if (gpuVcBridge) gpuVcBridge.stopServer();
  });
  if (res.ok) {
    setTimeout(() => app.quit(), 250);
  }
  return res;
});
// 手動アップデート：ローカルのインストーラ (.exe) を選んで安全に上書き更新
ipcMain.handle('zg01:updater-install-manual-exe', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '手動アップデート用インストーラ (.exe) を選択',
    filters: [{ name: 'Windows インストーラ (*.exe)', extensions: ['exe'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) {
    return { ok: false, canceled: true };
  }
  const exePath = r.filePaths[0];
  try {
    isQuitting = true;
    winAudioRouter.restoreSyncOnQuit();
    transport.disconnect();
    if (gpuVcBridge) gpuVcBridge.stopServer();
    const { spawn } = require('child_process');
    const child = spawn(exePath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    setTimeout(() => app.quit(), 250);
    return { ok: true, exePath };
  } catch (err) {
    isQuitting = false;
    return { ok: false, error: err.message };
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  winAudioRouter.restoreSyncOnQuit();
  transport.disconnect();
  if (gpuVcBridge) gpuVcBridge.stopServer();
});

app.on('window-all-closed', () => {
  winAudioRouter.restoreSyncOnQuit();
  transport.disconnect();
  if (gpuVcBridge) gpuVcBridge.stopServer();
  if (process.platform !== 'darwin') app.quit();
});
