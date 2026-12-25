'use strict';

/**
 * 全画面で統一使用する「レトロ音響機器＆昭和SF艦橋風」ベクター SVG アイコンセット
 * クラシックなブラウン管TV・ガイコツ放送マイク・ファミコン風コントローラー・大型モニターヘッドホン・
 * オシロスコープ・アナログ計器など、松本零士風の艦橋デザインに馴染む味わいある描き下ろし。
 */
const SVG_PATHS = {
  // レトロ角型ゲームコントローラー（十字キー・SELECT/START・A/B・上部コード）
  gamepad: '<path d="M12 5V2.5"/><rect x="2" y="6" width="20" height="13" rx="2.5"/><rect x="4" y="8" width="16" height="9" rx="1" stroke-opacity="0.45"/><path d="M6.2 12.5h3.6M8 10.7v3.6"/><line x1="11.2" y1="14" x2="12.8" y2="14"/><circle cx="15.5" cy="13.5" r="1.15" fill="currentColor" stroke="none"/><circle cx="18.2" cy="11.5" r="1.15" fill="currentColor" stroke="none"/>',

  // 昭和レトロ・ブラウン管テレビ（V字アンテナ＋丸型ブラウン管＋右ダイヤル2連）
  tv: '<path d="M8.5 2.5L12 6l3.5-3.5"/><rect x="2" y="6" width="20" height="14" rx="2.5"/><rect x="4.5" y="8.5" width="11.5" height="9" rx="2"/><circle cx="19" cy="10.5" r="1.1"/><circle cx="19" cy="14" r="1.1"/><path d="M6 20l-1 2M18 20l1 2"/>',

  // クラシック・スタジオモニターヘッドホン（二重金属アーチ＋大型円形ハウジング＋カールコード）
  headphones: '<path d="M4 13v-1.5a8 8 0 0 1 16 0V13"/><path d="M6 11.5a6 6 0 0 1 12 0" stroke-opacity="0.5"/><rect x="2" y="12.5" width="4.5" height="7.5" rx="2"/><rect x="17.5" y="12.5" width="4.5" height="7.5" rx="2"/><path d="M4.2 20c0 1.6 1.2 2.2 2.6 2.2"/>',

  // レトロ CRT オシロスコープ（丸枠ブラウン管＋波形＋目盛り）
  activity: '<rect x="2" y="4" width="20" height="16" rx="3"/><polyline points="4.5 12 7.5 12 9.5 7.5 13 16.5 15.5 11 19.5 11"/><line x1="5" y1="17.5" x2="8" y2="17.5" stroke-opacity="0.5"/><circle cx="18" cy="17.5" r="0.8" fill="currentColor" stroke="none"/>',

  // 松本零士風の星芒キラキラ（4芒星＋小星）
  sparkles: '<path d="M12 2.5L13.6 9.2 20.5 11l-6.9 1.8L12 19.5l-1.6-6.7L3.5 11l6.9-1.8z"/><circle cx="19" cy="5" r="1" fill="currentColor" stroke="none"/><circle cx="5.5" cy="18.5" r="0.9" fill="currentColor" stroke="none"/>',

  // 高圧放電サンダーボルト（計器プレート付き）
  zap: '<polygon points="13.5 2 4 13.5 11.5 13.5 10.5 22 20 10.5 12.5 10.5 13.5 2"/>',

  // レトロ・オープンリール録音ランプ（二重ベゼル＋中心パイロット灯）
  record: '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="6.2" stroke-dasharray="2.5 2"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',

  // 昭和レトロ・ガイコツ放送マイク（横スリットグリル＋U字ヨーク＋重量ベース）
  mic: '<rect x="8" y="2.5" width="8" height="10.5" rx="4"/><line x1="8.5" y1="6" x2="15.5" y2="6" stroke-opacity="0.7"/><line x1="8.2" y1="8.5" x2="15.8" y2="8.5" stroke-opacity="0.7"/><path d="M5.5 10.5v1a6.5 6.5 0 0 0 13 0v-1"/><line x1="12" y1="18" x2="12" y2="21.5"/><path d="M7.5 21.5h9"/>',

  // レトロ精密ハサミ（テープ編集用）
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4.5" x2="8.2" y2="15.8"/><line x1="14.5" y1="14.5" x2="20" y2="19.5"/><line x1="8.2" y1="8.2" x2="12" y2="12"/>',

  // 金属インデックス・ファイルケース
  folder: '<path d="M2.5 6.5a2 2 0 0 1 2-2h4.5l2 2h8.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-11z"/><line x1="6" y1="12" x2="18" y2="12" stroke-opacity="0.45"/>',

  // 機関サイクル・リピート
  repeat: '<polyline points="17 2 21 5.5 17 9"/><path d="M3 11V9a3.5 3.5 0 0 1 3.5-3.5H21"/><polyline points="7 22 3 18.5 7 15"/><path d="M21 13v2a3.5 3.5 0 0 1-3.5 3.5H3"/>',

  // カセットデッキ巻戻しボタン
  rewind: '<polygon points="11.5 18.5 3 12 11.5 5.5 11.5 18.5"/><polygon points="21 18.5 12.5 12 21 5.5 21 18.5"/>',

  // リセット・軌道復帰（零士コンパス＋双方向矢印）
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L3.5 8.5"/><polyline points="3.5 4.5 3.5 8.5 7.5 8.5"/><path d="M4 13a8 8 0 0 0 14.5 4.5l2-2"/><polyline points="20.5 19.5 20.5 15.5 16.5 15.5"/><circle cx="12" cy="12" r="2"/>',

  // メタルダストボックス
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 10.5v6.5M14 10.5v6.5M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',

  // 緊急停止角ボタン
  stop: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><rect x="7.5" y="7.5" width="9" height="9" rx="1" fill="currentColor" stroke="none"/>',

  // ビンテージ・エレキギター
  guitar: '<path d="M14.5 9.5L20 4"/><path d="M18 2l4 4"/><path d="M11 13l-2.5 2.5a4 4 0 1 1-5.6-5.6L5.5 7.3a3 3 0 0 1 4.2 0l4.3 4.3a3 3 0 0 1 0 4.2L11.5 18.3"/>',

  // アナログシンセ鍵盤
  piano: '<rect x="2.5" y="4.5" width="19" height="15" rx="2"/><path d="M6.5 4.5v8.5M10.5 4.5v8.5M14.5 4.5v8.5M18 4.5v8.5M2.5 13h19"/>',

  // アナログ卓・縦スロットル＆計器バー
  sliders: '<rect x="2.5" y="3" width="19" height="18" rx="2.5" stroke-opacity="0.45"/><line x1="7" y1="18.5" x2="7" y2="5.5"/><line x1="12" y1="18.5" x2="12" y2="5.5"/><line x1="17" y1="18.5" x2="17" y2="5.5"/><rect x="5" y="12.5" width="4" height="3" rx="0.8" fill="currentColor"/><rect x="10" y="7.5" width="4" height="3" rx="0.8" fill="currentColor"/><rect x="15" y="14" width="4" height="3" rx="0.8" fill="currentColor"/>',

  // 音符（アナログレコード風）
  bass: '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.8"/><circle cx="17.5" cy="16" r="2.8"/>',

  // 80年代レトロ電子回路チップ
  cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M19 9h3M19 15h3M2 9h3M2 15h3"/>',

  // 波動エンジン燃焼フレーム
  flame: '<path d="M12 2.5c.5 3.5-2 5.5-2 8a4 4 0 0 0 8 0c0-3-2-5.5-3-7.5 2.5 1 5 4 5 8.5a8 8 0 0 1-16 0c0-4 2.5-7 8-9z"/>',

  // 警戒三角サイン
  alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13.5"/><circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none"/>',

  // 昭和宇宙戦艦レーダー＆電波塔
  radio: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2.2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
};

/** インライン SVG 文字列を生成する */
function zgIcon(name, size = 14) {
  const inner = SVG_PATHS[name] || '';
  return `<svg class="svg-ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/** DOM 内の [data-ico] 要素すべてに SVG アイコンを自動展開する */
function applyDomIcons(root = document) {
  root.querySelectorAll('[data-ico]').forEach((el) => {
    const size = Number(el.dataset.icoSize) || 14;
    el.innerHTML = zgIcon(el.dataset.ico, size);
  });
}

window.zgIcon = zgIcon;
window.applyDomIcons = applyDomIcons;
