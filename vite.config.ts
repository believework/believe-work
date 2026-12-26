import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    target: 'esnext',
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
});
