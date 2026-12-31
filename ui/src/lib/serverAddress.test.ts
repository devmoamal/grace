import { describe, expect, it } from 'vitest';
import {
  AGENT_ADDRESS_EXAMPLE,
  agentAddressWarning,
  buildAgentPairCommand,
  getOriginHint,
  initialAgentServerAddress,
  isLoopbackHostname,
  normalizeAgentServerAddress,
  validateAgentServerAddress,
} from './serverAddress';

describe('isLoopbackHostname', () => {
  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '::1', '[::1]', 'app.localhost', ' localhost '])(
    'treats %j as loopback',
    (host) => {
      expect(isLoopbackHostname(host)).toBe(true);
    },
  );

  it.each(['192.168.1.20', 'moamalserver.local', 'grace.example.com', 'localhost.example.com', '127.0.0.2', ''])(
    'does not treat %j as loopback',
    (host) => {
      expect(isLoopbackHostname(host)).toBe(false);
    },
  );
});

describe('getOriginHint', () => {
  it('flags HTTPS pages', () => {
    expect(getOriginHint('https:', 'grace.example.com')).toEqual({ needsChange: true, reason: 'https' });
    expect(getOriginHint('https:', 'localhost')).toEqual({ needsChange: true, reason: 'https' });
  });

  it('flags loopback pages served over plain HTTP', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) {
      expect(getOriginHint('http:', host)).toEqual({ needsChange: true, reason: 'loopback' });
    }
  });

  it('accepts a LAN/internal HTTP origin as-is', () => {
    expect(getOriginHint('http:', '192.168.1.20')).toEqual({ needsChange: false, reason: null });
    expect(getOriginHint('http:', 'moamalserver.local')).toEqual({ needsChange: false, reason: null });
  });
});

describe('agentAddressWarning', () => {
  it('explains the agent only speaks HTTP and suggests an internal address', () => {
    const https = agentAddressWarning({ needsChange: true, reason: 'https' });
    expect(https).toContain('HTTPS');
    expect(https).toContain('plain HTTP');
    expect(https).toContain('LAN or internal http:// address');
    expect(https).toContain(AGENT_ADDRESS_EXAMPLE);

    const loopback = agentAddressWarning({ needsChange: true, reason: 'loopback' });
    expect(loopback).toContain('loopback');
    expect(loopback).toContain('LAN or internal http:// address');
    expect(loopback).toContain(AGENT_ADDRESS_EXAMPLE);

    expect(agentAddressWarning({ needsChange: false, reason: null })).toBeNull();
  });
});

describe('initialAgentServerAddress', () => {
  it('uses the page protocol and host when they are usable', () => {
    expect(initialAgentServerAddress('http:', '192.168.1.20:8790')).toBe('http://192.168.1.20:8790');
    expect(initialAgentServerAddress('https:', 'grace.example.com')).toBe('https://grace.example.com');
    expect(initialAgentServerAddress('http:', '127.0.0.1:5173')).toBe('http://127.0.0.1:5173');
  });

  it('returns an empty string for non-web protocols', () => {
    expect(initialAgentServerAddress('file:', '')).toBe('');
    expect(initialAgentServerAddress('http:', '')).toBe('');
  });
});

describe('normalizeAgentServerAddress', () => {
  it('trims, lower-cases the scheme and removes trailing slashes', () => {
    expect(normalizeAgentServerAddress('  HTTP://Example.COM:8790/  ')).toBe('http://Example.COM:8790');
    expect(normalizeAgentServerAddress('http://host:8790///')).toBe('http://host:8790');
    expect(normalizeAgentServerAddress('http://host:8790/grace/')).toBe('http://host:8790/grace');
    expect(normalizeAgentServerAddress('http://')).toBe('http://');
    expect(normalizeAgentServerAddress('   ')).toBe('');
  });
});

describe('validateAgentServerAddress', () => {
  it.each([
    'http://moamalserver.local:8790',
    'http://192.168.1.20:8790',
    'http://192.168.1.20:8790/',
    'http://[::1]:8790',
    'http://localhost:8790',
    'HTTP://Example.COM:8790',
    'http://grace',
  ])('accepts %j', (address) => {
    expect(validateAgentServerAddress(address)).toBeNull();
  });

  it('requires a non-empty address', () => {
    expect(validateAgentServerAddress('')).toContain('Enter the server address');
    expect(validateAgentServerAddress('   ')).toContain('Enter the server address');
  });

  it('rejects HTTPS and other schemes', () => {
    expect(validateAgentServerAddress('https://grace.example.com')).toContain('must start with http://');
    expect(validateAgentServerAddress('grace.example.com:8790')).toContain('must start with http://');
    expect(validateAgentServerAddress('ws://grace.example.com')).toContain('must start with http://');
    expect(validateAgentServerAddress('http://')).toContain('valid address');
  });

  it('rejects whitespace and malformed URLs', () => {
    expect(validateAgentServerAddress('http://host name:8790')).toContain('spaces');
    expect(validateAgentServerAddress('http://:8790')).toContain('valid address');
    expect(validateAgentServerAddress('http://[::1')).toContain('valid address');
  });
});

describe('buildAgentPairCommand', () => {
  it('builds the command from the edited server address', () => {
    expect(buildAgentPairCommand('http://192.168.1.20:8790/', 'ABCD-EFGH')).toBe(
      'grace-agent pair --server http://192.168.1.20:8790 --code ABCD-EFGH',
    );
    expect(buildAgentPairCommand('  http://moamalserver.local:8790  ', 'WXYZ-2345')).toBe(
      'grace-agent pair --server http://moamalserver.local:8790 --code WXYZ-2345',
    );
  });

  it('uses a visible placeholder when the address is empty', () => {
    expect(buildAgentPairCommand('', 'ABCD-EFGH')).toBe(
      'grace-agent pair --server <server-address> --code ABCD-EFGH',
    );
    expect(buildAgentPairCommand('   ', 'ABCD-EFGH')).toBe(
      'grace-agent pair --server <server-address> --code ABCD-EFGH',
    );
  });
});
