import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import cloudinary from '../config/cloudinary.js';
import { verifyAuth } from '../middleware/auth.js';
import { sendSuccess, sendError } from '../utils/response.js';
import { optimizeSingleVariant, buildProfileImageUrls } from '../services/image-optimization.js';
import { transcodeAudioStory } from '../services/media-transcoder.js';

function buildVideoDeliveryUrls(secureUrl, publicId) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  if (cloudName && publicId) {
    return {
      hlsUrl: `https://res.cloudinary.com/${cloudName}/video/upload/sp_auto/${publicId}.m3u8`,
      previewUrl240: `https://res.cloudinary.com/${cloudName}/video/upload/c_limit,h_240,br_250k,q_auto:eco,f_mp4/${publicId}.mp4`,
    };
  }
  if (secureUrl && secureUrl.includes('/video/upload/')) {
    const [prefix, suffix] = secureUrl.split('/video/upload/');
    const noExt = suffix.replace(/\.[a-z0-9]+(\?.*)?$/i, '');
    return {
      hlsUrl: `${prefix}/video/upload/sp_auto/${noExt}.m3u8`,
      previewUrl240: `${prefix}/video/upload/c_limit,h_240,br_250k,q_auto:eco,f_mp4/${noExt}.mp4`,
    };
  }
  return { hlsUrl: '', previewUrl240: secureUrl };
}

export default async function uploadRoutes(fastify, opts) {
  // 1. MODERN FAST PATH: Generate signed credentials for direct client-side upload
  fastify.get('/sign', async (request, reply) => {
    try {
      await verifyAuth(request, reply);

      if (!request.user) {
        return sendError(reply, 'Unauthorized', 401);
      }

      const { type = 'video' } = request.query;
      const timestamp = Math.round(new Date().getTime() / 1000);
      const folder =
        type === 'image'
          ? 'afrostory/images'
          : type === 'audio'
            ? 'afrostory/audio'
            : 'afrostory/videos';

      const paramsToSign = {
        timestamp,
        folder,
      };

      const signature = cloudinary.utils.api_sign_request(
        paramsToSign,
        process.env.CLOUDINARY_API_SECRET
      );

      sendSuccess(
        reply,
        {
          signature,
          timestamp,
          folder,
          apiKey: process.env.CLOUDINARY_API_KEY,
          cloudName: process.env.CLOUDINARY_CLOUD_NAME,
        },
        'Signature generated successfully'
      );
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to generate upload signature', 500, error.message);
    }
  });

  // 2. OPTIMIZED IMAGE UPLOAD: Strips EXIF/GPS & compresses with Sharp to WebP (< 95 KB)
  fastify.post('/image', async (request, reply) => {
    try {
      await verifyAuth(request, reply);

      if (!request.user) {
        return sendError(reply, 'Unauthorized', 401);
      }

      const data = await request.file();
      if (!data) return sendError(reply, 'No file provided', 400);

      const rawBuffer = await data.toBuffer();
      const optimized = await optimizeSingleVariant(rawBuffer, 720, 'webp');
      const base64 = `data:${optimized.mimeType};base64,${optimized.buffer.toString('base64')}`;

      const result = await cloudinary.uploader.upload(base64, {
        resource_type: 'image',
        folder: 'afrostory/images',
        format: 'webp',
        secure: true,
      });

      const responsiveVariants = buildProfileImageUrls(
        result.secure_url,
        request.dataProfile || 'ultra'
      );

      sendSuccess(
        reply,
        {
          url: result.secure_url,
          secure_url: result.secure_url,
          publicId: result.public_id,
          variants: responsiveVariants,
          originalBytes: rawBuffer.length,
          optimizedBytes: optimized.bytes,
        },
        'Image compressed and uploaded successfully'
      );
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Image upload failed', 500, error.message);
    }
  });

  // 3. ULTRA LOW-DATA AUDIO STORY UPLOAD: 24 kbps mono Opus + 32 kbps mono AAC fallback
  fastify.post('/audio', async (request, reply) => {
    const workDir = join(tmpdir(), `af-audio-${randomUUID()}`);
    try {
      await verifyAuth(request, reply);

      if (!request.user) {
        return sendError(reply, 'Unauthorized', 401);
      }

      const data = await request.file();
      if (!data) return sendError(reply, 'No audio file provided', 400);

      await mkdir(workDir, { recursive: true });
      const rawAudioPath = join(workDir, 'input_audio');
      const rawBuffer = await data.toBuffer();
      await writeFile(rawAudioPath, rawBuffer);

      const transcoded = await transcodeAudioStory(rawAudioPath, workDir);
      const opusBuffer = await readFile(transcoded.opusPath);
      const aacBuffer = await readFile(transcoded.aacPath);

      const uploadBuffer = (buf, format) =>
        new Promise((resolve, reject) => {
          const stream = cloudinary.uploader.upload_stream(
            {
              resource_type: 'video',
              folder: 'afrostory/audio',
              format,
              secure: true,
            },
            (err, res) => (err ? reject(err) : resolve(res))
          );
          stream.end(buf);
        });

      const [opusUpload, aacUpload] = await Promise.all([
        uploadBuffer(opusBuffer, 'webm'),
        uploadBuffer(aacBuffer, 'm4a'),
      ]);

      sendSuccess(
        reply,
        {
          url: opusUpload.secure_url,
          audioUrl: opusUpload.secure_url,
          opusUrl: opusUpload.secure_url,
          aacUrl: aacUpload.secure_url,
          opusMime: transcoded.opusMime,
          aacMime: transcoded.aacMime,
          publicId: opusUpload.public_id,
          aacPublicId: aacUpload.public_id,
          duration: opusUpload.duration || aacUpload.duration || 0,
          originalBytes: rawBuffer.length,
          compressedBytes: opusBuffer.length,
        },
        'Audio compressed to 24kbps Opus and uploaded successfully',
        201
      );
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Audio upload failed', 500, error.message);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // 4. ADAPTIVE VIDEO UPLOAD: Triggers async 240p/360p/480p/720p HLS & low-bitrate ladder
  fastify.post('/video', async (request, reply) => {
    try {
      await verifyAuth(request, reply);

      if (!request.user) {
        return sendError(reply, 'Unauthorized', 401);
      }

      const data = await request.file();
      if (!data) return sendError(reply, 'No file provided', 400);

      const result = await new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_chunked_stream(
          {
            resource_type: 'video',
            folder: 'afrostory/videos',
            secure: true,
            eager_async: true,
            eager: [
              { streaming_profile: 'auto', format: 'm3u8' },
              { height: 240, crop: 'limit', bit_rate: '250k', quality: 'auto:eco', format: 'mp4' },
              { height: 360, crop: 'limit', bit_rate: '450k', quality: 'auto:eco', format: 'mp4' },
              { height: 480, crop: 'limit', bit_rate: '750k', quality: 'auto:good', format: 'mp4' },
            ],
          },
          (error, uploadResult) => {
            if (error) reject(error);
            else resolve(uploadResult);
          }
        );

        data.file.pipe(uploadStream);
      });

      const mediaUrl =
        result.secure_url ||
        cloudinary.url(result.public_id, {
          resource_type: 'video',
          secure: true,
        });

      const deliveryUrls = buildVideoDeliveryUrls(mediaUrl, result.public_id);

      sendSuccess(
        reply,
        {
          url: mediaUrl,
          mediaUrl,
          secure_url: mediaUrl,
          hlsUrl: deliveryUrls.hlsUrl,
          previewUrl240: deliveryUrls.previewUrl240,
          publicId: result.public_id,
          duration: result.duration || 0,
        },
        'Video uploaded successfully',
        201
      );
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Video upload failed', 500, error.message);
    }
  });

  // 5. Delete asset (supports image, video, and audio assets)
  fastify.delete('/asset/:publicId', async (request, reply) => {
    try {
      await verifyAuth(request, reply);
      if (!request.user) return sendError(reply, 'Unauthorized', 401);

      const resourceType = request.query?.resource_type || 'image';
      const res = await cloudinary.uploader.destroy(request.params.publicId, {
        resource_type: resourceType,
      });

      if (res?.result === 'not found' && resourceType === 'image') {
        await cloudinary.uploader.destroy(request.params.publicId, {
          resource_type: 'video',
        });
      }

      sendSuccess(reply, null, 'Asset deleted successfully');
    } catch (error) {
      fastify.log.error(error);
      sendError(reply, 'Failed to delete asset', 500, error.message);
    }
  });
}
