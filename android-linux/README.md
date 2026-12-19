# Android Linux Desktop

Full Debian desktop (XFCE / LXQt / KDE) on Android. No root, no PC.

## Install
1. Install **Termux** (F-Droid or GitHub) and **Termux:X11** (https://github.com/termux/termux-x11/releases).
2. Open Termux and paste:

```
pkg install -y curl && bash <(curl -sL https://raw.githubusercontent.com/juicewrldcool040-collab/Codex9/main/android-linux/install.sh)
```

## Commands
- `startlinux` – open the desktop (`--nogpu` if it glitches)
- `stoplinux` – stop it
- `linux-shell` – terminal-only Linux
- `linux-uninstall` – remove everything

## Steam (experimental)
Run in Termux after the desktop is installed:
```
curl -sL https://raw.githubusercontent.com/juicewrldcool040-collab/Codex9/main/android-linux/install-steam -o $PREFIX/bin/install-steam && chmod +x $PREFIX/bin/install-steam && install-steam
```
The Steam app should open; most games will not run well (no real GPU, no sandbox support in proot).
