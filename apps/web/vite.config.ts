import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: { dedupe: ["react", "react-dom"] },
  optimizeDeps: {
    include: ["react", "react-dom", "react-dom/client", "recharts"],
  },
  server: {
    proxy: Object.fromEntries(
      ["/api", "/docs", "/health", "/ready", "/openapi.json"].map((path) => [
        path,
        {
          target: process.env.TOMATO_API_PROXY ?? "http://127.0.0.1:3000",
          // The API checks the browser Origin against the frontend's Host.
          changeOrigin: false,
        },
      ]),
    ),
  },
});
