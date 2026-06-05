import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import * as api from "../api/client.js";
import { logger } from "../util/logger.js";

// ── AES-128-ECB encryption ──

function aesEncrypt(data: Buffer, key: Buffer): Buffer {
  const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function md5(data: Buffer): string {
  return crypto.createHash("md5").update(data).digest("hex").toUpperCase();
}

// ── Upload result ──

export interface UploadedFileInfo {
  filekey: string;
  aeskey: Buffer;
  fileSize: number;
  fileSizeCiphertext: number;
  downloadEncryptedQueryParam: string;
}

const TEMP_DIR = path.join(os.tmpdir(), "claude-wechat-media");

/**
 * Upload a file to the WeChat CDN and return the info needed to send it as a message.
 *
 * Steps:
 *   1. Read the file
 *   2. Generate AES key and encrypt the content
 *   3. Call getUploadUrl for pre-signed params
 *   4. PUT encrypted content to CDN
 *   5. Return encrypted metadata for the sendMessage call
 */
export async function uploadMedia(
  filePath: string,
  toUserId: string,
  opts: { baseUrl: string; token: string },
  mediaType: number, // 1=IMAGE, 2=VIDEO, 3=FILE
): Promise<UploadedFileInfo> {
  const rawData = fs.readFileSync(filePath);
  const fileSize = rawData.length;
  const rawMd5 = md5(rawData);

  // AES-128-ECB key (16 random bytes)
  const aesKey = crypto.randomBytes(16);
  const encrypted = aesEncrypt(rawData, aesKey);
  const fileSizeCiphertext = encrypted.length;

  const fileName = path.basename(filePath);
  const ext = path.extname(fileName).toLowerCase();

  // For images, generate a thumbnail
  let thumbRawSize: number | undefined;
  let thumbRawMd5: string | undefined;
  let thumbCipherSize: number | undefined;
  let needThumb = false;

  if (mediaType === 1 /* IMAGE */) {
    // Use the first 2KB as a simple "thumbnail" for small images,
    // or resize conceptually — the protocol needs these fields
    const thumbData = rawData.slice(0, Math.min(2048, rawData.length));
    thumbRawSize = thumbData.length;
    thumbRawMd5 = md5(thumbData);
    const thumbEncrypted = aesEncrypt(thumbData, aesKey);
    thumbCipherSize = thumbEncrypted.length;
    needThumb = true;
  }

  const filekey = `${Date.now()}_${fileName}`;

  logger.info(`Requesting upload URL for ${fileName} (${fileSize} bytes -> ${fileSizeCiphertext} encrypted)`);

  const uploadResp = await api.getUploadUrl(opts.baseUrl, opts.token, {
    filekey,
    media_type: mediaType,
    to_user_id: toUserId,
    rawsize: fileSize,
    rawfilemd5: rawMd5,
    filesize: fileSizeCiphertext,
    ...(needThumb
      ? {
          thumb_rawsize: thumbRawSize,
          thumb_rawfilemd5: thumbRawMd5,
          thumb_filesize: thumbCipherSize,
        }
      : { no_need_thumb: true }),
    aeskey: aesKey.toString("base64"),
  });

  if (!uploadResp.upload_param) {
    throw new Error(`getUploadUrl failed: no upload_param returned`);
  }

  // The upload_full_url is the CDN endpoint; upload_param is a query parameter
  const uploadUrl = uploadResp.upload_full_url || `${opts.baseUrl}ilink/bot/upload`;
  const uploadFullUrl = `${uploadUrl}?${uploadResp.upload_param}`;

  logger.info(`Uploading encrypted file to CDN...`);

  // PUT the encrypted content
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(uploadFullUrl, {
      method: "PUT",
      body: encrypted as any,
      headers: { "Content-Type": "application/octet-stream" },
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "unknown");
      throw new Error(`CDN upload failed: ${res.status} ${text.slice(0, 200)}`);
    }
  } finally {
    clearTimeout(timer);
  }

  // Upload thumb if needed
  if (needThumb && uploadResp.thumb_upload_param) {
    const thumbData = rawData.slice(0, Math.min(2048, rawData.length));
    const thumbEncrypted = aesEncrypt(thumbData, aesKey);
    const thumbUrl = `${uploadUrl}?${uploadResp.thumb_upload_param}`;
    try {
      await fetch(thumbUrl, {
        method: "PUT",
        body: thumbEncrypted as any,
        headers: { "Content-Type": "application/octet-stream" },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      logger.warn(`Thumbnail upload failed (non-fatal): ${err}`);
    }
  }

  const downloadEncryptedQueryParam = uploadResp.upload_param;

  logger.info(`Upload success: filekey=${filekey}`);

  return {
    filekey,
    aeskey: aesKey,
    fileSize,
    fileSizeCiphertext,
    downloadEncryptedQueryParam,
  };
}
