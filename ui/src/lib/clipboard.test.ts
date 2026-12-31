// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from './clipboard';

function stubExecCommand(implementation: () => boolean) {
  const execCommand = vi.fn(implementation);
  Object.defineProperty(document, 'execCommand', {
    value: execCommand,
    configurable: true,
    writable: true,
  });
  return execCommand;
}

describe('copyText fallback (non-secure context)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('removes the temporary textarea after a successful copy', async () => {
    const execCommand = stubExecCommand(() => true);
    await expect(copyText('ABCD-EFGH')).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('removes the temporary textarea even when execCommand throws', async () => {
    const execCommand = stubExecCommand(() => {
      throw new Error('copy blocked');
    });
    await expect(copyText('ABCD-EFGH')).resolves.toBe(false);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });
});
