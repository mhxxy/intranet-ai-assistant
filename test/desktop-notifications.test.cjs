'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createNotifier } = require('../desktop-notifications.cjs');

function fixture(t, options = {}) {
  const instances = [], calls = [], sent = [];
  let current;
  const window = {
    focused: false, minimized: false, destroyed: false,
    isDestroyed() { return this.destroyed; },
    isFocused() { return this.focused; },
    isMinimized() { return this.minimized; },
    restore() { calls.push('restore'); this.minimized = false; },
    show() { calls.push('show'); },
    focus() { calls.push('focus'); this.focused = true; },
    flashFrame(value) { calls.push(['flash', value]); },
    webContents: { isDestroyed: () => false, send: (...args) => sent.push(args) },
  };
  current = window;
  class Notification extends EventEmitter {
    static supported = true;
    static isSupported() { return this.supported; }
    constructor(settings) {
      super();
      if (options.constructorThrows) throw Error('native notification unavailable');
      this.settings = settings; this.shown = 0; this.closed = 0; instances.push(this);
    }
    show() {
      if (options.showThrows) throw Error('OS rejected toast');
      this.shown++;
      if (options.failedOnShow) this.emit('failed', {}, 'OS error');
    }
    close() { this.closed++; this.emit('close'); }
  }
  const notifier = createNotifier({ getWindow: () => current, Notification });
  t.after(() => notifier.dispose());
  return { notifier, window, instances, calls, sent, Notification, setWindow: value => { current = value; } };
}
const data = overrides => ({ id: 'job-1', kind: 'done', title: '任务完成', body: '打开查看执行结果。', chatId: 'chat-1', ...overrides });

test('system notifications show in foreground, background and minimized windows', t => {
  const { notifier, window, instances } = fixture(t);
  assert.equal(notifier.notify(data()), true);
  assert.deepEqual(instances[0].settings, { title: 'NextChat · 任务完成', body: '打开查看执行结果。' });
  window.focused = true;
  assert.equal(notifier.notify(data({ id: 'front' })), true);
  assert.equal(instances.length, 2);
  window.minimized = true;
  assert.equal(notifier.notify(data({ id: 'minimized' })), true);
  assert.equal(instances.length, 3);
});

test('click restores and focuses the window and sends only navigation data, never an approval', t => {
  const { notifier, window, instances, calls, sent } = fixture(t);
  window.minimized = true;
  const original = data({ kind: 'approval', approvalId: 'approval-1', resultId: 'result-1', command: 'secret command', approved: true });
  assert.equal(notifier.notify(original), true);
  original.approvalId = 'modified-after-notify';
  instances[0].emit('click');
  assert.deepEqual(calls, ['restore', 'show', 'focus', ['flash', false]]);
  assert.deepEqual(sent, [['activity:open', { id: 'job-1', kind: 'approval', title: '任务完成', body: '打开查看执行结果。', chatId: 'chat-1', approvalId: 'approval-1', resultId: 'result-1' }]]);
  assert.equal(instances[0].closed, 1);
  assert.equal(instances[0].listenerCount('click'), 0);
  instances[0].emit('click');
  assert.equal(sent.length, 1);
});

test('dismiss and native close invalidate stale approval clicks; replacement cannot remove the new notification', t => {
  const { notifier, instances, sent } = fixture(t);
  notifier.notify(data({ kind: 'approval', approvalId: 'a-1' }));
  const first = instances[0], staleClick = first.listeners('click')[0], staleClose = first.listeners('close')[0];
  assert.equal(notifier.dismiss('job-1'), true);
  assert.equal(notifier.dismiss('job-1'), false);
  staleClick(); assert.deepEqual(sent, []);
  notifier.notify(data());
  staleClose();
  assert.equal(notifier.dismiss('job-1'), true);
  notifier.notify(data());
  instances[2].emit('close');
  assert.equal(notifier.dismiss('job-1'), false);
  assert.equal(instances[2].listenerCount('click'), 0);
});

test('unsupported and native failures flash in the background without failing task execution', t => {
  const unsupported = fixture(t); unsupported.Notification.supported = false;
  assert.equal(unsupported.notifier.notify(data()), false);
  assert.deepEqual(unsupported.calls, [['flash', true]]);
  unsupported.window.focused = true;
  assert.equal(unsupported.notifier.notify(data()), false);
  assert.equal(unsupported.calls.length, 1);
  for (const options of [{ constructorThrows: true }, { showThrows: true }, { failedOnShow: true }]) {
    const failed = fixture(t, options);
    assert.equal(failed.notifier.notify(data()), false);
    assert.deepEqual(failed.calls, [['flash', true]]);
    assert.equal(failed.notifier.dismiss('job-1'), false);
  }
});

test('notification lifetime is bounded and dispose prevents stale clicks and future notifications', t => {
  const { notifier, instances, calls, sent } = fixture(t);
  for (let index = 0; index < 31; index++) notifier.notify(data({ id: `item-${index}` }));
  assert.equal(instances[0].closed, 1);
  assert.equal(instances[0].listenerCount('click'), 0);
  assert.equal(notifier.dismiss('item-0'), false);
  const staleClick = instances[30].listeners('click')[0];
  notifier.dispose();
  staleClick();
  assert.deepEqual(sent, []);
  assert.ok(instances.every(item => item.closed === 1));
  assert.equal(notifier.notify(data()), false);
  assert.deepEqual(calls, [['flash', false]]);
});

test('invalid payloads and oversized fields are ignored, while valid limits and all notification kinds work', t => {
  const { notifier, instances, calls } = fixture(t);
  const invalid = [null, [], {}, data({ id: '' }), data({ id: 'a'.repeat(101) }), data({ id: 'a\nb' }), data({ kind: 'approve' }), data({ title: 'a'.repeat(101) }), data({ body: 'a'.repeat(241) }), data({ body: 123 }), data({ chatId: null }), data({ approvalId: 'a'.repeat(101) }), data({ resultId: '' })];
  for (const payload of invalid) assert.equal(notifier.notify(payload), false);
  assert.equal(instances.length, 0); assert.deepEqual(calls, []);
  for (const kind of ['done', 'approval', 'error', 'reminder']) assert.equal(notifier.notify(data({ id: kind + '-'.repeat(90), kind, title: 'a'.repeat(100), body: 'a'.repeat(240) })), true);
});

test('a window closed before click and throwing window APIs cannot interrupt notifications', t => {
  const { notifier, window, instances, setWindow, sent } = fixture(t);
  notifier.notify(data());
  setWindow(null);
  assert.doesNotThrow(() => instances[0].emit('click'));
  assert.deepEqual(sent, []);
  setWindow(window);
  window.show = window.focus = window.flashFrame = () => { throw Error('window unavailable'); };
  notifier.notify(data());
  assert.doesNotThrow(() => instances[1].emit('click'));
  assert.equal(sent.length, 1);
});
