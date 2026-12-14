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
  serverUrl: 'http://127.0.0.1:18888',
  executablePath: '',
  autoBypassZgDsp: true,
};

class GpuVcBridge {
  constructor(userDataDir) {
    this.configPath = path.join(userDataDir, 'gpu-vc-config.json');
    this.config = this._loadConfig();
    this.serverProc = null;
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

  /** VCClient GET /info から現在の GPU・モデル一覧・パラメータを取得 */
  async getInfo() {
    try {
      const info = await this._request('GET', '/info');
      // modelSlots は配列またはオブジェクト形式のどちらでも正規化して返す
      const rawSlots = info.modelSlots || [];
      const slotsList = Array.isArray(rawSlots)
        ? rawSlots.map((s, idx) => ({ ...(s || {}), slotIndex: s?.slotIndex ?? idx }))
        : Object.entries(rawSlots).map(([k, s]) => ({ ...(s || {}), slotIndex: s?.slotIndex ?? Number(k) }));

      const activeSlots = slotsList.filter((s) => s && (s.name || s.modelFile || s.voiceChangerType));
      return {
        ok: true,
        online: true,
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

  /** VCClient POST /update_settings でパラメータをリアルタイム変更 */
  async updateSetting(key, val) {
    // VCClient FastAPI は multipart/form-data (key, val) を標準で受け付ける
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
      // 一部の互換サーバー（JSON のみ受付）向けに JSON フォールバック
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
