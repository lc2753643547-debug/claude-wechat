import * as api from "../api/client.js";
import { listAccountIds, loadAccount, registerAccountId, saveAccount } from "../storage/state.js";
import { logger } from "../util/logger.js";

const QR_POLL_TIMEOUT = 480_000; // 8 min
const MAX_QR_REFRESH = 3;

// ── QR display ──

async function displayQR(qrcodeUrl: string): Promise<void> {
  try {
    const qrterm = await import("qrcode-terminal");
    qrterm.default.generate(qrcodeUrl, { small: true });
  } catch {
    // fallback: just print URL
  }
  console.log(`\n或者访问此链接扫码:\n${qrcodeUrl}\n`);
}

// ── Login flow ──

export interface LoginResult {
  accountId: string;
  token: string;
  baseUrl: string;
  userId?: string;
}

/**
 * Run the full QR login flow:
 * 1. Fetch QR code from WeChat
 * 2. Display in terminal
 * 3. Long-poll for scan/confirm
 * 4. Save credentials
 */
export async function login(): Promise<LoginResult> {
  // Collect existing tokens for dedup
  const localTokenList = listAccountIds()
    .map((id) => loadAccount(id)?.token?.trim())
    .filter(Boolean) as string[];

  logger.info("Fetching QR code from WeChat...");
  const qr = await api.fetchQRCode("3", localTokenList.slice(0, 10));
  if (!qr.qrcode_img_content) {
    throw new Error("Failed to get QR code from WeChat");
  }

  console.log("用手机微信扫描以下二维码：\n");
  await displayQR(qr.qrcode_img_content);

  const deadline = Date.now() + QR_POLL_TIMEOUT;
  let qrRefreshCount = 0;
  let currentQrcode = qr.qrcode;

  while (Date.now() < deadline) {
    try {
      const status = await api.pollQRStatus(currentQrcode);

      switch (status.status) {
        case "wait":
          process.stdout.write(".");
          break;

        case "scaned":
          console.log("\n正在验证...");
          break;

        case "confirmed": {
          if (!status.ilink_bot_id || !status.bot_token) {
            throw new Error("Login confirmed but missing bot_id or token");
          }
          const accountId = status.ilink_bot_id.replace(/@/g, "-");
          const data = {
            token: status.bot_token,
            baseUrl: status.baseurl ?? api.DEFAULT_BASE_URL,
            userId: status.ilink_user_id,
            savedAt: new Date().toISOString(),
          };
          saveAccount(accountId, data);
          registerAccountId(accountId);
          console.log("\n✅ 微信连接成功！");
          logger.info(`Login success: accountId=${accountId}`);
          return { accountId, ...data };
        }

        case "expired": {
          qrRefreshCount++;
          if (qrRefreshCount > MAX_QR_REFRESH) {
            throw new Error("QR code expired too many times, giving up");
          }
          console.log("\n⏳ 二维码已过期，正在刷新...");
          const newQR = await api.fetchQRCode("3", localTokenList.slice(0, 10));
          currentQrcode = newQR.qrcode;
          await displayQR(newQR.qrcode_img_content);
          break;
        }

        case "binded_redirect":
          console.log("\n✅ 已连接过此 Claude-WeChat，无需重复连接。");
          // Try to return the last known account
          const ids = listAccountIds();
          if (ids.length > 0) {
            const last = loadAccount(ids[ids.length - 1]);
            if (last?.token) {
              return { accountId: ids[ids.length - 1], ...last } as LoginResult;
            }
          }
          throw new Error("Already connected but no local credentials found");

        case "scaned_but_redirect":
          logger.info("Redirect received, continuing...");
          break;

        case "need_verifycode":
          console.log("\n请在手机上确认配对码。");
          break;

        case "verify_code_blocked":
          console.log("\n⛔ 多次输入错误，请稍后再试。");
          qrRefreshCount++;
          break;
      }
    } catch (err) {
      // Network error, just retry
      if (err instanceof Error && err.name === "AbortError") {
        continue;
      }
      logger.warn(`QR poll error: ${err}`);
    }

    await new Promise((r) => setTimeout(r, 1000));
  }

  throw new Error("Login timeout: no scan within 8 minutes");
}
