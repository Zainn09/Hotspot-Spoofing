# Features — Screen Mirror MVP

**Document type:** Feature specification. What the product does, what it deliberately does not do, and how each feature is proven to work.
**Companion documents:** [PLANNING.md](PLANNING.md) · [TASKS.md](TASKS.md) · [README.md](README.md) · [docs/architecture.md](docs/architecture.md)
**Last updated:** 2026-09-11

---

## 1. Product in one sentence

Mirror an Android phone's screen, live, into a Chrome/Edge browser on a Windows PC on the same local network — with the video travelling directly between the two devices and a small Node.js server doing nothing but introducing them.

---

## 2. MVP scope boundary

The boundary is the most important part of this document. Everything outside it is deferred with an explicit gate, not silently dropped.

```
        IN SCOPE (MVP)                          OUT OF SCOPE (gated)
  ┌───────────────────────────┐          ┌────────────────────────────┐
  │ Node.js signaling host    │          │ Windows hotspot creation   │
  │ LAN address detection     │          │ QR pairing                 │
  │ Web dashboard viewer      │          │ mDNS / auto-discovery      │
  │ WebRTC peer connection    │          │ Audio / mic / camera       │
  │ MediaProjection capture   │          │ Remote control             │
  │ Foreground service        │          │ File transfer              │
  │ Session tokens + expiry   │          │ Multi-device UI            │
  │ Heartbeat + reconnect     │          │ Cloud server / TURN        │
  │ Metrics from getStats()   │          │ User accounts / database   │
  └───────────────────────────┘          │ Windows desktop GUI        │
                                         └────────────────────────────┘
```

---

## 3. Feature catalogue

Status legend: `SPECIFIED` = designed, not yet built · `IMPLEMENTED` = built · `VERIFIED` = built and observed working.
Nothing in this MVP is `VERIFIED` yet; every feature is `SPECIFIED` until its exit criterion has been observed. Claiming otherwise would be the exact failure this project is trying to avoid.

### Host server

| ID | Feature | Description | Acceptance criterion | Status |
| --- | --- | --- | --- | --- |
| F-01 | HTTP server | Serves the dashboard and JSON endpoints on `0.0.0.0` | Reachable from `localhost` **and** from the LAN | SPECIFIED |
| F-02 | Health endpoint | `GET /health` | Returns `{"status":"ok"}` with HTTP 200 | SPECIFIED |
| F-03 | LAN address detection | Discovers the usable IPv4 address at startup, never hardcoded | Prints `http://<real-ip>:3000`; loopback, IPv6, and down interfaces excluded | SPECIFIED |
| F-04 | Structured logging | `[LEVEL] message` lines covering the documented event set | Required events present; no token ever logged | SPECIFIED |
| F-05 | Graceful shutdown | Closes sockets and exits cleanly on SIGINT/SIGTERM | Exit code 0, no orphaned sockets | SPECIFIED |
| F-06 | Network abstraction | `NetworkProvider` interface with only `LocalNetworkProvider` implemented | A future hotspot provider needs no change to signaling or WebRTC | SPECIFIED |

### Sessions and security

| ID | Feature | Description | Acceptance criterion | Status |
| --- | --- | --- | --- | --- |
| F-07 | Device registration | Android identifies itself; server issues a session | `register` → `session_created` → `session_accepted` | SPECIFIED |
| F-08 | Cryptographic identifiers | `sessionId` and `token` from `crypto.randomBytes` | No predictable values (`session1`, `device1`, `123456`) anywhere in the codebase | SPECIFIED |
| F-09 | Session state machine | `WAITING → CONNECTED → PAIRING → READY → STREAMING → DISCONNECTED / STOPPED` | Illegal transitions rejected | SPECIFIED |
| F-10 | Session expiry | Sessions carry `expiresAt` and stop working after it | Expired session cannot signal | SPECIFIED |
| F-11 | Message validation | Every inbound message validated against a schema | Malformed input produces an `error`, never a crash | SPECIFIED |
| F-12 | Payload limits | Oversized WebSocket frames rejected | Socket closed with a reason | SPECIFIED |
| F-13 | Heartbeat | `ping`/`pong` detects stale connections | A silent client is reaped and its session cleaned up | SPECIFIED |
| F-14 | Multi-session internals | Store supports N concurrent sessions; UI shows one | Three sessions can coexist in the store | SPECIFIED |
| F-15 | No permanent secrets | Tokens are temporary and session-scoped | Restarting the host invalidates all tokens | SPECIFIED |

### Web dashboard

| ID | Feature | Description | Acceptance criterion | Status |
| --- | --- | --- | --- | --- |
| F-16 | Waiting state | Shown when no device is connected | Reads *Waiting for Android device* | SPECIFIED |
| F-17 | Connected state | Device name, resolution, streaming readiness | Populated from the real session | SPECIFIED |
| F-18 | Streaming state | LIVE indicator, metrics, Stop, Fullscreen | Populated from the real peer connection | SPECIFIED |
| F-19 | Aspect-ratio-preserving viewer | `<video>` never stretches the Android screen | Correct ratio in portrait and landscape | SPECIFIED |
| F-20 | Measured metrics | FPS, resolution, bitrate, connection state, latency estimate | Every value traces to `getStats()`, or is labelled *unavailable* | SPECIFIED |
| F-21 | Diagnostics panel | Session state, ICE state, negotiated codec | Visible without opening devtools | SPECIFIED |
| F-22 | Connection-loss banner | Clear feedback when the socket drops | Shown within one heartbeat interval | SPECIFIED |

### Android app

| ID | Feature | Description | Acceptance criterion | Status |
| --- | --- | --- | --- | --- |
| F-23 | Host address input | Typed LAN address, validated before connecting | `192.168.1.100:3000` accepted; malformed rejected with a plain message | SPECIFIED |
| F-24 | Persistent device identity | Generated, non-predictable, stored locally | Survives app restart; never reuses another device's id | SPECIFIED |
| F-25 | WebSocket signaling client | Register, session, SDP, ICE, start/stop | Full protocol round-trip | SPECIFIED |
| F-26 | MediaProjection capture | Official permission dialog, user must approve | Dialog is never bypassed or auto-granted | SPECIFIED |
| F-27 | Foreground service | Runs capture independent of the activity | Started **before** the projection is used (Android 14 requirement) | SPECIFIED |
| F-28 | WebRTC video streaming | Surface → video source → track (`isScreencast = true`) → browser | Android content visible in the browser | SPECIFIED |
| F-29 | Start/Stop mirroring | Clean start and clean teardown | Projection → track → peer → notify → UI, in order | SPECIFIED |
| F-30 | Rotation handling | Portrait/landscape and mid-stream rotation | Browser adapts without distortion | SPECIFIED |
| F-31 | Automatic reconnection | Exponential backoff 1→2→4→8s, capped | Bounded retries; returns to `CONNECTED` | SPECIFIED |
| F-32 | Minimal permissions | Only what capture needs | No `CAMERA`, no `RECORD_AUDIO` in the merged manifest | SPECIFIED |
| F-33 | User-facing errors | Plain-language messages for each failure class | No raw stack trace reaches the user | SPECIFIED |

---

## 4. Video pipeline defaults

| Parameter | Default | Range | Notes |
| --- | --- | --- | --- |
| Resolution | 720p (long edge) | 480p–1080p | Downscaled from the device's native resolution |
| Frame rate | 30 fps | 15–60 | Lowered automatically if the device cannot sustain it |
| Bitrate | 3 Mbps | 2–4 Mbps | Start value; adjustable |
| Codec | H.264 preferred, VP8 fallback | — | Never assumed; negotiated codec is logged and displayed |
| Audio | **Disabled** | — | Not part of the MVP; no audio track is added |
| Transport | WebRTC (SRTP/DTLS) | — | Direct Android → browser, never through Node.js |

The prohibited alternative — screenshot → JPEG → HTTP → browser — is not implemented anywhere and will be rejected in review. Real capture only.

---

## 5. Error handling specification

Each failure class has exactly one user-facing message. Diagnostics go to logs; users get sentences.

| Condition | User-facing message | Logged detail |
| --- | --- | --- |
| Host unreachable | *Unable to connect to host. Check that both devices are connected to the same network.* | Target address, error code, retry attempt |
| Capture permission denied | *Screen capture permission was denied.* | Result code |
| Session expired | *This session has expired. Reconnect to the host.* | Session id (never the token) |
| WebRTC failure | *Unable to establish video connection. Retrying…* | ICE state, failure reason |
| No network | *Network connection unavailable.* | Connectivity callback state |
| Malformed message (server) | `error` message with a code | Full validation issue list |

---

## 6. Logging specification

**Host — required event set:**

```
[INFO] Server started
[INFO] LAN address detected: <ip>
[INFO] Waiting for Android device
[INFO] Device connected
[INFO] Session created
[INFO] WebRTC negotiation started
[INFO] WebRTC connected
[INFO] Streaming started
[INFO] Device disconnected
```

**Android — required event set:**

```
[INFO] Application started
[INFO] Connecting to host
[INFO] Connected
[INFO] Session accepted
[INFO] Screen capture permission granted
[INFO] MediaProjection started
[INFO] WebRTC initialized
[INFO] Streaming started
```

**Never logged:** tokens, session credentials, device serials, or any other personal identifier. This is enforced by a test, not by discipline.

---

## 7. Non-functional requirements

| ID | Requirement | Target | How it is checked |
| --- | --- | --- | --- |
| N-01 | Resolution | 720p | `getStats()` track dimensions |
| N-02 | Frame rate | 24–30 fps | `framesPerSecond` from `getStats()` |
| N-03 | Bitrate | 2–4 Mbps | Inbound-rtp byte delta |
| N-04 | Latency | Low LAN latency, **not promised as a fixed number** | Reported as a measured estimate |
| N-05 | Startup | Host ready in < 2 s on a normal PC | Timed startup log |
| N-06 | Memory | No growth across 10 start/stop cycles | Repeated-cycle observation |
| N-07 | Network exposure | One TCP port, LAN only, no internet dependency | Firewall rule review |
| N-08 | Honesty | No fabricated metric, state, frame, or connection status | Cross-check against `webrtc-internals` |

N-08 is a hard requirement, not a style preference. A dashboard that shows `Latency: 20 ms` without having measured it is a defect.

---

## 8. Explicitly out of scope for the MVP

| Feature | Why deferred | Architectural gate already in place |
| --- | --- | --- |
| Windows-created hotspot | Needs Windows-specific hotspot APIs that must be researched, not assumed | `NetworkProvider` interface (F-06) |
| QR pairing | Convenience layer, not core networking | Versioned protocol envelope with `host`/`port`/`session`/`token` |
| mDNS discovery | Requires multicast to work through the AP | `NetworkProvider` can add a discovery step |
| Audio / mic / camera | Not needed to prove the pipeline | Track-add is a one-line change once video works |
| Remote control | Needs Accessibility APIs and a security review | Input messages can be added to the protocol |
| File transfer | Unrelated to the core goal | Separate channel on the same session |
| Multi-device UI | Internals already support N sessions (F-14) | Session store is multi-capable today |
| Cloud / TURN | LAN MVP does not need relay infrastructure | ICE config is a single, swappable object |
| User accounts / database | Sessions are ephemeral by design | Session store interface can be backed by anything |
| Windows desktop GUI | A browser is already a good viewer | HTTP API is GUI-agnostic |

---

## 9. Roadmap

Ordered. Each stage begins only after the previous one is verified on real hardware.

| Stage | Deliverable | Gate to start |
| --- | --- | --- |
| **0** | **MVP: real Android screen live in the browser** | — |
| 1 | QR pairing — host renders a QR carrying host/port/session/token | Stage 0 verified |
| 2 | Windows hotspot provider — host creates the network it serves | Stage 0 verified + hotspot API research |
| 3 | Multi-device — one dashboard, N sessions | Stage 0 verified |
| 4 | Audio capture | Stage 0 verified |
| 5 | Remote control via supported Android input mechanisms | Stage 0 verified + security review |
| 6 | Desktop application packaging | Stage 0 verified |

The QR payload shape is reserved now so Stage 1 does not require a protocol break:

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

QR is a delivery mechanism for values the protocol already carries. It must never become the thing the connection depends on.

---

## 10. Anti-features

Things this project will refuse to do, in any phase:

- **No fake data.** No synthetic FPS, latency, connection state, frames, WebRTC, or MediaProjection.
- **No permission bypass.** The Android capture dialog is always shown and always user-approved.
- **No firewall disabling.** The app documents the one rule it needs; it never turns Windows Firewall off.
- **No Android security bypass.** Remote control, if ever built, uses only supported platform APIs.
- **No silent media proxying.** Node.js never carries a video frame.
