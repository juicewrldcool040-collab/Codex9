/* BetterDesktop — renderer: hosting, connecting, streaming, and input capture. */
(() => {
  'use strict';

  const PREFIX = 'betterdesktop-v1-';
  const MAX_BITRATE = 15_000_000; // 15 Mbps cap; WebRTC adapts down on slower links
  const $ = (id) => document.getElementById(id);

  // ---------- small UI helpers ----------
  const show = (el, on = true) => { el.hidden = !on; };
  const fmtCode = (c) => c.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  const randomCode = () => {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return String(100000000 + (a[0] % 900000000));
  };
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    show(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => show(t, false), 3500);
  }
  function switchScreen(name) {
    show($('home'), name === 'home');
    show($('viewer'), name === 'viewer');
  }

  const VIEW_ONLY_APP = ['android', 'web'].includes(window.betterdesktop.platform);
  if (VIEW_ONLY_APP) {
    document.body.classList.add('mobile');
    const hostCard = $('startHost').closest('.card');
    if (hostCard) hostCard.hidden = true;
  }
  $('driverBtn').onclick = () => window.betterdesktop.openDriverPage();

  let canControl = false;
  let padSupport = { ok: false, mode: 'none', reason: '' };
  const notes = [];
  Promise.all([window.betterdesktop.canControl(), window.betterdesktop.canPad()]).then(([ok, pad]) => {
    canControl = ok;
    padSupport = pad || padSupport;
    if (!ok) notes.push('Remote control is unavailable on this computer (input module failed to load). Others can still view it.');
    if (padSupport.reason) notes.push('Controllers: ' + padSupport.reason);
    if (VIEW_ONLY_APP) notes.length = 0;
    $('capNote').textContent = notes.join(' ');
    show($('driverBox'), !!padSupport.driverMissing);
    show($('padPrefRow'), !!padSupport.nativeAvailable);
  });

  $('padPref').addEventListener('change', async (e) => {
    padSupport.mode = await window.betterdesktop.setPadPreference(e.target.value);
    for (const s of sessions.values()) if (s.conn.open) s.conn.send({ t: 'padmode', mode: padSupport.mode });
    toast(padSupport.mode === 'native' ? 'Remote controllers now appear as a controller' : 'Remote controllers now act as keyboard + mouse');
  });

  // Try to cap bitrate, prefer smoothness over resolution drops, and keep latency low.
  // A phone viewer can ask for its own frame rate / resolution / bitrate ({ t: 'quality' }).
  function senderParams(s, track) {
    const q = (s && s.quality) || {};
    const p = { maxBitrate: MAX_BITRATE, maxFramerate: 60, scale: 1, pref: 'maintain-framerate' };
    if (q.mbps) p.maxBitrate = q.mbps * 1_000_000;
    if (q.fps) p.maxFramerate = q.fps;
    if (q.prefer === 'sharp') p.pref = 'maintain-resolution';
    const h = track && track.getSettings ? track.getSettings().height : 0;
    if (q.res && h && h > q.res) p.scale = h / q.res;
    return p;
  }
  function tuneSender(pc, s) {
    if (!pc) return;
    const apply = () => {
      pc.getSenders().forEach((snd) => {
        if (!snd.track || snd.track.kind !== 'video') return;
        const v = senderParams(s, snd.track);
        const p = snd.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = v.maxBitrate;
        p.encodings[0].maxFramerate = v.maxFramerate;
        p.encodings[0].scaleResolutionDownBy = v.scale;
        p.degradationPreference = v.pref;
        snd.setParameters(p).catch(() => {});
      });
    };
    if (pc.connectionState === 'connected') apply();
    else pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'connected') apply(); });
  }

  // Raise the capture rate if any viewer wants more than 60 fps (the monitor is the real limit).
  let captureFps = 60;
  function ensureCaptureFps(fps) {
    const vt = localStream && localStream.getVideoTracks()[0];
    if (!vt || fps <= captureFps) return;
    captureFps = fps;
    vt.applyConstraints({ frameRate: { ideal: fps, max: fps } }).catch(() => {});
  }

  function applyQuality(s, msg) {
    const n = (v, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0; };
    s.quality = {
      fps: n(msg.fps, 10, 144) || 60,
      mbps: n(msg.mbps, 1, 80) || MAX_BITRATE / 1_000_000,
      res: [0, 1440, 1080, 720, 480, 360].includes(Number(msg.res)) ? Number(msg.res) : 0,
      prefer: msg.prefer === 'sharp' ? 'sharp' : 'smooth',
    };
    ensureCaptureFps(s.quality.fps);
    if (s.call) tuneSender(s.call.peerConnection, s);
    s.conn.send({ t: 'quality-ok', fps: s.quality.fps, mbps: s.quality.mbps, res: s.quality.res });
  }

  // =====================================================================
  // HOST
  // =====================================================================
  let hostPeer = null;
  let localStream = null;
  const sessions = new Map(); // viewerPeerId -> { conn, call, control, no }
  let sessionCounter = 0;

  async function captureScreen() {
    const video = { frameRate: { ideal: 60, max: 60 } };
    try {
      return await navigator.mediaDevices.getDisplayMedia({ video, audio: true });
    } catch {
      return await navigator.mediaDevices.getDisplayMedia({ video, audio: false });
    }
  }

  async function startHosting() {
    $('startHost').disabled = true;
    try {
      localStream = await captureScreen();
    } catch (e) {
      $('startHost').disabled = false;
      const mac = window.betterdesktop.platform === 'darwin';
      toast(mac ? 'Screen capture blocked. Allow BetterDesktop in System Settings → Privacy & Security → Screen Recording, then restart it.'
                : 'Could not capture the screen: ' + e.message);
      return;
    }
    const vt = localStream.getVideoTracks()[0];
    vt.contentHint = 'motion';
    vt.addEventListener('ended', stopHosting);

    show($('hostIdle'), false);
    show($('hostActive'));
    openHostPeer();
  }

  function openHostPeer(attempt = 0) {
    const code = randomCode();
    $('myCode').textContent = '··· ··· ···';
    $('hostStatus').textContent = 'Connecting to network…';
    hostPeer = new Peer(PREFIX + code, { debug: 1 });

    hostPeer.on('open', () => {
      $('myCode').textContent = fmtCode(code);
      $('myCode').dataset.code = code;
      $('hostStatus').textContent = 'Ready — waiting for someone to connect';
    });
    hostPeer.on('connection', handleIncoming);
    hostPeer.on('disconnected', () => { if (hostPeer && !hostPeer.destroyed) hostPeer.reconnect(); });
    hostPeer.on('error', (err) => {
      if (err.type === 'unavailable-id' && attempt < 5) {
        hostPeer.destroy();
        openHostPeer(attempt + 1);
      } else if (err.type === 'peer-unavailable') {
        // a viewer vanished mid-handshake; ignore
      } else {
        $('hostStatus').textContent = 'Network error: ' + (err.type || err.message);
      }
    });
  }

  function handleIncoming(conn) {
    conn.on('open', async () => {
      window.betterdesktop.attention();
      const decision = await askApproval(conn.peer);
      if (!conn.open) return;
      if (decision === 'deny') {
        conn.send({ t: 'denied' });
        setTimeout(() => conn.close(), 300);
        return;
      }
      const s = { conn, call: null, control: decision === 'control' && canControl, no: ++sessionCounter };
      sessions.set(conn.peer, s);
      conn.send({ t: 'accepted', control: s.control, pad: padSupport.ok, padMode: padSupport.mode, padReason: padSupport.reason });

      s.call = hostPeer.call(conn.peer, localStream);
      tuneSender(s.call.peerConnection, s);

      conn.on('data', (msg) => {
        if (msg && typeof msg === 'object' && msg.t === 'quality') return applyQuality(s, msg);
        if (!s.control || !msg || typeof msg !== 'object') return;
        if (msg.t === 'pad') {
          if (!padSupport.ok) return;
          markPadActivity(s);
          const i = Number(msg.i);
          if (!(i >= 0 && i < 4)) return;
          window.betterdesktop.sendPad({
            s: s.no, i, off: !!msg.off, b: Number(msg.b) >>> 0,
            a: Array.isArray(msg.a) ? msg.a.slice(0, 4).map(Number) : [],
            lt: Number(msg.lt), rt: Number(msg.rt),
          });
          return;
        }
        if (!['move', 'down', 'up', 'wheel', 'kdown', 'kup', 'releaseAll'].includes(msg.t)) return;
        window.betterdesktop.sendInput({
          t: msg.t,
          x: Number(msg.x), y: Number(msg.y),
          b: Number(msg.b), dx: Number(msg.dx), dy: Number(msg.dy),
          code: typeof msg.code === 'string' ? msg.code.slice(0, 32) : undefined,
        });
      });
      const end = () => endSession(conn.peer);
      conn.on('close', end);
      conn.on('error', end);
      renderViewers();
    });
  }

  function endSession(id) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    window.betterdesktop.sendInput({ t: 'releaseAll' });
    window.betterdesktop.releasePads(s.no);
    try { s.call && s.call.close(); } catch {}
    try { s.conn.open && s.conn.close(); } catch {}
    renderViewers();
  }

  function markPadActivity(s) {
    s.padActive = true;
    if (s.padIcon) s.padIcon.classList.add('lit');
    clearTimeout(s.padTimer);
    s.padTimer = setTimeout(() => { s.padActive = false; if (s.padIcon) s.padIcon.classList.remove('lit'); }, 1500);
    if (!s.padIcon) renderViewers();
  }

  function setControl(id, on) {
    const s = sessions.get(id);
    if (!s) return;
    s.control = on && canControl;
    if (!s.control) { window.betterdesktop.sendInput({ t: 'releaseAll' }); window.betterdesktop.releasePads(s.no); }
    s.conn.send({ t: 'control', control: s.control });
    renderViewers();
  }

  function renderViewers() {
    const list = $('viewerList');
    list.replaceChildren();
    for (const [id, s] of sessions) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'vid';
      name.textContent = id.slice(0, 8);
      const tog = document.createElement('button');
      tog.className = 'btn small ' + (s.control ? 'primary' : 'ghost');
      tog.textContent = s.control ? 'Can control' : 'Watching only';
      tog.disabled = !canControl;
      tog.onclick = () => setControl(id, !s.control);
      const kick = document.createElement('button');
      kick.className = 'btn small danger';
      kick.textContent = 'Remove';
      kick.onclick = () => endSession(id);
      const icon = $('padIconTpl').content.firstElementChild.cloneNode(true);
      icon.title = 'Using a controller';
      icon.hidden = !s.padActive;
      icon.classList.toggle('lit', !!s.padActive);
      s.padIcon = s.padActive ? icon : null;
      li.append(icon, name, tog, kick);
      list.append(li);
    }
    const n = sessions.size;
    if (hostPeer && hostPeer.open) {
      $('hostStatus').textContent = n ? `${n} ${n === 1 ? 'person is' : 'people are'} connected` : 'Ready — waiting for someone to connect';
    }
  }

  function stopHosting() {
    for (const id of [...sessions.keys()]) endSession(id);
    if (hostPeer) { hostPeer.destroy(); hostPeer = null; }
    if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
    captureFps = 60;
    show($('hostActive'), false);
    show($('hostIdle'));
    $('startHost').disabled = false;
  }

  // Approval modal (one at a time)
  let approvalChain = Promise.resolve();
  function askApproval(peerId) {
    const p = approvalChain.then(() => new Promise((resolve) => {
      $('reqId').textContent = peerId.slice(0, 8);
      $('controlBtn').disabled = !canControl;
      show($('modal'));
      const done = (v) => { show($('modal'), false); resolve(v); };
      $('denyBtn').onclick = () => done('deny');
      $('viewOnlyBtn').onclick = () => done('view');
      $('controlBtn').onclick = () => done('control');
      // Answer with a controller: A = control, X = watch, B = deny (waits for buttons to be released first)
      let armed = false;
      const pollAnswer = () => {
        if ($('modal').hidden) return;
        const pads = [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter(Boolean);
        const down = (i) => pads.some((g) => g.buttons[i] && g.buttons[i].pressed);
        const any = down(0) || down(1) || down(2);
        if (!armed) { if (!any) armed = true; }
        else if (down(0) && canControl) return done('control');
        else if (down(2)) return done('view');
        else if (down(1)) return done('deny');
        requestAnimationFrame(pollAnswer);
      };
      requestAnimationFrame(pollAnswer);
    }));
    approvalChain = p.catch(() => {});
    return p;
  }

  $('startHost').onclick = startHosting;
  $('stopHost').onclick = stopHosting;
  $('copyCode').onclick = () => {
    const c = $('myCode').dataset.code;
    if (c) navigator.clipboard.writeText(c).then(() => toast('Code copied'));
  };

  // =====================================================================
  // VIEWER
  // =====================================================================
  let viewPeer = null;
  let viewConn = null;
  let viewCall = null;
  let controlOn = false;
  let hostPadOk = false;
  let hostPadMode = 'xbox';
  let statsTimer = null;
  const video = $('remoteVideo');

  function viewStatus(msg) {
    show($('viewStatusWrap'), !!msg);
    $('viewStatus').textContent = msg || '';
  }

  $('codeInput').addEventListener('input', (e) => {
    const d = e.target.value.replace(/\D/g, '').slice(0, 9);
    e.target.value = d.replace(/(\d{3})(?=\d)/g, '$1 ');
  });

  $('connectForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('codeInput').value.replace(/\D/g, '');
    if (code.length !== 9) return toast('Codes are 9 digits');
    if (hostPeer && $('myCode').dataset.code === code) return toast("That's your own code");
    connect(code);
  });

  function connect(code) {
    leave(true);
    $('connectBtn').disabled = true;
    viewStatus('Finding computer…');
    const hostId = PREFIX + code;
    viewPeer = new Peer({ debug: 1 });

    viewPeer.on('open', () => {
      viewConn = viewPeer.connect(hostId, { reliable: true });
      viewConn.on('open', () => viewStatus('Waiting for the other person to accept…'));
      viewConn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.t === 'denied') { leave(); viewStatus('The other person declined the connection.'); }
        if (msg.t === 'accepted') {
          hostPadOk = !!msg.pad;
          hostPadMode = msg.padMode || 'xbox';
          if (!hostPadOk && msg.padReason && navigator.getGamepads().some(Boolean)) toast('Controller not forwarded: ' + msg.padReason);
        }
        if (msg.t === 'padmode') hostPadMode = msg.mode || hostPadMode;
        if (msg.t === 'accepted' || msg.t === 'control') setControlMode(!!msg.control);
      });
      viewConn.on('close', () => { if (viewCall || viewConn) { leave(); viewStatus('Session ended.'); } });
    });

    viewPeer.on('call', (call) => {
      if (call.peer !== hostId) return call.close();
      viewCall = call;
      call.answer();
      call.on('stream', (stream) => {
        call.peerConnection.getReceivers().forEach((r) => {
          try { r.playoutDelayHint = 0; } catch {}
          try { r.jitterBufferTarget = 0; } catch {}
        });
        video.srcObject = stream;
        video.play().catch(() => {});
        switchScreen('viewer');
        viewStatus('');
        video.focus();
        startStats(call.peerConnection);
      });
      call.on('close', () => { if (viewCall === call) { leave(); viewStatus('Session ended.'); } });
    });

    viewPeer.on('error', (err) => {
      const msg = err.type === 'peer-unavailable' ? 'No computer is sharing with that code.'
        : err.type === 'network' || err.type === 'server-error' ? 'Could not reach the connection server. Check your internet.'
        : 'Connection error: ' + (err.type || err.message);
      leave();
      viewStatus(msg);
    });
  }

  function leave(silent) {
    if (controlOn) sendInput({ t: 'releaseAll' });
    releaseLocalPads();
    hostPadOk = false;
    setControlMode(false);
    clearInterval(statsTimer);
    const p = viewPeer;
    viewConn = null; viewCall = null; viewPeer = null;
    if (p) p.destroy();
    video.srcObject = null;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    switchScreen('home');
    $('connectBtn').disabled = false;
    if (silent) viewStatus('');
  }

  function setControlMode(on) {
    if (!on) releaseLocalPads();
    controlOn = on;
    $('modeBadge').textContent = on ? 'Controlling' : 'Watching';
    $('modeBadge').classList.toggle('on', on);
    video.classList.toggle('controlling', on);
  }

  function sendInput(ev) {
    if (viewConn && viewConn.open) viewConn.send(ev);
  }

  // Map a pointer position to 0..1 coordinates on the remote screen (accounting for letterboxing).
  function norm(e) {
    const r = video.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = vw * scale, h = vh * scale;
    const x = (e.clientX - (r.left + (r.width - w) / 2)) / w;
    const y = (e.clientY - (r.top + (r.height - h) / 2)) / h;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }

  let pendingMove = null;
  video.addEventListener('mousemove', (e) => {
    if (!controlOn) return;
    const p = norm(e);
    if (!p) return;
    if (!pendingMove) requestAnimationFrame(() => { sendInput({ t: 'move', ...pendingMove }); pendingMove = null; });
    pendingMove = p;
  });
  video.addEventListener('mousedown', (e) => {
    if (!controlOn) return;
    e.preventDefault();
    video.focus();
    const p = norm(e);
    if (p) sendInput({ t: 'move', ...p });
    sendInput({ t: 'down', b: e.button });
  });
  window.addEventListener('mouseup', (e) => { if (controlOn) sendInput({ t: 'up', b: e.button }); });
  video.addEventListener('contextmenu', (e) => e.preventDefault());
  video.addEventListener('wheel', (e) => {
    if (!controlOn) return;
    e.preventDefault();
    const mult = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
    sendInput({ t: 'wheel', dx: e.deltaX * mult, dy: e.deltaY * mult });
  }, { passive: false });

  const viewerActive = () => !$('viewer').hidden && controlOn && document.activeElement === video;
  window.addEventListener('keydown', (e) => {
    if (!viewerActive()) return;
    e.preventDefault();
    if (!e.repeat) sendInput({ t: 'kdown', code: e.code });
  });
  window.addEventListener('keyup', (e) => {
    if (!viewerActive()) return;
    e.preventDefault();
    sendInput({ t: 'kup', code: e.code });
  });
  window.addEventListener('blur', () => { if (controlOn) sendInput({ t: 'releaseAll' }); });

  // ---------- Controllers (Gamepad API -> host virtual Xbox 360 pad) ----------
  const padLast = new Map(); // gamepad index -> last sent signature
  const q = (v) => Math.round(v * 1000) / 1000;
  const dz = (v) => (Math.abs(v) < 0.06 ? 0 : v);

  // Light up the on-screen controller icon whenever a controller is touched.
  let padFlashTimer;
  function flashPadIndicator(b, gpIndex, active, note) {
    const el = $('padIndicator');
    el.classList.add('show');
    el.classList.toggle('pressing', active);
    el.querySelector('.b-a').classList.toggle('lit', !!(b & 1));
    el.querySelector('.b-b').classList.toggle('lit', !!(b & 2));
    el.querySelector('.b-x').classList.toggle('lit', !!(b & 4));
    el.querySelector('.b-y').classList.toggle('lit', !!(b & 8));
    el.querySelector('.pad-dpad').classList.toggle('lit', !!(b & (0xF << 12)));
    el.classList.toggle('not-sent', !!note);
    const base = padSeen.size > 1 ? `Player ${gpIndex + 1}` : 'Controller';
    $('padIndicatorLabel').textContent = note || (hostPadMode === 'keys' ? `${base} (as keyboard + mouse)` : base);
    clearTimeout(padFlashTimer);
    padFlashTimer = setTimeout(() => el.classList.remove('show', 'pressing'), 1500);
  }

  function releaseLocalPads() {
    for (const i of padLast.keys()) sendInput({ t: 'pad', i, off: true });
    padLast.clear();
    updatePadBadge();
  }

  function updatePadBadge() {
    const n = padLast.size;
    $('padBadge').hidden = n === 0;
    $('padBadgeText').textContent = n === 1 ? 'Controller' : `${n} controllers`;
  }

  // Reads every controller all the time so you can always see it working.
  // It is only SENT to the other computer while you have control and that computer supports controllers.
  const padSeen = new Map(); // index -> last local signature (for the on-screen icon)
  const forwarding = () => controlOn && hostPadOk && viewConn && viewConn.open;

  function padNotSentReason() {
    if (!viewConn) return '';
    if (!controlOn) return 'Not sent: view only';
    if (!hostPadOk) return 'Not sent: other PC cannot take controller input';
    return '';
  }

  function updateHomePad(gp, b, active) {
    const box = $('homePad');
    box.classList.toggle('detected', !!gp);
    box.classList.toggle('pressing', !!active);
    const padName = gp ? (gp.id.split('(')[0].trim() || 'Controller') : '';
    $('homePadText').textContent = gp ? `${padName} ready for the PC you connect to` : 'No controller found. Plug one in and press a button.';
    box.title = gp ? 'Your controller is sent to the other PC during a session where you have control.' : '';
    const svg = box.querySelector('.pad-svg');
    svg.querySelector('.b-a').classList.toggle('lit', !!(b & 1));
    svg.querySelector('.b-b').classList.toggle('lit', !!(b & 2));
    svg.querySelector('.b-x').classList.toggle('lit', !!(b & 4));
    svg.querySelector('.b-y').classList.toggle('lit', !!(b & 8));
    svg.querySelector('.pad-dpad').classList.toggle('lit', !!(b & (0xF << 12)));
  }

  function pollPads() {
    const seen = new Set();
    let first = null, firstB = 0, firstActive = false;
    for (const gp of navigator.getGamepads ? navigator.getGamepads() : []) {
      if (!gp || !gp.connected || gp.index > 3) continue;
      seen.add(gp.index);
      let b = 0;
      gp.buttons.forEach((btn, idx) => { if (idx < 17 && (btn.pressed || btn.value > 0.5)) b |= 1 << idx; });
      const ax = gp.axes;
      const a = [dz(ax[0] || 0), dz(ax[1] || 0), dz(ax[2] || 0), dz(ax[3] || 0)].map(q);
      const lt = q(gp.buttons[6] ? gp.buttons[6].value : 0);
      const rt = q(gp.buttons[7] ? gp.buttons[7].value : 0);
      const active = b !== 0 || lt > 0.05 || rt > 0.05 || a.some((v) => v !== 0);
      const sig = `${b}|${a.join(',')}|${lt}|${rt}`;
      if (!first || active) { if (!first || !firstActive) { first = gp; firstB = b; firstActive = active; } }

      const changed = padSeen.get(gp.index) !== sig;
      padSeen.set(gp.index, sig);
      if (changed && !$('viewer').hidden) flashPadIndicator(b, gp.index, active, padNotSentReason());

      if (forwarding() && (changed || !padLast.has(gp.index))) {
        const isNew = !padLast.has(gp.index);
        padLast.set(gp.index, sig);
        sendInput({ t: 'pad', i: gp.index, b: b >>> 0, a, lt, rt });
        if (isNew) updatePadBadge();
      }
    }
    for (const i of [...padSeen.keys()]) if (!seen.has(i)) padSeen.delete(i);
    for (const i of [...padLast.keys()]) {
      if (!seen.has(i)) { sendInput({ t: 'pad', i, off: true }); padLast.delete(i); updatePadBadge(); }
    }
    if (!$('home').hidden) updateHomePad(first, firstB, firstActive);
    requestAnimationFrame(pollPads);
  }
  requestAnimationFrame(pollPads);
  window.addEventListener('gamepadconnected', (e) => {
    toast(`Controller connected: ${e.gamepad.id.split('(')[0].trim()}`);
  });
  window.addEventListener('gamepaddisconnected', () => toast('Controller disconnected'));

  // ---------- Touch (phone/tablet): drag = move, tap = click, 2-finger tap = right click, 2-finger drag = scroll ----------
  let touch = null;
  video.addEventListener('touchstart', (e) => {
    if (!controlOn) return;
    e.preventDefault();
    const t = e.touches[0];
    if (e.touches.length >= 2) {
      if (touch) { touch.two = true; touch.lastY = e.touches[0].clientY; touch.lastX = e.touches[0].clientX; }
      return;
    }
    touch = { x0: t.clientX, y0: t.clientY, moved: false, two: false, scrolled: false };
    const p = norm(t);
    if (p) sendInput({ t: 'move', ...p });
  }, { passive: false });
  video.addEventListener('touchmove', (e) => {
    if (!controlOn || !touch) return;
    e.preventDefault();
    const t = e.touches[0];
    if (touch.two && e.touches.length >= 2) {
      const dy = (touch.lastY - t.clientY) * 4, dx = (touch.lastX - t.clientX) * 4;
      if (Math.abs(dy) > 8 || Math.abs(dx) > 8) {
        sendInput({ t: 'wheel', dx, dy });
        touch.lastY = t.clientY; touch.lastX = t.clientX; touch.scrolled = true;
      }
      return;
    }
    if (Math.hypot(t.clientX - touch.x0, t.clientY - touch.y0) > 10) touch.moved = true;
    const p = norm(t);
    if (p) sendInput({ t: 'move', ...p });
  }, { passive: false });
  video.addEventListener('touchend', (e) => {
    if (!controlOn || !touch || e.touches.length > 0) return;
    e.preventDefault();
    if (touch.two && !touch.scrolled) { sendInput({ t: 'down', b: 2 }); sendInput({ t: 'up', b: 2 }); }
    else if (!touch.two && !touch.moved) { sendInput({ t: 'down', b: 0 }); sendInput({ t: 'up', b: 0 }); }
    touch = null;
  }, { passive: false });

  // ---------- On-screen keyboard for phones ----------
  if (VIEW_ONLY_APP) show($('kbBtn'));
  $('kbBtn').onclick = () => { const k = $('mobileKb'); k.value = ''; k.focus(); };
  const SYM = { ' ': 'Space', '.': 'Period', ',': 'Comma', '-': 'Minus', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '=': 'Equal' };
  function tapKey(code, shift) {
    if (shift) sendInput({ t: 'kdown', code: 'ShiftLeft' });
    sendInput({ t: 'kdown', code }); sendInput({ t: 'kup', code });
    if (shift) sendInput({ t: 'kup', code: 'ShiftLeft' });
  }
  $('mobileKb').addEventListener('input', (e) => {
    if (!controlOn) return;
    if (e.inputType === 'deleteContentBackward') tapKey('Backspace');
    else if (e.data) {
      for (const ch of e.data) {
        if (/[a-z]/.test(ch)) tapKey('Key' + ch.toUpperCase());
        else if (/[A-Z]/.test(ch)) tapKey('Key' + ch, true);
        else if (/[0-9]/.test(ch)) tapKey('Digit' + ch);
        else if (SYM[ch]) tapKey(SYM[ch]);
      }
    }
    e.target.value = ' '; // keep something to delete so Backspace keeps firing
  });
  $('mobileKb').addEventListener('keydown', (e) => {
    if (!controlOn) return;
    if (e.key === 'Enter') { e.preventDefault(); tapKey('Enter'); }
    if (e.key === 'Backspace' && e.target.value === '') tapKey('Backspace');
  });

  // Toolbar
  $('disconnectBtn').onclick = () => { leave(); viewStatus('Disconnected.'); };
  $('fsBtn').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('viewer').requestFullscreen().then(() => video.focus()).catch(() => {});
  };
  let hideTimer;
  $('viewer').addEventListener('mousemove', (e) => {
    $('toolbar').classList.add('visible');
    clearTimeout(hideTimer);
    if (e.clientY > 80) hideTimer = setTimeout(() => $('toolbar').classList.remove('visible'), 1800);
  });

  // Live stats: fps · bitrate · round-trip time
  function startStats(pc) {
    let lastBytes = 0, lastTs = 0;
    clearInterval(statsTimer);
    statsTimer = setInterval(async () => {
      if (!pc || pc.connectionState === 'closed') return;
      const report = await pc.getStats();
      let fps = 0, mbps = 0, rtt = null, res = '';
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          fps = Math.round(s.framesPerSecond || 0);
          if (lastTs) mbps = ((s.bytesReceived - lastBytes) * 8) / ((s.timestamp - lastTs) * 1000);
          lastBytes = s.bytesReceived; lastTs = s.timestamp;
          if (s.frameWidth) res = `${s.frameWidth}×${s.frameHeight}`;
        }
        if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated && s.currentRoundTripTime != null) {
          rtt = Math.round(s.currentRoundTripTime * 1000);
        }
      });
      $('stats').textContent = [res, `${fps} fps`, `${mbps.toFixed(1)} Mbps`, rtt != null ? `${rtt} ms` : null]
        .filter(Boolean).join(' · ');
    }, 1000);
  }

  window.addEventListener('beforeunload', () => { leave(true); stopHosting(); });
})();
