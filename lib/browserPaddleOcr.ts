import type { ImportTextPage } from "@/lib/importTextBatches";
import { formatBytes } from "@/lib/imageImportLimits";
import { normalizeOcrImportText } from "@/lib/ocrImportNormalize";
import { dropPhoneChromeLines } from "@/lib/ocrPhoneChrome";
import { ocrLinesToText } from "@/lib/ocrTableLayout";
import { detectOptionStrips, mergeOptionStripTexts } from "@/lib/optionStripDetect";
import type { PaddleOptions, PaddleOcrService } from "ppu-paddle-ocr/web";

const MODEL_CACHE_NAME = "error-bank-paddle-ocr-v6-small";
const MODEL_CONNECT_TIMEOUT_MS = 90_000;
const MODEL_FETCH_TIMEOUT_MS = 8 * 60 * 1000;
const MODEL_STALL_TIMEOUT_MS = 45_000;
const CACHE_READ_TIMEOUT_MS = 12_000;
const SERVICE_INIT_TIMEOUT_MS = 30_000;
const MODEL_FILE_LABELS = ["检测模型", "识别模型", "文字字典"];
// ppu-paddle-ocr hashes only the first 1024 RGBA bytes. Same-size quiz
// screenshots share a white top-left, so the library cache can return the
// previous image's text.
const RECOGNIZE_WITHOUT_LIBRARY_CACHE = { noCache: true } as const;

let paddleServicePromise: Promise<PaddleOcrService> | null = null;

async function getPaddleOcrService(
  onProgress: (message: string) => void,
): Promise<PaddleOcrService> {
  if (!paddleServicePromise) {
    paddleServicePromise = loadPaddleOcrServiceWithRebuild(onProgress).catch((error) => {
      paddleServicePromise = null;
      throw error;
    });
  }
  return paddleServicePromise;
}

async function loadPaddleOcrServiceWithRebuild(
  onProgress: (message: string) => void,
): Promise<PaddleOcrService> {
  try {
    return await createPaddleOcrService(onProgress, false);
  } catch (error) {
    if (!shouldClearAndRedownload(error)) throw error;
    onProgress("本地 OCR 模型异常，正在删除本机记录并重新下载…");
    await clearModelCache();
    return await createPaddleOcrService(onProgress, true);
  }
}

function shouldClearAndRedownload(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /缓存|初始化|运行时加载超时|引擎加载超时/.test(message);
}

async function createPaddleOcrService(
  onProgress: (message: string) => void,
  skipCache: boolean,
): Promise<PaddleOcrService> {
  onProgress("正在加载 OCR 运行时…");
  const ort = await withTimeout(
    import("onnxruntime-web"),
    SERVICE_INIT_TIMEOUT_MS,
    "OCR 运行时加载超时，可能是网络或浏览器插件拦截了模型文件。",
  );
  const ortVersion = ort.env.versions?.web ?? ort.env.versions?.common ?? "1.27.0";
  // Set CDN wasmPaths before ppu initializes ORT sessions (avoid bundling ~26MB WASM into CF).
  ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ortVersion}/dist/`;

  onProgress("正在加载 PaddleOCR 引擎…");
  const { PaddleOcrService, V6_SMALL_MODEL } = await withTimeout(
    import("ppu-paddle-ocr/web"),
    SERVICE_INIT_TIMEOUT_MS,
    "PaddleOCR 引擎加载超时，请稍后重试。",
  );
  const model = await loadPaddleModelBuffers(V6_SMALL_MODEL, onProgress, skipCache);
  const options = {
    model,
    recognition: {
      strategy: "per-line",
      mainThreadYieldMs: 16,
      minimumConfidence: 0.45,
    },
  } as PaddleOptions;
  const service = new PaddleOcrService(options);
  onProgress("正在初始化 OCR 引擎，若超过约半分钟仍无响应会自动中止并重新下载。");
  await withTimeout(
    service.initialize(),
    SERVICE_INIT_TIMEOUT_MS,
    "OCR 引擎初始化超时。",
  );
  return service;
}

/**
 * Browser OCR with PP-OCRv6 small.
 * Reuses quiz-screenshot prep that still helps Paddle: phone chrome removal,
 * mild upscale for small shots, grayscale/contrast, and option-strip merge.
 */
export async function runBrowserOcr(
  files: File[],
  onProgress: (message: string) => void,
): Promise<ImportTextPage[]> {
  const service = await getPaddleOcrService(onProgress);
  const pages: ImportTextPage[] = [];

  for (const [index, file] of files.entries()) {
    onProgress(`正在预处理第 ${index + 1} / ${files.length} 张截图。`);
    const prepared = await prepareQuizScreenshotForOcr(file);

    onProgress(`正在 OCR 第 ${index + 1} / ${files.length} 张。`);
    const fullResult = await service.recognize(
      prepared.fullCanvas,
      RECOGNIZE_WITHOUT_LIBRARY_CACHE,
    );
    // Rebuild from per-box results so aligned columns come back as a table.
    // The whole page was recognized, so drop the status/navigation bars here.
    const lines = fullResult.lines ?? [];
    const keptLines = dropPhoneChromeLines(lines, prepared.fullCanvas.height);
    let bestText =
      (keptLines.length ? ocrLinesToText(keptLines) : "") ||
      (keptLines.length === lines.length ? fullResult.text || "" : "");

    if (prepared.optionStripCanvases.length >= 2) {
      const stripTexts: string[] = [];
      for (const [stripIndex, strip] of prepared.optionStripCanvases.entries()) {
        onProgress(
          `正在 OCR 第 ${index + 1} / ${files.length} 张选项 ${stripIndex + 1}/${prepared.optionStripCanvases.length}。`,
        );
        const stripResult = await service.recognize(strip, RECOGNIZE_WITHOUT_LIBRARY_CACHE);
        stripTexts.push(stripResult.text ?? "");
      }
      bestText = mergeOptionStripTexts(bestText, stripTexts);
    }

    pages.push({
      fileName: file.name,
      text: normalizeOcrImportText(bestText),
    });
  }

  return pages;
}

async function prepareQuizScreenshotForOcr(file: File): Promise<{
  fullCanvas: HTMLCanvasElement;
  optionStripCanvases: HTMLCanvasElement[];
}> {
  const image = await loadImage(file);
  try {
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    if (sourceWidth < 8 || sourceHeight < 8) {
      throw new Error(`图片 ${file.name} 尺寸无效。`);
    }

    // Option strips are looked for without the phone chrome bands, as before.
    // The page itself is recognized uncropped (below): lecture-note
    // screenshots have text right at the edges, and cropping cut it off.
    const cropTop = Math.round(sourceHeight * 0.07);
    const cropBottom = Math.round(sourceHeight * 0.05);
    const cropLeft = Math.round(sourceWidth * 0.02);
    const cropRight = Math.round(sourceWidth * 0.02);
    const croppedWidth = Math.max(1, sourceWidth - cropLeft - cropRight);
    const croppedHeight = Math.max(1, sourceHeight - cropTop - cropBottom);

    // Mild upscale only for small screenshots; Paddle already auto-scales large ones.
    const scale =
      croppedWidth < 1000 ? Math.min(1.6, Math.max(1, 1200 / croppedWidth)) : 1;
    const width = Math.max(1, Math.round(croppedWidth * scale));
    const height = Math.max(1, Math.round(croppedHeight * scale));

    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = width;
    colorCanvas.height = height;
    const colorContext = colorCanvas.getContext("2d", { willReadFrequently: true });
    if (!colorContext) throw new Error("浏览器无法预处理 OCR 图片。");

    colorContext.fillStyle = "#ffffff";
    colorContext.fillRect(0, 0, width, height);
    colorContext.imageSmoothingEnabled = true;
    colorContext.imageSmoothingQuality = "high";
    colorContext.drawImage(
      image,
      cropLeft,
      cropTop,
      croppedWidth,
      croppedHeight,
      0,
      0,
      width,
      height,
    );

    const colorData = colorContext.getImageData(0, 0, width, height);
    const strips = detectOptionStrips(colorData.data, width, height);
    const optionStripCanvases: HTMLCanvasElement[] = [];

    for (const strip of strips) {
      const stripCanvas = document.createElement("canvas");
      const stripWidth = Math.max(1, width - Math.round(width * 0.08));
      stripCanvas.width = stripWidth;
      stripCanvas.height = Math.max(1, strip.height);
      const stripContext = stripCanvas.getContext("2d", { willReadFrequently: true });
      if (!stripContext) continue;
      stripContext.fillStyle = "#ffffff";
      stripContext.fillRect(0, 0, stripCanvas.width, stripCanvas.height);
      // Skip left icon (√/×) so recognition focuses on option Chinese text.
      const sourceX = Math.round(width * 0.12);
      stripContext.drawImage(
        colorCanvas,
        sourceX,
        strip.y,
        stripWidth,
        strip.height,
        0,
        0,
        stripWidth,
        strip.height,
      );
      const stripData = stripContext.getImageData(0, 0, stripCanvas.width, stripCanvas.height);
      enhanceOcrImageData(stripData.data);
      stripContext.putImageData(stripData, 0, 0);
      optionStripCanvases.push(stripCanvas);
    }

    const fullCanvas = document.createElement("canvas");
    fullCanvas.width = Math.max(1, Math.round(sourceWidth * scale));
    fullCanvas.height = Math.max(1, Math.round(sourceHeight * scale));
    const fullContext = fullCanvas.getContext("2d", { willReadFrequently: true });
    if (!fullContext) throw new Error("浏览器无法预处理 OCR 图片。");
    fullContext.fillStyle = "#ffffff";
    fullContext.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
    fullContext.imageSmoothingEnabled = true;
    fullContext.imageSmoothingQuality = "high";
    fullContext.drawImage(image, 0, 0, fullCanvas.width, fullCanvas.height);
    const fullData = fullContext.getImageData(0, 0, fullCanvas.width, fullCanvas.height);
    enhanceOcrImageData(fullData.data);
    fullContext.putImageData(fullData, 0, 0);
    return { fullCanvas, optionStripCanvases };
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

function enhanceOcrImageData(data: Uint8ClampedArray) {
  for (let index = 0; index < data.length; index += 4) {
    const gray = 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
    // Mild contrast stretch keeps light-red wrong-option pills readable as text.
    const enhanced = Math.max(0, Math.min(255, (gray - 128) * 1.35 + 128));
    data[index] = enhanced;
    data[index + 1] = enhanced;
    data[index + 2] = enhanced;
  }
}

async function loadPaddleModelBuffers(
  model: { detection?: unknown; recognition?: unknown; charactersDictionary?: unknown },
  onProgress: (message: string) => void,
  skipCache = false,
) {
  const urls = [model.detection, model.recognition, model.charactersDictionary].filter(
    (url): url is string => typeof url === "string" && url.length > 0,
  );
  if (urls.length !== 3) {
    throw new Error("PaddleOCR 模型地址无效。");
  }

  const cache = await openModelCache();
  const cached =
    !skipCache && cache
      ? await Promise.all(urls.map((url) => readCachedModel(cache, url)))
      : [null, null, null];
  const missing = skipCache || cached.some((item) => !item);

  onProgress(
    missing
      ? skipCache
        ? "正在重新下载 PaddleOCR 中文模型（约 30MB，来自 GitHub）…"
        : "正在下载 PaddleOCR 中文模型（约 30MB，来自 GitHub），完成后会保存在本机。"
      : "正在从本机缓存加载 PaddleOCR 模型。",
  );

  const buffers: ArrayBuffer[] = [];
  for (const [index, url] of urls.entries()) {
    const hit = cached[index];
    if (hit) {
      buffers.push(hit);
      continue;
    }
    buffers.push(
      await fetchAndCacheModel(url, cache, (received, total) => {
        const label = MODEL_FILE_LABELS[index] ?? `模型 ${index + 1}`;
        onProgress(
          total > 0
            ? `正在下载${label}（${index + 1}/3） ${formatBytes(received)} / ${formatBytes(total)}`
            : `正在下载${label}（${index + 1}/3） ${formatBytes(received)}`,
        );
      }),
    );
  }

  return {
    detection: buffers[0],
    recognition: buffers[1],
    charactersDictionary: buffers[2],
  };
}

async function openModelCache(): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  try {
    return await withTimeout(caches.open(MODEL_CACHE_NAME), CACHE_READ_TIMEOUT_MS, "打开 OCR 模型缓存超时。");
  } catch {
    return null;
  }
}

async function readCachedModel(cache: Cache, url: string): Promise<ArrayBuffer | null> {
  try {
    const response = await withTimeout(
      cache.match(url),
      CACHE_READ_TIMEOUT_MS,
      "读取本机 OCR 模型缓存超时。",
    );
    if (!response?.ok) return null;
    const buffer = await withTimeout(
      response.arrayBuffer(),
      CACHE_READ_TIMEOUT_MS,
      "读取本机 OCR 模型缓存超时。",
    );
    return buffer.byteLength > 0 ? buffer : null;
  } catch {
    return null;
  }
}

async function fetchAndCacheModel(
  url: string,
  cache: Cache | null,
  onProgress?: (received: number, total: number) => void,
): Promise<ArrayBuffer> {
  const controller = new AbortController();
  const overallTimer = setTimeout(() => controller.abort(), MODEL_FETCH_TIMEOUT_MS);
  const connectTimer = setTimeout(() => controller.abort(), MODEL_CONNECT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, { signal: controller.signal });
    clearTimeout(connectTimer);
  } catch (error) {
    clearTimeout(connectTimer);
    clearTimeout(overallTimer);
    if (isAbortError(error)) {
      throw new Error("下载 OCR 模型超时。模型约 30MB，需从 GitHub 拉取，网络较慢时请再试一次。");
    }
    throw error;
  }
  if (!response.ok) {
    clearTimeout(overallTimer);
    throw new Error(`下载 OCR 模型失败（${response.status}）。`);
  }

  const total = Number(response.headers.get("Content-Length")) || 0;
  let buffer: ArrayBuffer;
  try {
    buffer = response.body
      ? await readResponseBody(response.body, total, onProgress)
      : await withTimeout(
          response.arrayBuffer(),
          MODEL_FETCH_TIMEOUT_MS,
          "下载 OCR 模型超时。模型约 30MB，需从 GitHub 拉取，网络较慢时请再试一次。",
        );
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(overallTimer);
  }
  if (cache) {
    try {
      await cache.put(
        url,
        new Response(buffer.slice(0), {
          headers: {
            "Content-Type": response.headers.get("Content-Type") || "application/octet-stream",
            "Cache-Control": "public, max-age=31536000, immutable",
          },
        }),
      );
    } catch {
      // Quota or private-mode restrictions should not block OCR.
    }
  }
  return buffer;
}

async function readResponseBody(
  body: ReadableStream<Uint8Array>,
  total: number,
  onProgress?: (received: number, total: number) => void,
): Promise<ArrayBuffer> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let lastNotice = 0;

  try {
    while (true) {
      const result = await withTimeout(
        reader.read(),
        MODEL_STALL_TIMEOUT_MS,
        "下载 OCR 模型中断，网络长时间没有数据，请稍后重试。",
      );
      if (result.done) break;
      chunks.push(result.value);
      received += result.value.byteLength;
      const now = Date.now();
      if (now - lastNotice > 400) {
        onProgress?.(received, total);
        lastNotice = now;
      }
    }
  } finally {
    reader.releaseLock();
  }

  onProgress?.(received, total);
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

async function clearModelCache() {
  if (typeof caches === "undefined") return;
  try {
    await caches.delete(MODEL_CACHE_NAME);
  } catch {
    // Clearing cache is best-effort so a hung load can be retried.
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : error instanceof Error && error.name === "AbortError";
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      URL.revokeObjectURL(image.src);
      reject(new Error(`图片 ${file.name} 无法读取。`));
    };
    image.src = URL.createObjectURL(file);
  });
}
