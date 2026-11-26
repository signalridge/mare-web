import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

// Served under /ui by the mare host; output goes straight into the plugin.
export default defineConfig({
  base: "/ui/",
  plugins: [tailwindcss(), solid()],
  build: { outDir: "../plugins/web-ui/dist", emptyOutDir: true },
  server: {
    // `mare --web-listen 127.0.0.1:7432` during development
    proxy: { "/rpc": { target: "ws://127.0.0.1:7432", ws: true } },
  },
});
