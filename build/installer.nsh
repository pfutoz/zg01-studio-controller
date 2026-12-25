; ZG01 Studio Controller — 二重インストール抑止 ＆ クリーン上書きアップグレード用 NSIS スクリプト

!macro customInit
  ; 1. インストーラ自体の二重起動を抑止（グローバル Mutex）
  System::Call 'kernel32::CreateMutexW(i 0, i 0, t "Global\ZG01StudioControllerSetupMutex") i .r1 ?e'
  Pop $R0
  StrCmp $R0 0 +3
    MessageBox MB_OK|MB_ICONEXCLAMATION "ZG01 Studio Controller のインストーラは既に起動しています。"
    Abort

  ; 2. 既に別フォルダ等へインストール済みの場合、その既存インストール先を自動再利用して二重インストールを防止
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\8f3c6a10-4b2e-4d91-9e5a-2c7b1e4d0a91" "InstallLocation"
  StrCmp $0 "" +2
    StrCpy $INSTDIR $0
!macroend
