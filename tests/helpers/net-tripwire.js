// Preloaded with `node --require`: any TCP connect, UDP send or DNS lookup prints
// "net-tripwire: <call>" on stderr and exits 97, so a test can prove a command
// uses no network. Pair it with `node --permission`, which refuses child processes.
const net = require('node:net');
const dgram = require('node:dgram');
const dns = require('node:dns');
const trip = (call) => () => {
  process.stderr.write(`net-tripwire: ${call}\n`);
  process.exit(97);
};
net.Socket.prototype.connect = trip('net.Socket.connect');
dgram.Socket.prototype.send = trip('dgram.Socket.send');
for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
  dns[name] = trip(`dns.${name}`);
  dns.promises[name] = trip(`dns.promises.${name}`);
}
