/**
 * CS2 Built-In Screen Capture, Crosshair Zoom, Visual Keys Card & Video Recorder Engine
 * - Persistent LiveGameCaptureSession connects once to the CS2 game window via getDisplayMedia
 * - Instant zero-picker snapshots for Standing Spot, Aim Lineup, and Final Landing Spot
 * - Built-in MediaRecorder for optional throw video clips (no OBS/ShadowPlay required)
 * - Automatic crisp visual Keys-To-Press card PNG generator (keysScreenshot)
 * - Automatic 2.6x Aim Crosshair Zoom generator (aimZoomScreenshot)
 * - Native Windows Snipping Tool & ShareX .sxcu fallback utilities
 */

export interface CapturedFrame {
  dataUrl: string
  width: number
  height: number
  timestamp: number
}

export interface RecordedClip {
  blob: Blob
  dataUrl: string
  mimeType: string
  durationMs: number
}

export interface KeysCardConfig {
  keys: string[]
  clickType: 'left' | 'right' | 'both'
  throwType: string
  movementType: string
  movementDetails?: string
  grenadeType?: string
  title?: string
}

/**
 * Opens Windows Snipping Tool (Win + Shift + S) via native protocol URI
 */
export function openWindowsSnippingTool(): boolean {
  if (typeof window === 'undefined') return false

  try {
    const link = document.createElement('a')
    link.href = 'ms-screenclip:'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    return true
  } catch {
    try {
      window.location.href = 'ms-screenclip:'
      return true
    } catch (err) {
      console.warn('Failed to open ms-screenclip protocol:', err)
      return false
    }
  }
}

/**
 * Persistent Live Game Window Capture & Video Recording Session.
 * Connects to the CS2 game window ONCE and allows unlimited instant 1-button
 * snapshots and optional MediaRecorder video clips without re-prompting.
 */
export class LiveGameCaptureSession {
  private stream: MediaStream | null = null
  private videoEl: HTMLVideoElement | null = null
  private mediaRecorder: MediaRecorder | null = null
  private recordedChunks: BlobPart[] = []
  private recordStartedAt = 0
  private recordTimer: ReturnType<typeof setInterval> | null = null
  private maxRecordTimeout: ReturnType<typeof setTimeout> | null = null
  private stopResolve: ((clip: RecordedClip | null) => void) | null = null
  private onStreamEndedCallbacks = new Set<() => void>()

  public isConnected(): boolean {
    if (!this.stream) return false
    const tracks = this.stream.getVideoTracks()
    return tracks.length > 0 && tracks.some((t) => t.readyState === 'live')
  }

  public isRecording(): boolean {
    return Boolean(this.mediaRecorder && this.mediaRecorder.state === 'recording')
  }

  public getStream(): MediaStream | null {
    return this.isConnected() ? this.stream : null
  }

  public getVideoLabel(): string {
    const track = this.stream?.getVideoTracks()[0]
    return track?.label || 'CS2 Game Window'
  }

  public onEnded(cb: () => void): () => void {
    this.onStreamEndedCallbacks.add(cb)
    return () => this.onStreamEndedCallbacks.delete(cb)
  }

  public async connect(): Promise<{ connected: boolean; label: string; width: number; height: number }> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('Built-in screen capture requires a desktop Chromium, Edge, or Firefox browser over HTTPS or localhost.')
    }

    if (this.isConnected() && this.videoEl) {
      return {
        connected: true,
        label: this.getVideoLabel(),
        width: this.videoEl.videoWidth || 1920,
        height: this.videoEl.videoHeight || 1080
      }
    }

    this.disconnect()

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: 'window',
        frameRate: { ideal: 60, max: 60 },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      } as MediaTrackConstraints,
      audio: false
    })

    const videoTrack = stream.getVideoTracks()[0]
    if (!videoTrack) {
      stream.getTracks().forEach((t) => t.stop())
      throw new Error('No video track received from selected window.')
    }

    videoTrack.addEventListener('ended', () => {
      this.disconnect()
      this.onStreamEndedCallbacks.forEach((cb) => cb())
    })

    const video = document.createElement('video')
    video.srcObject = stream
    video.muted = true
    video.playsInline = true

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = async () => {
        try {
          await video.play()
          resolve()
        } catch (e) {
          reject(e)
        }
      }
      video.onerror = (e) => reject(e)
    })

    // Wait a brief frame so the first image is decoded cleanly
    await new Promise((r) => setTimeout(r, 120))

    this.stream = stream
    this.videoEl = video

    return {
      connected: true,
      label: videoTrack.label || 'CS2 Game Window',
      width: video.videoWidth || 1920,
      height: video.videoHeight || 1080
    }
  }

  public disconnect(): void {
    if (this.recordTimer) {
      clearInterval(this.recordTimer)
      this.recordTimer = null
    }
    if (this.maxRecordTimeout) {
      clearTimeout(this.maxRecordTimeout)
      this.maxRecordTimeout = null
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop()
      } catch {
        // ignore
      }
    }
    this.mediaRecorder = null
    this.recordedChunks = []

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop())
      this.stream = null
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null
      this.videoEl = null
    }
  }

  public async grabFrame(quality = 0.92): Promise<CapturedFrame> {
    if (!this.isConnected() || !this.videoEl) {
      await this.connect()
    }
    if (!this.videoEl) {
      throw new Error('Game window stream is not connected.')
    }

    const width = this.videoEl.videoWidth || 1920
    const height = this.videoEl.videoHeight || 1080
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Could not initialize canvas context for frame snapshot.')
    }

    ctx.drawImage(this.videoEl, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/jpeg', quality)

    return {
      dataUrl,
      width,
      height,
      timestamp: Date.now()
    }
  }

  public async startRecording(
    maxDurationSeconds = 25,
    onTick?: (elapsedSeconds: number) => void,
    onAutoStop?: (clip: RecordedClip | null) => void
  ): Promise<void> {
    if (!this.isConnected() || !this.stream) {
      await this.connect()
    }
    if (!this.stream) {
      throw new Error('Connect your CS2 game window before recording.')
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('Built-in video recording (MediaRecorder) is not supported in this browser.')
    }
    if (this.isRecording()) return

    const preferredMimes = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
      'video/mp4'
    ]
    const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || ''

    this.recordedChunks = []
    this.recordStartedAt = Date.now()
    const recorder = mimeType
      ? new MediaRecorder(this.stream, { mimeType, videoBitsPerSecond: 4_500_000 })
      : new MediaRecorder(this.stream)

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedChunks.push(ev.data)
      }
    }

    recorder.onstop = async () => {
      if (this.recordTimer) {
        clearInterval(this.recordTimer)
        this.recordTimer = null
      }
      if (this.maxRecordTimeout) {
        clearTimeout(this.maxRecordTimeout)
        this.maxRecordTimeout = null
      }

      const durationMs = Math.max(200, Date.now() - this.recordStartedAt)
      const finalMime = recorder.mimeType || mimeType || 'video/webm'
      const blob = new Blob(this.recordedChunks, { type: finalMime })
      this.recordedChunks = []
      this.mediaRecorder = null

      if (blob.size === 0) {
        const resolver = this.stopResolve
        this.stopResolve = null
        resolver?.(null)
        onAutoStop?.(null)
        return
      }

      const dataUrl = await blobToDataUrl(blob)
      const clip: RecordedClip = {
        blob,
        dataUrl,
        mimeType: finalMime,
        durationMs
      }

      const resolver = this.stopResolve
      this.stopResolve = null
      if (resolver) {
        resolver(clip)
      } else {
        onAutoStop?.(clip)
      }
    }

    this.mediaRecorder = recorder
    recorder.start(250)

    if (onTick) {
      onTick(0)
      this.recordTimer = setInterval(() => {
        const secs = Math.floor((Date.now() - this.recordStartedAt) / 1000)
        onTick(secs)
      }, 250)
    }

    if (maxDurationSeconds > 0) {
      this.maxRecordTimeout = setTimeout(() => {
        if (this.isRecording()) {
          this.mediaRecorder?.stop()
        }
      }, maxDurationSeconds * 1000)
    }
  }

  public stopRecording(): Promise<RecordedClip | null> {
    if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
      return Promise.resolve(null)
    }
    return new Promise<RecordedClip | null>((resolve) => {
      this.stopResolve = resolve
      try {
        this.mediaRecorder?.stop()
      } catch {
        this.stopResolve = null
        resolve(null)
      }
    })
  }
}

let singletonCaptureSession: LiveGameCaptureSession | null = null

export function getLiveCaptureSession(): LiveGameCaptureSession {
  if (!singletonCaptureSession) {
    singletonCaptureSession = new LiveGameCaptureSession()
  }
  return singletonCaptureSession
}

/**
 * Generates a 2.6x magnified crosshair crop from an Aim screenshot so the exact
 * lineup reference pixel is crystal clear.
 */
export function generateCrosshairZoomImage(
  sourceDataUrl: string,
  zoomFactor = 2.6
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const outW = 960
      const outH = 540
      const cropW = img.width / zoomFactor
      const cropH = img.height / zoomFactor
      const sx = (img.width - cropW) / 2
      const sy = (img.height - cropH) / 2

      const canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      const ctx = canvas.getContext('2d')
      if (!ctx) return reject(new Error('Canvas context unavailable'))

      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, outW, outH)

      // Subtle crosshair reticle overlay around center
      const cx = outW / 2
      const cy = outH / 2
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(cx, cy, 22, 0, Math.PI * 2)
      ctx.stroke()

      ctx.beginPath()
      ctx.moveTo(cx - 34, cy)
      ctx.lineTo(cx - 10, cy)
      ctx.moveTo(cx + 10, cy)
      ctx.lineTo(cx + 34, cy)
      ctx.moveTo(cx, cy - 34)
      ctx.lineTo(cx, cy - 10)
      ctx.moveTo(cx, cy + 10)
      ctx.lineTo(cx, cy + 34)
      ctx.stroke()

      // Clean zoom badge
      ctx.fillStyle = 'rgba(9, 13, 22, 0.82)'
      ctx.beginPath()
      ctx.roundRect(18, 18, 138, 32, 8)
      ctx.fill()
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)'
      ctx.lineWidth = 1.5
      ctx.stroke()
      ctx.fillStyle = '#fbbf24'
      ctx.font = '700 14px Inter, system-ui, sans-serif'
      ctx.fillText(`AIM ZOOM ${zoomFactor.toFixed(1)}x`, 32, 39)

      resolve(canvas.toDataURL('image/jpeg', 0.92))
    }
    img.onerror = (e) => reject(e)
    img.src = sourceDataUrl
  })
}

/**
 * Generates a crisp, Apple-clean dark-glass visual PNG card showing exact keys &
 * mouse buttons to press for a grenade lineup ("what keys to press" image).
 */
export function renderKeysCardImage(config: KeysCardConfig): string {
  const width = 1280
  const height = 720
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const activeKeys = new Set(config.keys.map((k) => k.toUpperCase()))

  // Background gradient
  const bg = ctx.createLinearGradient(0, 0, width, height)
  bg.addColorStop(0, '#070b14')
  bg.addColorStop(0.55, '#0d1424')
  bg.addColorStop(1, '#080c16')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  // Subtle ambient glow
  const glow = ctx.createRadialGradient(640, 320, 40, 640, 320, 560)
  glow.addColorStop(0, 'rgba(245, 158, 11, 0.14)')
  glow.addColorStop(1, 'rgba(245, 158, 11, 0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, width, height)

  // Outer frosted frame
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)'
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.roundRect(44, 40, width - 88, height - 80, 28)
  ctx.fill()
  ctx.stroke()

  // Header
  ctx.fillStyle = '#94a3b8'
  ctx.font = '600 18px Inter, system-ui, sans-serif'
  ctx.fillText('INPUTS & THROW EXECUTION', 88, 96)

  ctx.fillStyle = '#f8fafc'
  ctx.font = '700 34px Inter, system-ui, sans-serif'
  const heading =
    config.title?.trim() ||
    `${config.throwType.replace(/_/g, ' + ').toUpperCase()} THROW`
  ctx.fillText(heading.slice(0, 46), 88, 140)

  // Pill summary on right
  const throwLabel = config.throwType.replace(/_/g, ' + ').toUpperCase()
  const clickLabel =
    config.clickType === 'both'
      ? 'M1 + M2'
      : config.clickType === 'right'
        ? 'RIGHT CLICK'
        : 'LEFT CLICK'
  const pillText = `${throwLabel}  •  ${clickLabel}`
  ctx.font = '700 18px Inter, system-ui, sans-serif'
  const pillWidth = Math.max(240, ctx.measureText(pillText).width + 44)
  ctx.fillStyle = 'rgba(245, 158, 11, 0.16)'
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.roundRect(width - 88 - pillWidth, 82, pillWidth, 48, 24)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#fbbf24'
  ctx.textAlign = 'center'
  ctx.fillText(pillText, width - 88 - pillWidth / 2, 112)
  ctx.textAlign = 'left'

  // Helper to draw a sleek keycap
  const drawKey = (
    x: number,
    y: number,
    w: number,
    h: number,
    label: string,
    sublabel: string | null,
    active: boolean,
    accent = '#f59e0b'
  ) => {
    ctx.save()
    if (active) {
      ctx.shadowColor = accent
      ctx.shadowBlur = 22
    }
    ctx.fillStyle = active ? accent : 'rgba(30, 41, 59, 0.65)'
    ctx.strokeStyle = active ? '#fef3c7' : 'rgba(148, 163, 184, 0.22)'
    ctx.lineWidth = active ? 3 : 2
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, 18)
    ctx.fill()
    ctx.stroke()
    ctx.restore()

    ctx.fillStyle = active ? '#090d16' : '#64748b'
    ctx.font = `800 ${sublabel ? 24 : 28}px Inter, system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.fillText(label, x + w / 2, y + (sublabel ? h / 2 + 2 : h / 2 + 10))
    if (sublabel) {
      ctx.fillStyle = active ? '#1e293b' : '#475569'
      ctx.font = '700 13px Inter, system-ui, sans-serif'
      ctx.fillText(sublabel, x + w / 2, y + h / 2 + 24)
    }
    ctx.textAlign = 'left'
  }

  // Left section: Keyboard Cluster (WASD + SHIFT + CTRL + SPACE)
  const kbBaseX = 110
  const kbBaseY = 215
  const keySize = 96
  const gap = 16

  // W row
  drawKey(kbBaseX + 130 + keySize + gap, kbBaseY, keySize, keySize, 'W', 'FORWARD', activeKeys.has('W'))
  // SHIFT + A S D row
  drawKey(kbBaseX, kbBaseY + keySize + gap, 114, keySize, 'SHIFT', 'WALK', activeKeys.has('SHIFT'), '#38bdf8')
  drawKey(kbBaseX + 130, kbBaseY + keySize + gap, keySize, keySize, 'A', 'LEFT', activeKeys.has('A'))
  drawKey(kbBaseX + 130 + keySize + gap, kbBaseY + keySize + gap, keySize, keySize, 'S', 'BACK', activeKeys.has('S'))
  drawKey(kbBaseX + 130 + (keySize + gap) * 2, kbBaseY + keySize + gap, keySize, keySize, 'D', 'RIGHT', activeKeys.has('D'))
  // CTRL + SPACE row
  drawKey(kbBaseX, kbBaseY + (keySize + gap) * 2, 114, 84, 'CTRL', 'CROUCH', activeKeys.has('CTRL'), '#a855f7')
  drawKey(kbBaseX + 130, kbBaseY + (keySize + gap) * 2, keySize * 3 + gap * 2, 84, 'SPACE', 'JUMP / JUMPTHROW', activeKeys.has('SPACE'), '#10b981')

  // Right section: Gaming Mouse Graphic (Left Click / Right Click)
  const mouseX = 835
  const mouseY = 205
  const mouseW = 240
  const mouseH = 330

  // Mouse body
  ctx.fillStyle = 'rgba(30, 41, 59, 0.72)'
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.3)'
  ctx.lineWidth = 3
  ctx.beginPath()
  ctx.roundRect(mouseX, mouseY, mouseW, mouseH, [105, 105, 115, 115])
  ctx.fill()
  ctx.stroke()

  const leftActive = config.clickType === 'left' || config.clickType === 'both'
  const rightActive = config.clickType === 'right' || config.clickType === 'both'

  // Left mouse button
  ctx.save()
  if (leftActive) {
    ctx.shadowColor = '#10b981'
    ctx.shadowBlur = 24
  }
  ctx.fillStyle = leftActive ? '#10b981' : 'rgba(15, 23, 42, 0.75)'
  ctx.beginPath()
  ctx.roundRect(mouseX + 8, mouseY + 8, mouseW / 2 - 12, 134, [96, 12, 12, 12])
  ctx.fill()
  ctx.restore()

  // Right mouse button
  ctx.save()
  if (rightActive) {
    ctx.shadowColor = '#38bdf8'
    ctx.shadowBlur = 24
  }
  ctx.fillStyle = rightActive ? '#38bdf8' : 'rgba(15, 23, 42, 0.75)'
  ctx.beginPath()
  ctx.roundRect(mouseX + mouseW / 2 + 4, mouseY + 8, mouseW / 2 - 12, 134, [12, 96, 12, 12])
  ctx.fill()
  ctx.restore()

  // Scroll wheel
  ctx.fillStyle = '#0f172a'
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.roundRect(mouseX + mouseW / 2 - 10, mouseY + 34, 20, 52, 10)
  ctx.fill()
  ctx.stroke()

  // Mouse labels
  ctx.textAlign = 'center'
  ctx.fillStyle = leftActive ? '#052e16' : '#64748b'
  ctx.font = '800 20px Inter, system-ui, sans-serif'
  ctx.fillText('M1', mouseX + mouseW * 0.25, mouseY + 94)

  ctx.fillStyle = rightActive ? '#082f49' : '#64748b'
  ctx.fillText('M2', mouseX + mouseW * 0.75, mouseY + 94)

  ctx.fillStyle = '#cbd5e1'
  ctx.font = '700 18px Inter, system-ui, sans-serif'
  ctx.fillText(clickLabel, mouseX + mouseW / 2, mouseY + 250)
  ctx.fillStyle = '#94a3b8'
  ctx.font = '600 14px Inter, system-ui, sans-serif'
  ctx.fillText(
    config.clickType === 'both'
      ? 'Medium Throw (Hold Both)'
      : config.clickType === 'right'
        ? 'Short Underhand Toss'
        : 'Full Power Throw',
    mouseX + mouseW / 2,
    mouseY + 278
  )
  ctx.textAlign = 'left'

  // Bottom execution summary bar
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)'
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.roundRect(88, 578, width - 176, 68, 16)
  ctx.fill()
  ctx.stroke()

  const activeSequence: string[] = []
  if (activeKeys.has('CTRL')) activeSequence.push('CTRL (Crouch)')
  if (activeKeys.has('SHIFT')) activeSequence.push('SHIFT (Walk)')
  if (activeKeys.has('W')) activeSequence.push('W')
  if (activeKeys.has('A')) activeSequence.push('A')
  if (activeKeys.has('S')) activeSequence.push('S')
  if (activeKeys.has('D')) activeSequence.push('D')
  if (activeKeys.has('SPACE')) activeSequence.push('SPACE (Jump)')
  activeSequence.push(clickLabel)

  const summaryLine = config.movementDetails?.trim()
    ? `${activeSequence.join(' + ')}  —  ${config.movementDetails.trim()}`
    : activeSequence.join(' + ')

  ctx.fillStyle = '#f8fafc'
  ctx.font = '700 22px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(summaryLine, width / 2, 620)
  ctx.textAlign = 'left'

  return canvas.toDataURL('image/png')
}

/**
 * Capture a single high-res frame from the screen or CS2 game window using Browser Screen Capture API.
 * If LiveGameCaptureSession is already connected, grabs instantaneously without reopening the picker.
 */
export async function captureScreenFrame(): Promise<CapturedFrame | null> {
  const session = getLiveCaptureSession()
  if (session.isConnected()) {
    return session.grabFrame(0.92)
  }

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('Screen capture is not supported by your browser or environment.')
  }

  let mediaStream: MediaStream | null = null
  try {
    mediaStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        displaySurface: 'window',
        frameRate: { ideal: 30, max: 60 }
      },
      audio: false
    })

    const videoTrack = mediaStream.getVideoTracks()[0]
    if (!videoTrack) {
      throw new Error('No video track received from screen capture.')
    }

    const video = document.createElement('video')
    video.srcObject = mediaStream
    video.muted = true
    video.playsInline = true

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = async () => {
        try {
          await video.play()
          resolve()
        } catch (e) {
          reject(e)
        }
      }
      video.onerror = (e) => reject(e)
    })

    await new Promise((r) => setTimeout(r, 120))

    const width = video.videoWidth || 1920
    const height = video.videoHeight || 1080

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Could not initialize canvas context for snapshot.')
    }

    ctx.drawImage(video, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92)

    mediaStream.getTracks().forEach((track) => track.stop())

    return {
      dataUrl,
      width,
      height,
      timestamp: Date.now()
    }
  } catch (err: any) {
    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop())
    }
    if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
      return null
    }
    throw err
  }
}

/**
 * Extract image data URL from clipboard event or navigator.clipboard
 */
export async function extractImageFromClipboard(event?: ClipboardEvent): Promise<string | null> {
  if (event?.clipboardData) {
    const items = event.clipboardData.items
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item && item.type.indexOf('image') !== -1) {
        const file = item.getAsFile()
        if (file) {
          return await fileToDataUrl(file)
        }
      }
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.read) {
    try {
      const clipboardItems = await navigator.clipboard.read()
      for (const item of clipboardItems) {
        for (const type of item.types) {
          if (type.startsWith('image/')) {
            const blob = await item.getType(type)
            return await blobToDataUrl(blob)
          }
        }
      }
    } catch {
      // Clipboard read permission might not be granted
    }
  }

  return null
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => resolve(e.target?.result as string)
    reader.onerror = (e) => reject(e)
    reader.readAsDataURL(file)
  })
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => resolve(e.target?.result as string)
    reader.onerror = (e) => reject(e)
    reader.readAsDataURL(blob)
  })
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  try {
    const blob = new Blob([content], { type: mime })
    const downloadUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = downloadUrl
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1500)
    return true
  } catch {
    return false
  }
}

/**
 * Generates and triggers a browser download of a ShareX Custom Uploader (.sxcu)
 * configuration file named `CS2Nades-ShareX-Uploader.sxcu`.
 */
export function downloadShareXCustomUploader(baseUrl?: string, authToken?: string): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false

  const origin = (baseUrl || window.location.origin || 'http://localhost:5000').replace(/\/+$/, '')
  const headers: Record<string, string> = {}
  if (authToken && authToken.trim()) {
    headers['Authorization'] = `Bearer ${authToken.trim()}`
  }

  const sxcuConfig = {
    Version: '16.1.0',
    Name: 'CS2Nades Direct Media Uploader',
    DestinationType: 'ImageUploader, FileUploader',
    RequestMethod: 'POST',
    RequestURL: `${origin}/api/upload`,
    Headers: headers,
    Body: 'JSON',
    Data: '{"file":"{input}"}',
    URL: '{json:url}'
  }

  return downloadTextFile(
    'CS2Nades-ShareX-Uploader.sxcu',
    JSON.stringify(sxcuConfig, null, 2),
    'application/json;charset=utf-8'
  )
}
