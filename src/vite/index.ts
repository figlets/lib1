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

export interface FigletsVitePlugin {
  name: string;
  config: () => Record<string, unknown>;
}

export default function figlets(): FigletsVitePlugin {
  return {
    name: "figlets",
    config: () => ({
      worker: { format: "es" },
      resolve: { dedupe: ["react", "react-dom", "three", "@react-three/fiber"] },
      optimizeDeps: {
        exclude: ["@figlets/lib1", "h5wasm"],
        include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "three", "@react-three/fiber"],
      },
    }),
  };
}
