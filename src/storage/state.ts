import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import type { WeixinAccountData } from "../api/types.js";

// ── State directories ──

function getStateDir(): string {
  const dir = process.env.CLAUDE_WECHAT_DIR
    ? path.resolve(process.env.CLAUDE_WECHAT_DIR)
    : path.join(os.homedir(), ".claude-wechat");
  return dir;
}

function getAccountsDir(): string {
  const dir = path.join(getStateDir(), "accounts");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getSyncBufPath(accountId: string): string {
  return path.join(getAccountsDir(), `${accountId}.sync.json`);
}

function getContextTokensPath(accountId: string): string {
  return path.join(getAccountsDir(), `${accountId}.context-tokens.json`);
}

function getAccountPath(accountId: string): string {
  return path.join(getAccountsDir(), `${accountId}.json`);
}

function getAccountsIndexPath(): string {
  return path.join(getStateDir(), "accounts.json");
}

// ── Account index ──

export function listAccountIds(): string[] {
  const p = getAccountsIndexPath();
  try {
    if (!fs.existsSync(p)) return [];
    const raw = fs.readFileSync(p, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function registerAccountId(accountId: string): void {
  const existing = listAccountIds();
  if (existing.includes(accountId)) return;
  fs.writeFileSync(getAccountsIndexPath(), JSON.stringify([...existing, accountId], null, 2));
}

// ── Account data (token, baseUrl) ──

export function loadAccount(accountId: string): WeixinAccountData | null {
  const p = getAccountPath(accountId);
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf-8")) as WeixinAccountData;
  } catch {
    return null;
  }
}

export function saveAccount(accountId: string, data: WeixinAccountData): void {
  fs.mkdirSync(path.dirname(getAccountPath(accountId)), { recursive: true });
  fs.writeFileSync(getAccountPath(accountId), JSON.stringify(data, null, 2), { mode: 0o600 });
}

// ── Sync buffer (getUpdates cursor) ──

export function loadSyncBuf(accountId: string): string | null {
  const p = getSyncBufPath(accountId);
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, "utf-8"))?.buf ?? null;
  } catch {
    return null;
  }
}

export function saveSyncBuf(accountId: string, buf: string): void {
  fs.mkdirSync(path.dirname(getSyncBufPath(accountId)), { recursive: true });
  fs.writeFileSync(getSyncBufPath(accountId), JSON.stringify({ buf }));
}

// ── Context tokens (for replying in the right session) ──

const contextTokenStore = new Map<string, string>();

export function setContextToken(accountId: string, userId: string, token: string): void {
  contextTokenStore.set(`${accountId}:${userId}`, token);
  // persist
  const file = getContextTokensPath(accountId);
  const tokens: Record<string, string> = {};
  for (const [k, v] of contextTokenStore) {
    if (k.startsWith(`${accountId}:`)) {
      tokens[k.slice(accountId.length + 1)] = v;
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(tokens));
}

export function getContextToken(accountId: string, userId: string): string | undefined {
  return contextTokenStore.get(`${accountId}:${userId}`);
}

export function restoreContextTokens(accountId: string): void {
  const file = getContextTokensPath(accountId);
  try {
    if (!fs.existsSync(file)) return;
    const tokens = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, string>;
    for (const [userId, token] of Object.entries(tokens)) {
      if (token) contextTokenStore.set(`${accountId}:${userId}`, token);
    }
  } catch { /* ignore */ }
}
