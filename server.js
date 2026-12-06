'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const NOTES_DIR = path.join(DATA_DIR, 'notes');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ACCESS_TOKEN = (process.env.ACCESS_TOKEN || '').trim();
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_HISTORY = 30;
const HEARTBEAT_MS = 20000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/** @type {Map<string, any>} */
const notesStore = new Map();
/** @type {Map<string, Promise<void>>} */
const writeQueues = new Map();
/** @type {Map<string, { id: string, res: http.ServerResponse, noteId: string, device: string, connectedAt: number }>} */
const sseClients = new Map();

function isValidNoteId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

function generateId(prefix = 'note') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function makePreview(content) {
  const cleaned = String(content || '').replace(/\s+/g, ' ').trim();
  return cleaned.length > 80 ? cleaned.slice(0, 80) + '…' : cleaned;
}

function noteSummary(note) {
  return {
    id: note.id,
    title: note.title,
    version: note.version,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    length: (note.content || '').length,
    preview: makePreview(note.content),
  };
}

function noteDetail(note) {
  return {
    id: note.id,
    title: note.title,
    content: note.content,
    version: note.version,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    history: (note.history || []).map((h) => ({
      id: h.id,
      version: h.version,
      savedAt: h.savedAt,
      reason: h.reason,
      length: (h.content || '').length,
      preview: makePreview(h.content),
    })),
  };
}

function listNoteSummaries() {
  return Array.from(notesStore.values())
    .sort((a, b) => {
      if (a.id === 'default') return -1;
      if (b.id === 'default') return 1;
      return b.updatedAt - a.updatedAt;
    })
    .map(noteSummary);
}

async function ensureStorage() {
  await fsp.mkdir(NOTES_DIR, { recursive: true });
  const files = await fsp.readdir(NOTES_DIR);
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const filePath = path.join(NOTES_DIR, file);
    try {
      const raw = await fsp.readFile(filePath, 'utf8');
      const data = JSON.parse(raw);
      if (data && isValidNoteId(data.id)) {
        notesStore.set(data.id, {
          id: data.id,
          title: typeof data.title === 'string' ? data.title : '未命名记事本',
          content: typeof data.content === 'string' ? data.content : '',
          version: Number.isFinite(data.version) ? data.version : 1,
          createdAt: Number.isFinite(data.createdAt) ? data.createdAt : Date.now(),
          updatedAt: Number.isFinite(data.updatedAt) ? data.updatedAt : Date.now(),
          history: Array.isArray(data.history) ? data.history.slice(-MAX_HISTORY) : [],
        });
      }
    } catch (err) {
      console.error(`[Storage] 跳过损坏文件 ${file}:`, err.message);
    }
  }

  if (!notesStore.has('default')) {
    const now = Date.now();
    const defaultNote = {
      id: 'default',
      title: '共享记事本',
      content:
        '欢迎使用跨端实时同步记事本！\n\n' +
        '在这里输入的任何文字都会自动保存并毫秒级同步到其他打开此网页的电脑、平板或手机。\n' +
        '• 按 Ctrl+S (Mac: Cmd+S) 可立即保存并创建历史快照\n' +
        '• 点击右上角「多端同步」获取局域网地址，用同一网络下的其他设备打开即可同步\n' +
        '• 左侧边栏可新建多个独立记事本，互不干扰\n',
      version: 1,
      createdAt: now,
      updatedAt: now,
      history: [],
    };
    notesStore.set(defaultNote.id, defaultNote);
    await persistNote(defaultNote);
  }
}

function persistNote(note) {
  const snapshot = JSON.stringify(note, null, 2);
  const targetPath = path.join(NOTES_DIR, `${note.id}.json`);
  const prev = writeQueues.get(note.id) || Promise.resolve();

  const next = prev
    .catch(() => {})
    .then(async () => {
      const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await fsp.writeFile(tmpPath, snapshot, 'utf8');
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await fsp.rename(tmpPath, targetPath);
          return;
        } catch (err) {
          if (attempt === 3) {
            // Fallback: direct overwrite and clean temp file
            await fsp.writeFile(targetPath, snapshot, 'utf8');
            await fsp.unlink(tmpPath).catch(() => {});
            return;
          }
          await new Promise((r) => setTimeout(r, 30 * (attempt + 1)));
        }
      }
    });

  writeQueues.set(note.id, next);
  return next;
}

async function deleteNoteFile(id) {
  const prev = writeQueues.get(id) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const targetPath = path.join(NOTES_DIR, `${id}.json`);
      await fsp.unlink(targetPath).catch(() => {});
    });
  writeQueues.set(id, next);
  await next;
  writeQueues.delete(id);
}

function pushHistorySnapshot(note, content, version, reason = 'auto') {
  if (!Array.isArray(note.history)) note.history = [];
  const last = note.history[note.history.length - 1];
  if (last && last.content === content) return;
  note.history.push({
    id: generateId('snap'),
    version,
    savedAt: Date.now(),
    reason,
    content,
  });
  if (note.history.length > MAX_HISTORY) {
    note.history = note.history.slice(-MAX_HISTORY);
  }
}

function getLanUrls() {
  if (HOST === '127.0.0.1' || HOST === '::1' || HOST === 'localhost') {
    return [];
  }
  const urls = [`http://localhost:${PORT}`];
  const interfaces = os.networkInterfaces();
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${PORT}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function getPresencePayload() {
  const perNote = {};
  const devices = [];
  for (const client of sseClients.values()) {
    perNote[client.noteId] = (perNote[client.noteId] || 0) + 1;
    devices.push({
      id: client.id,
      noteId: client.noteId,
      device: client.device,
    });
  }
  return {
    onlineCount: sseClients.size,
    perNote,
    devices,
  };
}

function sendSse(res, eventName, data) {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // Ignore broken pipe; close handler will clean up
  }
}

function broadcast(eventName, data, filterFn = null) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients.values()) {
    if (filterFn && !filterFn(client)) continue;
    try {
      client.res.write(payload);
    } catch {
      sseClients.delete(client.id);
    }
  }
}

function broadcastPresence() {
  broadcast('presence', getPresencePayload());
}

function checkAuth(req, urlObj) {
  if (!ACCESS_TOKEN) return true;
  const headerToken = req.headers['x-access-token'];
  const queryToken = urlObj.searchParams.get('token');
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return headerToken === ACCESS_TOKEN || queryToken === ACCESS_TOKEN || bearerToken === ACCESS_TOKEN;
}

function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (!origin) return;
  if (ALLOWED_ORIGINS.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Access-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('内容过大，最大支持 5MB'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('无效的 JSON 请求体'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

async function serveStatic(res, pathname) {
  let relPath = pathname === '/' || pathname.startsWith('/n/') ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const resolved = path.resolve(PUBLIC_DIR, '.' + relPath);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let filePath = resolved;
  try {
    const stat = await fsp.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    const content = await fsp.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
}

async function handleApi(req, res, urlObj) {
  const { pathname } = urlObj;
  const method = req.method || 'GET';

  if (pathname === '/api/info' && method === 'GET') {
    const authorized = checkAuth(req, urlObj);
    const lanUrls = authorized ? getLanUrls() : [];
    sendJson(res, 200, {
      serverTime: Date.now(),
      port: lanUrls.length > 0 ? PORT : null,
      urls: lanUrls,
      authRequired: Boolean(ACCESS_TOKEN),
      authorized,
      onlineCount: sseClients.size,
    });
    return;
  }

  if (!checkAuth(req, urlObj)) {
    sendJson(res, 401, { error: '需要访问口令 (ACCESS_TOKEN)' });
    return;
  }

  // SSE stream
  if (pathname === '/api/events' && method === 'GET') {
    const clientId = urlObj.searchParams.get('clientId') || generateId('cli');
    const requestedNote = urlObj.searchParams.get('noteId') || 'default';
    const noteId = isValidNoteId(requestedNote) ? requestedNote : 'default';
    const device = (urlObj.searchParams.get('device') || '未知设备').slice(0, 40);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const prev = sseClients.get(clientId);
    if (prev && prev.res !== res) {
      try {
        prev.res.end();
      } catch {
        // ignore
      }
    }

    const clientEntry = {
      id: clientId,
      res,
      noteId,
      device,
      connectedAt: Date.now(),
    };
    sseClients.set(clientId, clientEntry);

    sendSse(res, 'connected', {
      clientId,
      serverTime: Date.now(),
      presence: getPresencePayload(),
    });
    broadcastPresence();

    const cleanup = () => {
      const current = sseClients.get(clientId);
      if (current && current.res === res) {
        sseClients.delete(clientId);
        broadcastPresence();
      }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  // Update active note presence for an SSE client
  if (pathname === '/api/presence' && method === 'POST') {
    const body = await readJsonBody(req);
    const client = sseClients.get(body.clientId);
    if (client && isValidNoteId(body.noteId)) {
      client.noteId = body.noteId;
      broadcastPresence();
    }
    sendJson(res, 200, { ok: true, presence: getPresencePayload() });
    return;
  }

  // List notes
  if (pathname === '/api/notes' && method === 'GET') {
    sendJson(res, 200, { notes: listNoteSummaries() });
    return;
  }

  // Create note
  if (pathname === '/api/notes' && method === 'POST') {
    const body = await readJsonBody(req);
    const title = String(body.title || '').trim().slice(0, 80) || `记事本 ${notesStore.size + 1}`;
    let id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : generateId('note');
    if (!isValidNoteId(id)) {
      sendJson(res, 400, { error: '记事本 ID 仅支持字母、数字、下划线和连字符（1-64位）' });
      return;
    }
    if (notesStore.has(id)) {
      sendJson(res, 409, { error: '该记事本 ID 已存在' });
      return;
    }

    const now = Date.now();
    const note = {
      id,
      title,
      content: typeof body.content === 'string' ? body.content : '',
      version: 1,
      createdAt: now,
      updatedAt: now,
      history: [],
    };
    notesStore.set(id, note);
    await persistNote(note);

    broadcast('notes_changed', {
      action: 'created',
      noteId: id,
      senderId: body.clientId || null,
      notes: listNoteSummaries(),
    });
    sendJson(res, 201, { note: noteDetail(note) });
    return;
  }

  // Note-specific routes: /api/notes/:id[/action]
  const match = pathname.match(/^\/api\/notes\/([^/]+)(?:\/(typing|restore))?$/);
  if (!match) {
    sendJson(res, 404, { error: 'API 路径不存在' });
    return;
  }

  const noteId = decodeURIComponent(match[1]);
  const subAction = match[2] || '';
  if (!isValidNoteId(noteId)) {
    sendJson(res, 400, { error: '无效的记事本 ID' });
    return;
  }

  // Typing indicator
  if (subAction === 'typing' && method === 'POST') {
    const body = await readJsonBody(req);
    broadcast(
      'typing',
      {
        noteId,
        senderId: body.clientId || '',
        device: String(body.device || '其他设备').slice(0, 40),
        ts: Date.now(),
      },
      (c) => c.id !== body.clientId && c.noteId === noteId
    );
    sendJson(res, 200, { ok: true });
    return;
  }

  // Restore snapshot
  if (subAction === 'restore' && method === 'POST') {
    const note = notesStore.get(noteId);
    if (!note) {
      sendJson(res, 404, { error: '记事本不存在' });
      return;
    }
    const body = await readJsonBody(req);
    const snap = (note.history || []).find((h) => h.id === body.snapshotId);
    if (!snap) {
      sendJson(res, 404, { error: '历史快照不存在' });
      return;
    }

    pushHistorySnapshot(note, note.content, note.version, 'before_restore');
    note.content = snap.content;
    note.version += 1;
    note.updatedAt = Date.now();
    await persistNote(note);

    broadcast('note_updated', {
      noteId: note.id,
      title: note.title,
      content: note.content,
      version: note.version,
      updatedAt: note.updatedAt,
      senderId: null, // Force all clients including sender to sync restored content
      restored: true,
    });
    broadcast('notes_changed', {
      action: 'updated',
      noteId: note.id,
      senderId: null,
      notes: listNoteSummaries(),
    });
    sendJson(res, 200, { note: noteDetail(note) });
    return;
  }

  if (subAction) {
    sendJson(res, 405, { error: '不支持的请求方法' });
    return;
  }

  // GET /api/notes/:id
  if (method === 'GET') {
    let note = notesStore.get(noteId);
    if (!note && urlObj.searchParams.get('create') === '1') {
      const now = Date.now();
      note = {
        id: noteId,
        title: noteId,
        content: '',
        version: 1,
        createdAt: now,
        updatedAt: now,
        history: [],
      };
      notesStore.set(noteId, note);
      await persistNote(note);
      broadcast('notes_changed', {
        action: 'created',
        noteId,
        senderId: null,
        notes: listNoteSummaries(),
      });
    }
    if (!note) {
      sendJson(res, 404, { error: '记事本不存在' });
      return;
    }
    sendJson(res, 200, { note: noteDetail(note) });
    return;
  }

  // PUT /api/notes/:id
  if (method === 'PUT') {
    const note = notesStore.get(noteId);
    if (!note) {
      sendJson(res, 404, { error: '记事本不存在' });
      return;
    }

    const body = await readJsonBody(req);
    const senderId = typeof body.clientId === 'string' ? body.clientId : null;
    const hasContent = typeof body.content === 'string';
    const hasTitle = typeof body.title === 'string';
    const forceSnapshot = Boolean(body.forceSnapshot);

    if (!hasContent && !hasTitle) {
      sendJson(res, 400, { error: '缺少需要更新的字段' });
      return;
    }

    const prevContent = note.content;
    const prevVersion = note.version;
    let changed = false;

    if (hasTitle) {
      const nextTitle = body.title.trim().slice(0, 80) || '未命名记事本';
      if (nextTitle !== note.title) {
        note.title = nextTitle;
        changed = true;
      }
    }

    if (hasContent && body.content !== note.content) {
      const lastSnap = note.history[note.history.length - 1];
      const elapsed = lastSnap ? Date.now() - lastSnap.savedAt : Infinity;
      const largeDeletion =
        prevContent.length - body.content.length >= 30 ||
        (body.content.length === 0 && prevContent.trim().length > 0);
      if (largeDeletion || (elapsed >= 60000 && prevContent.trim().length > 0)) {
        pushHistorySnapshot(
          note,
          prevContent,
          prevVersion,
          largeDeletion ? 'before_delete' : 'auto'
        );
      }
      note.content = body.content;
      changed = true;
    }

    if (changed) {
      note.version += 1;
      note.updatedAt = Date.now();
    }

    if (forceSnapshot && hasContent && note.content.length > 0) {
      pushHistorySnapshot(note, note.content, note.version, 'manual');
    }

    if (changed || forceSnapshot) {
      await persistNote(note);
    }

    if (changed) {
      broadcast('note_updated', {
        noteId: note.id,
        title: note.title,
        content: note.content,
        version: note.version,
        updatedAt: note.updatedAt,
        senderId,
      });
      broadcast('notes_changed', {
        action: 'updated',
        noteId: note.id,
        senderId,
        notes: listNoteSummaries(),
      });
    }

    sendJson(res, 200, {
      note: noteDetail(note),
      changed,
    });
    return;
  }

  // DELETE /api/notes/:id
  if (method === 'DELETE') {
    if (noteId === 'default') {
      sendJson(res, 400, { error: '默认共享记事本不可删除（你可以清空内容）' });
      return;
    }
    if (!notesStore.has(noteId)) {
      sendJson(res, 404, { error: '记事本不存在' });
      return;
    }
    notesStore.delete(noteId);
    await deleteNoteFile(noteId);

    broadcast('note_deleted', { noteId });
    broadcast('notes_changed', {
      action: 'deleted',
      noteId,
      notes: listNoteSummaries(),
    });
    sendJson(res, 200, { ok: true, notes: listNoteSummaries() });
    return;
  }

  sendJson(res, 405, { error: '不支持的请求方法' });
}

const server = http.createServer(async (req, res) => {
  try {
    applyCorsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, {
        status: 'ok',
        uptime: Math.floor(process.uptime()),
        onlineCount: sseClients.size,
      });
      return;
    }
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }
    await serveStatic(res, urlObj.pathname);
  } catch (err) {
    const status = err.statusCode || 500;
    if (!res.headersSent) {
      sendJson(res, status, { error: err.message || '服务器内部错误' });
    } else {
      res.end();
    }
  }
});

// Keep SSE connections alive across proxies and mobile networks
const heartbeatTimer = setInterval(() => {
  const ping = `: heartbeat ${Date.now()}\n\n`;
  for (const [id, client] of sseClients.entries()) {
    try {
      client.res.write(ping);
    } catch {
      sseClients.delete(id);
    }
  }
}, HEARTBEAT_MS);
heartbeatTimer.unref();

async function start() {
  await ensureStorage();
  server.listen(PORT, HOST, () => {
    const urls = getLanUrls();
    console.log('\n================================================');
    console.log('  Web 实时同步共享记事本已启动');
    console.log('================================================');
    console.log('  访问地址（同一局域网下的手机/电脑可直接打开）：');
    for (const u of urls) {
      console.log(`    -> ${u}`);
    }
    console.log(`  数据存储目录：${NOTES_DIR}`);
    if (ACCESS_TOKEN) {
      console.log('  安全模式：已启用 ACCESS_TOKEN 口令验证');
    }
    console.log('  按 Ctrl+C 停止服务\n');
  });
}

function shutdown() {
  clearInterval(heartbeatTimer);
  for (const client of sseClients.values()) {
    try {
      client.res.end();
    } catch {
      // ignore
    }
  }
  sseClients.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});
