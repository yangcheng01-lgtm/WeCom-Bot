# 企业微信智能机器人长连接 ↔ Codex CLI

这是一个本地长连接桥接脚本：企业微信智能机器人收到群聊 @ 后，调用 Codex CLI 处理，再把结果回到企微。

## 快速开始

1. 复制配置：

```powershell
Copy-Item .env.example .env
```

2. 填入机器人凭证：

```env
WE_COM_BOT_ID=你的机器人ID
WE_COM_BOT_SECRET=你的机器人Secret
WE_COM_WS_URL=
CODEX_CLI=codex
CODEX_MODEL=
WE_COM_DEFAULT_CHAT_ID=
```

3. 安装依赖并启动：

```powershell
npm install
node bot.js
```

看到“认证成功”后，在企业微信群里 @ 机器人即可。

## 当前稳定能力

- 支持企业微信智能机器人长连接。
- 支持群聊 @ 文本消息转发给 Codex CLI。
- 支持 `ping` 秒回：`收到，长连接正常。`
- 去掉企微 Markdown 中无法渲染的 `<@userid>` 字面量。
- 支持企业微信文档链接自动转模板卡片。

## 注意事项

- `.env` 不要提交到 GitHub。
- 同一个 Bot ID 通常只能保持一条有效长连接。
- 机器人默认不能读取完整群历史，只能处理推送给它的消息。
