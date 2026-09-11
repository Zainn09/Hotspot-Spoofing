# Setup

**Companion documents:** [troubleshooting.md](troubleshooting.md) · [architecture.md](architecture.md) · [../README.md](../README.md)
**Last updated:** 2026-09-11

---

## 1. What you need

| Component | Requirement |
| --- | --- |
| Windows PC | Windows 10 (1903+) or Windows 11 |
| Browser | Chrome or Edge, current stable |
| Node.js | 22.x LTS |
| Android device | Android 10 (API 29) or newer |
| Network | Both devices on the same LAN |
| JDK | 17 (Android build only) |
| Android Studio | Current stable (Android build only) |

---

## 2. Verified environment baseline

Inspected 2026-09-11 in the development sandbox. Reproduce with the commands in the right-hand column.

| Component | Found | Command |
| --- | --- | --- |
| Node.js | `v22.22.3` | `node -v` |
| npm | `10.9.8` | `npm -v` |
| Python | `3.11.2` | `python3 -V` |
| JDK | **absent** — `java: command not found` | `java -version` |
| Gradle | **absent** — `gradle: command not found` | `gradle -v` |
| Android SDK | **absent** — `ANDROID_HOME` and `ANDROID_SDK_ROOT` empty | `echo $ANDROID_HOME` |
| Android device | **absent** — `adb` not installed | `adb devices` |
| Host OS | Linux, **not Windows** | `uname -s` |

**What this means.** The Node.js host can be built, run, and unit-tested in this sandbox. The Android app cannot be compiled or executed here, because there is no JDK, no Gradle, and no Android SDK — and the project rule is not to install a full Android toolchain speculatively. Android setup below is written for a machine that has Android Studio.

---

## 3. Windows setup

### 3.1 Node.js

Check first — it may already be installed:

```powershell
node -v
npm -v
```

If either is missing, install the **22.x LTS** from [nodejs.org](https://nodejs.org). Prefer the MSI installer. Verify afterwards in a **new** terminal, so the updated `PATH` is picked up.

### 3.2 Git

```powershell
git --version
```

If missing, install from [git-scm.com](https://git-scm.com).

### 3.3 Get the code

```powershell
git clone https://github.com/Zainn09/Hotspot-Spoofing.git screen-mirror
cd screen-mirror
```

### 3.4 Install host dependencies

```powershell
cd host
npm install
```

### 3.5 Allow the port through the firewall

**One time.** Do this before the first run, or accept the Windows Security Alert when it appears.

```powershell
# PowerShell as Administrator
New-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)" `
  -Direction Inbound -Protocol TCP -LocalPort 3000 `
  -Action Allow -Profile Private
```

Verify:

```powershell
Get-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)"
```

Set the network profile to **Private**: *Settings → Network & Internet → Wi-Fi → your network → Network profile type → Private*.

> This application never disables Windows Firewall and never asks you to. One inbound TCP rule is the entire network footprint.

### 3.6 Run the host

```powershell
npm run dev      # development
```

or

```powershell
npm run build
npm start        # production
```

Expected output:

```
[INFO] Server started
[INFO] LAN address detected: 192.168.1.100
[INFO] Waiting for Android device

  Screen Mirror Host

  Local:
    http://localhost:3000

  LAN:
    http://192.168.1.100:3000
```

Health check:

```powershell
curl http://localhost:3000/health
# {"status":"ok"}
```

---

## 4. Android setup

### 4.1 Android Studio

1. Install from [developer.android.com/studio](https://developer.android.com/studio).
2. On first launch, let the setup wizard install the Android SDK.
3. *File → Settings → Appearance & Behavior → System Settings → Android SDK* — install:
   - **SDK Platform: Android API 36**
   - **SDK Build-Tools 36.0.0**
   - **Android SDK Platform-Tools** (provides `adb`)
4. *File → Project Structure → SDK Location* — set **JDK 17**.

### 4.2 Verify the toolchain

```bash
java -version    # expect 17.x
adb version      # expect a version string
```

Gradle itself does **not** need a separate install — the project ships the Gradle wrapper, and `gradlew` downloads the pinned version on first run.

### 4.3 Open the project

Android Studio → *File → Open* → select the `android/` folder → wait for Gradle sync.

First sync downloads the WebRTC dependency. If it cannot resolve `io.getstream:stream-webrtc-android:1.3.10`, see [ADR-002](decisions.md) — the fix is the fallback artifact, **not** `org.webrtc:google-webrtc`.

### 4.4 Prepare the device

1. *Settings → About phone → tap **Build number** seven times* → developer options enabled.
2. *Settings → Developer options → **USB debugging** on.*
3. Connect by USB, accept the *Allow USB debugging?* prompt.
4. Verify:
   ```bash
   adb devices
   ```
   Expect `<serial>   device`. If it says `unauthorized`, accept the prompt on the phone.

### 4.5 Build and install

From Android Studio: select the device in the toolbar → **Run ▶** (`Shift+F10`).

From the command line:

```bash
cd android
./gradlew assembleDebug      # Windows: gradlew.bat assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

---

## 5. Finding your LAN address

The server prints it — that is authoritative. Alternatives:

**PowerShell**

```powershell
Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike "127.*" } |
  Format-Table IPAddress, InterfaceAlias
```

**Command Prompt**

```cmd
ipconfig
```

| Address range | Meaning |
| --- | --- |
| `192.168.x.x` | Typical home router |
| `10.x.x.x` | Larger or corporate network |
| `172.16.x.x` – `172.31.x.x` | Also private |
| `127.0.0.1` | **Loopback — the phone cannot reach this** |
| `169.254.x.x` | **DHCP failed — not usable** |

Ignore adapters named `vEthernet*`, `VMware*`, `VirtualBox*`, `WSL*`, `Hyper-V*`. They are virtual; the phone cannot reach them.

If several real adapters are active, use the one on the same network as the phone. The startup log lists every candidate with its interface name.

---

## 6. Version pins

### Host

| Package | Version |
| --- | --- |
| Node.js | 22.x |
| TypeScript | 7.0.2 |
| Express | 5.2.1 |
| ws | 8.21.3 |
| zod | 4.6.2 |
| Vitest | 5.0.0 |
| tsx | 4.23.13 |
| @types/node | 22.20.2 |

All eight were read from `registry.npmjs.org` on 2026-09-11.

### Android

| Component | Version |
| --- | --- |
| Android Gradle Plugin | 8.13.x |
| Gradle | 8.13+ (wrapper) |
| JDK | 17 |
| Kotlin | 2.4.x |
| compileSdk / targetSdk | 36 |
| minSdk | 29 |
| WebRTC | `io.getstream:stream-webrtc-android:1.3.10` |
| OkHttp | current stable |

AGP 8.13.x rather than 9.3.0, and the reasoning, are in [ADR-004](decisions.md).

> **Verification caveat:** npm versions were confirmed directly against the registry in this sandbox. `repo1.maven.org` was **unreachable** from it, so Android artifact versions came from Maven Repository and vendor release listings on 2026-09-11. The Gradle build is the final authority — if resolution fails, that is a version problem to fix, not a reason to reach for an unmaintained library.

---

## 7. Commands reference

### Host

```bash
cd host
npm install        # install dependencies
npm run dev        # run with reload
npm run build      # compile TypeScript
npm start          # run the compiled build
npm test           # unit tests
```

### Android

```bash
cd android
./gradlew assembleDebug    # debug APK
./gradlew test             # unit tests
./gradlew :app:dependencies # inspect the dependency tree
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb logcat -s ScreenMirror # app logs only
```

### Diagnostics

```bash
curl http://localhost:3000/health          # host alive?
Test-NetConnection localhost -Port 3000    # port listening?  (PowerShell)
adb devices                                # phone visible?
adb logcat -s ScreenMirror                 # what is the app doing?
```

And in the browser: `chrome://webrtc-internals` — the ground truth for peer connection, ICE, and codec state.

---

## 8. Common setup failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `'npm' is not recognized` | Node not installed, or terminal opened before install | Reinstall, open a new terminal |
| `npm install` fails with `EACCES` | Permissions on the global prefix | Do not use `sudo` on Windows; reinstall Node as the current user |
| Gradle sync fails on `stream-webrtc-android` | Version unavailable or offline | See [ADR-002](decisions.md) |
| `adb devices` empty | USB debugging off, or cable is charge-only | Enable debugging; use a data cable |
| `adb devices` says `unauthorized` | Prompt not accepted | Accept on the phone; `adb kill-server && adb start-server` |
| `Could not determine java version` | JDK not 17 | Set JDK 17 in Project Structure |
| Phone cannot reach the host | Firewall, or wrong network | See [troubleshooting.md](troubleshooting.md) |

---

## 9. Uninstall

```powershell
# Remove the firewall rule
Remove-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)"

# Remove the app from the phone
adb uninstall com.example.screenmirror
```

Then delete the cloned folder. Nothing is written to the registry, and no service is installed.
