# @caminv/nestjs-microservice-health

NestJS TCP microservice health module and Kubernetes exec probe.

## Install

```sh
npm install git+https://github.com/caminv-dev/nestjs-microservice-health.git
```

## Usage

```ts
import { MicroserviceHealthModule } from "@caminv/nestjs-microservice-health";

MicroserviceHealthModule.register({
  serviceName: "invoice-processor-svc",
  unhealthyAfterPoolErrorMs: Number(
    process.env.HEALTH_UNHEALTHY_AFTER_POOL_ERROR_MS || 60000
  ),
});
```

## Kubernetes Probe

```yaml
exec:
  command:
    - node
    - node_modules/@caminv/nestjs-microservice-health/dist/probe.js
```
