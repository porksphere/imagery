import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  // The workspace root holds the phone app's React and lucide-react beside it, so lucide resolved
  // that copy while the app used its own: two Reacts, and every icon threw on a null dispatcher.
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    proxy: { '/api': `http://localhost:${process.env.IMAGERY_PORT ?? 4100}` },
  },
})
