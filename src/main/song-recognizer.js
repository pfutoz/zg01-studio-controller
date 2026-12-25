'use strict';

// Shazam 風 楽曲認識モジュール（shazamio-core WASM + Shazam Discovery API JP）
// PC 再生音（WASAPI ループバック）またはマイクの 5〜7 秒 WAV バッファから
// 音響指紋を生成して曲名・アーティスト・ジャケット画像・Amazon Music リンクを返す。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { recognizeBytes } = require('shazamio-core');

const USER_AGENTS = [
  'Shazam/3685 CFNetwork/1197 Darwin/20.0.0',
  'Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230805.001)',
];

class SongRecognizer {
  constructor(userDataDir) {
    this.historyPath = path.join(userDataDir, 'song-history.json');
  }

  getHistory() {
    try {
      if (!fs.existsSync(this.historyPath)) return [];
      const arr = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  _saveToHistory(track) {
    try {
      const list = this.getHistory();
      // 直前と同じ曲なら日時だけ更新
      const filtered = list.filter((x) => !(x.title === track.title && x.artist === track.artist));
      filtered.unshift(track);
      const trimmed = filtered.slice(0, 30);
      fs.mkdirSync(path.dirname(this.historyPath), { recursive: true });
      fs.writeFileSync(this.historyPath, JSON.stringify(trimmed, null, 2), 'utf8');
      return trimmed;
    } catch (_) {
      return [track];
    }
  }

  clearHistory() {
    try {
      if (fs.existsSync(this.historyPath)) fs.unlinkSync(this.historyPath);
    } catch (_) { /* ignore */ }
    return [];
  }

  /**
   * WAV バイナリバッファ（16kHz/48kHz PCM WAV）から楽曲を認識する
   */
  async recognizeWavBuffer(wavBuffer) {
    const bytes = wavBuffer instanceof Uint8Array ? wavBuffer : new Uint8Array(wavBuffer);
    if (!bytes || bytes.length < 4000) {
      return { ok: false, found: false, error: '音声データが短すぎます' };
    }

    let sigs = [];
    try {
      sigs = recognizeBytes(bytes, 0, 12);
    } catch (e) {
      return { ok: false, found: false, error: `指紋生成エラー: ${e.message}` };
    }

    if (!sigs || sigs.length === 0) {
      return { ok: false, found: false, error: '音声から特徴を抽出できませんでした（音量を上げて再試行してください）' };
    }

    try {
      for (const sig of sigs) {
        const uri = sig.uri;
        const samplems = sig.samplems || 5000;
        if (!uri) continue;

        const uuid1 = crypto.randomUUID().toUpperCase();
        const uuid2 = crypto.randomUUID().toUpperCase();
        const nowMs = Date.now();
        const url = `https://amp.shazam.com/discovery/v5/ja/JP/iphone/-/tag/${uuid1}/${uuid2}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3`;
        const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': ua,
            'Content-Language': 'ja-JP',
          },
          body: JSON.stringify({
            geolocation: { altitude: 300, latitude: 35.68, longitude: 139.76 },
            signature: { samplems, timestamp: nowMs, uri },
            timestamp: nowMs,
            timezone: 'Asia/Tokyo',
          }),
        });

        if (!res.ok) {
          return { ok: false, found: false, error: `Shazam API エラー (HTTP ${res.status})` };
        }

        const data = await res.json();
        if (data && data.track && data.track.title) {
          const t = data.track;
          const title = t.title || '';
          const artist = t.subtitle || '';
          let album = '';
          let released = '';
          const songSection = (t.sections || []).find((s) => s.type === 'SONG');
          if (songSection && Array.isArray(songSection.metadata)) {
            for (const m of songSection.metadata) {
              if (/album|アルバム/i.test(m.title || '')) album = m.text || '';
              if (/released|リリース|発売/i.test(m.title || '')) released = m.text || '';
            }
          }

          const query = encodeURIComponent(`${artist} ${title}`.trim());
          const track = {
            title,
            artist,
            album,
            released,
            genre: t.genres?.primary || '',
            coverArt: t.images?.coverarthq || t.images?.coverart || '',
            shazamUrl: t.url || '',
            amazonMusicUrl: `https://music.amazon.co.jp/search/${query}`,
            youtubeUrl: `https://www.youtube.com/results?search_query=${query}`,
            recognizedAt: new Date().toISOString(),
          };
          const history = this._saveToHistory(track);
          return { ok: true, found: true, track, history };
        }
      }

      return { ok: true, found: false, error: '一致する曲が見つかりませんでした（サビなど音量が大きい部分で再試行してみてください）' };
    } catch (e) {
      return { ok: false, found: false, error: `通信エラー: ${e.message}` };
    } finally {
      for (const sig of sigs) {
        try { sig.free(); } catch (_) { /* ignore */ }
      }
    }
  }
}

module.exports = { SongRecognizer };
