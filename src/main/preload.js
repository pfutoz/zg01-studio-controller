'use strict';

// Renderer プロセス（画面側）へ安全に公開する IPC ブリッジ API (window.zg01)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zg01', {
  // 初期データ（全375パラメータ定義・現在値・接続状態）を取得
  getInitData: () => ipcRenderer.invoke('zg01:get-init-data'),
  // USB バルク接続／切断
  connect: () => ipcRenderer.invoke('zg01:connect'),
  disconnect: () => ipcRenderer.invoke('zg01:disconnect'),
  // パラメータ書き込み（UI単位／デバイス生値／一括送信）
  setParam: (address, userValue) => ipcRenderer.invoke('zg01:set-param', { address, userValue }),
  setParamDev: (address, devValue) => ipcRenderer.invoke('zg01:set-param-dev', { address, devValue }),
  setParamsBatch: (items) => ipcRenderer.invoke('zg01:set-params-batch', items),
  // 本体メモリ保存・リセット・状態読み込み要求
  saveToDevice: () => ipcRenderer.invoke('zg01:save-to-device'),
  resetDevice: () => ipcRenderer.invoke('zg01:reset-device'),
  requestStateRead: () => ipcRenderer.invoke('zg01:request-state-read'),
  // 公式 Yamaha ZG Controller の起動有無チェック
  checkOfficialApp: () => ipcRenderer.invoke('zg01:check-official-app'),
  // プリセット管理（一覧・保存・削除・読込・.zgpreset インポート）
  listPresets: () => ipcRenderer.invoke('zg01:list-presets'),
  savePreset: (name, category, values) => ipcRenderer.invoke('zg01:save-preset', { name, category, values }),
  deletePreset: (id) => ipcRenderer.invoke('zg01:delete-preset', id),
  loadPreset: (id) => ipcRenderer.invoke('zg01:load-preset', id),
  importZgPresetDialog: () => ipcRenderer.invoke('zg01:import-zgpreset-dialog'),
  applyZgPresetFile: (filePath) => ipcRenderer.invoke('zg01:apply-zgpreset-file', filePath),

  // Main プロセスからのプッシュ通知購読（接続状態／20Hzメーター／状態同期）
  onStatus: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('zg01:status', fn);
    return () => ipcRenderer.removeListener('zg01:status', fn);
  },
  onMeters: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('zg01:meters', fn);
    return () => ipcRenderer.removeListener('zg01:meters', fn);
  },
  onStateUpdated: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('zg01:state-updated', fn);
    return () => ipcRenderer.removeListener('zg01:state-updated', fn);
  },
});
