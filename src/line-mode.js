/**
 * 1行モード：キーやボタンで本文を 1 行ずつ送る（Chrome 版 content/overlay.js の移植）。
 *
 * 座標は軸で抽象化する:
 *   s = 行が積み重なる方向（横書き=Y、縦書き=X）
 *   c = 行の中で文字が進む方向（横書き=X、縦書き=Y）
 */

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION", "svg", "SVG"]);
const MAX_TEXT_NODES = 20000;
const ANIM_MS = 180;
/** 文字がある範囲に足す余白 */
const CROSS_PAD = 6;

function toAxis(rect, vertical) {
  return vertical
    ? { s0: rect.left, s1: rect.right, c0: rect.top, c1: rect.bottom }
    : { s0: rect.top, s1: rect.bottom, c0: rect.left, c1: rect.right };
}

/** 画面付近（前後 1 画面分）のテキストの断片を集める。複数行にまたがるノードは行ごとの矩形になる */
function collectTextFragments(vertical, sizeS) {
  const frags = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      return !p || SKIP_TAGS.has(p.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  let count = 0;
  let node;
  while ((node = walker.nextNode()) && count++ < MAX_TEXT_NODES) {
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const a = toAxis(r, vertical);
      if (a.s1 < -sizeS || a.s0 > sizeS * 2) continue;
      frags.push({ ...a, node, len: node.nodeValue.length });
    }
  }
  return frags;
}

/** テキストを含む最も近いブロック要素（段落相当） */
function blockAncestorOf(node) {
  let el = node.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const d = getComputedStyle(el).display;
    if (d && !d.startsWith("inline") && d !== "contents") return el;
    el = el.parentElement;
  }
  return document.body;
}

/**
 * 読む段（カラム）の交差軸の範囲を決める。
 * ガイドの位置に最も近いテキストの段落。なければ画面内で文字数が最も多い段落
 */
function pickColumn(frags, vertical, sizeS, posS, posC) {
  const visible = frags.filter((f) => f.s1 > 0 && f.s0 < sizeS);
  let best = null;
  let bestDist = Infinity;
  for (const f of visible) {
    if (posC < f.c0 || posC > f.c1) continue;
    const dist = Math.abs((f.s0 + f.s1) / 2 - posS);
    if (dist < bestDist) {
      bestDist = dist;
      best = f;
    }
  }
  let block = best && blockAncestorOf(best.node);
  if (!block) {
    const totals = new Map();
    let max = 0;
    for (const f of visible) {
      const b = blockAncestorOf(f.node);
      const n = (totals.get(b) || 0) + f.len;
      totals.set(b, n);
      if (n > max) {
        max = n;
        block = b;
      }
    }
  }
  if (!block) return null;
  const { c0, c1 } = toAxis(block.getBoundingClientRect(), vertical);
  return c1 - c0 < 1 ? null : { c0, c1 };
}

/** 段の中にある断片を 1 行ずつにまとめる */
function buildLines(frags, column) {
  const inColumn = frags
    .filter((f) => {
      const mid = (f.c0 + f.c1) / 2;
      return mid >= column.c0 - 4 && mid <= column.c1 + 4;
    })
    .sort((a, b) => a.s0 - b.s0);
  const lines = [];
  for (const f of inColumn) {
    const last = lines[lines.length - 1];
    if (last) {
      const overlap = Math.min(last.s1, f.s1) - Math.max(last.s0, f.s0);
      if (overlap > Math.min(last.s1 - last.s0, f.s1 - f.s0) * 0.5) {
        last.s0 = Math.min(last.s0, f.s0);
        last.s1 = Math.max(last.s1, f.s1);
        last.c0 = Math.min(last.c0, f.c0);
        last.c1 = Math.max(last.c1, f.c1);
        continue;
      }
    }
    lines.push({ s0: f.s0, s1: f.s1, c0: f.c0, c1: f.c1, node: f.node });
  }
  for (const l of lines) l.mid = (l.s0 + l.s1) / 2;
  return lines.sort((a, b) => a.mid - b.mid);
}

/** 1 行分の太さ（line-height。normal のときは文字の矩形の 1.2 倍） */
function lineThickness(line) {
  const glyph = Math.max(1, line.s1 - line.s0);
  const lh = parseFloat(getComputedStyle(line.node.parentElement).lineHeight);
  return Math.round(Math.max(lh > 0 ? lh : glyph * 1.2, glyph));
}

/** 行送り方向にスクロールできる最も近い祖先（なければ null = ページ全体） */
function scrollContainerOf(node, vertical) {
  let el = node.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const scrollable = vertical ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1;
    if (scrollable) {
      const cs = getComputedStyle(el);
      if (/^(auto|scroll|overlay)$/.test(vertical ? cs.overflowX : cs.overflowY)) return el;
    }
    el = el.parentElement;
  }
  return null;
}

/** スクロール位置の読み書き。サイト側の scroll-behavior: smooth に影響されないよう即時に動かす */
function scrollAccessor(node, vertical) {
  const box = scrollContainerOf(node, vertical);
  return {
    box,
    get: () => (box ? (vertical ? box.scrollLeft : box.scrollTop) : vertical ? window.scrollX : window.scrollY),
    set: (v) => (box || window).scrollTo({ [vertical ? "left" : "top"]: v, behavior: "instant" }),
  };
}

const lerp = (a, b, e) => a + (b - a) * e;

export class LineMode {
  /** @param {import("./overlay.js").Overlay} overlay */
  constructor(overlay) {
    this.o = overlay;
    /** 読んでいる段の交差軸の範囲（null = 次の操作で選び直す） */
    this.column = null;
    /** 行に合わせたガイドの太さ（null = 設定値） */
    this.gapPx = null;
    /** ガイドを表示する交差軸の範囲（null = 画面全体） */
    this.cross = null;
    this.anim = null;
  }

  get vertical() {
    return this.o.settings.verticalWriting;
  }

  get posS() {
    return this.vertical ? this.o.x : this.o.y;
  }

  set posS(v) {
    if (this.vertical) this.o.x = v;
    else this.o.y = v;
  }

  /** ガイドの太さと幅を設定値に戻し、段を選び直す状態にする */
  reset() {
    this.cancelAnim();
    this.column = null;
    this.gapPx = null;
    this.cross = null;
  }

  /**
   * 1 行送る。
   * @param {"next" | "prev"} kind
   * @returns {boolean} 動かしたら true（false ならキー操作はページに任せる）
   */
  step(kind) {
    const { o, vertical } = this;
    if (!o.mounted || o.fitScreen || !o.settings.lineModeEnabled) return false;
    const { vw, vh } = o.viewport();
    const sizeS = vertical ? vw : vh;
    const sizeC = vertical ? vh : vw;
    // 縦書きの「次の行」は左
    const sign = (kind === "next") === !vertical ? 1 : -1;

    // 動いている途中なら、行の計算は最終状態で行い、見た目は今の位置から続ける
    let visual = null;
    if (this.anim) {
      visual = {
        box: this.anim.acc.box,
        scroll: this.anim.acc.get(),
        pos: this.posS,
        gap: this.gapPx,
        cross: this.cross,
      };
      this.finishAnim();
    }

    const frags = collectTextFragments(vertical, sizeS);
    const pos = this.posS;
    const fresh = !this.column;
    if (fresh) this.column = pickColumn(frags, vertical, sizeS, pos, vertical ? o.y : o.x);
    if (!this.column) return false;

    const lines = buildLines(frags, this.column);
    let target;
    if (fresh) {
      // 最初の操作では、今のガイドに最も近い行へ合わせる
      target = lines.reduce((a, l) => (!a || Math.abs(l.mid - pos) < Math.abs(a.mid - pos) ? l : a), null);
    } else if (sign > 0) {
      target = lines.find((l) => l.mid > pos + 1);
    } else {
      target = lines.filter((l) => l.mid < pos - 1).pop();
    }
    if (!target) return false;

    // 行が画面中央に来るようスクロールする。一度動かして実際に動ける量を測り、
    // スクロールしきれない分はガイドの方が移動する
    const acc = scrollAccessor(target.node, vertical);
    const before = acc.get();
    acc.set(before + target.mid - sizeS / 2);
    const after = acc.get();
    acc.set(before);

    const from = {
      scroll: before,
      pos,
      gap: this.gapPx ?? o.settings.gapPx,
      cross: this.cross ?? { c0: 0, c1: sizeC },
    };
    if (visual && visual.box === acc.box) {
      Object.assign(from, { scroll: visual.scroll, pos: visual.pos, gap: visual.gap, cross: visual.cross });
      acc.set(from.scroll);
    }

    o.lock();
    this.startAnim({
      acc,
      from,
      to: {
        scroll: after,
        pos: target.mid - (after - before),
        gap: lineThickness(target),
        cross: { c0: target.c0 - CROSS_PAD, c1: target.c1 + CROSS_PAD },
      },
      raf: 0,
    });
    return true;
  }

  startAnim(a) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.applyFrame(a, 1);
      return;
    }
    const start = performance.now();
    const tick = (now) => {
      if (this.anim !== a) return;
      const t = Math.max(0, Math.min(1, (now - start) / ANIM_MS));
      if (t < 1) a.raf = requestAnimationFrame(tick);
      else this.anim = null;
      this.applyFrame(a, 1 - Math.pow(1 - t, 3));
    };
    this.anim = a;
    this.applyFrame(a, 0);
    a.raf = requestAnimationFrame(tick);
  }

  applyFrame({ acc, from, to }, e) {
    acc.set(lerp(from.scroll, to.scroll, e));
    this.posS = lerp(from.pos, to.pos, e);
    this.gapPx = lerp(from.gap, to.gap, e);
    this.cross = { c0: lerp(from.cross.c0, to.cross.c0, e), c1: lerp(from.cross.c1, to.cross.c1, e) };
    this.o.layout();
  }

  cancelAnim() {
    if (this.anim) cancelAnimationFrame(this.anim.raf);
    this.anim = null;
  }

  finishAnim() {
    const a = this.anim;
    this.cancelAnim();
    if (a) this.applyFrame(a, 1);
  }
}
