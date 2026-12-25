'use strict';

// Windows 既定オーディオ入出力デバイス取得＆切替モジュール
// Core Audio COM (IMMDeviceEnumerator + IPolicyConfig) を PowerShell 経由で呼び出し、
// 管理者権限なし・外部ツールなしで Windows の既定再生／録音デバイスを瞬時に切り替える。

const { execFile, execFileSync } = require('child_process');

const CS_CORE_AUDIO = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
  int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
}
[Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore {
  int GetCount(out int cProps);
  int GetAt(int iProp, out PROPERTYKEY pkey);
  int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
}
[StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public int pid; }
[StructLayout(LayoutKind.Sequential)] struct PROPVARIANT { public short vt; public short r1, r2, r3; public IntPtr p; public IntPtr p2; }
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { int GetCount(out int pcDevices); int Item(int nDevice, out IMMDevice ppDevice); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IMMDeviceCollection ppDevices);
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}

[Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPolicyConfig {
  int GetMixFormat(string pszDeviceName, IntPtr ppFormat);
  int GetDeviceFormat(string pszDeviceName, bool bDefault, IntPtr ppFormat);
  int ResetDeviceFormat(string pszDeviceName);
  int SetDeviceFormat(string pszDeviceName, IntPtr pEndpointFormat, IntPtr mixFormat);
  int GetProcessingPeriod(string pszDeviceName, bool bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
  int SetProcessingPeriod(string pszDeviceName, IntPtr pmftPeriod);
  int GetShareMode(string pszDeviceName, IntPtr pMode);
  int SetShareMode(string pszDeviceName, IntPtr mode);
  int GetPropertyValue(string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
  int SetPropertyValue(string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
  int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int role);
  int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bVisible);
}
[ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")] class PolicyConfigClient {}

public class WinAudioRouterHelper {
  public static string ListJson() {
    var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    var pkey = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
    var sb = new System.Text.StringBuilder();
    sb.Append("{");
    for (int flow = 0; flow <= 1; flow++) {
      string defId = "";
      string commId = "";
      try { IMMDevice d0; en.GetDefaultAudioEndpoint(flow, 0, out d0); if (d0 != null) d0.GetId(out defId); } catch {}
      try { IMMDevice d2; en.GetDefaultAudioEndpoint(flow, 2, out d2); if (d2 != null) d2.GetId(out commId); } catch {}
      IMMDeviceCollection col;
      en.EnumAudioEndpoints(flow, 1, out col);
      int cnt = 0; col.GetCount(out cnt);
      if (flow == 1) sb.Append(",");
      sb.Append(flow == 0 ? "\\"playback\\":[" : "\\"capture\\":[");
      for (int i = 0; i < cnt; i++) {
        IMMDevice dev; col.Item(i, out dev);
        string id = ""; dev.GetId(out id);
        IPropertyStore st; dev.OpenPropertyStore(0, out st);
        PROPVARIANT pv; st.GetValue(ref pkey, out pv);
        string name = pv.vt == 31 ? Marshal.PtrToStringUni(pv.p) : "";
        string escName = name.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
        string escId = id.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
        if (i > 0) sb.Append(",");
        sb.Append("{\\"id\\":\\"").Append(escId)
          .Append("\\",\\"name\\":\\"").Append(escName)
          .Append("\\",\\"isDefault\\":").Append(id == defId ? "true" : "false")
          .Append(",\\"isComm\\":").Append(id == commId ? "true" : "false")
          .Append("}");
      }
      sb.Append("]");
    }
    sb.Append("}");
    return sb.ToString();
  }

  public static void SetDefault(string deviceId, bool setComm) {
    var pc = (IPolicyConfig)new PolicyConfigClient();
    pc.SetDefaultEndpoint(deviceId, 0); // eConsole
    pc.SetDefaultEndpoint(deviceId, 1); // eMultimedia
    if (setComm) pc.SetDefaultEndpoint(deviceId, 2); // eCommunications
  }
}
`;

function runPsAsync(bodyScript) {
  return new Promise((resolve, reject) => {
    const full = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\nAdd-Type -TypeDefinition @"\n${CS_CORE_AUDIO}\n"@\n${bodyScript}`;
    const encoded = Buffer.from(full, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 8000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        resolve((stdout || '').trim());
      }
    );
  });
}

function runPsSync(bodyScript) {
  const full = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\nAdd-Type -TypeDefinition @"\n${CS_CORE_AUDIO}\n"@\n${bodyScript}`;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { timeout: 5000 }
  );
}

class WinAudioRouter {
  constructor() {
    this.savedPlaybackIdBeforeGpuEq = null;
    this.autoSwitchedToCable = false;
  }

  async listDevices() {
    if (process.platform !== 'win32') return { ok: false, playback: [], capture: [] };
    try {
      const out = await runPsAsync('[WinAudioRouterHelper]::ListJson()');
      const parsed = JSON.parse(out);
      return { ok: true, playback: parsed.playback || [], capture: parsed.capture || [] };
    } catch (e) {
      return { ok: false, error: e.message, playback: [], capture: [] };
    }
  }

  async setDefaultDevice(deviceId, setComm = false) {
    if (process.platform !== 'win32' || !deviceId) return { ok: false, error: 'Invalid deviceId' };
    try {
      const safeId = String(deviceId).replace(/'/g, "''");
      await runPsAsync(`[WinAudioRouterHelper]::SetDefault('${safeId}', $${setComm ? 'true' : 'false'})`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /** GPU マスタリング EQ START 時：元の再生デバイスを記憶して CABLE Input へ自動切替 */
  async switchPlaybackToCableForGpuEq() {
    const res = await this.listDevices();
    if (!res.ok) return { ok: false, error: res.error };
    const cable = res.playback.find((d) => /cable input/i.test(d.name) && !/16ch/i.test(d.name));
    if (!cable) return { ok: false, error: 'CABLE Input が見つかりません' };
    const currentDef = res.playback.find((d) => d.isDefault);
    if (currentDef && currentDef.id !== cable.id) {
      this.savedPlaybackIdBeforeGpuEq = currentDef.id;
    }
    const r = await this.setDefaultDevice(cable.id, false);
    if (r.ok) this.autoSwitchedToCable = true;
    return { ok: r.ok, switchedTo: cable.name, previousName: currentDef?.name || '' };
  }

  /** GPU マスタリング EQ STOP 時：元の再生デバイス（または スピーカー Yamaha ZG01）へ自動復元 */
  async restorePlaybackFromGpuEq() {
    const res = await this.listDevices();
    if (!res.ok) return { ok: false, error: res.error };
    let target = null;
    if (this.savedPlaybackIdBeforeGpuEq) {
      target = res.playback.find((d) => d.id === this.savedPlaybackIdBeforeGpuEq);
    }
    if (!target) {
      target = res.playback.find((d) => /スピーカー.*zg0|speakers.*zg0/i.test(d.name));
    }
    if (!target) return { ok: false, error: '復元先デバイスが見つかりません' };
    const r = await this.setDefaultDevice(target.id, false);
    this.autoSwitchedToCable = false;
    return { ok: r.ok, restoredTo: target.name };
  }

  /** アプリ終了時の同期クリーンアップ（CABLE Input に自動切替したまま終了するのを防ぐ） */
  restoreSyncOnQuit() {
    if (!this.autoSwitchedToCable || process.platform !== 'win32') return;
    try {
      const targetId = this.savedPlaybackIdBeforeGpuEq;
      if (targetId) {
        const safeId = String(targetId).replace(/'/g, "''");
        runPsSync(`[WinAudioRouterHelper]::SetDefault('${safeId}', $false)`);
      }
      this.autoSwitchedToCable = false;
    } catch (_) { /* ignore */ }
  }
}

module.exports = { WinAudioRouter };
