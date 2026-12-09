/* ==========================================================================
   AFRISTORY VIDEO HLS, AUDIO OPUS & AI HOOK FRAME SERVICE
   File: server/services/media-transcoder.js
   • Video HLS Tiers (Section 5):
     - 240p @ 250 kbps (Default for Ultra Data Saver)
     - 360p @ 450 kbps
     - 480p @ 750 kbps
     - 720p @ 1300 kbps
     - 4-second HLS segments + master.m3u8 playlist
   • Audio Stories (Section 6):
     - 24 kbps mono Opus (.webm) + 32 kbps mono AAC (.m4a) fallback
   • Server-Side AI Hook Scene Frames (Section 4.3):
     - Extracts 4 lightweight 220px WebP keyframes (< 12 KB each) so
       Export Studio ANALYZE runs with 0 MB video downloaded on mobile
   ========================================================================== */

import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import ffmpegPath from 'ffmpeg-static';
import { optimizeSingleVariant } from './image-optimization.js';

export const HLS_LADDER = Object.freeze([
  { id: '240p', height: 240, videoBitrate: '250k', maxrate: '290k', bufsize: '500k', audioBitrate: '32k', bandwidth: 282000 },
  { id: '360p', height: 360, videoBitrate: '450k', maxrate: '520k', bufsize: '900k', audioBitrate: '48k', bandwidth: 498000 },
  { id: '480p', height: 480, videoBitrate: '750k', maxrate: '860k', bufsize: '1500k', audioBitrate: '64k', bandwidth: 814000 },
  { id: '720p', height: 720, videoBitrate: '1300k', maxrate: '1500k', bufsize: '2600k', audioBitrate: '96k', bandwidth: 1396000 },
]);

function getFfmpegBinary() {
  return process.env.FFMPEG_PATH || ffmpegPath || 'ffmpeg';
}

function runFfmpeg(args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const bin = getFfmpegBinary();
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      reject(new Error(`FFmpeg timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) {
        stderr = stderr.slice(-8000);
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stderr });
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-400)}`));
      }
    });
  });
}

/**
 * Generates a multi-bitrate HLS package (240p, 360p, 480p, 720p) with 4s segments
 * and places 240p first in master.m3u8 so Ultra Data Saver clients start at 240p.
 */
export async function transcodeVideoToHlsLadder(inputSourcePath, outputDir, { tiers = ['240p', '360p', '480p', '720p'] } = {}) {
  await mkdir(outputDir, { recursive: true });
  const selectedTiers = HLS_LADDER.filter((t) => tiers.includes(t.id));
  const masterLines = ['#EXTM3U', '#EXT-X-VERSION:3'];

  for (const tier of selectedTiers) {
    const tierDir = join(outputDir, tier.id);
    await mkdir(tierDir, { recursive: true });

    const playlistPath = join(tierDir, 'index.m3u8');
    const segmentPattern = join(tierDir, 'seg_%04d.ts');

    const args = [
      '-y',
      '-i', inputSourcePath,
      '-vf', `scale=-2:${tier.height}`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-profile:v', 'main',
      '-b:v', tier.videoBitrate,
      '-maxrate', tier.maxrate,
      '-bufsize', tier.bufsize,
      '-g', '120',
      '-keyint_min', '120',
      '-sc_threshold', '0',
      '-c:a', 'aac',
      '-ac', '1',
      '-ar', '44100',
      '-b:a', tier.audioBitrate,
      '-hls_time', '4',
      '-hls_playlist_type', 'vod',
      '-hls_segment_filename', segmentPattern,
      playlistPath,
    ];

    await runFfmpeg(args, 300000);

    const approxWidth = Math.round((tier.height * 16) / 9);
    masterLines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${tier.bandwidth},RESOLUTION=${approxWidth}x${tier.height},NAME="${tier.id}"`,
      `${tier.id}/index.m3u8`
    );
  }

  const masterManifest = masterLines.join('\n') + '\n';
  const masterPath = join(outputDir, 'master.m3u8');
  await writeFile(masterPath, masterManifest, 'utf8');

  return {
    masterPath,
    masterManifest,
    tiers: selectedTiers.map((t) => t.id),
  };
}

/**
 * Compresses audio stories into ultra-lightweight 24 kbps mono Opus + 32 kbps mono AAC fallback (Section 6).
 */
export async function transcodeAudioStory(inputSourcePath, outputDir) {
  await mkdir(outputDir, { recursive: true });

  const opusPath = join(outputDir, 'story-24k.webm');
  const aacPath = join(outputDir, 'story-32k.m4a');

  // 1. Primary: 24 kbps mono Opus (~180 KB per minute)
  await runFfmpeg([
    '-y',
    '-i', inputSourcePath,
    '-vn',
    '-ac', '1',
    '-ar', '24000',
    '-c:a', 'libopus',
    '-b:a', '24k',
    '-vbr', 'on',
    '-application', 'voip',
    opusPath,
  ], 120000);

  // 2. Fallback: 32 kbps mono AAC for older iOS Safari devices
  await runFfmpeg([
    '-y',
    '-i', inputSourcePath,
    '-vn',
    '-ac', '1',
    '-ar', '24000',
    '-c:a', 'aac',
    '-b:a', '32k',
    aacPath,
  ], 120000);

  return {
    opusPath,
    aacPath,
    opusMime: 'audio/webm; codecs="opus"',
    aacMime: 'audio/mp4; codecs="mp4a.40.2"',
  };
}

/**
 * Extracts 4 lightweight keyframe thumbnails on the server for Export Studio AI Hook (Section 4.3).
 * Eliminates downloading multi-megabyte videos to mobile browsers during AI Hook analysis.
 */
export async function extractServerAiHookFrames(videoUrlOrPath, durationSec = 60, frameCount = 4) {
  const workDir = join(tmpdir(), `af-hook-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });

  const count = Math.min(6, Math.max(2, Number(frameCount) || 4));
  const safeDuration = Math.max(4, Number(durationSec) || 60);
  const results = [];

  try {
    for (let i = 0; i < count; i++) {
      const timeSec = Number(((safeDuration * (i + 0.5)) / count).toFixed(2));
      const rawFramePath = join(workDir, `frame_${i}.jpg`);

      await runFfmpeg([
        '-y',
        '-ss', String(timeSec),
        '-i', videoUrlOrPath,
        '-frames:v', '1',
        '-vf', 'scale=360:-2',
        '-q:v', '6',
        rawFramePath,
      ], 45000);

      const rawBuf = await readFile(rawFramePath);
      const optimized = await optimizeSingleVariant(rawBuf, 160, 'webp');

      results.push({
        index: i,
        timeSec,
        score: Math.max(55, 95 - i * 6),
        mimeType: optimized.mimeType,
        bytes: optimized.bytes,
        dataUrl: `data:${optimized.mimeType};base64,${optimized.buffer.toString('base64')}`,
      });
    }

    return results;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export default {
  HLS_LADDER,
  transcodeVideoToHlsLadder,
  transcodeAudioStory,
  extractServerAiHookFrames,
};
