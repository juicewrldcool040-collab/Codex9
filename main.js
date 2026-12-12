// BetterDesktop — main process: window, screen capture, and OS input injection.
const { app, BrowserWindow, ipcMain, desktopCapturer, session, screen, shell } = require('electron');
const { spawn } = require('child_process');
const path = require('path');

// Input injection (mouse/keyboard). Optional: viewing still works without it.
let nut = null;
try {
  nut = require('@nut-tree-fork/nut-js');
  nut.mouse.config.autoDelayMs = 0;
  nut.mouse.config.mouseSpeed = 100000;
  nut.keyboard.config.autoDelayMs = 0;
} catch (e) {
  console.warn('[betterdesktop] Remote control disabled (nut-js not available):', e.message);
}

// Virtual controllers (Windows only): needs the ViGEmBus driver + the optional "vigemclient" module.
let vigem = null;
let vigemError = 'Controllers are only supported when the shared computer runs Windows.';
if (process.platform === 'win32') {
  try {
    const ViGEmClient = require('vigemclient');
    const client = new ViGEmClient();
    const err = client.connect();
    if (err) throw err;
    vigem = client;
    vigemError = null;
  } catch (e) {
    vigemError = 'Controller support needs the ViGEmBus driver: https://github.com/nefarius/ViGEmBus/releases';
    console.warn('[betterdesktop] Virtual controllers disabled:', e && e.message ? e.message : e);
  }
}
const pads = new Map(); // "session:index" -> X360 controller

// ---------- Driver-free virtual controller (Windows 10 1809+ built-in InputInjector) ----------
// A hidden Windows PowerShell 5.1 helper creates real virtual gamepads with no driver install.
// Games that use Windows.Gaming.Input / GameInput see it. Older XInput-only games may not:
// for those, the host can switch remote controllers to keyboard + mouse.
const NATIVE_PAD_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  [void][Windows.UI.Input.Preview.Injection.InputInjector, Windows.UI.Input.Preview, ContentType=WindowsRuntime]
  [void][Windows.UI.Input.Preview.Injection.InjectedInputGamepadInfo, Windows.UI.Input.Preview, ContentType=WindowsRuntime]
  [void][Windows.Gaming.Input.GamepadButtons, Windows.Gaming.Input, ContentType=WindowsRuntime]
  $test = [Windows.UI.Input.Preview.Injection.InputInjector]::TryCreate()
  if (-not $test) { throw 'InputInjector is not available on this version of Windows' }
  [Console]::Out.WriteLine('READY'); [Console]::Out.Flush()
} catch { [Console]::Out.WriteLine('ERR ' + $_.Exception.Message); [Console]::Out.Flush(); exit 1 }
$inv = [Globalization.CultureInfo]::InvariantCulture
$pads = @{}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $p = $line.Split(' ')
    if ($p[0] -eq 'off') {
      if ($pads.ContainsKey($p[1])) { $pads[$p[1]].UninitializeGamepadInjection(); $pads.Remove($p[1]) }
      continue
    }
    $id = $p[0]
    if (-not $pads.ContainsKey($id)) {
      $inj = [Windows.UI.Input.Preview.Injection.InputInjector]::TryCreate()
      $inj.InitializeGamepadInjection()
      $pads[$id] = $inj
    }
    $g = New-Object Windows.UI.Input.Preview.Injection.InjectedInputGamepadInfo
    $g.Buttons = [Windows.Gaming.Input.GamepadButtons][uint32]$p[1]
    $g.LeftThumbstickX  = [double]::Parse($p[2], $inv)
    $g.LeftThumbstickY  = [double]::Parse($p[3], $inv)
    $g.RightThumbstickX = [double]::Parse($p[4], $inv)
    $g.RightThumbstickY = [double]::Parse($p[5], $inv)
    $g.LeftTrigger      = [double]::Parse($p[6], $inv)
    $g.RightTrigger     = [double]::Parse($p[7], $inv)
    $pads[$id].InjectGamepadInput($g)
  } catch { [Console]::Error.WriteLine($_.Exception.Message) }
}
foreach ($i in $pads.Values) { try { $i.UninitializeGamepadInjection() } catch {} }
`;

let nativePad = { proc: null, ready: false, error: null };
let padPreference = 'keys'; // host choice when no ViGEmBus: 'keys' (works in most games) | 'controller' (built-in, few games see it)
const nativeReady = new Promise((resolve) => {
  if (process.platform !== 'win32' || vigem) return resolve(false);
  let done = false;
  const finish = (ok, err) => { if (!done) { done = true; nativePad.ready = ok; nativePad.error = err || null; resolve(ok); } };
  try {
    const encoded = Buffer.from(NATIVE_PAD_SCRIPT, 'utf16le').toString('base64');
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    nativePad.proc = proc;
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      if (buf.includes('READY')) finish(true);
      const m = buf.match(/ERR (.*)/);
      if (m) finish(false, m[1].trim());
    });
    proc.stderr.on('data', (d) => console.warn('[betterdesktop] native pad:', d.toString().trim()));
    proc.on('error', (e) => finish(false, e.message));
    proc.on('exit', () => { nativePad.ready = false; nativePad.proc = null; finish(false, 'helper exited'); });
    setTimeout(() => finish(false, 'helper did not start in time'), 10000);
  } catch (e) { finish(false, e.message); }
});

// Gamepad API standard index -> Windows.Gaming.Input.GamepadButtons flag
const NATIVE_FLAGS = { 9: 1, 8: 2, 0: 4, 1: 8, 2: 16, 3: 32, 12: 64, 13: 128, 14: 256, 15: 512, 4: 1024, 5: 2048, 10: 4096, 11: 8192 };
const nativeLast = new Set();
function nativePadSend(key, st) {
  const proc = nativePad.proc;
  if (!proc || !nativePad.ready) return false;
  const id = key.replace(/[^0-9:]/g, '').replace(':', '_');
  if (st.off) {
    if (nativeLast.has(id)) { proc.stdin.write(`off ${id}\n`); nativeLast.delete(id); }
    return true;
  }
  const bits = Number(st.b) >>> 0;
  let flags = 0;
  for (const [idx, f] of Object.entries(NATIVE_FLAGS)) if (bits & (1 << Number(idx))) flags |= f;
  const a = Array.isArray(st.a) ? st.a.map(clampAxis) : [0, 0, 0, 0];
  const n = (v) => (Math.round(v * 1000) / 1000).toFixed(3);
  const t = (v) => n(Math.min(1, Math.max(0, Number(v) || 0)));
  // browser: down is +Y; Windows.Gaming.Input: up is +Y
  proc.stdin.write(`${id} ${flags} ${n(a[0])} ${n(-a[1])} ${n(a[2])} ${n(-a[3])} ${t(st.lt)} ${t(st.rt)}\n`);
  nativeLast.add(id);
  return true;
}
const MAX_PADS = 4;

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 500,
    backgroundColor: '#0d0e12',
    title: 'BetterDesktop',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false, // keep streaming smoothly when the host window is minimized
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  // getDisplayMedia() in the renderer -> capture the primary screen (plus system audio on Windows).
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const primaryId = String(screen.getPrimaryDisplay().id);
      const src = sources.find((s) => s.display_id === primaryId) || sources[0];
      if (!src) return callback({});
      callback(process.platform === 'win32' ? { video: src, audio: 'loopback' } : { video: src });
    } catch (err) {
      console.error('[betterdesktop] capture failed:', err);
      callback({});
    }
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------- IPC ----------
ipcMain.handle('input:capable', () => !!nut);
function currentPadMode() {
  if (vigem) return 'xbox';
  if (nativePad.ready && padPreference === 'controller') return 'native';
  if (nut) return 'keys';
  return 'none';
}
ipcMain.handle('pad:capable', async () => {
  await nativeReady;
  const mode = currentPadMode();
  return {
    ok: mode !== 'none',
    mode,
    nativeAvailable: nativePad.ready,
    driverMissing: process.platform === 'win32' && !vigem,
    reason: mode === 'xbox' ? null
      : mode === 'native' ? null
      : mode === 'keys' ? 'No controller driver on this PC, so remote controllers act as keyboard + mouse.'
      : vigemError,
  };
});
ipcMain.handle('pad:openDriverPage', () => shell.openExternal('https://github.com/nefarius/ViGEmBus/releases/latest'));
ipcMain.handle('pad:setPreference', (_e, pref) => {
  // switching away: unplug any virtual pads / release emulated keys
  for (const id of [...nativeLast]) nativePadSend(id.replace('_', ':'), { off: true });
  for (const key of [...emu.keys()]) emulatePad(key, { off: true });
  padPreference = pref === 'keys' ? 'keys' : 'controller';
  return currentPadMode();
});

// ---------- Controller -> keyboard/mouse fallback (works without any driver) ----------
// Left stick = WASD, D-pad = arrows, right stick = mouse, RT = left click, LT = right click.
const KEY_BUTTONS = {
  0: 'Space', 1: 'LeftControl', 2: 'R', 3: 'E', 4: 'Q', 5: 'F',
  8: 'Tab', 9: 'Escape', 10: 'LeftShift', 11: 'V',
  12: 'Up', 13: 'Down', 14: 'Left', 15: 'Right',
};
const emu = new Map(); // pad key -> { keys:Set, mouse:Set, rx, ry }
let emuTimer = null;

function emuLoop() {
  let any = false;
  for (const st of emu.values()) {
    const { rx, ry } = st;
    if (Math.abs(rx) < 0.08 && Math.abs(ry) < 0.08) continue;
    any = true;
    const speed = 22; // pixels per tick at full tilt
    const curve = (v) => Math.sign(v) * Math.pow(Math.abs(v), 1.6) * speed;
    queue = queue.then(async () => {
      const p = await nut.mouse.getPosition();
      await nut.mouse.setPosition(new nut.Point(Math.round(p.x + curve(rx)), Math.round(p.y + curve(ry))));
    }).catch(() => {});
  }
  if (!any) { clearInterval(emuTimer); emuTimer = null; }
}

async function emuSet(st, wantKeys, wantMouse) {
  const { keyboard, mouse, Key, Button } = nut;
  for (const k of [...st.keys]) if (!wantKeys.has(k)) { st.keys.delete(k); await keyboard.releaseKey(Key[k]); }
  for (const k of wantKeys) if (!st.keys.has(k) && Key[k] !== undefined) { st.keys.add(k); await keyboard.pressKey(Key[k]); }
  for (const b of [...st.mouse]) if (!wantMouse.has(b)) { st.mouse.delete(b); await mouse.releaseButton(Button[b]); }
  for (const b of wantMouse) if (!st.mouse.has(b)) { st.mouse.add(b); await mouse.pressButton(Button[b]); }
}

function emulatePad(key, st) {
  if (!nut) return;
  let s = emu.get(key);
  if (st.off) {
    if (s) { emu.delete(key); queue = queue.then(() => emuSet(s, new Set(), new Set())).catch(() => {}); }
    return;
  }
  if (!s) { s = { keys: new Set(), mouse: new Set(), rx: 0, ry: 0 }; emu.set(key, s); }
  const bits = Number(st.b) >>> 0;
  const a = Array.isArray(st.a) ? st.a.map(clampAxis) : [0, 0, 0, 0];
  const keys = new Set();
  for (const [idx, name] of Object.entries(KEY_BUTTONS)) if (bits & (1 << Number(idx))) keys.add(name);
  if (a[1] < -0.5) keys.add('W');
  if (a[1] > 0.5) keys.add('S');
  if (a[0] < -0.5) keys.add('A');
  if (a[0] > 0.5) keys.add('D');
  const mouseBtns = new Set();
  if ((Number(st.rt) || 0) > 0.5) mouseBtns.add('LEFT');
  if ((Number(st.lt) || 0) > 0.5) mouseBtns.add('RIGHT');
  s.rx = a[2] || 0;
  s.ry = a[3] || 0;
  queue = queue.then(() => emuSet(s, keys, mouseBtns)).catch((e) => console.warn('[betterdesktop] pad emu:', e.message));
  if (!emuTimer && (Math.abs(s.rx) >= 0.08 || Math.abs(s.ry) >= 0.08)) emuTimer = setInterval(emuLoop, 16);
}

// ---------- Gamepads ----------
// Gamepad API "standard" button index -> X360 button name
const PAD_BUTTONS = {
  0: 'A', 1: 'B', 2: 'X', 3: 'Y', 4: 'LEFT_SHOULDER', 5: 'RIGHT_SHOULDER',
  8: 'BACK', 9: 'START', 10: 'LEFT_THUMB', 11: 'RIGHT_THUMB', 16: 'GUIDE',
};
const clampAxis = (v) => Math.min(1, Math.max(-1, Number(v) || 0));

function getPad(key) {
  if (pads.has(key)) return pads.get(key);
  if (!vigem || pads.size >= MAX_PADS) return null;
  const pad = vigem.createX360Controller();
  const err = pad.connect();
  if (err) { console.warn('[betterdesktop] pad connect failed:', err.message || err); return null; }
  pad.updateMode = 'manual';
  pads.set(key, pad);
  return pad;
}

function removePad(key) {
  const pad = pads.get(key);
  if (!pad) return;
  try { pad.disconnect(); } catch {}
  pads.delete(key);
}

ipcMain.on('pad:state', (_e, st) => {
  if (!st) return;
  const key = `${st.s}:${st.i}`;
  if (!vigem) {
    if (currentPadMode() === 'native' && nativePadSend(key, st)) return;
    return emulatePad(key, st);
  }
  if (st.off) return removePad(key);
  const pad = getPad(key);
  if (!pad) return;
  try {
    const bits = Number(st.b) >>> 0;
    for (const [idx, name] of Object.entries(PAD_BUTTONS)) {
      if (pad.button[name]) pad.button[name].setValue(!!(bits & (1 << Number(idx))));
    }
    const a = Array.isArray(st.a) ? st.a : [];
    pad.axis.leftX.setValue(clampAxis(a[0]));
    pad.axis.leftY.setValue(-clampAxis(a[1])); // browser: down = +, XInput: up = +
    pad.axis.rightX.setValue(clampAxis(a[2]));
    pad.axis.rightY.setValue(-clampAxis(a[3]));
    pad.axis.leftTrigger.setValue(Math.min(1, Math.max(0, Number(st.lt) || 0)));
    pad.axis.rightTrigger.setValue(Math.min(1, Math.max(0, Number(st.rt) || 0)));
    pad.axis.dpadHorz.setValue((bits & (1 << 15) ? 1 : 0) - (bits & (1 << 14) ? 1 : 0));
    pad.axis.dpadVert.setValue((bits & (1 << 12) ? 1 : 0) - (bits & (1 << 13) ? 1 : 0));
    pad.update();
  } catch (err) {
    console.warn('[betterdesktop] pad update failed:', err.message);
  }
});

ipcMain.on('pad:releaseSession', (_e, s) => {
  for (const key of [...pads.keys()]) if (key.startsWith(`${s}:`)) removePad(key);
  for (const key of [...emu.keys()]) if (key.startsWith(`${s}:`)) emulatePad(key, { off: true });
  for (const id of [...nativeLast]) if (id.startsWith(`${s}_`)) nativePadSend(id.replace('_', ':'), { off: true });
});

app.on('before-quit', () => {
  for (const key of [...pads.keys()]) removePad(key);
  if (nativePad.proc) { try { nativePad.proc.stdin.end(); } catch {} setTimeout(() => nativePad.proc && nativePad.proc.kill(), 500); }
});

ipcMain.on('app:attention', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.flashFrame(true);
  setTimeout(() => win && win.flashFrame(false), 4000);
});

// Run input events strictly in order.
let queue = Promise.resolve();
ipcMain.on('input:event', (_e, ev) => {
  if (!nut || !ev || typeof ev.t !== 'string') return;
  queue = queue.then(() => handleInput(ev)).catch((err) => console.warn('[betterdesktop] input error:', err.message));
});

const BUTTONS = ['LEFT', 'MIDDLE', 'RIGHT'];
const held = { keys: new Set(), buttons: new Set() };
const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

async function handleInput(ev) {
  const { mouse, keyboard, Point, Button } = nut;
  switch (ev.t) {
    case 'move': {
      const d = screen.getPrimaryDisplay();
      // nut-js uses physical pixels on Windows/Linux, points on macOS.
      const sf = process.platform === 'darwin' ? 1 : d.scaleFactor;
      const x = Math.round((d.bounds.x + clamp01(ev.x) * (d.bounds.width - 1)) * sf);
      const y = Math.round((d.bounds.y + clamp01(ev.y) * (d.bounds.height - 1)) * sf);
      await mouse.setPosition(new Point(x, y));
      break;
    }
    case 'down':
    case 'up': {
      const name = BUTTONS[ev.b];
      if (!name) return;
      if (ev.t === 'down') { await mouse.pressButton(Button[name]); held.buttons.add(name); }
      else { await mouse.releaseButton(Button[name]); held.buttons.delete(name); }
      break;
    }
    case 'wheel': {
      const steps = (v) => Math.min(20, Math.max(1, Math.round(Math.abs(v) / 50)));
      if (ev.dy > 0) await mouse.scrollDown(steps(ev.dy));
      else if (ev.dy < 0) await mouse.scrollUp(steps(ev.dy));
      if (ev.dx > 0) await mouse.scrollRight(steps(ev.dx));
      else if (ev.dx < 0) await mouse.scrollLeft(steps(ev.dx));
      break;
    }
    case 'kdown':
    case 'kup': {
      const key = mapKey(ev.code);
      if (key === undefined) return;
      if (ev.t === 'kdown') { await keyboard.pressKey(key); held.keys.add(key); }
      else { await keyboard.releaseKey(key); held.keys.delete(key); }
      break;
    }
    case 'releaseAll': {
      for (const k of held.keys) await keyboard.releaseKey(k).catch(() => {});
      for (const b of held.buttons) await mouse.releaseButton(Button[b]).catch(() => {});
      held.keys.clear();
      held.buttons.clear();
      break;
    }
  }
}

// KeyboardEvent.code -> nut-js Key enum (tries alternate names across nut-js versions).
const CODE_MAP = {
  Enter: ['Enter', 'Return'], NumpadEnter: ['Enter', 'Return'], Escape: ['Escape'], Backspace: ['Backspace'],
  Tab: ['Tab'], Space: ['Space'], Minus: ['Minus'], Equal: ['Equal'], BracketLeft: ['LeftBracket'],
  BracketRight: ['RightBracket'], Backslash: ['Backslash'], Semicolon: ['Semicolon'], Quote: ['Quote'],
  Backquote: ['Grave'], Comma: ['Comma'], Period: ['Period'], Slash: ['Slash'], CapsLock: ['CapsLock'],
  ShiftLeft: ['LeftShift'], ShiftRight: ['RightShift'], ControlLeft: ['LeftControl'], ControlRight: ['RightControl'],
  AltLeft: ['LeftAlt'], AltRight: ['RightAlt'], MetaLeft: ['LeftSuper', 'LeftCmd', 'LeftWin'],
  MetaRight: ['RightSuper', 'RightCmd', 'RightWin'], ContextMenu: ['Menu'], ArrowUp: ['Up'], ArrowDown: ['Down'],
  ArrowLeft: ['Left'], ArrowRight: ['Right'], Insert: ['Insert'], Delete: ['Delete'], Home: ['Home'], End: ['End'],
  PageUp: ['PageUp'], PageDown: ['PageDown'], PrintScreen: ['Print'], ScrollLock: ['ScrollLock'], Pause: ['Pause'],
  NumLock: ['NumLock'], NumpadAdd: ['Add'], NumpadSubtract: ['Subtract'], NumpadMultiply: ['Multiply'],
  NumpadDivide: ['Divide'], NumpadDecimal: ['Decimal'],
};

function mapKey(code) {
  if (typeof code !== 'string' || !nut) return undefined;
  const { Key } = nut;
  let names = CODE_MAP[code];
  if (!names) {
    let m;
    if ((m = code.match(/^Key([A-Z])$/))) names = [m[1]];
    else if ((m = code.match(/^Digit(\d)$/))) names = ['Num' + m[1]];
    else if ((m = code.match(/^Numpad(\d)$/))) names = ['NumPad' + m[1]];
    else if ((m = code.match(/^F(\d{1,2})$/))) names = ['F' + m[1]];
    else return undefined;
  }
  for (const n of names) if (Key[n] !== undefined) return Key[n];
  return undefined;
}
