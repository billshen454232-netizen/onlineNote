(() => {
  'use strict';

  const SAVE_DEBOUNCE_MS = 220;
  const TITLE_DEBOUNCE_MS = 350;
  const TYPING_THROTTLE_MS = 1400;
  const TYPING_HIDE_MS = 2400;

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
  const tokenShareSection = $('tokenShareSection');
  const copyTokenUrlBtn = $('copyTokenUrlBtn');
  const logoutTokenBtn = $('logoutTokenBtn');
  const sharePortTip = $('sharePortTip');
  const sharePortText = $('sharePortText');

  const historyModal = $('historyModal');
  const historyList = $('historyList');
  const authModal = $('authModal');
  const authForm = $('authForm');
  const authTokenInput = $('authTokenInput');
  const authErrorText = $('authErrorText');
  const toastEl = $('toast');

  function readInitialToken() {
    const url = new URL(location.href);
    const queryToken = url.searchParams.get('token');
    if (queryToken) {
      localStorage.setItem('syncpad:token', queryToken);
      url.searchParams.delete('token');
      history.replaceState(null, '', url.toString());
      return queryToken;
    }
    return localStorage.getItem('syncpad:token') || '';
  }

  // Application state
  const state = {
    accessToken: readInitialToken(),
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
    serverInfo: { urls: [], port: null, authRequired: false },
  };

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
      url.pathname = '/';
      url.searchParams.delete('note');
    } else {
      url.pathname = '/';
      url.searchParams.set('note', noteId);
    }
    history.replaceState(null, '', url.toString());
  }

  function showToast(message, duration = 2000) {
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
    const res = await fetch(path, Object.assign({}, options, { headers }));
    if (res.status === 401) {
      openAuthModal('访问口令无效或未提供，请重新输入');
      throw new Error('Unauthorized');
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

      const activeDevices = (state.presence.perNote && state.presence.perNote[note.id]) || 0;
      if (activeDevices > 0) {
        const badge = document.createElement('span');
        badge.className = 'note-item-badge';
        badge.textContent = `${activeDevices} 在线`;
        top.appendChild(badge);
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

    editor.value = note.content || '';
    state.hasUnsavedChanges = false;
    versionInfo.textContent = `v${note.version || 1}`;
    lastSavedText.textContent = `已保存 ${formatTime(note.updatedAt)}`;
    setSyncStatus('synced', '已同步');
    updateStats();
    updatePresenceUI();
    renderNoteList();
  }

  async function loadNotesList() {
    const data = await apiFetch('/api/notes');
    state.notes = data.notes || [];
    renderNoteList();
  }

  async function loadNote(noteId, autoCreate = false) {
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

  async function saveCurrentNote({ forceSnapshot = false, immediate = false } = {}) {
    if (!state.currentNote) return;
    if (state.isComposing && !immediate) {
      scheduleSave(SAVE_DEBOUNCE_MS);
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
    const headers = { 'Content-Type': 'application/json' };
    if (state.accessToken) headers['X-Access-Token'] = state.accessToken;
    try {
      fetch(`/api/notes/${encodeURIComponent(state.currentNoteId)}`, {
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

  function connectSSE() {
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

    const es = new EventSource(`/api/events?${params.toString()}`);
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

  function buildCurrentShareUrl(includeToken = false) {
    const url = new URL(location.origin + '/');
    if (state.currentNoteId !== 'default') {
      url.searchParams.set('note', state.currentNoteId);
    }
    if (includeToken && state.accessToken) {
      url.searchParams.set('token', state.accessToken);
    }
    return url.toString();
  }

  async function openShareModal() {
    try {
      const info = await apiFetch('/api/info');
      state.serverInfo = info;
    } catch {
      // use cached info
    }

    shareUrlList.innerHTML = '';

    const suffix = state.currentNoteId === 'default' ? '' : `/?note=${encodeURIComponent(state.currentNoteId)}`;
    const urls = new Set([location.origin + (suffix || '/')]);
    const lanUrls = Array.isArray(state.serverInfo.urls) ? state.serverInfo.urls : [];
    for (const u of lanUrls) {
      urls.add(u.replace(/\/$/, '') + suffix);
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

    const showTokenTools = Boolean(state.serverInfo.authRequired && state.accessToken);
    tokenShareSection.classList.toggle('hidden', !showTokenTools);

    const showPortHint = lanUrls.length > 0 && Boolean(state.serverInfo.port);
    if (showPortHint) {
      sharePortText.textContent = String(state.serverInfo.port);
    }
    sharePortTip.classList.toggle('hidden', !showPortHint);

    openModal(shareModal);
  }

  async function openHistoryModal() {
    historyList.innerHTML = '<div class="history-empty">加载中…</div>';
    openModal(historyModal);
    try {
      const data = await apiFetch(`/api/notes/${encodeURIComponent(state.currentNoteId)}`);
      const history = (data.note && data.note.history) ? [...data.note.history].reverse() : [];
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
    setSyncStatus('syncing', '等待同步…');
    try {
      localStorage.setItem(
        draftKey(state.currentNoteId),
        JSON.stringify({ content: editor.value, updatedAt: Date.now() })
      );
    } catch {
      // ignore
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
    } else if (document.visibilityState === 'visible' && state.currentNote) {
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

  copyTokenUrlBtn.addEventListener('click', async () => {
    const ok = await copyText(buildCurrentShareUrl(true));
    showToast(ok ? '已复制免密直达链接' : '复制失败');
  });

  logoutTokenBtn.addEventListener('click', () => {
    if (!confirm('清除本机保存的访问口令后需要重新输入才能同步，确定继续吗？')) return;
    localStorage.removeItem('syncpad:token');
    state.accessToken = '';
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    closeModal(shareModal);
    location.reload();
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

  async function bootstrap() {
    initAppearance();
    setSyncStatus('connecting', '连接中…');

    try {
      const info = await apiFetch('/api/info');
      state.serverInfo = info;
      if (info.authRequired && !info.authorized) {
        openAuthModal();
        return;
      }
      await loadNotesList();
      await loadNote(state.currentNoteId, state.currentNoteId !== 'default');
      connectSSE();
    } catch (err) {
      if (err.message !== 'Unauthorized') {
        setSyncStatus('offline', '无法连接服务器');
        showToast('连接服务器失败，请稍后重试', 3500);
      }
    }
  }

  bootstrap();
})();
