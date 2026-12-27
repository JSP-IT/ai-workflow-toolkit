import type { LookupAddress } from 'node:dns';
import { describe, expect, it } from 'vitest';
import { createOutbound, isPublicAddress, refusingOutbound, type OutboundError } from '../src/outbound.ts';
import { outside } from './helpers.ts';

const resolveTo = (...addresses: string[]) =>
  ((_host: string, _options: object, done: (err: null, found: LookupAddress[]) => void) => done(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))) as never;
const open = { disabled: false, allowedHosts: [], privateHosts: [] };
const code = async (work: Promise<unknown>) => work.then(() => 'ok', (e: OutboundError) => e.code);
const get = (url: string, config: object = {}, ...addresses: string[]) => createOutbound({ ...open, ...config }, resolveTo(...addresses)).request({ url, timeoutMs: 1000 });

describe('connections out', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1'])('%s is not public', (a) => expect(isPublicAddress(a)).toBe(false));
  it.each(['8.8.8.8', '93.184.216.34', '2606:4700::1111'])('%s is public', (a) => expect(isPublicAddress(a)).toBe(true));

  it.each(['https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://0x7f.1/', 'https://169.254.169.254/latest/meta-data'])('refuses %s before connecting', async (url) => expect(await code(get(url))).toBe('blocked_address'));
  it('refuses a name that leads to a private address, also when only one of them is', async () => {
    expect(await code(get('https://inside.example.com/', {}, '10.0.0.5'))).toBe('blocked_address');
    expect(await code(get('https://both.example.com/', {}, '93.184.216.34', '127.0.0.1'))).toBe('blocked_address');
  });
  it('names the host and the setting that would allow it', async () => {
    const error = (url: string, ...addresses: string[]) => get(url, {}, ...addresses).then(() => null, (e: OutboundError) => e);
    for (const [url, code, host] of [['http://Ollama:11434/api', 'https_required', 'ollama'], ['https://192.168.1.5/', 'blocked_address', '192.168.1.5'], ['https://nas.example.com/', 'blocked_address', 'nas.example.com']] as const) {
      const e = await error(url, '192.168.1.5');
      expect(e).toMatchObject({ code, details: { host } });
      expect(e!.message).toContain('OUTBOUND_PRIVATE_HOSTS');
      expect(e!.message).toContain(host);
      await expect(get(url, { privateHosts: [host] }, '127.0.0.1').then(() => null, (x: OutboundError) => x.code)).resolves.not.toBe(code);
    }
    expect((await error('ftp://ollama'))!.details).toBeUndefined();
  });
  it('refuses plain HTTP, other protocols and credentials in the address', async () => {
    expect(await code(get('http://example.com/'))).toBe('https_required');
    for (const url of ['ftp://example.com', 'file:///etc/passwd', 'https://user:pass@example.com', 'nonsense']) expect(await code(get(url))).toBe('bad_url');
  });
  it('keeps to the list of allowed hosts', () => {
    const o = createOutbound({ ...open, allowedHosts: ['api.example.com', '*.trusted.fi'] });
    expect(o.check('https://api.example.com/x').hostname).toBe('api.example.com');
    expect(o.check('https://a.trusted.fi').hostname).toBe('a.trusted.fi');
    for (const url of ['https://example.com', 'https://trusted.fi', 'https://api.example.com.evil.net']) expect(() => o.check(url)).toThrow('not in the list');
  });
  it('reaches a private host only when an administrator has named it', async () => {
    const { url } = await outside(() => ({ ok: true }));
    expect(await code(createOutbound(open).request({ url, timeoutMs: 1000 }))).toBe('https_required');
    const res = await createOutbound({ ...open, privateHosts: ['127.0.0.1'] }).request({ url, timeoutMs: 1000 });
    expect(JSON.parse(res.text)).toEqual({ ok: true });
  });
  it('limits the time and the size of an answer, and does not follow redirects', async () => {
    const { url, received } = await outside((r, res) => {
      if (r.path === '/slow') return undefined;
      if (r.path === '/big') return 'x'.repeat(5000);
      return void res.writeHead(302, { location: '/big' }).end();
    });
    const o = createOutbound({ ...open, privateHosts: ['127.0.0.1'] });
    expect(await code(o.request({ url: `${url}/slow`, timeoutMs: 200 }))).toBe('timeout');
    expect(await code(o.request({ url: `${url}/big`, timeoutMs: 2000, maxBytes: 1000 }))).toBe('too_large');
    expect((await o.request({ url: `${url}/move`, timeoutMs: 2000 })).status).toBe(302);
    expect(received.map((r) => r.path)).toEqual(['/slow', '/big', '/move']);
    await o.close();
  });
  it('can be turned off altogether', async () => {
    expect(await code(get('https://example.com', { disabled: true }))).toBe('disabled');
    expect(await code(refusingOutbound('dry_run').fetch('https://example.com'))).toBe('dry_run');
  });
});
