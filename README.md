# GFN for Android

WebView app that loads the GeForce NOW web player full-screen in landscape, with
gamepad, fullscreen and keep-screen-on. You sign in with your own Nvidia account.
It also shows up on Android TV launchers.

## Build on GitHub (no Android Studio needed)
1. Push this folder's contents to the root of a GitHub repo (including the `.github` folder).
2. Open the repo's **Actions** tab. "Build APK" runs automatically on every push,
   or you can run it by hand with **Run workflow**.
3. When it finishes, download **GFN-apk** from the run page. Unzip it to get `GFN.apk`.
4. Copy it to your phone and install it. You need to allow "Install unknown apps".

## Build locally
Open the folder in Android Studio and choose Build > Build APK(s).

## Notes
- It's signed with the debug key, so you'll have to uninstall the old version before
  installing a build made on a different machine.
- If GFN says your browser isn't supported, update the Chrome version in `CHROME_UA`
  in `MainActivity.java`.
- Nvidia's official GeForce NOW Android app usually streams better than any WebView.
