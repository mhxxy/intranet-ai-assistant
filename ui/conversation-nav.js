(() => {
  'use strict';
  const conversation = document.getElementById('conversation');
  const main = conversation?.parentElement;
  if (!conversation || !main) return;
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(id, text, label) {
    const node = element('button', '', text); node.type = 'button'; node.id = id;
    node.setAttribute('aria-label', label || text); return node;
  }
  const root = element('div', 'conversation-navigation'); root.id = 'conversationNavigation';
  const toolbar = element('div', 'conversation-nav-toolbar');
  const toggle = button('conversationNavToggle', '对话目录 · 0', '打开当前对话目录');
  toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', 'conversationNavPanel');
  const latest = button('conversationJumpLatest', '↓ 最新', '跳到最新消息');
  toolbar.append(toggle, latest);
  const rail = element('div', 'conversation-turn-rail'); rail.id = 'conversationTurnRail';
  rail.setAttribute('role', 'toolbar'); rail.setAttribute('aria-orientation', 'vertical'); rail.setAttribute('aria-label', '按提问轮次定位，使用上下方向键选择');
  const preview = element('div', 'conversation-turn-preview'); preview.id = 'conversationTurnPreview'; preview.hidden = true;
  preview.setAttribute('role', 'tooltip');
  const previewMeta = element('small'), previewQuestion = element('strong'), previewAnswer = element('p'), previewHint = element('span', 'conversation-preview-hint', '点击刻度，定位这轮对话');
  preview.append(previewMeta, previewQuestion, previewAnswer, previewHint);
  const panel = element('section', 'conversation-nav-panel'); panel.id = 'conversationNavPanel'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', '当前对话目录');
  const panelHeading = element('div', 'conversation-nav-heading');
  const panelTitle = element('strong', '', '当前对话');
  const close = button('conversationNavClose', '×', '关闭对话目录');
  panelHeading.append(panelTitle, close);
  const search = element('input', 'conversation-nav-search'); search.id = 'conversationNavSearch'; search.type = 'search';
  search.placeholder = '搜索这段对话中的问题或回答'; search.setAttribute('aria-label', search.placeholder);
  const count = element('small', 'conversation-nav-count'); count.setAttribute('role', 'status');
  const list = element('div', 'conversation-turn-list'); list.id = 'conversationTurnList';
  const empty = element('p', 'conversation-nav-empty');
  panel.append(panelHeading, search, count, list, empty);
  root.append(toolbar, rail, preview, panel); main.append(root);

  let chatId = null, turns = [], current = -1, railKey = '', running = false;
  let previewIndex = -1, previewSource = null, previewTimer, animationFrame;
  let highlightedIndex = -1, highlightUntil = 0, highlightTimer;
  const plain = value => String(value || '').replace(/\s+/g, ' ').trim();
  const articleFor = turn => conversation.querySelector(`article[data-message-index="${turn.messageIndex}"]`);
  function answerFor(turn) {
    return turn.answer || (running && turn.ordinal === turns.length - 1 ? '正在生成回答…' : '暂未收到回答');
  }
  function collect(messages) {
    const result = [];
    for (const [index, message] of messages.entries()) {
      if (message.role === 'user') result.push({ ordinal: result.length, messageIndex: index, question: plain(message.content) || '未命名提问', answer: '' });
      else if (message.role === 'assistant' && result.length) {
        const answer = plain(message.content) || (message.kind === 'image' && message.src ? '已生成图片' : '');
        if (answer) result[result.length - 1].answer += (result[result.length - 1].answer ? ' ' : '') + answer;
      }
    }
    return result;
  }
  function hidePreview() {
    clearTimeout(previewTimer); preview.hidden = true; previewIndex = -1;
    previewSource?.removeAttribute('aria-describedby'); previewSource = null;
  }
  function positionPreview() {
    if (preview.hidden || !previewSource?.isConnected) return;
    const rect = conversation.getBoundingClientRect(), source = previewSource.getBoundingClientRect();
    preview.style.width = Math.max(120, Math.min(340, rect.width - 58)) + 'px';
    preview.style.maxHeight = Math.max(60, rect.height - 60) + 'px';
    const y = source.top - rect.top + source.height / 2 - preview.offsetHeight / 2;
    preview.style.top = Math.max(46, Math.min(y, rect.height - preview.offsetHeight - 8)) + 'px';
  }
  function showPreview(index, source) {
    const turn = turns[index]; if (!turn || !panel.hidden) return;
    clearTimeout(previewTimer);
    if (previewSource !== source) previewSource?.removeAttribute('aria-describedby');
    previewIndex = index; previewSource = source; source.setAttribute('aria-describedby', preview.id);
    previewMeta.textContent = `第 ${index + 1} / ${turns.length} 轮${running && index === turns.length - 1 ? ' · 进行中' : ''}`;
    previewQuestion.textContent = turn.question.slice(0,220);
    previewAnswer.textContent = answerFor(turn).slice(0,420);
    preview.hidden = false; positionPreview();
  }
  function delayedPreviewHide() { clearTimeout(previewTimer); previewTimer = setTimeout(hidePreview, 120); }
  preview.addEventListener('pointerenter', () => clearTimeout(previewTimer));
  preview.addEventListener('pointerleave', delayedPreviewHide);
  function closePanel(restoreFocus = false) {
    panel.hidden = true; toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus({ preventScroll: true });
  }
  function revealTick(tick) {
    if (!tick) return;
    if (tick.offsetTop < rail.scrollTop) rail.scrollTop = tick.offsetTop;
    else if (tick.offsetTop + tick.offsetHeight > rail.scrollTop + rail.clientHeight) rail.scrollTop = tick.offsetTop + tick.offsetHeight - rail.clientHeight;
  }
  function markCurrent(index) {
    if (current === index) return;
    current = index;
    for (const node of rail.querySelectorAll('button')) {
      const selected = Number(node.dataset.turnIndex) === index;
      node.setAttribute('aria-current', selected ? 'step' : 'false'); node.tabIndex = selected ? 0 : -1;
    }
    if (index < 0 && rail.firstElementChild) rail.firstElementChild.tabIndex = 0;
    for (const row of list.querySelectorAll('button')) row.setAttribute('aria-current', Number(row.dataset.turnIndex) === index ? 'step' : 'false');
    // Scroll only the narrow rail, never the app or the conversation.
    const tick = rail.querySelector(`[data-turn-index="${index}"]`);
    revealTick(tick);
  }
  function updateCurrent() {
    if (!turns.length) { markCurrent(-1); return; }
    const rect = conversation.getBoundingClientRect(); let index = 0;
    for (const turn of turns) {
      const article = articleFor(turn);
      if (article && article.getBoundingClientRect().top <= rect.top + 78) index = turn.ordinal;
      else break;
    }
    if (conversation.scrollHeight > conversation.clientHeight + 5 && conversation.scrollTop + conversation.clientHeight >= conversation.scrollHeight - 10) index = turns.length - 1;
    markCurrent(index);
    latest.classList.toggle('at-latest', conversation.scrollTop + conversation.clientHeight >= conversation.scrollHeight - 12);
  }
  function layout() {
    const rect = conversation.getBoundingClientRect();
    root.style.left = rect.left + 'px'; root.style.top = rect.top + 'px';
    root.style.width = rect.width + 'px'; root.style.height = rect.height + 'px';
    panel.style.maxHeight = Math.max(80, rect.height - 58) + 'px';
    panel.style.width = Math.max(150, Math.min(400, rect.width - 58)) + 'px';
    positionPreview(); updateCurrent();
  }
  function scheduleLayout() { if (!animationFrame) animationFrame = requestAnimationFrame(() => { animationFrame = 0; layout(); }); }
  function highlight(index) {
    clearTimeout(highlightTimer); highlightedIndex = index; highlightUntil = Date.now() + 1600;
    for (const node of conversation.querySelectorAll('.conversation-jump-target')) node.classList.remove('conversation-jump-target');
    const article = conversation.querySelector(`article[data-message-index="${index}"]`);
    if (article) article.classList.add('conversation-jump-target');
    highlightTimer = setTimeout(() => {
      highlightedIndex = -1;
      for (const node of conversation.querySelectorAll('.conversation-jump-target')) node.classList.remove('conversation-jump-target');
    },1600);
  }
  function jump(index) {
    const turn = turns[index], article = turn && articleFor(turn); if (!article) return;
    closePanel(); hidePreview();
    const rect = conversation.getBoundingClientRect();
    conversation.scrollTo({ top: article.getBoundingClientRect().top - rect.top + conversation.scrollTop - 62,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    article.tabIndex = -1; article.focus({ preventScroll: true });
    highlight(turn.messageIndex); markCurrent(index);
  }
  function buildRail() {
    const focused = rail.contains(document.activeElement) ? Number(document.activeElement.dataset.turnIndex) : -1;
    rail.replaceChildren(); current = -1;
    for (const turn of turns) {
      const tick = element('button', 'conversation-turn-tick'); tick.type = 'button';
      tick.dataset.turnIndex = turn.ordinal; tick.dataset.messageIndex = turn.messageIndex; tick.tabIndex = turn.ordinal === 0 ? 0 : -1;
      tick.setAttribute('aria-label', `第 ${turn.ordinal + 1} 轮：${turn.question.slice(0,100)}`);
      tick.append(element('span'));
      tick.addEventListener('pointerenter', () => showPreview(turn.ordinal, tick));
      tick.addEventListener('pointerleave', delayedPreviewHide);
      tick.addEventListener('focus', () => showPreview(turn.ordinal, tick));
      tick.addEventListener('blur', delayedPreviewHide);
      tick.addEventListener('click', () => jump(turn.ordinal));
      tick.addEventListener('keydown', event => {
        const index = event.key === 'ArrowUp' ? turn.ordinal - 1 : event.key === 'ArrowDown' ? turn.ordinal + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? turns.length - 1 : null;
        if (index === null) return;
        event.preventDefault();
        const next = rail.querySelector(`[data-turn-index="${Math.max(0,Math.min(turns.length - 1,index))}"]`);
        revealTick(next); next?.focus({ preventScroll:true });
      });
      rail.append(tick);
    }
    if (focused >= 0) rail.querySelector(`[data-turn-index="${Math.min(focused,turns.length - 1)}"]`)?.focus({ preventScroll:true });
  }
  function renderList() {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = turns.filter(turn => !query || (turn.question + ' ' + turn.answer).toLocaleLowerCase().includes(query));
    count.textContent = query ? `找到 ${matches.length} / ${turns.length} 轮对话` : `共 ${turns.length} 轮 · 点击问题定位原文`;
    empty.hidden = matches.length > 0; empty.textContent = turns.length ? '没有匹配的问题或回答，试试其他关键词。' : '发送第一条消息后，这里会按提问整理对话。';
    const visible = new Set(matches.map(turn => String(turn.ordinal)));
    for (const row of [...list.children]) if (!visible.has(row.dataset.turnIndex)) row.remove();
    for (const [position,turn] of matches.entries()) {
      let row = list.querySelector(`[data-turn-index="${turn.ordinal}"]`);
      if (!row) {
        row = element('button', 'conversation-turn-row'); row.type = 'button'; row.dataset.turnIndex = turn.ordinal; row.dataset.messageIndex = turn.messageIndex;
        row.append(element('span','conversation-turn-number'),element('strong'),element('p'));
        row.addEventListener('click', () => jump(turn.ordinal));
      }
      row.children[0].textContent = String(turn.ordinal + 1);
      row.children[1].textContent = turn.question.slice(0,220);
      row.children[2].textContent = answerFor(turn).slice(0,260);
      row.setAttribute('aria-label', `跳到第 ${turn.ordinal + 1} 轮：${turn.question.slice(0,100)}`);
      row.setAttribute('aria-current', turn.ordinal === current ? 'step' : 'false');
      if (list.children[position] !== row) list.insertBefore(row,list.children[position] || null);
    }
  }
  toggle.addEventListener('click', () => {
    if (!panel.hidden) { closePanel(true); return; }
    hidePreview(); panel.hidden = false; toggle.setAttribute('aria-expanded','true'); renderList(); layout(); search.focus({ preventScroll:true });
  });
  close.addEventListener('click', () => closePanel(true));
  search.addEventListener('input', renderList);
  search.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('button')?.focus({ preventScroll:true }); }
    if (event.key === 'Enter') { event.preventDefault(); const first = list.querySelector('button'); if (first) jump(Number(first.dataset.turnIndex)); }
  });
  latest.addEventListener('click', () => { closePanel(); hidePreview(); conversation.scrollTo({ top:conversation.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); });
  conversation.addEventListener('scroll', () => { hidePreview(); scheduleLayout(); },{ passive:true });
  document.addEventListener('pointerdown', event => { if (!panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) closePanel(); });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (!panel.hidden) { event.preventDefault(); closePanel(true); }
    hidePreview();
  });
  new ResizeObserver(scheduleLayout).observe(conversation);
  new ResizeObserver(scheduleLayout).observe(main);
  window.addEventListener('resize', scheduleLayout);
  window.conversationNavigation = {
    render(value = {}) {
      const nextId = value.chatId || null;
      if (nextId !== chatId) { closePanel(); hidePreview(); search.value=''; highlightedIndex=-1; clearTimeout(highlightTimer); }
      chatId = nextId; running = !!value.running; turns = collect(Array.isArray(value.messages) ? value.messages : []);
      panelTitle.textContent = value.title || '当前对话'; panelTitle.title = panelTitle.textContent;
      toggle.textContent = `对话目录 · ${turns.length}`; latest.disabled = !turns.length; rail.hidden = !turns.length;
      document.body.classList.toggle('has-conversation-nav', turns.length > 0);
      const nextKey = chatId + '\n' + turns.map(turn => turn.messageIndex + ':' + turn.question).join('\n');
      if (nextKey !== railKey) { hidePreview(); railKey=nextKey; buildRail(); }
      if (!panel.hidden) renderList();
      if (previewIndex >= 0 && previewSource) showPreview(previewIndex,previewSource);
      if (highlightedIndex >= 0 && Date.now() < highlightUntil) conversation.querySelector(`article[data-message-index="${highlightedIndex}"]`)?.classList.add('conversation-jump-target');
      scheduleLayout();
    },
  };
  scheduleLayout();
})();
