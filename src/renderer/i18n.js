'use strict';

// 日本語 / 英語 ハイブリッド多言語辞書
// GATE / COMP / EQ / Threshold / Ratio / Gain / Freq / Q / HP / SP / HDMI / MUTE などの
// 音響定番用語は英語のまま残し、ナビゲーション・操作ボタン・配信ガイド等を自然な日本語にしています。

const I18N_DICT = {
  ja: {
    // タブ
    'tab.quick': 'かんたん設定',
    'tab.mixer': 'ミキサー＆出力',
    'tab.playback': '再生音 DSP',
    'tab.mic': 'マイク DSP',
    'tab.fx': 'Voice FX',
    'tab.sampler': 'サンプラー＆鼻歌',
    'tab.presets': 'プリセット＆詳細',

    // ヘッダー
    'btn.sync': '同期',
    'btn.save': '本体に保存',
    'btn.reset': 'リセット',
    'btn.reconnect': '再接続',
    'conn.connecting': 'Yamaha ZG01 / ZG02 に接続中...',
    'conn.connected': '接続中: {name} (USB Bulk)',
    'conn.disconnected': 'Standalone Mode (ZG未接続 — サンプラー・鼻歌・FFT利用可)',
    'notice.official': '公式 <strong>Yamaha ZG Controller</strong> が起動中です。パラメータ書き込みは動作しますが、VUメーターや同期をこのアプリで使うには公式アプリを終了してください。',
    'btn.recheck': '再確認',

    // かんたん設定タブ
    'quick.header': '配信・用途別 かんたん一発設定',
    'quick.badge': 'ONE-CLICK SCENE',
    'quick.desc': 'ボタンを押すだけで、ZG01 のルーティング・HDMI・配信出力・マイクDSPを用途に合わせて一括設定します。適用後、気に入ったら右上の「本体に保存」で記憶できます。',

    'scene.steam.title': 'Steam / PCゲーム配信',
    'scene.steam.tag': 'PC GAME + MIC + DISCORD',
    'scene.steam.desc': 'PCのゲーム音（USB）とマイク・通話をまとめて OBS 等の配信ソフトへ送る定番構成です。HDMI側の不要音混入を防ぎます。',
    'scene.steam.btn': 'Steam配信設定を適用',
    'scene.steam.guideTitle': 'OBS / Windows 設定ガイド',
    'scene.steam.g1': 'Windows 既定の再生デバイス → <strong>スピーカー (Yamaha ZG01)</strong>',
    'scene.steam.g2': 'OBS 音声入力キャプチャ → <strong>Streaming (Yamaha ZG01)</strong> を1つ追加するだけ',
    'scene.steam.g3': 'Discord 入力 / 出力 → <strong>Voice (Yamaha ZG01)</strong>',

    'scene.console.title': 'PS5 / Switch（HDMI接続）配信',
    'scene.console.tag': 'HDMI GAME + MIC + DISCORD',
    'scene.console.desc': 'ZG01 の HDMI 入力に繋いだ PS5 / Switch のゲーム音とマイクを配信へ送ります。入力ポート（HDMI 1 / 2）を選んで押してください。',
    'scene.console.bgm': 'PCのBGM / 効果音（USB）も配信に乗せる',
    'scene.console.btn': 'PS5 / Switch 配信設定を適用',
    'scene.console.guideTitle': 'PS5 / Switch 接続チェック',
    'scene.console.g1': 'PS5：設定 → サウンド → 音声出力を <strong>HDMI機器（AVアンプ/テレビ）</strong>、HDCPオフ推奨',
    'scene.console.g2': 'Switch：設定 → テレビ出力 → テレビのサウンドを <strong>ステレオ</strong>',
    'scene.console.g3': 'OBS 音声入力キャプチャ → <strong>Streaming (Yamaha ZG01)</strong>（キャプボ側音声はミュート）',

    'scene.daily.title': '普段使い・音楽 / 動画鑑賞',
    'scene.daily.tag': 'PLAYBACK & MONITOR',
    'scene.daily.desc': '配信出力（Streaming）をミュートし、PCの音やゲーム音をヘッドホン／スピーカーで快適に聴く普段使いモードです。',
    'scene.daily.btn': '普段使いモードを適用',
    'scene.daily.guideTitle': 'おすすめ活用ポイント',
    'scene.daily.g1': '<strong>再生音 DSP</strong> タブの <strong>Monitor 4-Band EQ</strong> や <strong>Game 10-Band EQ</strong> で好みの音質に調整できます',
    'scene.daily.g2': '右上の <strong>HP / SP</strong> スイッチでヘッドホンとスピーカーをいつでもワンクリック切替',

    // ミキサー
    'mixer.title': 'STREAM MIXER',
    'mixer.usbOut': '配信へPCゲーム音 (USB)',
    'mixer.hdmiOut': '配信へHDMI音',
    'mixer.streamMon': '配信音をモニター確認',
    'mixer.monTitle': 'モニター＆出力ルーティング',
    'mixer.outSel': '出力先切替 (HP / SP)',
    'mixer.hdmiSel': 'HDMI 入力切替',
    'mixer.hpVol': 'ヘッドホン音量 (HP)',
    'mixer.spVol': 'スピーカー音量 (SP)',
    'mixer.monVoice': 'モニター Voice 音量',
    'mixer.monGame': 'モニター Game 音量',

    // Voice FX プリセット
    'vfx.presetsTitle': 'ワンクリック ボイチェン＆エフェクト プリセット',
    'vfx.presetsBadge': 'VOICE PRESETS',
    'vfx.presetsHint': '※ 声の高さには個人差があります。プリセット適用後、下の <strong>Harmony Transpose（音程）</strong> と <strong>Harmony Formant（声質）</strong> を微調整するとベストな声に追い込めます。',

    // プリセットタブ
    'presets.title': 'プリセット管理',
    'presets.import': '.zgpreset を読み込む...',
    'presets.saveBtn': '保存',
    'presets.userTitle': 'ユーザープリセット',
    'presets.factoryTitle': 'Yamaha 公式 / .zgpreset ファイル',
    'presets.inspectorTitle': '全375 ハードウェアパラメータ',
  },

  en: {
    'tab.quick': 'Quick Setup',
    'tab.mixer': 'Mixer & Routing',
    'tab.playback': 'Playback DSP',
    'tab.mic': 'Mic DSP Studio',
    'tab.fx': 'Voice FX',
    'tab.sampler': 'Sampler & Hum',
    'tab.presets': 'Presets & Inspector',

    'btn.sync': 'Sync',
    'btn.save': 'Save to ZG01',
    'btn.reset': 'Reset',
    'btn.reconnect': 'Reconnect',
    'conn.connecting': 'Connecting to Yamaha ZG01 / ZG02...',
    'conn.connected': 'Connected: {name} (USB Bulk)',
    'conn.disconnected': 'Standalone Mode (No ZG — Sampler, Hum Synth & FFT ready)',
    'notice.official': 'Official <strong>Yamaha ZG Controller</strong> is running. Writes work, but close it to receive live VU meters and state sync here.',
    'btn.recheck': 'Recheck',

    'quick.header': 'ONE-CLICK STREAMING & SCENE SETUP',
    'quick.badge': 'QUICK SCENE',
    'quick.desc': 'Configure ZG01 routing, HDMI, stream mix, and mic DSP in one click. Click "Save to ZG01" in the top bar to persist to hardware memory.',

    'scene.steam.title': 'Steam / PC Game Streaming',
    'scene.steam.tag': 'PC GAME + MIC + DISCORD',
    'scene.steam.desc': 'Routes PC Game audio (USB), Mic, and Voice Chat into Streaming Out for OBS while muting HDMI input.',
    'scene.steam.btn': 'Apply Steam Stream Scene',
    'scene.steam.guideTitle': 'OBS / Windows Checklist',
    'scene.steam.g1': 'Windows Default Playback → <strong>Speakers (Yamaha ZG01)</strong>',
    'scene.steam.g2': 'OBS Audio Input Capture → <strong>Streaming (Yamaha ZG01)</strong>',
    'scene.steam.g3': 'Discord Input / Output → <strong>Voice (Yamaha ZG01)</strong>',

    'scene.console.title': 'PS5 / Switch (HDMI) Streaming',
    'scene.console.tag': 'HDMI GAME + MIC + DISCORD',
    'scene.console.desc': 'Routes HDMI 1 or HDMI 2 console audio + Mic + Chat into Streaming Out for OBS.',
    'scene.console.bgm': 'Also include PC USB audio (BGM / alerts) in stream',
    'scene.console.btn': 'Apply PS5 / Switch Scene',
    'scene.console.guideTitle': 'Console & OBS Checklist',
    'scene.console.g1': 'PS5: Sound Output → <strong>HDMI Device</strong> (disable HDCP for capture)',
    'scene.console.g2': 'Switch: TV Sound → <strong>Stereo</strong>',
    'scene.console.g3': 'OBS Audio Input Capture → <strong>Streaming (Yamaha ZG01)</strong> (mute capture card audio)',

    'scene.daily.title': 'Daily Listening / Music & Video',
    'scene.daily.tag': 'PLAYBACK & MONITOR',
    'scene.daily.desc': 'Mutes streaming outputs for everyday desktop listening with Monitor EQ and HP/SP switching.',
    'scene.daily.btn': 'Apply Daily Mode',
    'scene.daily.guideTitle': 'Tips',
    'scene.daily.g1': 'Shape your sound with <strong>Monitor 4-Band EQ</strong> & <strong>Game 10-Band EQ</strong> in Playback DSP',
    'scene.daily.g2': 'Use the top <strong>HP / SP</strong> switch anytime to toggle Headphone / Speaker',

    'mixer.title': 'STREAM MIXER',
    'mixer.usbOut': 'USB Stream Out',
    'mixer.hdmiOut': 'HDMI Stream Out',
    'mixer.streamMon': 'Stream Monitor',
    'mixer.monTitle': 'MONITOR & ROUTING',
    'mixer.outSel': 'Output Select (HP / Speaker)',
    'mixer.hdmiSel': 'HDMI Input Select',
    'mixer.hpVol': 'Headphone Monitor Vol',
    'mixer.spVol': 'Speaker Monitor Vol',
    'mixer.monVoice': 'Monitor Voice Mix',
    'mixer.monGame': 'Monitor Game Mix',

    'vfx.presetsTitle': 'ONE-CLICK VOICE CHANGER & FX PRESETS',
    'vfx.presetsBadge': 'VOICE PRESETS',
    'vfx.presetsHint': 'Tip: Voices vary per person — tweak <strong>Harmony Transpose</strong> (pitch) and <strong>Harmony Formant</strong> (timbre) below to dial in your exact tone.',

    'presets.title': 'PRESET MANAGER',
    'presets.import': 'Import .zgpreset...',
    'presets.saveBtn': 'Save',
    'presets.userTitle': 'User Presets',
    'presets.factoryTitle': 'Yamaha Factory / .zgpreset Files',
    'presets.inspectorTitle': 'ALL 375 HARDWARE PARAMETERS',
  },
};

let currentLang = localStorage.getItem('zg01_lang') || 'ja';
if (!I18N_DICT[currentLang]) currentLang = 'ja';

function t(key, vars = {}) {
  const dict = I18N_DICT[currentLang] || I18N_DICT.ja;
  let str = dict[key] ?? I18N_DICT.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replace(`{${k}}`, String(v));
  }
  return str;
}

function applyDomI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  document.querySelectorAll('.lang-btn[data-lang]').forEach((b) => {
    b.classList.toggle('active', b.dataset.lang === currentLang);
  });
}

function setLang(lang) {
  if (!I18N_DICT[lang]) return;
  currentLang = lang;
  localStorage.setItem('zg01_lang', lang);
  applyDomI18n(document);
  window.dispatchEvent(new CustomEvent('zg01:lang-changed', { detail: lang }));
}

function getLang() {
  return currentLang;
}

window.zgI18n = { t, applyDomI18n, setLang, getLang };
