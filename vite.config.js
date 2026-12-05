import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { parseServers } from './src/utils/serverPool.js'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['WEBRTC_', 'SERVERS'])
  return {
    define: {
      __WEBRTC_DEBUG__: JSON.stringify(env.WEBRTC_DEBUG || ''),
      __SERVERS__: JSON.stringify(parseServers(env.SERVERS)),
    },
    plugins: [react()],
    server: {
      port: 5173,
    },
    build: {
      // Сохраняем браузерные цели сборки Vite 5.
      target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'],
      rolldownOptions: {
        output: {
          assetFileNames: ({ names }) => /\.(?:woff2?|ttf|otf|eot)$/i.test(names[0] ?? '')
            ? 'assets/[name][extname]'
            : 'assets/[name]-[hash][extname]',
          codeSplitting: {
            groups: [
              { name: 'vendor-hls', test: /\/node_modules\/hls\.js\// },
              { name: 'vendor-react', test: /\/node_modules\/(?:react|react-dom|react-router|scheduler|@fontsource)\// },
            ],
          },
        },
      },
    },
  }
})
