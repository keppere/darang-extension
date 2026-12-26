/** The interpreter itself. The extension build puts its bytes into the bundle that imports it. */
declare module '@jitl/quickjs-wasmfile-release-sync/wasm' {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
