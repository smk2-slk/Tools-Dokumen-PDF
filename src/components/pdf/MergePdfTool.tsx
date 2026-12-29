import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  Eye,
  FileText,
  GripVertical,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  destroyPdfDoc,
  downloadBlob,
  formatFileSize,
  loadPdfJsDocument,
  mergePdfFiles,
  pdfBytesToBlob,
  renderPageThumbnailDataUrl,
  sanitizeFilename,
} from '../../utils/pdfTools';
import { FileDropzone } from './FileDropzone';

interface MergeItem {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  bytes: Uint8Array;
  selectedPages: number[]; // 1-indexed sorted list of included pages
}

interface MergePdfToolProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

export const MergePdfTool: React.FC<MergePdfToolProps> = ({ onNotify }) => {
  const [items, setItems] = useState<MergeItem[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'preview'>('preview');
  const [filterFileId, setFilterFileId] = useState<string>('all');
  const [thumbnails, setThumbnails] = useState<Record<string, Record<number, string>>>({});
  const [outputName, setOutputName] = useState('Gabungan_SMK2');
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const pdfDocsRef = useRef<Map<string, PDFDocumentProxy>>(new Map());
  const renderingRef = useRef<Set<string>>(new Set());

  // Clean up all pdf.js documents on unmount
  useEffect(() => {
    const docsMap = pdfDocsRef.current;
    return () => {
      docsMap.forEach((doc) => destroyPdfDoc(doc));
      docsMap.clear();
    };
  }, []);

  // Reset filter if filtered file was removed
  useEffect(() => {
    if (filterFileId !== 'all' && !items.some((item) => item.id === filterFileId)) {
      setFilterFileId('all');
    }
  }, [items, filterFileId]);

  // Progressively render thumbnails for any newly added file
  useEffect(() => {
    let cancelled = false;

    const renderMissingThumbnails = async () => {
      for (const item of items) {
        if (cancelled) return;
        const doc = pdfDocsRef.current.get(item.id);
        if (!doc) continue;

        const maxThumbPages = Math.min(item.pageCount, 80);
        for (let p = 1; p <= maxThumbPages; p++) {
          if (cancelled) return;
          const key = `${item.id}:${p}`;
          if (thumbnails[item.id]?.[p] || renderingRef.current.has(key)) continue;

          renderingRef.current.add(key);
          try {
            const url = await renderPageThumbnailDataUrl(doc, p, 200);
            if (!cancelled) {
              setThumbnails((prev) => ({
                ...prev,
                [item.id]: {
                  ...(prev[item.id] ?? {}),
                  [p]: url,
                },
              }));
            }
          } catch {
            // Ignore individual thumbnail error
          } finally {
            renderingRef.current.delete(key);
          }
        }
      }
    };

    if (items.length > 0) {
      void renderMissingThumbnails();
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length]);

  const totalPages = items.reduce((sum, item) => sum + item.pageCount, 0);
  const totalSelectedPages = items.reduce((sum, item) => sum + item.selectedPages.length, 0);
  const totalRemovedPages = totalPages - totalSelectedPages;
  const totalBytes = items.reduce((sum, item) => sum + item.size, 0);

  // Map each (fileId, pageNum) to its final merged position (#1, #2, ...)
  const mergedOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    let seq = 1;
    for (const item of items) {
      for (const p of item.selectedPages) {
        map.set(`${item.id}:${p}`, seq++);
      }
    }
    return map;
  }, [items]);

  const visibleItems = useMemo(
    () => (filterFileId === 'all' ? items : items.filter((item) => item.id === filterFileId)),
    [items, filterFileId]
  );

  const handleAddFiles = async (files: File[]) => {
    const pdfFiles = files.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfFiles.length === 0) {
      onNotify('Format tidak sesuai', 'Pilih berkas dengan format .pdf.', 'error');
      return;
    }

    setIsLoadingFiles(true);
    const loaded: MergeItem[] = [];
    const failedNames: string[] = [];

    for (const file of pdfFiles) {
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const doc = await loadPdfJsDocument(bytes);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        pdfDocsRef.current.set(id, doc);

        loaded.push({
          id,
          name: file.name,
          size: file.size,
          pageCount: doc.numPages,
          bytes,
          selectedPages: Array.from({ length: doc.numPages }, (_, i) => i + 1),
        });
      } catch {
        failedNames.push(file.name);
      }
    }

    if (loaded.length > 0) {
      setItems((prev) => [...prev, ...loaded]);
    }
    if (failedNames.length > 0) {
      onNotify(
        'Sebagian berkas gagal dibaca',
        `Tidak dapat membuka: ${failedNames.join(', ')}. Pastikan file PDF tidak rusak atau terproteksi sandi.`,
        'error'
      );
    }
    setIsLoadingFiles(false);
  };

  const moveItem = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    setItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const removeItem = (id: string) => {
    const doc = pdfDocsRef.current.get(id);
    if (doc) {
      destroyPdfDoc(doc);
      pdfDocsRef.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
    setThumbnails((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const clearAllItems = () => {
    pdfDocsRef.current.forEach((doc) => destroyPdfDoc(doc));
    pdfDocsRef.current.clear();
    setItems([]);
    setThumbnails({});
    setFilterFileId('all');
  };

  const togglePage = (fileId: string, pageNum: number) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== fileId) return item;
        const exists = item.selectedPages.includes(pageNum);
        const nextSelected = exists
          ? item.selectedPages.filter((p) => p !== pageNum)
          : [...item.selectedPages, pageNum].sort((a, b) => a - b);
        return { ...item, selectedPages: nextSelected };
      })
    );
  };

  const setSelectionForVisible = (selectAll: boolean) => {
    const targetIds = new Set(visibleItems.map((i) => i.id));
    setItems((prev) =>
      prev.map((item) => {
        if (!targetIds.has(item.id)) return item;
        return {
          ...item,
          selectedPages: selectAll
            ? Array.from({ length: item.pageCount }, (_, i) => i + 1)
            : [],
        };
      })
    );
  };

  const handleDropReorder = (targetId: string) => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    setItems((prev) => {
      const fromIndex = prev.findIndex((i) => i.id === draggedId);
      const toIndex = prev.findIndex((i) => i.id === targetId);
      if (fromIndex === -1 || toIndex === -1) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleMerge = async () => {
    if (totalSelectedPages === 0) {
      onNotify(
        'Belum ada halaman dipilih',
        'Pilih minimal satu halaman untuk disimpan ke berkas PDF.',
        'info'
      );
      return;
    }

    setIsMerging(true);
    try {
      const mergedBytes = await mergePdfFiles(
        items.map((item) => ({ bytes: item.bytes, selectedPages: item.selectedPages }))
      );
      const filename = `${sanitizeFilename(outputName, 'Gabungan_SMK2')}.pdf`;
      const blob = pdfBytesToBlob(mergedBytes);
      downloadBlob(blob, filename);
      onNotify(
        'PDF berhasil digabung',
        `${totalSelectedPages} halaman terpilih diunduh sebagai ${filename}.`,
        'success'
      );
    } catch (err) {
      console.error('Gagal menggabung PDF:', err);
      onNotify(
        'Gagal menggabung PDF',
        'Terjadi kendala saat menyusun ulang halaman PDF. Pastikan semua berkas valid.',
        'error'
      );
    } finally {
      setIsMerging(false);
    }
  };

  if (items.length === 0) {
    return (
      <div className="space-y-4">
        <FileDropzone
          multiple
          title={isLoadingFiles ? 'Membaca berkas PDF...' : 'Seret & lepas berkas PDF di sini'}
          subtitle="Pilih berkas PDF untuk digabung. Anda juga dapat melihat pratinjau halaman dan menghapus halaman yang tidak diperlukan sebelum mengunduh."
          buttonLabel={isLoadingFiles ? 'Memproses...' : 'Pilih Beberapa PDF'}
          onFilesSelected={handleAddFiles}
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 items-start">
      {/* Main Workspace */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* Header Bar */}
        <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#0B1426]">
              {viewMode === 'preview' ? 'Pratinjau & Pilih Halaman' : 'Urutan Berkas'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              {items.length} berkas · {totalSelectedPages} dari {totalPages} halaman dipilih
              {totalRemovedPages > 0 && ` · ${totalRemovedPages} dihapus`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* View Switcher */}
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'preview'
                    ? 'bg-white text-[#0B1426] shadow-sm'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Halaman</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'list'
                    ? 'bg-white text-[#0B1426] shadow-sm'
                    : 'text-slate-600 hover:text-[#0B1426]'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>Berkas</span>
              </button>
            </div>

            <button
              type="button"
              onClick={clearAllItems}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-[#C8102E] hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Kosongkan
            </button>

            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-[#0B1426] hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah PDF</span>
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    void handleAddFiles(Array.from(e.target.files));
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        </div>

        {/* File Order List View */}
        {viewMode === 'list' ? (
          <>
            <ul className="divide-y divide-slate-100">
              {items.map((item, idx) => {
                const removedCount = item.pageCount - item.selectedPages.length;
                return (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={() => setDraggedId(item.id)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverId !== item.id) setDragOverId(item.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverId === item.id) setDragOverId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropReorder(item.id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDragOverId(null);
                    }}
                    className={`px-4 sm:px-5 py-3 flex items-center gap-3 transition-colors ${
                      draggedId === item.id
                        ? 'opacity-40 bg-slate-50'
                        : dragOverId === item.id
                          ? 'bg-[#FEF2F2]/60'
                          : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <span
                      className="text-slate-400 hover:text-slate-600 cursor-grab active:cursor-grabbing shrink-0"
                      aria-hidden="true"
                    >
                      <GripVertical className="w-4 h-4" />
                    </span>

                    <span className="font-mono text-xs text-slate-400 tabular-nums w-5 text-right shrink-0">
                      {idx + 1}.
                    </span>

                    <div className="w-8 h-8 rounded-lg bg-slate-100 text-[#C8102E] flex items-center justify-center shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[#0B1426] truncate">{item.name}</p>
                      <p className="text-xs text-slate-500 tabular-nums">
                        {removedCount > 0
                          ? `${item.selectedPages.length} dari ${item.pageCount} halaman dipilih`
                          : `${item.pageCount} halaman`}{' '}
                        · {formatFileSize(item.size)}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setFilterFileId(item.id);
                          setViewMode('preview');
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium text-slate-600 hover:text-[#0B1426] hover:bg-slate-100 cursor-pointer whitespace-nowrap mr-1"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Pratinjau</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(idx, -1)}
                        disabled={idx === 0}
                        className="p-1.5 rounded-md text-slate-500 hover:text-[#0B1426] hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        aria-label="Naikkan urutan"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(idx, 1)}
                        disabled={idx === items.length - 1}
                        className="p-1.5 rounded-md text-slate-500 hover:text-[#0B1426] hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        aria-label="Turunkan urutan"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        className="p-1.5 rounded-md text-slate-400 hover:text-[#C8102E] hover:bg-red-50 cursor-pointer"
                        aria-label="Hapus berkas"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 text-xs text-slate-500">
              Seret ikon titik atau gunakan panah untuk mengatur urutan penggabungan berkas.
            </div>
          </>
        ) : (
          /* Page Preview & Exclusion Grid View */
          <>
            {/* Filter & Bulk Selection Toolbar */}
            <div className="px-4 sm:px-5 py-2.5 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                {items.length > 1 && (
                  <select
                    value={filterFileId}
                    onChange={(e) => setFilterFileId(e.target.value)}
                    aria-label="Filter berkas PDF"
                    className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 font-medium max-w-[220px] truncate cursor-pointer focus:outline-none focus:border-[#0B1426]"
                  >
                    <option value="all">Semua Berkas ({items.length})</option>
                    {items.map((item, idx) => (
                      <option key={item.id} value={item.id}>
                        {idx + 1}. {item.name} ({item.selectedPages.length}/{item.pageCount})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setSelectionForVisible(true)}
                  className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
                >
                  Pilih Semua
                </button>
                <button
                  type="button"
                  onClick={() => setSelectionForVisible(false)}
                  className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-slate-300 font-medium cursor-pointer whitespace-nowrap"
                >
                  Batalkan Semua
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                Klik halaman untuk menghapus atau mengembalikan ke hasil gabungan
              </span>
            </div>

            {/* Grouped File Sections */}
            <div className="p-4 sm:p-5 space-y-6">
              {visibleItems.map((item) => {
                const fileIndex = items.findIndex((i) => i.id === item.id);
                const removedCount = item.pageCount - item.selectedPages.length;
                return (
                  <div key={item.id} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-semibold text-[#C8102E] tabular-nums shrink-0">
                          {fileIndex + 1}.
                        </span>
                        <h3 className="text-sm font-semibold text-[#0B1426] truncate">
                          {item.name}
                        </h3>
                        <span className="text-xs text-slate-500 tabular-nums shrink-0">
                          · {item.selectedPages.length}/{item.pageCount} halaman
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {items.length > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={() => moveItem(fileIndex, -1)}
                              disabled={fileIndex === 0}
                              className="p-1 rounded text-slate-500 hover:text-[#0B1426] hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                              aria-label="Naikkan urutan berkas"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveItem(fileIndex, 1)}
                              disabled={fileIndex === items.length - 1}
                              className="p-1 rounded text-slate-500 hover:text-[#0B1426] hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                              aria-label="Turunkan urutan berkas"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => removeItem(item.id)}
                          className="p-1 rounded text-slate-400 hover:text-[#C8102E] hover:bg-red-50 cursor-pointer"
                          aria-label={`Hapus berkas ${item.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {removedCount > 0 && item.selectedPages.length === 0 && (
                      <p className="text-xs text-amber-700">
                        Seluruh halaman dari berkas ini sedang tidak dipilih (tidak ikut digabung).
                      </p>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
                      {Array.from({ length: item.pageCount }, (_, idx) => idx + 1).map((pageNum) => {
                        const isSelected = item.selectedPages.includes(pageNum);
                        const thumb = thumbnails[item.id]?.[pageNum];
                        const mergedOrder = mergedOrderMap.get(`${item.id}:${pageNum}`);

                        return (
                          <button
                            key={pageNum}
                            type="button"
                            onClick={() => togglePage(item.id, pageNum)}
                            className={`group relative flex flex-col rounded-lg border p-2 transition-all cursor-pointer text-left ${
                              isSelected
                                ? 'border-[#0B1426]/25 bg-white hover:border-[#C8102E]'
                                : 'border-dashed border-slate-300 bg-slate-50 hover:border-slate-400'
                            }`}
                          >
                            <div className="relative w-full aspect-[3/4] bg-slate-100 rounded-md overflow-hidden flex items-center justify-center">
                              {thumb ? (
                                <img
                                  src={thumb}
                                  alt={`${item.name} halaman ${pageNum}`}
                                  className={`w-full h-full object-contain bg-white transition-opacity ${
                                    isSelected ? 'opacity-100' : 'opacity-30 grayscale'
                                  }`}
                                  draggable={false}
                                />
                              ) : (
                                <span className="text-xs text-slate-400 font-mono tabular-nums">
                                  {pageNum}
                                </span>
                              )}

                              {!isSelected && (
                                <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                  <span className="px-2 py-1 rounded-md bg-slate-900/80 text-white text-[11px] font-medium inline-flex items-center gap-1">
                                    <X className="w-3 h-3" />
                                    <span>Dihapus</span>
                                  </span>
                                </span>
                              )}

                              <span
                                className={`absolute top-1.5 right-1.5 w-5 h-5 rounded-md flex items-center justify-center transition-colors ${
                                  isSelected
                                    ? 'bg-[#0B1426] text-white group-hover:bg-[#C8102E]'
                                    : 'bg-white border border-slate-300 text-transparent'
                                }`}
                                aria-hidden="true"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </span>
                            </div>

                            <div className="mt-2 flex items-center justify-between gap-1 text-[11px] tabular-nums">
                              <span
                                className={
                                  isSelected
                                    ? 'font-mono text-slate-600'
                                    : 'font-mono text-slate-400 line-through'
                                }
                              >
                                Hal. {pageNum}
                              </span>
                              {isSelected && mergedOrder ? (
                                <span className="font-mono font-semibold text-[#C8102E]">
                                  #{mergedOrder}
                                </span>
                              ) : (
                                <span className="text-slate-400">Batal</span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Action Sidebar */}
      <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 lg:sticky lg:top-24">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#0B1426]">Pengaturan Hasil</h3>
          <p className="text-xs text-slate-500 mt-1">
            Hanya halaman yang dicentang akan dimasukkan ke berkas PDF akhir sesuai nomor urut{' '}
            <span className="font-mono text-[#0B1426]">#1..#{totalSelectedPages || 0}</span>.
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="merge-filename" className="block text-xs font-medium text-slate-700">
            Nama berkas keluaran
          </label>
          <div className="flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-[#0B1426] focus-within:ring-1 focus-within:ring-[#0B1426] overflow-hidden">
            <input
              id="merge-filename"
              type="text"
              value={outputName}
              onChange={(e) => setOutputName(e.target.value)}
              placeholder="Gabungan_SMK2"
              className="flex-1 min-w-0 px-3 py-2 text-sm text-[#0B1426] focus:outline-none"
            />
            <span className="pr-3 text-xs font-mono text-slate-400 select-none">.pdf</span>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 space-y-2 text-xs text-slate-600 tabular-nums">
          <div className="flex justify-between">
            <span>Jumlah berkas</span>
            <span className="font-medium text-[#0B1426]">{items.length} PDF</span>
          </div>
          <div className="flex justify-between">
            <span>Halaman dipilih</span>
            <span className="font-medium text-[#0B1426]">
              {totalSelectedPages} / {totalPages} hal.
            </span>
          </div>
          {totalRemovedPages > 0 && (
            <div className="flex justify-between text-[#C8102E]">
              <span>Halaman dihapus</span>
              <span className="font-medium">{totalRemovedPages} hal.</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>Ukuran sumber</span>
            <span className="font-medium text-[#0B1426]">{formatFileSize(totalBytes)}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={handleMerge}
          disabled={isMerging || isLoadingFiles || totalSelectedPages === 0}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C8102E] text-white text-sm font-medium hover:bg-[#a60d26] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          {isMerging ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Menggabungkan...</span>
            </>
          ) : (
            <>
              <Download className="w-4 h-4" />
              <span>
                {items.length > 1
                  ? `Gabung ${totalSelectedPages} Halaman`
                  : `Unduh ${totalSelectedPages} Halaman`}
              </span>
            </>
          )}
        </button>

        {totalSelectedPages === 0 && (
          <p className="text-xs text-amber-700">
            Pilih minimal 1 halaman untuk mengunduh hasil PDF.
          </p>
        )}
      </aside>
    </div>
  );
};
