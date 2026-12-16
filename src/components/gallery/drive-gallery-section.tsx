"use client";

import React, { useState, useMemo, useRef, useCallback, useSyncExternalStore } from "react";
import Image from "next/image";
import {
  DRIVE_GALLERY_PAGE_SIZE,
  MAX_ZIP_FILES,
  MAX_ZIP_TOTAL_BYTES,
  type DrivePhotoItem,
  type PaginatedDrivePhotosResult,
} from "@/lib/drive-types";
import {
  formatBytes,
  getPaginationWindow,
  getSelectionSnapshot,
  getServerSelectionSnapshot,
  streamBinaryDownload,
  subscribeSelection,
  updateStoredSelection,
} from "./drive-gallery-utils";
import { DrivePhotoLightbox } from "./drive-photo-lightbox";

interface DriveGallerySectionProps {
  initialPageData: PaginatedDrivePhotosResult;
}

interface DriveMasonryCardProps {
  photo: DrivePhotoItem;
  isSelected: boolean;
  selectMode: boolean;
  onToggleSelect: (photo: DrivePhotoItem) => void;
  onOpenLightbox: (photo: DrivePhotoItem) => void;
}

function DriveMasonryCard({
  photo,
  isSelected,
  selectMode,
  onToggleSelect,
  onOpenLightbox,
}: DriveMasonryCardProps) {
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [retrySeed, setRetrySeed] = useState(0);

  const handleCardClick = () => {
    if (selectMode) {
      onToggleSelect(photo);
    } else {
      onOpenLightbox(photo);
    }
  };

  return (
    <div
      className={`break-inside-avoid mb-3.5 sm:mb-4 lg:mb-5 group relative rounded-2xl overflow-hidden bg-white border transition-all duration-200 select-none ${
        isSelected
          ? "border-[#7D1525] ring-2 ring-[#7D1525] shadow-[0_10px_28px_rgba(125,21,37,0.22)]"
          : "border-[#E4D5C3] shadow-[0_4px_16px_rgba(41,35,34,0.06)] hover:shadow-[0_12px_28px_rgba(184,151,94,0.20)] hover:border-[#B8975E]/60"
      }`}
    >
      {/* Main Clickable Area */}
      <div
        role="button"
        tabIndex={0}
        aria-label={
          selectMode
            ? `${isSelected ? "Deselect" : "Select"} ${photo.name}`
            : `Preview ${photo.name}`
        }
        onClick={handleCardClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleCardClick();
          }
        }}
        className="relative w-full overflow-hidden bg-[#24181B]/5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E] block"
        style={{ aspectRatio: String(photo.aspectRatio || 0.75) }}
      >
        {!isLoaded && !hasError && (
          <div
            className="absolute inset-0 bg-gradient-to-r from-[#24181B]/5 via-[#B8975E]/12 to-[#24181B]/5 animate-pulse"
            aria-hidden="true"
          />
        )}

        {hasError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-[#FAF5EB]">
            <p className="font-sans text-xs text-[#5C5452] mb-2">
              Preview unavailable
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setHasError(false);
                setIsLoaded(false);
                setRetrySeed((s) => s + 1);
              }}
              className="px-3 py-1.5 rounded-full text-[11px] font-sans font-semibold bg-[#7D1525] text-white cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : (
          <Image
            src={`/api/drive/thumb/${photo.id}?variant=grid${retrySeed > 0 ? `&r=${retrySeed}` : ""}`}
            alt={photo.name}
            width={600}
            height={Math.max(200, Math.round(600 / (photo.aspectRatio || 0.75)))}
            sizes="(max-width: 767px) 50vw, (max-width: 1023px) 33vw, (max-width: 1279px) 25vw, 20vw"
            loading="lazy"
            onLoad={() => setIsLoaded(true)}
            onError={() => setHasError(true)}
            className={`w-full h-auto object-cover block select-none transition-opacity duration-300 ${
              isLoaded ? "opacity-100" : "opacity-0"
            }`}
            unoptimized
          />
        )}

        {/* Subtle bottom hover gradient */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none" />

        {/* File size subtle badge on hover */}
        <div className="absolute bottom-2.5 left-2.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none">
          <span className="px-2 py-0.5 rounded-full text-[10px] font-sans font-medium bg-black/55 text-white/95 backdrop-blur-xs">
            {formatBytes(photo.sizeBytes)}
          </span>
        </div>

        {/* Bottom-right preview / zoom icon */}
        <div
          className="absolute bottom-2.5 right-2.5 w-7 h-7 rounded-lg bg-black/40 backdrop-blur-md border border-white/25 flex items-center justify-center text-white/95 shadow-sm pointer-events-none"
          aria-hidden="true"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
        </div>
      </div>

      {/* Dedicated Corner Selection Checkbox (44px accessible touch target) */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect(photo);
        }}
        aria-label={isSelected ? `Deselect ${photo.name}` : `Select ${photo.name}`}
        aria-pressed={isSelected}
        className={`absolute top-1.5 right-1.5 z-10 w-10 h-10 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E] ${
          isSelected
            ? "opacity-100"
            : selectMode
              ? "opacity-95"
              : "opacity-85 sm:opacity-0 sm:group-hover:opacity-100"
        }`}
      >
        <span
          className={`w-7 h-7 rounded-full flex items-center justify-center border shadow-sm transition-colors ${
            isSelected
              ? "bg-[#7D1525] border-white text-white"
              : "bg-white/90 border-[#B8975E]/60 text-[#292322] hover:bg-white"
          }`}
        >
          {isSelected ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <span className="w-2.5 h-2.5 rounded-full border border-[#8E6D38]" />
          )}
        </span>
      </button>
    </div>
  );
}

export function DriveGallerySection({ initialPageData }: DriveGallerySectionProps) {
  const sectionRef = useRef<HTMLDivElement | null>(null);
  const pageCacheRef = useRef<Map<number, DrivePhotoItem[]>>(
    new Map([[initialPageData.page, initialPageData.photos]])
  );
  const abortRef = useRef<AbortController | null>(null);

  const [currentPage, setCurrentPage] = useState(initialPageData.page);
  const [totalCount, setTotalCount] = useState(initialPageData.totalCount);
  const [totalPages, setTotalPages] = useState(initialPageData.totalPages);
  const [photos, setPhotos] = useState<DrivePhotoItem[]>(initialPageData.photos);
  const [loadingPage, setLoadingPage] = useState(false);
  const [pageError, setPageError] = useState<string | null>(initialPageData.error || null);

  // Selection state (persisted in localStorage across pagination via useSyncExternalStore)
  const selectedItems = useSyncExternalStore(
    subscribeSelection,
    getSelectionSnapshot,
    getServerSelectionSnapshot
  );
  const [selectMode, setSelectMode] = useState(false);
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);

  // Lightbox state
  const [lightboxPhotoId, setLightboxPhotoId] = useState<string | null>(null);

  // ZIP batch download state
  const [zipDownloading, setZipDownloading] = useState(false);
  const [zipProgress, setZipProgress] = useState<string | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);

  const isSelectedViewActive = showSelectedOnly && selectedItems.length > 0;

  const selectedIdSet = useMemo(
    () => new Set(selectedItems.map((item) => item.id)),
    [selectedItems]
  );

  const totalSelectedBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + (item.sizeBytes || 0), 0),
    [selectedItems]
  );

  const exceedsZipCount = selectedItems.length > MAX_ZIP_FILES;
  const exceedsZipBytes = totalSelectedBytes > MAX_ZIP_TOTAL_BYTES;
  const canDownloadZip =
    selectedItems.length > 0 && !exceedsZipCount && !exceedsZipBytes && !zipDownloading;

  const displayedPhotos = isSelectedViewActive ? selectedItems : photos;

  const fetchPage = useCallback(
    async (targetPage: number, skipCache = false) => {
      if (!skipCache) {
        const cached = pageCacheRef.current.get(targetPage);
        if (cached) {
          setPhotos(cached);
          setCurrentPage(targetPage);
          setPageError(null);
          sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoadingPage(true);
      setPageError(null);

      try {
        const res = await fetch(
          `/api/drive/photos?page=${targetPage}&limit=${DRIVE_GALLERY_PAGE_SIZE}`,
          { signal: controller.signal }
        );
        const data = (await res.json()) as PaginatedDrivePhotosResult & { error?: string };

        if (!res.ok) {
          throw new Error(data?.error || "Unable to load photographs for this page.");
        }

        pageCacheRef.current.set(data.page, data.photos);
        setPhotos(data.photos);
        setCurrentPage(data.page);
        setTotalCount(data.totalCount);
        setTotalPages(data.totalPages);
        sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setPageError(
          err instanceof Error ? err.message : "Unable to load photographs right now."
        );
      } finally {
        setLoadingPage(false);
      }
    },
    []
  );

  const toggleSelectPhoto = useCallback((photo: DrivePhotoItem) => {
    setZipError(null);
    updateStoredSelection((prev) => {
      const exists = prev.some((p) => p.id === photo.id);
      if (exists) {
        return prev.filter((p) => p.id !== photo.id);
      }
      return [...prev, photo];
    });
  }, []);

  const handleSelectCurrentPage = () => {
    setZipError(null);
    updateStoredSelection((prev) => {
      const existingIds = new Set(prev.map((p) => p.id));
      const merged = [...prev];
      for (const p of photos) {
        if (!existingIds.has(p.id)) {
          merged.push(p);
          existingIds.add(p.id);
        }
      }
      return merged;
    });
  };

  const handleTrimToBatchLimit = () => {
    setZipError(null);
    const trimmed: DrivePhotoItem[] = [];
    let runningBytes = 0;
    for (const item of selectedItems) {
      if (trimmed.length >= MAX_ZIP_FILES) break;
      if (runningBytes + item.sizeBytes > MAX_ZIP_TOTAL_BYTES) break;
      trimmed.push(item);
      runningBytes += item.sizeBytes;
    }
    updateStoredSelection(trimmed);
  };

  const clearSelection = () => {
    updateStoredSelection([]);
    setShowSelectedOnly(false);
    setZipError(null);
  };

  const handleDownloadZip = async () => {
    if (!canDownloadZip) return;
    setZipDownloading(true);
    setZipError(null);
    setZipProgress(`Preparing ZIP (${selectedItems.length} originals)...`);

    try {
      await streamBinaryDownload({
        url: "/api/drive/download-zip",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileIds: selectedItems.map((item) => item.id) }),
        defaultFilename: `Mithun-Sakhi-Wedding-Photos-${selectedItems.length}.zip`,
        fallbackExpectedBytes: totalSelectedBytes,
        onProgress: (loaded, total) => {
          if (total > 0) {
            const pct = Math.min(100, Math.round((loaded / total) * 100));
            setZipProgress(
              `Downloading ZIP ${pct}% (${formatBytes(loaded)} / ${formatBytes(total)})`
            );
          } else {
            setZipProgress(`Downloading ZIP (${formatBytes(loaded)})...`);
          }
        },
      });
      setZipProgress(null);
    } catch (err) {
      setZipProgress(null);
      setZipError(
        err instanceof Error
          ? err.message
          : "ZIP download was interrupted. Please try again with fewer photos."
      );
    } finally {
      setZipDownloading(false);
    }
  };

  // Lightbox navigation index within displayedPhotos
  const activeLightboxIndex = useMemo(() => {
    if (!lightboxPhotoId) return -1;
    return displayedPhotos.findIndex((p) => p.id === lightboxPhotoId);
  }, [displayedPhotos, lightboxPhotoId]);

  const activeLightboxPhoto =
    activeLightboxIndex >= 0 ? displayedPhotos[activeLightboxIndex] : null;

  const paginationTokens = useMemo(
    () => getPaginationWindow(currentPage, totalPages),
    [currentPage, totalPages]
  );

  return (
    <div ref={sectionRef} className="space-y-6 pb-20">
      {/* Gallery Control & Selection Toolbar */}
      <div className="bg-[#FFFDF9]/90 border border-[#E7D7C3] rounded-2xl px-4 py-3 sm:px-5 sm:py-3.5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-sans font-semibold bg-[#FAF4EB] text-[#8E6D38] border border-[#B8975E]/35">
            <span>{totalCount.toLocaleString()} Photographs</span>
          </span>

          {!isSelectedViewActive && totalPages > 1 && (
            <span className="text-xs font-sans text-[#5C5452]">
              Page {currentPage} of {totalPages}
            </span>
          )}

          {selectedItems.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSelectedOnly((prev) => !prev)}
              className={`min-h-[36px] px-3 py-1 rounded-full text-xs font-sans font-semibold transition-colors cursor-pointer ${
                isSelectedViewActive
                  ? "bg-[#7D1525] text-white"
                  : "bg-[#7D1525]/10 text-[#7D1525] hover:bg-[#7D1525]/15"
              }`}
            >
              {isSelectedViewActive
                ? `Showing Selected (${selectedItems.length})`
                : `View Selected (${selectedItems.length})`}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectMode((prev) => !prev)}
            aria-pressed={selectMode}
            className={`min-h-[40px] px-4 py-1.5 rounded-full text-xs font-sans font-semibold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
              selectMode
                ? "bg-[#24181B] text-white shadow-xs"
                : "bg-white text-[#4A3E3D] border border-[#DFCBB5] hover:border-[#B8975E]"
            }`}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="9 11 12 14 22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
            <span>{selectMode ? "Done Selecting" : "Select Photos"}</span>
          </button>

          {selectMode && !isSelectedViewActive && photos.length > 0 && (
            <button
              type="button"
              onClick={handleSelectCurrentPage}
              className="min-h-[40px] px-3.5 py-1.5 rounded-full text-xs font-sans font-medium bg-white text-[#8E6D38] border border-[#DFCBB5] hover:border-[#B8975E] transition-colors cursor-pointer"
            >
              Select Page ({photos.length})
            </button>
          )}

          {selectedItems.length > 0 && (
            <button
              type="button"
              onClick={clearSelection}
              className="min-h-[40px] px-3.5 py-1.5 rounded-full text-xs font-sans font-medium text-[#7D1525] hover:bg-[#7D1525]/10 transition-colors cursor-pointer"
            >
              Clear ({selectedItems.length})
            </button>
          )}
        </div>
      </div>

      {/* Error State Banner */}
      {pageError && (
        <div
          role="alert"
          className="rounded-2xl border border-[#A52232]/30 bg-[#A52232]/8 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <p className="font-sans text-xs sm:text-sm text-[#7D1525]">{pageError}</p>
          <button
            type="button"
            onClick={() => fetchPage(currentPage, true)}
            className="min-h-[40px] px-4 py-1.5 rounded-full text-xs font-sans font-semibold bg-[#7D1525] text-white hover:bg-[#68111E] cursor-pointer shrink-0"
          >
            Retry Loading
          </button>
        </div>
      )}

      {/* Loading Skeleton Grid when switching pages */}
      {loadingPage ? (
        <div className="columns-2 md:columns-3 lg:columns-4 xl:columns-5 gap-3.5 sm:gap-4 lg:gap-5 animate-pulse">
          {Array.from({ length: 12 }, (_, idx) => (
            <div
              key={idx}
              className="break-inside-avoid mb-4 rounded-2xl border border-[#E4D5C3] bg-[#24181B]/5"
              style={{ aspectRatio: idx % 3 === 0 ? "3/2" : "2/3" }}
            />
          ))}
        </div>
      ) : displayedPhotos.length > 0 ? (
        <div className="columns-2 md:columns-3 lg:columns-4 xl:columns-5 gap-3.5 sm:gap-4 lg:gap-5">
          {displayedPhotos.map((photo) => (
            <DriveMasonryCard
              key={photo.id}
              photo={photo}
              isSelected={selectedIdSet.has(photo.id)}
              selectMode={selectMode}
              onToggleSelect={toggleSelectPhoto}
              onOpenLightbox={(item) => setLightboxPhotoId(item.id)}
            />
          ))}
        </div>
      ) : (
        <div className="max-w-xl mx-auto my-10 p-8 text-center rounded-3xl bg-[#FFFDF9] border border-[#E7D7C3]">
          <h3 className="font-serif text-2xl text-[#292322] mb-2">
            {showSelectedOnly ? "No Photographs Selected" : "No Photographs Available"}
          </h3>
          <p className="font-serif italic text-sm sm:text-base text-[#5C5452] mb-5">
            {isSelectedViewActive
              ? "Select photographs from the gallery to review and download them together as a ZIP."
              : "Wedding photographs will appear here shortly."}
          </p>
          {isSelectedViewActive && (
            <button
              type="button"
              onClick={() => setShowSelectedOnly(false)}
              className="min-h-[40px] px-5 py-2 rounded-full text-xs font-sans font-semibold bg-[#7D1525] text-white cursor-pointer"
            >
              Back to All Photographs
            </button>
          )}
        </div>
      )}

      {/* Windowed Pagination Controls */}
      {!isSelectedViewActive && totalPages > 1 && (
        <nav
          aria-label="Gallery Pagination"
          className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 pt-4 sm:pt-6"
        >
          <button
            type="button"
            disabled={currentPage <= 1 || loadingPage}
            onClick={() => fetchPage(currentPage - 1)}
            className="w-9 h-9 rounded-full border border-[#DFCBB5] bg-white text-[#5C5452] flex items-center justify-center hover:border-[#B8975E] hover:text-[#292322] disabled:opacity-35 disabled:cursor-not-allowed transition-colors text-sm shadow-xs cursor-pointer"
            aria-label="Previous page"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>

          {paginationTokens.map((token, idx) =>
            token === "ellipsis" ? (
              <span
                key={`ellipsis-${idx}`}
                className="w-7 h-9 flex items-center justify-center text-xs text-[#7A6F6D] select-none"
                aria-hidden="true"
              >
                &hellip;
              </span>
            ) : (
              <button
                key={token}
                type="button"
                disabled={loadingPage}
                aria-current={token === currentPage ? "page" : undefined}
                onClick={() => fetchPage(token)}
                className={`w-9 h-9 rounded-full text-xs sm:text-sm font-medium flex items-center justify-center transition-all duration-200 shadow-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8975E] ${
                  token === currentPage
                    ? "bg-[#7D1525] text-white font-semibold shadow-md shadow-[#7D1525]/25 border border-[#7D1525]"
                    : "border border-[#DFCBB5] bg-white text-[#5C5452] hover:border-[#B8975E] hover:text-[#292322]"
                }`}
              >
                {token}
              </button>
            )
          )}

          <button
            type="button"
            disabled={currentPage >= totalPages || loadingPage}
            onClick={() => fetchPage(currentPage + 1)}
            className="w-9 h-9 rounded-full border border-[#DFCBB5] bg-white text-[#5C5452] flex items-center justify-center hover:border-[#B8975E] hover:text-[#292322] disabled:opacity-35 disabled:cursor-not-allowed transition-colors text-sm shadow-xs cursor-pointer"
            aria-label="Next page"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </nav>
      )}

      {/* Floating Multi-Select & Batch ZIP Download Bar */}
      {selectedItems.length > 0 && (
        <div
          role="region"
          aria-label="Selected photographs download bar"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1.5rem)] max-w-2xl rounded-2xl bg-[#24181B]/95 text-white border border-[#B8975E]/50 shadow-2xl backdrop-blur-md px-4 py-3 sm:px-5 sm:py-3.5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-sans text-xs sm:text-sm font-semibold text-[#FFFCF6]">
                {selectedItems.length} photo{selectedItems.length === 1 ? "" : "s"} selected{" "}
                <span className="text-[#DFCEB5] font-normal">
                  &middot; {formatBytes(totalSelectedBytes)}
                </span>
              </p>

              {(exceedsZipCount || exceedsZipBytes) && (
                <p className="text-[11px] text-amber-300 mt-0.5">
                  Max {MAX_ZIP_FILES} photos / {Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024))} MB
                  per ZIP batch.{" "}
                  <button
                    type="button"
                    onClick={handleTrimToBatchLimit}
                    className="underline font-semibold text-white cursor-pointer"
                  >
                    Keep first batch
                  </button>
                </p>
              )}

              {zipError && (
                <p role="alert" className="text-[11px] text-red-300 mt-0.5">
                  {zipError}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={zipDownloading}
                onClick={clearSelection}
                className="min-h-[40px] px-3.5 py-2 rounded-full text-xs font-sans text-white/80 hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer"
              >
                Clear
              </button>

              <button
                type="button"
                disabled={!canDownloadZip}
                onClick={handleDownloadZip}
                className="min-h-[40px] px-5 py-2 rounded-full text-xs font-sans font-semibold bg-[#B8975E] text-[#24181B] hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-md inline-flex items-center gap-2 cursor-pointer"
              >
                {zipDownloading ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-[#24181B] border-t-transparent rounded-full animate-spin" />
                    <span>{zipProgress || "Preparing ZIP..."}</span>
                  </>
                ) : (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span>Download ZIP ({selectedItems.length})</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Modal */}
      <DrivePhotoLightbox
        photo={activeLightboxPhoto}
        displayIndex={activeLightboxIndex}
        totalInView={displayedPhotos.length}
        globalPosition={
          !isSelectedViewActive && activeLightboxIndex >= 0
            ? (currentPage - 1) * DRIVE_GALLERY_PAGE_SIZE + activeLightboxIndex + 1
            : undefined
        }
        totalInGallery={!isSelectedViewActive ? totalCount : undefined}
        isSelected={activeLightboxPhoto ? selectedIdSet.has(activeLightboxPhoto.id) : false}
        onToggleSelect={toggleSelectPhoto}
        onClose={() => setLightboxPhotoId(null)}
        onNext={() => {
          if (activeLightboxIndex >= 0 && activeLightboxIndex < displayedPhotos.length - 1) {
            setLightboxPhotoId(displayedPhotos[activeLightboxIndex + 1].id);
          }
        }}
        onPrev={() => {
          if (activeLightboxIndex > 0) {
            setLightboxPhotoId(displayedPhotos[activeLightboxIndex - 1].id);
          }
        }}
        canNext={
          activeLightboxIndex >= 0 && activeLightboxIndex < displayedPhotos.length - 1
        }
        canPrev={activeLightboxIndex > 0}
      />
    </div>
  );
}
