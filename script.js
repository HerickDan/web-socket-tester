let ws = null;
let stompConnected = false;
let stompSubs = {};
let subCounter = 0;
let stompMode = true;
let heartbeatInterval = null;

const $ = id => document.getElementById(id);
const logEl = $('log');
const statusDot = $('statusDot');
const statusText = $('statusText');
const urlInput = $('urlInput');
const loginInput = $('loginInput');
const passcodeInput = $('passcodeInput');
const heartbeatInput = $('heartbeatInput');
const subDestination = $('subDestination');
const subId = $('subId');
const sendDestination = $('sendDestination');
const msgInput = $('msgInput');
const connectBtn = $('connectBtn');
const disconnectBtn = $('disconnectBtn');
const subscribeBtn = $('subscribeBtn');
const sendBtn = $('sendBtn');
const clearBtn = $('clearBtn');
const subsList = $('subsList');
const noSubs = $('noSubs');
const stompCreds = $('stompCreds');

function log(tag, payload, tagClass) {
  const empty = logEl.querySelector('.empty-state');
  if (empty) empty.remove();
  const entry = document.createElement('div');
  entry.className = 'entry';
  const now = new Date();
  const time = now.toLocaleTimeString('pt-BR', { hour12: false }) + '.' + String(now.getMilliseconds()).padStart(3,'0');
  entry.innerHTML = `<span class="time">[${time}]</span><span class="tag ${tagClass}">${tag}</span><span class="payload">${payload}</span>`;
  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function setStatus(state) {
  statusDot.className = 'status ' + state;
  const labels = { connected: 'Conectado', disconnected: 'Desconectado', connecting: 'Conectando...' };
  statusText.textContent = labels[state] || state;
}

function stompEscape(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/:/g, '\\c');
}

function buildStompFrame(command, headers, body) {
  let frame = command + '\n';
  for (const [k, v] of Object.entries(headers || {})) {
    frame += k + ':' + v + '\n';
  }
  frame += '\n';
  if (body) frame += body;
  frame += '\0';
  return frame;
}

function sendStompFrame(command, headers, body) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  const frame = buildStompFrame(command, headers, body);
  ws.send(frame);
  const hdrStr = headers ? Object.entries(headers).map(([k,v]) => `${k}:${v}`).join(', ') : '';
  log(command, hdrStr ? `[${hdrStr}]${body ? ' — ' + body : ''}` : (body || ''), 'tag-send');
  return true;
}

function parseStompFrame(raw) {
  const idx = raw.indexOf('\n\n');
  if (idx === -1) return null;
  const headerLines = raw.substring(0, idx).split('\n');
  const cmd = headerLines[0].trim();
  const headers = {};
  for (let i = 1; i < headerLines.length; i++) {
    const line = headerLines[i];
    const ci = line.indexOf(':');
    if (ci > 0) headers[line.substring(0, ci)] = line.substring(ci + 1);
  }
  let body = raw.substring(idx + 2);
  if (body.endsWith('\0')) body = body.slice(0, -1);
  return { command: cmd, headers, body };
}

function formatStompFrame(f) {
  let s = `<span style="color:#60a5fa;font-weight:600;">${escapeHtml(f.command)}</span>`;
  const keys = Object.keys(f.headers);
  if (keys.length) {
    s += ' <span class="frame-header">' + keys.map(k => `${escapeHtml(k)}:${escapeHtml(f.headers[k])}`).join(' ') + '</span>';
  }
  if (f.body) {
    s += '\n' + escapeHtml(f.body);
  }
  return s;
}

function handleStompFrame(raw) {
  const f = parseStompFrame(raw);
  if (!f) {
    log('RAW', escapeHtml(raw), 'tag-system');
    return;
  }
  log(f.command, formatStompFrame(f), 'tag-' + f.command.toLowerCase());

  switch (f.command) {
    case 'CONNECTED':
      stompConnected = true;
      setStatus('connected');
      updateUI(true);
      updateSubsUI();
      if (f.headers['heart-beat']) {
        startHeartbeat(f.headers['heart-beat']);
      }
      break;
    case 'MESSAGE': {
      const sub = f.headers.subscription;
      const dest = f.headers.destination || '(sem destino)';
      if (sub && stompSubs[sub]) {
        stompSubs[sub].count++;
        updateSubsUI();
      }
      const receiptId = f.headers['receipt-id'];
      if (receiptId && f.command === 'RECEIPT') {
        log('RECEIPT', `Receipt: ${receiptId}`, 'tag-receipt');
      }
      break;
    }
    case 'RECEIPT':
      break;
    case 'ERROR':
      log('ERROR', f.body || '(sem detalhes)', 'tag-error');
      break;
  }
}

function startHeartbeat(serverHb) {
  stopHeartbeat();
  const parts = serverHb.split(',');
  const serverTx = parseInt(parts[0]) || 0;
  const serverRx = parseInt(parts[1]) || 0;
  const clientParts = heartbeatInput.value.split(',');
  const clientTx = parseInt(clientParts[0]) || 10000;
  const interval = Math.max(serverTx, clientTx);
  if (interval <= 0) return;
  heartbeatInterval = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send('\n');
    }
  }, interval);
}

function stopHeartbeat() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
}

function updateUI(connected) {
  msgInput.disabled = !connected;
  sendBtn.disabled = !connected;
  subscribeBtn.disabled = !connected;
  connectBtn.disabled = connected;
  disconnectBtn.disabled = !connected;
  urlInput.disabled = connected;
  if (!connected) {
    loginInput.disabled = false;
    passcodeInput.disabled = false;
    heartbeatInput.disabled = false;
  } else {
    loginInput.disabled = stompMode;
    passcodeInput.disabled = stompMode;
    heartbeatInput.disabled = stompMode;
  }
}

function connect() {
  if (ws) return;
  let url = urlInput.value.trim();
  if (!url) return log('ERRO', 'URL não pode estar vazia', 'tag-error');
  setStatus('connecting');
  stompConnected = false;
  log('SISTEMA', `Conectando a ${url}...`, 'tag-system');
  try {
    ws = new WebSocket(url);
  } catch (e) {
    log('ERRO', `URL inválida: ${e.message}`, 'tag-error');
    setStatus('disconnected');
    return;
  }
  ws.onopen = () => {
    if (stompMode) {
      log('SISTEMA', 'WebSocket conectado, enviando CONNECT...', 'tag-system');
      const hb = heartbeatInput.value.trim() || '10000,10000';
      sendStompFrame('CONNECT', {
        'accept-version': '1.2,1.1,1.0',
        'login': loginInput.value || '',
        'passcode': passcodeInput.value || '',
        'heart-beat': hb
      });
    } else {
      setStatus('connected');
      updateUI(true);
      log('SISTEMA', 'WebSocket conectado (Raw)', 'tag-system');
    }
  };
  ws.onmessage = (e) => {
    let data = e.data;
    if (data instanceof Blob) {
      const reader = new FileReader();
      reader.onload = () => {
        const text = reader.result;
        if (stompMode) handleStompFrame(text);
        else log('RECEBIDO', escapeHtml(text), 'tag-message');
      };
      reader.readAsText(data);
      return;
    }
    if (stompMode) handleStompFrame(data);
    else log('RECEBIDO', escapeHtml(data), 'tag-message');
  };
  ws.onclose = (e) => {
    stopHeartbeat();
    stompConnected = false;
    const reason = e.reason ? ` (${e.reason})` : '';
    log('SISTEMA', `Desconectado${reason} | Código: ${e.code}`, 'tag-system');
    ws = null;
    setStatus('disconnected');
    updateUI(false);
    for (const id of Object.keys(stompSubs)) {
      stompSubs[id].active = false;
    }
    updateSubsUI();
  };
  ws.onerror = () => {
    log('ERRO', 'Erro de conexão — verifique se o servidor está rodando', 'tag-error');
  };
}

function disconnect() {
  if (!ws) return;
  if (stompMode && stompConnected) {
    sendStompFrame('DISCONNECT', { 'receipt': 'disconnect-receipt' });
    stompConnected = false;
    setTimeout(() => {
      if (ws) { ws.close(1000, 'Desconectado pelo usuário'); ws = null; }
    }, 300);
  } else {
    ws.close(1000, 'Desconectado pelo usuário');
    ws = null;
  }
  stopHeartbeat();
  setStatus('disconnected');
  updateUI(false);
  for (const id of Object.keys(stompSubs)) {
    stompSubs[id].active = false;
  }
  updateSubsUI();
  log('SISTEMA', 'Desconectado pelo usuário', 'tag-system');
}

function subscribe() {
  const dest = subDestination.value.trim();
  if (!dest) return log('ERRO', 'Informe um destino para inscrever', 'tag-error');
  if (!stompConnected) return log('ERRO', 'STOMP não está conectado', 'tag-error');
  let id = subId.value.trim();
  if (!id) id = 'sub-' + (++subCounter);
  sendStompFrame('SUBSCRIBE', { id, destination: dest });
  stompSubs[id] = { destination: dest, active: true, count: 0 };
  updateSubsUI();
}

function unsubscribe(id) {
  if (!stompConnected) return;
  sendStompFrame('UNSUBSCRIBE', { id });
  if (stompSubs[id]) {
    stompSubs[id].active = false;
  }
  delete stompSubs[id];
  updateSubsUI();
}

function updateSubsUI() {
  const keys = Object.keys(stompSubs);
  const activeKeys = keys.filter(k => stompSubs[k].active);
  subsList.innerHTML = activeKeys.map(k => {
    const s = stompSubs[k];
    return `<span class="badge">${escapeHtml(k)}: ${escapeHtml(s.destination)} <span class="count" style="color:#4ade80;">${s.count}</span> <span class="remove" data-id="${escapeHtml(k)}">&times;</span></span>`;
  }).join('');
  noSubs.style.display = activeKeys.length ? 'none' : 'inline';
  document.querySelectorAll('.badge .remove').forEach(el => {
    el.addEventListener('click', () => unsubscribe(el.dataset.id));
  });
}

function sendMessage() {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return log('ERRO', 'WebSocket não está conectado', 'tag-error');
  }
  const msg = msgInput.value;
  if (stompMode && stompConnected) {
    const dest = sendDestination.value.trim();
    if (!dest) return log('ERRO', 'Informe um destino para enviar', 'tag-error');
    const ct = $('contentType').value;
    sendStompFrame('SEND', { 'destination': dest, 'content-type': ct }, msg);
  } else if (stompMode && !stompConnected) {
    return log('ERRO', 'STOMP não está conectado. Aguarde o CONNECTED.', 'tag-error');
  } else {
    ws.send(msg);
    log('ENVIADO', escapeHtml(msg), 'tag-send');
  }
  msgInput.value = '';
  msgInput.focus();
}

function clearLog() {
  logEl.innerHTML = '<div class="empty-state"><div style="font-size:28px;">⚡</div><p>Conecte-se a um broker STOMP para começar</p></div>';
}

function setMode(mode) {
  stompMode = (mode === 'stomp');
  document.querySelectorAll('.mode-toggle .opt').forEach(el => {
    el.classList.toggle('active', el.dataset.mode === mode);
  });
  stompCreds.classList.toggle('show', stompMode);
  $('stompSubs').style.display = stompMode ? '' : 'none';
  if (stompMode) {
    sendDestination.placeholder = '/queue/test';
  } else {
    sendDestination.placeholder = 'Mensagem crua para enviar...';
  }
}

document.querySelectorAll('.mode-toggle .opt').forEach(el => {
  el.addEventListener('click', () => setMode(el.dataset.mode));
});
connectBtn.addEventListener('click', connect);
disconnectBtn.addEventListener('click', disconnect);
subscribeBtn.addEventListener('click', subscribe);
sendBtn.addEventListener('click', sendMessage);
clearBtn.addEventListener('click', clearLog);
msgInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendMessage(); });
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
subDestination.addEventListener('keydown', (e) => { if (e.key === 'Enter') subscribe(); });

updateSubsUI();
