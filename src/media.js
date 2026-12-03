import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import webp from 'node-webpmux';

const execFileAsync = promisify(execFile);

/**
 * Inyecta metadatos EXIF estándar de WhatsApp (nombre de pack y autor)
 */
async function addExif(webpBuffer, packName = 'Sound Stickers', author = 'Bot') {
  const img = new webp.Image();
  await img.load(webpBuffer);

  const json = {
    'sticker-pack-id': crypto.randomUUID(),
    'sticker-pack-name': packName,
    'sticker-pack-publisher': author,
    emojis: ['🔊']
  };

  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const jsonBuff = Buffer.from(JSON.stringify(json), 'utf-8');
  const exif = Buffer.concat([exifAttr, jsonBuff]);
  exif.writeUIntLE(jsonBuff.length, 14, 4);

  img.exif = exif;
  return await img.save(null);
}

/**
 * Convierte imagen o video a WebP 512x512 y, si se solicita, extrae el audio en Ogg/Opus
 */
export async function processStickerMedia(inputBuffer, { isVideo = false, withAudio = false } = {}) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('El buffer de entrada está vacío o no es válido.');
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-stk-'));
  const ext = isVideo ? 'mp4' : 'jpg';
  const inputPath = path.join(tmpDir, `input.${ext}`);
  const webpPath = path.join(tmpDir, 'output.webp');
  const opusPath = path.join(tmpDir, 'output.ogg');

  try {
    await fs.writeFile(inputPath, inputBuffer);
    console.log(`[media] Archivo temporal guardado (${inputBuffer.length} bytes) como ${ext}`);

    // 1. Generar WebP 512x512
    const vfScale =
      'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';

    const webpArgs = isVideo
      ? [
          '-y',
          '-i', inputPath,
          '-t', '10',
          '-vf', `${vfScale},fps=15`,
          '-vcodec', 'libwebp',
          '-lossless', '0',
          '-compression_level', '6',
          '-q:v', '50',
          '-loop', '0',
          '-preset', 'default',
          '-an',
          webpPath
        ]
      : [
          '-y',
          '-i', inputPath,
          '-vf', vfScale,
          '-vcodec', 'libwebp',
          '-lossless', '0',
          '-q:v', '75',
          webpPath
        ];

    try {
      await execFileAsync('ffmpeg', webpArgs);
    } catch (err) {
      console.error('[media] Error ejecutando FFmpeg para WebP:', err.stderr || err.message);
      throw err;
    }

    const rawWebp = await fs.readFile(webpPath);
    if (!rawWebp.length) {
      throw new Error('FFmpeg generó un WebP vacío.');
    }

    const finalWebp = await addExif(rawWebp);
    console.log(`[media] WebP listo (${finalWebp.length} bytes)`);

    // 2. Si se pidió !ss y es video, extraer audio en Ogg/Opus (48kHz mono, máx 10s)
    let audioBuffer = null;
    let durationSeconds = 0;

    if (withAudio && isVideo) {
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-i', inputPath,
          '-t', '10',
          '-vn',
          '-acodec', 'libopus',
          '-ar', '48000',
          '-ac', '1',
          '-b:a', '48k',
          opusPath
        ]);

        audioBuffer = await fs.readFile(opusPath);
        if (audioBuffer.length > 0) {
          durationSeconds = Math.max(1, Math.min(10, Math.round(audioBuffer.length / 6000)));
          console.log(`[media] Audio Ogg/Opus listo (${audioBuffer.length} bytes, ~${durationSeconds}s)`);
        } else {
          audioBuffer = null;
        }
      } catch (err) {
        console.warn('[media] No se pudo extraer pista de audio del video:', err.stderr || err.message);
        audioBuffer = null;
      }
    }

    return { webpBuffer: finalWebp, audioBuffer, durationSeconds };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}