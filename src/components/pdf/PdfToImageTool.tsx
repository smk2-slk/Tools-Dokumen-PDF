import React, { useEffect, useState } from 'react';
import { Check, Download, FileArchive, Loader2, RefreshCw } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  convertPdfPagesToImagesZip,
  destroyPdfDoc,
  downloadBlob,
  formatFileSize,
  loadPdfJsDocument,
  renderPageThumbnailDataUrl,
  renderPageToImageBlob,
  sanitizeFilename,
  stripPdfExtension,
} from '../../utils/pdfTools';
import { FileDropzone } from './FileDropzone';

interface PdfToImageToolProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

const SCALE_OPTIONS = [
  { value: 1.5, label: 'Standar', desc: 'Ukuran paling kecil (~110 DPI)' },
  { value: 2, label: 'Tinggi', desc: 'Seimbang & jelas (~150 DPI)' },
  { value: 3, label: 'Cetak', desc: 'Sangat tajam (~220 DPI)' },
] as const;

export const PdfToImageTool: React.FC<PdfToImageToolProps> = ({ onNotify }) => {
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [scale, setScale] = useState<number>(1.5);
  const [jpgQuality, setJpgQuality] = useState<number>(80);
  const [isLoading, setIsLoading] = useState(false);
  const [isConverting, setIsConverting] = useState(false);
  const [downloadingPage, setDownloadingPage] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);

  useEffect(() => {
    return () => {
      destroyPdfDoc(pdfDoc);
    };
  }, [pdfDoc]);

  useEffect(() => {
    if (!pdfDoc || totalPages === 0) return;
    let cancelled = false;

    const loadThumbs = async () => {
      const batchLimit = Math.min(totalPages, 120);
      for (let p = 1; p <= batchLimit; p++) {
        if (cancelled) return;
        try {
          const url = await renderPageThumbnailDataUrl(pdfDoc, p, 240);
          if (cancelled) return;
          setThumbnails((prev) => (prev[p] ? prev : { ...prev, [p]: url }));
        } catch {
          // Ignore individual thumbnail failure
        }
      }
    };

    void loadThumbs();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, totalPages]);

  const handleSelectFile = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      onNotify('Format tidak sesuai', 'Pilih berkas dengan format .pdf.', 'error');
      return;
    }

    setIsLoading(true);
    setThumbnails({});
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const doc = await loadPdfJsDocument(bytes);

      setPdfDoc((prev) => {
        destroyPdfDoc(prev);
        return doc;
      });
      setFileName(file.name);
      setFileSize(file.size);
      setTotalPages(doc.numPages);
      setSelectedPages(Array.from({ length: doc.numPages }, (_, i) => i + 1));
    } catch (err) {
      console.error('Gagal membuka PDF:', err);
      onNotify('Gagal membuka PDF', 'Pastikan berkas PDF tidak rusak atau terkunci sandi.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const resetFile = () => {
    destroyPdfDoc(pdfDoc);
    setPdfDoc(null);
    setFileName('');
    setFileSize(0);
    setTotalPages(0);
    setThumbnails({});
    setSelectedPages([]);
  };

  const togglePage = (pageNum: number) => {
    setSelectedPages((prev) =>
      prev.includes(pageNum)
        ? prev.filter((p) => p !== pageNum)
        : [...prev, pageNum].sort((a, b) => a - b)
    );
  };

  const handleDownloadSingle = async (pageNum: number) => {
    if (!pdfDoc) return;
    setDownloadingPage(pageNum);
    try {
      const blob = await renderPageToImageBlob(pdfDoc, pageNum, 'jpeg', scale, jpgQuality / 100);
      const base = sanitizeFilename(stripPdfExtension(fileName), 'halaman');
      downloadBlob(blob, `${base}_hal_${pageNum}.jpg`);
      onNotify(
        'Foto JPG diunduh',
        `Halaman ${pageNum} disimpan sebagai JPG (${formatFileSize(blob.size)}).`,
        'success'
      );
    } catch (err) {
      console.error('Gagal mengonversi halaman:', err);
      onNotify('Konversi gagal', `Halaman ${pageNum} gagal dikonversi.`, 'error');
    } finally {
      setDownloadingPage(null);
    }
  };

  const handleDownloadSelected = async () => {
    if (!pdfDoc || selectedPages.length === 0) {
      onNotify('Belum ada halaman dipilih', 'Pilih minimal satu halaman untuk dikonversi.', 'info');
      return;
    }

    if (selectedPages.length === 1) {
      await handleDownloadSingle(selectedPages[0]);
      return;
    }

    setIsConverting(true);
    setProgress({ current: 0, total: selectedPages.length });
    try {
      const base = sanitizeFilename(stripPdfExtension(fileName), 'dokumen');
      const zipBlob = await convertPdfPagesToImagesZip(
        pdfDoc,
        selectedPages,
        base,
        'jpeg',
        scale,
        (current, total) => setProgress({ current, total }),
        jpgQuality / 100
      );
      const filename = `${base}_foto_jpg.zip`;
      downloadBlob(zipBlob, filename);
      onNotify(
        'Konversi selesai',
        `${selectedPages.length} foto JPG diunduh dalam ${filename} (${formatFileSize(zipBlob.size)}).`,
        'success'
      );
    } catch (err) {
      console.error('Gagal konversi ke foto:', err);
      onNotify('Konversi gagal', 'Terjadi kesalahan saat merender halaman PDF ke JPG.', 'error');
    } finally {
      setIsConverting(false);
      setProgress(null);
    }
  };

  if (!pdfDoc) {
    return (
      <FileDropzone
        title={isLoading ? 'Memuat halaman PDF...' : 'Pilih berkas PDF untuk diubah ke foto JPG'}
        subtitle="Konversi halaman PDF menjadi gambar JPG berukuran ringan. Bisa unduh satu halaman atau sekaligus dalam arsip ZIP."
        buttonLabel={isLoading ? 'Memproses...' : 'Pilih Berkas PDF'}
        onFilesSelected={handleSelectFile}
      />
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 items-start">
      {/* Thumbnails Preview */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-[#0B1426] truncate">
              {fileName}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {totalPages} halaman · {formatFileSize(fileSize)} · {selectedPages.length} dipilih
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

        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setSelectedPages(Array.from({ length: totalPages }, (_, i) => i + 1))}
            className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Pilih Semua
          </button>
          <button
            type="button"
            onClick={() => setSelectedPages([])}
            className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Hapus Pilihan
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
          {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
            const isSelected = selectedPages.includes(pageNum);
            const thumb = thumbnails[pageNum];
            const isSingleLoading = downloadingPage === pageNum;

            return (
              <div
                key={pageNum}
                className={`flex flex-col rounded-lg border p-2.5 transition-colors ${
                  isSelected
                    ? 'border-[#C8102E] bg-[#FEF2F2]/40'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <button
                  type="button"
                  onClick={() => togglePage(pageNum)}
                  className="relative w-full aspect-[3/4] bg-slate-100 rounded-md overflow-hidden flex items-center justify-center cursor-pointer"
                >
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={`Pratinjau halaman ${pageNum}`}
                      className="w-full h-full object-contain bg-white"
                      draggable={false}
                    />
                  ) : (
                    <span className="text-xs text-slate-400 font-mono tabular-nums">
                      {pageNum}
                    </span>
                  )}

                  <span
                    className={`absolute top-1.5 right-1.5 w-5 h-5 rounded-md flex items-center justify-center transition-colors ${
                      isSelected
                        ? 'bg-[#C8102E] text-white'
                        : 'bg-white/90 border border-slate-300 text-transparent'
                    }`}
                    aria-hidden="true"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </span>
                </button>

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-mono tabular-nums text-slate-700 font-medium">
                    Hal. {pageNum}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSingle(pageNum)}
                    disabled={isSingleLoading || isConverting}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-[#0B1426] hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {isSingleLoading ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    <span>JPG</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Conversion Controls */}
      <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 lg:sticky lg:top-24">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#0B1426]">
            Pengaturan Foto JPG
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            Format otomatis menggunakan JPG agar ukuran berkas lebih ringkas dan mudah dibagikan.
          </p>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium text-slate-700">Resolusi output</span>
          <div className="space-y-1.5">
            {SCALE_OPTIONS.map((opt) => {
              const active = scale === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setScale(opt.value)}
                  className={`w-full px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0B1426] bg-[#0B1426] text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="flex items-center justify-between text-xs font-semibold">
                    <span>{opt.label}</span>
                    <span className="font-mono tabular-nums">{opt.value}×</span>
                  </span>
                  <span
                    className={`block text-[11px] mt-0.5 ${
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
            <label htmlFor="jpg-quality" className="font-medium text-slate-700">
              Kualitas JPG
            </label>
            <span className="font-mono tabular-nums text-[#0B1426] font-semibold">
              {jpgQuality}%
            </span>
          </div>
          <input
            id="jpg-quality"
            type="range"
            min={40}
            max={95}
            step={5}
            value={jpgQuality}
            onChange={(e) => setJpgQuality(Number(e.target.value))}
            className="w-full accent-[#0B1426]"
          />
          <p className="text-[11px] text-slate-500">
            Turunkan ke 60–75% untuk ukuran berkas lebih kecil.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadSelected}
          disabled={isConverting || selectedPages.length === 0}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C8102E] text-white text-sm font-medium hover:bg-[#a60d26] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          {isConverting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>
                {progress
                  ? `Mengonversi ${progress.current}/${progress.total}...`
                  : 'Mengonversi...'}
              </span>
            </>
          ) : selectedPages.length === 1 ? (
            <>
              <Download className="w-4 h-4" />
              <span>Unduh 1 Foto JPG</span>
            </>
          ) : (
            <>
              <FileArchive className="w-4 h-4" />
              <span>Unduh {selectedPages.length} JPG (ZIP)</span>
            </>
          )}
        </button>
      </aside>
    </div>
  );
};
