import React, { useState } from 'react';
import { Crop, FileImage, FilePlus2, FileText, Scissors } from 'lucide-react';
import { MergePdfTool } from './pdf/MergePdfTool';
import { ExtractPdfTool } from './pdf/ExtractPdfTool';
import { CropPdfTool } from './pdf/CropPdfTool';
import { PdfToImageTool } from './pdf/PdfToImageTool';
import { WordFooterTool } from './pdf/WordFooterTool';

type ToolId = 'merge' | 'extract' | 'crop' | 'to-image' | 'word-footer';

interface ToolTab {
  id: ToolId;
  shortLabel: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const TOOL_TABS: ReadonlyArray<ToolTab> = [
  {
    id: 'merge',
    shortLabel: 'Gabung PDF',
    title: 'Gabung PDF',
    description: 'Satukan beberapa berkas PDF menjadi satu dokumen sesuai urutan pilihan Anda.',
    icon: FilePlus2,
  },
  {
    id: 'extract',
    shortLabel: 'Ekstrak PDF',
    title: 'Ekstrak PDF',
    description: 'Ambil halaman tertentu ke PDF baru atau pisahkan tiap halaman ke arsip ZIP.',
    icon: Scissors,
  },
  {
    id: 'crop',
    shortLabel: 'Crop PDF',
    title: 'Crop PDF',
    description: 'Potong tepi halaman PDF sesuai area pilihan 100% tanpa mengurangi kualitas teks maupun gambar asli.',
    icon: Crop,
  },
  {
    id: 'to-image',
    shortLabel: 'PDF ke JPG',
    title: 'Ubah PDF ke Foto JPG',
    description: 'Konversi halaman PDF menjadi gambar JPG berukuran ringan sesuai resolusi pilihan Anda.',
    icon: FileImage,
  },
  {
    id: 'word-footer',
    shortLabel: 'Footer Word',
    title: 'Ganti Footer Word (A4)',
    description: 'Ganti hanya bagian footer dokumen Word (.docx) dengan paraf pembuat & pengulas tanpa mengubah isi lainnya.',
    icon: FileText,
  },
];

interface PdfToolsPageProps {
  onNotify: (title: string, message: string, severity?: 'info' | 'success' | 'error') => void;
}

export const PdfToolsPage: React.FC<PdfToolsPageProps> = ({ onNotify }) => {
  const [activeTool, setActiveTool] = useState<ToolId>('merge');
  const currentTab = TOOL_TABS.find((t) => t.id === activeTool) ?? TOOL_TABS[0];

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F7FA] text-[#0B1426]">
      {/* Header: Brand name & logo only — zero menus, zero login */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="h-1 w-full esdm-ribbon" aria-hidden="true" />
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center">
          <div className="flex items-center gap-3 shrink-0">
            <img
              src="./assets/sks-esdm-logos.png"
              alt="PT. SKS Listrik Kalimantan dan Kementerian ESDM"
              className="h-6 sm:h-7 lg:h-8 w-auto object-contain select-none shrink-0"
              draggable={false}
            />
            <span className="h-5 w-px bg-slate-200 shrink-0" aria-hidden="true" />
            <span className="font-display text-sm sm:text-base lg:text-lg font-bold tracking-tight text-[#0B1426] whitespace-nowrap shrink-0">
              SMK2 Kalteng–1
            </span>
          </div>
        </div>
      </header>

      {/* Main Tools Workspace */}
      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-6">
        {/* Heading + Privacy context */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-500">
              PT. SKS Listrik Kalimantan · IPP3 Kalteng–1 (2 × 100 MW)
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#0B1426] tracking-tight text-balance">
              Tools Dokumen Tim SMK2
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl">
              {currentTab.description}
            </p>
          </div>

          <p className="text-xs text-slate-500 md:text-right shrink-0">
            Diproses langsung di browser · Berkas tidak diunggah ke server
          </p>
        </div>

        {/* Interactive Tool Selector Tabs */}
        <div
          role="tablist"
          aria-label="Pilih tools dokumen"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5 p-1.5 bg-slate-200/70 rounded-xl"
        >
          {TOOL_TABS.map((tab, index) => {
            const Icon = tab.icon;
            const isActive = activeTool === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isActive}
                onClick={() => setActiveTool(tab.id)}
                className={`flex items-center justify-center sm:justify-start gap-2.5 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap min-w-0 ${
                  isActive
                    ? 'bg-white text-[#0B1426] shadow-sm'
                    : 'text-slate-600 hover:text-[#0B1426] hover:bg-white/50'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[#C8102E]' : 'text-slate-500'
                  }`}
                />
                <span className="truncate">
                  <span className="font-mono text-xs text-slate-400 mr-1.5 hidden sm:inline">
                    {index + 1}.
                  </span>
                  {tab.shortLabel}
                </span>
              </button>
            );
          })}
        </div>

        {/* Active Tool Panels (kept mounted to preserve user work across tab switches) */}
        <div className="pt-1">
          <div className={activeTool === 'merge' ? 'block animate-fade-slide' : 'hidden'}>
            <MergePdfTool onNotify={onNotify} />
          </div>
          <div className={activeTool === 'extract' ? 'block animate-fade-slide' : 'hidden'}>
            <ExtractPdfTool onNotify={onNotify} />
          </div>
          <div className={activeTool === 'crop' ? 'block animate-fade-slide' : 'hidden'}>
            <CropPdfTool onNotify={onNotify} />
          </div>
          <div className={activeTool === 'to-image' ? 'block animate-fade-slide' : 'hidden'}>
            <PdfToImageTool onNotify={onNotify} />
          </div>
          <div className={activeTool === 'word-footer' ? 'block animate-fade-slide' : 'hidden'}>
            <WordFooterTool onNotify={onNotify} />
          </div>
        </div>
      </main>

      {/* Minimal Corporate Footer */}
      <footer className="border-t border-slate-200 bg-white mt-auto">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>© 2026 PT. SKS Listrik Kalimantan · Tim SMK2 IPP3 Kalteng–1</span>
          <span>Alat bantu kerja internal · Berjalan lokal tanpa login</span>
        </div>
      </footer>
    </div>
  );
};
