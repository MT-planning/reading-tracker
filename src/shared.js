// このファイルは ReadingTrackerSync が Chrome 版から自動生成する。直接編集しない。

export const SHARED_DEFAULTS = {
  gapPx: 50,
  gapColor: "rgba(165, 207, 173, 0.2)",
  overlayColor: "rgba(146, 221, 146, 0.5)",
  blendMultiply: true,
  lineModeEnabled: false,
};

export const GAP_MAX = 800;

/** ガイドのテーマ（色と不透明度 % のみ。太さは含まない） */
export const PRESETS = {
  "filter-green": { gapHex: "#a5cfad", gapAlpha: 20, maskHex: "#92dd92", maskAlpha: 50 },
  "filter-yellow": { gapHex: "#e6d9a8", gapAlpha: 20, maskHex: "#f2e2a0", maskAlpha: 50 },
  "mask-green": { gapHex: "#92dd92", gapAlpha: 50, maskHex: "#000000", maskAlpha: 85 },
  "mask-yellow": { gapHex: "#f2e2a0", gapAlpha: 50, maskHex: "#000000", maskAlpha: 85 },
};
