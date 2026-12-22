// electron/extension-host/define.ts
function defineMainExtension(definition) {
  switch (definition.kind) {
    case "dialect": {
      const pack = { core: definition.core, main: definition.main };
      return {
        manifest: definition.core.manifest,
        pack,
        async activate(ctx) {
          ctx.dialects.register(pack);
          await definition.activate?.(ctx);
        },
        ...definition.deactivate && { deactivate: definition.deactivate }
      };
    }
    case "connection-kind":
      return {
        manifest: definition.manifest,
        async activate(ctx) {
          ctx.kinds.register({ core: definition.core });
          await definition.activate?.(ctx);
        },
        ...definition.deactivate && { deactivate: definition.deactivate }
      };
    case "feature":
      return {
        manifest: definition.manifest,
        async activate(ctx) {
          if (definition.shared) ctx.shared.register(definition.shared);
          await definition.activate?.(ctx);
        },
        ...definition.deactivate && { deactivate: definition.deactivate }
      };
    default:
      return definition;
  }
}
export {
  defineMainExtension
};
