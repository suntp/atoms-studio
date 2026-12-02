import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'atoms-initial-appearance',
      transformIndexHtml(html) {
        const script = readFileSync(new URL('./src/appearance-controller.js', import.meta.url), 'utf8');
        return html.replace('<!-- atoms-appearance -->', () => '<script>' + script + '</script>');
      },
    },
  ],
});
