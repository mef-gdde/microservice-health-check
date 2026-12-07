import { readFileSync } from "node:fs";
import { ConnectionOptions, TlsOptions } from "node:tls";
import { ClientProxyFactory, TcpOptions, Transport } from "@nestjs/microservices";

/** Disabled by default for compatibility; enabled deployments fail closed. */
export function rpcTlsEnabled(): boolean {
  const value = process.env.RPC_TLS_ENABLED ?? "false";
  if (value !== "true" && value !== "false") {
    throw new Error("RPC_TLS_ENABLED must be true or false");
  }
  return value === "true";
}

function credentials() {
  return {
    ca: [readFileSync(process.env.RPC_TLS_CA_FILE || "/etc/caminv/tls/ca.crt")],
    cert: readFileSync(process.env.RPC_TLS_CERT_FILE || "/etc/caminv/tls/tls.crt"),
    key: readFileSync(process.env.RPC_TLS_KEY_FILE || "/etc/caminv/tls/tls.key"),
  };
}

export function rpcServerTlsOptions(): (TlsOptions & ConnectionOptions) | undefined {
  if (!rpcTlsEnabled()) return undefined;
  return {
    ...credentials(),
    minVersion: "TLSv1.2",
    requestCert: true,
    rejectUnauthorized: true,
  };
}

export function rpcClientTlsOptions(servername: string): ConnectionOptions | undefined {
  if (!rpcTlsEnabled()) return undefined;
  if (!servername) throw new Error("RPC TLS requires a target server name");
  return {
    ...credentials(),
    minVersion: "TLSv1.2",
    servername,
    rejectUnauthorized: true,
  };
}

/** Retains serializers, ports and other existing TCP options. */
export function createTcpClient(config: TcpOptions) {
  const options = config.options || {};
  return ClientProxyFactory.create({
    ...config,
    transport: Transport.TCP,
    options: {
      ...options,
      tlsOptions: rpcClientTlsOptions(options.host || "localhost"),
    },
  });
}
