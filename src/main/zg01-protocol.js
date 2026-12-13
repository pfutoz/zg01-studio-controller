'use strict';

// Yamaha ZG01 制御用 SysEx プロトコル エンコーダ／デコーダ
// bsauvajon/snd-zg01 のリバースエンジニアリング仕様をベースに実装しています。

const ZG01_GAIN_DEV_ZERO = 180; // EQゲインの0.0dBに対応するデバイス値（-18.0dB=0, +18.0dB=360）
const ZG01_Q_USER_MIN = 50;     // EQのQ幅 最小値（0.50 を100倍整数で表現）
const ZG01_Q_USER_MAX = 1600;   // EQのQ幅 最大値（16.00 を100倍整数で表現）
const ZG01_Q_DEV_MAX = 60;      // デバイス側のQステップ最大値（1オクターブあたり12ステップ）

/**
 * 整数値を SysEx 用の 7bit×3バイト（128進ビッグエンディアン）にエンコードする
 * SysEx データバイトは 0x00〜0x7F の範囲に収める必要があるため。
 */
function encodeBase128(val) {
  const v = Math.max(0, Math.min(0x1fffff, Math.round(val)));
  return [
    (v >> 14) & 0x7f,
    (v >> 7) & 0x7f,
    v & 0x7f,
  ];
}

/**
 * 7bit×3バイト（128進ビッグエンディアン）を通常の整数値にデコードする
 */
function decodeBase128(b0, b1, b2) {
  return ((b0 & 0x7f) << 14) | ((b1 & 0x7f) << 7) | (b2 & 0x7f);
}

/**
 * UI表示用の値（0.1dB / Hz / 0.01Q など）を ZG01 デバイス内部値へ変換する
 */
function userToDev(conv, userVal) {
  switch (conv) {
    case 'gain': {
      const clamped = Math.max(-180, Math.min(180, Math.round(userVal)));
      return clamped + ZG01_GAIN_DEV_ZERO;
    }
    case 'freq': {
      return Math.max(20, Math.min(20000, Math.round(userVal)));
    }
    case 'q': {
      const q01 = Math.max(ZG01_Q_USER_MIN, Math.min(ZG01_Q_USER_MAX, Math.round(userVal)));
      const dev = Math.round(12 * Math.log2(q01 / 50));
      return Math.max(0, Math.min(ZG01_Q_DEV_MAX, dev));
    }
    default:
      return Math.round(userVal);
  }
}

/**
 * ZG01 デバイス内部値を UI表示用の値へ変換する
 */
function devToUser(conv, devVal) {
  switch (conv) {
    case 'gain':
      return devVal - ZG01_GAIN_DEV_ZERO;
    case 'freq':
      return devVal;
    case 'q': {
      const d = Math.max(0, Math.min(ZG01_Q_DEV_MAX, devVal));
      return Math.round(50 * Math.pow(2, d / 12));
    }
    default:
      return devVal;
  }
}

/**
 * 生の SysEx バイト列（0xF0〜0xF7）を 512バイトの USB-MIDI 1.0 バルクフレームへパックする
 * ※Windows公式ドライバ(ysusb_w10_64.sys)ではドライバ側が自動パックするため通常は生SysExを使用
 */
function packSysEx512(sysex) {
  const frame = Buffer.alloc(512, 0);
  let p = 0;
  let i = 0;
  while (i < sysex.length && p + 4 <= 512) {
    const rem = sysex.length - i;
    if (rem > 3) {
      frame[p++] = 0x04;
      frame[p++] = sysex[i++];
      frame[p++] = sysex[i++];
      frame[p++] = sysex[i++];
    } else {
      frame[p++] = 0x04 + rem; // 1->0x05, 2->0x06, 3->0x07
      for (let k = 0; k < rem; k++) {
        frame[p++] = sysex[i++];
      }
      p += (3 - rem);
    }
  }
  return frame;
}

/**
 * 受信バイトストリームから完全な生 SysEx メッセージ（0xF0〜0xF7）を切り出す
 * チャンクをまたいで分割受信された長いダンプ（State Dump等）も正しく連結する
 */
function extractRawSysExStream(buf, state) {
  const messages = [];
  if (!state.acc) state.acc = [];
  if (state.inSysEx === undefined) state.inSysEx = false;

  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0xf0) {
      state.acc = [0xf0];
      state.inSysEx = true;
    } else if (state.inSysEx) {
      state.acc.push(b);
      if (b === 0xf7) {
        messages.push(Buffer.from(state.acc));
        state.acc = [];
        state.inSysEx = false;
      } else if (state.acc.length > 16384) {
        // Safety guard against corrupted stream
        state.acc = [];
        state.inSysEx = false;
      }
    }
  }
  return messages;
}

/**
 * パラメータ書き込み用の Yamaha SysEx（19バイト）を生成する
 * アドレスは 7bit×2（flag = address / 128, id = address % 128）に分割される
 */
function buildParamWriteFrame(address, devValue) {
  const flag = Math.floor(address / 128) & 0x7f;
  const id = (address % 128) & 0x7f;
  const [d0, d1, d2] = encodeBase128(devValue);
  // Yamaha Parameter Change SysEx (F0 43 10 3E 14 01 ...)
  return Buffer.from([
    0xf0, 0x43, 0x10,
    0x3e, 0x14, 0x01,
    0x01, 0x00, flag,
    id, 0x00, 0x00,
    0x00, 0x00, 0x00,
    d0, d1, d2,
    0xf7,
  ]);
}

/** 任意アドレスの現在パラメータ値を読み取る Yamaha SysEx（14バイト）を生成する */
function buildParamReadFrame(address) {
  const flag = Math.floor(address / 128) & 0x7f;
  const id = (address % 128) & 0x7f;
  return Buffer.from([
    0xf0, 0x43, 0x30,
    0x3e, 0x14, 0x01,
    0x01, 0x00, flag,
    id, 0x00, 0x00,
    0x00, 0xf7,
  ]);
}

/**
 * ZG01 からの 19バイト Parameter Change SysEx（Read応答・物理操作通知）をデコードする
 * フォーマット: F0 43 10 3E 14 01 01 00 <flag> <id> 00 00 00 00 00 <d0> <d1> <d2> F7
 */
function decodeParamChangeSysEx(sysex) {
  if (
    sysex.length !== 19 ||
    sysex[0] !== 0xf0 ||
    sysex[1] !== 0x43 ||
    sysex[2] !== 0x10 ||
    sysex[3] !== 0x3e ||
    sysex[4] !== 0x14 ||
    sysex[5] !== 0x01 ||
    sysex[6] !== 0x01 ||
    sysex[18] !== 0xf7
  ) {
    return null;
  }
  const address = ((sysex[8] & 0x7f) << 7) | (sysex[9] & 0x7f);
  const devValue = decodeBase128(sysex[15], sysex[16], sysex[17]);
  return { address, devValue };
}

/** 現在の設定を ZG01 本体のフラッシュメモリに保存するコマンド */
function buildSaveFrame() {
  return Buffer.from([
    0xf0, 0x43, 0x30,
    0x3e, 0x14, 0x03,
    0x02, 0x01, 0x00,
    0x00, 0x01, 0xf7,
  ]);
}

/** 未保存の変更を破棄し、ZG01 本体に保存されている設定へ戻すコマンド */
function buildResetFrame() {
  return Buffer.from([
    0xf0, 0x43, 0x30,
    0x3e, 0x14, 0x03,
    0x02, 0x04, 0x00,
    0x00, 0x01, 0xf7,
  ]);
}

/** 1秒ごとに送信する Keepalive コマンド（通信セッション維持・メーター受信継続用） */
function buildKeepaliveFrame() {
  return Buffer.from([
    0xf0, 0x43, 0x10,
    0x3e, 0x14, 0x00,
    0x04, 0x00, 0xf7,
  ]);
}

/** 指定セクション（0x03 = MIC設定）の現在状態ダンプを要求するコマンド */
function buildStateReadFrame(section = 0x03) {
  return Buffer.from([
    0xf0, 0x43, 0x20,
    0x3e, 0x14, 0x01,
    0x01, 0x00, 0x00,
    0x00, 0x00, section & 0x7f,
    0xf7,
  ]);
}

/** 各セクションの変更フラグ（Dirty Flag）を問い合わせるコマンド */
function buildDirtyFlagReadFrame(id = 0x08) {
  return Buffer.from([
    0xf0, 0x43, 0x30,
    0x3e, 0x14, 0x01,
    0x01, 0x00, 0x02,
    id & 0x7f, 0x00, 0x00,
    0x00, 0xf7,
  ]);
}

/**
 * ZG01 から約20Hzで送られてくる 144バイトのリアルタイムメーター SysEx をデコードする
 * 34チャンネル × (現在値, ピーク値) = 68個の14bit値を dB 値に変換して返す
 */
function decodeMeterSysEx(sysex) {
  if (
    sysex.length !== 144 ||
    sysex[0] !== 0xf0 ||
    sysex[1] !== 0x43 ||
    sysex[2] !== 0x10 ||
    sysex[3] !== 0x3e ||
    sysex[4] !== 0x14 ||
    sysex[5] !== 0x02 ||
    sysex[6] !== 0x03 ||
    sysex[143] !== 0xf7
  ) {
    return null;
  }

  const readChannel = (fieldIdx) => {
    const offCur = 7 + 2 * fieldIdx;
    const offPk = 7 + 2 * (fieldIdx + 1);
    const codeCur = ((sysex[offCur] & 0x7f) << 7) | (sysex[offCur + 1] & 0x7f);
    const codePk = ((sysex[offPk] & 0x7f) << 7) | (sysex[offPk + 1] & 0x7f);
    const dbCur = (codeCur - 16384) / 10;
    const dbPk = (codePk - 16384) / 10;
    return {
      db: Math.max(-127, Math.min(0, dbCur)),
      peakDb: Math.max(-127, Math.min(0, dbPk)),
    };
  };

  const readGroup = (baseField, chCount) => {
    const arr = [];
    for (let c = 0; c < chCount; c++) {
      arr.push(readChannel(baseField + 2 * c));
    }
    return arr;
  };

  return {
    micIn: readChannel(0),
    micOut: readChannel(2),
    pcIn: readGroup(4, 8),
    hdmiIn: readGroup(20, 8),
    gameMix: readGroup(36, 8),
    streamMix: readGroup(52, 8), // 0/1=MIC, 2/3=VOICE, 4/5=GAME, 6/7=STREAM OUT
  };
}

/**
 * Type-20 State Dump（F0 43 00 ... F7）から、直接値が格納されている MIC パラメータを抽出する
 * オフセット位置は snd-zg01 の docs/STATE_DUMP_PROTOCOL.md に準拠
 */
function decodeMicStateDump(sysex) {
  if (sysex.length < 1672 || sysex[0] !== 0xf0 || sysex[1] !== 0x43 || sysex[2] !== 0x00) {
    return null;
  }
  // Payload indices are 0-based into the SysEx stream (matching snd-zg01 state parser)
  // Verify header bytes
  const direct = [
    { address: 2, val: sysex[1460] },   // mic_gate_onf
    { address: 3, val: sysex[1461] },   // mic_gate_level
    { address: 5, val: sysex[1464] },   // mic_gate_range
    { address: 9, val: sysex[1470] },   // mic_comp_onf
    { address: 10, val: sysex[1472] },  // mic_comp_level
    { address: 11, val: sysex[1473] },  // mic_comp_thhold
    { address: 12, val: sysex[1474] },  // mic_comp_ratio
    { address: 15, val: sysex[1480] },  // mic_comp_knee
    { address: 33, val: sysex[1661] },  // mic_limt_onf
    { address: 34, val: sysex[1662] },  // mic_limt_level
    { address: 35, val: sysex[1664] },  // mic_limt_thhold
    { address: 38, val: sysex[1669] },  // mic_limt_knee
    { address: 17, val: sysex[1628] },  // mic_eq_onf
    { address: 292, val: sysex[1634] }, // mic_eq_v2_1_SHAPE
    { address: 295, val: sysex[1637] }, // mic_eq_v2_4_SHAPE
    { address: 304, val: sysex[1657] }, // mic_eq_v2_1_Q (dev 0..60)
    { address: 305, val: sysex[1658] }, // mic_eq_v2_2_Q
    { address: 306, val: sysex[1659] }, // mic_eq_v2_3_Q
    { address: 307, val: sysex[1660] }, // mic_eq_v2_4_Q
  ];
  return direct;
}

module.exports = {
  encodeBase128,
  decodeBase128,
  userToDev,
  devToUser,
  packSysEx512,
  extractRawSysExStream,
  buildParamWriteFrame,
  buildParamReadFrame,
  decodeParamChangeSysEx,
  buildSaveFrame,
  buildResetFrame,
  buildKeepaliveFrame,
  buildStateReadFrame,
  buildDirtyFlagReadFrame,
  decodeMeterSysEx,
  decodeMicStateDump,
};
