'use strict';

// 各タブのスクリーンショットを docs/screenshots/ へ自動撮影するユーティリティ
// 実行方法: node scripts/run-capture.js

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain } = require('electron');
const controlMap = require('../src/shared/control-map-zg01.json');
const protocol = require('../src/main/zg01-protocol');

const outDir = path.join(__dirname, '../docs/screenshots');
fs.mkdirSync(outDir, { recursive: true });

// 見栄えの良いデモ用の初期値（実機には一切書き込まない）
const demoValues = {};
for (const c of controlMap) {
  demoValues[c.address] = (c.conv === 'gain' || c.conv === 'q')
    ? protocol.devToUser(c.conv, c.dev_default)
    : c.def;
}
// リアルで見栄えする設定例をセット
Object.assign(demoValues, {
  // Mixer & Routing
  269: 108, 270: 96, 271: 112, 280: 1, 281: 1, 278: 1, 276: 1,
  233: 88, 234: 72, 235: 68, 236: 82, 238: 1, 260: 1,
  // Playback DSP (Monitor 4-Band EQ + Game 10-Band EQ + 3D)
  157: 1, 213: 1, 137: 1, 138: 1, 159: 1,
  348: 1, 349: 1, 350: 1, 351: 1, 352: 1, 355: 1,
  356: 35, 357: -20, 358: 25, 359: 40,
  360: 90, 361: 420, 362: 3200, 363: 11000,
  364: 100, 365: 140, 366: 120, 367: 100,
  // Game 10-Band EQ curve
  318: 45, 319: 30, 320: 10, 321: -25, 322: -15,
  323: 15, 324: 40, 325: 55, 326: 35, 327: 20,
  // Mic DSP Studio (Gate + Comp + 4-Band EQ + Limiter)
  2: 1, 3: 45, 9: 1, 10: 62, 17: 1, 33: 1, 34: 70,
  288: 1, 289: 1, 290: 1, 291: 1, 292: 1, 295: 1,
  296: -45, 297: -25, 298: 35, 299: 45,
  300: 110, 301: 360, 302: 2800, 303: 9500,
  304: 100, 305: 180, 306: 140, 307: 100,
  // Voice FX
  66: 1, 67: 42,
});

ipcMain.handle('zg01:get-init-data', () => ({
  status: { connected: true, deviceInfo: { name: 'Yamaha ZG01' } },
  controls: controlMap,
  values: demoValues,
}));
ipcMain.handle('zg01:check-official-app', () => ({ running: false }));
ipcMain.handle('zg01:list-presets', () => ({
  user: [
    { id: '1', name: '配信用クリアボイス', category: 'MIC DSP', paramCount: 56 },
    { id: '2', name: 'FPS 足音ブースト', category: 'GAME FX', paramCount: 41 },
    { id: '3', name: '音楽鑑賞モニターEQ', category: 'FULL', paramCount: 375 },
  ],
  factory: [
    { id: 'f1', name: 'MonitorSample1', category: 'MONITOR EQ', paramCount: 18 },
    { id: 'f2', name: 'MonitorSample2', category: 'MONITOR EQ', paramCount: 18 },
  ],
}));
ipcMain.handle('zg01:set-param', () => ({ ok: true }));
ipcMain.handle('zg01:set-params-batch', () => ({ ok: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    show: true,
    backgroundColor: '#0b0e14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../src/main/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await win.loadFile(path.join(__dirname, '../src/renderer/index.html'));
  await sleep(600);

  const demoMeters = {
    micIn: { db: -18.5, peakDb: -12.0 },
    micOut: { db: -14.2, peakDb: -8.5 },
    pcIn: [{ db: -16.0, peakDb: -10.5 }, { db: -17.2, peakDb: -11.0 }],
    hdmiIn: [{ db: -48.0, peakDb: -42.0 }, { db: -48.0, peakDb: -42.0 }],
    gameMix: [{ db: -15.5, peakDb: -9.8 }, { db: -16.2, peakDb: -10.2 }],
    streamMix: [
      { db: -15.0, peakDb: -9.0 }, { db: -15.4, peakDb: -9.2 },   // MIC
      { db: -24.0, peakDb: -18.0 }, { db: -24.5, peakDb: -18.5 }, // VOICE
      { db: -16.0, peakDb: -10.0 }, { db: -16.8, peakDb: -10.5 }, // GAME
      { db: -11.5, peakDb: -6.2 }, { db: -12.0, peakDb: -6.8 },   // STREAM OUT
    ],
  };

  const tabs = [
    { tab: 'quick', file: '00-quick-setup.png' },
    { tab: 'mixer', file: '01-mixer.png' },
    { tab: 'playback', file: '02-playback-dsp.png' },
    { tab: 'mic-dsp', file: '03-mic-dsp.png' },
    { tab: 'fx', file: '04-voice-fx.png' },
    { tab: 'sampler', file: '06-sampler-hum.png' },
    { tab: 'presets', file: '05-presets.png' },
  ];

  for (const t of tabs) {
    await win.webContents.executeJavaScript(`
      document.querySelector('#main-tabs .tab[data-tab="${t.tab}"]').click();
      document.querySelector('.workspace').scrollTop = 0;
      window.dispatchEvent(new Event('resize'));
    `);
    win.webContents.send('zg01:meters', demoMeters);
    await sleep(350);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, t.file), img.toPNG());
    console.log('Captured:', t.file);
  }

  app.quit();
});
