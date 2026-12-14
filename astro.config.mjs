import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

// Cross-origin isolation (SharedArrayBuffer for multithreaded WASM). GitHub Pages can't send headers, so production gets it
// from public/coi-serviceworker.js; dev and preview send the headers from middleware.
const isolate = {
  name: 'cross-origin-isolation',
  // Vite's `server.headers` skips pages rendered by Astro, so set them in middleware.
  configureServer: addHeaders,
  configurePreviewServer: addHeaders,
};

function addHeaders(server) {
  server.middlewares.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    next();
  });
}

// Served from https://<user>.github.io/<repo>/; change `base` if the repository isn't named "bandsaw".
export default defineConfig({
  site: 'https://ayoungblood.github.io',
  base: '/bandsaw',
  output: 'static',
  vite: {
    plugins: [isolate],
    resolve: {
      alias: {
        // The default export bundles the 29 MB wasm; this build loads it from `wasmPaths` (jsDelivr) instead.
        'onnxruntime-web/webgpu': fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs', import.meta.url)),
      },
    },
  },
});
