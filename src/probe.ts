#!/usr/bin/env node
import { rpcClientTlsOptions } from "./rpc-tls";
import { config } from "dotenv";
import { ClientProxyFactory, Transport } from "@nestjs/microservices";
import { firstValueFrom, timeout } from "rxjs";

config();

const host = process.env.HEALTH_CHECK_HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3006);
const timeoutMs = Number(process.env.HEALTH_CHECK_TIMEOUT_MS || 2000);

async function main() {
  const client = ClientProxyFactory.create({
    transport: Transport.TCP,
    options: {
      tlsOptions: rpcClientTlsOptions(process.env.HEALTH_CHECK_TLS_SERVER_NAME || host),
      host,
      port,
    },
  });

  try {
    const response = await firstValueFrom(
      client.send("health.check", {}).pipe(timeout(timeoutMs))
    );

    await client.close();

    if (response?.status !== "ok") {
      console.error(response?.message || "Health check failed");
      process.exit(1);
    }

    console.log(response.message);
    process.exit(0);
  } catch (error) {
    await client.close();
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

main();
