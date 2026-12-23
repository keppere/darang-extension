// src/extension-host/define.ts
function defineRendererExtension(definition) {
  switch (definition.kind) {
    case "dialect": {
      const { kind: _kind, activate, ...pack } = definition;
      return {
        manifest: pack.core.manifest,
        pack,
        activate(ctx) {
          ctx.dialects.register(pack);
          activate?.(ctx);
        }
      };
    }
    case "connection-kind":
      return {
        manifest: definition.manifest,
        activate(ctx) {
          ctx.kinds.register(definition.pack);
          definition.activate?.(ctx);
        }
      };
    case "feature":
      return {
        manifest: definition.manifest,
        activate(ctx) {
          if (definition.shared) ctx.shared.register(definition.shared);
          definition.activate(ctx);
        }
      };
    default:
      return definition;
  }
}
export {
  defineRendererExtension
};
