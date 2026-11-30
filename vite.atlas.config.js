/* The atlas page: one HTML file, like the explorer's, which is copied beside the data
   directory that scripts/build-atlas.mjs writes. It fetches that data at run time, so
   nothing about a project is baked into it.

     npm run build:atlas                              # writes dist-atlas/index.html
     npm run atlas -- graph.json.gz site/             # the page and its data, in site/ */
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  root: "src/atlas",
  plugins: [svelte(), viteSingleFile()],
  build: {
    outDir: "../../dist-atlas",
    emptyOutDir: true,
    target: "es2022",
    cssCodeSplit: false,
    assetsInlineLimit: 100000000,
    reportCompressedSize: false,
  },
});
