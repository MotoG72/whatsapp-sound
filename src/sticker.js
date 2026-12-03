import {
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  proto
} from '@whiskeysockets/baileys';

/**
 * Codifica un submensaje de audio Ogg/Opus al formato wire de Protobuf
 * para inyectarlo en el campo 26 de StickerMessage (Sound Sticker nativo).
 */
function buildSoundStickerUnknownFields(audioMsg, seconds) {
  // Reutilizamos AudioMessage de Baileys y le agregamos el campo de duración si hace falta,
  // envuelto como campo length-delimited #26 (tag = (26 << 3) | 2 = 210 = 0xD2 0x01)
  const audioPayload = proto.Message.AudioMessage.encode({
    url: audioMsg.url,
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: audioMsg.fileSha256,
    fileLength: audioMsg.fileLength,
    seconds: seconds || audioMsg.seconds || 3,
    ptt: false,
    mediaKey: audioMsg.mediaKey,
    fileEncSha256: audioMsg.fileEncSha256,
    directPath: audioMsg.directPath,
    mediaKeyTimestamp: audioMsg.mediaKeyTimestamp
  }).finish();

  // Varint tag para field 26, wire type 2 -> 0xD2, 0x01
  const tag = Buffer.from([0xd2, 0x01]);

  // Varint de longitud del payload
  const lenBytes = [];
  let len = audioPayload.length;
  while (len > 0x7f) {
    lenBytes.push((len & 0x7f) | 0x80);
    len >>>= 7;
  }
  lenBytes.push(len);

  return Buffer.concat([tag, Buffer.from(lenBytes), audioPayload]);
}

/**
 * Envía un sticker común (!s) o un Sound Sticker nativo (!ss)
 */
export async function sendCustomSticker(sock, jid, quotedMsg, { webpBuffer, audioBuffer, durationSeconds, isAnimated }) {
  // Caso 1: Sticker común (!s)
  if (!audioBuffer) {
    return await sock.sendMessage(
      jid,
      { sticker: webpBuffer },
      { quoted: quotedMsg }
    );
  }

  // Caso 2: Sound Sticker (!ss) -> subir WebP y Ogg/Opus por separado
  const [stickerUpload, audioUpload] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: webpBuffer },
      { upload: sock.waUploadToServer }
    ),
    prepareWAMessageMedia(
      { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus' },
      { upload: sock.waUploadToServer }
    )
  ]);

  const stickerMessage = stickerUpload.stickerMessage;
  stickerMessage.isAnimated = Boolean(isAnimated);

  // Inyectar el campo 26 (submensaje de audio) dentro del StickerMessage
  const extraBytes = buildSoundStickerUnknownFields(
    audioUpload.audioMessage,
    durationSeconds
  );

  // Decodificamos con los bytes desconocidos adjuntos para que protobufjs los preserve al serializar
  const rawStickerBytes = Buffer.concat([
    proto.Message.StickerMessage.encode(stickerMessage).finish(),
    extraBytes
  ]);
  const patchedStickerMessage = proto.Message.StickerMessage.decode(rawStickerBytes);

  const fullMessage = generateWAMessageFromContent(
    jid,
    { stickerMessage: patchedStickerMessage },
    { userJid: sock.user.id, quoted: quotedMsg }
  );

  await sock.relayMessage(jid, fullMessage.message, {
    messageId: fullMessage.key.id
  });

  return fullMessage;
}