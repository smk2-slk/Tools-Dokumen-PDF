import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  Download,
  Eye,
  Loader2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  SlidersHorizontal,
} from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  destroyPdfDoc,
  downloadBlob,
  formatFileSize,
  formatPageSelectionSummary,
  loadPdfJsDocument,
  parsePageRanges,
  pdfBytesToBlob,
  renderPdfPageToCanvas,
  sanitizeFilename,
  stripPdfExtension,
} from '../../utils/pdfTools';
import {
  FULL_CROP_RECT,
  clampCropRect,
  cropPdfLossless,
  cropRectToMargins,
  detectAutoCropRect,
  getPdfPageDimensionsMm,
  isFullCropRect,
  marginsToCropRect,
  type NormalizedCropRect,
  type PdfPageDimensionsMm,
} from '../../utils/pdfCropTools';
import { FileDropzone } from './FileDropzone';

interface CropPdfToolProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

type CropScope = 'all' | 'current' | 'range';
type HandleDir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface DragState {
  mode: 'move' | 'draw' | 'resize';
  handle?: HandleDir;
  startX: number;
  startY: number;
  startRect: NormalizedCropRect;
  boxRect: DOMRect;
}

const HANDLE_CURSORS: Record<HandleDir, string> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
};

const HANDLE_POSITIONS: ReadonlyArray<{ dir: HandleDir; className: string }> = [
  { dir: 'nw', className: '-top-1.5 -left-1.5' },
  { dir: 'n', className: '-top-1.5 left-1/2 -translate-x-1/2' },
  { dir: 'ne', className: '-top-1.5 -right-1.5' },
  { dir: 'e', className: 'top-1/2 -right-1.5 -translate-y-1/2' },
  { dir: 'se', className: '-bottom-1.5 -right-1.5' },
  { dir: 's', className: '-bottom-1.5 left-1/2 -translate-x-1/2' },
  { dir: 'sw', className: '-bottom-1.5 -left-1.5' },
  { dir: 'w', className: 'top-1/2 -left-1.5 -translate-y-1/2' },
];

export const CropPdfTool: React.FC<CropPdfToolProps> = ({ onNotify }) => {
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pageDims, setPageDims] = useState<PdfPageDimensionsMm | null>(null);

  const [cropRect, setCropRect] = useState<NormalizedCropRect>(FULL_CROP_RECT);
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit');
  const [cropScope, setCropScope] = useState<CropScope>('all');
  const [rangeInput, setRangeInput] = useState('');
  const [updateMediaBox, setUpdateMediaBox] = useState(false);
  const [outputName, setOutputName] = useState('');

  const [isLoading, setIsLoading] = useState(false);
  const [isRendering, setIsRendering] = useState(false);
  const [isDetecting, setIsDetecting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const dragStateRef = useRef<DragState | null>(null);

  useEffect(() => {
    return () => {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
      destroyPdfDoc(pdfDoc);
    };
  }, [pdfDoc]);

  const handleSelectFile = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
        onNotify('Format tidak sesuai', 'Pilih berkas dengan format .pdf.', 'error');
        return;
      }

      setIsLoading(true);
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const doc = await loadPdfJsDocument(bytes);
        const dims = await getPdfPageDimensionsMm(doc, 1);
        const base = stripPdfExtension(file.name);

        setPdfDoc((prev) => {
          destroyPdfDoc(prev);
          return doc;
        });
        setPdfBytes(bytes);
        setFileName(file.name);
        setFileSize(file.size);
        setTotalPages(doc.numPages);
        setCurrentPage(1);
        setPageInput('1');
        setPageDims(dims);
        setCropRect(FULL_CROP_RECT);
        setViewMode('edit');
        setCropScope('all');
        setRangeInput(doc.numPages > 1 ? `1-${doc.numPages}` : '1');
        setOutputName(`${base}_crop`);
        setPreviewDataUrl(null);
      } catch (err) {
        console.error('Gagal membuka PDF:', err);
        onNotify(
          'Gagal membuka PDF',
          'Pastikan berkas PDF tidak rusak atau terkunci sandi.',
          'error'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [onNotify]
  );

  const resetFile = () => {
    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {
        // ignore
      }
      renderTaskRef.current = null;
    }
    destroyPdfDoc(pdfDoc);
    setPdfDoc(null);
    setPdfBytes(null);
    setFileName('');
    setFileSize(0);
    setTotalPages(0);
    setCurrentPage(1);
    setPageInput('1');
    setPageDims(null);
    setCropRect(FULL_CROP_RECT);
    setViewMode('edit');
    setOutputName('');
    setPreviewDataUrl(null);
  };

  // Render active page at crisp resolution for interactive cropping
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    setIsRendering(true);

    const run = async () => {
      try {
        const dims = await getPdfPageDimensionsMm(pdfDoc, currentPage);
        if (cancelled) return;
        setPageDims(dims);

        const maxCanvasPx = 1100;
        const scale = Math.min(
          2.0,
          Math.max(0.6, maxCanvasPx / Math.max(dims.widthPt, dims.heightPt))
        );
        if (!canvasRef.current) return;
        await renderPdfPageToCanvas(pdfDoc, currentPage, canvasRef.current, scale, renderTaskRef);
        if (!cancelled && canvasRef.current) {
          setPreviewDataUrl(canvasRef.current.toDataURL('image/png'));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!cancelled && !msg.toLowerCase().includes('cancel')) {
          console.error('Gagal merender halaman:', err);
        }
      } finally {
        if (!cancelled) setIsRendering(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, currentPage]);

  // Keep page input text synced with currentPage
  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const margins = useMemo(() => cropRectToMargins(cropRect), [cropRect]);

  const marginsMm = useMemo(() => {
    if (!pageDims) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
    return {
      top: Math.round(margins.top * pageDims.heightMm * 10) / 10,
      bottom: Math.round(margins.bottom * pageDims.heightMm * 10) / 10,
      left: Math.round(margins.left * pageDims.widthMm * 10) / 10,
      right: Math.round(margins.right * pageDims.widthMm * 10) / 10,
    };
  }, [margins, pageDims]);

  const outputDimsMm = useMemo(() => {
    if (!pageDims) return null;
    return {
      width: Math.max(1, Math.round(cropRect.width * pageDims.widthMm * 10) / 10),
      height: Math.max(1, Math.round(cropRect.height * pageDims.heightMm * 10) / 10),
    };
  }, [cropRect, pageDims]);

  const targetPages = useMemo(() => {
    if (totalPages === 0) return [];
    if (cropScope === 'all') {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    if (cropScope === 'current') {
      return [currentPage];
    }
    return parsePageRanges(rangeInput, totalPages);
  }, [cropScope, currentPage, rangeInput, totalPages]);

  const isFullPage = isFullCropRect(cropRect);

  const handleMarginMmChange = (side: keyof typeof marginsMm, rawValue: string) => {
    if (!pageDims) return;
    const value = Math.max(0, parseFloat(rawValue) || 0);
    const next = { ...margins };
    if (side === 'top') next.top = value / pageDims.heightMm;
    else if (side === 'bottom') next.bottom = value / pageDims.heightMm;
    else if (side === 'left') next.left = value / pageDims.widthMm;
    else next.right = value / pageDims.widthMm;
    setCropRect(marginsToCropRect(next));
  };

  const applyUniformMarginMm = (mm: number) => {
    if (!pageDims) return;
    setCropRect(
      marginsToCropRect({
        top: mm / pageDims.heightMm,
        bottom: mm / pageDims.heightMm,
        left: mm / pageDims.widthMm,
        right: mm / pageDims.widthMm,
      })
    );
  };

  const handleAutoCrop = async () => {
    if (!pdfDoc) return;
    setIsDetecting(true);
    try {
      const detected = await detectAutoCropRect(pdfDoc, currentPage, 3);
      setCropRect(detected);
      if (isFullCropRect(detected)) {
        onNotify(
          'Halaman sudah penuh',
          'Tidak ditemukan tepi putih berlebih pada halaman ini.',
          'info'
        );
      } else {
        onNotify(
          'Area isi terdeteksi',
          'Area crop otomatis disesuaikan ke batas konten halaman dengan jarak aman 3 mm.',
          'success'
        );
      }
    } catch (err) {
      console.error('Auto crop gagal:', err);
      onNotify('Gagal mendeteksi tepi', 'Silakan atur area crop secara manual.', 'error');
    } finally {
      setIsDetecting(false);
    }
  };

  const startDrag = (
    e: React.PointerEvent,
    mode: DragState['mode'],
    handle?: HandleDir
  ) => {
    if (viewMode !== 'edit' || !overlayRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const boxRect = overlayRef.current.getBoundingClientRect();
    if (boxRect.width < 10 || boxRect.height < 10) return;

    dragStateRef.current = {
      mode,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startRect: cropRect,
      boxRect,
    };
    setIsDragging(true);

    const onMove = (ev: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const dx = (ev.clientX - st.startX) / st.boxRect.width;
      const dy = (ev.clientY - st.startY) / st.boxRect.height;

      if (st.mode === 'move') {
        setCropRect(
          clampCropRect({
            x: st.startRect.x + dx,
            y: st.startRect.y + dy,
            width: st.startRect.width,
            height: st.startRect.height,
          })
        );
        return;
      }

      if (st.mode === 'draw') {
        const startNx = Math.max(0, Math.min(1, (st.startX - st.boxRect.left) / st.boxRect.width));
        const startNy = Math.max(0, Math.min(1, (st.startY - st.boxRect.top) / st.boxRect.height));
        const curNx = Math.max(0, Math.min(1, (ev.clientX - st.boxRect.left) / st.boxRect.width));
        const curNy = Math.max(0, Math.min(1, (ev.clientY - st.boxRect.top) / st.boxRect.height));
        const x = Math.min(startNx, curNx);
        const y = Math.min(startNy, curNy);
        const width = Math.abs(curNx - startNx);
        const height = Math.abs(curNy - startNy);
        if (width >= 0.03 && height >= 0.03) {
          setCropRect(clampCropRect({ x, y, width, height }));
        }
        return;
      }

      if (st.mode === 'resize' && st.handle) {
        let left = st.startRect.x;
        let top = st.startRect.y;
        let right = st.startRect.x + st.startRect.width;
        let bottom = st.startRect.y + st.startRect.height;
        const minSize = 0.04;

        if (st.handle.includes('w')) {
          left = Math.max(0, Math.min(right - minSize, left + dx));
        }
        if (st.handle.includes('e')) {
          right = Math.min(1, Math.max(left + minSize, right + dx));
        }
        if (st.handle.includes('n')) {
          top = Math.max(0, Math.min(bottom - minSize, top + dy));
        }
        if (st.handle.includes('s')) {
          bottom = Math.min(1, Math.max(top + minSize, bottom + dy));
        }

        setCropRect(
          clampCropRect({
            x: left,
            y: top,
            width: right - left,
            height: bottom - top,
          })
        );
      }
    };

    const onUp = () => {
      dragStateRef.current = null;
      setIsDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleJumpPage = () => {
    const num = parseInt(pageInput, 10);
    if (Number.isInteger(num) && num >= 1 && num <= totalPages) {
      setCurrentPage(num);
    } else {
      setPageInput(String(currentPage));
    }
  };

  const handleDownloadCropped = async () => {
    if (!pdfBytes || targetPages.length === 0) return;
    setIsProcessing(true);
    try {
      const outBytes = await cropPdfLossless(pdfBytes, {
        cropRect,
        pageNumbers: targetPages,
        updateMediaBox,
      });
      const base = sanitizeFilename(stripPdfExtension(outputName || `${stripPdfExtension(fileName)}_crop`), 'hasil_crop');
      downloadBlob(pdfBytesToBlob(outBytes), `${base}.pdf`);
      onNotify(
        'PDF berhasil di-crop',
        `${targetPages.length} halaman dipotong tanpa mengurangi kualitas asli (${formatFileSize(outBytes.byteLength)}).`,
        'success'
      );
    } catch (err) {
      console.error('Gagal memotong PDF:', err);
      onNotify(
        'Gagal memproses PDF',
        err instanceof Error ? err.message : 'Terjadi kendala saat menyimpan PDF hasil crop.',
        'error'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  if (!pdfDoc) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
        <FileDropzone
          accept=".pdf,application/pdf"
          title={isLoading ? 'Membuka dokumen PDF...' : 'Pilih atau seret berkas PDF ke sini'}
          subtitle="Crop halaman PDF 100% tanpa mengurangi kualitas teks vektor, garis, maupun gambar asli"
          buttonLabel={isLoading ? 'Membuka...' : 'Pilih Berkas'}
          onFilesSelected={handleSelectFile}
        />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-600 pt-1">
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5">
            <p className="font-semibold text-[#0B1426]">Tanpa Kompresi Ulang</p>
            <p className="text-slate-500 mt-0.5">
              Mengubah batas potong PDF (CropBox), bukan mengubah halaman jadi gambar.
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5">
            <p className="font-semibold text-[#0B1426]">Seret Langsung & Presisi mm</p>
            <p className="text-slate-500 mt-0.5">
              Tarik kotak area crop di pratinjau, isi ukuran milimeter, atau deteksi tepi putih otomatis.
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5">
            <p className="font-semibold text-[#0B1426]">Aman untuk Rotasi Halaman</p>
            <p className="text-slate-500 mt-0.5">
              Mendukung halaman tegak (Portrait), mendatar (Landscape), dan halaman terputar.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left: Interactive Preview & Page Navigation */}
      <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Top File & Mode Bar */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[#0B1426] truncate">{fileName}</p>
            <p className="text-xs text-slate-500">
              {totalPages} halaman · {formatFileSize(fileSize)}
              {pageDims && (
                <>
                  {' '}
                  · {pageDims.widthMm.toFixed(0)} × {pageDims.heightMm.toFixed(0)} mm
                  {pageDims.rotation > 0 ? ` (putar ${pageDims.rotation}°)` : ''}
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200/80">
              <button
                type="button"
                onClick={() => setViewMode('edit')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  viewMode === 'edit'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                Atur Area
              </button>
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  viewMode === 'preview'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Hasil Crop
              </button>
            </div>

            <button
              type="button"
              onClick={resetFile}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:text-[#0B1426] hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Ganti PDF
            </button>
          </div>
        </div>

        {/* Canvas Workspace */}
        <div className="relative bg-[#EEF2F6] p-4 sm:p-6 min-h-[420px] flex flex-col items-center justify-center">
          {isRendering && (
            <div className="absolute top-3 right-3 z-20 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 border border-slate-200 shadow-xs text-[11px] font-medium text-slate-600">
              <Loader2 className="w-3 h-3 animate-spin text-[#C8102E]" />
              Memuat halaman…
            </div>
          )}

          {/* Hidden working canvas for crisp PDF rendering */}
          <div className={viewMode === 'edit' ? 'relative inline-block shadow-md bg-white select-none touch-none' : 'hidden'}>
            <canvas
              ref={canvasRef}
              className="block max-w-full max-h-[640px] w-auto h-auto pointer-events-none"
            />

            {/* Interactive Crop Overlay */}
            <div
              ref={overlayRef}
              onPointerDown={(e) => startDrag(e, 'draw')}
              className="absolute inset-0 cursor-crosshair"
            >
              {/* Dimmed outside masks (4 clean rectangles around the crop box) */}
              <div
                className="absolute left-0 right-0 top-0 bg-[#0B1426]/45 pointer-events-none"
                style={{ height: `${cropRect.y * 100}%` }}
              />
              <div
                className="absolute left-0 right-0 bottom-0 bg-[#0B1426]/45 pointer-events-none"
                style={{ height: `${Math.max(0, 1 - cropRect.y - cropRect.height) * 100}%` }}
              />
              <div
                className="absolute left-0 bg-[#0B1426]/45 pointer-events-none"
                style={{
                  top: `${cropRect.y * 100}%`,
                  height: `${cropRect.height * 100}%`,
                  width: `${cropRect.x * 100}%`,
                }}
              />
              <div
                className="absolute right-0 bg-[#0B1426]/45 pointer-events-none"
                style={{
                  top: `${cropRect.y * 100}%`,
                  height: `${cropRect.height * 100}%`,
                  width: `${Math.max(0, 1 - cropRect.x - cropRect.width) * 100}%`,
                }}
              />

              {/* Active Crop Rectangle */}
              <div
                onPointerDown={(e) => startDrag(e, 'move')}
                style={{
                  left: `${cropRect.x * 100}%`,
                  top: `${cropRect.y * 100}%`,
                  width: `${cropRect.width * 100}%`,
                  height: `${cropRect.height * 100}%`,
                }}
                className="absolute border-2 border-[#C8102E] cursor-move shadow-[0_0_0_1px_rgba(255,255,255,0.85)]"
              >
                {/* Rule-of-thirds subtle guides while dragging */}
                {isDragging && (
                  <>
                    <div className="absolute inset-y-0 left-1/3 w-px bg-white/60 pointer-events-none" />
                    <div className="absolute inset-y-0 left-2/3 w-px bg-white/60 pointer-events-none" />
                    <div className="absolute inset-x-0 top-1/3 h-px bg-white/60 pointer-events-none" />
                    <div className="absolute inset-x-0 top-2/3 h-px bg-white/60 pointer-events-none" />
                  </>
                )}

                {/* 8 Corner & Edge Resize Handles */}
                {HANDLE_POSITIONS.map(({ dir, className }) => (
                  <div
                    key={dir}
                    onPointerDown={(e) => startDrag(e, 'resize', dir)}
                    style={{ cursor: HANDLE_CURSORS[dir] }}
                    className={`absolute w-3.5 h-3.5 rounded-[3px] bg-white border-2 border-[#C8102E] shadow-xs ${className}`}
                  />
                ))}

                {/* Live Dimensions Pill inside crop area */}
                {outputDimsMm && (
                  <div className="absolute -top-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-[#0B1426] text-white text-[10px] font-mono whitespace-nowrap shadow-xs pointer-events-none">
                    {outputDimsMm.width.toFixed(1)} × {outputDimsMm.height.toFixed(1)} mm
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Cropped Result Preview */}
          {viewMode === 'preview' && previewDataUrl && (
            <div className="flex flex-col items-center gap-3 w-full">
              <div
                className="relative overflow-hidden shadow-md bg-white border border-slate-300"
                style={{
                  width: pageDims
                    ? `min(100%, ${Math.max(
                        180,
                        Math.round(
                          Math.min(540, 620 * ((cropRect.width * pageDims.widthPt) / Math.max(1, cropRect.height * pageDims.heightPt)))
                        )
                      )}px)`
                    : '420px',
                  aspectRatio: pageDims
                    ? `${cropRect.width * pageDims.widthPt} / ${Math.max(1, cropRect.height * pageDims.heightPt)}`
                    : undefined,
                }}
              >
                <img
                  src={previewDataUrl}
                  alt={`Pratinjau hasil crop halaman ${currentPage}`}
                  className="absolute max-w-none select-none pointer-events-none"
                  style={{
                    width: `${(1 / Math.max(0.01, cropRect.width)) * 100}%`,
                    height: `${(1 / Math.max(0.01, cropRect.height)) * 100}%`,
                    left: `${(-cropRect.x / Math.max(0.01, cropRect.width)) * 100}%`,
                    top: `${(-cropRect.y / Math.max(0.01, cropRect.height)) * 100}%`,
                  }}
                />
              </div>
              {outputDimsMm && (
                <p className="text-xs text-slate-600 font-mono">
                  Ukuran halaman hasil: {outputDimsMm.width.toFixed(1)} × {outputDimsMm.height.toFixed(1)} mm
                </p>
              )}
            </div>
          )}

          {/* Helper Hint */}
          {viewMode === 'edit' && (
            <p className="mt-3 text-xs text-slate-500 text-center">
              Tarik titik sudut/tepi untuk mengubah ukuran area, tarik bagian dalam untuk menggeser, atau tarik area luar untuk menggambar ulang.
            </p>
          )}
        </div>

        {/* Bottom Page Navigation Bar */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 bg-white flex items-center justify-center gap-2">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Sebelumnya
            </button>

            <div className="flex items-center gap-1.5 text-xs text-slate-600">
              <span>Halaman</span>
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                onBlur={handleJumpPage}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleJumpPage();
                }}
                className="w-12 px-1.5 py-1 text-center rounded-md border border-slate-300 font-mono text-xs text-[#0B1426] focus:outline-none focus:border-[#0B1426]"
              />
              <span>dari {totalPages}</span>
            </div>

            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Berikutnya
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Right: Crop Settings & Export */}
      <div className="lg:col-span-4 space-y-4">
        {/* Quick Presets */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0B1426] flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[#C8102E]" />
              Pengaturan Crop
            </h3>
            <button
              type="button"
              onClick={() => setCropRect(FULL_CROP_RECT)}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-[#0B1426] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>

          <button
            type="button"
            disabled={isDetecting}
            onClick={handleAutoCrop}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-xs font-semibold text-[#0B1426] border border-slate-200 transition-colors cursor-pointer disabled:opacity-60"
          >
            {isDetecting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C8102E]" />
            ) : (
              <ScanSearch className="w-3.5 h-3.5 text-[#C8102E]" />
            )}
            Deteksi & Potong Tepi Putih Otomatis
          </button>

          <div className="grid grid-cols-3 gap-1.5">
            {[5, 10, 15].map((mm) => (
              <button
                key={mm}
                type="button"
                onClick={() => applyUniformMarginMm(mm)}
                className="px-2 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:text-[#0B1426] hover:bg-slate-50 transition-colors cursor-pointer"
              >
                −{mm} mm
              </button>
            ))}
          </div>

          {/* Exact mm margins */}
          <div className="pt-1 space-y-2">
            <p className="text-xs font-medium text-slate-600">Potong Tepi (mm)</p>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { key: 'top', label: 'Atas' },
                  { key: 'bottom', label: 'Bawah' },
                  { key: 'left', label: 'Kiri' },
                  { key: 'right', label: 'Kanan' },
                ] as const
              ).map(({ key, label }) => (
                <label key={key} className="block space-y-1">
                  <span className="text-[11px] text-slate-500">{label}</span>
                  <div className="relative">
                    <input
                      type="number"
                      min={0}
                      step={0.5}
                      value={marginsMm[key]}
                      onChange={(e) => handleMarginMmChange(key, e.target.value)}
                      className="w-full pr-8 pl-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-mono text-[#0B1426] focus:outline-none focus:border-[#0B1426]"
                    />
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                      mm
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Size comparison */}
          {pageDims && outputDimsMm && (
            <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2.5 text-xs space-y-1">
              <div className="flex justify-between text-slate-500">
                <span>Ukuran Asli</span>
                <span className="font-mono">
                  {pageDims.widthMm.toFixed(1)} × {pageDims.heightMm.toFixed(1)} mm
                </span>
              </div>
              <div className="flex justify-between font-semibold text-[#0B1426]">
                <span>Ukuran Hasil</span>
                <span className="font-mono text-[#C8102E]">
                  {outputDimsMm.width.toFixed(1)} × {outputDimsMm.height.toFixed(1)} mm
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Page Scope & Options */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3.5">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-[#0B1426]">Terapkan ke Halaman</p>
            <div className="space-y-1.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="crop-scope"
                  checked={cropScope === 'all'}
                  onChange={() => setCropScope('all')}
                  className="accent-[#C8102E]"
                />
                <span className="text-slate-700">Semua halaman ({totalPages})</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="crop-scope"
                  checked={cropScope === 'current'}
                  onChange={() => setCropScope('current')}
                  className="accent-[#C8102E]"
                />
                <span className="text-slate-700">Halaman ini saja (hal. {currentPage})</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="crop-scope"
                  checked={cropScope === 'range'}
                  onChange={() => setCropScope('range')}
                  className="accent-[#C8102E]"
                />
                <span className="text-slate-700">Rentang halaman tertentu</span>
              </label>
            </div>

            {cropScope === 'range' && (
              <div className="pt-1 space-y-1">
                <input
                  type="text"
                  value={rangeInput}
                  onChange={(e) => setRangeInput(e.target.value)}
                  placeholder="Contoh: 1-5, 8, 10-12"
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono text-[#0B1426] focus:outline-none focus:border-[#0B1426]"
                />
                <p className="text-[11px] text-slate-500">
                  {targetPages.length > 0
                    ? `Terpilih ${targetPages.length} halaman (${formatPageSelectionSummary(targetPages)})`
                    : 'Masukkan nomor halaman yang valid.'}
                </p>
              </div>
            )}
          </div>

          <label className="flex items-start gap-2 pt-1 border-t border-slate-100 cursor-pointer text-xs">
            <input
              type="checkbox"
              checked={updateMediaBox}
              onChange={(e) => setUpdateMediaBox(e.target.checked)}
              className="mt-0.5 accent-[#C8102E]"
            />
            <span className="text-slate-600 leading-relaxed">
              Potong permanen batas kertas (<span className="font-mono text-[11px]">MediaBox</span>).
              Aktifkan bila aplikasi lain masih menampilkan tepi luar yang terpotong.
            </span>
          </label>
        </div>

        {/* Download Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-600">Nama berkas hasil</span>
            <div className="flex items-center rounded-lg border border-slate-300 overflow-hidden focus-within:border-[#0B1426]">
              <input
                type="text"
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                className="flex-1 min-w-0 px-3 py-2 text-xs text-[#0B1426] focus:outline-none"
              />
              <span className="px-2.5 py-2 bg-slate-50 border-l border-slate-200 text-xs font-mono text-slate-500">
                .pdf
              </span>
            </div>
          </label>

          <button
            type="button"
            disabled={isProcessing || targetPages.length === 0 || isFullPage}
            onClick={handleDownloadCropped}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#0B1426] hover:bg-[#16233E] text-white text-sm font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Memproses PDF...
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Unduh PDF Hasil Crop
              </>
            )}
          </button>

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            {isFullPage
              ? 'Geser garis merah atau pilih preset di atas untuk menentukan area potong.'
              : 'Kualitas asli terjaga 100% — teks vektor, garis, dan resolusi gambar tidak diubah.'}
          </p>
        </div>
      </div>
    </div>
  );
};
