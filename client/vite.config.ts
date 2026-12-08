import { defineConfig } from 'vite';

export default defineConfig({
  server: { fs: { allow: ['..'] } }, // the client imports game rules from ../shared
});
