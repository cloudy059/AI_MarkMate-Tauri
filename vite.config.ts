import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'

const host = process.env.TAURI_DEV_HOST

export default defineConfig({
  plugins: [vue()],
  root: '.',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@core': resolve(__dirname, 'src/core')
    }
  },
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] }
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    // 打包前不批量删除 dist/assets（含 KaTeX 字体等 70+ 文件），避免重复构建触发批删保护。
    // 产物文件名带内容哈希，旧文件残留不影响运行；需要彻底清理时手动删除 dist 目录即可。
    emptyOutDir: false,
    chunkSizeWarningLimit: 1500
  }
})
