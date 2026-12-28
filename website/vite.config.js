import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Local-first companion website. No backend, no proxy: dictionaries and sample
// files are served from public/ so the app works fully offline.
// The production build is emitted directly into the extension, so the site ships
// bundled and needs no Node.js, local server, or terminal.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "../extension/site",
    emptyOutDir: true
  },
  server: { port: 5173 },
  preview: { port: 4173 }
});
