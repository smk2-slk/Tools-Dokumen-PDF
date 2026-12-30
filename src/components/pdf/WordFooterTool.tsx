import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_FOOTER_TEXT_CONFIG,
  DEFAULT_MAKER_PARAF_URL,
  DEFAULT_REVIEWER_PARAF_URL,
  STANDARD_A4_FOOTER_CM,
  TWIPS_PER_CM,
  TWIPS_PER_MM,
  inspectDocxDocument,
  prepareSignaturePng,
  replaceDocxFooter,
  stripDocxExtension,
  type DocxInspectionResult,
  type FooterCoverMode,
  type FooterTextConfig,
  type PreparedSignatureImage,
} from '../../utils/docxFooterTools';
import { downloadBlob, fileToDataUrl, formatFileSize, sanitizeFilename } from '../../utils/pdfTools';
import { FileDropzone } from './FileDropzone';
import { DocxFooterPreview } from './DocxFooterPreview';
import { DocxAllPagesPreview } from './DocxAllPagesPreview';

interface WordFooterToolProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

export const WordFooterTool: React.FC<WordFooterToolProps> = ({ onNotify }) => {
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [docxBytes, setDocxBytes] = useState<Uint8Array | null>(null);
  const [inspection, setInspection] = useState<DocxInspectionResult | null>(null);
  const [selectedSections, setSelectedSections] = useState<number[]>([]);
  const [outputName, setOutputName] = useState('');
  const [coverMode, setCoverMode] = useState<FooterCoverMode>('preserve');
  const [clearPreviousFooters, setClearPreviousFooters] = useState<boolean>(true);
  const [footerBottomCm, setFooterBottomCm] = useState<number>(STANDARD_A4_FOOTER_CM);
  const [normalizeFooterMargins, setNormalizeFooterMargins] = useState<boolean>(true);

  const [previewMode, setPreviewMode] = useState<'pages' | 'detail' | 'a4'>('detail');
  const [previewDocxBlob, setPreviewDocxBlob] = useState<Blob | null>(null);
  const [isUpdatingPreview, setIsUpdatingPreview] = useState<boolean>(false);
  const [showTextSettings, setShowTextSettings] = useState<boolean>(false);
  const [textConfig, setTextConfig] = useState<FooterTextConfig>(DEFAULT_FOOTER_TEXT_CONFIG);

  // Paraf Pembuat / Penyusun
  const [makerSourceUrl, setMakerSourceUrl] = useState<string>(DEFAULT_MAKER_PARAF_URL);
  const [makerRemoveBg, setMakerRemoveBg] = useState<boolean>(true);
  const [makerHeightMm, setMakerHeightMm] = useState<number>(6.5);
  const [makerImage, setMakerImage] = useState<PreparedSignatureImage | null>(null);
  const makerInputRef = useRef<HTMLInputElement | null>(null);

  // Paraf Pengulas
  const [reviewerSourceUrl, setReviewerSourceUrl] = useState<string>(DEFAULT_REVIEWER_PARAF_URL);
  const [reviewerRemoveBg, setReviewerRemoveBg] = useState<boolean>(true);
  const [reviewerHeightMm, setReviewerHeightMm] = useState<number>(6.5);
  const [reviewerImage, setReviewerImage] = useState<PreparedSignatureImage | null>(null);
  const reviewerInputRef = useRef<HTMLInputElement | null>(null);

  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPreparingMaker, setIsPreparingMaker] = useState(false);
  const [isPreparingReviewer, setIsPreparingReviewer] = useState(false);

  // Process maker signature whenever source or bg-removal changes
  useEffect(() => {
    let cancelled = false;
    setIsPreparingMaker(true);
    prepareSignaturePng(makerSourceUrl, { removeBg: makerRemoveBg, autoCrop: true })
      .then((prepared) => {
        if (!cancelled) setMakerImage(prepared);
      })
      .catch((err) => {
        console.error('Gagal menyiapkan paraf penyusun:', err);
        if (!cancelled) {
          onNotify('Paraf gagal dimuat', 'Pastikan berkas gambar paraf pembuat valid.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setIsPreparingMaker(false);
      });
    return () => {
      cancelled = true;
    };
  }, [makerSourceUrl, makerRemoveBg, onNotify]);

  // Process reviewer signature whenever source or bg-removal changes
  useEffect(() => {
    let cancelled = false;
    setIsPreparingReviewer(true);
    prepareSignaturePng(reviewerSourceUrl, { removeBg: reviewerRemoveBg, autoCrop: true })
      .then((prepared) => {
        if (!cancelled) setReviewerImage(prepared);
      })
      .catch((err) => {
        console.error('Gagal menyiapkan paraf pengulas:', err);
        if (!cancelled) {
          onNotify('Paraf gagal dimuat', 'Pastikan berkas gambar paraf pengulas valid.', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setIsPreparingReviewer(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reviewerSourceUrl, reviewerRemoveBg, onNotify]);

  const handleSelectDocx = useCallback(
    async (files: File[]) => {
      const file = files[0];
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.docx')) {
        onNotify(
          'Format tidak sesuai',
          'Pilih berkas Microsoft Word berformat .docx (bukan .doc atau .pdf).',
          'error'
        );
        return;
      }

      setIsLoadingFile(true);
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const info = await inspectDocxDocument(bytes);

        setDocxBytes(bytes);
        setFileName(file.name);
        setFileSize(file.size);
        setInspection(info);
        setSelectedSections(info.sections.map((s) => s.index));
        setOutputName(`${stripDocxExtension(file.name)}_footer`);
        setCoverMode(info.hasAnyTitlePg ? 'skip-first' : 'preserve');
        // Always reset to consistent A4 standard so different documents share the exact same footer height & position
        setFooterBottomCm(STANDARD_A4_FOOTER_CM);
        setNormalizeFooterMargins(true);
        setPreviewMode('pages');

        onNotify(
          'Dokumen Word berhasil dibaca',
          `Terdeteksi ${info.sections.length} bagian halaman dan ${info.uniqueFooterPaths.length} footer.`,
          'success'
        );
      } catch (err) {
        console.error('Gagal membaca .docx:', err);
        onNotify(
          'Gagal membaca dokumen Word',
          'Pastikan berkas .docx tidak rusak atau terkunci sandi.',
          'error'
        );
      } finally {
        setIsLoadingFile(false);
      }
    },
    [onNotify]
  );

  const handleUploadParaf = async (
    files: FileList | null,
    target: 'maker' | 'reviewer'
  ) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify('Format tidak sesuai', 'Pilih gambar paraf (.png, .jpg, atau .webp).', 'error');
      return;
    }
    try {
      const dataUrl = await fileToDataUrl(file);
      if (target === 'maker') {
        setMakerSourceUrl(dataUrl);
      } else {
        setReviewerSourceUrl(dataUrl);
      }
    } catch {
      onNotify('Gagal membaca gambar', 'Coba unggah gambar paraf lain.', 'error');
    } finally {
      if (target === 'maker' && makerInputRef.current) makerInputRef.current.value = '';
      if (target === 'reviewer' && reviewerInputRef.current) reviewerInputRef.current.value = '';
    }
  };

  const resetFile = () => {
    setDocxBytes(null);
    setFileName('');
    setFileSize(0);
    setInspection(null);
    setSelectedSections([]);
    setOutputName('');
    setFooterBottomCm(STANDARD_A4_FOOTER_CM);
    setNormalizeFooterMargins(true);
    setPreviewDocxBlob(null);
    setPreviewMode('detail');
  };

  // Generate live debounced .docx preview blob whenever user tweaks footer options
  useEffect(() => {
    if (!docxBytes || !inspection || previewMode !== 'pages') {
      return;
    }

    let cancelled = false;
    setIsUpdatingPreview(true);

    const timer = window.setTimeout(async () => {
      try {
        if (selectedSections.length === 0 || !makerImage || !reviewerImage) {
          const copy = new Uint8Array(docxBytes.byteLength);
          copy.set(docxBytes);
          if (!cancelled) {
            setPreviewDocxBlob(
              new Blob([copy], {
                type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              })
            );
          }
          return;
        }

        const result = await replaceDocxFooter(docxBytes, {
          text: textConfig,
          makerImage,
          reviewerImage,
          makerHeightMm,
          reviewerHeightMm,
          coverMode,
          selectedSectionIndices: selectedSections,
          footerBottomCm: normalizeFooterMargins ? footerBottomCm : null,
          clearPreviousFooters,
          normalizeFooterMargins,
        });

        if (!cancelled) {
          setPreviewDocxBlob(result.blob);
        }
      } catch (err) {
        console.error('Gagal membuat pratinjau .docx:', err);
      } finally {
        if (!cancelled) {
          setIsUpdatingPreview(false);
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    docxBytes,
    inspection,
    previewMode,
    selectedSections,
    makerImage,
    reviewerImage,
    makerHeightMm,
    reviewerHeightMm,
    coverMode,
    clearPreviousFooters,
    normalizeFooterMargins,
    footerBottomCm,
    textConfig,
  ]);

  const toggleSection = (index: number) => {
    setSelectedSections((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index].sort((a, b) => a - b)
    );
  };

  const activePreviewOrientation = useMemo<'portrait' | 'landscape'>(() => {
    if (!inspection) return 'portrait';
    const first =
      inspection.sections.find((s) => selectedSections.includes(s.index)) ??
      inspection.sections[0];
    return first?.orientation ?? 'portrait';
  }, [inspection, selectedSections]);

  const handleApplyAndDownload = async () => {
    if (!docxBytes || !inspection) return;
    if (!makerImage || !reviewerImage) {
      onNotify('Paraf belum siap', 'Tunggu proses pembacaan gambar paraf selesai.', 'info');
      return;
    }
    if (selectedSections.length === 0) {
      onNotify('Belum ada section dipilih', 'Pilih minimal satu section halaman.', 'info');
      return;
    }

    setIsProcessing(true);
    try {
      const result = await replaceDocxFooter(docxBytes, {
        text: textConfig,
        makerImage,
        reviewerImage,
        makerHeightMm,
        reviewerHeightMm,
        coverMode,
        selectedSectionIndices: selectedSections,
        footerBottomCm: normalizeFooterMargins ? footerBottomCm : null,
        clearPreviousFooters,
        normalizeFooterMargins,
      });

      const safeBase = sanitizeFilename(outputName, 'Dokumen_SMK2_Footer');
      const finalName = `${safeBase}.docx`;
      downloadBlob(result.blob, finalName);

      const detailParts: string[] = [];
      if (result.removedCount > 0) detailParts.push(`${result.removedCount} footer lama dihapus`);
      if (result.replacedCount > 0) detailParts.push(`${result.replacedCount} footer ditimpa`);
      if (result.createdCount > 0) detailParts.push(`${result.createdCount} footer baru dipasang`);
      if (result.adjustedMarginsCount > 0) {
        detailParts.push(`posisi diseragamkan di ${result.adjustedMarginsCount} section`);
      }

      onNotify(
        'Footer berhasil diperbarui',
        `${finalName} (${detailParts.join(', ') || 'selesai'}). Isi dokumen lain tidak berubah.`,
        'success'
      );
    } catch (err) {
      console.error('Gagal mengganti footer .docx:', err);
      onNotify(
        'Gagal mengganti footer',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat memproses berkas Word.',
        'error'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  // Empty state: Dropzone + Live default footer template preview
  if (!docxBytes || !inspection) {
    return (
      <div className="space-y-6">
        <FileDropzone
          accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          multiple={false}
          title={isLoadingFile ? 'Membaca dokumen Word…' : 'Pilih dokumen Microsoft Word (.docx)'}
          subtitle="Hanya bagian footer yang diganti. Isi teks, tabel, header, gambar, dan tata letak lainnya tetap utuh."
          buttonLabel="Pilih Berkas .docx"
          onFilesSelected={handleSelectDocx}
        />

        <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm sm:text-base font-semibold text-[#0B1426]">
                Contoh Template Footer A4 (Default)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Sudah dilengkapi paraf pembuat/penyusun dan paraf pengulas bawaan. Bisa diganti setelah berkas dipilih.
              </p>
            </div>
            <div className="inline-flex p-1 bg-slate-100 rounded-lg self-start shrink-0">
              <button
                type="button"
                onClick={() => setPreviewMode('detail')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  previewMode === 'detail'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                Detail Footer
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('a4')}
                className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  previewMode === 'a4'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                Posisi Kertas A4
              </button>
            </div>
          </div>

          <DocxFooterPreview
            mode={previewMode === 'a4' ? 'a4' : 'detail'}
            text={textConfig}
            makerImage={makerImage}
            reviewerImage={reviewerImage}
            makerHeightMm={makerHeightMm}
            reviewerHeightMm={reviewerHeightMm}
            footerBottomCm={footerBottomCm}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Column: Document Summary + Live Footer Preview */}
      <div className="lg:col-span-7 space-y-5">
        {/* Document Info Card */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#0B1426] truncate" title={fileName}>
                  {fileName}
                </p>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {formatFileSize(fileSize)} · {inspection.sections.length} section ·{' '}
                  {inspection.uniqueFooterPaths.length} footer terdeteksi
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={resetFile}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:text-[#0B1426] hover:bg-slate-50 transition-colors cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Ganti Berkas
            </button>
          </div>

          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200/70 text-xs text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              Mode aman aktif: isi dokumen, tabel, header, gaya huruf, dan gambar lain tetap utuh tanpa diubah.
            </span>
          </div>

          {/* Section summary / selector */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-600">
              {inspection.sections.length > 1
                ? 'Pilih section halaman yang ingin diganti footernya:'
                : 'Ukuran kertas terdeteksi:'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {inspection.sections.map((section) => {
                const checked = selectedSections.includes(section.index);
                const widthMm = Math.round(section.contentWidthTwips / TWIPS_PER_MM);
                return (
                  <label
                    key={section.index}
                    className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs transition-colors ${
                      inspection.sections.length > 1 ? 'cursor-pointer' : ''
                    } ${
                      checked
                        ? 'border-[#0B1426]/25 bg-slate-50 text-[#0B1426]'
                        : 'border-slate-200 bg-white text-slate-500'
                    }`}
                  >
                    {inspection.sections.length > 1 && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSection(section.index)}
                        className="mt-0.5 accent-[#C8102E] cursor-pointer"
                      />
                    )}
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-medium text-[#0B1426]">
                        Section {section.index + 1} · {section.paperLabel}{' '}
                        <span className="capitalize font-normal text-slate-500">
                          ({section.orientation})
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        Lebar area isi {widthMm} mm ·{' '}
                        {section.footerReferences.length > 0
                          ? `${section.footerReferences.length} footer`
                          : 'belum ada footer'}
                        {section.hasTitlePg ? ' · hal. 1 beda' : ''}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* Live Preview Card */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Eye className="w-4 h-4 text-[#C8102E]" />
              <h2 className="font-display text-sm sm:text-base font-semibold text-[#0B1426]">
                Pratinjau Hasil Footer
              </h2>
            </div>

            <div className="inline-flex flex-wrap p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setPreviewMode('pages')}
                className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  previewMode === 'pages'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                Setiap Halaman
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('detail')}
                className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  previewMode === 'detail'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                Detail Footer
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('a4')}
                className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  previewMode === 'a4'
                    ? 'bg-white text-[#0B1426] shadow-xs'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                Posisi Kertas A4
              </button>
            </div>
          </div>

          {previewMode === 'pages' ? (
            <DocxAllPagesPreview
              docxBlob={previewDocxBlob}
              isUpdatingDocx={isUpdatingPreview}
              footerMatchText={textConfig.copyrightLine1}
            />
          ) : (
            <>
              <DocxFooterPreview
                mode={previewMode}
                text={textConfig}
                makerImage={makerImage}
                reviewerImage={reviewerImage}
                makerHeightMm={makerHeightMm}
                reviewerHeightMm={reviewerHeightMm}
                footerBottomCm={footerBottomCm}
                orientation={activePreviewOrientation}
              />

              <p className="text-[11px] text-slate-500">
                Lebar tabel footer di Microsoft Word akan disesuaikan otomatis dengan margin kiri dan kanan dokumen asli Anda.
              </p>
            </>
          )}
        </div>
      </div>

      {/* Right Column: Paraf Controls + Text/Margin Options + Download */}
      <div className="lg:col-span-5 space-y-5">
        {/* Paraf Pembuat / Penyusun */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#0B1426]">
                Paraf {textConfig.makerLabel || 'Pembuat'} (Atas)
              </h3>
              <p className="text-[11px] text-slate-500">Default terpasang dari lampiran Anda</p>
            </div>
            {makerSourceUrl !== DEFAULT_MAKER_PARAF_URL && (
              <button
                type="button"
                onClick={() => setMakerSourceUrl(DEFAULT_MAKER_PARAF_URL)}
                className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-[#0B1426] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Default
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="w-24 h-14 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center p-1.5 shrink-0 overflow-hidden">
              {isPreparingMaker ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
              ) : makerImage ? (
                <img
                  src={makerImage.dataUrl}
                  alt="Paraf Pembuat"
                  className="max-w-full max-h-full object-contain"
                />
              ) : null}
            </div>

            <div className="flex-1 space-y-2">
              <input
                ref={makerInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleUploadParaf(e.target.files, 'maker')}
              />
              <button
                type="button"
                onClick={() => makerInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-[#0B1426] hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Ganti Gambar Paraf
              </button>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={makerRemoveBg}
                  onChange={(e) => setMakerRemoveBg(e.target.checked)}
                  className="accent-[#C8102E] cursor-pointer"
                />
                Hapus latar putih otomatis
              </label>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <span>Tinggi paraf</span>
              <span className="font-mono text-[11px] text-[#0B1426] tabular-nums">
                {makerHeightMm.toFixed(1)} mm
              </span>
            </div>
            <input
              type="range"
              min={4.5}
              max={14}
              step={0.5}
              value={makerHeightMm}
              onChange={(e) => setMakerHeightMm(parseFloat(e.target.value))}
              className="w-full accent-[#C8102E] cursor-pointer"
            />
          </div>
        </div>

        {/* Paraf Pengulas */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#0B1426]">
                Paraf {textConfig.reviewerLabel || 'Pengulas'} (Bawah)
              </h3>
              <p className="text-[11px] text-slate-500">Default terpasang dari lampiran Anda</p>
            </div>
            {reviewerSourceUrl !== DEFAULT_REVIEWER_PARAF_URL && (
              <button
                type="button"
                onClick={() => setReviewerSourceUrl(DEFAULT_REVIEWER_PARAF_URL)}
                className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-[#0B1426] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Default
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="w-24 h-14 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center p-1.5 shrink-0 overflow-hidden">
              {isPreparingReviewer ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
              ) : reviewerImage ? (
                <img
                  src={reviewerImage.dataUrl}
                  alt="Paraf Pengulas"
                  className="max-w-full max-h-full object-contain"
                />
              ) : null}
            </div>

            <div className="flex-1 space-y-2">
              <input
                ref={reviewerInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleUploadParaf(e.target.files, 'reviewer')}
              />
              <button
                type="button"
                onClick={() => reviewerInputRef.current?.click()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-[#0B1426] hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Ganti Gambar Paraf
              </button>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reviewerRemoveBg}
                  onChange={(e) => setReviewerRemoveBg(e.target.checked)}
                  className="accent-[#C8102E] cursor-pointer"
                />
                Hapus latar putih otomatis
              </label>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <span>Tinggi paraf</span>
              <span className="font-mono text-[11px] text-[#0B1426] tabular-nums">
                {reviewerHeightMm.toFixed(1)} mm
              </span>
            </div>
            <input
              type="range"
              min={4.5}
              max={14}
              step={0.5}
              value={reviewerHeightMm}
              onChange={(e) => setReviewerHeightMm(parseFloat(e.target.value))}
              className="w-full accent-[#C8102E] cursor-pointer"
            />
          </div>
        </div>

        {/* Cover & Margin Settings + Editable Text */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-[#0B1426]">Mode Penggantian Footer</p>
            <div className="space-y-1.5">
              <label
                className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                  clearPreviousFooters
                    ? 'border-[#C8102E]/40 bg-[#FEF2F2]/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <input
                  type="radio"
                  name="replaceStrategy"
                  checked={clearPreviousFooters}
                  onChange={() => setClearPreviousFooters(true)}
                  className="mt-0.5 accent-[#C8102E] cursor-pointer"
                />
                <div>
                  <p className="font-medium text-[#0B1426]">
                    Hapus footer lama, ganti footer baru
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Menghapus bersih semua footer sebelumnya (termasuk sisa footer tersembunyi) lalu mengganti dengan footer baru yang ringkas agar tidak menggeser isi.
                  </p>
                </div>
              </label>

              <label
                className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                  !clearPreviousFooters
                    ? 'border-[#C8102E]/40 bg-[#FEF2F2]/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <input
                  type="radio"
                  name="replaceStrategy"
                  checked={!clearPreviousFooters}
                  onChange={() => setClearPreviousFooters(false)}
                  className="mt-0.5 accent-[#C8102E] cursor-pointer"
                />
                <div>
                  <p className="font-medium text-[#0B1426]">Timpa footer yang ada saja</p>
                  <p className="text-[11px] text-slate-500">
                    Menimpa isi berkas footer aktif tanpa menghapus referensi footer lain.
                  </p>
                </div>
              </label>
            </div>
          </div>

          <div className="space-y-2 pt-3 border-t border-slate-100">
            <p className="text-xs font-semibold text-[#0B1426]">Cakupan Halaman</p>
            <div className="space-y-1.5">
              {(
                [
                  {
                    id: 'preserve',
                    label: 'Ikuti pengaturan asli dokumen',
                    desc: 'Tidak mengubah aturan halaman 1 (cover) yang ada.',
                  },
                  {
                    id: 'skip-first',
                    label: 'Lewati halaman 1 (cover)',
                    desc: 'Halaman pertama tanpa footer baru, halaman 2 dst. diganti.',
                  },
                  {
                    id: 'include-first',
                    label: 'Terapkan ke semua halaman',
                    desc: 'Termasuk halaman pertama pada section terpilih.',
                  },
                ] as const
              ).map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                    coverMode === opt.id
                      ? 'border-[#C8102E]/40 bg-[#FEF2F2]/40'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="coverMode"
                    checked={coverMode === opt.id}
                    onChange={() => setCoverMode(opt.id)}
                    className="mt-0.5 accent-[#C8102E] cursor-pointer"
                  />
                  <div>
                    <p className="font-medium text-[#0B1426]">{opt.label}</p>
                    <p className="text-[11px] text-slate-500">{opt.desc}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-slate-100">
            <label className="flex items-start gap-2 text-xs text-[#0B1426] font-medium cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={normalizeFooterMargins}
                onChange={(e) => setNormalizeFooterMargins(e.target.checked)}
                className="mt-0.5 accent-[#C8102E] cursor-pointer"
              />
              <div>
                <p>Seragamkan posisi footer A4 (otomatis)</p>
                <p className="text-[11px] font-normal text-slate-500 mt-0.5">
                  Menyamakan jarak footer dari tepi bawah dan menaikkan margin bawah bila terlalu sempit agar tidak tenggelam atau terlalu naik.
                </p>
              </div>
            </label>
            {normalizeFooterMargins && (
              <div className="pl-6 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>Jarak dari tepi bawah kertas</span>
                  <span className="font-mono text-[11px] text-[#0B1426] tabular-nums">
                    {footerBottomCm.toFixed(2)} cm
                  </span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={2.0}
                  step={0.05}
                  value={footerBottomCm}
                  onChange={(e) => setFooterBottomCm(parseFloat(e.target.value))}
                  className="w-full accent-[#C8102E] cursor-pointer"
                />
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    Asli dok.:{' '}
                    {inspection.sections[0]
                      ? `${(inspection.sections[0].marginFooterTwips / TWIPS_PER_CM).toFixed(2)} cm`
                      : '—'}
                  </span>
                  {Math.abs(footerBottomCm - STANDARD_A4_FOOTER_CM) > 0.01 && (
                    <button
                      type="button"
                      onClick={() => setFooterBottomCm(STANDARD_A4_FOOTER_CM)}
                      className="text-[#C8102E] hover:underline cursor-pointer"
                    >
                      Standar A4 ({STANDARD_A4_FOOTER_CM.toFixed(2)} cm)
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Collapsible Text Editor */}
          <div className="border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setShowTextSettings((v) => !v)}
              className="w-full flex items-center justify-between text-xs font-medium text-slate-700 hover:text-[#0B1426] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                Ubah teks footer (opsional)
              </span>
              <span className="text-[11px] text-slate-400">
                {showTextSettings ? 'Tutup' : 'Buka'}
              </span>
            </button>

            {showTextSettings && (
              <div className="mt-3 space-y-2.5 text-xs">
                <div className="space-y-1">
                  <label className="text-slate-600">Baris hak cipta</label>
                  <input
                    type="text"
                    value={textConfig.copyrightLine1}
                    onChange={(e) =>
                      setTextConfig((prev) => ({ ...prev, copyrightLine1: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs text-[#0B1426] focus:outline-none focus:ring-2 focus:ring-[#0B1426]/15 focus:border-[#0B1426]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-600">Keterangan internal</label>
                  <textarea
                    rows={2}
                    value={textConfig.copyrightLine2}
                    onChange={(e) =>
                      setTextConfig((prev) => ({ ...prev, copyrightLine2: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs text-[#0B1426] focus:outline-none focus:ring-2 focus:ring-[#0B1426]/15 focus:border-[#0B1426] resize-none"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label className="text-slate-600">Teks kiri</label>
                    <input
                      type="text"
                      value={textConfig.parafLabel}
                      onChange={(e) =>
                        setTextConfig((prev) => ({ ...prev, parafLabel: e.target.value }))
                      }
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs text-[#0B1426] focus:outline-none focus:ring-2 focus:ring-[#0B1426]/15"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-600">Label atas</label>
                    <input
                      type="text"
                      value={textConfig.makerLabel}
                      onChange={(e) =>
                        setTextConfig((prev) => ({ ...prev, makerLabel: e.target.value }))
                      }
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs text-[#0B1426] focus:outline-none focus:ring-2 focus:ring-[#0B1426]/15"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-600">Label bawah</label>
                    <input
                      type="text"
                      value={textConfig.reviewerLabel}
                      onChange={(e) =>
                        setTextConfig((prev) => ({ ...prev, reviewerLabel: e.target.value }))
                      }
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 text-xs text-[#0B1426] focus:outline-none focus:ring-2 focus:ring-[#0B1426]/15"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTextConfig(DEFAULT_FOOTER_TEXT_CONFIG)}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-[#0B1426] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Kembalikan teks default
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Output Filename & Download Action */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3.5">
          <div className="space-y-1">
            <label htmlFor="docx-output-name" className="text-xs font-medium text-slate-700">
              Nama berkas keluaran
            </label>
            <div className="flex items-center rounded-lg border border-slate-300 overflow-hidden focus-within:ring-2 focus-within:ring-[#0B1426]/15 focus-within:border-[#0B1426]">
              <input
                id="docx-output-name"
                type="text"
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                placeholder="Dokumen_SMK2_footer"
                className="flex-1 min-w-0 px-3 py-2 text-sm text-[#0B1426] focus:outline-none"
              />
              <span className="px-3 py-2 bg-slate-50 border-l border-slate-200 text-xs font-mono text-slate-500">
                .docx
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={isProcessing || selectedSections.length === 0 || !makerImage || !reviewerImage}
            onClick={() => void handleApplyAndDownload()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C8102E] text-white text-sm font-semibold hover:bg-[#A60D25] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Memperbarui Footer…
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Ganti Footer & Unduh (.docx)
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
