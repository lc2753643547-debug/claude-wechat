#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

import { login } from "./auth/login.js";
import { listAccountIds, loadAccount } from "./storage/state.js";
import { startMonitor, type MonitorConfig } from "./bot/monitor.js";
import { logger } from "./util/logger.js";

// ── Config ──

interface AppConfig {
  /** Working directory for Claude Code */
  workDir?: string;
  /** Default account ID */
  defaultAccountId?: string;
}

function loadConfig(): AppConfig {
  const configPath = process.env.CLAUDE_WECHAT_CONFIG
    ? path.resolve(process.env.CLAUDE_WECHAT_CONFIG)
    : path.join(process.env.HOME || process.env.USERPROFILE || ".", ".claude-wechat", "config.json");
  try {
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, "utf-8")) as AppConfig;
    }
  } catch (err) {
    logger.warn(`Failed to load config: ${err}`);
  }
  return {};
}

function printHelp(): void {
  console.log(`
Claude-WeChat — 微信遥控 Claude Code

用法:
  node dist/index.js [options]

选项:
  --login-only     仅扫码登录
  --relogin        重新登录
  --help           显示帮助

环境变量:
  CLAUDE_WECHAT_LOG    日志级别: debug | info | warn | error
  CLAUDE_WECHAT_DIR    数据目录（默认 ~/.claude-wechat）
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) { printHelp(); return; }

  const config = loadConfig();

  let accountIds = listAccountIds();
  if (accountIds.length === 0 || args.includes("--relogin")) {
    console.log("需要扫码登录微信账号。");
    const result = await login();
    accountIds = [result.accountId];
  }

  if (args.includes("--login-only")) {
    console.log("登录完成。");
    return;
  }

  const targetId = config.defaultAccountId || accountIds[0];
  const account = loadAccount(targetId);
  if (!account?.token) {
    throw new Error(`账号 ${targetId} 未登录。运行 --relogin 重新登录。`);
  }

  // Global error handlers
  process.on("uncaughtException", (err) => {
    logger.error(`Uncaught: ${err.message}`);
  });
  process.on("unhandledRejection", (reason) => {
    logger.error(`Unhandled rejection: ${String(reason)}`);
  });

  const workDir = config.workDir || process.cwd();

  console.log(`\n🤖 微信遥控 Claude Code (文件桥模式)`);
  console.log(`   账号: ${targetId}`);
  console.log(`   桥目录: /tmp/claude-0/claude-wechat/`);
  console.log(`   按 Ctrl+C 停止\n`);

  await startMonitor({
    baseUrl: account.baseUrl || "https://ilinkai.weixin.qq.com",
    token: account.token,
    accountId: targetId,
  });
}

main().catch((err) => {
  console.error(`\n❌ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
