import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import * as api from "../api/client.js";
import type { WeixinMessage, MessageItem } from "../api/types.js";
import { MessageItemType, MessageType, MessageState } from "../api/types.js";
import {
  setContextToken, restoreContextTokens,
  loadSyncBuf, saveSyncBuf,
} from "../storage/state.js";
import { logger } from "../util/logger.js";

// ── Config ──

export interface MonitorConfig {
  baseUrl: string;
  token: string;
  accountId: string;
}

// ── Constants ──

const BRIDGE_DIR = "/tmp/claude-0/claude-wechat";

// ── Bridge: write request file ──

function writeRequest(from: string, text: string): void {
  fs.mkdirSync(BRIDGE_DIR, { recursive: true });
  const ts = Date.now();
  const id = crypto.randomUUID().slice(0, 8);
  const request = {
    id, from, text,
    time: new Date(ts).toISOString(),
    responseFile: path.join(BRIDGE_DIR, `response-${ts}-${id}.json`),
  };
  const filePath = path.join(BRIDGE_DIR, `request-${ts}-${id}.json`);
  fs.writeFileSync(filePath, JSON.stringify(request, null, 2), "utf-8");
  fs.writeFileSync(path.join(BRIDGE_DIR, ".latest"), filePath, "utf-8");
  logger.info(`📝 Request: ${filePath}`);
}

function generateClientId(): string {
  return `claude-wechat_${crypto.randomUUID().slice(0, 8)}_${Date.now()}`;
}

function extractText(itemList: MessageItem[] | undefined): string {
  if (!itemList?.length) return "";
  for (const item of itemList) {
    if (item.type === MessageItemType.TEXT && item.text_item?.text != null) {
      return String(item.text_item.text);
    }
    if (item.type === MessageItemType.VOICE && item.voice_item?.text) {
      return `[语音] ${item.voice_item.text}`;
    }
  }
  return "";
}

// ── Process message: write request file only ──

async function processMessage(
  msg: WeixinMessage,
  creds: { baseUrl: string; token: string; accountId: string },
): Promise<void> {
  const from = msg.from_user_id;
  if (!from) return;
  if (msg.message_type !== MessageType.USER) return;

  const text = extractText(msg.item_list);
  if (!text) return;

  if (msg.context_token) {
    setContextToken(creds.accountId, from, msg.context_token);
  }

  logger.info(`📩 WeChat: "${text.slice(0, 100)}"`);

  writeRequest(from, text);

  // Send ack
  try {
    await api.sendMessage(creds.baseUrl, creds.token, {
      msg: {
        from_user_id: "", to_user_id: from, client_id: generateClientId(),
        context_token: msg.context_token,
        message_type: MessageType.BOT, message_state: MessageState.FINISH,
        item_list: [{ type: MessageItemType.TEXT, text_item: { text: "📨 消息已收到，正在处理..." } }],
      },
    });
  } catch { /* */ }
}

// ── Check and send responses ──

async function deliverResponses(
  creds: { baseUrl: string; token: string },
): Promise<void> {
  try {
    const files = fs.readdirSync(BRIDGE_DIR)
      .filter((f) => f.startsWith("response-") && f.endsWith(".json"))
      .sort();
    for (const file of files) {
      const filePath = path.join(BRIDGE_DIR, file);
      try {
        const raw = fs.readFileSync(filePath, "utf-8");
        const resp = JSON.parse(raw) as { text?: string; from?: string };
        if (resp.text && resp.from) {
          const MAX_LEN = 4000;
          let remaining = resp.text;
          let seq = 0;
          while (remaining.length > 0) {
            seq++;
            const chunk = remaining.slice(0, MAX_LEN);
            remaining = remaining.slice(MAX_LEN);
            const prefix = seq > 1 ? `(续${seq}) ` : "";
            await api.sendMessage(creds.baseUrl, creds.token, {
              msg: {
                from_user_id: "", to_user_id: resp.from!, client_id: generateClientId(),
                message_type: MessageType.BOT, message_state: MessageState.FINISH,
                item_list: [{ type: MessageItemType.TEXT, text_item: { text: prefix + chunk } }],
              },
            });
          }
          logger.info(`✅ Sent: ${file} (${resp.text.length} chars)`);
        }
        fs.unlinkSync(filePath);
      } catch (e) {
        fs.unlinkSync(filePath);
      }
    }
  } catch { /* */ }
}

// ── Main monitor loop ──

export async function startMonitor(cfg: MonitorConfig): Promise<void> {
  const { baseUrl, token, accountId } = cfg;
  logger.info(`Starting monitor: account=${accountId}`);

  restoreContextTokens(accountId);
  await api.notifyStart(baseUrl, token).catch(() => {});
  fs.mkdirSync(BRIDGE_DIR, { recursive: true });

  let getUpdatesBuf = loadSyncBuf(accountId) ?? "";
  logger.info(getUpdatesBuf ? "Resuming" : "Fresh");

  const abortController = new AbortController();
  process.on("SIGINT", () => abortController.abort());
  process.on("SIGTERM", () => abortController.abort());

  let consecutiveFails = 0;

  while (!abortController.signal.aborted) {
    try {
      const resp = await api.getUpdates({ baseUrl, token, get_updates_buf: getUpdatesBuf, abortSignal: abortController.signal });
      if ((resp.ret !== undefined && resp.ret !== 0) || (resp.errcode !== undefined && resp.errcode !== 0)) {
        if (resp.errcode === -14) { logger.error("Session expired!"); break; }
        consecutiveFails++;
        await sleep(consecutiveFails >= 3 ? 30_000 : 2_000);
        continue;
      }
      consecutiveFails = 0;
      if (resp.get_updates_buf) { saveSyncBuf(accountId, resp.get_updates_buf); getUpdatesBuf = resp.get_updates_buf; }
      if (resp.msgs?.length) {
        for (const m of resp.msgs) await processMessage(m, { baseUrl, token, accountId });
      }
      await deliverResponses({ baseUrl, token });
    } catch (err) {
      if (abortController.signal.aborted) break;
      consecutiveFails++;
      logger.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      await sleep(consecutiveFails >= 3 ? 30_000 : 2_000);
    }
  }

  await api.notifyStop(baseUrl, token).catch(() => {});
  logger.info("Monitor stopped");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
