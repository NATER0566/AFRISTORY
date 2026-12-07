import mongoose from 'mongoose';
import { Readable } from 'stream';
import path from 'path';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import ExportLog from '../models/ExportLog.js';

const ACTIVE_EXPORT_TTL_MS = 10 * 60 * 1000; // 10 minutes auto-expiry for interrupted browser sessions

async function getModel(name, relativePath) {
  if (mongoose.models[name]) return mongoose.models[name];
  try {
    const mod = await import(relativePath);
    return mod.default || mongoose.models[name] || null;
  } catch (_) {
    return mongoose.models[name] || null;
  }
}

function extractId(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (val._id) return String(val._id);
  if (val.id) return String(val.id);
  return String(val);
}

function isAdminUser(user) {
  if (!user) return false;
  const role = String(user.role || user.userType || '').toLowerCase();
  return (
    role === 'admin' ||
    role === 'administrator' ||
    role === 'superadmin' ||
    user.isAdmin === true
  );
}

function isCreatorUser(user) {
  if (!user) return false;
  const role = String(user.role || user.userType || '').toLowerCase();
  const creatorStatus = String(user.creatorStatus || '').toLowerCase();
  return (
    role === 'creator' ||
    user.isCreator === true ||
    creatorStatus === 'approved'
  );
}

function isRecordDeleted(doc) {
  if (!doc) return true;
  if (doc.isDeleted === true || doc.deleted === true) return true;
  if (doc.deletedAt) return true;
  const status = String(doc.status || '').toLowerCase();
  return status === 'deleted' || status === 'removed' || status === 'archived';
}

function isRecordPublished(doc) {
  if (!doc || isRecordDeleted(doc)) return false;
  if (typeof doc.isPublished === 'boolean') return doc.isPublished;
  if (typeof doc.published === 'boolean') return doc.published;
  if (doc.status !== undefined && doc.status !== null) {
    const status = String(doc.status).toLowerCase();
    return ['published', 'live', 'active', 'approved'].includes(status);
  }
  return true;
}

function resolveEpisodeVideoUrl(episode) {
  if (!episode) return null;
  return (
    episode.videoUrl ||
    episode.mediaUrl ||
    episode.streamUrl ||
    episode.fileUrl ||
    episode.hlsUrl ||
    episode.url ||
    null
  );
}

function resolveEpisodeThumbnail(episode, series) {
  return (
    (episode && (episode.thumbnailUrl || episode.thumbnail || episode.poster || episode.coverImage)) ||
    (series && (series.thumbnailUrl || series.coverImage || series.poster || series.banner)) ||
    '/images/default-thumb.jpg'
  );
}

function resolveCreatorId(episode, series) {
  return (
    extractId(episode && (episode.creatorId || episode.creator || episode.userId || episode.authorId)) ||
    extractId(series && (series.creatorId || series.creator || series.userId || series.authorId)) ||
    null
  );
}

async function resolveCreatorIdentityIds(userId) {
  const validIds = new Set([String(userId)]);
  let creatorDoc = null;

  const Creator = await getModel('Creator', '../models/Creator.js');
  if (Creator && mongoose.Types.ObjectId.isValid(userId)) {
    creatorDoc = await Creator.findOne({
      $or: [{ userId }, { user: userId }, { ownerId: userId }],
    }).lean();
    if (creatorDoc && creatorDoc._id) {
      validIds.add(String(creatorDoc._id));
    }
  }

  return { validIds, creatorDoc };
}

async function authenticateExporter(request, reply) {
  let tokenPayload = null;

  if (request.user && (request.user._id || request.user.id || request.user.userId)) {
    tokenPayload = request.user;
  }

  if (!tokenPayload && typeof request.jwtVerify === 'function') {
    try {
      tokenPayload = await request.jwtVerify();
    } catch (_) {
      tokenPayload = null;
    }
  }

  if (!tokenPayload && process.env.JWT_SECRET) {
    let rawToken = null;
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      rawToken = authHeader.slice(7).trim();
    } else if (request.cookies) {
      rawToken =
        request.cookies.token ||
        request.cookies.jwt ||
        request.cookies.authToken ||
        request.cookies.afristory_token ||
        request.cookies.adminToken ||
        null;
    }

    if (rawToken) {
      try {
        tokenPayload = jwt.verify(rawToken, process.env.JWT_SECRET);
      } catch (_) {
        tokenPayload = null;
      }
    }
  }

  const userId = extractId(
    tokenPayload && (tokenPayload._id || tokenPayload.id || tokenPayload.userId || tokenPayload.sub)
  );

  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
    reply.code(401).send({
      success: false,
      code: 'UNAUTHORIZED',
      message: 'Authentication required to access AFRISTORY Creator Export Studio.',
    });
    return null;
  }

  const User = await getModel('User', '../models/User.js');
  if (!User) {
    reply.code(500).send({
      success: false,
      code: 'MODEL_UNAVAILABLE',
      message: 'User model is unavailable.',
    });
    return null;
  }

  const user = await User.findById(userId).lean();
  if (!user || user.isBanned === true || user.isSuspended === true) {
    reply.code(401).send({
      success: false,
      code: 'UNAUTHORIZED',
      message: 'Account is unauthorized or inactive.',
    });
    return null;
  }

  const admin = isAdminUser(user);
  const creator = isCreatorUser(user);

  if (!admin && !creator) {
    reply.code(403).send({
      success: false,
      code: 'FORBIDDEN_ROLE',
      message: 'Only authorized creators and administrators can access episode exporting.',
    });
    return null;
  }

  request.exportAuth = {
    user,
    userId: String(user._id),
    userName: user.name || user.fullName || user.username || user.email || 'Authorized User',
    role: admin ? 'admin' : 'creator',
    isAdmin: admin,
    isCreator: creator,
  };

  return request.exportAuth;
}

async function loadAndAuthorizeEpisode(episodeId, auth, reply) {
  if (!episodeId || !mongoose.Types.ObjectId.isValid(episodeId)) {
    reply.code(400).send({
      success: false,
      code: 'INVALID_EPISODE_ID',
      message: 'Invalid episode ID supplied.',
    });
    return null;
  }

  const Episode = await getModel('Episode', '../models/Episode.js');
  const Series = await getModel('Series', '../models/Series.js');
  const User = await getModel('User', '../models/User.js');

  if (!Episode) {
    reply.code(500).send({
      success: false,
      code: 'MODEL_UNAVAILABLE',
      message: 'Episode model is unavailable.',
    });
    return null;
  }

  const episode = await Episode.findById(episodeId).lean();
  if (!episode || isRecordDeleted(episode)) {
    reply.code(404).send({
      success: false,
      code: 'EPISODE_NOT_FOUND',
      message: 'Episode not found or has been deleted.',
    });
    return null;
  }

  if (!isRecordPublished(episode)) {
    reply.code(403).send({
      success: false,
      code: 'EPISODE_UNPUBLISHED',
      message: 'Only published episodes are eligible for export.',
    });
    return null;
  }

  let series = null;
  const seriesRefId = extractId(episode.seriesId || episode.series);
  if (Series && seriesRefId && mongoose.Types.ObjectId.isValid(seriesRefId)) {
    series = await Series.findById(seriesRefId).lean();
    if (series && isRecordDeleted(series)) {
      reply.code(404).send({
        success: false,
        code: 'SERIES_DELETED',
        message: 'The parent series for this episode has been removed.',
      });
      return null;
    }
    if (series && !isRecordPublished(series)) {
      reply.code(403).send({
        success: false,
        code: 'SERIES_UNPUBLISHED',
        message: 'Episodes belonging to an unpublished series cannot be exported.',
      });
      return null;
    }
  }

  const ownerCreatorId = resolveCreatorId(episode, series);

  if (!auth.isAdmin) {
    const { validIds } = await resolveCreatorIdentityIds(auth.userId);
    if (!ownerCreatorId || !validIds.has(String(ownerCreatorId))) {
      reply.code(403).send({
        success: false,
        code: 'OWNERSHIP_MISMATCH',
        message: 'Access denied. You can only export published episodes belonging to your creator account.',
      });
      return null;
    }
  }

  const videoUrl = resolveEpisodeVideoUrl(episode);
  if (!videoUrl) {
    reply.code(422).send({
      success: false,
      code: 'SOURCE_VIDEO_MISSING',
      message: 'Source video file is unavailable for this episode.',
    });
    return null;
  }

  let creatorName =
    episode.creatorName ||
    (series && series.creatorName) ||
    (auth.isAdmin ? 'AFRISTORY Creator' : auth.userName);

  if (User && ownerCreatorId && mongoose.Types.ObjectId.isValid(ownerCreatorId)) {
    const ownerDoc = await User.findById(ownerCreatorId).select('name fullName username').lean();
    if (ownerDoc) {
      creatorName = ownerDoc.name || ownerDoc.fullName || ownerDoc.username || creatorName;
    }
  }

  return {
    episode,
    series,
    seriesId: series ? String(series._id) : seriesRefId,
    seriesTitle: (series && series.title) || episode.seriesTitle || 'AFRISTORY Original',
    episodeNumber: Number(episode.episodeNumber || episode.number || episode.order || 1),
    creatorId: ownerCreatorId,
    creatorName,
    videoUrl,
    thumbnailUrl: resolveEpisodeThumbnail(episode, series),
  };
}

export default async function exportRoutes(fastify) {
  /**
   * GET /api/export/creator/catalog
   * Returns all series & published episodes owned by the authenticated creator.
   */
  fastify.get('/creator/catalog', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    const Series = await getModel('Series', '../models/Series.js');
    const Episode = await getModel('Episode', '../models/Episode.js');

    if (!Series || !Episode) {
      return reply.send({ success: true, creator: null, series: [] });
    }

    const { validIds, creatorDoc } = await resolveCreatorIdentityIds(auth.userId);
    const objectIds = [...validIds]
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    const ownerCandidates = [...validIds, ...objectIds];

    const rawSeries = await Series.find({
      $or: [
        { creatorId: { $in: ownerCandidates } },
        { creator: { $in: ownerCandidates } },
        { userId: { $in: ownerCandidates } },
        { authorId: { $in: ownerCandidates } },
      ],
    })
      .sort({ createdAt: -1 })
      .lean();

    const activeSeries = rawSeries.filter((s) => !isRecordDeleted(s));
    const seriesIds = activeSeries.map((s) => s._id);

    const allEpisodes = await Episode.find({
      $or: [
        { seriesId: { $in: seriesIds } },
        { series: { $in: seriesIds } },
      ],
    })
      .sort({ episodeNumber: 1, number: 1, createdAt: 1 })
      .lean();

    const episodesBySeries = new Map();
    for (const ep of allEpisodes) {
      if (!isRecordPublished(ep)) continue;
      const sId = extractId(ep.seriesId || ep.series);
      if (!sId) continue;
      if (!episodesBySeries.has(sId)) episodesBySeries.set(sId, []);
      episodesBySeries.get(sId).push({
        id: String(ep._id),
        title: ep.title || `Episode ${ep.episodeNumber || ep.number || 1}`,
        episodeNumber: Number(ep.episodeNumber || ep.number || 1),
        duration: Number(ep.duration || ep.durationSeconds || 0),
        thumbnailUrl: resolveEpisodeThumbnail(ep, null),
      });
    }

    const catalog = activeSeries.map((s) => ({
      id: String(s._id),
      title: s.title || 'Untitled Series',
      coverImage: resolveEpisodeThumbnail(null, s),
      description: s.description || s.synopsis || '',
      episodes: episodesBySeries.get(String(s._id)) || [],
    }));

    return reply.send({
      success: true,
      creator: {
        id: creatorDoc ? String(creatorDoc._id) : auth.userId,
        brandName: (creatorDoc && (creatorDoc.brandName || creatorDoc.stageName)) || auth.userName,
      },
      series: catalog,
    });
  });

  /**
   * GET /api/export/episode/:episodeId
   */
  fastify.get('/episode/:episodeId', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    const record = await loadAndAuthorizeEpisode(request.params.episodeId, auth, reply);
    if (!record) return;

    const safeStreamUrl = `/api/export/stream/${encodeURIComponent(String(record.episode._id))}`;

    return reply.send({
      success: true,
      permissions: {
        role: auth.role,
        canToggleIntro: true,
      },
      episode: {
        id: String(record.episode._id),
        title: record.episode.title || `Episode ${record.episodeNumber}`,
        episodeNumber: record.episodeNumber,
        duration: Number(record.episode.duration || record.episode.durationSeconds || 0),
        description: record.episode.description || record.episode.synopsis || '',
        thumbnailUrl: record.thumbnailUrl,
        previewUrl: safeStreamUrl,
        series: {
          id: record.seriesId,
          title: record.seriesTitle,
          coverImage: record.series ? resolveEpisodeThumbnail(null, record.series) : record.thumbnailUrl,
          description: (record.series && (record.series.description || record.series.synopsis)) || '',
        },
        creator: {
          id: record.creatorId,
          name: record.creatorName,
        },
      },
    });
  });

  /**
   * POST /api/export/authorize
   */
  fastify.post('/authorize', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    const body = request.body || {};
    const record = await loadAndAuthorizeEpisode(body.episodeId, auth, reply);
    if (!record) return;

    const resolution = body.resolution === '1080p' ? '1080p' : '720p';
    const orientation = ['portrait', 'landscape', 'auto'].includes(body.orientation)
      ? body.orientation
      : 'auto';
    const includeIntro = body.includeIntro !== undefined ? Boolean(body.includeIntro) : true;

    const cutoff = new Date(Date.now() - ACTIVE_EXPORT_TTL_MS);
    const activeSession = await ExportLog.findOne({
      userId: auth.userId,
      status: 'started',
      createdAt: { $gte: cutoff },
    }).lean();

    if (activeSession) {
      return reply.code(429).send({
        success: false,
        code: 'EXPORT_IN_PROGRESS',
        message: 'You already have an active export in progress. Please wait for it to finish before starting another.',
      });
    }

    const logDoc = await ExportLog.create({
      userId: auth.userId,
      userName: auth.userName,
      userRole: auth.role,
      episodeId: record.episode._id,
      episodeTitle: record.episode.title || `Episode ${record.episodeNumber}`,
      episodeNumber: record.episodeNumber,
      seriesId: record.seriesId && mongoose.Types.ObjectId.isValid(record.seriesId) ? record.seriesId : null,
      seriesTitle: record.seriesTitle,
      status: 'started',
      resolution,
      orientation,
      includeIntro,
    });

    const proxyStreamUrl = `/api/export/stream/${encodeURIComponent(String(record.episode._id))}`;
    const isDirectHttp = /^https?:\/\//i.test(record.videoUrl);

    return reply.send({
      success: true,
      exportSessionId: String(logDoc._id),
      config: {
        resolution,
        orientation,
        includeIntro,
        mandatoryBranding: true,
        domain: 'afristory.live',
      },
      streamAccess: {
        sourceUrl: isDirectHttp ? record.videoUrl : proxyStreamUrl,
        fallbackStreamUrl: proxyStreamUrl,
      },
    });
  });

  /**
   * GET /api/export/stream/:episodeId
   * Zero temporary disk files: streams directly from local storage or upstream CDN.
   */
  fastify.get('/stream/:episodeId', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    const record = await loadAndAuthorizeEpisode(request.params.episodeId, auth, reply);
    if (!record) return;

    const rawUrl = record.videoUrl;

    if (!/^https?:\/\//i.test(rawUrl)) {
      const cleanRel = rawUrl.replace(/^\/+/, '');
      const candidatePaths = [
        path.resolve(process.cwd(), cleanRel),
        path.resolve(process.cwd(), 'public', cleanRel),
      ];
      const existingFile = candidatePaths.find((p) => {
        try {
          return fs.existsSync(p) && fs.statSync(p).isFile();
        } catch (_) {
          return false;
        }
      });

      if (!existingFile) {
        return reply.code(404).send({
          success: false,
          code: 'SOURCE_FILE_NOT_FOUND',
          message: 'Source video file could not be located on server storage.',
        });
      }

      const stat = fs.statSync(existingFile);
      const range = request.headers.range;
      reply.header('Content-Type', 'video/mp4');
      reply.header('Accept-Ranges', 'bytes');
      reply.header('Cache-Control', 'no-store');
      reply.header('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        reply.header('Content-Length', end - start + 1);
        return reply.send(fs.createReadStream(existingFile, { start, end }));
      }

      reply.header('Content-Length', stat.size);
      return reply.send(fs.createReadStream(existingFile));
    }

    try {
      const upstreamHeaders = {};
      if (request.headers.range) {
        upstreamHeaders.Range = request.headers.range;
      }

      const upstream = await fetch(rawUrl, {
        headers: upstreamHeaders,
        redirect: 'follow',
      });

      if (!upstream.ok && upstream.status !== 206) {
        return reply.code(502).send({
          success: false,
          code: 'UPSTREAM_VIDEO_ERROR',
          message: 'Unable to retrieve source video from storage provider.',
        });
      }

      reply.code(upstream.status);
      reply.header('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
      reply.header('Cache-Control', 'no-store');
      reply.header('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (contentLength) reply.header('Content-Length', contentLength);
      if (contentRange) reply.header('Content-Range', contentRange);
      if (acceptRanges) reply.header('Accept-Ranges', acceptRanges);

      return reply.send(Readable.fromWeb(upstream.body));
    } catch (_) {
      return reply.code(502).send({
        success: false,
        code: 'STREAM_RELAY_FAILED',
        message: 'Network interruption while retrieving source video.',
      });
    }
  });

  /**
   * POST /api/export/complete
   */
  fastify.post('/complete', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    const body = request.body || {};
    const allowedStatuses = ['completed', 'failed', 'cancelled'];
    const status = allowedStatuses.includes(body.status) ? body.status : 'failed';
    const failureReason = status === 'completed'
      ? ''
      : String(body.failureReason || '').slice(0, 500);

    if (body.exportSessionId && mongoose.Types.ObjectId.isValid(body.exportSessionId)) {
      const query = { _id: body.exportSessionId };
      if (!auth.isAdmin) query.userId = auth.userId;

      await ExportLog.findOneAndUpdate(query, {
        $set: {
          status,
          failureReason,
          durationMs: typeof body.durationMs === 'number' ? Math.max(0, body.durationMs) : null,
        },
      });
    } else if (body.episodeId && mongoose.Types.ObjectId.isValid(body.episodeId)) {
      await ExportLog.create({
        userId: auth.userId,
        userName: auth.userName,
        userRole: auth.role,
        episodeId: body.episodeId,
        seriesId: body.seriesId && mongoose.Types.ObjectId.isValid(body.seriesId) ? body.seriesId : null,
        status,
        resolution: body.resolution === '1080p' ? '1080p' : '720p',
        failureReason,
        durationMs: typeof body.durationMs === 'number' ? Math.max(0, body.durationMs) : null,
      });
    }

    return reply.send({ success: true, status });
  });

  /**
   * GET /api/export/history
   */
  fastify.get('/history', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    const filter = auth.isAdmin ? {} : { userId: auth.userId };
    const logs = await ExportLog.find(filter)
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();

    return reply.send({
      success: true,
      logs: logs.map((log) => ({
        id: String(log._id),
        episodeId: String(log.episodeId),
        episodeTitle: log.episodeTitle,
        episodeNumber: log.episodeNumber,
        seriesTitle: log.seriesTitle,
        userName: log.userName,
        userRole: log.userRole,
        status: log.status,
        resolution: log.resolution,
        failureReason: log.failureReason,
        createdAt: log.createdAt,
      })),
    });
  });

  /**
   * GET /api/export/admin/catalog
   */
  fastify.get('/admin/catalog', async (request, reply) => {
    const auth = await authenticateExporter(request, reply);
    if (!auth) return;

    if (!auth.isAdmin) {
      return reply.code(403).send({
        success: false,
        code: 'ADMIN_ONLY',
        message: 'Administrator access required.',
      });
    }

    const Series = await getModel('Series', '../models/Series.js');
    const Episode = await getModel('Episode', '../models/Episode.js');

    if (!Series || !Episode) {
      return reply.send({ success: true, series: [] });
    }

    const allSeries = await Series.find({}).sort({ createdAt: -1 }).lean();
    const publishedSeries = allSeries.filter((s) => isRecordPublished(s));
    const seriesIds = publishedSeries.map((s) => s._id);

    const allEpisodes = await Episode.find({
      $or: [
        { seriesId: { $in: seriesIds } },
        { series: { $in: seriesIds } },
      ],
    })
      .sort({ episodeNumber: 1, number: 1, createdAt: 1 })
      .lean();

    const episodesBySeries = new Map();
    for (const ep of allEpisodes) {
      if (!isRecordPublished(ep)) continue;
      const sId = extractId(ep.seriesId || ep.series);
      if (!sId) continue;
      if (!episodesBySeries.has(sId)) episodesBySeries.set(sId, []);
      episodesBySeries.get(sId).push({
        id: String(ep._id),
        title: ep.title || `Episode ${ep.episodeNumber || ep.number || 1}`,
        episodeNumber: Number(ep.episodeNumber || ep.number || 1),
      });
    }

    const catalog = publishedSeries
      .map((s) => ({
        id: String(s._id),
        title: s.title || 'Untitled Series',
        episodes: episodesBySeries.get(String(s._id)) || [],
      }))
      .filter((s) => s.episodes.length > 0);

    return reply.send({ success: true, series: catalog });
  });
}
