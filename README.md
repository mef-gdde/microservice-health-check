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
