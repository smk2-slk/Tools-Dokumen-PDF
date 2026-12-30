import JSZip from 'jszip';

export const DEFAULT_MAKER_PARAF_URL =
  './assets/aistudio/WhatsApp_Image_2026-12-21_at_17.34.06.jpeg_57c8c912_8d07da12.png';
export const DEFAULT_REVIEWER_PARAF_URL =
  './assets/aistudio/image.png_582468a6_71fac59f.png';

export const A4_WIDTH_TWIPS = 11906;
export const A4_HEIGHT_TWIPS = 16838;
export const TWIPS_PER_MM = 56.692913;
export const TWIPS_PER_CM = 566.92913;
export const EMU_PER_MM = 36000;
/** Standard distance from bottom edge of A4 paper to the bottom border of the SMK2 footer table (matches Footer_72807df2.pdf: ~7 pt = 0.25 cm). */
export const STANDARD_A4_FOOTER_CM = 0.25;
/** Breathing gap between body text bottom boundary and the top double border of the footer. */
const FOOTER_TOP_GAP_TWIPS = 140;

export type FooterCoverMode = 'preserve' | 'skip-first' | 'include-first';

export interface FooterTextConfig {
  copyrightLine1: string;
  copyrightLine2: string;
  parafLabel: string;
  makerLabel: string;
  reviewerLabel: string;
}

export const DEFAULT_FOOTER_TEXT_CONFIG: FooterTextConfig = {
  copyrightLine1: 'Hak Cipta © 2021 Corporate System & Procedure, PT SKS Listrik Kalimantan',
  copyrightLine2:
    'Hanya untuk internal. Dilarang memperbanyak dan/atau mendistribusikan sebagian/seluruh isi dokumen ini tanpa izin tertulis.',
  parafLabel: 'paraf',
  makerLabel: 'Penyusun',
  reviewerLabel: 'Pengulas',
};

export interface FooterReferenceInfo {
  type: 'default' | 'first' | 'even';
  rId: string;
  target: string; // relative to word/, e.g., footer1.xml
  zipPath: string; // e.g., word/footer1.xml
}

export interface DocxSectionInfo {
  index: number; // 0-indexed
  startOffset: number;
  endOffset: number;
  pageWidthTwips: number;
  pageHeightTwips: number;
  marginLeftTwips: number;
  marginRightTwips: number;
  marginTopTwips: number;
  marginBottomTwips: number;
  marginFooterTwips: number;
  contentWidthTwips: number;
  orientation: 'portrait' | 'landscape';
  paperLabel: string;
  hasTitlePg: boolean;
  footerReferences: FooterReferenceInfo[];
}

export interface DocxInspectionResult {
  sections: DocxSectionInfo[];
  uniqueFooterPaths: string[];
  hasAnyTitlePg: boolean;
  isWordDocument: boolean;
}

export interface PreparedSignatureImage {
  dataUrl: string;
  bytes: Uint8Array;
  width: number;
  height: number;
  aspectRatio: number;
}

export interface ReplaceDocxFooterOptions {
  text: FooterTextConfig;
  makerImage: PreparedSignatureImage;
  reviewerImage: PreparedSignatureImage;
  makerHeightMm: number;
  reviewerHeightMm: number;
  coverMode: FooterCoverMode;
  selectedSectionIndices: number[];
  footerBottomCm: number | null; // null = preserve each section's existing w:footer margin
  /** Removes all previous footer references/XML on selected sections before inserting the new footer so old elements never clash or shift pages. */
  clearPreviousFooters?: boolean;
  /** Standardizes w:pgMar/@w:footer and ensures safe minimum w:bottom so every document places the footer identically on A4. */
  normalizeFooterMargins?: boolean;
}

export interface ReplaceDocxFooterResult {
  blob: Blob;
  replacedCount: number;
  createdCount: number;
  removedCount: number;
  adjustedMarginsCount: number;
  sectionCount: number;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function twipsToMm(twips: number): number {
  return Math.round((twips / TWIPS_PER_MM) * 10) / 10;
}

export function stripDocxExtension(filename: string): string {
  return filename.replace(/\.docx$/i, '').trim() || 'dokumen';
}

function detectPaperLabel(widthTwips: number, heightTwips: number): string {
  const shortSide = Math.min(widthTwips, heightTwips);
  const longSide = Math.max(widthTwips, heightTwips);
  if (Math.abs(shortSide - A4_WIDTH_TWIPS) <= 180 && Math.abs(longSide - A4_HEIGHT_TWIPS) <= 180) {
    return 'A4';
  }
  if (Math.abs(shortSide - 12240) <= 180 && Math.abs(longSide - 15840) <= 180) {
    return 'Letter';
  }
  if (Math.abs(shortSide - 12240) <= 180 && Math.abs(longSide - 20160) <= 220) {
    return 'Legal';
  }
  if (Math.abs(shortSide - 12190) <= 180 && Math.abs(longSide - 18710) <= 220) {
    return 'F4 / Folio';
  }
  return `${Math.round(twipsToMm(widthTwips))} × ${Math.round(twipsToMm(heightTwips))} mm`;
}

function parseAttr(tag: string, attrName: string): string | null {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tag.match(new RegExp(`\\b${escaped}\\s*=\\s*"([^"]*)"`));
  return match ? match[1] : null;
}

function parseIntAttr(tag: string, attrName: string, fallback: number): number {
  const raw = parseAttr(tag, attrName);
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveWordTarget(target: string): string {
  const cleaned = target.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.startsWith('word/')) return cleaned;
  return `word/${cleaned.replace(/^\.\//, '')}`;
}

function parseRelsMap(relsXml: string): Map<string, string> {
  const map = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = relRegex.exec(relsXml)) !== null) {
    const tag = match[0];
    const id = parseAttr(tag, 'Id');
    const target = parseAttr(tag, 'Target');
    if (id && target) {
      map.set(id, target);
    }
  }
  return map;
}

function findSectPrBlocks(docXml: string): Array<{ start: number; end: number; content: string }> {
  const blocks: Array<{ start: number; end: number; content: string }> = [];
  const openRegex = /<w:sectPr\b[^>]*>/g;
  let match: RegExpExecArray | null;

  while ((match = openRegex.exec(docXml)) !== null) {
    const start = match.index;
    const openTag = match[0];
    if (openTag.endsWith('/>')) {
      blocks.push({ start, end: start + openTag.length, content: openTag });
      continue;
    }
    const closeIndex = docXml.indexOf('</w:sectPr>', start + openTag.length);
    if (closeIndex === -1) break;
    const end = closeIndex + '</w:sectPr>'.length;
    blocks.push({ start, end, content: docXml.slice(start, end) });
    openRegex.lastIndex = end;
  }

  return blocks;
}

function parseSectionInfo(
  block: { start: number; end: number; content: string },
  index: number,
  relsMap: Map<string, string>
): DocxSectionInfo {
  const xml = block.content;
  const pgSzMatch = xml.match(/<w:pgSz\b[^>]*\/?>/);
  const pgMarMatch = xml.match(/<w:pgMar\b[^>]*\/?>/);

  let pageWidthTwips = A4_WIDTH_TWIPS;
  let pageHeightTwips = A4_HEIGHT_TWIPS;
  let orientation: 'portrait' | 'landscape' = 'portrait';

  if (pgSzMatch) {
    pageWidthTwips = parseIntAttr(pgSzMatch[0], 'w:w', A4_WIDTH_TWIPS);
    pageHeightTwips = parseIntAttr(pgSzMatch[0], 'w:h', A4_HEIGHT_TWIPS);
    const orientAttr = parseAttr(pgSzMatch[0], 'w:orient');
    if (orientAttr === 'landscape' || pageWidthTwips > pageHeightTwips) {
      orientation = 'landscape';
    }
  }

  const marginLeftTwips = pgMarMatch ? parseIntAttr(pgMarMatch[0], 'w:left', 1134) : 1134;
  const marginRightTwips = pgMarMatch ? parseIntAttr(pgMarMatch[0], 'w:right', 1134) : 1134;
  const marginTopTwips = pgMarMatch ? parseIntAttr(pgMarMatch[0], 'w:top', 1134) : 1134;
  const marginBottomTwips = pgMarMatch ? parseIntAttr(pgMarMatch[0], 'w:bottom', 1134) : 1134;
  const marginFooterTwips = pgMarMatch ? parseIntAttr(pgMarMatch[0], 'w:footer', 567) : 567;
  const contentWidthTwips = Math.max(4000, pageWidthTwips - marginLeftTwips - marginRightTwips);

  // Respect <w:titlePg/> and <w:titlePg w:val="1|true"/> while treating w:val="0|false" as off
  const titlePgMatch = xml.match(/<w:titlePg\b[^>]*\/?>/);
  let hasTitlePg = false;
  if (titlePgMatch) {
    const val = parseAttr(titlePgMatch[0], 'w:val');
    hasTitlePg = val === null || val === '1' || val.toLowerCase() === 'true' || val.toLowerCase() === 'on';
  }

  const footerReferences: FooterReferenceInfo[] = [];
  const ftrRefRegex = /<w:footerReference\b[^>]*\/?>/g;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = ftrRefRegex.exec(xml)) !== null) {
    const tag = refMatch[0];
    const rId = parseAttr(tag, 'r:id');
    const rawType = parseAttr(tag, 'w:type') ?? 'default';
    const type: FooterReferenceInfo['type'] =
      rawType === 'first' || rawType === 'even' ? rawType : 'default';
    if (!rId) continue;
    const rawTarget = relsMap.get(rId);
    if (!rawTarget) continue;
    const zipPath = resolveWordTarget(rawTarget);
    footerReferences.push({
      type,
      rId,
      target: zipPath.replace(/^word\//, ''),
      zipPath,
    });
  }

  return {
    index,
    startOffset: block.start,
    endOffset: block.end,
    pageWidthTwips,
    pageHeightTwips,
    marginLeftTwips,
    marginRightTwips,
    marginTopTwips,
    marginBottomTwips,
    marginFooterTwips,
    contentWidthTwips,
    orientation,
    paperLabel: detectPaperLabel(pageWidthTwips, pageHeightTwips),
    hasTitlePg,
    footerReferences,
  };
}

export async function inspectDocxDocument(bytes: Uint8Array): Promise<DocxInspectionResult> {
  const zip = await JSZip.loadAsync(bytes);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Berkas ini bukan dokumen Microsoft Word (.docx) yang valid.');
  }

  const docXml = await docFile.async('string');
  const relsFile = zip.file('word/_rels/document.xml.rels');
  const relsXml = relsFile ? await relsFile.async('string') : '';
  const relsMap = parseRelsMap(relsXml);

  const blocks = findSectPrBlocks(docXml);
  const sections = blocks.map((block, idx) => parseSectionInfo(block, idx, relsMap));

  const uniquePaths = new Set<string>();
  for (const section of sections) {
    for (const ref of section.footerReferences) {
      uniquePaths.add(ref.zipPath);
    }
  }

  return {
    sections,
    uniqueFooterPaths: Array.from(uniquePaths),
    hasAnyTitlePg: sections.some((s) => s.hasTitlePg),
    isWordDocument: true,
  };
}

/**
 * Loads a signature/paraf image, optionally removes near-white paper background
 * while keeping dark/colored ink vibrant, and tightly crops empty margins so
 * the paraf renders large and balanced inside the Word footer box.
 */
export async function prepareSignaturePng(
  sourceUrl: string,
  options: { removeBg: boolean; autoCrop: boolean; threshold?: number }
): Promise<PreparedSignatureImage> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Gagal membaca gambar paraf.'));
    el.src = sourceUrl;
  });

  const srcW = Math.max(1, img.naturalWidth || img.width);
  const srcH = Math.max(1, img.naturalHeight || img.height);
  const canvas = document.createElement('canvas');
  canvas.width = srcW;
  canvas.height = srcH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D tidak tersedia.');

  ctx.drawImage(img, 0, 0, srcW, srcH);

  const imageData = ctx.getImageData(0, 0, srcW, srcH);
  const data = imageData.data;
  const threshold = options.threshold ?? 228;
  const softStart = Math.max(0, threshold - 40);

  if (options.removeBg) {
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a === 0) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;

      if (sat < 0.2 && lum >= threshold) {
        data[i + 3] = 0;
      } else if (sat < 0.2 && lum > softStart) {
        const ratio = 1 - (lum - softStart) / Math.max(1, threshold - softStart);
        data[i + 3] = Math.round(a * Math.max(0, Math.min(1, ratio)));
      }
    }
    ctx.putImageData(imageData, 0, 0);
  }

  let cropX = 0;
  let cropY = 0;
  let cropW = srcW;
  let cropH = srcH;

  if (options.autoCrop) {
    let minX = srcW;
    let minY = srcH;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const idx = (y * srcW + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        if (a <= 20) continue;

        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // Count pixel as ink if transparent bg removed OR noticeably darker than white
        if (options.removeBg ? a > 24 : lum < 245) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const inkW = maxX - minX + 1;
      const inkH = maxY - minY + 1;
      const pad = Math.max(4, Math.round(Math.max(inkW, inkH) * 0.05));
      cropX = Math.max(0, minX - pad);
      cropY = Math.max(0, minY - pad);
      cropW = Math.min(srcW - cropX, inkW + pad * 2);
      cropH = Math.min(srcH - cropY, inkH + pad * 2);
    }
  }

  // Cap raster resolution reasonably (max 700px long side) so Word stays lightweight yet razor sharp
  const maxLongSide = 700;
  const scale = Math.min(1, maxLongSide / Math.max(cropW, cropH));
  const outW = Math.max(1, Math.round(cropW * scale));
  const outH = Math.max(1, Math.round(cropH * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) throw new Error('Canvas output paraf gagal dibuat.');

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

  const blob = await new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Konversi PNG paraf gagal.'))),
      'image/png'
    );
  });

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const dataUrl = outCanvas.toDataURL('image/png');

  return {
    dataUrl,
    bytes,
    width: outW,
    height: outH,
    aspectRatio: outW / outH,
  };
}

function buildInlineImageXml(
  rId: string,
  docPrId: number,
  name: string,
  widthMm: number,
  heightMm: number
): string {
  const cx = Math.max(18000, Math.round(widthMm * EMU_PER_MM));
  const cy = Math.max(18000, Math.round(heightMm * EMU_PER_MM));
  const safeName = escapeXml(name);

  return (
    `<w:r>` +
    `<w:rPr><w:noProof/></w:rPr>` +
    `<w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${docPrId}" name="${safeName}"/>` +
    `<wp:cNvGraphicFramePr>` +
    `<a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>` +
    `</wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr>` +
    `<pic:cNvPr id="${docPrId}" name="${safeName}"/>` +
    `<pic:cNvPicPr/>` +
    `</pic:nvPicPr>` +
    `<pic:blipFill>` +
    `<a:blip r:embed="${rId}"/>` +
    `<a:stretch><a:fillRect/></a:stretch>` +
    `</pic:blipFill>` +
    `<pic:spPr>` +
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `</pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:inline>` +
    `</w:drawing>` +
    `</w:r>`
  );
}

function fitImageDimensionsMm(
  aspectRatio: number,
  targetHeightMm: number,
  maxWidthMm: number
): { widthMm: number; heightMm: number } {
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  let heightMm = Math.max(4, Math.min(20, targetHeightMm));
  let widthMm = heightMm * safeAspect;
  if (widthMm > maxWidthMm) {
    widthMm = maxWidthMm;
    heightMm = widthMm / safeAspect;
  }
  return { widthMm, heightMm };
}

function buildBlankFooterXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>` +
    `</w:ftr>`
  );
}

function buildSmk2FooterXml(params: {
  contentWidthTwips: number;
  text: FooterTextConfig;
  makerRId: string;
  reviewerRId: string;
  makerAspect: number;
  reviewerAspect: number;
  makerHeightMm: number;
  reviewerHeightMm: number;
  docPrBaseId: number;
  compact?: boolean;
}): string {
  const {
    contentWidthTwips,
    text,
    makerRId,
    reviewerRId,
    makerAspect,
    reviewerAspect,
    makerHeightMm,
    reviewerHeightMm,
    docPrBaseId,
    compact = true,
  } = params;

  // Exact fixed column widths matched to user target screenshot (image_af7b53dd.png)
  // and Footer_72807df2.pdf:
  // Col1 (Copyright): 7810 twips (≈79.7%, ~13.78 cm) — ends right after "dokumen ini"
  // Col2 ("paraf"):   709 twips  (≈7.2%,  ~1.25 cm) — snug right next to Penyusun/Pengulas
  // Col3 (Boxes):     1282 twips (≈13.1%,  0.89"   ) — exact Word Cell Size
  // Total = 9801 twips (~17.29 cm), left-aligned at margin so Penyusun/Pengulas shifts left
  const col3W = 1282;
  const col2W = 709;
  const idealCol1W = 7810;
  const col1W =
    contentWidthTwips >= idealCol1W + col2W + col3W
      ? idealCol1W
      : Math.max(2400, contentWidthTwips - col2W - col3W);
  const totalW = col1W + col2W + col3W;

  // Inner box usable width = column width in mm minus horizontal cell margins
  const maxImgWidthMm = Math.max(8, col3W / TWIPS_PER_MM - 2.2);
  const makerDims = fitImageDimensionsMm(makerAspect, makerHeightMm, maxImgWidthMm);
  const reviewerDims = fitImageDimensionsMm(reviewerAspect, reviewerHeightMm, maxImgWidthMm);

  // Exact Word row height setting: 0.18" = 259 twips with hRule="atLeast"
  // Word auto-expands both rows identically to wrap paraf + label with zero dead space
  const uniformRowTwips = 259;

  const c1Text1 = escapeXml(text.copyrightLine1);
  const parafTxt = escapeXml(text.parafLabel);
  const makerLbl = escapeXml(text.makerLabel);
  const reviewerLbl = escapeXml(text.reviewerLabel);

  // Keep "tanpa izin tertulis." together on the last line regardless of document margins
  const rawLine2 = text.copyrightLine2;
  const breakPhraseMatch = rawLine2.match(/^(.*?)\s+(tanpa\s+izin\s+tertulis\.?)\s*$/i);
  const line2PartA = breakPhraseMatch ? breakPhraseMatch[1] : rawLine2;
  const line2PartB = breakPhraseMatch ? breakPhraseMatch[2].replace(/\s+/g, '\u00A0') : null;

  // Approximate Arial 8pt width of line2PartA (~3.81 pt/char on Indonesian copyright copy)
  // Tighten Col 1 right margin to 60 twips (3 pt) and apply subtle condensation only if margin is narrow
  const col1RightMarTwips = 60;
  const usableCol1Pt = Math.max(240, (col1W - col1RightMarTwips) / 20);
  const estLine2APt = line2PartA.length * 3.81;
  const line2TrackingTwips =
    breakPhraseMatch && estLine2APt > usableCol1Pt
      ? Math.max(-8, -Math.ceil(((estLine2APt - usableCol1Pt + 4) * 20) / Math.max(1, line2PartA.length)))
      : 0;
  const line2SpacingTag =
    line2TrackingTwips < 0 ? `<w:spacing w:val="${line2TrackingTwips}"/>` : '';

  const line2RunRPr =
    `<w:rPr>` +
    `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>` +
    `<w:color w:val="595959"/>` +
    line2SpacingTag +
    `<w:sz w:val="16"/><w:szCs w:val="16"/>` +
    `</w:rPr>`;

  const line2ContentXml = line2PartB
    ? `<w:r>${line2RunRPr}<w:t xml:space="preserve">${escapeXml(line2PartA)}</w:t></w:r>` +
      `<w:r>${line2RunRPr}<w:br/><w:t xml:space="preserve">${escapeXml(line2PartB)}</w:t></w:r>`
    : `<w:r>${line2RunRPr}<w:t xml:space="preserve">${escapeXml(line2PartA)}</w:t></w:r>`;

  const makerDrawing = buildInlineImageXml(
    makerRId,
    docPrBaseId,
    'Paraf Penyusun',
    makerDims.widthMm,
    makerDims.heightMm
  );
  const reviewerDrawing = buildInlineImageXml(
    reviewerRId,
    docPrBaseId + 1,
    'Paraf Pengulas',
    reviewerDims.widthMm,
    reviewerDims.heightMm
  );

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:ftr ` +
    `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<w:tbl>` +
    `<w:tblPr>` +
    `<w:tblW w:w="${totalW}" w:type="dxa"/>` +
    `<w:tblInd w:w="0" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tblBorders>` +
    `<w:tblCellMar>` +
    `<w:top w:w="0" w:type="dxa"/>` +
    `<w:left w:w="0" w:type="dxa"/>` +
    `<w:bottom w:w="0" w:type="dxa"/>` +
    `<w:right w:w="0" w:type="dxa"/>` +
    `</w:tblCellMar>` +
    `</w:tblPr>` +
    `<w:tblGrid>` +
    `<w:gridCol w:w="${col1W}"/>` +
    `<w:gridCol w:w="${col2W}"/>` +
    `<w:gridCol w:w="${col3W}"/>` +
    `</w:tblGrid>` +
    // Row 1: Copyright (vMerge restart), paraf (vMerge restart), Penyusun box
    `<w:tr>` +
    `<w:trPr><w:cantSplit/><w:trHeight w:val="${uniformRowTwips}" w:hRule="atLeast"/></w:trPr>` +
    // Col 1: Copyright (Arial 8pt #000000 + Arial 8pt #595959, double top, dotted right)
    `<w:tc>` +
    `<w:tcPr>` +
    `<w:tcW w:w="${col1W}" w:type="dxa"/>` +
    `<w:vMerge w:val="restart"/>` +
    `<w:tcBorders>` +
    `<w:top w:val="double" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="dotted" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tcBorders>` +
    `<w:tcMar>` +
    `<w:top w:w="100" w:type="dxa"/>` +
    `<w:left w:w="0" w:type="dxa"/>` +
    `<w:bottom w:w="40" w:type="dxa"/>` +
    `<w:right w:w="${col1RightMarTwips}" w:type="dxa"/>` +
    `</w:tcMar>` +
    `<w:vAlign w:val="top"/>` +
    `</w:tcPr>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="60" w:line="220" w:lineRule="exact"/></w:pPr>` +
    `<w:r>` +
    `<w:rPr>` +
    `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>` +
    `<w:color w:val="000000"/>` +
    `<w:sz w:val="16"/><w:szCs w:val="16"/>` +
    `</w:rPr>` +
    `<w:t xml:space="preserve">${c1Text1}</w:t>` +
    `</w:r>` +
    `</w:p>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>` +
    line2ContentXml +
    `</w:p>` +
    `</w:tc>` +
    // Col 2: "paraf" label (Arial 9pt #000000, double top, dotted left, solid hairline right from Col 3)
    `<w:tc>` +
    `<w:tcPr>` +
    `<w:tcW w:w="${col2W}" w:type="dxa"/>` +
    `<w:vMerge w:val="restart"/>` +
    `<w:tcBorders>` +
    `<w:top w:val="double" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:left w:val="dotted" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tcBorders>` +
    `<w:tcMar>` +
    `<w:top w:w="100" w:type="dxa"/>` +
    `<w:left w:w="100" w:type="dxa"/>` +
    `<w:bottom w:w="30" w:type="dxa"/>` +
    `<w:right w:w="40" w:type="dxa"/>` +
    `</w:tcMar>` +
    `<w:vAlign w:val="top"/>` +
    `</w:tcPr>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="220" w:lineRule="exact"/></w:pPr>` +
    `<w:r>` +
    `<w:rPr>` +
    `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>` +
    `<w:color w:val="000000"/>` +
    `<w:sz w:val="18"/><w:szCs w:val="18"/>` +
    `</w:rPr>` +
    `<w:t xml:space="preserve">${parafTxt}</w:t>` +
    `</w:r>` +
    `</w:p>` +
    `</w:tc>` +
    // Col 3 Row 1: Penyusun / Pembuat box (double top matching PDF, single 0.5pt hairline left/right/bottom)
    `<w:tc>` +
    `<w:tcPr>` +
    `<w:tcW w:w="${col3W}" w:type="dxa"/>` +
    `<w:tcBorders>` +
    `<w:top w:val="double" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tcBorders>` +
    `<w:tcMar>` +
    `<w:top w:w="40" w:type="dxa"/>` +
    `<w:left w:w="30" w:type="dxa"/>` +
    `<w:bottom w:w="40" w:type="dxa"/>` +
    `<w:right w:w="30" w:type="dxa"/>` +
    `</w:tcMar>` +
    `<w:vAlign w:val="center"/>` +
    `</w:tcPr>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:jc w:val="center"/><w:spacing w:before="0" w:after="20" w:line="240" w:lineRule="auto"/></w:pPr>` +
    makerDrawing +
    `</w:p>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/></w:pPr>` +
    `<w:r>` +
    `<w:rPr>` +
    `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>` +
    `<w:color w:val="595959"/>` +
    `<w:sz w:val="16"/><w:szCs w:val="16"/>` +
    `</w:rPr>` +
    `<w:t xml:space="preserve">${makerLbl}</w:t>` +
    `</w:r>` +
    `</w:p>` +
    `</w:tc>` +
    `</w:tr>` +
    // Row 2: Copyright (vMerge continue), paraf (vMerge continue), Pengulas box
    `<w:tr>` +
    `<w:trPr><w:cantSplit/><w:trHeight w:val="${uniformRowTwips}" w:hRule="atLeast"/></w:trPr>` +
    // Col 1 continue
    `<w:tc>` +
    `<w:tcPr>` +
    `<w:tcW w:w="${col1W}" w:type="dxa"/>` +
    `<w:vMerge/>` +
    `<w:tcBorders>` +
    `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="dotted" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tcBorders>` +
    `</w:tcPr>` +
    `<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>` +
    `</w:tc>` +
    // Col 2 continue
    `<w:tc>` +
    `<w:tcPr>` +
    `<w:tcW w:w="${col2W}" w:type="dxa"/>` +
    `<w:vMerge/>` +
    `<w:tcBorders>` +
    `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:left w:val="dotted" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tcBorders>` +
    `</w:tcPr>` +
    `<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>` +
    `</w:tc>` +
    // Col 3 Row 2: Pengulas box (single 0.5pt hairline black border all around)
    `<w:tc>` +
    `<w:tcPr>` +
    `<w:tcW w:w="${col3W}" w:type="dxa"/>` +
    `<w:tcBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>` +
    `</w:tcBorders>` +
    `<w:tcMar>` +
    `<w:top w:w="40" w:type="dxa"/>` +
    `<w:left w:w="30" w:type="dxa"/>` +
    `<w:bottom w:w="40" w:type="dxa"/>` +
    `<w:right w:w="30" w:type="dxa"/>` +
    `</w:tcMar>` +
    `<w:vAlign w:val="center"/>` +
    `</w:tcPr>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:jc w:val="center"/><w:spacing w:before="0" w:after="20" w:line="240" w:lineRule="auto"/></w:pPr>` +
    reviewerDrawing +
    `</w:p>` +
    `<w:p>` +
    `<w:pPr><w:snapToGrid w:val="0"/><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/></w:pPr>` +
    `<w:r>` +
    `<w:rPr>` +
    `<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>` +
    `<w:color w:val="595959"/>` +
    `<w:sz w:val="16"/><w:szCs w:val="16"/>` +
    `</w:rPr>` +
    `<w:t xml:space="preserve">${reviewerLbl}</w:t>` +
    `</w:r>` +
    `</w:p>` +
    `</w:tc>` +
    `</w:tr>` +
    `</w:tbl>` +
    // OOXML requires a trailing <w:p> inside <w:ftr> after <w:tbl> (kept 1pt tall so it never shifts content)
    `<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>` +
    `</w:ftr>`
  );
}

function buildFooterRelsXml(makerMediaName: string, reviewerMediaName: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdSmk2Maker" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${makerMediaName}"/>` +
    `<Relationship Id="rIdSmk2Reviewer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${reviewerMediaName}"/>` +
    `</Relationships>`
  );
}

function footerRelsZipPath(footerZipPath: string): string {
  const fileName = footerZipPath.replace(/^word\//, '');
  return `word/_rels/${fileName}.rels`;
}

function findNextNumericRId(relsXml: string): string {
  let maxNum = 0;
  const regex = /\bId\s*=\s*"rId(\d+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(relsXml)) !== null) {
    const n = parseInt(match[1], 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  return `rId${maxNum + 1}`;
}

function findMaxDocPrId(docXml: string): number {
  let maxId = 10000;
  const regex = /\bdocPr\b[^>]*\bid\s*=\s*"(\d+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(docXml)) !== null) {
    const n = parseInt(match[1], 10);
    if (Number.isFinite(n) && n > maxId) maxId = n;
  }
  return maxId;
}

function ensureContentTypes(
  contentTypesXml: string,
  newFooterPaths: string[]
): string {
  let xml = contentTypesXml;

  // Ensure PNG default extension is registered
  if (!/Extension\s*=\s*"png"/i.test(xml)) {
    xml = xml.replace(
      '</Types>',
      `<Default Extension="png" ContentType="image/png"/></Types>`
    );
  }

  for (const footerPath of newFooterPaths) {
    const partName = `/${footerPath.replace(/^\/+/, '')}`;
    if (!xml.includes(`PartName="${partName}"`)) {
      xml = xml.replace(
        '</Types>',
        `<Override PartName="${partName}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>`
      );
    }
  }

  return xml;
}

function appendDocumentRel(
  relsXml: string,
  rId: string,
  targetRelativeToWord: string
): string {
  const entry = `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="${targetRelativeToWord}"/>`;
  if (relsXml.includes('</Relationships>')) {
    return relsXml.replace('</Relationships>', `${entry}</Relationships>`);
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `${entry}</Relationships>`
  );
}

function removeDocumentRelById(relsXml: string, rId: string): string {
  const escaped = rId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return relsXml.replace(
    new RegExp(`<Relationship\\b[^>]*\\bId="${escaped}"[^>]*\\/?>(?:\\s*</Relationship>)?`, 'gi'),
    ''
  );
}

function removeContentTypeOverride(contentTypesXml: string, footerPath: string): string {
  const partName = `/${footerPath.replace(/^\/+/, '')}`;
  const escaped = partName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return contentTypesXml.replace(
    new RegExp(`<Override\\b[^>]*\\bPartName="${escaped}"[^>]*\\/?>(?:\\s*</Override>)?`, 'gi'),
    ''
  );
}

function removeAllFooterRefsFromSectPr(sectPrXml: string): string {
  return sectPrXml.replace(/<w:footerReference\b[^>]*\/?>(?:\s*<\/w:footerReference>)?/gi, '');
}

function insertFooterRefInSectPr(
  sectPrXml: string,
  type: 'default' | 'first' | 'even',
  rId: string
): string {
  const refTag = `<w:footerReference w:type="${type}" r:id="${rId}"/>`;

  if (sectPrXml.endsWith('/>')) {
    return sectPrXml.slice(0, -2) + `>${refTag}</w:sectPr>`;
  }

  // Insert directly after opening <w:sectPr ...> tag so CT_SectPr ordering stays valid
  const openEnd = sectPrXml.indexOf('>');
  if (openEnd === -1) return sectPrXml;
  return sectPrXml.slice(0, openEnd + 1) + refTag + sectPrXml.slice(openEnd + 1);
}

function replaceFooterRefRIdInSectPr(
  sectPrXml: string,
  type: 'default' | 'first' | 'even',
  newRId: string
): string {
  const regex = new RegExp(`(<w:footerReference\\b[^>]*w:type="${type}"[^>]*r:id=")([^"]*)(")`);
  if (regex.test(sectPrXml)) {
    return sectPrXml.replace(regex, `$1${newRId}$3`);
  }
  const reverseRegex = new RegExp(`(<w:footerReference\\b[^>]*r:id=")([^"]*)("[^>]*w:type="${type}")`);
  if (reverseRegex.test(sectPrXml)) {
    return sectPrXml.replace(reverseRegex, `$1${newRId}$3`);
  }
  return insertFooterRefInSectPr(sectPrXml, type, newRId);
}

function setTitlePgInSectPr(sectPrXml: string, enabled: boolean): string {
  const existingRegex = /<w:titlePg\b[^>]*\/?>/g;
  if (!enabled) {
    return sectPrXml.replace(existingRegex, '');
  }
  if (existingRegex.test(sectPrXml)) {
    return sectPrXml.replace(existingRegex, '<w:titlePg/>');
  }
  if (sectPrXml.endsWith('/>')) {
    return sectPrXml.slice(0, -2) + '><w:titlePg/></w:sectPr>';
  }
  // Insert before <w:docGrid, <w:sectPrChange, or closing </w:sectPr> for valid CT_SectPr sequence
  const docGridIdx = sectPrXml.indexOf('<w:docGrid');
  if (docGridIdx !== -1) {
    return sectPrXml.slice(0, docGridIdx) + '<w:titlePg/>' + sectPrXml.slice(docGridIdx);
  }
  const changeIdx = sectPrXml.indexOf('<w:sectPrChange');
  if (changeIdx !== -1) {
    return sectPrXml.slice(0, changeIdx) + '<w:titlePg/>' + sectPrXml.slice(changeIdx);
  }
  return sectPrXml.replace('</w:sectPr>', '<w:titlePg/></w:sectPr>');
}

function setPgMarAttrInSectPr(
  sectPrXml: string,
  attrName: 'w:footer' | 'w:bottom',
  valueTwips: number
): string {
  const safeVal = Math.max(0, Math.round(valueTwips));
  const pgMarRegex = /<w:pgMar\b[^>]*\/?>/;
  const match = sectPrXml.match(pgMarRegex);
  if (!match) {
    return sectPrXml;
  }
  let pgMarTag = match[0];
  const attrRegex = new RegExp(`\\b${attrName}\\s*=\\s*"[^"]*"`);
  if (attrRegex.test(pgMarTag)) {
    pgMarTag = pgMarTag.replace(attrRegex, `${attrName}="${safeVal}"`);
  } else if (pgMarTag.endsWith('/>')) {
    pgMarTag = pgMarTag.slice(0, -2) + ` ${attrName}="${safeVal}"/>`;
  } else {
    pgMarTag = pgMarTag.slice(0, -1) + ` ${attrName}="${safeVal}">`;
  }
  return sectPrXml.replace(pgMarRegex, pgMarTag);
}

/** Computes exact uniform footer table height (in twips) matching buildSmk2FooterXml(). */
export function computeFooterHeightTwips(params: {
  contentWidthTwips: number;
  makerAspect: number;
  reviewerAspect: number;
  makerHeightMm: number;
  reviewerHeightMm: number;
  compact?: boolean;
}): number {
  const {
    contentWidthTwips,
    makerAspect,
    reviewerAspect,
    makerHeightMm,
    reviewerHeightMm,
    compact = true,
  } = params;
  const col3W = 1282;
  const maxImgWidthMm = Math.max(8, col3W / TWIPS_PER_MM - 2.2);
  const makerDims = fitImageDimensionsMm(makerAspect, makerHeightMm, maxImgWidthMm);
  const reviewerDims = fitImageDimensionsMm(reviewerAspect, reviewerHeightMm, maxImgWidthMm);
  // Rendered height of each auto-expanded row (minimum 0.18" = 259 twips + paraf + label + cell padding)
  const minRowTwips = 259;
  const rowPadMm = compact ? 5.6 : 6.0;
  const makerRowTwips = Math.max(
    minRowTwips,
    Math.round((makerDims.heightMm + rowPadMm) * TWIPS_PER_MM)
  );
  const reviewerRowTwips = Math.max(
    minRowTwips,
    Math.round((reviewerDims.heightMm + rowPadMm) * TWIPS_PER_MM)
  );
  const uniformRowTwips = Math.max(makerRowTwips, reviewerRowTwips);
  return uniformRowTwips * 2 + 70;
}

/**
 * Surgically replaces ONLY the footer XML parts (and minimal sectPr footer references)
 * inside an existing .docx ZIP package. Every body paragraph, header, style, table,
 * image, and unrelated XML file stays completely untouched byte-for-byte.
 */
export async function replaceDocxFooter(
  originalBytes: Uint8Array,
  options: ReplaceDocxFooterOptions
): Promise<ReplaceDocxFooterResult> {
  const zip = await JSZip.loadAsync(originalBytes);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Berkas bukan dokumen Word (.docx) yang valid.');
  }

  let docXml = await docFile.async('string');
  const relsPath = 'word/_rels/document.xml.rels';
  const relsFile = zip.file(relsPath);
  let relsXml = relsFile
    ? await relsFile.async('string')
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  const relsMap = parseRelsMap(relsXml);

  const contentTypesPath = '[Content_Types].xml';
  const contentTypesFile = zip.file(contentTypesPath);
  if (!contentTypesFile) {
    throw new Error('Struktur [Content_Types].xml tidak ditemukan pada berkas .docx.');
  }
  const contentTypesXml = await contentTypesFile.async('string');

  const blocks = findSectPrBlocks(docXml);
  if (blocks.length === 0) {
    throw new Error('Bagian halaman (sectPr) tidak ditemukan di dalam dokumen Word.');
  }

  const sections = blocks.map((block, idx) => parseSectionInfo(block, idx, relsMap));
  const selectedSet = new Set(options.selectedSectionIndices);
  const targetSections = sections.filter((s) => selectedSet.has(s.index));

  if (targetSections.length === 0) {
    throw new Error('Pilih minimal satu section halaman untuk diganti footernya.');
  }

  // Track which footer zipPaths & rIds are ALSO referenced by unselected sections so we never accidentally remove/edit them
  const protectedPaths = new Set<string>();
  const protectedRIds = new Set<string>();
  for (const section of sections) {
    if (!selectedSet.has(section.index)) {
      for (const ref of section.footerReferences) {
        protectedPaths.add(ref.zipPath);
        protectedRIds.add(ref.rId);
      }
    }
  }

  const tag = Date.now().toString(36);
  const makerMediaName = `smk2_paraf_penyusun_${tag}.png`;
  const reviewerMediaName = `smk2_paraf_pengulas_${tag}.png`;
  zip.file(`word/media/${makerMediaName}`, options.makerImage.bytes);
  zip.file(`word/media/${reviewerMediaName}`, options.reviewerImage.bytes);

  const footerRelsContent = buildFooterRelsXml(makerMediaName, reviewerMediaName);
  const docPrBaseId = findMaxDocPrId(docXml) + 100;
  const clearPreviousFooters = options.clearPreviousFooters ?? true;
  const normalizeFooterMargins = options.normalizeFooterMargins ?? true;

  let replacedCount = 0;
  let createdCount = 0;
  let removedCount = 0;
  let adjustedMarginsCount = 0;
  let docXmlChanged = false;
  let relsXmlChanged = false;
  const newFooterPaths: string[] = [];
  const oldFooterPathsToDelete = new Set<string>();
  const oldFooterRIdsToDelete = new Set<string>();
  const writtenFooterPaths = new Map<string, number>(); // zipPath -> contentWidth used

  const allocateUniqueFooterName = (prefix: string): { fileName: string; zipPath: string } => {
    let counter = 1;
    while (zip.file(`word/${prefix}_${counter}.xml`) || newFooterPaths.includes(`word/${prefix}_${counter}.xml`)) {
      counter++;
    }
    const fileName = `${prefix}_${counter}.xml`;
    const zipPath = `word/${fileName}`;
    newFooterPaths.push(zipPath);
    return { fileName, zipPath };
  };

  // Process sections from END to START so char offsets in docXml never shift earlier blocks
  const sortedTargets = [...targetSections].sort((a, b) => b.startOffset - a.startOffset);
  let docPrCursor = docPrBaseId;

  for (const section of sortedTargets) {
    const origSectPr = docXml.slice(section.startOffset, section.endOffset);
    let updatedSectPr = origSectPr;

    const typesToApply: Array<'default' | 'first' | 'even'> = [];
    if (options.coverMode === 'include-first') {
      typesToApply.push('default', 'even', 'first');
      updatedSectPr = setTitlePgInSectPr(updatedSectPr, false);
    } else if (options.coverMode === 'skip-first') {
      typesToApply.push('default', 'even');
      updatedSectPr = setTitlePgInSectPr(updatedSectPr, true);
    } else {
      // 'preserve': keep original titlePg state & update active footer types
      typesToApply.push('default');
      if (section.footerReferences.some((r) => r.type === 'even')) {
        typesToApply.push('even');
      }
      if (!section.hasTitlePg && section.footerReferences.some((r) => r.type === 'first')) {
        typesToApply.push('first');
      }
    }

    // Build footer XML tailored to this section's exact printable width
    const createFooterXml = () => {
      const xml = buildSmk2FooterXml({
        contentWidthTwips: section.contentWidthTwips,
        text: options.text,
        makerRId: 'rIdSmk2Maker',
        reviewerRId: 'rIdSmk2Reviewer',
        makerAspect: options.makerImage.aspectRatio,
        reviewerAspect: options.reviewerImage.aspectRatio,
        makerHeightMm: options.makerHeightMm,
        reviewerHeightMm: options.reviewerHeightMm,
        docPrBaseId: docPrCursor,
        compact: clearPreviousFooters,
      });
      docPrCursor += 4;
      return xml;
    };

    if (clearPreviousFooters) {
      // Remove ALL old footer references on this section cleanly, then insert fresh footer XML
      for (const oldRef of section.footerReferences) {
        if (!protectedPaths.has(oldRef.zipPath)) {
          oldFooterPathsToDelete.add(oldRef.zipPath);
        }
        if (!protectedRIds.has(oldRef.rId)) {
          oldFooterRIdsToDelete.add(oldRef.rId);
        }
      }

      updatedSectPr = removeAllFooterRefsFromSectPr(updatedSectPr);

      // Fresh default footer XML (compact so body text does not shift upward)
      const { fileName, zipPath } = allocateUniqueFooterName('footer_smk2');
      const newRId = findNextNumericRId(relsXml);
      zip.file(zipPath, createFooterXml());
      zip.file(footerRelsZipPath(zipPath), footerRelsContent);
      relsXml = appendDocumentRel(relsXml, newRId, fileName);
      relsXmlChanged = true;
      updatedSectPr = insertFooterRefInSectPr(updatedSectPr, 'default', newRId);
      createdCount++;

      // If skipping first page (or preserving an active titlePg), attach a zero-height blank first footer
      if (
        options.coverMode === 'skip-first' ||
        (options.coverMode === 'preserve' && section.hasTitlePg)
      ) {
        const coverFooter = allocateUniqueFooterName('footer_smk2_cover');
        const coverRId = findNextNumericRId(relsXml);
        zip.file(coverFooter.zipPath, buildBlankFooterXml());
        relsXml = appendDocumentRel(relsXml, coverRId, coverFooter.fileName);
        relsXmlChanged = true;
        updatedSectPr = insertFooterRefInSectPr(updatedSectPr, 'first', coverRId);
      }
    } else {
      for (const refType of typesToApply) {
        const existingRef = section.footerReferences.find((r) => r.type === refType);

        if (existingRef) {
          const isProtected = protectedPaths.has(existingRef.zipPath);
          const alreadyWidth = writtenFooterPaths.get(existingRef.zipPath);
          const widthConflict =
            alreadyWidth !== undefined && Math.abs(alreadyWidth - section.contentWidthTwips) > 100;

          if (!isProtected && !widthConflict) {
            if (alreadyWidth === undefined) {
              zip.file(existingRef.zipPath, createFooterXml());
              zip.file(footerRelsZipPath(existingRef.zipPath), footerRelsContent);
              writtenFooterPaths.set(existingRef.zipPath, section.contentWidthTwips);
              replacedCount++;
            }
          } else {
            // Shared with an unselected or different-width section -> fork a dedicated footer file
            const { fileName, zipPath } = allocateUniqueFooterName('footer_smk2');
            const newRId = findNextNumericRId(relsXml);
            zip.file(zipPath, createFooterXml());
            zip.file(footerRelsZipPath(zipPath), footerRelsContent);
            relsXml = appendDocumentRel(relsXml, newRId, fileName);
            relsXmlChanged = true;
            updatedSectPr = replaceFooterRefRIdInSectPr(updatedSectPr, refType, newRId);
            writtenFooterPaths.set(zipPath, section.contentWidthTwips);
            createdCount++;
          }
        } else if (refType === 'default') {
          // Section has no default footer yet -> create and register one cleanly
          const { fileName, zipPath } = allocateUniqueFooterName('footer_smk2');
          const newRId = findNextNumericRId(relsXml);
          zip.file(zipPath, createFooterXml());
          zip.file(footerRelsZipPath(zipPath), footerRelsContent);
          relsXml = appendDocumentRel(relsXml, newRId, fileName);
          relsXmlChanged = true;
          updatedSectPr = insertFooterRefInSectPr(updatedSectPr, 'default', newRId);
          writtenFooterPaths.set(zipPath, section.contentWidthTwips);
          createdCount++;
        }
      }

      // Ensure cover/first-page footer exists as blank when user explicitly skips page 1
      // and section had no first-page footer yet (prevents Word falling back ambiguously)
      if (
        options.coverMode === 'skip-first' &&
        !section.footerReferences.some((r) => r.type === 'first')
      ) {
        const { fileName, zipPath } = allocateUniqueFooterName('footer_smk2_cover');
        const newRId = findNextNumericRId(relsXml);
        zip.file(zipPath, buildBlankFooterXml());
        relsXml = appendDocumentRel(relsXml, newRId, fileName);
        relsXmlChanged = true;
        updatedSectPr = insertFooterRefInSectPr(updatedSectPr, 'first', newRId);
      }
    }

    // Standardize footer bottom distance & guarantee safe bottom margin across every document/section
    if (normalizeFooterMargins) {
      const targetFooterCm =
        options.footerBottomCm !== null && Number.isFinite(options.footerBottomCm)
          ? options.footerBottomCm
          : STANDARD_A4_FOOTER_CM;
      const targetFooterTwips = Math.round(targetFooterCm * TWIPS_PER_CM);
      const footerHeightTwips = computeFooterHeightTwips({
        contentWidthTwips: section.contentWidthTwips,
        makerAspect: options.makerImage.aspectRatio,
        reviewerAspect: options.reviewerImage.aspectRatio,
        makerHeightMm: options.makerHeightMm,
        reviewerHeightMm: options.reviewerHeightMm,
        compact: clearPreviousFooters,
      });
      const minSafeBottomTwips =
        targetFooterTwips + footerHeightTwips + FOOTER_TOP_GAP_TWIPS;

      let marginAdjusted = false;
      if (Math.abs(section.marginFooterTwips - targetFooterTwips) > 10) {
        updatedSectPr = setPgMarAttrInSectPr(updatedSectPr, 'w:footer', targetFooterTwips);
        marginAdjusted = true;
      }
      if (section.marginBottomTwips < minSafeBottomTwips) {
        updatedSectPr = setPgMarAttrInSectPr(updatedSectPr, 'w:bottom', minSafeBottomTwips);
        marginAdjusted = true;
      }
      if (marginAdjusted) {
        adjustedMarginsCount++;
      }
    } else if (options.footerBottomCm !== null && Number.isFinite(options.footerBottomCm)) {
      const footerTwips = Math.round(options.footerBottomCm * TWIPS_PER_CM);
      updatedSectPr = setPgMarAttrInSectPr(updatedSectPr, 'w:footer', footerTwips);
      adjustedMarginsCount++;
    }

    if (updatedSectPr !== origSectPr) {
      docXml =
        docXml.slice(0, section.startOffset) +
        updatedSectPr +
        docXml.slice(section.endOffset);
      docXmlChanged = true;
    }
  }

  let updatedContentTypes = contentTypesXml;

  // Purge stale old footer XML/rels/relationships/content-types that are no longer referenced
  if (oldFooterPathsToDelete.size > 0 || oldFooterRIdsToDelete.size > 0) {
    for (const oldPath of oldFooterPathsToDelete) {
      if (zip.file(oldPath)) {
        zip.remove(oldPath);
        removedCount++;
      }
      const oldRels = footerRelsZipPath(oldPath);
      if (zip.file(oldRels)) {
        zip.remove(oldRels);
      }
      updatedContentTypes = removeContentTypeOverride(updatedContentTypes, oldPath);
    }
    for (const oldRId of oldFooterRIdsToDelete) {
      relsXml = removeDocumentRelById(relsXml, oldRId);
      relsXmlChanged = true;
    }
  }

  if (docXmlChanged) {
    zip.file('word/document.xml', docXml);
  }
  if (relsXmlChanged) {
    zip.file(relsPath, relsXml);
  }

  updatedContentTypes = ensureContentTypes(updatedContentTypes, newFooterPaths);
  if (updatedContentTypes !== contentTypesXml) {
    zip.file(contentTypesPath, updatedContentTypes);
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    blob,
    replacedCount,
    createdCount,
    removedCount,
    adjustedMarginsCount,
    sectionCount: targetSections.length,
  };
}
