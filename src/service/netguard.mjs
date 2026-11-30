// Website Studio network guard. Loaded with `node --import` into the Studio service and into the
// dev server it starts. Any outbound connection or DNS lookup to a host that is not loopback is
// recorded to WS_NETGUARD_LOG and, in "block" mode (the default), refused.
// Limits: covers Node's net/tls/dns (so http, https, fetch and undici). It does not see native
// child processes that open sockets themselves.
import net from 'node:net';
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';

if (globalThis.__wsNetguard) throw new Error('netguard loaded twice');
globalThis.__wsNetguard = true;
// Read lazily so the Studio service can set the log path at startup.
const logPath = () => process.env.WS_NETGUARD_LOG || '';
const MODE = process.env.WS_NETGUARD_MODE === 'log' ? 'log' : 'block';

function isLoopback(host) {
  if (host == null || host === '') return true; // Node defaults to localhost
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (h === '0.0.0.0' || /^[0:]+$/.test(h)) return true; // unspecified address = this machine
  return h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1' || /^127\.\d+\.\d+\.\d+$/.test(h) || /^::ffff:127\./.test(h) || h.endsWith('.localhost');
}

function record(kind, host, port, action) {
  const line = JSON.stringify({ time: new Date().toISOString(), pid: process.pid, kind, host: String(host), port: port ?? null, action });
  const LOG = logPath();
  if (LOG) { try { appendFileSync(LOG, line + '\n'); } catch { /* ignore */ } }
  process.emitWarning(`[website-studio netguard] ${action} ${kind} to ${host}${port ? ':' + port : ''}`);
}

const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedConnect(...args) {
  let opts = args[0];
  if (Array.isArray(opts)) opts = opts[0]; // internal normalised form
  let host;
  let port;
  if (opts && typeof opts === 'object') { host = opts.host; port = opts.port; if (opts.path) return origConnect.apply(this, args); }
  else if (typeof opts === 'number' || (typeof opts === 'string' && /^\d+$/.test(opts))) { port = Number(opts); host = typeof args[1] === 'string' ? args[1] : undefined; }
  else if (typeof opts === 'string') return origConnect.apply(this, args); // pipe / unix socket path
  if (!isLoopback(host)) {
    record('connect', host, port, MODE === 'block' ? 'BLOCKED' : 'allowed');
    if (MODE === 'block') {
      process.nextTick(() => this.destroy(new Error(`Website Studio network guard blocked a connection to ${host}`)));
      return this;
    }
  }
  return origConnect.apply(this, args);
};

const origLookup = dns.lookup;
// A literal IP address needs no DNS query; remote IPs are still caught at connect time.
const needsLookup = (h) => !isLoopback(h) && !net.isIP(String(h).replace(/^\[|\]$/g, ''));

dns.lookup = function patchedLookup(hostname, ...rest) {
  if (needsLookup(hostname)) {
    record('dns', hostname, null, MODE === 'block' ? 'BLOCKED' : 'allowed');
    if (MODE === 'block') {
      const cb = rest.find((x) => typeof x === 'function');
      const err = Object.assign(new Error(`Website Studio network guard blocked DNS for ${hostname}`), { code: 'ENOTFOUND' });
      if (cb) process.nextTick(cb, err);
      return {};
    }
  }
  return origLookup.call(this, hostname, ...rest);
};
const origPromiseLookup = dns.promises.lookup;
dns.promises.lookup = async function patchedPromiseLookup(hostname, ...rest) {
  if (needsLookup(hostname)) {
    record('dns', hostname, null, MODE === 'block' ? 'BLOCKED' : 'allowed');
    if (MODE === 'block') throw Object.assign(new Error(`Website Studio network guard blocked DNS for ${hostname}`), { code: 'ENOTFOUND' });
  }
  return origPromiseLookup.call(this, hostname, ...rest);
};
