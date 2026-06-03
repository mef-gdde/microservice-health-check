# @caminv/nestjs-microservice-health

NestJS TCP microservice health module and Kubernetes exec probe for services that use TypeORM/PostgreSQL.

The package exposes a `health.check` TCP message handler inside the running NestJS microservice. The Kubernetes probe script calls that message handler, so health is checked through the same application process and the same TypeORM `DataSource` used by the service.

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

## Kubernetes Probe

Use an `exec` probe to call the package probe script. The script sends a TCP `health.check` message to the running service.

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

## Environment Variables

| Name | Default | Description |
| --- | --- | --- |
| `PORT` | `3006` | TCP microservice port used by the probe. |
| `HEALTH_CHECK_HOST` | `127.0.0.1` | Host used by the probe inside the pod. |
| `HEALTH_CHECK_TIMEOUT_MS` | `2000` | Timeout for the TCP health message. |
| `HEALTH_UNHEALTHY_AFTER_POOL_ERROR_MS` | `60000` | How long `health.check` stays unhealthy after PostgreSQL pool emits `Connection terminated`. |

## Docker Note

If you install this package from a GitHub SSH URL inside Docker, the image build stage must have `git` and SSH access configured. For private repositories, configure your CI/CD build with a deploy key or GitHub access token.
