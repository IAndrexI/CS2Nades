<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLineupStore } from '../../stores/lineupStore'
import { useCs2ServerStore } from '../../stores/cs2ServerStore'
import { useCompanionStore } from '../../stores/companionStore'
import {
  AlertCircle,
  Check,
  Copy,
  Database,
  Download,
  Gamepad2,
  Link2,
  Radio,
  RefreshCw,
  Server,
  Smartphone,
  Upload,
  X
} from 'lucide-vue-next'

defineProps<{
  isOpen: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const lineupStore = useLineupStore()
const cs2Store = useCs2ServerStore()
const companionStore = useCompanionStore()

const importStatus = ref<{ message: string; success: boolean } | null>(null)
const syncCode = ref<string | null>(null)
const inputSyncCode = ref('')
const syncCodeFeedback = ref<{ message: string; success: boolean } | null>(null)
const isGeneratingCode = ref(false)
const isPullingCode = ref(false)
const copiedCode = ref(false)

const currentOrigin = computed(() => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin
  }
  return 'http://localhost:5000'
})

async function handleForceSync() {
  await lineupStore.syncWithServer()
}

async function handleGenerateSyncCode() {
  isGeneratingCode.value = true
  syncCodeFeedback.value = null
  const res = await lineupStore.createSyncCode()
  isGeneratingCode.value = false
  if (res.success && res.code) {
    syncCode.value = res.code
    syncCodeFeedback.value = {
      message: `Sync code ${res.code} generated (valid 6 hours). Enter it on any other PC or phone to merge your lineups.`,
      success: true
    }
  } else {
    syncCodeFeedback.value = {
      message: res.error || 'Failed to generate sync code.',
      success: false
    }
  }
}

async function handleCopySyncCode() {
  if (!syncCode.value) return
  try {
    await navigator.clipboard.writeText(syncCode.value)
    copiedCode.value = true
    setTimeout(() => {
      copiedCode.value = false
    }, 2000)
  } catch {
    // ignore
  }
}

async function handlePullSyncCode() {
  if (!inputSyncCode.value.trim()) return
  isPullingCode.value = true
  syncCodeFeedback.value = null
  const res = await lineupStore.pullSyncCode(inputSyncCode.value)
  isPullingCode.value = false
  if (res.success) {
    syncCodeFeedback.value = {
      message: `Synced ${res.count ?? 0} lineups cleanly to this device and pushed to the website server.`,
      success: true
    }
    inputSyncCode.value = ''
  } else {
    syncCodeFeedback.value = {
      message: res.error || 'Could not pull sync code.',
      success: false
    }
  }
}

function downloadAutoSetupKit() {
  window.open('/api/cs2/sync-kit/setup.bat', '_blank')
}

function downloadGsiCfg() {
  window.open('/api/cs2/sync-kit/gsi.cfg', '_blank')
}

function downloadHotkeyBridge() {
  window.open('/api/cs2/sync-kit/bridge.ps1', '_blank')
}

function handleExport() {
  const json = lineupStore.exportJSON()
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `cs2-stratbook-backup-${new Date().toISOString().split('T')[0]}.json`
  a.click()
  URL.revokeObjectURL(url)
}

function handleImportFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return

  const reader = new FileReader()
  reader.onload = async (event) => {
    const text = event.target?.result as string
    const res = lineupStore.importJSON(text)
    if (res.success) {
      await lineupStore.syncWithServer()
      importStatus.value = {
        message: `Imported ${res.count} lineups and synced to server.`,
        success: true
      }
    } else {
      importStatus.value = {
        message: `Import failed: ${res.error}`,
        success: false
      }
    }
  }
  reader.readAsText(file)
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen"
      class="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md overflow-y-auto animate-fade-in"
      @click.self="emit('close')"
    >
      <div class="relative w-full max-w-2xl my-auto bg-slate-900 border border-white/[0.1] rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <!-- HEADER -->
        <div class="flex items-center justify-between p-5 border-b border-white/[0.08] bg-slate-950/80 shrink-0">
          <div class="flex items-center gap-3">
            <div class="p-2.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-2xl">
              <RefreshCw class="w-5 h-5" :class="{ 'animate-spin': lineupStore.syncStatus === 'syncing' }" />
            </div>
            <div>
              <h2 class="text-base font-semibold tracking-tight text-white">Live Sync &amp; CS2 Link Hub</h2>
              <p class="text-xs text-slate-400">
                Automatic real-time sync between Counter-Strike 2, your browser, and paired phones
              </p>
            </div>
          </div>

          <button
            @click="emit('close')"
            class="p-2 text-slate-400 hover:text-white hover:bg-white/[0.06] rounded-xl transition-colors cursor-pointer"
          >
            <X class="w-5 h-5" />
          </button>
        </div>

        <!-- BODY -->
        <div class="p-5 sm:p-6 overflow-y-auto flex flex-col gap-4 text-xs text-slate-300">
          <!-- 1. LIVE CONNECTION STATUS ROW -->
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <!-- Website Server Sync -->
            <div class="p-3.5 rounded-2xl bg-slate-950/90 border border-white/[0.07] flex flex-col gap-1.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                  <Server class="w-3.5 h-3.5 text-emerald-400" />
                  Website Server
                </span>
                <span
                  :class="[
                    'w-2 h-2 rounded-full',
                    lineupStore.syncStatus === 'synced'
                      ? 'bg-emerald-400'
                      : lineupStore.syncStatus === 'syncing'
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-rose-400'
                  ]"
                ></span>
              </div>
              <div class="text-sm font-semibold text-white">
                {{
                  lineupStore.syncStatus === 'syncing'
                    ? 'Syncing...'
                    : lineupStore.syncStatus === 'offline'
                      ? 'Offline Queue'
                      : 'Live Synced'
                }}
              </div>
              <div class="text-[10px] text-slate-400">
                {{
                  lineupStore.pendingSyncCount > 0
                    ? `${lineupStore.pendingSyncCount} change(s) queued for auto-retry`
                    : lineupStore.lastSyncTime
                      ? `Updated ${lineupStore.lastSyncTime}`
                      : `${lineupStore.customLineups.length} personal lineups`
                }}
              </div>
            </div>

            <!-- CS2 Game Link -->
            <div class="p-3.5 rounded-2xl bg-slate-950/90 border border-white/[0.07] flex flex-col gap-1.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                  <Gamepad2 class="w-3.5 h-3.5 text-amber-400" />
                  CS2 Game Link
                </span>
                <span
                  :class="[
                    'w-2 h-2 rounded-full',
                    cs2Store.gsiConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'
                  ]"
                ></span>
              </div>
              <div class="text-sm font-semibold text-white">
                {{ cs2Store.gsiConnected ? cs2Store.liveTelemetry.mapId.toUpperCase() : 'Ready to Link' }}
              </div>
              <div class="text-[10px] text-slate-400 truncate">
                {{
                  cs2Store.gsiConnected
                    ? `Live GSI • ${cs2Store.liveTelemetry.activeGrenadeType || 'Active'}`
                    : 'Run 1-Click Auto-Setup below'
                }}
              </div>
            </div>

            <!-- Phone Deck -->
            <div class="p-3.5 rounded-2xl bg-slate-950/90 border border-white/[0.07] flex flex-col gap-1.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                  <Smartphone class="w-3.5 h-3.5 text-sky-400" />
                  Phone Deck
                </span>
                <span
                  :class="[
                    'w-2 h-2 rounded-full',
                    companionStore.isPaired ? 'bg-emerald-400' : 'bg-slate-600'
                  ]"
                ></span>
              </div>
              <div class="text-sm font-semibold text-white">
                {{ companionStore.isPaired ? companionStore.pairedDeviceName || 'Paired' : 'Not Paired' }}
              </div>
              <div class="text-[10px] text-slate-400">
                Deck code: <code class="font-mono text-amber-300">{{ companionStore.pairingCode }}</code>
              </div>
            </div>
          </div>

          <!-- 1-CLICK FORCE SYNC ACTION -->
          <div class="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/25">
            <div class="min-w-0">
              <div class="font-semibold text-white">Connected to {{ currentOrigin }}</div>
              <div class="text-[11px] text-slate-300">
                Every lineup you capture or edit automatically pushes to your server and all open devices.
              </div>
            </div>
            <button
              @click="handleForceSync"
              :disabled="lineupStore.isSyncing"
              class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': lineupStore.isSyncing }" />
              <span>{{ lineupStore.isSyncing ? 'Syncing...' : 'Sync Now' }}</span>
            </button>
          </div>

          <!-- 2. 1-CLICK CS2 AUTO-SETUP & IN-GAME HOTKEY SYNC KIT -->
          <div class="p-4 rounded-2xl bg-slate-950/90 border border-amber-500/30 flex flex-col gap-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <Radio class="w-4 h-4 text-amber-400" />
                <span class="font-semibold text-white text-sm">1-Click CS2 In-Game Sync Kit</span>
              </div>
              <span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-medium">
                100% VAC-Safe
              </span>
            </div>
            <p class="text-[11px] text-slate-400 leading-relaxed">
              Automatically installs Valve Game State Integration (<code class="text-amber-300 font-mono">gamestate_integration_cs2nades.cfg</code> pointed straight to <code class="text-slate-200 font-mono">{{ currentOrigin }}</code>), practice grenade binds, and the 1-button <code class="text-amber-300 font-mono">F8 / F9 / F10 / F11</code> capture bridge so standing in CS2 syncs directly to your website without Alt-Tabbing.
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <button
                @click="downloadAutoSetupKit"
                class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer shadow"
              >
                <Download class="w-3.5 h-3.5" />
                <span>Download 1-Click CS2 Auto-Setup (.bat)</span>
              </button>
              <button
                @click="downloadGsiCfg"
                class="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] text-slate-200 font-medium text-xs cursor-pointer"
              >
                GSI Config Only
              </button>
              <button
                @click="downloadHotkeyBridge"
                class="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] text-slate-200 font-medium text-xs cursor-pointer"
              >
                Hotkey Bridge (.ps1)
              </button>
            </div>
          </div>

          <!-- 3. 1-CLICK CROSS-DEVICE SYNC CODE -->
          <div class="p-4 rounded-2xl bg-slate-950/90 border border-white/[0.08] flex flex-col gap-3">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <Link2 class="w-4 h-4 text-sky-400" />
                <span class="font-semibold text-white">Instant Device Sync Code</span>
              </div>
              <button
                @click="handleGenerateSyncCode"
                :disabled="isGeneratingCode"
                class="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/35 font-semibold text-[11px] cursor-pointer"
              >
                {{ isGeneratingCode ? 'Generating...' : 'Generate 6-Digit Code' }}
              </button>
            </div>

            <div v-if="syncCode" class="flex items-center justify-between p-2.5 rounded-xl bg-slate-900 border border-sky-500/35">
              <span class="font-mono text-base font-bold tracking-[0.25em] text-sky-300 pl-2">{{ syncCode }}</span>
              <button
                @click="handleCopySyncCode"
                class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Check v-if="copiedCode" class="w-3.5 h-3.5 text-emerald-400" />
                <Copy v-else class="w-3.5 h-3.5" />
                <span>{{ copiedCode ? 'Copied' : 'Copy Code' }}</span>
              </button>
            </div>

            <div class="flex items-center gap-2">
              <input
                v-model="inputSyncCode"
                type="text"
                maxlength="8"
                placeholder="Enter sync code from another device..."
                @keyup.enter="handlePullSyncCode"
                class="flex-1 bg-slate-900 border border-white/[0.08] rounded-xl px-3 py-2 font-mono uppercase text-xs text-white focus:outline-none focus:border-sky-500"
              />
              <button
                @click="handlePullSyncCode"
                :disabled="isPullingCode || !inputSyncCode.trim()"
                class="px-3.5 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-white font-semibold text-xs cursor-pointer disabled:opacity-40"
              >
                {{ isPullingCode ? 'Syncing...' : 'Pull Lineups' }}
              </button>
            </div>

            <div
              v-if="syncCodeFeedback"
              :class="[
                'p-2.5 rounded-xl text-[11px] font-medium flex items-center gap-2',
                syncCodeFeedback.success
                  ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25'
                  : 'bg-rose-500/10 text-rose-300 border border-rose-500/25'
              ]"
            >
              <Check v-if="syncCodeFeedback.success" class="w-3.5 h-3.5 shrink-0" />
              <AlertCircle v-else class="w-3.5 h-3.5 shrink-0" />
              <span>{{ syncCodeFeedback.message }}</span>
            </div>
          </div>

          <!-- 4. BACKUP EXPORT / IMPORT JSON -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              @click="handleExport"
              class="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 hover:bg-slate-950 border border-white/[0.08] transition-colors cursor-pointer text-left"
            >
              <div class="flex items-center gap-2.5">
                <Database class="w-4 h-4 text-slate-400" />
                <div>
                  <div class="font-semibold text-white">Export JSON Backup</div>
                  <div class="text-[10px] text-slate-400">Save local file copy</div>
                </div>
              </div>
              <Download class="w-4 h-4 text-slate-400" />
            </button>

            <label class="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950/70 hover:bg-slate-950 border border-white/[0.08] transition-colors cursor-pointer">
              <div class="flex items-center gap-2.5">
                <Upload class="w-4 h-4 text-amber-400" />
                <div>
                  <div class="font-semibold text-white">Import JSON Backup</div>
                  <div class="text-[10px] text-slate-400">Merge &amp; push to server</div>
                </div>
              </div>
              <span class="text-[11px] font-medium text-amber-400">Browse</span>
              <input type="file" accept=".json" @change="handleImportFile" class="hidden" />
            </label>
          </div>

          <div
            v-if="importStatus"
            :class="[
              'p-2.5 rounded-xl text-[11px] font-medium flex items-center gap-2',
              importStatus.success
                ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25'
                : 'bg-rose-500/10 text-rose-300 border border-rose-500/25'
            ]"
          >
            <Check v-if="importStatus.success" class="w-3.5 h-3.5 shrink-0" />
            <AlertCircle v-else class="w-3.5 h-3.5 shrink-0" />
            <span>{{ importStatus.message }}</span>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
