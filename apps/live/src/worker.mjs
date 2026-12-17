import { parentPort, workerData } from 'node:worker_threads';
import { openProvider } from './providers.mjs';
openProvider(workerData.role, workerData.token)
  .then(({ port }) => parentPort.postMessage({ port }))
  .catch((error) => {
    console.error(error.name);
    process.exit(1);
  });
