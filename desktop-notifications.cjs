'use strict';

const KINDS = new Set(['done', 'approval', 'error', 'reminder']);
const FIELDS = ['id', 'kind', 'title', 'body', 'chatId', 'approvalId', 'resultId'];

function notificationData(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !KINDS.has(value.kind)) return null;
  const result = {};
  for (const field of FIELDS) {
    const item = value[field];
    if (['chatId', 'approvalId', 'resultId'].includes(field) && item === undefined) continue;
    const maximum = field === 'body' ? 240 : 100;
    if (typeof item !== 'string' || item.length > maximum || (field !== 'body' && !item.trim()) || item.includes('\0')) return null;
    if (field.endsWith('Id') || field === 'id') {
      if (/[\x00-\x1f\x7f]/.test(item)) return null;
    }
    result[field] = item;
  }
  return Object.freeze(result);
}

/** Native notifications are navigation only; approval remains in the application UI. */
function createNotifier({ getWindow, Notification } = {}) {
  const live = new Map();
  let disposed = false;

  function windowNow() {
    try {
      const window = typeof getWindow === 'function' ? getWindow() : null;
      return window && !window.isDestroyed?.() ? window : null;
    } catch { return null; }
  }
  function isBackground(window) {
    if (!window) return true;
    try { return window.isMinimized() || !window.isFocused(); }
    catch { return true; }
  }
  function flash(enabled) {
    const window = windowNow();
    if (!window || (enabled && !isBackground(window))) return;
    try { window.flashFrame(enabled); } catch {}
  }
  function detach(entry) {
    for (const [event, handler] of Object.entries(entry.handlers)) {
      try {
        if (typeof entry.notification.off === 'function') entry.notification.off(event, handler);
        else entry.notification.removeListener?.(event, handler);
      } catch {}
    }
  }
  function forget(entry, close) {
    if (live.get(entry.data.id) !== entry) return false;
    live.delete(entry.data.id);
    detach(entry);
    if (close) { try { entry.notification.close(); } catch {} }
    return true;
  }
  function dismiss(id) {
    if (typeof id !== 'string' || !id || id.length > 100) return false;
    const entry = live.get(id);
    return entry ? forget(entry, true) : false;
  }
  function notify(input) {
    if (disposed) return false;
    let data;
    try { data = notificationData(input); } catch { return false; }
    if (!data) return false;
    // Replace earlier copies even if the application is now focused.
    dismiss(data.id);
    // Windows owns presentation in both foreground and background.
    let entry;
    try {
      if (typeof Notification !== 'function' || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) {
        flash(true); return false;
      }
      const notification = new Notification({ title: `NextChat · ${data.title}`, body: data.body });
      entry = { notification, data, handlers: {} };
      entry.handlers.click = () => {
        if (!forget(entry, true) || disposed) return;
        const window = windowNow();
        if (!window) return;
        try { if (window.isMinimized()) window.restore(); } catch {}
        try { window.show(); } catch {}
        try { window.focus(); } catch {}
        flash(false);
        try {
          if (window.webContents && !window.webContents.isDestroyed?.()) window.webContents.send('activity:open', { ...data });
        } catch {}
      };
      entry.handlers.close = () => { forget(entry, false); };
      entry.handlers.failed = () => { if (forget(entry, true) && !disposed) flash(true); };
      live.set(data.id, entry);
      for (const [event, handler] of Object.entries(entry.handlers)) notification.on(event, handler);
      while (live.size > 30) dismiss(live.keys().next().value);
      notification.show();
      return live.get(data.id) === entry;
    } catch {
      if (entry) forget(entry, true);
      flash(true);
      return false;
    }
  }
  function dispose() {
    disposed = true;
    for (const id of [...live.keys()]) dismiss(id);
    flash(false);
  }
  return { notify, dismiss, dispose };
}

module.exports = { createNotifier };
