import { simulateRun } from './experiment.js';

// Receives { config, from, to } and sends back the finished runs of that slice.
self.onmessage = ({ data: { config, from, to } }) => {
  const runs = [];
  for (let run = from; run < to; run++) runs.push(simulateRun(config, run));
  self.postMessage(runs, runs.flatMap((r) => [
    r.clicked, r.untouched, r.flow.entering, r.flow.leaving, r.untouchedFlow.entering, r.untouchedFlow.leaving,
  ].map((values) => values.buffer)));
};
