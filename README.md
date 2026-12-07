# @caminv/nestjs-microservice-health

NestJS health module for both HTTP services and TCP microservices that use TypeORM/PostgreSQL.

The package registers:

- HTTP endpoints: `GET /health/live` and `GET /health/ready`
- TCP message handler: `health.check`
- Kubernetes TCP exec probe script for microservice-only apps

Health checks run inside the same NestJS process and use the same injected TypeORM `DataSource` as the application.

## Install

Install from GitHub with SSH:

```sh
npm install git+ssh://git@github.com/mef-gdde/microservice-health-check.git
```

Or add it manually to `package.json`:

```json
{
  "dependencies": {
    "@caminv/nestjs-microservice-health": "git+ssh://git@github.com/mef-gdde/microservice-health-check.git"
  }
}
```

Then run:

```sh
npm install
```

## Register Module

Import the module after your database module, so TypeORM `DataSource` is available for injection.

```ts
import { MicroserviceHealthModule } from "@caminv/nestjs-microservice-health";

@Module({
  imports: [
    DatabaseModule,
    MicroserviceHealthModule.register({
      serviceName: "invoice-processor-svc",
      unhealthyAfterPoolErrorMs: Number(
        process.env.HEALTH_UNHEALTHY_AFTER_POOL_ERROR_MS || 60000
      ),
    }),
  ],
})
export class AppModule {}
```

You can also import the alias if the app is HTTP-only:

```ts
import { ServiceHealthModule } from "@caminv/nestjs-microservice-health";
```

## HTTP Services

For normal Nest HTTP apps, Kubernetes can call the HTTP endpoints directly.

```yaml
readinessProbe:
  httpGet:
    path: /health/ready
    port: 3000
  initialDelaySeconds: 10
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3

livenessProbe:
  httpGet:
    path: /health/ready
    port: 3000
  initialDelaySeconds: 30
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3
```

`/health/ready` returns HTTP `503` when the database check fails.

If you want liveness to check only the process and not the database, use `/health/live` for `livenessProbe`.

## TCP Microservices

For Nest TCP microservices, Kubernetes cannot send a Nest `MessagePattern` directly. Use the package probe script with an `exec` probe.

```yaml
readinessProbe:
  exec:
    command:
      - node
      - node_modules/@caminv/nestjs-microservice-health/dist/probe.js
  initialDelaySeconds: 10
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3

livenessProbe:
  exec:
    command:
      - node
      - node_modules/@caminv/nestjs-microservice-health/dist/probe.js
  initialDelaySeconds: 30
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3
```

The probe script sends TCP message `health.check` to the running service.

## Environment Variables

| Name | Default | Description |
| --- | --- | --- |
| `PORT` | `3006` | TCP microservice port used by the probe. |
| `HEALTH_CHECK_HOST` | `127.0.0.1` | Host used by the probe inside the pod. |
| `HEALTH_CHECK_TIMEOUT_MS` | `2000` | Timeout for the TCP health message. |
| `HEALTH_UNHEALTHY_AFTER_POOL_ERROR_MS` | `60000` | How long health stays unhealthy after PostgreSQL pool emits `Connection terminated`. |

The TCP probe calls `dotenv.config()` for local development. Existing Kubernetes environment variables are not overridden by `.env`.

## Docker Note

If you install this package from a GitHub SSH URL inside Docker, the image build stage must have `git` and SSH access configured. For private repositories, configure your CI/CD build with a deploy key or GitHub access token.

## Microservice TCP mutual TLS

Set `RPC_TLS_ENABLED=true` to require mTLS for every Nest TCP connection in this
application. The default is `false` for existing deployments. An invalid flag or
missing certificate file fails startup; certificate verification is never disabled.
Existing TCP ports, message patterns and correlation serializers are retained.

| Variable | Default / purpose |
| --- | --- |
| `RPC_TLS_ENABLED` | `false`; use exactly `true` to enable |
| `RPC_TLS_CA_FILE` | `/etc/caminv/tls/ca.crt`; trusted internal CA bundle |
| `RPC_TLS_CERT_FILE` | `/etc/caminv/tls/tls.crt`; this workload's certificate chain |
| `RPC_TLS_KEY_FILE` | `/etc/caminv/tls/tls.key`; this workload's private key |
| `HEALTH_CHECK_TLS_SERVER_NAME` | Probe only: the service DNS name on its certificate |

Servers require a trusted client certificate. Clients verify the destination DNS
name as well as the issuing CA. Use separate workload identities, with `serverAuth`
and `clientAuth` usages for applications that both listen and call other services.
Restrict callers using NetworkPolicy or application authorization; trusting the CA
alone does not implement a per-service authorization policy.

### Local certificates and testing

Clone `mef-gdde/caminv-deployment`, then run:

```sh
python3 scripts/generate-tcp-tls.py --output .local/tcp-tls --namespace einvoice-v2
```

This issues a local-test CA and one certificate per workload, including localhost
and 127.0.0.1 SANs for local testing. Certificates expire after 30 days. Keep the
CA key and all workload keys outside Git. The script refuses to overwrite keys;
use a new output directory to generate a new CA. Never use this test CA in production.

In this application's shell, set the absolute path to its certificate directory:

```sh
export RPC_TLS_ENABLED=true
export RPC_TLS_CA_FILE=/absolute/path/to/.local/tcp-tls/ca.crt
export RPC_TLS_CERT_FILE=/absolute/path/to/.local/tcp-tls/WORKLOAD/tls.crt
export RPC_TLS_KEY_FILE=/absolute/path/to/.local/tcp-tls/WORKLOAD/tls.key
# Configure existing *_HOST variables to localhost for same-machine calls.
# For the exec health probe over loopback, use the local certificate's localhost SAN:
export HEALTH_CHECK_TLS_SERVER_NAME=localhost
npm run build
```

Replace `WORKLOAD` with the Kubernetes Deployment name for this application. For
`node-caller`, use `node-caller`; for the standalone health tool, use `health-probe`.
Run the application's existing start command with the same environment.

### Dev rollout and renewal

See the `caminv-gitops` and `caminv-deployment` README sections for certificate
installation and cutover. Build every application and probe image before enabling
mTLS. A plaintext client cannot call a TLS listener. Plan a coordinated dev outage
for this single-port cutover, or implement a separate migration listener first.
Do not mix plaintext and TLS replicas behind the same Service.

Certificates are loaded when clients/listeners are created. After renewal, roll
all affected Deployments (including gateways), and restart jobs/callers. During CA
rotation, distribute a bundle trusting old and new CAs first, roll workloads, issue
new leaf certificates and roll again, then remove the old CA after all users move.
Rollback must restore the flag and images across the whole affected fleet together.

Run the TLS integration checks after building (using the generated test CA):

```sh
RPC_TLS_TEST_CERT_DIR=/absolute/path/to/.local/tcp-tls RPC_TLS_TEST_HELPER=dist/rpc-tls.js node tests/rpc-tls.test.cjs
```
