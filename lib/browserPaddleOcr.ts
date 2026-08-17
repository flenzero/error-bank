import type { ImportTextPage } from "@/lib/importTextBatches";
import { normalizeOcrImportText } from "@/lib/ocrImportNormalize";
import { detectOptionStrips, mergeOptionStripTexts } from "@/lib/optionStripDetect";
import type { PaddleOptions, PaddleOcrService } from "ppu-paddle-ocr/web";

const MODEL_CACHE_NAME = "error-bank-paddle-ocr-v6-small";
// ppu-paddle-ocr hashes only the first 1024 RGBA bytes. Same-size quiz
// screenshots share a white top-left, so the library cache can return the
// previous image's text.
const RECOGNIZE_WITHOUT_LIBRARY_CACHE = { noCache: true } as const;

let paddleServicePromise: Promise<PaddleOcrService> | null = null;

async function getPaddleOcrService(
  onProgress: (message: string) => void,
): Promise<PaddleOcrService> {
  if (!paddleServicePromise) {
    paddleServicePromise = (async () => {
      // Set CDN wasmPaths before ppu initializes ORT sessions (avoid bundling ~26MB WASM into CF).
      const ort = await import("onnxruntime-web");
      const ortVersion = ort.env.versions?.web ?? ort.env.versions?.common ?? "1.27.0";
      ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ortVersion}/dist/`;

      const { PaddleOcrService, V6_SMALL_MODEL } = await import("ppu-paddle-ocr/web");
      const model = await loadPaddleModelBuffers(V6_SMALL_MODEL, onProgress);
      // Library merges recognition defaults; charactersDictionary is filled from the model dict.
      const options = {
        model,
        recognition: {
          strategy: "per-line",
          // Keep UI responsive while recognizing on the main thread.
          mainThreadYieldMs: 16,
          minimumConfidence: 0.45,
        },
      } as PaddleOptions;
      const service = new PaddleOcrService(options);
      await service.initialize();
      return service;
    })().catch((error) => {
      paddleServicePromise = null;
      throw error;
    });
  }
  return paddleServicePromise;
}

/**
 * Browser OCR with PP-OCRv6 small.
 * Reuses quiz-screenshot prep that still helps Paddle: phone chrome crop,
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
    let bestText = fullResult.text ?? "";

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

    // Crop phone chrome (status bar / home indicator) before recognition.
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

    enhanceOcrImageData(colorData.data);
    colorContext.putImageData(colorData, 0, 0);
    return { fullCanvas: colorCanvas, optionStripCanvases };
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
) {
  const urls = [model.detection, model.recognition, model.charactersDictionary].filter(
    (url): url is string => typeof url === "string" && url.length > 0,
  );
  if (urls.length !== 3) {
    throw new Error("PaddleOCR 模型地址无效。");
  }

  const cache = await openModelCache();
  const cached = cache
    ? await Promise.all(urls.map((url) => readCachedModel(cache, url)))
    : [null, null, null];
  const missing = cached.some((item) => !item);

  onProgress(
    missing
      ? "正在下载 PaddleOCR 中文模型，完成后会保存在本机，刷新后不用重新下载。"
      : "正在从本机缓存加载 PaddleOCR 模型。",
  );

  const buffers = await Promise.all(
    urls.map((url, index) => {
      const hit = cached[index];
      return hit ?? fetchAndCacheModel(url, cache);
    }),
  );

  return {
    detection: buffers[0],
    recognition: buffers[1],
    charactersDictionary: buffers[2],
  };
}

async function openModelCache(): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(MODEL_CACHE_NAME);
  } catch {
    return null;
  }
}

async function readCachedModel(cache: Cache, url: string): Promise<ArrayBuffer | null> {
  try {
    const response = await cache.match(url);
    if (!response?.ok) return null;
    const buffer = await response.arrayBuffer();
    return buffer.byteLength > 0 ? buffer : null;
  } catch {
    return null;
  }
}

async function fetchAndCacheModel(url: string, cache: Cache | null): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载 OCR 模型失败（${response.status}）。`);
  }
  const buffer = await response.arrayBuffer();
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
