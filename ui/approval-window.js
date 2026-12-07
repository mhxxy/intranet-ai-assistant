(() => {
  'use strict';
  const panel = document.getElementById('agentApproval');
  if (!panel) return;
  const heading = panel.querySelector('.approval-heading');
  const headingActions = panel.querySelector('.approval-heading-actions');
  const codeHeading = panel.querySelector('.approval-code-heading');
  if (!heading || !headingActions || !codeHeading) return;

  panel.classList.add('approval-window');
  heading.tabIndex = 0;
  heading.setAttribute('role', 'group');
  heading.setAttribute('aria-label', '移动操作确认面板，使用方向键移动，Home 键居中');
  heading.title = '拖动标题可移动面板；聚焦标题后可用方向键移动';
  const hint = document.createElement('span');
  hint.className = 'approval-move-hint';
  hint.textContent = '拖动标题可移动';
  heading.firstElementChild.append(hint);

  function button(id, text, label) {
    const item = document.createElement('button');
    item.id = id; item.type = 'button'; item.textContent = text;
    item.title = label; item.setAttribute('aria-label', label);
    return item;
  }
  const center = button('approvalCenter', '⊡', '居中并恢复默认大小');
  headingActions.prepend(center);
  const wrap = button('approvalWrap', '自动换行', '代码自动换行');
  wrap.setAttribute('aria-pressed', 'false');
  const codeActions = document.createElement('div');
  codeActions.className = 'approval-code-actions';
  codeActions.append(wrap);
  const copy = document.getElementById('approvalCopy');
  if (copy) codeActions.append(copy);
  codeHeading.append(codeActions);
  const resize = button('approvalResizeHandle', '↘', '调整确认面板大小，可拖动或使用方向键');
  panel.append(resize);

  let geometry = null;
  let gesture = null;
  function bounds() {
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    // Keep the app's title bar and the entire review panel reachable.
    const left = Math.min(12, width / 4), top = Math.min(48, height / 4);
    return { left, top, right: width - left, bottom: height - Math.min(12, height / 4) };
  }
  const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
  function constrain(value) {
    const area = bounds(), availableWidth = area.right - area.left, availableHeight = area.bottom - area.top;
    const width = clamp(value.width, Math.min(420, availableWidth), availableWidth);
    const height = clamp(value.height, Math.min(320, availableHeight), availableHeight);
    return { x: clamp(value.x, area.left, area.right - width), y: clamp(value.y, area.top, area.bottom - height), width, height };
  }
  function paint(value) {
    geometry = constrain(value);
    panel.style.transform = 'none';
    panel.style.left = geometry.x + 'px';
    panel.style.top = geometry.y + 'px';
    panel.style.width = geometry.width + 'px';
    panel.style.height = geometry.height + 'px';
  }
  function reset() {
    finishGesture();
    const area = bounds(), width = Math.min(720, area.right - area.left), height = Math.min(560, area.bottom - area.top);
    paint({ x: (area.left + area.right - width) / 2, y: (area.top + area.bottom - height) / 2, width, height });
  }
  function ensureGeometry() { if (geometry) paint(geometry); else reset(); }
  center.addEventListener('click', reset);
  wrap.addEventListener('click', () => {
    const active = panel.classList.toggle('approval-wrap');
    wrap.setAttribute('aria-pressed', String(active));
  });

  function startGesture(event, kind) {
    if (event.button !== 0 || !event.isPrimary || !panel.open) return;
    if (kind === 'move' && event.target.closest('button, a, input, select, textarea')) return;
    ensureGeometry();
    finishGesture();
    gesture = { kind, pointerId: event.pointerId, target: event.currentTarget, x: event.clientX, y: event.clientY, initial: { ...geometry } };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    panel.classList.add(kind === 'move' ? 'approval-moving' : 'approval-resizing');
    event.preventDefault();
  }
  function moveGesture(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const { initial, kind } = gesture, dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (kind === 'move') paint({ ...initial, x: initial.x + dx, y: initial.y + dy });
    else {
      const area = bounds();
      paint({ ...initial, width: Math.min(initial.width + dx, area.right - initial.x), height: Math.min(initial.height + dy, area.bottom - initial.y) });
    }
    event.preventDefault();
  }
  function finishGesture(event) {
    if (!gesture || (event && event.pointerId !== undefined && event.pointerId !== gesture.pointerId)) return;
    const previous = gesture; gesture = null;
    panel.classList.remove('approval-moving', 'approval-resizing');
    if (previous.target.hasPointerCapture(previous.pointerId)) previous.target.releasePointerCapture(previous.pointerId);
  }
  heading.addEventListener('pointerdown', event => startGesture(event, 'move'));
  resize.addEventListener('pointerdown', event => startGesture(event, 'resize'));
  heading.addEventListener('lostpointercapture', finishGesture);
  resize.addEventListener('lostpointercapture', finishGesture);
  window.addEventListener('pointermove', moveGesture, { passive: false });
  window.addEventListener('pointerup', finishGesture);
  window.addEventListener('pointercancel', finishGesture);
  window.addEventListener('blur', finishGesture);

  function keyboardAdjust(event, kind) {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Home') { event.preventDefault(); reset(); return; }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction) return;
    event.preventDefault(); ensureGeometry();
    const step = event.shiftKey ? 40 : 10, dx = direction[0] * step, dy = direction[1] * step;
    if (kind === 'move') paint({ ...geometry, x: geometry.x + dx, y: geometry.y + dy });
    else {
      const area = bounds();
      paint({ ...geometry, width: Math.min(geometry.width + dx, area.right - geometry.x), height: Math.min(geometry.height + dy, area.bottom - geometry.y) });
    }
  }
  heading.addEventListener('keydown', event => keyboardAdjust(event, 'move'));
  resize.addEventListener('keydown', event => keyboardAdjust(event, 'resize'));
  window.addEventListener('resize', () => { finishGesture(); if (geometry) paint(geometry); });
  new MutationObserver(() => {
    if (panel.open) ensureGeometry(); else finishGesture();
  }).observe(panel, { attributes: true, attributeFilter: ['open'] });
  if (panel.open) ensureGeometry();
})();
