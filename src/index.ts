import {
  Controller,
  DynamicModule,
  Get,
  Inject,
  Injectable,
  Module,
  OnModuleInit,
  Res,
} from "@nestjs/common";
import { MessagePattern } from "@nestjs/microservices";
import { DataSource } from "typeorm";

export interface MicroserviceHealthModuleOptions {
  serviceName: string;
  databaseTimeoutMs?: number;
  unhealthyAfterPoolErrorMs?: number;
}

export interface HealthCheckResponse {
  status: "ok" | "error";
  service: string;
  message: string;
  checks: {
    service: "up";
    database: "up" | "down";
  };
}

interface HttpResponse {
  status: (statusCode: number) => unknown;
}

const MICRO_SERVICE_HEALTH_OPTIONS = Symbol("MICRO_SERVICE_HEALTH_OPTIONS");
const defaultDatabaseTimeoutMs = 2000;
const defaultUnhealthyAfterPoolErrorMs = 5000;

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Health check timeout")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

@Injectable()
class MicroserviceHealthService implements OnModuleInit {
  private unhealthyUntil = 0;
  private poolErrorProbe?: Promise<void>;

  constructor(
    private readonly dataSource: DataSource,
    @Inject(MICRO_SERVICE_HEALTH_OPTIONS)
    private readonly options: MicroserviceHealthModuleOptions
  ) {}

  onModuleInit() {
    this.watchPostgresPoolErrors();
  }

  live(): HealthCheckResponse {
    return {
      status: "ok",
      service: this.options.serviceName,
      message: "Service process is healthy",
      checks: {
        service: "up",
        database: "up",
      },
    };
  }

  async check(): Promise<HealthCheckResponse> {
    const databaseIsUp = await this.checkDatabase();
    if (databaseIsUp) {
      this.unhealthyUntil = 0;
    }

    return {
      status: databaseIsUp ? "ok" : "error",
      service: this.options.serviceName,
      message: databaseIsUp
        ? "Service and database are healthy"
        : "Database connection is not healthy",
      checks: {
        service: "up",
        database: databaseIsUp ? "up" : "down",
      },
    };
  }

  private async checkDatabase() {
    if (!this.dataSource.isInitialized) {
      return false;
    }

    try {
      await withTimeout(
        this.dataSource.query("SELECT 1"),
        this.options.databaseTimeoutMs ?? defaultDatabaseTimeoutMs
      );
      return true;
    } catch {
      return false;
    }
  }

  private watchPostgresPoolErrors() {
    const driver = this.dataSource.driver as {
      master?: { on?: (event: string, listener: (error: Error) => void) => void };
      slaves?: Array<{
        on?: (event: string, listener: (error: Error) => void) => void;
      }>;
    };

    const pools = [driver.master, ...(driver.slaves ?? [])].filter(Boolean);

    for (const pool of pools) {
      pool?.on?.("error", async (error: Error) => {
        const message = error.message || "";

        // Disarm false-positive pod blackouts:
        // Routine idle connection reap by PgBouncer or HAProxy
        if (
          message.includes("Connection terminated") ||
          message.includes("Connection terminated unexpectedly")
        ) {
          return; // Discard harmless idle socket reap; do NOT trigger an outage
        }

        // A pool error can affect an idle client while new queries still work.
        // Catch inside checkDatabase so the event listener never rejects.
        if (this.poolErrorProbe) return;
        this.poolErrorProbe = this.checkDatabase().then((healthy) => {
          if (healthy) {
            this.unhealthyUntil = 0;
          } else {
            this.markUnhealthy();
          }
        }).finally(() => {
          this.poolErrorProbe = undefined;
        });
      });
    }
  }

  private markUnhealthy() {
    this.unhealthyUntil =
      Date.now() +
      (this.options.unhealthyAfterPoolErrorMs ??
        defaultUnhealthyAfterPoolErrorMs);
  }
}

@Controller()
class MicroserviceHealthController {
  constructor(private readonly healthService: MicroserviceHealthService) {}

  @Get("health/live")
  live() {
    return this.healthService.live();
  }

  @Get("health/ready")
  async ready(@Res({ passthrough: true }) response: HttpResponse) {
    const health = await this.healthService.check();

    if (health.status !== "ok") {
      response.status(503);
    }

    return health;
  }

  @MessagePattern("health.check")
  check() {
    return this.healthService.check();
  }
}

@Module({})
export class MicroserviceHealthModule {
  static register(options: MicroserviceHealthModuleOptions): DynamicModule {
    return {
      module: MicroserviceHealthModule,
      controllers: [MicroserviceHealthController],
      providers: [
        MicroserviceHealthService,
        {
          provide: MICRO_SERVICE_HEALTH_OPTIONS,
          useValue: options,
        },
      ],
    };
  }
}

export const ServiceHealthModule = MicroserviceHealthModule;
