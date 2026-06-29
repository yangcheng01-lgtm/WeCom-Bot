const fs = require('fs');
const path = require('path');
require('dotenv').config();
const AiBot = require('@wecom/aibot-node-sdk');

const BOT_ID = process.env.WE_COM_BOT_ID;
const BOT_SECRET = process.env.WE_COM_BOT_SECRET;
const WS_URL = process.env.WE_COM_WS_URL || undefined;
let argv = process.argv.slice(2);
let chatid = argv[0] || process.env.WE_COM_DEFAULT_CHAT_ID;
let contentArgs = argv.slice(1);
if (!argv[0] && process.env.WE_COM_DEFAULT_CHAT_ID) {
  chatid = process.env.WE_COM_DEFAULT_CHAT_ID;
  contentArgs = argv;
}
if (argv[0] === '' && process.env.WE_COM_DEFAULT_CHAT_ID) {
  chatid = process.env.WE_COM_DEFAULT_CHAT_ID;
  contentArgs = argv.slice(1);
}

function stripUnsupportedAtMentions(text) {
  return String(text || '').replace(/<@[^>]+>\s*/g, '').trim();
}
function extractFirstUrl(text) {
  const m = String(text || '').match(/https?:\/\/\S+/);
  return m ? m[0].replace(/[，。；;、)）\]]+$/g, '') : '';
}
function titleFromText(text, url) {
  const lines = stripUnsupportedAtMentions(text).replace(url || '', '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const line = lines.find(s => /文档|智能表格|链接|上传|创建|已完成|SOP/.test(s)) || lines[0] || '文档已就绪';
  return line.replace(/^[-*#\s]+/, '').replace(/[:：]\s*$/, '').slice(0, 26);
}
function cardFromContent(content) {
  const url = extractFirstUrl(content);
  if (!url || !/doc\.weixin\.qq\.com/.test(url)) return null;
  const clean = stripUnsupportedAtMentions(content);
  return {
    msgtype: 'template_card',
    template_card: {
      card_type: 'text_notice',
      source: { desc: '文档助手', desc_color: 0 },
      main_title: { title: titleFromText(clean, url), desc: '已上传到企业微信文档' },
      sub_title_text: clean.replace(url, '').replace(/\n{3,}/g, '\n\n').slice(0, 112) || '点击卡片打开文档',
      horizontal_content_list: [
        { keyname: '类型', value: url.includes('/smartsheet/') ? '智能表格' : '企微文档' },
        { keyname: '操作', value: '点击打开', type: 1, url },
      ],
      jump_list: [{ type: 1, title: '打开文档', url }],
      card_action: { type: 1, url },
    },
  };
}

let content = contentArgs.join(' ') || '来自 Codex 企微长连接机器人的测试消息';
const forceMarkdown = content.startsWith('--markdown ');
if (forceMarkdown) content = content.replace(/^--markdown\s+/, '');

if (!BOT_ID || !BOT_SECRET) throw new Error('缺少 WE_COM_BOT_ID / WE_COM_BOT_SECRET');
if (!chatid) throw new Error('缺少 chatid。先在群里 @机器人一次，查看 memory.json 里的 chatid，或设置 WE_COM_DEFAULT_CHAT_ID。');

const options = { botId: BOT_ID, secret: BOT_SECRET, maxReconnectAttempts: 0 };
if (WS_URL) options.wsUrl = WS_URL;
const wsClient = new AiBot.WSClient(options);

wsClient.on('authenticated', async () => {
  try {
    const card = forceMarkdown ? null : cardFromContent(content);
    if (card) {
      await wsClient.sendMessage(chatid, card);
    } else {
      await wsClient.sendMessage(chatid, { msgtype: 'markdown', markdown: { content: stripUnsupportedAtMentions(content) } });
    }
    console.log('发送成功');
  } finally {
    wsClient.disconnect();
    setTimeout(() => process.exit(0), 500);
  }
});
wsClient.connect();
