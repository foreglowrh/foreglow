// Requests to addresses that users give (webhooks, links in seals). The address is checked after DNS and the connection uses that same address, so a name
// that points at this machine or a private network is refused, also when it changes between two lookups.
import { request } from 'node:https';
import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
const bad = new BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) bad.addSubnet(a, n, 'ipv4');
export const isPublic = (ip) => { const v = isIP(ip); return v === 4 ? !bad.check(ip, 'ipv4') : v === 6 ? /^[23]/.test(ip) && !/^(2001:0?:|2001:db8|2002:|3fff:)/i.test(ip) : false; };
const guarded = (host, opt, cb) => lookup(host, { all: true, verbatim: true }, (e, all) => {
  if (e) return cb(e);
  if (!all.length || !all.every((x) => isPublic(x.address))) return cb(new Error('address_not_public'));
  return opt.all ? cb(null, all) : cb(null, all[0].address, all[0].family);
});
export const probe = (url, { headers } = {}) => send(url, { method: 'GET', headers, body: '' }).then((r) => ({ ...r, ok: r.status >= 200 && r.status < 300 }));
export function send(url, { headers, body, method = 'POST' }) {
  return new Promise((ok, no) => {
    const u = new URL(url); if (u.protocol !== 'https:' || isIP(u.hostname.replace(/[\[\]]/g, ''))) return no(new Error('address_not_public'));
    const r = request(u, { method, headers: { ...headers, 'content-length': Buffer.byteLength(body) }, lookup: guarded, timeout: 8000, agent: false }, (res) => { ok({ status: res.statusCode }); res.destroy(); });
    const t = setTimeout(() => r.destroy(new Error('timeout')), 8000); r.on('close', () => clearTimeout(t)); r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', no); r.end(body);
  });
}
