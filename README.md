<p align="center">
  <img src="assets/icon.png" width="128" height="128" alt="ZG01 Studio Controller Icon" />
</p>

<h1 align="center">ZG01 Studio Controller</h1>

<p align="center">
  <strong>Yamaha ZG01 / ZG02 の内蔵ハードウェアDSPをフル活用する、Windows向けオープンソース・カスタムコントローラー</strong>
</p>

---

## 概要

**ZG01 Studio Controller** は、Yamaha のゲームストリーミングオーディオミキサー **ZG01 / ZG02**（自動判別・両対応）用の非公式デスクトップコントローラーアプリです。

公式アプリ（ZG Controller）で感じやすい「階層が深くて操作しにくい」「内蔵DSPの詳細パラメータが隠されている」といった不満を解消し、プロオーディオ機器風のダークUIから **ZG01内蔵DSP（全375パラメータ）** を直感的にリアルタイム操作できます。

### 主な特徴
* **ZG01 / ZG02 自動判別＆両対応 ＆ Standalone Mode**：USB 接続された **Yamaha ZG01 (`PID_1513`)** / **Yamaha ZG02 (`PID_1516`)** を自動判別し、ZG02 接続時は HDMI 関連UIを自動で整理。ZG 未接続時も **Standalone Mode** としてサンプラー・鼻歌シンセ・FFT・プリセット編集をフル提供します。
* **ドライバ差し替え不要**：公式の **Yamaha Steinberg USB Driver**（`ysusb_w10_64.sys`）と完全共存するため、Windows のオーディオ入出力・ASIOをそのまま使いながら動作します。
* **日本語 / 英語 UI 切替（`JP | EN`）＆ 統一ベクター SVG アイコン**：音響定番用語は英語のまま残しつつ、全画面を統一ライン SVG アイコンで洗練されたプロスタジオ UI に仕上げています。
* **常時表示 60fps ミニスペアナ ＆ FFT デフォルト ON**：アプリ起動直後から画面下部の `LIVE SPECTRUM`（64バンド対数バー＋ピークホールド）および EQ グラフ背景 FFT がリアルタイム稼働します。
* **かんたん配信一発設定（`かんたん設定` タブ）**：
  * **Steam / PCゲーム配信**、**PS5 / Switch（HDMI 1・2接続）配信**、**普段使い・音楽鑑賞** をワンクリックで一括ルーティング（OBS / PS5 / Switch 設定チェックリスト付き）。
* **リアルタイム 20Hz VUメーター**：MIC IN / MIC OUT / PC IN / HDMI IN / GAME MIX / STREAM MIX の各チャンネルをリアルタイム表示。
* **Windows再生音へのハードウェアDSP（`再生音 DSP` タブ）**：
  * **ルーム音響自動フラット化 ＆ 左右分離バランス測定**：L/R 単体テストトーンで左右バランス差を診断し、10周波数テストトーンのマイク測定から部屋の音響をゼロ遅延 10-Band EQ で自動フラット補正。
  * **実質14バンド・ゼロ遅延直列EQ**：**Game 10-Band EQ**（1Hz / 0.1dB / Q 0.01 の精密バンドエディタ付き）＋ **Monitor 4-Band EQ** をワンクリックで直列ON可能。
  * **3秒 AI オートEQ**：再生音を3秒間自動解析し、`Studio Flat` / `Hi-Fi Music` / `FPS Footsteps` ターゲットに合わせてハードウェア EQ を自動最適化。
  * **3D Binaural / 空間リバーブ / Game De-Esser（Mid/Side）**
* **内蔵マイクDSPのフル解放（`マイク DSP` タブ）**：
  * **リアルタイム Mic FFT スペクトラム ＆ 3秒 Mic オートEQ**（`Broadcast Clear` / `Warm Radio` / `Studio Flat`）
  * **ドラッグ＆ホイール対応 4-Band パラメトリックEQ グラフ**
  * 公式画面では隠されている **Gate / Compressor / Limiter の詳細パラメータ**（Threshold, Ratio, Range, Attack, Hold, Decay, Release, Knee, OutGain）をすべて解放。
* **ワンクリック・ボイチェンプリセット（`Voice FX` タブ）**：男子→女子（自然め / カワボ）、女子→男子（低音イケボ）、テクノ / YMOボコーダー風、クラフトワーク風 Robot、無線ラジオボイス、ホールリバーブの8種をワンクリック切替。
* **16パッド・ローリングサンプラー ＆ 鼻歌リアルタイム楽器シンセ（`サンプラー＆鼻歌` タブ）**：
  * **常時15秒ローリング録音サンプラー**：Windows再生音やマイク音から直近 2秒 / 5秒 / 10秒 を自動無音トリミングして16パッドへ即サンプリング（Pitch / Loop / Reverse / キーボード演奏 / 内蔵ドラム＆SEキット対応）。
  * **鼻歌リアルタイム楽器シンセ ＆ 1ボタン自動リフ ＆ パッド直接録音**：YIN ピッチ検出＋音痴補正スケールスナップ＋生録音 SoundFont 音源（ハイゲイン歪みエレキギター / グランドピアノ / YMOシンセ / スラップベース / 8-bit）、著作権フリー・オリジナル自動リフ4種、演奏のパッド直接録音に対応。
* **プリセット管理＆公式 `.zgpreset` 互換（`プリセット＆詳細` タブ）**：
  * 独自プリセット（JSON）の保存・ワンクリック切替、公式 `.zgpreset` 読み込み、全375パラメータ検索インスペクタ搭載。

---

## スクリーンショット

### 1. かんたん設定（Steam PC配信 / PS5・Switch HDMI配信 / 普段使い 一発切替）
![かんたん設定](docs/screenshots/00-quick-setup.png)

### 2. ミキサー＆出力（ストリームミキサー＆20HzリアルタイムVUメーター）
![Mixer & Routing](docs/screenshots/01-mixer.png)

### 3. 再生音 DSP（Windows再生音向け Monitor 4-Band EQ & Game 10-Band EQ）
![Playback DSP](docs/screenshots/02-playback-dsp.png)

### 4. サンプラー＆鼻歌（16パッド・ローリングサンプラー ＆ 鼻歌リアルタイム楽器シンセ）
![サンプラー＆鼻歌](docs/screenshots/06-sampler-hum.png)

### 5. Voice FX（男子→女子・女子→男子・YMOボコーダー風・クラフトワーク風プリセット）
![Voice FX](docs/screenshots/04-voice-fx.png)

<details>
<summary>その他の画面を見る（マイク DSP / プリセット＆詳細）</summary>

#### 6. マイク DSP（4-Band パラメトリックEQ ＆ Gate / Comp / Limiter 全パラメータ解放）
![Mic DSP Studio](docs/screenshots/03-mic-dsp.png)

#### 7. プリセット＆詳細（プリセット管理・公式 .zgpreset 読込・全375パラメータ検索）
![Presets & Inspector](docs/screenshots/05-presets.png)

</details>

---

## 動作要件

* **OS**: Windows 10 / Windows 11 (64-bit)
* **ハードウェア**: Yamaha ZG01 または Yamaha ZG02（自動判別対応）
* **ドライバ**: Yamaha 公式 **Yamaha Steinberg USB Driver** がインストール済みであること

---

## インストール方法（一般ユーザー向け）

Node.js などの開発環境は不要です。

1. このリポジトリの **[Releases](https://github.com/pfutoz/zg01-studio-controller/releases)** ページから最新の **`ZG01 Studio Controller Setup x.x.x.exe`** をダウンロードします。
2. ダウンロードしたインストーラを実行し、画面の案内に従ってインストールします。
   > **※ Windows Defender SmartScreen の警告が出た場合**
   > 個人開発の未署名アプリのため初回実行時に「WindowsによってPCが保護されました」と表示されることがあります。「**詳細情報**」→「**実行**」をクリックして進めてください。
3. デスクトップまたはスタートメニューに作成された **ZG01 Studio Controller** を起動します。

---

## 使い方ガイド

### 最初に確認すること（重要）
* 公式の **`Yamaha ZG Controller`** がタスクトレイ等で起動していると、受信データ（20Hz VUメーターや状態同期）を公式アプリ側が先に受け取ってしまいます。
* **本アプリを使う際は、公式の `Yamaha ZG Controller` を終了してから起動（または右上の `Reconnect` をクリック）してください。**

### ヘッダーバー（常時表示）
* **接続ステータス（左上）**：緑色点灯で ZG01 と接続中。
* **HP / SP**：ヘッドフォン出力とスピーカー出力のワンクリック切替。
* **HDMI 1 / HDMI 2**：HDMI 入力のワンクリック切替。
* **MIC MUTE / +48V**：マイクミュートとファンタム電源の即切替。
* **Sync**：ZG01 本体の MIC 設定を読み込んで画面に反映。
* **Save to ZG01**：現在の設定を ZG01 本体のフラッシュメモリに永続保存します（電源を切っても維持されます）。
* **Reset**：未保存の変更を破棄し、本体に保存されている設定へ戻します。

### 各タブの役割

| タブ | 内容 |
|---|---|
| **Mixer & Routing** | `MIC` / `VOICE` / `GAME` / `STREAM OUT` のフェーダー・ミュート・FXトグルと20HzステレオVUメーター。右側にヘッドホン／スピーカー音量・モニターバランス・HDMI切替・USB/HDMI出力スイッチを集約。 |
| **Playback DSP** | **Windowsの再生音（音楽・YouTube・ゲーム）に効くハードウェアDSP**。Monitor 4-Band EQ（全体出力）、Game 10-Band EQ（Game系統）、3D Binaural リバーブ、Game De-Esser を操作可能。<br>※ Game 10-Band EQ を使う際は **`Game FX Master`** と **`Game EQ Active`** の両方を ON にしてください。 |
| **Mic DSP Studio** | `MIC IN → GATE → COMP → 4-BAND EQ → LIMITER → MIC OUT` を一画面で操作。EQグラフ上のポイントをドラッグして周波数・ゲインを調整、ポイント上でマウスホイールを回して Q 幅を調整できます。 |
| **Voice FX** | ボイスチェンジャー（Harmony / Pitch）、Radio / Tremolo、Voice Reverb、Echo、Beeper（効果音）などの設定。 |
| **Presets & Inspector** | ユーザープリセットの保存・適用・削除、公式 `.zgpreset` ファイルの読み込み、および全375ハードウェアパラメータの検索・直接編集。 |

### 便利な操作Tips
* **スライダーをダブルクリック**すると、そのパラメータをデフォルト値にリセットできます。
* **EQグラフのポイント上でマウスホイール**を回すと、Q幅（帯域の広さ）を直感的に変更できます。
* 設定変更はすべてリアルタイムで ZG01 本体に反映されます。気に入った設定ができたら右上の **Save to ZG01** で本体に保存するか、**Presets** タブで名前を付けて保存しておくと便利です。

---

## 開発者向け（ソースから起動・ビルドする方法）

### 必要環境
* Node.js 20 以上（Windows x64）

### セットアップ＆起動
```powershell
git clone https://github.com/pfutoz/zg01-studio-controller.git
cd zg01-studio-controller
npm install
npm start
```

### 実機疎通テスト（CLI）
ZG01 との USB バルク接続、20Hz メーター受信、State Dump デコード、`.zgpreset` パーサーの動作確認ができます。
```powershell
npm run test:hw
```

### Windows 配布用インストーラのビルド
```powershell
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run build:win
```
完了すると `dist/ZG01 Studio Controller Setup 0.1.0.exe` が生成されます。

### 技術構成
* **フレームワーク**: Electron
* **ハードウェア通信**: `koffi`（Win32 FFI）経由で `setupapi.dll` / `kernel32.dll` を呼び出し、Yamaha Steinberg USB Driver (`ysusb_w10_64.sys`) のデバイスインターフェース `{677bb410-d9a0-4d16-9af2-8d2e23f247d6}` に対して `DeviceIoControl` で生 Yamaha SysEx（`F0 43 ... F7`）を直接送受信。
* **EQ可視化**: Canvas 2D + RBJ Audio EQ Cookbook バイカッド伝達関数によるリアルタイム周波数特性描画。

---

## クレジット・免責事項

* ZG01 の通信プロトコル・全375パラメータマップ・`.zgpreset` 仕様は、Linux向けオープンソースドライバ **[bsauvajon/snd-zg01](https://github.com/bsauvajon/snd-zg01)** の素晴らしいリバースエンジニアリング成果を参考にしています。
* 本プロジェクトは非公式のオープンソースソフトウェアであり、**ヤマハ株式会社（Yamaha Corporation）とは一切関係ありません**。利用は自己責任でお願いいたします。

## ライセンス

[MIT License](LICENSE)
