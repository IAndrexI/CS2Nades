<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useCaptureStudioStore, deriveThrowAndMovementFromKeys } from '../../stores/captureStudioStore'
import { useCs2ServerStore } from '../../stores/cs2ServerStore'
import { useMapStore } from '../../stores/mapStore'
import { useLineupStore } from '../../stores/lineupStore'
import VectorMapBlueprint from '../map/VectorMapBlueprint.vue'
import {
  clientToSvgRadarPct,
  computeTrajectoryArc,
  formatSetPosCommand,
  getDefaultZForMap,
  radarToWorldCoords,
  resolveRadarFloor
} from '../../core/radar/coordinateEngine'
import { snapPointToMapBounds } from '../../core/radar/mapBounds'
import type { GrenadeType, MouseClickType, MovementType, Point2D, RadarFloorId, TeamSide, ThrowType } from '../../types'
import {
  Camera,
  Check,
  Crosshair,
  Download,
  Eye,
  Film,
  Keyboard,
  MapPin,
  Monitor,
  MonitorOff,
  Radio,
  RotateCcw,
  Save,
  Square,
  Target,
  Trash2,
  Upload,
  Video,
  ZoomIn
} from 'lucide-vue-next'

export interface CaptureFormBridge {
  title: string
  mapId: string
  grenadeType: GrenadeType
  side: TeamSide
  throwType: ThrowType
  movementType: MovementType
  movementDetails: string
  clickType: MouseClickType
  startLocation: string
  endLocation: string
  site: 'A' | 'B' | 'Mid' | 'Spawn' | 'General'
  originCoords: Point2D
  landingCoords: Point2D
  standingScreenshot: string
  aimScreenshot: string
  aimZoomScreenshot: string
  keysScreenshot: string
  keysPressed: string[]
  landingScreenshot: string
  imageUrl: string
  videoUrl: string
  consoleCommand: string
  cs2Pos?: { x: number; y: number; z: number; pitch?: number; yaw?: number; roll?: number }
  landingWorldCoords?: { x: number; y: number; z: number }
}

const props = defineProps<{
  formData: CaptureFormBridge
  isActive: boolean
}>()

const emit = defineEmits<{
  (e: 'sync-origin-from-pos', payload: { worldPos: { x: number; y: number; z: number; pitch?: number; yaw?: number; roll?: number }; radarCoords: Point2D; consoleCommand: string; radarFloor?: RadarFloorId }): void
  (e: 'sync-landing-coords', payload: { radarCoords: Point2D; worldPos?: { x: number; y: number; z: number } }): void
  (e: 'upload-image-file', payload: { file: File; slot: 'standing' | 'aim' | 'landing' }): void
  (e: 'upload-video-file', file: File): void
  (e: 'preview-image', url: string): void
  (e: 'save-lineup'): void
}>()

const studio = useCaptureStudioStore()
const cs2Store = useCs2ServerStore()
const mapStore = useMapStore()
const lineupStore = useLineupStore()

const liveVideoRef = ref<HTMLVideoElement | null>(null)
const quickRadarSvgRef = ref<SVGSVGElement | null>(null)
const radarPickTarget = ref<'origin' | 'landing'>('origin')
const showAimZoomPreview = ref(false)
const isListeningKeys = ref(false)
const showInGameKitInfo = ref(false)

const currentMapInfo = computed(() => {
  return mapStore.availableMaps.find((m) => m.id === props.formData.mapId) || mapStore.currentMap
})

const currentActiveFloor = computed<RadarFloorId | undefined>(() => {
  return currentMapInfo.value.radarFloors && currentMapInfo.value.radarFloors.length > 0
    ? lineupStore.activeFloorId
    : undefined
})

const renderedOrigin = computed<Point2D>(() => {
  const s = snapPointToMapBounds(props.formData.mapId, props.formData.originCoords, currentActiveFloor.value)
  return { x: s.x, y: s.y }
})

const renderedLanding = computed<Point2D>(() => {
  const s = snapPointToMapBounds(props.formData.mapId, props.formData.landingCoords, currentActiveFloor.value)
  return { x: s.x, y: s.y }
})

const trajectoryArc = computed(() => computeTrajectoryArc(renderedOrigin.value, renderedLanding.value))

// Attach live MediaStream to compact miniature video preview
function bindStreamToPreview() {
  const el = liveVideoRef.value
  const stream = studio.getLiveStream()
  if (el) {
    el.srcObject = stream
    if (stream) {
      el.play().catch(() => {})
    }
  }
}

watch(
  () => [studio.isGameConnected, liveVideoRef.value, props.isActive],
  () => {
    bindStreamToPreview()
  },
  { flush: 'post' }
)

// Guided single-button progress computation
const completedStepsCount = computed(() => {
  let c = 0
  if (props.formData.standingScreenshot) c++
  if (props.formData.aimScreenshot) c++
  if (props.formData.keysScreenshot) c++
  if (props.formData.landingScreenshot) c++
  return c
})

const nextGuidedAction = computed<{
  step: 'standing' | 'aim' | 'landing' | 'save'
  label: string
  sublabel: string
}>(() => {
  if (!props.formData.standingScreenshot) {
    return {
      step: 'standing',
      label: 'Capture 1. Standing Spot',
      sublabel: 'Stand at your throw spot in CS2 and click once'
    }
  }
  if (!props.formData.aimScreenshot) {
    return {
      step: 'aim',
      label: 'Capture 2. Aim Lineup Spot',
      sublabel: 'Place crosshair on lineup landmark (auto-saves 2.6x zoom)'
    }
  }
  if (!props.formData.landingScreenshot) {
    return {
      step: 'landing',
      label: 'Capture 4. Final Landing Spot',
      sublabel: 'Throw the grenade and capture where it blooms or lands'
    }
  }
  return {
    step: 'save',
    label: 'Save & Sync Lineup to Website',
    sublabel: 'All 4 lineup cards ready — saves to Personal Book & server'
  }
})

// Keys selection & automatic visual Keys-To-Press card rendering
const KEYBOARD_OPTIONS = [
  { id: 'W', label: 'W', hint: 'Forward' },
  { id: 'A', label: 'A', hint: 'Left' },
  { id: 'S', label: 'S', hint: 'Back' },
  { id: 'D', label: 'D', hint: 'Right' },
  { id: 'SHIFT', label: 'Shift', hint: 'Walk' },
  { id: 'CTRL', label: 'Ctrl', hint: 'Crouch' },
  { id: 'SPACE', label: 'Space', hint: 'Jump' }
] as const

const CLICK_OPTIONS: { id: MouseClickType; label: string; short: string }[] = [
  { id: 'left', label: 'Left Click', short: 'M1' },
  { id: 'right', label: 'Right Click', short: 'M2' },
  { id: 'both', label: 'Left + Right', short: 'M1+M2' }
]

async function regenerateKeysCard(uploadToServer = false) {
  const derived = deriveThrowAndMovementFromKeys(props.formData.keysPressed, props.formData.clickType)
  props.formData.throwType = derived.throwType
  props.formData.movementType = derived.movementType
  if (!props.formData.movementDetails.trim()) {
    props.formData.movementDetails = derived.summary
  }
  const cardImg = await studio.generateAndUploadKeysImage({
    keys: props.formData.keysPressed,
    clickType: props.formData.clickType,
    throwType: props.formData.throwType,
    movementType: props.formData.movementType,
    movementDetails: props.formData.movementDetails || derived.summary,
    title: props.formData.title || `${currentMapInfo.value.name} ${props.formData.grenadeType.toUpperCase()}`,
    upload: uploadToServer
  })
  if (cardImg) {
    props.formData.keysScreenshot = cardImg
  }
}

function toggleKeyCap(keyId: string) {
  const list = [...props.formData.keysPressed]
  const idx = list.indexOf(keyId)
  if (idx >= 0) list.splice(idx, 1)
  else list.push(keyId)
  props.formData.keysPressed = list
  const derived = deriveThrowAndMovementFromKeys(list, props.formData.clickType)
  props.formData.movementDetails = derived.summary
  regenerateKeysCard(false)
}

function setMouseClick(clickType: MouseClickType) {
  props.formData.clickType = clickType
  const derived = deriveThrowAndMovementFromKeys(props.formData.keysPressed, clickType)
  props.formData.movementDetails = derived.summary
  regenerateKeysCard(false)
}

function applyKeyPreset(preset: 'stand_m1' | 'jumpthrow' | 'w_jumpthrow' | 'crouch_m1' | 'right_click' | 'both_jump') {
  if (preset === 'stand_m1') {
    props.formData.keysPressed = []
    props.formData.clickType = 'left'
  } else if (preset === 'jumpthrow') {
    props.formData.keysPressed = ['SPACE']
    props.formData.clickType = 'left'
  } else if (preset === 'w_jumpthrow') {
    props.formData.keysPressed = ['W', 'SPACE']
    props.formData.clickType = 'left'
  } else if (preset === 'crouch_m1') {
    props.formData.keysPressed = ['CTRL']
    props.formData.clickType = 'left'
  } else if (preset === 'right_click') {
    props.formData.keysPressed = []
    props.formData.clickType = 'right'
  } else if (preset === 'both_jump') {
    props.formData.keysPressed = ['SPACE']
    props.formData.clickType = 'both'
  }
  const derived = deriveThrowAndMovementFromKeys(props.formData.keysPressed, props.formData.clickType)
  props.formData.movementDetails = derived.summary
  regenerateKeysCard(false)
}

// Live keyboard combo listener ("Listen Keys")
function handleLiveKeyDown(e: KeyboardEvent) {
  if (!isListeningKeys.value) return
  if (e.key === 'Escape') {
    isListeningKeys.value = false
    return
  }
  e.preventDefault()
  const mapped =
    e.code === 'Space'
      ? 'SPACE'
      : e.key === 'Shift'
        ? 'SHIFT'
        : e.key === 'Control'
          ? 'CTRL'
          : ['w', 'a', 's', 'd'].includes(e.key.toLowerCase())
            ? e.key.toUpperCase()
            : null
  if (mapped && !props.formData.keysPressed.includes(mapped)) {
    props.formData.keysPressed = [...props.formData.keysPressed, mapped]
    const derived = deriveThrowAndMovementFromKeys(props.formData.keysPressed, props.formData.clickType)
    props.formData.movementDetails = derived.summary
    regenerateKeysCard(false)
  }
}

function toggleKeyListening() {
  if (!isListeningKeys.value) {
    props.formData.keysPressed = []
    isListeningKeys.value = true
  } else {
    isListeningKeys.value = false
  }
}

// Capture a frame for Standing / Aim / Landing
async function handleCaptureSlot(slot: 'standing' | 'aim' | 'landing') {
  const result = await studio.captureFrameForSlot(slot, props.formData.mapId, props.formData.throwType)
  if (!result) return

  if (slot === 'standing') {
    props.formData.standingScreenshot = result.imageUrl
    if (!props.formData.imageUrl) props.formData.imageUrl = result.imageUrl
  } else if (slot === 'aim') {
    props.formData.aimScreenshot = result.imageUrl
    props.formData.imageUrl = result.imageUrl
    if (result.aimZoomUrl) {
      props.formData.aimZoomScreenshot = result.aimZoomUrl
    }
  } else if (slot === 'landing') {
    props.formData.landingScreenshot = result.imageUrl
  }

  // Auto-apply live CS2 GSI / Clipboard coordinates
  if (result.position) {
    if (result.position.mapId && result.position.mapId !== props.formData.mapId) {
      props.formData.mapId = result.position.mapId
    }
    if (result.position.grenadeType) {
      props.formData.grenadeType = result.position.grenadeType
    }
    if (result.position.side) {
      props.formData.side = result.position.side
    }

    if (slot === 'standing' || slot === 'aim') {
      emit('sync-origin-from-pos', {
        worldPos: result.position.worldPos,
        radarCoords: result.position.radarCoords,
        consoleCommand: result.position.consoleCommand,
        radarFloor: result.position.radarFloor
      })
      if (result.estimatedLanding && !props.formData.landingScreenshot) {
        emit('sync-landing-coords', { radarCoords: result.estimatedLanding })
      }
    } else if (slot === 'landing') {
      const origin = props.formData.cs2Pos
      const movedDist = origin
        ? Math.hypot(result.position.worldPos.x - origin.x, result.position.worldPos.y - origin.y)
        : 999
      if (movedDist > 120) {
        emit('sync-landing-coords', {
          radarCoords: result.position.radarCoords,
          worldPos: {
            x: result.position.worldPos.x,
            y: result.position.worldPos.y,
            z: result.position.worldPos.z
          }
        })
      }
    }
  }

  // Ensure Keys card is generated at least once
  if (!props.formData.keysScreenshot) {
    await regenerateKeysCard(false)
  }

  // Auto-generate clean title if blank
  if (!props.formData.title.trim()) {
    const nadeLabel =
      props.formData.grenadeType === 'he'
        ? 'HE'
        : props.formData.grenadeType.charAt(0).toUpperCase() + props.formData.grenadeType.slice(1)
    const startPart = props.formData.startLocation.trim()
    const endPart = props.formData.endLocation.trim()
    props.formData.title =
      startPart && endPart
        ? `${endPart} ${nadeLabel} from ${startPart}`
        : `${currentMapInfo.value.name} ${nadeLabel} Lineup`
  }
}

async function handleGuidedPrimaryButton() {
  const action = nextGuidedAction.value
  if (action.step === 'save') {
    await handleSaveAndSync()
    return
  }
  await handleCaptureSlot(action.step)
}

async function handleToggleRecording() {
  if (studio.isRecording) {
    const url = await studio.stopVideoRecording()
    if (url) {
      props.formData.videoUrl = url
    }
  } else {
    await studio.startVideoRecording((autoUrl) => {
      props.formData.videoUrl = autoUrl
    })
  }
}

async function handleSaveAndSync() {
  if (studio.isRecording) {
    const url = await studio.stopVideoRecording()
    if (url) props.formData.videoUrl = url
  }
  // Upload the visual keys card PNG cleanly before saving
  await regenerateKeysCard(true)
  if (!props.formData.title.trim()) {
    const nadeLabel =
      props.formData.grenadeType === 'he'
        ? 'HE'
        : props.formData.grenadeType.charAt(0).toUpperCase() + props.formData.grenadeType.slice(1)
    props.formData.title = `${currentMapInfo.value.name} ${nadeLabel} (${props.formData.originCoords.x}%, ${props.formData.originCoords.y}%)`
  }
  emit('save-lineup')
}

function handleQuickRadarClick(e: MouseEvent) {
  if (!quickRadarSvgRef.value) return
  const pt = clientToSvgRadarPct(quickRadarSvgRef.value, e.clientX, e.clientY, true)
  if (!pt) return
  const snapped = snapPointToMapBounds(props.formData.mapId, pt, currentActiveFloor.value)
  const target = e.shiftKey ? 'landing' : radarPickTarget.value
  if (target === 'origin') {
    const z = props.formData.cs2Pos?.z ?? getDefaultZForMap(props.formData.mapId, currentActiveFloor.value)
    const world = radarToWorldCoords(props.formData.mapId, { x: snapped.x, y: snapped.y }, z)
    const pitch = props.formData.cs2Pos?.pitch ?? 0
    const yaw = props.formData.cs2Pos?.yaw ?? 0
    const nextWorldPos = { x: world.x, y: world.y, z: world.z, pitch, yaw, roll: 0 }
    props.formData.originCoords = { x: snapped.x, y: snapped.y }
    emit('sync-origin-from-pos', {
      worldPos: nextWorldPos,
      radarCoords: { x: snapped.x, y: snapped.y },
      consoleCommand: formatSetPosCommand(nextWorldPos),
      radarFloor: currentActiveFloor.value
    })
  } else {
    const z = getDefaultZForMap(props.formData.mapId, currentActiveFloor.value)
    const world = radarToWorldCoords(props.formData.mapId, { x: snapped.x, y: snapped.y }, z)
    emit('sync-landing-coords', {
      radarCoords: { x: snapped.x, y: snapped.y },
      worldPos: { x: world.x, y: world.y, z: world.z }
    })
  }
}

function handleFileInput(e: Event, slot: 'standing' | 'aim' | 'landing') {
  const input = e.target as HTMLInputElement
  if (input.files && input.files[0]) {
    emit('upload-image-file', { file: input.files[0], slot })
    input.value = ''
  }
}

function handleVideoInput(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files && input.files[0]) {
    emit('upload-video-file', input.files[0])
    input.value = ''
  }
}

function downloadAutoSetupKit() {
  window.open('/api/cs2/sync-kit/setup.bat', '_blank')
}

function downloadHotkeyBridge() {
  window.open('/api/cs2/sync-kit/bridge.ps1', '_blank')
}

function downloadGsiCfg() {
  window.open('/api/cs2/sync-kit/gsi.cfg', '_blank')
}

function formatTimer(secs: number): string {
  const m = Math.floor(secs / 60).toString().padStart(2, '0')
  const s = (secs % 60).toString().padStart(2, '0')
  return `${m}:${s}`
}

// React to live inbound captures from CS2 Hotkey Bridge (F8/F9/F10/F7/F11) or Phone Deck Remote!
watch(
  () => studio.lastInboundEvent,
  async (evt) => {
    if (!evt) return
    if (evt.mapId && evt.mapId !== props.formData.mapId) {
      props.formData.mapId = evt.mapId
    }
    if (evt.grenadeType) {
      props.formData.grenadeType = evt.grenadeType
    }

    if (evt.step === 'standing') {
      if (evt.imageUrl) {
        props.formData.standingScreenshot = evt.imageUrl
        if (!props.formData.imageUrl) props.formData.imageUrl = evt.imageUrl
        if (evt.worldPos && evt.radarCoords) {
          emit('sync-origin-from-pos', {
            worldPos: evt.worldPos,
            radarCoords: evt.radarCoords,
            consoleCommand: `setpos_exact ${evt.worldPos.x.toFixed(2)} ${evt.worldPos.y.toFixed(2)} ${evt.worldPos.z.toFixed(2)}; setang ${(evt.worldPos.pitch || 0).toFixed(2)} ${(evt.worldPos.yaw || 0).toFixed(2)} 0.00`,
            radarFloor: evt.radarFloor || resolveRadarFloor(props.formData.mapId, evt.worldPos.z)
          })
        }
      } else {
        // Triggered from Phone Remote without image -> grab directly from connected CS2 window!
        await handleCaptureSlot('standing')
      }
    } else if (evt.step === 'aim') {
      if (evt.imageUrl) {
        props.formData.aimScreenshot = evt.imageUrl
        props.formData.imageUrl = evt.imageUrl
        if (evt.worldPos && evt.radarCoords) {
          emit('sync-origin-from-pos', {
            worldPos: evt.worldPos,
            radarCoords: evt.radarCoords,
            consoleCommand: `setpos_exact ${evt.worldPos.x.toFixed(2)} ${evt.worldPos.y.toFixed(2)} ${evt.worldPos.z.toFixed(2)}; setang ${(evt.worldPos.pitch || 0).toFixed(2)} ${(evt.worldPos.yaw || 0).toFixed(2)} 0.00`,
            radarFloor: evt.radarFloor || resolveRadarFloor(props.formData.mapId, evt.worldPos.z)
          })
        }
      } else {
        await handleCaptureSlot('aim')
      }
    } else if (evt.step === 'landing') {
      if (evt.imageUrl) {
        props.formData.landingScreenshot = evt.imageUrl
        if (evt.radarCoords) {
          emit('sync-landing-coords', {
            radarCoords: evt.radarCoords,
            worldPos: evt.worldPos ? { x: evt.worldPos.x, y: evt.worldPos.y, z: evt.worldPos.z } : undefined
          })
        }
      } else {
        await handleCaptureSlot('landing')
      }
    } else if (evt.step === 'record_toggle') {
      await handleToggleRecording()
    } else if (evt.step === 'save') {
      await handleSaveAndSync()
    }
  }
)

onMounted(() => {
  window.addEventListener('keydown', handleLiveKeyDown)
  bindStreamToPreview()
  if (!props.formData.keysScreenshot) {
    regenerateKeysCard(false)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleLiveKeyDown)
})
</script>

<template>
  <div class="flex flex-col gap-4 animate-fade-in">
    <!-- TOP LIVE CS2 CONNECTION & 1-BUTTON ACTION BAR -->
    <div class="p-4 rounded-2xl bg-slate-950/90 border border-white/[0.08] flex flex-col gap-3.5 shadow-xl">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <!-- Connection Status + Mini Live Preview -->
        <div class="flex items-center gap-3 min-w-0">
          <div class="relative w-24 h-14 rounded-xl overflow-hidden bg-slate-900 border border-white/[0.1] shrink-0 flex items-center justify-center">
            <video
              v-show="studio.isGameConnected"
              ref="liveVideoRef"
              autoplay
              muted
              playsinline
              class="w-full h-full object-cover"
            ></video>
            <div v-if="!studio.isGameConnected" class="flex flex-col items-center gap-0.5 text-slate-500">
              <Monitor class="w-4 h-4" />
              <span class="text-[9px] font-medium">No Feed</span>
            </div>
            <span
              v-if="studio.isRecording"
              class="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-rose-600 text-[9px] font-bold text-white flex items-center gap-1"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
              {{ formatTimer(studio.recordingSeconds) }}
            </span>
          </div>

          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-semibold text-white tracking-tight">
                Built-In CS2 Lineup Capture Studio
              </h3>
              <span
                :class="[
                  'px-2 py-0.5 rounded-full text-[10px] font-medium border flex items-center gap-1',
                  studio.isGameConnected
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-white/[0.04] text-slate-400 border-white/[0.08]'
                ]"
              >
                <span
                  :class="['w-1.5 h-1.5 rounded-full', studio.isGameConnected ? 'bg-emerald-400' : 'bg-slate-500']"
                ></span>
                {{ studio.isGameConnected ? studio.gameWindowLabel : 'Game Window Not Linked' }}
              </span>
              <span
                :class="[
                  'px-2 py-0.5 rounded-full text-[10px] font-medium border flex items-center gap-1',
                  cs2Store.gsiConnected
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                    : 'bg-white/[0.04] text-slate-400 border-white/[0.08]'
                ]"
              >
                <Radio class="w-3 h-3" />
                {{
                  cs2Store.gsiConnected
                    ? `CS2 Live: ${cs2Store.liveTelemetry.mapId.toUpperCase()}${cs2Store.liveTelemetry.activeGrenadeType ? ' • ' + cs2Store.liveTelemetry.activeGrenadeType : ''}`
                    : 'CS2 GSI Ready'
                }}
              </span>
            </div>
            <p class="text-[11px] text-slate-400 mt-0.5">
              Connect CS2 once, stand in-game, and press 1 button to save Standing, Aim, Keys, Landing images + optional recording.
            </p>
          </div>
        </div>

        <!-- Connection & In-Game Bridge Controls -->
        <div class="flex flex-wrap items-center gap-2">
          <button
            v-if="!studio.isGameConnected"
            type="button"
            @click="studio.connectGameWindow()"
            :disabled="studio.isBusy"
            class="px-3.5 py-2 rounded-xl bg-white text-slate-950 hover:bg-slate-200 font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
          >
            <Monitor class="w-3.5 h-3.5" />
            <span>Connect CS2 Window</span>
          </button>
          <button
            v-else
            type="button"
            @click="studio.disconnectGameWindow()"
            class="px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-slate-200 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <MonitorOff class="w-3.5 h-3.5 text-rose-400" />
            <span>Disconnect</span>
          </button>

          <button
            type="button"
            @click="showInGameKitInfo = !showInGameKitInfo"
            class="px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-slate-200 font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download class="w-3.5 h-3.5 text-amber-400" />
            <span>In-Game Hotkeys (F8-F11)</span>
          </button>
        </div>
      </div>

      <!-- COLLAPSIBLE ZERO-ALT-TAB IN-GAME HOTKEY BRIDGE KIT -->
      <div
        v-if="showInGameKitInfo"
        class="p-3.5 rounded-xl bg-slate-900/90 border border-amber-500/30 flex flex-col gap-2.5 text-[11px]"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="font-semibold text-white">No Alt-Tabbing: Stand in CS2 &amp; Press F8 / F9 / F10 / F11</div>
            <div class="text-slate-400 mt-0.5">
              100% VAC-safe native Windows capture + official Valve GSI. Auto-installs into your CS2 <code class="text-amber-300 font-mono">cfg</code> folder with this exact website URL baked in.
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              @click="downloadAutoSetupKit"
              class="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Download class="w-3.5 h-3.5" />
              <span>1-Click CS2 Auto-Setup (.bat)</span>
            </button>
            <button
              type="button"
              @click="downloadGsiCfg"
              class="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 font-medium text-[11px] cursor-pointer"
            >
              GSI .cfg
            </button>
            <button
              type="button"
              @click="downloadHotkeyBridge"
              class="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 font-medium text-[11px] cursor-pointer"
            >
              Bridge .ps1
            </button>
          </div>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-1.5 font-mono text-[10px]">
          <div class="px-2 py-1.5 rounded-lg bg-slate-950 border border-white/[0.06] text-slate-300">
            <span class="text-sky-400 font-bold">F8</span> Standing Spot
          </div>
          <div class="px-2 py-1.5 rounded-lg bg-slate-950 border border-white/[0.06] text-slate-300">
            <span class="text-amber-400 font-bold">F9</span> Aim Crosshair
          </div>
          <div class="px-2 py-1.5 rounded-lg bg-slate-950 border border-white/[0.06] text-slate-300">
            <span class="text-emerald-400 font-bold">F10</span> Landing Spot
          </div>
          <div class="px-2 py-1.5 rounded-lg bg-slate-950 border border-white/[0.06] text-slate-300">
            <span class="text-rose-400 font-bold">F7</span> Toggle Record
          </div>
          <div class="px-2 py-1.5 rounded-lg bg-slate-950 border border-white/[0.06] text-slate-300">
            <span class="text-white font-bold">F11</span> Save &amp; Sync
          </div>
        </div>
      </div>

      <!-- PRIMARY 1-BUTTON GUIDED CAPTURE ACTION STRIP -->
      <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <button
          type="button"
          @click="handleGuidedPrimaryButton"
          :disabled="studio.isBusy"
          :class="[
            'flex-1 px-4 py-3 rounded-xl font-semibold text-xs sm:text-sm flex items-center justify-between gap-3 transition-all cursor-pointer shadow-lg',
            nextGuidedAction.step === 'save'
              ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
              : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
          ]"
        >
          <div class="flex items-center gap-2.5 text-left">
            <Save v-if="nextGuidedAction.step === 'save'" class="w-4 h-4 shrink-0" />
            <Camera v-else class="w-4 h-4 shrink-0" />
            <div>
              <div class="font-bold leading-tight">{{ nextGuidedAction.label }}</div>
              <div class="text-[11px] opacity-80 font-medium">{{ nextGuidedAction.sublabel }}</div>
            </div>
          </div>
          <span class="px-2.5 py-1 rounded-lg bg-black/15 font-mono text-[11px] font-bold shrink-0">
            {{ completedStepsCount }}/4 Ready
          </span>
        </button>

        <!-- OPTIONAL BUILT-IN VIDEO RECORD BUTTON -->
        <button
          type="button"
          @click="handleToggleRecording"
          :disabled="studio.isBusy"
          :class="[
            'px-4 py-3 rounded-xl font-semibold text-xs flex items-center justify-center gap-2 border transition-all cursor-pointer shrink-0',
            studio.isRecording
              ? 'bg-rose-600 hover:bg-rose-500 border-rose-400 text-white'
              : 'bg-white/[0.05] hover:bg-white/[0.1] border-white/[0.1] text-slate-200'
          ]"
        >
          <Square v-if="studio.isRecording" class="w-3.5 h-3.5 fill-current" />
          <Video v-else class="w-4 h-4 text-rose-400" />
          <div class="text-left">
            <div class="leading-tight">
              {{ studio.isRecording ? `Stop Recording (${formatTimer(studio.recordingSeconds)})` : 'Record Throw Clip' }}
            </div>
            <div class="text-[10px] opacity-70 font-normal">
              {{ formData.videoUrl ? 'Clip attached — click to retake' : 'Optional built-in recorder' }}
            </div>
          </div>
        </button>
      </div>

      <!-- STATUS TOAST INSIDE STUDIO -->
      <div
        v-if="studio.statusMessage"
        :class="[
          'px-3 py-2 rounded-xl border text-[11px] font-medium flex items-center justify-between gap-2',
          studio.statusTone === 'success'
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            : studio.statusTone === 'error'
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              : studio.statusTone === 'warning'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                : 'bg-sky-500/10 border-sky-500/30 text-sky-300'
        ]"
      >
        <span>{{ studio.statusMessage }}</span>
      </div>
    </div>

    <!-- 4 REQUIRED VISUAL CARDS: STANDING, AIM LINEUP, KEYS TO PRESS, FINAL LANDING -->
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
      <!-- CARD 1: STANDING SPOT -->
      <div
        class="p-3.5 rounded-2xl bg-slate-950/85 border flex flex-col gap-2.5 transition-colors"
        :class="formData.standingScreenshot ? 'border-emerald-500/40' : 'border-white/[0.08]'"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-5 h-5 rounded-md bg-sky-500/15 text-sky-300 font-mono font-bold text-[11px] flex items-center justify-center">1</span>
            <span class="font-semibold text-white text-xs flex items-center gap-1.5">
              <MapPin class="w-3.5 h-3.5 text-sky-400" />
              <span>Standing Spot</span>
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class="text-[10px] font-mono text-slate-400">
              {{ formData.originCoords.x }}%, {{ formData.originCoords.y }}%
            </span>
            <button
              type="button"
              @click="handleCaptureSlot('standing')"
              :disabled="studio.isBusy"
              class="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border border-sky-500/35 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Camera class="w-3 h-3" />
              <span>{{ formData.standingScreenshot ? 'Retake' : 'Capture' }}</span>
            </button>
          </div>
        </div>

        <div
          v-if="formData.standingScreenshot"
          class="relative aspect-video rounded-xl overflow-hidden border border-white/[0.08] group bg-slate-900"
        >
          <img :src="formData.standingScreenshot" alt="Standing spot" class="w-full h-full object-cover" />
          <div class="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
            <button
              type="button"
              @click="emit('preview-image', formData.standingScreenshot)"
              class="p-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
              title="Preview"
            >
              <Eye class="w-4 h-4" />
            </button>
            <button
              type="button"
              @click="formData.standingScreenshot = ''"
              class="p-2 rounded-lg bg-rose-600 text-white hover:bg-rose-500 cursor-pointer"
              title="Remove"
            >
              <Trash2 class="w-4 h-4" />
            </button>
          </div>
        </div>
        <div
          v-else
          class="aspect-video rounded-xl border border-dashed border-white/[0.12] bg-slate-900/50 flex flex-col items-center justify-center gap-2 p-4 text-center"
        >
          <MapPin class="w-6 h-6 text-slate-500" />
          <div class="text-xs font-medium text-slate-300">Where you need to stand</div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              @click="handleCaptureSlot('standing')"
              class="px-3 py-1.5 rounded-lg bg-sky-500 text-slate-950 font-semibold text-[11px] cursor-pointer"
            >
              Grab from CS2
            </button>
            <label class="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 font-medium text-[11px] cursor-pointer flex items-center gap-1">
              <Upload class="w-3 h-3" />
              <span>File</span>
              <input type="file" accept="image/*" class="hidden" @change="handleFileInput($event, 'standing')" />
            </label>
          </div>
        </div>
      </div>

      <!-- CARD 2: WHERE TO LINEUP (AIM SPOT + 2.6x ZOOM) -->
      <div
        class="p-3.5 rounded-2xl bg-slate-950/85 border flex flex-col gap-2.5 transition-colors"
        :class="formData.aimScreenshot ? 'border-amber-500/45' : 'border-white/[0.08]'"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-5 h-5 rounded-md bg-amber-500/15 text-amber-300 font-mono font-bold text-[11px] flex items-center justify-center">2</span>
            <span class="font-semibold text-white text-xs flex items-center gap-1.5">
              <Crosshair class="w-3.5 h-3.5 text-amber-400" />
              <span>Where to Lineup (Aim)</span>
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <button
              v-if="formData.aimZoomScreenshot"
              type="button"
              @click="showAimZoomPreview = !showAimZoomPreview"
              :class="[
                'px-2 py-1 rounded-lg text-[10px] font-semibold border flex items-center gap-1 cursor-pointer',
                showAimZoomPreview
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-white/[0.05] text-slate-300 border-white/[0.1]'
              ]"
            >
              <ZoomIn class="w-3 h-3" />
              <span>2.6x</span>
            </button>
            <button
              type="button"
              @click="handleCaptureSlot('aim')"
              :disabled="studio.isBusy"
              class="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/35 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Camera class="w-3 h-3" />
              <span>{{ formData.aimScreenshot ? 'Retake' : 'Capture' }}</span>
            </button>
          </div>
        </div>

        <div
          v-if="formData.aimScreenshot"
          class="relative aspect-video rounded-xl overflow-hidden border border-white/[0.08] group bg-slate-900"
        >
          <img
            :src="showAimZoomPreview && formData.aimZoomScreenshot ? formData.aimZoomScreenshot : formData.aimScreenshot"
            alt="Aim lineup spot"
            class="w-full h-full object-cover"
          />
          <div class="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
            <button
              type="button"
              @click="emit('preview-image', showAimZoomPreview && formData.aimZoomScreenshot ? formData.aimZoomScreenshot : formData.aimScreenshot)"
              class="p-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
              title="Preview"
            >
              <Eye class="w-4 h-4" />
            </button>
            <button
              type="button"
              @click="formData.aimScreenshot = ''; formData.aimZoomScreenshot = ''"
              class="p-2 rounded-lg bg-rose-600 text-white hover:bg-rose-500 cursor-pointer"
              title="Remove"
            >
              <Trash2 class="w-4 h-4" />
            </button>
          </div>
        </div>
        <div
          v-else
          class="aspect-video rounded-xl border border-dashed border-white/[0.12] bg-slate-900/50 flex flex-col items-center justify-center gap-2 p-4 text-center"
        >
          <Crosshair class="w-6 h-6 text-slate-500" />
          <div class="text-xs font-medium text-slate-300">Crosshair reference point (auto-crops 2.6x zoom)</div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              @click="handleCaptureSlot('aim')"
              class="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-semibold text-[11px] cursor-pointer"
            >
              Grab from CS2
            </button>
            <label class="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 font-medium text-[11px] cursor-pointer flex items-center gap-1">
              <Upload class="w-3 h-3" />
              <span>File</span>
              <input type="file" accept="image/*" class="hidden" @change="handleFileInput($event, 'aim')" />
            </label>
          </div>
        </div>
      </div>

      <!-- CARD 3: WHAT KEYS TO PRESS (INTERACTIVE + AUTO-GENERATED KEYS IMAGE) -->
      <div
        class="p-3.5 rounded-2xl bg-slate-950/85 border flex flex-col gap-2.5 transition-colors"
        :class="formData.keysScreenshot ? 'border-purple-500/40' : 'border-white/[0.08]'"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-5 h-5 rounded-md bg-purple-500/15 text-purple-300 font-mono font-bold text-[11px] flex items-center justify-center">3</span>
            <span class="font-semibold text-white text-xs flex items-center gap-1.5">
              <Keyboard class="w-3.5 h-3.5 text-purple-400" />
              <span>What Keys to Press</span>
            </span>
          </div>

          <div class="flex items-center gap-1.5">
            <button
              type="button"
              @click="toggleKeyListening"
              :class="[
                'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer',
                isListeningKeys
                  ? 'bg-purple-500 text-white border-purple-300 animate-pulse'
                  : 'bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 border-white/[0.1]'
              ]"
            >
              {{ isListeningKeys ? 'Press Keys... (Esc Stop)' : 'Listen Keys' }}
            </button>
            <button
              v-if="formData.keysScreenshot"
              type="button"
              @click="emit('preview-image', formData.keysScreenshot)"
              class="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 cursor-pointer"
              title="Preview generated Keys Image"
            >
              <Eye class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <!-- Quick Presets -->
        <div class="flex flex-wrap gap-1">
          <button type="button" @click="applyKeyPreset('stand_m1')" class="px-2 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-slate-300 cursor-pointer">Standing M1</button>
          <button type="button" @click="applyKeyPreset('jumpthrow')" class="px-2 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-slate-300 cursor-pointer">Jumpthrow</button>
          <button type="button" @click="applyKeyPreset('w_jumpthrow')" class="px-2 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-slate-300 cursor-pointer">W + Jumpthrow</button>
          <button type="button" @click="applyKeyPreset('crouch_m1')" class="px-2 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-slate-300 cursor-pointer">Crouch M1</button>
          <button type="button" @click="applyKeyPreset('both_jump')" class="px-2 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-slate-300 cursor-pointer">M1+M2 Jump</button>
          <button type="button" @click="applyKeyPreset('right_click')" class="px-2 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-slate-300 cursor-pointer">Right Click</button>
        </div>

        <!-- Interactive Keycap Grid + Mouse Selector -->
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="k in KEYBOARD_OPTIONS"
            :key="k.id"
            type="button"
            @click="toggleKeyCap(k.id)"
            :class="[
              'px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold border transition-all cursor-pointer',
              formData.keysPressed.includes(k.id)
                ? 'bg-amber-500 text-slate-950 border-amber-300 shadow-sm'
                : 'bg-slate-900 text-slate-400 border-white/[0.08] hover:text-white'
            ]"
          >
            {{ k.label }}
          </button>
          <div class="h-5 w-px bg-white/10 mx-0.5"></div>
          <button
            v-for="btn in CLICK_OPTIONS"
            :key="btn.id"
            type="button"
            @click="setMouseClick(btn.id)"
            :class="[
              'px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer',
              formData.clickType === btn.id
                ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow-sm'
                : 'bg-slate-900 text-slate-400 border-white/[0.08] hover:text-white'
            ]"
          >
            {{ btn.short }}
          </button>
        </div>

        <!-- Live Rendered Keys Card Thumbnail -->
        <div
          v-if="formData.keysScreenshot"
          class="relative aspect-[21/9] rounded-xl overflow-hidden border border-white/[0.08] bg-slate-900 cursor-pointer"
          @click="emit('preview-image', formData.keysScreenshot)"
        >
          <img :src="formData.keysScreenshot" alt="Keys to press card" class="w-full h-full object-cover" />
          <span class="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded bg-slate-950/85 text-[10px] font-medium text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
            <Check class="w-3 h-3" />
            Auto-saved as image
          </span>
        </div>
      </div>

      <!-- CARD 4: FINAL LANDING SPOT -->
      <div
        class="p-3.5 rounded-2xl bg-slate-950/85 border flex flex-col gap-2.5 transition-colors"
        :class="formData.landingScreenshot ? 'border-emerald-500/45' : 'border-white/[0.08]'"
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="w-5 h-5 rounded-md bg-emerald-500/15 text-emerald-300 font-mono font-bold text-[11px] flex items-center justify-center">4</span>
            <span class="font-semibold text-white text-xs flex items-center gap-1.5">
              <Target class="w-3.5 h-3.5 text-emerald-400" />
              <span>Final Landing Spot</span>
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class="text-[10px] font-mono text-slate-400">
              {{ formData.landingCoords.x }}%, {{ formData.landingCoords.y }}%
            </span>
            <button
              type="button"
              @click="handleCaptureSlot('landing')"
              :disabled="studio.isBusy"
              class="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/35 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Camera class="w-3 h-3" />
              <span>{{ formData.landingScreenshot ? 'Retake' : 'Capture' }}</span>
            </button>
          </div>
        </div>

        <div
          v-if="formData.landingScreenshot"
          class="relative aspect-video rounded-xl overflow-hidden border border-white/[0.08] group bg-slate-900"
        >
          <img :src="formData.landingScreenshot" alt="Landing result" class="w-full h-full object-cover" />
          <div class="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
            <button
              type="button"
              @click="emit('preview-image', formData.landingScreenshot)"
              class="p-2 rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer"
              title="Preview"
            >
              <Eye class="w-4 h-4" />
            </button>
            <button
              type="button"
              @click="formData.landingScreenshot = ''"
              class="p-2 rounded-lg bg-rose-600 text-white hover:bg-rose-500 cursor-pointer"
              title="Remove"
            >
              <Trash2 class="w-4 h-4" />
            </button>
          </div>
        </div>
        <div
          v-else
          class="aspect-video rounded-xl border border-dashed border-white/[0.12] bg-slate-900/50 flex flex-col items-center justify-center gap-2 p-4 text-center"
        >
          <Target class="w-6 h-6 text-slate-500" />
          <div class="text-xs font-medium text-slate-300">Where the smoke/molly/flash lands</div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              @click="handleCaptureSlot('landing')"
              class="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-[11px] cursor-pointer"
            >
              Grab from CS2
            </button>
            <label class="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-slate-200 font-medium text-[11px] cursor-pointer flex items-center gap-1">
              <Upload class="w-3 h-3" />
              <span>File</span>
              <input type="file" accept="image/*" class="hidden" @change="handleFileInput($event, 'landing')" />
            </label>
          </div>
        </div>
      </div>
    </div>

    <!-- OPTIONAL RECORDING PREVIEW & COMPACT METADATA + 1:1 RADAR VERIFICATION -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
      <!-- Left 7 Cols: Quick Details + Optional Video Clip -->
      <div class="lg:col-span-7 flex flex-col gap-3">
        <!-- Quick Lineup Details -->
        <div class="p-3.5 rounded-2xl bg-slate-950/85 border border-white/[0.08] flex flex-col gap-2.5">
          <div class="text-xs font-semibold text-white">Quick Lineup Info</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              v-model="formData.title"
              type="text"
              placeholder="Lineup Title (e.g. Window Smoke from T Spawn)"
              class="sm:col-span-2 bg-slate-900 border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
            />
            <select
              v-model="formData.mapId"
              class="bg-slate-900 border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-white font-medium focus:outline-none focus:border-amber-500"
            >
              <option v-for="m in mapStore.availableMaps" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
            <div class="grid grid-cols-2 gap-2">
              <select
                v-model="formData.grenadeType"
                class="bg-slate-900 border border-white/[0.08] rounded-xl px-2.5 py-2 text-xs text-white font-medium focus:outline-none focus:border-amber-500"
              >
                <option value="smoke">Smoke</option>
                <option value="flash">Flash</option>
                <option value="molotov">Molotov</option>
                <option value="he">HE</option>
                <option value="decoy">Decoy</option>
              </select>
              <select
                v-model="formData.side"
                class="bg-slate-900 border border-white/[0.08] rounded-xl px-2.5 py-2 text-xs text-white font-medium focus:outline-none focus:border-amber-500"
              >
                <option value="t">T Side</option>
                <option value="ct">CT Side</option>
                <option value="all">Both</option>
              </select>
            </div>
            <input
              v-model="formData.startLocation"
              type="text"
              placeholder="Standing Callout (e.g. T Spawn)"
              class="bg-slate-900 border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
            />
            <input
              v-model="formData.endLocation"
              type="text"
              placeholder="Landing Callout (e.g. Window)"
              class="bg-slate-900 border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>

        <!-- Optional Built-In Video Recording Card -->
        <div class="p-3.5 rounded-2xl bg-slate-950/85 border border-white/[0.08] flex flex-col gap-2.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Film class="w-4 h-4 text-rose-400" />
              <span class="text-xs font-semibold text-white">Lineup Throw Recording</span>
              <span class="px-2 py-0.5 rounded-full bg-white/[0.05] text-slate-400 text-[10px] font-medium">Optional</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                @click="handleToggleRecording"
                :class="[
                  'px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer',
                  studio.isRecording
                    ? 'bg-rose-600 text-white'
                    : 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35'
                ]"
              >
                <Square v-if="studio.isRecording" class="w-3 h-3 fill-current" />
                <Video v-else class="w-3 h-3" />
                <span>{{ studio.isRecording ? `Stop (${formatTimer(studio.recordingSeconds)})` : 'Record Clip' }}</span>
              </button>
              <label class="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300 text-[11px] font-medium cursor-pointer flex items-center gap-1">
                <Upload class="w-3 h-3" />
                <span>Upload</span>
                <input type="file" accept="video/*" class="hidden" @change="handleVideoInput" />
              </label>
            </div>
          </div>

          <div v-if="formData.videoUrl" class="relative rounded-xl overflow-hidden border border-white/[0.08] bg-black">
            <video :src="formData.videoUrl" controls playsinline class="w-full max-h-44 object-contain"></video>
            <button
              type="button"
              @click="formData.videoUrl = ''"
              class="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/85 hover:bg-rose-600 text-white cursor-pointer"
              title="Remove recording"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
          <p v-else class="text-[11px] text-slate-400">
            Click <strong>Record Clip</strong> to capture the throw directly from your CS2 window inside the app (up to 25s), or upload an existing MP4/WebM.
          </p>
        </div>
      </div>

      <!-- Right 5 Cols: 1:1 Radar Pin Check -->
      <div class="lg:col-span-5 p-3.5 rounded-2xl bg-slate-950/85 border border-white/[0.08] flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-white">1:1 Radar Pin Check</span>
          <div class="flex items-center gap-1 bg-slate-900 p-0.5 rounded-lg border border-white/[0.08] text-[10px]">
            <button
              type="button"
              @click="radarPickTarget = 'origin'"
              :class="[
                'px-2 py-1 rounded-md font-semibold cursor-pointer',
                radarPickTarget === 'origin' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
              ]"
            >
              Stand (O)
            </button>
            <button
              type="button"
              @click="radarPickTarget = 'landing'"
              :class="[
                'px-2 py-1 rounded-md font-semibold cursor-pointer',
                radarPickTarget === 'landing' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
              ]"
            >
              Land (X)
            </button>
          </div>
        </div>

        <div class="relative aspect-square w-full rounded-xl overflow-hidden border border-white/[0.08] bg-[#070a0f] cursor-crosshair">
          <svg
            ref="quickRadarSvgRef"
            :viewBox="currentMapInfo.viewBox || '0 0 1000 1000'"
            preserveAspectRatio="none"
            class="w-full h-full block"
            @click="handleQuickRadarClick"
          >
            <VectorMapBlueprint :map="currentMapInfo" />
            <path
              :d="trajectoryArc.pathData"
              fill="none"
              stroke="#f59e0b"
              stroke-width="3.5"
              stroke-dasharray="8 6"
              stroke-linecap="round"
            />
            <g :transform="`translate(${renderedOrigin.x * 10}, ${renderedOrigin.y * 10})`">
              <circle r="15" fill="#f59e0b" stroke="#090d16" stroke-width="3" />
              <text x="0" y="4.5" text-anchor="middle" fill="#090d16" font-size="12" font-weight="900">O</text>
            </g>
            <g :transform="`translate(${renderedLanding.x * 10}, ${renderedLanding.y * 10})`">
              <circle r="15" fill="#10b981" stroke="#090d16" stroke-width="3" />
              <line x1="-5" y1="-5" x2="5" y2="5" stroke="#090d16" stroke-width="2.5" />
              <line x1="5" y1="-5" x2="-5" y2="5" stroke="#090d16" stroke-width="2.5" />
            </g>
          </svg>
        </div>

        <div class="flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span>Stand: {{ renderedOrigin.x }}%, {{ renderedOrigin.y }}%</span>
          <span>Land: {{ renderedLanding.x }}%, {{ renderedLanding.y }}%</span>
        </div>
      </div>
    </div>
  </div>
</template>
