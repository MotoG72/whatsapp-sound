import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  proto
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { Sticker, StickerTypes } from 'wa-sticker-formatter';
import { sendSoundSticker, installSoundStickerCodec } from 'wa-sound-sticker';

installSoundStickerCodec(proto);

const execFileAsync = promisify(execFile);
const TMP_DIR = './tmp';
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

const logger = pino({ level: 'info' });
const processedIds = new Set();

function markProcessed(id) {
  if (!id) return false;
  if (processedIds.has(id)) return true;
  processedIds.add(id);
  if (processedIds.size > 2000) {
    const first = processedIds.values().next().value;
    processedIds.delete(first);
  }
  return false;
}

function unwrapMessageContent(m) {
  let curr = m;
  while (curr) {
    if (curr.ephemeralMessage?.message) {
      curr = curr.ephemeralMessage.message;
    } else if (curr.viewOnceMessage?.message) {
      curr = curr.viewOnceMessage.message;
    } else if (curr.viewOnceMessageV2?.message) {
      curr = curr.viewOnceMessageV2.message;
    } else if (curr.viewOnceMessageV2Extension?.message) {
      curr = curr.viewOnceMessageV2Extension.message;
    } else if (curr.documentWithCaptionMessage?.message) {
      curr = curr.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }
  return curr;
}

function getCommandText(msg) {
  const m = unwrapMessageContent(msg.message);
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  ).trim();
}

function extractTargetMedia(msg) {
  const m = unwrapMessageContent(msg.message);
  if (!m) return null;

  if (m.imageMessage) {
    return {
      type: 'image',
      mediaMsg: m.imageMessage,
      message: { ...msg, message: m }
    };
  }
  if (m.videoMessage) {
    return {
      type: 'video',
      mediaMsg: m.videoMessage,
      message: { ...msg, message: m }
    };
  }

  const contextInfo = m.extendedTextMessage?.contextInfo;
  const quoted = unwrapMessageContent(contextInfo?.quotedMessage);

  if (quoted) {
    const quotedWrapper = {
      key: {
        remoteJid: msg.key.remoteJid,
        id: contextInfo.stanzaId,
        participant: contextInfo.participant,
        fromMe: false
      },
      message: quoted
    };

    if (quoted.imageMessage) {
      return {
        type: 'image',
        mediaMsg: quoted.imageMessage,
        message: quotedWrapper
      };
    }
    if (quoted.videoMessage) {
      return {
        type: 'video',
        mediaMsg: quoted.videoMessage,
        message: quotedWrapper
      };
    }
  }

  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getExpectedFileLength(mediaMsg) {
  const rawLen = mediaMsg?.fileLength;
  if (!rawLen) return 0;
  if (typeof rawLen === 'number') return rawLen;
  if (typeof rawLen === 'bigint') return Number(rawLen);
  if (typeof rawLen === 'object' && typeof rawLen.low === 'number') {
    return rawLen.low >>> 0;
  }
  const parsed = Number(rawLen);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function downloadMediaCompletely(sock, target, maxAttempts = 3) {
  const expectedLength = getExpectedFileLength(target.mediaMsg);
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const buffer = await downloadMediaMessage(
        target.message,
        'buffer',
        {},
        {
          logger,
          reuploadRequest: sock.updateMediaMessage
        }
      );

      if (!Buffer.isBuffer(buffer) || buffer.length < 1024) {
        throw new Error(
          `Descarga incompleta o vacía (${buffer ? buffer.length : 0} bytes).`
        );
      }

      if (expectedLength > 0 && buffer.length < expectedLength * 0.95) {
        throw new Error(
          `Video truncado: se descargaron ${buffer.length} bytes de ${expectedLength} esperados.`
        );
      }

      return buffer;
    } catch (err) {
      lastError = err;
      logger.warn(
        { attempt, maxAttempts, err: err?.message },
        'Fallo al descargar multimedia, reintentando...'
      );
      if (attempt < maxAttempts) {
        await sleep(800 * attempt);
      }
    }
  }

  throw new Error(
    `No se pudo descargar el archivo completo tras ${maxAttempts} intentos: ${lastError?.message || 'error desconocido'}`
  );
}

async function normalizeVideoForSoundSticker(inputPath, outputPath) {
  const baseArgs = [
    '-y',
    '-i',
    inputPath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '28',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    '-vf',
    'scale=480:-2'
  ];

  try {
    await execFileAsync('ffmpeg', [
      ...baseArgs,
      '-c:a',
      'libopus',
      '-b:a',
      '64k',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-application',
      'audio',
      '-movflags',
      '+faststart',
      outputPath
    ]);
  } catch {
    await execFileAsync('ffmpeg', [
      ...baseArgs,
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-movflags',
      '+faststart',
      outputPath
    ]);
  }

  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error('FFmpeg no generó un archivo de salida válido.');
  }
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (_) {}
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: ['Bot Stiker', 'Chrome', '1.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('\nEscaneá este código QR con tu WhatsApp:\n');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Conexión cerrada. Reconectando:', shouldReconnect);
      if (shouldReconnect) startBot();
    } else if (connection === 'open') {
      console.log('✅ Bot conectado. Comandos activos: !jk y !jkiker');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message || !msg.key?.remoteJid) continue;

      const text = getCommandText(msg).toLowerCase();
      const command = text.split(/\s+/)[0];

      if (command !== '!jk' && command !== '!jkiker') continue;
      if (markProcessed(msg.key.id)) continue;

      const remoteJid = msg.key.remoteJid;
      const target = extractTargetMedia(msg);

      if (!target) {
        await sock.sendMessage(
          remoteJid,
          {
            text:
              command === '!jkiker'
                ? '⚠️ Enviá o respondé a un *video* con *!jkiker* para crear un sticker con sonido.'
                : '⚠️ Enviá o respondé a una *imagen o video* con *!jk* para crear un sticker.'
          },
          { quoted: msg }
        );
        continue;
      }

      const isVideo = target.type === 'video';
      let rawTmp = null;
      let cleanTmp = null;

      try {
        await sock.sendMessage(remoteJid, { react: { text: '⏳', key: msg.key } });

        const buffer = await downloadMediaCompletely(sock, target, 3);

        if (command === '!jk') {
          const sticker = new Sticker(buffer, {
            pack: 'J.kiker',
            author: 'Bot',
            type: StickerTypes.FULL,
            quality: 60
          });
          await sock.sendMessage(remoteJid, await sticker.toMessage(), { quoted: msg });
        } else if (command === '!jkiker') {
          if (!isVideo) {
            await sock.sendMessage(
              remoteJid,
              { text: '⚠️ *!jkiker* funciona con *videos* (usá *!jk* para imágenes).' },
              { quoted: msg }
            );
            await sock.sendMessage(remoteJid, { react: { text: '❌', key: msg.key } });
            continue;
          }

          const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          rawTmp = path.join(TMP_DIR, `raw_${stamp}.mp4`);
          cleanTmp = path.join(TMP_DIR, `clean_${stamp}.mp4`);

          fs.writeFileSync(rawTmp, buffer);
          await normalizeVideoForSoundSticker(rawTmp, cleanTmp);

          await sendSoundSticker(sock, remoteJid, {
            filePath: cleanTmp,
            packName: 'J.kiker',
            publisher: 'Bot',
            emojis: ['🔊'],
            fit: 'cover',
            useVideoAudio: true
          });
        }

        await sock.sendMessage(remoteJid, { react: { text: '✅', key: msg.key } });
      } catch (err) {
        console.error('Error procesando sticker:', err);
        await sock.sendMessage(
          remoteJid,
          { text: `❌ Error al generar el sticker: ${err.message}` },
          { quoted: msg }
        );
        await sock.sendMessage(remoteJid, { react: { text: '❌', key: msg.key } });
      } finally {
        safeUnlink(rawTmp);
        safeUnlink(cleanTmp);
      }
    }
  });
}

startBot();