/**
 * Screen Mirror — browser viewer.
 *
 * The browser is the WebRTC *answerer*: the Android device captures the screen
 * and sends the offer. This script does no capture of its own and never draws a
 * synthetic frame — if the phone is not sending, the stage stays empty.
 */

const PROTOCOL = 'screen-mirror';
const VERSION = 1;

/** LAN only, so no ICE servers. A relay would be evidence of an unusual network. */
const RTC_CONFIG = { iceServers: [] };

const STATS_INTERVAL_MS = 1000;
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

const el = (id) => document.getElementById(id);

const ui = {
  pill: el('connection-pill'),
  waiting: el('state-waiting'),
  connected: el('state-connected'),
  streaming: el('state-streaming'),
  bannerLost: el('banner-lost'),
  bannerMessage: el('banner-message'),
  factDevice: el('fact-device'),
  factSession: el('fact-session'),
  factState: el('fact-state'),
  btnStart: el('btn-start'),
  btnStop: el('btn-stop'),
  btnFullscreen: el('btn-fullscreen'),
  video: el('video'),
  stageEmpty: el('stage-empty'),
  codecInfo: el('codec-info'),
  iceInfo: el('ice-info'),
  diagSocket: el('diag-socket'),
  diagState: el('diag-state'),
  diagPeer: el('diag-peer'),
  diagIce: el('diag-ice'),
  diagCandidates: el('diag-candidates'),
  diagLog: el('diag-log'),
  metrics: {
    fps: el('metric-fps'),
    resolution: el('metric-resolution'),
    bitrate: el('metric-bitrate'),
    latency: el('metric-latency'),
  },
};

const state = {
  ws: null,
  pc: null,
  sessionId: null,
  device: null,
  sessionState: 'WAITING',
  reconnectAttempts: 0,
  reconnectTimer: null,
  statsTimer: null,
  lastBytesReceived: 0,
  lastStatsAt: 0,
  candidateCount: 0,
  closing: false,
};

/* ------------------------------------------------------------------ *
 * Logging
 * ------------------------------------------------------------------ */

function log(line) {
  const stamp = new Date().toISOString().slice(11, 19);
  ui.diagLog.textContent = `${stamp}  ${line}\n${ui.diagLog.textContent}`;
  // Keep the panel from growing without bound.
  if (ui.diagLog.textContent.length > 20_000) {
    ui.diagLog.textContent = ui.diagLog.textContent.slice(0, 20_000);
  }
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */

function show(which) {
  ui.waiting.hidden = which !== 'waiting';
  ui.connected.hidden = which !== 'connected';
  ui.streaming.hidden = which !== 'streaming';
}

function setPill(text, tone) {
  ui.pill.textContent = text;
  ui.pill.className = `pill pill--${tone}`;
}

/** Set a metric, or mark it unavailable. Never renders a fabricated number. */
function setMetric(node, value) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    node.textContent = 'unavailable';
    node.classList.add('unavailable');
  } else {
    node.textContent = value;
    node.classList.remove('unavailable');
  }
}

function resetMetrics() {
  for (const node of Object.values(ui.metrics)) setMetric(node, null);
  state.lastBytesReceived = 0;
  state.lastStatsAt = 0;
}

function renderSessionState(sessionState) {
  state.sessionState = sessionState;
  ui.factState.textContent = sessionState;
  ui.diagState.textContent = sessionState;

  if (sessionState === 'STREAMING') {
    show('streaming');
  } else if (sessionState === 'WAITING' || sessionState === 'DISCONNECTED') {
    show('waiting');
  } else {
    show('connected');
  }
}

/* ------------------------------------------------------------------ *
 * WebSocket to the host
 * ------------------------------------------------------------------ */

function wsUrl() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/ws?role=viewer`;
}

function send(message) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ version: VERSION, protocol: PROTOCOL, ...message }));
  }
}

function connect() {
  const ws = new WebSocket(wsUrl());
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.reconnectAttempts = 0;
    ui.bannerLost.hidden = true;
    ui.diagSocket.textContent = 'open';
    setPill('Host: connected', 'ready');
    log('host socket open');
  });

  ws.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      log('discarded a non-JSON frame from the host');
      return;
    }
    void handleMessage(message);
  });

  ws.addEventListener('close', () => {
    ui.diagSocket.textContent = 'closed';
    setPill('Host: disconnected', 'idle');
    log('host socket closed');

    if (state.closing) return;

    ui.bannerLost.hidden = false;
    show('waiting');
    renderSessionState('WAITING');
    state.device = null;
    state.sessionId = null;
    teardownPeer();
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    ui.diagSocket.textContent = 'error';
    log('host socket error');
  });
}

function scheduleReconnect() {
  if (state.reconnectTimer) return;

  const delay = Math.min(BACKOFF_START_MS * 2 ** state.reconnectAttempts, BACKOFF_MAX_MS);
  state.reconnectAttempts += 1;

  log(`reconnecting in ${delay}ms (attempt ${state.reconnectAttempts})`);
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connect();
  }, delay);
}

/* ------------------------------------------------------------------ *
 * Message handling
 * ------------------------------------------------------------------ */

async function handleMessage(message) {
  switch (message.type) {
    case 'session_accepted': {
      state.sessionId = message.sessionId;
      state.device = message.device;

      ui.factDevice.textContent = message.device.deviceName;
      ui.factSession.textContent = message.sessionId.slice(0, 8);

      setPill(`Device: ${message.device.deviceName}`, 'ready');
      log(`device connected: ${message.device.deviceName}`);
      renderSessionState(message.state ?? 'CONNECTED');
      return;
    }

    case 'offer': {
      log('received offer');
      await handleOffer(message.sdp);
      return;
    }

    case 'ice_candidate': {
      await handleRemoteCandidate(message.candidate);
      return;
    }

    case 'connection_state': {
      if (message.iceState) {
        ui.diagIce.textContent = `${message.iceState} (reported)`;
        ui.iceInfo.textContent = `ice: ${message.iceState}`;
      }
      if (message.state) renderSessionState(message.state);
      return;
    }

    case 'stop_stream': {
      log(`stream stopped by device (${message.reason})`);
      teardownPeer();
      resetMetrics();
      renderSessionState('CONNECTED');
      return;
    }

    case 'error': {
      log(`host error: ${message.code} — ${message.message}`);
      showBanner(message.message, 'error');
      if (message.fatal) {
        teardownPeer();
        resetMetrics();
        renderSessionState('WAITING');
      }
      return;
    }

    case 'ping': {
      send({ type: 'pong', t: message.t });
      return;
    }

    case 'pong': {
      return;
    }

    default: {
      log(`unhandled message type: ${message.type}`);
    }
  }
}

function showBanner(text, tone) {
  ui.bannerMessage.textContent = text;
  ui.bannerMessage.className = `banner banner--${tone}`;
  ui.bannerMessage.hidden = false;
  clearTimeout(showBanner.timer);
  showBanner.timer = setTimeout(() => {
    ui.bannerMessage.hidden = true;
  }, 6000);
}

/* ------------------------------------------------------------------ *
 * WebRTC
 * ------------------------------------------------------------------ */

function ensurePeer() {
  if (state.pc) return state.pc;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  state.pc = pc;
  state.candidateCount = 0;

  pc.addEventListener('track', (event) => {
    log(`track received: ${event.track.kind}`);
    if (event.track.kind !== 'video') return;

    const stream = event.streams[0] ?? new MediaStream([event.track]);
    ui.video.srcObject = stream;
    ui.stageEmpty.hidden = true;

    // A user gesture may be required; play() failing is not fatal, so surface
    // it rather than silently showing a black rectangle.
    void ui.video.play().catch((error) => {
      log(`autoplay blocked: ${error.message} — click the page to start playback`);
      showBanner('Click the page to start playback.', 'warn');
    });
  });

  pc.addEventListener('icecandidate', (event) => {
    if (!event.candidate) {
      send({ type: 'ice_candidate', sessionId: state.sessionId, candidate: null });
      return;
    }
    state.candidateCount += 1;
    ui.diagCandidates.textContent = String(state.candidateCount);
    send({
      type: 'ice_candidate',
      sessionId: state.sessionId,
      candidate: {
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
      },
    });
  });

  pc.addEventListener('connectionstatechange', () => {
    ui.diagPeer.textContent = pc.connectionState;
    log(`peer connection: ${pc.connectionState}`);
    if (pc.connectionState === 'failed') {
      showBanner('Unable to establish video connection. Retrying…', 'error');
    }
  });

  pc.addEventListener('iceconnectionstatechange', () => {
    ui.diagIce.textContent = pc.iceConnectionState;
    ui.iceInfo.textContent = `ice: ${pc.iceConnectionState}`;
    log(`ice: ${pc.iceConnectionState}`);
  });

  return pc;
}

async function handleOffer(sdp) {
  const pc = ensurePeer();

  try {
    await pc.setRemoteDescription({ type: 'offer', sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    send({ type: 'answer', sessionId: state.sessionId, sdp: pc.localDescription.sdp });
    log('answer sent');
  } catch (error) {
    log(`negotiation failed: ${error.message}`);
    showBanner('Unable to establish video connection. Retrying…', 'error');
  }
}

async function handleRemoteCandidate(candidate) {
  if (!state.pc) return;
  if (!candidate) {
    log('end of candidates');
    return;
  }
  try {
    await state.pc.addIceCandidate(candidate);
  } catch (error) {
    log(`addIceCandidate failed: ${error.message}`);
  }
}

function teardownPeer() {
  if (state.statsTimer) {
    clearInterval(state.statsTimer);
    state.statsTimer = null;
  }
  if (state.pc) {
    log('closing peer connection');
    state.pc.close();
    state.pc = null;
  }
  ui.video.srcObject = null;
  ui.stageEmpty.hidden = false;
  ui.diagPeer.textContent = '—';
  ui.diagIce.textContent = '—';
  ui.diagCandidates.textContent = '—';
  ui.codecInfo.textContent = 'codec: —';
}

/* ------------------------------------------------------------------ *
 * Metrics — getStats() only
 * ------------------------------------------------------------------ */

function startStats() {
  if (state.statsTimer) return;

  state.statsTimer = setInterval(async () => {
    const pc = state.pc;
    if (!pc) return;

    let report;
    try {
      report = await pc.getStats();
    } catch {
      return;
    }

    let inbound = null;
    let codecId = null;

    report.forEach((entry) => {
      if (entry.type === 'inbound-rtp' && entry.kind === 'video') {
        inbound = entry;
        codecId = entry.codecId ?? null;
      }
    });

    if (!inbound) {
      // No inbound video yet. Say so rather than showing zeros.
      return;
    }

    // FPS comes straight from the receiver.
    setMetric(ui.metrics.fps, typeof inbound.framesPerSecond === 'number'
      ? inbound.framesPerSecond.toFixed(0)
      : null);

    // Resolution from the decoded frames, falling back to track settings.
    let width = inbound.frameWidth;
    let height = inbound.frameHeight;
    if (!width || !height) {
      const settings = ui.video.srcObject?.getVideoTracks?.()[0]?.getSettings?.();
      width = settings?.width;
      height = settings?.height;
    }
    setMetric(ui.metrics.resolution, width && height ? `${width} × ${height}` : null);

    // Bitrate from the change in bytesReceived between samples.
    const now = performance.now();
    if (state.lastStatsAt > 0 && typeof inbound.bytesReceived === 'number') {
      const seconds = (now - state.lastStatsAt) / 1000;
      const bits = (inbound.bytesReceived - state.lastBytesReceived) * 8;
      if (seconds > 0 && bits >= 0) {
        const kbps = bits / seconds / 1000;
        setMetric(
          ui.metrics.bitrate,
          kbps >= 1000 ? `${(kbps / 1000).toFixed(2)} Mbps` : `${kbps.toFixed(0)} kbps`,
        );
      }
    }
    if (typeof inbound.bytesReceived === 'number') {
      state.lastBytesReceived = inbound.bytesReceived;
      state.lastStatsAt = now;
    }

    // Latency is an estimate derived from the receiver's own delay figures,
    // and is labelled as one. It is not an end-to-end measurement.
    let latencyMs = null;
    if (typeof inbound.currentDelay === 'number' && inbound.currentDelay > 0) {
      latencyMs = inbound.currentDelay * 1000;
    } else if (
      typeof inbound.jitterBufferDelay === 'number' &&
      typeof inbound.jitterBufferEmittedCount === 'number' &&
      inbound.jitterBufferEmittedCount > 0
    ) {
      latencyMs = (inbound.jitterBufferDelay / inbound.jitterBufferEmittedCount) * 1000;
    }
    setMetric(ui.metrics.latency, latencyMs === null ? null : `~${latencyMs.toFixed(0)} ms (est)`);

    // Negotiated codec, so an unexpected fallback is visible.
    if (codecId) {
      const codec = report.get(codecId);
      if (codec?.mimeType) ui.codecInfo.textContent = `codec: ${codec.mimeType.replace('video/', '')}`;
    }
  }, STATS_INTERVAL_MS);
}

/* ------------------------------------------------------------------ *
 * Controls
 * ------------------------------------------------------------------ */

ui.btnStart.addEventListener('click', () => {
  if (!state.sessionId) {
    showBanner('No device is connected yet.', 'warn');
    return;
  }
  log('start_stream requested');
  send({
    type: 'start_stream',
    sessionId: state.sessionId,
    options: { width: 720, height: 1280, fps: 30, bitrateKbps: 3000, codec: 'H264' },
  });
  // The device asks for permission and then sends the offer.
  renderSessionState('PAIRING');
  startStats();
});

ui.btnStop.addEventListener('click', () => {
  log('stop_stream requested');
  send({ type: 'stop_stream', sessionId: state.sessionId, reason: 'user_stopped' });
  teardownPeer();
  resetMetrics();
  renderSessionState('CONNECTED');
});

ui.btnFullscreen.addEventListener('click', () => {
  const stage = ui.video.parentElement;
  if (document.fullscreenElement) {
    void document.exitFullscreen();
  } else {
    void stage.requestFullscreen?.().catch((error) => log(`fullscreen failed: ${error.message}`));
  }
});

window.addEventListener('beforeunload', () => {
  state.closing = true;
  if (state.ws) state.ws.close();
  if (state.pc) state.pc.close();
});

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

show('waiting');
renderSessionState('WAITING');
resetMetrics();
connect();

// Pick up a session that already existed before this tab opened, so refreshing
// the dashboard does not lose a running mirror.
fetch('/api/state')
  .then((response) => (response.ok ? response.json() : null))
  .then((snapshot) => {
    if (snapshot?.session) {
      log(`existing session: ${snapshot.session.deviceName} (${snapshot.session.state})`);
    }
  })
  .catch(() => {
    /* the WebSocket is the source of truth; this is only a nicety */
  });
