// electron/extension-host/worker/define.ts
function defineWorkerExtension(definition) {
  return {
    core: definition.core,
    createAdapter: definition.createAdapter,
    ...definition.ops && { ops: definition.ops },
    ...definition.streams && { streams: definition.streams },
    ...definition.isReadOnly && { isReadOnly: definition.isReadOnly }
  };
}
export {
  defineWorkerExtension
};
