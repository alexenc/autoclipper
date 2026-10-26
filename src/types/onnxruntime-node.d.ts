// onnxruntime-node 1.19.2 declares "types": "dist/index.d.ts" but doesn't ship that file;
// its API is the onnxruntime-common one (which does ship types).
declare module 'onnxruntime-node' {
  import * as ort from 'onnxruntime-common';
  export * from 'onnxruntime-common';
  export default ort;
}
