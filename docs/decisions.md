# Architecture Decision Records

**Companion documents:** [architecture.md](architecture.md) · [../PLANNING.md](../PLANNING.md)
**Last updated:** 2026-09-11

Each record states the decision, the alternatives rejected, and what would make us revisit it. Decisions are recorded here so that a later contributor does not silently undo one by following a stale tutorial.

---

## ADR-001 — Express 5 over Fastify for the host HTTP layer

**Status:** Accepted · 2026-09-11

### Decision

Use **Express 5.2.1** for the HTTP server.

### Context

The brief permits Express or Fastify. The server's HTTP surface is: one static dashboard, one JSON health endpoint, and a WebSocket upgrade on the same port.

### Alternatives considered

| Option | Rejected because |
| --- | --- |
| **Fastify** | Its advantage is request throughput. This server handles a handful of requests and one long-lived WebSocket; throughput is irrelevant, and the schema/serialization layer is machinery we would not use. |
| Raw `node:http` | Saves one dependency but means hand-rolling static file serving, MIME types, and path safety. A poor trade for an MVP. |
| NestJS / Koa + framework | Vastly more structure than three routes need. |

### Consequences

One fewer concept to learn, a router most contributors already know, and no framework-specific WebSocket integration to debug. The WebSocket server (`ws`) attaches to the same HTTP server instance, which both frameworks support equally.

### Revisit if

The HTTP surface grows beyond a handful of routes, or request throughput ever becomes measurable. Neither is expected.

---

## ADR-002 — `stream-webrtc-android` over `google-webrtc`

**Status:** Accepted · 2026-09-11 · **highest-risk decision in the project**

### Decision

Use **`io.getstream:stream-webrtc-android:1.3.10`**.

### Context

The brief is explicit: inspect currently maintained options, do not copy old tutorials, and do not use `org.webrtc:google-webrtc`. Android WebRTC is the layer most likely to cause implementation trouble, so it gets the most scrutiny.

### Options evaluated

| Library | Status | Verdict |
| --- | --- | --- |
| `org.webrtc:google-webrtc` | **Dead since 2018.** Unmaintained, and effectively unresolvable since JCenter shut down. | **Rejected outright.** Any tutorial recommending it is stale. |
| `io.getstream:stream-webrtc-android` 1.3.10 | Active. Tracks upstream WebRTC closely, Kotlin-first, plain `org.webrtc` package, permissive licence. | **Selected.** |
| `io.github.webrtc-sdk:android` | Active, with a more recent release cadence. Ships an `android-prefixed` variant for namespace isolation. | **Documented fallback.** |
| LiveKit / Daily / Agora / 100ms SDKs | Active, but high-level room abstractions with managed infrastructure. | Rejected — we need direct `PeerConnection` control and no third-party service. |
| Build libwebrtc from source | Full control. | Rejected — a multi-hour Linux-only build with 100 GB+ of disk, for zero MVP benefit. |

### Why `stream-webrtc-android`

1. It exposes the canonical `org.webrtc` API, so the browser side needs nothing special and knowledge transfers directly.
2. It is prebuilt for all major ABIs — no NDK work.
3. Permissive licence, no commercial strings.
4. It gives per-frame and per-track control, which a managed SDK would abstract away.

### Verification caveat

npm versions in this project were read directly from `registry.npmjs.org`. **`repo1.maven.org` was unreachable from the development sandbox**, so Android artifact versions were confirmed via Maven Repository and vendor release listings on 2026-09-11. The Gradle build is the final authority.

### Failure procedure

If `1.3.10` fails to resolve, or lacks a codec or ABI the target device needs:

1. Record the exact Gradle or runtime error.
2. Switch to `io.github.webrtc-sdk:android` at its current version.
3. Re-check imports — the `android-prefixed` variant changes the package name.
4. Rebuild and retest.

**Under no circumstances fall back to `org.webrtc:google-webrtc.** A version that does not resolve is a version problem; an unmaintained library is a security and compatibility problem that does not get better with time.

### Revisit if

The selected fork stops tracking upstream, or a device class we must support is missing an ABI.

---

## ADR-003 — Start the foreground service before using the projection

**Status:** Accepted · 2026-09-11

### Decision

On Android 14 (API 34) and newer, the `mediaProjection`-typed foreground service must be **running before** the `MediaProjection` is used. The order is fixed:

```
1. user approves the capture dialog
2. start the foreground service (type = mediaProjection)
3. hand the projection to the service
4. service creates the VirtualDisplay and begins streaming
```

### Context

Android 14 enforces this ordering and throws `SecurityException` when the projection is used before a compliant foreground service is active. Android 15 and 16 kept and extended the constraint. This is the single most common way an Android screen-capture implementation fails on current devices, and it fails only at runtime, on a recent OS, which makes it easy to miss in development.

### Consequences

- The manifest must declare `android:foregroundServiceType="mediaProjection"`.
- Both `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_MEDIA_PROJECTION` permissions are required.
- The activity cannot hold the projection and stream from itself; the service owns capture. This is also what makes mirroring survive backgrounding and rotation.
- `POST_NOTIFICATIONS` is requested at runtime on Android 13+, because the foreground-service notification is mandatory.

### Revisit if

Never — this is a platform requirement, not a preference.

---

## ADR-004 — AGP 8.13.x rather than 9.3.0

**Status:** Accepted · 2026-09-11

### Decision

Pin **Android Gradle Plugin 8.13.x** with Gradle 8.13+ and JDK 17.

### Context

AGP 9.3.0 (July 2026) is the newest release. AGP 9.x requires Gradle 9.5+ and is a major-version toolchain change.

### Reasoning

For a first build of a new project, the priority is a toolchain that compiles, not the newest one available. AGP 8.13.x is the newest line in the 8.x series — current, supported, Kotlin 2.3+ compatible, and without the migration surface of a major version bump. Every AGP under consideration requires JDK 17, so the JDK pin is the same either way.

Upgrading to 9.x is a deliberate, separate task with its own verification — not something to absorb into the first build.

### Consequences

`compileSdk` 36, `minSdk` 29, Kotlin 2.4.x. Gradle is provided by the wrapper, so no separate Gradle install is needed and the version cannot drift.

### Revisit if

AGP 9.x becomes necessary for a platform API, or 8.13.x reaches end of support.

---

## ADR-005 — No TURN server

**Status:** Accepted · 2026-09-11

### Decision

Ship **no TURN server**. ICE is configured for `host` candidates on a shared LAN.

### Context

Both endpoints are on the same local network segment. That is precisely the topology WebRTC traverses without relay infrastructure.

### Reasoning

TURN adds a server to run, credentials to manage, and bandwidth to pay for, to solve a problem that does not exist on a LAN. The brief is explicit that TURN is added only if testing demonstrates the need.

### Consequences

The ICE configuration is a single swappable object, so adding a relay later is one edit. A session that only connects via `typ relay` candidates is treated as **evidence of an unusual network** and gets recorded in [troubleshooting.md](troubleshooting.md) and the risk register before any relay is considered.

### Revisit if

A reproducible LAN test fails ICE connectivity, or support for cross-network mirroring is ever added — at which point this is no longer a LAN MVP.

---

## ADR-006 — Vanilla JS dashboard, no React

**Status:** Accepted · 2026-09-11

### Decision

The dashboard is **`index.html` + `app.js` + `styles.css`**, served as static files with no build step.

### Context

The brief allows a framework but prefers simplicity if it reduces complexity.

### Reasoning

The dashboard has three visual states: *waiting*, *connected*, *streaming*. That is three DOM regions toggled by a state variable. A framework would add a build step, a dependency tree, and a compile-failure mode, to manage three booleans.

Removing the build step also means the dashboard cannot fail to compile — one entire failure class disappears from an MVP whose risk is already concentrated in WebRTC and MediaProjection.

### Consequences

State rendering is manual DOM manipulation, which is fine at this size and would become painful at ten times the size. No component model, no state library, no hot reload.

### Revisit if

The multi-device UI (roadmap stage 3) lands. Multiple concurrent sessions with per-session metrics is where a component model starts paying for itself — and not before.

---

## ADR-007 — Add a `session_accept` round trip

**Status:** Accepted · 2026-09-11

### Decision

Add one message type beyond the brief's list: **`session_accept`** (client → host), carrying the token back for validation before the session becomes usable.

### Context

The brief lists `register`, `session_created`, and `session_accepted`. As written, the host issues a token in `session_created` and immediately confirms with `session_accepted` — the client never proves it holds the token.

### Reasoning

A token that is issued but never validated buys nothing. Expiry checks, replay rejection, and "invalid after termination" all require the client to present the token at least once. `session_accept` is that presentation. It costs one round trip on a LAN — sub-millisecond — and it is what makes §5 of [protocol.md](protocol.md) enforceable.

### Consequences

One extra message type and one extra state transition (`CONNECTED` requires `session_accept` before `PAIRING`). The token is still never logged and never echoed back to the browser.

### Revisit if

Never. Removing it would make token validation unenforceable.

---

## ADR-008 — No screenshot/JPEG fallback, anywhere

**Status:** Accepted · 2026-09-11

### Decision

The pipeline is `MediaProjection → VirtualDisplay → WebRTC video track → browser`. **There is no JPEG fallback, no degraded screenshot mode, and no debug screenshot path.**

### Context

When WebRTC is hard to get working, screenshot-to-JPEG-over-HTTP is the tempting shortcut: it is easy, it "works", and it produces something on screen.

### Reasoning

It is also not the product. It would mask the exact failure the MVP exists to surface, produce unusable latency and quality, and leave a plausible-looking demo hiding a broken core. The brief prohibits it, and so does this record.

### Consequences

If WebRTC does not work, the feature does not work. That is the correct and honest outcome, and it is what makes a working pipeline meaningful when it arrives.

### Revisit if

Never.
