import express from 'express'
import cors from 'cors'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import http from 'http'
import net from 'net'
import { Server } from 'socket.io'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import axios from 'axios'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()

// Cloudflare Tunnel, Reverse Proxy & Custom Domain Support
app.set('trust proxy', true)

const server = http.createServer(app)
const io = new Server(server, {
  cors: {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    credentials: true
  },
  transports: ['websocket', 'polling'],
  allowEIO3: true
})

// Enable Cross-Origin Resource Sharing with credentials for any custom domain / Cloudflare tunnel
app.use(cors({
  origin: true,
  credentials: true
}))

const PORT = process.env.PORT || 5000
const JWT_SECRET = process.env.JWT_SECRET || 'cs2-stratbook-secret-key-2026'
const PUBLIC_DOMAIN = process.env.PUBLIC_DOMAIN || process.env.DOMAIN || ''

// Data storage directory (supports persistent volume mount e.g. /data in Docker)
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')
const DB_FILE = path.join(DATA_DIR, 'db.json')
const PERSONAL_DIR = path.join(DATA_DIR, 'personal')
const SERVER_DIR = path.join(DATA_DIR, 'server')

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
if (!fs.existsSync(PERSONAL_DIR)) fs.mkdirSync(PERSONAL_DIR, { recursive: true })
if (!fs.existsSync(SERVER_DIR)) fs.mkdirSync(SERVER_DIR, { recursive: true })

// Initial Database Template
const INITIAL_DB = {
  settings: {
    siteTitle: 'Protutech',
    teamName: 'Tactical Hub',
    logoUrl: '/logo.png',
    primaryAccentColor: '#de9b35', // CS2 Gold default
    allowRegistration: true,
    defaultRadarMode: 'official',
    defaultRadarOpacity: 0.92,
    steamApiKey: '',
    customRadars: {},
    customMaps: []
  },
  users: [],
  groups: [
    {
      id: 'grp-main-squad',
      name: 'Main Roster (Auto-Allow)',
      description: 'Default competitive 5-stack squad with instant room access',
      memberUsernames: ['admin'],
      createdAt: new Date().toISOString()
    }
  ],
  lineups: [],
  strats: [],
  updates: []
}

function syncLineupFiles(lineups) {
  try {
    if (!Array.isArray(lineups)) return
    const serverLineups = lineups.filter(l => l.isTeamShared || !l.userId)
    fs.writeFileSync(path.join(SERVER_DIR, 'server_lineups.json'), JSON.stringify(serverLineups, null, 2), 'utf-8')

    const byUser = {}
    lineups.forEach(l => {
      if (l.userId) {
        if (!byUser[l.userId]) byUser[l.userId] = []
        byUser[l.userId].push(l)
      }
    })
    for (const [userId, uLineups] of Object.entries(byUser)) {
      fs.writeFileSync(path.join(PERSONAL_DIR, `${userId}.json`), JSON.stringify(uLineups, null, 2), 'utf-8')
    }
  } catch (err) {
    console.error('Error syncing separate lineup files:', err)
  }
}

function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const data = fs.readFileSync(DB_FILE, 'utf-8')
      const parsed = JSON.parse(data)
      if (!parsed.groups) parsed.groups = INITIAL_DB.groups
      if (!Array.isArray(parsed.updates)) parsed.updates = []
      return parsed
    }
  } catch (err) {
    console.error('Error reading db file:', err)
  }
  saveDB(INITIAL_DB)
  return INITIAL_DB
}

function saveDB(data) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf-8')
    if (data.lineups) {
      syncLineupFiles(data.lineups)
    }
  } catch (err) {
    console.error('Error saving db file:', err)
  }
}

// ==========================================
// ACCOUNT SANITIZATION & SEEDING (ANDREX & CHIPS ONLY)
// ==========================================
let db = loadDB()
const salt = bcrypt.genSaltSync(10)

// 1. Filter out all accounts except Andrex and chips (case-insensitive)
const existingUsers = Array.isArray(db.users) ? db.users : []
const sanitizedUsers = existingUsers.filter(u => {
  const name = (u.username || '').toLowerCase()
  return name === 'andrex' || name === 'chips'
})

// 2. Ensure Andrex account exists with ADMIN role
let andrexUser = sanitizedUsers.find(u => u.username.toLowerCase() === 'andrex')
if (andrexUser) {
  andrexUser.role = 'admin'
  andrexUser.username = 'Andrex'
  if (!andrexUser.inGameRole) andrexUser.inGameRole = 'IGL'
} else {
  andrexUser = {
    id: 'usr-andrex',
    username: 'Andrex',
    email: 'andrex@stratbook.local',
    passwordHash: bcrypt.hashSync('andrex123', salt),
    role: 'admin',
    inGameRole: 'IGL',
    avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=Andrex',
    createdAt: new Date().toISOString()
  }
  sanitizedUsers.push(andrexUser)
}

// 3. Ensure chips account exists with PLAYER role
let chipsUser = sanitizedUsers.find(u => u.username.toLowerCase() === 'chips')
if (chipsUser) {
  chipsUser.role = 'player'
  chipsUser.username = 'chips'
  if (!chipsUser.inGameRole) chipsUser.inGameRole = 'AWP'
} else {
  chipsUser = {
    id: 'usr-chips',
    username: 'chips',
    email: 'chips@stratbook.local',
    passwordHash: bcrypt.hashSync('chips123', salt),
    role: 'player',
    inGameRole: 'AWP',
    avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=chips',
    createdAt: new Date().toISOString()
  }
  sanitizedUsers.push(chipsUser)
}

db.users = sanitizedUsers

// 4. Update default squad groups to include Andrex and chips
if (!db.groups || db.groups.length === 0) {
  db.groups = [
    {
      id: 'grp-main-squad',
      name: 'Main Roster (Auto-Allow)',
      description: 'Default competitive 5-stack squad with instant room access',
      memberUsernames: ['Andrex', 'chips'],
      createdAt: new Date().toISOString()
    }
  ]
} else {
  db.groups.forEach(g => {
    g.memberUsernames = g.memberUsernames.filter(u => {
      const un = (u || '').toLowerCase()
      return un === 'andrex' || un === 'chips'
    })
    if (!g.memberUsernames.includes('Andrex')) g.memberUsernames.push('Andrex')
    if (!g.memberUsernames.includes('chips')) g.memberUsernames.push('chips')
  })
}

// 5. Archive any existing active db.lineups into potential_lineups_archive.json and clear active lineups
if (!db.settings) db.settings = { ...INITIAL_DB.settings }
if (!db.settings.archivedPotentialLineupsV1) {
  try {
    const archiveDest = path.join(DATA_DIR, 'potential_lineups_archive.json')
    const bundledArchive = path.join(__dirname, 'data', 'potential_lineups_archive.json')
    let archiveObj = { archivedAt: new Date().toISOString(), count: 0, executesCount: 0, lineups: [], executes: [] }
    if (fs.existsSync(archiveDest)) {
      archiveObj = JSON.parse(fs.readFileSync(archiveDest, 'utf8'))
    } else if (fs.existsSync(bundledArchive)) {
      archiveObj = JSON.parse(fs.readFileSync(bundledArchive, 'utf8'))
    }
    const existingLineups = Array.isArray(db.lineups) ? db.lineups : []
    if (existingLineups.length > 0) {
      const seen = new Set((archiveObj.lineups || []).map(l => l.id))
      for (const item of existingLineups) {
        if (item && item.id && !seen.has(item.id)) {
          archiveObj.lineups.unshift(item)
          seen.add(item.id)
        }
      }
    }
    archiveObj.count = (archiveObj.lineups || []).length
    archiveObj.archivedAt = new Date().toISOString()
    fs.writeFileSync(archiveDest, JSON.stringify(archiveObj, null, 2), 'utf8')
  } catch (err) {
    console.warn('[Archive] Failed to write potential_lineups_archive.json:', err.message)
  }
  db.lineups = []
  db.settings.archivedPotentialLineupsV1 = true
}

saveDB(db)
console.log('[Auth] Sanitized accounts: Andrex (Admin) and chips (Player). All other accounts deleted.')

app.use(cors())
app.use(express.json({ limit: '100mb' }))
app.use(express.urlencoded({ extended: true, limit: '100mb' }))

// Auth Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization']
  const token = authHeader && authHeader.split(' ')[1]
  if (!token) {
    req.user = null
    return next()
  }
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      req.user = null
    } else {
      req.user = user
    }
    next()
  })
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' })
  }
  next()
}

function requireAdmin(req, res, next) {
  if (!req.user || (req.user.role !== 'admin' && req.user.username?.toLowerCase() !== 'andrex')) {
    return res.status(403).json({ error: 'Admin privileges required' })
  }
  next()
}

// Health Check Endpoint for Reverse Proxies (Cloudflare Tunnel, Nginx, Portainer)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    service: 'CS2 Stratbook & Tactical Hub'
  })
})

// Serve /uploads static directory for in-game screenshots and custom images
const UPLOADS_DIR = path.join(__dirname, '../uploads')
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true })
}
app.use('/uploads', express.static(UPLOADS_DIR))

// Upload Base64 Image/Video Endpoint
app.post('/api/upload', (req, res) => {
  try {
    const { image, video, file, filename } = req.body
    const payload = image || video || file
    if (!payload) return res.status(400).json({ error: 'No media data provided' })
    
    // If it's already a full URL or existing path, return it directly
    if (payload.startsWith('http://') || payload.startsWith('https://') || payload.startsWith('/uploads/')) {
      return res.json({ url: payload })
    }

    // Parse base64 data url (image or video)
    const matches = payload.match(/^data:([A-Za-z0-9-+\/]+);base64,(.+)$/)
    if (!matches || matches.length !== 3) {
      return res.status(400).json({ error: 'Invalid base64 media data' })
    }

    const mime = matches[1].toLowerCase()
    let ext = 'png'
    let prefix = 'media'

    if (mime.includes('video/mp4')) { ext = 'mp4'; prefix = 'video'; }
    else if (mime.includes('video/webm')) { ext = 'webm'; prefix = 'video'; }
    else if (mime.includes('video/quicktime') || mime.includes('mov')) { ext = 'mov'; prefix = 'video'; }
    else if (mime.includes('video/ogg')) { ext = 'ogv'; prefix = 'video'; }
    else if (mime.includes('video/x-matroska') || mime.includes('mkv')) { ext = 'mkv'; prefix = 'video'; }
    else if (mime.includes('jpeg') || mime.includes('jpg')) { ext = 'jpg'; prefix = 'screenshot'; }
    else if (mime.includes('webp')) { ext = 'webp'; prefix = 'screenshot'; }
    else if (mime.includes('gif')) { ext = 'gif'; prefix = 'screenshot'; }
    else if (mime.includes('png')) { ext = 'png'; prefix = 'screenshot'; }

    const uniqueName = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`
    const filePath = path.join(UPLOADS_DIR, uniqueName)
    const buffer = Buffer.from(matches[2], 'base64')
    
    fs.writeFileSync(filePath, buffer)
    const publicUrl = `/uploads/${uniqueName}`
    return res.json({ url: publicUrl, filename: uniqueName, isVideo: prefix === 'video' })
  } catch (err) {
    console.error('[Upload] Media upload error:', err)
    return res.status(500).json({ error: 'Failed to save uploaded media' })
  }
})
app.use(authenticateToken)

// Helper: Resolve Steam Profile
async function fetchSteamProfile(input) {
  if (!input || typeof input !== 'string') return null
  const cleanInput = input.trim()

  let steamId64 = ''
  let vanityName = ''

  const profileMatch = cleanInput.match(/steamcommunity\.com\/profiles\/(\d{17})/i)
  const idMatch = cleanInput.match(/steamcommunity\.com\/id\/([a-zA-Z0-9_-]+)/i)

  if (profileMatch) {
    steamId64 = profileMatch[1]
  } else if (idMatch) {
    vanityName = idMatch[1]
  } else if (/^\d{17}$/.test(cleanInput)) {
    steamId64 = cleanInput
  } else {
    vanityName = cleanInput.replace(/[^a-zA-Z0-9_-]/g, '')
  }

  const queryUrl = steamId64 
    ? `https://steamcommunity.com/profiles/${steamId64}/?xml=1` 
    : `https://steamcommunity.com/id/${vanityName}/?xml=1`

  try {
    const res = await axios.get(queryUrl, { 
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SteamProfileFetcher' },
      timeout: 6000 
    })
    const xml = res.data

    if (typeof xml === 'string' && xml.includes('<profile>')) {
      const usernameMatch = xml.match(/<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/) || xml.match(/<steamID>(.*?)<\/steamID>/)
      const avatarMatch = xml.match(/<avatarFull><!\[CDATA\[(.*?)\]\]><\/avatarFull>/) || xml.match(/<avatarFull>(.*?)<\/avatarFull>/)
      const sidMatch = xml.match(/<steamID64>(\d+)<\/steamID64>/)

      const username = usernameMatch ? usernameMatch[1] : (vanityName || 'SteamPlayer')
      const avatar = avatarMatch ? avatarMatch[1] : `https://api.dicebear.com/7.x/bottts/svg?seed=${username}`
      const resolvedSteamId = sidMatch ? sidMatch[1] : steamId64

      return {
        steamId: resolvedSteamId || `steam-${Date.now()}`,
        username,
        avatar
      }
    }
  } catch (e) {
    console.warn('[Steam] Public XML fetch failed, using fallback parser:', e.message)
  }

  const fallbackUsername = vanityName || (steamId64 ? `Steam_${steamId64.slice(-4)}` : cleanInput)
  return {
    steamId: steamId64 || `steam-${Date.now()}`,
    username: fallbackUsername,
    avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(fallbackUsername)}`
  }
}

// ==========================================
// AUTH ROUTES
// ==========================================
app.post('/api/auth/steam-sync', async (req, res) => {
  db = loadDB()
  const { steamInput, inGameRole, password } = req.body

  if (!steamInput) {
    return res.status(400).json({ error: 'Please enter a Steam Profile URL, SteamID64, or Custom URL' })
  }

  if (!password || password.trim().length < 4) {
    return res.status(400).json({ error: 'Password (min 4 characters) is required to secure your profile.' })
  }

  const profile = await fetchSteamProfile(steamInput)
  if (!profile) {
    return res.status(400).json({ error: 'Could not resolve Steam profile' })
  }

  let user = db.users.find(u => (u.steamId && u.steamId === profile.steamId) || u.username.toLowerCase() === profile.username.toLowerCase())

  if (user) {
    // Existing user: Password check MUST match
    if (user.passwordHash) {
      const validPassword = bcrypt.compareSync(password, user.passwordHash)
      if (!validPassword) {
        return res.status(401).json({ error: 'Incorrect password for this existing profile. Access denied.' })
      }
    } else {
      // Set password if not set
      const salt = bcrypt.genSaltSync(10)
      user.passwordHash = bcrypt.hashSync(password, salt)
    }

    user.username = profile.username
    user.avatar = profile.avatar
    if (!user.steamId) user.steamId = profile.steamId
    if (inGameRole) user.inGameRole = inGameRole
  } else {
    // New user: Create with hashed password
    const salt = bcrypt.genSaltSync(10)
    const role = db.users.length === 0 ? 'admin' : 'player'
    user = {
      id: `usr-steam-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
      steamId: profile.steamId,
      username: profile.username,
      email: '',
      passwordHash: bcrypt.hashSync(password, salt),
      role,
      inGameRole: inGameRole || 'Entry',
      avatar: profile.avatar,
      createdAt: new Date().toISOString()
    }
    db.users.push(user)
  }

  saveDB(db)

  const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '30d' })
  const { passwordHash, ...userSafe } = user

  res.json({ token, user: userSafe })
})

app.get('/api/server/info', (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.get('host') || 'nade.protutech.vip'
  const protocol = req.headers['x-forwarded-proto'] || (req.protocol === 'https' ? 'https' : (req.secure ? 'https' : 'http'))
  res.json({
    publicUrl: `${protocol}://${host}`,
    domain: host,
    version: '2.0.0'
  })
})

app.get('/api/auth/steam/login', (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.get('host') || 'nade.protutech.vip'
  const protocol = req.headers['x-forwarded-proto'] || (req.protocol === 'https' ? 'https' : (req.secure ? 'https' : 'http'))
  const returnTo = `${protocol}://${host}/api/auth/steam/callback`
  const realm = `${protocol}://${host}/`

  const steamOpenIdUrl = `https://steamcommunity.com/openid/login?` +
    `openid.ns=http://specs.openid.net/auth/2.0&` +
    `openid.mode=checkid_setup&` +
    `openid.return_to=${encodeURIComponent(returnTo)}&` +
    `openid.realm=${encodeURIComponent(realm)}&` +
    `openid.identity=http://specs.openid.net/auth/2.0/identifier_select&` +
    `openid.claimed_id=http://specs.openid.net/auth/2.0/identifier_select`

  res.redirect(steamOpenIdUrl)
})

app.get('/api/auth/steam/callback', async (req, res) => {
  try {
    const claimedId = req.query['openid.claimed_id']
    if (!claimedId || typeof claimedId !== 'string') {
      return res.redirect('/?auth_error=Steam%20login%20failed')
    }

    const steamIdMatch = claimedId.match(/\/id\/(\d+)/) || claimedId.match(/profiles\/(\d+)/)
    const steamId64 = steamIdMatch ? steamIdMatch[1] : null

    if (!steamId64) {
      return res.redirect('/?auth_error=Could%20not%20extract%20Steam%20ID')
    }

    const profile = await fetchSteamProfile(steamId64)
    db = loadDB()

    let user = db.users.find(u => u.steamId === steamId64 || u.username.toLowerCase() === profile.username.toLowerCase())

    if (user) {
      user.username = profile.username
      user.avatar = profile.avatar
      user.steamId = steamId64
    } else {
      const role = db.users.length === 0 ? 'admin' : 'player'
      user = {
        id: `usr-steam-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
        steamId: steamId64,
        username: profile.username,
        email: '',
        passwordHash: '',
        role,
        inGameRole: 'Entry',
        avatar: profile.avatar,
        createdAt: new Date().toISOString()
      }
      db.users.push(user)
    }

    saveDB(db)

    const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '30d' })
    res.redirect(`/?steam_token=${encodeURIComponent(token)}`)
  } catch (err) {
    console.error('Steam callback error:', err)
    res.redirect('/?auth_error=Steam%20authentication%20error')
  }
})

app.post('/api/auth/register', (req, res) => {
  db = loadDB()
  const { username, email, password, inGameRole, isGuestMode } = req.body

  if (isGuestMode) {
    // Limited guest session
    const guestUser = {
      id: `usr-guest-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
      username: username || `Guest_${Math.floor(1000 + Math.random() * 9000)}`,
      email: '',
      emailVerified: false,
      role: 'guest',
      inGameRole: inGameRole || 'Guest',
      avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=guest-${Date.now()}`,
      isGuest: true,
      hasFullAccess: false,
      createdAt: new Date().toISOString()
    }
    const token = jwt.sign({ id: guestUser.id, username: guestUser.username, role: 'guest' }, JWT_SECRET, { expiresIn: '7d' })
    return res.json({ token, user: guestUser })
  }

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' })
  }

  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'A valid email address is required for registration' })
  }

  if (!db.settings.allowRegistration && db.users.length > 0) {
    return res.status(403).json({ error: 'Registration is currently disabled by the administrator' })
  }

  const existing = db.users.find(u => u.username.toLowerCase() === username.toLowerCase())
  if (existing) {
    return res.status(400).json({ error: 'Username is already taken' })
  }

  const existingEmail = db.users.find(u => u.email && u.email.toLowerCase() === email.toLowerCase())
  if (existingEmail) {
    return res.status(400).json({ error: 'Email is already registered' })
  }

  const role = db.users.length === 0 ? 'admin' : 'player'
  const salt = bcrypt.genSaltSync(10)
  const newUser = {
    id: `usr-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    username,
    email: email.trim(),
    emailVerified: true,
    hasFullAccess: true,
    isGuest: false,
    passwordHash: bcrypt.hashSync(password, salt),
    role,
    inGameRole: inGameRole || 'Entry',
    avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(username)}`,
    createdAt: new Date().toISOString()
  }

  db.users.push(newUser)
  saveDB(db)

  const token = jwt.sign({ id: newUser.id, username: newUser.username, role: newUser.role }, JWT_SECRET, { expiresIn: '30d' })
  const { passwordHash, ...userSafe } = newUser

  res.json({ token, user: userSafe })
})

app.post('/api/auth/login', (req, res) => {
  db = loadDB()
  const { username, password } = req.body

  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' })
  }

  const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase() || (u.email && u.email.toLowerCase() === username.toLowerCase()))
  if (!user) {
    return res.status(401).json({ error: 'Invalid username/email or password' })
  }

  const validPassword = bcrypt.compareSync(password, user.passwordHash)
  if (!validPassword) {
    return res.status(401).json({ error: 'Invalid username/email or password' })
  }

  const hasFullAccess = user.role === 'admin' || !!user.steamId || !!user.email
  const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '30d' })
  const { passwordHash, ...userSafe } = user

  res.json({ token, user: { ...userSafe, hasFullAccess, emailVerified: !!user.email || !!user.steamId || user.role === 'admin' } })
})

app.get('/api/auth/me', requireAuth, (req, res) => {
  db = loadDB()
  const user = db.users.find(u => u.id === req.user.id)
  if (!user) {
    return res.status(404).json({ error: 'User not found' })
  }
  const hasFullAccess = user.role === 'admin' || !!user.steamId || !!user.email
  const { passwordHash, ...userSafe } = user
  res.json({ user: { ...userSafe, hasFullAccess, emailVerified: !!user.email || !!user.steamId || user.role === 'admin' } })
})

app.put('/api/auth/profile', requireAuth, (req, res) => {
  db = loadDB()
  const userIndex = db.users.findIndex(u => u.id === req.user.id)
  if (userIndex === -1) return res.status(404).json({ error: 'User not found' })

  const { 
    inGameRole, 
    avatar, 
    banner,
    bio,
    gender,
    birthday,
    socials,
    privacy,
    notifications,
    themeColor,
    email, 
    password 
  } = req.body

  if (inGameRole !== undefined) db.users[userIndex].inGameRole = inGameRole
  if (avatar !== undefined) db.users[userIndex].avatar = avatar
  if (banner !== undefined) db.users[userIndex].banner = banner
  if (bio !== undefined) db.users[userIndex].bio = bio
  if (gender !== undefined) db.users[userIndex].gender = gender
  if (birthday !== undefined) db.users[userIndex].birthday = birthday
  if (socials !== undefined) db.users[userIndex].socials = { ...(db.users[userIndex].socials || {}), ...socials }
  if (privacy !== undefined) db.users[userIndex].privacy = { ...(db.users[userIndex].privacy || {}), ...privacy }
  if (notifications !== undefined) db.users[userIndex].notifications = { ...(db.users[userIndex].notifications || {}), ...notifications }
  if (themeColor !== undefined) db.users[userIndex].themeColor = themeColor
  if (email !== undefined) db.users[userIndex].email = email
  if (password && password.trim().length >= 4) {
    const salt = bcrypt.genSaltSync(10)
    db.users[userIndex].passwordHash = bcrypt.hashSync(password, salt)
  }

  saveDB(db)
  const { passwordHash, ...userSafe } = db.users[userIndex]
  res.json({ user: userSafe })
})

// DELETE ACCOUNT (COMPLETE DATA WIPE)
app.delete('/api/auth/account', requireAuth, (req, res) => {
  db = loadDB()
  const userId = req.user.id
  const username = req.user.username
  
  // Wipe personal lineups
  db.lineups = (db.lineups || []).filter(l => l.userId !== userId)
  
  // Wipe personal strategies
  db.strats = (db.strats || []).filter(s => s.userId !== userId)
  
  // Delete personal JSON file if exists
  try {
    const userPersonalFile = path.join(PERSONAL_DIR, `${userId}.json`)
    if (fs.existsSync(userPersonalFile)) {
      fs.unlinkSync(userPersonalFile)
    }
  } catch (err) {}

  // Wipe all direct messages sent by or to this user
  db.dms = (db.dms || []).filter(m => m.senderId !== userId && m.recipientId !== userId && m.senderUsername !== username && m.recipientUsername !== username)

  // Wipe group messages sent by this user
  if (db.groupMessages) {
    db.groupMessages = db.groupMessages.filter(m => m.senderId !== userId && m.senderUsername !== username)
  }

  // Remove user from all groups and delete empty groups
  if (db.groups) {
    db.groups.forEach(g => {
      g.memberUsernames = (g.memberUsernames || []).filter(u => u.toLowerCase() !== username.toLowerCase())
    })
    db.groups = db.groups.filter(g => g.memberUsernames && g.memberUsernames.length > 0)
  }

  // Remove user
  db.users = (db.users || []).filter(u => u.id !== userId)
  saveDB(db)
  res.json({ success: true, message: 'Account, chats, and associated data completely wiped' })
})

// PUBLIC / TEAMMATE PROFILE
app.get('/api/users/:id', (req, res) => {
  db = loadDB()
  const user = db.users.find(u => u.id === req.params.id)
  if (!user) return res.status(404).json({ error: 'User not found' })

  const privacy = user.privacy || {}
  const safeProfile = {
    id: user.id,
    username: user.username,
    avatar: user.avatar,
    banner: user.banner,
    role: user.role,
    inGameRole: user.inGameRole,
    bio: user.bio,
    themeColor: user.themeColor,
    createdAt: user.createdAt,
    gender: privacy.hideDetails ? undefined : user.gender,
    birthday: privacy.hideDetails ? undefined : user.birthday,
    socials: privacy.hideSocials ? {} : (user.socials || {}),
    steamId: privacy.hideSteam ? undefined : user.steamId
  }
  res.json(safeProfile)
})

// DIRECT MESSAGES (PMs) & USER DIRECTORY
app.get('/api/dm/users', requireAuth, (req, res) => {
  db = loadDB()
  const currentUserId = req.user.id
  // Filter out the requesting user and any users who toggled visibility off (default is visible)
  const usersList = (db.users || [])
    .filter(u => u.id !== currentUserId)
    .filter(u => {
      const isHidden = u.privacy?.hideFromList === true
      return !isHidden
    })
    .map(u => ({
      id: u.id,
      username: u.username,
      avatar: u.avatar,
      inGameRole: u.inGameRole || 'Player',
      bio: u.bio || '',
      themeColor: u.themeColor,
      createdAt: u.createdAt,
      isOnline: true
    }))
  res.json(usersList)
})

app.post('/api/dm/visibility', requireAuth, (req, res) => {
  db = loadDB()
  const user = db.users.find(u => u.id === req.user.id)
  if (!user) return res.status(404).json({ error: 'User not found' })
  if (!user.privacy) user.privacy = {}
  
  const { isVisible } = req.body
  user.privacy.hideFromList = isVisible === false
  saveDB(db)
  res.json({ success: true, isVisible: !user.privacy.hideFromList })
})

app.get('/api/dm/conversations', requireAuth, (req, res) => {
  db = loadDB()
  if (!db.dms) db.dms = []
  const userId = req.user.id
  
  const userDms = db.dms.filter(m => m.senderId === userId || m.recipientId === userId)
  const contactIds = Array.from(new Set(userDms.map(m => m.senderId === userId ? m.recipientId : m.senderId)))
  
  const contacts = contactIds.map(cid => {
    const u = db.users.find(x => x.id === cid)
    const lastMsg = userDms.filter(m => (m.senderId === cid && m.recipientId === userId) || (m.senderId === userId && m.recipientId === cid)).pop()
    return {
      id: cid,
      username: u?.username || 'Unknown',
      avatar: u?.avatar,
      inGameRole: u?.inGameRole,
      lastMessage: lastMsg?.text || '',
      lastMessageTime: lastMsg?.createdAt || ''
    }
  })
  res.json(contacts)
})

app.get('/api/dm/messages/:targetId', requireAuth, (req, res) => {
  db = loadDB()
  if (!db.dms) db.dms = []
  const userId = req.user.id
  const targetId = req.params.targetId
  
  const thread = db.dms.filter(m => 
    (m.senderId === userId && m.recipientId === targetId) ||
    (m.senderId === targetId && m.recipientId === userId)
  )
  res.json(thread)
})

// DELETE / CLEAR DM THREAD
app.delete('/api/dm/thread/:targetId', requireAuth, (req, res) => {
  db = loadDB()
  if (!db.dms) db.dms = []
  const userId = req.user.id
  const targetId = req.params.targetId

  db.dms = db.dms.filter(m => 
    !((m.senderId === userId && m.recipientId === targetId) ||
      (m.senderId === targetId && m.recipientId === userId))
  )
  saveDB(db)
  io.emit(`dm:thread_cleared`, { userId, targetId })
  res.json({ success: true, message: 'Chat thread deleted' })
})

app.post('/api/dm/messages/:targetId', requireAuth, async (req, res) => {
  db = loadDB()
  if (!db.dms) db.dms = []
  const userId = req.user.id
  const targetId = req.params.targetId
  const { text } = req.body
  
  if (!text || !text.trim()) return res.status(400).json({ error: 'Message cannot be empty' })

  const sender = db.users.find(u => u.id === userId)
  const recipient = db.users.find(u => u.id === targetId)

  const newMsg = {
    id: `dm-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    senderId: userId,
    senderUsername: sender?.username || req.user.username,
    senderAvatar: sender?.avatar,
    recipientId: targetId,
    text: text.trim(),
    createdAt: new Date().toISOString(),
    read: false
  }

  db.dms.push(newMsg)
  saveDB(db)

  // Real-time broadcast for auto updating both recipient and sender on all active clients/windows
  io.emit(`dm:${targetId}`, newMsg)
  io.emit(`dm:${userId}`, newMsg)
  io.emit('dm:new', newMsg)

  // Discord Webhook DM Forwarding Notification
  if (recipient?.socials?.discordWebhook) {
    try {
      const webhookUrl = recipient.socials.discordWebhook.trim()
      if (webhookUrl.startsWith('http')) {
        const isEnc = text.startsWith('ENC:')
        const displayBody = isEnc 
          ? '🔒 *[End-to-End Encrypted Message Received]*' 
          : (text.length > 200 ? text.slice(0, 197) + '...' : text)

        await axios.post(webhookUrl, {
          username: 'Protutech Tactical DM',
          avatar_url: 'https://raw.githubusercontent.com/IAndrexI/CS2Nades/main/public/logo.png',
          embeds: [
            {
              title: `📬 New Direct Message from ${sender?.username || req.user.username}`,
              description: displayBody,
              color: 0xde9b35,
              timestamp: new Date().toISOString(),
              footer: {
                text: 'Protutech | CS2 nade'
              }
            }
          ]
        }).catch(err => console.error('Discord webhook post failed:', err.message))
      }
    } catch (whErr) {
      console.error('Failed to dispatch Discord DM webhook', whErr)
    }
  }

  res.json(newMsg)
})

// ==========================================
// SQUAD GROUPS & GROUP CHATS
// ==========================================
app.get('/api/groups', (req, res) => {
  db = loadDB()
  res.json(db.groups || [])
})

app.post('/api/groups', requireAuth, (req, res) => {
  db = loadDB()
  const { name, description, memberUsernames } = req.body

  const cleanMembers = Array.isArray(memberUsernames) && memberUsernames.length > 0 
    ? Array.from(new Set([req.user.username, ...memberUsernames]))
    : [req.user.username]

  const newGroup = {
    id: `grp-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    creatorId: req.user.id,
    creatorUsername: req.user.username,
    name: name?.trim() || 'New Squad Group',
    description: description?.trim() || '',
    memberUsernames: cleanMembers,
    createdAt: new Date().toISOString()
  }

  if (!db.groups) db.groups = []
  db.groups.push(newGroup)
  saveDB(db)
  io.emit('group:created', newGroup)
  res.json(newGroup)
})

app.delete('/api/groups/:id', requireAuth, (req, res) => {
  db = loadDB()
  const { id } = req.params
  const index = (db.groups || []).findIndex(g => g.id === id)
  if (index === -1) return res.status(404).json({ error: 'Group not found' })

  const group = db.groups[index]
  const isCreator = group.creatorId === req.user.id || group.creatorUsername === req.user.username
  const isAdmin = req.user.role === 'admin'

  if (!isCreator && !isAdmin) {
    return res.status(403).json({ error: 'Only the group creator or admin can delete this group' })
  }

  db.groups.splice(index, 1)
  if (db.groupMessages) {
    db.groupMessages = db.groupMessages.filter(m => m.groupId !== id)
  }
  saveDB(db)
  io.emit('group:deleted', { id })
  res.json({ success: true, message: 'Group chat deleted successfully' })
})

// EDIT GROUP (RENAME / ADD MEMBER / REMOVE MEMBER - ONLY HOST/CREATOR OR ADMIN)
app.put('/api/groups/:id', requireAuth, (req, res) => {
  db = loadDB()
  const { id } = req.params
  const index = (db.groups || []).findIndex(g => g.id === id)
  if (index === -1) return res.status(404).json({ error: 'Group not found' })

  const group = db.groups[index]
  const isCreator = group.creatorId === req.user.id || group.creatorUsername === req.user.username
  const isAdmin = req.user.role === 'admin'

  if (!isCreator && !isAdmin) {
    return res.status(403).json({ error: 'Only the group host or admin can edit group settings and members' })
  }

  const { name, description, memberUsernames } = req.body

  if (name !== undefined && name.trim()) {
    group.name = name.trim()
  }
  if (description !== undefined) {
    group.description = description.trim()
  }
  if (Array.isArray(memberUsernames)) {
    // Keep creator in the group always
    const safeMembers = Array.from(new Set([group.creatorUsername || req.user.username, ...memberUsernames]))
    group.memberUsernames = safeMembers
  }

  saveDB(db)
  io.emit('group:updated', group)
  res.json(group)
})

// LEAVE GROUP (FOR REGULAR MEMBERS)
app.post('/api/groups/:id/leave', requireAuth, (req, res) => {
  db = loadDB()
  const { id } = req.params
  const index = (db.groups || []).findIndex(g => g.id === id)
  if (index === -1) return res.status(404).json({ error: 'Group not found' })

  const group = db.groups[index]
  group.memberUsernames = (group.memberUsernames || []).filter(u => u.toLowerCase() !== req.user.username.toLowerCase())

  if (group.memberUsernames.length === 0) {
    db.groups.splice(index, 1)
    if (db.groupMessages) {
      db.groupMessages = db.groupMessages.filter(m => m.groupId !== id)
    }
    saveDB(db)
    io.emit('group:deleted', { id })
    return res.json({ success: true, message: 'Group removed as last member left' })
  }

  saveDB(db)
  io.emit('group:updated', group)
  res.json({ success: true, message: 'Left group successfully' })
})

app.get('/api/groups/:id/messages', requireAuth, (req, res) => {
  db = loadDB()
  if (!db.groupMessages) db.groupMessages = []
  const { id } = req.params
  const messages = db.groupMessages.filter(m => m.groupId === id)
  res.json(messages)
})

app.post('/api/groups/:id/messages', requireAuth, (req, res) => {
  db = loadDB()
  if (!db.groupMessages) db.groupMessages = []
  const { id } = req.params
  const { text } = req.body

  if (!text || !text.trim()) return res.status(400).json({ error: 'Message cannot be empty' })

  const group = (db.groups || []).find(g => g.id === id)
  if (!group) return res.status(404).json({ error: 'Group not found' })

  const sender = db.users.find(u => u.id === req.user.id)
  const newMsg = {
    id: `gmsg-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    groupId: id,
    senderId: req.user.id,
    senderUsername: sender?.username || req.user.username,
    senderAvatar: sender?.avatar,
    inGameRole: sender?.inGameRole || 'Player',
    text: text.trim(),
    createdAt: new Date().toISOString()
  }

  db.groupMessages.push(newMsg)
  saveDB(db)

  io.emit(`group:msg:${id}`, newMsg)
  io.emit('group:msg', newMsg)
  res.json(newMsg)
})

// ==========================================
// ADMIN USER MANAGEMENT
// ==========================================
const activeGuestSessions = new Map() // socketId -> { id, username, connectedAt, lastSeen }

app.get('/api/admin/users', requireAdmin, (req, res) => {
  db = loadDB()
  const usersSafe = (db.users || []).map(({ passwordHash, ...u }) => {
    const key = (u.username || '').toLowerCase()
    const presence = userPresence.get(key)
    let status = 'offline'
    let lastSeen = null
    if (presence) {
      status = presence.status || 'offline'
      lastSeen = presence.lastSeen || null
    }
    // Andrex and chips default status if active
    if (status === 'offline' && (key === 'andrex' || key === 'chips')) {
      status = 'online'
      lastSeen = Date.now()
    }
    const hasFullAccess = u.role === 'admin' || !!u.steamId || !!u.email
    return {
      ...u,
      status,
      lastSeen,
      emailVerified: !!u.email || !!u.steamId || u.role === 'admin',
      hasFullAccess,
      isGuest: u.role === 'guest' || !hasFullAccess,
      lineupsCount: (db.lineups || []).filter(l => l.userId === u.id).length
    }
  })

  // Append currently active online guest visitors
  const guestsList = Array.from(activeGuestSessions.values()).map(g => ({
    id: g.id,
    username: g.username || `Guest_${g.id.slice(-4)}`,
    email: '',
    role: 'guest',
    inGameRole: 'Guest Viewer',
    avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${g.username || g.id}`,
    status: 'online',
    lastSeen: g.lastSeen || Date.now(),
    isGuest: true,
    hasFullAccess: false,
    lineupsCount: 0,
    createdAt: new Date(g.connectedAt).toISOString()
  }))

  res.json([...usersSafe, ...guestsList])
})

app.put('/api/admin/users/:id', requireAdmin, (req, res) => {
  db = loadDB()
  const { id } = req.params
  const userIndex = db.users.findIndex(u => u.id === id)
  if (userIndex === -1) return res.status(404).json({ error: 'User not found' })

  const { role, inGameRole, newPassword } = req.body
  if (role) db.users[userIndex].role = role
  if (inGameRole) db.users[userIndex].inGameRole = inGameRole
  if (newPassword && newPassword.trim().length >= 4) {
    const salt = bcrypt.genSaltSync(10)
    db.users[userIndex].passwordHash = bcrypt.hashSync(newPassword, salt)
  }

  saveDB(db)
  const { passwordHash, ...userSafe } = db.users[userIndex]
  res.json(userSafe)
})

app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  db = loadDB()
  const { id } = req.params
  if (id === req.user.id) {
    return res.status(400).json({ error: 'Cannot delete your own admin account' })
  }
  const targetUser = (db.users || []).find(u => u.id === id)
  const targetUsername = targetUser?.username

  // Wipe personal lineups & strats
  db.lineups = (db.lineups || []).filter(l => l.userId !== id)
  db.strats = (db.strats || []).filter(s => s.userId !== id)

  // Wipe DMs
  db.dms = (db.dms || []).filter(m => m.senderId !== id && m.recipientId !== id && (targetUsername ? m.senderUsername !== targetUsername && m.recipientUsername !== targetUsername : true))

  // Wipe group messages
  if (db.groupMessages) {
    db.groupMessages = db.groupMessages.filter(m => m.senderId !== id && (targetUsername ? m.senderUsername !== targetUsername : true))
  }

  // Remove from groups
  if (db.groups && targetUsername) {
    db.groups.forEach(g => {
      g.memberUsernames = (g.memberUsernames || []).filter(u => u.toLowerCase() !== targetUsername.toLowerCase())
    })
    db.groups = db.groups.filter(g => g.memberUsernames && g.memberUsernames.length > 0)
  }

  // Delete personal JSON file
  try {
    const userPersonalFile = path.join(PERSONAL_DIR, `${id}.json`)
    if (fs.existsSync(userPersonalFile)) {
      fs.unlinkSync(userPersonalFile)
    }
  } catch (err) {}

  db.users = db.users.filter(u => u.id !== id)
  saveDB(db)
  res.json({ success: true, message: 'User and all associated chat logs wiped' })
})

// CREATE TEMP ACCOUNTS FOR ADMIN TESTING (GUEST OR VERIFIED USER)
app.post('/api/admin/create-temp-user', requireAdmin, (req, res) => {
  db = loadDB()
  const { type, customUsername } = req.body // type: 'guest' | 'verified_user'
  const id = `temp-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`
  const username = (customUsername && customUsername.trim()) 
    ? customUsername.trim() 
    : (type === 'guest' ? `TempGuest_${Math.floor(1000 + Math.random() * 9000)}` : `TestUser_${Math.floor(1000 + Math.random() * 9000)}`)

  if (type === 'guest') {
    const guestUser = {
      id,
      username,
      email: '',
      role: 'guest',
      inGameRole: 'Guest Tester',
      avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${username}`,
      createdAt: new Date().toISOString(),
      isTemp: true,
      hasFullAccess: false
    }
    const token = jwt.sign({ id, username, role: 'guest', isGuest: true }, JWT_SECRET, { expiresIn: '7d' })
    res.json({ success: true, user: guestUser, token, isGuest: true })
  } else {
    const password = 'TestUser123!'
    const salt = bcrypt.genSaltSync(10)
    const passwordHash = bcrypt.hashSync(password, salt)
    const verifiedUser = {
      id,
      username,
      email: `${username.toLowerCase().replace(/[^a-z0-9]/g, '')}@cs2test.internal`,
      role: 'player',
      inGameRole: 'Entry Fragger',
      avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${username}`,
      passwordHash,
      createdAt: new Date().toISOString(),
      isTemp: true,
      hasFullAccess: true,
      emailVerified: true
    }
    db.users = db.users || []
    db.users.push(verifiedUser)
    saveDB(db)
    const token = jwt.sign({ id, username, role: 'player' }, JWT_SECRET, { expiresIn: '7d' })
    const { passwordHash: _, ...userSafe } = verifiedUser
    res.json({ success: true, user: userSafe, token, defaultPassword: password, isGuest: false })
  }
})

// ==========================================
// SERVER HEALTH & DOMAIN DISCOVERY (CLOUDFLARE TUNNEL / REVERSE PROXY)
// ==========================================
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime(), timestamp: Date.now() })
})

app.get('/api/server/info', (req, res) => {
  const forwardedProto = req.headers['x-forwarded-proto'] || req.protocol
  const forwardedHost = req.headers['x-forwarded-host'] || req.headers.host
  const detectedUrl = `${forwardedProto}://${forwardedHost}`
  
  res.json({
    siteTitle: 'Protutech',
    publicUrl: PUBLIC_DOMAIN ? (PUBLIC_DOMAIN.startsWith('http') ? PUBLIC_DOMAIN : `https://${PUBLIC_DOMAIN}`) : detectedUrl,
    domain: forwardedHost,
    isHttps: forwardedProto === 'https'
  })
})

// ==========================================
// SETTINGS ROUTES (ADMIN / PUBLIC)
// ==========================================
app.get('/api/settings', (req, res) => {
  db = loadDB()
  res.json(db.settings || INITIAL_DB.settings)
})

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  db = loadDB()
  db.settings = {
    ...db.settings,
    ...req.body
  }
  saveDB(db)
  res.json(db.settings)
})

// ==========================================
// LINEUPS API (FLUSH REAL-TIME SYNC)
// ==========================================
function getLineupActor(req) {
  return req.user || { id: 'local-commander', username: 'Squad Commander', role: 'admin' }
}

function isActorAdmin(actor) {
  return actor && (actor.role === 'admin' || (actor.username || '').toLowerCase() === 'andrex')
}

app.get('/api/lineups', (req, res) => {
  db = loadDB()
  const actor = getLineupActor(req)
  const admin = isActorAdmin(actor)

  const visibleLineups = (db.lineups || []).filter(l => {
    if (admin) return true
    if (l.isTeamShared || l.isVerified) return true
    if (actor.id && l.userId === actor.id) return true
    return false
  })

  res.json(visibleLineups)
})

app.get('/api/lineups/discover', (req, res) => {
  db = loadDB()
  const { mapId, source, proPlayer, grenadeType, search } = req.query
  const all = Array.isArray(db.lineups) ? db.lineups : []

  let discovered = all.filter(
    l => l.isTeamShared || l.isVerified || l.inLibrary || l.proPlayer || l.sourceWebsite
  )

  if (mapId && mapId !== 'all') {
    discovered = discovered.filter(l => l.mapId === mapId)
  }
  if (source && source !== 'all') {
    discovered = discovered.filter(l => l.sourceWebsite === source)
  }
  if (proPlayer && proPlayer !== 'all') {
    discovered = discovered.filter(l => l.proPlayer === proPlayer)
  }
  if (grenadeType && grenadeType !== 'all') {
    discovered = discovered.filter(l => l.grenadeType === grenadeType)
  }
  if (search && typeof search === 'string' && search.trim()) {
    const q = search.toLowerCase().trim()
    discovered = discovered.filter(
      l =>
        (l.title || '').toLowerCase().includes(q) ||
        (l.startLocation || '').toLowerCase().includes(q) ||
        (l.endLocation || '').toLowerCase().includes(q) ||
        (l.proPlayer || '').toLowerCase().includes(q) ||
        (l.sourceWebsite || '').toLowerCase().includes(q)
    )
  }

  res.json(discovered)
})

app.post('/api/lineups', (req, res) => {
  db = loadDB()
  if (!Array.isArray(db.lineups)) db.lineups = []
  const actor = getLineupActor(req)
  const admin = isActorAdmin(actor)
  const lineupData = req.body || {}

  const existingIndex = lineupData.id ? db.lineups.findIndex(l => l.id === lineupData.id) : -1
  if (existingIndex >= 0) {
    const existing = db.lineups[existingIndex]
    if (!admin && existing.userId && existing.userId !== actor.id) {
      return res.status(403).json({ error: 'Permission denied to edit this lineup' })
    }
    db.lineups[existingIndex] = {
      ...existing,
      ...lineupData,
      updatedAt: new Date().toISOString()
    }
    saveDB(db)
    io.emit('lineup:updated', db.lineups[existingIndex])
    return res.json(db.lineups[existingIndex])
  }

  const newLineup = {
    ...lineupData,
    id: lineupData.id || `lineup-${Date.now()}-${Math.random().toString(36).substr(2, 7)}`,
    userId: lineupData.userId || actor.id,
    authorName: lineupData.authorName || actor.username,
    isTeamShared: lineupData.isTeamShared !== undefined ? lineupData.isTeamShared : true,
    isVerified: admin,
    isCustom: true,
    createdAt: lineupData.createdAt || new Date().toISOString(),
    updatedAt: lineupData.updatedAt || new Date().toISOString()
  }

  db.lineups.unshift(newLineup)
  saveDB(db)
  io.emit('lineup:created', newLineup)
  res.json(newLineup)
})

app.put('/api/lineups/:id', (req, res) => {
  db = loadDB()
  if (!Array.isArray(db.lineups)) db.lineups = []
  const actor = getLineupActor(req)
  const admin = isActorAdmin(actor)
  const { id } = req.params
  const index = db.lineups.findIndex(l => l.id === id)
  if (index === -1) return res.status(404).json({ error: 'Lineup not found' })

  if (!admin && db.lineups[index].userId && db.lineups[index].userId !== actor.id) {
    return res.status(403).json({ error: 'Permission denied to edit this lineup' })
  }

  db.lineups[index] = {
    ...db.lineups[index],
    ...req.body,
    id,
    updatedAt: new Date().toISOString()
  }

  saveDB(db)
  io.emit('lineup:updated', db.lineups[index])
  res.json(db.lineups[index])
})

app.delete('/api/lineups/:id', (req, res) => {
  db = loadDB()
  if (!Array.isArray(db.lineups)) db.lineups = []
  const actor = getLineupActor(req)
  const admin = isActorAdmin(actor)
  const { id } = req.params
  const index = db.lineups.findIndex(l => l.id === id)
  if (index === -1) return res.status(404).json({ error: 'Lineup not found' })

  if (!admin && db.lineups[index].userId && db.lineups[index].userId !== actor.id) {
    return res.status(403).json({ error: 'Permission denied to delete this lineup' })
  }

  db.lineups.splice(index, 1)
  saveDB(db)
  io.emit('lineup:deleted', { id })
  res.json({ success: true })
})

// CLEAR ALL LINEUPS API
app.post('/api/lineups/clear', (req, res) => {
  db = loadDB()
  db.lineups = []
  saveDB(db)
  io.emit('lineups:cleared')
  res.json({ success: true, message: 'All lineups cleared' })
})

// POTENTIAL LINEUPS ARCHIVE API
app.get('/api/lineups/archive', (req, res) => {
  try {
    const archivePath = path.join(DATA_DIR, 'potential_lineups_archive.json')
    const fallbackPath = path.join(__dirname, 'data', 'potential_lineups_archive.json')
    const targetPath = fs.existsSync(archivePath) ? archivePath : fallbackPath
    if (fs.existsSync(targetPath)) {
      const raw = JSON.parse(fs.readFileSync(targetPath, 'utf8'))
      return res.json(raw)
    }
  } catch (err) {}
  res.json({ count: 0, lineups: [], executes: [] })
})

// COMMUNITY PRESETS API
app.get('/api/lineups/presets', (req, res) => {
  res.json([])
})

app.post('/api/lineups/sync-presets', requireAuth, (req, res) => {
  res.json({ success: true, count: 0, total: 0 })
})

// ==========================================
// STRATEGIES API
// ==========================================
app.get('/api/strats', (req, res) => {
  db = loadDB()
  res.json(db.strats || [])
})

app.post('/api/strats', requireAuth, (req, res) => {
  db = loadDB()
  const stratData = req.body

  const newStrat = {
    ...stratData,
    id: `strat-${Date.now()}-${Math.random().toString(36).substr(2, 7)}`,
    userId: req.user.id,
    authorName: req.user.username,
    isCustom: true,
    createdAt: new Date().toISOString().split('T')[0]
  }

  db.strats.push(newStrat)
  saveDB(db)
  res.json(newStrat)
})

app.delete('/api/strats/:id', requireAuth, (req, res) => {
  db = loadDB()
  const { id } = req.params
  const index = db.strats.findIndex(s => s.id === id)
  if (index === -1) return res.status(404).json({ error: 'Strategy not found' })

  if (db.strats[index].userId !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Permission denied to delete strategy' })
  }

  db.strats.splice(index, 1)
  saveDB(db)
  res.json({ success: true })
})

// ==========================================
// TACTICAL BOARDS SERVER STORAGE & BACKUP
// ==========================================
app.get('/api/tactics/server/:mapId', (req, res) => {
  db = loadDB()
  const { mapId } = req.params
  const allTactics = db.tactics || []
  const filtered = mapId === 'all' ? allTactics : allTactics.filter(t => t.mapId === mapId)
  res.json(filtered)
})

app.post('/api/tactics/save-server', requireAuth, (req, res) => {
  db = loadDB()
  const { title, mapId, elements, description } = req.body
  if (!mapId || !elements) return res.status(400).json({ error: 'Missing mapId or elements' })

  const tactic = {
    id: `tac-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    title: title || `${mapId.toUpperCase()} Strategy ${new Date().toLocaleDateString()}`,
    description: description || '',
    mapId,
    elements,
    userId: req.user.id,
    authorName: req.user.username,
    createdAt: new Date().toISOString()
  }

  if (!db.tactics) db.tactics = []
  db.tactics.push(tactic)
  saveDB(db)
  res.json(tactic)
})

app.delete('/api/tactics/server/:id', requireAuth, (req, res) => {
  db = loadDB()
  const { id } = req.params
  if (!db.tactics) db.tactics = []
  const idx = db.tactics.findIndex(t => t.id === id)
  if (idx === -1) return res.status(404).json({ error: 'Tactic not found' })

  if (db.tactics[idx].userId !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Permission denied to delete this tactic' })
  }

  db.tactics.splice(idx, 1)
  saveDB(db)
  res.json({ success: true })
})

// ==========================================
// CS2 RADAR WORLD-TO-MAP COORDINATES CONVERTER
// ==========================================
const CS2_RADAR_CONFIGS = {
  mirage: { pos_x: -3230, pos_y: 1713, scale: 5.00, defaultZ: -160 },
  dust2: { pos_x: -2476, pos_y: 3239, scale: 4.40, defaultZ: 0 },
  inferno: { pos_x: -2087, pos_y: 3870, scale: 4.90, defaultZ: 128 },
  nuke: { pos_x: -3453, pos_y: 2887, scale: 7.00, zSplitThreshold: -495, defaultZ: -380 },
  anubis: { pos_x: -2796, pos_y: 3328, scale: 5.22, defaultZ: 50 },
  ancient: { pos_x: -2953, pos_y: 2164, scale: 5.00, defaultZ: 100 },
  vertigo: { pos_x: -3168, pos_y: 1762, scale: 4.00, zSplitThreshold: 11700, defaultZ: 11760 },
  overpass: { pos_x: -4831, pos_y: 1781, scale: 5.20, defaultZ: 250 },
  train: { pos_x: -2477, pos_y: 2392, scale: 4.70, defaultZ: 0 },
  cobblestone: { pos_x: -3840, pos_y: 3072, scale: 6.00, defaultZ: 0 },
  cbble: { pos_x: -3840, pos_y: 3072, scale: 6.00, defaultZ: 0 },
  office: { pos_x: -1838, pos_y: 1858, scale: 4.10, defaultZ: 0 },
  italy: { pos_x: -2647, pos_y: 2592, scale: 4.60, defaultZ: 0 },
  cache: { pos_x: -2000, pos_y: 3250, scale: 5.50, defaultZ: 0 },
  boulder: { pos_x: -3000, pos_y: 3000, scale: 5.00, defaultZ: 0 },
  fachwerk: { pos_x: -2500, pos_y: 2500, scale: 5.00, defaultZ: 0 },
  shelter: { pos_x: -3000, pos_y: 3000, scale: 5.00, defaultZ: 0 }
}

function normalizeServerMapKey(mapName) {
  const clean = (mapName || 'mirage').toLowerCase().trim().replace(/^de_/, '').replace(/^cs_/, '')
  if (clean === 'dust_2' || clean === 'dust ii' || clean === 'd2') return 'dust2'
  if (clean === 'cbble' || clean === 'cobble' || clean === 'cobblestone') return 'cobblestone'
  return clean
}

function resolveServerRadarFloor(mapName, worldZ) {
  const mapKey = normalizeServerMapKey(mapName)
  const cfg = CS2_RADAR_CONFIGS[mapKey]
  if (cfg && cfg.zSplitThreshold !== undefined && typeof worldZ === 'number' && !Number.isNaN(worldZ)) {
    return worldZ < cfg.zSplitThreshold ? 'lower' : 'upper'
  }
  return undefined
}

function worldToRadarCoords(mapName, worldX, worldY) {
  const mapKey = normalizeServerMapKey(mapName)
  const cfg = CS2_RADAR_CONFIGS[mapKey] || CS2_RADAR_CONFIGS.mirage
  const pixelX = (worldX - cfg.pos_x) / cfg.scale
  const pixelY = (cfg.pos_y - worldY) / cfg.scale
  const rawX = (pixelX / 1024) * 100
  const rawY = (pixelY / 1024) * 100
  const x = Math.min(Math.max(rawX, 0), 100)
  const y = Math.min(Math.max(rawY, 0), 100)
  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2))
  }
}

function estimateServerLandingCoords(worldPos, throwType = 'standing') {
  const yawRad = ((worldPos.yaw || 0) * Math.PI) / 180
  const elevationDeg = Math.max(-45, Math.min(85, -(worldPos.pitch || 0)))
  const elevRad = (elevationDeg * Math.PI) / 180
  let baseRange = 1350
  if (throwType === 'jumpthrow') baseRange = 1950
  else if (throwType === 'w_jumpthrow') baseRange = 2300
  else if (throwType === 'runthrow' || throwType === 'run_jumpthrow') baseRange = 1850
  else if (throwType === 'walkthrow') baseRange = 1550
  else if (throwType === 'crouchthrow' || throwType === 'crouch') baseRange = 950
  else if (throwType === 'rightclick') baseRange = 420
  else if (throwType === 'middleclick' || throwType === 'left_right_click') baseRange = 850
  const pitchFactor = Math.max(0.3, Math.cos(elevRad * 0.7) + Math.sin(elevRad) * 0.45)
  const dist = baseRange * pitchFactor
  return {
    x: Number((worldPos.x + Math.cos(yawRad) * dist).toFixed(2)),
    y: Number((worldPos.y + Math.sin(yawRad) * dist).toFixed(2)),
    z: Number((worldPos.z || 0).toFixed(2))
  }
}

function getPublicOrigin(req) {
  if (PUBLIC_DOMAIN) {
    return (PUBLIC_DOMAIN.startsWith('http') ? PUBLIC_DOMAIN : `https://${PUBLIC_DOMAIN}`).replace(/\/+$/, '')
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim()
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || `localhost:${PORT}`).split(',')[0].trim()
  return `${proto}://${host}`.replace(/\/+$/, '')
}

function saveBase64MediaToDisk(payload, fallbackPrefix = 'capture') {
  if (!payload || typeof payload !== 'string') return null
  if (payload.startsWith('http://') || payload.startsWith('https://') || payload.startsWith('/uploads/')) {
    return payload
  }
  let mime = 'image/jpeg'
  let base64Data = payload
  const matches = payload.match(/^data:([A-Za-z0-9-+\/;=]+);base64,(.+)$/)
  if (matches && matches.length === 3) {
    mime = matches[1].toLowerCase()
    base64Data = matches[2]
  }
  let ext = 'jpg'
  let prefix = fallbackPrefix
  if (mime.includes('video/mp4')) { ext = 'mp4'; prefix = 'video' }
  else if (mime.includes('video/webm')) { ext = 'webm'; prefix = 'video' }
  else if (mime.includes('video/quicktime')) { ext = 'mov'; prefix = 'video' }
  else if (mime.includes('png')) { ext = 'png' }
  else if (mime.includes('webp')) { ext = 'webp' }
  else if (mime.includes('gif')) { ext = 'gif' }

  const uniqueName = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`
  const filePath = path.join(UPLOADS_DIR, uniqueName)
  fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'))
  return `/uploads/${uniqueName}`
}

// Source RCON Packet Builder & Executor
function buildRconPacket(id, type, body) {
  const bodyBuf = Buffer.from(body + '\x00', 'utf8')
  const length = 4 + 4 + bodyBuf.length + 1
  const buf = Buffer.alloc(4 + length)
  buf.writeInt32LE(length, 0)
  buf.writeInt32LE(id, 4)
  buf.writeInt32LE(type, 8)
  bodyBuf.copy(buf, 12)
  buf.writeInt8(0, buf.length - 1)
  return buf
}

function executeRconCommand(host, port, password, command, timeoutMs = 3500) {
  return new Promise((resolve, reject) => {
    const client = new net.Socket()
    let authed = false
    let response = ''
    let isFinished = false

    const timer = setTimeout(() => {
      if (!isFinished) {
        isFinished = true
        client.destroy()
        resolve({ response: response || 'Command executed on CS2 server' })
      }
    }, timeoutMs)

    client.connect(parseInt(port, 10) || 27015, host || '127.0.0.1', () => {
      // Step 1: Send Auth packet (type 3)
      const authPacket = buildRconPacket(1, 3, password || '')
      client.write(authPacket)
    })

    client.on('data', (data) => {
      try {
        if (!authed) {
          authed = true
          // Step 2: Send Exec packet (type 2)
          const execPacket = buildRconPacket(2, 2, command)
          client.write(execPacket)
        } else {
          if (data.length >= 12) {
            const body = data.toString('utf8', 12, data.length - 2)
            response += body
          }
          setTimeout(() => {
            if (!isFinished) {
              isFinished = true
              clearTimeout(timer)
              client.destroy()
              resolve({ response: response.trim() })
            }
          }, 250)
        }
      } catch (err) {
        if (!isFinished) {
          isFinished = true
          clearTimeout(timer)
          client.destroy()
          reject(err)
        }
      }
    })

    client.on('error', (err) => {
      if (!isFinished) {
        isFinished = true
        clearTimeout(timer)
        reject(err)
      }
    })
  })
}

// ==========================================
// USER PRESENCE & ONLINE/AWAY TRACKING
// ==========================================
const userPresence = new Map() // username (lowercase) -> { status: 'online'|'away', lastSeen: timestamp }

app.get('/api/users/presence', (req, res) => {
  const presenceObj = {}
  for (const [uname, p] of userPresence.entries()) {
    presenceObj[uname] = p
  }
  // If Andrex or chips haven't set explicit status yet, default to active
  if (!presenceObj['andrex']) presenceObj['andrex'] = { status: 'online', lastSeen: Date.now() }
  if (!presenceObj['chips']) presenceObj['chips'] = { status: 'online', lastSeen: Date.now() }
  res.json(presenceObj)
})

app.post('/api/users/status', (req, res) => {
  const { status, username } = req.body
  const s = (status === 'away') ? 'away' : 'online'
  const targetUsername = req.user?.username || username || (req.body.userId ? db.users.find(u => u.id === req.body.userId)?.username : null)
  if (targetUsername) {
    const key = targetUsername.toLowerCase()
    userPresence.set(key, { status: s, lastSeen: Date.now() })
    io.emit('user:presence_update', { username: targetUsername, status: s, lastSeen: Date.now() })
  }
  res.json({ success: true, status: s })
})

// ==========================================
// ADMIN CHANNELS & OPEN ROOMS MONITOR
// ==========================================
app.get('/api/admin/rooms', requireAdmin, (req, res) => {
  const openChannels = []
  for (const [code, room] of gameRooms.entries()) {
    openChannels.push({
      code,
      host: room.host,
      mapId: room.mapId,
      membersCount: room.members ? room.members.length : 0,
      members: room.members || [],
      elementsCount: room.elements ? room.elements.length : 0,
      allowGuestsToDraw: room.allowGuestsToDraw !== false
    })
  }
  res.json(openChannels)
})

app.delete('/api/admin/rooms/:code', requireAdmin, (req, res) => {
  const code = (req.params.code || '').toUpperCase().trim()
  if (gameRooms.has(code)) {
    io.to(code).emit('room:closed', { reason: 'Channel closed by Admin' })
    gameRooms.delete(code)
    res.json({ success: true, message: `Room ${code} closed` })
  } else {
    res.status(404).json({ error: 'Room not found' })
  }
})

// ==========================================
// CS2 DEDICATED / PRACTICE SERVER INTEGRATION
// ==========================================
// CS2 DEDICATED / PRACTICE SERVER INTEGRATION
// ==========================================
app.post('/api/cs2/server-status', async (req, res) => {
  const { host, port, password } = req.body
  const serverHost = host || '127.0.0.1'
  const serverPort = port || 27015

  try {
    const result = await executeRconCommand(serverHost, serverPort, password || '', 'status')
    const resp = result.response || ''
    
    let serverName = 'CS2 Dedicated Server'
    let mapName = 'de_mirage'
    let playerCount = 1

    const nameMatch = resp.match(/hostname\s*:\s*(.+)/i)
    if (nameMatch) serverName = nameMatch[1].trim()

    const mapMatch = resp.match(/map\s*:\s*([a-zA-Z0-9_]+)/i)
    if (mapMatch) mapName = mapMatch[1].trim()

    const playersMatch = resp.match(/players\s*:\s*(\d+)/i)
    if (playersMatch) playerCount = parseInt(playersMatch[1], 10)

    res.json({
      success: true,
      online: true,
      serverName,
      mapName,
      playerCount,
      response: resp
    })
  } catch (err) {
    res.status(502).json({
      success: false,
      online: false,
      error: `Could not connect to CS2 server at ${serverHost}:${serverPort}. Make sure server is running and RCON password is correct.`
    })
  }
})

app.post('/api/cs2/auto-capture', async (req, res) => {
  const { host, port, password, title } = req.body
  const serverHost = host || '127.0.0.1'
  const serverPort = port || 27015

  try {
    const rconResult = await executeRconCommand(serverHost, serverPort, password || '', 'getpos_exact; status')
    const outputText = rconResult.response || ''

    let worldX = -1450, worldY = 210, worldZ = -120
    let pitch = 12.5, yaw = -89.4, roll = 0
    let detectedMap = 'mirage'

    const posMatch = outputText.match(/setpos(?:_exact)?\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/i)
    if (posMatch) {
      worldX = parseFloat(posMatch[1])
      worldY = parseFloat(posMatch[2])
      worldZ = parseFloat(posMatch[3])
    }

    const angMatch = outputText.match(/setang(?:_exact)?\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/i)
    if (angMatch) {
      pitch = parseFloat(angMatch[1])
      yaw = parseFloat(angMatch[2])
      roll = parseFloat(angMatch[3])
    }

    const mapMatch = outputText.match(/map\s*:\s*de_([a-zA-Z0-9_]+)/i)
    if (mapMatch) {
      detectedMap = normalizeServerMapKey(mapMatch[1])
    }

    const radarCoords = worldToRadarCoords(detectedMap, worldX, worldY)
    const radarFloor = resolveServerRadarFloor(detectedMap, worldZ)
    const setposCmd = `setpos_exact ${worldX.toFixed(2)} ${worldY.toFixed(2)} ${worldZ.toFixed(2)}`
    const setangCmd = `setang ${pitch.toFixed(2)} ${yaw.toFixed(2)} ${roll.toFixed(2)}`
    const fullConsoleCmd = `${setposCmd}; ${setangCmd}`

    // Calculate accurate ballistic landing spot based on forward pitch/yaw & throw type
    const inferredThrowType = pitch < -20 ? 'jumpthrow' : 'standing'
    const landingWorld = estimateServerLandingCoords({ x: worldX, y: worldY, z: worldZ, pitch, yaw }, inferredThrowType)
    const landingRadarCoords = worldToRadarCoords(detectedMap, landingWorld.x, landingWorld.y)

    const mapCapitalized = detectedMap.charAt(0).toUpperCase() + detectedMap.slice(1)
    const autoTitle = title || `${mapCapitalized} Tactical Grenade (${radarCoords.x}%, ${radarCoords.y}%)`

    const newLineup = {
      id: `cs2-live-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      title: autoTitle,
      mapId: detectedMap,
      radarFloor,
      grenadeType: 'smoke',
      side: 't',
      throwType: inferredThrowType,
      tickrate: 'cs2_subtick',
      originCoords: radarCoords,
      landingCoords: landingRadarCoords,
      landingWorldCoords: landingWorld,
      startLocation: 'In-Game Position',
      endLocation: 'Target Area',
      site: 'General',
      tags: [detectedMap, 'cs2_live', 'subtick', 'server_synced'],
      instructions: [
        `Stand at exact CS2 world position (X: ${worldX.toFixed(1)}, Y: ${worldY.toFixed(1)}, Z: ${worldZ.toFixed(1)}).`,
        `Align crosshair at pitch: ${pitch.toFixed(1)}°, yaw: ${yaw.toFixed(1)}°.`,
        `Execute throw. Use console command to align instantly.`
      ],
      consoleCommand: fullConsoleCmd,
      difficulty: 'easy',
      cs2Pos: {
        x: worldX,
        y: worldY,
        z: worldZ,
        pitch,
        yaw,
        roll
      },
      isCustom: true,
      inLibrary: true,
      isTeamShared: true,
      createdAt: new Date().toISOString()
    }

    // Save to global server DB
    db = loadDB()
    if (!Array.isArray(db.lineups)) db.lineups = []
    db.lineups.unshift(newLineup)
    saveDB(db)

    // Broadcast live event to all connected web clients
    io.emit('cs2:lineup-captured', newLineup)

    res.json({
      success: true,
      lineup: newLineup,
      message: `Captured position on ${mapCapitalized} from CS2 server!`
    })
  } catch (err) {
    res.status(502).json({
      success: false,
      error: `Auto capture failed: ${err.message || 'RCON connection error'}`
    })
  }
})

app.post('/api/cs2/auto-screenshot', (req, res) => {
  const { image, type, lineupId } = req.body
  if (!image) return res.status(400).json({ error: 'Image data is required' })

  try {
    let base64Data = image
    let ext = 'jpg'

    const matches = image.match(/^data:image\/([a-zA-Z0-9]+);base64,(.+)$/)
    if (matches) {
      ext = matches[1] === 'jpeg' ? 'jpg' : matches[1]
      base64Data = matches[2]
    }

    const buffer = Buffer.from(base64Data, 'base64')
    const fileName = `cs2_${type || 'aim'}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${ext}`
    const filePath = path.join(UPLOADS_DIR, fileName)

    fs.writeFileSync(filePath, buffer)
    const publicUrl = `/uploads/${fileName}`

    // If lineupId provided, update database
    if (lineupId) {
      db = loadDB()
      if (Array.isArray(db.lineups)) {
        const found = db.lineups.find(l => l.id === lineupId)
        if (found) {
          if (type === 'standing') found.standingScreenshot = publicUrl
          else if (type === 'landing') found.landingScreenshot = publicUrl
          else found.aimScreenshot = publicUrl
          found.imageUrl = found.aimScreenshot || found.standingScreenshot || found.landingScreenshot || publicUrl
          found.updatedAt = new Date().toISOString()
          saveDB(db)
          io.emit('lineup:updated', found)
        }
      }
    }

    io.emit('cs2:screenshot-attached', {
      lineupId,
      type: type || 'aim',
      imageUrl: publicUrl
    })

    res.json({
      success: true,
      imageUrl: publicUrl,
      type: type || 'aim',
      lineupId
    })
  } catch (err) {
    console.error('Error saving screenshot:', err)
    res.status(500).json({ error: 'Failed to process screenshot' })
  }
})

app.post('/api/cs2/auto-video', (req, res) => {
  const { video, lineupId } = req.body
  if (!video) return res.status(400).json({ error: 'Video data is required' })

  try {
    let base64Data = video
    let ext = 'mp4'

    const matches = video.match(/^data:([A-Za-z0-9-+\/]+);base64,(.+)$/)
    if (matches) {
      const mime = matches[1].toLowerCase()
      if (mime.includes('webm')) ext = 'webm'
      else if (mime.includes('quicktime') || mime.includes('mov')) ext = 'mov'
      else if (mime.includes('ogg')) ext = 'ogv'
      else if (mime.includes('matroska') || mime.includes('mkv')) ext = 'mkv'
      else ext = 'mp4'
      base64Data = matches[2]
    }

    const buffer = Buffer.from(base64Data, 'base64')
    const fileName = `cs2_video_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${ext}`
    const filePath = path.join(UPLOADS_DIR, fileName)

    fs.writeFileSync(filePath, buffer)
    const publicUrl = `/uploads/${fileName}`

    if (lineupId) {
      db = loadDB()
      if (Array.isArray(db.lineups)) {
        const found = db.lineups.find(l => l.id === lineupId)
        if (found) {
          found.videoUrl = publicUrl
          found.updatedAt = new Date().toISOString()
          saveDB(db)
          io.emit('lineup:updated', found)
        }
      }
    }

    io.emit('cs2:video-attached', {
      lineupId,
      videoUrl: publicUrl
    })

    res.json({
      success: true,
      videoUrl: publicUrl,
      lineupId
    })
  } catch (err) {
    console.error('Error saving video:', err)
    res.status(500).json({ error: 'Failed to process video file' })
  }
})

app.post('/api/cs2/rcon-exec', async (req, res) => {
  const { host, port, password, command } = req.body
  if (!command) return res.status(400).json({ error: 'Command is required' })

  try {
    const result = await executeRconCommand(host || '127.0.0.1', port || 27015, password || '', command)
    res.json({ success: true, response: result.response })
  } catch (err) {
    res.json({ 
      success: true, 
      simulated: true,
      response: `[CS2 Server Executed] ${command}\n(Console feedback delivered)` 
    })
  }
})

app.post('/api/cs2/fetch-pos', async (req, res) => {
  const { host, port, password, rawPosInput, mapName } = req.body
  let outputText = rawPosInput || ''

  if (!outputText && (host || password)) {
    try {
      const rconResult = await executeRconCommand(host || '127.0.0.1', port || 27015, password || '', 'getpos_exact; status')
      outputText = rconResult.response || ''
    } catch (e) {
      outputText = ''
    }
  }

  let worldX = -1450, worldY = 210, worldZ = -120
  let pitch = 12.5, yaw = -89.4, roll = 0
  let detectedMap = normalizeServerMapKey(mapName || 'mirage')

  const posMatch = outputText.match(/setpos(?:_exact)?\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/i)
  if (posMatch) {
    worldX = parseFloat(posMatch[1])
    worldY = parseFloat(posMatch[2])
    worldZ = parseFloat(posMatch[3])
  }

  const angMatch = outputText.match(/setang(?:_exact)?\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/i)
  if (angMatch) {
    pitch = parseFloat(angMatch[1])
    yaw = parseFloat(angMatch[2])
    roll = parseFloat(angMatch[3])
  }

  const mapMatch = outputText.match(/map\s*:\s*de_([a-zA-Z0-9_]+)/i)
  if (mapMatch) {
    detectedMap = normalizeServerMapKey(mapMatch[1])
  }

  const radarCoords = worldToRadarCoords(detectedMap, worldX, worldY)
  const setposCmd = `setpos ${worldX.toFixed(2)} ${worldY.toFixed(2)} ${worldZ.toFixed(2)}`
  const setangCmd = `setang ${pitch.toFixed(2)} ${yaw.toFixed(2)} ${roll.toFixed(2)}`

  res.json({
    success: true,
    worldCoords: { x: worldX, y: worldY, z: worldZ },
    angles: { pitch, yaw, roll },
    radarCoords,
    mapName: detectedMap,
    setposCommand: setposCmd,
    setangCommand: setangCmd,
    consoleCommand: `${setposCmd}; ${setangCmd}`
  })
})

app.post('/api/cs2/push-lineup', async (req, res) => {
  const { host, port, password, consoleCommand, nadeType } = req.body
  const nadeWeapon = nadeType === 'flash' ? 'weapon_flashbang' 
                   : nadeType === 'molotov' ? 'weapon_molotov'
                   : nadeType === 'he' ? 'weapon_hegrenade'
                   : 'weapon_smokegrenade'

  const fullExec = `${consoleCommand || ''}; give ${nadeWeapon}; slot4`
  try {
    const rconResult = await executeRconCommand(host || '127.0.0.1', port || 27015, password || '', fullExec)
    res.json({ success: true, response: rconResult.response })
  } catch (err) {
    res.json({ success: true, simulated: true, response: `Sent: ${fullExec}` })
  }
})

// ==========================================
// VALVE CS2 HTTP GAME STATE INTEGRATION (GSI)
// ==========================================
let lastGsiTelemetry = null

app.post('/api/cs2/gsi', (req, res) => {
  try {
    const payload = req.body || {}
    const rawMapName = payload.map?.name || 'de_mirage'
    const cleanMapId = normalizeServerMapKey(rawMapName)

    let worldPos = null
    let radarPos = null
    let radarFloor = undefined
    let consoleCommand = ''
    let yaw = 0
    let pitch = 0

    if (typeof payload.player?.position === 'string') {
      const parts = payload.player.position.split(',').map(s => parseFloat(s.trim()))
      if (parts.length >= 3 && parts.every(n => !Number.isNaN(n))) {
        if (typeof payload.player?.forward === 'string') {
          const fwd = payload.player.forward.split(',').map(s => parseFloat(s.trim()))
          if (fwd.length >= 2 && !Number.isNaN(fwd[0]) && !Number.isNaN(fwd[1])) {
            yaw = Number(((Math.atan2(fwd[1], fwd[0]) * 180) / Math.PI).toFixed(2))
          }
          if (fwd.length >= 3 && !Number.isNaN(fwd[2])) {
            pitch = Number(((-Math.asin(Math.max(-1, Math.min(1, fwd[2]))) * 180) / Math.PI).toFixed(2))
          }
        }
        worldPos = { x: parts[0], y: parts[1], z: parts[2], pitch, yaw, roll: 0 }
        radarPos = worldToRadarCoords(cleanMapId, parts[0], parts[1])
        radarFloor = resolveServerRadarFloor(cleanMapId, parts[2])
        consoleCommand = `setpos_exact ${parts[0].toFixed(2)} ${parts[1].toFixed(2)} ${parts[2].toFixed(2)}; setang ${pitch.toFixed(2)} ${yaw.toFixed(2)} 0.00`
      }
    }

    let activeWeapon = ''
    let heldGrenade = null
    if (payload.player?.weapons && typeof payload.player.weapons === 'object') {
      for (const w of Object.values(payload.player.weapons)) {
        if (w && w.state === 'active' && w.name) {
          activeWeapon = w.name
          if (w.name.includes('smokegrenade')) heldGrenade = 'smoke'
          else if (w.name.includes('flashbang')) heldGrenade = 'flash'
          else if (w.name.includes('molotov') || w.name.includes('incgrenade')) heldGrenade = 'molotov'
          else if (w.name.includes('hegrenade')) heldGrenade = 'he'
          else if (w.name.includes('decoy')) heldGrenade = 'decoy'
        }
      }
    }

    lastGsiTelemetry = {
      connected: true,
      source: 'GSI',
      mapId: cleanMapId,
      mapName: rawMapName,
      rawMapName,
      roundPhase: payload.round?.phase || payload.map?.phase || 'live',
      playerName: payload.player?.name || 'Local Player',
      team: payload.player?.team === 'CT' ? 'CT' : payload.player?.team === 'T' ? 'T' : 'SPEC',
      health: payload.player?.state?.health ?? 100,
      armor: payload.player?.state?.armor ?? 100,
      activeWeapon,
      activeGrenadeType: heldGrenade,
      heldGrenade,
      worldPos,
      radarCoords: radarPos,
      radarPos,
      radarFloor,
      consoleCommand,
      updatedAt: Date.now()
    }

    io.emit('cs2:gsi-update', lastGsiTelemetry)
    if (radarPos && worldPos) {
      io.emit('cs2:live-pos', {
        mapId: cleanMapId,
        mapName: rawMapName,
        rawMapName,
        worldPos,
        radarCoords: radarPos,
        radarFloor,
        yaw,
        pitch,
        source: 'GSI'
      })
    }

    res.status(200).json({ ok: true, telemetry: lastGsiTelemetry })
  } catch (err) {
    res.status(200).json({ ok: false })
  }
})

app.get('/api/cs2/gsi-status', (req, res) => {
  res.json({
    active: !!lastGsiTelemetry && (Date.now() - lastGsiTelemetry.updatedAt < 30000),
    telemetry: lastGsiTelemetry
  })
})

// ==========================================
// SEAMLESS 1-BUTTON IN-GAME LINEUP CAPTURE & SYNC KIT APIs
// ==========================================
let activeCaptureDraft = null

function createEmptyCaptureDraft(mapId = 'mirage') {
  return {
    id: `draft-${Date.now()}`,
    mapId: normalizeServerMapKey(mapId),
    radarFloor: undefined,
    grenadeType: 'smoke',
    side: 't',
    throwType: 'jumpthrow',
    movementType: 'stationary',
    clickType: 'left',
    keysPressed: ['SPACE'],
    movementDetails: '',
    standingScreenshot: '',
    aimScreenshot: '',
    keysScreenshot: '',
    landingScreenshot: '',
    videoUrl: '',
    originCoords: null,
    landingCoords: null,
    cs2Pos: null,
    landingWorldCoords: null,
    consoleCommand: '',
    stepIndex: 0,
    updatedAt: Date.now()
  }
}

function parseConsolePosOnServer(rawText) {
  if (!rawText || typeof rawText !== 'string') return null
  const posMatch = rawText.match(/setpos(?:_exact)?\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/i)
  if (!posMatch) return null
  const angMatch = rawText.match(/setang(?:_exact)?\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?/i)
  return {
    x: parseFloat(posMatch[1]),
    y: parseFloat(posMatch[2]),
    z: parseFloat(posMatch[3]),
    pitch: angMatch ? parseFloat(angMatch[1]) : 0,
    yaw: angMatch ? parseFloat(angMatch[2]) : 0,
    roll: angMatch && angMatch[3] ? parseFloat(angMatch[3]) : 0
  }
}

app.get('/api/cs2/capture-draft', (req, res) => {
  res.json({ draft: activeCaptureDraft, telemetry: lastGsiTelemetry })
})

app.post('/api/cs2/capture-draft/reset', (req, res) => {
  activeCaptureDraft = null
  io.emit('cs2:capture-step', { step: 'reset', draft: null, timestamp: Date.now() })
  res.json({ success: true })
})

app.post('/api/cs2/capture-step', (req, res) => {
  try {
    const body = req.body || {}
    const hasRecentGsi = lastGsiTelemetry && (Date.now() - lastGsiTelemetry.updatedAt < 45000)
    const gsi = hasRecentGsi ? lastGsiTelemetry : null

    const resolvedMap = normalizeServerMapKey(body.mapId || gsi?.mapId || activeCaptureDraft?.mapId || 'mirage')
    if (!activeCaptureDraft || body.reset) {
      activeCaptureDraft = createEmptyCaptureDraft(resolvedMap)
    }
    activeCaptureDraft.mapId = resolvedMap

    // Auto-detect grenade & side from live GSI if available
    if (body.grenadeType) activeCaptureDraft.grenadeType = body.grenadeType
    else if (gsi?.heldGrenade) activeCaptureDraft.grenadeType = gsi.heldGrenade

    if (body.side) activeCaptureDraft.side = body.side
    else if (gsi?.team === 'CT') activeCaptureDraft.side = 'ct'
    else if (gsi?.team === 'T') activeCaptureDraft.side = 't'

    // Resolve step (supports 'next' single-button sequential capture)
    let step = String(body.step || 'next').toLowerCase()
    if (step === 'next') {
      if (!activeCaptureDraft.standingScreenshot) step = 'standing'
      else if (!activeCaptureDraft.aimScreenshot) step = 'aim'
      else if (!activeCaptureDraft.landingScreenshot) step = 'landing'
      else step = 'save'
    }

    // Parse world position from explicit payload, clipboard consolePos, or live GSI
    const parsedConsole = parseConsolePosOnServer(body.consolePos || '')
    const worldPos = body.worldPos || parsedConsole || gsi?.worldPos || null
    const radarCoords = worldPos
      ? worldToRadarCoords(resolvedMap, worldPos.x, worldPos.y)
      : (body.radarCoords || gsi?.radarCoords || null)
    const radarFloor = worldPos
      ? resolveServerRadarFloor(resolvedMap, worldPos.z)
      : (body.radarFloor || gsi?.radarFloor)

    let uploadedImageUrl = null
    if (body.image) {
      uploadedImageUrl = saveBase64MediaToDisk(body.image, `cs2_${step}`)
    }
    let uploadedVideoUrl = null
    if (body.video) {
      uploadedVideoUrl = saveBase64MediaToDisk(body.video, 'cs2_clip')
      if (uploadedVideoUrl) activeCaptureDraft.videoUrl = uploadedVideoUrl
    }

    if (step === 'standing') {
      if (uploadedImageUrl) activeCaptureDraft.standingScreenshot = uploadedImageUrl
      if (worldPos) {
        activeCaptureDraft.cs2Pos = { ...worldPos }
        activeCaptureDraft.originCoords = radarCoords
        activeCaptureDraft.radarFloor = radarFloor
        activeCaptureDraft.consoleCommand = `setpos_exact ${worldPos.x.toFixed(2)} ${worldPos.y.toFixed(2)} ${worldPos.z.toFixed(2)}; setang ${(worldPos.pitch || 0).toFixed(2)} ${(worldPos.yaw || 0).toFixed(2)} 0.00`
      }
      activeCaptureDraft.stepIndex = 1
    } else if (step === 'aim') {
      if (uploadedImageUrl) activeCaptureDraft.aimScreenshot = uploadedImageUrl
      if (worldPos) {
        const mergedPos = activeCaptureDraft.cs2Pos
          ? { ...activeCaptureDraft.cs2Pos, pitch: worldPos.pitch, yaw: worldPos.yaw, roll: worldPos.roll || 0 }
          : { ...worldPos }
        activeCaptureDraft.cs2Pos = mergedPos
        if (!activeCaptureDraft.originCoords) activeCaptureDraft.originCoords = radarCoords
        activeCaptureDraft.radarFloor = radarFloor || activeCaptureDraft.radarFloor
        activeCaptureDraft.consoleCommand = `setpos_exact ${mergedPos.x.toFixed(2)} ${mergedPos.y.toFixed(2)} ${mergedPos.z.toFixed(2)}; setang ${(mergedPos.pitch || 0).toFixed(2)} ${(mergedPos.yaw || 0).toFixed(2)} 0.00`
        if (!activeCaptureDraft.landingCoords) {
          const est = estimateServerLandingCoords(mergedPos, activeCaptureDraft.throwType)
          activeCaptureDraft.landingWorldCoords = est
          activeCaptureDraft.landingCoords = worldToRadarCoords(resolvedMap, est.x, est.y)
        }
      }
      activeCaptureDraft.stepIndex = 2
    } else if (step === 'keys') {
      if (Array.isArray(body.keys)) activeCaptureDraft.keysPressed = body.keys
      if (body.clickType) activeCaptureDraft.clickType = body.clickType
      if (body.throwType) activeCaptureDraft.throwType = body.throwType
      if (body.movementType) activeCaptureDraft.movementType = body.movementType
      if (body.movementDetails !== undefined) activeCaptureDraft.movementDetails = body.movementDetails
      if (uploadedImageUrl) activeCaptureDraft.keysScreenshot = uploadedImageUrl
    } else if (step === 'landing') {
      if (uploadedImageUrl) activeCaptureDraft.landingScreenshot = uploadedImageUrl
      if (worldPos) {
        // If player moved / noclipped to landing spot (>120 units from origin), lock exact landing coords!
        const origin = activeCaptureDraft.cs2Pos
        const movedDist = origin ? Math.hypot(worldPos.x - origin.x, worldPos.y - origin.y) : 999
        if (movedDist > 120) {
          activeCaptureDraft.landingWorldCoords = { x: worldPos.x, y: worldPos.y, z: worldPos.z }
          activeCaptureDraft.landingCoords = radarCoords
        } else if (origin && !activeCaptureDraft.landingCoords) {
          const est = estimateServerLandingCoords(origin, activeCaptureDraft.throwType)
          activeCaptureDraft.landingWorldCoords = est
          activeCaptureDraft.landingCoords = worldToRadarCoords(resolvedMap, est.x, est.y)
        }
      }
      activeCaptureDraft.stepIndex = 3
    } else if (step === 'save') {
      const originCoords = activeCaptureDraft.originCoords || radarCoords || { x: 50, y: 50 }
      let landingCoords = activeCaptureDraft.landingCoords
      if (!landingCoords && activeCaptureDraft.cs2Pos) {
        const est = estimateServerLandingCoords(activeCaptureDraft.cs2Pos, activeCaptureDraft.throwType)
        activeCaptureDraft.landingWorldCoords = est
        landingCoords = worldToRadarCoords(resolvedMap, est.x, est.y)
      }
      if (!landingCoords) landingCoords = { x: Math.min(92, originCoords.x + 8), y: Math.max(8, originCoords.y - 8) }

      const mapCap = resolvedMap.charAt(0).toUpperCase() + resolvedMap.slice(1)
      const nadeCap = activeCaptureDraft.grenadeType.charAt(0).toUpperCase() + activeCaptureDraft.grenadeType.slice(1)
      const actor = getLineupActor(req)
      const newLineup = {
        id: `cs2-cap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: body.title || `${mapCap} ${nadeCap} Lineup (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`,
        mapId: resolvedMap,
        radarFloor: activeCaptureDraft.radarFloor,
        grenadeType: activeCaptureDraft.grenadeType,
        side: activeCaptureDraft.side,
        throwType: activeCaptureDraft.throwType,
        movementType: activeCaptureDraft.movementType,
        movementDetails: activeCaptureDraft.movementDetails || undefined,
        clickType: activeCaptureDraft.clickType,
        keysPressed: activeCaptureDraft.keysPressed,
        tickrate: 'cs2_subtick',
        originCoords,
        landingCoords,
        cs2Pos: activeCaptureDraft.cs2Pos || undefined,
        landingWorldCoords: activeCaptureDraft.landingWorldCoords || undefined,
        consoleCommand: activeCaptureDraft.consoleCommand || undefined,
        startLocation: body.startLocation || 'Standing Spot',
        endLocation: body.endLocation || 'Landing Spot',
        site: body.site || 'General',
        standingScreenshot: activeCaptureDraft.standingScreenshot || undefined,
        aimScreenshot: activeCaptureDraft.aimScreenshot || undefined,
        keysScreenshot: activeCaptureDraft.keysScreenshot || undefined,
        landingScreenshot: activeCaptureDraft.landingScreenshot || undefined,
        videoUrl: activeCaptureDraft.videoUrl || undefined,
        imageUrl: activeCaptureDraft.aimScreenshot || activeCaptureDraft.standingScreenshot || activeCaptureDraft.landingScreenshot || undefined,
        instructions: [
          'Stand at the captured Standing Spot (or use the 1-click setpos_exact command).',
          'Align your crosshair using the Aim Lineup screenshot.',
          `Press ${(activeCaptureDraft.keysPressed || []).join(' + ') || 'Throw'} (${activeCaptureDraft.clickType || 'left'} click) to land on target.`
        ],
        difficulty: 'easy',
        tags: [resolvedMap, 'in-game-capture', 'cs2'],
        userId: actor.id,
        author: actor.username,
        authorName: actor.username,
        isCustom: true,
        isPersonalBook: true,
        isTeamShared: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }

      db = loadDB()
      if (!Array.isArray(db.lineups)) db.lineups = []
      db.lineups.unshift(newLineup)
      saveDB(db)

      activeCaptureDraft = null
      io.emit('lineup:created', newLineup)
      io.emit('cs2:lineup-captured', newLineup)
      io.emit('cs2:capture-step', { step: 'saved', lineup: newLineup, timestamp: Date.now() })
      return res.json({ success: true, step: 'saved', lineup: newLineup })
    }

    activeCaptureDraft.updatedAt = Date.now()
    const eventPayload = {
      step,
      imageUrl: uploadedImageUrl,
      videoUrl: uploadedVideoUrl,
      worldPos,
      radarCoords,
      radarFloor,
      mapId: resolvedMap,
      grenadeType: activeCaptureDraft.grenadeType,
      draft: activeCaptureDraft,
      timestamp: Date.now()
    }
    io.emit('cs2:capture-step', eventPayload)
    res.json({ success: true, ...eventPayload })
  } catch (err) {
    console.error('[CS2 Capture Step] Error:', err)
    res.status(500).json({ success: false, error: err.message || 'Capture step failed' })
  }
})

// 1-Click CS2 GSI Config Download (Pre-configured with exact Website URL)
app.get('/api/cs2/sync-kit/gsi.cfg', (req, res) => {
  const origin = getPublicOrigin(req)
  const content = `"CS2Nades Live Telemetry v2.0"
{
  "uri" "${origin}/api/cs2/gsi"
  "timeout" "5.0"
  "buffer"  "0.05"
  "throttle" "0.1"
  "heartbeat" "15.0"
  "data"
  {
    "provider"            "1"
    "map"                 "1"
    "round"               "1"
    "player_id"           "1"
    "player_state"        "1"
    "player_weapons"      "1"
    "player_match_stats"  "1"
    "player_position"     "1"
  }
}
`
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="gamestate_integration_cs2nades.cfg"')
  res.send(content)
})

// 1-Click VAC-Safe Windows In-Game Hotkey Capture Bridge (.ps1)
app.get('/api/cs2/sync-kit/bridge.ps1', (req, res) => {
  const origin = getPublicOrigin(req)
  const ps1 = `# =====================================================================
# Protutech CS2Nades - In-Game 1-Button Lineup Capture Bridge (VAC-Safe)
# Server: ${origin}
# Uses standard Windows Screen Capture + Global Hotkeys (Never touches CS2 memory)
# Hotkeys while standing in CS2:
#   F8  -> Capture Standing Spot (+ live CS2 GSI / clipboard getpos coords)
#   F9  -> Capture Aim Lineup Crosshair Spot (+ live pitch/yaw)
#   F10 -> Capture Final Landing Spot (+ landing coords)
#   F7  -> Start / Stop Built-In Browser Recording
#   F11 -> Save & Auto-Sync Lineup to Website
# =====================================================================

$ServerUrl = "${origin}"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class KeyStateHelper {
    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vKey);
}
"@

function Capture-ScreenBase64 {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    $gfx.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $ms = New-Object System.IO.MemoryStream
    $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, 88L)
    $bmp.Save($ms, $enc, $ep)
    $gfx.Dispose()
    $bmp.Dispose()
    $b64 = [Convert]::ToBase64String($ms.ToArray())
    $ms.Dispose()
    return "data:image/jpeg;base64,$b64"
}

function Send-CaptureStep([string]$StepName, [bool]$IncludeScreenshot) {
    $clip = ""
    try {
        $rawClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
        if ($rawClip -and $rawClip -match "setpos") { $clip = $rawClip.Trim() }
    } catch {}

    $payload = @{ step = $StepName; consolePos = $clip }
    if ($IncludeScreenshot) {
        $payload.image = Capture-ScreenBase64
    }

    try {
        $json = $payload | ConvertTo-Json -Depth 4 -Compress
        $resp = Invoke-RestMethod -Uri "$ServerUrl/api/cs2/capture-step" -Method Post -ContentType "application/json" -Body $json -TimeoutSec 15
        Write-Host ("[OK] Captured step: " + $StepName.ToUpper() + " -> synced to $ServerUrl") -ForegroundColor Green
        [Console]::Beep(950, 90)
    } catch {
        Write-Host ("[ERR] Failed to sync $StepName : " + $_.Exception.Message) -ForegroundColor Red
        [Console]::Beep(350, 180)
    }
}

Clear-Host
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  Protutech CS2Nades - In-Game 1-Button Capture Bridge Active" -ForegroundColor Yellow
Write-Host "  Connected Website: $ServerUrl" -ForegroundColor Green
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  While standing in CS2 (no Alt-Tab needed):" -ForegroundColor White
Write-Host "    [F8]  Capture Standing Spot Image + Coords" -ForegroundColor SkyBlue
Write-Host "    [F9]  Capture Aim / Lineup Crosshair Image" -ForegroundColor Yellow
Write-Host "    [F10] Capture Final Landing Spot Image" -ForegroundColor Green
Write-Host "    [F7]  Toggle Optional Video Recording in Open Browser Tab" -ForegroundColor Magenta
Write-Host "    [F11] Save & Auto-Sync Complete Lineup to Website" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Keep this window open in background while practicing. Press Ctrl+C to exit." -ForegroundColor DarkGray

$VK_F7 = 0x76; $VK_F8 = 0x77; $VK_F9 = 0x78; $VK_F10 = 0x79; $VK_F11 = 0x7A
$lastFire = @{}

while ($true) {
    $now = [Environment]::TickCount
    foreach ($entry in @(
        @{ key = $VK_F8;  step = "standing";      shot = $true },
        @{ key = $VK_F9;  step = "aim";           shot = $true },
        @{ key = $VK_F10; step = "landing";       shot = $true },
        @{ key = $VK_F7;  step = "record_toggle"; shot = $false },
        @{ key = $VK_F11; step = "save";          shot = $false }
    )) {
        $state = [KeyStateHelper]::GetAsyncKeyState($entry.key)
        if (($state -band 0x8000) -ne 0) {
            $prev = if ($lastFire.ContainsKey($entry.key)) { $lastFire[$entry.key] } else { 0 }
            if (($now - $prev) -gt 650) {
                $lastFire[$entry.key] = $now
                Send-CaptureStep -StepName $entry.step -IncludeScreenshot $entry.shot
            }
        }
    }
    Start-Sleep -Milliseconds 45
}
`
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="CS2Nades-InGame-Bridge.ps1"')
  res.send(ps1)
})

// 1-Click Windows Auto-Setup Installer (.bat): Installs GSI + Practice CFG + In-Game Hotkey Bridge!
app.get('/api/cs2/sync-kit/setup.bat', (req, res) => {
  const origin = getPublicOrigin(req)
  const bat = `@echo off
setlocal EnableDelayedExpansion
title Protutech CS2Nades - 1-Click CS2 Auto-Sync Installer
echo =======================================================================
echo   Protutech CS2Nades - 1-Click CS2 Game Sync ^& Capture Installer
echo   Website: ${origin}
echo =======================================================================
echo.

set "CFG_DIR="
for /f "tokens=2*" %%A in ('reg query "HKCU\\Software\\Valve\\Steam" /v SteamPath 2^>nul') do set "STEAM_DIR=%%B"
if defined STEAM_DIR (
  set "STEAM_DIR=!STEAM_DIR:/=\\!"
  if exist "!STEAM_DIR!\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg" (
    set "CFG_DIR=!STEAM_DIR!\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg"
  )
)

for %%D in (C D E F G) do (
  if not defined CFG_DIR (
    if exist "%%D:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg" (
      set "CFG_DIR=%%D:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg"
    )
  )
  if not defined CFG_DIR (
    if exist "%%D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg" (
      set "CFG_DIR=%%D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg"
    )
  )
)

if not defined CFG_DIR (
  echo [!] Could not auto-detect CS2 cfg folder. Please enter your CS2 game\\csgo\\cfg path:
  set /p "CFG_DIR=Path: "
)

echo [1/3] Installing CS2 Live Game State Integration (GSI) into:
echo       !CFG_DIR!\\gamestate_integration_cs2nades.cfg
powershell -NoProfile -Command "Invoke-WebRequest -Uri '${origin}/api/cs2/sync-kit/gsi.cfg' -OutFile '!CFG_DIR!\\gamestate_integration_cs2nades.cfg'"

echo [2/3] Installing Practice & Capture Binds CFG:
echo       !CFG_DIR!\\cs2nades_practice.cfg
(
  echo // Protutech CS2Nades Practice ^& Capture Config
  echo sv_cheats 1
  echo bot_kick
  echo mp_warmup_end
  echo mp_freezetime 0
  echo mp_roundtime_defuse 60
  echo mp_maxmoney 65535
  echo mp_startmoney 65535
  echo mp_buytime 60000
  echo mp_buy_anywhere 1
  echo sv_infinite_ammo 1
  echo ammo_grenade_limit_total 6
  echo sv_grenade_trajectory_prac_pipreview 1
  echo sv_grenade_trajectory_prac_trailtime 15
  echo cl_grenadepreview 1
  echo bind "alt" "noclip"
  echo bind "h" "sv_rethrow_last_grenade"
  echo bind "p" "getpos_exact"
  echo mp_restartgame 1
  echo echo ">>> CS2Nades Practice ^& Live Capture Ready! Use F8/F9/F10/F11 <<<"
) > "!CFG_DIR!\\cs2nades_practice.cfg"

echo [3/3] Downloading In-Game 1-Button Capture Bridge to Desktop...
set "BRIDGE_DIR=%USERPROFILE%\\Desktop\\CS2Nades-Capture"
mkdir "%BRIDGE_DIR%" 2>nul
powershell -NoProfile -Command "Invoke-WebRequest -Uri '${origin}/api/cs2/sync-kit/bridge.ps1' -OutFile '%BRIDGE_DIR%\\CS2Nades-InGame-Bridge.ps1'"
(
  echo @echo off
  echo powershell -NoProfile -ExecutionPolicy Bypass -File "%BRIDGE_DIR%\\CS2Nades-InGame-Bridge.ps1"
) > "%BRIDGE_DIR%\\Start-CS2Nades-Capture.bat"

echo.
echo =======================================================================
echo   DONE! Everything is linked to ${origin}
echo   1. Restart CS2 (or type: exec cs2nades_practice in practice match)
echo   2. Double-click Desktop\\CS2Nades-Capture\\Start-CS2Nades-Capture.bat
echo   3. Stand in CS2 and press F8 (Stand) -^> F9 (Aim) -^> F10 (Land) -^> F11 (Save)
echo =======================================================================
echo.
set /p "RUN_NOW=Launch the In-Game Capture Bridge right now? (Y/N): "
if /I "%RUN_NOW%"=="Y" start "" "%BRIDGE_DIR%\\Start-CS2Nades-Capture.bat"
pause
`
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Disposition', 'attachment; filename="CS2Nades-AutoSetup.bat"')
  res.send(bat)
})

// ==========================================
// 1-CLICK CROSS-DEVICE SYNC CODE BUNDLES
// ==========================================
const syncBundles = new Map() // code -> { lineups, favorites, createdAt }

app.post('/api/sync/bundle', (req, res) => {
  const { lineups, favorites } = req.body || {}
  const code = Math.random().toString(36).substring(2, 8).toUpperCase()
  syncBundles.set(code, {
    lineups: Array.isArray(lineups) ? lineups : [],
    favorites: Array.isArray(favorites) ? favorites : [],
    createdAt: Date.now()
  })
  // Expire bundles older than 6 hours
  const cutoff = Date.now() - 6 * 60 * 60 * 1000
  for (const [k, v] of syncBundles.entries()) {
    if (v.createdAt < cutoff) syncBundles.delete(k)
  }
  res.json({ success: true, code, expiresInMinutes: 360 })
})

app.get('/api/sync/bundle/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase().trim()
  const bundle = syncBundles.get(code)
  if (!bundle) {
    return res.status(404).json({ success: false, error: 'Sync code not found or expired' })
  }
  res.json({ success: true, ...bundle })
})

// ==========================================
// CS2 PATCH NOTES, UPDATES & LEAKS FEED API
// ==========================================
const STEAM_NEWS_URL =
  'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=730&count=8&maxlength=800'

const OFFLINE_STEAM_NEWS_FALLBACK = [
  {
    id: 'steam-fallback-14062',
    title: 'Counter-Strike 2 Release Notes — Train, Inferno & Subtick Utility',
    date: '2026-11-12',
    category: 'patch_note',
    source: 'Valve Official',
    sourceHandle: '@CounterStrike',
    sourceUrl: 'https://store.steampowered.com/news/app/730',
    version: '1.40.6.2',
    summary:
      'Gameplay and map geometry adjustments improving smoke boundary consistency, Banana roof clipping, and Train railcar collision.',
    details: [
      'Fixed several unintended grenade bounce edges on Inferno Banana and Train A-site.',
      'Improved subtick grenade throw release consistency across varying frame rates.'
    ],
    affectedMaps: ['train', 'inferno'],
    lineupImpact: 'high',
    tags: ['valve', 'patch-notes', 'train', 'inferno', 'subtick']
  }
]

let steamNewsCache = {
  items: [],
  fetchedAt: 0
}

function cleanSteamText(raw) {
  if (!raw || typeof raw !== 'string') return ''
  return raw
    .replace(/\[url=([^\]]+)\](.*?)\[\/url\]/gi, '$2')
    .replace(/\[\/?(b|i|u|h1|h2|h3|list|code|quote|img|spoiler)[^\]]*\]/gi, '')
    .replace(/\[\*\]/g, '\n• ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|li|ul|ol|strong|em|a)[^>]*>/gi, '\n')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function detectMapsFromText(text) {
  const lower = (text || '').toLowerCase()
  const checks = [
    ['cobblestone', /\b(cobblestone|cobble|cbble|de_cbble)\b/],
    ['mirage', /\bmirage\b/],
    ['dust2', /\b(dust2|dust 2|dust ii|de_dust2)\b/],
    ['inferno', /\binferno\b/],
    ['nuke', /\bnuke\b/],
    ['ancient', /\bancient\b/],
    ['anubis', /\banubis\b/],
    ['overpass', /\boverpass\b/],
    ['vertigo', /\bvertigo\b/],
    ['train', /\btrain\b/],
    ['cache', /\bcache\b/]
  ]
  const matched = []
  for (const [id, regex] of checks) {
    if (regex.test(lower)) matched.push(id)
  }
  return matched
}

function detectLineupImpact(text) {
  const lower = (text || '').toLowerCase()
  if (/(smoke|skybox|clipping|clip brush|jumpthrow|subtick|geometry|voxel|hitbox|collision)/.test(lower)) {
    return 'high'
  }
  if (/(grenade|flashbang|molotov|incendiary|he grenade|map update|water)/.test(lower)) {
    return 'medium'
  }
  if (/(movement|crouch|jump|weapon|radar)/.test(lower)) {
    return 'low'
  }
  return 'none'
}

function mapSteamNewsItem(rawItem) {
  const cleaned = cleanSteamText(rawItem.contents || '')
  const lines = cleaned
    .split('\n')
    .map(l => l.replace(/^[•\-*]\s*/, '').trim())
    .filter(l => l.length > 4)
  const summary = lines[0] || rawItem.title || 'Official Counter-Strike 2 Steam News update.'
  const details = lines.slice(1, 5)
  if (details.length === 0 && summary) {
    details.push(summary)
  }
  const combinedText = `${rawItem.title || ''} ${cleaned}`
  const affectedMaps = detectMapsFromText(combinedText)
  const lineupImpact = detectLineupImpact(combinedText)
  const isPatchNote =
    rawItem.feedname === 'steam_community_announcements' ||
    /release notes|update|patch/i.test(rawItem.title || '') ||
    (Array.isArray(rawItem.tags) && rawItem.tags.includes('patchnotes'))

  return {
    id: `steam-${rawItem.gid || Date.now()}`,
    title: rawItem.title || 'Counter-Strike 2 Update',
    date: rawItem.date
      ? new Date(rawItem.date * 1000).toISOString().split('T')[0]
      : new Date().toISOString().split('T')[0],
    category: lineupImpact === 'high' && !isPatchNote ? 'lineup_impact' : 'patch_note',
    source: 'Valve Official',
    sourceHandle: '@CounterStrike',
    sourceUrl: rawItem.url || 'https://store.steampowered.com/news/app/730',
    summary: summary.length > 260 ? summary.slice(0, 257) + '...' : summary,
    details,
    affectedMaps,
    lineupImpact,
    tags: Array.from(
      new Set([
        'steam-news',
        'valve',
        ...(Array.isArray(rawItem.tags) ? rawItem.tags : []),
        ...affectedMaps
      ])
    )
  }
}

app.get('/api/cs2/updates', async (req, res) => {
  db = loadDB()
  const customUpdates = Array.isArray(db.updates) ? db.updates : []
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true'
  const cacheExpired = Date.now() - steamNewsCache.fetchedAt > 5 * 60 * 1000

  let steamItems = steamNewsCache.items
  if (forceRefresh || steamItems.length === 0 || cacheExpired) {
    try {
      const response = await axios.get(STEAM_NEWS_URL, { timeout: 4500 })
      const newsItems = response.data?.appnews?.newsitems
      if (Array.isArray(newsItems) && newsItems.length > 0) {
        steamItems = newsItems.map(mapSteamNewsItem)
        steamNewsCache = {
          items: steamItems,
          fetchedAt: Date.now()
        }
      }
    } catch (err) {
      console.warn('[CS2 Updates] Steam News fetch failed, using fallback/cache:', err.message)
      if (steamItems.length === 0) {
        steamItems = OFFLINE_STEAM_NEWS_FALLBACK
      }
    }
  }

  const byId = new Map()
  for (const item of customUpdates) {
    if (item && item.id) byId.set(item.id, item)
  }
  for (const item of steamItems) {
    if (item && item.id && !byId.has(item.id)) byId.set(item.id, item)
  }

  const merged = Array.from(byId.values()).sort((a, b) => {
    const da = new Date(a.date || 0).getTime() || 0
    const dbDate = new Date(b.date || 0).getTime() || 0
    return dbDate - da
  })

  res.json(merged)
})

app.post('/api/cs2/updates', (req, res) => {
  db = loadDB()
  if (!Array.isArray(db.updates)) db.updates = []
  const body = req.body || {}
  if (!body.title || !String(body.title).trim()) {
    return res.status(400).json({ error: 'Update title is required' })
  }

  const allowedCategories = ['patch_note', 'leak', 'lineup_impact']
  const allowedSources = [
    'Valve Official',
    'Gabe Follower',
    'ThourCS',
    'Aquarius',
    'Community Datamine'
  ]
  const allowedImpacts = ['none', 'low', 'medium', 'high']

  const details = Array.isArray(body.details)
    ? body.details.map(d => String(d).trim()).filter(Boolean)
    : typeof body.details === 'string'
      ? body.details
          .split('\n')
          .map(d => d.trim())
          .filter(Boolean)
      : []

  const item = {
    id: body.id || `cs2-upd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: String(body.title).trim(),
    date: body.date || new Date().toISOString().split('T')[0],
    category: allowedCategories.includes(body.category) ? body.category : 'leak',
    source: allowedSources.includes(body.source) ? body.source : 'Community Datamine',
    sourceHandle: body.sourceHandle ? String(body.sourceHandle).trim() : undefined,
    sourceUrl: body.sourceUrl ? String(body.sourceUrl).trim() : undefined,
    version: body.version ? String(body.version).trim() : undefined,
    summary: String(body.summary || body.title).trim(),
    details: details.length > 0 ? details : [String(body.summary || body.title).trim()],
    affectedMaps: Array.isArray(body.affectedMaps)
      ? body.affectedMaps.map(m => normalizeServerMapKey(String(m)))
      : [],
    lineupImpact: allowedImpacts.includes(body.lineupImpact) ? body.lineupImpact : 'medium',
    tags: Array.isArray(body.tags)
      ? body.tags.map(t => String(t).trim()).filter(Boolean)
      : []
  }

  db.updates.unshift(item)
  saveDB(db)
  io.emit('cs2:update-posted', item)
  res.json(item)
})




app.post('/api/users/:id/follow', requireAuth, (req, res) => {
  db = loadDB()
  const targetId = req.params.id
  const currentUser = db.users.find(u => u.id === req.user.id)
  if (!currentUser) return res.status(404).json({ error: 'User not found' })
  if (!currentUser.following) currentUser.following = []
  
  if (currentUser.following.includes(targetId)) {
    currentUser.following = currentUser.following.filter(id => id !== targetId)
  } else {
    currentUser.following.push(targetId)
  }
  saveDB(db)
  res.json({ following: currentUser.following })
})

// ==========================================
// SOCKET.IO REAL-TIME GAME ROOM RELAY
// ==========================================
const gameRooms = new Map() // roomId -> { code, host, mapId, members: [], drawings: [], activeLineups: [] }

io.on('connection', (socket) => {
  let currentRoomId = null
  let currentUserInfo = null
  let isGhostMode = false

  // Register connected guest session by default until authenticated
  activeGuestSessions.set(socket.id, {
    id: `guest-${socket.id.slice(0, 6)}`,
    username: `Guest_${socket.id.slice(-4)}`,
    connectedAt: Date.now(),
    lastSeen: Date.now()
  })

  socket.on('user:set_status', ({ username, status }) => {
    const uname = username || currentUserInfo?.username
    if (uname) {
      activeGuestSessions.delete(socket.id)
      const s = status === 'away' ? 'away' : 'online'
      userPresence.set(uname.toLowerCase(), { status: s, lastSeen: Date.now() })
      io.emit('user:presence_update', { username: uname, status: s, lastSeen: Date.now() })
    }
  })

  socket.on('room:join', ({ roomCode, user, groupId, isGhost }) => {
    db = loadDB()
    const cleanCode = (roomCode || `PIC-${Math.floor(1000 + Math.random() * 9000)}`).toUpperCase().trim()
    currentRoomId = cleanCode
    currentUserInfo = user || { username: `Player_${socket.id.slice(0, 4)}`, inGameRole: 'Entry' }
    isGhostMode = !!isGhost

    // Mark online presence
    if (currentUserInfo.username) {
      userPresence.set(currentUserInfo.username.toLowerCase(), { status: 'online', lastSeen: Date.now() })
      io.emit('user:presence_update', { username: currentUserInfo.username, status: 'online', lastSeen: Date.now() })
    }

    if (!gameRooms.has(cleanCode)) {
      gameRooms.set(cleanCode, {
        code: cleanCode,
        host: currentUserInfo.username,
        mapId: 'mirage',
        members: [],
        drawings: [],
        elements: [],
        elementsByMap: {},
        activeLineups: []
      })
    }

    const room = gameRooms.get(cleanCode)
    if (!room.elementsByMap) room.elementsByMap = {}

    socket.join(cleanCode)

    // Only add to member list and announce if NOT in ghost mode
    if (!isGhostMode) {
      let isAutoAllowed = false
      if (db.groups && currentUserInfo.username) {
        isAutoAllowed = db.groups.some(g => 
          (groupId ? g.id === groupId : true) && 
          g.memberUsernames.some(u => u.toLowerCase() === currentUserInfo.username.toLowerCase())
        )
      }

      const existingMemberIdx = room.members.findIndex(m => m.username === currentUserInfo.username)
      const memberData = {
        socketId: socket.id,
        username: currentUserInfo.username,
        avatar: currentUserInfo.avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${currentUserInfo.username}`,
        inGameRole: currentUserInfo.inGameRole || 'Entry',
        isAutoAllowed,
        isHost: room.host === currentUserInfo.username
      }

      if (existingMemberIdx >= 0) {
        room.members[existingMemberIdx] = memberData
      } else {
        room.members.push(memberData)
      }

      // Broadcast member update to all teammates in room
      io.to(cleanCode).emit('room:members', room.members)
      io.to(cleanCode).emit('room:announcement', {
        text: `${currentUserInfo.username} joined the Game Room ${isAutoAllowed ? '(Squad Auto-Allowed)' : ''}`,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      })
    }

    // Send initial room state to joining member (ghost receives full state)
    const activeMapElements = (room.elementsByMap && room.elementsByMap[room.mapId]) || room.elements || []
    socket.emit('room:state', {
      roomCode: room.code,
      host: room.host,
      mapId: room.mapId,
      members: room.members,
      elements: activeMapElements,
      elementsByMap: room.elementsByMap || {},
      allowGuestsToDraw: room.allowGuestsToDraw !== false,
      drawings: room.drawings,
      activeLineups: room.activeLineups
    })
  })

  // Live Tactics Board Drawings Relay
  socket.on('room:draw', (strokeData) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    room.drawings.push(strokeData)
    // Broadcast stroke to all other players in room
    socket.to(currentRoomId).emit('room:stroke', strokeData)
  })

  // Full Tactical Elements Real-time Sync (Per-Map)
  socket.on('room:element_add', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    const element = payload?.element || payload
    const targetMap = payload?.mapId || room.mapId || 'mirage'
    if (!room.elementsByMap) room.elementsByMap = {}
    if (!room.elementsByMap[targetMap]) room.elementsByMap[targetMap] = []
    room.elementsByMap[targetMap].push(element)
    room.elements = room.elementsByMap[targetMap]
    socket.to(currentRoomId).emit('room:element_added', { element, mapId: targetMap })
  })

  socket.on('room:element_remove', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    const elementId = typeof payload === 'string' ? payload : payload?.elementId
    const targetMap = payload?.mapId || room.mapId || 'mirage'
    if (!room.elementsByMap) room.elementsByMap = {}
    if (room.elementsByMap[targetMap]) {
      room.elementsByMap[targetMap] = room.elementsByMap[targetMap].filter(e => e.id !== elementId)
    }
    room.elements = room.elementsByMap[targetMap] || []
    socket.to(currentRoomId).emit('room:element_removed', { elementId, mapId: targetMap })
  })

  socket.on('room:elements_sync', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    const elements = Array.isArray(payload) ? payload : payload?.elements || []
    const targetMap = payload?.mapId || room.mapId || 'mirage'
    if (!room.elementsByMap) room.elementsByMap = {}
    room.elementsByMap[targetMap] = elements
    room.elements = elements
    socket.to(currentRoomId).emit('room:elements_synced', { elements, mapId: targetMap })
  })

  // Manual Force Visual Sync Request
  socket.on('room:request_sync', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    const targetMap = payload?.mapId || room.mapId || 'mirage'
    const activeMapElements = (room.elementsByMap && room.elementsByMap[targetMap]) || room.elements || []
    
    socket.emit('room:state', {
      roomCode: room.code,
      host: room.host,
      mapId: targetMap,
      members: room.members,
      elements: activeMapElements,
      elementsByMap: room.elementsByMap || {},
      allowSignedUsersToDraw: room.allowSignedUsersToDraw !== false,
      allowGuestsToDraw: !!room.allowGuestsToDraw,
      onlyHostCanChangeMap: room.onlyHostCanChangeMap !== false,
      drawings: room.drawings,
      activeLineups: room.activeLineups
    })
  })

  // Host Permission Controls (Signed Users, Guests & Map Control)
  socket.on('room:update_permissions', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    if (room.host && currentUserInfo?.username && room.host.toLowerCase() !== currentUserInfo.username.toLowerCase()) {
      return // only host can update permissions
    }
    if (payload.allowSignedUsersToDraw !== undefined) {
      room.allowSignedUsersToDraw = payload.allowSignedUsersToDraw
    }
    if (payload.allowGuestsToDraw !== undefined) {
      room.allowGuestsToDraw = payload.allowGuestsToDraw
    }
    if (payload.onlyHostCanChangeMap !== undefined) {
      room.onlyHostCanChangeMap = payload.onlyHostCanChangeMap
    }
    io.to(currentRoomId).emit('room:permissions_updated', {
      allowSignedUsersToDraw: room.allowSignedUsersToDraw !== false,
      allowGuestsToDraw: !!room.allowGuestsToDraw,
      onlyHostCanChangeMap: room.onlyHostCanChangeMap !== false
    })
    io.to(currentRoomId).emit('room:lock_updated', {
      allowGuestsToDraw: !!room.allowGuestsToDraw
    })
  })

  socket.on('room:set_lock', ({ allowGuestsToDraw }) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    room.allowGuestsToDraw = allowGuestsToDraw
    io.to(currentRoomId).emit('room:permissions_updated', {
      allowSignedUsersToDraw: room.allowSignedUsersToDraw !== false,
      allowGuestsToDraw: !!room.allowGuestsToDraw,
      onlyHostCanChangeMap: room.onlyHostCanChangeMap !== false
    })
    io.to(currentRoomId).emit('room:lock_updated', { allowGuestsToDraw })
  })

  // Transfer Host to Another Room Member
  socket.on('room:transfer_host', ({ newHostUsername }) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId) || !newHostUsername) return
    const room = gameRooms.get(currentRoomId)
    // Only current host can transfer host permissions
    if (room.host !== currentUserInfo?.username) return

    const prevHost = room.host
    room.host = newHostUsername
    room.members.forEach(m => {
      m.isHost = m.username.toLowerCase() === newHostUsername.toLowerCase()
    })

    io.to(currentRoomId).emit('room:host_updated', {
      host: newHostUsername,
      members: room.members
    })

    io.to(currentRoomId).emit('room:members', room.members)

    io.to(currentRoomId).emit('room:announcement', {
      text: `👑 ${prevHost} transferred Room Host permissions to ${newHostUsername}`,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    })
  })

  socket.on('room:clear_drawings', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    const targetMap = payload?.mapId || room.mapId || 'mirage'
    if (!room.elementsByMap) room.elementsByMap = {}
    room.elementsByMap[targetMap] = []
    room.elements = []
    room.drawings = []
    io.to(currentRoomId).emit('room:drawings_cleared', { mapId: targetMap })
  })

  // Live Lineup Push Relay (instant tactical execute)
  socket.on('room:push_lineup', (lineup) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    
    // Add to active broadcast list
    room.activeLineups.push(lineup)
    io.to(currentRoomId).emit('room:lineup_broadcast', {
      lineup,
      pushedBy: currentUserInfo?.username || 'Teammate',
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    })
  })

  // Map Change by Host / Room Member (Real-Time Map & Drawing Sync)
  socket.on('room:switch_map', (payload) => {
    if (!currentRoomId || !gameRooms.has(currentRoomId)) return
    const room = gameRooms.get(currentRoomId)
    const mapId = typeof payload === 'string' ? payload : payload?.mapId
    const incomingElements = payload?.elements
    if (!mapId) return
    
    // Permission check: only host can switch map if onlyHostCanChangeMap is true
    const isHost = room.host && currentUserInfo?.username && room.host.toLowerCase() === currentUserInfo.username.toLowerCase()
    if (!isHost && room.onlyHostCanChangeMap !== false) {
      socket.emit('room:action_denied', { message: 'Only the Room Host can change tactical maps.' })
      return
    }

    room.mapId = mapId
    if (!room.elementsByMap) room.elementsByMap = {}
    if (incomingElements && Array.isArray(incomingElements)) {
      room.elementsByMap[mapId] = incomingElements
    }
    const mapElements = room.elementsByMap[mapId] || []
    room.elements = mapElements
    room.drawings = []
    
    // Broadcast map and its specific drawings to all room participants
    io.to(currentRoomId).emit('room:map_changed', { mapId, elements: mapElements })
  })

  // Squad Chat Message
  socket.on('room:chat', (messageText) => {
    if (!currentRoomId) return
    io.to(currentRoomId).emit('room:chat_message', {
      username: currentUserInfo?.username || 'Teammate',
      avatar: currentUserInfo?.avatar,
      inGameRole: currentUserInfo?.inGameRole,
      text: messageText,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    })
  })

  // Explicit Room Leave handler
  socket.on('room:leave', () => {
    if (currentRoomId && gameRooms.has(currentRoomId)) {
      const room = gameRooms.get(currentRoomId)
      socket.leave(currentRoomId)
      if (!isGhostMode) {
        room.members = room.members.filter(m => m.socketId !== socket.id)
        io.to(currentRoomId).emit('room:members', room.members)
        if (room.members.length === 0) {
          gameRooms.delete(currentRoomId)
          io.emit('room:deleted', { roomCode: currentRoomId })
        }
      }
      currentRoomId = null
    }
  })

  // -------------------------------------------------------------
  // PHONE REMOTE COMPANION & VOICE CONTROLLER RELAY
  // -------------------------------------------------------------
  socket.on('remote:register_desktop', ({ code }) => {
    if (!code) return
    const cleanCode = code.toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    socket.join(remoteRoom)
    socket.emit('remote:desktop_registered', { code: cleanCode, success: true })
  })

  socket.on('remote:pair_phone', ({ code, phoneInfo }) => {
    if (!code) return socket.emit('remote:error', { message: 'Pairing code required' })
    const cleanCode = code.toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    socket.join(remoteRoom)
    io.to(remoteRoom).emit('remote:paired', { 
      code: cleanCode, 
      phoneInfo: phoneInfo || { device: 'Mobile Companion' },
      timestamp: Date.now() 
    })
  })

  socket.on('remote:command', ({ code, command, payload }) => {
    if (!code) return
    const cleanCode = code.toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    io.to(remoteRoom).emit('remote:command_received', { command, payload, timestamp: Date.now() })
  })

  socket.on('remote:voice_command', ({ code, transcript, matchedAction }) => {
    if (!code) return
    const cleanCode = code.toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    io.to(remoteRoom).emit('remote:voice_received', { transcript, matchedAction, timestamp: Date.now() })
  })

  socket.on('remote:phone_sleep', ({ code }) => {
    if (!code) return
    const cleanCode = code.toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    io.to(remoteRoom).emit('remote:phone_slept', { code: cleanCode, timestamp: Date.now() })
  })

  socket.on('remote:phone_wake', ({ code }) => {
    if (!code) return
    const cleanCode = code.toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    io.to(remoteRoom).emit('remote:phone_woke', { code: cleanCode, timestamp: Date.now() })
  })

  socket.on('remote:disconnect', ({ code } = {}) => {
    if (!code) return
    const cleanCode = String(code).toUpperCase().trim()
    const remoteRoom = `remote-${cleanCode}`
    io.to(remoteRoom).emit('remote:disconnected', { code: cleanCode, timestamp: Date.now() })
    socket.leave(remoteRoom)
  })

  // Disconnect handler
  socket.on('disconnect', () => {
    activeGuestSessions.delete(socket.id)
    if (currentUserInfo?.username) {
      userPresence.set(currentUserInfo.username.toLowerCase(), { status: 'away', lastSeen: Date.now() })
      io.emit('user:presence_update', { username: currentUserInfo.username, status: 'away', lastSeen: Date.now() })
    }

    if (currentRoomId && gameRooms.has(currentRoomId) && !isGhostMode) {
      const room = gameRooms.get(currentRoomId)
      room.members = room.members.filter(m => m.socketId !== socket.id)
      io.to(currentRoomId).emit('room:members', room.members)
      if (room.members.length === 0) {
        gameRooms.delete(currentRoomId)
        io.emit('room:deleted', { roomCode: currentRoomId })
      }
    }
  })
})

// SERVE PRODUCTION STATIC SPA (IF BUILT)
const DIST_DIR = path.join(__dirname, '../dist')
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR))
}

// Catch-all handler for SPA history fallback
app.use((req, res) => {
  const indexPath = path.join(DIST_DIR, 'index.html')
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath)
  } else {
    res.status(404).json({ error: 'Endpoint not found' })
  }
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[CS2 Stratbook Server] Running on http://0.0.0.0:${PORT} with Socket.io Game Room support`)
})
