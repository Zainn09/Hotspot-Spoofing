import os from 'node:os';

import type { Endpoint, NetworkProvider } from './NetworkProvider.js';

/**
 * LAN address detection.
 *
 * Rules, in order (docs/architecture.md §6):
 *   1. IPv4 only — the app targets LAN IPv4.
 *   2. Exclude 127.0.0.0/8 — loopback is unreachable from the phone.
 *   3. Exclude link-local 169.254.0.0/16 — it means DHCP failed.
 *   4. Exclude interfaces flagged internal/down.
 *   5. Deprioritise virtual adapters the phone cannot reach.
 *   6. Report every candidate with its reason, so a wrong-IP diagnosis is a
 *      one-line check rather than a guessing game.
 *
 * Nothing is hardcoded: the address is discovered at startup, every time.
 */

/** Substring matches (case-insensitive) marking an adapter as virtual. */
const VIRTUAL_ADAPTER_PATTERNS: readonly string[] = [
  'vethernet',
  'vmware',
  'virtualbox',
  'vboxnet',
  'wsl',
  'hyper-v',
  'docker',
  'br-',
  'virbr',
  'utun',
  'tun',
  'tap',
  'loopback',
  'pseudo',
];

export interface InterfaceCandidate {
  iface: string;
  address: string;
  family: 'IPv4' | 'IPv6';
  /** True when this address can be used by a device on the LAN. */
  usable: boolean;
  /** Why an unusable candidate was excluded. Absent when usable. */
  reason?: string;
  /** True when the adapter looks virtual. */
  virtual: boolean;
  /** Higher sorts first among usable candidates. */
  score: number;
}

type NetworkInterfaces = ReturnType<typeof os.networkInterfaces>;

function isVirtualAdapter(name: string): boolean {
  const lower = name.toLowerCase();
  return VIRTUAL_ADAPTER_PATTERNS.some((pattern) => lower.includes(pattern));
}

function isLoopback(address: string): boolean {
  return address.startsWith('127.');
}

/** 169.254.0.0/16 — assigned when DHCP fails. Not a usable LAN address. */
function isLinkLocal(address: string): boolean {
  return address.startsWith('169.254.');
}

function isPrivateRange(address: string): boolean {
  if (address.startsWith('10.')) return true;
  if (address.startsWith('192.168.')) return true;
  const match = /^172\.(\d{1,3})\./.exec(address);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function scoreCandidate(address: string, virtual: boolean): number {
  let score = 0;
  if (!virtual) score += 100;
  if (isPrivateRange(address)) score += 50;
  // 192.168/16 is the most common home-router subnet, so prefer it on ties.
  if (address.startsWith('192.168.')) score += 10;
  return score;
}

/**
 * Inspect every interface and explain each decision.
 *
 * Pure over its input, which is what makes it unit-testable without touching
 * the machine it runs on.
 */
export function inspectInterfaces(interfaces: NetworkInterfaces): InterfaceCandidate[] {
  const candidates: InterfaceCandidate[] = [];

  for (const [iface, infos] of Object.entries(interfaces)) {
    if (!infos) continue;

    for (const info of infos) {
      const virtual = isVirtualAdapter(iface);
      const family: 'IPv4' | 'IPv6' = info.family === 'IPv6' ? 'IPv6' : 'IPv4';

      let reason: string | undefined;
      if (family === 'IPv6') {
        reason = 'IPv6 is not used on the LAN path';
      } else if (info.internal || isLoopback(info.address)) {
        reason = 'loopback is unreachable from other devices';
      } else if (isLinkLocal(info.address)) {
        reason = 'link-local address indicates DHCP failure';
      } else if (virtual) {
        reason = 'virtual adapter is unreachable from a phone';
      }

      candidates.push({
        iface,
        address: info.address,
        family,
        usable: reason === undefined,
        ...(reason === undefined ? {} : { reason }),
        virtual,
        score: reason === undefined ? scoreCandidate(info.address, virtual) : -1,
      });
    }
  }

  return candidates;
}

/**
 * Return usable LAN IPv4 addresses, best candidate first.
 *
 * @param preferredInterface When set, only this interface is considered. Used
 *   by the `SCREEN_MIRROR_INTERFACE` escape hatch for multi-NIC machines.
 */
export function selectLanAddresses(
  interfaces: NetworkInterfaces,
  preferredInterface?: string,
): InterfaceCandidate[] {
  const filtered = preferredInterface
    ? inspectInterfaces(interfaces).filter((c) => c.iface === preferredInterface)
    : inspectInterfaces(interfaces);

  return filtered
    .filter((candidate) => candidate.usable)
    .sort((a, b) => b.score - a.score || a.iface.localeCompare(b.iface));
}

export interface LocalNetworkProviderOptions {
  port: number;
  /** Pin to one interface. Overrides automatic selection. */
  preferredInterface?: string;
  /** Pin to one address. Overrides detection entirely. */
  pinnedAddress?: string;
  /** Injected for tests. Defaults to `os.networkInterfaces()`. */
  readInterfaces?: () => NetworkInterfaces;
}

/**
 * The only {@link NetworkProvider} in the MVP.
 *
 * Represents "the devices are already on the same network". A future hotspot
 * provider would additionally implement `start()` and `stop()`.
 */
export class LocalNetworkProvider implements NetworkProvider {
  readonly kind = 'local' as const;

  readonly #port: number;
  readonly #preferredInterface?: string;
  readonly #pinnedAddress?: string;
  readonly #readInterfaces: () => NetworkInterfaces;

  constructor(options: LocalNetworkProviderOptions) {
    this.#port = options.port;
    this.#preferredInterface = options.preferredInterface;
    this.#pinnedAddress = options.pinnedAddress;
    this.#readInterfaces = options.readInterfaces ?? (() => os.networkInterfaces());
  }

  async getEndpoints(): Promise<Endpoint[]> {
    if (this.#pinnedAddress) {
      return [
        {
          address: this.#pinnedAddress,
          port: this.#port,
          iface: 'pinned',
          scope: 'lan',
        },
      ];
    }

    return selectLanAddresses(this.#readInterfaces(), this.#preferredInterface).map(
      (candidate): Endpoint => ({
        address: candidate.address,
        port: this.#port,
        iface: candidate.iface,
        scope: 'lan',
      }),
    );
  }

  /** Exposed so startup logging can list every candidate and its reason. */
  inspect(): InterfaceCandidate[] {
    return inspectInterfaces(this.#readInterfaces());
  }
}
