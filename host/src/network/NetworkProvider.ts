/**
 * Network abstraction.
 *
 * Layer 1 of the stack in docs/architecture.md. The MVP implements only
 * {@link LocalNetworkProvider}; a future `WindowsHotspotProvider` satisfies the
 * same interface so that signaling, WebRTC and capture need no changes when
 * the way devices reach each other changes.
 */

export type EndpointScope = 'loopback' | 'lan';

export interface Endpoint {
  /** IPv4 address. */
  address: string;
  port: number;
  /** Interface name, retained so a wrong-address diagnosis is one line. */
  iface: string;
  scope: EndpointScope;
}

export interface NetworkProvider {
  /** Human-readable kind, for logging and diagnostics. */
  readonly kind: 'local' | 'hotspot';

  /** Addresses this host is reachable on right now. */
  getEndpoints(): Promise<Endpoint[]>;

  /** Optional: bring the network up. The LAN provider does nothing. */
  start?(): Promise<void>;

  /** Optional: tear the network down. */
  stop?(): Promise<void>;
}
