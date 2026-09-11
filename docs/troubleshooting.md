# Troubleshooting

**Companion documents:** [setup.md](setup.md) · [protocol.md](protocol.md) · [architecture.md](architecture.md)
**Last updated:** 2026-09-11

---

## 0. Diagnose in this order

Every failure in this system sits in exactly one of four layers. Working down the list means you never debug WebRTC when the problem is an IP address.

| Step | Question | Test |
| --- | --- | --- |
| 1 | Is the host running? | `curl http://localhost:3000/health` → `{"status":"ok"}` |
| 2 | Can the **phone** reach the host? | Open `http://<pc-ip>:3000` in the phone's browser |
| 3 | Does signaling work? | Host log shows `Device connected`, then `WebRTC negotiation started` |
| 4 | Does WebRTC connect? | `chrome://webrtc-internals` → `iceConnectionState: connected` |
| 5 | Is capture producing frames? | `webrtc-internals` → `framesSent` increasing on the outbound track |

Stop at the first step that fails. That is your layer.

**The single most useful test is step 2.** If the phone's browser can load the dashboard, networking and firewall are fine and the problem is in the app or WebRTC. If it cannot, nothing else matters yet.

---

## 1. Collecting evidence

**Host logs**

```bash
cd host
npm run dev
```

Expected healthy sequence:

```
[INFO] Server started
[INFO] LAN address detected: 192.168.1.100
[INFO] Waiting for Android device
[INFO] Device connected
[INFO] Session created
[INFO] WebRTC negotiation started
[INFO] WebRTC connected
[INFO] Streaming started
```

Where the sequence stops tells you the layer.

**Android logs**

```bash
adb logcat -s ScreenMirror
```

Healthy sequence:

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

**Browser ground truth**

Open `chrome://webrtc-internals` in a second tab. It shows the real peer connection state, ICE candidate pairs, negotiated codec, and per-track frame counters. **Trust it over the dashboard** — if the two disagree, the dashboard has a bug.

---

## 2. Android cannot connect to the host

### 2.1 Wrong address

The phone needs the PC's **LAN** address, never `localhost`. `localhost` on the phone means the phone.

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike "127.*" }
```

Use the address the server printed at startup.

### 2.2 Windows Firewall

The most common cause. Test whether the port is reachable at all — open `http://<pc-ip>:3000` from the phone's browser.

If it fails, add the rule (PowerShell as Administrator):

```powershell
New-NetFirewallRule -DisplayName "Screen Mirror Host (TCP 3000)" `
  -Direction Inbound -Protocol TCP -LocalPort 3000 `
  -Action Allow -Profile Private
```

Also confirm the network profile is **Private**, not **Public**: *Settings → Network & Internet → Wi-Fi → your network*. Public profiles apply a stricter inbound policy.

Third-party antivirus suites have their own firewall with separate rules.

### 2.3 Not on the same network

| Check | Why it matters |
| --- | --- |
| Phone on **Wi-Fi**, not mobile data | Mobile data is a different network entirely |
| Same **SSID** | `Home-2.4G` and `Home-5G` are separate networks |
| Not a **guest** SSID | Guest networks isolate clients by design |
| No **VPN** on the PC | A VPN reroutes the LAN subnet |
| No **AP/client isolation** | Router setting that blocks device-to-device traffic |

**AP client isolation** is the sneaky one: everything looks connected, the phone reaches the internet fine, but it cannot reach the PC. It is a router setting, usually under *Wireless → Advanced*. Disable it, or move to a different access point.

### 2.4 Host bound to the wrong interface

The server must bind `0.0.0.0`. If the startup log shows only `http://localhost:3000` and no LAN line, address detection found nothing usable — check the candidate list in the log for the interface you expected.

### 2.5 Multi-NIC machine

With Ethernet and Wi-Fi both active, use the address on the adapter the phone shares. The startup log lists every candidate with its interface name — pick from that list rather than guessing.

---

## 3. Browser cannot connect to the dashboard

| Cause | Fix |
| --- | --- |
| Used `https://` | Use `http://` — there is no TLS here |
| Server not running | `curl http://localhost:3000/health` |
| Stale tab holding a dead socket | Hard reload (`Ctrl+Shift+R`) |
| Wrong port | Default is `3000`; check the startup log |

---

## 4. WebRTC connects but no video

Signaling succeeded and ICE is connected, but the `<video>` element is black.

| Cause | How to confirm | Fix |
| --- | --- | --- |
| Autoplay blocked | Video element is paused | Click the page once; the viewer then starts playback |
| Unsupported codec | Diagnostics panel shows the negotiated codec | Switch codec preference to VP8 and retry |
| No frames being produced | `webrtc-internals` → outbound `framesSent` is 0 | Problem is on the Android side — see §5 |
| Frames sent but not received | `framesSent` rising, `framesReceived` at 0 | UDP media path blocked — check firewall and AP isolation |
| Track not added | SDP has no `m=video` | Client bug; capture never attached a track |

Note the difference between rows 3 and 4: one is a capture failure, the other a transport failure. `webrtc-internals` distinguishes them in one glance, and they have completely different fixes.

---

## 5. Screen capture permission fails

| Symptom | Cause | Fix |
| --- | --- | --- |
| Dialog appears, you tap Cancel | Normal denial | Press **Start Mirroring** again to retry |
| No dialog appears at all | Consent result not wired, or activity recreated | Check logcat for the permission result |
| Crash on Android 14+ with `SecurityException` | Foreground service started **after** the projection was used | Order matters — see [ADR-003](decisions.md) |
| Capture stops on screen lock | Some OEM builds revoke the projection | Unlock and start again; documented limitation |
| `ForegroundServiceStartNotAllowedException` | Service started while the app was backgrounded | Start mirroring with the app in the foreground |

The permission dialog is **never** bypassed. If it is not appearing, that is a bug to fix, not a flow to automate.

---

## 6. Wrong IP address

The printed address is not reachable from the phone.

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Format-Table IPAddress, InterfaceAlias
```

| If you see | Then |
| --- | --- |
| `169.254.x.x` | DHCP failed — reconnect to the network |
| `127.0.0.1` only | Loopback; unusable from the phone |
| Several `192.168.x.x` | Multiple adapters — use the one matching the phone's subnet |
| `vEthernet` / `WSL` / `VMware` addresses | Virtual adapters — ignore them |

Compare the phone's own address (*Settings → Wi-Fi → your network*) with the PC's. If the first three octets differ, they are on different subnets.

---

## 7. Device disconnects randomly

| Cause | Fix |
| --- | --- |
| Weak Wi-Fi | Move closer to the router; check signal strength |
| Battery optimisation killing the service | *Settings → Apps → Screen Mirror → Battery → Unrestricted* |
| Screen turning off | Some builds end capture; keep the screen on while mirroring |
| Router dropping idle clients | Heartbeat should prevent this; if it persists, check the router's client idle timeout |
| 2.4 GHz congestion | Switch to 5 GHz if both devices support it |

The app retries with exponential backoff (1 s, 2 s, 4 s, 8 s, capped). Transient drops should recover on their own; a session that never recovers is a different problem — check whether the host still holds the session.

---

## 8. Session and token errors

| Error code | Meaning | Fix |
| --- | --- | --- |
| `SESSION_EXPIRED` | Session outlived its TTL | Reconnect — the message says so |
| `TOKEN_INVALID` | Token mismatch | Reconnect; a host restart invalidates all tokens |
| `SESSION_NOT_FOUND` | Unknown session id | Reconnect |
| `NOT_REGISTERED` | Message sent before `register` | Client bug — registration must come first |
| `ILLEGAL_STATE` | Action not valid in the current state | Check the state shown in diagnostics |
| `PAYLOAD_TOO_LARGE` | Frame over 512 KiB | Client bug; SDP should not approach the limit |

A host restart invalidates every token by design. Reconnecting is the correct response, not an error to work around.

---

## 9. Build failures

### Host

| Symptom | Fix |
| --- | --- |
| `npm install` fails | Check network access to the npm registry; clear the cache with `npm cache clean --force` |
| TypeScript errors on build | Confirm you are on TypeScript 7.x per [setup.md](setup.md) |
| `EADDRINUSE` on port 3000 | Another process holds it — change the port or stop that process |

### Android

| Symptom | Fix |
| --- | --- |
| Cannot resolve `stream-webrtc-android:1.3.10` | See [ADR-002](decisions.md) for the fallback artifact. Do **not** substitute `org.webrtc:google-webrtc` — unmaintained since 2018 |
| `Could not determine java version` | Set JDK 17 in Project Structure |
| Gradle version mismatch | Let the wrapper handle it — do not install Gradle separately |
| `compileSdk` warning | Confirm SDK Platform API 36 is installed |
| Build works, install fails | `adb devices` — device must show `device`, not `unauthorized` |

---

## 10. Performance problems

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Low FPS | Wi-Fi congestion, or the device cannot encode fast enough | Drop to 480p, or 15 fps |
| Blurry image | Bitrate too low for the content | Raise toward 4 Mbps |
| Stutter | Packet loss on Wi-Fi | Move closer to the router; avoid 2.4 GHz congestion |
| Growing latency | Encoder falling behind | Lower resolution or FPS |
| High CPU on the phone | Software encoding | Confirm hardware acceleration is active in the logs |

Compare the dashboard against `chrome://webrtc-internals`. If they disagree, the dashboard is wrong — the browser's own stats are authoritative.

Realistic expectations: 720p at 24–30 fps and 2–4 Mbps on a decent LAN. There is no fixed latency promise; it depends on the phone, the Wi-Fi, the codec, and the browser.

---

## 11. When to file a bug

Include:

1. The **host log** from startup to failure.
2. The output of `adb logcat -s ScreenMirror`.
3. A screenshot of `chrome://webrtc-internals` for the peer connection.
4. Windows version, browser and version, Android version, phone model.
5. Network topology: Wi-Fi + Wi-Fi, or Ethernet + Wi-Fi.
6. Which step in §0 failed.

**Never include a session token.** Session ids are safe to share; tokens are credentials.
