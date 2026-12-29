import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'pdf-lib';

export interface AnalyzedPdfImage {
  refKey: string;
  objectNumber: number;
  generationNumber: number;
  width: number;
  height: number;
  byteSize: number; // compressed size inside PDF
  sharePercent: number; // % of total PDF file size
  filter: string; // e.g. 'DCTDecode', 'FlateDecode', etc.
  colorSpace: string; // 'RGB' | 'Gray' | 'CMYK' | 'Indexed' | 'Lainnya'
  bitsPerComponent: number;
  pages: number[]; // 1-indexed pages referencing this image
  hasAlphaMask: boolean;
  canCompressInPlace: boolean;
  unsupportedReason?: string;
  previewUrl: string | null;
}

export interface PdfImageAnalysisResult {
  totalPdfBytes: number;
  totalImageBytes: number;
  imageSharePercent: number;
  otherBytes: number;
  images: AnalyzedPdfImage[];
}

export interface SelectiveCompressOptions {
  selectedRefKeys: string[];
  maxDimension: number; // 0 = keep original dimensions
  jpegQuality: number; // 0.2 .. 0.95
  grayscale?: boolean;
  onProgress?: (current: number, total: number) => void;
}

export interface SelectiveCompressResult {
  bytes: Uint8Array;
  compressedCount: number;
  skippedCount: number;
  bytesSaved: number;
  perImageResults: Record<string, { before: number; after: number; compressed: boolean }>;
}

function getFilterName(dict: PDFDict, context: PDFDocument['context']): string {
  const filterObj = dict.get(PDFName.of('Filter'));
  if (!filterObj) return 'Raw';
  const resolved = context.lookup(filterObj);
  if (resolved instanceof PDFName) return resolved.decodeText();
  if (resolved instanceof PDFArray && resolved.size() > 0) {
    const names: string[] = [];
    for (let i = 0; i < resolved.size(); i++) {
      const item = context.lookup(resolved.get(i));
      if (item instanceof PDFName) names.push(item.decodeText());
    }
    return names.join(' + ') || 'Raw';
  }
  return 'Lainnya';
}

function getNumeric(dict: PDFDict, key: string, context: PDFDocument['context']): number {
  const val = context.lookup(dict.get(PDFName.of(key)));
  if (val instanceof PDFNumber) return val.asNumber();
  return 0;
}

function detectColorSpace(
  dict: PDFDict,
  context: PDFDocument['context']
): { label: string; channels: number } {
  const cs = context.lookup(dict.get(PDFName.of('ColorSpace')));
  if (!cs) return { label: 'RGB', channels: 3 };

  if (cs instanceof PDFName) {
    const name = cs.decodeText();
    if (name === 'DeviceGray') return { label: 'Gray', channels: 1 };
    if (name === 'DeviceCMYK') return { label: 'CMYK', channels: 4 };
    return { label: 'RGB', channels: 3 };
  }

  if (cs instanceof PDFArray && cs.size() > 0) {
    const first = context.lookup(cs.get(0));
    const name = first instanceof PDFName ? first.decodeText() : '';
    if (name === 'ICCBased' && cs.size() > 1) {
      const profile = context.lookup(cs.get(1));
      if (profile instanceof PDFStream) {
        const n = getNumeric(profile.dict, 'N', context);
        if (n === 1) return { label: 'Gray', channels: 1 };
        if (n === 4) return { label: 'CMYK', channels: 4 };
        if (n === 3) return { label: 'RGB', channels: 3 };
      }
      return { label: 'ICCBased', channels: 3 };
    }
    if (name === 'Indexed') return { label: 'Indexed', channels: 1 };
    if (name === 'Separation' || name === 'DeviceN') return { label: name, channels: 0 };
    if (name === 'CalGray') return { label: 'Gray', channels: 1 };
    if (name === 'CalRGB' || name === 'Lab') return { label: 'RGB', channels: 3 };
  }

  return { label: 'Lainnya', channels: 0 };
}

function getDecodePredictor(
  dict: PDFDict,
  context: PDFDocument['context']
): { predictor: number; columns: number; colors: number; bpc: number } {
  const dpObj = context.lookup(dict.get(PDFName.of('DecodeParms')));
  const dp =
    dpObj instanceof PDFDict
      ? dpObj
      : dpObj instanceof PDFArray && dpObj.size() > 0
        ? context.lookup(dpObj.get(0))
        : null;
  if (!(dp instanceof PDFDict)) {
    return { predictor: 1, columns: 0, colors: 0, bpc: 8 };
  }
  return {
    predictor: getNumeric(dp, 'Predictor', context) || 1,
    columns: getNumeric(dp, 'Columns', context) || 0,
    colors: getNumeric(dp, 'Colors', context) || 0,
    bpc: getNumeric(dp, 'BitsPerComponent', context) || 8,
  };
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngRows(
  raw: Uint8Array,
  width: number,
  height: number,
  channels: number
): Uint8Array | null {
  const rowBytes = width * channels;
  const stride = rowBytes + 1;
  if (raw.length < stride * height) return null;
  const out = new Uint8Array(rowBytes * height);

  for (let y = 0; y < height; y++) {
    const filterType = raw[y * stride];
    const srcOffset = y * stride + 1;
    const dstOffset = y * rowBytes;
    const prevOffset = (y - 1) * rowBytes;

    for (let x = 0; x < rowBytes; x++) {
      const val = raw[srcOffset + x];
      const left = x >= channels ? out[dstOffset + x - channels] : 0;
      const up = y > 0 ? out[prevOffset + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[prevOffset + x - channels] : 0;

      let recon = val;
      if (filterType === 1) recon = (val + left) & 0xff;
      else if (filterType === 2) recon = (val + up) & 0xff;
      else if (filterType === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff;

      out[dstOffset + x] = recon;
    }
  }
  return out;
}

async function inflateZlibBytes(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser tidak mendukung DecompressionStream.');
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

async function decodeRawStreamToCanvas(
  stream: PDFRawStream,
  width: number,
  height: number,
  filter: string,
  channels: number,
  bpc: number,
  context: PDFDocument['context']
): Promise<HTMLCanvasElement | null> {
  if (width <= 0 || height <= 0) return null;

  // Case 1: JPEG (DCTDecode) — fastest & most common in PDFs
  if (filter === 'DCTDecode') {
    const copy = new Uint8Array(stream.contents.byteLength);
    copy.set(stream.contents);
    const blob = new Blob([copy], { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('JPEG decode failed'));
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || width;
      canvas.height = img.naturalHeight || height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      return canvas;
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Case 2: Lossless FlateDecode raw RGB / Grayscale (8-bit)
  if (filter === 'FlateDecode' && bpc === 8 && (channels === 3 || channels === 1)) {
    try {
      const inflated = await inflateZlibBytes(stream.contents);
      const dp = getDecodePredictor(stream.dict, context);
      let pixels: Uint8Array | null = inflated;

      if (dp.predictor >= 10 && dp.predictor <= 15) {
        const cols = dp.columns || width;
        const ch = dp.colors || channels;
        pixels = unfilterPngRows(inflated, cols, height, ch);
      }

      if (!pixels || pixels.length < width * height * channels) {
        return null;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      const imgData = ctx.createImageData(width, height);
      const dst = imgData.data;
      const count = width * height;

      if (channels === 3) {
        for (let i = 0; i < count; i++) {
          const s = i * 3;
          const d = i * 4;
          dst[d] = pixels[s];
          dst[d + 1] = pixels[s + 1];
          dst[d + 2] = pixels[s + 2];
          dst[d + 3] = 255;
        }
      } else {
        for (let i = 0; i < count; i++) {
          const g = pixels[i];
          const d = i * 4;
          dst[d] = g;
          dst[d + 1] = g;
          dst[d + 2] = g;
          dst[d + 3] = 255;
        }
      }

      ctx.putImageData(imgData, 0, 0);
      return canvas;
    } catch {
      return null;
    }
  }

  return null;
}

async function createThumbnailFromCanvas(canvas: HTMLCanvasElement, maxSide = 140): Promise<string> {
  const ratio = canvas.width / Math.max(1, canvas.height);
  let tw = canvas.width;
  let th = canvas.height;
  if (tw > maxSide || th > maxSide) {
    if (ratio >= 1) {
      tw = maxSide;
      th = Math.max(1, Math.round(maxSide / ratio));
    } else {
      th = maxSide;
      tw = Math.max(1, Math.round(maxSide * ratio));
    }
  }
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const ctx = thumbCanvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, tw, th);
  ctx.drawImage(canvas, 0, 0, tw, th);
  return thumbCanvas.toDataURL('image/jpeg', 0.72);
}

/**
 * Walks page resources (including nested Form XObjects) to map each Image XObject ref
 * to the 1-indexed page numbers where it appears.
 */
function buildImagePageMap(pdfDoc: PDFDocument): Map<string, Set<number>> {
  const context = pdfDoc.context;
  const map = new Map<string, Set<number>>();
  const pages = pdfDoc.getPages();

  const walkResources = (
    resourcesObj: unknown,
    pageNumber: number,
    visitedForms: Set<string>
  ) => {
    const resources = context.lookup(resourcesObj as PDFRef);
    if (!(resources instanceof PDFDict)) return;

    const xObjects = context.lookup(resources.get(PDFName.of('XObject')));
    if (!(xObjects instanceof PDFDict)) return;

    for (const [, val] of xObjects.entries()) {
      const refKey = val instanceof PDFRef ? val.toString() : null;
      const obj = context.lookup(val);
      if (!(obj instanceof PDFStream)) continue;

      const subtype = context.lookup(obj.dict.get(PDFName.of('Subtype')));
      if (!(subtype instanceof PDFName)) continue;
      const subtypeName = subtype.decodeText();

      if (subtypeName === 'Image' && refKey) {
        let set = map.get(refKey);
        if (!set) {
          set = new Set<number>();
          map.set(refKey, set);
        }
        set.add(pageNumber);
      } else if (subtypeName === 'Form' && refKey && !visitedForms.has(refKey)) {
        visitedForms.add(refKey);
        walkResources(obj.dict.get(PDFName.of('Resources')), pageNumber, visitedForms);
      }
    }
  };

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const visitedForms = new Set<string>();
    walkResources(page.node.get(PDFName.of('Resources')), i + 1, visitedForms);
  }

  return map;
}

export async function analyzePdfImages(bytes: Uint8Array): Promise<PdfImageAnalysisResult> {
  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const context = pdfDoc.context;
  const pageMap = buildImagePageMap(pdfDoc);
  const totalPdfBytes = bytes.byteLength;

  const images: AnalyzedPdfImage[] = [];
  let totalImageBytes = 0;

  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const subtype = context.lookup(obj.dict.get(PDFName.of('Subtype')));
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Image') continue;

    // Skip pure stencil masks
    const isImageMask = obj.dict.get(PDFName.of('ImageMask'));
    if (isImageMask && isImageMask.toString() === 'true') continue;

    const width = getNumeric(obj.dict, 'Width', context);
    const height = getNumeric(obj.dict, 'Height', context);
    const bpc = getNumeric(obj.dict, 'BitsPerComponent', context) || 8;
    const filter = getFilterName(obj.dict, context);
    const { label: colorSpace, channels } = detectColorSpace(obj.dict, context);
    const hasAlphaMask = Boolean(obj.dict.get(PDFName.of('SMask')) || obj.dict.get(PDFName.of('Mask')));
    const byteSize = obj.contents.byteLength;
    totalImageBytes += byteSize;

    const refKey = ref.toString();
    const pages = Array.from(pageMap.get(refKey) ?? []).sort((a, b) => a - b);

    let canCompressInPlace = true;
    let unsupportedReason: string | undefined;

    if (hasAlphaMask) {
      canCompressInPlace = false;
      unsupportedReason = 'Memiliki transparansi';
    } else if (filter === 'DCTDecode') {
      if (channels === 4) {
        canCompressInPlace = false;
        unsupportedReason = 'Format CMYK';
      }
    } else if (filter === 'FlateDecode') {
      if (bpc !== 8 || (channels !== 3 && channels !== 1)) {
        canCompressInPlace = false;
        unsupportedReason = `Format ${colorSpace} ${bpc}-bit`;
      }
    } else {
      canCompressInPlace = false;
      unsupportedReason = `Encoding ${filter}`;
    }

    // Generate preview thumbnail (only decode JPEG/Flate streams up to reasonable pixel count)
    let previewUrl: string | null = null;
    if (byteSize >= 4096 && width * height <= 60_000_000) {
      if (filter === 'DCTDecode' && channels !== 4) {
        const copy = new Uint8Array(obj.contents.byteLength);
        copy.set(obj.contents);
        const blob = new Blob([copy], { type: 'image/jpeg' });
        previewUrl = URL.createObjectURL(blob);
      } else if (filter === 'FlateDecode' && bpc === 8 && (channels === 3 || channels === 1)) {
        const decoded = await decodeRawStreamToCanvas(
          obj,
          width,
          height,
          filter,
          channels,
          bpc,
          context
        );
        if (decoded) {
          previewUrl = await createThumbnailFromCanvas(decoded, 160);
        }
      }
    }

    images.push({
      refKey,
      objectNumber: ref.objectNumber,
      generationNumber: ref.generationNumber,
      width,
      height,
      byteSize,
      sharePercent: totalPdfBytes > 0 ? Math.min(100, (byteSize / totalPdfBytes) * 100) : 0,
      filter,
      colorSpace,
      bitsPerComponent: bpc,
      pages,
      hasAlphaMask,
      canCompressInPlace,
      unsupportedReason,
      previewUrl,
    });
  }

  images.sort((a, b) => b.byteSize - a.byteSize);

  return {
    totalPdfBytes,
    totalImageBytes,
    imageSharePercent:
      totalPdfBytes > 0 ? Math.min(100, (totalImageBytes / totalPdfBytes) * 100) : 0,
    otherBytes: Math.max(0, totalPdfBytes - totalImageBytes),
    images,
  };
}

export async function compressSelectedPdfImages(
  bytes: Uint8Array,
  options: SelectiveCompressOptions
): Promise<SelectiveCompressResult> {
  const { selectedRefKeys, maxDimension, jpegQuality, grayscale = false, onProgress } = options;
  const targetSet = new Set(selectedRefKeys);

  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const context = pdfDoc.context;

  const perImageResults: Record<string, { before: number; after: number; compressed: boolean }> = {};
  let compressedCount = 0;
  let skippedCount = 0;
  let bytesSaved = 0;

  const targets: Array<{ ref: PDFRef; stream: PDFRawStream }> = [];
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (targetSet.has(ref.toString()) && obj instanceof PDFRawStream) {
      targets.push({ ref, stream: obj });
    }
  }

  for (let i = 0; i < targets.length; i++) {
    const { ref, stream } = targets[i];
    const refKey = ref.toString();
    const beforeSize = stream.contents.byteLength;

    const width = getNumeric(stream.dict, 'Width', context);
    const height = getNumeric(stream.dict, 'Height', context);
    const bpc = getNumeric(stream.dict, 'BitsPerComponent', context) || 8;
    const filter = getFilterName(stream.dict, context);
    const { channels } = detectColorSpace(stream.dict, context);

    const sourceCanvas = await decodeRawStreamToCanvas(
      stream,
      width,
      height,
      filter,
      channels,
      bpc,
      context
    );

    if (!sourceCanvas) {
      perImageResults[refKey] = { before: beforeSize, after: beforeSize, compressed: false };
      skippedCount++;
      onProgress?.(i + 1, targets.length);
      continue;
    }

    // Resize smoothly while preserving exact aspect ratio if larger than maxDimension
    let outW = sourceCanvas.width;
    let outH = sourceCanvas.height;
    if (maxDimension > 0 && (outW > maxDimension || outH > maxDimension)) {
      if (outW >= outH) {
        outH = Math.max(1, Math.round((outH * maxDimension) / outW));
        outW = maxDimension;
      } else {
        outW = Math.max(1, Math.round((outW * maxDimension) / outH));
        outH = maxDimension;
      }
    }

    const workCanvas = document.createElement('canvas');
    workCanvas.width = outW;
    workCanvas.height = outH;
    const ctx = workCanvas.getContext('2d');
    if (!ctx) {
      perImageResults[refKey] = { before: beforeSize, after: beforeSize, compressed: false };
      skippedCount++;
      onProgress?.(i + 1, targets.length);
      continue;
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(sourceCanvas, 0, 0, outW, outH);

    if (grayscale) {
      const imgData = ctx.getImageData(0, 0, outW, outH);
      const data = imgData.data;
      for (let p = 0; p < data.length; p += 4) {
        const lum = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
        data[p] = lum;
        data[p + 1] = lum;
        data[p + 2] = lum;
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const jpegBlob = await new Promise<Blob | null>((resolve) =>
      workCanvas.toBlob((b) => resolve(b), 'image/jpeg', jpegQuality)
    );

    if (!jpegBlob) {
      perImageResults[refKey] = { before: beforeSize, after: beforeSize, compressed: false };
      skippedCount++;
      onProgress?.(i + 1, targets.length);
      continue;
    }

    const newJpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());

    // Only replace if genuinely smaller than original embedded stream
    if (newJpegBytes.byteLength < beforeSize) {
      const newDict = context.obj({
        Type: 'XObject',
        Subtype: 'Image',
        Width: outW,
        Height: outH,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
        Filter: 'DCTDecode',
        Length: newJpegBytes.byteLength,
      });

      const replacementStream = PDFRawStream.of(newDict, newJpegBytes);
      context.assign(ref, replacementStream);

      compressedCount++;
      bytesSaved += beforeSize - newJpegBytes.byteLength;
      perImageResults[refKey] = {
        before: beforeSize,
        after: newJpegBytes.byteLength,
        compressed: true,
      };
    } else {
      skippedCount++;
      perImageResults[refKey] = { before: beforeSize, after: beforeSize, compressed: false };
    }

    onProgress?.(i + 1, targets.length);
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true });
  return {
    bytes: outBytes,
    compressedCount,
    skippedCount,
    bytesSaved,
    perImageResults,
  };
}

export interface SelectiveSizeEstimate {
  currentPdfBytes: number;
  estimatedPdfBytes: number;
  estimatedSavedBytes: number;
  estimatedSavedPercent: number;
  estimatedSelectedAfterBytes: number;
}

/**
 * Estimates total PDF file size after compressing selected images by actually
 * re-encoding the selected (or largest representative) image streams in-browser.
 */
export async function estimateSelectedPdfImages(
  bytes: Uint8Array,
  analysis: PdfImageAnalysisResult,
  options: {
    selectedRefKeys: string[];
    maxDimension: number;
    jpegQuality: number;
    grayscale: boolean;
  },
  canvasCache?: Map<string, HTMLCanvasElement>
): Promise<SelectiveSizeEstimate> {
  const { selectedRefKeys, maxDimension, jpegQuality, grayscale } = options;
  const currentPdfBytes = analysis.totalPdfBytes;

  if (selectedRefKeys.length === 0) {
    return {
      currentPdfBytes,
      estimatedPdfBytes: currentPdfBytes,
      estimatedSavedBytes: 0,
      estimatedSavedPercent: 0,
      estimatedSelectedAfterBytes: 0,
    };
  }

  const targetSet = new Set(selectedRefKeys);
  const selectedImages = analysis.images
    .filter((img) => targetSet.has(img.refKey) && img.canCompressInPlace)
    .sort((a, b) => b.byteSize - a.byteSize);

  if (selectedImages.length === 0) {
    return {
      currentPdfBytes,
      estimatedPdfBytes: currentPdfBytes,
      estimatedSavedBytes: 0,
      estimatedSavedPercent: 0,
      estimatedSelectedAfterBytes: 0,
    };
  }

  // Only load PDF if we actually need to decode uncached images
  const needsLoad = selectedImages.some((img) => !canvasCache?.has(img.refKey));
  let pdfDoc: PDFDocument | null = null;
  let streamByRef: Map<string, PDFRawStream> | null = null;

  if (needsLoad) {
    pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    streamByRef = new Map();
    for (const [ref, obj] of pdfDoc.context.enumerateIndirectObjects()) {
      const key = ref.toString();
      if (targetSet.has(key) && obj instanceof PDFRawStream) {
        streamByRef.set(key, obj);
      }
    }
  }

  // Probe up to the 8 heaviest selected images to keep slider feedback fast
  const probeImages = selectedImages.slice(0, 8);
  let probeBefore = 0;
  let probeAfter = 0;
  const totalSelectedBefore = selectedImages.reduce((sum, img) => sum + img.byteSize, 0);

  for (const img of probeImages) {
    probeBefore += img.byteSize;
    let sourceCanvas = canvasCache?.get(img.refKey) ?? null;

    if (!sourceCanvas && pdfDoc && streamByRef) {
      const stream = streamByRef.get(img.refKey);
      if (stream) {
        const context = pdfDoc.context;
        const width = getNumeric(stream.dict, 'Width', context);
        const height = getNumeric(stream.dict, 'Height', context);
        const bpc = getNumeric(stream.dict, 'BitsPerComponent', context) || 8;
        const filter = getFilterName(stream.dict, context);
        const { channels } = detectColorSpace(stream.dict, context);
        sourceCanvas = await decodeRawStreamToCanvas(
          stream,
          width,
          height,
          filter,
          channels,
          bpc,
          context
        );
        if (sourceCanvas && canvasCache) {
          canvasCache.set(img.refKey, sourceCanvas);
        }
      }
    }

    if (!sourceCanvas) {
      probeAfter += img.byteSize;
      continue;
    }

    let outW = sourceCanvas.width;
    let outH = sourceCanvas.height;
    if (maxDimension > 0 && (outW > maxDimension || outH > maxDimension)) {
      if (outW >= outH) {
        outH = Math.max(1, Math.round((outH * maxDimension) / outW));
        outW = maxDimension;
      } else {
        outW = Math.max(1, Math.round((outW * maxDimension) / outH));
        outH = maxDimension;
      }
    }

    const workCanvas = document.createElement('canvas');
    workCanvas.width = outW;
    workCanvas.height = outH;
    const ctx = workCanvas.getContext('2d');
    if (!ctx) {
      probeAfter += img.byteSize;
      continue;
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(sourceCanvas, 0, 0, outW, outH);

    if (grayscale) {
      const imgData = ctx.getImageData(0, 0, outW, outH);
      const data = imgData.data;
      for (let p = 0; p < data.length; p += 4) {
        const lum = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
        data[p] = lum;
        data[p + 1] = lum;
        data[p + 2] = lum;
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      workCanvas.toBlob((b) => resolve(b), 'image/jpeg', jpegQuality)
    );

    const newSize = blob ? blob.size : img.byteSize;
    probeAfter += Math.min(img.byteSize, newSize);
  }

  let estimatedSelectedAfterBytes = probeAfter;
  if (selectedImages.length > probeImages.length && probeBefore > 0) {
    const ratio = probeAfter / probeBefore;
    const remainingBefore = totalSelectedBefore - probeBefore;
    estimatedSelectedAfterBytes = Math.round(probeAfter + remainingBefore * ratio);
  }

  const estimatedSavedBytes = Math.max(0, totalSelectedBefore - estimatedSelectedAfterBytes);
  const estimatedPdfBytes = Math.max(1, currentPdfBytes - estimatedSavedBytes);
  const estimatedSavedPercent =
    currentPdfBytes > 0 ? Math.round((estimatedSavedBytes / currentPdfBytes) * 100) : 0;

  return {
    currentPdfBytes,
    estimatedPdfBytes,
    estimatedSavedBytes,
    estimatedSavedPercent,
    estimatedSelectedAfterBytes,
  };
}

export interface SmartTargetCompressResult {
  bytes: Uint8Array;
  reachedTarget: boolean;
  compressedCount: number;
  bytesSaved: number;
  usedMaxDimension: number;
  usedQuality: number;
  perImageResults: Record<string, { before: number; after: number; compressed: boolean }>;
  cannotFitReason?: string;
}

const SMART_IMAGE_LADDER: ReadonlyArray<{ maxDimension: number; quality: number }> = [
  { maxDimension: 2000, quality: 0.82 },
  { maxDimension: 1800, quality: 0.76 },
  { maxDimension: 1600, quality: 0.7 },
  { maxDimension: 1400, quality: 0.65 },
  { maxDimension: 1200, quality: 0.6 },
  { maxDimension: 1100, quality: 0.55 },
  { maxDimension: 1000, quality: 0.5 },
  { maxDimension: 900, quality: 0.45 },
  { maxDimension: 800, quality: 0.4 },
  { maxDimension: 700, quality: 0.35 },
  { maxDimension: 600, quality: 0.3 },
  { maxDimension: 520, quality: 0.26 },
];

/**
 * Compresses ONLY heavy embedded images inside a PDF to hit targetBytes while
 * preserving 100% of vector text, fonts, tables, links, and tiny icons/stamps.
 */
export async function compressPdfImagesToTargetSize(
  bytes: Uint8Array,
  analysis: PdfImageAnalysisResult,
  targetBytes: number,
  options: {
    grayscale?: boolean;
    onProgress?: (text: string) => void;
    canvasCache?: Map<string, HTMLCanvasElement>;
  } = {}
): Promise<SmartTargetCompressResult> {
  const { grayscale = false, onProgress, canvasCache } = options;

  // Leave tiny icons/stamps (< 15 KB) untouched so signatures & logos stay crisp
  const eligible = analysis.images
    .filter((img) => img.canCompressInPlace && img.byteSize >= 15 * 1024)
    .sort((a, b) => b.byteSize - a.byteSize);

  if (eligible.length === 0) {
    return {
      bytes,
      reachedTarget: bytes.byteLength <= targetBytes,
      compressedCount: 0,
      bytesSaved: 0,
      usedMaxDimension: 0,
      usedQuality: 1,
      perImageResults: {},
      cannotFitReason:
        'Tidak ada gambar besar yang dapat dikompres secara langsung. Gunakan mode Seluruh Halaman atau pecah halaman lewat Ekstrak PDF.',
    };
  }

  const eligibleKeys = eligible.map((img) => img.refKey);
  const eligibleTotalBytes = eligible.reduce((s, i) => s + i.byteSize, 0);
  const fixedBytes = Math.max(0, analysis.totalPdfBytes - eligibleTotalBytes);

  if (bytes.byteLength <= targetBytes) {
    return {
      bytes,
      reachedTarget: true,
      compressedCount: 0,
      bytesSaved: 0,
      usedMaxDimension: 0,
      usedQuality: 1,
      perImageResults: {},
    };
  }

  onProgress?.('Mencari kualitas tertinggi yang muat...');

  // Binary search the highest-quality ladder step that fits targetBytes (with 3% safety margin)
  const budgetTarget = targetBytes * 0.97;
  let low = 0;
  let high = SMART_IMAGE_LADDER.length - 1;
  let chosenIdx = high;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const step = SMART_IMAGE_LADDER[mid];
    const est = await estimateSelectedPdfImages(
      bytes,
      analysis,
      {
        selectedRefKeys: eligibleKeys,
        maxDimension: step.maxDimension,
        jpegQuality: step.quality,
        grayscale,
      },
      canvasCache
    );
    if (est.estimatedPdfBytes <= budgetTarget) {
      chosenIdx = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  // Build actual PDF & step down up to 3 times if slightly over targetBytes
  let bestResult: SelectiveCompressResult | null = null;
  let bestStep = SMART_IMAGE_LADDER[chosenIdx];
  let idx = chosenIdx;
  let attempts = 0;

  while (idx < SMART_IMAGE_LADDER.length && attempts < 4) {
    attempts++;
    const step = SMART_IMAGE_LADDER[idx];
    const res = await compressSelectedPdfImages(bytes, {
      selectedRefKeys: eligibleKeys,
      maxDimension: step.maxDimension,
      jpegQuality: step.quality,
      grayscale,
      onProgress: (curr, tot) =>
        onProgress?.(
          attempts === 1
            ? `Mengompres gambar ${curr}/${tot}...`
            : `Menyesuaikan target (${curr}/${tot})...`
        ),
    });

    if (!bestResult || res.bytes.byteLength < bestResult.bytes.byteLength) {
      bestResult = res;
      bestStep = step;
    }

    if (res.bytes.byteLength <= targetBytes) {
      return {
        bytes: res.bytes,
        reachedTarget: true,
        compressedCount: res.compressedCount,
        bytesSaved: res.bytesSaved,
        usedMaxDimension: step.maxDimension,
        usedQuality: step.quality,
        perImageResults: res.perImageResults,
      };
    }

    const ratio = res.bytes.byteLength / Math.max(1, targetBytes);
    idx += ratio > 1.4 ? 2 : 1;
  }

  if (!bestResult) {
    throw new Error('Gagal menghasilkan PDF hasil kompresi.');
  }

  const cannotFitReason =
    fixedBytes >= targetBytes
      ? `Ukuran bagian non-gambar (teks/font/vektor/gambar bertanda khusus) sudah mencapai sekitar ${(
          fixedBytes /
          (1024 * 1024)
        ).toFixed(2)} MB sehingga tidak bisa turun di bawah target tanpa memproses seluruh halaman.`
      : undefined;

  return {
    bytes: bestResult.bytes,
    reachedTarget: bestResult.bytes.byteLength <= targetBytes,
    compressedCount: bestResult.compressedCount,
    bytesSaved: bestResult.bytesSaved,
    usedMaxDimension: bestStep.maxDimension,
    usedQuality: bestStep.quality,
    perImageResults: bestResult.perImageResults,
    cannotFitReason,
  };
}

export function revokeAnalyzedImagePreviews(images: AnalyzedPdfImage[]): void {
  for (const img of images) {
    if (img.previewUrl && img.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(img.previewUrl);
    }
  }
}
