import Series from '../models/Series.js';
import Creator from '../models/Creator.js';
import Episode from '../models/Episode.js';
import Unlock from '../models/Unlock.js';
import { verifyAuth } from '../middleware/auth.js';
import { sendSuccess, sendError } from '../utils/response.js';
import { paginate, formatDecimal } from '../utils/helpers.js';

function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractHookStart(episode) {
  if (episode && Number.isFinite(Number(episode.hookStart)) && Number(episode.hookStart) > 0) {
    return Math.floor(Number(episode.hookStart));
  }
  const rawUrl = episode?.mediaUrl || episode?.videoUrl || '';
  const match = String(rawUrl).match(/#t=(\d+(?:\.\d+)?)/i);
  return match ? Math.floor(Number(match[1]) || 0) : 0;
}

function buildWordClauses(words, buildFieldConditions) {
  return words.map((word) => {
    const regex = { $regex: escapeRegex(word), $options: 'i' };
    return { $or: buildFieldConditions(regex) };
  });
}

function normalizeSearchEpisode(episode, hasActiveSubscription, userUnlocks) {
  let hasAccess = Boolean(episode.isFree);
  if (hasActiveSubscription) hasAccess = true;
  if (userUnlocks.includes(episode._id.toString())) hasAccess = true;

  const hookStart = extractHookStart(episode);
  const cleanDirectUrl = String(episode.mediaUrl || episode.videoUrl || '').split('#')[0];
  const safeMediaUrl = !hasAccess && cleanDirectUrl
    ? `/api/episodes/${episode._id}/media`
    : cleanDirectUrl;

  return {
    ...episode,
    mediaUrl: safeMediaUrl,
    videoUrl: hasAccess ? String(episode.videoUrl || cleanDirectUrl).split('#')[0] : safeMediaUrl,
    hlsUrl: hasAccess ? String(episode.hlsUrl || '').split('#')[0] : '',
    hls240Url: hasAccess ? String(episode.hls240Url || '').split('#')[0] : '',
    lowResUrl: hasAccess ? String(episode.lowResUrl || '').split('#')[0] : '',
    hookStart,
    hasAccess,
    rating: formatDecimal(episode.rating),
  };
}

export default async function searchRoutes(fastify, opts) {
  fastify.get('/global', async (request, reply) => {
    try {
      const { q, type, page = 1, limit = 12 } = request.query || {};
      const trimmed = String(q || '').trim();
      if (trimmed.length < 2) return sendError(reply, 'Search query too short', 400);

      if (request.cookies?.token || request.headers?.authorization) {
        await verifyAuth(request, reply, false).catch(() => false);
      }
      const hasActiveSubscription = Boolean(
        request.user?.subscriptionExpiresAt && new Date(request.user.subscriptionExpiresAt) > new Date()
      );

      const { skip, limit: l, page: p } = paginate(page, limit);
      const words = trimmed.split(/\s+/).filter((w) => w.length > 0);
      const results = {};

      const publishedSeriesIds = await Episode.distinct('seriesId', { isPublished: true }).catch(() => []);
      const matchingCreators = await Creator.find({
        brandName: { $regex: escapeRegex(trimmed), $options: 'i' },
      })
        .select('_id')
        .lean()
        .catch(() => []);
      const matchingCreatorIds = matchingCreators.map((c) => c._id);

      const seriesVisibilityFilter = {
        $and: [
          {
            $or: [
              { isPublished: true },
              ...(publishedSeriesIds.length > 0 ? [{ _id: { $in: publishedSeriesIds } }] : []),
            ],
          },
          { status: { $nin: ['DELETED', 'ARCHIVED'] } },
          ...(!hasActiveSubscription ? [{ isPremiumExclusive: { $ne: true } }] : []),
        ],
      };

      const seriesFieldBuilder = (regex) => [
        { title: regex },
        { description: regex },
        { tags: regex },
        { genre: regex },
        { primaryGenre: regex },
        { secondaryGenres: regex },
        { culture: regex },
        { language: regex },
        ...(matchingCreatorIds.length > 0 ? [{ creatorId: { $in: matchingCreatorIds } }] : []),
      ];

      if (!type || type === 'series') {
        const strictSeriesQuery = {
          $and: [
            seriesVisibilityFilter,
            ...buildWordClauses(words, seriesFieldBuilder),
          ],
        };

        let [series, total] = await Promise.all([
          Series.find(strictSeriesQuery)
            .populate('creatorId', 'brandName profileImage')
            .sort({ isFeatured: -1, totalViews: -1, createdAt: -1 })
            .skip(skip)
            .limit(l)
            .lean(),
          Series.countDocuments(strictSeriesQuery),
        ]);

        if (total === 0 && words.length > 1) {
          const broadSeriesQuery = {
            $and: [
              seriesVisibilityFilter,
              { $or: buildWordClauses(words, seriesFieldBuilder) },
            ],
          };
          [series, total] = await Promise.all([
            Series.find(broadSeriesQuery)
              .populate('creatorId', 'brandName profileImage')
              .sort({ isFeatured: -1, totalViews: -1, createdAt: -1 })
              .skip(skip)
              .limit(l)
              .lean(),
            Series.countDocuments(broadSeriesQuery),
          ]);
        }

        results.series = {
          data: series.map((s) => ({ ...s, rating: formatDecimal(s.rating) })),
          total,
          pages: Math.ceil(total / l),
        };
      }

      if (!type || type === 'creators') {
        const creatorQuery = {
          $and: [
            { $or: [{ isVerified: true }, { status: 'APPROVED' }] },
            ...buildWordClauses(words, (regex) => [{ brandName: regex }, { bio: regex }]),
          ],
        };
        const [creators, total] = await Promise.all([
          Creator.find(creatorQuery)
            .skip(skip)
            .limit(l)
            .populate('userId', 'username profileImage')
            .lean(),
          Creator.countDocuments(creatorQuery),
        ]);
        results.creators = {
          data: creators.map((c) => ({
            ...c,
            totalViews: formatDecimal(c.totalViews),
            totalEarnings: formatDecimal(c.totalEarnings),
          })),
          total,
          pages: Math.ceil(total / l),
        };
      }

      if (!type || type === 'episodes') {
        const episodeFieldBuilder = (regex) => [
          { title: regex },
          { description: regex },
          { genre: regex },
          { culturalCategory: regex },
          { language: regex },
          { tags: regex },
        ];

        const strictEpisodeQuery = {
          isPublished: true,
          $and: buildWordClauses(words, episodeFieldBuilder),
        };

        let [episodes, total] = await Promise.all([
          Episode.find(strictEpisodeQuery)
            .populate({ path: 'seriesId', populate: { path: 'creatorId', select: 'brandName profileImage' } })
            .sort({ totalViews: -1, createdAt: -1 })
            .skip(skip)
            .limit(l)
            .lean(),
          Episode.countDocuments(strictEpisodeQuery),
        ]);

        if (total === 0 && words.length > 1) {
          const broadEpisodeQuery = {
            isPublished: true,
            $or: buildWordClauses(words, episodeFieldBuilder),
          };
          [episodes, total] = await Promise.all([
            Episode.find(broadEpisodeQuery)
              .populate({ path: 'seriesId', populate: { path: 'creatorId', select: 'brandName profileImage' } })
              .sort({ totalViews: -1, createdAt: -1 })
              .skip(skip)
              .limit(l)
              .lean(),
            Episode.countDocuments(broadEpisodeQuery),
          ]);
        }

        let userUnlocks = [];
        if (request.user && episodes.length > 0) {
          const episodeIds = episodes.map((ep) => ep._id);
          const unlocks = await Unlock.find({
            userId: request.user._id,
            episodeId: { $in: episodeIds },
            isActive: true,
            $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
          })
            .select('episodeId')
            .lean();
          userUnlocks = unlocks.map((u) => u.episodeId.toString());
        }

        results.episodes = {
          data: episodes.map((e) => normalizeSearchEpisode(e, hasActiveSubscription, userUnlocks)),
          total,
          pages: Math.ceil(total / l),
        };
      }

      sendSuccess(reply, results);
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Search failed', 500, error.message);
    }
  });

  fastify.get('/series', async (request, reply) => {
    try {
      const { q, genre, sort = 'relevance', page = 1, limit = 12 } = request.query || {};
      const trimmed = String(q || '').trim();
      if (trimmed.length < 2) return sendError(reply, 'Search query too short', 400);

      const { skip, limit: l, page: p } = paginate(page, limit);
      const words = trimmed.split(/\s+/).filter((w) => w.length > 0);
      const publishedSeriesIds = await Episode.distinct('seriesId', { isPublished: true }).catch(() => []);

      const andClauses = [
        {
          $or: [
            { isPublished: true },
            ...(publishedSeriesIds.length > 0 ? [{ _id: { $in: publishedSeriesIds } }] : []),
          ],
        },
        { status: { $nin: ['DELETED', 'ARCHIVED'] } },
        ...buildWordClauses(words, (regex) => [
          { title: regex },
          { description: regex },
          { tags: regex },
          { genre: regex },
          { primaryGenre: regex },
          { secondaryGenres: regex },
          { culture: regex },
          { language: regex },
        ]),
      ];

      if (genre) {
        const genreRegex = { $regex: `(?:^|,\\s*)${escapeRegex(genre.trim())}(?:\\s*,|$)`, $options: 'i' };
        andClauses.push({
          $or: [{ primaryGenre: genreRegex }, { secondaryGenres: genreRegex }, { genre: genreRegex }],
        });
      }

      const query = { $and: andClauses };

      let sortBy = { isFeatured: -1, createdAt: -1 };
      if (sort === 'trending') sortBy = { isFeatured: -1, totalViews: -1 };
      else if (sort === 'rating') sortBy = { isFeatured: -1, rating: -1 };

      const [series, total] = await Promise.all([
        Series.find(query).populate('creatorId', 'brandName profileImage').sort(sortBy).skip(skip).limit(l).lean(),
        Series.countDocuments(query),
      ]);

      sendSuccess(reply, {
        series: series.map((s) => ({ ...s, rating: formatDecimal(s.rating) })),
        pagination: { page: p, limit: l, total, pages: Math.ceil(total / l) },
      });
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Search failed', 500, error.message);
    }
  });

  fastify.get('/creators', async (request, reply) => {
    try {
      const { q, page = 1, limit = 10 } = request.query || {};
      const trimmed = String(q || '').trim();
      if (trimmed.length < 2) return sendError(reply, 'Search query too short', 400);

      const { skip, limit: l, page: p } = paginate(page, limit);
      const words = trimmed.split(/\s+/).filter((w) => w.length > 0);

      const query = {
        $and: [
          { $or: [{ isVerified: true }, { status: 'APPROVED' }] },
          ...buildWordClauses(words, (regex) => [{ brandName: regex }, { bio: regex }]),
        ],
      };

      const [creators, total] = await Promise.all([
        Creator.find(query)
          .populate('userId', 'username profileImage')
          .sort({ totalViews: -1 })
          .skip(skip)
          .limit(l)
          .lean(),
        Creator.countDocuments(query),
      ]);

      sendSuccess(reply, {
        creators: creators.map((c) => ({
          ...c,
          totalViews: formatDecimal(c.totalViews),
          totalEarnings: formatDecimal(c.totalEarnings),
        })),
        pagination: { page: p, limit: l, total, pages: Math.ceil(total / l) },
      });
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Search failed', 500, error.message);
    }
  });

  fastify.get('/trending', async (request, reply) => {
    try {
      const { limit = 12 } = request.query;

      if (request.cookies?.token || request.headers?.authorization) {
        await verifyAuth(request, reply, false).catch(() => false);
      }
      const hasActiveSubscription = Boolean(
        request.user?.subscriptionExpiresAt && new Date(request.user.subscriptionExpiresAt) > new Date()
      );

      const trendingEpisodes = await Episode.find({ isPublished: true })
        .populate({ path: 'seriesId', populate: { path: 'creatorId', select: 'brandName profileImage' } })
        .sort({ totalViews: -1, createdAt: -1 })
        .limit(Math.min(Math.max(1, parseInt(limit, 10) || 12), 20))
        .lean();

      let userUnlocks = [];
      if (request.user && trendingEpisodes.length > 0) {
        const episodeIds = trendingEpisodes.map((ep) => ep._id);
        const unlocks = await Unlock.find({
          userId: request.user._id,
          episodeId: { $in: episodeIds },
          isActive: true,
          $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
        })
          .select('episodeId')
          .lean();
        userUnlocks = unlocks.map((u) => u.episodeId.toString());
      }

      sendSuccess(reply, {
        trending: trendingEpisodes.map((e) => normalizeSearchEpisode(e, hasActiveSubscription, userUnlocks)),
      });
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to fetch trending', 500, error.message);
    }
  });
}
