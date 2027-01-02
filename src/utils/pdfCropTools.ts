import { PDFDocument, PDFName } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';

/**
 * Normalized crop rectangle relative to the upright rendered page (0..1),
 * with origin at the top-left corner.
 */
export interface NormalizedCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PdfPageDimensionsMm {
  widthMm: number;
  heightMm: number;
  widthPt: number;
  heightPt: number;
  rotation: number;
}

export interface LosslessCropOptions {
  /** Normalized upright crop rectangle (0..1) */
  cropRect: NormalizedCropRect;
  /** 1-indexed page numbers to crop */
  pageNumbers: number[];
  /** When true, also updates MediaBox to match the cropped area permanently */
  updateMediaBox?: boolean;
}

export const POINTS_PER_MM = 72 / 25.4;

export const FULL_CROP_RECT: NormalizedCropRect = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
};

const MIN_CROP_SIZE = 0.03;

export function clampCropRect(rect: NormalizedCropRect): NormalizedCropRect {
  const width = Math.max(MIN_CROP_SIZE, Math.min(1, rect.width));
  const height = Math.max(MIN_CROP_SIZE, Math.min(1, rect.height));
  const x = Math.max(0, Math.min(1 - width, rect.x));
  const y = Math.max(0, Math.min(1 - height, rect.y));
  return { x, y, width, height };
}

export function cropRectToMargins(rect: NormalizedCropRect): CropMargins {
  const c = clampCropRect(rect);
  return {
    top: Math.max(0, c.y),
    left: Math.max(0, c.x),
    right: Math.max(0, 1 - (c.x + c.width)),
    bottom: Math.max(0, 1 - (c.y + c.height)),
  };
}

export function marginsToCropRect(margins: CropMargins): NormalizedCropRect {
  const left = Math.max(0, Math.min(0.95, margins.left));
  const top = Math.max(0, Math.min(0.95, margins.top));
  const right = Math.max(0, Math.min(0.95 - left, margins.right));
  const bottom = Math.max(0, Math.min(0.95 - top, margins.bottom));
  return clampCropRect({
    x: left,
    y: top,
    width: Math.max(MIN_CROP_SIZE, 1 - left - right),
    height: Math.max(MIN_CROP_SIZE, 1 - top - bottom),
  });
}

export function isFullCropRect(rect: NormalizedCropRect): boolean {
  return (
    rect.x <= 0.001 &&
    rect.y <= 0.001 &&
    rect.width >= 0.998 &&
    rect.height >= 0.998
  );
}

/**
 * Returns upright visible dimensions (in pt and mm) for a given PDF page via pdf.js.
 */
export async function getPdfPageDimensionsMm(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<PdfPageDimensionsMm> {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  return {
    widthPt: viewport.width,
    heightPt: viewport.height,
    widthMm: viewport.width / POINTS_PER_MM,
    heightMm: viewport.height / POINTS_PER_MM,
    rotation: ((page.rotate % 360) + 360) % 360,
  };
}

/**
 * Converts normalized upright crop margins (origin top-left) into unrotated
 * PDF user-space box coordinates respecting /Rotate (0, 90, 180, 270 CW).
 */
function mapUprightCropToPdfBox(
  baseBox: { x: number; y: number; width: number; height: number },
  rotationAngle: number,
  margins: CropMargins
): { x: number; y: number; width: number; height: number } {
  const { top, right, bottom, left } = margins;
  const angle = ((rotationAngle % 360) + 360) % 360;

  let x: number;
  let y: number;
  let width: number;
  let height: number;

  if (angle === 90) {
    // 90° CW: visual top-to-bottom = unrotated left-to-right (+x),
    // visual left-to-right = unrotated bottom-to-top (+y)
    x = baseBox.x + top * baseBox.width;
    width = (1 - top - bottom) * baseBox.width;
    y = baseBox.y + left * baseBox.height;
    height = (1 - left - right) * baseBox.height;
  } else if (angle === 180) {
    x = baseBox.x + right * baseBox.width;
    width = (1 - left - right) * baseBox.width;
    y = baseBox.y + top * baseBox.height;
    height = (1 - top - bottom) * baseBox.height;
  } else if (angle === 270) {
    // 270° CW (90° CCW): visual top-to-bottom = unrotated right-to-left (-x),
    // visual left-to-right = unrotated top-to-bottom (-y)
    x = baseBox.x + bottom * baseBox.width;
    width = (1 - top - bottom) * baseBox.width;
    y = baseBox.y + right * baseBox.height;
    height = (1 - left - right) * baseBox.height;
  } else {
    // 0° upright PDF space (origin bottom-left)
    x = baseBox.x + left * baseBox.width;
    width = (1 - left - right) * baseBox.width;
    y = baseBox.y + bottom * baseBox.height;
    height = (1 - top - bottom) * baseBox.height;
  }

  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.max(1, Math.round(width * 100) / 100),
    height: Math.max(1, Math.round(height * 100) / 100),
  };
}

/**
 * Losslessly crops selected PDF pages purely by updating PDF page boxes
 * (/CropBox and matching /TrimBox, /BleedBox, /ArtBox — and optionally /MediaBox).
 * Zero rasterization or recompression: all vector text, fonts, lines, and
 * embedded images remain untouched at 100% original quality.
 */
export async function cropPdfLossless(
  originalBytes: Uint8Array,
  options: LosslessCropOptions
): Promise<Uint8Array> {
  const { cropRect, pageNumbers, updateMediaBox = false } = options;
  const srcDoc = await PDFDocument.load(originalBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const margins = cropRectToMargins(clampCropRect(cropRect));

  const validTargets = new Set(
    pageNumbers.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalPages)
  );
  if (validTargets.size === 0) {
    throw new Error('Tidak ada halaman valid yang dipilih untuk dipotong.');
  }

  for (const pageNum of validTargets) {
    const page = srcDoc.getPage(pageNum - 1);
    const hasCrop = page.node.has(PDFName.of('CropBox'));
    const baseBox = hasCrop ? page.getCropBox() : page.getMediaBox();
    const rotation = page.getRotation().angle;
    const nextBox = mapUprightCropToPdfBox(baseBox, rotation, margins);

    page.setCropBox(nextBox.x, nextBox.y, nextBox.width, nextBox.height);

    // Keep auxiliary boxes aligned so Acrobat, Foxit, Chrome, and print drivers agree
    if (page.node.has(PDFName.of('TrimBox'))) {
      page.setTrimBox(nextBox.x, nextBox.y, nextBox.width, nextBox.height);
    }
    if (page.node.has(PDFName.of('BleedBox'))) {
      page.setBleedBox(nextBox.x, nextBox.y, nextBox.width, nextBox.height);
    }
    if (page.node.has(PDFName.of('ArtBox'))) {
      page.setArtBox(nextBox.x, nextBox.y, nextBox.width, nextBox.height);
    }
    if (updateMediaBox) {
      page.setMediaBox(nextBox.x, nextBox.y, nextBox.width, nextBox.height);
    }
  }

  return srcDoc.save({ useObjectStreams: true });
}

/**
 * Detects the bounding box of non-white content on a rendered PDF page so users
 * can auto-trim blank white borders with one click before lossless PDF cropping.
 */
export async function detectAutoCropRect(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  paddingMm = 3
): Promise<NormalizedCropRect> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const targetMaxDim = 900;
  const scale = Math.min(
    1.5,
    Math.max(0.35, targetMaxDim / Math.max(baseViewport.width, baseViewport.height))
  );
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  const w = Math.max(1, Math.floor(viewport.width));
  const h = Math.max(1, Math.floor(viewport.height));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return FULL_CROP_RECT;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;

  const { data } = ctx.getImageData(0, 0, w, h);
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  // Treat near-white specks (> 244 across RGB) as blank paper
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w * 4;
    for (let x = 0; x < w; x++) {
      const idx = rowOffset + x * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      if (r < 244 || g < 244 || b < 244) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return FULL_CROP_RECT;
  }

  const widthMm = baseViewport.width / POINTS_PER_MM;
  const heightMm = baseViewport.height / POINTS_PER_MM;
  const padX = paddingMm / Math.max(1, widthMm);
  const padY = paddingMm / Math.max(1, heightMm);

  const left = Math.max(0, minX / w - padX);
  const top = Math.max(0, minY / h - padY);
  const right = Math.min(1, (maxX + 1) / w + padX);
  const bottom = Math.min(1, (maxY + 1) / h + padY);

  return clampCropRect({
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  });
}
