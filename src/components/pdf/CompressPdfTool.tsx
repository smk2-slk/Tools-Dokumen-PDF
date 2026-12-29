import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Download,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  compressPdfDocument,
  compressPdfToTargetSize,
  destroyPdfDoc,
  downloadBlob,
  formatFileSize,
  loadPdfJsDocument,
  pdfBytesToBlob,
  renderPageThumbnailDataUrl,
  sanitizeFilename,
  stripPdfExtension,
} from '../../utils/pdfTools';
import {
  analyzePdfImages,
  compressPdfImagesToTargetSize,
  compressSelectedPdfImages,
  estimateSelectedPdfImages,
  revokeAnalyzedImagePreviews,
  type AnalyzedPdfImage,
  type PdfImageAnalysisResult,
  type SelectiveCompressResult,
  type SelectiveSizeEstimate,
} from '../../utils/pdfImageAnalyzer';
import { FileDropzone } from './FileDropzone';

interface CompressPdfToolProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

type CompressStrategy = 'selective' | 'whole-page';
type WholePageMode = 'target' | 'preset';
type PresetId = 'light' | 'balanced' | 'strong';

const MB_PRESETS = [0.5, 1, 2, 5, 10] as const;

const MAX_DIM_OPTIONS = [
  { value: 1600, label: '1600 px', desc: 'Tajam untuk cetak & layar' },
  { value: 1200, label: '1200 px', desc: 'Seimbang & hemat ukuran' },
  { value: 960, label: '960 px', desc: 'Ringan untuk kirim cepat' },
  { value: 0, label: 'Ukuran asli', desc: 'Hanya turunkan kualitas JPG' },
] as const;

const COMPRESS_PRESETS: ReadonlyArray<{
  id: PresetId;
  label: string;
  desc: string;
  scale: number;
  quality: number;
}> = [
  {
    id: 'light',
    label: 'Ringan',
    desc: 'Teks & foto tetap sangat tajam',
    scale: 1.8,
    quality: 0.78,
  },
  {
    id: 'balanced',
    label: 'Sedang (Direkomendasikan)',
    desc: 'Keseimbangan terbaik ukuran & kejernihan',
    scale: 1.4,
    quality: 0.62,
  },
  {
    id: 'strong',
    label: 'Maksimal',
    desc: 'Ukuran terkecil untuk unggah/kirim cepat',
    scale: 1.05,
    quality: 0.45,
  },
];

function suggestTargetMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb > 12) return '5';
  if (mb > 5) return '2';
  if (mb > 2.2) return '1';
  if (mb > 0.9) return '0.5';
  return String(Math.max(0.1, Number((mb * 0.5).toFixed(1))));
}

function formatFilterLabel(filter: string): string {
  if (filter === 'DCTDecode') return 'JPEG';
  if (filter === 'FlateDecode') return 'Lossless';
  if (filter === 'JPXDecode') return 'JPEG2000';
  if (filter === 'CCITTFaxDecode') return 'Fax';
  if (filter === 'JBIG2Decode') return 'JBIG2';
  return filter;
}

export const CompressPdfTool: React.FC<CompressPdfToolProps> = ({ onNotify }) => {
  const [fileName, setFileName] = useState('');
  const [originalSize, setOriginalSize] = useState(0);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [firstPageThumb, setFirstPageThumb] = useState<string | null>(null);

  const [strategy, setStrategy] = useState<CompressStrategy>('selective');
  const [analysis, setAnalysis] = useState<PdfImageAnalysisResult | null>(null);
  const [selectedRefKeys, setSelectedRefKeys] = useState<string[]>([]);
  const [maxDimension, setMaxDimension] = useState<number>(1200);
  const [selectiveQuality, setSelectiveQuality] = useState<number>(65);
  const [selectiveGrayscale, setSelectiveGrayscale] = useState(false);
  const [selectiveResult, setSelectiveResult] = useState<SelectiveCompressResult | null>(null);
  const [sizeEstimate, setSizeEstimate] = useState<SelectiveSizeEstimate | null>(null);
  const [isEstimating, setIsEstimating] = useState(false);
  const decodedCanvasCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());

  const [wholeMode, setWholeMode] = useState<WholePageMode>('target');
  const [targetMbInput, setTargetMbInput] = useState('2');
  const [presetId, setPresetId] = useState<PresetId>('balanced');
  const [wholeGrayscale, setWholeGrayscale] = useState(false);
  const [wholeResultBytes, setWholeResultBytes] = useState<Uint8Array | null>(null);
  const [wholeResultSize, setWholeResultSize] = useState<number | null>(null);
  const [wholeReachedTarget, setWholeReachedTarget] = useState<boolean | null>(null);
  const [wholeResultMeta, setWholeResultMeta] = useState('');

  const [outputName, setOutputName] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      destroyPdfDoc(pdfDoc);
    };
  }, [pdfDoc]);

  useEffect(() => {
    return () => {
      if (analysis) revokeAnalyzedImagePreviews(analysis.images);
    };
  }, [analysis]);

  // Live debounced compression size estimate for selected images
  useEffect(() => {
    if (!pdfBytes || !analysis || strategy !== 'selective') {
      return;
    }
    if (selectedRefKeys.length === 0) {
      setSizeEstimate({
        currentPdfBytes: analysis.totalPdfBytes,
        estimatedPdfBytes: analysis.totalPdfBytes,
        estimatedSavedBytes: 0,
        estimatedSavedPercent: 0,
        estimatedSelectedAfterBytes: 0,
      });
      setIsEstimating(false);
      return;
    }

    let cancelled = false;
    setIsEstimating(true);
    const timer = window.setTimeout(() => {
      estimateSelectedPdfImages(
        pdfBytes,
        analysis,
        {
          selectedRefKeys,
          maxDimension,
          jpegQuality: selectiveQuality / 100,
          grayscale: selectiveGrayscale,
        },
        decodedCanvasCacheRef.current
      )
        .then((est) => {
          if (!cancelled) setSizeEstimate(est);
        })
        .catch(() => {
          if (!cancelled) setSizeEstimate(null);
        })
        .finally(() => {
          if (!cancelled) setIsEstimating(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pdfBytes, analysis, strategy, selectedRefKeys, maxDimension, selectiveQuality, selectiveGrayscale]);

  const activePreset = COMPRESS_PRESETS.find((p) => p.id === presetId) ?? COMPRESS_PRESETS[1];
  const parsedTargetMb = Number(targetMbInput.replace(',', '.'));
  const isTargetValid = Number.isFinite(parsedTargetMb) && parsedTargetMb >= 0.05;
  const targetBytes = isTargetValid ? Math.round(parsedTargetMb * 1024 * 1024) : 0;
  const originalMb = originalSize / (1024 * 1024);

  const compressibleImages = useMemo(
    () => (analysis ? analysis.images.filter((i) => i.canCompressInPlace) : []),
    [analysis]
  );

  const selectedImagesTotalBytes = useMemo(() => {
    if (!analysis) return 0;
    const set = new Set(selectedRefKeys);
    return analysis.images
      .filter((i) => set.has(i.refKey))
      .reduce((sum, i) => sum + i.byteSize, 0);
  }, [analysis, selectedRefKeys]);

  const clearWholeResult = () => {
    setWholeResultBytes(null);
    setWholeResultSize(null);
    setWholeReachedTarget(null);
    setWholeResultMeta('');
  };

  const handleSelectFile = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      onNotify('Format tidak sesuai', 'Pilih berkas dengan format .pdf.', 'error');
      return;
    }

    setIsLoading(true);
    setSelectiveResult(null);
    clearWholeResult();
    setFirstPageThumb(null);

    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);

      const [doc, analyzed] = await Promise.all([
        loadPdfJsDocument(bytes),
        analyzePdfImages(bytes),
      ]);

      if (analysis) revokeAnalyzedImagePreviews(analysis.images);
      decodedCanvasCacheRef.current.clear();
      setSizeEstimate(null);

      setPdfDoc((prev) => {
        destroyPdfDoc(prev);
        return doc;
      });
      setPdfBytes(bytes);
      setAnalysis(analyzed);
      setFileName(file.name);
      setOriginalSize(file.size);
      setTotalPages(doc.numPages);
      setTargetMbInput(suggestTargetMb(file.size));
      setOutputName(`${stripPdfExtension(file.name)}_kompres`);

      // Auto-select heavy compressible images (>= 100 KB), or top 3 if all are smaller
      const canDo = analyzed.images.filter((img) => img.canCompressInPlace);
      const heavy = canDo.filter((img) => img.byteSize >= 100 * 1024);
      const autoSelected = heavy.length > 0 ? heavy : canDo.slice(0, 3);
      setSelectedRefKeys(autoSelected.map((img) => img.refKey));

      // Default to image analysis when compressible images exist, else whole-page mode
      setStrategy(canDo.length > 0 ? 'selective' : 'whole-page');

      try {
        const thumb = await renderPageThumbnailDataUrl(doc, 1, 240);
        setFirstPageThumb(thumb);
      } catch {
        // Optional thumbnail
      }

      if (analyzed.images.length > 0) {
        onNotify(
          'Analisis PDF selesai',
          `Ditemukan ${analyzed.images.length} gambar (${Math.round(
            analyzed.imageSharePercent
          )}% dari total ukuran PDF).`,
          'success'
        );
      } else {
        onNotify(
          'Tidak ada gambar tersemat',
          'Ukuran PDF berasal dari teks/vektor. Gunakan mode Seluruh Halaman untuk mengompres.',
          'info'
        );
      }
    } catch (err) {
      console.error('Gagal menganalisis PDF:', err);
      onNotify('Gagal membuka PDF', 'Pastikan berkas PDF tidak rusak atau terkunci sandi.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const resetFile = () => {
    destroyPdfDoc(pdfDoc);
    if (analysis) revokeAnalyzedImagePreviews(analysis.images);
    decodedCanvasCacheRef.current.clear();
    setSizeEstimate(null);
    setPdfDoc(null);
    setPdfBytes(null);
    setAnalysis(null);
    setSelectedRefKeys([]);
    setFileName('');
    setOriginalSize(0);
    setTotalPages(0);
    setFirstPageThumb(null);
    setSelectiveResult(null);
    clearWholeResult();
    setOutputName('');
  };

  const toggleImageSelection = (img: AnalyzedPdfImage) => {
    if (!img.canCompressInPlace) return;
    setSelectedRefKeys((prev) =>
      prev.includes(img.refKey) ? prev.filter((k) => k !== img.refKey) : [...prev, img.refKey]
    );
    setSelectiveResult(null);
  };

  const selectOnlyLarge = (minBytes: number) => {
    setSelectedRefKeys(
      compressibleImages.filter((i) => i.byteSize >= minBytes).map((i) => i.refKey)
    );
    setSelectiveResult(null);
  };

  const handleCompressSelective = async () => {
    if (!pdfBytes || selectedRefKeys.length === 0) {
      onNotify('Belum ada gambar dipilih', 'Pilih minimal satu gambar untuk dikompres.', 'info');
      return;
    }

    setIsCompressing(true);
    setProgressText(`Mengompres 0/${selectedRefKeys.length} gambar...`);
    try {
      const res = await compressSelectedPdfImages(pdfBytes, {
        selectedRefKeys,
        maxDimension,
        jpegQuality: selectiveQuality / 100,
        grayscale: selectiveGrayscale,
        onProgress: (current, total) =>
          setProgressText(`Mengompres ${current}/${total} gambar...`),
      });

      setSelectiveResult(res);
      const savedTotal = originalSize - res.bytes.byteLength;
      if (savedTotal > 0) {
        const pct = Math.round((savedTotal / originalSize) * 100);
        onNotify(
          'Gambar berhasil dikompres',
          `${res.compressedCount} gambar dioptimalkan. Ukuran PDF turun ${pct}% menjadi ${formatFileSize(
            res.bytes.byteLength
          )}.`,
          'success'
        );
      } else {
        onNotify(
          'Gambar sudah ringkas',
          'Coba turunkan batas resolusi atau kualitas JPG untuk ukuran lebih kecil.',
          'info'
        );
      }
    } catch (err) {
      console.error('Gagal mengompres gambar terpilih:', err);
      onNotify('Kompresi gagal', 'Terjadi kesalahan saat mengganti gambar di dalam PDF.', 'error');
    } finally {
      setIsCompressing(false);
      setProgressText(null);
    }
  };

  const handleSmartTargetCompress = async (mbTarget: number) => {
    if (!pdfBytes || !analysis) return;
    const bytesTarget = Math.round(mbTarget * 1024 * 1024);
    setIsCompressing(true);
    setProgressText(`Mencari kualitas tertinggi untuk ≤ ${mbTarget} MB...`);
    try {
      const res = await compressPdfImagesToTargetSize(pdfBytes, analysis, bytesTarget, {
        grayscale: selectiveGrayscale,
        onProgress: (txt) => setProgressText(txt),
        canvasCache: decodedCanvasCacheRef.current,
      });

      setSelectiveResult({
        bytes: res.bytes,
        compressedCount: res.compressedCount,
        skippedCount: analysis.images.length - res.compressedCount,
        bytesSaved: res.bytesSaved,
        perImageResults: res.perImageResults,
      });

      if (res.usedMaxDimension > 0) {
        setMaxDimension(res.usedMaxDimension);
      }
      if (res.usedQuality < 1) {
        setSelectiveQuality(Math.round(res.usedQuality * 100));
      }

      if (res.reachedTarget) {
        onNotify(
          `Target ≤ ${mbTarget} MB tercapai`,
          `Teks tetap tajam (vektor asli). ${res.compressedCount} gambar dikompres → ${formatFileSize(
            res.bytes.byteLength
          )}.`,
          'success'
        );
      } else {
        onNotify(
          'Belum muat di teks tajam saja',
          res.cannotFitReason ||
            `Ukuran terkecil dengan teks tetap tajam: ${formatFileSize(
              res.bytes.byteLength
            )}. Coba aktifkan Hitam-Putih atau gunakan tab Seluruh Halaman (mode Hitam-Putih).`,
          'info'
        );
      }
    } catch (err) {
      console.error('Gagal kompres target cerdas:', err);
      onNotify('Kompresi gagal', 'Terjadi kesalahan saat menyesuaikan gambar ke target MB.', 'error');
    } finally {
      setIsCompressing(false);
      setProgressText(null);
    }
  };

  const handleCompressWholePage = async () => {
    if (!pdfDoc) return;
    if (wholeMode === 'target' && !isTargetValid) {
      onNotify('Target tidak valid', 'Masukkan target ukuran dalam MB (minimal 0,05 MB).', 'info');
      return;
    }

    setIsCompressing(true);
    try {
      if (wholeMode === 'target') {
        setProgressText('Menghitung pengaturan...');
        const res = await compressPdfToTargetSize(
          pdfDoc,
          targetBytes,
          wholeGrayscale,
          (current, total, phase) => {
            if (phase === 'probing') setProgressText('Menyesuaikan target MB...');
            else if (phase === 'adjusting') setProgressText(`Menyesuaikan (${current}/${total})...`);
            else setProgressText(`Mengompres ${current}/${total}...`);
          }
        );

        setWholeResultBytes(res.bytes);
        setWholeResultSize(res.bytes.byteLength);
        setWholeReachedTarget(res.reachedTarget);
        setWholeResultMeta(
          `Target maks. ${parsedTargetMb.toLocaleString('id-ID')} MB · Kualitas ${Math.round(
            res.usedQuality * 100
          )}%${wholeGrayscale ? ' · Hitam-Putih' : ''}`
        );

        onNotify(
          res.reachedTarget ? 'Target ukuran tercapai' : 'Ukuran terkecil tercapai',
          `Ukuran hasil: ${formatFileSize(res.bytes.byteLength)}.`,
          res.reachedTarget ? 'success' : 'info'
        );
      } else {
        setProgressText(`Mengompres 0/${totalPages}...`);
        const compressed = await compressPdfDocument(pdfDoc, {
          scale: activePreset.scale,
          jpegQuality: activePreset.quality,
          grayscale: wholeGrayscale,
          onProgress: (current, total) => setProgressText(`Mengompres ${current}/${total}...`),
        });

        setWholeResultBytes(compressed);
        setWholeResultSize(compressed.byteLength);
        setWholeReachedTarget(null);
        setWholeResultMeta(`Tingkat ${activePreset.label}${wholeGrayscale ? ' · Hitam-Putih' : ''}`);
        onNotify(
          'Kompresi selesai',
          `Ukuran hasil: ${formatFileSize(compressed.byteLength)}.`,
          compressed.byteLength < originalSize ? 'success' : 'info'
        );
      }
    } catch (err) {
      console.error('Gagal mengompres PDF:', err);
      onNotify('Kompresi gagal', 'Terjadi kesalahan saat memproses halaman PDF.', 'error');
    } finally {
      setIsCompressing(false);
      setProgressText(null);
    }
  };

  const handleDownloadBytes = (bytes: Uint8Array) => {
    const filename = `${sanitizeFilename(outputName, 'PDF_Kompres_SMK2')}.pdf`;
    downloadBlob(pdfBytesToBlob(bytes), filename);
    onNotify('PDF diunduh', `Berkas disimpan sebagai ${filename}.`, 'success');
  };

  if (!pdfDoc || !analysis) {
    return (
      <FileDropzone
        title={isLoading ? 'Menganalisis isi & gambar PDF...' : 'Pilih berkas PDF untuk dianalisis & dikompres'}
        subtitle="Sistem akan mendeteksi gambar mana yang membuat ukuran PDF besar sehingga Anda bisa mengompres gambar tersebut saja tanpa menurunkan ketajaman teks."
        buttonLabel={isLoading ? 'Menganalisis...' : 'Pilih Berkas PDF'}
        onFilesSelected={handleSelectFile}
      />
    );
  }

  const selectiveNewSize = selectiveResult ? selectiveResult.bytes.byteLength : null;
  const selectiveSavedPct =
    selectiveNewSize !== null && originalSize > 0
      ? Math.round(((originalSize - selectiveNewSize) / originalSize) * 100)
      : null;

  const wholeSavedPct =
    wholeResultSize !== null && originalSize > 0
      ? Math.round(((originalSize - wholeResultSize) / originalSize) * 100)
      : null;

  return (
    <div className="space-y-5">
      {/* Top Document Bar & Analysis Breakdown */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-[#0B1426] truncate">
              {fileName}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {totalPages} halaman · {formatFileSize(originalSize)} · {analysis.images.length} gambar
              tersemat
            </p>
          </div>
          <button
            type="button"
            onClick={resetFile}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Ganti Berkas</span>
          </button>
        </div>

        {/* Composition Bar */}
        <div className="space-y-2 pt-1">
          <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden flex">
            <div
              className="h-full bg-[#C8102E] transition-all duration-300"
              style={{ width: `${Math.max(0, Math.min(100, analysis.imageSharePercent))}%` }}
              aria-hidden="true"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-xs tabular-nums">
            <span className="inline-flex items-center gap-2 text-slate-700">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#C8102E] shrink-0" aria-hidden="true" />
              <span>
                Gambar tersemat:{' '}
                <strong className="font-semibold text-[#0B1426]">
                  {formatFileSize(analysis.totalImageBytes)}
                </strong>{' '}
                ({analysis.imageSharePercent.toFixed(analysis.imageSharePercent >= 10 ? 0 : 1)}%)
              </span>
            </span>
            <span className="inline-flex items-center gap-2 text-slate-600">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-300 shrink-0" aria-hidden="true" />
              <span>
                Teks, font &amp; struktur lain:{' '}
                <strong className="font-medium text-[#0B1426]">
                  {formatFileSize(analysis.otherBytes)}
                </strong>{' '}
                ({Math.max(0, 100 - analysis.imageSharePercent).toFixed(0)}%)
              </span>
            </span>
          </div>
        </div>

        {/* Strategy Switcher */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setStrategy('selective')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                strategy === 'selective'
                  ? 'bg-white text-[#0B1426] shadow-sm'
                  : 'text-slate-600 hover:text-[#0B1426]'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Analisa &amp; Gambar ({analysis.images.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setStrategy('whole-page')}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                strategy === 'whole-page'
                  ? 'bg-white text-[#0B1426] shadow-sm'
                  : 'text-slate-600 hover:text-[#0B1426]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Seluruh Halaman</span>
            </button>
          </div>
          <span className="text-xs text-slate-500">
            {strategy === 'selective'
              ? 'Teks, tabel & tautan tetap tajam dan bisa diseleksi.'
              : 'Kompres seluruh halaman dengan target ukuran MB.'}
          </span>
        </div>
      </section>

      {strategy === 'selective' ? (
        /* SELECTIVE IMAGE ANALYSIS & COMPRESSION */
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#0B1426]">
                  Daftar Gambar (Diurutkan Terbesar)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {selectedRefKeys.length} dipilih · {formatFileSize(selectedImagesTotalBytes)} dari{' '}
                  {formatFileSize(analysis.totalImageBytes)} total gambar
                </p>
              </div>
              {compressibleImages.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => selectOnlyLarge(200 * 1024)}
                    className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer whitespace-nowrap"
                  >
                    &gt; 200 KB
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRefKeys(compressibleImages.map((i) => i.refKey));
                      setSelectiveResult(null);
                    }}
                    className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer whitespace-nowrap"
                  >
                    Pilih Semua
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRefKeys([]);
                      setSelectiveResult(null);
                    }}
                    className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer whitespace-nowrap"
                  >
                    Kosongkan
                  </button>
                </div>
              )}
            </div>

            {analysis.images.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <p className="text-sm text-slate-600">
                  Tidak ditemukan gambar tersemat di dalam PDF ini. Ukuran berkas kemungkinan besar
                  berasal dari teks, font, atau grafik vektor.
                </p>
                <button
                  type="button"
                  onClick={() => setStrategy('whole-page')}
                  className="px-4 py-2 rounded-lg bg-[#0B1426] text-white text-xs font-semibold hover:bg-[#172540] cursor-pointer"
                >
                  Pindah ke Mode Seluruh Halaman
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-[640px] overflow-y-auto">
                {analysis.images.map((img) => {
                  const isSelected = selectedRefKeys.includes(img.refKey);
                  const perRes = selectiveResult?.perImageResults[img.refKey];
                  const savedPct =
                    perRes && perRes.compressed && perRes.before > 0
                      ? Math.round(((perRes.before - perRes.after) / perRes.before) * 100)
                      : null;

                  return (
                    <li
                      key={img.refKey}
                      onClick={() => toggleImageSelection(img)}
                      className={`px-4 sm:px-5 py-3.5 flex items-center gap-3.5 transition-colors ${
                        img.canCompressInPlace
                          ? isSelected
                            ? 'bg-[#FEF2F2]/40 hover:bg-[#FEF2F2]/60 cursor-pointer'
                            : 'hover:bg-slate-50 cursor-pointer'
                          : 'bg-slate-50/60 opacity-75'
                      }`}
                    >
                      {/* Selection Checkbox */}
                      <span
                        className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                          !img.canCompressInPlace
                            ? 'border border-slate-200 bg-slate-100 text-transparent'
                            : isSelected
                              ? 'bg-[#C8102E] text-white'
                              : 'border border-slate-300 bg-white text-transparent'
                        }`}
                        aria-hidden="true"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </span>

                      {/* Image Thumbnail */}
                      <div className="w-14 h-14 rounded-lg border border-slate-200 bg-slate-100 overflow-hidden flex items-center justify-center shrink-0">
                        {img.previewUrl ? (
                          <img
                            src={img.previewUrl}
                            alt={`Gambar halaman ${img.pages.join(', ') || '-'}`}
                            className="w-full h-full object-cover bg-white"
                            draggable={false}
                          />
                        ) : (
                          <ImageIcon className="w-5 h-5 text-slate-400" />
                        )}
                      </div>

                      {/* Details */}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[#0B1426] tabular-nums">
                            {img.pages.length > 0
                              ? img.pages.length <= 4
                                ? `Halaman ${img.pages.join(', ')}`
                                : `Halaman ${img.pages.slice(0, 3).join(', ')} (+${
                                    img.pages.length - 3
                                  })`
                              : `Objek #${img.objectNumber}`}
                          </span>
                          <span className="font-mono text-sm font-bold text-[#0B1426] tabular-nums">
                            {formatFileSize(img.byteSize)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 tabular-nums">
                          <span>
                            {img.width}×{img.height} px
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatFilterLabel(img.filter)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{img.sharePercent.toFixed(img.sharePercent >= 10 ? 0 : 1)}% dari PDF</span>
                          {!img.canCompressInPlace && img.unsupportedReason && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-700 font-medium">
                                Dilewati ({img.unsupportedReason})
                              </span>
                            </>
                          )}
                        </div>

                        {/* Share bar */}
                        <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              isSelected ? 'bg-[#C8102E]' : 'bg-slate-400'
                            }`}
                            style={{ width: `${Math.max(2, Math.min(100, img.sharePercent))}%` }}
                          />
                        </div>

                        {perRes && (
                          <p
                            className={`text-[11px] font-medium tabular-nums pt-0.5 ${
                              perRes.compressed ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {perRes.compressed
                              ? `Hasil: ${formatFileSize(perRes.before)} → ${formatFileSize(
                                  perRes.after
                                )} (hemat ${savedPct}%)`
                              : 'Sudah lebih kecil dari hasil kompresi (tidak diubah)'}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Selective Compression Controls */}
          <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 lg:sticky lg:top-24">
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700">
                Batas dimensi gambar
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {MAX_DIM_OPTIONS.map((opt) => {
                  const active = maxDimension === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setMaxDimension(opt.value);
                        setSelectiveResult(null);
                      }}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B1426] bg-[#0B1426] text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block text-xs font-semibold tabular-nums">{opt.label}</span>
                      <span
                        className={`block text-[10px] mt-0.5 leading-tight ${
                          active ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {opt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="sel-quality" className="font-medium text-slate-700">
                  Kualitas JPG gambar
                </label>
                <span className="font-mono tabular-nums font-semibold text-[#0B1426]">
                  {selectiveQuality}%
                </span>
              </div>
              <input
                id="sel-quality"
                type="range"
                min={35}
                max={90}
                step={5}
                value={selectiveQuality}
                onChange={(e) => {
                  setSelectiveQuality(Number(e.target.value));
                  setSelectiveResult(null);
                }}
                className="w-full accent-[#0B1426]"
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={selectiveGrayscale}
                onChange={(e) => {
                  setSelectiveGrayscale(e.target.checked);
                  setSelectiveResult(null);
                }}
                className="mt-0.5 rounded border-slate-300 accent-[#C8102E]"
              />
              <span>
                <span className="block font-medium text-[#0B1426]">Hitam-putih gambar terpilih</span>
                <span className="block text-[11px] text-slate-500 mt-0.5">
                  Teks tetap utuh, hanya gambar yang dipilih diubah ke abu-abu.
                </span>
              </span>
            </label>

            {/* Live Current vs Estimated Size Preview */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between text-xs tabular-nums">
                <span className="text-slate-600">Ukuran saat ini</span>
                <span className="font-mono font-semibold text-[#0B1426]">
                  {formatFileSize(originalSize)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs tabular-nums pt-2 border-t border-slate-200/80">
                <span className="text-slate-600">Estimasi setelah kompres</span>
                {isEstimating ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>Menghitung...</span>
                  </span>
                ) : sizeEstimate ? (
                  <span
                    className={`font-mono font-bold ${
                      sizeEstimate.estimatedSavedPercent > 0
                        ? 'text-emerald-700'
                        : 'text-[#0B1426]'
                    }`}
                  >
                    ~{formatFileSize(sizeEstimate.estimatedPdfBytes)}
                  </span>
                ) : (
                  <span className="font-mono text-slate-400">-</span>
                )}
              </div>
              {!isEstimating && sizeEstimate && selectedRefKeys.length > 0 && (
                <p
                  className={`text-[11px] tabular-nums ${
                    sizeEstimate.estimatedSavedPercent > 0
                      ? 'text-emerald-700 font-medium'
                      : 'text-slate-500'
                  }`}
                >
                  {sizeEstimate.estimatedSavedPercent > 0
                    ? `Perkiraan hemat ~${sizeEstimate.estimatedSavedPercent}% (~${formatFileSize(
                        sizeEstimate.estimatedSavedBytes
                      )})`
                    : 'Ukuran sudah optimal untuk pengaturan ini.'}
                </p>
              )}
              {selectedRefKeys.length === 0 && (
                <p className="text-[11px] text-slate-500">
                  Pilih gambar di sebelah kiri untuk melihat estimasi penghematan.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sel-output" className="block text-xs font-medium text-slate-700">
                Nama berkas keluaran
              </label>
              <div className="flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-[#0B1426] focus-within:ring-1 focus-within:ring-[#0B1426] overflow-hidden">
                <input
                  id="sel-output"
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  className="flex-1 min-w-0 px-3 py-2 text-sm text-[#0B1426] focus:outline-none"
                />
                <span className="pr-3 text-xs font-mono text-slate-400 select-none">.pdf</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCompressSelective}
              disabled={isCompressing || selectedRefKeys.length === 0}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C8102E] text-white text-sm font-medium hover:bg-[#a60d26] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
            >
              {isCompressing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{progressText || 'Mengompres...'}</span>
                </>
              ) : (
                <span>Kompres {selectedRefKeys.length} Gambar Terpilih</span>
              )}
            </button>

            {originalSize > 5 * 1024 * 1024 && compressibleImages.length > 0 && (
              <button
                type="button"
                onClick={() => void handleSmartTargetCompress(5)}
                disabled={isCompressing}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-[#0B1426] bg-white text-[#0B1426] text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>Otomatis Target ≤ 5 MB (Teks Tetap Tajam)</span>
              </button>
            )}

            {selectiveResult && selectiveNewSize !== null && (
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 p-3 rounded-lg bg-slate-50 border border-slate-200 tabular-nums">
                  <div>
                    <span className="block text-[10px] text-slate-500">Awal</span>
                    <span className="font-mono text-sm font-semibold text-slate-700">
                      {formatFileSize(originalSize)}
                    </span>
                  </div>
                  <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                  <div>
                    <span className="block text-[10px] text-slate-500">Hasil</span>
                    <span
                      className={`font-mono text-sm font-bold ${
                        selectiveSavedPct !== null && selectiveSavedPct > 0
                          ? 'text-emerald-700'
                          : 'text-[#0B1426]'
                      }`}
                    >
                      {formatFileSize(selectiveNewSize)}
                    </span>
                  </div>
                </div>

                {selectiveSavedPct !== null && selectiveSavedPct > 0 ? (
                  <p className="text-xs font-medium text-emerald-700 tabular-nums">
                    Hemat {selectiveSavedPct}% ({formatFileSize(originalSize - selectiveNewSize)}) ·{' '}
                    {selectiveResult.compressedCount} gambar dikompres.
                  </p>
                ) : (
                  <p className="text-xs text-amber-700">
                    Tidak ada pengurangan ukuran lebih lanjut. Coba turunkan dimensi atau kualitas JPG.
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => handleDownloadBytes(selectiveResult.bytes)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0B1426] text-white text-sm font-medium hover:bg-[#172540] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  <span>Unduh PDF Hasil</span>
                </button>
              </div>
            )}
          </aside>
        </div>
      ) : (
        /* WHOLE-PAGE TARGET MB / PRESET COMPRESSION */
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_350px] gap-6 items-start">
          <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row items-center sm:items-start gap-6">
            <div className="w-40 shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-2">
              <div className="aspect-[3/4] bg-white rounded overflow-hidden flex items-center justify-center">
                {firstPageThumb ? (
                  <img
                    src={firstPageThumb}
                    alt="Pratinjau halaman pertama"
                    className={`w-full h-full object-contain ${wholeGrayscale ? 'grayscale' : ''}`}
                  />
                ) : (
                  <FileText className="w-8 h-8 text-slate-300" />
                )}
              </div>
              <p className="mt-2 text-center text-[11px] font-mono text-slate-500 tabular-nums">
                Halaman 1 dari {totalPages}
              </p>
            </div>

            <div className="flex-1 w-full space-y-5">
              {wholeResultSize === null ? (
                <div className="space-y-3">
                  <h3 className="font-display text-sm font-semibold text-[#0B1426]">
                    Kompres Seluruh Halaman
                  </h3>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {wholeMode === 'target' && isTargetValid ? (
                      <>
                        Berkas akan disesuaikan agar berukuran maksimal{' '}
                        <strong className="font-semibold text-[#0B1426] tabular-nums">
                          {parsedTargetMb.toLocaleString('id-ID')} MB
                        </strong>{' '}
                        dengan kualitas setinggi mungkin.
                      </>
                    ) : (
                      <>
                        Pilih target ukuran MB atau tingkat kompresi cepat di samping, lalu tekan{' '}
                        <strong className="font-semibold text-[#0B1426]">Kompres PDF</strong>.
                      </>
                    )}
                  </p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Mode ini cocok untuk dokumen hasil scan atau jika perlu mengejar batas MB
                    tertentu. Jika ingin teks tetap dapat diseleksi, gunakan tab{' '}
                    <strong>Analisa &amp; Gambar</strong>.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-[#0B1426]">
                      Hasil Kompresi
                    </h3>
                    {wholeResultMeta && (
                      <p className="text-xs text-slate-500 mt-0.5 tabular-nums">{wholeResultMeta}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
                    <div>
                      <p className="text-xs text-slate-500">Ukuran awal</p>
                      <p className="mt-0.5 font-mono text-lg font-semibold text-slate-700 tabular-nums">
                        {formatFileSize(originalSize)}
                      </p>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-400 hidden sm:block" />
                    <div>
                      <p className="text-xs text-slate-500">Ukuran hasil</p>
                      <p
                        className={`mt-0.5 font-mono text-lg font-bold tabular-nums ${
                          wholeSavedPct !== null && wholeSavedPct > 0
                            ? 'text-emerald-700'
                            : 'text-[#0B1426]'
                        }`}
                      >
                        {formatFileSize(wholeResultSize)}
                      </p>
                    </div>
                  </div>

                  {wholeReachedTarget === false ? (
                    <p className="text-sm text-amber-700">
                      Target <strong className="tabular-nums">{parsedTargetMb.toLocaleString('id-ID')} MB</strong>{' '}
                      belum tercapai. Ini ukuran paling kecil yang masih terbaca — coba aktifkan{' '}
                      <strong>Mode Hitam-Putih</strong>.
                    </p>
                  ) : wholeSavedPct !== null && wholeSavedPct > 0 ? (
                    <p className="text-sm font-medium text-emerald-700 tabular-nums">
                      {wholeReachedTarget ? 'Target tercapai · ' : ''}
                      Ukuran berkas diperkecil {wholeSavedPct}% (hemat{' '}
                      {formatFileSize(originalSize - wholeResultSize)}).
                    </p>
                  ) : (
                    <p className="text-sm text-amber-700">
                      Hasil kompresi tidak lebih kecil dari berkas asli.
                    </p>
                  )}

                  {wholeResultBytes && (
                    <button
                      type="button"
                      onClick={() => handleDownloadBytes(wholeResultBytes)}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#0B1426] text-white text-sm font-medium hover:bg-[#172540] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-4 h-4" />
                      <span>Unduh PDF Hasil Kompresi</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 lg:sticky lg:top-24">
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700">Mode kompresi</span>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setWholeMode('target');
                    clearWholeResult();
                  }}
                  className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    wholeMode === 'target'
                      ? 'bg-white text-[#0B1426] shadow-sm'
                      : 'text-slate-600 hover:text-[#0B1426]'
                  }`}
                >
                  Target MB
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWholeMode('preset');
                    clearWholeResult();
                  }}
                  className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    wholeMode === 'preset'
                      ? 'bg-white text-[#0B1426] shadow-sm'
                      : 'text-slate-600 hover:text-[#0B1426]'
                  }`}
                >
                  Tingkat Cepat
                </button>
              </div>
            </div>

            {wholeMode === 'target' ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label htmlFor="target-mb-input" className="block text-xs font-medium text-slate-700">
                    Turunkan ukuran maksimal ke
                  </label>
                  <div className="flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-[#0B1426] focus-within:ring-1 focus-within:ring-[#0B1426] overflow-hidden">
                    <input
                      id="target-mb-input"
                      type="number"
                      min={0.1}
                      step={0.1}
                      inputMode="decimal"
                      value={targetMbInput}
                      onChange={(e) => {
                        setTargetMbInput(e.target.value);
                        clearWholeResult();
                      }}
                      className="flex-1 min-w-0 px-3 py-2 text-sm font-mono tabular-nums text-[#0B1426] focus:outline-none"
                    />
                    <span className="pr-3 text-xs font-mono font-semibold text-slate-500 select-none">
                      MB
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {MB_PRESETS.map((mb) => {
                    const isActive = isTargetValid && Math.abs(parsedTargetMb - mb) < 0.001;
                    const isBiggerOrEqual = mb >= originalMb;
                    return (
                      <button
                        key={mb}
                        type="button"
                        onClick={() => {
                          setTargetMbInput(String(mb));
                          clearWholeResult();
                        }}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono tabular-nums font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          isActive
                            ? 'border-[#0B1426] bg-[#0B1426] text-white'
                            : isBiggerOrEqual
                              ? 'border-slate-200 bg-slate-50 text-slate-400 hover:text-slate-600'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400'
                        }`}
                      >
                        {mb.toLocaleString('id-ID')} MB
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {COMPRESS_PRESETS.map((preset) => {
                  const active = presetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setPresetId(preset.id);
                        clearWholeResult();
                      }}
                      className={`w-full px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#0B1426] bg-[#0B1426] text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block text-xs font-semibold">{preset.label}</span>
                      <span
                        className={`block text-[11px] mt-0.5 ${
                          active ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {preset.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={wholeGrayscale}
                onChange={(e) => {
                  setWholeGrayscale(e.target.checked);
                  clearWholeResult();
                }}
                className="mt-0.5 rounded border-slate-300 accent-[#C8102E]"
              />
              <span>
                <span className="block font-medium text-[#0B1426]">Mode Hitam-Putih</span>
                <span className="block text-[11px] text-slate-500 mt-0.5">
                  Mengecilkan ukuran lebih jauh untuk dokumen scan teks.
                </span>
              </span>
            </label>

            <div className="space-y-1.5">
              <label htmlFor="compress-output" className="block text-xs font-medium text-slate-700">
                Nama berkas keluaran
              </label>
              <div className="flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-[#0B1426] focus-within:ring-1 focus-within:ring-[#0B1426] overflow-hidden">
                <input
                  id="compress-output"
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  className="flex-1 min-w-0 px-3 py-2 text-sm text-[#0B1426] focus:outline-none"
                />
                <span className="pr-3 text-xs font-mono text-slate-400 select-none">.pdf</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCompressWholePage}
              disabled={isCompressing || (wholeMode === 'target' && !isTargetValid)}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C8102E] text-white text-sm font-medium hover:bg-[#a60d26] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
            >
              {isCompressing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{progressText || 'Mengompres...'}</span>
                </>
              ) : (
                <span>
                  {wholeResultBytes
                    ? 'Kompres Ulang PDF'
                    : wholeMode === 'target' && isTargetValid
                      ? `Kompres ke ≤ ${parsedTargetMb.toLocaleString('id-ID')} MB`
                      : 'Kompres PDF'}
                </span>
              )}
            </button>
          </aside>
        </div>
      )}
    </div>
  );
};
