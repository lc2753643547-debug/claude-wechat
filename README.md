# Claude-WeChat

通过微信消息远程控制本机 Claude Code 执行任务。

## 原理

利用腾讯微信 iLink 协议（OpenClaw Weixin）的 HTTP API，实现微信消息 ↔ 本地 Claude Code 的双向通信。

```
你发微信 → 监听器接收 → 写文件桥 → 当前 Claude Code 会话执行 → 回复发回微信
```

## 功能

- ✅ 微信扫码登录（无需 Hook/逆向）
- ✅ 双向消息收发
- ✅ 文件桥模式：微信消息由当前 Claude Code 会话处理
- ✅ 自动重连（监听器崩溃后自动重启）
- ✅ 支持多账号

## 快速开始

### 1. 安装

```bash
git clone <your-repo-url>
cd claude-wechat
npm install
npx tsc
```

### 2. 运行

```bash
# 首次运行会自动引导扫码登录
node dist/index.js
```

用手机微信扫描终端显示的二维码即可完成登录。

### 3. 使用

登录后，通过微信发送消息给该微信号，Claude Code 会自动执行并回复结果。

## 命令

| 命令 | 说明 |
|------|------|
| `node dist/index.js` | 启动（首次自动引导登录） |
| `node dist/index.js --relogin` | 重新扫码登录 |
| `node dist/index.js --login-only` | 仅登录，不启动监听 |

## 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `CLAUDE_WECHAT_LOG` | 日志级别: debug/info/warn/error | info |
| `CLAUDE_WECHAT_DIR` | 数据目录 | ~/.claude-wechat |

## 项目结构

```
src/
├── index.ts          # 入口
├── api/
│   ├── client.ts     # 微信 iLink HTTP API 客户端
│   └── types.ts      # 协议类型定义
├── auth/
│   └── login.ts      # 微信扫码登录
├── bot/
│   └── monitor.ts    # 消息监听循环（文件桥模式）
├── media/
│   └── upload.ts     # CDN 媒体上传
├── storage/
│   └── state.ts      # 凭据/状态持久化
└── util/
    └── logger.ts     # 日志
```

## 协议

基于腾讯 [OpenClaw Weixin](https://www.npmjs.com/package/@tencent-weixin/openclaw-weixin) 的 iLink HTTP API，无需 Hook 或逆向工程。

## 许可证

MIT
