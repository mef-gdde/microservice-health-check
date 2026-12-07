const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { ServerTCP, ClientProxyFactory, Transport } = require('@nestjs/microservices');
const { firstValueFrom, timeout } = require('rxjs');
const { Logger } = require('@nestjs/common');
// Negative handshake cases are expected and asserted below.
Logger.overrideLogger(false);

async function main() {
  const certs = process.env.RPC_TLS_TEST_CERT_DIR;
  assert.ok(certs, 'Set RPC_TLS_TEST_CERT_DIR to generate-tcp-tls.py output');
  const helperPath = process.env.RPC_TLS_TEST_HELPER || 'dist/common/rpc-tls.js';
  const helper = await import(pathToFileURL(path.resolve(helperPath)).href);
  const { rpcServerTlsOptions, rpcClientTlsOptions, createTcpClient } = helper;
  process.env.RPC_TLS_ENABLED = 'true';
  process.env.RPC_TLS_CA_FILE = path.join(certs, 'ca.crt');
  process.env.RPC_TLS_CERT_FILE = path.join(certs, 'invoice-processor-svc/tls.crt');
  process.env.RPC_TLS_KEY_FILE = path.join(certs, 'invoice-processor-svc/tls.key');
  const server = new ServerTCP({ host: '127.0.0.1', port: 0, tlsOptions: rpcServerTlsOptions() });
  server.addHandler('health.check', () => ({ status: 'ok' }));
  await new Promise((resolve, reject) => server.listen(error => error ? reject(error) : resolve()));
  const port = server.server.address().port;
  process.env.RPC_TLS_CERT_FILE = path.join(certs, 'portal-api-gateway/tls.crt');
  process.env.RPC_TLS_KEY_FILE = path.join(certs, 'portal-api-gateway/tls.key');
  const request = async client => {
    try { return await firstValueFrom(client.send('health.check', {}).pipe(timeout(1500))); }
    finally { await client.close(); }
  };
  const clientWith = tlsOptions => ClientProxyFactory.create({
    transport: Transport.TCP, options: { host: '127.0.0.1', port, tlsOptions },
  });
  try {
    assert.deepEqual(await request(createTcpClient({transport: Transport.TCP, options: { host: 'localhost', port }})), { status: 'ok' });
    let probe = 'dist/common/tcp-health-probe.js';
    if (!fs.existsSync(probe)) probe = 'dist/probe.js';
    if (fs.existsSync(probe)) {
      const check = name => new Promise(resolve => {
        const child = spawn(process.execPath, [probe], { env: {
          ...process.env, PORT: String(port), MYPORT: String(port),
          HEALTH_CHECK_HOST: '127.0.0.1', HEALTH_CHECK_TLS_SERVER_NAME: name,
        }, stdio: 'ignore' });
        const timer = setTimeout(() => child.kill(), 5000);
        child.on('exit', code => { clearTimeout(timer); resolve(code); });
      });
      assert.equal(await check('invoice-processor-svc'), 0, 'loopback probe verifies Service DNS');
      assert.notEqual(await check('wrong.invalid'), 0, 'probe rejects incorrect DNS');
    }
    const good = rpcClientTlsOptions('localhost');
    await assert.rejects(request(clientWith({ ...good, servername: 'wrong.invalid' })));
    await assert.rejects(request(clientWith({ ...good, ca: [] })));
    const { key, cert, ...noIdentity } = good;
    await assert.rejects(request(clientWith(noIdentity)));
    await assert.rejects(request(clientWith(undefined)));
    process.env.RPC_TLS_KEY_FILE = path.join(certs, 'does-not-exist');
    assert.throws(() => rpcServerTlsOptions());
    process.env.RPC_TLS_ENABLED = 'invalid';
    assert.throws(() => rpcClientTlsOptions('localhost'));
    process.env.RPC_TLS_ENABLED = 'false';
    assert.equal(rpcClientTlsOptions('localhost'), undefined);
    assert.equal(rpcServerTlsOptions(), undefined);
  } finally { server.close(); }
  const plain = new ServerTCP({ host: '127.0.0.1', port: 0 });
  plain.addHandler('health.check', () => ({ status: 'ok' }));
  await new Promise((resolve, reject) => plain.listen(error => error ? reject(error) : resolve()));
  try {
    const client = createTcpClient({ transport: Transport.TCP, options: { host: '127.0.0.1', port: plain.server.address().port } });
    assert.deepEqual(await request(client), { status: 'ok' });
  } finally { plain.close(); }
  console.log('PASS: mTLS RPC, wrong DNS, untrusted CA, absent client identity, plaintext rejection, fail-closed config, plaintext compatibility');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
