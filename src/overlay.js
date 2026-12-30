import { LineMode } from "./line-mode.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "./settings.js";

export const HOST_ATTR = "data-reading-tracker";
const PAGE_STYLE_ID = "reading-tracker-page-style";

const OVERLAY_CSS = [
  ":host{all:initial;position:fixed!important;inset:0!important;pointer-events:none!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;display:block!important}",
  ".rt-mask,.rt-gap{position:fixed;pointer-events:none;display:none}",
  ".rt-mask{background:var(--rt-color)}",
  ".rt-gap{background:var(--rt-gap-color)}",
].join("");

/** 本文になりやすい要素（詳細度を上げ、サイト側の指定より優先させる） */
const TEXT_TAGS =
  "p,li,td,th,dt,dd,blockquote,figcaption,article,section,main,aside,h1,h2,h3,h4,h5,h6,pre,code,label,a,span,div,em,strong,small,caption,summary,details,ul,ol,dl,table";

/**
 * アイコンフォントを使う要素（フォント変更の対象から外す）。
 * Material Icons などは「arrow_drop_down」のような英単語を専用フォントで絵に変えるため、
 * フォントを上書きすると英単語がそのまま見えてしまう。よく使われるクラス名で判定する。
 */
const ICON_SELECTORS = [
  // Google 系（Material Icons / Material Symbols / Google Symbols）
  '[class*="material-icons"]',
  '[class*="material-symbols"]',
  '[class*="google-symbols"]',
  // Font Awesome
  ".fa",
  ".fas",
  ".far",
  ".fal",
  ".fat",
  ".fad",
  ".fab",
  ".fa-solid",
  ".fa-regular",
  ".fa-light",
  ".fa-thin",
  ".fa-duotone",
  ".fa-brands",
  // Bootstrap Icons / Glyphicons / IcoMoon などの慣例的な命名
  ".bi",
  '[class^="bi-"]',
  '[class*=" bi-"]',
  ".glyphicon",
  '[class^="icon-"]',
  '[class*=" icon-"]',
];

/** アイコン要素とその中身を除外する :not()（::before / ::after もこの条件で外れる） */
const ICON_EXCLUDE = `:not(${ICON_SELECTORS.flatMap((sel) => [sel, `${sel} *`]).join(",")})`;

function buildFontFamilyCssValue(raw) {
  const s = String(raw || "").trim();
  if (!s || /[;{}<>\n\r]/.test(s)) return "";
  const parts = s
    .split(",")
    .map((part) => {
      const trimmed = part.trim().replace(/^["']|["']$/g, "");
      if (!trimmed || /[;{}<>\n\r]/.test(trimmed)) return "";
      return `"${trimmed.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    })
    .filter(Boolean);
  if (!parts.length) return "";
  return `${parts.join(", ")}, system-ui, -apple-system, "Segoe UI", "Yu Gothic UI", "Hiragino Sans", Meiryo, sans-serif`;
}

/** 文字サイズ・行間・フォントを上書きする CSS（変更なしなら空文字） */
export function buildPageStyleCss(settings, contentSelector = "body") {
  const s = normalizeSettings(settings);
  const parts = [];

  if (s.pageFontSizePercent !== 100) {
    parts.push(`html{font-size:${s.pageFontSizePercent}%!important}`);
    parts.push(`body{font-size:100%!important}`);
  }

  /** 対象セレクタ一覧（extraExclude はアイコン除外など、追加で外す条件） */
  const buildSelectors = (extraExclude) => {
    const scope = `:is(${contentSelector || "body"})`;
    const not = `:not([${HOST_ATTR}])${extraExclude}`;
    return [
      `${scope}${extraExclude}`,
      `${scope} *${not}`,
      `${scope} *${not}::before`,
      `${scope} *${not}::after`,
      ...TEXT_TAGS.split(",").map((tag) => `${scope} ${tag}${not}`),
    ].join(",");
  };

  if (s.pageLineHeightPercent !== 100) {
    parts.push(`${buildSelectors("")}{line-height:${s.pageLineHeightPercent / 100}!important}`);
  }
  // フォントだけはアイコン要素に適用しない（アイコンが英単語の文字に化けるのを防ぐ）
  const fontCss = buildFontFamilyCssValue(s.pageFontFamily);
  if (fontCss) parts.push(`${buildSelectors(ICON_EXCLUDE)}{font-family:${fontCss}!important}`);

  return parts.join("");
}

/**
 * 読字ガイド本体。マスク（上下または左右）と読む帯を Shadow DOM 内に描画し、
 * ポインタやタッチの位置に追従させる。
 */
export class Overlay {
  /**
   * @param {{ contentSelector?: string, zIndex?: number, shouldIgnoreEvent?: (e: Event) => boolean }} opts
   */
  constructor(opts = {}) {
    this.contentSelector = opts.contentSelector || "body";
    this.zIndex = opts.zIndex;
    this.shouldIgnoreEvent = opts.shouldIgnoreEvent || (() => false);
    this.settings = { ...DEFAULT_SETTINGS };
    this.fitScreen = false;
    this.host = null;
    this.els = null;
    this.abort = null;
    this.raf = 0;
    this.x = 0;
    this.y = 0;
    /** ガイドの位置を固定中か */
    this.locked = false;
    /** 固定後に一度ガイドの外へ出たか（出た後に戻ると固定を解除する） */
    this.lockLeft = false;
    this.line = new LineMode(this);
  }

  get mounted() {
    return !!this.host;
  }

  mount(settings, fitScreen) {
    this.unmount();
    this.settings = normalizeSettings(settings);
    this.fitScreen = !!fitScreen;
    this.x = window.innerWidth / 2;
    this.y = window.innerHeight / 2;
    this.exitLineMode();

    const host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "overlay");
    host.style.setProperty("z-index", String(this.zIndex), "important");
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = OVERLAY_CSS;
    root.appendChild(style);

    const make = (cls) => {
      const el = document.createElement("div");
      el.className = cls;
      root.appendChild(el);
      return el;
    };
    this.els = {
      top: make("rt-mask rt-top"),
      bottom: make("rt-mask rt-bottom"),
      left: make("rt-mask rt-left"),
      right: make("rt-mask rt-right"),
      gap: make("rt-gap"),
    };

    (document.documentElement || document.body).appendChild(host);
    this.host = host;

    this.abort = new AbortController();
    const signal = this.abort.signal;
    const onPointer = (e) => {
      if (this.shouldIgnoreEvent(e)) return;
      this.moveTo(e.clientX, e.clientY);
    };
    const onTouch = (e) => {
      if (!e.touches || !e.touches.length || this.shouldIgnoreEvent(e)) return;
      this.moveTo(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onResize = () => {
      this.line.column = null;
      this.scheduleLayout();
    };
    // ガイドの上でダブルクリックすると、その位置に固定する
    const onDoubleClick = (e) => {
      if (this.fitScreen || this.shouldIgnoreEvent(e) || !this.isInGuide(e.clientX, e.clientY)) return;
      this.x = e.clientX;
      this.y = e.clientY;
      this.lock();
      this.scheduleLayout();
    };
    // ウィンドウの外へ出た場合も「ガイドの外へ出た」とみなす
    const onPointerOut = (e) => {
      if (this.locked && !e.relatedTarget) this.lockLeft = true;
    };
    window.addEventListener("resize", onResize, { signal });
    document.addEventListener("dblclick", onDoubleClick, { capture: true, passive: true, signal });
    document.addEventListener("pointerout", onPointerOut, { capture: true, passive: true, signal });
    document.addEventListener("pointermove", onPointer, { capture: true, passive: true, signal });
    document.addEventListener("pointerdown", onPointer, { capture: true, passive: true, signal });
    document.addEventListener("touchmove", onTouch, { capture: true, passive: true, signal });

    this.applyAppearance();
    this.applyPageStyle();
    this.layout();
  }

  unmount() {
    try {
      this.abort?.abort();
    } catch (_) {}
    this.abort = null;
    this.exitLineMode();
    cancelAnimationFrame(this.raf);
    this.host?.remove();
    this.host = null;
    this.els = null;
    this.removePageStyle();
  }

  update(settings) {
    const prev = this.settings;
    this.settings = normalizeSettings(settings);
    if (!this.mounted) return;
    const next = this.settings;
    if (prev.lineModeEnabled && !next.lineModeEnabled) {
      this.exitLineMode();
    } else if (prev.gapPx !== next.gapPx || prev.verticalWriting !== next.verticalWriting) {
      // 行の高さ合わせをやめて設定値に戻す
      this.line.reset();
    }
    this.applyAppearance();
    this.applyPageStyle();
    this.scheduleLayout();
  }

  setFitScreen(on) {
    this.fitScreen = !!on;
    if (this.fitScreen) this.exitLineMode();
    if (this.mounted) this.scheduleLayout();
  }

  /** ポインタに追従する。固定中は、一度ガイドの外へ出てから戻ったときに追従を再開する */
  moveTo(x, y) {
    if (this.locked) {
      if (!this.isInGuide(x, y)) {
        this.lockLeft = true;
        return;
      }
      if (!this.lockLeft) return;
      this.locked = false;
    }
    this.x = x;
    this.y = y;
    this.line.reset();
    this.scheduleLayout();
  }

  lock() {
    this.locked = true;
    this.lockLeft = false;
  }

  isInGuide(x, y) {
    if (this.fitScreen) return true;
    const half = this.gapPx / 2;
    return Math.abs(this.settings.verticalWriting ? x - this.x : y - this.y) <= half;
  }

  /** 1行モードの動きを止め、ポインタに追従する状態へ戻す */
  exitLineMode() {
    this.line.reset();
    this.locked = false;
    this.lockLeft = false;
  }

  /** 1行モードで 1 行送る（動かせたら true） */
  stepLine(kind) {
    return this.line.step(kind);
  }

  /** 現在のガイドの太さ */
  get gapPx() {
    return this.line.gapPx ?? this.settings.gapPx;
  }

  /** innerWidth/Height はスクロールバーを含み、はみ出して横スクロールが出るため表示領域の寸法を使う */
  viewport() {
    const docEl = document.documentElement;
    return {
      vw: Math.min(window.innerWidth, docEl.clientWidth || window.innerWidth),
      vh: Math.min(window.innerHeight, docEl.clientHeight || window.innerHeight),
    };
  }

  applyAppearance() {
    if (!this.host) return;
    this.host.style.setProperty("--rt-color", this.settings.overlayColor);
    this.host.style.setProperty("--rt-gap-color", this.settings.gapColor);
    // ホスト要素ごと乗算で重ねる（ページと混ざるのはホストの stacking context 単位のため）
    this.host.style.setProperty(
      "mix-blend-mode",
      this.settings.blendMultiply ? "multiply" : "normal",
      "important"
    );
  }

  applyPageStyle() {
    const css = buildPageStyleCss(this.settings, this.contentSelector);
    if (!css) {
      this.removePageStyle();
      return;
    }
    let style = document.getElementById(PAGE_STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = PAGE_STYLE_ID;
      style.setAttribute(HOST_ATTR, "page-style");
      (document.head || document.documentElement).appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
  }

  removePageStyle() {
    document.querySelectorAll(`#${PAGE_STYLE_ID}`).forEach((el) => el.remove());
  }

  scheduleLayout() {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.layout());
  }

  layout() {
    if (!this.els) return;
    const { top, bottom, left, right, gap } = this.els;
    const { vw, vh } = this.viewport();
    const vertical = this.settings.verticalWriting;
    const half = this.gapPx / 2;
    const clamp = (v, max) => Math.round(Math.max(0, Math.min(max, v)));
    // Fit Screen はポインタ位置によらず画面全体を帯にする
    const span = (pos, max) => (this.fitScreen ? [0, max] : [clamp(pos - half, max), clamp(pos + half, max)]);
    const place = (el, l, t, w, h) => {
      el.style.cssText = `display:block;left:${l}px;top:${t}px;width:${Math.max(0, w)}px;height:${Math.max(0, h)}px`;
    };
    const hide = (el) => {
      el.style.display = "none";
    };

    if (vertical) {
      const [start, end] = span(this.x, vw);
      place(left, 0, 0, start, vh);
      place(right, end, 0, vw - end, vh);
      place(gap, start, 0, end - start, vh);
      hide(top);
      hide(bottom);
    } else {
      const [start, end] = span(this.y, vh);
      place(top, 0, 0, vw, start);
      place(bottom, 0, end, vw, vh - end);
      place(gap, 0, start, vw, end - start);
      hide(left);
      hide(right);
    }

    // 1行モードでは文字がある範囲だけをガイドにする。分割したマスクは境目に細い線が出るため、
    // 外側は大きな影 1 枚で覆う
    const cross = !this.fitScreen && this.line.cross;
    if (cross) {
      const max = vertical ? vh : vw;
      const c0 = clamp(cross.c0, max);
      const size = Math.max(0, clamp(cross.c1, max) - c0);
      gap.style[vertical ? "top" : "left"] = `${c0}px`;
      gap.style[vertical ? "height" : "width"] = `${size}px`;
      gap.style.boxShadow = `0 0 0 ${Math.max(vw, vh) * 2}px var(--rt-color)`;
      gap.style.borderRadius = `${Math.round(Math.min(8, this.gapPx / 4))}px`;
      [top, bottom, left, right].forEach(hide);
    }
  }
}
