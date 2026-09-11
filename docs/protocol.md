# Signaling Protocol

**Companion documents:** [architecture.md](architecture.md) · [PLANNING.md](../PLANNING.md)
**Last updated:** 2026-09-11

---

## 1. Purpose

One specification for every message that crosses the WebSocket. Both the Node.js host and the Android client are generated from or validated against this document. **No raw message-type string may be hardcoded outside the shared protocol module.**

---

## 2. Transport

| Property | Value |
| --- | --- |
| Protocol | WebSocket (`ws://`) |
| Path | `/ws` |
| Port | Same as HTTP (default `3000`) |
| Encoding | UTF-8 JSON, one message per frame |
| Max frame | 512 KiB — SDP is the largest legitimate payload |
| TLS | **None.** LAN only. This protocol must never be exposed to the internet. |

---

## 3. Envelope

Every message carries these fields. Everything else is type-specific.

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "offer",
  "sessionId": "0f3a…",
  "id": "m_7c1d…"
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | Yes | Schema version. Currently `1`. |
| `protocol` | Yes | Literal `"screen-mirror"`. Rejects anything else on the socket. |
| `type` | Yes | Message type. See §4. |
| `sessionId` | After registration | Omit on `register`, `ping`, `pong`, `error`, and on `connection_state` when there is no active session. |
| `id` | No | Client-generated message id, for correlating errors. |

**`version` and `protocol` exist now, not later.** They are what lets QR pairing (roadmap stage 1) arrive without a breaking change.

---

## 4. Message types

### Direction legend

`A → H` Android to host · `H → A` host to Android · `H → B` host to browser · `B → H` browser to host

---

### `register` — A → H

First message from a device. Everything before it is rejected.

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "register",
  "deviceId": "9b41c2e8-77aa-4f10-9c33-1d2e5a8b0f44",
  "deviceName": "Pixel 8",
  "platform": "android",
  "capabilities": { "codecs": ["H264", "VP8"], "maxWidth": 1080, "maxHeight": 2400 }
}
```

| Field | Validation |
| --- | --- |
| `deviceId` | Non-empty string, ≤ 128 chars. Must not be predictable. **Not trusted for identity** — the host binds identity to the socket, not to the string. |
| `deviceName` | ≤ 128 chars, control characters stripped. Display only. |
| `platform` | Must be exactly `"android"` in the MVP. |
| `capabilities` | Optional; informational. |

A second `register` on the same socket is an error. A `register` for an already-connected `deviceId` supersedes the older session and terminates it — it does not create a duplicate.

---

### `session_created` — H → A

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "session_created",
  "sessionId": "a7f3e91b4c2d4e6f8a0b1c2d3e4f5a6b",
  "token": "3d9c…64-hex…",
  "expiresAt": 1789000000000,
  "serverTime": 1788996400000
}
```

`token` is issued once, is session-scoped, and is **never logged**. `serverTime` lets the client reason about expiry without trusting its own clock.

---

### `session_accept` — A → H

The device proves it holds the token.

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "session_accept",
  "sessionId": "a7f3e91b…",
  "token": "3d9c…"
}
```

> **Addition to the original message list.** The brief lists `session_created` and `session_accepted` but no client-side confirmation between them. Without a round trip, a token is issued and never proven, which makes expiry and replay checks meaningless. `session_accept` closes that gap. It is the only message type added beyond the brief's list.

Wrong or expired token → `error` with code `TOKEN_INVALID` / `SESSION_EXPIRED`, then the socket closes.

---

### `session_accepted` — H → A, H → B

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "session_accepted",
  "sessionId": "a7f3e91b…",
  "device": { "deviceId": "9b41c2e8…", "deviceName": "Pixel 8", "platform": "android" },
  "state": "CONNECTED"
}
```

**The token is never echoed back.** The browser receives the device metadata and the state, nothing secret.

---

### `offer` — A → H → B

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "offer",
  "sessionId": "a7f3e91b…",
  "sdp": "v=0\r\no=- 46117…\r\n…"
}
```

| Field | Validation |
| --- | --- |
| `sdp` | Non-empty string, ≤ 64 KiB. Opaque to the host — **relayed byte-for-byte, never parsed or rewritten.** |

The Android side is the offerer because it is the sender.

---

### `answer` — B → H → A

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "answer",
  "sessionId": "a7f3e91b…",
  "sdp": "v=0\r\no=- 89123…\r\n…"
}
```

Same validation as `offer`. Also relayed unmodified.

---

### `ice_candidate` — bidirectional

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "ice_candidate",
  "sessionId": "a7f3e91b…",
  "candidate": {
    "candidate": "candidate:1 1 udp 2122260223 192.168.1.42 51234 typ host",
    "sdpMid": "0",
    "sdpMLineIndex": 0
  }
}
```

`candidate` may be `null`, which signals end-of-candidates. Trickle ICE: candidates are sent as they are gathered, not batched.

On a LAN, `typ host` candidates are expected to be sufficient. A session that needs `typ relay` is evidence the network is unusual — record it before considering a TURN server.

---

### `start_stream` — B → H → A

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "start_stream",
  "sessionId": "a7f3e91b…",
  "options": { "width": 720, "height": 1280, "fps": 30, "bitrateKbps": 3000, "codec": "H264" }
}
```

`options` is optional; the device applies its defaults and reports what it actually used. **The browser requests, the device decides** — it knows its own hardware.

The device must obtain the user's screen-capture consent **before** any frame is produced. `start_stream` triggers the permission dialog; it never bypasses it.

---

### `stop_stream` — A → H → B, or B → H → A

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "stop_stream",
  "sessionId": "a7f3e91b…",
  "reason": "user_stopped"
}
```

| `reason` | Meaning |
| --- | --- |
| `user_stopped` | User pressed Stop |
| `permission_denied` | Capture consent refused |
| `projection_ended` | OS revoked the projection |
| `error` | Fatal capture or transport failure |

Teardown order on receipt: `MediaProjection → video track → peer connection → notify server → update UI`.

---

### `connection_state` — A → H → B, H → A

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "connection_state",
  "sessionId": "a7f3e91b…",
  "state": "STREAMING",
  "peerState": "connected",
  "iceState": "connected",
  "media": { "width": 720, "height": 1280, "fps": 30, "codec": "H264", "bitrateKbps": 3100 }
}
```

`state` is a session state: `WAITING | CONNECTED | PAIRING | READY | STREAMING | DISCONNECTED | STOPPED`.

`sessionId` may be absent, which means *no active session*. The host sends it that way when the last device disconnects, rather than inventing a placeholder id.
`peerState` and `iceState` are the raw `RTCPeerConnection` values — reported as they are, never smoothed or invented.

`media` is present only when measured. Absent means unknown; the UI must render *unavailable*, not a guess.

---

### `error` — H → A, H → B

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "type": "error",
  "sessionId": "a7f3e91b…",
  "code": "SESSION_EXPIRED",
  "message": "This session has expired. Reconnect to the host.",
  "fatal": true
}
```

| `code` | Cause | Fatal | User-facing message |
| --- | --- | --- | --- |
| `BAD_MESSAGE` | Malformed JSON or failed schema validation | No | *Received an invalid message.* |
| `UNKNOWN_TYPE` | Unrecognised `type` | No | *Unknown message type.* |
| `NOT_REGISTERED` | Message before `register` | Yes | *Connect to the host first.* |
| `SESSION_NOT_FOUND` | Unknown `sessionId` | Yes | *This session no longer exists.* |
| `SESSION_EXPIRED` | Past `expiresAt` | Yes | *This session has expired. Reconnect to the host.* |
| `TOKEN_INVALID` | Token mismatch | Yes | *Authentication failed. Reconnect to the host.* |
| `ILLEGAL_STATE` | Transition not allowed from the current state | No | *That action is not available right now.* |
| `PAYLOAD_TOO_LARGE` | Frame over the limit | Yes | *Message too large.* |
| `HOST_UNREACHABLE` | Client cannot reach the host | Yes | *Unable to connect to host. Check that both devices are connected to the same network.* |
| `PERMISSION_DENIED` | Capture consent refused | No | *Screen capture permission was denied.* |
| `NO_NETWORK` | Client connectivity lost | No | *Network connection unavailable.* |
| `WEBRTC_FAILED` | Peer connection failed | No | *Unable to establish video connection. Retrying…* |

**Rules:** users get sentences, logs get detail. A stack trace is never placed in `message`. A token is never placed in `message` or logged.

---

### `ping` / `pong` — both directions

```json
{ "version": 1, "protocol": "screen-mirror", "type": "ping", "t": 1788996400000 }
{ "version": 1, "protocol": "screen-mirror", "type": "pong", "t": 1788996400000 }
```

| Parameter | Value |
| --- | --- |
| Interval | 10 s |
| Timeout | 3 missed (≈ 30 s) |
| On timeout | Socket closed, session terminated, resources released |

`t` is echoed unchanged, which makes the round-trip a real measurement rather than an assertion.

---

## 5. Validation policy

The host trusts nothing. Every inbound frame passes, in order:

| # | Check | On failure |
| --- | --- | --- |
| 1 | Frame size ≤ 512 KiB | Close `1009`, `PAYLOAD_TOO_LARGE` |
| 2 | Parses as JSON | `BAD_MESSAGE` |
| 3 | Is an object, not an array or scalar | `BAD_MESSAGE` |
| 4 | `version === 1` | `BAD_MESSAGE` |
| 5 | `protocol === "screen-mirror"` | `BAD_MESSAGE` |
| 6 | `type` is known | `UNKNOWN_TYPE` |
| 7 | Body matches that type's schema | `BAD_MESSAGE` with the field list |
| 8 | Socket is registered (except `register`, `ping`, `pong`) | `NOT_REGISTERED` |
| 9 | `sessionId` exists and matches the socket | `SESSION_NOT_FOUND` |
| 10 | Session not expired | `SESSION_EXPIRED` |
| 11 | Token matches, where required | `TOKEN_INVALID` |
| 12 | Transition legal from the current state | `ILLEGAL_STATE` |

**The server must survive all twelve failures.** No malformed input may crash it, leak a socket, or leave an orphaned session. Each case is covered by a unit test.

---

## 6. Ordering and edge cases

| Situation | Behaviour |
| --- | --- |
| Message before `register` | `NOT_REGISTERED`, socket closed |
| Duplicate `register` on one socket | `ILLEGAL_STATE` |
| `register` for an already-connected device | Old session terminated, new one created |
| `offer` before `session_accept` | `ILLEGAL_STATE` |
| `answer` with no pending `offer` | `ILLEGAL_STATE` |
| `ice_candidate` after `stop_stream` | Ignored, logged at debug |
| `start_stream` while already streaming | Idempotent; reports current state |
| Message after `stop_stream` | `SESSION_NOT_FOUND` |
| Socket closed mid-negotiation | Session terminated, peers notified |

---

## 7. Versioning

| Rule | Reason |
| --- | --- |
| `version` is checked before anything else | Cheap, early rejection |
| Adding an **optional** field is not a version bump | Backwards compatible |
| Removing or retyping a field is a version bump | Breaking |
| Adding a message type is not a version bump | Unknown types already produce `UNKNOWN_TYPE` |
| Both ends log their protocol version at connect | Mismatch is diagnosable in one line |

---

## 8. Reserved for QR pairing (not implemented)

The envelope already carries everything a QR code needs to convey. Roadmap stage 1 renders this as a QR and the scanner populates the connection form:

```json
{
  "version": 1,
  "protocol": "screen-mirror",
  "host": "192.168.1.100",
  "port": 3000,
  "session": "a7f3e91b…",
  "token": "3d9c…"
}
```

QR is a transport for values this protocol already defines. It must never become something the connection depends on — manual entry has to keep working.
