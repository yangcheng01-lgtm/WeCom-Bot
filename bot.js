const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
require('dotenv').config();

const AiBot = require('@wecom/aibot-node-sdk');
const { generateReqId } = require('@wecom/aibot-node-sdk');

const ROOT = __dirname;
const MEMORY_PATH = path.join(ROOT, 'memory.json');
const BOT_ID = process.env.WE_COM_BOT_ID;
const BOT_SECRET = process.env.WE_COM_BOT_SECRET;
const WS_URL = process.env.WE_COM_WS_URL || undefined;
const CODEX_CLI = process.env.CODEX_CLI || 'codex';
const CODEX_MODEL = process.env.CODEX_MODEL || '';
const TRANSCRIPT_DIR = path.join(ROOT, 'transcripts');

if (!BOT_ID || !BOT_SECRET) {
  console.error('缺少 WE_COM_BOT_ID / WE_COM_BOT_SECRET。请复制 .env.example 为 .env 后填写。');
  process.exit(1);
}

function loadMemory() {
  try { return JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8')); }
  catch { return { chats: {}, messages: [] }; }
}
function saveMemory(mem) { fs.writeFileSync(MEMORY_PATH, JSON.stringify(mem, null, 2), 'utf8'); }
function appendJsonl(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj, null, 0) + '\n', 'utf8');
}
function transcriptFileFor(body) {
  const day = new Date().toISOString().slice(0, 10);
  const id = body.chatid || body.from?.userid || 'unknown';
  return path.join(TRANSCRIPT_DIR, `${day}.${id}.jsonl`);
}
function remember(frame) {
  const mem = loadMemory();
  const body = frame.body || {};
  if (body.chatid) {
    mem.chats[body.chatid] = { chatid: body.chatid, chattype: body.chattype, lastSeen: new Date().toISOString() };
  }
  mem.messages.push({
    at: new Date().toISOString(),
    msgid: body.msgid,
    chatid: body.chatid,
    chattype: body.chattype,
    from: body.from,
    msgtype: body.msgtype,
    text: body.text?.content,
    quote: body.quote,
  });
  mem.messages = mem.messages.slice(-200);
  saveMemory(mem);
}

function buildPrompt(frame) {
  const body = frame.body || {};
  const text = body.text?.content || body.voice?.content || '';
  const quote = body.quote ? `\n\n[用户引用的消息]\n${JSON.stringify(body.quote, null, 2)}` : '';
  return `你是接在企业微信智能机器人后面的 Codex 助手。请用中文简洁回答企业微信用户。\n\n用户消息：\n${text}${quote}\n\n要求：\n- 如果用户让你总结，只总结他提供/引用给你的内容；不要假装读到了完整群历史。\n- 如果用户让你新建/读取/编辑企微文档，优先使用已配置的企业微信文档 MCP 工具。\n- 编辑已有文档时必须让用户提供文档链接或 docid；新建文档后把链接/结果告诉用户。\n- Markdown 可用，但不要太长。`;
}

function cleanUserText(text) {
  return String(text || '')
    .replace(/@cy的codex分身/g, '')
    .replace(/@程阳的文档助理/g, '')
    .replace(/^@\S+\s*/, '')
    .trim();
}

function isHealthPing(text) {
  return /^(ping|pong|hi|hello|你好|在吗|测试)$/i.test(cleanUserText(text));
}

function mentionPrefix() {
  return '';
}

function stripUnsupportedAtMentions(text) {
  return String(text || '').replace(/<@[^>]+>\s*/g, '').trim();
}

function extractFirstUrl(text) {
  const m = String(text || '').match(/https?:\/\/\S+/);
  return m ? m[0].replace(/[，。；;、)）\]]+$/g, '') : '';
}

function titleFromAnswer(answer) {
  const clean = stripUnsupportedAtMentions(answer).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const docLine = clean.find(s => /文档|智能表格|链接|上传|创建|已完成/.test(s)) || clean[0] || '处理完成';
  return docLine.replace(/^[-*#\s]+/, '').replace(/[:：]\s*https?:\/\/\S+/, '').slice(0, 26);
}

function cardFromAnswer(answer, body) {
  const url = extractFirstUrl(answer);
  if (!url || !/doc\.weixin\.qq\.com/.test(url)) return null;
  const mention = mentionPrefix(body);
  const clean = stripUnsupportedAtMentions(answer);
  return {
    card_type: 'text_notice',
    source: { desc: '文档助手', desc_color: 0 },
    main_title: {
      title: titleFromAnswer(clean),
      desc: mention ? `${mention}已为你处理完成` : '已处理完成',
    },
    sub_title_text: clean.replace(url, '').replace(/\n{3,}/g, '\n\n').slice(0, 112) || '点击卡片打开文档',
    horizontal_content_list: [
      { keyname: '类型', value: url.includes('/smartsheet/') ? '智能表格' : '企微文档' },
      { keyname: '操作', value: '点击打开', type: 1, url },
    ],
    jump_list: [{ type: 1, title: '打开文档', url }],
    card_action: { type: 1, url },
  };
}

async function replyHumanized(wsClient, frame, streamId, answer) {
  const body = frame.body || {};
  const mention = mentionPrefix(body);
  const card = cardFromAnswer(answer, body);
  if (card) {
    await wsClient.replyStreamWithCard(frame, streamId, mention ? `${mention}已处理完成，见下方卡片。` : '已处理完成，见下方卡片。', true, { templateCard: card });
    return;
  }
  await wsClient.replyStream(frame, streamId, `${mention}${stripUnsupportedAtMentions(answer)}`, true);
}

function runCodex(prompt, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'danger-full-access', '-C', ROOT, prompt];
    if (CODEX_MODEL) args.splice(1, 0, '-m', CODEX_MODEL);
    const child = spawn(CODEX_CLI, args, { cwd: ROOT, windowsHide: true, shell: false });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolve('Codex 处理超时了，请稍后再试。');
    }, timeoutMs);
    child.stdout.on('data', d => { out += d.toString(); });
    child.stderr.on('data', d => { err += d.toString(); });
    child.on('close', code => {
      clearTimeout(timer);
      const text = (out || err || '').trim();
      if (!text) return resolve(`Codex 没有返回内容。退出码：${code}`);
      const lines = text.split(/\r?\n/).filter(Boolean);
      resolve(lines.slice(-80).join('\n').slice(0, 6000));
    });
    child.on('error', e => {
      clearTimeout(timer);
      resolve(`调用 Codex CLI 失败：${e.message}`);
    });
  });
}

const clientOptions = {
  botId: BOT_ID,
  secret: BOT_SECRET,
  maxReconnectAttempts: -1,
  logger: {
    debug: () => {},
    info: (...args) => console.log('[info]', ...args),
    warn: (...args) => console.warn('[warn]', ...args),
    error: (...args) => console.error('[error]', ...args),
  },
};
if (WS_URL) clientOptions.wsUrl = WS_URL;

const wsClient = new AiBot.WSClient(clientOptions);

wsClient.on('connected', () => console.log('已连接企业微信长连接，正在认证...'));
wsClient.on('authenticated', () => console.log('认证成功。现在可以在企微群/单聊里 @机器人 测试。'));
wsClient.on('disconnected', reason => console.log('连接断开：', reason));
wsClient.on('reconnecting', attempt => console.log('正在重连，第', attempt, '次'));
wsClient.on('error', err => console.error('WS错误：', err));

wsClient.on('message.text', async (frame) => {
  remember(frame);
  const body = frame.body || {};
  const content = body.text?.content || '';
  console.log('收到文本：', { chatid: body.chatid, chattype: body.chattype, from: body.from, content });
  appendJsonl(transcriptFileFor(body), { type: 'user', at: new Date().toISOString(), chatid: body.chatid, chattype: body.chattype, from: body.from, msgid: body.msgid, content, quote: body.quote });

  const streamId = generateReqId('codex');
  try {
    if (isHealthPing(content)) {
      await wsClient.replyStream(frame, streamId, '收到，长连接正常。', true);
      appendJsonl(transcriptFileFor(body), { type: 'assistant', mode: 'health', at: new Date().toISOString(), chatid: body.chatid, replyTo: body.msgid, model: CODEX_MODEL || 'config-default', content: '收到，长连接正常。' });
      return;
    }

    await wsClient.replyStream(frame, streamId, `${mentionPrefix(body)}收到，正在处理…`, false);
    const answer = await runCodex(buildPrompt(frame));
    appendJsonl(transcriptFileFor(body), { type: 'assistant', at: new Date().toISOString(), chatid: body.chatid, replyTo: body.msgid, model: CODEX_MODEL || 'config-default', content: answer });
    await replyHumanized(wsClient, frame, streamId, answer);
  } catch (e) {
    console.error(e);
    try { await wsClient.replyStream(frame, streamId, `处理失败：${e.message}`, true); } catch {}
  }
});

wsClient.on('message.voice', async (frame) => {
  frame.body.text = { content: frame.body.voice?.content || '' };
  wsClient.emit('message.text', frame);
});

wsClient.on('event.enter_chat', async (frame) => {
  try {
    await wsClient.replyWelcome(frame, {
      msgtype: 'text',
      text: { content: '你好，我是接入 Codex 的企微助手。你可以 @我 让我总结、整理、起草文档内容。' },
    });
  } catch (e) { console.error('欢迎语失败：', e.message); }
});

process.on('SIGINT', () => { wsClient.disconnect(); process.exit(0); });
wsClient.connect();
