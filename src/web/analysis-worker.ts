/**
 * Compare's analysis worker: the measurements run here so the page stays
 * responsive. Glue over src/ui/audio-analysis/worker-protocol.ts, built by
 * scripts/build-web.mjs to dist/web/analysis-worker.js.
 */

import { handleRequest, type WorkerReply, type WorkerRequest } from "../ui/audio-analysis/worker-protocol.js";

/** The little of a dedicated worker's scope used here (the page's tsconfig has the DOM types, not the worker's). */
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerReply, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const { reply, transfer } = handleRequest(event.data, (progress) => scope.postMessage(progress, []));
  scope.postMessage(reply, transfer);
};
