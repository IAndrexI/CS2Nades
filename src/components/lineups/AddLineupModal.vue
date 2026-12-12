<script setup lang="ts">
import { ref, reactive, watch, computed, onMounted, onUnmounted } from 'vue'
import { useLineupStore } from '../../stores/lineupStore'
import { useMapStore } from '../../stores/mapStore'
import { useAuthStore } from '../../stores/authStore'
import { useThemeStore } from '../../stores/themeStore'
import { useCs2ServerStore } from '../../stores/cs2ServerStore'
import NadeIcon from '../common/NadeIcon.vue'
import VectorMapBlueprint from '../map/VectorMapBlueprint.vue'
import LiveCaptureStudioPanel from './LiveCaptureStudioPanel.vue'
import type {
  GrenadeType,
  MouseClickType,
  MovementType,
  Point2D,
  RadarFloorId,
  TeamSide,
  ThrowType,
  TickrateType
} from '../../types'
import {
  parseCS2Pos,
  worldToRadarCoords,
  radarToWorldCoords,
  formatSetposCommand
} from '../../utils/coordinateMapper'
import {
  clientToSvgRadarPct,
  computeTrajectoryArc,
  getDefaultZForMap,
  resolveRadarFloor
} from '../../core/radar/coordinateEngine'
import { isPointInMapBounds, snapPointToMapBounds } from '../../core/radar/mapBounds'
import { findNearestCallout } from '../../data/mapsData'
import { parseQuickLineupInput } from '../../utils/quickLineupParser'
import {
  openWindowsSnippingTool,
  captureScreenFrame,
  downloadShareXCustomUploader
} from '../../utils/screenCapture'
import axios from 'axios'
import {
  X,
  MapPin,
  Crosshair,
  Plus,
  Trash2,
  Check,
  Video,
  Image as ImageIcon,
  Share2,
  Lock,
  Terminal,
  Upload,
  Clipboard,
  Eye,
  Sparkles,
  Layers,
  FileText,
  Zap,
  Film,
  HelpCircle,
  Camera,
  Scissors,
  AlertTriangle,
  ShieldCheck,
  Tag,
  Download,
  Monitor
} from 'lucide-vue-next'

const lineupStore = useLineupStore()
const mapStore = useMapStore()
const authStore = useAuthStore()
const themeStore = useThemeStore()
const cs2ServerStore = useCs2ServerStore()

void cs2ServerStore

const activeTab = ref<'capture' | 'basics' | 'position' | 'screenshots' | 'guide'>('capture')

const quickFillText = ref<string>('')
const rawCS2PosInput = ref<string>('')
const parsedPosStatus = ref<{
  success: boolean
  warning?: string
  message: string
  details?: {
    posX: number
    posY: number
    posZ: number
    pitch?: number
    yaw?: number
    radarX: number
    radarY: number
  }
} | null>(null)

const isUploadingImage = ref<boolean>(false)
const selectedImagePreview = ref<string | null>(null)

const formData = reactive({
  title: '',
  mapId: mapStore.currentMapId,
  grenadeType: 'smoke' as GrenadeType,
  side: 't' as TeamSide,
  throwType: 'jumpthrow' as ThrowType,
  movementType: 'stationary' as MovementType,
  movementDetails: '',
  clickType: 'left' as MouseClickType,
  tickrate: 'cs2_subtick' as TickrateType,
  startLocation: '',
  endLocation: '',
  site: 'A' as 'A' | 'B' | 'Mid' | 'Spawn' | 'General',
  originCoords: { x: 50, y: 50 },
  landingCoords: { x: 50, y: 30 },
  curveOffset: 0,
  isTeamShared: true,
  videoUrl: '',
  imageUrl: '',
  aimScreenshot: '',
  aimZoomScreenshot: '',
  keysScreenshot: '',
  keysPressed: ['SPACE'] as string[],
  standingScreenshot: '',
  landingScreenshot: '',
  description: '',
  instructions: [''],
  consoleCommand: '',
  cs2Pos: undefined as
    | { x: number; y: number; z: number; pitch?: number; yaw?: number; roll?: number }
    | undefined,
  landingWorldCoords: undefined as { x: number; y: number; z: number } | undefined,
  difficulty: 'easy' as 'easy' | 'medium' | 'hard',
  tags: ''
})

// Current map radar info
const currentMapInfo = computed(() => {
  return mapStore.availableMaps.find((m) => m.id === formData.mapId) || mapStore.currentMap
})

const currentActiveFloor = computed<RadarFloorId | undefined>(() => {
  return currentMapInfo.value.radarFloors && currentMapInfo.value.radarFloors.length > 0
    ? lineupStore.activeFloorId
    : undefined
})

// Interactive 1:1 Mini-Radar Picker State
const pickerTarget = ref<'origin' | 'landing'>('origin')
const showPickerCallouts = ref<boolean>(false)
const miniRadarSvgRef = ref<SVGSVGElement | null>(null)
const miniRadarCursor = ref<Point2D | null>(null)
const miniRadarBoundsWarning = ref<string | null>(null)
let boundsWarningTimer: ReturnType<typeof setTimeout> | null = null

const isMiniCursorInBounds = computed(() =>
  miniRadarCursor.value
    ? isPointInMapBounds(formData.mapId, miniRadarCursor.value, currentActiveFloor.value)
    : true
)

const miniCursorCallout = computed(() => {
  if (!miniRadarCursor.value) return null
  return findNearestCallout(formData.mapId, miniRadarCursor.value, currentActiveFloor.value)
})

const isOriginInBounds = computed(() =>
  isPointInMapBounds(formData.mapId, formData.originCoords, currentActiveFloor.value)
)

const isLandingInBounds = computed(() =>
  isPointInMapBounds(formData.mapId, formData.landingCoords, currentActiveFloor.value)
)

const renderedOriginCoords = computed<Point2D>(() => {
  const s = snapPointToMapBounds(formData.mapId, formData.originCoords, currentActiveFloor.value)
  return { x: s.x, y: s.y }
})

const renderedLandingCoords = computed<Point2D>(() => {
  const s = snapPointToMapBounds(formData.mapId, formData.landingCoords, currentActiveFloor.value)
  return { x: s.x, y: s.y }
})

const pickerTrajectory = computed(() =>
  computeTrajectoryArc(renderedOriginCoords.value, renderedLandingCoords.value)
)

function setBoundsWarning(msg: string) {
  miniRadarBoundsWarning.value = msg
  if (boundsWarningTimer) clearTimeout(boundsWarningTimer)
  boundsWarningTimer = setTimeout(() => {
    miniRadarBoundsWarning.value = null
  }, 5500)
}

function snapCoordForMap(pt: Point2D): { coords: Point2D; wasOutOfBounds: boolean } {
  const snapped = snapPointToMapBounds(formData.mapId, pt, currentActiveFloor.value)
  return {
    coords: { x: Number(snapped.x.toFixed(2)), y: Number(snapped.y.toFixed(2)) },
    wasOutOfBounds: snapped.wasOutOfBounds
  }
}

function validateAndSnapExistingCoords(showWarn = true) {
  const safeOrigin = snapCoordForMap(formData.originCoords)
  const safeLanding = snapCoordForMap(formData.landingCoords)
  let changed = false
  if (safeOrigin.wasOutOfBounds) {
    formData.originCoords = safeOrigin.coords
    updateFromRadarOrigin(false)
    changed = true
  }
  if (safeLanding.wasOutOfBounds) {
    formData.landingCoords = safeLanding.coords
    updateFromRadarLanding(false)
    changed = true
  }
  if (changed && showWarn) {
    setBoundsWarning('⚠️ Adjusted coordinates to nearest playable spot inside map bounds.')
  }
}

// Sync main background radar automatically whenever formData.mapId changes
watch(
  () => formData.mapId,
  (id) => {
    if (id && mapStore.currentMapId !== id) {
      mapStore.setMap(id)
    }
    if (rawCS2PosInput.value) {
      processCS2PosInput(rawCS2PosInput.value)
    } else {
      validateAndSnapExistingCoords(false)
    }
  }
)

// Watch modal open/close to sync active map & radar draft points or edit payload
watch(
  () => lineupStore.isAddModalOpen,
  (open) => {
    if (open) {
      miniRadarBoundsWarning.value = null
      if (lineupStore.isEditMode && lineupStore.editingLineup) {
        const l = lineupStore.editingLineup
        formData.title = l.title
        formData.mapId = l.mapId
        if (l.radarFloor) lineupStore.activeFloorId = l.radarFloor
        formData.grenadeType = l.grenadeType
        formData.side = l.side
        formData.throwType = l.throwType
        formData.movementType = l.movementType || 'stationary'
        formData.movementDetails = l.movementDetails || ''
        formData.clickType = l.clickType || 'left'
        formData.tickrate = l.tickrate
        formData.startLocation = l.startLocation
        formData.endLocation = l.endLocation
        formData.site = l.site || 'A'
        formData.originCoords = snapCoordForMap(l.originCoords).coords
        formData.landingCoords = snapCoordForMap(l.landingCoords).coords
        formData.curveOffset = l.curveOffset || 0
        formData.isTeamShared = l.isTeamShared ?? true
        formData.videoUrl = l.videoUrl || ''
        formData.imageUrl = l.imageUrl || ''
        formData.aimScreenshot = l.aimScreenshot || ''
        formData.aimZoomScreenshot = l.aimZoomScreenshot || ''
        formData.keysScreenshot = l.keysScreenshot || ''
        formData.keysPressed = Array.isArray(l.keysPressed) ? [...l.keysPressed] : ['SPACE']
        formData.standingScreenshot = l.standingScreenshot || ''
        formData.landingScreenshot = l.landingScreenshot || ''
        formData.description = l.description || ''
        formData.instructions = l.instructions?.length ? [...l.instructions] : ['']
        formData.consoleCommand = l.consoleCommand || ''
        formData.cs2Pos = l.cs2Pos ? { ...l.cs2Pos } : undefined
        formData.landingWorldCoords = l.landingWorldCoords ? { ...l.landingWorldCoords } : undefined
        formData.difficulty = l.difficulty || 'easy'
        formData.tags = (l.tags || []).join(', ')

        // Preserve exact saved CS2 world coords & angles when editing instead of overwriting with rounded radar values
        if (l.cs2Pos) {
          worldCoords.originX = l.cs2Pos.x
          worldCoords.originY = l.cs2Pos.y
          worldCoords.originZ = l.cs2Pos.z
          worldCoords.pitch = l.cs2Pos.pitch ?? 0
          worldCoords.yaw = l.cs2Pos.yaw ?? 0
          worldCoords.roll = l.cs2Pos.roll ?? 0
        } else {
          updateFromRadarOrigin(false)
        }
        if (l.landingWorldCoords) {
          worldCoords.landingX = l.landingWorldCoords.x
          worldCoords.landingY = l.landingWorldCoords.y
          worldCoords.landingZ = l.landingWorldCoords.z
        } else {
          updateFromRadarLanding(false)
        }
        activeTab.value = 'basics'
      } else {
        formData.mapId = mapStore.currentMapId
        activeTab.value = 'capture'
        if (lineupStore.draftOriginCoords) {
          formData.originCoords = snapCoordForMap(lineupStore.draftOriginCoords).coords
          updateFromRadarOrigin(false)
          if (!formData.startLocation.trim()) {
            const c = findNearestCallout(
              formData.mapId,
              formData.originCoords,
              currentActiveFloor.value
            )
            formData.startLocation = lineupStore.draftStartLocation || c?.name || ''
          }
        } else {
          validateAndSnapExistingCoords(false)
          updateFromRadarOrigin(false)
        }

        if (lineupStore.draftLandingCoords) {
          formData.landingCoords = snapCoordForMap(lineupStore.draftLandingCoords).coords
          updateFromRadarLanding(false)
          if (!formData.endLocation.trim()) {
            const c = findNearestCallout(
              formData.mapId,
              formData.landingCoords,
              currentActiveFloor.value
            )
            formData.endLocation = lineupStore.draftEndLocation || c?.name || ''
          }
        } else {
          updateFromRadarLanding(false)
        }
      }
    } else {
      lineupStore.isEditMode = false
      lineupStore.editingLineup = null
      lineupStore.editingLineupId = null
    }
  }
)

// Watch mapStore temp placement if user used full radar pinpoint mode
watch(
  () => mapStore.tempPlacement,
  (newVal) => {
    if (newVal.origin) {
      const snapped = snapCoordForMap(newVal.origin)
      formData.originCoords = snapped.coords
      updateFromRadarOrigin(false)
      if (!formData.startLocation.trim()) {
        const c = findNearestCallout(formData.mapId, snapped.coords, currentActiveFloor.value)
        if (c) formData.startLocation = c.name
      }
    }
    if (newVal.landing) {
      const snapped = snapCoordForMap(newVal.landing)
      formData.landingCoords = snapped.coords
      updateFromRadarLanding(false)
      if (!formData.endLocation.trim()) {
        const c = findNearestCallout(formData.mapId, snapped.coords, currentActiveFloor.value)
        if (c) formData.endLocation = c.name
      }
    }
  },
  { deep: true }
)

const coordInputMode = ref<'world' | 'radar'>('world')

const worldCoords = reactive({
  originX: 0,
  originY: 0,
  originZ: 0,
  pitch: 0,
  yaw: 0,
  roll: 0,
  landingX: 0,
  landingY: 0,
  landingZ: 0
})

function handleQuickFill(text: string) {
  if (!text.trim()) return
  const draft = parseQuickLineupInput(text, formData.mapId)
  formData.title = draft.title
  formData.mapId = draft.mapId
  formData.grenadeType = draft.grenadeType
  formData.side = draft.side
  formData.throwType = draft.throwType
  formData.startLocation = draft.startLocation
  formData.endLocation = draft.endLocation
  formData.site = draft.site || 'General'
  formData.originCoords = snapCoordForMap(draft.originCoords).coords
  formData.landingCoords = snapCoordForMap(draft.landingCoords).coords
  updateFromRadarLanding(false)
  if (draft.consoleCommand) {
    formData.consoleCommand = draft.consoleCommand
    rawCS2PosInput.value = draft.consoleCommand
    processCS2PosInput(draft.consoleCommand)
  }
  if (draft.cs2Pos) {
    formData.cs2Pos = { ...draft.cs2Pos }
  }
  if (draft.instructions && draft.instructions.length) {
    formData.instructions = [...draft.instructions]
  }
}

function updateFromWorldOrigin(shouldSnap = false) {
  const radar = worldToRadarCoords(worldCoords.originX, worldCoords.originY, formData.mapId)
  if (shouldSnap) {
    const snapped = snapCoordForMap(radar)
    formData.originCoords = snapped.coords
    if (snapped.wasOutOfBounds) {
      setBoundsWarning(
        `⚠️ Origin world coords were outside playable bounds — snapped to (${snapped.coords.x}%, ${snapped.coords.y}%).`
      )
      updateFromRadarOrigin(false)
      return
    }
  } else {
    formData.originCoords = { x: radar.x, y: radar.y }
  }
  formData.cs2Pos = {
    x: worldCoords.originX,
    y: worldCoords.originY,
    z: worldCoords.originZ,
    pitch: worldCoords.pitch,
    yaw: worldCoords.yaw,
    roll: worldCoords.roll
  }
  formData.consoleCommand = formatSetposCommand(
    worldCoords.originX,
    worldCoords.originY,
    worldCoords.originZ,
    worldCoords.pitch,
    worldCoords.yaw,
    worldCoords.roll
  )
}

function updateFromWorldLanding(shouldSnap = false) {
  const radar = worldToRadarCoords(worldCoords.landingX, worldCoords.landingY, formData.mapId)
  if (shouldSnap) {
    const snapped = snapCoordForMap(radar)
    formData.landingCoords = snapped.coords
    if (snapped.wasOutOfBounds) {
      setBoundsWarning(
        `⚠️ Landing world coords were outside playable bounds — snapped to (${snapped.coords.x}%, ${snapped.coords.y}%).`
      )
      updateFromRadarLanding(false)
    }
  } else {
    formData.landingCoords = { x: radar.x, y: radar.y }
  }
}

function updateFromRadarOrigin(shouldSnap = false) {
  if (shouldSnap) {
    const snapped = snapCoordForMap(formData.originCoords)
    if (snapped.wasOutOfBounds) {
      formData.originCoords = snapped.coords
      setBoundsWarning(
        `⚠️ Origin radar % was outside playable bounds — snapped to (${snapped.coords.x}%, ${snapped.coords.y}%).`
      )
    }
  }
  const safePt = snapCoordForMap(formData.originCoords).coords
  const resolvedZ =
    worldCoords.originZ !== 0
      ? worldCoords.originZ
      : getDefaultZForMap(formData.mapId, currentActiveFloor.value)
  const world = radarToWorldCoords(safePt.x, safePt.y, formData.mapId, resolvedZ)
  worldCoords.originX = world.x
  worldCoords.originY = world.y
  worldCoords.originZ = world.z
  formData.cs2Pos = {
    x: world.x,
    y: world.y,
    z: world.z,
    pitch: worldCoords.pitch,
    yaw: worldCoords.yaw,
    roll: worldCoords.roll
  }
  formData.consoleCommand = formatSetposCommand(
    world.x,
    world.y,
    world.z,
    worldCoords.pitch,
    worldCoords.yaw,
    worldCoords.roll
  )
}

function updateFromRadarLanding(shouldSnap = false) {
  if (shouldSnap) {
    const snapped = snapCoordForMap(formData.landingCoords)
    if (snapped.wasOutOfBounds) {
      formData.landingCoords = snapped.coords
      setBoundsWarning(
        `Adjusted landing radar % inside playable bounds (${snapped.coords.x}%, ${snapped.coords.y}%).`
      )
    }
  }
  const safePt = snapCoordForMap(formData.landingCoords).coords
  const resolvedZ =
    worldCoords.landingZ !== 0
      ? worldCoords.landingZ
      : getDefaultZForMap(formData.mapId, currentActiveFloor.value)
  const world = radarToWorldCoords(safePt.x, safePt.y, formData.mapId, resolvedZ)
  worldCoords.landingX = world.x
  worldCoords.landingY = world.y
  worldCoords.landingZ = world.z
  formData.landingWorldCoords = { x: world.x, y: world.y, z: world.z }
}

// ── STUDIO LIVE CAPTURE BRIDGE HANDLERS ────────────────────────
function handleStudioOriginSync(payload: {
  worldPos: { x: number; y: number; z: number; pitch?: number; yaw?: number; roll?: number }
  radarCoords: Point2D
  consoleCommand: string
  radarFloor?: RadarFloorId
}) {
  if (payload.radarFloor && currentMapInfo.value.radarFloors?.length) {
    lineupStore.activeFloorId = payload.radarFloor
  }
  const snapped = snapCoordForMap(payload.radarCoords)
  formData.originCoords = snapped.coords
  formData.cs2Pos = { ...payload.worldPos }
  formData.consoleCommand = payload.consoleCommand
  worldCoords.originX = payload.worldPos.x
  worldCoords.originY = payload.worldPos.y
  worldCoords.originZ = payload.worldPos.z
  worldCoords.pitch = payload.worldPos.pitch ?? 0
  worldCoords.yaw = payload.worldPos.yaw ?? 0
  worldCoords.roll = payload.worldPos.roll ?? 0
}

function handleStudioLandingSync(payload: {
  radarCoords: Point2D
  worldPos?: { x: number; y: number; z: number }
}) {
  const snapped = snapCoordForMap(payload.radarCoords)
  formData.landingCoords = snapped.coords
  if (payload.worldPos) {
    worldCoords.landingX = payload.worldPos.x
    worldCoords.landingY = payload.worldPos.y
    worldCoords.landingZ = payload.worldPos.z
    formData.landingWorldCoords = { ...payload.worldPos }
  } else {
    updateFromRadarLanding(false)
  }
}

// ── CS2 CONSOLE POS & SETPOS PARSING ──────────────────────────
function processCS2PosInput(val: string) {
  if (!val.trim()) {
    parsedPosStatus.value = null
    return
  }

  const parsed = parseCS2Pos(val)
  if (parsed && parsed.valid) {
    // Auto-select correct floor on multi-level maps (Nuke / Vertigo) BEFORE checking bounds
    if (currentMapInfo.value.radarFloors && currentMapInfo.value.radarFloors.length > 0) {
      lineupStore.activeFloorId = resolveRadarFloor(formData.mapId, parsed.posZ)
    }
    const rawRadar = worldToRadarCoords(parsed.posX, parsed.posY, formData.mapId)
    const snapped = snapCoordForMap(rawRadar)

    formData.originCoords = snapped.coords
    const effectiveWorld = snapped.wasOutOfBounds
      ? radarToWorldCoords(snapped.coords.x, snapped.coords.y, formData.mapId, parsed.posZ)
      : { x: parsed.posX, y: parsed.posY, z: parsed.posZ }

    formData.cs2Pos = {
      x: effectiveWorld.x,
      y: effectiveWorld.y,
      z: parsed.posZ,
      pitch: parsed.angPitch,
      yaw: parsed.angYaw,
      roll: parsed.angRoll
    }
    formData.consoleCommand = snapped.wasOutOfBounds
      ? formatSetposCommand(
          effectiveWorld.x,
          effectiveWorld.y,
          parsed.posZ,
          parsed.angPitch,
          parsed.angYaw,
          parsed.angRoll
        )
      : parsed.consoleCommand

    worldCoords.originX = effectiveWorld.x
    worldCoords.originY = effectiveWorld.y
    worldCoords.originZ = parsed.posZ
    worldCoords.pitch = parsed.angPitch || 0
    worldCoords.yaw = parsed.angYaw || 0
    worldCoords.roll = parsed.angRoll || 0

    if (!formData.startLocation.trim()) {
      const c = findNearestCallout(formData.mapId, snapped.coords, currentActiveFloor.value)
      if (c) formData.startLocation = c.name
    }

    if (snapped.wasOutOfBounds) {
      setBoundsWarning(
        `⚠️ Parsed setpos was outside playable bounds for ${currentMapInfo.value.name} — snapped inside bounds (${snapped.coords.x}%, ${snapped.coords.y}%).`
      )
    }

    parsedPosStatus.value = {
      success: true,
      warning: snapped.wasOutOfBounds
        ? `Coordinates were outside playable bounds and automatically snapped inside ${currentMapInfo.value.name}.`
        : undefined,
      message: snapped.wasOutOfBounds
        ? `Mapped & snapped inside ${currentMapInfo.value.name} bounds`
        : `Successfully mapped to ${currentMapInfo.value.name}!`,
      details: {
        posX: effectiveWorld.x,
        posY: effectiveWorld.y,
        posZ: parsed.posZ,
        pitch: parsed.angPitch,
        yaw: parsed.angYaw,
        radarX: snapped.coords.x,
        radarY: snapped.coords.y
      }
    }
  } else {
    parsedPosStatus.value = {
      success: false,
      message:
        'Could not parse setpos / getpos format. Example: "setpos 1290 -430 -160; setang -12 94 0"'
    }
  }
}

async function handlePastePosFromClipboard() {
  try {
    const text = await navigator.clipboard.readText()
    if (text) {
      rawCS2PosInput.value = text
      processCS2PosInput(text)
    }
  } catch {
    alert('Clipboard read permission denied. Please paste directly into the box with Ctrl+V.')
  }
}

const isSnappingScreen = ref(false)
const activeSnapSlot = ref<'aim' | 'standing' | 'landing'>('aim')
const snapNotification = ref<string | null>(null)
const showCaptureAppsGuide = ref(true)
let snapNotificationTimer: ReturnType<typeof setTimeout> | null = null

function handleDownloadShareXUploader() {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined
  const token = (authStore as any).token || undefined
  downloadShareXCustomUploader(origin, token)
  snapNotification.value =
    '⚡ Downloaded CS2Nades-ShareX-Uploader.sxcu! Double-click the .sxcu file to add CS2Nades as your 1-click ShareX screenshot & MP4 clip uploader.'
  if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
  snapNotificationTimer = setTimeout(() => {
    snapNotification.value = null
  }, 9000)
}

async function handleBrowserWindowGrab(slot: 'aim' | 'standing' | 'landing') {
  activeSnapSlot.value = slot
  isSnappingScreen.value = true
  try {
    const frame = await captureScreenFrame()
    if (frame && frame.dataUrl) {
      let finalUrl = frame.dataUrl
      try {
        const res = await axios.post('/api/upload', {
          image: frame.dataUrl,
          filename: `cs2-${slot}-${frame.timestamp}.jpg`
        })
        if (res.data?.url) {
          finalUrl = res.data.url
        }
      } catch {
        // Fallback to local dataUrl
      }

      if (slot === 'aim') {
        formData.aimScreenshot = finalUrl
        formData.imageUrl = finalUrl
      } else if (slot === 'standing') {
        formData.standingScreenshot = finalUrl
      } else if (slot === 'landing') {
        formData.landingScreenshot = finalUrl
      }

      const slotName =
        slot === 'aim'
          ? 'Crosshair / Aim Spot'
          : slot === 'standing'
            ? 'Standing Spot'
            : 'Landing Target'
      snapNotification.value = `✓ Captured CS2 window frame (${frame.width}×${frame.height}) into ${slotName}!`
      if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
      snapNotificationTimer = setTimeout(() => {
        snapNotification.value = null
      }, 5000)
    }
  } catch (err: any) {
    snapNotification.value = `⚠️ Window frame capture cancelled or unsupported: ${err?.message || 'Try ShareX or Win+Shift+S'}`
    if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
    snapNotificationTimer = setTimeout(() => {
      snapNotification.value = null
    }, 5000)
  } finally {
    isSnappingScreen.value = false
  }
}

function handleDirectScreenSnap(slot: 'aim' | 'standing' | 'landing') {
  activeSnapSlot.value = slot
  openWindowsSnippingTool()

  const slotName =
    slot === 'aim'
      ? 'Crosshair / Aim Spot'
      : slot === 'standing'
        ? 'Standing Spot'
        : 'Landing Target'
  snapNotification.value = `✂️ Windows Snipping Tool opened! Snip your CS2 screen, then press Ctrl+V to attach to ${slotName}.`

  if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
  snapNotificationTimer = setTimeout(() => {
    snapNotification.value = null
  }, 10000)
}

// ── IN-GAME SCREENSHOT DROP & PASTE (CTRL+V) ─────────────────
async function handleImageFile(file: File, slot: 'aim' | 'standing' | 'landing' | 'main') {
  if (!file || !file.type.startsWith('image/')) return
  isUploadingImage.value = true

  try {
    const reader = new FileReader()
    reader.onload = async (e) => {
      const base64Data = e.target?.result as string
      if (!base64Data) return

      let finalUrl = base64Data
      try {
        const res = await axios.post('/api/upload', { image: base64Data, filename: file.name })
        if (res.data && res.data.url) {
          finalUrl = res.data.url
        }
      } catch (uploadErr) {
        console.warn('Server upload failed, using local base64', uploadErr)
      }

      if (slot === 'aim' || slot === 'main') {
        formData.aimScreenshot = finalUrl
        formData.imageUrl = finalUrl
      } else if (slot === 'standing') {
        formData.standingScreenshot = finalUrl
      } else if (slot === 'landing') {
        formData.landingScreenshot = finalUrl
      }

      isUploadingImage.value = false
    }
    reader.readAsDataURL(file)
  } catch (err) {
    console.error('Error handling screenshot:', err)
    isUploadingImage.value = false
  }
}

const isUploadingVideo = ref(false)
const showClipSoftwareGuide = ref(false)

async function uploadVideoFile(file: File) {
  if (!file) return
  isUploadingVideo.value = true
  try {
    const reader = new FileReader()
    reader.onload = async (e) => {
      const base64Data = e.target?.result as string
      let finalUrl = base64Data

      try {
        const res = await axios.post('/api/upload', {
          video: base64Data,
          filename: file.name
        })
        if (res.data?.url) {
          finalUrl = res.data.url
        }
      } catch (uploadErr) {
        console.warn('Server upload failed, using local base64 video', uploadErr)
      }

      formData.videoUrl = finalUrl
      isUploadingVideo.value = false
    }
    reader.readAsDataURL(file)
  } catch (err) {
    console.error('Error handling video file:', err)
    isUploadingVideo.value = false
  }
}

async function handleVideoFile(file: File) {
  return uploadVideoFile(file)
}

function handleVideoFileInputChange(e: Event) {
  const target = e.target as HTMLInputElement
  if (target.files && target.files[0]) {
    uploadVideoFile(target.files[0])
  }
}

function handleVideoDrop(e: DragEvent) {
  e.preventDefault()
  if (e.dataTransfer?.files && e.dataTransfer.files[0]) {
    uploadVideoFile(e.dataTransfer.files[0])
  }
}

function handleFileInputChange(e: Event, slot: 'aim' | 'standing' | 'landing') {
  const target = e.target as HTMLInputElement
  if (target.files && target.files[0]) {
    handleImageFile(target.files[0], slot)
  }
}

function handleDrop(e: DragEvent, slot: 'aim' | 'standing' | 'landing') {
  e.preventDefault()
  if (e.dataTransfer?.files && e.dataTransfer.files[0]) {
    handleImageFile(e.dataTransfer.files[0], slot)
  }
}

function handleGlobalPaste(e: ClipboardEvent) {
  if (!lineupStore.isAddModalOpen) return

  const items = e.clipboardData?.items
  if (!items) return

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!item) continue

    if (item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file) {
        e.preventDefault()
        let targetSlot = activeSnapSlot.value
        if (!targetSlot) {
          if (!formData.aimScreenshot) targetSlot = 'aim'
          else if (!formData.standingScreenshot) targetSlot = 'standing'
          else if (!formData.landingScreenshot) targetSlot = 'landing'
          else targetSlot = 'aim'
        }

        handleImageFile(file, targetSlot)
        activeTab.value = 'screenshots'

        const slotLabel =
          targetSlot === 'aim'
            ? 'Aim / Crosshair'
            : targetSlot === 'standing'
              ? 'Standing Spot'
              : 'Landing Target'
        snapNotification.value = `✓ Pasted & attached screenshot to ${slotLabel}!`
        if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
        snapNotificationTimer = setTimeout(() => {
          snapNotification.value = null
        }, 4000)
        break
      }
    } else if (item.type.startsWith('video/')) {
      const file = item.getAsFile()
      if (file) {
        e.preventDefault()
        uploadVideoFile(file)
        activeTab.value = 'screenshots'
        snapNotification.value = `✓ Pasted & uploaded video clip (${file.name || 'MP4 Clip'}) into Lineup Video!`
        if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
        snapNotificationTimer = setTimeout(() => {
          snapNotification.value = null
        }, 5000)
        break
      }
    }
  }
}

onMounted(() => {
  window.addEventListener('paste', handleGlobalPaste)
})

onUnmounted(() => {
  window.removeEventListener('paste', handleGlobalPaste)
  if (boundsWarningTimer) clearTimeout(boundsWarningTimer)
  if (snapNotificationTimer) clearTimeout(snapNotificationTimer)
})

// ── 1:1 VECTOR MINI-RADAR PICKER WITH STRICT IN-BOUNDS SNAP ───
function handleMiniRadarMouseMove(e: MouseEvent) {
  if (!miniRadarSvgRef.value) return
  miniRadarCursor.value = clientToSvgRadarPct(miniRadarSvgRef.value, e.clientX, e.clientY, true)
}

function placeMiniRadarPoint(pt: Point2D, target: 'origin' | 'landing') {
  const snapped = snapPointToMapBounds(formData.mapId, pt, currentActiveFloor.value)
  const validPt: Point2D = {
    x: Number(snapped.x.toFixed(2)),
    y: Number(snapped.y.toFixed(2))
  }

  if (snapped.wasOutOfBounds) {
    setBoundsWarning(
      `⚠️ Clicked outside playable bounds for ${currentMapInfo.value.name} — snapped to nearest playable spot (${validPt.x}%, ${validPt.y}%).`
    )
  } else {
    miniRadarBoundsWarning.value = null
  }

  const nearest = findNearestCallout(formData.mapId, validPt, currentActiveFloor.value)

  if (target === 'landing') {
    formData.landingCoords = validPt
    updateFromRadarLanding(false)
    if (!formData.endLocation.trim() && nearest) {
      formData.endLocation = nearest.name
    }
  } else {
    formData.originCoords = validPt
    updateFromRadarOrigin(false)
    if (!formData.startLocation.trim() && nearest) {
      formData.startLocation = nearest.name
    }
  }
}

function handleMiniRadarClick(e: MouseEvent) {
  if (!miniRadarSvgRef.value) return
  const pt = clientToSvgRadarPct(miniRadarSvgRef.value, e.clientX, e.clientY, true)
  if (!pt) return
  const target: 'origin' | 'landing' = e.shiftKey ? 'landing' : pickerTarget.value
  placeMiniRadarPoint(pt, target)
}

function handleMiniRadarRightClick(e: MouseEvent) {
  if (!miniRadarSvgRef.value) return
  const pt = clientToSvgRadarPct(miniRadarSvgRef.value, e.clientX, e.clientY, true)
  if (!pt) return
  placeMiniRadarPoint(pt, 'landing')
}

function startPickFromMap() {
  lineupStore.isAddModalOpen = false
  lineupStore.startPlacingLineup()
}

function addInstructionStep() {
  formData.instructions.push('')
}

function removeInstructionStep(index: number) {
  if (formData.instructions.length > 1) {
    formData.instructions.splice(index, 1)
  }
}

// ── STRICT VALIDATION & SAVE LINEUP ──────────────────────────
function handleSubmit() {
  if (!formData.title.trim()) {
    const nadeLabel =
      formData.grenadeType === 'he'
        ? 'HE Grenade'
        : formData.grenadeType.charAt(0).toUpperCase() + formData.grenadeType.slice(1)
    if (formData.startLocation.trim() && formData.endLocation.trim()) {
      formData.title = `${formData.endLocation.trim()} ${nadeLabel} from ${formData.startLocation.trim()}`
    } else if (
      formData.standingScreenshot ||
      formData.aimScreenshot ||
      formData.landingScreenshot ||
      formData.videoUrl
    ) {
      formData.title = `${currentMapInfo.value.name} ${nadeLabel} Lineup`
    } else {
      alert('Please provide a lineup title or capture at least one lineup frame.')
      activeTab.value = 'capture'
      return
    }
  }

  // Strictly validate & snap both originCoords and landingCoords inside playable bounds
  const safeOrigin = snapPointToMapBounds(
    formData.mapId,
    formData.originCoords,
    currentActiveFloor.value
  )
  const safeLanding = snapPointToMapBounds(
    formData.mapId,
    formData.landingCoords,
    currentActiveFloor.value
  )

  formData.originCoords = {
    x: Number(safeOrigin.x.toFixed(2)),
    y: Number(safeOrigin.y.toFixed(2))
  }
  formData.landingCoords = {
    x: Number(safeLanding.x.toFixed(2)),
    y: Number(safeLanding.y.toFixed(2))
  }

  if (safeOrigin.wasOutOfBounds) {
    updateFromRadarOrigin(false)
  }
  if (safeLanding.wasOutOfBounds) {
    updateFromRadarLanding(false)
  }

  const tagsArray = formData.tags
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0)

  const cleanInstructions = formData.instructions.filter((i) => i.trim().length > 0)

  const primaryImg =
    formData.aimScreenshot ||
    formData.standingScreenshot ||
    formData.landingScreenshot ||
    formData.imageUrl ||
    undefined

  const resolvedStart =
    formData.startLocation.trim() ||
    findNearestCallout(formData.mapId, formData.originCoords, currentActiveFloor.value)?.name ||
    'Custom Spot'
  const resolvedEnd =
    formData.endLocation.trim() ||
    findNearestCallout(formData.mapId, formData.landingCoords, currentActiveFloor.value)?.name ||
    'Target Spot'

  const payload = {
    title: formData.title.trim(),
    mapId: formData.mapId,
    grenadeType: formData.grenadeType,
    side: formData.side,
    throwType: formData.throwType,
    movementType: formData.movementType,
    movementDetails: formData.movementDetails.trim() || undefined,
    clickType: formData.clickType,
    tickrate: formData.tickrate,
    radarFloor: currentActiveFloor.value,
    startLocation: resolvedStart,
    endLocation: resolvedEnd,
    site: formData.site,
    originCoords: { ...formData.originCoords },
    landingCoords: { ...formData.landingCoords },
    curveOffset: formData.curveOffset,
    videoUrl: formData.videoUrl || undefined,
    imageUrl: primaryImg,
    aimScreenshot: formData.aimScreenshot || undefined,
    aimZoomScreenshot: formData.aimZoomScreenshot || undefined,
    keysScreenshot: formData.keysScreenshot || undefined,
    keysPressed: formData.keysPressed.length ? [...formData.keysPressed] : undefined,
    standingScreenshot: formData.standingScreenshot || undefined,
    landingScreenshot: formData.landingScreenshot || undefined,
    cs2Pos: formData.cs2Pos,
    landingWorldCoords: formData.landingWorldCoords,
    description: formData.description,
    instructions: cleanInstructions.length ? cleanInstructions : ['Execute throw alignment.'],
    consoleCommand: formData.consoleCommand || undefined,
    difficulty: formData.difficulty,
    author: authStore.currentUser?.username || 'You',
    tags: tagsArray.length ? tagsArray : ['Custom'],
    isPersonalBook: true,
    isTeamShared: formData.isTeamShared
  }

  if (lineupStore.isEditMode && lineupStore.editingLineupId) {
    lineupStore.updateLineup(lineupStore.editingLineupId, payload)
  } else {
    const newLineup = lineupStore.addLineup(payload)
    if (authStore.currentUser) {
      ;(newLineup as any).userId = authStore.currentUser.id
      ;(newLineup as any).authorName = authStore.currentUser.username
      ;(newLineup as any).isTeamShared = formData.isTeamShared
    }
  }

  lineupStore.isAddModalOpen = false
  resetForm()
}

function resetForm() {
  formData.title = ''
  formData.startLocation = ''
  formData.endLocation = ''
  formData.movementType = 'stationary'
  formData.movementDetails = ''
  formData.clickType = 'left'
  formData.videoUrl = ''
  formData.imageUrl = ''
  formData.aimScreenshot = ''
  formData.aimZoomScreenshot = ''
  formData.keysScreenshot = ''
  formData.keysPressed = ['SPACE']
  formData.standingScreenshot = ''
  formData.landingScreenshot = ''
  formData.cs2Pos = undefined
  formData.landingWorldCoords = undefined
  formData.description = ''
  formData.instructions = ['']
  formData.consoleCommand = ''
  rawCS2PosInput.value = ''
  parsedPosStatus.value = null
  miniRadarBoundsWarning.value = null
  formData.tags = ''
  formData.isTeamShared = true
  pickerTarget.value = 'origin'
  activeTab.value = 'capture'
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="lineupStore.isAddModalOpen"
      class="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md overflow-y-auto animate-fade-in"
      @click.self="lineupStore.isAddModalOpen = false"
    >
      <div
        class="relative w-full max-w-4xl max-h-[92vh] my-auto bg-slate-900 border border-slate-700 rounded-3xl shadow-2xl overflow-hidden flex flex-col"
      >
        <!-- HEADER -->
        <div
          class="flex items-center justify-between p-4 sm:p-5 border-b border-slate-800 bg-slate-950/70"
        >
          <div class="flex items-center gap-3">
            <div class="p-2.5 bg-amber-500/10 border border-amber-500/30 text-amber-400 rounded-2xl shadow">
              <Plus class="w-5 h-5 stroke-[2.5]" />
            </div>
            <div>
              <h2 class="text-base sm:text-lg font-black tracking-tight text-white flex items-center gap-2">
                <span>{{ lineupStore.isEditMode ? 'Edit Grenade Lineup' : 'Create New Grenade Lineup' }}</span>
                <span class="px-2 py-0.5 bg-amber-500/20 text-amber-400 border border-amber-500/30 text-[10px] font-mono rounded-full">
                  Strict In-Bounds
                </span>
              </h2>
              <p class="text-xs text-slate-400">
                Directly paste in-game screenshots &amp; <code class="text-amber-300 font-mono">setpos / getpos</code> coordinates
              </p>
            </div>
          </div>

          <button
            @click="lineupStore.isAddModalOpen = false"
            class="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
          >
            <X class="w-5 h-5" />
          </button>
        </div>

        <!-- NAVIGATION TABS -->
        <div
          class="flex items-center gap-1.5 px-5 py-2.5 bg-slate-950 border-b border-slate-800 overflow-x-auto scrollbar-none text-xs font-semibold"
        >
          <button
            @click="activeTab = 'capture'"
            :class="[
              'px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-2 cursor-pointer shrink-0',
              activeTab === 'capture'
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
            ]"
          >
            <Camera class="w-3.5 h-3.5" />
            <span>Live Capture Studio</span>
          </button>

          <button
            @click="activeTab = 'basics'"
            :class="[
              'px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-2 cursor-pointer shrink-0',
              activeTab === 'basics'
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
            ]"
          >
            <Layers class="w-3.5 h-3.5" />
            <span>Essentials</span>
          </button>

          <button
            @click="activeTab = 'position'"
            :class="[
              'px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-2 cursor-pointer shrink-0',
              activeTab === 'position'
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
            ]"
          >
            <Terminal class="w-3.5 h-3.5" />
            <span>Position &amp; Coords</span>
            <span v-if="formData.cs2Pos" class="w-2 h-2 rounded-full bg-emerald-400"></span>
          </button>

          <button
            @click="activeTab = 'screenshots'"
            :class="[
              'px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-2 cursor-pointer shrink-0',
              activeTab === 'screenshots'
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
            ]"
          >
            <ImageIcon class="w-3.5 h-3.5" />
            <span>Manual Media</span>
            <span
              v-if="formData.aimScreenshot || formData.standingScreenshot"
              class="w-2 h-2 rounded-full bg-emerald-400"
            ></span>
          </button>

          <button
            @click="activeTab = 'guide'"
            :class="[
              'px-3.5 py-1.5 rounded-xl transition-all flex items-center gap-2 cursor-pointer shrink-0',
              activeTab === 'guide'
                ? 'bg-amber-500 text-slate-950 shadow-md font-bold'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
            ]"
          >
            <FileText class="w-3.5 h-3.5" />
            <span>Notes</span>
          </button>
        </div>

        <!-- BODY -->
        <div class="flex-grow overflow-y-auto p-5 sm:p-6 text-xs text-slate-200">
          <!-- TAB 0: BUILT-IN 1-BUTTON LIVE IN-GAME CAPTURE STUDIO -->
          <div v-show="activeTab === 'capture'">
            <LiveCaptureStudioPanel
              :form-data="formData"
              :is-active="activeTab === 'capture' && lineupStore.isAddModalOpen"
              @sync-origin-from-pos="handleStudioOriginSync"
              @sync-landing-coords="handleStudioLandingSync"
              @upload-image-file="({ file, slot }) => handleImageFile(file, slot)"
              @upload-video-file="(file) => handleVideoFile(file)"
              @preview-image="(url) => (selectedImagePreview = url)"
              @save-lineup="handleSubmit"
            />
          </div>

          <!-- TAB 1: BASICS & ESSENTIALS -->
          <div v-show="activeTab === 'basics'" class="flex flex-col gap-4 animate-fade-in">
            <!-- SMART QUICK-TYPE & 1-CLICK POPULATE BOX -->
            <div
              class="p-3.5 bg-gradient-to-r from-amber-500/15 via-slate-950 to-slate-950 border-2 border-amber-500/40 rounded-2xl flex flex-col gap-2 shadow-lg"
            >
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                  <div class="p-1.5 bg-amber-500 text-slate-950 rounded-lg font-black">
                    <Zap class="w-3.5 h-3.5 fill-current" />
                  </div>
                  <span class="font-black text-amber-400 uppercase tracking-wider text-xs">
                    ⚡ Smart Type-To-Fill
                  </span>
                </div>
                <span class="text-[10px] text-slate-400 font-mono">Auto-populates all tabs</span>
              </div>

              <div class="flex items-center gap-2">
                <input
                  v-model="quickFillText"
                  @input="handleQuickFill(quickFillText)"
                  placeholder="Type anything (e.g. 'Mirage Window Smoke Jumpthrow from T Spawn' or paste setpos)..."
                  class="flex-1 bg-slate-900 border border-slate-700/80 focus:border-amber-400 rounded-xl px-3 py-2 text-white text-xs placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500/40"
                />
                <button
                  type="button"
                  @click="handleQuickFill(quickFillText)"
                  class="px-3 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl transition-all cursor-pointer whitespace-nowrap"
                >
                  ⚡ Auto-Fill
                </button>
              </div>
            </div>

            <!-- TITLE & MAP -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div class="md:col-span-2 flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Lineup Title *</label>
                <input
                  v-model="formData.title"
                  type="text"
                  placeholder="e.g. Window Smoke from T Spawn"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white text-xs focus:outline-none focus:border-amber-500"
                />
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Map (Syncs Radar)</label>
                <select
                  v-model="formData.mapId"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white font-bold focus:outline-none focus:border-amber-500"
                >
                  <option v-for="map in mapStore.availableMaps" :key="map.id" :value="map.id">
                    {{ map.name }}
                  </option>
                </select>
              </div>
            </div>

            <!-- GRENADE TYPE, SIDE, THROW TECHNIQUE -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Grenade Type</label>
                <select
                  v-model="formData.grenadeType"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:border-amber-500 uppercase font-mono font-bold"
                >
                  <option value="smoke">Smoke Grenade</option>
                  <option value="flash">Flashbang</option>
                  <option value="molotov">Molotov / Incendiary</option>
                  <option value="he">HE Grenade</option>
                  <option value="decoy">Decoy</option>
                </select>
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Team Side</label>
                <select
                  v-model="formData.side"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:border-amber-500 uppercase font-bold"
                >
                  <option value="t">Terrorist (T)</option>
                  <option value="ct">Counter-Terrorist (CT)</option>
                  <option value="all">Both Sides</option>
                </select>
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Throw Technique</label>
                <select
                  v-model="formData.throwType"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:border-amber-500 uppercase font-bold"
                >
                  <option value="standing">Standing (Left-Click)</option>
                  <option value="jumpthrow">Jumpthrow</option>
                  <option value="runthrow">Runthrow</option>
                  <option value="run_jumpthrow">Run + Jumpthrow</option>
                  <option value="walkthrow">Walkthrow</option>
                  <option value="crouch_jumpthrow">Crouch + Jumpthrow</option>
                  <option value="left_right_click">Left + Right Click</option>
                  <option value="w_jumpthrow">W-Key Jumpthrow</option>
                </select>
              </div>
            </div>

            <!-- MOVEMENT TYPE, CLICK TYPE & MOVEMENT DETAILS -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Movement Required</label>
                <select
                  v-model="formData.movementType"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold focus:outline-none focus:border-amber-500"
                >
                  <option value="stationary">Stationary (Stand Still)</option>
                  <option value="running">Running (W)</option>
                  <option value="walking">Walking (Shift + W)</option>
                  <option value="crouch">Crouched (Ctrl)</option>
                  <option value="crouch_walk">Crouch-Walk</option>
                </select>
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Mouse Click</label>
                <select
                  v-model="formData.clickType"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold focus:outline-none focus:border-amber-500"
                >
                  <option value="left">Left-Click (M1)</option>
                  <option value="right">Right-Click (M2)</option>
                  <option value="both">Left + Right Click (M1+M2)</option>
                </select>
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Movement Details</label>
                <input
                  v-model="formData.movementDetails"
                  type="text"
                  placeholder="e.g. Hold D + Jumpthrow"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <!-- LOCATIONS & BOMB SITE -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Standing Spot Name</label>
                <input
                  v-model="formData.startLocation"
                  type="text"
                  placeholder="e.g. T Roof / Trash Can"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Landing Target Name</label>
                <input
                  v-model="formData.endLocation"
                  type="text"
                  placeholder="e.g. Snipers Nest / Window"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Target Bomb Site</label>
                <select
                  v-model="formData.site"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold focus:outline-none focus:border-amber-500"
                >
                  <option value="A">A Site</option>
                  <option value="B">B Site</option>
                  <option value="Mid">Mid</option>
                  <option value="Spawn">Spawn</option>
                  <option value="General">General Area</option>
                </select>
              </div>
            </div>
          </div>

          <!-- TAB 2: POSITION & CS2 CONSOLE POS -->
          <div v-show="activeTab === 'position'" class="flex flex-col gap-5 animate-fade-in">
            <!-- CS2 CONSOLE POS DIRECT PARSER -->
            <div
              class="p-4 bg-slate-950 border-2 border-amber-500/40 rounded-2xl flex flex-col gap-3 shadow-xl"
            >
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                  <Terminal class="w-4 h-4 text-amber-400" />
                  <span class="font-black text-white text-xs uppercase tracking-wider">
                    Direct CS2 Console Position Parser (setpos / getpos)
                  </span>
                </div>
                <button
                  type="button"
                  @click="handlePastePosFromClipboard"
                  class="flex items-center gap-1 px-3 py-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 rounded-lg font-bold text-[11px] transition-colors cursor-pointer"
                >
                  <Clipboard class="w-3 h-3" />
                  <span>Paste from Clipboard</span>
                </button>
              </div>

              <p class="text-[11px] text-slate-400 leading-relaxed">
                In CS2 practice, open console (<kbd
                  class="px-1 bg-slate-800 border border-slate-700 rounded text-amber-300"
                  >~</kbd
                >), type <code class="text-amber-400 font-mono">getpos</code> or copy your
                <code class="text-amber-400 font-mono">setpos</code> string, and paste it below.
                It automatically maps &amp; validates coordinates inside
                <strong>{{ currentMapInfo.name }}</strong> playable bounds!
              </p>

              <div class="relative">
                <input
                  v-model="rawCS2PosInput"
                  @input="processCS2PosInput(rawCS2PosInput)"
                  type="text"
                  placeholder="Paste here: setpos 1290.4 -430.1 -160.0; setang -12.4 94.2 0.0"
                  class="w-full bg-slate-900 border border-slate-700 rounded-xl pl-3 pr-20 py-2.5 text-xs font-mono text-emerald-300 placeholder:text-slate-600 focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  @click="processCS2PosInput(rawCS2PosInput)"
                  class="absolute right-1.5 top-1/2 -translate-y-1/2 px-3 py-1 bg-amber-500 text-slate-950 font-black text-[10px] rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
                >
                  Parse
                </button>
              </div>

              <!-- PARSED STATUS FEEDBACK -->
              <div
                v-if="parsedPosStatus"
                :class="[
                  'p-2.5 rounded-xl border flex flex-col gap-1 text-[11px]',
                  parsedPosStatus.success
                    ? parsedPosStatus.warning
                      ? 'bg-amber-950/40 border-amber-500/50 text-amber-200'
                      : 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
                ]"
              >
                <div class="flex items-center gap-1.5 font-bold">
                  <AlertTriangle
                    v-if="parsedPosStatus.success && parsedPosStatus.warning"
                    class="w-3.5 h-3.5 text-amber-400"
                  />
                  <Check
                    v-else-if="parsedPosStatus.success"
                    class="w-3.5 h-3.5 text-emerald-400 stroke-[3]"
                  />
                  <X v-else class="w-3.5 h-3.5 text-rose-400" />
                  <span>{{ parsedPosStatus.message }}</span>
                </div>
                <div v-if="parsedPosStatus.warning" class="text-[10px] text-amber-300">
                  {{ parsedPosStatus.warning }}
                </div>
                <div
                  v-if="parsedPosStatus.details"
                  class="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px] text-slate-300 pt-1 border-t border-slate-800"
                >
                  <span>X: <strong>{{ parsedPosStatus.details.posX.toFixed(1) }}</strong></span>
                  <span>Y: <strong>{{ parsedPosStatus.details.posY.toFixed(1) }}</strong></span>
                  <span>Z: <strong>{{ parsedPosStatus.details.posZ.toFixed(1) }}</strong></span>
                  <span
                    >Radar:
                    <strong
                      >{{ parsedPosStatus.details.radarX }}%,
                      {{ parsedPosStatus.details.radarY }}%</strong
                    ></span
                  >
                </div>
              </div>
            </div>

            <!-- INTERACTIVE 1:1 RADAR COORDINATE PICKER & MANUAL COORDINATES -->
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <!-- LEFT: CRISP 1:1 ASPECT-SQUARE VECTOR RADAR COORDINATE PICKER -->
              <div class="flex flex-col gap-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="font-bold text-slate-300 text-xs flex items-center gap-1.5">
                    <Crosshair class="w-3.5 h-3.5 text-amber-400" />
                    <span>1:1 Radar Picker ({{ currentMapInfo.name }})</span>
                  </span>

                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      @click="showPickerCallouts = !showPickerCallouts"
                      :class="[
                        'px-2 py-0.5 rounded-md text-[10px] font-bold border transition-colors cursor-pointer flex items-center gap-1',
                        showPickerCallouts
                          ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                          : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'
                      ]"
                    >
                      <Tag class="w-2.5 h-2.5" />
                      <span>Callouts</span>
                    </button>
                  </div>
                </div>

                <!-- PICKING MODE TOGGLE BUTTONS: [Picking: Origin Spot] / [Picking: Landing Target] -->
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="grid grid-cols-2 gap-1.5 flex-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                    <button
                      type="button"
                      @click="pickerTarget = 'origin'"
                      :class="[
                        'px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5',
                        pickerTarget === 'origin'
                          ? 'bg-amber-500 text-slate-950 font-black shadow'
                          : 'text-slate-400 hover:text-white'
                      ]"
                    >
                      <MapPin class="w-3 h-3" />
                      <span>Picking: Origin Spot</span>
                    </button>
                    <button
                      type="button"
                      @click="pickerTarget = 'landing'"
                      :class="[
                        'px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5',
                        pickerTarget === 'landing'
                          ? 'bg-emerald-500 text-slate-950 font-black shadow'
                          : 'text-slate-400 hover:text-white'
                      ]"
                    >
                      <Crosshair class="w-3 h-3" />
                      <span>Picking: Landing Target</span>
                    </button>
                  </div>

                  <!-- Multi-floor toggle if Nuke/Vertigo -->
                  <div
                    v-if="currentMapInfo.radarFloors && currentMapInfo.radarFloors.length > 0"
                    class="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800"
                  >
                    <button
                      v-for="floor in currentMapInfo.radarFloors"
                      :key="floor.id"
                      type="button"
                      @click="lineupStore.activeFloorId = floor.id"
                      :class="[
                        'px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer',
                        lineupStore.activeFloorId === floor.id
                          ? 'bg-amber-500 text-slate-950 font-black'
                          : 'text-slate-400 hover:text-white'
                      ]"
                    >
                      {{ floor.id === 'upper' ? 'Upper' : 'Lower' }}
                    </button>
                  </div>
                </div>

                <!-- 1:1 ASPECT-SQUARE VECTOR RADAR -->
                <div
                  class="relative aspect-square w-full bg-[#070a0f] border border-slate-800 rounded-2xl overflow-hidden cursor-crosshair select-none shadow-inner"
                >
                  <svg
                    ref="miniRadarSvgRef"
                    :viewBox="currentMapInfo.viewBox || '0 0 1000 1000'"
                    preserveAspectRatio="none"
                    class="w-full h-full aspect-square block"
                    @click="handleMiniRadarClick"
                    @contextmenu.prevent="handleMiniRadarRightClick"
                    @mousemove="handleMiniRadarMouseMove"
                    @mouseleave="miniRadarCursor = null"
                  >
                    <VectorMapBlueprint
                      :map="currentMapInfo"
                      :show-callouts="showPickerCallouts"
                    />

                    <!-- Ballistic Arc Preview -->
                    <path
                      :d="pickerTrajectory.pathData"
                      fill="none"
                      stroke="#f59e0b"
                      stroke-width="3.2"
                      stroke-dasharray="8 6"
                      stroke-linecap="round"
                    />

                    <!-- Origin Pin (O - Amber) -->
                    <g
                      :transform="`translate(${renderedOriginCoords.x * 10}, ${renderedOriginCoords.y * 10})`"
                    >
                      <circle r="18" fill="#f59e0b" fill-opacity="0.22" />
                      <circle r="12" fill="#f59e0b" stroke="#090d16" stroke-width="3" />
                      <text
                        x="0"
                        y="4"
                        text-anchor="middle"
                        fill="#090d16"
                        font-size="11"
                        font-weight="900"
                      >
                        O
                      </text>
                    </g>

                    <!-- Landing Pin (X - Emerald) -->
                    <g
                      :transform="`translate(${renderedLandingCoords.x * 10}, ${renderedLandingCoords.y * 10})`"
                    >
                      <circle r="20" fill="#10b981" fill-opacity="0.22" />
                      <circle r="13" fill="#10b981" stroke="#090d16" stroke-width="3" />
                      <line x1="-5" y1="-5" x2="5" y2="5" stroke="#090d16" stroke-width="2.5" />
                      <line x1="5" y1="-5" x2="-5" y2="5" stroke="#090d16" stroke-width="2.5" />
                    </g>
                  </svg>

                  <!-- Live Cursor Bounds Status Pill -->
                  <div
                    v-if="miniRadarCursor"
                    class="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2 px-2.5 py-1 rounded-xl bg-slate-950/90 backdrop-blur-md border border-slate-800 text-[10px] font-mono pointer-events-none"
                  >
                    <span class="text-slate-300">
                      {{ miniRadarCursor.x.toFixed(1) }}%, {{ miniRadarCursor.y.toFixed(1) }}%
                      <span v-if="miniCursorCallout" class="text-sky-300 font-sans font-bold ml-1">
                        • {{ miniCursorCallout.name }}
                      </span>
                    </span>
                    <span
                      :class="[
                        'px-1.5 py-0.5 rounded font-sans font-extrabold uppercase flex items-center gap-1',
                        isMiniCursorInBounds
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-rose-500/25 text-rose-300'
                      ]"
                    >
                      <ShieldCheck v-if="isMiniCursorInBounds" class="w-3 h-3" />
                      <AlertTriangle v-else class="w-3 h-3" />
                      <span>{{ isMiniCursorInBounds ? 'In Bounds' : 'Out of Bounds' }}</span>
                    </span>
                  </div>
                </div>

                <!-- OUT-OF-BOUNDS SNAP WARNING PILL -->
                <div
                  v-if="miniRadarBoundsWarning"
                  class="p-2.5 rounded-xl bg-rose-950/70 border border-rose-500/50 text-rose-200 text-[11px] font-bold flex items-center justify-between gap-2"
                >
                  <div class="flex items-center gap-1.5">
                    <AlertTriangle class="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{{ miniRadarBoundsWarning }}</span>
                  </div>
                  <button
                    type="button"
                    @click="miniRadarBoundsWarning = null"
                    class="text-rose-300 hover:text-white cursor-pointer"
                  >
                    <X class="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  @click="startPickFromMap"
                  class="w-full py-2 bg-slate-800 hover:bg-slate-700 text-amber-400 font-bold text-xs rounded-xl border border-slate-700 transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <MapPin class="w-3.5 h-3.5" />
                  <span>Open Full-Screen Minimap Picker</span>
                </button>
              </div>

              <!-- RIGHT: COORDINATES & CONSOLE COMMAND -->
              <div class="flex flex-col gap-3">
                <!-- COORD MODE SWITCHER -->
                <div
                  class="p-3.5 bg-slate-950 border border-slate-800 rounded-2xl flex flex-col gap-3 shadow-md"
                >
                  <div class="flex items-center justify-between">
                    <span class="font-bold text-slate-200 text-xs flex items-center gap-1.5">
                      <Terminal class="w-3.5 h-3.5 text-amber-400" />
                      <span>Type Coordinate Mode:</span>
                    </span>

                    <div
                      class="flex items-center gap-1 p-0.5 bg-slate-900 rounded-lg border border-slate-800 text-[10px] font-bold"
                    >
                      <button
                        type="button"
                        @click="coordInputMode = 'world'"
                        :class="[
                          'px-2 py-1 rounded transition-colors cursor-pointer',
                          coordInputMode === 'world'
                            ? 'bg-amber-500 text-slate-950 font-black'
                            : 'text-slate-400 hover:text-white'
                        ]"
                      >
                        World Units (X, Y, Z)
                      </button>
                      <button
                        type="button"
                        @click="coordInputMode = 'radar'"
                        :class="[
                          'px-2 py-1 rounded transition-colors cursor-pointer',
                          coordInputMode === 'radar'
                            ? 'bg-amber-500 text-slate-950 font-black'
                            : 'text-slate-400 hover:text-white'
                        ]"
                      >
                        Radar % (0-100)
                      </button>
                    </div>
                  </div>

                  <!-- WORLD COORDINATES INPUT (SOURCE 2 UNITS) -->
                  <div v-if="coordInputMode === 'world'" class="flex flex-col gap-3 animate-fade-in">
                    <!-- STANDING WORLD COORDS -->
                    <div
                      class="flex flex-col gap-1.5 p-2.5 bg-slate-900/80 rounded-xl border border-slate-800"
                    >
                      <div class="flex items-center justify-between text-[11px] font-bold text-amber-400">
                        <span>📍 Standing Position (World X, Y, Z):</span>
                        <span
                          :class="[
                            'text-[10px] font-mono',
                            isOriginInBounds ? 'text-emerald-400' : 'text-rose-400'
                          ]"
                        >
                          {{ formData.originCoords.x }}%, {{ formData.originCoords.y }}%
                          {{ isOriginInBounds ? '✓' : '⚠️ Will Snap' }}
                        </span>
                      </div>
                      <div class="grid grid-cols-3 gap-2">
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block">Pos X:</label>
                          <input
                            v-model.number="worldCoords.originX"
                            @input="updateFromWorldOrigin(false)"
                            @change="updateFromWorldOrigin(true)"
                            type="number"
                            step="1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-amber-300 font-mono"
                          />
                        </div>
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block">Pos Y:</label>
                          <input
                            v-model.number="worldCoords.originY"
                            @input="updateFromWorldOrigin(false)"
                            @change="updateFromWorldOrigin(true)"
                            type="number"
                            step="1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-amber-300 font-mono"
                          />
                        </div>
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block">Pos Z:</label>
                          <input
                            v-model.number="worldCoords.originZ"
                            @input="updateFromWorldOrigin(false)"
                            @change="updateFromWorldOrigin(true)"
                            type="number"
                            step="1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-amber-300 font-mono"
                          />
                        </div>
                      </div>

                      <!-- ANGLES -->
                      <div class="grid grid-cols-2 gap-2 pt-1 border-t border-slate-800/80">
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block"
                            >Pitch Angle (°):</label
                          >
                          <input
                            v-model.number="worldCoords.pitch"
                            @input="updateFromWorldOrigin(false)"
                            type="number"
                            step="0.1"
                            placeholder="e.g. -12.4"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-emerald-300 font-mono"
                          />
                        </div>
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block"
                            >Yaw Angle (°):</label
                          >
                          <input
                            v-model.number="worldCoords.yaw"
                            @input="updateFromWorldOrigin(false)"
                            type="number"
                            step="0.1"
                            placeholder="e.g. 94.2"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-emerald-300 font-mono"
                          />
                        </div>
                      </div>
                    </div>

                    <!-- LANDING WORLD COORDS -->
                    <div
                      class="flex flex-col gap-1.5 p-2.5 bg-slate-900/80 rounded-xl border border-slate-800"
                    >
                      <div class="flex items-center justify-between text-[11px] font-bold text-emerald-400">
                        <span>🎯 Landing Target (World X, Y, Z):</span>
                        <span
                          :class="[
                            'text-[10px] font-mono',
                            isLandingInBounds ? 'text-emerald-400' : 'text-rose-400'
                          ]"
                        >
                          {{ formData.landingCoords.x }}%, {{ formData.landingCoords.y }}%
                          {{ isLandingInBounds ? '✓' : '⚠️ Will Snap' }}
                        </span>
                      </div>
                      <div class="grid grid-cols-3 gap-2">
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block">Target X:</label>
                          <input
                            v-model.number="worldCoords.landingX"
                            @input="updateFromWorldLanding(false)"
                            @change="updateFromWorldLanding(true)"
                            type="number"
                            step="1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-emerald-300 font-mono"
                          />
                        </div>
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block">Target Y:</label>
                          <input
                            v-model.number="worldCoords.landingY"
                            @input="updateFromWorldLanding(false)"
                            @change="updateFromWorldLanding(true)"
                            type="number"
                            step="1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-emerald-300 font-mono"
                          />
                        </div>
                        <div>
                          <label class="text-[9px] text-slate-400 font-bold block">Target Z:</label>
                          <input
                            v-model.number="worldCoords.landingZ"
                            @input="updateFromWorldLanding(false)"
                            @change="updateFromWorldLanding(true)"
                            type="number"
                            step="1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-emerald-300 font-mono"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <!-- RADAR PERCENTAGE COORDS -->
                  <div v-else class="flex flex-col gap-3 animate-fade-in">
                    <div class="grid grid-cols-2 gap-3">
                      <div class="flex flex-col gap-1 p-2 bg-slate-900 rounded-xl border border-slate-800">
                        <div class="flex items-center justify-between">
                          <span class="text-amber-400 font-bold text-[11px]">📍 Standing (%)</span>
                          <span
                            class="text-[9px] font-bold"
                            :class="isOriginInBounds ? 'text-emerald-400' : 'text-rose-400'"
                          >
                            {{ isOriginInBounds ? '✓' : 'Snap' }}
                          </span>
                        </div>
                        <div class="flex items-center gap-1.5">
                          <input
                            v-model.number="formData.originCoords.x"
                            @input="updateFromRadarOrigin(false)"
                            @change="updateFromRadarOrigin(true)"
                            type="number"
                            step="0.1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-mono"
                          />
                          <input
                            v-model.number="formData.originCoords.y"
                            @input="updateFromRadarOrigin(false)"
                            @change="updateFromRadarOrigin(true)"
                            type="number"
                            step="0.1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-mono"
                          />
                        </div>
                      </div>

                      <div class="flex flex-col gap-1 p-2 bg-slate-900 rounded-xl border border-slate-800">
                        <div class="flex items-center justify-between">
                          <span class="text-emerald-400 font-bold text-[11px]">🎯 Landing (%)</span>
                          <span
                            class="text-[9px] font-bold"
                            :class="isLandingInBounds ? 'text-emerald-400' : 'text-rose-400'"
                          >
                            {{ isLandingInBounds ? '✓' : 'Snap' }}
                          </span>
                        </div>
                        <div class="flex items-center gap-1.5">
                          <input
                            v-model.number="formData.landingCoords.x"
                            @input="updateFromRadarLanding(false)"
                            @change="updateFromRadarLanding(true)"
                            type="number"
                            step="0.1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-mono"
                          />
                          <input
                            v-model.number="formData.landingCoords.y"
                            @input="updateFromRadarLanding(false)"
                            @change="updateFromRadarLanding(true)"
                            type="number"
                            step="0.1"
                            class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white font-mono"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <!-- PRACTICE CONSOLE COMMAND -->
                <div class="p-3.5 bg-slate-950 border border-slate-800 rounded-2xl flex flex-col gap-2">
                  <label class="font-bold text-slate-300 text-xs flex items-center gap-1.5">
                    <Terminal class="w-3.5 h-3.5 text-emerald-400" />
                    <span>Practice Teleport &amp; Aim Command</span>
                  </label>
                  <input
                    v-model="formData.consoleCommand"
                    type="text"
                    placeholder="setpos 1290.4 -430.1 -160.0; setang -12.4 94.2 0.0"
                    class="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-emerald-300 font-mono text-xs focus:outline-none focus:border-amber-500"
                  />
                  <span class="text-[10px] text-slate-500">
                    Auto-generated from your parsed/snapped position or type custom CS2 binds.
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- TAB 3: IN-GAME SCREENSHOTS -->
          <div v-show="activeTab === 'screenshots'" class="flex flex-col gap-5 animate-fade-in">
            <!-- SNIP NOTIFICATION BANNER -->
            <Transition name="fade">
              <div
                v-if="snapNotification"
                class="p-3 bg-amber-500/20 border-2 border-amber-400 rounded-2xl flex items-center justify-between gap-3 text-xs text-amber-200 shadow-lg"
              >
                <div class="flex items-center gap-2">
                  <Scissors class="w-4 h-4 text-amber-400 shrink-0 animate-pulse" />
                  <span class="font-bold">{{ snapNotification }}</span>
                </div>
                <button
                  type="button"
                  @click="snapNotification = null"
                  class="text-slate-400 hover:text-white p-1 cursor-pointer"
                >
                  <X class="w-3.5 h-3.5" />
                </button>
              </div>
            </Transition>

            <div
              class="p-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs text-amber-300"
            >
              <div class="flex items-center gap-2">
                <Sparkles class="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  <strong>Instant Paste (<kbd class="px-1.5 py-0.5 bg-slate-900 border border-amber-500/40 rounded font-mono text-white text-[10px]">Ctrl + V</kbd>):</strong>
                  Paste any screenshot OR video clip directly in this tab! Use
                  <strong>ShareX</strong>, <strong>Steam Game Recording</strong>, or
                  <strong>+ Snap (<kbd class="px-1.5 py-0.5 bg-slate-900 border border-amber-500/40 rounded font-mono text-white text-[10px]">Win+Shift+S</kbd>)</strong>.
                </span>
              </div>

              <div class="flex items-center gap-2">
                <button
                  type="button"
                  @click="handleDownloadShareXUploader"
                  class="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] rounded-xl transition-all flex items-center gap-1.5 cursor-pointer shadow"
                >
                  <Download class="w-3.5 h-3.5" />
                  <span>⚡ Download ShareX 1-Click Auto-Uploader (.sxcu)</span>
                </button>
                <button
                  type="button"
                  @click="showCaptureAppsGuide = !showCaptureAppsGuide"
                  class="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 border border-amber-500/40 text-amber-300 font-bold text-[11px] rounded-xl transition-all cursor-pointer"
                >
                  {{ showCaptureAppsGuide ? 'Hide App Guide' : 'Show Best Apps Guide' }}
                </button>
              </div>
            </div>

            <!-- PROMINENT FAST UPLOAD & BEST APPS GUIDE CARD -->
            <div
              v-if="showCaptureAppsGuide"
              class="p-4 bg-slate-950/95 border-2 border-amber-500/40 rounded-2xl flex flex-col gap-4 shadow-xl animate-fade-in"
            >
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <div class="flex items-center gap-2">
                  <div class="p-1.5 bg-amber-500/20 text-amber-400 rounded-lg border border-amber-500/30">
                    <Camera class="w-4 h-4" />
                  </div>
                  <div>
                    <h3 class="font-black text-white text-xs sm:text-sm tracking-tight">
                      📸 &amp; 🎥 Best Apps for CS2 Screenshots &amp; Lineup Recording (Fast Upload Guide)
                    </h3>
                    <p class="text-[10px] text-slate-400">
                      Capture in-game crosshair lineups &amp; 60fps throw clips with zero FPS drop and instant
                      <code class="text-amber-300 font-mono">Ctrl + V</code> or 1-click auto-upload
                    </p>
                  </div>
                </div>
                <span class="px-2 py-0.5 bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 rounded-full text-[10px] font-mono font-bold">
                  Supports Ctrl+V Images &amp; MP4 Clips
                </span>
              </div>

              <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <!-- SECTION 1: BEST SCREENSHOT & INSTANT UPLOAD APPS -->
                <div class="p-3.5 bg-slate-900/90 border border-slate-800 rounded-xl flex flex-col gap-2.5">
                  <div class="flex items-center justify-between">
                    <span class="font-black text-amber-400 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                      <Camera class="w-3.5 h-3.5" />
                      1. Best Screenshot &amp; Instant Upload Apps (Recommended #1: ShareX)
                    </span>
                  </div>

                  <div class="flex flex-col gap-2 text-[11px]">
                    <!-- #1 ShareX -->
                    <div class="p-2.5 bg-slate-950 border border-amber-500/40 rounded-lg flex flex-col gap-1.5">
                      <div class="flex flex-wrap items-center justify-between gap-1">
                        <span class="font-black text-amber-300">
                          #1 ShareX (Free, Open-Source — Best Overall for Screenshots + Clips + Auto-Upload)
                        </span>
                        <span class="px-1.5 py-0.5 bg-amber-500 text-slate-950 font-black text-[9px] rounded uppercase">
                          #1 Pick
                        </span>
                      </div>
                      <p class="text-slate-300 text-[10px] leading-relaxed">
                        Custom crosshair/region hotkeys, auto-copies image to clipboard for instant
                        <kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-amber-300 font-mono">Ctrl+V</kbd>
                        into Aim/Standing/Landing slots, records lightweight <code class="text-amber-300">.mp4</code> clips, and supports 1-click
                        <code class="text-amber-300">.sxcu</code> direct upload to CS2Nades.
                      </p>
                      <div class="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          @click="handleDownloadShareXUploader"
                          class="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[10px] rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow"
                        >
                          <Download class="w-3 h-3" />
                          <span>⚡ Download ShareX 1-Click Auto-Uploader (.sxcu)</span>
                        </button>
                        <span class="text-[9px] text-slate-400 font-mono">
                          Double-click .sxcu once to bind ShareX → CS2Nades
                        </span>
                      </div>
                    </div>

                    <!-- #2 Windows Snipping Tool -->
                    <div class="p-2.5 bg-slate-950 border border-slate-800 rounded-lg flex flex-col gap-1">
                      <span class="font-black text-sky-300">
                        #2 Windows Snipping Tool (<kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-white font-mono">Win + Shift + S</kbd> or <code class="text-amber-300">+ Snap</code> button → <kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-white font-mono">Ctrl + V</kbd>)
                      </span>
                      <p class="text-slate-400 text-[10px] leading-relaxed">
                        Zero install required; snip any CS2 frame and press
                        <kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-amber-300 font-mono">Ctrl + V</kbd>
                        directly inside Tab 3 to populate Aim, Standing, or Landing slots.
                      </p>
                    </div>

                    <!-- #3 Built-in Browser CS2 Window Frame Grabber -->
                    <div class="p-2.5 bg-slate-950 border border-slate-800 rounded-lg flex flex-col gap-1.5">
                      <div class="flex items-center justify-between gap-2">
                        <span class="font-black text-emerald-300">
                          #3 Built-in Browser CS2 Window Frame Grabber
                        </span>
                        <div class="flex items-center gap-1">
                          <button
                            type="button"
                            @click="handleBrowserWindowGrab('aim')"
                            :disabled="isSnappingScreen"
                            class="px-2 py-0.5 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 rounded text-[9px] font-bold cursor-pointer flex items-center gap-1"
                          >
                            <Monitor class="w-2.5 h-2.5" />
                            <span>Grab Aim</span>
                          </button>
                          <button
                            type="button"
                            @click="handleBrowserWindowGrab('standing')"
                            :disabled="isSnappingScreen"
                            class="px-2 py-0.5 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 rounded text-[9px] font-bold cursor-pointer"
                          >
                            <span>Grab Standing</span>
                          </button>
                          <button
                            type="button"
                            @click="handleBrowserWindowGrab('landing')"
                            :disabled="isSnappingScreen"
                            class="px-2 py-0.5 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 rounded text-[9px] font-bold cursor-pointer"
                          >
                            <span>Grab Landing</span>
                          </button>
                        </div>
                      </div>
                      <p class="text-slate-400 text-[10px] leading-relaxed">
                        1-click capture directly from the running CS2 game window via browser screen share.
                      </p>
                    </div>
                  </div>
                </div>

                <!-- SECTION 2: BEST LINEUP VIDEO CLIP RECORDERS -->
                <div class="p-3.5 bg-slate-900/90 border border-slate-800 rounded-xl flex flex-col gap-2.5">
                  <div class="flex items-center justify-between">
                    <span class="font-black text-rose-400 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                      <Film class="w-3.5 h-3.5" />
                      2. Best Lineup Video Clip Recorders (1080p60 MP4, 10–15s Throw Clips)
                    </span>
                  </div>

                  <div class="flex flex-col gap-2 text-[11px]">
                    <!-- #1 Steam Game Recording -->
                    <div class="p-2.5 bg-slate-950 border border-emerald-500/40 rounded-lg flex flex-col gap-1">
                      <div class="flex flex-wrap items-center justify-between gap-1">
                        <span class="font-black text-emerald-300">
                          #1 Steam Game Recording (Built-in <kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-white font-mono">Shift + Tab</kbd> Native CS2 Recorder — Best Overall for Clips)
                        </span>
                        <span class="px-1.5 py-0.5 bg-emerald-500 text-slate-950 font-black text-[9px] rounded uppercase">
                          Native CS2
                        </span>
                      </div>
                      <p class="text-slate-300 text-[10px] leading-relaxed">
                        Built directly into Steam with zero FPS penalty, automatic utility/round timeline markers, and 1-click
                        <strong>"Copy to Clipboard"</strong> (<kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-amber-300 font-mono">Ctrl+V</kbd> right here!) or
                        <strong>"Export MP4 file"</strong> to drag straight into the Video dropzone.
                      </p>
                    </div>

                    <!-- #2 OBS Studio (Replay Buffer) -->
                    <div class="p-2.5 bg-slate-950 border border-slate-800 rounded-lg flex flex-col gap-1">
                      <span class="font-black text-cyan-300">
                        #2 OBS Studio (Replay Buffer)
                      </span>
                      <p class="text-slate-400 text-[10px] leading-relaxed">
                        Free &amp; open-source gold standard; set a 15s Replay Buffer (<kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-white font-mono">F8</kbd> hotkey) in
                        <code class="text-cyan-300">1080p60 NVENC/AMF MP4</code> to save tiny 5–10 MB throw clips ready for instant drag-and-drop.
                      </p>
                    </div>

                    <!-- #3 NVIDIA ShadowPlay & AMD Radeon ReLive -->
                    <div class="p-2.5 bg-slate-950 border border-slate-800 rounded-lg flex flex-col gap-1">
                      <span class="font-black text-amber-300">
                        #3 NVIDIA ShadowPlay (<kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-white font-mono">Alt + F10</kbd> / <kbd class="px-1 bg-slate-900 border border-slate-700 rounded text-white font-mono">Alt + F1</kbd>) &amp; AMD Radeon ReLive
                      </span>
                      <p class="text-slate-400 text-[10px] leading-relaxed">
                        Hardware GPU instant replay and screenshot hotkeys with zero performance impact.
                      </p>
                    </div>

                    <!-- #4 Medal.tv / SteelSeries Moments -->
                    <div class="p-2.5 bg-slate-950 border border-slate-800 rounded-lg flex flex-col gap-1">
                      <span class="font-black text-purple-300">
                        #4 Medal.tv / SteelSeries Moments
                      </span>
                      <p class="text-slate-400 text-[10px] leading-relaxed">
                        Auto-clipping with quick built-in trimmers before exporting <code class="text-purple-300">.mp4</code>.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- 3 SLOTS: AIM, STANDING, LANDING -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
              <!-- SLOT 1: AIM / CROSSHAIR ALIGNMENT -->
              <div
                @dragover.prevent
                @drop="handleDrop($event, 'aim')"
                class="flex flex-col gap-2 p-3.5 bg-slate-950 border-2 border-dashed rounded-2xl transition-all"
                :class="
                  formData.aimScreenshot
                    ? 'border-emerald-500/50 bg-emerald-950/10'
                    : 'border-slate-800 hover:border-amber-500/50'
                "
              >
                <div class="flex items-center justify-between">
                  <span class="font-bold text-slate-200 text-xs flex items-center gap-1.5">
                    <Crosshair class="w-3.5 h-3.5 text-amber-400" />
                    <span>Crosshair / Aim Spot *</span>
                  </span>

                  <div class="flex items-center gap-1.5">
                    <span v-if="formData.aimScreenshot" class="text-[10px] text-emerald-400 font-bold"
                      >Uploaded</span
                    >
                    <button
                      type="button"
                      @click="handleDirectScreenSnap('aim')"
                      :disabled="isSnappingScreen"
                      class="px-2 py-0.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 rounded text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer"
                      title="Open Windows Snipping Tool (Win+Shift+S)"
                    >
                      <Camera class="w-3 h-3 text-amber-400" />
                      <span>+ Snap</span>
                    </button>
                  </div>
                </div>

                <!-- PREVIEW OR DROPZONE -->
                <div
                  v-if="formData.aimScreenshot"
                  class="relative aspect-video w-full rounded-xl overflow-hidden group border border-slate-800"
                >
                  <img
                    :src="formData.aimScreenshot"
                    loading="lazy"
                    decoding="async"
                    class="w-full h-full object-cover"
                  />
                  <div
                    class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2"
                  >
                    <button
                      type="button"
                      @click="selectedImagePreview = formData.aimScreenshot"
                      class="p-2 bg-slate-800 text-white rounded-lg hover:bg-slate-700 cursor-pointer"
                    >
                      <Eye class="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      @click="formData.aimScreenshot = ''; formData.imageUrl = ''"
                      class="p-2 bg-rose-600 text-white rounded-lg hover:bg-rose-500 cursor-pointer"
                    >
                      <Trash2 class="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <label
                  v-else
                  class="aspect-video w-full border border-slate-800 hover:border-amber-500/60 rounded-xl flex flex-col items-center justify-center gap-2 p-3 text-center cursor-pointer bg-slate-900/40 hover:bg-slate-900/80 transition-colors"
                >
                  <Upload class="w-6 h-6 text-slate-500" />
                  <span class="text-[11px] font-bold text-slate-300">Drop or Paste Aim Screenshot</span>
                  <span class="text-[9px] text-slate-500">Ctrl+V or click to browse</span>
                  <input
                    type="file"
                    accept="image/*"
                    class="hidden"
                    @change="handleFileInputChange($event, 'aim')"
                  />
                </label>
              </div>

              <!-- SLOT 2: STANDING POSITION -->
              <div
                @dragover.prevent
                @drop="handleDrop($event, 'standing')"
                class="flex flex-col gap-2 p-3.5 bg-slate-950 border-2 border-dashed rounded-2xl transition-all"
                :class="
                  formData.standingScreenshot
                    ? 'border-emerald-500/50 bg-emerald-950/10'
                    : 'border-slate-800 hover:border-amber-500/50'
                "
              >
                <div class="flex items-center justify-between">
                  <span class="font-bold text-slate-200 text-xs flex items-center gap-1.5">
                    <MapPin class="w-3.5 h-3.5 text-sky-400" />
                    <span>Standing / Feet Spot</span>
                  </span>

                  <div class="flex items-center gap-1.5">
                    <span
                      v-if="formData.standingScreenshot"
                      class="text-[10px] text-emerald-400 font-bold"
                      >Uploaded</span
                    >
                    <button
                      type="button"
                      @click="handleDirectScreenSnap('standing')"
                      :disabled="isSnappingScreen"
                      class="px-2 py-0.5 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 rounded text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer"
                      title="Open Windows Snipping Tool (Win+Shift+S)"
                    >
                      <Camera class="w-3 h-3 text-sky-400" />
                      <span>+ Snap</span>
                    </button>
                  </div>
                </div>

                <!-- PREVIEW OR DROPZONE -->
                <div
                  v-if="formData.standingScreenshot"
                  class="relative aspect-video w-full rounded-xl overflow-hidden group border border-slate-800"
                >
                  <img
                    :src="formData.standingScreenshot"
                    loading="lazy"
                    decoding="async"
                    class="w-full h-full object-cover"
                  />
                  <div
                    class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2"
                  >
                    <button
                      type="button"
                      @click="selectedImagePreview = formData.standingScreenshot"
                      class="p-2 bg-slate-800 text-white rounded-lg hover:bg-slate-700 cursor-pointer"
                    >
                      <Eye class="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      @click="formData.standingScreenshot = ''"
                      class="p-2 bg-rose-600 text-white rounded-lg hover:bg-rose-500 cursor-pointer"
                    >
                      <Trash2 class="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <label
                  v-else
                  class="aspect-video w-full border border-slate-800 hover:border-amber-500/60 rounded-xl flex flex-col items-center justify-center gap-2 p-3 text-center cursor-pointer bg-slate-900/40 hover:bg-slate-900/80 transition-colors"
                >
                  <Upload class="w-6 h-6 text-slate-500" />
                  <span class="text-[11px] font-bold text-slate-300">Drop Standing Screenshot</span>
                  <span class="text-[9px] text-slate-500">Wall/Corner position</span>
                  <input
                    type="file"
                    accept="image/*"
                    class="hidden"
                    @change="handleFileInputChange($event, 'standing')"
                  />
                </label>
              </div>

              <!-- SLOT 3: LANDING / RESULT -->
              <div
                @dragover.prevent
                @drop="handleDrop($event, 'landing')"
                class="flex flex-col gap-2 p-3.5 bg-slate-950 border-2 border-dashed rounded-2xl transition-all"
                :class="
                  formData.landingScreenshot
                    ? 'border-emerald-500/50 bg-emerald-950/10'
                    : 'border-slate-800 hover:border-amber-500/50'
                "
              >
                <div class="flex items-center justify-between">
                  <span class="font-bold text-slate-200 text-xs flex items-center gap-1.5">
                    <Sparkles class="w-3.5 h-3.5 text-rose-400" />
                    <span>Landing Result Spot</span>
                  </span>

                  <div class="flex items-center gap-1.5">
                    <span
                      v-if="formData.landingScreenshot"
                      class="text-[10px] text-emerald-400 font-bold"
                      >Uploaded</span
                    >
                    <button
                      type="button"
                      @click="handleDirectScreenSnap('landing')"
                      :disabled="isSnappingScreen"
                      class="px-2 py-0.5 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 rounded text-[10px] font-bold transition-all flex items-center gap-1 cursor-pointer"
                      title="Open Windows Snipping Tool (Win+Shift+S)"
                    >
                      <Camera class="w-3 h-3 text-rose-400" />
                      <span>+ Snap</span>
                    </button>
                  </div>
                </div>

                <!-- PREVIEW OR DROPZONE -->
                <div
                  v-if="formData.landingScreenshot"
                  class="relative aspect-video w-full rounded-xl overflow-hidden group border border-slate-800"
                >
                  <img
                    :src="formData.landingScreenshot"
                    loading="lazy"
                    decoding="async"
                    class="w-full h-full object-cover"
                  />
                  <div
                    class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2"
                  >
                    <button
                      type="button"
                      @click="selectedImagePreview = formData.landingScreenshot"
                      class="p-2 bg-slate-800 text-white rounded-lg hover:bg-slate-700 cursor-pointer"
                    >
                      <Eye class="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      @click="formData.landingScreenshot = ''"
                      class="p-2 bg-rose-600 text-white rounded-lg hover:bg-rose-500 cursor-pointer"
                    >
                      <Trash2 class="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <label
                  v-else
                  class="aspect-video w-full border border-slate-800 hover:border-amber-500/60 rounded-xl flex flex-col items-center justify-center gap-2 p-3 text-center cursor-pointer bg-slate-900/40 hover:bg-slate-900/80 transition-colors"
                >
                  <Upload class="w-6 h-6 text-slate-500" />
                  <span class="text-[11px] font-bold text-slate-300">Drop Landing Result</span>
                  <span class="text-[9px] text-slate-500">Smoke bloom / fire spread</span>
                  <input
                    type="file"
                    accept="image/*"
                    class="hidden"
                    @change="handleFileInputChange($event, 'landing')"
                  />
                </label>
              </div>
            </div>

            <!-- VIDEO CLIP & RECORDING SECTION -->
            <div class="p-4 bg-slate-950 border border-slate-800 rounded-2xl flex flex-col gap-3 mt-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <div class="p-1.5 bg-rose-500/20 text-rose-400 rounded-lg">
                    <Video class="w-4 h-4" />
                  </div>
                  <div>
                    <span class="font-bold text-xs text-white uppercase tracking-wider flex items-center gap-2">
                      Lineup Throw Video Clip
                      <span class="px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 text-[10px] font-mono"
                        >Secondary Option</span
                      >
                    </span>
                    <p class="text-[10px] text-slate-400">
                      Lineups prioritize high-res screenshots first, then video clips as a secondary
                      motion guide.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  @click="showClipSoftwareGuide = !showClipSoftwareGuide"
                  class="px-2.5 py-1 bg-slate-900 hover:bg-slate-850 border border-amber-500/40 text-amber-300 rounded-xl text-[11px] font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow"
                >
                  <HelpCircle class="w-3.5 h-3.5 text-amber-400" />
                  <span>{{
                    showClipSoftwareGuide ? 'Hide Clip Guide' : '🎥 Best Clip Software Guide'
                  }}</span>
                </button>
              </div>

              <div
                v-if="showClipSoftwareGuide"
                class="p-3.5 bg-slate-900/90 border border-amber-500/30 rounded-xl flex flex-col gap-3 text-xs animate-fade-in"
              >
                <div class="flex items-center justify-between border-b border-slate-800 pb-2">
                  <span
                    class="font-black text-amber-400 uppercase tracking-wider text-[11px] flex items-center gap-1.5"
                  >
                    <Film class="w-3.5 h-3.5" />
                    Top Recommended Software to Clip CS2 Lineups
                  </span>
                  <span class="text-[10px] font-mono text-slate-400"
                    >Optimal settings: 1080p60 • MP4 • 15s</span
                  >
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px]">
                  <div class="p-2.5 bg-slate-950 rounded-lg border border-slate-800 flex flex-col gap-1">
                    <span class="font-black text-emerald-400">1. NVIDIA ShadowPlay</span>
                    <p class="text-slate-400 text-[10px] leading-tight">
                      Built into GeForce Experience / NVIDIA App. Zero FPS drop.
                    </p>
                    <span class="font-mono text-amber-300 font-bold text-[10px] mt-auto">
                      Hotkey:
                      <kbd class="bg-slate-900 px-1 rounded text-white border border-slate-700"
                        >Alt + F10</kbd
                      >
                    </span>
                  </div>

                  <div class="p-2.5 bg-slate-950 rounded-lg border border-slate-800 flex flex-col gap-1">
                    <span class="font-black text-cyan-400">2. OBS Replay Buffer</span>
                    <p class="text-slate-400 text-[10px] leading-tight">
                      100% Free &amp; Open Source. Set 15s buffer in Settings &gt; Output &gt; Replay
                      Buffer.
                    </p>
                    <span class="font-mono text-amber-300 font-bold text-[10px] mt-auto">
                      Hotkey: Custom (e.g.
                      <kbd class="bg-slate-900 px-1 rounded text-white border border-slate-700"
                        >F8</kbd
                      >)
                    </span>
                  </div>

                  <div class="p-2.5 bg-slate-950 rounded-lg border border-slate-800 flex flex-col gap-1">
                    <span class="font-black text-rose-400">3. AMD Radeon ReLive</span>
                    <p class="text-slate-400 text-[10px] leading-tight">
                      Built into AMD Software: Adrenalin. High quality GPU hardware encoder.
                    </p>
                    <span class="font-mono text-amber-300 font-bold text-[10px] mt-auto">
                      Hotkey:
                      <kbd class="bg-slate-900 px-1 rounded text-white border border-slate-700"
                        >Ctrl+Shift+S</kbd
                      >
                    </span>
                  </div>

                  <div class="p-2.5 bg-slate-950 rounded-lg border border-slate-800 flex flex-col gap-1">
                    <span class="font-black text-amber-400">4. Medal.tv / Moments</span>
                    <p class="text-slate-400 text-[10px] leading-tight">
                      Automatic CS2 bookmarking &amp; 1-click cloud sharing/trimming.
                    </p>
                    <span class="font-mono text-amber-300 font-bold text-[10px] mt-auto">
                      Hotkey:
                      <kbd class="bg-slate-900 px-1 rounded text-white border border-slate-700"
                        >F8</kbd
                      >
                    </span>
                  </div>
                </div>
              </div>

              <!-- VIDEO DROPZONE & PREVIEW -->
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-stretch">
                <div
                  @dragover.prevent
                  @drop="handleVideoDrop"
                  class="flex flex-col gap-2 p-3 bg-slate-900/60 border-2 border-dashed border-slate-800 hover:border-rose-500/50 rounded-xl transition-all justify-center"
                >
                  <label class="flex flex-col items-center justify-center gap-1.5 p-3 text-center cursor-pointer">
                    <Upload class="w-5 h-5 text-rose-400" />
                    <span class="text-xs font-bold text-slate-200">
                      {{ isUploadingVideo ? 'Uploading Video File...' : 'Upload Video File (MP4, WebM, MOV)' }}
                    </span>
                    <span class="text-[10px] text-slate-500"
                      >Drag &amp; drop 15-30s CS2 throw clip or click to browse</span
                    >
                    <input
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime,video/x-matroska"
                      class="hidden"
                      @change="handleVideoFileInputChange"
                    />
                  </label>
                </div>

                <div class="flex flex-col gap-2 p-3 bg-slate-900/60 border border-slate-800 rounded-xl justify-between">
                  <div
                    v-if="formData.videoUrl"
                    class="relative aspect-video w-full rounded-lg overflow-hidden bg-black border border-slate-700 group"
                  >
                    <video
                      :src="formData.videoUrl"
                      controls
                      autoplay
                      loop
                      muted
                      playsinline
                      class="w-full h-full object-contain"
                    ></video>
                    <button
                      type="button"
                      @click="formData.videoUrl = ''"
                      class="absolute top-1.5 right-1.5 p-1.5 bg-rose-600/90 hover:bg-rose-500 text-white rounded-lg transition-colors cursor-pointer shadow"
                      title="Remove Video"
                    >
                      <Trash2 class="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div v-else class="flex flex-col gap-1.5">
                    <label class="text-[11px] font-bold text-slate-300"
                      >Or Paste Video URL / YouTube Embed:</label
                    >
                    <input
                      v-model="formData.videoUrl"
                      type="text"
                      placeholder="https://www.youtube.com/embed/... or direct MP4 link"
                      class="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-amber-500 font-mono"
                    />
                  </div>
                </div>
              </div>

              <!-- EXTERNAL IMAGE URL ASSET -->
              <div class="flex flex-col gap-1 pt-1 border-t border-slate-800/80">
                <label class="text-[11px] font-bold text-slate-400 flex items-center gap-1.5">
                  <ImageIcon class="w-3 h-3 text-sky-400" />
                  <span>External Image Thumbnail URL (Optional):</span>
                </label>
                <input
                  v-model="formData.imageUrl"
                  type="text"
                  placeholder="https://... image link"
                  class="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-white text-xs focus:outline-none focus:border-amber-500 font-mono"
                />
              </div>
            </div>
          </div>

          <!-- TAB 4: INSTRUCTIONS & NOTES -->
          <div v-show="activeTab === 'guide'" class="flex flex-col gap-4 animate-fade-in">
            <div class="flex flex-col gap-2">
              <div class="flex items-center justify-between">
                <label class="font-bold text-slate-300">Step-by-Step Instructions</label>
                <button
                  type="button"
                  @click="addInstructionStep"
                  class="flex items-center gap-1 text-xs text-amber-400 hover:text-amber-300 font-bold cursor-pointer"
                >
                  <Plus class="w-3.5 h-3.5" />
                  <span>Add Step</span>
                </button>
              </div>

              <div
                v-for="(_, idx) in formData.instructions"
                :key="idx"
                class="flex items-center gap-2"
              >
                <span class="w-6 text-center font-mono font-bold text-slate-500">{{ idx + 1 }}.</span>
                <input
                  v-model="formData.instructions[idx]"
                  type="text"
                  placeholder="e.g. Wedge yourself into the corner of the trash can..."
                  class="flex-grow bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  @click="removeInstructionStep(idx)"
                  class="p-2 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
                >
                  <Trash2 class="w-4 h-4" />
                </button>
              </div>
            </div>

            <div class="flex flex-col gap-1.5">
              <label class="font-bold text-slate-300">Description / Tactical Purpose</label>
              <textarea
                v-model="formData.description"
                rows="2"
                placeholder="Deep smoke that blocks snipers nest vision into Top Mid without gaps..."
                class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-amber-500 resize-none"
              ></textarea>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Tags (comma separated)</label>
                <input
                  v-model="formData.tags"
                  type="text"
                  placeholder="Execute, Fast Mid, Default, Retake"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="font-bold text-slate-300">Difficulty</label>
                <select
                  v-model="formData.difficulty"
                  class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-bold focus:outline-none focus:border-amber-500"
                >
                  <option value="easy">Easy (100% Consistent)</option>
                  <option value="medium">Medium (Requires specific lineup alignment)</option>
                  <option value="hard">Hard (Pixel-perfect / Running Jumpthrow)</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        <!-- FOOTER -->
        <div
          class="flex items-center justify-between p-4 sm:p-5 border-t border-slate-800 bg-slate-950/70"
        >
          <button
            type="button"
            @click="formData.isTeamShared = !formData.isTeamShared"
            :class="[
              'flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-bold text-xs transition-colors cursor-pointer border',
              formData.isTeamShared
                ? 'bg-amber-500/20 text-amber-400 border-amber-500/40'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            ]"
          >
            <Share2 v-if="formData.isTeamShared" class="w-3.5 h-3.5" />
            <Lock v-else class="w-3.5 h-3.5" />
            <span>{{ formData.isTeamShared ? 'Shared with Squad' : 'Private to Me' }}</span>
          </button>

          <div class="flex items-center gap-3">
            <button
              type="button"
              @click="lineupStore.isAddModalOpen = false"
              class="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs rounded-xl transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              @click="handleSubmit"
              class="flex items-center gap-1.5 px-5 py-2 font-black text-xs rounded-xl shadow-lg transition-all cursor-pointer hover:opacity-90"
              :style="{ backgroundColor: themeStore.customAccentColor, color: '#020617' }"
            >
              <Check class="w-4 h-4 stroke-[3]" />
              <span>{{ lineupStore.isEditMode ? 'Update Lineup' : 'Save Lineup' }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- FULL-SCREEN IMAGE PREVIEW LIGHTBOX -->
      <div
        v-if="selectedImagePreview"
        class="fixed inset-0 z-[100000] bg-black/90 flex items-center justify-center p-4 cursor-pointer"
        @click="selectedImagePreview = null"
      >
        <div class="relative max-w-4xl max-h-[90vh]">
          <img
            :src="selectedImagePreview"
            class="max-w-full max-h-[85vh] rounded-2xl shadow-2xl object-contain"
          />
          <button
            @click="selectedImagePreview = null"
            class="absolute top-2 right-2 p-2 bg-slate-900/80 text-white rounded-full hover:bg-slate-800"
          >
            <X class="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
