'use strict';

const EventEmitter = require('events');
const koffi = require('koffi');
const protocol = require('./zg01-protocol');

// Yamaha Steinberg USB Driver (ysusb_w10_64.sys) への Windows Win32 API 直接通信モジュール
// koffi (FFI) を使用し、公式ドライバと共存したまま Interface 4 Bulk ポートへ SysEx を送受信する
const setupapi = koffi.load('setupapi.dll');
const kernel32 = koffi.load('kernel32.dll');

const GUID = koffi.struct('GUID', {
  Data1: 'uint32',
  Data2: 'uint16',
  Data3: 'uint16',
  Data4: koffi.array('uint8', 8),
});

const SP_DEVICE_INTERFACE_DATA = koffi.struct('SP_DEVICE_INTERFACE_DATA', {
  cbSize: 'uint32',
  InterfaceClassGuid: GUID,
  Flags: 'uint32',
  Reserved: 'uintptr_t',
});

const SetupDiGetClassDevsW = setupapi.func(
  'void* __stdcall SetupDiGetClassDevsW(GUID *ClassGuid, void *Enumerator, void *hwndParent, uint32 Flags)'
);
const SetupDiEnumDeviceInterfaces = setupapi.func(
  'bool __stdcall SetupDiEnumDeviceInterfaces(void *DeviceInfoSet, void *DeviceInfoData, GUID *InterfaceClassGuid, uint32 MemberIndex, _Inout_ SP_DEVICE_INTERFACE_DATA *DeviceInterfaceData)'
);
const SetupDiGetDeviceInterfaceDetailW = setupapi.func(
  'bool __stdcall SetupDiGetDeviceInterfaceDetailW(void *DeviceInfoSet, SP_DEVICE_INTERFACE_DATA *DeviceInterfaceData, _Out_ uint8 *DeviceInterfaceDetailData, uint32 DeviceInterfaceDetailDataSize, _Out_ uint32 *RequiredSize, void *DeviceInfoData)'
);
const SetupDiDestroyDeviceInfoList = setupapi.func(
  'bool __stdcall SetupDiDestroyDeviceInfoList(void *DeviceInfoSet)'
);

const CreateFileW = kernel32.func(
  'void* __stdcall CreateFileW(str16 lpFileName, uint32 dwDesiredAccess, uint32 dwShareMode, void *lpSecurityAttributes, uint32 dwCreationDisposition, uint32 dwFlagsAndAttributes, void *hTemplateFile)'
);
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *hObject)');
const CreateEventW = kernel32.func(
  'void* __stdcall CreateEventW(void *lpEventAttributes, bool bManualReset, bool bInitialState, str16 lpName)'
);
const DeviceIoControl = kernel32.func(
  'bool __stdcall DeviceIoControl(void *hDevice, uint32 dwIoControlCode, uint8 *lpInBuffer, uint32 nInBufferSize, _Out_ uint8 *lpOutBuffer, uint32 nOutBufferSize, _Out_ uint32 *lpBytesReturned, void *lpOverlapped)'
);
const VirtualAlloc = kernel32.func(
  'void* __stdcall VirtualAlloc(void *lpAddress, size_t dwSize, uint32 flAllocationType, uint32 flProtect)'
);
const VirtualFree = kernel32.func(
  'bool __stdcall VirtualFree(void *lpAddress, size_t dwSize, uint32 dwFreeType)'
);
const RtlMoveMemory = kernel32.func(
  'void __stdcall RtlMoveMemory(uintptr_t Destination, void *Source, size_t Length)'
);
const GetLastError = kernel32.func('uint32 __stdcall GetLastError()');

// Yamaha Steinberg USB Driver が公開している制御用デバイスインターフェース GUID
// {677bb410-d9a0-4d16-9af2-8d2e23f247d6}
const YSUSB_GUID = {
  Data1: 0x677bb410,
  Data2: 0xd9a0,
  Data3: 0x4d16,
  Data4: [0x9a, 0xf2, 0x8d, 0x2e, 0x23, 0xf2, 0x47, 0xd6],
};

// ysusb_w10_64.sys のバルク通信用 IOCTL コード（ysusb_bulklib64.dll から解析）
const IOCTL_GET_DEV_INFO = 0x00222000; // デバイス情報（VID/PID/デバイス名）取得
const IOCTL_OPEN_BULK = 0x00222044;    // バルクポートオープン（送信共有バッファ＆イベント登録）
const IOCTL_CLOSE_BULK = 0x00222048;   // バルクポートクローズ
const IOCTL_READ_BULK = 0x0022204c;    // 受信リングバッファからの一括読み取り
const IOCTL_WRITE_BULK = 0x00222050;   // 送信共有バッファからのバルク書き込み

const INVALID_HANDLE_VALUE = BigInt('0xffffffffffffffff');
const TX_RING_SIZE = 0x10000; // 送信共有バッファサイズ (64KB)
const RX_BUF_SIZE = 0x10010;  // 受信バッファサイズ (64KB + 16バイトヘッダ)

/** ネイティブポインタを 64bit BigInt アドレスへ変換する */
function ptrToBigInt(p) {
  if (p === null || p === undefined) return 0n;
  return koffi.address(p);
}

// サポート対象機種（Yamaha ZG01 / ZG02）
const SUPPORTED_PIDS = {
  'pid_1513': 'ZG01',
  'pid_1516': 'ZG02',
};

/**
 * SetupAPI を使って接続中の Yamaha ZG01 (PID_1513) または ZG02 (PID_1516) のデバイスパスを検索する
 */
function findZg01DevicePath() {
  const hSet = SetupDiGetClassDevsW(YSUSB_GUID, null, null, 0x12); // DIGCF_PRESENT | DIGCF_DEVICEINTERFACE
  if (!hSet || ptrToBigInt(hSet) === INVALID_HANDLE_VALUE) {
    return null;
  }

  let foundPath = null;
  try {
    for (let idx = 0; idx < 16; idx++) {
      const data = {
        cbSize: koffi.sizeof(SP_DEVICE_INTERFACE_DATA),
        InterfaceClassGuid: { Data1: 0, Data2: 0, Data3: 0, Data4: [0, 0, 0, 0, 0, 0, 0, 0] },
        Flags: 0,
        Reserved: 0,
      };
      if (!SetupDiEnumDeviceInterfaces(hSet, null, YSUSB_GUID, idx, data)) {
        break;
      }
      const reqSize = [0];
      SetupDiGetDeviceInterfaceDetailW(hSet, data, null, 0, reqSize, null);
      if (reqSize[0] <= 4) continue;
      const detailBuf = Buffer.alloc(reqSize[0]);
      detailBuf.writeUInt32LE(8, 0); // sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W) on x64
      if (SetupDiGetDeviceInterfaceDetailW(hSet, data, detailBuf, reqSize[0], reqSize, null)) {
        const devPath = detailBuf.toString('utf16le', 4).replace(/\0+$/, '');
        const lower = devPath.toLowerCase();
        if (lower.includes('vid_0499&pid_1513') || lower.includes('vid_0499&pid_1516')) {
          foundPath = devPath;
          break;
        }
      }
    }
  } finally {
    SetupDiDestroyDeviceInfoList(hSet);
  }
  return foundPath;
}

// 接続直後に一括同期する主要ハードウェアパラメータ（物理フェーダー・ノブ・1/2/3ボタン・ミキサー等）
const INITIAL_SYNC_ADDRESSES = [
  0, 1, 40, 41, 42, 43, 44, 45, 59, 91, 96,
  112, 113, 114, 157, 213,
  232, 233, 234, 235, 236, 237, 238,
  258, 259, 260,
  269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 280, 281,
  368, 369, 370, 371, 372, 373, 374,
];

// 物理操作の取りこぼしを防ぐための軽量ラウンドロビン監視対象（物理フェーダー 40 は毎回ポーリング）
const ROUND_ROBIN_HW_ADDRESSES = [
  237, 368, 1, 0, 232, 233, 234, 235, 236,
  258, 259, 112, 113, 114, 372,
  44, 45, 59, 91, 96, 369, 370, 371,
];

/**
 * Yamaha ZG01 との USB バルク通信を管理するトランスポートクラス
 * イベント: 'status', 'meters', 'stateDump', 'paramChange', 'sysex', 'error'
 */
class YsusbTransport extends EventEmitter {
  constructor() {
    super();
    this.handle = null;          // CreateFileW で開いたドライバハンドル
    this.txMem = null;           // VirtualAlloc で確保した 64KB 送信バッファ
    this.ev1 = null;             // ドライバ通知用イベント1
    this.ev2 = null;             // ドライバ通知用イベント2
    this.portId = 0;             // OpenBulkPort で割り当てられたポートID
    this.connected = false;
    this.deviceInfo = null;
    this.pollTimer = null;       // 25ms間隔の受信ポーリングタイマー
    this.keepaliveTimer = null;  // 1秒間隔の Keepalive 送信タイマー
    this.hwPollTimer = null;     // 120ms間隔の物理フェーダー／ノブ軽量監視タイマー
    this.hwPollCursor = 0;
    this.lastParamDevValues = new Map();
    this.reconnectTimer = null;  // 切断時の自動再接続タイマー（ZG01/ZG02差し替え対応）
    this.rxBuf = Buffer.alloc(RX_BUF_SIZE);
    this.rxStreamState = { acc: [] };
    this.lastMeterTime = 0;
    this.txWriteOffset = 0;
    this.rxFailCount = 0;
    this.txFailCount = 0;
  }

  /** ZG01 / ZG02 デバイスを検索してバルクポートを開き、送受信を開始する */
  connect() {
    this.disconnect(false);
    const devPath = findZg01DevicePath();
    if (!devPath) {
      this.emit('status', { connected: false, error: 'Yamaha ZG01 / ZG02 not found' });
      this._startAutoReconnect();
      return false;
    }

    const h = CreateFileW(devPath, 0xc0000000, 3, null, 3, 0, null);
    if (!h || ptrToBigInt(h) === INVALID_HANDLE_VALUE) {
      const err = GetLastError();
      this.emit('status', { connected: false, error: `CreateFileW failed (err=${err})` });
      return false;
    }

    // Query device info (IOCTL 0x00222000)
    const infoOut = Buffer.alloc(0x2ec);
    const bytesRet = [0];
    if (DeviceIoControl(h, IOCTL_GET_DEV_INFO, null, 0, infoOut, infoOut.length, bytesRet, null)) {
      const vid = infoOut.readUInt16LE(0);
      const pid = infoOut.readUInt16LE(2);
      const bcd = infoOut.readUInt16LE(4);
      const name = infoOut.toString('utf16le', 12, 128).split('\0')[0];
      const model = pid === 0x1516 ? 'ZG02' : 'ZG01';
      this.deviceInfo = { vid, pid, bcd, name, model, path: devPath };
    }

    const txMem = VirtualAlloc(null, TX_RING_SIZE, 0x3000, 0x04); // MEM_COMMIT|MEM_RESERVE, PAGE_READWRITE
    const ev1 = CreateEventW(null, false, false, null);
    const ev2 = CreateEventW(null, false, false, null);

    const openIn = Buffer.alloc(40);
    openIn.writeUInt32LE(40, 0);
    openIn.writeUInt32LE(0, 4); // portIndex = 0
    openIn.writeUInt32LE(TX_RING_SIZE, 8);
    openIn.writeBigUInt64LE(ptrToBigInt(txMem), 16);
    openIn.writeBigUInt64LE(ptrToBigInt(ev1), 24);
    openIn.writeBigUInt64LE(ptrToBigInt(ev2), 32);

    const openOut = Buffer.alloc(4);
    const ok = DeviceIoControl(h, IOCTL_OPEN_BULK, openIn, 40, openOut, 4, bytesRet, null);
    if (!ok) {
      const err = GetLastError();
      CloseHandle(ev1);
      CloseHandle(ev2);
      VirtualFree(txMem, 0, 0x8000);
      CloseHandle(h);
      this.emit('status', { connected: false, error: `OpenBulkPort failed (err=${err})` });
      return false;
    }

    this.handle = h;
    this.txMem = txMem;
    this.ev1 = ev1;
    this.ev2 = ev2;
    this.portId = openOut.readUInt32LE(0);
    this.connected = true;
    this.rxFailCount = 0;
    this.txFailCount = 0;
    this.txWriteOffset = 0;
    this.lastMeterTime = Date.now();
    this.rxStreamState = { acc: [] };

    this.emit('status', { connected: true, deviceInfo: this.deviceInfo });

    // Start polling RX bulk buffer (25ms -> captures 20Hz meters smoothly)
    this.pollTimer = setInterval(() => this._pollRx(), 25);

    // 初期化シーケンスをわずかに間隔を空けて確実に送信（メーター配信セッション開始）
    this.lastParamDevValues.clear();
    this.hwPollCursor = 0;
    this.sendFrame(protocol.buildKeepaliveFrame());
    setTimeout(() => { if (this.connected) this.sendFrame(protocol.buildDirtyFlagReadFrame(0x08)); }, 60);
    setTimeout(() => { if (this.connected) this.sendFrame(protocol.buildStateReadFrame(0x03)); }, 140);
    setTimeout(() => { if (this.connected) this.syncHardwareState(); }, 240);

    // 物理フェーダー（addr 40）と物理ノブ／ボタンを軽量ポーリングしてリアルタイム追従
    this.hwPollTimer = setInterval(() => this._pollPhysicalControls(), 120);

    let keepaliveTicks = 0;
    this.keepaliveTimer = setInterval(() => {
      if (!this.connected) return;
      this.sendFrame(protocol.buildKeepaliveFrame());
      keepaliveTicks++;
      // 3秒以上メーターが届いていない場合は Type-20 State Read を再送してメーターセッションを自動復帰
      if (keepaliveTicks % 3 === 0 && Date.now() - this.lastMeterTime > 2500) {
        this.sendFrame(protocol.buildStateReadFrame(0x03));
      }
    }, 1000);

    return true;
  }

  /** バルクポートを閉じ、メモリ・イベントハンドルをすべて解放する */
  disconnect(stopAutoReconnect = true) {
    if (stopAutoReconnect && this.reconnectTimer) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.hwPollTimer) {
      clearInterval(this.hwPollTimer);
      this.hwPollTimer = null;
    }
    this.lastParamDevValues.clear();
    if (this.handle && this.connected) {
      const closeIn = Buffer.alloc(4);
      closeIn.writeUInt32LE(this.portId, 0);
      const ret = [0];
      try {
        DeviceIoControl(this.handle, IOCTL_CLOSE_BULK, closeIn, 4, null, 0, ret, null);
      } catch (_) { /* ignore */ }
    }
    if (this.ev1) { CloseHandle(this.ev1); this.ev1 = null; }
    if (this.ev2) { CloseHandle(this.ev2); this.ev2 = null; }
    if (this.txMem) { VirtualFree(this.txMem, 0, 0x8000); this.txMem = null; }
    if (this.handle) { CloseHandle(this.handle); this.handle = null; }
    this.connected = false;
  }

  /** 抜線・通信断を検知した際にエラーを出さず安全に Standalone Mode ＆ 自動再接続待機へ移行する */
  _handleDisconnect(reason = 'Device disconnected') {
    if (!this.connected) return;
    this.disconnect(false);
    this.emit('status', { connected: false, error: reason });
    this._startAutoReconnect();
  }

  /** 生 SysEx バッファを共有リングバッファの空き位置へコピーし、IOCTL_WRITE_BULK で送信する */
  sendFrame(frame512) {
    if (!this.connected || !this.handle) return false;
    try {
      const len = frame512.length;
      if (this.txWriteOffset + len > TX_RING_SIZE) {
        this.txWriteOffset = 0;
      }
      const off = this.txWriteOffset;
      const dstPtr = koffi.address(this.txMem) + BigInt(off);
      // 共有バッファ上の該当オフセットへ書き込み（連続送信時の上書き競合を防止）
      RtlMoveMemory(dstPtr, frame512, len);
      this.txWriteOffset = (off + Math.max(64, (len + 63) & ~63)) % TX_RING_SIZE;

      const writeIn = Buffer.alloc(12);
      writeIn.writeUInt32LE(this.portId, 0);
      writeIn.writeUInt32LE(off, 4);
      writeIn.writeUInt32LE(len, 8);
      const writeOut = Buffer.alloc(4);
      const ret = [0];
      const ok = DeviceIoControl(this.handle, IOCTL_WRITE_BULK, writeIn, 12, writeOut, 4, ret, null);
      if (!ok) {
        this.txFailCount++;
        const err = GetLastError();
        // 抜線系エラー、または連続失敗で即座に安全切断して自動再接続待機へ移行
        if ([2, 5, 6, 22, 31, 87, 995, 1117, 1167].includes(err) || this.txFailCount >= 2) {
          this._handleDisconnect(`Device disconnected (err=${err})`);
        }
        return false;
      }
      this.txFailCount = 0;
      return true;
    } catch (_) {
      this._handleDisconnect('Device disconnected');
      return false;
    }
  }

  _startAutoReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setInterval(() => {
      if (this.connected) {
        clearInterval(this.reconnectTimer);
        this.reconnectTimer = null;
        return;
      }
      if (findZg01DevicePath()) {
        clearInterval(this.reconnectTimer);
        this.reconnectTimer = null;
        this.connect();
      }
    }, 2500);
  }

  /** 指定アドレスのパラメータをデバイス値で書き込む */
  writeParam(address, devValue) {
    this.lastParamDevValues.set(address, devValue);
    return this.sendFrame(protocol.buildParamWriteFrame(address, devValue));
  }

  /** 指定アドレスの現在値を本体へ問い合わせる */
  readParam(address) {
    return this.sendFrame(protocol.buildParamReadFrame(address));
  }

  /** 物理フェーダー・ノブ・1/2/3ボタン・主要ミキサー状態を段階的に全同期する */
  syncHardwareState() {
    if (!this.connected) return false;
    INITIAL_SYNC_ADDRESSES.forEach((addr, idx) => {
      setTimeout(() => {
        if (this.connected) this.readParam(addr);
      }, idx * 10);
    });
    return true;
  }

  /** 物理マイクフェーダー（毎回）＋他の物理ノブ／ボタン（ラウンドロビン2件）を軽量ポーリング */
  _pollPhysicalControls() {
    if (!this.connected) return;
    // 物理マイクフェーダー (addr 40) は毎ティック (120ms) 問い合わせて滑らかに追従
    this.readParam(40);
    for (let k = 0; k < 2; k++) {
      const addr = ROUND_ROBIN_HW_ADDRESSES[this.hwPollCursor % ROUND_ROBIN_HW_ADDRESSES.length];
      this.hwPollCursor = (this.hwPollCursor + 1) % ROUND_ROBIN_HW_ADDRESSES.length;
      this.readParam(addr);
    }
  }

  /** 現在の設定を ZG01 本体フラッシュに永続保存する */
  saveToDevice() {
    return this.sendFrame(protocol.buildSaveFrame());
  }

  /** 未保存の変更を破棄して本体保存状態へ戻し、状態を再同期する */
  resetDevice() {
    const ok = this.sendFrame(protocol.buildResetFrame());
    if (ok) {
      setTimeout(() => {
        if (this.connected) this.sendFrame(protocol.buildStateReadFrame(0x03));
      }, 250);
    }
    return ok;
  }

  /** MIC セクションの現在状態ダンプを本体へ要求する */
  requestStateRead() {
    return this.sendFrame(protocol.buildStateReadFrame(0x03));
  }

  /** ドライバの受信バッファをポーリングし、メーターや State Dump を解析してイベント発火する */
  _pollRx() {
    if (!this.connected || !this.handle) return;
    try {
      const readIn = Buffer.alloc(8);
      readIn.writeUInt32LE(RX_BUF_SIZE, 0);
      readIn.writeUInt32LE(this.portId, 4);
      const ret = [0];
      const ok = DeviceIoControl(this.handle, IOCTL_READ_BULK, readIn, 8, this.rxBuf, RX_BUF_SIZE, ret, null);
      if (!ok) {
        this.rxFailCount++;
        const err = GetLastError();
        if ([2, 5, 6, 22, 31, 995, 1117, 1167].includes(err) || this.rxFailCount >= 3) {
          this._handleDisconnect(`Device disconnected (err=${err})`);
        }
        return;
      }
      this.rxFailCount = 0;

      const offset = this.rxBuf.readUInt32LE(0);
      const len = this.rxBuf.readUInt32LE(4);
      if (len === 0 || offset + len > RX_BUF_SIZE) return;

      const slice = this.rxBuf.subarray(offset, offset + len);
      const sysexList = protocol.extractRawSysExStream(slice, this.rxStreamState);

      for (const sysex of sysexList) {
        const meters = protocol.decodeMeterSysEx(sysex);
        if (meters) {
          this.lastMeterTime = Date.now();
          this.emit('meters', meters);
          continue;
        }
        const stateFields = protocol.decodeMicStateDump(sysex);
        if (stateFields) {
          this.emit('stateDump', stateFields);
          continue;
        }
        const paramMsg = protocol.decodeParamChangeSysEx(sysex);
        if (paramMsg) {
          const prev = this.lastParamDevValues.get(paramMsg.address);
          if (prev !== paramMsg.devValue) {
            this.lastParamDevValues.set(paramMsg.address, paramMsg.devValue);
            this.emit('paramChange', paramMsg);
          }
          continue;
        }
        this.emit('sysex', sysex);
      }
    } catch (_) {
      this._handleDisconnect('Device disconnected');
    }
  }
}

module.exports = { YsusbTransport, findZg01DevicePath };
