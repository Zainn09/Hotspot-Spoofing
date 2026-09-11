# Tasks — Screen Mirror MVP

**Document type:** Executable task breakdown. Each task has an ID, a dependency, an acceptance criterion, and a verification method.
**Companion documents:** [PLANNING.md](PLANNING.md) · [FEATURES.md](FEATURES.md) · [README.md](README.md)
**Last updated:** 2026-09-11

---

## How to use this file

- A task is **done** only when its *Verify* column has been executed and the result recorded in *Status*.
- Status values are exactly three: `PASS`, `FAIL`, `NOT TESTED`. `NOT TESTED` always carries a reason.
- `Blocked by` is a hard ordering constraint. Do not start a task whose blocker is not `PASS`.
- Never write the files for a task and mark it `PASS`. Writing is not verification.

**Legend:** ✅ `PASS` · ❌ `FAIL` · ⬜ `NOT TESTED`

---

## Phase 0 — Environment inspection

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P0-01 | Detect Node.js and npm versions | — | Versions recorded from real output | `node -v && npm -v` | ✅ PASS — `v22.22.3`, `10.9.8` |
| P0-02 | Detect JDK, Gradle, Android SDK | — | Presence/absence recorded | `java -version`, `gradle -v`, `echo $ANDROID_HOME` | ✅ PASS — all absent in sandbox |
| P0-03 | Check for a connected device or emulator | P0-02 | Recorded | `adb devices` | ✅ PASS — `adb` not present, no device |
| P0-04 | Confirm Windows network inspection is out of scope here | — | Recorded that sandbox is Linux | `uname -s` | ✅ PASS — not a Windows host |
| P0-05 | Write `docs/setup.md` with prerequisites and exact commands | P0-01 | Document exists and matches reality | Read `docs/setup.md` | ✅ PASS |
| P0-06 | Record dependency decisions in `docs/decisions.md` | P0-01 | ADRs exist for framework + WebRTC library | Read `docs/decisions.md` | ✅ PASS |
| P0-07 | Confirm current maintained Android WebRTC library | — | A non-`google-webrtc` choice is documented with a fallback | `docs/decisions.md` ADR-002 | ✅ PASS |
| P0-08 | Every internal doc link and anchor resolves | P0-05, P0-06 | Checker reports 0 problems | `python3 scripts/check-doc-links.py` | ✅ PASS — 82 links, 0 problems |

---

## Phase 1 — Windows host server

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P1-01 | Scaffold `host/` with `package.json` and `tsconfig.json` | P0-01 | `npm install` exits 0 | `cd host && npm install` | ✅ PASS - 126 packages, 0 vulnerabilities |
| P1-02 | Implement Express HTTP server bound to `0.0.0.0` | P1-01 | Server listens on all interfaces, not `127.0.0.1` | `npm run dev`, then `curl` from a non-loopback address | ✅ PASS - log shows bindAddress=0.0.0.0 |
| P1-03 | Implement `GET /health` | P1-02 | Returns `{"status":"ok"}` with 200 | `curl -s localhost:3000/health` | ✅ PASS - 200 with status ok |
| P1-04 | Serve the static dashboard at `GET /` | P1-02 | Returns HTML with 200 | `curl -I localhost:3000/` | ✅ PASS - 200, text/html, 4521 bytes |
| P1-05 | Implement `NetworkProvider` interface | P1-01 | `LocalNetworkProvider` is the only implementation | Code review against `docs/architecture.md` | ✅ PASS - interface plus LocalNetworkProvider only |
| P1-06 | Implement LAN IPv4 detection | P1-05 | Skips loopback, IPv6, down interfaces; never hardcoded | Unit test over synthetic interface list | ✅ PASS - 18 tests in test/network.test.ts |
| P1-07 | Print local + LAN URLs at startup | P1-06 | Both URLs printed with the detected address | Read startup output | ✅ PASS - local and LAN URLs printed |
| P1-08 | Structured logging (`[INFO]` prefix, no secrets) | P1-02 | Logs match the required set; no tokens logged | Inspect log output | ✅ PASS - token scrubbing asserted in tests |
| P1-09 | Graceful shutdown on SIGINT/SIGTERM | P1-02 | Open sockets closed, process exits 0 | Send `SIGTERM`, observe exit | ✅ PASS - clean stop sequence on SIGTERM |
| P1-10 | `npm run build` + `npm start` from compiled output | P1-02 | Build exits 0; compiled server starts | `npm run build && npm start` | ✅ PASS - built and ran from dist/ |

**Checkpoint 1:** host server runs, dashboard loads, `/health` answers. → all of P1-02…P1-04 and P1-10 `PASS`.

---

## Phase 2 — Protocol + session management

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P2-01 | Define signaling protocol in `shared/protocol` | P0-05 | Every message type in `docs/protocol.md` has a schema | Compare schema set to `docs/protocol.md` | ✅ PASS - 13 message types schematised |
| P2-02 | Version the protocol envelope | P2-01 | `version` + `protocol` fields present | Schema test | ✅ PASS - version and protocol required |
| P2-03 | Implement session model | P2-01 | Fields: `sessionId`, `deviceId`, `deviceName`, `token`, `createdAt`, `expiresAt`, `state` | Unit test | ✅ PASS - all fields asserted |
| P2-04 | CSPRNG ids and tokens | P2-03 | `crypto.randomBytes`; no `session1`/`device1`/`123456` anywhere | Unit test asserting entropy + grep | ✅ PASS - 5000 unique draws, no repeats |
| P2-05 | Session state machine | P2-03 | Transitions restricted to `WAITING→CONNECTED→PAIRING→READY→STREAMING→DISCONNECTED/STOPPED` | Unit test over legal + illegal transitions | ✅ PASS - illegal transitions rejected |
| P2-06 | Session expiry | P2-03 | Expired session rejects signaling | Unit test with advanced clock | ✅ PASS - injected clock |
| P2-07 | Multi-session capable store, single-device UI | P2-03 | Store holds N sessions; UI shows one | Unit test with 3 sessions | ✅ PASS - 3 concurrent sessions |
| P2-08 | WebSocket server on the same port | P1-02 | Upgrade handled at `/ws` | Connect with a `ws` client | ✅ PASS - /ws upgrade works |
| P2-09 | Validate every inbound message with zod | P2-01 | Malformed payloads rejected, server survives | Fuzz test | ✅ PASS - 50 garbage frames survived |
| P2-10 | Reject unknown types, bad session, expired token | P2-09 | `error` message returned; no crash | Unit test per case | ✅ PASS - all three rejected |
| P2-11 | Enforce a max payload size | P2-08 | Oversized frame closes the socket with a reason | Unit test | ✅ PASS - socket closed with 1009 |
| P2-12 | Handle duplicate registration | P2-10 | Second registration is rejected or superseded, not doubled | Unit test | ✅ PASS - ILLEGAL_STATE returned |
| P2-13 | Heartbeat ping/pong + stale reaping | P2-08 | Dead connections are cleaned up | Unit test with a silent client | ✅ PASS - reaped after 3 missed pongs |
| P2-14 | Disconnect cleanup | P2-13 | Session terminated, resources released | Unit test asserting session count | ✅ PASS - count returns to 0 |
| P2-15 | Never log tokens | P1-08 | Log scrubbing verified | Grep test output for token values | ✅ PASS - scrubbing asserted |

**Checkpoint 2:** Android can connect and appear on the dashboard. → P2-08…P2-14 `PASS`.

---

## Phase 3 — Web dashboard

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P3-01 | `index.html` + `styles.css` + `app.js`, no build step | P1-04 | Served as static files | `curl localhost:3000/app.js` | ✅ PASS - HTML, CSS and JS all served 200 |
| P3-02 | State: *Waiting for Android device* | P3-01 | Shown when no session exists | Drive with no session | ⬜ NOT TESTED - requires a browser; none available in this sandbox |
| P3-03 | State: *Connected* (device name, resolution, ready) | P3-02 | Shown on `session_accepted` | Drive with a mock session | ⬜ NOT TESTED - requires a browser; signaling path tested, rendering not |
| P3-04 | State: *Streaming* with LIVE indicator | P3-03 | Shown on `start_stream` | Drive with a mock session | ⬜ NOT TESTED - requires a browser and a live stream |
| P3-05 | `<video>` preserves aspect ratio | P3-04 | No stretching at any stream size | Compare against known dimensions | ⬜ NOT TESTED - requires a browser; CSS uses object-fit contain |
| P3-06 | Fullscreen control | P3-05 | Fullscreen API works in Chrome/Edge | Manual | ⬜ NOT TESTED - requires a browser |
| P3-07 | Stop control sends `stop_stream` | P3-04 | Host receives and relays it | Host log | ⬜ NOT TESTED - requires a browser |
| P3-08 | Metrics region from `getStats()` only | P3-04 | No fabricated values; unavailable is labelled | Cross-check `chrome://webrtc-internals` | ⬜ NOT TESTED - requires a browser and a live stream |
| P3-09 | Diagnostics panel | P3-08 | Shows session state, ICE state, negotiated codec | Manual | ⬜ NOT TESTED - requires a browser |
| P3-10 | Connection-loss banner | P3-03 | Shown when the socket drops | Kill the socket | ⬜ NOT TESTED - requires a browser |

**Checkpoint 3:** dashboard renders real state. → P3-02…P3-04 `PASS`.

---

## Phase 4 — Android connection and registration

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P4-01 | Scaffold `android/` Gradle project (AGP 8.13, Kotlin 2.4, JDK 17) | P0-02 | Project configures | `./gradlew help` | ⬜ NOT TESTED — no JDK/Gradle in sandbox |
| P4-02 | Add `stream-webrtc-android:1.3.10` | P4-01 | Dependency resolves | `./gradlew :app:dependencies` | ⬜ NOT TESTED — Maven Central unreachable here |
| P4-03 | Declare only required permissions | P4-01 | `INTERNET`, `ACCESS_NETWORK_STATE`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION`, `POST_NOTIFICATIONS`; **no** `CAMERA`, **no** `RECORD_AUDIO` | Inspect merged manifest | ⬜ NOT TESTED |
| P4-04 | Host address input with validation | P4-01 | Accepts `192.168.1.100:3000`; rejects malformed input | Unit test | ⬜ NOT TESTED |
| P4-05 | Generate and persist a device id | P4-04 | Non-predictable, survives reinstall-free restarts | Unit test | ⬜ NOT TESTED |
| P4-06 | WebSocket client + `register` message | P4-05, P2-08 | Host logs `Device connected` | Host log | ⬜ NOT TESTED |
| P4-07 | Handle `session_created` / `session_accepted` | P4-06 | Token stored in memory only | Code review | ⬜ NOT TESTED |
| P4-08 | Connection status UI (Disconnected / Connected) | P4-06 | UI reflects real socket state | Manual on device | ⬜ NOT TESTED |
| P4-09 | User-facing error for unreachable host | P4-06 | Shows "Unable to connect to host…" not a stack trace | Manual, wrong address | ⬜ NOT TESTED |
| P4-10 | Structured Android logging, no secrets | P4-06 | Log set matches spec; no tokens | Inspect logcat | ⬜ NOT TESTED |

**Checkpoint 4:** Android appears on the dashboard. → P4-06 + P4-08 `PASS` on a device.

---

## Phase 5 — WebRTC negotiation (no capture yet)

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P5-01 | Browser `RTCPeerConnection` in the dashboard | P3-04 | Peer object created with LAN ICE config | `webrtc-internals` | ⬜ NOT TESTED |
| P5-02 | Android `PeerConnectionFactory` + peer connection | P4-02 | Peer created, hardware encoder enabled where available | logcat | ⬜ NOT TESTED |
| P5-03 | Offer/answer relay through the server | P5-01, P5-02, P2-09 | SDP reaches both sides unmodified | Host log | ⬜ NOT TESTED |
| P5-04 | ICE candidate trickle in both directions | P5-03 | Candidates relayed and added | `webrtc-internals` | ⬜ NOT TESTED |
| P5-05 | Connection + ICE state propagation to the UI | P5-04 | UI shows real `iceConnectionState` | `webrtc-internals` | ⬜ NOT TESTED |
| P5-06 | Prove the path with a test track or data channel | P5-05 | Both peers reach `connected` | `webrtc-internals` | ⬜ NOT TESTED |
| P5-07 | Peer cleanup on close | P5-06 | No leaked peer after teardown | Unit/manual | ⬜ NOT TESTED |
| P5-08 | Confirm no TURN server is required on LAN | P5-06 | Connection succeeds with host candidates only | `webrtc-internals` candidate types | ⬜ NOT TESTED |

**Checkpoint 5:** WebRTC signaling works with zero MediaProjection code present. → P5-06 `PASS`.

---

## Phase 6 — MediaProjection + foreground service

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P6-01 | `MediaProjectionManager` consent request | P4-08 | Official system dialog appears; never bypassed | Manual | ⬜ NOT TESTED |
| P6-02 | Start the foreground service **before** using the projection | P6-01, P4-03 | No `SecurityException` on Android 14+ | Manual on Android 14+ | ⬜ NOT TESTED |
| P6-03 | Declare `android:foregroundServiceType="mediaProjection"` | P4-03 | Present in the manifest | Inspect manifest | ⬜ NOT TESTED |
| P6-04 | `POST_NOTIFICATIONS` runtime request on Android 13+ | P4-03 | Notification permission handled | Manual | ⬜ NOT TESTED |
| P6-05 | Permission-denied path | P6-01 | Shows "Screen capture permission was denied." | Manual, tap Deny | ⬜ NOT TESTED |
| P6-06 | Service survives activity backgrounding | P6-02 | Capture continues with the activity hidden | Manual, press Home | ⬜ NOT TESTED |
| P6-07 | `MediaProjection.Callback` handles OS-initiated stop | P6-02 | UI returns to Connected on external stop | Manual, stop from notification | ⬜ NOT TESTED |

**Checkpoint 6:** MediaProjection works. → P6-01, P6-02, P6-06 `PASS`.

---

## Phase 7 — Real screen into the browser

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P7-01 | `VirtualDisplay` from the projection surface | P6-02 | Display created at the target resolution | logcat | ⬜ NOT TESTED |
| P7-02 | WebRTC video source from the surface | P7-01, P5-02 | Frames enter the source | `webrtc-internals` frames-sent | ⬜ NOT TESTED |
| P7-03 | Add the video track with `isScreencast = true` | P7-02 | Track present in the SDP | Inspect SDP | ⬜ NOT TESTED |
| P7-04 | No audio track is added | P7-03 | SDP has no `m=audio` | Inspect SDP | ⬜ NOT TESTED |
| P7-05 | Codec preference H.264 → VP8, logged | P7-03 | Negotiated codec is logged and shown | Diagnostics panel | ⬜ NOT TESTED |
| P7-06 | Browser renders the live screen | P7-03, P3-05 | Android content visible in `<video>` | Manual — **the MVP proof** | ⬜ NOT TESTED |
| P7-07 | Screen changes propagate continuously | P7-06 | Scrolling on the phone is visible | Manual | ⬜ NOT TESTED |
| P7-08 | Rotation handling without distortion | P7-06 | Portrait↔landscape adapts, no stretch | Manual, rotate 4 ways | ⬜ NOT TESTED |
| P7-09 | Stop mirroring tears down cleanly | P7-06 | Projection → track → peer → notify → UI, in that order | logcat + host log | ⬜ NOT TESTED |
| P7-10 | Confirm no JPEG/screenshot path exists anywhere | — | No such code in the repo | Grep for bitmap/screenshot capture | ⬜ NOT TESTED |

**Checkpoint 7:** Android screen appears in the browser. → P7-06 + P7-07 `PASS`. **This is the MVP.**

---

## Phase 8 — Reconnection and reliability

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P8-01 | Exponential backoff 1→2→4→8s with a cap | P4-06 | Bounded, no unbounded loop | Unit test over the delay sequence | ⬜ NOT TESTED |
| P8-02 | Session recovery after reconnect | P8-01, P2-06 | Returns to `CONNECTED`; stale session invalidated | Manual, toggle Wi-Fi | ⬜ NOT TESTED |
| P8-03 | Network-loss error message | P8-01 | "Network connection unavailable." | Manual, airplane mode | ⬜ NOT TESTED |
| P8-04 | Stale session reaping on the host | P2-13 | No phantom sessions after a hard kill | Host session count | ⬜ NOT TESTED |
| P8-05 | Lifecycle: rotation, lock, unlock, background | P6-06 | Behaviour documented and matches observation | Manual matrix | ⬜ NOT TESTED |
| P8-06 | Resource-leak check on repeated start/stop | P7-09 | 10 start/stop cycles leak nothing observable | Manual + logcat | ⬜ NOT TESTED |

**Checkpoint 8:** disconnect/reconnect works. → P8-02 `PASS`.

---

## Phase 9 — Performance and documentation

| ID | Task | Blocked by | Acceptance criterion | Verify | Status |
| --- | --- | --- | --- | --- | --- |
| P9-01 | FPS from `getStats()` | P7-06 | Matches `webrtc-internals` | Cross-check | ⬜ NOT TESTED |
| P9-02 | Resolution from the track settings | P7-06 | Matches the real stream | Cross-check | ⬜ NOT TESTED |
| P9-03 | Bitrate from inbound-rtp stats | P9-01 | Matches `webrtc-internals` | Cross-check | ⬜ NOT TESTED |
| P9-04 | Latency estimate, clearly labelled as an estimate | P9-01 | Derived from `currentDelay`/jitter, or shown unavailable | Cross-check | ⬜ NOT TESTED |
| P9-05 | Record measured performance against the 720p/24–30 FPS/2–4 Mbps target | P9-01 | Numbers recorded with device + network named | Test log | ⬜ NOT TESTED |
| P9-06 | Documentation matches implemented behaviour | P9-05 | No documented feature that does not exist | Read-through against code | ⬜ NOT TESTED |

---

## Host unit test suite (required minimum)

| ID | Test | Maps to |
| --- | --- | --- |
| T-01 | Session creation assigns id, token, timestamps, state | P2-03 |
| T-02 | Session expires and then rejects signaling | P2-06 |
| T-03 | Token validation accepts only the matching token | P2-04 |
| T-04 | Message validation rejects every malformed shape | P2-09 |
| T-05 | Device registration creates exactly one session | P2-12 |
| T-06 | Disconnect cleanup removes the session | P2-14 |
| T-07 | LAN address detection skips loopback/IPv6/down interfaces | P1-06 |
| T-08 | Oversized payload is rejected and the socket closed | P2-11 |
| T-09 | Heartbeat timeout reaps a silent connection | P2-13 |
| T-10 | Logs never contain a token value | P2-15 |

Run with `npm test` from `host/`.

---

## Manual test matrix

Every cell is recorded as `PASS` / `FAIL` / `NOT TESTED` with the device and browser named.

### Windows host

| Case | Chrome | Edge |
| --- | --- | --- |
| Windows 10 | ⬜ | ⬜ |
| Windows 11 | ⬜ | ⬜ |

### Network topology

| Case | Result |
| --- | --- |
| Windows Wi-Fi + Android Wi-Fi (same SSID) | ⬜ |
| Windows Ethernet + Android Wi-Fi (same router) | ⬜ |
| Temporary network interruption and recovery | ⬜ |
| AP client isolation enabled (expected: cannot connect) | ⬜ |

### Android behaviour

| Case | Result |
| --- | --- |
| Android 10 baseline | ⬜ |
| Android 14+ foreground-service path | ⬜ |
| Portrait capture | ⬜ |
| Landscape capture | ⬜ |
| Landscape → Portrait while streaming | ⬜ |
| Portrait → Landscape while streaming | ⬜ |
| Screen lock while streaming | ⬜ |
| Screen unlock while streaming | ⬜ |
| App backgrounded while streaming | ⬜ |
| Permission accepted | ⬜ |
| Permission denied | ⬜ |
| Stop capture from the app | ⬜ |
| Stop capture from the notification | ⬜ |
| Reconnect after Wi-Fi drop | ⬜ |
| 10× start/stop leak check | ⬜ |

---

## Deferred backlog (do not start until Phase 7 passes)

| ID | Item | Prerequisite gate |
| --- | --- | --- |
| X-01 | QR pairing | Protocol envelope already versioned (P2-02) |
| X-02 | Windows hotspot provider | `NetworkProvider` interface already exists (P1-05) |
| X-03 | Multi-device UI | Session store already multi-capable (P2-07) |
| X-04 | Audio capture | Phase 7 passing |
| X-05 | Remote control via Accessibility | Phase 7 passing; security review first |
| X-06 | Desktop packaging | Phase 7 passing |
