import { redDe } from './red';

describe('redDe', () => {
  it('IPv4 completa, también dentro de una IPv6; de una IPv6, los primeros 64 bits', () => {
    expect(['203.0.113.7', '::ffff:203.0.113.7', '2001:db8:1:2::1', '2001:0DB8:0001:0002:ffff:1:2:3', '2001:db8::1', '::1', 'fe80::1%eth0'].map(redDe)).toEqual([
      '203.0.113.7', '203.0.113.7', '2001:db8:1:2::/64', '2001:db8:1:2::/64', '2001:db8:0:0::/64', '0:0:0:0::/64', 'fe80:0:0:0::/64',
    ]);
  });
});
