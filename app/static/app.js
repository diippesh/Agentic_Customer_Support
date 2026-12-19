/* HelpHive UI logic. Server and user text is always inserted with textContent; the only innerHTML is a static logo. */
(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);

  // Small DOM helper: h('div', {class: 'x', text: 'hi'}, child1, child2)
  const h = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    kids.flat().forEach((kid) => {
      if (kid == null) return;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    });
    return node;
  };

  const chat = $('#chat');
  const form = $('#form');
  const input = $('#question');
  const sendBtn = $('#send');
  const approval = $('#approval');
  const suggestions = $('#suggestions');

  const SUGGESTIONS = [
    'Where is ORD-1002?',
    'Refund ORD-1002',
    'What is the return window?',
    'Is there a shipping fee?',
    'My name is Alex',
    'What is my name?',
  ];

  // Agent steps as stored in the events table -> label + colour class.
  const KINDS = {
    supervisor: ['Supervisor', 'k-sup'],
    order_agent: ['Order agent', 'k-ord'],
    policy_agent: ['Policy agent', 'k-pol'],
    approval_decision: ['Human decision', 'k-app'],
    answer_agent: ['Answer agent', 'k-ans'],
    guardrail_blocked: ['Guardrail blocked', 'k-bad'],
    error: ['Error', 'k-bad'],
    knowledge_seeded: ['Knowledge seeded', 'k-pol'],
  };

  const PROVIDER_LABELS = {
    llm: { bedrock: 'AWS Bedrock (Nova)', gemini: 'Google Gemini' },
    embedding: { bedrock: 'Titan embeddings', pinecone: 'e5 embeddings' },
  };

  let thread = null;
  let busy = false;
  let pendingApproval = false;
  let activeTab = 'trace';

  // ---------- Chat ----------
  const aiAvatar = () => {
    const wrap = h('div', { class: 'avatar' });
    wrap.innerHTML =
      '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3l14.7 8.5v17L20 37 5.3 28.5v-17z" fill="#f5b83d"/>' +
      '<circle cx="20" cy="20" r="3.2" fill="#1b1204"/></svg>'; // static markup only, no user data
    return wrap;
  };

  const scrollDown = () => { chat.scrollTop = chat.scrollHeight; };

  function addMessage(role, text, meta, extraClass) {
    const body = h('div', {}, h('div', { class: 'bubble', text }));
    if (meta) body.append(h('div', { class: 'meta', text: meta }));
    const row = h('div', { class: 'msg ' + role + (extraClass ? ' ' + extraClass : '') },
      role === 'ai' ? aiAvatar() : h('div', { class: 'avatar', text: 'You' }), body);
    chat.append(row);
    scrollDown();
    return row;
  }

  function showTyping() {
    const row = h('div', { class: 'msg ai', id: 'typing' }, aiAvatar(),
      h('div', {}, h('div', { class: 'bubble' }, h('span', { class: 'typing' }, h('span'), h('span'), h('span')))));
    chat.append(row);
    scrollDown();
  }
  const hideTyping = () => { const t = $('#typing'); if (t) t.remove(); };

  const formatMs = (ms) => (ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s');

  function setBusy(value) {
    busy = value;
    sendBtn.disabled = value || pendingApproval;
    input.disabled = value || pendingApproval;
    $('#yes').disabled = value;
    $('#no').disabled = value;
  }

  function setApproval(value) {
    pendingApproval = value;
    approval.classList.toggle('hidden', !value);
    input.placeholder = value
      ? 'Waiting for the human reviewer…'
      : 'Ask about an order, a policy, or request a refund…';
    setBusy(busy);
  }

  function renderSuggestions() {
    suggestions.replaceChildren(...SUGGESTIONS.map((text) =>
      h('button', { class: 'suggestion', type: 'button', text, onclick: () => send(text) })));
  }

  function welcome() {
    chat.replaceChildren();
    addMessage('ai',
      "Hi, I'm HelpHive. A team of agents tracks your orders, answers policy questions and routes refunds " +
      'to a human reviewer. Try one of the suggestions below.');
    renderSuggestions();
  }

  async function post(url, data) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    let payload = {};
    try { payload = await response.json(); } catch (_) { /* non-JSON error body */ }
    if (!response.ok) {
      throw new Error(typeof payload.detail === 'string' ? payload.detail : 'Request failed (' + response.status + ')');
    }
    return payload;
  }

  function renderResult(result, elapsed) {
    thread = result.thread_id;
    $('#threadLabel').textContent = 'Case ' + thread.slice(0, 8);
    if (result.status === 'approval_required') {
      const a = result.approval || {};
      $('#approvalText').textContent =
        'Order ' + a.order_id + ' · $' + Number(a.amount).toFixed(2) + ' · ' + (a.reason || '');
      setApproval(true);
      addMessage('ai', 'A human reviewer must approve this refund before anything changes.', formatMs(elapsed));
    } else {
      setApproval(false);
      addMessage('ai', result.answer, formatMs(elapsed));
    }
    refreshSide();
  }

  async function send(text) {
    const question = (text || '').trim();
    if (!question || busy || pendingApproval) return;
    suggestions.replaceChildren();
    input.value = '';
    addMessage('user', question, new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    setBusy(true);
    showTyping();
    const started = performance.now();
    try {
      renderResult(await post('/api/chat', { question, thread_id: thread }), performance.now() - started);
    } catch (err) {
      addMessage('ai', 'Something went wrong: ' + err.message, null, 'error');
    } finally {
      hideTyping();
      setBusy(false);
      if (!pendingApproval) input.focus();
    }
  }

  async function decide(approved) {
    if (busy || !thread) return;
    setBusy(true);
    showTyping();
    const started = performance.now();
    try {
      renderResult(await post('/api/approve', { thread_id: thread, approved }), performance.now() - started);
    } catch (err) {
      addMessage('ai', 'Something went wrong: ' + err.message, null, 'error');
    } finally {
      hideTyping();
      setBusy(false);
      if (!pendingApproval) input.focus();
    }
  }

  // ---------- Side panel ----------
  const empty = (text) => h('div', { class: 'empty', text });

  async function loadEvents() {
    const box = $('#events');
    if (!thread) { box.replaceChildren(empty('Send a message to watch the agents work.')); return; }
    try {
      const response = await fetch('/api/events/' + encodeURIComponent(thread));
      const rows = await response.json();
      if (!rows.length) { box.replaceChildren(empty('No agent activity yet.')); return; }
      box.replaceChildren(...rows.map((row) => {
        const [label, cls] = KINDS[row.kind] || [row.kind, 'k-sup'];
        const detail = row.detail || {};
        const chips = [];
        let quote = null;
        for (const [key, value] of Object.entries(detail)) {
          if (key === 'answer_preview') { quote = String(value); continue; }
          chips.push(h('span', { class: 'kv' }, h('b', { text: key.replace(/_/g, ' ') }), String(value)));
        }
        const time = new Date(row.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        return h('div', { class: 'event ' + cls },
          h('div', { class: 'head' }, h('span', { class: 'name', text: label }), h('span', { class: 'time', text: time })),
          chips.length ? h('div', { class: 'kvs' }, chips) : null,
          quote ? h('p', { class: 'quote', text: quote }) : null);
      }));
      box.scrollTop = box.scrollHeight;
    } catch (_) {
      box.replaceChildren(empty('Could not load the trace.'));
    }
  }

  async function loadOrders() {
    const box = $('#orders');
    try {
      const response = await fetch('/api/orders');
      const data = await response.json();
      box.replaceChildren(...data.orders.map((order) =>
        h('button', {
          class: 'order-row', type: 'button', title: 'Ask about ' + order.id,
          onclick: () => { input.value = 'Where is ' + order.id + '?'; input.focus(); },
        },
        h('div', {},
          h('div', {}, h('span', { class: 'id', text: order.id }), order.refunded ? h('span', { class: 'badge', text: 'refunded' }) : null),
          h('div', { class: 'status', text: order.status })),
        h('span', { class: 'amount', text: '$' + Number(order.amount).toFixed(2) }))));
    } catch (_) {
      box.replaceChildren(empty('Could not load orders.'));
    }
  }

  async function loadMemory() {
    const box = $('#memory');
    if (!thread) { box.replaceChildren(empty('Facts you share, like your name or preferences, appear here.')); return; }
    try {
      const response = await fetch('/api/memory/' + encodeURIComponent(thread));
      const data = await response.json();
      const entries = Object.entries(data.facts || {});
      if (!entries.length) { box.replaceChildren(empty('Nothing remembered yet. Try “My name is Alex”.')); return; }
      box.replaceChildren(
        ...entries.map(([key, value]) => h('div', { class: 'mem-row' },
          h('span', { class: 'k', text: key.replace(/_/g, ' ') }), h('span', { class: 'v', text: String(value) }))),
        h('p', { class: 'mem-note', text: 'Saved per case in Postgres and as vectors in Pinecone (namespace ' + data.namespace + ').' }));
    } catch (_) {
      box.replaceChildren(empty('Could not load memory.'));
    }
  }

  function refreshSide() {
    loadEvents();
    if (activeTab === 'orders') loadOrders();
    if (activeTab === 'memory') loadMemory();
  }

  function selectTab(name) {
    activeTab = name;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    ['trace', 'orders', 'memory'].forEach((n) => $('#panel-' + n).classList.toggle('hidden', n !== name));
    if (name === 'trace') loadEvents();
    if (name === 'orders') loadOrders();
    if (name === 'memory') loadMemory();
  }

  // ---------- Header: health + stack + theme ----------
  async function loadHealth() {
    const status = $('#status');
    const stack = $('#stack');
    try {
      const response = await fetch('/api/health');
      const data = await response.json();
      status.dataset.state = data.ok ? 'ok' : 'bad';
      status.lastElementChild.textContent = data.ok ? 'All systems ready' : 'Starting up';
      const llm = PROVIDER_LABELS.llm[data.llm_provider] || data.llm_provider;
      const emb = PROVIDER_LABELS.embedding[data.embedding_provider] || data.embedding_provider;
      stack.replaceChildren(
        h('span', { class: 'chip accent' }, h('b', { text: 'LLM ' }), llm),
        h('span', { class: 'chip' }, h('b', { text: 'Embeddings ' }), emb),
        h('span', { class: 'chip' }, h('b', { text: 'LangGraph ' }), 'multi-agent'),
        h('span', { class: 'chip' }, h('b', { text: 'Pinecone ' }), 'vector memory'),
        h('span', { class: 'chip' }, h('b', { text: 'Guardrails ' }), data.guardrails ? 'NeMo on' : 'regex only'),
        h('span', { class: 'chip' }, h('b', { text: 'Human ' }), 'approves refunds'));
    } catch (_) {
      status.dataset.state = 'bad';
      status.lastElementChild.textContent = 'Server unreachable';
    }
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('helphive-theme', theme); } catch (_) { /* storage may be blocked */ }
  }

  // ---------- Wire up ----------
  form.addEventListener('submit', (event) => { event.preventDefault(); send(input.value); });
  $('#yes').addEventListener('click', () => decide(true));
  $('#no').addEventListener('click', () => decide(false));
  $('#new').addEventListener('click', () => {
    thread = null;
    $('#threadLabel').textContent = 'New case';
    setApproval(false);
    welcome();
    refreshSide();
    input.focus();
  });
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => selectTab(t.dataset.tab)));
  $('#theme').addEventListener('click', () =>
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

  try {
    const saved = localStorage.getItem('helphive-theme');
    if (saved === 'light' || saved === 'dark') applyTheme(saved);
  } catch (_) { /* ignore */ }

  welcome();
  loadEvents();
  loadHealth();
  input.focus();
})();
