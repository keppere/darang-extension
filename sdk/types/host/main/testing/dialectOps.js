// electron/extension-host/testing/dialectOps.ts
var unusedCallOp = (op) => Promise.reject(new Error(`unexpected dialect op "${op}" in this test`));
var unusedOpenStream = (_connectionId, op) => Promise.reject(new Error(`unexpected dialect stream "${op}" in this test`));
var unusedStartJob = (_connectionId, job) => Promise.reject(new Error(`unexpected dialect job "${job}" in this test`));
var unusedCloseStream = (streamId) => Promise.reject(new Error(`unexpected dialect stream close "${streamId}" in this test`));
export {
  unusedCallOp,
  unusedCloseStream,
  unusedOpenStream,
  unusedStartJob
};
