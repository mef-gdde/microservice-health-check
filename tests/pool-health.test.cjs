const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
function load(file, dependencies, extra = '') {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8') + extra, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      experimentalDecorators: true, emitDecoratorMetadata: false}
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {exports, require: name => {
    if (!(name in dependencies)) throw Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  }, __dirname: path.dirname(file), setTimeout, clearTimeout});
  return exports;
}
const matrix = {
  'invoice-processor-svc': [2,6,2,6], 'e-invoice-api-gateway': [2,5,2,5],
  'portal-api-gateway': [2,4,2,5], 'mobile-e-invoice-api-gateway': [1,3,2,5],
  'fmis-e-invoice-api-gateway': [1,3,2,5], 'service-account-svc': [2,4,2,4],
  'user-svc': [2,4,2,4], 'backoffice-api-gateway': [1,3,2,4],
  'notification-svc': [1,3,1,3], 'ekyb-svc': [1,3,1,3],
  'universal-item-svc': [1,2,2,5], 'website-content-svc': [1,2,2,5], 'settings-svc': [1,2,1,3]
};
for (const [service, [mmin,mmax,smin,smax]] of Object.entries(matrix)) {
  test(`${service}: reader/writer limits reach pool construction`, async () => {
    const pools = [];
    class DataSource {
      constructor(options) { this.options = options; this.driver = {createPool: async (o,c) => pools.push({options:o, credentials:c})}; }
      async initialize() {
        if (this.options.replication) {
          await this.driver.createPool(this.options, this.options.replication.master);
          for (const slave of this.options.replication.slaves) await this.driver.createPool(this.options, slave);
        } else await this.driver.createPool(this.options, this.options);
        return this;
      }
    }
    const {databaseProviders} = load(path.join(root, service, 'src/database/database.providers.ts'), {
      '@nestjs/config': {ConfigModule: {forRoot() {}}, ConfigService: class {}},
      '@nestjs/typeorm': {TypeOrmModule: {forRootAsync: o => o}},
      'typeorm': {DataSource}
    });
    const provider = databaseProviders[0];
    for (const replicas of ['', '127.0.0.2,127.0.0.3']) {
      pools.length = 0;
      const values = {TYPEORM_HOST:'127.0.0.1', TYPEORM_SLAVHOSTS:replicas, TYPEORM_SLAVPORTS:'5433,5434'};
      const options = provider.useFactory({get: (key, fallback) => values[key] ?? fallback});
      assert.equal(options.synchronize, false);
      await provider.dataSourceFactory(options);
      assert.equal(pools.length, replicas ? 3 : 1);
      for (const [index, pool] of pools.entries()) {
        assert.equal(pool.options.extra.min, index ? smin : mmin);
        assert.equal(pool.options.extra.max, index ? smax : mmax);
        assert.equal(pool.options.extra.connectionTimeoutMillis, 3000);
        assert.equal(pool.options.extra.idleTimeoutMillis, 30000);
        assert.equal(pool.options.extra.statement_timeout, service === 'backoffice-api-gateway' ? 15000 : 10000);
        assert.equal(pool.options.extra.maxUses, 7500);
        assert.equal(pool.options.extra.keepAlive, true);
        assert.equal(pool.options.extra.keepAliveInitialDelayMillis, 10000);
      }
    }
  });
}
const decorator = () => () => {};
const common = Object.fromEntries(['Controller','Get','Inject','Injectable','Module','Res'].map(k => [k,decorator]));
const {MicroserviceHealthService} = load(path.join(__dirname, '../src/index.ts'), {
  '@nestjs/common': common, '@nestjs/microservices': {MessagePattern:decorator}, 'typeorm': {}
}, '\nexport { MicroserviceHealthService };');
function health(query) {
  const listeners = [];
  const pool = {on(event, callback) { assert.equal(event, 'error'); listeners.push(callback); }};
  const service = new MicroserviceHealthService({isInitialized:true, query, driver:{master:pool, slaves:[pool]}}, {serviceName:'local-test', databaseTimeoutMs:10});
  service.onModuleInit();
  return {service, listeners};
}
test('idle connection termination never creates a blackout or queries the database', async () => {
  let queries = 0;
  const {service, listeners} = health(async () => {queries++;});
  for (const listener of listeners) {
    listener(new Error('Connection terminated unexpectedly'));
    listener(new Error('Connection terminated'));
  }
  await Promise.resolve();
  assert.equal(service.unhealthyUntil, 0);
  assert.equal(queries, 0);
});
test('pool errors probe SELECT 1 and clear a stale blackout when healthy', async () => {
  const queries = [];
  const {service, listeners} = health(async sql => { queries.push(sql); });
  service.unhealthyUntil = Date.now()+60000;
  listeners[0](new Error('socket error'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queries[0], 'SELECT 1');
  assert.equal(service.unhealthyUntil, 0);
  assert.equal((await service.check()).status, 'ok');
});
test('confirmed query failures mark readiness unhealthy', async () => {
  const {service, listeners} = health(async () => {throw Error('mock offline');});
  listeners[0](new Error('socket error'));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(service.unhealthyUntil > Date.now());
  assert.equal((await service.check()).status, 'error');
});
test('a hung query is bounded by the health timeout', async () => {
  const {service, listeners} = health(() => new Promise(() => {}));
  listeners[0](new Error('socket error'));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(service.unhealthyUntil > Date.now());
});

// Exercise the installed TypeORM pool implementation with a fake pg driver.
// No DataSource initialization or sockets are permitted in this test.
test('installed TypeORM forwards extra options to pg.Pool unchanged', async () => {
  const {PostgresDriver} = require('typeorm/driver/postgres/PostgresDriver');
  let captured;
  class Pool {
    constructor(options) { captured = options; }
    on() {}
    connect(callback) { callback(null, {on() {}}, () => {}); }
  }
  const driver = Object.create(PostgresDriver.prototype);
  driver.connection = {logger: {log() {}}};
  driver.postgres = {Pool};
  const expected = {min:2, max:5, connectionTimeoutMillis:3000, idleTimeoutMillis:30000,
    statement_timeout:10000, maxUses:7500, keepAlive:true, keepAliveInitialDelayMillis:10000};
  await driver.createPool({extra:expected}, {host:'127.0.0.1', port:5432});
  for (const [key,value] of Object.entries(expected)) assert.equal(captured[key],value);
});
test('a burst of pool errors shares one active database probe', async () => {
  let finish;
  let queries = 0;
  const {service,listeners} = health(() => {queries++; return new Promise(resolve => {finish = resolve;});});
  for (let i=0; i<10; i++) listeners[0](new Error('socket error'));
  assert.equal(queries, 1);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.unhealthyUntil, 0);
});
