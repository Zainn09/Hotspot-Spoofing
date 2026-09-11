# Architecture

**Companion documents:** [PLANNING.md](../PLANNING.md) · [protocol.md](protocol.md) · [decisions.md](decisions.md)
**Last updated:** 2026-09-11

---

## 1. The one rule

> **The Node.js host never carries a video frame.**

Everything else in this document follows from that. The server is a signaling and session layer. Media flows `Android → Browser` directly over WebRTC. If a future change causes Node.js to see video bytes, that is an architecture defect, not a feature.

---

## 2. Layer model

Seven layers, strictly ordered. Each depends only on the layer directly below it.

```
┌─────────────────────────────────────────────────────────────┐
│ 7. Viewer UI        <video>, metrics, aspect ratio          │  browser
├─────────────────────────────────────────────────────────────┤
│ 6. Media Capture    MediaProjection → VirtualDisplay        │  android
├─────────────────────────────────────────────────────────────┤
│ 5. WebRTC           peer connection, tracks, transport      │  both ends
├─────────────────────────────────────────────────────────────┤
│ 4. Signaling        SDP + ICE over WebSocket                │  all three
├─────────────────────────────────────────────────────────────┤
│ 3. Session Mgmt     identity, tokens, state machine         │  host
├─────────────────────────────────────────────────────────────┤
│ 2. Discovery/Pairing how the phone learns the host address  │  manual today
├─────────────────────────────────────────────────────────────┤
│ 1. Network          how bytes reach the other device        │  LAN today
└─────────────────────────────────────────────────────────────┘
```

**Why the ordering matters.** Layer 5 (WebRTC) has no idea whether layer 1 is a home router, an Ethernet switch, or a Windows-created hotspot. Layer 6 has no idea whether layer 5 negotiated H.264 or VP8. This is what makes the deferred features cheap:

| Future feature | Layer it changes | Layers unaffected |
| --- | --- | --- |
| Windows hotspot | 1 | 2–7 |
| QR pairing | 2 | 1, 3–7 |
| Multi-device | 3 (UI only) | 1–2, 4–7 |
| Audio | 6 | 1–5, 7 |
| Remote control | 4 (new message types) | 1–3, 5–7 |

---

## 3. Component inventory

### 3.1 Host (`host/src/`)

| Module | Responsibility | Depends on |
| --- | --- | --- |
| `server/http.ts` | Express app, static dashboard, `GET /health` | — |
| `server/bootstrap.ts` | Startup sequence, port binding, URL printing, shutdown | `network`, `signaling` |
| `network/NetworkProvider.ts` | **Interface.** `getEndpoints(): Promise<Endpoint[]>` | — |
| `network/LocalNetworkProvider.ts` | LAN IPv4 detection, filtering loopback/virtual/down | `NetworkProvider` |
| `signaling/WsServer.ts` | WebSocket upgrade, framing, payload limits | `sessions` |
| `signaling/router.ts` | Dispatch by message type; validation gate | `protocol`, `sessions` |
| `signaling/validators.ts` | Zod schemas, one per message type | `protocol` |
| `sessions/SessionManager.ts` | Create, lookup, expire, terminate, list | — |
| `sessions/Session.ts` | State machine, token check, timestamps | — |
| `utils/logger.ts` | Structured `[LEVEL]` output, secret scrubbing | — |
| `utils/ids.ts` | `crypto.randomBytes` id/token generation | — |
| `utils/errors.ts` | Error taxonomy with user-facing codes | — |

### 3.2 Web dashboard (`host/web/`)

Three files, no build step.

| File | Responsibility |
| --- | --- |
| `index.html` | Markup for the three states, `<video>`, metrics region, diagnostics |
| `app.js` | WebSocket client, `RTCPeerConnection`, `getStats()` polling, state rendering |
| `styles.css` | Layout, aspect-ratio containment, state visibility |

No React. Three visual states do not justify a framework, and dropping the build step removes a whole failure class from an MVP. Revisit only if the multi-device UI lands.

### 3.3 Android (`android/app/src/main/java/.../screenmirror/`)

| Package | Responsibility | Depends on |
| --- | --- | --- |
| `ui/` | `MainActivity`, host address input, status display | `session`, `signaling` |
| `signaling/` | OkHttp WebSocket client, message encode/decode, reconnect | `session` |
| `session/` | Device identity persistence, session state | — |
| `service/` | `MirroringService` — foreground service, `mediaProjection` type | `capture`, `webrtc` |
| `capture/` | `MediaProjectionManager` consent, `MediaProjection`, `VirtualDisplay` | — |
| `webrtc/` | `PeerConnectionFactory`, peer connection, video source/track, codec prefs | `capture` |

**The activity does not own the capture.** The service does. Backgrounding, rotating, or recreating the activity must not stop mirroring.

### 3.4 Shared (`shared/protocol/`)

Message schemas as the single source of truth. The host imports them directly; the Android side mirrors them as Kotlin data classes, with a test asserting the two sets agree. Raw message strings must not appear scattered through either codebase.

---

## 4. Data flow

### 4.1 Connection and registration

```
Android                                  Host                        Browser
   │                                       │                            │
   │── WS connect /ws ────────────────────►│                            │
   │── register {deviceId, deviceName} ───►│                            │
   │                                       │─ create session            │
   │◄── session_created {sessionId,token} ─│                            │
   │── session_accept {token} ────────────►│─ validate token            │
   │◄── session_accepted ──────────────────│                            │
   │                                       │── device_connected ───────►│
   │                                       │                            │─ render Connected
```

### 4.2 Negotiation and streaming

```
Android                                  Host                        Browser
   │                                       │                            │
   │◄──────────────── start_stream ────────│◄── user pressed Start ─────│
   │─ (permission dialog, FGS start) ─────►│                            │
   │── offer {sdp} ───────────────────────►│── offer ──────────────────►│
   │                                       │◄── answer {sdp} ───────────│
   │◄── answer ────────────────────────────│                            │
   │── ice_candidate ─────────────────────►│── ice_candidate ──────────►│
   │◄── ice_candidate ─────────────────────│◄── ice_candidate ──────────│
   │                                       │                            │
   │═══════════ SRTP video, direct, peer-to-peer ═══════════════════════►│
   │                                       │                            │─ <video> renders
   │── connection_state {streaming} ──────►│── state ──────────────────►│─ render Streaming
```

Note where the thick line is. The server relays the arrows above it and is absent from the line itself.

### 4.3 Teardown

Ordered, because out-of-order teardown is how leaks happen.

```
stop MediaProjection → stop video track → close peer connection → notify server → update UI
```

---

## 5. Session state machine

```
                 register
   WAITING ─────────────────► CONNECTED
                                  │ token validated
                                  ▼
                               PAIRING
                                  │ SDP exchanged
                                  ▼
                                READY
                                  │ start_stream + capture consent
                                  ▼
                             STREAMING
                                  │
              stop_stream ────────┼──────── socket closed
                    ▼             │              ▼
                 STOPPED          │        DISCONNECTED
                    │             │
                    │ renegotiate │
                    └────► PAIRING
                                  │
                            (any state)
                                  │ token expired / fatal error
                                  ▼
                            DISCONNECTED
```

Illegal transitions are rejected, not coerced. A `start_stream` arriving in `WAITING` is an error, not a state change.

**Legal transitions:**

| From | To |
| --- | --- |
| `WAITING` | `CONNECTED`, `DISCONNECTED` |
| `CONNECTED` | `PAIRING`, `DISCONNECTED` |
| `PAIRING` | `READY`, `DISCONNECTED` |
| `READY` | `STREAMING`, `DISCONNECTED` |
| `STREAMING` | `STOPPED`, `DISCONNECTED` |
| `STOPPED` | `PAIRING`, `DISCONNECTED` |
| `DISCONNECTED` | — (terminal) |

`STOPPED → PAIRING` exists so a user can stop and start again without re-entering the host address. `DISCONNECTED` is the only terminal state.

**Session shape:**

| Field | Source | Notes |
| --- | --- | --- |
| `sessionId` | `crypto.randomBytes` | Never sequential, never `session1` |
| `deviceId` | Android-generated, persisted | Non-predictable |
| `deviceName` | Android-provided | Displayed, not trusted for decisions |
| `token` | `crypto.randomBytes` | Temporary, session-scoped, never logged |
| `createdAt` | host clock | |
| `expiresAt` | `createdAt + TTL` | Enforced on every message |
| `state` | state machine | As above |

Tokens are validated on **every** signaling message. An expired or mismatched token terminates the session.

---

## 6. Networking abstraction

```typescript
interface NetworkProvider {
  /** Human-readable kind, for logging and diagnostics. */
  readonly kind: 'local' | 'hotspot';
  /** Addresses this host is reachable on right now. */
  getEndpoints(): Promise<Endpoint[]>;
  /** Optional: bring the network up. LAN does nothing. */
  start?(): Promise<void>;
  /** Optional: tear the network down. */
  stop?(): Promise<void>;
}

interface Endpoint {
  address: string;   // IPv4
  port: number;
  iface: string;     // interface name, for logging
  scope: 'loopback' | 'lan';
}
```

**MVP implements only `LocalNetworkProvider`.** `WindowsHotspotProvider` is a future addition that satisfies the same interface — signaling, WebRTC, and capture are untouched when it arrives.

### LAN address detection rules

| Rule | Reason |
| --- | --- |
| IPv4 only | The app targets LAN IPv4 |
| Exclude `127.0.0.0/8` | Loopback is unreachable from the phone |
| Exclude link-local `169.254.0.0/16` | Indicates DHCP failure |
| Exclude interfaces that are down | Not usable |
| Deprioritise virtual adapters (`vEthernet`, `VMware`, `VirtualBox`, `WSL`, `Hyper-V`) | The phone cannot reach them |
| Log **every** candidate with its interface name | Makes a wrong-IP diagnosis a one-line check |
| Allow an env-var override | Escape hatch for exotic multi-NIC machines |
| Never hardcode | The address is discovered at startup, always |

---

## 7. ICE strategy

**LAN MVP: no TURN server.** Candidates are `host` candidates on a shared L2/L3 segment; that is exactly the case WebRTC handles without relay infrastructure.

- ICE servers list is empty or contains no relay entries.
- Adding TURN requires evidence from a real failed test, not anticipation.
- The ICE configuration object is a single, swappable value — one edit to change it.

If a test shows `host` candidates fail on a given network, that finding goes in [troubleshooting.md](troubleshooting.md) **and** in the risk register before any relay is added.

---

## 8. Media pipeline

```
MediaProjection
      │  (Surface from WebRTC video source)
      ▼
VirtualDisplay                ← sized to target resolution, DPI-matched
      │
      ▼
WebRTC VideoSource            ← hardware accelerated where the device supports it
      │
      ▼
VideoTrack (isScreencast=true) ← tells the encoder the content is screen, not camera
      │
      ▼
RTCPeerConnection             ← H.264 preferred, VP8 fallback
      │
      ▼
Browser <video>               ← object-fit preserves aspect ratio
```

`isScreencast = true` matters: it hints the encoder toward screen-content characteristics (sharp edges, large static regions) rather than camera assumptions.

**Prohibited alternative:** `screenshot → JPEG → HTTP → browser`. Not implemented, and would be rejected in review. It is not a fallback, not a degraded mode, and not a debug path.

### Rotation

Screen dimensions change on rotation. The pipeline responds by reconfiguring the `VirtualDisplay` and video source to the new dimensions; the browser's `<video>` follows via `object-fit`. The image is never stretched to fill a container of the wrong shape.

---

## 9. Android foreground service

Android 14 (API 34) requires that a `mediaProjection`-typed foreground service be **running before** the projection is used. Getting the order wrong throws `SecurityException`. The required order:

```
1. user approves the capture dialog (ActivityResult with data)
2. start the foreground service with type mediaProjection
3. hand the projection to the service
4. service creates the VirtualDisplay and starts streaming
```

Manifest requirements:

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

<service
    android:name=".service.MirroringService"
    android:foregroundServiceType="mediaProjection"
    android:exported="false" />
```

`CAMERA` and `RECORD_AUDIO` are **not** declared. The MVP does not need them.

---

## 10. Failure and lifecycle model

| Event | Handling |
| --- | --- |
| Activity backgrounded | Service keeps capturing |
| Activity recreated (rotation) | Service untouched; UI re-reads state |
| Screen locked | Capture may be revoked by the OS on some builds — surfaced as a state change, documented as a limitation |
| Screen unlocked | Service resumes if the projection survived |
| User stops from the app | Full ordered teardown |
| User stops from the notification | Same teardown, triggered from the service |
| `MediaProjection.Callback.onStop()` | OS-initiated stop — clean up and notify the host |
| App terminated | Service stops; the host reaps the session on heartbeat timeout |
| Network loss | Exponential backoff reconnect; session recovered where practical |
| Host restart | All tokens invalidated; clients must re-register |

---

## 11. What deliberately does not exist

No database. No auth server. No cloud. No Docker. No Redis. No TURN. No dashboard framework. No media proxy. No screenshot fallback. No permanent shared secrets. No permission bypass. No firewall disabling.

The MVP is five things: **Android + WebRTC + WebSocket signaling + Node.js + a browser.** Everything on this list that is not one of those five things was removed on purpose.
