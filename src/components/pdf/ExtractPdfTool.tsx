import React, { useEffect, useState } from 'react';
import { Check, Download, FileArchive, Loader2, RefreshCw } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  destroyPdfDoc,
  downloadBlob,
  extractPdfPages,
  formatFileSize,
  formatPageSelectionSummary,
  loadPdfJsDocument,
  parsePageRanges,
  pdfBytesToBlob,
  renderPageThumbnailDataUrl,
  sanitizeFilename,
  splitPdfPagesToZip,
  stripPdfExtension,
} from '../../utils/pdfTools';
import { FileDropzone } from './FileDropzone';

interface ExtractPdfToolProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

export const ExtractPdfTool: React.FC<ExtractPdfToolProps> = ({ onNotify }) => {
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [rangeInput, setRangeInput] = useState('');
  const [outputName, setOutputName] = useState('');
  const [mode, setMode] = useState<'single' | 'zip'>('single');
  const [isLoading, setIsLoading] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);

  useEffect(() => {
    return () => {
      destroyPdfDoc(pdfDoc);
    };
  }, [pdfDoc]);

  // Progressive thumbnail rendering
  useEffect(() => {
    if (!pdfDoc || totalPages === 0) return;
    let cancelled = false;

    const loadThumbs = async () => {
      const batchLimit = Math.min(totalPages, 120);
      for (let p = 1; p <= batchLimit; p++) {
        if (cancelled) return;
        try {
          const url = await renderPageThumbnailDataUrl(pdfDoc, p, 200);
          if (cancelled) return;
          setThumbnails((prev) => (prev[p] ? prev : { ...prev, [p]: url }));
        } catch {
          // Ignore individual page thumbnail error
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
      const base = stripPdfExtension(file.name);

      setPdfDoc((prev) => {
        destroyPdfDoc(prev);
        return doc;
      });
      setPdfBytes(bytes);
      setFileName(file.name);
      setFileSize(file.size);
      setTotalPages(doc.numPages);
      setOutputName(`${base}_ekstrak`);
      const all = Array.from({ length: doc.numPages }, (_, i) => i + 1);
      setSelectedPages(all);
      setRangeInput(formatPageSelectionSummary(all));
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
    setPdfBytes(null);
    setFileName('');
    setFileSize(0);
    setTotalPages(0);
    setThumbnails({});
    setSelectedPages([]);
    setRangeInput('');
    setOutputName('');
  };

  const togglePage = (pageNum: number) => {
    setSelectedPages((prev) => {
      const exists = prev.includes(pageNum);
      const next = exists ? prev.filter((p) => p !== pageNum) : [...prev, pageNum].sort((a, b) => a - b);
      setRangeInput(formatPageSelectionSummary(next));
      return next;
    });
  };

  const applySelection = (pages: number[]) => {
    const sorted = [...new Set(pages)].sort((a, b) => a - b);
    setSelectedPages(sorted);
    setRangeInput(formatPageSelectionSummary(sorted));
  };

  const handleRangeChange = (val: string) => {
    setRangeInput(val);
    const parsed = parsePageRanges(val, totalPages);
    setSelectedPages(parsed);
  };

  const handleExtract = async () => {
    if (!pdfBytes || selectedPages.length === 0) {
      onNotify('Belum ada halaman dipilih', 'Pilih minimal satu halaman untuk diekstrak.', 'info');
      return;
    }

    setIsProcessing(true);
    setProgress(null);
    try {
      const safeBase = sanitizeFilename(outputName, 'Ekstrak_SMK2');
      if (mode === 'single') {
        const resultBytes = await extractPdfPages(pdfBytes, selectedPages);
        const filename = `${safeBase}.pdf`;
        downloadBlob(pdfBytesToBlob(resultBytes), filename);
        onNotify(
          'Halaman berhasil diekstrak',
          `${selectedPages.length} halaman disimpan sebagai ${filename}.`,
          'success'
        );
      } else {
        const zipBlob = await splitPdfPagesToZip(
          pdfBytes,
          selectedPages,
          safeBase,
          (current, total) => setProgress({ current, total })
        );
        const filename = `${safeBase}.zip`;
        downloadBlob(zipBlob, filename);
        onNotify(
          'PDF berhasil dipisah',
          `${selectedPages.length} berkas PDF terpisah dikemas dalam ${filename}.`,
          'success'
        );
      }
    } catch (err) {
      console.error('Gagal mengekstrak PDF:', err);
      onNotify('Gagal mengekstrak PDF', 'Terjadi kesalahan saat memproses halaman PDF.', 'error');
    } finally {
      setIsProcessing(false);
      setProgress(null);
    }
  };

  if (!pdfBytes) {
    return (
      <FileDropzone
        title={isLoading ? 'Memuat halaman PDF...' : 'Pilih berkas PDF untuk diekstrak'}
        subtitle="Ambil halaman tertentu atau pisahkan setiap halaman menjadi berkas PDF terpisah."
        buttonLabel={isLoading ? 'Memproses...' : 'Pilih Berkas PDF'}
        onFilesSelected={handleSelectFile}
      />
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 items-start">
      {/* Page Thumbnail Grid */}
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

        {/* Quick Select Toolbar */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => applySelection(Array.from({ length: totalPages }, (_, i) => i + 1))}
            className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Pilih Semua
          </button>
          <button
            type="button"
            onClick={() => applySelection([])}
            className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Hapus Pilihan
          </button>
          <button
            type="button"
            onClick={() =>
              applySelection(
                Array.from({ length: totalPages }, (_, i) => i + 1).filter((p) => p % 2 === 1)
              )
            }
            className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Ganjil
          </button>
          <button
            type="button"
            onClick={() =>
              applySelection(
                Array.from({ length: totalPages }, (_, i) => i + 1).filter((p) => p % 2 === 0)
              )
            }
            className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
          >
            Genap
          </button>
        </div>

        {/* Grid */}
        <div className="p-5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
          {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
            const isSelected = selectedPages.includes(pageNum);
            const thumb = thumbnails[pageNum];
            return (
              <button
                key={pageNum}
                type="button"
                onClick={() => togglePage(pageNum)}
                className={`group relative flex flex-col items-center rounded-lg border p-2 transition-colors cursor-pointer text-left ${
                  isSelected
                    ? 'border-[#C8102E] bg-[#FEF2F2]/50'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="relative w-full aspect-[3/4] bg-slate-100 rounded-md overflow-hidden flex items-center justify-center">
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={`Halaman ${pageNum}`}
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
                        : 'bg-white/90 border border-slate-300 text-transparent group-hover:border-slate-400'
                    }`}
                    aria-hidden="true"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </span>
                </div>

                <span
                  className={`mt-2 text-xs font-mono tabular-nums ${
                    isSelected ? 'text-[#C8102E] font-semibold' : 'text-slate-600'
                  }`}
                >
                  Halaman {pageNum}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Sidebar Controls */}
      <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 lg:sticky lg:top-24">
        <div className="space-y-1.5">
          <label htmlFor="extract-range" className="block text-xs font-medium text-slate-700">
            Rentang halaman
          </label>
          <input
            id="extract-range"
            type="text"
            value={rangeInput}
            onChange={(e) => handleRangeChange(e.target.value)}
            placeholder="Contoh: 1-3, 5, 8"
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono text-[#0B1426] focus:outline-none focus:border-[#0B1426] focus:ring-1 focus:ring-[#0B1426]"
          />
          <p className="text-[11px] text-slate-500">
            Ketik rentang atau klik gambar halaman untuk memilih.
          </p>
        </div>

        <div className="space-y-2">
          <span className="block text-xs font-medium text-slate-700">Mode penyimpanan</span>
          <div className="grid grid-cols-1 gap-2">
            <button
              type="button"
              onClick={() => setMode('single')}
              className={`px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                mode === 'single'
                  ? 'border-[#0B1426] bg-[#0B1426] text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span className="block text-xs font-semibold">Satu berkas PDF</span>
              <span
                className={`block text-[11px] mt-0.5 ${
                  mode === 'single' ? 'text-slate-300' : 'text-slate-500'
                }`}
              >
                Gabungkan halaman terpilih ke 1 PDF
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMode('zip')}
              className={`px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                mode === 'zip'
                  ? 'border-[#0B1426] bg-[#0B1426] text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span className="block text-xs font-semibold">Pisah per halaman (ZIP)</span>
              <span
                className={`block text-[11px] mt-0.5 ${
                  mode === 'zip' ? 'text-slate-300' : 'text-slate-500'
                }`}
              >
                1 halaman menjadi 1 berkas PDF terpisah
              </span>
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="extract-output" className="block text-xs font-medium text-slate-700">
            Nama berkas keluaran
          </label>
          <div className="flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-[#0B1426] focus-within:ring-1 focus-within:ring-[#0B1426] overflow-hidden">
            <input
              id="extract-output"
              type="text"
              value={outputName}
              onChange={(e) => setOutputName(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 text-sm text-[#0B1426] focus:outline-none"
            />
            <span className="pr-3 text-xs font-mono text-slate-400 select-none">
              {mode === 'single' ? '.pdf' : '.zip'}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={handleExtract}
          disabled={isProcessing || selectedPages.length === 0}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C8102E] text-white text-sm font-medium hover:bg-[#a60d26] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          {isProcessing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>
                {progress
                  ? `Memproses ${progress.current}/${progress.total}...`
                  : 'Mengekstrak...'}
              </span>
            </>
          ) : mode === 'single' ? (
            <>
              <Download className="w-4 h-4" />
              <span>Ekstrak {selectedPages.length} Halaman</span>
            </>
          ) : (
            <>
              <FileArchive className="w-4 h-4" />
              <span>Unduh {selectedPages.length} PDF (ZIP)</span>
            </>
          )}
        </button>
      </aside>
    </div>
  );
};
