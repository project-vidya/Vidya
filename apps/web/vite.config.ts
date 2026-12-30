import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  // The panel and the API share one address, so the login cookie stays on it and CORS stays closed
  // API_URL is set only inside Docker, where the panel must also listen beyond its own container
  server: { host: !!process.env.API_URL, port: 5173, proxy: { "/api": process.env.API_URL ?? "http://127.0.0.1:8900" } },
});
