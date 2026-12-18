#!/data/data/com.termux/files/usr/bin/bash
# =====================================================================
#   Android Linux Desktop  v2
#   Full Debian desktop on Android via Termux + proot + Termux:X11
#   No root. No PC.
#
#   Commands after install:
#     startlinux        start the desktop
#     stoplinux         stop everything
#     linux-shell       terminal-only Debian shell
#     linux-uninstall   remove it all
# =====================================================================

DISTRO="debian"
CONF="$HOME/.linux-desktop.conf"
LOG="$HOME/linux-desktop-install.log"

# ---------- pretty output ----------
C0='\033[0m'; CB='\033[1;36m'; CG='\033[1;32m'; CY='\033[1;33m'; CR='\033[1;31m'
step() { echo -e "\n${CB}==> $*${C0}"; }
ok()   { echo -e "${CG}  ✓ $*${C0}"; }
warn() { echo -e "${CY}  ! $*${C0}"; }
die()  { echo -e "${CR}  ✗ $*${C0}\n  See log: $LOG"; exit 1; }
run()  { "$@" >>"$LOG" 2>&1; }

banner() {
  clear
  echo -e "${CB}"
  echo "  ╔══════════════════════════════════════════╗"
  echo "  ║      ANDROID  LINUX  DESKTOP   v2        ║"
  echo "  ║   Debian • Termux:X11 • GPU • Sound      ║"
  echo "  ╚══════════════════════════════════════════╝"
  echo -e "${C0}"
}

# ---------- checks ----------
preflight() {
  [ -d /data/data/com.termux ] || die "This must run inside Termux."
  [ "$(id -u)" = "0" ] && die "Don't run this as root."
  case "$(uname -m)" in
    aarch64|arm64) ARCH_OK=1 ;;
    *) warn "Your CPU is $(uname -m). arm64 phones work best." ;;
  esac
  FREE_MB=$(df -m "$HOME" | awk 'NR==2{print $4}')
  [ "${FREE_MB:-0}" -lt 3000 ] && warn "Only ${FREE_MB} MB free. 4 GB+ recommended."
  if ! pm list packages 2>/dev/null | grep -q com.termux.x11; then
    warn "Termux:X11 app not detected. Install it from:"
    echo  "     https://github.com/termux/termux-x11/releases"
    echo  "     (you can finish this install first and add it after)"
  fi
}

# ---------- questions ----------
ask() {
  echo -e "${CB}Pick a desktop:${C0}"
  echo "  1) XFCE   – balanced, best supported   (recommended)"
  echo "  2) LXQt   – lightest, for older phones"
  echo "  3) KDE    – prettiest, needs 6 GB+ RAM"
  read -rp "  Choice [1]: " d
  case "$d" in
    2) DE="lxqt";  DE_PKGS="lxqt qterminal pcmanfm-qt";            DE_START="startlxqt" ;;
    3) DE="kde";   DE_PKGS="kde-plasma-desktop konsole dolphin";   DE_START="startplasma-x11" ;;
    *) DE="xfce";  DE_PKGS="xfce4 xfce4-terminal xfce4-goodies";   DE_START="startxfce4" ;;
  esac

  echo
  read -rp "  Linux username [user]: " LUSER
  LUSER=$(echo "${LUSER:-user}" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_-')
  [ -z "$LUSER" ] && LUSER="user"
  while :; do
    read -rsp "  Password for $LUSER: " P1; echo
    read -rsp "  Repeat password:     " P2; echo
    [ -n "$P1" ] && [ "$P1" = "$P2" ] && break
    warn "Passwords empty or don't match, try again."
  done
  LPASS="$P1"

  echo
  read -rp "  GPU acceleration (VirGL, smoother desktop)? [Y/n]: " g
  case "$g" in n|N) GPU=0 ;; *) GPU=1 ;; esac

  read -rp "  Extra apps (LibreOffice, VLC, GIMP, VS Code)? ~1.5 GB [y/N]: " x
  case "$x" in y|Y) EXTRAS=1 ;; *) EXTRAS=0 ;; esac

  echo -e "\n  Desktop: ${CG}$DE${C0}   User: ${CG}$LUSER${C0}   GPU: ${CG}$GPU${C0}   Extras: ${CG}$EXTRAS${C0}"
  read -rp "  Start install? [Y/n]: " go
  case "$go" in n|N) exit 0 ;; esac
}

# ---------- step 1: termux ----------
setup_termux() {
  step "1/6  Updating Termux"
  run bash -c "yes | pkg update -y && yes | pkg upgrade -y -o Dpkg::Options::=--force-confnew" \
    || die "Termux update failed (try: termux-change-repo)"
  ok "Termux updated"

  step "2/6  Installing X11, audio and proot"
  run pkg install -y x11-repo tur-repo || die "Repo install failed"
  run pkg install -y termux-x11-nightly pulseaudio proot-distro wget \
    || die "Package install failed"
  if [ "$GPU" = 1 ]; then
    run pkg install -y virglrenderer-android && ok "GPU driver installed" \
      || { warn "GPU driver unavailable, continuing without it"; GPU=0; }
  fi
  ok "Termux tools ready"
}

# ---------- step 2: debian ----------
setup_distro() {
  step "3/6  Installing Debian (download ~200 MB)"
  if proot-distro login "$DISTRO" -- true >/dev/null 2>&1; then
    ok "Debian already installed, reusing it"
  else
    run proot-distro install "$DISTRO" || die "Debian download failed"
    ok "Debian installed"
  fi
}

# ---------- step 3: desktop inside debian ----------
setup_desktop() {
  step "4/6  Installing $DE desktop (slowest step, 10-25 min)"

  EXTRA_PKGS=""
  [ "$EXTRAS" = 1 ] && EXTRA_PKGS="libreoffice vlc gimp"

  # Write the inner setup script straight into the Debian filesystem
  SETUP="$PREFIX/tmp/linux-setup.sh"
  mkdir -p "$PREFIX/tmp"
  cat > "$SETUP" <<EOF
#!/bin/bash
set -e
export DEBIAN_FRONTEND=noninteractive
LUSER=$(printf %q "$LUSER")
LPASS=$(printf %q "$LPASS")

apt-get update -y
apt-get upgrade -y
apt-get install -y --no-install-recommends \
  sudo dbus-x11 locales ca-certificates wget curl nano htop \
  fonts-noto fonts-noto-color-emoji \
  pulseaudio-utils mesa-utils \
  firefox-esr mousepad ristretto file-roller \
  papirus-icon-theme arc-theme \
  $DE_PKGS $EXTRA_PKGS

# Locale
sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen
locale-gen
echo 'LANG=en_US.UTF-8' > /etc/default/locale

# User
id -u "\$LUSER" >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo,audio,video "\$LUSER"
echo "\$LUSER:\$LPASS" | chpasswd
echo "\$LUSER ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/\$LUSER
chmod 440 /etc/sudoers.d/\$LUSER

# Things that crash or nag inside proot
apt-get remove -y xfce4-power-manager light-locker xscreensaver 2>/dev/null || true

# Firefox: proot-friendly settings
mkdir -p /usr/lib/firefox-esr/defaults/pref
cat > /usr/lib/firefox-esr/defaults/pref/proot.js <<'FF'
pref("media.cubeb.sandbox", false);
pref("security.sandbox.content.level", 0);
FF

# Optional VS Code
if [ "$EXTRAS" = 1 ]; then
  wget -qO /tmp/code.deb "https://update.code.visualstudio.com/latest/linux-deb-arm64/stable" \
    && apt-get install -y /tmp/code.deb || true
  rm -f /tmp/code.deb
  [ -f /usr/share/applications/code.desktop ] && \
    sed -i 's|Exec=/usr/share/code/code|Exec=/usr/share/code/code --no-sandbox|g' /usr/share/applications/code.desktop
fi

# Dark theme + icons for XFCE
H=/home/\$LUSER
X=\$H/.config/xfce4/xfconf/xfce-perchannel-xml
mkdir -p \$X \$H/Desktop
cat > \$X/xsettings.xml <<'XS'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xsettings" version="1.0">
  <property name="Net" type="empty">
    <property name="ThemeName" type="string" value="Arc-Dark"/>
    <property name="IconThemeName" type="string" value="Papirus-Dark"/>
  </property>
  <property name="Xft" type="empty">
    <property name="DPI" type="int" value="120"/>
    <property name="Antialias" type="int" value="1"/>
  </property>
</channel>
XS
cat > \$X/xfwm4.xml <<'WM'
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfwm4" version="1.0">
  <property name="general" type="empty">
    <property name="theme" type="string" value="Arc-Dark"/>
    <property name="use_compositing" type="bool" value="false"/>
  </property>
</channel>
WM

# Desktop shortcuts
for app in firefox-esr xfce4-terminal thunar mousepad code; do
  f=/usr/share/applications/\$app.desktop
  [ -f "\$f" ] && cp "\$f" \$H/Desktop/ && chmod +x \$H/Desktop/\$app.desktop
done

chown -R \$LUSER:\$LUSER \$H
apt-get clean
EOF
  chmod +x "$SETUP"

  # --shared-tmp maps Termux's tmp folder to /tmp inside Debian
  run proot-distro login "$DISTRO" --shared-tmp -- /bin/bash /tmp/linux-setup.sh \
    || die "Desktop install failed"
  rm -f "$SETUP"
  ok "$DE desktop installed"
}

# ---------- step 4: commands ----------
setup_commands() {
  step "5/6  Creating commands"

  cat > "$CONF" <<EOF
LUSER=$LUSER
DE=$DE
DE_START=$DE_START
GPU=$GPU
EOF

  # ----- startlinux -----
  cat > "$PREFIX/bin/startlinux" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
source "$HOME/.linux-desktop.conf"
[ "$1" = "--nogpu" ] && GPU=0

stoplinux --quiet
termux-wake-lock 2>/dev/null

echo "Starting sound..."
pulseaudio --start --exit-idle-time=-1 \
  --load="module-native-protocol-tcp auth-ip-acl=127.0.0.1 auth-anonymous=1" 2>/dev/null

GPU_ENV=""
if [ "$GPU" = 1 ] && command -v virgl_test_server_android >/dev/null; then
  echo "Starting GPU..."
  virgl_test_server_android >/dev/null 2>&1 &
  GPU_ENV="GALLIUM_DRIVER=virpipe MESA_GL_VERSION_OVERRIDE=4.0"
fi

echo "Starting display..."
export XDG_RUNTIME_DIR="$TMPDIR"
termux-x11 :0 -ac >/dev/null 2>&1 &
sleep 3
am start --user 0 -n com.termux.x11/com.termux.x11.MainActivity >/dev/null 2>&1
sleep 1

echo "Starting $DE... (switch to the Termux:X11 app)"
proot-distro login debian --shared-tmp --no-sysvipc -- /bin/bash -c \
  "su - $LUSER -c 'env DISPLAY=:0 PULSE_SERVER=127.0.0.1 XDG_RUNTIME_DIR=/tmp $GPU_ENV dbus-launch --exit-with-session $DE_START'"

stoplinux --quiet
echo "Desktop closed."
EOF

  # ----- stoplinux -----
  cat > "$PREFIX/bin/stoplinux" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
pkill -f "termux.x11" 2>/dev/null
pkill -f virgl_test_server 2>/dev/null
pulseaudio --kill 2>/dev/null
pkill -f "proot.*debian" 2>/dev/null
termux-wake-unlock 2>/dev/null
[ "$1" = "--quiet" ] || echo "Linux desktop stopped."
EOF

  # ----- linux-shell -----
  cat > "$PREFIX/bin/linux-shell" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
source "$HOME/.linux-desktop.conf"
proot-distro login debian --shared-tmp --user "$LUSER"
EOF

  # ----- linux-uninstall -----
  cat > "$PREFIX/bin/linux-uninstall" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
read -rp "Delete the Linux desktop and ALL files inside it? [y/N]: " a
[ "$a" = "y" ] || [ "$a" = "Y" ] || exit 0
stoplinux --quiet
proot-distro remove debian
rm -f "$PREFIX/bin/startlinux" "$PREFIX/bin/stoplinux" "$PREFIX/bin/linux-shell" \
      "$HOME/.shortcuts/Start Linux" "$HOME/.shortcuts/Stop Linux" "$HOME/.linux-desktop.conf"
echo "Removed. (Termux packages were kept.)"
rm -f "$PREFIX/bin/linux-uninstall"
EOF

  chmod +x "$PREFIX/bin/startlinux" "$PREFIX/bin/stoplinux" \
           "$PREFIX/bin/linux-shell" "$PREFIX/bin/linux-uninstall"

  # Home-screen shortcuts (needs the Termux:Widget app)
  mkdir -p "$HOME/.shortcuts"
  printf '#!/data/data/com.termux/files/usr/bin/bash\nstartlinux\n' > "$HOME/.shortcuts/Start Linux"
  printf '#!/data/data/com.termux/files/usr/bin/bash\nstoplinux\n'  > "$HOME/.shortcuts/Stop Linux"
  chmod +x "$HOME/.shortcuts/"*
  ok "Commands and shortcuts created"
}

# ---------- step 5: shared folder ----------
setup_storage() {
  step "6/6  Linking phone storage"
  if [ -d "$HOME/storage/shared" ]; then
    run proot-distro login "$DISTRO" -- /bin/bash -c \
      "ln -sfn /storage/emulated/0 /home/$LUSER/Phone && chown -h $LUSER:$LUSER /home/$LUSER/Phone" \
      && ok "Phone files appear as ~/Phone inside Linux" \
      || warn "Couldn't link phone storage (not critical)"
  else
    warn "Run 'termux-setup-storage' later to share phone files"
  fi
}

finish() {
  echo -e "\n${CG}"
  echo "  ╔══════════════════════════════════════════╗"
  echo "  ║              ALL DONE  ✓                 ║"
  echo "  ╚══════════════════════════════════════════╝${C0}"
  echo "   startlinux          open the desktop"
  echo "   startlinux --nogpu  open without GPU (if it glitches)"
  echo "   stoplinux           shut it down"
  echo "   linux-shell         terminal-only Linux"
  echo "   linux-uninstall     remove everything"
  echo
  echo "   Login: $LUSER  (your password, sudo enabled)"
  echo "   Tip: install Termux:Widget for a home-screen 'Start Linux' button"
  echo
}

# ---------- main ----------
[ -t 0 ] || exec </dev/tty
: > "$LOG"
banner
preflight
ask
setup_termux
setup_distro
setup_desktop
setup_commands
setup_storage
finish
