'use strict';

const fs = require('fs');

// Yamaha ZG01 公式プリセットファイル (.zgpreset / MBDFPreset 形式) のバイナリパーサー
// F_*（スキーマ：アドレスとバイト幅）と D_*（データ値）のペアを照合して全パラメータを復元する

const MAGIC_PRESET = '#YAMAHA MBDFPreset'; // プリセットファイルのヘッダ識別子
const MAGIC_BACKUP = '#YAMAHA MBDFBackup'; // バックアップファイル（.zg01）のヘッダ識別子
const SCHEMA_MARKER = Buffer.from([0x41, 0x01, 0x00, 0x80]); // スキーマレコード開始マーカー

/** NUL終端された固定長 ASCII 文字列を読み取る */
function readAsciiZ(buf, start, len) {
  return buf.toString('ascii', start, start + len).replace(/\0+$/, '').trim();
}

/**
 * 指定パスの .zgpreset ファイルを読み込み、ブロック名・表示名・パラメータ一覧を返す
 */
function parseZgPresetFile(filePath) {
  const buf = fs.readFileSync(filePath);
  return parseZgPresetBuffer(buf, filePath);
}

/**
 * .zgpreset のバイナリバッファを解析する
 */
function parseZgPresetBuffer(buf, sourceName = '') {
  if (buf.length < 0x74) {
    throw new Error('File too short to be a valid .zgpreset');
  }
  const headerAscii = buf.toString('ascii', 0, 24);
  if (headerAscii.startsWith(MAGIC_BACKUP)) {
    throw new Error('Backup (.zg01) files are not supported yet; please select a .zgpreset file');
  }
  if (!headerAscii.startsWith(MAGIC_PRESET)) {
    throw new Error('Invalid .zgpreset header magic');
  }

  let pos = 0x74;
  if (pos < buf.length && buf[pos] !== 0x23) {
    // 36-byte file identifier present before chunk stream
    pos += 36;
  }

  let blockLabel = '';
  let displayName = '';
  const schemas = new Map();
  const datas = new Map();

  while (pos + 36 <= buf.length) {
    const tag = buf.toString('ascii', pos, pos + 8).replace(/\0+$/, '');
    const name = readAsciiZ(buf, pos + 12, 12);
    const payloadLen = Number(buf.readBigUInt64BE(pos + 24));
    const payloadStart = pos + 36;
    const payloadEnd = payloadStart + payloadLen;

    if (tag === '#END') break;
    if (payloadEnd > buf.length) break;

    const payload = buf.subarray(payloadStart, payloadEnd);

    if (tag.startsWith('#PRESET')) {
      if (name === 'General') {
        const meta = parseGeneralChunk(payload);
        if (meta.blockLabel) blockLabel = meta.blockLabel;
        if (meta.displayName) displayName = meta.displayName;
      } else if (name === 'ChunkData' || name === 'DATA') {
        parseComponents(payload, schemas, datas);
      }
    }

    pos = payloadEnd;
  }

  const params = [];
  for (const [baseName, schema] of schemas.entries()) {
    const dataBuf = datas.get(baseName);
    if (!dataBuf) continue;
    const totalWidth = schema.reduce((s, r) => s + r.width, 0);
    if (totalWidth > dataBuf.length) continue;
    let dPos = dataBuf.length - totalWidth;
    for (const rec of schema) {
      const val = rec.width === 1 ? dataBuf.readUInt8(dPos) : dataBuf.readUInt16LE(dPos);
      dPos += rec.width;
      params.push({ address: rec.address, devValue: val, component: baseName });
    }
  }

  if (params.length === 0) {
    throw new Error('No decodable parameters found in .zgpreset');
  }

  return {
    sourceName,
    blockLabel: blockLabel || 'UNKNOWN',
    displayName: displayName || sourceName,
    params,
  };
}

/** General チャンクからプリセットのブロック種別（MIC INPUT等）と表示名を抽出する */
function parseGeneralChunk(payload) {
  // General chunk contains UTF-8 strings separated by NULs / length prefixes
  // Extract readable printable runs
  const text = payload.toString('utf8').replace(/[\x00-\x1f]+/g, '\n');
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s.length >= 2);
  const knownBlocks = ['MIC INPUT', 'MONITOR EQ', 'GAME EFFECT', 'MIC EFFECT', 'VOICE', 'STREAMING'];
  let blockLabel = '';
  let displayName = '';
  for (const line of lines) {
    if (!blockLabel && knownBlocks.some((b) => line.toUpperCase().includes(b))) {
      blockLabel = line;
    } else if (!displayName && !/^[0-9a-f-]{32,}$/i.test(line) && line !== blockLabel) {
      displayName = line;
    }
  }
  return { blockLabel, displayName };
}

/** ChunkData / DATA チャンク内の F_*（スキーマ）と D_*（データ）コンポーネントを解析する */
function parseComponents(payload, schemas, datas) {
  let pos = 0;
  // Optional "Comp\0\0\0\0" envelope
  if (payload.length >= 8 && payload.toString('ascii', 0, 4) === 'Comp') {
    pos = 8;
  }

  while (pos + 32 <= payload.length) {
    const compName = readAsciiZ(payload, pos, 24);
    const magic = payload.readUInt16BE(pos + 24);
    const compLen = payload.readUInt16LE(pos + 28);
    const compStart = pos + 32;
    const compEnd = compStart + compLen;

    if ((magic !== 0xda27 && magic !== 0xd927) || compEnd > payload.length) {
      break;
    }

    const compPayload = payload.subarray(compStart, compEnd);
    if (compName.startsWith('F_')) {
      const markerIdx = compPayload.indexOf(SCHEMA_MARKER);
      if (markerIdx >= 0) {
        const recs = [];
        let rPos = markerIdx + 4;
        while (rPos + 4 <= compPayload.length) {
          const addrHi = compPayload[rPos];
          const addrLo = compPayload[rPos + 1];
          const marker = compPayload[rPos + 2];
          const width = compPayload[rPos + 3];
          if (marker !== 0x01 || (width !== 1 && width !== 2)) break;
          recs.push({ address: (addrHi << 8) | addrLo, width });
          rPos += 4;
        }
        if (recs.length > 0) {
          schemas.set(compName.slice(2), recs);
        }
      }
    } else if (compName.startsWith('D_')) {
      datas.set(compName.slice(2), compPayload);
    }

    pos = compEnd;
  }
}

module.exports = { parseZgPresetFile, parseZgPresetBuffer };
