import crypto from "node:crypto";

import type {
  GetUpdatesReq,
  GetUpdatesResp,
  SendMessageReq,
  GetUploadUrlReq,
  GetUploadUrlResp,
  GetConfigResp,
  QRCodeResponse,
  QRStatusResponse,
  BaseInfo,
} from "./types.js";

// ── Constants ──

export const DEFAULT_BASE_URL = "https://ilinkai.weixin.qq.com";
const FIXED_QR_BASE_URL = "https://ilinkai.weixin.qq.com";
const CHANNEL_VERSION = "0.1.0";
const ILINK_APP_ID = "bot";
const LONG_POLL_TIMEOUT = 35_000;
const API_TIMEOUT = 15_000;
const CONFIG_TIMEOUT = 10_000;

// ── Helpers ──

function buildClientVersion(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

function randomWechatUin(): string {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

function buildBaseInfo(botAgent?: string): BaseInfo {
  return {
    channel_version: CHANNEL_VERSION,
    bot_agent: botAgent ?? "Claude-WeChat/0.1.0",
  };
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function getCommonHeaders(): Record<string, string> {
  return {
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(buildClientVersion(CHANNEL_VERSION)),
  };
}

function getPostHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin(),
    ...getCommonHeaders(),
  };
  if (token?.trim()) {
    headers["Authorization"] = `Bearer ${token.trim()}`;
  }
  return headers;
}

async function post<T>(
  baseUrl: string,
  endpoint: string,
  body: unknown,
  token?: string,
  timeoutMs = API_TIMEOUT,
): Promise<T> {
  const url = new URL(endpoint, ensureTrailingSlash(baseUrl));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      method: "POST",
      headers: getPostHeaders(token),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`${endpoint} ${res.status}: ${raw.slice(0, 200)}`);
    }
    return JSON.parse(raw) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function get<T>(
  baseUrl: string,
  endpoint: string,
  timeoutMs = API_TIMEOUT,
): Promise<T> {
  const url = new URL(endpoint, ensureTrailingSlash(baseUrl));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      method: "GET",
      headers: { ...getCommonHeaders() },
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`${endpoint} ${res.status}: ${raw.slice(0, 200)}`);
    }
    return JSON.parse(raw) as T;
  } finally {
    clearTimeout(timer);
  }
}

// ── QR Login API ──

/** Step 1: fetch a QR code URL for scanning */
export async function fetchQRCode(
  botType = "3",
  localTokenList: string[] = [],
): Promise<QRCodeResponse> {
  return post<QRCodeResponse>(
    FIXED_QR_BASE_URL,
    `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(botType)}`,
    { local_token_list: localTokenList },
  );
}

/** Step 2: long-poll QR code scanning status */
export async function pollQRStatus(
  qrcode: string,
  verifyCode?: string,
): Promise<QRStatusResponse> {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  if (verifyCode) {
    endpoint += `&verify_code=${encodeURIComponent(verifyCode)}`;
  }
  // Use a longer timeout for long-poll requests
  return get<QRStatusResponse>(FIXED_QR_BASE_URL, endpoint, 40_000);
}

// ── Message API ──

/** Long-poll for new messages */
export async function getUpdates(
  params: GetUpdatesReq & {
    baseUrl: string;
    token: string;
    abortSignal?: AbortSignal;
  },
): Promise<GetUpdatesResp> {
  const base = ensureTrailingSlash(params.baseUrl);
  const url = new URL("ilink/bot/getupdates", base);
  const headers = getPostHeaders(params.token);
  const body = JSON.stringify({
    get_updates_buf: params.get_updates_buf ?? "",
    base_info: buildBaseInfo(),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LONG_POLL_TIMEOUT);

  const onAbort = () => controller.abort();
  params.abortSignal?.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await fetch(url.toString(), {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`getUpdates ${res.status}: ${raw.slice(0, 200)}`);
    }
    return JSON.parse(raw) as GetUpdatesResp;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      if (params.abortSignal?.aborted) {
        return { ret: 0, msgs: [], get_updates_buf: params.get_updates_buf };
      }
      return { ret: 0, msgs: [], get_updates_buf: params.get_updates_buf };
    }
    throw err;
  } finally {
    clearTimeout(timer);
    params.abortSignal?.removeEventListener("abort", onAbort);
  }
}

/** Send a message downstream */
export async function sendMessage(
  baseUrl: string,
  token: string,
  body: SendMessageReq,
): Promise<{ ret?: number; errmsg?: string }> {
  const base = ensureTrailingSlash(baseUrl);
  const url = new URL("ilink/bot/sendmessage", base);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT);

  const fullBody = { ...body, base_info: buildBaseInfo() };

  try {
    const res = await fetch(url.toString(), {
      method: "POST",
      headers: getPostHeaders(token),
      body: JSON.stringify(fullBody),
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(`sendMessage ${res.status}: ${raw.slice(0, 200)}`);
    }
    // Parse response to check for API-level errors
    try {
      const parsed = JSON.parse(raw) as { ret?: number; errcode?: number; errmsg?: string };
      if ((parsed.ret !== undefined && parsed.ret !== 0) || (parsed.errcode !== undefined && parsed.errcode !== 0)) {
        throw new Error(`sendMessage failed: ret=${parsed.ret} errcode=${parsed.errcode} errmsg=${parsed.errmsg ?? ""}`);
      }
      return parsed;
    } catch (e) {
      if (e instanceof SyntaxError) {
        // Response wasn't JSON — just means no error payload
        return {};
      }
      throw e;
    }
  } finally {
    clearTimeout(timer);
  }
}

// ── Media / Config API ──

/** Get CDN upload URL for media */
export async function getUploadUrl(
  baseUrl: string,
  token: string,
  params: GetUploadUrlReq,
): Promise<GetUploadUrlResp> {
  return post<GetUploadUrlResp>(
    baseUrl,
    "ilink/bot/getuploadurl",
    { ...params, base_info: buildBaseInfo() },
    token,
  );
}

/** Get config (typing ticket etc.) */
export async function getConfig(
  baseUrl: string,
  token: string,
  ilinkUserId: string,
  contextToken?: string,
): Promise<GetConfigResp> {
  return post<GetConfigResp>(
    baseUrl,
    "ilink/bot/getconfig",
    { ilink_user_id: ilinkUserId, context_token: contextToken, base_info: buildBaseInfo() },
    token,
    CONFIG_TIMEOUT,
  );
}

/** Send typing indicator */
export async function sendTyping(
  baseUrl: string,
  token: string,
  ilinkUserId: string,
  typingTicket: string,
  status: number,
): Promise<void> {
  await post(baseUrl, "ilink/bot/sendtyping", {
    ilink_user_id: ilinkUserId,
    typing_ticket: typingTicket,
    status,
    base_info: buildBaseInfo(),
  }, token, CONFIG_TIMEOUT);
}

/** Notify start (optionally) */
export async function notifyStart(
  baseUrl: string,
  token: string,
): Promise<void> {
  try {
    await post(baseUrl, "ilink/bot/msg/notifystart", { base_info: buildBaseInfo() }, token, CONFIG_TIMEOUT);
  } catch {
    // non-critical
  }
}

/** Notify stop (optionally) */
export async function notifyStop(
  baseUrl: string,
  token: string,
): Promise<void> {
  try {
    await post(baseUrl, "ilink/bot/msg/notifystop", { base_info: buildBaseInfo() }, token, CONFIG_TIMEOUT);
  } catch {
    // non-critical
  }
}
