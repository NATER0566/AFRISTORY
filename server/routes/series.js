import mongoose from 'mongoose';
import Series from '../models/Series.js';
import Episode from '../models/Episode.js';
import Creator from '../models/Creator.js';
import Unlock from '../models/Unlock.js';
import Follow from '../models/Follow.js';
import Like from '../models/Like.js';
import { verifyAuth, verifyCreator } from '../middleware/auth.js';
import { sendSuccess, sendError } from '../utils/response.js';
import { paginate, formatDecimal } from '../utils/helpers.js';
import { buildProfileImageUrls } from '../services/image-optimization.js';

const SERIES_LIST_FIELDS =
  '_id title description coverImage thumbnailUrl poster banner genre primaryGenre secondaryGenres culture language status isCompleted completed isFeatured isPremiumExclusive totalEpisodes totalViews rating creatorId createdAt';

const SERIES_EPISODE_LIST_FIELDS =
  '_id seriesId episodeNumber title description mediaUrl videoUrl hlsUrl hls240Url lowResUrl thumbnailUrl hookStart genre culturalCategory language tags duration isFree coinCost adUnlockable isPublished totalViews uniqueViewers likeCount likes rating ratingCount createdAt';

function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTokenRegex(value = '') {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  return {
    $regex: `(?:^|,\\s*)${escapeRegex(trimmed)}(?:\\s*,|$)`,
    $options: 'i',
  };
}

function parseCultureList(culture, culturalCategory) {
  if (Array.isArray(culture)) {
    return culture.map((c) => String(c || '').trim()).filter(Boolean);
  }
  const raw = culture || culturalCategory || '';
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
}

function extractHookStart(episode) {
  if (episode && Number.isFinite(Number(episode.hookStart)) && Number(episode.hookStart) > 0) {
    return Math.floor(Number(episode.hookStart));
  }
  const rawUrl = episode?.mediaUrl || episode?.videoUrl || '';
  const match = String(rawUrl).match(/#t=(\d+(?:\.\d+)?)/i);
  return match ? Math.floor(Number(match[1]) || 0) : 0;
}

function optimizeMediaImage(url, dataProfile = 'ultra', variant = 'card') {
  if (!url || typeof url !== 'string') return url;
  if (!url.includes('res.cloudinary.com')) return url;
  const urls = buildProfileImageUrls(url, dataProfile);
  return urls[variant] || urls.card || url;
}

function normalizeSeriesPayload(seriesDoc, dataProfile = 'ultra', { detailView = false } = {}) {
  const obj = typeof seriesDoc.toObject === 'function' ? seriesDoc.toObject() : { ...seriesDoc };
  const completed = Boolean(obj.isCompleted || obj.completed || obj.status === 'COMPLETED');
  const rawCoverImage = obj.coverImage || obj.thumbnailUrl || obj.poster || '';

  if (obj.coverImage) {
    const imgSet = buildProfileImageUrls(obj.coverImage, dataProfile);
    obj.coverImage = detailView ? (imgSet.poster || obj.coverImage) : (imgSet.card || obj.coverImage);
    if (imgSet.thumb) obj.thumbnailUrl = imgSet.thumb;
    if (imgSet.srcset) obj.coverImageSrcset = imgSet.srcset;
  }

  if (obj.creatorId && typeof obj.creatorId === 'object' && obj.creatorId.profileImage) {
    obj.creatorId.profileImage = optimizeMediaImage(obj.creatorId.profileImage, dataProfile, 'thumb');
  }

  return {
    ...obj,
    rawCoverImage,
    isCompleted: completed,
    completed,
    rating: formatDecimal(obj.rating),
  };
}

export default async function seriesRoutes(fastify, opts) {
  fastify.get('/discover/all', async (request, reply) => {
    try {
      reply.header('Cache-Control', 'no-cache, must-revalidate');

      if (request.cookies?.token || request.headers?.authorization) {
        await verifyAuth(request, reply, false).catch(() => false);
      }

      const dataProfile = request.dataProfile || 'ultra';
      const { page = 1, limit = 12, genre, culturalCategory, culture, language, status, sort = 'newest' } = request.query;
      const cappedLimit = Math.min(Math.max(1, Number(limit) || 12), 20);
      const { skip, limit: l, page: p } = paginate(page, cappedLimit);

      const publishedSeriesIds = await Episode.distinct('seriesId', { isPublished: true }).catch(() => []);

      const andConditions = [
        {
          $or: [
            { isPublished: true },
            ...(publishedSeriesIds.length > 0 ? [{ _id: { $in: publishedSeriesIds } }] : []),
          ],
        },
        { status: { $nin: ['DELETED', 'ARCHIVED'] } },
      ];

      const hasActiveSubscription =
        request.user?.subscriptionExpiresAt && new Date(request.user.subscriptionExpiresAt) > new Date();
      if (!hasActiveSubscription) {
        andConditions.push({ isPremiumExclusive: { $ne: true } });
      }

      const genreRegex = buildTokenRegex(genre);
      if (genreRegex) {
        const episodeGenreSeriesIds = await Episode.distinct('seriesId', {
          isPublished: true,
          genre: genreRegex,
        }).catch(() => []);

        andConditions.push({
          $or: [
            { primaryGenre: genreRegex },
            { secondaryGenres: genreRegex },
            { genre: genreRegex },
            ...(episodeGenreSeriesIds.length > 0 ? [{ _id: { $in: episodeGenreSeriesIds } }] : []),
          ],
        });
      }

      const cultureRegex = buildTokenRegex(culturalCategory || culture);
      if (cultureRegex) {
        const episodeCultureSeriesIds = await Episode.distinct('seriesId', {
          isPublished: true,
          culturalCategory: cultureRegex,
        }).catch(() => []);

        andConditions.push({
          $or: [
            { culture: cultureRegex },
            ...(episodeCultureSeriesIds.length > 0 ? [{ _id: { $in: episodeCultureSeriesIds } }] : []),
          ],
        });
      }

      const languageRegex = buildTokenRegex(language);
      if (languageRegex) {
        const episodeLanguageSeriesIds = await Episode.distinct('seriesId', {
          isPublished: true,
          language: languageRegex,
        }).catch(() => []);

        andConditions.push({
          $or: [
            { language: languageRegex },
            ...(episodeLanguageSeriesIds.length > 0 ? [{ _id: { $in: episodeLanguageSeriesIds } }] : []),
          ],
        });
      }

      if (status && ['ONGOING', 'COMPLETED'].includes(String(status).toUpperCase())) {
        andConditions.push({ status: String(status).toUpperCase() });
      }

      const query = { $and: andConditions };

      let sortBy = { isFeatured: -1, createdAt: -1 };
      if (sort === 'trending') {
        sortBy = { isFeatured: -1, totalViews: -1, createdAt: -1 };
      } else if (sort === 'rating') {
        sortBy = { isFeatured: -1, rating: -1, createdAt: -1 };
      }

      const [series, total] = await Promise.all([
        Series.find(query)
          .select(SERIES_LIST_FIELDS)
          .populate('creatorId', 'brandName profileImage')
          .sort(sortBy)
          .skip(skip)
          .limit(l)
          .lean(),
        Series.countDocuments(query),
      ]);

      sendSuccess(reply, {
        series: series.map((s) => normalizeSeriesPayload(s, dataProfile, { detailView: false })),
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.ceil(total / l),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to fetch series', 500, error.message);
    }
  });

  fastify.get('/:seriesId', async (request, reply) => {
    try {
      if (request.cookies?.token || request.headers?.authorization) {
        await verifyAuth(request, reply, false).catch(() => false);
      }
      const dataProfile = request.dataProfile || 'ultra';
      const { seriesId } = request.params;
      if (!mongoose.Types.ObjectId.isValid(seriesId)) {
        return sendError(reply, 'Series not found', 404);
      }

      const series = await Series.findById(seriesId)
        .select(SERIES_LIST_FIELDS + ' isPublished creator')
        .populate('creatorId', 'brandName profileImage userId')
        .lean();

      if (!series) {
        return sendError(reply, 'Series not found', 404);
      }

      const episodeCount = await Episode.countDocuments({
        seriesId,
        isPublished: true,
      });

      if (!series.isPublished && episodeCount === 0) {
        const ownerUserId = series.creatorId?.userId?.toString();
        const requesterId = request.user?._id?.toString();
        const isAdmin = String(request.user?.role || '').toUpperCase() === 'ADMIN';
        if (!requesterId || (ownerUserId !== requesterId && !isAdmin)) {
          return sendError(reply, 'Series not found', 404);
        }
      }

      if (series.isPremiumExclusive && (!request.user || new Date(request.user.subscriptionExpiresAt) <= new Date())) {
        return sendError(reply, 'Premium subscription required', 403);
      }

      sendSuccess(reply, {
        ...normalizeSeriesPayload(series, dataProfile, { detailView: true }),
        episodeCount,
      });
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to fetch series', 500, error.message);
    }
  });

  fastify.post('/create', async (request, reply) => {
    try {
      await verifyCreator(request, reply);
      if (reply.sent) return;
      if (!request.user) return sendError(reply, 'Unauthorized', 401);

      const {
        title,
        description,
        coverImage,
        tags,
        genre,
        culturalCategory,
        culture,
        language,
        isPublished,
        isPremiumExclusive,
        isCompleted,
        completed,
        status,
      } = request.body || {};

      if (!title || !coverImage) {
        return sendError(reply, 'Title and cover image are required', 400);
      }

      const creator = await Creator.findOne({ userId: request.user._id }).select('_id').lean();
      if (!creator) return sendError(reply, 'Creator profile not found', 404);

      const doneFlag = Boolean(isCompleted || completed || String(status || '').toUpperCase() === 'COMPLETED');
      const normalizedCulture = parseCultureList(culture, culturalCategory);
      const publishFlag = isPublished !== undefined ? Boolean(isPublished) : String(status || '').toUpperCase() !== 'DRAFT';

      const series = new Series({
        creatorId: creator._id,
        creator: creator._id,
        title,
        description: description || '',
        coverImage,
        tags: Array.isArray(tags) ? tags : [],
        genre: genre || '',
        culture: normalizedCulture,
        language: language || 'English',
        status: doneFlag ? 'COMPLETED' : 'ONGOING',
        isCompleted: doneFlag,
        completed: doneFlag,
        completedAt: doneFlag ? new Date() : null,
        isPublished: publishFlag,
        isPremiumExclusive: isPremiumExclusive === true,
      });

      await series.save();
      sendSuccess(reply, normalizeSeriesPayload(series, request.dataProfile || 'ultra'), 'Series created successfully', 201);
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to create series', 500, error.message);
    }
  });

  const handleSeriesUpdate = async (request, reply) => {
    try {
      await verifyCreator(request, reply);
      if (reply.sent) return;
      if (!request.user) return sendError(reply, 'Unauthorized', 401);

      const { seriesId } = request.params;
      if (!mongoose.Types.ObjectId.isValid(seriesId)) {
        return sendError(reply, 'Series not found', 404);
      }

      const {
        title,
        description,
        coverImage,
        tags,
        status,
        genre,
        culturalCategory,
        culture,
        language,
        isPublished,
        isPremiumExclusive,
        isCompleted,
        completed,
      } = request.body || {};

      const series = await Series.findById(seriesId);
      if (!series) return sendError(reply, 'Series not found', 404);

      const creator = await Creator.findOne({ userId: request.user._id }).select('_id').lean();
      const isAdmin = String(request.user.role || '').toUpperCase() === 'ADMIN';
      if (!isAdmin && (!creator || series.creatorId.toString() !== creator._id.toString())) {
        return sendError(reply, 'Forbidden - not series creator', 403);
      }

      if (title !== undefined && String(title).trim()) series.title = String(title).trim();
      if (description !== undefined) series.description = description;
      if (coverImage) series.coverImage = coverImage;
      if (Array.isArray(tags)) series.tags = tags;
      if (genre !== undefined) series.genre = genre;
      if (culture !== undefined || culturalCategory !== undefined) {
        series.culture = parseCultureList(culture, culturalCategory);
      }
      if (language) series.language = language;
      if (isPublished !== undefined) series.isPublished = Boolean(isPublished);
      if (isPremiumExclusive !== undefined) series.isPremiumExclusive = Boolean(isPremiumExclusive);

      if (isCompleted !== undefined || completed !== undefined) {
        const doneFlag = Boolean(isCompleted ?? completed);
        series.isCompleted = doneFlag;
        series.completed = doneFlag;
        series.status = doneFlag ? 'COMPLETED' : 'ONGOING';
        series.completedAt = doneFlag ? (series.completedAt || new Date()) : null;
      } else if (status) {
        const upperStatus = String(status).toUpperCase();
        series.status = upperStatus;
        const doneFlag = upperStatus === 'COMPLETED';
        series.isCompleted = doneFlag;
        series.completed = doneFlag;
        series.completedAt = doneFlag ? (series.completedAt || new Date()) : null;
      }

      await series.save();
      sendSuccess(reply, normalizeSeriesPayload(series, request.dataProfile || 'ultra'), 'Series updated successfully');
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to update series', 500, error.message);
    }
  };

  fastify.put('/:seriesId/update', handleSeriesUpdate);
  fastify.put('/:seriesId', handleSeriesUpdate);
  fastify.patch('/:seriesId/complete', handleSeriesUpdate);
  fastify.patch('/:seriesId/status', handleSeriesUpdate);

  fastify.delete('/:seriesId', async (request, reply) => {
    try {
      await verifyCreator(request, reply);
      if (reply.sent) return;
      if (!request.user) return sendError(reply, 'Unauthorized', 401);

      const { seriesId } = request.params;
      if (!mongoose.Types.ObjectId.isValid(seriesId)) {
        return sendError(reply, 'Series not found', 404);
      }

      const series = await Series.findById(seriesId).select('_id creatorId').lean();
      if (!series) return sendError(reply, 'Series not found', 404);

      const creator = await Creator.findOne({ userId: request.user._id }).select('_id').lean();
      const isAdmin = String(request.user.role || '').toUpperCase() === 'ADMIN';
      if (!isAdmin && (!creator || series.creatorId.toString() !== creator._id.toString())) {
        return sendError(reply, 'Forbidden - not series creator', 403);
      }

      await Series.findByIdAndDelete(seriesId);
      await Episode.deleteMany({ seriesId });
      sendSuccess(reply, null, 'Series deleted successfully');
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to delete series', 500, error.message);
    }
  });

  fastify.get('/:seriesId/episodes', async (request, reply) => {
    try {
      if (request.cookies?.token || request.headers?.authorization) {
        await verifyAuth(request, reply, false).catch(() => false);
      }
      const dataProfile = request.dataProfile || 'ultra';
      const { seriesId } = request.params;
      if (!mongoose.Types.ObjectId.isValid(seriesId)) {
        return sendError(reply, 'Series not found', 404);
      }

      const { page = 1, limit = 15 } = request.query;
      const cappedLimit = Math.min(Math.max(1, Number(limit) || 15), 20);
      const { skip, limit: l, page: p } = paginate(page, cappedLimit);

      const seriesDoc = await Series.findById(seriesId)
        .select('_id title coverImage status isCompleted completed creatorId')
        .populate({
          path: 'creatorId',
          select: 'brandName profileImage userId',
          populate: { path: 'userId', select: 'profile profileImage username' },
        })
        .lean();

      if (seriesDoc) {
        const doneFlag = Boolean(seriesDoc.isCompleted || seriesDoc.completed || seriesDoc.status === 'COMPLETED');
        seriesDoc.isCompleted = doneFlag;
        seriesDoc.completed = doneFlag;
        if (seriesDoc.coverImage) {
          seriesDoc.rawCoverImage = seriesDoc.coverImage;
          seriesDoc.coverImage = optimizeMediaImage(seriesDoc.coverImage, dataProfile, 'card');
        }

        if (seriesDoc.creatorId) {
          const user = seriesDoc.creatorId.userId;
          const rawAvatar =
            seriesDoc.creatorId.profileImage || user?.profile?.avatarUrl || user?.profileImage || null;
          seriesDoc.creatorId.profileImage = rawAvatar
            ? optimizeMediaImage(rawAvatar, dataProfile, 'thumb')
            : null;
        }
      }

      const [episodes, total] = await Promise.all([
        Episode.find({ seriesId, isPublished: true })
          .select(SERIES_EPISODE_LIST_FIELDS)
          .sort({ episodeNumber: 1, createdAt: 1 })
          .skip(skip)
          .limit(l)
          .lean(),
        Episode.countDocuments({ seriesId, isPublished: true }),
      ]);

      const hasActiveSubscription =
        request.user && request.user.subscriptionExpiresAt && new Date(request.user.subscriptionExpiresAt) > new Date();

      let userUnlocks = [];
      let userLikes = [];
      let isFollowingCreator = false;

      if (request.user) {
        const episodeIds = episodes.map((ep) => ep._id);
        const [unlocks, likes, followCheck] = await Promise.all([
          Unlock.find({
            userId: request.user._id,
            episodeId: { $in: episodeIds },
            isActive: true,
            $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
          })
            .select('episodeId')
            .lean(),
          Like.find({
            userId: request.user._id,
            episodeId: { $in: episodeIds },
          })
            .select('episodeId')
            .lean(),
          seriesDoc?.creatorId?._id
            ? Follow.findOne({ followerId: request.user._id, creatorId: seriesDoc.creatorId._id })
                .select('_id')
                .lean()
            : Promise.resolve(null),
        ]);

        userUnlocks = unlocks.map((u) => u.episodeId.toString());
        userLikes = likes.map((l) => l.episodeId.toString());
        isFollowingCreator = !!followCheck;
      }

      sendSuccess(reply, {
        episodes: episodes.map((ep) => {
          let hasAccess = ep.isFree;
          if (hasActiveSubscription) hasAccess = true;
          if (request.user && userUnlocks.includes(ep._id.toString())) hasAccess = true;

          const hookStart = extractHookStart(ep);
          const cleanDirectUrl = String(ep.mediaUrl || ep.videoUrl || '').split('#')[0];
          const safeMediaUrl = (!hasAccess && cleanDirectUrl)
            ? `/api/episodes/${ep._id}/media`
            : cleanDirectUrl;

          const optimizedThumb = ep.thumbnailUrl
            ? optimizeMediaImage(ep.thumbnailUrl, dataProfile, 'card')
            : ep.thumbnailUrl;

          return {
            ...ep,
            thumbnailUrl: optimizedThumb,
            seriesId: seriesDoc || ep.seriesId,
            mediaUrl: safeMediaUrl,
            videoUrl: hasAccess ? String(ep.videoUrl || cleanDirectUrl).split('#')[0] : safeMediaUrl,
            hlsUrl: hasAccess ? String(ep.hlsUrl || '').split('#')[0] : '',
            hls240Url: hasAccess ? String(ep.hls240Url || '').split('#')[0] : '',
            lowResUrl: hasAccess ? String(ep.lowResUrl || '').split('#')[0] : '',
            hookStart,
            hasAccess,
            isLiked: userLikes.includes(ep._id.toString()),
            isFollowing: isFollowingCreator,
            rating: formatDecimal(ep.rating),
          };
        }),
        pagination: { page: p, limit: l, total, pages: Math.ceil(total / l) },
      });
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to fetch episodes', 500, error.message);
    }
  });
}
