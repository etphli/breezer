const breezerRawCompilerWasm = "@BREEZER_RAW_COMPILER_WASM@";
let breezerRawCompiler;

function breezerCompileHostnames(text) {
  if (breezerRawCompiler === null || text.length > 8 * 1024 * 1024) {
    return;
  }
  try {
    if (breezerRawCompiler === undefined) {
      const bytes = Uint8Array.fromBase64(breezerRawCompilerWasm);
      const module = new WebAssembly.Module(bytes);
      breezerRawCompiler = new WebAssembly.Instance(module).exports;
    }
    const wasm = breezerRawCompiler;
    const capacity = text.length * 3;
    const input = wasm.reserve(capacity);
    if (input === 0) {
      return;
    }
    const target = new Uint8Array(wasm.memory.buffer, input, capacity);
    const { read, written } = new TextEncoder().encodeInto(text, target);
    if (read !== text.length) {
      return;
    }
    const count = wasm.compile(written);
    if (count === 0) {
      return;
    }
    const buffer = wasm.memory.buffer;
    const offsets = new Uint32Array(buffer, wasm.positions(), count * 2).slice();
    const bytes = new Uint8Array(buffer, wasm.records(), wasm.records_size());
    const records = new TextDecoder().decode(bytes).split("\n");
    if (records.length !== count + 1 || records.pop() !== "") {
      throw new Error("Unexpected raw compiler record count");
    }
    return { offsets, records };
  } catch {
    // Compilation can be unavailable under CSP or on an unsupported engine.
    // Nothing has reached the writer, so the original parser can process it all.
    breezerRawCompiler = null;
  }
}
