import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [tailwindcss()],
  build: {
    target: 'esnext',
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
});
