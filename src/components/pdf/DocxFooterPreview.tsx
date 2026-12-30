import React from 'react';
import type { FooterTextConfig, PreparedSignatureImage } from '../../utils/docxFooterTools';

interface DocxFooterPreviewProps {
  mode: 'detail' | 'a4';
  text: FooterTextConfig;
  makerImage: PreparedSignatureImage | null;
  reviewerImage: PreparedSignatureImage | null;
  makerHeightMm: number;
  reviewerHeightMm: number;
  footerBottomCm: number;
  orientation?: 'portrait' | 'landscape';
}

const FooterStrip: React.FC<{
  text: FooterTextConfig;
  makerImage: PreparedSignatureImage | null;
  reviewerImage: PreparedSignatureImage | null;
  makerHeightMm: number;
  reviewerHeightMm: number;
  scale?: 'detail' | 'mini';
}> = ({
  text,
  makerImage,
  reviewerImage,
  makerHeightMm,
  reviewerHeightMm,
  scale = 'detail',
}) => {
  const isMini = scale === 'mini';
  // Match Word Table Cell Size: Width 0.89" (~2.26 cm = ~12.6% of A4 content),
  // Height 0.18" (atLeast, auto-fits paraf + label tightly and symmetrically)
  const makerPx = isMini
    ? Math.max(9, Math.round(makerHeightMm * 1.45))
    : Math.max(18, Math.round(makerHeightMm * 3.8));
  const reviewerPx = isMini
    ? Math.max(9, Math.round(reviewerHeightMm * 1.45))
    : Math.max(18, Math.round(reviewerHeightMm * 3.8));
  const rowMinPx = isMini
    ? Math.max(18, Math.round(Math.max(makerHeightMm, reviewerHeightMm) * 1.45 + 7.5))
    : Math.max(46, Math.round((Math.max(makerHeightMm, reviewerHeightMm) + 5.6) * 3.8));

  const topDoubleBorder = isMini ? '1.5px double #000000' : '3px double #000000';
  const hairlineBorder = '1px solid #000000';
  const dottedDivider = '1px dotted #000000';

  return (
    <div
      className={`w-full bg-white text-black select-none ${
        isMini ? 'text-[5px] leading-[1.35]' : 'text-[10.5px] sm:text-[11px] leading-[1.48]'
      }`}
      style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
    >
      <table className="w-full border-collapse table-fixed">
        <colgroup>
          <col style={{ width: '79.7%' }} />
          <col style={{ width: '7.2%' }} />
          <col style={{ width: '13.1%' }} />
        </colgroup>
        <tbody>
          <tr style={{ height: `${rowMinPx}px` }}>
            {/* Copyright column spanning both rows */}
            <td
              rowSpan={2}
              className={`align-top ${isMini ? 'pt-[2px] pr-[3px]' : 'pt-1.5 pr-2'}`}
              style={{
                borderTop: topDoubleBorder,
                borderRight: dottedDivider,
              }}
            >
              <p className="text-black font-normal break-words">
                {text.copyrightLine1 || ' '}
              </p>
              <p
                className={`text-[#595959] break-words ${
                  isMini ? 'mt-[1.5px] leading-[1.3]' : 'mt-1.5 leading-[1.48]'
                }`}
              >
                {(() => {
                  const raw = text.copyrightLine2 || ' ';
                  const m = raw.match(/^(.*?)\s+(tanpa\s+izin\s+tertulis\.?)\s*$/i);
                  if (!m) return raw;
                  return (
                    <>
                      <span>{m[1]}</span>
                      <br />
                      <span className="whitespace-nowrap">{m[2]}</span>
                    </>
                  );
                })()}
              </p>
            </td>

            {/* "paraf" column spanning both rows (Arial 9pt, slightly larger than copyright 8pt) */}
            <td
              rowSpan={2}
              className={`align-top text-black ${
                isMini ? 'pt-[2px] pl-[2px] pr-[1px] text-[5.5px]' : 'pt-1.5 pl-1.5 pr-1 text-[12px]'
              }`}
              style={{
                borderTop: topDoubleBorder,
                borderLeft: dottedDivider,
              }}
            >
              <span className="whitespace-nowrap">{text.parafLabel}</span>
            </td>

            {/* Top signature box: Penyusun (double top border + hairline left/right/bottom) */}
            <td
              className={`align-middle text-center ${
                isMini ? 'px-[1px] py-[2px]' : 'px-0.5 py-1'
              }`}
              style={{
                borderTop: topDoubleBorder,
                borderLeft: hairlineBorder,
                borderRight: hairlineBorder,
                borderBottom: hairlineBorder,
              }}
            >
              <div
                className="w-full flex items-center justify-center overflow-hidden"
                style={{ minHeight: `${makerPx}px` }}
              >
                {makerImage ? (
                  <img
                    src={makerImage.dataUrl}
                    alt={`Paraf ${text.makerLabel}`}
                    className="max-w-full object-contain pointer-events-none"
                    style={{ maxHeight: `${makerPx}px` }}
                    draggable={false}
                  />
                ) : (
                  <span className="text-slate-300 text-[9px]">—</span>
                )}
              </div>
              <p
                className={`text-[#595959] truncate ${
                  isMini ? 'text-[4.4px] leading-none mt-[1px]' : 'text-[10px] leading-tight mt-0.5'
                }`}
              >
                {text.makerLabel}
              </p>
            </td>
          </tr>

          <tr style={{ height: `${rowMinPx}px` }}>
            {/* Bottom signature box: Pengulas */}
            <td
              className={`align-middle text-center ${
                isMini ? 'px-[1px] py-[2px]' : 'px-0.5 py-1'
              }`}
              style={{
                borderTop: hairlineBorder,
                borderLeft: hairlineBorder,
                borderRight: hairlineBorder,
                borderBottom: hairlineBorder,
              }}
            >
              <div
                className="w-full flex items-center justify-center overflow-hidden"
                style={{ minHeight: `${reviewerPx}px` }}
              >
                {reviewerImage ? (
                  <img
                    src={reviewerImage.dataUrl}
                    alt={`Paraf ${text.reviewerLabel}`}
                    className="max-w-full object-contain pointer-events-none"
                    style={{ maxHeight: `${reviewerPx}px` }}
                    draggable={false}
                  />
                ) : (
                  <span className="text-slate-300 text-[9px]">—</span>
                )}
              </div>
              <p
                className={`text-[#595959] truncate ${
                  isMini ? 'text-[4.4px] leading-none mt-[1px]' : 'text-[10px] leading-tight mt-0.5'
                }`}
              >
                {text.reviewerLabel}
              </p>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};

export const DocxFooterPreview: React.FC<DocxFooterPreviewProps> = ({
  mode,
  text,
  makerImage,
  reviewerImage,
  makerHeightMm,
  reviewerHeightMm,
  footerBottomCm,
  orientation = 'portrait',
}) => {
  if (mode === 'detail') {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-4 sm:p-6 shadow-xs overflow-x-auto">
        <div className="min-w-[490px]">
          <FooterStrip
            text={text}
            makerImage={makerImage}
            reviewerImage={reviewerImage}
            makerHeightMm={makerHeightMm}
            reviewerHeightMm={reviewerHeightMm}
            scale="detail"
          />
        </div>
      </div>
    );
  }

  // Proportional A4 sheet preview matching Footer_72807df2.pdf
  const isLandscape = orientation === 'landscape';
  const bottomPercent = Math.max(0.8, Math.min(10, (footerBottomCm / (isLandscape ? 21 : 29.7)) * 100));

  return (
    <div className="flex justify-center py-2">
      <div
        className={`relative bg-white border border-slate-300 shadow-sm flex flex-col justify-between overflow-hidden ${
          isLandscape ? 'w-full max-w-[460px] aspect-[297/210]' : 'w-full max-w-[330px] aspect-[210/297]'
        }`}
        style={{
          paddingLeft: '12.6%',
          paddingRight: '5.2%',
          paddingTop: '5%',
          paddingBottom: `${bottomPercent}%`,
        }}
      >
        {/* Subtle placeholder representing existing document content (untouched) */}
        <div className="space-y-3 opacity-55 pointer-events-none select-none">
          <div className="grid grid-cols-12 border border-slate-400 text-[5px] text-slate-500">
            <div className="col-span-3 border-r border-slate-400 p-1.5 space-y-1">
              <div className="h-2 w-4/5 bg-slate-300 rounded-[1px]" />
              <div className="h-1.5 w-full bg-slate-200 rounded-[1px]" />
            </div>
            <div className="col-span-6 border-r border-slate-400 p-1.5 flex flex-col items-center justify-center gap-1">
              <div className="h-1.5 w-2/3 bg-slate-400 rounded-[1px]" />
              <div className="h-1.5 w-3/4 bg-slate-300 rounded-[1px]" />
              <div className="h-1.5 w-1/2 bg-slate-300 rounded-[1px]" />
            </div>
            <div className="col-span-3 divide-y divide-slate-400">
              <div className="p-1"><div className="h-1.5 w-full bg-slate-300 rounded-[1px]" /></div>
              <div className="p-1"><div className="h-1 w-1/2 mx-auto bg-slate-200 rounded-[1px]" /></div>
              <div className="p-1"><div className="h-1 w-2/3 mx-auto bg-slate-200 rounded-[1px]" /></div>
            </div>
          </div>

          <p className="text-center text-[6px] font-medium text-slate-400 tracking-wide pt-1">
            Isi dokumen asli tetap utuh & tidak diubah
          </p>

          <div className="space-y-1.5 pt-1">
            <div className="h-1.5 w-1/3 bg-slate-300 rounded-[1px]" />
            <div className="h-1 w-full bg-slate-200 rounded-[1px]" />
            <div className="h-1 w-11/12 bg-slate-200 rounded-[1px]" />
            <div className="h-1 w-full bg-slate-200 rounded-[1px]" />
            <div className="h-1 w-4/5 bg-slate-200 rounded-[1px]" />
          </div>
          <div className="space-y-1.5 pt-2">
            <div className="h-1.5 w-2/5 bg-slate-300 rounded-[1px]" />
            <div className="h-1 w-full bg-slate-200 rounded-[1px]" />
            <div className="h-1 w-10/12 bg-slate-200 rounded-[1px]" />
            <div className="h-1 w-full bg-slate-200 rounded-[1px]" />
            <div className="h-1 w-3/4 bg-slate-200 rounded-[1px]" />
          </div>
        </div>

        {/* Exact Bottom Footer Preview */}
        <div className="pt-2">
          <FooterStrip
            text={text}
            makerImage={makerImage}
            reviewerImage={reviewerImage}
            makerHeightMm={makerHeightMm}
            reviewerHeightMm={reviewerHeightMm}
            scale="mini"
          />
        </div>
      </div>
    </div>
  );
};
