export interface DrivePhotoItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  aspectRatio: number;
  createdTime: string;
  modifiedTime: string;
}

export interface PaginatedDrivePhotosResult {
  photos: DrivePhotoItem[];
  totalCount: number;
  page: number;
  limit: number;
  totalPages: number;
  hasMore: boolean;
  configured: boolean;
  error?: string;
}

export const DRIVE_GALLERY_PAGE_SIZE = 24;
export const MAX_ZIP_FILES = 15;
// 140 MB per batch balances ~15 average (~9 MB) originals with mobile Blob memory & Vercel Hobby streaming limits
export const MAX_ZIP_TOTAL_BYTES = 140 * 1024 * 1024;
