import React, { useCallback, useEffect, useRef, useState } from 'react';
import { renderAsync } from 'docx-preview';
import {
  ChevronLeft,
  ChevronRight,
  Layers,
  Loader2,
  Maximize2,
  Square,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface PageMeta {
  pageNumber: number;
  widthPx: number;
  heightPx: number;
  hasCustomFooter: boolean;
}

interface DocxAllPagesPreviewProps {
  docxBlob: Blob | null;
  isUpdatingDocx?: boolean;
  /** Keyword snippet (e.g. copyright line) used only to badge which pages carry the new footer */
  footerMatchText?: string;
}

const DEFAULT_A4_WIDTH_PX = 794;

export const DocxAllPagesPreview: React.FC<DocxAllPagesPreviewProps> = ({
  docxBlob,
  isUpdatingDocx = false,
  footerMatchText = '',
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const styleHostRef = useRef<HTMLDivElement | null>(null);
  const renderHostRef = useRef<HTMLDivElement | null>(null);
  const renderTokenRef = useRef(0);

  const [viewLayout, setViewLayout] = useState<'all' | 'single'>('all');
  const [zoomMode, setZoomMode] = useState<'fit' | 'actual'>('fit');
  const [containerWidth, setContainerWidth] = useState<number>(620);
  const [pagesMeta, setPagesMeta] = useState<PageMeta[]>([]);
  const [activePage, setActivePage] = useState<number>(1);
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Measure available container width cleanly for responsive A4 scaling
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const next = Math.max(260, el.clientWidth);
      setContainerWidth(next);
    };

    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Re-apply responsive scaling, page visibility, and clean header labels whenever layout/zoom/width/page changes
  const applyPageLayout = useCallback(
    (metaList: PageMeta[], layout: 'all' | 'single', currentPage: number, zoom: 'fit' | 'actual', availWidth: number) => {
      const host = renderHostRef.current;
      if (!host) return;

      const wrapper = host.querySelector<HTMLElement>('.smk2-docx-wrapper');
      if (!wrapper) return;

      const slots = Array.from(wrapper.querySelectorAll<HTMLElement>('.smk2-page-slot'));
      const usableWidth = Math.max(240, availWidth - 32);

      slots.forEach((slot, idx) => {
        const meta = metaList[idx];
        const pageNum = idx + 1;
        const pageEl = slot.querySelector<HTMLElement>('section.smk2-docx');
        if (!meta || !pageEl) return;

        const shouldShow = layout === 'all' || pageNum === currentPage;
        slot.style.display = shouldShow ? 'flex' : 'none';
        if (!shouldShow) return;

        const baseW = Math.max(200, meta.widthPx || DEFAULT_A4_WIDTH_PX);
        const baseH = Math.max(200, meta.heightPx || 1123);
        const scale = zoom === 'actual' ? 1 : Math.min(1, usableWidth / baseW);

        const scaledW = Math.round(baseW * scale);
        const scaledH = Math.round(baseH * scale);

        const frame = slot.querySelector<HTMLElement>('.smk2-page-frame');
        if (frame) {
          frame.style.width = `${scaledW}px`;
          frame.style.height = `${scaledH}px`;
        }

        const labelBar = slot.querySelector<HTMLElement>('.smk2-page-label');
        if (labelBar) {
          labelBar.style.width = `${scaledW}px`;
        }

        pageEl.style.width = `${baseW}px`;
        pageEl.style.transform = `scale(${scale})`;
        pageEl.style.transformOrigin = 'top left';
        pageEl.style.margin = '0';
      });
    },
    []
  );

  // Render actual .docx blob using docx-preview whenever docxBlob updates
  useEffect(() => {
    if (!docxBlob || !renderHostRef.current || !styleHostRef.current) {
      setPagesMeta([]);
      setRenderError(null);
      if (renderHostRef.current) renderHostRef.current.innerHTML = '';
      if (styleHostRef.current) styleHostRef.current.innerHTML = '';
      return;
    }

    const token = ++renderTokenRef.current;
    setIsRendering(true);
    setRenderError(null);

    const stagingBody = document.createElement('div');
    const stagingStyles = document.createElement('div');

    // Keep staging off-screen yet laid out so section heights measure accurately
    stagingBody.style.position = 'fixed';
    stagingBody.style.left = '-20000px';
    stagingBody.style.top = '0';
    stagingBody.style.visibility = 'hidden';
    stagingBody.style.pointerEvents = 'none';
    document.body.appendChild(stagingStyles);
    document.body.appendChild(stagingBody);

    const cleanupStaging = () => {
      stagingBody.remove();
      stagingStyles.remove();
    };

    const run = async () => {
      try {
        await renderAsync(docxBlob, stagingBody, stagingStyles, {
          className: 'smk2-docx',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          experimental: false,
          trimXmlDeclaration: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          renderChanges: false,
          renderComments: false,
        });

        if (token !== renderTokenRef.current) {
          cleanupStaging();
          return;
        }

        const wrapper = stagingBody.querySelector<HTMLElement>('.smk2-docx-wrapper');
        if (!wrapper) {
          throw new Error('Tidak dapat membangun halaman dokumen.');
        }

        const sections = Array.from(wrapper.querySelectorAll<HTMLElement>(':scope > section.smk2-docx'));
        const total = sections.length;
        const normalizedNeedle = footerMatchText.trim().slice(0, 28).toLowerCase();

        // Measure natural page sizes before moving into visible host
        const nextMeta: PageMeta[] = sections.map((sec, idx) => {
          const rect = sec.getBoundingClientRect();
          const widthPx = Math.max(240, Math.round(rect.width || sec.offsetWidth || DEFAULT_A4_WIDTH_PX));
          const heightPx = Math.max(300, Math.round(sec.scrollHeight || rect.height || 1123));

          const footerEl = sec.querySelector('footer');
          const footerText = (footerEl?.textContent || '').toLowerCase();
          const hasFooterImg = Boolean(footerEl?.querySelector('img'));
          const hasCustomFooter = Boolean(
            footerEl &&
              (normalizedNeedle ? footerText.includes(normalizedNeedle) : hasFooterImg)
          );

          return {
            pageNumber: idx + 1,
            widthPx,
            heightPx,
            hasCustomFooter,
          };
        });

        // Wrap each rendered page in a clean labeled slot for zero-reflow scaling
        const frag = document.createDocumentFragment();
        sections.forEach((sec, idx) => {
          const meta = nextMeta[idx];

          const slot = document.createElement('div');
          slot.className = 'smk2-page-slot';
          slot.dataset.page = String(meta.pageNumber);
          slot.style.display = 'flex';
          slot.style.flexDirection = 'column';
          slot.style.alignItems = 'center';
          slot.style.gap = '6px';
          slot.style.flexShrink = '0';

          const labelBar = document.createElement('div');
          labelBar.className = 'smk2-page-label';
          labelBar.style.display = 'flex';
          labelBar.style.alignItems = 'center';
          labelBar.style.justifyContent = 'space-between';
          labelBar.style.gap = '8px';
          labelBar.style.fontSize = '11px';
          labelBar.style.lineHeight = '1.2';
          labelBar.style.color = '#475569';

          const pageTitle = document.createElement('span');
          pageTitle.style.fontWeight = '600';
          pageTitle.style.color = '#0B1426';
          pageTitle.textContent = `Halaman ${meta.pageNumber} dari ${total}`;

          const statusTag = document.createElement('span');
          statusTag.style.fontSize = '10px';
          statusTag.style.fontWeight = '500';
          statusTag.style.padding = '2px 7px';
          statusTag.style.borderRadius = '9999px';
          if (meta.hasCustomFooter) {
            statusTag.textContent = 'Footer terpasang';
            statusTag.style.backgroundColor = '#ECFDF5';
            statusTag.style.color = '#047857';
            statusTag.style.border = '1px solid #A7F3D0';
          } else {
            statusTag.textContent = 'Tanpa footer baru';
            statusTag.style.backgroundColor = '#F1F5F9';
            statusTag.style.color = '#64748B';
            statusTag.style.border = '1px solid #CBD5E1';
          }

          labelBar.appendChild(pageTitle);
          labelBar.appendChild(statusTag);

          const frame = document.createElement('div');
          frame.className = 'smk2-page-frame';
          frame.style.position = 'relative';
          frame.style.overflow = 'hidden';
          frame.style.backgroundColor = '#FFFFFF';
          frame.style.border = '1px solid #CBD5E1';
          frame.style.boxShadow = '0 2px 10px rgba(15, 23, 42, 0.08)';
          frame.appendChild(sec);

          slot.appendChild(labelBar);
          slot.appendChild(frame);
          frag.appendChild(slot);
        });

        wrapper.innerHTML = '';
        wrapper.appendChild(frag);

        // Clean scoped override so docx-preview wrapper blends cleanly with app slate surface
        const overrideStyle = document.createElement('style');
        overrideStyle.textContent = `
          .smk2-docx-wrapper {
            background: transparent !important;
            padding: 16px 12px !important;
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            gap: 20px !important;
          }
          .smk2-docx-wrapper section.smk2-docx {
            background: #FFFFFF !important;
            box-shadow: none !important;
            margin: 0 !important;
          }
          .smk2-docx-wrapper section.smk2-docx > footer {
            display: flex !important;
            flex-direction: column !important;
            justify-content: flex-end !important;
            align-items: center !important;
          }
          .smk2-docx-wrapper section.smk2-docx > footer > table {
            margin-left: auto !important;
            margin-right: auto !important;
          }
          .smk2-docx-wrapper section.smk2-docx img {
            max-width: 100%;
          }
        `;
        stagingStyles.appendChild(overrideStyle);

        // Move rendered DOM and scoped styles into live preview containers atomically
        const liveStyleHost = styleHostRef.current;
        const liveRenderHost = renderHostRef.current;
        if (liveStyleHost && liveRenderHost) {
          liveStyleHost.innerHTML = '';
          while (stagingStyles.firstChild) {
            liveStyleHost.appendChild(stagingStyles.firstChild);
          }

          liveRenderHost.innerHTML = '';
          liveRenderHost.appendChild(wrapper);
        }

        cleanupStaging();

        setPagesMeta(nextMeta);
        setActivePage((prev) => Math.max(1, Math.min(prev, Math.max(1, total))));
      } catch (err) {
        cleanupStaging();
        if (token !== renderTokenRef.current) return;
        console.error('Gagal merender pratinjau halaman docx:', err);
        setRenderError('Pratinjau otomatis gagal memuat dokumen ini, namun berkas .docx tetap bisa langsung diunduh.');
      } finally {
        if (token === renderTokenRef.current) {
          setIsRendering(false);
        }
      }
    };

    void run();

    return () => {
      cleanupStaging();
    };
  }, [docxBlob, footerMatchText]);

  // Keep scaling synchronized when layout, active page, zoom mode, or column width changes
  useEffect(() => {
    applyPageLayout(pagesMeta, viewLayout, activePage, zoomMode, containerWidth);
  }, [pagesMeta, viewLayout, activePage, zoomMode, containerWidth, applyPageLayout]);

  const totalPages = pagesMeta.length;

  const jumpToPage = (target: number) => {
    if (totalPages === 0) return;
    const clamped = Math.max(1, Math.min(totalPages, target));
    setActivePage(clamped);

    if (viewLayout === 'all' && renderHostRef.current) {
      const slot = renderHostRef.current.querySelector<HTMLElement>(
        `.smk2-page-slot[data-page="${clamped}"]`
      );
      if (slot && scrollContainerRef.current) {
        slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } else if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Track visible page while scrolling in "all" mode
  const handleScroll = () => {
    if (viewLayout !== 'all' || !scrollContainerRef.current || !renderHostRef.current) return;
    const containerRect = scrollContainerRef.current.getBoundingClientRect();
    const midY = containerRect.top + Math.min(180, containerRect.height * 0.35);
    const slots = Array.from(renderHostRef.current.querySelectorAll<HTMLElement>('.smk2-page-slot'));
    for (let i = 0; i < slots.length; i++) {
      const rect = slots[i].getBoundingClientRect();
      if (rect.top <= midY && rect.bottom >= containerRect.top + 24) {
        const pNum = i + 1;
        setActivePage((prev) => (prev === pNum ? prev : pNum));
        break;
      }
    }
  };

  const pagesWithFooterCount = pagesMeta.filter((p) => p.hasCustomFooter).length;

  return (
    <div className="space-y-3">
      {/* Toolbar: View mode + Page jump + Zoom */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200/80">
          <button
            type="button"
            onClick={() => setViewLayout('all')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
              viewLayout === 'all'
                ? 'bg-white text-[#0B1426] shadow-xs'
                : 'text-slate-600 hover:text-[#0B1426]'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Semua Halaman
          </button>
          <button
            type="button"
            onClick={() => setViewLayout('single')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
              viewLayout === 'single'
                ? 'bg-white text-[#0B1426] shadow-xs'
                : 'text-slate-600 hover:text-[#0B1426]'
            }`}
          >
            <Square className="w-3 h-3" />
            1 Halaman
          </button>
        </div>

        {/* Page navigation */}
        {totalPages > 0 && (
          <div className="inline-flex items-center gap-1 text-xs">
            <button
              type="button"
              disabled={activePage <= 1}
              onClick={() => jumpToPage(activePage - 1)}
              aria-label="Halaman sebelumnya"
              className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <div className="inline-flex items-center gap-1 px-2 text-slate-600 tabular-nums">
              <span>Hal.</span>
              <input
                type="number"
                min={1}
                max={totalPages}
                value={activePage}
                onChange={(e) => {
                  const val = parseInt(e.target.value, 10);
                  if (Number.isFinite(val)) jumpToPage(val);
                }}
                aria-label="Nomor halaman"
                className="w-11 px-1.5 py-0.5 text-center rounded border border-slate-300 text-xs font-mono text-[#0B1426] focus:outline-none focus:border-[#0B1426]"
              />
              <span>/ {totalPages}</span>
            </div>
            <button
              type="button"
              disabled={activePage >= totalPages}
              onClick={() => jumpToPage(activePage + 1)}
              aria-label="Halaman berikutnya"
              className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Zoom toggle */}
        <button
          type="button"
          onClick={() => setZoomMode((z) => (z === 'fit' ? 'actual' : 'fit'))}
          title={zoomMode === 'fit' ? 'Perbesar ke ukuran 100%' : 'Sesuaikan lebar panel'}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-xs font-medium text-slate-600 hover:text-[#0B1426] hover:bg-slate-50 cursor-pointer"
        >
          {zoomMode === 'fit' ? (
            <>
              <ZoomIn className="w-3.5 h-3.5" />
              100%
            </>
          ) : (
            <>
              <Maximize2 className="w-3.5 h-3.5" />
              Pas Lebar
            </>
          )}
        </button>
      </div>

      {/* Compact page summary bar + quick jump chips when <= 12 pages */}
      {totalPages > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span className="tabular-nums">
            Terdeteksi <strong className="text-[#0B1426]">{totalPages}</strong> halaman ·{' '}
            <strong className="text-emerald-700">{pagesWithFooterCount}</strong> dengan footer
          </span>
          {totalPages <= 14 && (
            <div className="flex flex-wrap items-center gap-1">
              {pagesMeta.map((p) => {
                const isActive = p.pageNumber === activePage;
                return (
                  <button
                    key={p.pageNumber}
                    type="button"
                    onClick={() => jumpToPage(p.pageNumber)}
                    title={`Halaman ${p.pageNumber}${p.hasCustomFooter ? ' (footer terpasang)' : ' (tanpa footer baru)'}`}
                    className={`min-w-[24px] h-6 px-1.5 rounded text-[11px] font-mono transition-colors cursor-pointer border ${
                      isActive
                        ? 'bg-[#0B1426] text-white border-[#0B1426]'
                        : p.hasCustomFooter
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                          : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {p.pageNumber}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Rendered Pages Viewport */}
      <div className="relative rounded-lg border border-slate-200 bg-[#EEF2F6]">
        {(isUpdatingDocx || isRendering) && (
          <div className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 border border-slate-200 shadow-xs text-[11px] font-medium text-slate-700">
            <Loader2 className="w-3 h-3 animate-spin text-[#C8102E]" />
            <span>Memperbarui pratinjau…</span>
          </div>
        )}

        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className={`w-full overflow-y-auto overflow-x-auto ${
            viewLayout === 'all' ? 'max-h-[760px]' : 'max-h-[820px]'
          } min-h-[340px]`}
        >
          {/* Scoped styles injected by docx-preview */}
          <div ref={styleHostRef} />

          {/* Rendered pages host */}
          <div ref={renderHostRef} />

          {!docxBlob && !isRendering && !isUpdatingDocx && (
            <div className="h-[320px] flex items-center justify-center text-xs text-slate-500 px-6 text-center">
              Menyiapkan pratinjau setiap halaman…
            </div>
          )}

          {renderError && (
            <div className="h-[260px] flex flex-col items-center justify-center gap-2 px-6 text-center">
              <ZoomOut className="w-5 h-5 text-slate-400" />
              <p className="text-xs text-slate-600 max-w-sm">{renderError}</p>
            </div>
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-500">
        Pratinjau ini dirender langsung dari berkas <span className="font-mono">.docx</span> hasil pembaruan. Sedikit perbedaan posisi baris atau jenis font dapat terjadi dibanding Microsoft Word desktop.
      </p>
    </div>
  );
};
