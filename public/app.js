(() => {
  'use strict';

  const SAVE_DEBOUNCE_MS = 220;
  const TITLE_DEBOUNCE_MS = 350;
  const TYPING_THROTTLE_MS = 1400;
  const TYPING_HIDE_MS = 2400;
  const LOCAL_STORAGE_KEY = 'syncpad:local-notes:v1';

  const buildConfig = (typeof window !== 'undefined' && window.SYNCPAD_CONFIG) || {};

  function normalizeBaseUrl(raw) {
    return String(raw || '').trim().replace(/\/+$/, '');
  }

  function resolveInitialApiBase() {
    const queryApi = new URLSearchParams(location.search).get('api');
    if (queryApi !== null) {
      const cleaned = normalizeBaseUrl(queryApi);
      if (cleaned) {
        localStorage.setItem('syncpad:apiBase', cleaned);
      } else {
        localStorage.removeItem('syncpad:apiBase');
      }
      return cleaned;
    }
    const saved = normalizeBaseUrl(localStorage.getItem('syncpad:apiBase'));
    if (saved) return saved;
    return normalizeBaseUrl(buildConfig.apiBaseUrl);
  }

  const clientId =
    (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'cli-' + Math.random().toString(36).slice(2) + Date.now().toString(36);

  function detectDeviceName() {
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/Android/i.test(ua)) return 'Android 设备';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
    if (/Windows/i.test(ua)) return 'Windows 电脑';
    if (/Linux/i.test(ua)) return 'Linux 电脑';
    return '其他设备';
  }

  const deviceName = detectDeviceName();

  // DOM elements
  const $ = (id) => document.getElementById(id);
  const sidebar = $('sidebar');
  const sidebarOverlay = $('sidebarOverlay');
  const toggleSidebarBtn = $('toggleSidebarBtn');
  const newNoteBtn = $('newNoteBtn');
  const noteSearch = $('noteSearch');
  const noteList = $('noteList');
  const onlineCountText = $('onlineCountText');
  const shareBtnSidebar = $('shareBtnSidebar');

  const noteTitleInput = $('noteTitleInput');
  const syncStatus = $('syncStatus');
  const syncStatusText = $('syncStatusText');
  const saveNowBtn = $('saveNowBtn');
  const copyAllBtn = $('copyAllBtn');
  const historyBtn = $('historyBtn');
  const shareBtn = $('shareBtn');
  const fontToggleBtn = $('fontToggleBtn');
  const themeToggleBtn = $('themeToggleBtn');
  const themeIconSun = $('themeIconSun');
  const themeIconMoon = $('themeIconMoon');
  const moreMenuBtn = $('moreMenuBtn');
  const moreMenu = $('moreMenu');
  const exportTxtBtn = $('exportTxtBtn');
  const exportMdBtn = $('exportMdBtn');
  const importFileBtn = $('importFileBtn');
  const fileImportInput = $('fileImportInput');
  const clearNoteBtn = $('clearNoteBtn');
  const deleteNoteBtn = $('deleteNoteBtn');

  const localModeBanner = $('localModeBanner');
  const openBackendConfigBtn = $('openBackendConfigBtn');
  const typingBanner = $('typingBanner');
  const typingBannerText = $('typingBannerText');
  const editor = $('editor');

  const statsChars = $('statsChars');
  const statsLines = $('statsLines');
  const noteOnlineText = $('noteOnlineText');
  const versionInfo = $('versionInfo');
  const lastSavedText = $('lastSavedText');

  const shareModal = $('shareModal');
  const shareUrlList = $('shareUrlList');
  const sharePortTip = $('sharePortTip');
  const sharePortText = $('sharePortText');
  const backendModeTag = $('backendModeTag');
  const backendConfigForm = $('backendConfigForm');
  const backendUrlInput = $('backendUrlInput');
  const backendTokenInput = $('backendTokenInput');
  const clearBackendBtn = $('clearBackendBtn');

  const historyModal = $('historyModal');
  const historyList = $('historyList');
  const authModal = $('authModal');
  const authForm = $('authForm');
  const authTokenInput = $('authTokenInput');
  const authErrorText = $('authErrorText');
  const toastEl = $('toast');

  // Application state
  const state = {
    apiBase: resolveInitialApiBase(),
    localMode: false,
    accessToken: localStorage.getItem('syncpad:token') || new URLSearchParams(location.search).get('token') || '',
    notes: [],
    currentNoteId: getInitialNoteId(),
    currentNote: null,
    presence: { onlineCount: 1, perNote: {} },
    isComposing: false,
    hasUnsavedChanges: false,
    isSaving: false,
    pendingSave: false,
    pendingRemoteUpdate: null,
    saveTimer: null,
    titleTimer: null,
    lastTypingSentAt: 0,
    typingHideTimer: null,
    toastTimer: null,
    eventSource: null,
    reconnectTimer: null,
    serverInfo: { urls: [], port: location.port || '3000' },
  };

  if (state.accessToken) {
    localStorage.setItem('syncpad:token', state.accessToken);
  }

  function apiUrl(path) {
    return `${state.apiBase}${path}`;
  }

  function getInitialNoteId() {
    const pathMatch = location.pathname.match(/^\/n\/([a-zA-Z0-9_-]{1,64})$/);
    if (pathMatch) return pathMatch[1];
    const queryNote = new URLSearchParams(location.search).get('note');
    if (queryNote && /^[a-zA-Z0-9_-]{1,64}$/.test(queryNote)) return queryNote;
    return 'default';
  }

  function updateUrlForNote(noteId) {
    const url = new URL(location.href);
    if (noteId === 'default') {
      url.searchParams.delete('note');
    } else {
      url.searchParams.set('note', noteId);
    }
    history.replaceState(null, '', url.toString());
  }

  function makePreview(content) {
    const cleaned = String(content || '').replace(/\s+/g, ' ').trim();
    return cleaned.length > 80 ? cleaned.slice(0, 80) + '…' : cleaned;
  }

  // ---------- Local Static Mode Store (for AWS Amplify static preview before backend is attached) ----------
  function loadLocalStore() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.default) {
          return parsed;
        }
      }
    } catch {
      // ignore corrupted local store
    }
    const now = Date.now();
    const initial = {
      default: {
        id: 'default',
        title: '共享记事本',
        content:
          '欢迎来到 SyncPad（AWS Amplify 静态预览版）！\n\n' +
          '当前页面运行在纯前端静态模式，文字会自动保存在你的本机浏览器中。\n' +
          '• 你可以直接体验编辑、新建多个记事本、Ctrl+S 历史快照、深色主题、导入导出等全部界面功能\n' +
          '• 等你在 AWS 服务器部署好同步后端后，点击右上角「多端同步」填入后端地址（如 https://note.ttlink.asia），即可立即开启多端实时同步\n',
        version: 1,
        createdAt: now,
        updatedAt: now,
        history: [],
      },
    };
    saveLocalStore(initial);
    return initial;
  }

  function saveLocalStore(store) {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // ignore quota error
    }
  }

  function localListSummaries(store) {
    return Object.values(store)
      .sort((a, b) => {
        if (a.id === 'default') return -1;
        if (b.id === 'default') return 1;
        return b.updatedAt - a.updatedAt;
      })
      .map((n) => ({
        id: n.id,
        title: n.title,
        version: n.version,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        length: (n.content || '').length,
        preview: makePreview(n.content),
      }));
  }

  function enterLocalMode() {
    state.localMode = true;
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    clearTimeout(state.reconnectTimer);
    localModeBanner.classList.remove('hidden');
    typingBanner.classList.add('hidden');
    state.presence = { onlineCount: 1, perNote: { [state.currentNoteId]: 1 } };

    const store = loadLocalStore();
    state.notes = localListSummaries(store);
    const target = store[state.currentNoteId] || store.default;
    renderCurrentNote(target);
    setSyncStatus('connecting', '本地模式');
    onlineCountText.textContent = '本地静态模式';
    noteOnlineText.textContent = '仅本机浏览器保存';
  }

  // ---------- Utilities ----------
  function showToast(message, duration = 2200) {
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, duration);
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  async function apiFetch(path, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (state.accessToken) {
      headers['X-Access-Token'] = state.accessToken;
    }
    const res = await fetch(apiUrl(path), Object.assign({}, options, { headers }));
    if (res.status === 401) {
      openAuthModal('访问口令无效或未提供，请重新输入');
      throw new Error('Unauthorized');
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw Object.assign(new Error('NoBackend'), { isStaticHost: true, status: res.status });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  function setSyncStatus(mode, text) {
    syncStatus.className = `status-badge status-${mode}`;
    syncStatusText.textContent = text;
  }

  function formatTime(ts) {
    if (!ts) return '刚刚';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatRelativeDate(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    const d = new Date(ts);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) {
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function updateStats() {
    const text = editor.value || '';
    const chars = text.length;
    const lines = text.length === 0 ? 1 : text.split('\n').length;
    statsChars.textContent = `${chars.toLocaleString()} 字`;
    statsLines.textContent = `${lines.toLocaleString()} 行`;
  }

  function updatePresenceUI() {
    if (state.localMode) {
      onlineCountText.textContent = '本地静态模式';
      noteOnlineText.textContent = '仅本机浏览器保存';
      return;
    }
    const total = state.presence.onlineCount || 1;
    onlineCountText.textContent = `${total} 台设备在线`;
    const currentNoteOnline = (state.presence.perNote && state.presence.perNote[state.currentNoteId]) || 1;
    noteOnlineText.textContent = `${currentNoteOnline} 台设备正在查看`;
  }

  function renderNoteList() {
    const keyword = (noteSearch.value || '').trim().toLowerCase();
    const filtered = state.notes.filter((n) => {
      if (!keyword) return true;
      return (
        (n.title || '').toLowerCase().includes(keyword) ||
        (n.preview || '').toLowerCase().includes(keyword)
      );
    });

    noteList.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = keyword ? '没有匹配的记事本' : '暂无记事本';
      noteList.appendChild(empty);
      return;
    }

    for (const note of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'note-item' + (note.id === state.currentNoteId ? ' active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', note.id === state.currentNoteId ? 'true' : 'false');

      const top = document.createElement('div');
      top.className = 'note-item-top';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'note-item-title';
      titleSpan.textContent = note.title || '未命名记事本';
      top.appendChild(titleSpan);

      if (!state.localMode) {
        const activeDevices = (state.presence.perNote && state.presence.perNote[note.id]) || 0;
        if (activeDevices > 0) {
          const badge = document.createElement('span');
          badge.className = 'note-item-badge';
          badge.textContent = `${activeDevices} 在线`;
          top.appendChild(badge);
        }
      }

      const preview = document.createElement('div');
      preview.className = 'note-item-preview';
      preview.textContent = note.preview || '（空白）';

      const meta = document.createElement('div');
      meta.className = 'note-item-meta';
      const timeSpan = document.createElement('span');
      timeSpan.textContent = formatRelativeDate(note.updatedAt);
      const lenSpan = document.createElement('span');
      lenSpan.textContent = `${note.length || 0} 字`;
      meta.append(timeSpan, lenSpan);

      btn.append(top, preview, meta);
      btn.addEventListener('click', () => {
        switchNote(note.id);
        closeMobileSidebar();
      });
      noteList.appendChild(btn);
    }
  }

  function applyRemoteTextPreservingCursor(newText) {
    const oldText = editor.value;
    if (oldText === newText) return;

    const selStart = editor.selectionStart;
    const selEnd = editor.selectionEnd;
    const scrollTop = editor.scrollTop;

    let prefix = 0;
    const minLen = Math.min(oldText.length, newText.length);
    while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
      prefix++;
    }

    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
    ) {
      suffix++;
    }

    const oldChangeEnd = oldText.length - suffix;
    const newChangeEnd = newText.length - suffix;
    const delta = newText.length - oldText.length;

    function mapPos(pos) {
      if (pos <= prefix) return pos;
      if (pos >= oldChangeEnd) return Math.max(prefix, pos + delta);
      return Math.min(newChangeEnd, Math.max(prefix, pos));
    }

    const nextStart = mapPos(selStart);
    const nextEnd = mapPos(selEnd);
    const hadFocus = document.activeElement === editor;

    editor.value = newText;
    if (hadFocus) {
      try {
        editor.setSelectionRange(nextStart, nextEnd);
      } catch {
        // ignore
      }
    }
    editor.scrollTop = scrollTop;
    updateStats();
  }

  function applyRemoteUpdate(payload) {
    if (!state.currentNote || payload.noteId !== state.currentNoteId) return;

    if (typeof payload.title === 'string' && document.activeElement !== noteTitleInput) {
      noteTitleInput.value = payload.title;
      state.currentNote.title = payload.title;
    }

    if (typeof payload.content === 'string') {
      if (state.isComposing) {
        state.pendingRemoteUpdate = payload;
        return;
      }
      applyRemoteTextPreservingCursor(payload.content);
      state.currentNote.content = payload.content;
      localStorage.removeItem(draftKey(state.currentNoteId));
      state.hasUnsavedChanges = false;
    }

    if (Number.isFinite(payload.version)) {
      state.currentNote.version = payload.version;
      versionInfo.textContent = `v${payload.version}`;
    }
    if (Number.isFinite(payload.updatedAt)) {
      state.currentNote.updatedAt = payload.updatedAt;
      lastSavedText.textContent = `已同步 ${formatTime(payload.updatedAt)}`;
    }
    setSyncStatus('synced', payload.restored ? '已恢复版本' : '已实时同步');
  }

  function draftKey(noteId) {
    return `syncpad:draft:${noteId}`;
  }

  function renderCurrentNote(note) {
    state.currentNote = note;
    state.currentNoteId = note.id;
    updateUrlForNote(note.id);

    noteTitleInput.value = note.title || '';
    document.title = `${note.title || '共享记事本'} — SyncPad`;
    deleteNoteBtn.classList.toggle('hidden', note.id === 'default');

    if (!state.localMode) {
      const draftRaw = localStorage.getItem(draftKey(note.id));
      if (draftRaw) {
        try {
          const draft = JSON.parse(draftRaw);
          if (draft && typeof draft.content === 'string' && draft.updatedAt > note.updatedAt && draft.content !== note.content) {
            editor.value = draft.content;
            state.hasUnsavedChanges = true;
            updateStats();
            scheduleSave(150);
            return;
          }
        } catch {
          // ignore
        }
        localStorage.removeItem(draftKey(note.id));
      }
    }

    editor.value = note.content || '';
    state.hasUnsavedChanges = false;
    versionInfo.textContent = `v${note.version || 1}`;
    lastSavedText.textContent = `${state.localMode ? '已存本机' : '已保存'} ${formatTime(note.updatedAt)}`;
    setSyncStatus(state.localMode ? 'connecting' : 'synced', state.localMode ? '本地模式' : '已同步');
    updateStats();
    updatePresenceUI();
    renderNoteList();
  }

  async function loadNotesList() {
    if (state.localMode) {
      state.notes = localListSummaries(loadLocalStore());
      renderNoteList();
      return;
    }
    const data = await apiFetch('/api/notes');
    state.notes = data.notes || [];
    renderNoteList();
  }

  async function loadNote(noteId, autoCreate = false) {
    if (state.localMode) {
      const store = loadLocalStore();
      const target = store[noteId] || store.default;
      renderCurrentNote(target);
      return;
    }
    const query = autoCreate ? '?create=1' : '';
    try {
      const data = await apiFetch(`/api/notes/${encodeURIComponent(noteId)}${query}`);
      renderCurrentNote(data.note);
      notifyPresence(noteId);
    } catch (err) {
      if (noteId !== 'default') {
        showToast('目标记事本不存在，已切换到默认共享记事本');
        const fallback = await apiFetch('/api/notes/default');
        renderCurrentNote(fallback.note);
        notifyPresence('default');
      } else {
        throw err;
      }
    }
  }

  async function switchNote(noteId) {
    if (noteId === state.currentNoteId && state.currentNote) return;
    if (state.hasUnsavedChanges) {
      await saveCurrentNote({ immediate: true });
    }
    typingBanner.classList.add('hidden');
    await loadNote(noteId, false);
  }

  function notifyPresence(noteId) {
    if (state.localMode) return;
    apiFetch('/api/presence', {
      method: 'POST',
      body: JSON.stringify({ clientId, noteId }),
    }).catch(() => {});
  }

  function scheduleSave(delay = SAVE_DEBOUNCE_MS) {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      saveCurrentNote();
    }, delay);
  }

  function saveLocalNote({ forceSnapshot = false } = {}) {
    const store = loadLocalStore();
    const noteId = state.currentNoteId;
    const note = store[noteId];
    if (!note) return;

    const prevContent = note.content || '';
    const nextContent = editor.value;
    const nextTitle = noteTitleInput.value.trim() || '未命名记事本';
    let changed = false;

    if (nextTitle !== note.title) {
      note.title = nextTitle;
      changed = true;
    }
    if (nextContent !== prevContent) {
      const largeDeletion =
        prevContent.length - nextContent.length >= 30 ||
        (nextContent.length === 0 && prevContent.trim().length > 0);
      if (largeDeletion) {
        note.history = note.history || [];
        note.history.push({
          id: 'snap-' + Date.now().toString(36),
          version: note.version,
          savedAt: Date.now(),
          reason: 'before_delete',
          content: prevContent,
        });
        if (note.history.length > 20) note.history = note.history.slice(-20);
      }
      note.content = nextContent;
      changed = true;
    }

    if (changed) {
      note.version = (note.version || 1) + 1;
      note.updatedAt = Date.now();
    }

    if (forceSnapshot && note.content.length > 0) {
      note.history = note.history || [];
      const last = note.history[note.history.length - 1];
      if (!last || last.content !== note.content) {
        note.history.push({
          id: 'snap-' + Date.now().toString(36),
          version: note.version,
          savedAt: Date.now(),
          reason: 'manual',
          content: note.content,
        });
        if (note.history.length > 20) note.history = note.history.slice(-20);
      }
    }

    saveLocalStore(store);
    state.currentNote = note;
    state.notes = localListSummaries(store);
    state.hasUnsavedChanges = false;
    versionInfo.textContent = `v${note.version}`;
    lastSavedText.textContent = `已存本机 ${formatTime(note.updatedAt)}`;
    document.title = `${note.title} — SyncPad`;
    setSyncStatus('connecting', forceSnapshot ? '已存本机快照' : '本地模式');
    renderNoteList();
    if (forceSnapshot) {
      showToast('已保存到本机历史快照');
    }
  }

  async function saveCurrentNote({ forceSnapshot = false, immediate = false } = {}) {
    if (!state.currentNote) return;
    if (state.isComposing && !immediate) {
      scheduleSave(SAVE_DEBOUNCE_MS);
      return;
    }

    if (state.localMode) {
      saveLocalNote({ forceSnapshot });
      return;
    }

    if (state.isSaving) {
      state.pendingSave = true;
      return;
    }

    const noteId = state.currentNoteId;
    const content = editor.value;
    const title = noteTitleInput.value.trim() || '未命名记事本';

    state.isSaving = true;
    state.pendingSave = false;
    setSyncStatus('syncing', '同步中…');

    try {
      const data = await apiFetch(`/api/notes/${encodeURIComponent(noteId)}`, {
        method: 'PUT',
        body: JSON.stringify({
          content,
          title,
          clientId,
          baseVersion: state.currentNote.version,
          forceSnapshot,
        }),
      });

      if (state.currentNoteId === noteId && data.note) {
        state.currentNote = data.note;
        versionInfo.textContent = `v${data.note.version}`;
        lastSavedText.textContent = `已保存 ${formatTime(data.note.updatedAt)}`;
        document.title = `${data.note.title} — SyncPad`;
      }

      if (editor.value === content) {
        state.hasUnsavedChanges = false;
        localStorage.removeItem(draftKey(noteId));
        setSyncStatus('synced', forceSnapshot ? '已保存快照' : '已同步');
      } else {
        state.pendingSave = true;
      }

      if (forceSnapshot) {
        showToast('已保存并创建历史快照');
      }
    } catch (err) {
      if (err.message !== 'Unauthorized') {
        setSyncStatus('offline', '离线暂存');
      }
    } finally {
      state.isSaving = false;
      if (state.pendingSave) {
        state.pendingSave = false;
        scheduleSave(120);
      }
    }
  }

  function sendTypingSignal() {
    if (state.localMode) return;
    const now = Date.now();
    if (now - state.lastTypingSentAt < TYPING_THROTTLE_MS) return;
    state.lastTypingSentAt = now;
    apiFetch(`/api/notes/${encodeURIComponent(state.currentNoteId)}/typing`, {
      method: 'POST',
      body: JSON.stringify({ clientId, device: deviceName }),
    }).catch(() => {});
  }

  function flushOnExit() {
    if (!state.hasUnsavedChanges || !state.currentNote) return;
    if (state.localMode) {
      saveLocalNote();
      return;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (state.accessToken) headers['X-Access-Token'] = state.accessToken;
    try {
      fetch(apiUrl(`/api/notes/${encodeURIComponent(state.currentNoteId)}`), {
        method: 'PUT',
        headers,
        keepalive: true,
        body: JSON.stringify({
          content: editor.value,
          title: noteTitleInput.value.trim() || state.currentNote.title,
          clientId,
        }),
      });
    } catch {
      // ignore
    }
  }

  // SSE Real-time Event Stream
  function connectSSE() {
    if (state.localMode) return;
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    clearTimeout(state.reconnectTimer);

    const params = new URLSearchParams({
      clientId,
      noteId: state.currentNoteId,
      device: deviceName,
    });
    if (state.accessToken) {
      params.set('token', state.accessToken);
    }

    const es = new EventSource(apiUrl(`/api/events?${params.toString()}`));
    state.eventSource = es;

    es.addEventListener('connected', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.presence) {
          state.presence = data.presence;
          updatePresenceUI();
          renderNoteList();
        }
      } catch {
        // ignore
      }

      if (state.hasUnsavedChanges) {
        saveCurrentNote();
      } else if (state.currentNote) {
        loadNote(state.currentNoteId, false).catch(() => {});
      }
      setSyncStatus('synced', '已实时连接');
    });

    es.addEventListener('presence', (ev) => {
      try {
        state.presence = JSON.parse(ev.data);
        updatePresenceUI();
        renderNoteList();
      } catch {
        // ignore
      }
    });

    es.addEventListener('note_updated', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload.senderId && payload.senderId === clientId) return;
        applyRemoteUpdate(payload);
      } catch {
        // ignore
      }
    });

    es.addEventListener('notes_changed', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (Array.isArray(payload.notes)) {
          state.notes = payload.notes;
          renderNoteList();
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('note_deleted', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload.noteId === state.currentNoteId) {
          showToast('当前记事本已被其他设备删除，已切换到默认记事本');
          loadNote('default', false).catch(() => {});
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('typing', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload.noteId !== state.currentNoteId || payload.senderId === clientId) return;
        typingBannerText.textContent = `${payload.device || '其他设备'} 正在输入…`;
        typingBanner.classList.remove('hidden');
        clearTimeout(state.typingHideTimer);
        state.typingHideTimer = setTimeout(() => {
          typingBanner.classList.add('hidden');
        }, TYPING_HIDE_MS);
      } catch {
        // ignore
      }
    });

    es.onerror = () => {
      setSyncStatus('offline', '连接断开，重连中…');
      if (es.readyState === EventSource.CLOSED) {
        state.reconnectTimer = setTimeout(connectSSE, 2000);
      }
    };
  }

  // Modals
  function openModal(el) {
    el.classList.remove('hidden');
  }

  function closeModal(el) {
    el.classList.add('hidden');
  }

  function openAuthModal(errMsg = '') {
    authErrorText.textContent = errMsg;
    authErrorText.classList.toggle('hidden', !errMsg);
    openModal(authModal);
    setTimeout(() => authTokenInput.focus(), 50);
  }

  async function openShareModal() {
    backendUrlInput.value = state.apiBase || '';
    backendTokenInput.value = state.accessToken || '';
    backendModeTag.textContent = state.localMode
      ? '本地静态模式'
      : state.apiBase
        ? '已连接远程后端'
        : '同域实时同步';

    if (!state.localMode) {
      try {
        const info = await apiFetch('/api/info');
        state.serverInfo = info;
      } catch {
        // ignore
      }
    }

    sharePortText.textContent = state.serverInfo.port || location.port || '3000';
    sharePortTip.classList.toggle('hidden', state.localMode || Boolean(state.apiBase));
    shareUrlList.innerHTML = '';

    const shareUrl = new URL(location.href);
    if (state.currentNoteId === 'default') {
      shareUrl.searchParams.delete('note');
    } else {
      shareUrl.searchParams.set('note', state.currentNoteId);
    }
    if (state.apiBase && state.apiBase !== normalizeBaseUrl(buildConfig.apiBaseUrl)) {
      shareUrl.searchParams.set('api', state.apiBase);
    }

    const urls = new Set([shareUrl.toString()]);
    if (!state.localMode && !state.apiBase) {
      const suffix = state.currentNoteId === 'default' ? '' : `/?note=${encodeURIComponent(state.currentNoteId)}`;
      for (const u of state.serverInfo.urls || []) {
        urls.add(u.replace(/\/$/, '') + suffix);
      }
    }

    for (const urlStr of urls) {
      const row = document.createElement('div');
      row.className = 'url-row';

      const code = document.createElement('code');
      code.textContent = urlStr;

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-primary btn-sm';
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(urlStr);
        showToast(ok ? '链接已复制' : '复制失败，请手动选中复制');
      });

      row.append(code, copyBtn);
      shareUrlList.appendChild(row);
    }

    openModal(shareModal);
  }

  async function openHistoryModal() {
    historyList.innerHTML = '<div class="history-empty">加载中…</div>';
    openModal(historyModal);
    try {
      let history = [];
      if (state.localMode) {
        const store = loadLocalStore();
        const note = store[state.currentNoteId];
        history = (note && note.history)
          ? [...note.history].reverse().map((h) => ({
              id: h.id,
              version: h.version,
              savedAt: h.savedAt,
              reason: h.reason,
              length: (h.content || '').length,
              preview: makePreview(h.content),
            }))
          : [];
      } else {
        const data = await apiFetch(`/api/notes/${encodeURIComponent(state.currentNoteId)}`);
        history = (data.note && data.note.history) ? [...data.note.history].reverse() : [];
      }

      historyList.innerHTML = '';
      if (history.length === 0) {
        historyList.innerHTML = '<div class="history-empty">暂无历史快照（按 Ctrl+S 可立即创建一个快照）</div>';
        return;
      }

      const reasonMap = {
        manual: '手动保存',
        auto: '自动快照',
        before_delete: '删改前备份',
        before_restore: '恢复前备份',
      };

      for (const snap of history) {
        const item = document.createElement('div');
        item.className = 'history-item';

        const info = document.createElement('div');
        info.className = 'history-item-info';

        const meta = document.createElement('div');
        meta.className = 'history-item-meta';
        meta.innerHTML = `<strong>v${snap.version}</strong><span>${formatRelativeDate(snap.savedAt)} (${formatTime(snap.savedAt)})</span><span class="history-tag">${reasonMap[snap.reason] || '快照'}</span><span>${snap.length} 字</span>`;

        const preview = document.createElement('div');
        preview.className = 'history-item-preview';
        preview.textContent = snap.preview || '（空白内容）';

        info.append(meta, preview);

        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'btn btn-ghost btn-sm';
        restoreBtn.textContent = '恢复此版本';
        restoreBtn.addEventListener('click', async () => {
          if (!confirm(`确定恢复到版本 v${snap.version} 吗？当前内容也会先自动备份到历史中。`)) return;
          if (state.localMode) {
            const store = loadLocalStore();
            const note = store[state.currentNoteId];
            const found = note && (note.history || []).find((h) => h.id === snap.id);
            if (!found) return;
            note.history.push({
              id: 'snap-' + Date.now().toString(36),
              version: note.version,
              savedAt: Date.now(),
              reason: 'before_restore',
              content: note.content,
            });
            note.content = found.content;
            note.version += 1;
            note.updatedAt = Date.now();
            saveLocalStore(store);
            state.notes = localListSummaries(store);
            renderCurrentNote(note);
            closeModal(historyModal);
            showToast(`已恢复到版本 v${snap.version}`);
            return;
          }
          try {
            await apiFetch(`/api/notes/${encodeURIComponent(state.currentNoteId)}/restore`, {
              method: 'POST',
              body: JSON.stringify({ snapshotId: snap.id }),
            });
            closeModal(historyModal);
            showToast(`已恢复到版本 v${snap.version}`);
          } catch (err) {
            showToast(err.message);
          }
        });

        item.append(info, restoreBtn);
        historyList.appendChild(item);
      }
    } catch (err) {
      historyList.innerHTML = `<div class="history-empty">加载失败：${err.message}</div>`;
    }
  }

  // Theme & Font
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('syncpad:theme', theme);
    const isDark = theme === 'dark';
    themeIconSun.classList.toggle('hidden', !isDark);
    themeIconMoon.classList.toggle('hidden', isDark);
  }

  function initAppearance() {
    const savedTheme = localStorage.getItem('syncpad:theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(savedTheme || (prefersDark ? 'dark' : 'light'));

    const isMono = localStorage.getItem('syncpad:mono') === '1';
    editor.classList.toggle('mono', isMono);
    fontToggleBtn.classList.toggle('active', isMono);
  }

  function isMobile() {
    return window.innerWidth <= 768;
  }

  function closeMobileSidebar() {
    sidebar.classList.remove('mobile-open');
    sidebarOverlay.classList.add('hidden');
  }

  function toggleSidebar() {
    if (isMobile()) {
      const opening = !sidebar.classList.contains('mobile-open');
      sidebar.classList.toggle('mobile-open', opening);
      sidebarOverlay.classList.toggle('hidden', !opening);
    } else {
      sidebar.classList.toggle('collapsed');
    }
  }

  function downloadFile(ext) {
    const title = (noteTitleInput.value.trim() || 'shared-note').replace(/[\\/:*?"<>|]/g, '_');
    const blob = new Blob([editor.value || ''], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${title}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast(`已导出 ${title}.${ext}`);
  }

  // Event listeners
  editor.addEventListener('compositionstart', () => {
    state.isComposing = true;
  });

  editor.addEventListener('compositionend', () => {
    state.isComposing = false;
    if (state.pendingRemoteUpdate) {
      const pending = state.pendingRemoteUpdate;
      state.pendingRemoteUpdate = null;
      applyRemoteUpdate(pending);
      return;
    }
    onEditorInput();
  });

  function onEditorInput() {
    updateStats();
    state.hasUnsavedChanges = true;
    setSyncStatus('syncing', state.localMode ? '保存中…' : '等待同步…');
    if (!state.localMode) {
      try {
        localStorage.setItem(
          draftKey(state.currentNoteId),
          JSON.stringify({ content: editor.value, updatedAt: Date.now() })
        );
      } catch {
        // ignore
      }
    }
    if (!state.isComposing) {
      sendTypingSignal();
      scheduleSave(SAVE_DEBOUNCE_MS);
    }
  }

  editor.addEventListener('input', onEditorInput);

  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.setRangeText('  ', start, end, 'end');
      onEditorInput();
    }
  });

  noteTitleInput.addEventListener('input', () => {
    state.hasUnsavedChanges = true;
    clearTimeout(state.titleTimer);
    state.titleTimer = setTimeout(() => {
      saveCurrentNote();
    }, TITLE_DEBOUNCE_MS);
  });

  noteTitleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      editor.focus();
      saveCurrentNote();
    }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveCurrentNote({ forceSnapshot: true, immediate: true });
    } else if (e.key === 'Escape') {
      moreMenu.classList.add('hidden');
      closeModal(shareModal);
      closeModal(historyModal);
    }
  });

  window.addEventListener('beforeunload', flushOnExit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushOnExit();
    } else if (document.visibilityState === 'visible' && state.currentNote && !state.localMode) {
      if (!state.hasUnsavedChanges) {
        loadNote(state.currentNoteId, false).catch(() => {});
      }
    }
  });

  toggleSidebarBtn.addEventListener('click', toggleSidebar);
  sidebarOverlay.addEventListener('click', closeMobileSidebar);
  noteSearch.addEventListener('input', renderNoteList);

  newNoteBtn.addEventListener('click', async () => {
    const title = prompt('请输入新记事本名称：', `记事本 ${state.notes.length + 1}`);
    if (title === null) return;
    if (state.localMode) {
      const store = loadLocalStore();
      const id = 'note-' + Math.random().toString(36).slice(2, 10);
      const now = Date.now();
      const note = {
        id,
        title: title.trim() || '未命名记事本',
        content: '',
        version: 1,
        createdAt: now,
        updatedAt: now,
        history: [],
      };
      store[id] = note;
      saveLocalStore(store);
      state.notes = localListSummaries(store);
      renderCurrentNote(note);
      closeMobileSidebar();
      editor.focus();
      showToast('已创建新记事本');
      return;
    }
    try {
      const data = await apiFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim() || '未命名记事本', clientId }),
      });
      await loadNotesList();
      renderCurrentNote(data.note);
      notifyPresence(data.note.id);
      closeMobileSidebar();
      editor.focus();
      showToast('已创建新记事本');
    } catch (err) {
      showToast(err.message);
    }
  });

  saveNowBtn.addEventListener('click', () => {
    saveCurrentNote({ forceSnapshot: true, immediate: true });
  });

  copyAllBtn.addEventListener('click', async () => {
    const ok = await copyText(editor.value || '');
    showToast(ok ? '已复制全部文本' : '复制失败');
  });

  historyBtn.addEventListener('click', openHistoryModal);
  shareBtn.addEventListener('click', openShareModal);
  shareBtnSidebar.addEventListener('click', openShareModal);
  openBackendConfigBtn.addEventListener('click', openShareModal);

  backendConfigForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const urlVal = normalizeBaseUrl(backendUrlInput.value);
    const tokenVal = backendTokenInput.value.trim();

    if (urlVal) {
      localStorage.setItem('syncpad:apiBase', urlVal);
    } else {
      localStorage.removeItem('syncpad:apiBase');
    }
    if (tokenVal) {
      localStorage.setItem('syncpad:token', tokenVal);
    } else {
      localStorage.removeItem('syncpad:token');
    }

    state.apiBase = urlVal || normalizeBaseUrl(buildConfig.apiBaseUrl);
    state.accessToken = tokenVal;
    closeModal(shareModal);
    showToast('正在连接同步后端…');
    await bootstrap();
  });

  clearBackendBtn.addEventListener('click', async () => {
    localStorage.removeItem('syncpad:apiBase');
    localStorage.removeItem('syncpad:token');
    state.apiBase = normalizeBaseUrl(buildConfig.apiBaseUrl);
    state.accessToken = '';
    closeModal(shareModal);
    await bootstrap();
  });

  fontToggleBtn.addEventListener('click', () => {
    const next = !editor.classList.contains('mono');
    editor.classList.toggle('mono', next);
    fontToggleBtn.classList.toggle('active', next);
    localStorage.setItem('syncpad:mono', next ? '1' : '0');
    showToast(next ? '已切换为等宽字体' : '已切换为默认字体');
  });

  themeToggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  moreMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    moreMenu.classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!moreMenu.contains(e.target) && e.target !== moreMenuBtn) {
      moreMenu.classList.add('hidden');
    }
  });

  exportTxtBtn.addEventListener('click', () => {
    moreMenu.classList.add('hidden');
    downloadFile('txt');
  });

  exportMdBtn.addEventListener('click', () => {
    moreMenu.classList.add('hidden');
    downloadFile('md');
  });

  importFileBtn.addEventListener('click', () => {
    moreMenu.classList.add('hidden');
    fileImportInput.click();
  });

  fileImportInput.addEventListener('change', async () => {
    const file = fileImportInput.files && fileImportInput.files[0];
    fileImportInput.value = '';
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      showToast('文件过大（限制 4MB 以内）');
      return;
    }
    const text = await file.text();
    if (editor.value.trim() && !confirm(`导入「${file.name}」将覆盖当前内容（旧内容会自动保留到历史快照），继续吗？`)) {
      return;
    }
    editor.value = text;
    updateStats();
    state.hasUnsavedChanges = true;
    await saveCurrentNote({ forceSnapshot: true, immediate: true });
    showToast(`已导入 ${file.name}`);
  });

  clearNoteBtn.addEventListener('click', async () => {
    moreMenu.classList.add('hidden');
    if (!editor.value) return;
    if (!confirm('确定清空当前记事本内容吗？（清空前会自动保存到历史快照）')) return;
    editor.value = '';
    updateStats();
    state.hasUnsavedChanges = true;
    await saveCurrentNote({ forceSnapshot: true, immediate: true });
    showToast('已清空内容');
  });

  deleteNoteBtn.addEventListener('click', async () => {
    moreMenu.classList.add('hidden');
    if (state.currentNoteId === 'default') return;
    if (!confirm(`确定永久删除「${state.currentNote?.title || state.currentNoteId}」吗？`)) return;
    if (state.localMode) {
      const store = loadLocalStore();
      delete store[state.currentNoteId];
      saveLocalStore(store);
      state.notes = localListSummaries(store);
      renderCurrentNote(store.default);
      showToast('记事本已删除');
      return;
    }
    try {
      await apiFetch(`/api/notes/${encodeURIComponent(state.currentNoteId)}`, { method: 'DELETE' });
      showToast('记事本已删除');
      await loadNotesList();
      await loadNote('default', false);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.getAttribute('data-close'));
      if (target) closeModal(target);
    });
  });

  [shareModal, historyModal].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop);
    });
  });

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = authTokenInput.value.trim();
    if (!token) return;
    state.accessToken = token;
    localStorage.setItem('syncpad:token', token);
    try {
      const info = await apiFetch('/api/info');
      if (info.authRequired && !info.authorized) {
        authErrorText.textContent = '口令不正确，请重试';
        authErrorText.classList.remove('hidden');
        return;
      }
      closeModal(authModal);
      await bootstrap();
    } catch (err) {
      authErrorText.textContent = err.message || '验证失败';
      authErrorText.classList.remove('hidden');
    }
  });

  // Bootstrap
  async function bootstrap() {
    initAppearance();
    setSyncStatus('connecting', '连接中…');

    // If built for static hosting (e.g. AWS Amplify) with no backend configured yet, go straight to local mode
    if (buildConfig.staticModeHint && !state.apiBase) {
      enterLocalMode();
      return;
    }

    try {
      const info = await apiFetch('/api/info');
      state.localMode = false;
      localModeBanner.classList.add('hidden');
      state.serverInfo = info;
      if (info.authRequired && !info.authorized) {
        openAuthModal();
        return;
      }
      await loadNotesList();
      await loadNote(state.currentNoteId, state.currentNoteId !== 'default');
      connectSSE();
    } catch (err) {
      if (err.message === 'Unauthorized') return;
      if (err.isStaticHost || !state.apiBase) {
        enterLocalMode();
        return;
      }
      enterLocalMode();
      showToast('无法连接配置的同步后端，已切换为本地模式', 3200);
    }
  }

  bootstrap();
})();
