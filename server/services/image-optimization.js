/* ==========================================================================
   AFRISTORY IMAGE OPTIMIZATION SERVICE
   File: server/services/image-optimization.js
   • Generates 160px, 360px, 480px, and 720px variants
   • Outputs AVIF, WebP, and JPEG fallback formats
   • Strips EXIF/GPS metadata & enforces strict byte budgets:
     - Thumbnails (160px / 360px): target < 15 KB
     - Episode Cards (480px): target < 45 KB
     - Detail Posters (720px): target < 95 KB
   ========================================================================== */

import sharp from 'sharp';

export const RESPONSIVE_WIDTHS = Object.freeze([160, 360, 480, 720]);

const QUALITY_TARGETS = Object.freeze({
  160: { avif: 42, webp: 58, jpeg: 64, maxBytes: 15 * 1024 },
  360: { avif: 46, webp: 64, jpeg: 70, maxBytes: 24 * 1024 },
  480: { avif: 50, webp: 70, jpeg: 75, maxBytes: 45 * 1024 },
  720: { avif: 54, webp: 74, jpeg: 78, maxBytes: 95 * 1024 },
});

/**
 * Optimizes a single image buffer into AVIF, WebP, or JPEG at a given width
 * while stripping metadata and iteratively lowering quality if over byte budget.
 */
export async function optimizeSingleVariant(inputBuffer, width = 360, format = 'webp') {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('Valid image buffer is required for optimization.');
  }

  const targetWidth = RESPONSIVE_WIDTHS.includes(Number(width)) ? Number(width) : 360;
  const preset = QUALITY_TARGETS[targetWidth] || QUALITY_TARGETS[360];
  const normalizedFormat = ['avif', 'webp', 'jpeg'].includes(format) ? format : 'webp';

  let quality = preset[normalizedFormat];
  let outputBuffer = null;

  for (let pass = 0; pass < 3; pass++) {
    let pipeline = sharp(inputBuffer, { failOn: 'none' })
      .rotate() // Auto-orient based on EXIF before stripping
      .resize({
        width: targetWidth,
        withoutEnlargement: true,
        fit: 'inside',
      });

    if (normalizedFormat === 'avif') {
      pipeline = pipeline.avif({ quality, effort: 4 });
    } else if (normalizedFormat === 'webp') {
      pipeline = pipeline.webp({ quality, effort: 4 });
    } else {
      pipeline = pipeline.jpeg({ quality, mozjpeg: true, progressive: true });
    }

    // By default sharp strips EXIF/ICC/XMP metadata when .withMetadata() is omitted
    outputBuffer = await pipeline.toBuffer();

    if (outputBuffer.length <= preset.maxBytes || quality <= 34) {
      break;
    }
    quality = Math.max(32, quality - 10);
  }

  return {
    width: targetWidth,
    format: normalizedFormat,
    mimeType: `image/${normalizedFormat}`,
    bytes: outputBuffer.length,
    buffer: outputBuffer,
  };
}

/**
 * Generates the complete responsive matrix (160/360/480/720px in AVIF, WebP, JPEG).
 */
export async function generateResponsiveImageSet(inputBuffer, { widths = RESPONSIVE_WIDTHS, formats = ['avif', 'webp', 'jpeg'] } = {}) {
  const variants = {};

  for (const w of widths) {
    variants[w] = {};
    for (const fmt of formats) {
      variants[w][fmt] = await optimizeSingleVariant(inputBuffer, w, fmt);
    }
  }

  return {
    widths,
    formats,
    variants,
    defaultThumb: variants[160]?.webp || variants[360]?.webp || null,
    defaultCard: variants[360]?.webp || variants[480]?.webp || null,
    defaultPoster: variants[720]?.webp || variants[480]?.webp || null,
  };
}

/**
 * Builds Cloudinary or local URLs matching the client's active data profile.
 */
export function buildProfileImageUrls(rawUrl, dataProfile = 'ultra') {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { thumb: '', card: '', poster: '', srcset: '' };
  }

  const maxW = dataProfile === 'high' ? 720 : dataProfile === 'balanced' ? 480 : 360;
  const qualityParam = dataProfile === 'ultra' ? 'q_auto:eco' : dataProfile === 'balanced' ? 'q_auto:good' : 'q_auto';

  if (rawUrl.includes('res.cloudinary.com') && rawUrl.includes('/upload/')) {
    const [prefix, suffix] = rawUrl.split('/upload/');
    const cleanSuffix = suffix.replace(/^(c_[^/]+,)?(w_\d+,)?(q_[^/]+,)?(f_[^/]+)?\/?/, '');
    const makeUrl = (w) => `${prefix}/upload/c_limit,w_${w},${qualityParam},f_auto/${cleanSuffix}`;

    const allowedWidths = RESPONSIVE_WIDTHS.filter((w) => w <= maxW);
    return {
      thumb: makeUrl(160),
      card: makeUrl(Math.min(360, maxW)),
      poster: makeUrl(maxW),
      srcset: allowedWidths.map((w) => `${makeUrl(w)} ${w}w`).join(', '),
    };
  }

  return {
    thumb: rawUrl,
    card: rawUrl,
    poster: rawUrl,
    srcset: '',
  };
}

export default {
  RESPONSIVE_WIDTHS,
  optimizeSingleVariant,
  generateResponsiveImageSet,
  buildProfileImageUrls,
};
