import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { environment } from "./config.js";
import { initializeOwnerSetup } from "./admin-access.js";
import { createApp } from "./app.js";
import { RiderLocations } from "./locations.js";
import { TrackingHub } from "./tracking.js";
import { log } from "./observability.js";
const result = environment.safeParse(process.env);
if (!result.success) {
  log("error", "invalid_api_settings", {
    fields: result.error.issues.map((issue) => issue.path.join(".")),
  });
  process.exit(1);
}
const config = result.data;
const db = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
try {
  await initializeOwnerSetup(db, process.env.ADMIN_SETUP_CODE);
} catch {
  log("error", "owner_setup_initialization_failed");
  process.exit(1);
} finally {
  delete process.env.ADMIN_SETUP_CODE;
}
const redis = new Redis(config.REDIS_URL, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  commandTimeout: 2000,
});
redis.on("error", () => log("error", "api_redis_unavailable"));
const locations = new RiderLocations(redis, config.RIDER_SEARCH_RADIUS_KM);
const tracking = new TrackingHub(db, redis, locations, config);
const server = createApp(config, db, redis, locations, tracking).listen(
  config.PORT,
  "0.0.0.0",
  () => log("info", "api_listening", { port: config.PORT }),
);
server.headersTimeout = 15000;
server.requestTimeout = 30000;
let pruning = false;
const cleanupTimer = setInterval(async () => {
  if (pruning || redis.status !== "ready") return;
  pruning = true;
  try {
    await locations.prune();
  } catch {
    // The location service logs command failures. The next tick retries cleanup.
  } finally {
    pruning = false;
  }
}, 10_000);
cleanupTimer.unref();
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  log("info", "api_draining");
  const deadline = setTimeout(() => {
    log("error", "api_shutdown_timeout");
    process.exit(1);
  }, 20000);
  deadline.unref();
  clearInterval(cleanupTimer);
  tracking.close();
  server.close(async () => {
    redis.disconnect();
    try {
      await db.$disconnect();
      clearTimeout(deadline);
    } catch {
      log("error", "api_shutdown_failed");
      process.exitCode = 1;
    }
  });
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
