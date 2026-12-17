# BetterDesktop — peer-to-peer remote desktop

**Downloads:** see this repo's **Releases** page for the ready-made `.exe` (Windows) and `.apk` (Android), built automatically by GitHub.

A Parsec-style app: share your screen with a 9-digit code, and the other person can watch or control your computer. Video goes **directly between the two computers** over WebRTC (H.264/VP8/VP9, up to 60 fps). Nothing is relayed through a server of yours.

Install BetterDesktop on **both** computers.

## Run it

1. Install [Node.js](https://nodejs.org) (LTS).
2. In this folder:
   ```bash
   npm install
   npm start
   ```
3. To build an installer (`.exe` / `.dmg` / `.AppImage`) to give to friends:
   ```bash
   npm run dist
   ```
   Or just double-click `build-exe.bat` on Windows. The finished `.exe` files are copied into this same folder.

## How to use it

**Computer being controlled (host)**
1. Click **Start sharing** to get a code like `482 019 337`.
2. Send the code to the other person.
3. When they connect, a prompt appears. Choose **Deny**, **Allow view only**, or **Allow control**.
4. You can turn control on/off or **Kick** a viewer at any time. **Stop sharing** ends everything.

**Computer connecting (viewer)**
1. Type the code and click **Connect**.
2. When the host accepts, their screen appears. Move the mouse to the top to show the toolbar (stats, fullscreen, disconnect).
3. With control on, click the video once to send it your keyboard input.

## Controllers

Plug a controller (Xbox, PlayStation, Switch Pro, or most USB/Bluetooth pads) into the **viewer** computer. While you have control, it shows up on the shared computer as a **virtual Xbox 360 controller**, so games see a normal pad. Up to 4 controllers are supported.

The **shared computer** needs two things:
1. Windows, with the **ViGEmBus** driver installed: https://github.com/nefarius/ViGEmBus/releases. Run the `.exe` installer, then reboot.
2. The `vigemclient` module compiled into the app. `build-exe.bat` tries to do this automatically. Compiling it needs "Visual Studio Build Tools" with the **Desktop development with C++** workload, plus Python. If those tools are missing, the build still finishes, but without controller support, and the app says so on its home screen.

**No driver? Still a real controller.** Without ViGEmBus, BetterDesktop uses a virtual controller built into Windows 10 (version 1809 or newer) and Windows 11, with nothing to install. Games that use Microsoft's newer controller APIs (most Xbox/Microsoft Store and recent PC games) see it as an Xbox controller. Some older games only read XInput and won't see it. For those, the person sharing can set **Remote controllers act as** to **Keyboard + mouse**.

**Keyboard + mouse mode** (also used automatically if the built-in controller can't start):

| Controller | Becomes |
|---|---|
| Left stick | W A S D |
| Right stick | Mouse movement |
| RT / LT | Left click / Right click |
| A / B / X / Y | Space / Ctrl / R / E |
| LB / RB | Q / F |
| D-pad | Arrow keys |
| Start / Back | Esc / Tab |
| L3 / R3 | Shift / V |

The viewer side works on any OS. Without the driver, mouse and keyboard still work.

## Platform permissions

- **macOS:** On first run, allow BetterDesktop (or Terminal/Electron while developing) in System Settings → Privacy & Security, under both **Screen Recording** and **Accessibility**. Then restart the app.
- **Windows:** Works out of the box, including system audio.
- **Linux:** Works on X11. On Wayland, capture and input injection are restricted, so log in with an "X11"/"Xorg" session.

## How it works

| Piece | Tech |
|---|---|
| App shell | Electron (`main.js`) |
| Screen capture | `desktopCapturer` → `getDisplayMedia` (primary monitor, 60 fps, system audio on Windows) |
| Streaming | WebRTC peer-to-peer via PeerJS, bitrate capped at 15 Mbps, playout delay set to 0 for low latency |
| Finding each other | PeerJS's free public signaling server (only used for the handshake) |
| Mouse/keyboard | Viewer sends input over a WebRTC data channel, and the host injects it with `@nut-tree-fork/nut-js` |

## Limits compared to Parsec

- **Strict networks:** Only free STUN is used, so some corporate or mobile networks (symmetric NAT) can't connect directly. To fix this, add a TURN server (for example coturn, or a hosted one) to both `new Peer(...)` calls in `renderer/renderer.js`:
  ```js
  new Peer(id, { config: { iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'turn:your.turn.server:3478', username: 'user', credential: 'pass' }
  ]}})
  ```
- **Primary monitor only.** Games that use raw mouse input (first-person camera control) may not respond well to remote mouse movement. Controllers work better for those games.
- **Encoding** uses the browser's WebRTC encoders. Parsec uses custom hardware encoders, so its latency is lower.
- For production use, run your own PeerJS server (`npx peerjs --port 9000`) and point both `Peer` calls at it with `{ host, port, path }`.

## Safety

The host must approve each connection, and control is opt-in per viewer. Only share your code with people you trust, because anyone you allow control can do anything you can do on your computer.

## Android app

The Android app (`android/`, screens in `android/app/src/main/assets/mobile/`) is a liquid-glass **viewer**: type the PC's 9-digit code to connect and control it.
- **Trackpad mode** (drag moves a cursor) or **Direct mode** (tap where you want to click). Tap = click, hold = drag, two-finger tap = right-click, two-finger drag = scroll, three-finger tap = keyboard.
- **Settings:** frame rate (30/60/90/120), resolution (native/1080p/720p/480p), max bitrate, smoothness vs sharpness, low-latency mode, audio, picture fit, stats, cursor and scroll speed, controller forwarding, vibration, glass blur, background and tint.
- Frame rate, resolution and bitrate are applied by the PC, so the PC needs this same release. Above 60 fps also needs a high-refresh monitor on the PC.
- Recent PCs are remembered for one-tap reconnect.
- A Bluetooth/USB controller connected to the phone is sent to the PC like on desktop (if your phone's WebView supports controllers).

It is built automatically by GitHub Actions. To build it yourself, copy `renderer/*` into `android/app/src/main/assets/www/` and `peerjs.min.js` into `android/app/src/main/assets/node_modules/peerjs/dist/`, then run `gradle assembleRelease` in `android/`.
