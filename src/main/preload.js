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
  // 本体メモリ保存・リセット・状態読み込み要求・1/2/3 スロット操作
  saveToDevice: () => ipcRenderer.invoke('zg01:save-to-device'),
  resetDevice: () => ipcRenderer.invoke('zg01:reset-device'),
  requestStateRead: () => ipcRenderer.invoke('zg01:request-state-read'),
  selectHwSlot: (slotIndex) => ipcRenderer.invoke('zg01:select-hw-slot', slotIndex),
  saveToSlot: (slotIndex) => ipcRenderer.invoke('zg01:save-to-slot', slotIndex),
  getSlotMappings: () => ipcRenderer.invoke('zg01:get-slot-mappings'),
  setSlotMappings: (data) => ipcRenderer.invoke('zg01:set-slot-mappings', data),
  // 独立 ZG01 ビジュアルウィンドウ制御
  openHwWindow: () => ipcRenderer.invoke('zg01:open-hw-window'),
  closeHwWindow: () => ipcRenderer.invoke('zg01:close-hw-window'),
  getHwWindowState: () => ipcRenderer.invoke('zg01:get-hw-window-state'),
  setHwAlwaysOnTop: (flag) => ipcRenderer.invoke('zg01:set-hw-always-on-top', flag),
  // GPU AI ボイチェン（RTX 5070 / VCClient 連携）
  gpuVc: {
    detectEnv: () => ipcRenderer.invoke('zg01:gpu-vc-env'),
    getConfig: () => ipcRenderer.invoke('zg01:gpu-vc-get-config'),
    saveConfig: (patch) => ipcRenderer.invoke('zg01:gpu-vc-save-config', patch),
    getInfo: () => ipcRenderer.invoke('zg01:gpu-vc-info'),
    updateSetting: (key, val) => ipcRenderer.invoke('zg01:gpu-vc-update', { key, val }),
    launch: (customPath) => ipcRenderer.invoke('zg01:gpu-vc-launch', customPath),
    stop: () => ipcRenderer.invoke('zg01:gpu-vc-stop'),
    pickExecutable: () => ipcRenderer.invoke('zg01:gpu-vc-pick-exe'),
  },
  openExternal: (url) => ipcRenderer.invoke('zg01:open-external', url),
  openHelpManual: () => ipcRenderer.invoke('zg01:open-help-manual'),
  // アプリ設定 ＆ 終了/タスクトレイ常駐制御
  settings: {
    get: () => ipcRenderer.invoke('zg01:settings-get'),
    save: (patch) => ipcRenderer.invoke('zg01:settings-save', patch),
  },
  appCloseAction: (action, remember = false) => ipcRenderer.invoke('zg01:app-close-action', { action, remember }),
  onAskCloseAction: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('zg01:ask-close-action', fn);
    return () => ipcRenderer.removeListener('zg01:ask-close-action', fn);
  },
  onOpenSettings: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('zg01:open-settings', fn);
    return () => ipcRenderer.removeListener('zg01:open-settings', fn);
  },
  // 自動アップデート（GitHub Releases）
  updater: {
    getState: () => ipcRenderer.invoke('zg01:updater-get-state'),
    check: () => ipcRenderer.invoke('zg01:updater-check'),
    download: () => ipcRenderer.invoke('zg01:updater-download'),
    install: () => ipcRenderer.invoke('zg01:updater-install'),
    installManualExe: () => ipcRenderer.invoke('zg01:updater-install-manual-exe'),
    onState: (cb) => {
      const fn = (_, data) => cb(data);
      ipcRenderer.on('zg01:updater-state', fn);
      return () => ipcRenderer.removeListener('zg01:updater-state', fn);
    },
  },
  // Shazam 風 楽曲認識 & Amazon Music リンク
  songId: {
    recognize: (wavUint8) => ipcRenderer.invoke('zg01:song-recognize', wavUint8),
    getHistory: () => ipcRenderer.invoke('zg01:song-history'),
    clearHistory: () => ipcRenderer.invoke('zg01:song-clear-history'),
  },
  // Windows 既定オーディオ IN / OUT 切替
  winAudio: {
    list: () => ipcRenderer.invoke('zg01:win-audio-list'),
    setDefault: (deviceId, setComm = false) => ipcRenderer.invoke('zg01:win-audio-set-default', { deviceId, setComm }),
    gpuEqOn: () => ipcRenderer.invoke('zg01:win-audio-gpu-eq-on'),
    gpuEqOff: () => ipcRenderer.invoke('zg01:win-audio-gpu-eq-off'),
  },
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
  onParamChanged: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('zg01:param-changed', fn);
    return () => ipcRenderer.removeListener('zg01:param-changed', fn);
  },
  onHwWindowState: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('zg01:hw-window-state', fn);
    return () => ipcRenderer.removeListener('zg01:hw-window-state', fn);
  },
  onSlotMappingsUpdated: (cb) => {
    const fn = (_, data) => cb(data);
    ipcRenderer.on('zg01:slot-mappings-updated', fn);
    return () => ipcRenderer.removeListener('zg01:slot-mappings-updated', fn);
  },
});
