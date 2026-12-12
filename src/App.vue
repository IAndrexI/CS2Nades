<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Navbar from './components/layout/Navbar.vue'
import SpaceBackground from './components/common/SpaceBackground.vue'
import AuthModal from './components/auth/AuthModal.vue'
import GlobalConfirmModal from './components/common/GlobalConfirmModal.vue'
import VoiceCommandHub from './components/common/VoiceCommandHub.vue'
import AddLineupModal from './components/lineups/AddLineupModal.vue'
import { useAuthStore } from './stores/authStore'
import { useThemeStore } from './stores/themeStore'
import { useCompanionStore } from './stores/companionStore'
import { useVoiceStore } from './stores/voiceStore'
import { useLineupStore } from './stores/lineupStore'
import { useCs2ServerStore } from './stores/cs2ServerStore'
import { useCaptureStudioStore } from './stores/captureStudioStore'
import { Mic, Map as MapIcon, Layers, BookOpen, Grid, Monitor, Newspaper, WifiOff, Check, X } from 'lucide-vue-next'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const themeStore = useThemeStore()
const companionStore = useCompanionStore()
const voiceStore = useVoiceStore()
const lineupStore = useLineupStore()
const cs2ServerStore = useCs2ServerStore()
const captureStudioStore = useCaptureStudioStore()
void cs2ServerStore
void captureStudioStore

const realtimeToast = ref<{ title: string; timestamp: number } | null>(null)
let realtimeToastTimer: ReturnType<typeof setTimeout> | null = null

function dismissRealtimeToast() {
  realtimeToast.value = null
  if (realtimeToastTimer) {
    clearTimeout(realtimeToastTimer)
    realtimeToastTimer = null
  }
}

watch(
  () => lineupStore.lastRealtimeEvent,
  (evt) => {
    if (!evt) return
    if (realtimeToastTimer) {
      clearTimeout(realtimeToastTimer)
    }
    const title = evt.lineup?.title || (evt.type === 'deleted' ? 'Lineup Removed' : 'Library Updated')
    realtimeToast.value = { title, timestamp: evt.timestamp || Date.now() }
    realtimeToastTimer = setTimeout(() => {
      realtimeToast.value = null
      realtimeToastTimer = null
    }, 4000)
  }
)

const isStandaloneView = computed(() => {
  return route.path.startsWith('/remote') || 
         route.path.startsWith('/companion')
})

// Auto-detect mobile screen on load and resize only when layoutMode === 'auto'
function checkAutoMobile() {
  if (typeof window !== 'undefined' && themeStore.layoutMode === 'auto') {
    const isMobileViewport = window.innerWidth < 768
    themeStore.isPhoneMode = isMobileViewport
  }
}

onMounted(() => {
  checkAutoMobile()
  window.addEventListener('resize', checkAutoMobile)

  // Initialize companion socket & real-time lineup auto-sync
  companionStore.initSocket()
  lineupStore.initRealtimeSync?.()
})

onUnmounted(() => {
  window.removeEventListener('resize', checkAutoMobile)
  if (realtimeToastTimer) {
    clearTimeout(realtimeToastTimer)
    realtimeToastTimer = null
  }
})

// Close auth modal automatically once authenticated
watch(() => [authStore.isAuthenticated, isStandaloneView.value], ([isAuth, isStandalone]) => {
  if (isAuth || isStandalone) {
    authStore.isAuthModalOpen = false
  }
})
</script>

<template>
  <div 
    class="app-root relative min-h-screen text-slate-100 flex flex-col font-sans selection:bg-amber-500 selection:text-slate-950 transition-colors duration-200"
    :style="{ backgroundColor: themeStore.effectiveBgColor || themeStore.customBgColor }"
  >
    <SpaceBackground />
    <!-- NAVBAR (HIDDEN ON STANDALONE HUD & REMOTE) -->
    <Navbar v-if="!isStandaloneView" class="relative z-10" />

    <!-- FLOATING VOICE COMMAND HUD (DESKTOP NOTIFICATION) -->
    <Teleport to="body">
      <div 
        v-if="companionStore.lastVoiceFeedback"
        class="fixed top-16 left-1/2 -translate-x-1/2 z-[999999] flex items-center gap-3 px-4 py-2.5 bg-slate-900/95 backdrop-blur-xl border border-amber-500/60 rounded-2xl shadow-2xl text-xs animate-bounce"
      >
        <div class="p-1.5 bg-amber-500 text-slate-950 rounded-xl">
          <Mic class="w-4 h-4" />
        </div>
        <div class="flex flex-col">
          <span class="text-[10px] text-amber-400 font-mono font-bold uppercase">
            🎙️ Phone Voice Command: "{{ companionStore.lastVoiceFeedback.transcript }}"
          </span>
          <span class="text-white font-bold">
            {{ companionStore.lastVoiceFeedback.actionText }}
          </span>
        </div>
      </div>

      <!-- REAL-TIME LINEUP AUTO-SYNC TOAST -->
      <div
        v-if="realtimeToast"
        class="fixed top-20 right-4 z-[999998] max-w-[calc(100vw-2rem)] sm:max-w-sm flex items-center gap-2.5 px-3.5 py-2.5 bg-slate-900/95 backdrop-blur-xl border border-emerald-500/40 rounded-xl shadow-2xl text-xs text-white animate-fade-in"
      >
        <span class="flex items-center justify-center w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 flex-shrink-0">
          <Check class="w-3.5 h-3.5" />
        </span>
        <span class="font-semibold truncate">
          Synced: {{ realtimeToast.title }}
        </span>
        <button
          @click="dismissRealtimeToast"
          class="ml-1 text-slate-400 hover:text-white cursor-pointer flex-shrink-0"
          title="Dismiss"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>

      <!-- PHONE SLEEPING / STANDBY DESKTOP INDICATOR -->
      <div 
        v-if="companionStore.isPaired && companionStore.isPhoneSleeping"
        class="fixed bottom-4 right-4 z-[99999] flex items-center gap-2.5 px-3 py-2 bg-slate-900/90 backdrop-blur-md border border-slate-700/60 rounded-xl shadow-lg text-xs"
      >
        <span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span>
        <span class="text-slate-300 font-medium text-[11px]">💤 Phone in standby mode</span>
        <button
          @click="companionStore.disconnectPhone()"
          class="ml-1 flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 text-rose-400 hover:text-rose-200 border border-rose-500/50 text-[10px] font-bold transition-colors cursor-pointer"
          title="Disconnect paired phone"
        >
          <WifiOff class="w-3 h-3" />
          <span>Disconnect</span>
        </button>
      </div>
    </Teleport>

    <!-- MAIN VIEW ROUTER CONTENT -->
    <main class="flex-grow relative z-10" :class="themeStore.isPhoneMode && !isStandaloneView ? 'pb-16' : ''">
      <router-view />
    </main>

    <!-- DEDICATED MOBILE LAYOUT BOTTOM NAVIGATION BAR (WHEN PHONE MODE IS ACTIVE) -->
    <nav
      v-if="themeStore.isPhoneMode && !isStandaloneView"
      class="fixed bottom-0 inset-x-0 z-[99990] bg-slate-950/95 backdrop-blur-xl border-t border-slate-800 px-1.5 sm:px-2 py-1.5 flex items-center justify-around shadow-[0_-10px_30px_rgba(0,0,0,0.6)]"
    >
      <button
        @click="router.push('/')"
        :class="[
          'flex flex-col items-center gap-0.5 px-1.5 sm:px-2.5 py-1 rounded-xl text-[10px] font-bold transition-colors cursor-pointer',
          route.path === '/' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 hover:text-white'
        ]"
      >
        <MapIcon class="w-4 h-4" />
        <span>Radar</span>
      </button>

      <button
        @click="router.push('/strats')"
        :class="[
          'flex flex-col items-center gap-0.5 px-1.5 sm:px-2.5 py-1 rounded-xl text-[10px] font-bold transition-colors cursor-pointer',
          route.path === '/strats' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 hover:text-white'
        ]"
      >
        <BookOpen class="w-4 h-4" />
        <span>Executes</span>
      </button>

      <button
        @click="voiceStore.isPanelOpen = true; voiceStore.toggleListening()"
        :class="[
          'flex flex-col items-center gap-0.5 px-2 sm:px-3 py-1 rounded-xl text-[10px] font-black transition-all cursor-pointer border',
          voiceStore.isListening
            ? 'bg-rose-500 text-white border-rose-400 animate-pulse'
            : 'bg-amber-500 text-slate-950 border-amber-400'
        ]"
      >
        <Mic class="w-4 h-4" />
        <span>{{ voiceStore.isListening ? 'Listening' : 'Voice' }}</span>
      </button>

      <button
        @click="router.push('/callouts')"
        :class="[
          'flex flex-col items-center gap-0.5 px-1.5 sm:px-2.5 py-1 rounded-xl text-[10px] font-bold transition-colors cursor-pointer',
          route.path === '/callouts' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 hover:text-white'
        ]"
      >
        <Layers class="w-4 h-4" />
        <span>Callouts</span>
      </button>

      <button
        @click="router.push('/library')"
        :class="[
          'flex flex-col items-center gap-0.5 px-1.5 sm:px-2.5 py-1 rounded-xl text-[10px] font-bold transition-colors cursor-pointer',
          route.path === '/library' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 hover:text-white'
        ]"
      >
        <Grid class="w-4 h-4" />
        <span>Library</span>
      </button>

      <button
        @click="router.push('/updates')"
        :class="[
          'flex flex-col items-center gap-0.5 px-1.5 sm:px-2.5 py-1 rounded-xl text-[10px] font-bold transition-colors cursor-pointer',
          route.path === '/updates' ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 hover:text-white'
        ]"
      >
        <Newspaper class="w-4 h-4" />
        <span>Updates</span>
      </button>

      <button
        @click="themeStore.setLayoutMode('desktop')"
        class="flex flex-col items-center gap-0.5 px-1.5 sm:px-2 py-1 rounded-xl text-[10px] font-bold text-cyan-400 hover:bg-slate-900 transition-colors cursor-pointer"
        title="Switch back to Desktop Mode"
      >
        <Monitor class="w-4 h-4" />
        <span>Desktop</span>
      </button>
    </nav>

    <!-- VOICE NAVIGATION HUB (FLOATING HANDS-FREE MIC & COMMAND DRAWER) -->
    <VoiceCommandHub v-if="!isStandaloneView" />

    <!-- PROTUTECH CLEAN FOOTER (HIDDEN ON STANDALONE HUD) -->
    <footer v-if="!isStandaloneView" class="mt-auto border-t border-slate-900 bg-slate-950/80 py-5 text-xs text-slate-500">
      <div class="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3">
        <div class="flex items-center gap-2.5">
          <img src="/logo.png" alt="Protutech" class="w-5 h-5 rounded-md object-cover" />
          <span class="font-mono text-xs text-slate-300 font-bold">Protutech | CS2 nade</span>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-3 sm:gap-4 text-xs font-semibold">
          <a 
            href="https://github.com/IAndrexI/CS2Nades" 
            target="_blank" 
            rel="noopener noreferrer"
            class="text-slate-300 hover:text-white hover:underline flex items-center gap-1.5 font-bold transition-colors"
          >
            <svg class="w-4 h-4 fill-current" viewBox="0 0 24 24">
              <path fill-rule="evenodd" clip-rule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
            </svg>
            <span>GitHub</span>
          </a>

          <span class="text-slate-700 hidden sm:inline">•</span>

          <a 
            href="https://discord.gg/XEDqfYEW5h" 
            target="_blank" 
            rel="noopener noreferrer"
            class="text-[#5865F2] hover:text-[#7289da] hover:underline flex items-center gap-1.5 font-bold transition-colors"
          >
            <svg class="w-4 h-4 fill-current" viewBox="0 0 24 24">
              <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.894.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
            </svg>
            <span>Discord</span>
          </a>
          <span class="text-slate-700 hidden sm:inline">•</span>
          <span class="text-slate-500 font-mono">v2.0</span>
        </div>
      </div>
    </footer>

    <!-- GLOBAL AUTH MODAL -->
    <AuthModal />

    <!-- GLOBAL CREATE LINEUP & LIVE CAPTURE STUDIO MODAL -->
    <AddLineupModal v-if="!isStandaloneView" />

    <!-- GLOBAL CENTERED CONFIRMATION MODAL -->
    <GlobalConfirmModal />
  </div>
</template>
