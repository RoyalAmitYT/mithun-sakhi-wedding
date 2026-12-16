"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import type { DrivePhotoItem } from "@/lib/drive-types";
import { formatBytes, streamBinaryDownload } from "./drive-gallery-utils";

interface DrivePhotoLightboxProps {
  photo: DrivePhotoItem | null;
  displayIndex: number;
  totalInView: number;
  globalPosition?: number;
  totalInGallery?: number;
  isSelected: boolean;
  onToggleSelect: (photo: DrivePhotoItem) => void;
  onClose: () => void;
  onNext: () => void;
  onPrev: () => void;
  canNext: boolean;
  canPrev: boolean;
}

interface LightboxPhotoContentProps extends Omit<DrivePhotoLightboxProps, "photo"> {
  photo: DrivePhotoItem;
}

function LightboxPhotoContent({
  photo,
  displayIndex,
  totalInView,
  globalPosition,
  totalInGallery,
  isSelected,
  onToggleSelect,
  onClose,
  onNext,
  onPrev,
  canNext,
  canPrev,
}: LightboxPhotoContentProps) {
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownloadOriginal = async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadError(null);
    setDownloadProgress("Starting download...");

    try {
      await streamBinaryDownload({
        url: `/api/drive/download/${photo.id}`,
        defaultFilename: photo.name,
        fallbackExpectedBytes: photo.sizeBytes,
        onProgress: (loaded, total) => {
          if (total > 0) {
            const pct = Math.min(100, Math.round((loaded / total) * 100));
            setDownloadProgress(
              `Downloading ${pct}% (${formatBytes(loaded)} / ${formatBytes(total)})`
            );
          } else {
            setDownloadProgress(`Downloading ${formatBytes(loaded)}...`);
          }
        },
      });
      setDownloadProgress(null);
    } catch (err) {
      setDownloadProgress(null);
      setDownloadError(
        err instanceof Error ? err.message : "Failed to download original photograph."
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      {/* Top Bar */}
      <div className="w-full flex items-center justify-between gap-3 pb-3 text-white/90">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-sans font-semibold uppercase tracking-wider bg-white/15 text-[#DFCEB5] border border-white/20 shrink-0">
            Original JPG
          </span>
          <span className="text-xs font-sans text-white/75 truncate">
            {globalPosition && totalInGallery
              ? `${globalPosition} of ${totalInGallery}`
              : `${displayIndex + 1} of ${totalInView}`}
          </span>
          <span className="hidden sm:inline text-xs font-sans text-white/50 truncate">
            &middot; {photo.name} ({photo.width}&times;{photo.height} &middot;{" "}
            {formatBytes(photo.sizeBytes)})
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onToggleSelect(photo)}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-full text-xs font-sans font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E] ${
              isSelected
                ? "bg-[#7D1525] text-white border border-[#B8975E]/60"
                : "bg-white/10 hover:bg-white/20 text-white border border-white/20"
            }`}
            aria-pressed={isSelected}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill={isSelected ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="2"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <span>{isSelected ? "Selected" : "Select"}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E]"
            aria-label="Close viewer"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {/* Image Viewer Container */}
      <div className="relative w-full h-[64vh] sm:h-[72vh] md:h-[76vh] flex items-center justify-center rounded-2xl overflow-hidden bg-black/70 border border-white/15 shadow-2xl">
        {/* Ambient Blurred Backdrop using lightweight grid thumb */}
        <div
          className="absolute inset-0 overflow-hidden pointer-events-none select-none"
          aria-hidden="true"
        >
          <Image
            src={`/api/drive/thumb/${photo.id}?variant=grid`}
            alt=""
            fill
            sizes="100vw"
            className="object-cover scale-125 blur-3xl opacity-35 brightness-75"
            unoptimized
          />
          <div className="absolute inset-0 bg-black/45 backdrop-blur-xs" />
        </div>

        {/* Loading indicator until high-res preview loads */}
        {!previewLoaded && !previewError && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
            <div className="w-10 h-10 rounded-full border-2 border-[#B8975E]/30 border-t-[#B8975E] animate-spin" />
          </div>
        )}

        {previewError ? (
          <div className="relative z-10 text-center px-6 py-8 text-white/80 space-y-3">
            <p className="font-serif text-lg">Preview temporarily unavailable</p>
            <button
              type="button"
              onClick={() => {
                setPreviewError(false);
                setPreviewLoaded(false);
                setRetryCount((c) => c + 1);
              }}
              className="px-4 py-2 rounded-full text-xs font-semibold bg-[#B8975E] text-[#24181B] cursor-pointer"
            >
              Retry Preview
            </button>
          </div>
        ) : (
          <Image
            src={`/api/drive/thumb/${photo.id}?variant=preview${retryCount > 0 ? `&r=${retryCount}` : ""}`}
            alt={photo.name}
            fill
            sizes="(max-width: 768px) 96vw, (max-width: 1280px) 92vw, 1400px"
            onLoad={() => setPreviewLoaded(true)}
            onError={() => setPreviewError(true)}
            className={`object-contain z-10 drop-shadow-[0_16px_36px_rgba(0,0,0,0.65)] transition-opacity duration-200 ${
              previewLoaded ? "opacity-100" : "opacity-0"
            }`}
            unoptimized
            priority
          />
        )}

        {/* Prev Button */}
        {canPrev && (
          <button
            type="button"
            onClick={onPrev}
            className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center transition-colors cursor-pointer border border-white/25 shadow-xl backdrop-blur-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E]"
            aria-label="Previous photograph"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
        )}

        {/* Next Button */}
        {canNext && (
          <button
            type="button"
            onClick={onNext}
            className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full bg-black/55 hover:bg-black/80 text-white flex items-center justify-center transition-colors cursor-pointer border border-white/25 shadow-xl backdrop-blur-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E]"
            aria-label="Next photograph"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="w-full mt-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 text-white">
        <div className="text-center sm:text-left">
          <p className="font-sans text-xs text-white/75">
            {photo.name} &middot; {photo.width}&times;{photo.height} &middot;{" "}
            {formatBytes(photo.sizeBytes)}
          </p>
          {downloadError && (
            <p role="alert" className="text-xs text-red-300 mt-1">
              {downloadError}
            </p>
          )}
        </div>

        <button
          type="button"
          disabled={downloading}
          onClick={handleDownloadOriginal}
          className="min-h-[42px] px-5 py-2 rounded-full text-xs font-sans font-semibold bg-[#B8975E] text-[#24181B] hover:bg-white disabled:opacity-75 active:scale-95 transition-all shadow-md inline-flex items-center gap-2 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E]"
        >
          {downloading ? (
            <>
              <span className="w-3.5 h-3.5 border-2 border-[#24181B] border-t-transparent rounded-full animate-spin" />
              <span>{downloadProgress || "Downloading..."}</span>
            </>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>Download Original JPG ({formatBytes(photo.sizeBytes)})</span>
            </>
          )}
        </button>
      </div>
    </>
  );
}

const emptySubscribe = () => () => {};

export function DrivePhotoLightbox({
  photo,
  onClose,
  onNext,
  onPrev,
  canNext,
  canPrev,
  ...rest
}: DrivePhotoLightboxProps) {
  const shouldReduceMotion = useReducedMotion();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  useEffect(() => {
    if (!photo) return;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" && canNext) onNext();
      else if (e.key === "ArrowLeft" && canPrev) onPrev();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [photo, canNext, canPrev, onClose, onNext, onPrev]);

  if (!mounted || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <AnimatePresence>
      {photo && (
        <motion.div
          key="drive-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Photograph Viewer: ${photo.name}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 bg-black/92 backdrop-blur-md"
          onClick={onClose}
        >
          <motion.div
            initial={
              shouldReduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: 12 }
            }
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={
              shouldReduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: 12 }
            }
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative max-w-6xl w-full max-h-[94vh] flex flex-col items-center"
            onClick={(e) => e.stopPropagation()}
          >
            <LightboxPhotoContent
              key={photo.id}
              photo={photo}
              onClose={onClose}
              onNext={onNext}
              onPrev={onPrev}
              canNext={canNext}
              canPrev={canPrev}
              {...rest}
            />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
