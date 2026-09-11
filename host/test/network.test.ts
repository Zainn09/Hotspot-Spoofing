import type os from 'node:os';

import { describe, expect, it } from 'vitest';

import {
  LocalNetworkProvider,
  inspectInterfaces,
  selectLanAddresses,
} from '../src/network/LocalNetworkProvider.js';

type Interfaces = ReturnType<typeof os.networkInterfaces>;

function iface(
  address: string,
  overrides: Partial<os.NetworkInterfaceInfo> = {},
): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: address.includes(':') ? 'IPv6' : 'IPv4',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: `${address}/24`,
    ...overrides,
  };
}

/** A realistic multi-adapter Windows machine. */
const REALISTIC: Interfaces = {
  'Ethernet': [iface('192.168.1.100')],
  'Wi-Fi': [iface('192.168.1.42')],
  'Loopback Pseudo-Interface 1': [iface('127.0.0.1', { internal: true }), iface('::1', { internal: true })],
  'vEthernet (WSL)': [iface('172.28.16.1')],
  'VMware Network Adapter VMnet8': [iface('192.168.137.1')],
  'Ethernet 2': [iface('fe80::1'), iface('169.254.12.34')],
};

describe('inspectInterfaces', () => {
  it('excludes loopback with a reason', () => {
    const loop = inspectInterfaces(REALISTIC).find((c) => c.address === '127.0.0.1');
    expect(loop?.usable).toBe(false);
    expect(loop?.reason).toMatch(/loopback/);
  });

  it('excludes IPv6 with a reason', () => {
    const v6 = inspectInterfaces(REALISTIC).find((c) => c.address === 'fe80::1');
    expect(v6?.usable).toBe(false);
    expect(v6?.reason).toMatch(/IPv6/);
  });

  it('excludes link-local addresses, which indicate DHCP failure', () => {
    const linkLocal = inspectInterfaces(REALISTIC).find((c) => c.address === '169.254.12.34');
    expect(linkLocal?.usable).toBe(false);
    expect(linkLocal?.reason).toMatch(/link-local/);
  });

  it('excludes virtual adapters the phone cannot reach', () => {
    const wsl = inspectInterfaces(REALISTIC).find((c) => c.address === '172.28.16.1');
    expect(wsl?.usable).toBe(false);
    expect(wsl?.reason).toMatch(/virtual/);

    const vmware = inspectInterfaces(REALISTIC).find((c) => c.address === '192.168.137.1');
    expect(vmware?.usable).toBe(false);
    expect(vmware?.virtual).toBe(true);
  });

  it('accepts real LAN IPv4 addresses with no reason', () => {
    const ethernet = inspectInterfaces(REALISTIC).find((c) => c.address === '192.168.1.100');
    expect(ethernet?.usable).toBe(true);
    expect(ethernet?.reason).toBeUndefined();
  });

  it('reports a reason for every unusable candidate', () => {
    for (const candidate of inspectInterfaces(REALISTIC)) {
      if (!candidate.usable) {
        expect(candidate.reason, `${candidate.iface}/${candidate.address}`).toBeTruthy();
      }
    }
  });
});

describe('selectLanAddresses', () => {
  it('returns only usable addresses', () => {
    const selected = selectLanAddresses(REALISTIC);
    expect(selected.map((c) => c.address).sort()).toEqual(['192.168.1.100', '192.168.1.42']);
  });

  it('returns nothing when every adapter is loopback or virtual', () => {
    const isolated: Interfaces = {
      'lo': [iface('127.0.0.1', { internal: true })],
      'docker0': [iface('172.17.0.1')],
    };
    expect(selectLanAddresses(isolated)).toEqual([]);
  });

  it('prefers the 192.168/16 home subnet on an otherwise equal tie', () => {
    const mixed: Interfaces = {
      'eth0': [iface('10.0.0.5')],
      'wlan0': [iface('192.168.1.5')],
    };
    expect(selectLanAddresses(mixed)[0]?.address).toBe('192.168.1.5');
  });

  it('honours a preferred interface even when another scores higher', () => {
    const selected = selectLanAddresses(REALISTIC, 'Ethernet');
    expect(selected).toHaveLength(1);
    expect(selected[0]?.address).toBe('192.168.1.100');
  });

  it('returns nothing for a preferred interface that has no usable address', () => {
    expect(selectLanAddresses(REALISTIC, 'vEthernet (WSL)')).toEqual([]);
  });

  it('recognises the whole 172.16-31 private block', () => {
    const ranges: Interfaces = {
      'a': [iface('172.16.0.1')],
      'b': [iface('172.31.255.1')],
    };
    expect(selectLanAddresses(ranges).every((c) => c.score > 0)).toBe(true);
  });

  it('does not treat 172.32 as private', () => {
    const pub: Interfaces = { 'a': [iface('172.32.0.1')] };
    const candidate = inspectInterfaces(pub)[0];
    expect(candidate?.usable).toBe(true);
    // Usable, but scored as non-private.
    expect(candidate?.score).toBe(100);
  });
});

describe('LocalNetworkProvider', () => {
  it('reports kind "local"', () => {
    const provider = new LocalNetworkProvider({ port: 3000, readInterfaces: () => REALISTIC });
    expect(provider.kind).toBe('local');
  });

  it('returns endpoints carrying the configured port', async () => {
    const provider = new LocalNetworkProvider({ port: 3000, readInterfaces: () => REALISTIC });
    const endpoints = await provider.getEndpoints();
    expect(endpoints).toHaveLength(2);
    expect(endpoints.every((e) => e.port === 3000)).toBe(true);
    expect(endpoints.every((e) => e.scope === 'lan')).toBe(true);
    expect(endpoints[0]).toMatchObject({ address: '192.168.1.100', iface: 'Ethernet' });
  });

  it('uses a pinned address without reading interfaces at all', async () => {
    let reads = 0;
    const provider = new LocalNetworkProvider({
      port: 3000,
      pinnedAddress: '10.9.9.9',
      readInterfaces: () => {
        reads += 1;
        return REALISTIC;
      },
    });
    const endpoints = await provider.getEndpoints();
    expect(endpoints).toEqual([
      { address: '10.9.9.9', port: 3000, iface: 'pinned', scope: 'lan' },
    ]);
    expect(reads).toBe(0);
  });

  it('detects addresses from the real machine without throwing', async () => {
    const provider = new LocalNetworkProvider({ port: 3000 });
    const endpoints = await provider.getEndpoints();
    expect(Array.isArray(endpoints)).toBe(true);
    for (const endpoint of endpoints) {
      expect(endpoint.address).not.toMatch(/^127\./);
      expect(endpoint.address).not.toContain(':');
    }
  });

  it('exposes every candidate for diagnostics', () => {
    const provider = new LocalNetworkProvider({ port: 3000, readInterfaces: () => REALISTIC });
    const candidates = provider.inspect();
    // All six interfaces reported, usable and unusable alike.
    expect(candidates.length).toBe(8);
    expect(candidates.filter((c) => c.usable)).toHaveLength(2);
  });
});
