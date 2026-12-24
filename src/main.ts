import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import App from './App.vue'
import { initTheme } from './core/theme'
import './styles/base.css'
import 'katex/dist/katex.min.css'

void initTheme()

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/sidebar' },
    { path: '/sidebar', component: () => import('./views/sidebar/SidebarView.vue') },
    { path: '/correction', component: () => import('./views/correction/CorrectionView.vue') },
    { path: '/history', component: () => import('./views/history/HistoryView.vue') },
    { path: '/analysis', component: () => import('./views/analysis/AnalysisView.vue') },
    { path: '/richtext', component: () => import('./views/richtext/RichTextView.vue') },
    { path: '/overlay', component: () => import('./views/overlay/OverlayView.vue') }
  ]
})

createApp(App).use(router).mount('#app')
