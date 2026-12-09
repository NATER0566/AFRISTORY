import dns from 'node:dns';

// Fix for mobile hotspot DNS blocking MongoDB Atlas SRV lookups
dns.setServers(['8.8.8.8', '8.8.4.4']);

import dotenv from 'dotenv';
dotenv.config();

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import Fastify from 'fastify';
import fastifyCompress from '@fastify/compress';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyEtag from '@fastify/etag';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';

import { connectDB } from './config/db.js';
import { assertRequiredEnv } from './config/env.js';

// Route imports
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import creatorRoutes from './routes/creators.js';
import seriesRoutes from './routes/series.js';
import episodeRoutes from './routes/episodes.js';
import walletRoutes from './routes/wallet.js';
import vipRoutes from './routes/vip.js';
import commentRoutes from './routes/comments.js';
import notificationRoutes from './routes/notifications.js';
import searchRoutes from './routes/search.js';
import adsRoutes from './routes/ads.js';
import adminRoutes from './routes/admin.js';
import uploadRoutes from './routes/upload.js';
import paymentRoutes from './routes/payment.js';
import favoriteRoutes from './routes/favorites.js';
import rewardRoutes from './routes/rewards.js';
import exportRoutes from './routes/export.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Initialize Fastify
const fastify = Fastify({
  logger: true,
  trustProxy: true,
  bodyLimit: 104857600, // 100MB for uploads
});

// Support single or comma-separated origins in FRONTEND_URL
const allowedOrigins = process.env.FRONTEND_URL
  ? process.env.FRONTEND_URL.split(',').map((origin) => origin.trim())
  : ['http://localhost:3000', 'https://afristory.live', 'https://www.afristory.live'];

// 1. Brotli & Gzip compression (Section 8: compress JSON, HTML, JS, CSS, SVG, M3U8)
await fastify.register(fastifyCompress, {
  global: true,
  threshold: 512,
  encodings: ['br', 'gzip', 'deflate'],
  inflateIfDeflated: true,
});

// 2. Automatic ETag generation & 304 Not Modified responses (Section 8)
await fastify.register(fastifyEtag, {
  weak: true,
});

// 3. Cookies, CORS & Multipart
await fastify.register(fastifyCookie);
await fastify.register(fastifyCors, {
  origin: allowedOrigins,
  credentials: true,
  exposedHeaders: ['X-Response-Bytes', 'X-Data-Profile-Applied', 'ETag'],
});
await fastify.register(fastifyMultipart, {
  limits: {
    fileSize: 104857600, // 100MB
  },
});

// 4. Static asset serving with strict Cache-Control rules (Section 8 & 9)
await fastify.register(fastifyStatic, {
  root: join(__dirname, '..', 'public'),
  prefix: '/',
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    const normalized = filePath.replace(/\\/g, '/').toLowerCase();

    // Service Worker must always revalidate so cache rules stay up to date
    if (normalized.endsWith('/sw.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      return;
    }

    // HTML shells revalidate quickly so updates deploy cleanly
    if (normalized.endsWith('.html')) {
      res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');
      return;
    }

    // Immutable long-term browser cache for JS, CSS, Fonts, and optimized images
    if (/\.(js|css|woff2?|ttf|otf|avif|webp|jpe?g|png|svg|ico)$/.test(normalized)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=86400');
    }
  },
});

// 5. Global Data-Saver & Cache-Control response hook (Section 8 & 12)
const SENSITIVE_NO_STORE_PREFIXES = [
  '/api/auth',
  '/api/wallet',
  '/api/payment',
  '/api/vip',
  '/api/rewards',
  '/api/admin',
  '/api/export',
];

const PUBLIC_CACHEABLE_PREFIXES = [
  '/api/series',
  '/api/episodes',
  '/api/search',
  '/api/creators',
];

fastify.addHook('onRequest', async (request) => {
  const rawProfile = String(request.headers['x-data-profile'] || '').toLowerCase();
  const saveDataHeader = String(request.headers['save-data'] || request.headers['x-data-saver'] || '');
  request.dataProfile = ['ultra', 'balanced', 'high'].includes(rawProfile)
    ? rawProfile
    : saveDataHeader === '1' || saveDataHeader.toLowerCase() === 'on'
      ? 'ultra'
      : 'ultra';
});

fastify.addHook('onSend', async (request, reply, payload) => {
  const urlPath = (request.url || '').split('?')[0].toLowerCase();

  // Never cache private auth, wallet, payment, admin, or export routes
  if (SENSITIVE_NO_STORE_PREFIXES.some((prefix) => urlPath.startsWith(prefix))) {
    if (!reply.hasHeader('Cache-Control')) {
      reply.header('Cache-Control', 'no-store, private');
    }
  } else if (
    request.method === 'GET' &&
    reply.statusCode === 200 &&
    PUBLIC_CACHEABLE_PREFIXES.some((prefix) => urlPath.startsWith(prefix)) &&
    !request.headers.authorization
  ) {
    if (!reply.hasHeader('Cache-Control')) {
      reply.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    }
  }

  // Expose applied data profile & payload byte metrics for Data Monitor
  reply.header('X-Data-Profile-Applied', request.dataProfile || 'ultra');
  if (typeof payload === 'string') {
    reply.header('X-Response-Bytes', Buffer.byteLength(payload, 'utf8'));
  } else if (Buffer.isBuffer(payload)) {
    reply.header('X-Response-Bytes', payload.length);
  }

  return payload;
});

// Health check route
fastify.get('/health', async (request, reply) => {
  return { status: 'ok', timestamp: new Date().toISOString() };
});

// Register API routes
fastify.register(authRoutes, { prefix: '/api/auth' });
fastify.register(userRoutes, { prefix: '/api/users' });
fastify.register(creatorRoutes, { prefix: '/api/creators' });
fastify.register(seriesRoutes, { prefix: '/api/series' });
fastify.register(episodeRoutes, { prefix: '/api/episodes' });
fastify.register(walletRoutes, { prefix: '/api/wallet' });
fastify.register(vipRoutes, { prefix: '/api/vip' });
fastify.register(commentRoutes, { prefix: '/api/comments' });
fastify.register(notificationRoutes, { prefix: '/api/notifications' });
fastify.register(searchRoutes, { prefix: '/api/search' });
fastify.register(adsRoutes, { prefix: '/api/ads' });
fastify.register(adminRoutes, { prefix: '/api/admin' });
fastify.register(uploadRoutes, { prefix: '/api/upload' });
fastify.register(paymentRoutes, { prefix: '/api/payment' });
fastify.register(favoriteRoutes, { prefix: '/api/favorites' });
fastify.register(rewardRoutes, { prefix: '/api/rewards' });
fastify.register(exportRoutes, { prefix: '/api/export' });

// Global error handler
fastify.setErrorHandler((error, request, reply) => {
  fastify.log.error(error);
  reply.statusCode = error.statusCode || 500;
  reply.send({
    success: false,
    message: error.message || 'Internal server error',
    statusCode: error.statusCode || 500,
  });
});

// Start server
const start = async () => {
  try {
    assertRequiredEnv();
    await connectDB();
    fastify.log.info('MongoDB connected successfully');

    const port = process.env.PORT || 3000;
    const host = process.env.HOST || '0.0.0.0';
    await fastify.listen({ port, host });
    console.log(`🚀 AFROSTORY Backend running at http://${host}:${port}`);
  } catch (error) {
    fastify.log.error('Startup failed:', error);
    process.exit(1);
  }
};

start();

export default fastify;
