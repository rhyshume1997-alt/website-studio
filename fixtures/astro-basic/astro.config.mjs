// @ts-check
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  integrations: [react()],
  // Tailwind is used only by src/pages/tailwind.astro (slice C2 tests).
  vite: { plugins: [tailwindcss()] },
});
