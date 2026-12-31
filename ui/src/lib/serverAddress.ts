/**
 * Helpers for the "Agent server address" shown in the pair-device dialog.
 *
 * The desktop agent only speaks plain HTTP, and a loopback address (localhost,
 * 127.0.0.1, ::1) is only reachable from the server machine itself. When the
 * browser page is loaded over HTTPS or from loopback we therefore warn the
 * admin and let them edit the address that is baked into the pairing command.
 */

export interface OriginHint {
  needsChange: boolean;
  reason: 'https' | 'loopback' | null;
}

export const AGENT_ADDRESS_EXAMPLE = 'http://moamalserver.local:8790';

/** True for hostnames that only resolve to the local machine. */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1';
}

/** Decide whether the current page origin is a poor default for the agent. */
export function getOriginHint(protocol: string, hostname: string): OriginHint {
  if (protocol.trim().toLowerCase() === 'https:') {
    return { needsChange: true, reason: 'https' };
  }
  if (isLoopbackHostname(hostname)) {
    return { needsChange: true, reason: 'loopback' };
  }
  return { needsChange: false, reason: null };
}

/** Clear, actionable warning for HTTPS pages and loopback hosts. */
export function agentAddressWarning(hint: OriginHint): string | null {
  switch (hint.reason) {
    case 'https':
      return `This page is served over HTTPS, but the Grace agent only connects over plain HTTP. Enter the server's LAN or internal http:// address (for example ${AGENT_ADDRESS_EXAMPLE}).`;
    case 'loopback':
      return `This page is open on a loopback address, which only works on this computer. Enter the server's LAN or internal http:// address (for example ${AGENT_ADDRESS_EXAMPLE}) so other computers can pair.`;
    default:
      return null;
  }
}

/** The value the address field starts with: the page origin, or '' if unusable. */
export function initialAgentServerAddress(protocol: string, host: string): string {
  const cleanProtocol = protocol.trim().toLowerCase();
  const cleanHost = host.trim();
  if ((cleanProtocol !== 'http:' && cleanProtocol !== 'https:') || !cleanHost) return '';
  return `${cleanProtocol}//${cleanHost}`;
}

/** Trim, lower-case the scheme, and drop trailing slashes. */
export function normalizeAgentServerAddress(input: string): string {
  let value = input.trim();
  value = value.replace(/^http:\/\//i, 'http://');
  while (value.length > 7 && value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

/**
 * Validate the address typed into the pairing dialog. Returns a friendly error
 * or null. The agent requires a non-empty plain `http://` URL with a host.
 */
export function validateAgentServerAddress(input: string): string | null {
  const value = normalizeAgentServerAddress(input);
  if (!value) return 'Enter the server address the agent should connect to.';
  if (!/^http:\/\//i.test(value)) {
    return 'Server address must start with http:// — the agent connects over plain HTTP.';
  }
  if (/\s/.test(value)) return 'Server address cannot contain spaces.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `Enter a valid address, for example ${AGENT_ADDRESS_EXAMPLE}.`;
  }
  if (url.protocol !== 'http:') {
    return 'Server address must start with http:// — the agent connects over plain HTTP.';
  }
  if (!url.hostname) return `Enter a valid address, for example ${AGENT_ADDRESS_EXAMPLE}.`;
  return null;
}

/**
 * The command shown in the dialog and copied to the clipboard. Uses a visible
 * placeholder when the address is empty so the command is never malformed.
 */
export function buildAgentPairCommand(serverAddress: string, code: string): string {
  const address = normalizeAgentServerAddress(serverAddress) || '<server-address>';
  return `grace-agent pair --server ${address} --code ${code}`;
}
