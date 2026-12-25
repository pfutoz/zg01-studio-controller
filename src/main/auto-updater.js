'use strict';

// GitHub Releases 自動アップデートモジュール（非署名オープンソース Windows ビルド完全対応）
// 起動時チェック・手動チェック・進捗付きダウンロード・安全終了＆インストーラ起動を統括する

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');

const DEFAULT_OWNER = 'pfutoz';
const DEFAULT_REPO = 'zg01-studio-controller';

/** SemVer 比較 (a > b なら正, 同じなら 0, a < b なら負) */
function compareVersions(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

/** HTTPS GET（301/302/307/308 リダイレクト追従） */
function httpsGetStream(url, headers = {}, maxRedirects = 6) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'ZG01-Studio-Controller-Updater',
        ...headers,
      },
      timeout: 20000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (maxRedirects <= 0) return reject(new Error('Too many redirects'));
        return resolve(httpsGetStream(res.headers.location, headers, maxRedirects - 1));
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      resolve(res);
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
  });
}

async function fetchJson(url) {
  const res = await httpsGetStream(url, { Accept: 'application/vnd.github+json' });
  return new Promise((resolve, reject) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(new Error(`JSON parse error: ${e.message}`));
      }
    });
    res.on('error', reject);
  });
}

class AppAutoUpdater {
  constructor({ currentVersion, owner = DEFAULT_OWNER, repo = DEFAULT_REPO, onStateChange = () => {} }) {
    this.currentVersion = String(currentVersion || '0.0.0');
    this.owner = owner;
    this.repo = repo;
    this.onStateChange = onStateChange;

    this.state = {
      status: 'idle', // idle | checking | available | up-to-date | downloading | downloaded | error
      currentVersion: this.currentVersion,
      latestVersion: null,
      releaseName: null,
      releaseNotes: '',
      releaseUrl: `https://github.com/${this.owner}/${this.repo}/releases`,
      downloadUrl: null,
      assetName: null,
      progress: 0,
      downloadedPath: null,
      error: null,
    };
  }

  _emit(patch) {
    this.state = { ...this.state, ...patch };
    try { this.onStateChange(this.state); } catch (_) {}
    return this.state;
  }

  getState() {
    return this.state;
  }

  async checkForUpdates({ silent = false } = {}) {
    if (this.state.status === 'checking' || this.state.status === 'downloading') {
      return this.state;
    }
    this._emit({ status: 'checking', error: null });
    try {
      const apiUrl = `https://api.github.com/repos/${this.owner}/${this.repo}/releases/latest`;
      const rel = await fetchJson(apiUrl);
      const latestVersion = String(rel.tag_name || rel.name || '').replace(/^v/i, '').trim();
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const exeAsset = assets.find((a) => /\.exe$/i.test(a.name || ''));

      if (!latestVersion) {
        return this._emit({ status: 'up-to-date', latestVersion: this.currentVersion });
      }

      const cmp = compareVersions(latestVersion, this.currentVersion);
      if (cmp > 0) {
        return this._emit({
          status: 'available',
          latestVersion,
          releaseName: rel.name || `v${latestVersion}`,
          releaseNotes: String(rel.body || '').slice(0, 2000),
          releaseUrl: rel.html_url || this.state.releaseUrl,
          downloadUrl: exeAsset?.browser_download_url || null,
          assetName: exeAsset?.name || `ZG01 Studio Controller Setup ${latestVersion}.exe`,
          progress: 0,
          downloadedPath: null,
          error: null,
        });
      }

      return this._emit({
        status: 'up-to-date',
        latestVersion,
        releaseName: rel.name || `v${latestVersion}`,
        releaseUrl: rel.html_url || this.state.releaseUrl,
        error: null,
      });
    } catch (err) {
      return this._emit({
        status: silent ? 'idle' : 'error',
        error: silent ? null : (err.message || String(err)),
      });
    }
  }

  async downloadUpdate() {
    if (!this.state.downloadUrl) {
      return this._emit({ status: 'error', error: 'ダウンロード可能な Windows インストーラ (.exe) が見つかりません' });
    }
    if (this.state.status === 'downloading') return this.state;

    const tempDir = path.join(os.tmpdir(), 'zg01-studio-update');
    fs.mkdirSync(tempDir, { recursive: true });
    const safeName = (this.state.assetName || 'ZG01-Setup.exe').replace(/[<>:"/\\|?*]/g, '_');
    const destPath = path.join(tempDir, safeName);

    this._emit({ status: 'downloading', progress: 0, error: null, downloadedPath: null });
    try {
      const res = await httpsGetStream(this.state.downloadUrl);
      const totalBytes = Number(res.headers['content-length']) || 0;
      let received = 0;
      let lastPct = -1;

      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(destPath);
        res.on('data', (chunk) => {
          received += chunk.length;
          if (totalBytes > 0) {
            const pct = Math.min(99, Math.round((received / totalBytes) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              this._emit({ status: 'downloading', progress: pct });
            }
          }
        });
        res.pipe(ws);
        ws.on('finish', () => ws.close(resolve));
        ws.on('error', reject);
        res.on('error', reject);
      });

      return this._emit({
        status: 'downloaded',
        progress: 100,
        downloadedPath: destPath,
        error: null,
      });
    } catch (err) {
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (_) {}
      return this._emit({ status: 'error', error: `ダウンロード失敗: ${err.message}` });
    }
  }

  installDownloadedUpdate(onBeforeQuit) {
    const file = this.state.downloadedPath;
    if (!file || !fs.existsSync(file)) {
      return { ok: false, error: 'ダウンロード済みのインストーラが見つかりません' };
    }
    try {
      if (typeof onBeforeQuit === 'function') onBeforeQuit();
      const child = spawn(file, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}

module.exports = { AppAutoUpdater, compareVersions };
