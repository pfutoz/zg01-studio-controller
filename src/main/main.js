'use strict';

// Electron メインプロセス エントリポイント
// ウィンドウ管理、ZG01ハードウェア通信、プリセット保存/読込、IPCハンドラを統括する

const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, desktopCapturer, session } = require('electron');
const { YsusbTransport } = require('./ysusb-transport');
const protocol = require('./zg01-protocol');
const { parseZgPresetFile } = require('./zgpreset-parser');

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
const transport = new YsusbTransport();
let lastStatus = { connected: false, error: null, deviceInfo: null };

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

/** メインウィンドウを生成する */
function getIconPath() {
  const raw = path.join(__dirname, '../../assets/icon.ico');
  return raw.replace('app.asar', 'app.asar.unpacked');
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
}

// ハードウェア通信イベントを Renderer プロセスへ転送
transport.on('error', () => {
  // USB抜線時などに未処理エラーダイアログが出ないよう安全に吸収
});

transport.on('status', (s) => {
  lastStatus = s;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('zg01:status', s);
  }
});

transport.on('meters', (m) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('zg01:meters', m);
  }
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
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('zg01:state-updated', updates);
  }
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
  return { ok, address, userValue: clamped, devVal };
});

ipcMain.handle('zg01:set-param-dev', (_, { address, devValue }) => {
  const ctrl = controlByAddress.get(address);
  if (!ctrl || !ctrl.writable) return { ok: false, error: 'Read-only or unknown address' };
  const userVal = protocol.devToUser(ctrl.conv, devValue);
  stateValues[address] = userVal;
  const ok = transport.writeParam(address, devValue);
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
  return { ok: true, applied, updates };
});

ipcMain.handle('zg01:save-to-device', () => ({ ok: transport.saveToDevice() }));
ipcMain.handle('zg01:reset-device', () => ({ ok: transport.resetDevice() }));
ipcMain.handle('zg01:request-state-read', () => ({ ok: transport.requestStateRead() }));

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

app.whenReady().then(() => {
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

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  transport.disconnect();
});

app.on('window-all-closed', () => {
  transport.disconnect();
  if (process.platform !== 'darwin') app.quit();
});
