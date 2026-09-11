# Screen Mirror

**Mirror your Android phone's screen, live, into Chrome or Edge on your Windows PC — over your local network.**

The phone captures its own screen with Android's official `MediaProjection` API and streams it straight to your browser over WebRTC. A small Node.js server on the PC does nothing but introduce the two devices to each other — **no video frame ever passes through it.**

```
   ANDROID PHONE                          WINDOWS PC
 ┌───────────────┐                      ┌────────────────────┐
 │ MediaProjection│                     │  Node.js host      │
 │      ↓         │      signaling      │  (HTTP + WebSocket)│
 │  VirtualDisplay│ ──────────────────► │         │          │
 │      ↓         │                     │         ▼          │
 │  WebRTC peer   │ ═══ video (direct) ═════► Chrome/Edge    │
 └───────────────┘   never via server   │      <video>       │
                                        └────────────────────┘
```

---

## ⚠️ Project status — read this first

**The host is built and tested. The Android app is not written yet, so end-to-end mirroring does not work yet.**

| Component | State |
| --- | --- |
| Planning documents | ✅ Written — [PLANNING.md](PLANNING.md), [TASKS.md](TASKS.md), [FEATURES.md](FEATURES.md) |
| Design documents | ✅ Written — [docs/architecture.md](docs/architecture.md), [docs/protocol.md](docs/protocol.md), [docs/setup.md](docs/setup.md), [docs/troubleshooting.md](docs/troubleshooting.md), [docs/decisions.md](docs/decisions.md) |
| Signaling protocol (`shared/protocol/`) | ✅ Implemented and unit-tested |
| Node.js host (`host/`) | ✅ Implemented — builds, runs, 111 tests passing |
| Web dashboard (`host/web/`) | ⚠️ Served and wired, **not yet verified in a browser** |
| Android app (`android/`) | ⬜ Not yet written |
| End-to-end mirroring | ⬜ Not demonstrated — needs the Android app |

The host side can be installed, built, run and tested today. What it will do is wait for an Android device that does not exist yet. [TASKS.md](TASKS.md) is the accurate record of what has actually been verified, phase by phase — anything not marked `PASS` there has not been observed working, including every dashboard behaviour, which needs a real browser to confirm.

Two environment facts worth stating up front, both verified on 2026-09-11:

- The development sandbox has **Node.js `v22.22.3` and npm `10.9.8`**, so the host side can be built and unit-tested there.
- The same sandbox has **no JDK, no Gradle, and no Android SDK** (`java: command not found`, `gradle: command not found`, `ANDROID_HOME` empty). The Android side therefore cannot be compiled or run there, and no Android behaviour in this README has been verified on a device yet.

---

## Table of contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Installation](#installation)
- [Running the host](#running-the-host)
- [Running the Android app](#running-the-android-app)
- [Connecting](#connecting)
- [Mirroring](#mirroring)
- [Windows Firewall](#windows-firewall)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Future roadmap](#future-roadmap)
- [Development](#development)
- [Project documents](#project-documents)

---

## Overview

### What it does

You start a small server on your Windows PC. You open a browser tab. You open an app on your Android phone, type in your PC's local address, and press **Start Mirroring**. Android asks for permission to capture the screen — the standard system dialog, which you approve. Your phone's screen then appears in the browser and updates continuously.

### What it is for

Debugging an Android app on a big screen, demonstrating a device to people in the room, recording a walkthrough, or just reading your phone from your desk. It is deliberately not a remote-desktop product: **you cannot control the phone from the browser** in this version.

### Design principles

1. **The video never touches the server.** WebRTC carries the stream peer-to-peer. The Node.js process handles signaling and sessions only.
2. **Real capture only.** The frames come from `MediaProjection`. There is no screenshot/JPEG fallback anywhere in the design, and adding one would be a defect.
3. **Nothing is faked.** Every number on the dashboard comes from `RTCPeerConnection.getStats()`. If a metric cannot be measured, the UI says *unavailable* rather than inventing a plausible value.
4. **Layers stay independent.** Networking, discovery, sessions, signaling, WebRTC, capture, and the viewer are separate layers. Swapping how the devices find each other must not require touching WebRTC.
5. **Permission is never bypassed.** The Android capture dialog always appears and always requires the user's approval.

---

## Architecture

```mermaid
graph TD
    subgraph PC["WINDOWS PC"]
        HTTP["HTTP server<br/>GET / · GET /health"]
        WS["WebSocket signaling server"]
        SM["Session manager<br/>CSPRNG tokens + expiry"]
        BR["Browser viewer<br/>RTCPeerConnection + &lt;video&gt;"]
    end
    subgraph AND["ANDROID DEVICE"]
        UI["App UI<br/>host address · status"]
        SIG["WebSocket client<br/>reconnect w/ backoff"]
        FGS["Foreground service<br/>mediaProjection type"]
        MP["MediaProjection<br/>VirtualDisplay"]
        PEER["RTCPeerConnection<br/>video track"]
    end

    UI --> SIG
    SIG -- "register / offer / answer / ICE" --> WS
    WS --> SM
    SM -- "session / state" --> BR
    BR -- "signaling only" --> WS
    FGS --> MP --> PEER
    SIG --> FGS
    PEER -. "SRTP video — direct" .-> BR

    style PEER fill:#d4f1d4
    style BR fill:#d4e6f1
    style SM fill:#fdf2d0
```

### Layer stack

Each layer depends only on the one beneath it. That ordering is what keeps future changes cheap.

```
Network            how bytes reach the other device      → today: LAN IPv4
   ↓
Discovery/Pairing  how the phone learns the address      → today: typed in by hand
   ↓
Session Mgmt       who may signal, and for how long      → tokens with expiry
   ↓
Signaling          SDP + ICE over WebSocket              → validated messages
   ↓
WebRTC             peer connection, tracks, transport    → direct, no relay
   ↓
Media Capture      MediaProjection → VirtualDisplay      → hardware accelerated
   ↓
Viewer UI          <video>, metrics, aspect ratio        → getStats() only
```

### Why the server is not a relay

Relaying video through Node.js would add a decode/encode hop, put a hard ceiling on quality at the PC's Node throughput, and make latency worse — all to solve a problem that does not exist on a LAN. WebRTC's whole purpose is peer-to-peer media. The server's job is to answer one question: *"phone, here is the browser's SDP; browser, here is the phone's."* Then it gets out of the way.

Full module inventory and interface boundaries: [docs/architecture.md](docs/architecture.md).

---

## Requirements

### Windows PC (the host)

| Requirement | Detail |
| --- | --- |
| OS | Windows 10 (1903 or newer) or Windows 11 |
| Browser | Chrome or Edge, current stable — WebRTC required |
| Node.js | 22.x LTS |
| Network | Same LAN as the phone; the port must be reachable from it |

### Android device

| Requirement | Detail |
| --- | --- |
| Android version | 10 (API 29) minimum |
| Android 14+ | Supported, but changes the foreground-service rules — see [Known limitations](#known-limitations) |
| Codec | Hardware H.264 preferred; VP8 used as fallback |
| Network | Wi-Fi on the same network as the PC |
| Permission | You must approve the screen-capture dialog |

### Development tools

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js | 22.x | Building and running the host |
| npm | 10.x | Host dependencies |
| Android Studio | Current stable | Building the Android app |
| JDK | 17 | Required by Android Gradle Plugin |
| Android SDK | API 36 platform + build tools | Compiling the app |

Exact setup commands: [docs/setup.md](docs/setup.md).

---

## Installation

### 1. Get the code

```bash
git clone https://github.com/Zainn09/Hotspot-Spoofing.git screen-mirror
cd screen-mirror
```

### 2. Install dependencies

The repository is an npm workspace: `shared/protocol` (the signaling protocol) and `host` (the server). Install once from the **repository root** — not from inside `host/`:

```bash
npm install
```

That links `@screen-mirror/protocol` into `host/node_modules` and installs both workspaces' dependencies.

### 3. Verify the toolchain

```bash
node -v      # expect v22.x
npm -v       # expect 10.x
java -version  # expect 17.x, needed for the Android build
```

### 4. Android dependencies

Handled by Gradle on first sync — no separate install step:

```bash
cd ../android
./gradlew :app:dependencies   # Windows: gradlew.bat :app:dependencies
```

The WebRTC library is `io.getstream:stream-webrtc-android`. **Do not** substitute `org.webrtc:google-webrtc` — it has been unmaintained since 2018 and is no longer resolvable. The reasoning and the fallback option are recorded in [ADR-002](docs/decisions.md).

---

## Running the host

### Development

```bash
npm run dev
```

### Production

```bash
npm run build
npm start
```

`npm run build` compiles `shared/protocol` first and then the host, because the host imports the protocol's declarations.

> Running from inside `host/` also works once dependencies are installed (`npm run dev --workspace screen-mirror-host` from the root, or `cd host && npm run dev`), but the root scripts are the supported path.

### What you should see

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

The LAN address is detected at startup. It is never hardcoded — if your PC's address changes, the printed address changes with it.

### Check that it is healthy

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

Then open **http://localhost:3000** in Chrome or Edge. You should see:

```
Screen Mirror

Status
● Waiting for Android device

Connect your Android phone to the same
local network and connect to this host.
```

### Stopping

`Ctrl+C`. The server closes open sockets and exits cleanly.

---

## Running the Android app

### From Android Studio

1. **Open the project.** Android Studio → *File → Open* → select the `android/` folder. Let Gradle sync finish.
2. **Check the SDK.** *File → Project Structure → SDK Location*. The JDK must be 17.
3. **Enable developer options on the phone.** *Settings → About phone → tap Build number seven times.*
4. **Enable USB debugging.** *Settings → Developer options → USB debugging.*
5. **Connect the phone** by USB and accept the debugging prompt on the phone.
6. **Verify it is seen:**
   ```bash
   adb devices
   ```
   Your device should appear as `device`, not `unauthorized`.
7. **Run.** Select your device in the toolbar and press **Run ▶** (or `Shift+F10`).

### Install a built APK instead

```bash
cd android
./gradlew assembleDebug              # Windows: gradlew.bat assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### Permissions the app asks for

| Permission | Why |
| --- | --- |
| Screen capture | Requested at runtime, every time you start mirroring. **Never bypassed.** |
| Notifications (Android 13+) | Required to show the foreground-service notification |
| Internet / network state | To reach the host on your LAN |

The app does **not** request `CAMERA` or `RECORD_AUDIO`. It does not need them, and asking for permissions it does not use would be a defect.

---

## Connecting

### Find your PC's LAN address

The server prints it at startup — that is the authoritative answer. If you need it another way:

**PowerShell**

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" }
```

**Command Prompt**

```cmd
ipconfig
```

Look for **IPv4 Address** under your active adapter — usually `192.168.x.x`, `10.x.x.x`, or `172.16–31.x.x`.

> Ignore `127.0.0.1` (that is loopback, visible only to the PC itself) and any adapter labelled *vEthernet*, *VMware*, *VirtualBox*, or *WSL* — those are virtual and the phone cannot reach them.

### Both devices must be on the same network

This is the single most common cause of failure. Check:

- The phone is on **Wi-Fi**, not mobile data.
- Both are on the **same SSID** — a 2.4 GHz and a 5 GHz band with different names are different networks.
- You are not on a **guest network**, which usually isolates clients from each other.
- No VPN is active on the PC, which can reroute the LAN subnet.

### Enter the address in the app

Type the address with the port:

```
192.168.1.100:3000
```

Then press **Connect**. On success:

```
Status:
Connected

[ Start Mirroring ]
```

And on the PC's dashboard, the phone's name appears.

---

## Mirroring

The full workflow, in order:

| # | Action | What you should see |
| --- | --- | --- |
| 1 | `npm start` on the PC | Local + LAN URLs printed |
| 2 | Open `http://localhost:3000` | *Waiting for Android device* |
| 3 | Open the app on the phone | *Status: Disconnected* |
| 4 | Type the PC's LAN address | Address accepted |
| 5 | Press **Connect** | *Status: Connected* on both sides |
| 6 | Press **Start Mirroring** | Android shows the system capture dialog |
| 7 | Tap **Start now** / **Allow** | Foreground-service notification appears |
| 8 | Look at the browser | **The phone's screen appears** |
| 9 | Scroll on the phone | The browser updates continuously |
| 10 | Press **Stop Mirroring** | Stream ends, dashboard returns to *Connected* |

While streaming, the dashboard shows:

```
Streaming
● LIVE

FPS:        30
Resolution: 720 × 1600
Bitrate:    3.1 Mbps
Latency:    ~40 ms (estimated)

[ Stop ]  [ Fullscreen ]
```

Every value there is read from `RTCPeerConnection.getStats()`. If a value cannot be measured, the field reads *unavailable* — it is never guessed. **Latency is labelled as an estimate** because it is derived from WebRTC's own delay statistics, not from an end-to-end probe.

The video always keeps the phone's aspect ratio. Rotating the phone re-shapes the browser's video area; it never stretches the image.

### Stopping

Press **Stop Mirroring** on the phone or **Stop** in the browser. The teardown runs in a fixed order so nothing leaks:

```
stop MediaProjection → stop video track → close peer connection → notify server → update UI
```

Stopping from the Android notification works too, and the dashboard notices.

### Reconnecting

If Wi-Fi drops, the app retries with exponential backoff (1 s, 2 s, 4 s, 8 s, capped). When the network returns, the session recovers and you can start mirroring again without reinstalling anything or restarting the host.

---

## Windows Firewall

Windows Firewall will, by default, block inbound connections to Node.js from other devices. **This application never disables the firewall** and never asks you to.

### The easy way

The first time Node.js listens on the LAN, Windows usually shows a *Windows Security Alert*. Tick **Private networks** and click **Allow access**. That is the whole setup.

### The precise way

Allow the single port, on private networks only — the minimum exposure this app needs:

```powershell
# Run PowerShell as Administrator
New-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)" `
  -Direction Inbound -Protocol TCP -LocalPort 3000 `
  -Action Allow -Profile Private
```

To remove it again:

```powershell
Remove-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)"
```

### Check the rule exists

```powershell
Get-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)"
```

### Confirm the port is actually reachable

From the PC:

```powershell
Test-NetConnection -ComputerName localhost -Port 3000
```

From another device on the LAN, opening `http://192.168.1.100:3000` in a browser is the real test.

### Notes

- Set the network profile to **Private** (*Settings → Network & Internet → Wi-Fi → your network*). On a **Public** profile Windows applies a stricter inbound policy.
- Only **TCP 3000** is needed. WebRTC media uses ephemeral UDP ports negotiated at runtime; if video fails while signaling succeeds, see [troubleshooting](docs/troubleshooting.md#4-webrtc-connects-but-no-video).
- If your PC has a third-party antivirus firewall, it has its own separate rule set.

---

## Troubleshooting

Short answers here; the full guide with diagnostics is [docs/troubleshooting.md](docs/troubleshooting.md).

### Android cannot connect to the host

| Check | How |
| --- | --- |
| Same network? | Both on the same SSID, phone on Wi-Fi not mobile data |
| Right address? | Use the LAN address the server printed, not `localhost` |
| Firewall? | See [Windows Firewall](#windows-firewall) |
| Server reachable at all? | Open `http://<pc-ip>:3000` in the **phone's** browser |
| Guest network? | Guest SSIDs usually isolate clients — switch to the main SSID |
| AP client isolation? | Router setting that blocks device-to-device traffic — disable it |
| VPN on the PC? | Turn it off; it can reroute the LAN subnet |

If `http://<pc-ip>:3000` loads in the phone's browser but the app still fails, the problem is in the app or the WebSocket path — check `adb logcat` for the connection error.

### Browser cannot connect

- Are you using `http://`, not `https://`? There is no TLS here.
- Is the server actually running? `curl http://localhost:3000/health`
- Try a different browser tab; a stale tab holds a dead WebSocket.

### WebRTC connects but no video

Usually one of: the browser blocked autoplay (click the page once), the codec is unsupported (check the negotiated codec in the diagnostics panel), or a firewall is dropping the UDP media ports.

### Screen permission fails

- Tapping **Cancel** on the dialog is a normal denial — press **Start Mirroring** again to retry.
- Some OEM builds revoke capture when the screen locks. Unlock and start again.
- If the app crashes on Android 14+, it is almost always the foreground-service ordering rule; see [ADR-003](docs/decisions.md).

### Wrong IP

If the server prints an address the phone cannot reach, you are probably on a multi-NIC machine (Ethernet + Wi-Fi + virtual adapters). Use the address belonging to the adapter the phone shares. The startup log lists every candidate with its interface name.

### Device disconnects randomly

- Weak Wi-Fi signal — move closer to the router.
- Battery optimisation killing the service — exclude the app from battery optimisation.
- Screen turning off — see [Known limitations](#known-limitations).

### Getting logs

Host:

```bash
npm run dev    # structured [INFO]/[WARN]/[ERROR] lines on stdout
```

Android:

```bash
adb logcat -s ScreenMirror
```

Never paste a token into a bug report. Session ids are safe; tokens are not.

---

## Known limitations

These are MVP boundaries, stated plainly rather than discovered later.

1. **One device at a time in the UI.** The session store supports multiple sessions internally; the dashboard shows one.
2. **No audio.** The stream is video only. No `m=audio` is ever added.
3. **No remote control.** You cannot touch, type, or navigate from the browser.
4. **Manual address entry.** No QR code, no mDNS, no auto-discovery — you type the address.
5. **No Windows hotspot.** The host does not create a network; both devices join an existing one.
6. **LAN only.** No TURN server, no internet relay, no cloud. If the devices are not on the same network, it will not work.
7. **Screen lock may stop capture.** On some OEM builds, locking the screen ends the projection and requires re-consent.
8. **Latency is an estimate.** It is derived from WebRTC statistics, not measured end-to-end. It is labelled as such in the UI.
9. **No fixed latency promise.** Real numbers depend on the phone, the Wi-Fi quality, the codec, and the browser. The target is 720p at 24–30 fps and 2–4 Mbps.
10. **HTTP, not HTTPS.** Appropriate for a LAN tool; it must never be exposed to the internet.
11. **Codec availability varies.** H.264 is preferred but not universal; VP8 is the fallback and the negotiated codec is shown in diagnostics.
12. **Nothing has been verified on real hardware yet.** Every Android behaviour described above is designed, not demonstrated. [TASKS.md](TASKS.md) is the accurate status record.

---

## Future roadmap

Ordered. Each stage starts only after the MVP has been verified on real hardware.

| Stage | Feature | Notes |
| --- | --- | --- |
| 1 | **QR pairing** | The host renders a QR carrying host, port, session, and token; the phone scans it instead of typing. The protocol already reserves this payload shape. |
| 2 | **Windows hotspot** | The host creates the network it serves. Behind a `HotspotProvider` implementing the same `NetworkProvider` interface as LAN — signaling and WebRTC stay untouched. |
| 3 | **Multi-device** | One dashboard, several phones. The session store is already multi-capable. |
| 4 | **Audio** | Add an audio track alongside video. |
| 5 | **Remote control** | Via supported Android input mechanisms only. Requires a security review first; Android's restrictions will not be bypassed. |
| 6 | **Desktop app** | Package the host as a native Windows application. The HTTP API is already GUI-agnostic. |

The QR payload shape is fixed now so Stage 1 does not break the protocol:

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "host": "192.168.1.100",
  "port": 3000,
  "session": "<sessionId>",
  "token": "<sessionToken>"
}
```

---

## Development

### Repository layout

```text
screen-mirror/
├── host/
│   ├── src/
│   │   ├── server/      Express app, /health, /api/state, startup, shutdown
│   │   ├── signaling/   WebSocket server, validation, relay, heartbeat
│   │   ├── sessions/    Session state machine, tokens, expiry
│   │   ├── network/     NetworkProvider + LAN address detection
│   │   └── utils/       Logger with secret scrubbing, CSPRNG ids
│   ├── web/             Dashboard: index.html, app.js, styles.css (no build step)
│   └── test/            Vitest unit and integration tests
├── shared/protocol/  Message schemas — single source of truth
├── android/          Kotlin app (not yet written)
├── docs/             Architecture, protocol, setup, troubleshooting, decisions
└── scripts/          Repo checks (documentation link checker)
```

### Commands

```bash
# from the repository root
npm install        # install both workspaces
npm run dev        # run the host with reload
npm run build      # compile protocol, then host
npm start          # run the compiled host
npm test           # run the host test suite
npm run typecheck  # type-check both workspaces
```

```bash
cd android
./gradlew assembleDebug      # Windows: gradlew.bat assembleDebug
./gradlew test               # unit tests
```

### Documentation check

The docs cross-reference each other heavily, so broken links are a real defect:

```bash
python3 scripts/check-doc-links.py
```

It resolves every internal link and heading anchor across the markdown files and exits non-zero on a miss.

### Tests

The host suite must cover, at minimum: session creation, session expiry, token validation, message validation, device registration, disconnect cleanup, LAN address detection, oversized-payload rejection, heartbeat reaping, and a check that logs never contain a token.

### Conventions

Commits use conventional prefixes (`feat`, `fix`, `docs`, `test`, `chore`, `refactor`), one logical change each, written to be understood without reading the diff. See [PLANNING.md](PLANNING.md#10-commit-and-branch-conventions).

---

## Project documents

| Document | Contents |
| --- | --- |
| [PLANNING.md](PLANNING.md) | Phased implementation plan, verified environment baseline, locked decisions, risk register |
| [TASKS.md](TASKS.md) | 89 verifiable tasks with acceptance criteria, plus the manual test matrix |
| [FEATURES.md](FEATURES.md) | Feature catalogue, scope boundary, NFRs, anti-features |
| [docs/architecture.md](docs/architecture.md) | Layer separation, module inventory, data flow |
| [docs/protocol.md](docs/protocol.md) | Every signaling message, with examples |
| [docs/setup.md](docs/setup.md) | Prerequisites and exact install commands |
| [docs/troubleshooting.md](docs/troubleshooting.md) | Diagnostic procedures for every failure class |
| [docs/decisions.md](docs/decisions.md) | Architecture decision records |

---

## Licence

To be decided.

## Note on the repository name

The GitHub repository is named `Hotspot-Spoofing`, which predates this project's scope. The project itself is a screen-mirroring tool; hotspot support is a deferred future feature (roadmap stage 2), not spoofing of any kind.
