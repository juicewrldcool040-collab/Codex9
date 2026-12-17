/* BetterDesktop for Android — liquid glass viewer.
   Talks the same protocol as the desktop app (renderer/renderer.js). */
(() => {
  'use strict';

  const PREFIX = 'betterdesktop-v1-';
  const $ = (id) => document.getElementById(id);
  const native = window.BDNative || null;
  const body = document.body;

  // ======================= settings =======================
  const DEFAULTS = {
    fps: 60, res: 0, mbps: 15, prefer: 'smooth', lowLatency: true, audio: true,
    fit: 'contain', stats: true, autoHide: true,
    touch: 'trackpad', sens: 1.5, scroll: 4, pads: true, haptics: true,
    blur: 28, aurora: true, tint: 'ocean',
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('bd.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('bd.' + k, JSON.stringify(v)); } catch {} },
  };
  const S = Object.assign({}, DEFAULTS, store.get('settings', {}));
  const NUMERIC = new Set(['fps', 'res', 'mbps', 'sens', 'scroll', 'blur']);

  function applyLook() {
    document.documentElement.style.setProperty('--blur', S.blur + 'px');
    body.classList.toggle('still', !S.aurora);
    body.classList.remove('t-ocean', 't-sunset', 't-mint', 't-mono');
    body.classList.add('t-' + S.tint);
  }
  function applyViewerSettings() {
    video.style.objectFit = S.fit;
    video.muted = !S.audio;
    $('hud').hidden = !S.stats || !inSession();
    $('touchLabel').textContent = S.touch === 'trackpad' ? 'Trackpad' : 'Direct';
    updateCursor();
    if (viewCall) tuneReceivers(viewCall.peerConnection);
  }
  const STREAM_KEYS = new Set(['fps', 'res', 'mbps', 'prefer']);
  function setSetting(k, v) {
    S[k] = NUMERIC.has(k) ? Number(v) : v;
    store.set('settings', S);
    renderSettings();
    applyLook();
    applyViewerSettings();
    if (STREAM_KEYS.has(k)) sendQuality();
  }

  function renderSettings() {
    document.querySelectorAll('.seg, .swatches').forEach((seg) => {
      const k = seg.dataset.key;
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(S[k]) === b.dataset.v));
    });
    document.querySelectorAll('.switch input').forEach((i) => { i.checked = !!S[i.dataset.key]; });
    document.querySelectorAll('.glass-range').forEach((r) => {
      r.value = S[r.dataset.key];
      r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min)) * 100 + '%');
    });
    $('bitrateVal').textContent = S.mbps + ' Mbps';
    $('sensVal').textContent = S.sens.toFixed(1) + '×';
    $('scrollVal').textContent = S.scroll + '×';
    $('blurVal').textContent = S.blur + ' px';
  }

  document.querySelectorAll('.seg, .swatches').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) { buzz(8); setSetting(seg.dataset.key, b.dataset.v); }
    });
  });
  document.querySelectorAll('.switch input').forEach((i) => i.addEventListener('change', () => { buzz(8); setSetting(i.dataset.key, i.checked); }));
  document.querySelectorAll('.glass-range').forEach((r) => {
    r.addEventListener('input', () => {
      S[r.dataset.key] = Number(r.value);
      renderSettings(); applyLook(); applyViewerSettings();
    });
    r.addEventListener('change', () => setSetting(r.dataset.key, r.value));
  });
  $('resetSettings').onclick = () => {
    Object.assign(S, DEFAULTS); store.set('settings', S);
    renderSettings(); applyLook(); applyViewerSettings(); sendQuality();
    toast('Settings reset');
  };

  // settings sheet
  function openSheet() { $('sheet').hidden = false; $('sheetScrim').hidden = false; showDock(false); }
  function closeSheet() { $('sheet').hidden = true; $('sheetScrim').hidden = true; if (inSession()) showDock(true); }
  $('openSettings').onclick = openSheet;
  $('closeSettings').onclick = closeSheet;
  $('sheetScrim').onclick = closeSheet;
  // swipe the sheet down to close
  (() => {
    let y0 = null;
    $('sheet').addEventListener('touchstart', (e) => { y0 = $('sheet').querySelector('.sheet-body').scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
    $('sheet').addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      const dy = e.touches[0].clientY - y0;
      $('sheet').style.transform = dy > 0 ? `translateY(${dy}px)` : '';
    }, { passive: true });
    $('sheet').addEventListener('touchend', (e) => {
      if (y0 == null) return;
      const dy = e.changedTouches[0].clientY - y0;
      $('sheet').style.transform = '';
      if (dy > 110) closeSheet();
      y0 = null;
    });
  })();

  // ======================= helpers =======================
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function buzz(ms) {
    if (!S.haptics) return;
    try { if (native && native.vibrate) native.vibrate(ms); else if (navigator.vibrate) navigator.vibrate(ms); } catch {}
  }
  function setStatus(msg, err) {
    $('status').hidden = !msg;
    $('status').classList.toggle('err', !!err);
    $('statusText').textContent = msg || '';
  }
  const fmt = (c) => c.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');

  // ======================= code entry =======================
  let code = '';
  function renderCode() {
    const boxes = $('codeBoxes').querySelectorAll('span');
    boxes.forEach((b, i) => {
      b.textContent = code[i] || '';
      b.classList.toggle('filled', i < code.length);
      b.classList.toggle('cur', i === code.length);
    });
    $('connectBtn').disabled = code.length !== 9 || connecting;
  }
  function setCode(c) { code = String(c).replace(/\D/g, '').slice(0, 9); renderCode(); }
  $('keypad').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    buzz(6);
    if (b.dataset.k === 'del') return setCode(code.slice(0, -1));
    if (b.dataset.k === 'paste') {
      let txt = '';
      try { txt = native && native.clipboard ? native.clipboard() : await navigator.clipboard.readText(); } catch {}
      const d = (txt || '').replace(/\D/g, '');
      if (d.length >= 9) { setCode(d.slice(0, 9)); toast('Code pasted'); } else toast('No 9-digit code on the clipboard');
      return;
    }
    setCode(code + b.textContent);
  });
  // hardware keyboard / desktop testing
  window.addEventListener('keydown', (e) => {
    if ($('home').hidden || !$('sheet').hidden) return;
    if (/^\d$/.test(e.key)) setCode(code + e.key);
    else if (e.key === 'Backspace') setCode(code.slice(0, -1));
    else if (e.key === 'Enter' && code.length === 9) connect(code);
  });
  $('connectBtn').onclick = () => { if (code.length === 9) connect(code); };

  // ======================= recent PCs =======================
  function recent() { return store.get('recent', []); }
  function remember(c) {
    const list = recent().filter((r) => r.code !== c);
    list.unshift({ code: c, at: Date.now() });
    store.set('recent', list.slice(0, 6));
    renderRecent();
  }
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return Math.round(h / 24) + ' d ago';
  }
  function renderRecent() {
    const list = recent();
    $('recentWrap').hidden = !list.length;
    const ul = $('recentList');
    ul.replaceChildren();
    for (const r of list) {
      const li = document.createElement('li');
      li.innerHTML = '<span class="pc"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg></span><span class="meta"><b></b><small></small></span><button class="x" aria-label="Remove">✕</button>';
      li.querySelector('b').textContent = fmt(r.code);
      li.querySelector('small').textContent = 'Last connected ' + ago(r.at);
      li.onclick = (e) => {
        if (e.target.closest('.x')) {
          store.set('recent', recent().filter((x) => x.code !== r.code));
          renderRecent();
          return;
        }
        buzz(8); setCode(r.code); connect(r.code);
      };
      ul.append(li);
    }
  }
  $('clearRecent').onclick = () => { store.set('recent', []); renderRecent(); };

  // ======================= connection =======================
  const video = $('remoteVideo');
  let peer = null, conn = null, viewCall = null;
  let connecting = false, controlOn = false, hostPadOk = false, hostQualityOk = false;
  let statsTimer = null, currentCode = '';
  const inSession = () => !$('viewer').hidden;

  function screen(name) {
    $('home').hidden = name !== 'home';
    $('viewer').hidden = name !== 'viewer';
    body.classList.toggle('in-session', name === 'viewer');
    if (native && native.setImmersive) try { native.setImmersive(name === 'viewer'); } catch {}
  }

  function send(msg) { if (conn && conn.open) conn.send(msg); }

  function sendQuality() {
    send({ t: 'quality', fps: S.fps, mbps: S.mbps, res: S.res, prefer: S.prefer });
  }

  function connect(c) {
    leave(true);
    connecting = true; currentCode = c; renderCode();
    setStatus('Finding the PC…');
    const hostId = PREFIX + c;
    peer = new Peer({ debug: 1 });

    peer.on('open', () => {
      conn = peer.connect(hostId, { reliable: true });
      conn.on('open', () => setStatus('Waiting for the PC owner to let you in…'));
      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.t === 'denied') { leave(); setStatus('The PC owner declined the connection.', true); }
        if (msg.t === 'accepted') {
          hostPadOk = !!msg.pad;
          hostQualityOk = false;
          sendQuality();
        }
        if (msg.t === 'quality-ok') {
          if (!hostQualityOk && inSession()) toast(`Stream: ${msg.fps || S.fps} fps · ${S.res ? S.res + 'p' : 'native'} · ${msg.mbps || S.mbps} Mbps`);
          hostQualityOk = true;
        }
        if (msg.t === 'accepted' || msg.t === 'control') setControl(!!msg.control);
      });
      conn.on('close', () => { if (viewCall || conn) { leave(); setStatus('Session ended.', true); } });
    });

    peer.on('call', (call) => {
      if (call.peer !== hostId) return call.close();
      viewCall = call;
      call.answer();
      call.on('stream', (stream) => {
        tuneReceivers(call.peerConnection);
        video.srcObject = stream;
        video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
        connecting = false;
        screen('viewer');
        setStatus('');
        remember(c);
        applyViewerSettings();
        showDock(true);
        startStats(call.peerConnection);
        buzz(20);
        setTimeout(() => {
          if (inSession() && !hostQualityOk && (S.fps !== 60 || S.res || S.mbps !== 15))
            toast('This PC runs an older BetterDesktop, so stream settings are not applied. Update it on the PC.');
        }, 4000);
      });
      call.on('close', () => { if (viewCall === call) { leave(); setStatus('Session ended.', true); } });
    });

    peer.on('error', (err) => {
      const msg = err.type === 'peer-unavailable' ? 'No PC is sharing with that code. Check the digits.'
        : err.type === 'network' || err.type === 'server-error' ? 'Could not reach the connection server. Check your internet.'
        : 'Connection error: ' + (err.type || err.message);
      leave();
      setStatus(msg, true);
    });
  }

  function leave(silent) {
    if (controlOn) send({ t: 'releaseAll' });
    releasePads();
    hostPadOk = false;
    setControl(false);
    clearInterval(statsTimer);
    const p = peer;
    conn = null; viewCall = null; peer = null;
    if (p) try { p.destroy(); } catch {}
    video.srcObject = null;
    connecting = false;
    screen('home');
    closeSheet();
    renderCode();
    if (silent) setStatus('');
  }

  function tuneReceivers(pc) {
    if (!pc) return;
    pc.getReceivers().forEach((r) => {
      try { r.playoutDelayHint = S.lowLatency ? 0 : null; } catch {}
      try { r.jitterBufferTarget = S.lowLatency ? 0 : null; } catch {}
    });
  }

  function setControl(on) {
    if (!on) releasePads();
    controlOn = on;
    $('modePill').textContent = on ? 'Controlling' : 'Watching only';
    $('modePill').classList.toggle('on', on);
    updateCursor();
  }

  // ======================= stats =======================
  function startStats(pc) {
    let lastBytes = 0, lastTs = 0;
    clearInterval(statsTimer);
    statsTimer = setInterval(async () => {
      if (!pc || pc.connectionState === 'closed' || !S.stats) return;
      const report = await pc.getStats();
      let fps = 0, mbps = 0, rtt = null, res = '';
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          fps = Math.round(s.framesPerSecond || 0);
          if (lastTs) mbps = ((s.bytesReceived - lastBytes) * 8) / ((s.timestamp - lastTs) * 1000);
          lastBytes = s.bytesReceived; lastTs = s.timestamp;
          if (s.frameHeight) res = s.frameHeight + 'p';
        }
        if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated && s.currentRoundTripTime != null) {
          rtt = Math.round(s.currentRoundTripTime * 1000);
        }
      });
      $('hudText').textContent = [res, fps + ' fps', mbps.toFixed(1) + ' Mbps', rtt != null ? rtt + ' ms' : null].filter(Boolean).join(' · ');
    }, 1000);
  }

  // ======================= dock =======================
  let dockTimer;
  function showDock(on) {
    $('dock').classList.toggle('hide', !on);
    $('dockHandle').hidden = on;
    body.classList.toggle('mode-hidden', !on);
    clearTimeout(dockTimer);
    if (on && S.autoHide && inSession()) dockTimer = setTimeout(() => showDock(false), 3500);
  }
  $('dockHandle').onclick = () => { buzz(6); showDock(true); };
  let rightNext = false;
  $('dock').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    buzz(8);
    showDock(true);
    switch (b.dataset.a) {
      case 'kb': openKeyboard(); break;
      case 'rclick':
        rightNext = !rightNext;
        b.classList.toggle('on', rightNext);
        if (rightNext) toast('Next tap is a right-click');
        break;
      case 'touch': setSetting('touch', S.touch === 'trackpad' ? 'direct' : 'trackpad'); toast(S.touch === 'trackpad' ? 'Trackpad mode' : 'Direct touch mode'); break;
      case 'esc': if (controlOn) tapKey('Escape'); break;
      case 'settings': openSheet(); break;
      case 'leave': leave(); setStatus('Disconnected.'); break;
    }
  });

  // ======================= pointer mapping =======================
  function contentRect() {
    const r = video.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    let w, h;
    if (S.fit === 'fill') { w = r.width; h = r.height; }
    else {
      const s = S.fit === 'cover' ? Math.max(r.width / vw, r.height / vh) : Math.min(r.width / vw, r.height / vh);
      w = vw * s; h = vh * s;
    }
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, w, h };
  }
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  function normAt(px, py) {
    const c = contentRect();
    if (!c) return null;
    return { x: clamp01((px - c.left) / c.w), y: clamp01((py - c.top) / c.h) };
  }

  const cur = { x: 0.5, y: 0.5 };
  function updateCursor() {
    const el = $('cursor');
    const c = contentRect();
    const show = inSession() && controlOn && S.touch === 'trackpad' && c;
    el.hidden = !show;
    if (show) { el.style.left = c.left + cur.x * c.w + 'px'; el.style.top = c.top + cur.y * c.h + 'px'; }
  }
  video.addEventListener('loadedmetadata', updateCursor);
  window.addEventListener('resize', () => setTimeout(updateCursor, 50));

  let moveQueued = false;
  function sendMove() {
    if (moveQueued) return;
    moveQueued = true;
    requestAnimationFrame(() => { moveQueued = false; send({ t: 'move', x: cur.x, y: cur.y }); updateCursor(); });
  }
  function click(b) {
    send({ t: 'move', x: cur.x, y: cur.y });
    send({ t: 'down', b }); send({ t: 'up', b });
    buzz(10);
  }

  // ======================= touch gestures =======================
  // 1 finger: move (trackpad) or point (direct) · tap = click · hold = drag
  // 2 fingers: drag = scroll, tap = right-click · 3-finger tap = keyboard
  let g = null;
  const stage = $('viewer');
  stage.addEventListener('touchstart', (e) => {
    if (e.target.closest('.dock, .dock-handle, .pill, .hud')) return;
    e.preventDefault();
    const t = e.touches[0];
    if (!g) {
      g = { t0: performance.now(), x0: t.clientX, y0: t.clientY, lx: t.clientX, ly: t.clientY, fingers: 1, moved: false, scrolled: false, dragging: false, lp: null };
      if (controlOn) {
        if (S.touch === 'direct') { const p = normAt(t.clientX, t.clientY); if (p) { cur.x = p.x; cur.y = p.y; sendMove(); } }
        g.lp = setTimeout(() => {
          if (g && g.fingers === 1 && !g.moved) { g.dragging = true; send({ t: 'move', x: cur.x, y: cur.y }); send({ t: 'down', b: 0 }); buzz(25); }
        }, 420);
      }
    }
    g.fingers = Math.max(g.fingers, e.touches.length);
    if (e.touches.length >= 2) {
      clearTimeout(g.lp);
      g.sx = midX(e.touches); g.sy = midY(e.touches);
    }
  }, { passive: false });

  const midX = (ts) => (ts[0].clientX + ts[1].clientX) / 2;
  const midY = (ts) => (ts[0].clientY + ts[1].clientY) / 2;

  stage.addEventListener('touchmove', (e) => {
    if (!g) return;
    e.preventDefault();
    const t = e.touches[0];
    if (Math.hypot(t.clientX - g.x0, t.clientY - g.y0) > 9) { g.moved = true; if (!g.dragging) clearTimeout(g.lp); }
    if (!controlOn) return;

    if (e.touches.length >= 2) {
      const mx = midX(e.touches), my = midY(e.touches);
      const dx = (g.sx - mx) * S.scroll, dy = (g.sy - my) * S.scroll;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
        send({ t: 'wheel', dx, dy });
        g.sx = mx; g.sy = my; g.scrolled = true;
      }
      return;
    }
    if (g.fingers > 1) return;
    if (S.touch === 'trackpad') {
      const c = contentRect();
      if (c) {
        const dx = t.clientX - g.lx, dy = t.clientY - g.ly;
        // a little acceleration for fast flicks
        const accel = 1 + Math.min(1.5, Math.hypot(dx, dy) / 40);
        cur.x = clamp01(cur.x + (dx * S.sens * accel) / c.w);
        cur.y = clamp01(cur.y + (dy * S.sens * accel) / c.h);
        sendMove();
      }
    } else {
      const p = normAt(t.clientX, t.clientY);
      if (p) { cur.x = p.x; cur.y = p.y; sendMove(); }
    }
    g.lx = t.clientX; g.ly = t.clientY;
  }, { passive: false });

  stage.addEventListener('touchend', (e) => {
    if (!g || e.touches.length > 0) return;
    e.preventDefault();
    clearTimeout(g.lp);
    const quick = performance.now() - g.t0 < 320;
    if (!controlOn) {
      if (!g.moved && quick) showDock($('dock').classList.contains('hide'));
    } else if (g.dragging) {
      send({ t: 'up', b: 0 }); buzz(10);
    } else if (g.fingers === 3 && !g.moved) {
      openKeyboard();
    } else if (g.fingers === 2 && !g.scrolled && quick) {
      click(2);
    } else if (g.fingers === 1 && !g.moved && quick) {
      if (rightNext) { click(2); rightNext = false; $('dock').querySelector('[data-a=rclick]').classList.remove('on'); }
      else click(0);
    }
    g = null;
  }, { passive: false });
  stage.addEventListener('touchcancel', () => { if (g && g.dragging) send({ t: 'up', b: 0 }); g = null; });

  // ======================= keyboard =======================
  function openKeyboard() {
    if (!controlOn) return toast('The PC owner gave you view-only access');
    const k = $('kb');
    k.value = ' ';
    k.blur();
    setTimeout(() => k.focus(), 30);
    if (native && native.showKeyboard) try { native.showKeyboard(); } catch {}
  }
  function tapKey(code, shift) {
    if (shift) send({ t: 'kdown', code: 'ShiftLeft' });
    send({ t: 'kdown', code }); send({ t: 'kup', code });
    if (shift) send({ t: 'kup', code: 'ShiftLeft' });
  }
  const SYM = {
    ' ': ['Space'], '.': ['Period'], ',': ['Comma'], '-': ['Minus'], '/': ['Slash'], ';': ['Semicolon'], "'": ['Quote'],
    '=': ['Equal'], '[': ['BracketLeft'], ']': ['BracketRight'], '\\': ['Backslash'], '`': ['Backquote'],
    '!': ['Digit1', 1], '@': ['Digit2', 1], '#': ['Digit3', 1], '$': ['Digit4', 1], '%': ['Digit5', 1], '^': ['Digit6', 1],
    '&': ['Digit7', 1], '*': ['Digit8', 1], '(': ['Digit9', 1], ')': ['Digit0', 1], '_': ['Minus', 1], '+': ['Equal', 1],
    '{': ['BracketLeft', 1], '}': ['BracketRight', 1], '|': ['Backslash', 1], ':': ['Semicolon', 1], '"': ['Quote', 1],
    '<': ['Comma', 1], '>': ['Period', 1], '?': ['Slash', 1], '~': ['Backquote', 1], '\n': ['Enter'],
  };
  $('kb').addEventListener('input', (e) => {
    if (!controlOn) return;
    if (e.inputType === 'deleteContentBackward') tapKey('Backspace');
    else if (e.data) {
      for (const ch of e.data) {
        if (/[a-z]/.test(ch)) tapKey('Key' + ch.toUpperCase());
        else if (/[A-Z]/.test(ch)) tapKey('Key' + ch, true);
        else if (/[0-9]/.test(ch)) tapKey('Digit' + ch);
        else if (SYM[ch]) tapKey(SYM[ch][0], !!SYM[ch][1]);
      }
    }
    e.target.value = ' ';
  });
  $('kb').addEventListener('keydown', (e) => {
    if (!controlOn) return;
    if (e.key === 'Enter') { e.preventDefault(); tapKey('Enter'); }
    if (e.key === 'Backspace' && e.target.value === '') tapKey('Backspace');
  });

  // ======================= controllers =======================
  const padLast = new Map();
  const q = (v) => Math.round(v * 1000) / 1000;
  const dz = (v) => (Math.abs(v) < 0.06 ? 0 : v);
  let padWarned = false;
  function releasePads() { for (const i of padLast.keys()) send({ t: 'pad', i, off: true }); padLast.clear(); }
  function pollPads() {
    const ok = S.pads && controlOn && hostPadOk && conn && conn.open;
    const seen = new Set();
    for (const gp of navigator.getGamepads ? navigator.getGamepads() : []) {
      if (!gp || !gp.connected || gp.index > 3) continue;
      seen.add(gp.index);
      let b = 0;
      gp.buttons.forEach((btn, idx) => { if (idx < 17 && (btn.pressed || btn.value > 0.5)) b |= 1 << idx; });
      const ax = gp.axes;
      const a = [dz(ax[0] || 0), dz(ax[1] || 0), dz(ax[2] || 0), dz(ax[3] || 0)].map(q);
      const lt = q(gp.buttons[6] ? gp.buttons[6].value : 0), rt = q(gp.buttons[7] ? gp.buttons[7].value : 0);
      const sig = `${b}|${a.join(',')}|${lt}|${rt}`;
      if (ok && padLast.get(gp.index) !== sig) { padLast.set(gp.index, sig); send({ t: 'pad', i: gp.index, b: b >>> 0, a, lt, rt }); }
      if (!ok && inSession() && controlOn && S.pads && !hostPadOk && !padWarned && b) { padWarned = true; toast('This PC can\u2019t take controller input'); }
    }
    for (const i of [...padLast.keys()]) if (!seen.has(i) || !ok) { send({ t: 'pad', i, off: true }); padLast.delete(i); }
    requestAnimationFrame(pollPads);
  }
  requestAnimationFrame(pollPads);
  window.addEventListener('gamepadconnected', (e) => toast('Controller connected: ' + e.gamepad.id.split('(')[0].trim()));

  // ======================= Android back button =======================
  window.bdBack = () => {
    if (!$('sheet').hidden) { closeSheet(); return 'handled'; }
    if (inSession()) { leave(); setStatus('Disconnected.'); return 'handled'; }
    return 'exit';
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden && controlOn) send({ t: 'releaseAll' }); });

  // ======================= start =======================
  renderSettings();
  applyLook();
  renderCode();
  renderRecent();
  screen('home');
})();
