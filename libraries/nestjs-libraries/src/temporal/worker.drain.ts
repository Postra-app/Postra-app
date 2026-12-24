// A worker that is told to stop, because its server is being replaced by a
// release, takes no new tasks and finishes the ones it holds. A post that is
// being published must not be cut off half way: with the earlier limit of
// 25 s a publication that needed longer was stopped and picked up again a
// few minutes later. Ten minutes covers a long video upload; what still
// runs after that is asked to cancel and is handled as before
// (temporal.heartbeat.ts, the post workflow's own retry rule).
export const WORKER_DRAIN_MS = 600_000;

// The SDK gives up on a worker this long after the stop was asked for.
export const WORKER_FORCE_MS = WORKER_DRAIN_MS + 15_000;

// The orchestrator closes after its workers, or at this point at the latest
// (apps/orchestrator/src/main.ts).
export const WORKER_EXIT_MS = WORKER_DRAIN_MS + 20_000;

// pm2 kills the orchestrator only after all of the above
// (ecosystem.config.cjs; a test keeps the two files in step). Whatever stops
// the container has to wait longer still.
export const WORKER_KILL_MS = WORKER_DRAIN_MS + 25_000;
