import React, { useRef, useState } from 'react';
import { Upload } from 'lucide-react';

interface FileDropzoneProps {
  accept?: string;
  multiple?: boolean;
  title: string;
  subtitle: string;
  buttonLabel?: string;
  compact?: boolean;
  onFilesSelected: (files: File[]) => void;
}

export const FileDropzone: React.FC<FileDropzoneProps> = ({
  accept = 'application/pdf,.pdf',
  multiple = false,
  title,
  subtitle,
  buttonLabel = 'Pilih Berkas',
  compact = false,
  onFilesSelected,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFilesSelected(Array.from(fileList));
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        handleFiles(e.dataTransfer.files);
      }}
      onClick={() => inputRef.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      className={`group rounded-xl border border-dashed transition-colors duration-150 cursor-pointer flex flex-col items-center justify-center text-center select-none ${
        isDragging
          ? 'border-[#C8102E] bg-[#FEF2F2]/60'
          : 'border-slate-300 bg-white hover:border-[#0B1426]/40 hover:bg-slate-50/70'
      } ${compact ? 'px-5 py-6' : 'px-6 py-12 sm:py-16'}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
      />

      <div
        className={`rounded-xl flex items-center justify-center transition-colors ${
          isDragging ? 'bg-[#C8102E]/10 text-[#C8102E]' : 'bg-slate-100 text-[#0B1426]'
        } ${compact ? 'w-10 h-10 mb-3' : 'w-12 h-12 mb-4'}`}
      >
        <Upload className={compact ? 'w-4.5 h-4.5' : 'w-5 h-5'} />
      </div>

      <p className={`font-display font-semibold text-[#0B1426] ${compact ? 'text-sm' : 'text-base sm:text-lg'}`}>
        {title}
      </p>
      <p className="mt-1 text-xs sm:text-sm text-slate-500 max-w-md">{subtitle}</p>

      <span className="mt-4 inline-flex items-center px-4 py-2 rounded-lg bg-[#0B1426] text-white text-sm font-medium group-hover:bg-[#172540] transition-colors whitespace-nowrap shrink-0">
        {buttonLabel}
      </span>
    </div>
  );
};
