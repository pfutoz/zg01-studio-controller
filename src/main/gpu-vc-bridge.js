'use strict';

// GPU AI ボイチェン（w-okada Voice Changer / VCClient / Beatrice / RVC）連携ブリッジ
// 1. ローカル GPU（RTX 5070 等）および仮想オーディオケーブル（VB-Cable 等）の自動検出
// 2. VCClient サーバーの起動・終了管理
// 3. VCClient REST API (/info, /update_settings) を介したリアルタイム声モデル・ピッチ・パススルー制御

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFile, spawn } = require('child_process');

const DEFAULT_CONFIG = {
  serverUrl: 'http://127.0.0.1:18000',
  executablePath: '',
  autoBypassZgDsp: true,
};

class GpuVcBridge {
  constructor(userDataDir) {
    this.configPath = path.join(userDataDir, 'gpu-vc-config.json');
    this.config = this._loadConfig();
    this.serverProc = null;
    this.apiVersion = 'v2'; // 'v2' (port 18000) or 'v1' (port 18888)
    this.v2ConfigCache = null;
    this.v2SlotsCache = [];
  }

  _loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        return { ...DEFAULT_CONFIG, ...parsed };
      }
    } catch (_) { /* ignore */ }
    return { ...DEFAULT_CONFIG };
  }

  saveConfig(patch = {}) {
    this.config = { ...this.config, ...patch };
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch (_) { /* ignore */ }
    return this.config;
  }

  getConfig() {
    return {
      ...this.config,
      managedProcessRunning: Boolean(this.serverProc && !this.serverProc.killed),
    };
  }

  /** NVIDIA GPU (nvidia-smi) と仮想オーディオデバイス (VB-Cable 等) の有無を診断する */
  async detectEnvironment() {
    const gpu = await new Promise((resolve) => {
      execFile(
        'nvidia-smi',
        ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'],
        { timeout: 3000 },
        (err, stdout) => {
          if (err || !stdout) return resolve({ found: false, name: '未検出（NVIDIA GPU なし）', vram: '', driver: '' });
          const first = stdout.trim().split(/\r?\n/)[0] || '';
          const parts = first.split(',').map((s) => s.trim());
          resolve({
            found: true,
            name: parts[0] || 'NVIDIA GPU',
            vram: parts[1] || '',
            driver: parts[2] || '',
          });
        }
      );
    });

    const virtualAudio = await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-Command', "(Get-CimInstance Win32_SoundDevice | Select-Object -ExpandProperty Name) -join \"`n\""],
        { timeout: 4000 },
        (err, stdout) => {
          if (err || !stdout) return resolve({ found: false, devices: [] });
          const all = stdout.trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          const matched = all.filter((n) => /vb-audio|cable|voicemeeter|virtual audio/i.test(n) && !/nvidia virtual audio/i.test(n));
          resolve({ found: matched.length > 0, devices: matched });
        }
      );
    });

    return { gpu, virtualAudio };
  }

  /** 登録した VCClient 実行ファイル (.exe / .bat) をバックグラウンド起動する */
  launchServer(customPath) {
    const target = (customPath || this.config.executablePath || '').trim();
    if (!target || !fs.existsSync(target)) {
      return { ok: false, error: 'VCClient の実行ファイル (.exe / .bat) が見つかりません。先にパスを指定してください。' };
    }
    if (this.serverProc && !this.serverProc.killed) {
      return { ok: true, alreadyRunning: true };
    }

    const cwd = path.dirname(target);
    const lower = target.toLowerCase();
    try {
      if (lower.endsWith('.bat') || lower.endsWith('.cmd')) {
        this.serverProc = spawn('cmd.exe', ['/c', target], {
          cwd,
          detached: false,
          stdio: 'ignore',
          windowsHide: false,
        });
      } else {
        this.serverProc = spawn(target, [], {
          cwd,
          detached: false,
          stdio: 'ignore',
          windowsHide: false,
        });
      }
      this.serverProc.on('exit', () => {
        this.serverProc = null;
      });
      this.serverProc.on('error', () => {
        this.serverProc = null;
      });
      return { ok: true, pid: this.serverProc.pid };
    } catch (e) {
      this.serverProc = null;
      return { ok: false, error: e.message };
    }
  }

  /** アプリから起動した VCClient プロセスを停止する */
  stopServer() {
    if (!this.serverProc || this.serverProc.killed) {
      this.serverProc = null;
      return { ok: true, stopped: false };
    }
    try {
      if (process.platform === 'win32' && this.serverProc.pid) {
        execFile('taskkill', ['/PID', String(this.serverProc.pid), '/T', '/F'], () => {});
      } else {
        this.serverProc.kill();
      }
      this.serverProc = null;
      return { ok: true, stopped: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /** HTTP/HTTPS 汎用リクエスト（ローカル VCClient REST API 向け） */
  _request(method, endpoint, bodyBuf = null, headers = {}, timeoutMs = 2500) {
    return new Promise((resolve, reject) => {
      let urlObj;
      try {
        const base = (this.config.serverUrl || DEFAULT_CONFIG.serverUrl).replace(/\/+$/, '');
        urlObj = new URL(`${base}${endpoint}`);
      } catch (e) {
        return reject(new Error('サーバー URL が不正です'));
      }

      const lib = urlObj.protocol === 'https:' ? https : http;
      const req = lib.request(
        {
          hostname: urlObj.hostname,
          port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
          path: urlObj.pathname + urlObj.search,
          method,
          headers: {
            ...headers,
            ...(bodyBuf ? { 'Content-Length': bodyBuf.length } : {}),
          },
          timeout: timeoutMs,
          rejectUnauthorized: false,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode >= 400) {
              return reject(new Error(`HTTP ${res.statusCode}: ${raw.slice(0, 120)}`));
            }
            try {
              resolve(JSON.parse(raw));
            } catch (_) {
              resolve({ raw });
            }
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('タイムアウト（VCClient が起動していない可能性があります）'));
      });
      req.on('error', (err) => reject(err));
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  }

  /** VCClient (v2 / v1 両対応) から現在の GPU・モデル一覧・パラメータを取得 */
  async getInfo() {
    // 1. まず VCClient v2 API (/api/configuration-manager/configuration & /api/slot-manager/slots) を試行
    try {
      const [cfg, slotsRaw] = await Promise.all([
        this._request('GET', '/api/configuration-manager/configuration'),
        this._request('GET', '/api/slot-manager/slots'),
      ]);
      if (cfg && typeof cfg === 'object' && 'current_slot_index' in cfg) {
        this.apiVersion = 'v2';
        this.v2ConfigCache = cfg;
        const arr = Array.isArray(slotsRaw) ? slotsRaw : [];
        this.v2SlotsCache = arr;
        const activeSlots = arr
          .filter((s) => s && (s.name || s.model_file || s.voice_changer_type))
          .map((s) => ({
            slotIndex: s.slot_index ?? 0,
            name: s.name || s.model_file || `Slot ${s.slot_index}`,
            voiceChangerType: s.inferencer_type || s.voice_changer_type || 'AI',
            pitchShift: s.pitch_shift ?? 0,
            chunkSec: s.chunk_sec ?? 0.5,
          }));
        const curSlot = arr.find((s) => s && s.slot_index === cfg.current_slot_index) || arr[0] || {};
        return {
          ok: true,
          online: true,
          apiVersion: 'v2',
          info: {
            voiceChangerType: curSlot.inferencer_type || curSlot.voice_changer_type || 'VCClient v2',
            modelSlotIndex: cfg.current_slot_index ?? 0,
            passThrough: Boolean(cfg.pass_through),
            tran: curSlot.pitch_shift ?? 0,
            formantShift: curSlot.formant_shift ?? 0,
            serverReadChunkSize: Math.round((curSlot.chunk_sec ?? 0.25) * 512),
            outputAudioGain: cfg.audio_output_device_gain ?? 1.0,
          },
          slots: activeSlots,
        };
      }
    } catch (_) {
      // fall through to v1
    }

    // 2. VCClient v1 API (GET /info) へフォールバック
    try {
      const info = await this._request('GET', '/info');
      this.apiVersion = 'v1';
      const rawSlots = info.modelSlots || [];
      const slotsList = Array.isArray(rawSlots)
        ? rawSlots.map((s, idx) => ({ ...(s || {}), slotIndex: s?.slotIndex ?? idx }))
        : Object.entries(rawSlots).map(([k, s]) => ({ ...(s || {}), slotIndex: s?.slotIndex ?? Number(k) }));

      const activeSlots = slotsList.filter((s) => s && (s.name || s.modelFile || s.voiceChangerType));
      return {
        ok: true,
        online: true,
        apiVersion: 'v1',
        info,
        slots: activeSlots,
      };
    } catch (e) {
      return {
        ok: false,
        online: false,
        error: e.message,
      };
    }
  }

  /** VCClient (v2 / v1 両対応) でパラメータをリアルタイム変更 */
  async updateSetting(key, val) {
    if (this.apiVersion === 'v2') {
      try {
        if (!this.v2ConfigCache) {
          await this.getInfo();
        }
        // Configuration 系 (スロット切替 / パススルー / 出力ゲイン)
        if (key === 'modelSlotIndex' || key === 'passThrough' || key === 'outputAudioGain') {
          const nextCfg = { ...(this.v2ConfigCache || {}) };
          if (key === 'modelSlotIndex') nextCfg.current_slot_index = Number(val);
          if (key === 'passThrough') nextCfg.pass_through = Boolean(val);
          if (key === 'outputAudioGain') nextCfg.audio_output_device_gain = Number(val);
          const buf = Buffer.from(JSON.stringify(nextCfg), 'utf8');
          const data = await this._request('PUT', '/api/configuration-manager/configuration', buf, {
            'Content-Type': 'application/json',
          });
          this.v2ConfigCache = nextCfg;
          return { ok: true, data };
        }
        // Slot 系 (ピッチ / フォルマント / チャンク)
        if (key === 'tran' || key === 'formantShift' || key === 'serverReadChunkSize') {
          const curIdx = this.v2ConfigCache?.current_slot_index ?? 0;
          const slotObj = this.v2SlotsCache.find((s) => s && s.slot_index === curIdx);
          if (!slotObj) return { ok: false, error: '選択中スロットが見つかりません' };
          const nextSlot = { ...slotObj };
          if (key === 'tran') nextSlot.pitch_shift = Number(val);
          if (key === 'formantShift') nextSlot.formant_shift = Number(val);
          if (key === 'serverReadChunkSize') nextSlot.chunk_sec = Number((Number(val) / 512).toFixed(2));
          const buf = Buffer.from(JSON.stringify(nextSlot), 'utf8');
          const data = await this._request('PUT', `/api/slot-manager/slots/${curIdx}`, buf, {
            'Content-Type': 'application/json',
          });
          Object.assign(slotObj, nextSlot);
          return { ok: true, data };
        }
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    // VCClient v1 FastAPI (POST /update_settings)
    const boundary = `----Zg01VcBoundary${Date.now()}`;
    const strVal = typeof val === 'object' ? JSON.stringify(val) : String(val);
    const multipart = Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="key"\r\n\r\n${key}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="val"\r\n\r\n${strVal}\r\n` +
      `--${boundary}--\r\n`,
      'utf8'
    );
    try {
      const data = await this._request(
        'POST',
        '/update_settings',
        multipart,
        { 'Content-Type': `multipart/form-data; boundary=${boundary}` }
      );
      return { ok: true, data };
    } catch (firstErr) {
      try {
        const jsonBuf = Buffer.from(JSON.stringify({ key, val }), 'utf8');
        const data = await this._request(
          'POST',
          '/update_settings',
          jsonBuf,
          { 'Content-Type': 'application/json' }
        );
        return { ok: true, data };
      } catch (_) {
        return { ok: false, error: firstErr.message };
      }
    }
  }
}

module.exports = { GpuVcBridge };
