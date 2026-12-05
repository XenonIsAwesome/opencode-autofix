import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { fileURLToPath } from "node:url";
export default defineConfig({ root: fileURLToPath(new URL(".", import.meta.url)), plugins: [solid()], resolve: { alias: { "@opencode/plugin/gui/review": fileURLToPath(new URL("./review-stub.ts", import.meta.url)), "@opencode/plugin/gui": fileURLToPath(new URL("./stub.ts", import.meta.url)) } }, server: { port: 4810, fs: { strict: false } } });
