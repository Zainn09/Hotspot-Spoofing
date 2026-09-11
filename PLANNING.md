# Implementation Plan — Screen Mirror MVP

**Project:** Windows PC → Browser Dashboard → WebRTC → Android Screen
**Document type:** Implementation plan (what we build, in what order, and how we know each step works)
**Companion documents:** [TASKS.md](TASKS.md) · [FEATURES.md](FEATURES.md) · [README.md](README.md) · [docs/architecture.md](docs/architecture.md)
**Last updated:** 2026-09-11

---

## 1. Purpose of this document

This plan exists to stop one specific failure mode: producing a repository full of plausible-looking files that were never built, run, or debugged.

Every phase below has three things attached to it:

1. **Scope** — what gets built.
2. **Exit criteria** — an observable condition that must be true before the phase is called done.
3. **Verification method** — the exact command or manual action that produces that observation.

A phase is **not** complete when its files are written. It is complete when its exit criteria have been observed. If a phase cannot be verified in the current environment, that is recorded as `NOT TESTED` with the reason — never as `PASS`.

---

## 2. Verified environment baseline (Phase 0)

Inspected on 2026-09-11 in the current development sandbox.

| Component | Result | Command used | Verified |
| --- | --- | --- | --- |
| Node.js | `v22.22.3` | `node -v` | ✅ Yes |
| npm | `10.9.8` | `npm -v` | ✅ Yes |
| Python | `3.11.2` | `python3 -V` | ✅ Yes (not required by the project) |
| JDK | **not installed** — `java: command not found` | `java -version` | ✅ Yes (absence verified) |
| Gradle | **not installed** — `gradle: command not found` | `gradle -v` | ✅ Yes (absence verified) |
| Android SDK | **not present** — `ANDROID_HOME` and `ANDROID_SDK_ROOT` empty, no SDK directory | `echo $ANDROID_HOME; ls /opt/android*` | ✅ Yes (absence verified) |
| Android device / emulator | **not available** | — | ✅ Yes (absence verified) |
| Windows host | **not applicable** — this sandbox is Linux, not Windows | — | ⚠️ Environment differs from target |

### Consequence for this plan

**The host (Node.js/TypeScript) side can be built, run, and unit-tested here.** The Android side cannot be compiled or executed in this sandbox because there is no JDK, no Gradle, and no Android SDK, and the project rules forbid installing a full Android toolchain speculatively. Android work is therefore written to be built and verified on a machine that has Android Studio, and every Android-dependent claim in the documentation is labelled `NOT TESTED (requires Android Studio + device)` until someone runs it.

This is a hard constraint on honesty, not on design: the Android code is written for real, but its build/run status is reported truthfully rather than claimed.

### Target-machine requirements (the machine that will actually run this)

| Requirement | Value |
| --- | --- |
| Host OS | Windows 10 (1903+) or Windows 11 |
| Host browser | Chrome or Edge, current stable (WebRTC required) |
| Android | Android 10 (API 29) minimum; Android 14 (API 34) is the version that changes foreground-service rules |
| JDK | 17 (required by every AGP version considered — see §4) |
| Network | Both devices on the same L2/L3 LAN segment |

---

## 3. Non-negotiable outcome

The single outcome that outranks everything else:

> A real Android screen, captured through `MediaProjection`, appears live inside a Chrome/Edge browser on the Windows machine, carried by a WebRTC peer connection negotiated over the local network.

Nothing else — QR pairing, hotspot creation, multi-device, audio, remote control, desktop packaging — is started until that sentence is demonstrably true on real hardware.

### End-to-end acceptance sequence

This 15-step sequence is the MVP's definition of done. It is reproduced here because it is the test that closes the project.

| # | Step | Observable proof |
| --- | --- | --- |
| 1 | Start the Windows host server | Console prints local + LAN URLs |
| 2 | Open Chrome/Edge on Windows | Browser opens |
| 3 | Open the local dashboard | `GET /` returns the dashboard; status shows *Waiting for Android device* |
| 4 | Start the Android app | App UI shows *Disconnected* |
| 5 | Enter the Windows host LAN address | Address validated locally before connect |
| 6 | Connect Android to host | Host logs `Device connected`; dashboard shows device name |
| 7 | Press **Start Mirroring** | Android requests screen capture |
| 8 | Android shows the official capture dialog | System dialog is visible (never bypassed) |
| 9 | User grants permission | Host logs `Session accepted` |
| 10 | Android starts capture | Foreground-service notification appears |
| 11 | WebRTC connects | `iceConnectionState === connected` on both peers |
| 12 | Browser shows the Android screen live | Android home screen visible in `<video>` |
| 13 | Android screen changes propagate continuously | Scrolling on the phone is visible in the browser |
| 14 | Stop mirroring terminates cleanly | Service stops, peer closes, dashboard returns to *Connected* |
| 15 | Disconnect/reconnect works | No reinstall, no restart of the host required |

---

## 4. Locked technical decisions

These were chosen after checking current releases rather than copying tutorial versions. Where the sandbox could not reach a registry directly, the source is named.

### 4.1 Host stack

| Choice | Version | Rationale | Verified |
| --- | --- | --- | --- |
| Node.js | 22.x (LTS) | Installed version is `v22.22.3`; 22 is a current LTS line | ✅ `node -v` |
| TypeScript | 7.0.2 | Latest published on npm at plan time | ✅ `registry.npmjs.org` |
| HTTP framework | Express 5.2.1 | Latest published; simple, no build step for static assets | ✅ `registry.npmjs.org` |
| WebSocket | `ws` 8.21.3 | Latest published; no browser runtime needed on the server | ✅ `registry.npmjs.org` |
| Schema validation | `zod` 4.6.2 | Latest published; validates untrusted signaling payloads | ✅ `registry.npmjs.org` |
| Test runner | Vitest 5.0.0 | Latest published; native TS + ESM | ✅ `registry.npmjs.org` |
| Dev runner | `tsx` 4.23.13 | Latest published; `npm run dev` without a compile loop | ✅ `registry.npmjs.org` |
| `@types/node` | 22.20.2 | Matches the Node 22 runtime | ✅ `registry.npmjs.org` |

**Express 5, not Fastify.** The prompt allows either. Express 5 is selected because the dashboard is static HTML/CSS/JS plus two JSON routes; the marginal performance of Fastify buys nothing here, and Express 5's router is the lower-risk dependency for a signaling-only server. Recorded as decision [ADR-001](docs/decisions.md).

**No React.** The dashboard is three visual states (waiting / connected / streaming). Vanilla JS over three DOM regions is smaller, has no build step, and removes an entire class of failure. Revisit only if the multi-device UI ever lands.

### 4.2 Android stack — the risky decision

The prompt is explicit that the WebRTC stack must not be chosen blindly, and that `org.webrtc:google-webrtc` must not be used. That library has been unmaintained since 2018 and disappeared from Gradle resolution when JCenter shut down; any tutorial recommending it is stale.

Current maintained options, checked 2026-09-11:

| Library | Status | Notes |
| --- | --- | --- |
| `io.getstream:stream-webrtc-android` | **Active**, latest `1.3.10` (published ~Sep 2025) | Tracks upstream WebRTC closely, Kotlin-first, plain `org.webrtc` package, BSD/Apache. **Selected.** |
| `io.github.webrtc-sdk:android` | **Active**, newer release cadence (Aug 2026) | More frequent upstream sync; also ships an `android-prefixed` variant for namespace isolation. **Documented fallback.** |
| `org.webrtc:google-webrtc` | **Dead since 2018** | Do not depend on it. Listed only to prevent regressions. |

**Decision: `io.getstream:stream-webrtc-android:1.3.10`.** It is the closest to canonical `org.webrtc` API, so knowledge transfers and the browser side needs no special handling. The `io.github.webrtc-sdk:android` fork is a drop-in-shaped alternative if 1.3.10 turns out to lack a codec or ABI we need; switching is a dependency line plus an import check, not a rewrite. Full reasoning and the swap procedure are in [ADR-002](docs/decisions.md).

> Verification note: npm versions above were read directly from `registry.npmjs.org` in this sandbox. Maven Central (`repo1.maven.org`) was **unreachable** from this sandbox, so Android artifact versions were confirmed via Maven Repository / vendor release listings on 2026-09-11 and must be re-confirmed by the Gradle build itself on a machine with network access. Gradle failing to resolve `1.3.10` is a *version problem*, and the fallback fork is the fix — not a reason to fall back to `google-webrtc`.

### 4.3 Android build toolchain

| Component | Pinned | Rationale |
| --- | --- | --- |
| AGP | 8.13.x | Current 9.3.0 exists, but 9.x is a major-version toolchain jump with a Gradle 9.5 minimum; 8.13.x is the newest 8.x line and is the lower-risk pin for a first build. Upgrade is a separate, deliberate task. |
| Gradle | 8.13+ (wrapper) | Minimum required by AGP 8.13 |
| JDK | 17 | Required minimum for AGP 8.13 and every AGP 9.x as well |
| Kotlin | 2.4.x | Current stable line; compatible with AGP 8.5.2–9.3.1 |
| `compileSdk` / `targetSdk` | 36 | Needed for Android 14+/16 foreground-service behaviour |
| `minSdk` | 29 | Android 10 floor; `MediaProjection` behaves consistently from here |
| OkHttp | 4.x/5.x current | WebSocket client on Android |

### 4.4 Video defaults

| Parameter | Default | Configurable |
| --- | --- | --- |
| Resolution | 720p (long edge scaled) | Yes |
| FPS | 30 | Yes |
| Bitrate | 2–4 Mbps (start 3 Mbps) | Yes |
| Codec preference | H.264 → VP8 fallback | Yes |
| Audio | **disabled** | Not in MVP |

Codec policy: prefer hardware H.264 when the device advertises it, fall back to VP8, never assume availability. The chosen codec is logged and surfaced in diagnostics — it is never assumed.

### 4.5 Things explicitly not used

No database. No auth server. No cloud. No Docker/Kubernetes. No Redis/PostgreSQL. No TURN server (LAN MVP; add only if a real test proves it necessary). No framework for the dashboard. No screenshot/JPEG-over-HTTP pipeline — that path is prohibited outright.

---

## 5. Architecture and layer separation

The layers are strictly ordered. Each depends only on the one below it, which is what makes future networking changes (hotspot, mDNS, QR) non-destructive to WebRTC.

```
Network          ← how bytes reach the other device (today: LAN IP)
   ↓
Discovery/Pairing ← how the phone learns the host address (today: typed in)
   ↓
Session Mgmt     ← who is allowed to signal, for how long
   ↓
Signaling        ← SDP + ICE exchange over WebSocket
   ↓
WebRTC           ← peer connection, tracks, transport
   ↓
Media Capture    ← MediaProjection → VirtualDisplay → video source
   ↓
Viewer UI        ← <video> element, metrics, aspect ratio
```

**The server is a signaling/session layer, not a media relay.** Video travels `Android → Browser` peer-to-peer. Node.js never touches a video frame. If a future change makes Node.js see video bytes, that is an architecture bug, not a feature.

```mermaid
graph TD
    subgraph Windows["WINDOWS PC"]
        SRV["Node.js Host Server<br/>HTTP + WebSocket + Session Manager"]
        BR["Browser Viewer<br/>RTCPeerConnection + &lt;video&gt;"]
    end
    subgraph Phone["ANDROID DEVICE"]
        APP["Kotlin App<br/>WebSocket client"]
        SVC["Foreground Service<br/>MediaProjection"]
        PEER["RTCPeerConnection"]
    end
    APP -- "register / offer / answer / ICE" --> SRV
    SRV -- "session / relay / state" --> BR
    BR -- "signaling only" --> SRV
    PEER -- "signaling only" --> APP
    SVC --> PEER
    PEER -. "video RTP — direct, not via server" .-> BR
    style PEER fill:#d4f1d4
    style BR fill:#d4e6f1
```

Full detail, including the module inventory and the interface boundaries that keep layers independent, is in [docs/architecture.md](docs/architecture.md).

---

## 6. Repository structure

```text
screen-mirror/
├── host/                      # Node.js + TypeScript signaling host
│   ├── src/
│   │   ├── server/            # HTTP routes, static dashboard, /health
│   │   ├── signaling/         # WebSocket server, message router, validators
│   │   ├── sessions/          # session lifecycle, tokens, state machine
│   │   ├── network/           # NetworkProvider abstraction, LAN address detection
│   │   └── utils/             # logging, ids, errors
│   ├── web/                   # index.html, app.js, styles.css (no build step)
│   ├── test/                  # Vitest unit tests
│   ├── package.json
│   └── tsconfig.json
├── android/                   # Kotlin app
│   ├── app/src/main/
│   │   ├── java/.../screenmirror/
│   │   │   ├── ui/            # MainActivity, connection screen
│   │   │   ├── service/       # MirroringService (foreground)
│   │   │   ├── capture/       # MediaProjection handling
│   │   │   ├── webrtc/        # peer connection, video source, track
│   │   │   ├── signaling/     # WebSocket client, reconnect
│   │   │   └── session/       # device id, session state
│   │   └── res/
│   ├── build.gradle.kts
│   └── settings.gradle.kts
├── shared/protocol/           # message schema — single source of truth
├── docs/
│   ├── architecture.md
│   ├── protocol.md
│   ├── setup.md
│   ├── troubleshooting.md
│   └── decisions.md
├── FEATURES.md
├── PLANNING.md
├── TASKS.md
├── .gitignore
└── README.md
```

Deviations from the structure in the brief: `docs/decisions.md` is added (dependency decisions needed a durable home), and `host/test/` is explicit rather than implied. Both are additive, not structural changes.

---

## 7. Phase plan

Phases are ordered so that a failure is always attributable to exactly one layer. If the browser shows no video at the end, this ordering is what lets us say *networking*, *signaling*, *WebRTC*, or *MediaProjection* rather than guessing at all four at once.

### Phase 0 — Environment inspection ✅ done

**Scope:** detect toolchain versions, record what is and is not available.
**Exit criteria:** §2 table filled from real command output.
**Verification:** commands in §2. **Status: PASS** for the sandbox; the Windows-specific rows are recorded as environment-differs.

### Phase 1 — Windows host server

**Scope:** TypeScript project, Express HTTP server on `0.0.0.0`, static dashboard, `GET /health`, LAN IPv4 detection, structured logging, graceful shutdown.
**Exit criteria:**
- `npm install && npm run dev` starts and prints a LAN URL.
- `npm run build && npm start` starts from compiled output.
- `GET /health` returns `{"status":"ok"}`.
- `GET /` returns the dashboard.
- LAN detection skips loopback and non-IPv4, and never prints a hardcoded IP.

**Verification:** `curl http://localhost:3000/health` and `curl -I http://localhost:3000/` from the sandbox; `npm test` for the address-detection unit.
**Risk:** interface selection on a multi-NIC Windows box. Mitigation: log every candidate with its interface name, prefer non-virtual, allow override by env var.

### Phase 2 — Session management + signaling protocol

**Scope:** `shared/protocol` message definitions, zod validation on the server, session manager with CSPRNG ids/tokens, session state machine (`WAITING → CONNECTED → PAIRING → READY → STREAMING → DISCONNECTED/STOPPED`), heartbeat, malformed-input hardening.
**Exit criteria:**
- Unit tests pass for: session creation, expiry, token validation, message validation, device registration, disconnect cleanup.
- A WebSocket client that registers receives `session_created` + `session_accepted` with a non-predictable token.
- Unknown message types, bad session ids, expired tokens, and oversized payloads are rejected with an `error` message and never crash the server.

**Verification:** `npm test` (Vitest) plus a scripted WebSocket client.
**Why before WebRTC:** the browser cannot connect to a session that does not exist, and a signaling bug disguised as a WebRTC bug is the most expensive debugging path in this project.

### Phase 3 — Web dashboard

**Scope:** three visual states (waiting / connected / streaming), aspect-ratio-preserving `<video>`, fullscreen, stop control, metrics region that shows only measured values.
**Exit criteria:** states render from real WebSocket state; no metric is displayed unless it was measured; video never stretches.
**Verification:** drive the dashboard against a mock device session in the sandbox and screenshot the states; aspect ratio checked against a known stream size.

### Phase 4 — Android connection + registration

**Scope:** Kotlin app, host address input with validation, WebSocket client, `register` message, generated device id, session handling, connection status UI.
**Exit criteria:** Android connects over LAN and appears on the dashboard; disconnect is detected by the host.
**Verification:** `./gradlew assembleDebug` on a toolchain machine, then install and connect to the host. **This phase is the first that cannot be verified in this sandbox.**

### Phase 5 — WebRTC negotiation (signaling only)

**Scope:** RTCPeerConnection on both ends, offer/answer, ICE candidate exchange, connection/ICE state propagation, cleanup, LAN-appropriate ICE configuration (no TURN).
**Exit criteria:** both peers reach `connected` and a synthetic test track (or data channel round-trip) proves the path — **before** any capture code exists.
**Verification:** host log shows `WebRTC connected`; browser reports `iceConnectionState: connected`.
**Rule:** no MediaProjection code is written until this passes.

### Phase 6 — MediaProjection + foreground service

**Scope:** `MediaProjectionManager` consent request, foreground service started **before** projection is used (Android 14 enforces this order and throws `SecurityException` otherwise), `mediaProjection` service type, lifecycle handling.
**Exit criteria:** granting permission yields a usable `MediaProjection`; denying it produces the documented user-facing message; the service survives the activity backgrounding.
**Verification:** manual, on device. `NOT TESTED` until run.
**No `CAMERA`, no `RECORD_AUDIO`** — the MVP does not need them and will not declare them.

### Phase 7 — Real screen → WebRTC → browser

**Scope:** `VirtualDisplay` → WebRTC video source → video track (`isScreencast = true`) → peer connection → `<video>`. Hardware acceleration where available. Rotation handling without distortion.
**Exit criteria:** the 15-step sequence in §3 passes end to end on real hardware; rotating the phone does not stretch the browser image.
**Verification:** manual, on device. This is the phase that closes the MVP.

### Phase 8 — Reconnection and reliability

**Scope:** exponential backoff (1s → 2s → 4s → 8s → cap), session recovery, clean stop, resource release, stale-connection reaping.
**Exit criteria:** toggling Wi-Fi on the phone recovers to `CONNECTED`; stopping mirroring leaks nothing observable; killing the socket does not leave a phantom session on the host.
**Verification:** manual network-interruption test plus host-side session-count assertion.

### Phase 9 — Performance measurement and documentation

**Scope:** FPS, resolution, bitrate, connection state, and a latency estimate from `RTCPeerConnection.getStats()`; docs finalised against observed behaviour.
**Exit criteria:** every number on the dashboard is traceable to a stats field or labelled unavailable; the 720p / 24–30 FPS / 2–4 Mbps target is reported as measured, with the device and network named.
**Verification:** read `chrome://webrtc-internals` alongside the dashboard and confirm the dashboard agrees.

### Explicitly deferred (not started until §3 passes)

QR pairing · Windows hotspot creation · multi-device UI · audio · microphone · camera · remote control · file transfer · cloud/TURN · user accounts · database · Windows desktop GUI. The architecture must *accommodate* these — `NetworkProvider` for the hotspot, session-per-device for multi-device, a versioned protocol envelope for QR — but none is implemented.

---

## 8. Verification policy

| Layer | Automated here? | How |
| --- | --- | --- |
| Host HTTP/health | ✅ Yes | `curl` against a running server |
| LAN address detection | ✅ Yes | Vitest unit test over synthetic interface lists |
| Session lifecycle | ✅ Yes | Vitest: create, expire, token, cleanup |
| Message validation | ✅ Yes | Vitest: fuzz the schema with malformed payloads |
| Dashboard rendering | ⚠️ Partial | Served and inspected; no headless browser assumed |
| Android build | ❌ No | Needs JDK 17 + Android SDK; absent here |
| WebRTC on device | ❌ No | Needs two real endpoints on a LAN |
| MediaProjection | ❌ No | Needs a physical Android device |

**Reporting rule:** results are reported in three buckets only — `PASS`, `FAIL`, `NOT TESTED`. `NOT TESTED` always carries a reason. A clean exit code is not a pass when the output is wrong; the output is read, not just the status.

---

## 9. Risk register

| # | Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| R1 | `stream-webrtc-android` lacks a needed codec/ABI on the target device | Medium | High | Fallback fork `io.github.webrtc-sdk:android`; codec preference list with VP8 fallback; log the negotiated codec |
| R2 | Android 14+ foreground-service ordering throws `SecurityException` | High if ignored | High | Start the FGS *before* using the projection; declare `mediaProjection` type; documented in Phase 6 |
| R3 | WebRTC fails on the LAN (unexpected ICE behaviour) | Low | High | Phase 5 isolates signaling from capture; `webrtc-internals` inspection; add TURN only on evidence |
| R4 | Windows Firewall blocks inbound 3000 | High | Medium | Documented one-time allow rule; app never disables the firewall; troubleshooting guide covers it |
| R5 | Wi-Fi AP client isolation prevents phone → PC | Medium | High | Documented symptom (register never arrives) and the fix (AP isolation off / same SSID / phone hotspot as the network) |
| R6 | Rotation changes capture dimensions mid-stream | High | Medium | Reconfigure the video source on dimension change; viewer preserves aspect ratio |
| R7 | Screen lock revokes capture on some OEM builds | Medium | Medium | Documented as known limitation; re-consent path handled |
| R8 | Metric fakery creeps in to make the UI look finished | Medium | High | Policy: measured or labelled unavailable; `getStats()` is the only allowed source |

---

## 10. Commit and branch conventions

Conventional-commit prefixes, imperative mood, one logical change per commit, a commit per milestone / feature / fix:

```
feat:     a capability the user can observe
fix:      a defect that was observed
docs:     documentation only
test:     tests only
chore:    build/config/housekeeping
refactor: no behaviour change
```

Commit messages are written to be understood without reading the diff — what changed and why, not a file list.

> **Branch note:** this work is being done on `arena/01a09144-hotspot-spoofing`. This session is bound to that branch and cannot create, push to, or work on `big-dev-nightmare`. Renaming or re-pointing the branch has to happen outside this session.

---

## 11. Definition of done for the MVP

All of the following, observed rather than assumed:

1. `npm install`, `npm run build`, `npm start` all succeed on the host.
2. `npm test` passes and covers session creation, expiry, token validation, message validation, registration, and disconnect cleanup.
3. `./gradlew assembleDebug` succeeds on a machine with the Android toolchain.
4. The 15-step sequence in §3 completes on a real phone and a real Windows browser.
5. Android screen content — visibly changing — appears in the browser.
6. Stop terminates cleanly; reconnect works without reinstalling.
7. Every metric displayed is measured or labelled unavailable.
8. No `CAMERA` / `RECORD_AUDIO` permission is declared.
9. No video frame passes through Node.js.
10. README, `docs/architecture.md`, `docs/protocol.md`, `docs/setup.md`, and `docs/troubleshooting.md` match what the code actually does.
