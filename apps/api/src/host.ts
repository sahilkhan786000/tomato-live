import { fork, type ChildProcess } from "node:child_process";
import { accessSync } from "node:fs";
import { log } from "./observability.js";

// Both children share the Render network namespace. Simulation Lab uses loopback.
accessSync("apps/web/dist/index.html");
const children = new Set<ChildProcess>();
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 23000).unref();
}
function start(role: "server" | "worker") {
  const env: NodeJS.ProcessEnv = { ...process.env, SERVE_WEB: "true" };
  if (role === "worker") delete env.ADMIN_SETUP_CODE;
  const child = fork(new URL("./" + role + ".js", import.meta.url), [], {
    env,
  });
  children.add(child);
  function exited() {
    children.delete(child);
    if (!stopping) {
      log("error", "host_child_stopped", { role });
      process.exitCode = 1;
      stop();
    }
  }
  child.once("exit", exited);
  child.once("error", exited);
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
start("server");
start("worker");
