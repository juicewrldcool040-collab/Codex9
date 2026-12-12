// Lets the same screens run outside the desktop app (Android app / browser) as a viewer only.
if (!window.betterdesktop) {
  window.betterdesktop = {
    canControl: async () => false,
    canPad: async () => ({ ok: false, mode: 'none', reason: '' }),
    setPadPreference: async () => 'none',
    openDriverPage: async () => {},
    sendInput() {}, sendPad() {}, releasePads() {}, attention() {},
    platform: /Android/i.test(navigator.userAgent) ? 'android' : 'web',
  };
}
