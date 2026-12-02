import type { OcrTextItem } from "./ocrTableLayout";

/**
 * Where a phone screenshot's status bar and the app's navigation bar sit.
 * Local OCR used to crop these bands off every image, which also cut the
 * first and last lines of lecture-note screenshots whose text reaches the
 * edge. Now only chrome-looking lines inside them are dropped.
 */
const TOP_BAND = 0.07;
const BOTTOM_BAND = 0.05;

const HAN_RE = /\p{Script=Han}/u;
// Formulas and amounts such as "=3 600" or "(3×10 000)" are content.
const FORMULA_RE = /[=＝×÷()（）]/u;
const CLOCK_START_RE = /^\d{1,2}[:：][0-5]\d/u;
const NETWORK_RE = /(?:^|[^A-Za-z])(?:[2-5]G|LTE|VoLTE|Wi-?Fi|WLAN)(?![A-Za-z])/iu;
const NAV_TOKEN_RE =
  /^(?:返回|上一题|下一题|答题卡|交卷|收藏|纠错|分享|设置|标记|[<‹〈＜>›〉＞]|\d{1,3}\s*\/\s*\d{1,4})$/u;
const NAV_WORD_RE = /返回|上一题|下一题|答题卡|交卷|收藏|纠错|分享|设置|标记/u;

/**
 * Drop status-bar lines ("22:44 5G 63") and navigation-only lines
 * ("上一题 答题卡 下一题") found in the top or bottom band of the page.
 * Everything else is kept, wherever it is.
 */
export function dropPhoneChromeLines<T extends OcrTextItem>(lines: T[][], pageHeight: number): T[][] {
  if (!(pageHeight > 0)) return lines;
  const topEnd = pageHeight * TOP_BAND;
  const bottomStart = pageHeight * (1 - BOTTOM_BAND);

  return lines.filter((items) => {
    if (items.length === 0) return true;
    const top = Math.min(...items.map((item) => item.box.y));
    const bottom = Math.max(...items.map((item) => item.box.y + item.box.height));
    const center = (top + bottom) / 2;
    if (center > topEnd && center < bottomStart) return true;
    return !isPhoneChromeText(items.map((item) => item.text.trim()).join(" ").trim());
  });
}

function isPhoneChromeText(text: string): boolean {
  if (!text) return false;
  return isStatusBarText(text) || isNavigationText(text);
}

function isStatusBarText(text: string): boolean {
  if (HAN_RE.test(text) || FORMULA_RE.test(text)) return false;
  return CLOCK_START_RE.test(text) || NETWORK_RE.test(text);
}

function isNavigationText(text: string): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  return tokens.every((token) => NAV_TOKEN_RE.test(token)) && tokens.some((token) => NAV_WORD_RE.test(token));
}
