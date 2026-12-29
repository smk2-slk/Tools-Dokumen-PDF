import JSZip from 'jszip';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfOverlayItem {
  id: string;
  pageNumber: number; // 1-indexed
  type: 'whiteout' | 'signature';
  // Normalized relative to rendered upright viewport (0..1), origin top-left
  x: number;
  y: number;
  width: number;
  height: number;
  // Whiteout props
  fillColor?: string;
  opacity?: number;
  // Signature props
  imageDataUrl?: string;
  aspectRatio?: number; // naturalWidth / naturalHeight
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
}

export function stripPdfExtension(filename: string): string {
  return filename.replace(/\.pdf$/i, '').trim() || 'dokumen';
}

export function sanitizeFilename(name: string, fallback = 'dokumen'): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

export function pdfBytesToBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: 'application/pdf' });
}

export function destroyPdfDoc(doc: PDFDocumentProxy | null): void {
  if (!doc) return;
  try {
    const maybeDestroy = (doc as unknown as { destroy?: () => Promise<void> }).destroy;
    if (typeof maybeDestroy === 'function') {
      void maybeDestroy.call(doc);
    } else if (typeof doc.cleanup === 'function') {
      void doc.cleanup();
    }
  } catch {
    // Ignore cleanup errors on already closed documents
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * Safely clones ArrayBuffer before handing to pdf.js worker so the original
 * Uint8Array/ArrayBuffer is never detached for subsequent pdf-lib operations.
 */
export async function loadPdfJsDocument(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const task = getDocument({ data: copy, disableFontFace: false });
  return task.promise;
}

export async function renderPdfPageToCanvas(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number,
  activeTaskRef?: { current: RenderTask | null }
): Promise<{ width: number; height: number }> {
  if (activeTaskRef?.current) {
    try {
      activeTaskRef.current.cancel();
    } catch {
      // Ignore already settled cancel
    }
    activeTaskRef.current = null;
  }

  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia.');
  }

  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const task = page.render({ canvas, canvasContext: ctx, viewport });
  if (activeTaskRef) {
    activeTaskRef.current = task;
  }

  try {
    await task.promise;
  } finally {
    if (activeTaskRef?.current === task) {
      activeTaskRef.current = null;
    }
  }

  return { width: viewport.width, height: viewport.height };
}

export async function renderPageThumbnailDataUrl(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  targetWidth = 220
): Promise<string> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.max(0.15, targetWidth / baseViewport.width));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas thumbnail gagal dibuat.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function parsePageRanges(input: string, totalPages: number): number[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const selected = new Set<number>();
  const parts = trimmed.split(/[,;]+/);

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;
    const rangeMatch = part.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (Number.isInteger(start) && Number.isInteger(end)) {
        const low = Math.max(1, Math.min(start, end));
        const high = Math.min(totalPages, Math.max(start, end));
        for (let p = low; p <= high; p++) {
          selected.add(p);
        }
      }
      continue;
    }
    const single = Number(part);
    if (Number.isInteger(single) && single >= 1 && single <= totalPages) {
      selected.add(single);
    }
  }

  return Array.from(selected).sort((a, b) => a - b);
}

export function formatPageSelectionSummary(pages: number[]): string {
  if (pages.length === 0) return '';
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let end = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      ranges.push(start === end ? `${start}` : `${start}-${end}`);
      start = sorted[i];
      end = sorted[i];
    }
  }
  ranges.push(start === end ? `${start}` : `${start}-${end}`);
  return ranges.join(', ');
}

export async function mergePdfFiles(
  files: Array<{ bytes: Uint8Array; selectedPages?: number[] }>
): Promise<Uint8Array> {
  const mergedDoc = await PDFDocument.create();
  for (const file of files) {
    const srcDoc = await PDFDocument.load(file.bytes, { ignoreEncryption: true });
    const allIndices = srcDoc.getPageIndices();
    const maxIndex = allIndices.length - 1;
    const indices = file.selectedPages
      ? file.selectedPages
          .map((p) => p - 1)
          .filter((idx) => idx >= 0 && idx <= maxIndex)
      : allIndices;

    if (indices.length === 0) continue;
    const copiedPages = await mergedDoc.copyPages(srcDoc, indices);
    for (const page of copiedPages) {
      mergedDoc.addPage(page);
    }
  }
  if (mergedDoc.getPageCount() === 0) {
    throw new Error('Tidak ada halaman yang dipilih untuk digabungkan.');
  }
  return mergedDoc.save();
}

export async function extractPdfPages(
  bytes: Uint8Array,
  pageNumbers: number[]
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const targetDoc = await PDFDocument.create();
  const maxIndex = srcDoc.getPageCount() - 1;
  const validIndices = pageNumbers
    .map((p) => p - 1)
    .filter((idx) => idx >= 0 && idx <= maxIndex);

  if (validIndices.length === 0) {
    throw new Error('Tidak ada halaman valid yang dipilih.');
  }

  const copiedPages = await targetDoc.copyPages(srcDoc, validIndices);
  for (const page of copiedPages) {
    targetDoc.addPage(page);
  }
  return targetDoc.save();
}

export async function splitPdfPagesToZip(
  bytes: Uint8Array,
  pageNumbers: number[],
  baseName: string,
  onProgress?: (current: number, total: number) => void
): Promise<Blob> {
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const zip = new JSZip();
  const pad = String(srcDoc.getPageCount()).length;
  const safeBase = sanitizeFilename(baseName, 'halaman');

  for (let i = 0; i < pageNumbers.length; i++) {
    const pNum = pageNumbers[i];
    const singleDoc = await PDFDocument.create();
    const [copied] = await singleDoc.copyPages(srcDoc, [pNum - 1]);
    singleDoc.addPage(copied);
    const pdfBytes = await singleDoc.save();
    zip.file(`${safeBase}_hal_${String(pNum).padStart(pad, '0')}.pdf`, pdfBytes);
    onProgress?.(i + 1, pageNumbers.length);
  }

  return zip.generateAsync({ type: 'blob' });
}

export async function renderPageToImageBlob(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  format: 'png' | 'jpeg',
  scale: number,
  jpegQuality = 0.92
): Promise<Blob> {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas tidak tersedia.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;

  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Gagal mengonversi halaman ${pageNumber}.`));
      },
      mime,
      format === 'jpeg' ? jpegQuality : undefined
    );
  });
}

export async function convertPdfPagesToImagesZip(
  pdfDoc: PDFDocumentProxy,
  pageNumbers: number[],
  baseName: string,
  format: 'png' | 'jpeg',
  scale: number,
  onProgress?: (current: number, total: number) => void,
  jpegQuality = 0.82
): Promise<Blob> {
  const zip = new JSZip();
  const safeBase = sanitizeFilename(baseName, 'dokumen');
  const pad = String(pdfDoc.numPages).length;
  const ext = format === 'png' ? 'png' : 'jpg';

  for (let i = 0; i < pageNumbers.length; i++) {
    const pNum = pageNumbers[i];
    const blob = await renderPageToImageBlob(pdfDoc, pNum, format, scale, jpegQuality);
    zip.file(`${safeBase}_hal_${String(pNum).padStart(pad, '0')}.${ext}`, blob);
    onProgress?.(i + 1, pageNumbers.length);
  }

  return zip.generateAsync({ type: 'blob' });
}

export interface CompressPdfOptions {
  scale: number;
  jpegQuality: number;
  grayscale?: boolean;
  onProgress?: (current: number, total: number) => void;
}

/**
 * Compresses a PDF client-side by re-rendering each page to a sized JPEG image
 * matching the original PDF page dimensions.
 */
export async function compressPdfDocument(
  pdfDoc: PDFDocumentProxy,
  options: CompressPdfOptions
): Promise<Uint8Array> {
  const { scale, jpegQuality, grayscale = false, onProgress } = options;
  const outDoc = await PDFDocument.create();
  const total = pdfDoc.numPages;

  for (let pageNum = 1; pageNum <= total; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const pointViewport = page.getViewport({ scale: 1 });
    const renderViewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(renderViewport.width));
    canvas.height = Math.max(1, Math.floor(renderViewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas tidak tersedia untuk kompresi.');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport: renderViewport }).promise;

    if (grayscale) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imgData.data;
      for (let i = 0; i < data.length; i += 4) {
        const raw = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        // Clean paper whitening + crisp dark ink stretch (dramatically shrinks JPEG & improves text readability)
        let v: number;
        if (raw >= 218) {
          v = 255;
        } else if (raw <= 115) {
          v = Math.max(0, Math.round(raw * 0.72));
        } else {
          v = Math.round(((raw - 115) / (218 - 115)) * (255 - 83) + 83);
        }
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error(`Gagal mengompres halaman ${pageNum}.`));
        },
        'image/jpeg',
        jpegQuality
      );
    });

    const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
    const embeddedJpg = await outDoc.embedJpg(jpegBytes);
    const outPage = outDoc.addPage([pointViewport.width, pointViewport.height]);
    outPage.drawImage(embeddedJpg, {
      x: 0,
      y: 0,
      width: pointViewport.width,
      height: pointViewport.height,
    });

    onProgress?.(pageNum, total);
  }

  return outDoc.save({ useObjectStreams: true });
}

export interface TargetCompressResult {
  bytes: Uint8Array;
  reachedTarget: boolean;
  usedScale: number;
  usedQuality: number;
  attemptCount: number;
}

const TARGET_QUALITY_LADDER: ReadonlyArray<{ scale: number; quality: number }> = [
  { scale: 2.0, quality: 0.85 },
  { scale: 1.8, quality: 0.78 },
  { scale: 1.6, quality: 0.7 },
  { scale: 1.4, quality: 0.62 },
  { scale: 1.25, quality: 0.54 },
  { scale: 1.1, quality: 0.46 },
  { scale: 0.95, quality: 0.4 },
  { scale: 0.82, quality: 0.34 },
  { scale: 0.7, quality: 0.28 },
  { scale: 0.58, quality: 0.22 },
  { scale: 0.48, quality: 0.18 },
];

async function renderPageJpegByteSize(
  pdfDoc: PDFDocumentProxy,
  pageNum: number,
  scale: number,
  quality: number,
  grayscale: boolean
): Promise<number> {
  const page = await pdfDoc.getPage(pageNum);
  const renderViewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(renderViewport.width));
  canvas.height = Math.max(1, Math.floor(renderViewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return 0;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport: renderViewport }).promise;

  if (grayscale) {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const raw = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      let v: number;
      if (raw >= 218) {
        v = 255;
      } else if (raw <= 115) {
        v = Math.max(0, Math.round(raw * 0.72));
      } else {
        v = Math.round(((raw - 115) / (218 - 115)) * (255 - 83) + 83);
      }
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
  );
  return blob?.size ?? 0;
}

/**
 * Compresses a PDF to stay under targetBytes by binary-searching a quality/scale
 * ladder on representative sample pages, then verifying & stepping down if needed.
 */
export async function compressPdfToTargetSize(
  pdfDoc: PDFDocumentProxy,
  targetBytes: number,
  grayscale: boolean,
  onProgress?: (current: number, total: number, phase: 'probing' | 'building' | 'adjusting') => void
): Promise<TargetCompressResult> {
  const total = pdfDoc.numPages;
  const sampleSet = new Set<number>([1, Math.max(1, Math.ceil(total / 2)), total]);
  const samplePages = Array.from(sampleSet);

  // Target 94% budget to leave headroom for PDF object wrappers and metadata
  const estimateBudget = targetBytes * 0.94;

  const estimateTotalForStep = async (stepIndex: number): Promise<number> => {
    const { scale, quality } = TARGET_QUALITY_LADDER[stepIndex];
    let sampleBytes = 0;
    for (const pNum of samplePages) {
      sampleBytes += await renderPageJpegByteSize(pdfDoc, pNum, scale, quality, grayscale);
    }
    const avgPerPage = sampleBytes / samplePages.length;
    // Small per-page PDF container overhead (~1.2 KB) + base header (~3 KB)
    return avgPerPage * total + total * 1200 + 3000;
  };

  onProgress?.(0, total, 'probing');

  // Binary search highest quality step (lowest index) that fits within budget
  let low = 0;
  let high = TARGET_QUALITY_LADDER.length - 1;
  let chosenIndex = high;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const estimated = await estimateTotalForStep(mid);
    if (estimated <= estimateBudget) {
      chosenIndex = mid;
      high = mid - 1; // Try higher quality (smaller index)
    } else {
      low = mid + 1; // Need stronger compression (larger index)
    }
  }

  let bestBytes: Uint8Array | null = null;
  let bestStep = TARGET_QUALITY_LADDER[chosenIndex];
  let attemptCount = 0;
  let currentIndex = chosenIndex;

  while (currentIndex < TARGET_QUALITY_LADDER.length && attemptCount < 3) {
    attemptCount++;
    const step = TARGET_QUALITY_LADDER[currentIndex];
    const phase = attemptCount === 1 ? 'building' : 'adjusting';
    const bytes = await compressPdfDocument(pdfDoc, {
      scale: step.scale,
      jpegQuality: step.quality,
      grayscale,
      onProgress: (curr, tot) => onProgress?.(curr, tot, phase),
    });

    if (!bestBytes || bytes.byteLength < bestBytes.byteLength) {
      bestBytes = bytes;
      bestStep = step;
    }

    if (bytes.byteLength <= targetBytes) {
      return {
        bytes,
        reachedTarget: true,
        usedScale: step.scale,
        usedQuality: step.quality,
        attemptCount,
      };
    }

    // Step down proportionally if overshot by a large margin
    const ratio = bytes.byteLength / Math.max(1, targetBytes);
    const jump = ratio > 1.7 ? 2 : 1;
    currentIndex = Math.min(
      TARGET_QUALITY_LADDER.length,
      currentIndex + jump
    );
  }

  if (!bestBytes) {
    throw new Error('Gagal menghasilkan PDF hasil kompresi.');
  }

  return {
    bytes: bestBytes,
    reachedTarget: bestBytes.byteLength <= targetBytes,
    usedScale: bestStep.scale,
    usedQuality: bestStep.quality,
    attemptCount,
  };
}

function hexToRgbColor(hex: string) {
  const normalized = hex.replace('#', '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(normalized)) {
    const r = parseInt(normalized.slice(0, 2), 16) / 255;
    const g = parseInt(normalized.slice(2, 4), 16) / 255;
    const b = parseInt(normalized.slice(4, 6), 16) / 255;
    return rgb(r, g, b);
  }
  return rgb(1, 1, 1);
}

/**
 * Removes near-white background from a signature image using smooth alpha feathering.
 */
export async function removeWhiteBackground(
  dataUrl: string,
  threshold = 225
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Gagal membaca gambar tanda tangan.'));
    el.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;

  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  const softStart = Math.max(0, threshold - 38);

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a === 0) continue;

    // Luminance + low-saturation check so colored ink/stamps stay crisp
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;

    if (sat < 0.22 && lum >= threshold) {
      data[i + 3] = 0;
    } else if (sat < 0.22 && lum > softStart) {
      const ratio = 1 - (lum - softStart) / Math.max(1, threshold - softStart);
      data[i + 3] = Math.round(a * Math.max(0, Math.min(1, ratio)));
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

export async function fileToDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Gagal membaca berkas gambar.'));
    };
    reader.onerror = () => reject(new Error('Gagal membaca berkas gambar.'));
    reader.readAsDataURL(file);
  });
}

async function dataUrlToPngBytes(dataUrl: string): Promise<Uint8Array> {
  if (dataUrl.startsWith('data:image/png')) {
    const res = await fetch(dataUrl);
    return new Uint8Array(await res.arrayBuffer());
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Gagal memproses gambar tanda tangan.'));
    el.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas konversi gambar gagal.');
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Konversi PNG gagal.'))), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}

function mapNormalizedBoxToPdf(
  box: { x: number; y: number; width: number; height: number },
  rotationAngle: number,
  nx: number,
  ny: number,
  nw: number,
  nh: number
) {
  const angle = ((rotationAngle % 360) + 360) % 360;
  if (angle === 90) {
    return {
      x: box.x + (ny + nh) * box.width,
      y: box.y + nx * box.height,
      width: nw * box.height,
      height: nh * box.width,
      rotate: degrees(90),
    };
  }
  if (angle === 180) {
    return {
      x: box.x + (1 - nx) * box.width,
      y: box.y + (ny + nh) * box.height,
      width: nw * box.width,
      height: nh * box.height,
      rotate: degrees(180),
    };
  }
  if (angle === 270) {
    return {
      x: box.x + (1 - ny - nh) * box.width,
      y: box.y + (1 - nx) * box.height,
      width: nw * box.height,
      height: nh * box.width,
      rotate: degrees(-90),
    };
  }
  return {
    x: box.x + nx * box.width,
    y: box.y + (1 - ny - nh) * box.height,
    width: nw * box.width,
    height: nh * box.height,
    rotate: degrees(0),
  };
}

export async function applySignatureEditsToPdf(
  bytes: Uint8Array,
  overlays: PdfOverlayItem[]
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const totalPages = doc.getPageCount();
  const imageCache = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();

  // Draw whiteouts first so signatures always layer cleanly above them
  const ordered = [
    ...overlays.filter((item) => item.type === 'whiteout'),
    ...overlays.filter((item) => item.type === 'signature'),
  ];

  for (const item of ordered) {
    if (item.pageNumber < 1 || item.pageNumber > totalPages) continue;
    const page = doc.getPage(item.pageNumber - 1);
    const cropBox = page.getCropBox();
    const rotation = page.getRotation().angle;
    const mapped = mapNormalizedBoxToPdf(
      cropBox,
      rotation,
      item.x,
      item.y,
      item.width,
      item.height
    );

    if (item.type === 'whiteout') {
      page.drawRectangle({
        x: mapped.x,
        y: mapped.y,
        width: mapped.width,
        height: mapped.height,
        rotate: mapped.rotate,
        color: hexToRgbColor(item.fillColor || '#FFFFFF'),
        opacity: item.opacity ?? 1,
        borderWidth: 0,
      });
    } else if (item.imageDataUrl) {
      let embedded = imageCache.get(item.imageDataUrl);
      if (!embedded) {
        const pngBytes = await dataUrlToPngBytes(item.imageDataUrl);
        embedded = await doc.embedPng(pngBytes);
        imageCache.set(item.imageDataUrl, embedded);
      }
      page.drawImage(embedded, {
        x: mapped.x,
        y: mapped.y,
        width: mapped.width,
        height: mapped.height,
        rotate: mapped.rotate,
        opacity: item.opacity ?? 1,
      });
    }
  }

  return doc.save();
}
