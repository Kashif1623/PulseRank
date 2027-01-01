import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

/**
 * Development only. On Vercel, /api/<name> is the function in api/<name>.ts. The dev server has no Vercel, so this runs the same
 * file (with the same classic request/response handler) for /api/<name>, and answers a clean 404 when there is no such function.
 * Without it the dev server would try to serve the function's source as a browser module.
 */
function devApi(): Plugin {
  return {
    name: 'pulserank-dev-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const m = /^\/api\/([a-z0-9-]+)(?:\?.*)?$/i.exec(req.url ?? '')
        if (!m) return next()
        try {
          const mod = await server.ssrLoadModule(`/api/${m[1]}.ts`)
          await mod.default(req, res)
        } catch (e) {
          server.config.logger.warn(`[pulserank-dev-api] /api/${m[1]}: ${e instanceof Error ? e.message : String(e)}`)
          res.statusCode = 404
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end('{"ok":false,"error":"not_available"}')
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), nodePolyfills(), devApi()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      '@tanstack/react-query',
      'wagmi',
      'wagmi/chains',
      'wagmi/connectors',
      'viem',
      'viem/chains',
      'connectkit',
      'framer-motion',
      'lucide-react',
      'sonner',
      'clsx',
      'tailwind-merge',
      'vite-plugin-node-polyfills/shims/buffer',
      'vite-plugin-node-polyfills/shims/global',
      'vite-plugin-node-polyfills/shims/process',
    ],
  },
  build: {
    // Docs and the AI assistant are lazy-loaded from App.tsx, so they ship as separate files.
    chunkSizeWarningLimit: 1400,
  },
  server: {
    allowedHosts: true,
    cors: true,
  },
})
