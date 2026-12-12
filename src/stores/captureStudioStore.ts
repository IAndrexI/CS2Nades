import { defineStore } from 'pinia'
import { ref } from 'vue'
import axios from 'axios'
import { io, type Socket } from 'socket.io-client'
import {
  getLiveCaptureSession,
  generateCrosshairZoomImage,
  renderKeysCardImage,
  type RecordedClip
} from '../utils/screenCapture'
import { useCs2ServerStore } from './cs2ServerStore'
import { useMapStore } from './mapStore'
import { useLineupStore } from './lineupStore'
import {
  estimateLandingWorldCoords,
  formatSetPosCommand,
  normalizeMapId,
  parseGetPosCommand,
  resolveRadarFloor,
  worldToRadarCoords
} from '../core/radar/coordinateEngine'
import { snapPointToMapBounds } from '../core/radar/mapBounds'
import type { GrenadeType, MouseClickType, MovementType, Point2D, RadarFloorId, ThrowType } from '../types'

export interface CaptureStepInboundEvent {
  step: 'standing' | 'aim' | 'keys' | 'landing' | 'record_toggle' | 'save' | 'saved' | 'reset'
  imageUrl?: string | null
  videoUrl?: string | null
  worldPos?: { x: number; y: number; z: number; pitch?: number; yaw?: number; roll?: number } | null
  radarCoords?: Point2D | null
  radarFloor?: RadarFloorId
  mapId?: string
  grenadeType?: GrenadeType
  timestamp: number
}

export function deriveThrowAndMovementFromKeys(
  keys: string[],
  clickType: MouseClickType
): { throwType: ThrowType; movementType: MovementType; summary: string } {
  const set = new Set(keys.map((k) => k.toUpperCase()))
  const hasW = set.has('W')
  const hasMove = hasW || set.has('A') || set.has('S') || set.has('D')
  const hasShift = set.has('SHIFT')
  const hasCtrl = set.has('CTRL')
  const hasJump = set.has('SPACE')

  let movementType: MovementType = 'stationary'
  if (hasCtrl && hasMove) movementType = 'crouch_walk'
  else if (hasCtrl) movementType = 'crouch'
  else if (hasShift && hasMove) movementType = 'walking'
  else if (hasMove) movementType = 'running'

  let throwType: ThrowType = 'standing'
  if (hasJump && hasCtrl) throwType = 'crouch_jumpthrow'
  else if (hasJump && hasW && !hasShift) throwType = 'w_jumpthrow'
  else if (hasJump && hasMove) throwType = 'run_jumpthrow'
  else if (hasJump) throwType = 'jumpthrow'
  else if (hasMove && hasShift) throwType = 'walkthrow'
  else if (hasMove) throwType = 'runthrow'
  else if (hasCtrl) throwType = 'crouch'
  else if (clickType === 'both') throwType = 'left_right_click'
  else if (clickType === 'right') throwType = 'rightclick'
  else throwType = 'standing'

  const parts: string[] = []
  if (hasCtrl) parts.push('Ctrl')
  if (hasShift) parts.push('Shift')
  for (const k of ['W', 'A', 'S', 'D']) {
    if (set.has(k)) parts.push(k)
  }
  if (hasJump) parts.push('Jump')
  parts.push(clickType === 'both' ? 'Left+Right Click' : clickType === 'right' ? 'Right Click' : 'Left Click')

  return {
    throwType,
    movementType,
    summary: parts.join(' + ')
  }
}

export const useCaptureStudioStore = defineStore('captureStudio', () => {
  const cs2Store = useCs2ServerStore()
  const mapStore = useMapStore()
  const lineupStore = useLineupStore()
  const session = getLiveCaptureSession()

  const isGameConnected = ref(false)
  const gameWindowLabel = ref('')
  const isBusy = ref(false)
  const isRecording = ref(false)
  const recordingSeconds = ref(0)
  const statusMessage = ref<string | null>(null)
  const statusTone = ref<'info' | 'success' | 'warning' | 'error'>('info')
  const lastInboundEvent = ref<CaptureStepInboundEvent | null>(null)

  let socket: Socket | null = null
  let statusTimer: ReturnType<typeof setTimeout> | null = null

  session.onEnded(() => {
    isGameConnected.value = false
    isRecording.value = false
    recordingSeconds.value = 0
    gameWindowLabel.value = ''
    notify('CS2 game window stream disconnected.', 'warning')
  })

  function notify(msg: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info', durationMs = 5000) {
    statusMessage.value = msg
    statusTone.value = tone
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      statusMessage.value = null
    }, durationMs)
  }

  function getSocketUrl(): string {
    if (typeof window !== 'undefined') {
      const port = window.location.port
      if (port === '5173' || port === '3000') {
        return `${window.location.protocol}//${window.location.hostname}:5000`
      }
      return window.location.origin
    }
    return 'http://localhost:5000'
  }

  function initSocket() {
    if (socket || typeof window === 'undefined') return
    socket = io(getSocketUrl(), {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 10
    })

    socket.on('cs2:capture-step', (payload: CaptureStepInboundEvent) => {
      if (!payload) return
      lastInboundEvent.value = {
        ...payload,
        timestamp: payload.timestamp || Date.now()
      }
      if (payload.step === 'standing') {
        notify('Captured Standing Spot from CS2 in-game hotkey.', 'success')
      } else if (payload.step === 'aim') {
        notify('Captured Aim Lineup Spot from CS2 in-game hotkey.', 'success')
      } else if (payload.step === 'landing') {
        notify('Captured Final Landing Spot from CS2 in-game hotkey.', 'success')
      } else if (payload.step === 'saved') {
        notify('Lineup auto-saved & synced to the website.', 'success')
      }
    })
  }

  initSocket()

  async function uploadMediaDataUrl(dataUrl: string, kind: 'image' | 'video', filename: string): Promise<string> {
    try {
      const body = kind === 'video' ? { video: dataUrl, filename } : { image: dataUrl, filename }
      const res = await axios.post('/api/upload', body)
      if (res.data?.url) return res.data.url
    } catch {
      // Fallback to local dataUrl when offline
    }
    return dataUrl
  }

  async function connectGameWindow(): Promise<boolean> {
    isBusy.value = true
    try {
      const info = await session.connect()
      isGameConnected.value = info.connected
      gameWindowLabel.value = info.label
      notify(`Connected to ${info.label} (${info.width}×${info.height}). Ready for 1-button capture.`, 'success')
      return true
    } catch (err: any) {
      if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
        notify(err?.message || 'Could not connect to CS2 game window.', 'error')
      }
      isGameConnected.value = session.isConnected()
      return false
    } finally {
      isBusy.value = false
    }
  }

  function disconnectGameWindow() {
    session.disconnect()
    isGameConnected.value = false
    isRecording.value = false
    recordingSeconds.value = 0
    gameWindowLabel.value = ''
    notify('Disconnected game window capture.', 'info')
  }

  function getLiveStream(): MediaStream | null {
    return session.getStream()
  }

  async function grabPositionFromGsiOrClipboard(fallbackMapId: string) {
    const tel = cs2Store.liveTelemetry
    if (tel.positionAvailable && tel.worldPos && tel.radarCoords) {
      const mapId = normalizeMapId(tel.mapId || fallbackMapId)
      const floor = tel.radarFloor || resolveRadarFloor(mapId, tel.worldPos.z)
      const snapped = snapPointToMapBounds(mapId, tel.radarCoords, floor)
      return {
        mapId,
        radarFloor: floor,
        worldPos: { ...tel.worldPos },
        radarCoords: { x: snapped.x, y: snapped.y },
        consoleCommand: formatSetPosCommand(tel.worldPos),
        grenadeType: tel.activeGrenadeType || undefined,
        side: tel.team === 'CT' ? ('ct' as const) : tel.team === 'T' ? ('t' as const) : undefined,
        source: 'GSI' as const
      }
    }

    // Try silent clipboard check for `setpos` copied via CS2 console `getpos`
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        const clip = await navigator.clipboard.readText()
        if (clip && /setpos/i.test(clip)) {
          const parsed = parseGetPosCommand(clip)
          if (parsed) {
            const mapId = normalizeMapId(fallbackMapId)
            const floor = resolveRadarFloor(mapId, parsed.z)
            const rawRadar = worldToRadarCoords(mapId, parsed.x, parsed.y)
            const snapped = snapPointToMapBounds(mapId, rawRadar, floor)
            return {
              mapId,
              radarFloor: floor,
              worldPos: parsed,
              radarCoords: { x: snapped.x, y: snapped.y },
              consoleCommand: formatSetPosCommand(parsed),
              grenadeType: undefined,
              side: undefined,
              source: 'CLIPBOARD' as const
            }
          }
        }
      } catch {
        // Clipboard permission denied — non-blocking
      }
    }

    return null
  }

  async function captureFrameForSlot(
    slot: 'standing' | 'aim' | 'landing',
    currentMapId: string,
    currentThrowType: ThrowType = 'standing'
  ): Promise<{
    imageUrl: string
    aimZoomUrl?: string
    position: Awaited<ReturnType<typeof grabPositionFromGsiOrClipboard>>
    estimatedLanding?: Point2D
  } | null> {
    isBusy.value = true
    try {
      if (!session.isConnected()) {
        const ok = await connectGameWindow()
        if (!ok) return null
      }

      const frame = await session.grabFrame(0.92)
      isGameConnected.value = session.isConnected()

      const imageUrl = await uploadMediaDataUrl(
        frame.dataUrl,
        'image',
        `cs2-${slot}-${frame.timestamp}.jpg`
      )

      let aimZoomUrl: string | undefined
      if (slot === 'aim') {
        try {
          const zoomData = await generateCrosshairZoomImage(frame.dataUrl, 2.6)
          aimZoomUrl = await uploadMediaDataUrl(
            zoomData,
            'image',
            `cs2-aim-zoom-${frame.timestamp}.jpg`
          )
        } catch {
          // Optional zoom crop failed cleanly
        }
      }

      const position = await grabPositionFromGsiOrClipboard(currentMapId)
      let estimatedLanding: Point2D | undefined
      if (position?.worldPos && (slot === 'aim' || slot === 'standing')) {
        const estWorld = estimateLandingWorldCoords(position.worldPos, currentThrowType)
        const rawEst = worldToRadarCoords(position.mapId, estWorld.x, estWorld.y)
        const snappedEst = snapPointToMapBounds(position.mapId, rawEst, position.radarFloor)
        estimatedLanding = { x: snappedEst.x, y: snappedEst.y }
      }

      const label =
        slot === 'standing'
          ? 'Standing Spot'
          : slot === 'aim'
            ? 'Aim Lineup Spot'
            : 'Final Landing Spot'
      notify(
        position
          ? `Captured ${label} + exact ${position.source} coordinates (${position.radarCoords.x}%, ${position.radarCoords.y}%).`
          : `Captured ${label} (${frame.width}×${frame.height}).`,
        'success'
      )

      return { imageUrl, aimZoomUrl, position, estimatedLanding }
    } catch (err: any) {
      notify(err?.message || `Failed to capture ${slot} frame.`, 'error')
      return null
    } finally {
      isBusy.value = false
    }
  }

  async function generateAndUploadKeysImage(config: {
    keys: string[]
    clickType: MouseClickType
    throwType: ThrowType
    movementType: MovementType
    movementDetails?: string
    title?: string
    upload?: boolean
  }): Promise<string> {
    const dataUrl = renderKeysCardImage({
      keys: config.keys,
      clickType: config.clickType,
      throwType: config.throwType,
      movementType: config.movementType,
      movementDetails: config.movementDetails,
      title: config.title
    })
    if (!dataUrl) return ''
    if (config.upload) {
      return uploadMediaDataUrl(dataUrl, 'image', `cs2-keys-${Date.now()}.png`)
    }
    return dataUrl
  }

  async function startVideoRecording(
    onAutoFinished?: (videoUrl: string) => void
  ): Promise<boolean> {
    try {
      if (!session.isConnected()) {
        const ok = await connectGameWindow()
        if (!ok) return false
      }
      recordingSeconds.value = 0
      await session.startRecording(
        25,
        (secs) => {
          recordingSeconds.value = secs
        },
        async (clip: RecordedClip | null) => {
          isRecording.value = false
          if (clip) {
            const url = await uploadMediaDataUrl(
              clip.dataUrl,
              'video',
              `cs2-lineup-clip-${Date.now()}.webm`
            )
            notify(`Saved ${(clip.durationMs / 1000).toFixed(1)}s lineup recording.`, 'success')
            onAutoFinished?.(url)
          }
        }
      )
      isRecording.value = true
      notify('Recording CS2 lineup clip... Perform your throw and click Stop when done.', 'info')
      return true
    } catch (err: any) {
      isRecording.value = false
      notify(err?.message || 'Could not start built-in video recording.', 'error')
      return false
    }
  }

  async function stopVideoRecording(): Promise<string | null> {
    if (!session.isRecording()) {
      isRecording.value = false
      return null
    }
    isBusy.value = true
    try {
      const clip = await session.stopRecording()
      isRecording.value = false
      if (!clip) return null
      const url = await uploadMediaDataUrl(
        clip.dataUrl,
        'video',
        `cs2-lineup-clip-${Date.now()}.webm`
      )
      notify(`Attached ${(clip.durationMs / 1000).toFixed(1)}s throw video clip.`, 'success')
      return url
    } catch (err: any) {
      isRecording.value = false
      notify(err?.message || 'Failed to finalize recording.', 'error')
      return null
    } finally {
      isBusy.value = false
    }
  }

  function triggerRemoteCaptureCommand(step: 'standing' | 'aim' | 'landing' | 'record_toggle' | 'save') {
    if (step !== 'save' && !lineupStore.isAddModalOpen) {
      lineupStore.isAddModalOpen = true
    }
    lastInboundEvent.value = {
      step,
      mapId: mapStore.currentMapId,
      timestamp: Date.now()
    }
  }

  return {
    isGameConnected,
    gameWindowLabel,
    isBusy,
    isRecording,
    recordingSeconds,
    statusMessage,
    statusTone,
    lastInboundEvent,
    notify,
    connectGameWindow,
    disconnectGameWindow,
    getLiveStream,
    captureFrameForSlot,
    generateAndUploadKeysImage,
    startVideoRecording,
    stopVideoRecording,
    triggerRemoteCaptureCommand
  }
})
