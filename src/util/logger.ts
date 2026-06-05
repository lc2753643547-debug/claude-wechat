const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
type LogLevel = (typeof LOG_LEVELS)[number];

function getConfiguredLevel(): LogLevel {
  const env = process.env.CLAUDE_WECHAT_LOG?.toLowerCase().trim() as LogLevel | undefined;
  if (env && LOG_LEVELS.includes(env)) return env;
  return "info";
}

const THRESHOLD = LOG_LEVELS.indexOf(getConfiguredLevel());

function log(level: LogLevel, ...args: unknown[]): void {
  if (LOG_LEVELS.indexOf(level) < THRESHOLD) return;
  const ts = new Date().toISOString();
  const prefix = `[${ts}] [${level.toUpperCase()}]`;
  const fn = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  fn(prefix, ...args);
}

export const logger = {
  debug: (...args: unknown[]) => log("debug", ...args),
  info: (...args: unknown[]) => log("info", ...args),
  warn: (...args: unknown[]) => log("warn", ...args),
  error: (...args: unknown[]) => log("error", ...args),
};
