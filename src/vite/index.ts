// Vite settings for apps that use @figlets/lib1:
//
//   import figlets from "@figlets/lib1/vite";
//   export default defineConfig({ plugins: [react(), figlets()] });
//
// - The library is shipped as ES modules and starts a Web Worker with
//   `new URL("./h5worker.js", import.meta.url)`; Vite's dependency pre-bundling
//   would break that URL, so @figlets/lib1 and h5wasm (which ships its own
//   wasm) are excluded from it. Their CommonJS-heavy dependencies are
//   pre-bundled explicitly instead.
// - Workers are built as ES modules.
// - React and three are deduplicated so every widget shares one copy.
// - Inside a WebContainer (e.g. App Builder), h5wasm is loaded from a CDN instead of being
//   bundled: WebContainers corrupt its large, non-ASCII file when they read it in chunks
//   during dev serving and builds.

export interface FigletsVitePlugin {
  name: string;
  config: () => Record<string, unknown>;
}

/** Must match the h5wasm version in package.json (pinned exactly). */
const H5WASM_CDN = "https://cdn.jsdelivr.net/npm/h5wasm@0.11.1/dist/esm/hdf5_hl.js";

export default function figlets(): FigletsVitePlugin {
  const proc = (globalThis as { process?: { versions?: Record<string, string | undefined> } }).process;
  const inWebContainer = !!proc?.versions?.webcontainer;
  return {
    name: "figlets",
    config: () => ({
      define: { __FIGLETS_H5WASM_URL__: JSON.stringify(inWebContainer ? H5WASM_CDN : "") },
      worker: { format: "es" },
      resolve: { dedupe: ["react", "react-dom", "three", "@react-three/fiber"] },
      optimizeDeps: {
        exclude: ["@figlets/lib1", "h5wasm"],
        include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "three", "@react-three/fiber"],
      },
    }),
  };
}
