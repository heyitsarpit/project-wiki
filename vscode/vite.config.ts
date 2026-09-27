import { defineConfig } from "vite-plus";

export default defineConfig({
  ssr: {
    noExternal: true,
    external: ["vscode", "fs-ext"],
  },
  build: {
    outDir: "vscode/dist",
    emptyOutDir: true,
    sourcemap: true,
    target: "node22",
    ssr: true,
    rollupOptions: {
      input: {
        extension: "src/vscode/extension.ts",
        server: "src/vscode/server.ts",
      },
      external: ["vscode", "fs-ext"],
      output: {
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name].js",
      },
    },
  },
});
