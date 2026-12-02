const path = require('path');
const fs = require('fs');
const os = require('os');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

// Load local .env before initializing services (host env vars stay protected; later lines in .env override earlier duplicates)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    const loadedKeys = new Set();
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const idx = trimmed.indexOf('=');
        if (idx !== -1) {
          const key = trimmed.slice(0, idx).trim();
          const val = trimmed.slice(idx + 1).trim().replace(/(^['"]|['"]$)/g, '');
          if (process.env[key] === undefined || loadedKeys.has(key)) {
            process.env[key] = val;
            loadedKeys.add(key);
          }
        }
      }
    });
  } catch (e) {
    console.warn('[server] Error reading .env file:', e.message);
  }
}

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const googleDriveService = require('./googleDriveService');
const cloudStorageService = require('./cloudStorageService');
const emailService = require('./emailService');
const { resolveFrontendUrl, sanitizeBaseUrl, isLocalUrl, isProductionRuntime } = require('./urlConfig');
const oauthStateManager = require('./oauthStateManager');
const supabaseStorageService = require('./supabaseStorageService');
const supabaseClientManager = require('./supabaseClient');
const attendanceService = require('./attendanceService');
const hrdProfileService = require('./hrdProfileService');
const performanceService = require('./performanceService');
const {
  initExcel,
  findUserByEmail,
  findUserByNameOrEmail,
  findUserById,
  findUserByActivationToken,
  consumeActivationTokenAndActivate,
  findUserByExactIdentifier,
  createPasswordResetTokenAtomic,
  verifyPasswordResetToken,
  consumePasswordResetTokenAndUpdatePassword,
  getUserTokenVersion,
  updateUser,
  deleteUserAndRelatedRecords,
  registerUser,
  updateAdminCredentials,
  getAllTasks,
  addTask,
  updateTask,
  getAllUsers,
  getUserProgressModules,
  getAttendanceLogs,
  addAttachmentRecord,
  getAttachmentsByTaskId,
  getAttachmentById,
  deleteAttachmentRecord,
  getAllAttachments,
  getSetting,
  saveSetting,
  addEmployeeDocument,
  getEmployeeDocuments,
  getEmployeeDocumentById,
  updateEmployeeDocument,
  deleteEmployeeDocument,
  addDocumentAuditLog,
  getDocumentAuditLogs,
  addEmailLog,
  updateEmailLogStatus,
  getEmailLogs,
  getAllDepartments,
  getDepartmentById,
  createDepartment,
  updateDepartment,
  deleteOrArchiveDepartment,
  addDepartmentDocument,
  getDepartmentDocuments,
  getDepartmentDocumentById,
  deleteDepartmentDocument,
  getEmployeeAttendanceForDate,
  getAllAttendanceRecords,
  getAttendanceVerifications,
  getTodayIstDateString,
  getLeavePoliciesExcel,
  upsertLeavePolicyExcel,
  getCompanyHolidaysExcel,
  addCompanyHolidayExcel,
  deleteCompanyHolidayExcel,
  getEmployeeLeaveSummaryAndRequests,
  getAllLeaveRequestsExcel,
  getLeaveRequestByIdExcel,
  getLeaveAuditLogsExcel,
  submitLeaveRequestAtomic,
  reviewLeaveRequestAtomic,
  cancelLeaveRequestAtomic,
  getNotificationsExcel,
  markNotificationReadExcel,
  markAllNotificationsReadExcel,
} = require('./excelservice');

// Secure credential storage (isolated from tasks.xlsx to prevent workbook locking)
const BUNDLED_CREDENTIALS_FILE = path.join(__dirname, '.credentials.json');
const CREDENTIALS_FILE = IS_SERVERLESS
  ? path.join(os.tmpdir(), '.credentials.json')
  : BUNDLED_CREDENTIALS_FILE;

function loadStoredCredentials() {
  const credSource = fs.existsSync(CREDENTIALS_FILE)
    ? CREDENTIALS_FILE
    : (fs.existsSync(BUNDLED_CREDENTIALS_FILE) ? BUNDLED_CREDENTIALS_FILE : null);
  if (credSource) {
    try {
      const raw = fs.readFileSync(credSource, 'utf8');
      const data = JSON.parse(raw);
      if (data.GOOGLE_CLIENT_ID && !process.env.GOOGLE_CLIENT_ID) {
        process.env.GOOGLE_CLIENT_ID = data.GOOGLE_CLIENT_ID;
      }
      if (data.GOOGLE_CLIENT_SECRET && !process.env.GOOGLE_CLIENT_SECRET) {
        process.env.GOOGLE_CLIENT_SECRET = data.GOOGLE_CLIENT_SECRET;
      }
      if (data.GOOGLE_REDIRECT_URI && !process.env.GOOGLE_REDIRECT_URI) {
        process.env.GOOGLE_REDIRECT_URI = data.GOOGLE_REDIRECT_URI;
      }
      if (data.GOOGLE_DRIVE_ROOT_FOLDER_ID && !process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID) {
        process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = data.GOOGLE_DRIVE_ROOT_FOLDER_ID;
      }
      if (data.GOOGLE_REFRESH_TOKEN && !process.env.GOOGLE_REFRESH_TOKEN) {
        process.env.GOOGLE_REFRESH_TOKEN = data.GOOGLE_REFRESH_TOKEN;
      }
    } catch (err) {
      console.warn('[server] Failed reading .credentials.json:', err.message);
    }
  }

  // Ensure deterministic default redirect URI if not set
  if (!process.env.GOOGLE_REDIRECT_URI) {
    const deployedBase =
      process.env.FRONTEND_URL ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '') ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '');
    process.env.GOOGLE_REDIRECT_URI = deployedBase
      ? `${deployedBase.replace(/\/+$/, '')}/api/google-drive/callback`
      : 'http://localhost:5000/api/google-drive/callback';
  }
}
loadStoredCredentials();

function persistCredentials({ clientId, clientSecret, redirectUri, rootFolderId, refreshToken }) {
  if (clientId) process.env.GOOGLE_CLIENT_ID = clientId;
  if (clientSecret) process.env.GOOGLE_CLIENT_SECRET = clientSecret;
  if (redirectUri) process.env.GOOGLE_REDIRECT_URI = redirectUri;
  if (rootFolderId) process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = rootFolderId;
  if (refreshToken) process.env.GOOGLE_REFRESH_TOKEN = refreshToken;

  try {
    let existing = {};
    if (fs.existsSync(CREDENTIALS_FILE)) {
      try {
        existing = JSON.parse(fs.readFileSync(CREDENTIALS_FILE, 'utf8'));
      } catch (_) { }
    }
    const updated = {
      ...existing,
      ...(clientId ? { GOOGLE_CLIENT_ID: clientId } : {}),
      ...(clientSecret ? { GOOGLE_CLIENT_SECRET: clientSecret } : {}),
      ...(redirectUri || process.env.GOOGLE_REDIRECT_URI ? { GOOGLE_REDIRECT_URI: redirectUri || process.env.GOOGLE_REDIRECT_URI } : {}),
      ...(rootFolderId ? { GOOGLE_DRIVE_ROOT_FOLDER_ID: rootFolderId } : {}),
      ...(refreshToken ? { GOOGLE_REFRESH_TOKEN: refreshToken } : {}),
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(updated, null, 2), 'utf8');
  } catch (err) {
    console.warn('[server] Could not save .credentials.json:', err.message);
  }

  if (IS_SERVERLESS) {
    return;
  }

  try {
    const envFile = path.join(__dirname, '.env');
    let envContent = '';
    if (fs.existsSync(envFile)) {
      envContent = fs.readFileSync(envFile, 'utf8');
    }
    const updateEnv = (content, key, val) => {
      const regex = new RegExp(`^${key}=.*$`, 'm');
      if (regex.test(content)) {
        return content.replace(regex, `${key}=${val}`);
      }
      return content + (content.endsWith('\n') || !content ? '' : '\n') + `${key}=${val}\n`;
    };
    if (clientId) envContent = updateEnv(envContent, 'GOOGLE_CLIENT_ID', clientId);
    if (clientSecret) envContent = updateEnv(envContent, 'GOOGLE_CLIENT_SECRET', clientSecret);
    const rUri = redirectUri || process.env.GOOGLE_REDIRECT_URI;
    if (rUri) envContent = updateEnv(envContent, 'GOOGLE_REDIRECT_URI', rUri);
    if (rootFolderId) envContent = updateEnv(envContent, 'GOOGLE_DRIVE_ROOT_FOLDER_ID', rootFolderId);
    if (refreshToken) envContent = updateEnv(envContent, 'GOOGLE_REFRESH_TOKEN', refreshToken);
    fs.writeFileSync(envFile, envContent, 'utf8');
  } catch (err) {
    console.warn('[server] Could not update .env file:', err.message);
  }
}

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

function buildAllowedOrigins() {
  const candidates = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5000',
    'http://127.0.0.1:5000',
    process.env.FRONTEND_URL,
    process.env.FRONTEND_BASE_URL,
    process.env.EMPLOYEE_PORTAL_URL,
    process.env.RENDER_EXTERNAL_URL,
    ...(process.env.CORS_ALLOWED_ORIGINS ? String(process.env.CORS_ALLOWED_ORIGINS).split(',') : []),
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : '',
  ];

  const set = new Set();
  candidates.forEach((raw) => {
    const clean = sanitizeBaseUrl(raw);
    if (clean) set.add(clean.toLowerCase());
  });
  return Array.from(set);
}

const allowedOrigins = buildAllowedOrigins();

function isOriginAllowed(origin, req = null) {
  if (!origin) return true;
  const cleanOrigin = sanitizeBaseUrl(origin).toLowerCase();
  if (!cleanOrigin) return false;

  const dynamicAllowed = buildAllowedOrigins();
  if (dynamicAllowed.includes(cleanOrigin)) {
    return true;
  }

  // Allow any localhost/loopback port in local non-production development
  if (!isProductionRuntime() && isLocalUrl(cleanOrigin)) {
    return true;
  }

  // Always allow exact same-host requests (including custom domains and Vercel previews)
  if (req && req.headers) {
    try {
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const originUrl = new URL(cleanOrigin);
      if (reqHost && originUrl.host.toLowerCase() === reqHost) {
        return true;
      }
    } catch (_) { }
  }

  // Allow same-project Vercel preview deployment URLs when VERCEL_PROJECT_PRODUCTION_URL is set
  const prodHostRaw = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim().toLowerCase();
  if (prodHostRaw.endsWith('.vercel.app')) {
    const projectSlug = prodHostRaw.slice(0, -'.vercel.app'.length);
    try {
      const { protocol, hostname } = new URL(cleanOrigin);
      const hostLower = hostname.toLowerCase();
      if (
        protocol === 'https:' &&
        projectSlug &&
        hostLower.endsWith('.vercel.app') &&
        hostLower.startsWith(`${projectSlug}-`)
      ) {
        return true;
      }
    } catch (_) { }
  }

  return false;
}

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin, null)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH'],
  },
});

app.use(
  cors((req, callback) => {
    const origin = req.headers?.origin;
    const allowed = isOriginAllowed(origin, req);
    callback(null, {
      origin: allowed,
      credentials: true,
    });
  })
);

// Lightweight cookie parser middleware for OAuth state and session management
app.use((req, res, next) => {
  req.cookies = {};
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    cookieHeader.split(';').forEach((cookie) => {
      const parts = cookie.trim().split('=');
      if (parts.length >= 2) {
        const name = parts[0].trim();
        const value = parts.slice(1).join('=').trim();
        try {
          req.cookies[name] = decodeURIComponent(value);
        } catch (_) {
          req.cookies[name] = value;
        }
      }
    });
  }
  next();
});

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const uploadsDir = IS_SERVERLESS
  ? path.join(os.tmpdir(), 'workly_uploads')
  : path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads', express.static(uploadsDir));

// Ensure Excel/Supabase workbook initialization runs before any API route on serverless cold starts
let serverInitPromise = null;
function ensureServerInitialized() {
  if (!serverInitPromise) {
    serverInitPromise = initExcel()
      .then(async () => {
        loadStoredCredentials();
        try {
          if (!process.env.GOOGLE_REFRESH_TOKEN) {
            const refreshToken = await getSetting('GOOGLE_REFRESH_TOKEN');
            if (refreshToken) process.env.GOOGLE_REFRESH_TOKEN = refreshToken;
          }
          if (!process.env.GOOGLE_CLIENT_ID) {
            const clientId = await getSetting('GOOGLE_CLIENT_ID');
            if (clientId) process.env.GOOGLE_CLIENT_ID = clientId;
          }
          if (!process.env.GOOGLE_CLIENT_SECRET) {
            const clientSecret = await getSetting('GOOGLE_CLIENT_SECRET');
            if (clientSecret) process.env.GOOGLE_CLIENT_SECRET = clientSecret;
          }
          if (!process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID) {
            const rootFolderId = await getSetting('GOOGLE_DRIVE_ROOT_FOLDER_ID');
            if (rootFolderId) process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = rootFolderId;
          }
          if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN) {
            googleDriveService.initClient();
          }
        } catch (err) {
          console.warn('[server] Error checking stored Google settings:', err.message);
        }
      })
      .catch((err) => {
        serverInitPromise = null;
        throw err;
      });
  }
  return serverInitPromise;
}

app.use(async (req, res, next) => {
  if (req.path.startsWith('/assets/')) return next();
  try {
    await ensureServerInitialized();
    next();
  } catch (err) {
    next(err);
  }
});

// --- MULTER CONFIGURATION FOR ATTACHMENT UPLOADS ---
const storage = multer.memoryStorage();
const uploadAttachment = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB limit
  },
  fileFilter: (req, file, cb) => {
    const allowedExtensions = ['.pdf', '.jpeg', '.jpg', '.png', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.txt', '.csv'];
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedMimeTypes = [
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain',
      'text/csv',
    ];

    if (!allowedExtensions.includes(ext)) {
      return cb(
        new Error(`File format ${ext} is not supported. Permitted types: PDF, JPEG, PNG, WebP, DOC, DOCX, XLS, XLSX, TXT, CSV.`)
      );
    }

    if (!allowedMimeTypes.includes(file.mimetype) && file.mimetype !== 'application/octet-stream') {
      return cb(new Error(`Invalid file MIME type: ${file.mimetype}`));
    }

    cb(null, true);
  },
});

// --- JWT AUTHENTICATION & ROLE-BASED ACCESS CONTROL ---
const JWT_SECRET = process.env.JWT_SECRET || process.env.SESSION_SECRET || 'aimv_enterprise_jwt_secret_2026';
const IS_SERVERLESS_CACHE = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const tokenVersionCache = new Map();

function clearCachedTokenVersion(userId) {
  if (userId) tokenVersionCache.delete(String(userId));
}

async function resolveCurrentTokenVersion(userId) {
  const key = String(userId || '').trim();
  if (!key) return null;
  const cached = tokenVersionCache.get(key);
  const ttlMs = IS_SERVERLESS_CACHE ? 1000 : 5000;
  if (cached && Date.now() - cached.fetchedAt < ttlMs) {
    return cached.version;
  }
  const version = await getUserTokenVersion(key);
  tokenVersionCache.set(key, { version, fetchedAt: Date.now() });
  return version;
}

function signAuthToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      id: String(user.id),
      email: String(user.email || '').toLowerCase(),
      name: user.name,
      username: user.username,
      role: user.role || 'user',
      department: user.department || 'IT',
      tv: Number(user.tokenVersion) || 1,
    },
    JWT_SECRET,
    { expiresIn: '24h' }
  );
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return req.query?.authToken || null;
}

async function authenticateToken(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please log in to continue.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const currentTv = await resolveCurrentTokenVersion(decoded.id);
    if (currentTv === null) {
      return res.status(401).json({ error: 'Account no longer exists. Please log in again.' });
    }
    if (currentTv < 0) {
      return res.status(403).json({ error: 'Your account has been deactivated.' });
    }
    const tokenTv = Number(decoded.tv) || 1;
    if (tokenTv < currentTv) {
      return res.status(401).json({
        error: 'Your session has expired because your password was reset. Please sign in again.',
      });
    }
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session token. Please log in again.' });
  }
}

async function requireAdmin(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Admin access token is missing.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'admin') {
      return res.status(403).json({
        error: 'Access denied: Administrative privileges are required for this resource. Department users cannot access confidential HRD or company department controls.',
      });
    }
    const currentTv = await resolveCurrentTokenVersion(decoded.id);
    if (currentTv === null) {
      return res.status(401).json({ error: 'Account no longer exists. Please log in again.' });
    }
    if (currentTv < 0) {
      return res.status(403).json({ error: 'Your account has been deactivated.' });
    }
    const tokenTv = Number(decoded.tv) || 1;
    if (tokenTv < currentTv) {
      return res.status(401).json({
        error: 'Your session has expired because your password was reset. Please sign in again.',
      });
    }
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

function generateDeptFileSignedToken(docId, expiresInSeconds = 900) {
  const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`deptdoc:${docId}:${expires}`)
    .digest('hex');
  return { sig, expires };
}

function verifyDeptFileSignedToken(docId, sig, expires) {
  if (!docId || !sig || !expires) return false;
  if (Math.floor(Date.now() / 1000) > parseInt(expires, 10)) return false;
  const expected = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`deptdoc:${docId}:${expires}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected));
  } catch (_) {
    return false;
  }
}

// --- SOCKET.IO REAL-TIME ROOMS ---
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('join_room', async ({ role, email }) => {
    if (role === 'admin') {
      socket.join('admins');
      console.log('Admin joined admins room');
    } else if (email) {
      const userRoom = email.trim().toLowerCase();
      socket.join(userRoom);
      const user = await findUserByNameOrEmail(userRoom);
      if (user) {
        if (user.name) socket.join(user.name.trim().toLowerCase());
        if (user.username) socket.join(user.username.trim().toLowerCase());
      }
      console.log(`User joined room: ${userRoom} (Name: ${user?.name || 'n/a'})`);
    }
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});
app.patch('/api/tasks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, userNote, proofAttachment, adminFeedback, deadline, adminChecked } = req.body;

    if (
      status === undefined &&
      userNote === undefined &&
      proofAttachment === undefined &&
      adminFeedback === undefined &&
      deadline === undefined &&
      adminChecked === undefined
    ) {
      return res.status(400).json({
        error: 'No update information provided',
      });
    }

    const updates = {};

    if (status !== undefined) {
      updates.status = status;
    }

    if (userNote !== undefined) {
      updates.userNote = userNote;
    }

    if (proofAttachment !== undefined) {
      updates.proofAttachment = proofAttachment;
    }

    if (adminFeedback !== undefined) {
      updates.adminFeedback = adminFeedback;
    }

    if (deadline !== undefined) {
      updates.deadline = deadline;
    }

    if (adminChecked !== undefined) {
      updates.adminChecked = adminChecked;
    }

    const updatedTask = await updateTask(id, updates);

    if (!updatedTask) {
      return res.status(404).json({
        error: 'Task not found',
      });
    }

    // Notify Admin Dashboard
    io.to('admins').emit('status_updated', updatedTask);
    io.to('admins').emit('user_modules_updated');

    // Notify the assigned user
    const userRoom = String(updatedTask.assignedTo)
      .trim()
      .toLowerCase();

    io.to(userRoom).emit('status_updated', updatedTask);
    if (updatedTask.assignedToEmail) {
      io.to(updatedTask.assignedToEmail.toLowerCase()).emit('status_updated', updatedTask);
    }

    res.json(updatedTask);

  } catch (err) {
    console.error('Task update error:', err);

    res.status(500).json({
      error: 'Failed to update task in Excel',
    });
  }
});

app.post('/api/upload', async (req, res) => {
  try {
    const { fileName, fileData } = req.body;
    if (!fileName || !fileData) {
      return res.status(400).json({ error: 'File name and file data are required' });
    }

    const base64Data = fileData.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    const cleanFileName = `${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const filePath = path.join(uploadsDir, cleanFileName);

    fs.writeFileSync(filePath, buffer);

    // Mirror temporary uploads into Supabase Storage so serverless invocations share uploaded files cleanly
    if (supabaseClientManager.isConfigured()) {
      const client = supabaseClientManager.getClient();
      if (client) {
        const ext = path.extname(cleanFileName).toLowerCase();
        const mimeMap = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
        await client.storage
          .from(supabaseStorageService.BUCKET_EMPLOYEE_DOCS)
          .upload(`_uploads/${cleanFileName}`, buffer, {
            contentType: mimeMap[ext] || 'application/octet-stream',
            upsert: true,
          })
          .catch((err) => console.warn('[upload] Cloud upload fallback notice:', err.message));
      }
    }

    const fileUrl = `/uploads/${cleanFileName}`;
    res.json({ url: fileUrl, fileName: cleanFileName });
  } catch (err) {
    console.error('File upload error:', err);
    res.status(500).json({ error: 'Failed to upload document' });
  }
});

// Fallback download handler for /uploads/:fileName across serverless cold starts
app.get('/uploads/:fileName', async (req, res) => {
  try {
    const safeName = path.basename(req.params.fileName || '');
    if (!safeName) return res.status(404).send('File not found');
    const diskPath = path.join(uploadsDir, safeName);
    if (fs.existsSync(diskPath)) {
      return res.sendFile(diskPath);
    }
    const client = supabaseClientManager.getClient();
    if (client) {
      const { data, error } = await client.storage
        .from(supabaseStorageService.BUCKET_EMPLOYEE_DOCS)
        .download(`_uploads/${safeName}`);
      if (!error && data) {
        const buf = Buffer.from(await data.arrayBuffer());
        return res.send(buf);
      }
    }
    return res.status(404).send('File not found');
  } catch {
    return res.status(404).send('File not found');
  }
});

// --- AUTH ROUTES ---

app.post('/api/register', async (req, res) => {
  try {
    const { name, username, email, password, department } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }
    const user = await registerUser({ name, username, email, password, role: 'user', department: department || 'IT' });
    res.status(201).json(user);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Registration failed' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const identifier = req.body.email || req.body.username;
    const { password } = req.body;
    if (!identifier || !password) {
      return res.status(400).json({ error: 'Please enter both email/username and password' });
    }

    const cleanIdentifier = String(identifier).trim().toLowerCase();
    const user = await findUserByNameOrEmail(cleanIdentifier);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email/username or password' });
    }

    // Check if account has been deactivated or is pending email activation
    if (user.accountStatus && user.accountStatus === 'Deactivated') {
      return res.status(403).json({
        error: 'Your account has been deactivated. Please contact your company administrator.',
      });
    }
    if (user.accountStatus === 'Pending Activation') {
      return res.status(403).json({
        error: 'Your account is pending activation. Please open the activation link sent to your personal email to set your password first.',
      });
    }

    const isMatch = await bcrypt.compare(String(password), user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email/username or password' });
    }

    // Check temporary password expiration if password hasn't been changed yet
    const mustChangePassword = Boolean(user.mustChangePassword);
    if (mustChangePassword && user.tempPasswordExpiresAt) {
      const expiresAt = new Date(user.tempPasswordExpiresAt).getTime();
      if (Date.now() > expiresAt) {
        return res.status(401).json({
          error: 'Your temporary onboarding password has expired. Please contact your administrator to resend your credentials.',
          expired: true,
        });
      }
    }

    const token = signAuthToken(user);

    res.json({
      id: user.id,
      employeeCode: `EMP-${user.id}`,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      department: user.department || 'IT',
      personalEmail: user.personalEmail || user.email,
      accountStatus: user.accountStatus || 'Active',
      mustChangePassword,
      token,
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed: ' + (err.message || 'Server error') });
  }
});

// GET /api/auth/me (Verify active JWT session & return fresh user record on page refresh)
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const user = await findUserById(req.user.id);
    if (!user) {
      return res.status(401).json({ error: 'Account no longer exists.' });
    }
    if (user.accountStatus === 'Deactivated') {
      return res.status(403).json({ error: 'Your account has been deactivated.' });
    }

    res.json({
      id: user.id,
      employeeCode: `EMP-${user.id}`,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      department: user.department || 'IT',
      position: user.position || '',
      personalEmail: user.personalEmail || user.email,
      accountStatus: user.accountStatus || 'Active',
      mustChangePassword: Boolean(user.mustChangePassword),
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to verify authentication session.' });
  }
});

function getTokenFingerprint(rawOrHash, { isHashed = false } = {}) {
  const clean = String(rawOrHash || '').trim();
  if (!clean) return 'none';
  const digest = isHashed
    ? clean.toLowerCase()
    : crypto.createHash('sha256').update(clean).digest('hex');
  return digest.slice(0, 8);
}

const inFlightAccountActivations = new Set();

// GET /api/auth/verify-activation-token
app.get('/api/auth/verify-activation-token', async (req, res) => {
  try {
    const rawParam = req.query.token ?? req.query.activationToken;
    const rawToken = Array.isArray(rawParam) ? rawParam[0] : rawParam;
    const cleanToken = String(rawToken || '').trim();
    if (!cleanToken) {
      console.warn('[Activation] Verify failed: missing activation token query parameter.');
      return res.status(400).json({ valid: false, error: 'Activation token is required.' });
    }

    const fp = getTokenFingerprint(cleanToken);
    const user = await findUserByActivationToken(cleanToken);
    if (!user) {
      console.warn(`[Activation] Verify miss: token fp=${fp} did not match any pending activation record.`);
      return res.status(404).json({ valid: false, error: 'Invalid or expired activation link.' });
    }

    if (user.accountStatus === 'Deactivated') {
      console.warn(`[Activation] Verify rejected: employee ${user.id} (${user.email}) is Deactivated (fp=${fp}).`);
      return res.status(403).json({ valid: false, error: 'This employee account has been deactivated.' });
    }

    if (user.tempPasswordExpiresAt) {
      const expiresAt = Date.parse(user.tempPasswordExpiresAt);
      if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
        console.warn(`[Activation] Verify expired: employee ${user.id} (${user.email}), fp=${fp}, expiresAt=${user.tempPasswordExpiresAt}`);
        return res.status(400).json({
          valid: false,
          error: 'This activation link has expired. Please contact your company administrator to resend your onboarding email.',
        });
      }
    }

    console.log(`[Activation] Verify succeeded: employee ${user.id} (${user.email}), fp=${fp}, expiresAt=${user.tempPasswordExpiresAt || 'none'}`);
    res.json({
      valid: true,
      employee: {
        id: user.id,
        name: user.name,
        email: user.email,
        username: user.username,
        personalEmail: user.personalEmail || user.email,
      },
    });
  } catch (err) {
    console.error('[Activation] Error verifying activation token:', err.message);
    res.status(500).json({ valid: false, error: 'Failed to verify activation token' });
  }
});

// POST /api/auth/activate-account
app.post('/api/auth/activate-account', async (req, res) => {
  const { token, newPassword, confirmPassword } = req.body;
  const cleanToken = String(token || '').trim();
  const fp = getTokenFingerprint(cleanToken);

  if (!cleanToken) {
    return res.status(400).json({ error: 'Activation token is required.' });
  }
  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
  }
  if (confirmPassword && newPassword !== confirmPassword) {
    return res.status(400).json({ error: 'New password and confirmation do not match.' });
  }

  if (inFlightAccountActivations.has(fp)) {
    return res.status(409).json({ error: 'Account activation is already being processed. Please wait a moment.' });
  }
  inFlightAccountActivations.add(fp);

  try {
    const newHash = await bcrypt.hash(newPassword, 10);
    const result = await consumeActivationTokenAndActivate({
      rawToken: cleanToken,
      passwordHash: newHash,
    });

    if (result.status === 'not_found') {
      console.warn(`[Activation] Activation failed: invalid or already used token fp=${fp}`);
      return res.status(404).json({ error: 'Invalid or expired activation link.' });
    }
    if (result.status === 'deactivated') {
      console.warn(`[Activation] Activation blocked: deactivated employee ${result.user?.id} (fp=${fp})`);
      return res.status(403).json({ error: 'Account has been deactivated. Please contact administrator.' });
    }
    if (result.status === 'expired') {
      console.warn(`[Activation] Activation expired: employee ${result.user?.id} (fp=${fp}, expiresAt=${result.user?.tempPasswordExpiresAt})`);
      return res.status(400).json({
        error: 'This activation link has expired. Please contact your administrator to resend your onboarding email.',
      });
    }

    const updatedUser = result.user;
    console.log(`[Activation] Account activated & token invalidated: employee ${updatedUser.id} (${updatedUser.email}, fp=${fp})`);

    await addDocumentAuditLog({
      employeeId: updatedUser.id,
      action: 'ACCOUNT_ACTIVATED',
      performedBy: updatedUser.name,
      performedRole: updatedUser.role || 'user',
      details: 'User successfully activated account and created permanent password via secure activation link.',
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    const authToken = signAuthToken(updatedUser);

    res.json({
      success: true,
      message: 'Account activated successfully! You may now log in with your credentials.',
      user: {
        id: updatedUser.id,
        employeeCode: `EMP-${updatedUser.id}`,
        name: updatedUser.name,
        username: updatedUser.username,
        email: updatedUser.email,
        role: updatedUser.role,
        department: updatedUser.department || 'IT',
        accountStatus: 'Active',
        mustChangePassword: false,
        token: authToken,
      },
    });
  } catch (err) {
    console.error(`[Activation] Activation error (fp=${fp}):`, err.message);
    res.status(500).json({ error: err.message || 'Failed to activate account' });
  } finally {
    inFlightAccountActivations.delete(fp);
  }
});

app.post('/api/auth/first-login-change-password', async (req, res) => {
  try {
    const { email, currentPassword, newPassword, confirmPassword, activationToken } = req.body;
    if (!email && !activationToken) {
      return res.status(400).json({ error: 'Email or activation token is required.' });
    }
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
    }
    if (confirmPassword && newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match.' });
    }

    let user = null;
    if (activationToken) {
      user = await findUserByActivationToken(activationToken);
    }
    if (!user && email) {
      user = await findUserByNameOrEmail(String(email).trim().toLowerCase());
    }

    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    if (user.accountStatus === 'Deactivated') {
      return res.status(403).json({ error: 'Account is deactivated. Please contact administrator.' });
    }

    // Verify current temporary password if provided
    if (currentPassword) {
      const isMatch = await bcrypt.compare(String(currentPassword), user.passwordHash);
      if (!isMatch) {
        return res.status(401).json({ error: 'Current temporary password is incorrect.' });
      }
    } else if (!activationToken) {
      return res.status(400).json({ error: 'Current temporary password is required.' });
    }

    // Check expiration
    if (user.tempPasswordExpiresAt) {
      const expiresAt = new Date(user.tempPasswordExpiresAt).getTime();
      if (Date.now() > expiresAt) {
        return res.status(400).json({
          error: 'Your temporary credentials or activation link has expired. Please contact your administrator for a new onboarding email.',
        });
      }
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    const updatedUser = await updateUser(user.id, {
      passwordHash: newHash,
      mustChangePassword: false,
      tempPasswordExpiresAt: '',
      activationToken: '',
    });

    await addDocumentAuditLog({
      employeeId: user.id,
      action: 'PASSWORD_CHANGED',
      performedBy: user.name,
      performedRole: user.role,
      details: 'User successfully set permanent password on first login.',
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    res.json({
      success: true,
      message: 'Password changed successfully! You may now access your employee dashboard.',
      user: {
        id: updatedUser.id,
        name: updatedUser.name,
        username: updatedUser.username,
        email: updatedUser.email,
        role: updatedUser.role,
        mustChangePassword: false,
      },
    });
  } catch (err) {
    console.error('Password change error:', err);
    res.status(500).json({ error: err.message || 'Failed to change password' });
  }
});

const recentPasswordResetRequests = new Map();
const inFlightPasswordResets = new Set();
const authRateLimitBuckets = new Map();

function checkAuthRateLimit(bucketName, key, maxRequests, windowMs) {
  const now = Date.now();
  const compositeKey = `${bucketName}:${String(key || 'unknown')}`;
  const timestamps = (authRateLimitBuckets.get(compositeKey) || []).filter((ts) => now - ts < windowMs);
  if (timestamps.length >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - timestamps[0])) / 1000));
    authRateLimitBuckets.set(compositeKey, timestamps);
    return { allowed: false, retryAfterSec };
  }
  timestamps.push(now);
  authRateLimitBuckets.set(compositeKey, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}

function validateResetPasswordStrength(password) {
  const pwd = String(password || '');
  if (pwd.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Za-z]/.test(pwd)) {
    return 'Password must include at least one letter.';
  }
  if (!/\d/.test(pwd)) {
    return 'Password must include at least one number.';
  }
  return '';
}

function isValidEmailFormat(email) {
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(String(email || '').trim());
}

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || '127.0.0.1';
}

// POST /api/auth/forgot-password (Self-service password reset request via Gmail SMTP / Resend)
app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const reqIp = getClientIp(req);
    const ipLimit = checkAuthRateLimit('forgot_ip', reqIp, 15, 15 * 60 * 1000);
    if (!ipLimit.allowed) {
      res.set('Retry-After', String(ipLimit.retryAfterSec));
      return res.status(429).json({
        error: 'Too many password reset requests from your network. Please wait a few minutes before trying again.',
      });
    }

    const rawIdentifier = req.body?.email ?? req.body?.identifier ?? req.body?.username;
    const cleanEmail = String(rawIdentifier || '').trim().toLowerCase();
    if (!cleanEmail || !isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid registered email address.' });
    }

    const emailLimit = checkAuthRateLimit('forgot_email', cleanEmail, 5, 15 * 60 * 1000);
    if (!emailLimit.allowed) {
      res.set('Retry-After', String(emailLimit.retryAfterSec));
      return res.status(429).json({
        error: 'Too many reset attempts for this email address. Please check your inbox or wait a few minutes.',
      });
    }

    const emailConfigured = emailService.isConfigured() || Boolean(emailService.getClient());
    if (!emailConfigured) {
      return res.status(503).json({
        error: 'Password reset email service is currently unavailable. Please contact your system administrator.',
      });
    }

    const genericSuccessMessage =
      'If that email address is registered with an active account, password reset instructions have been sent.';

    const user = await findUserByExactIdentifier(cleanEmail);
    if (!user || user.accountStatus === 'Deactivated' || user.accountStatus === 'Pending Activation') {
      return res.json({ success: true, message: genericSuccessMessage });
    }

    const cooldownKey = String(user.id);
    const lastSentAt = recentPasswordResetRequests.get(cooldownKey) || 0;
    if (Date.now() - lastSentAt < 30000) {
      return res.json({ success: true, message: genericSuccessMessage });
    }

    const recipientEmail = (user.personalEmail || user.email || '').trim().toLowerCase();
    if (!recipientEmail || !isValidEmailFormat(recipientEmail)) {
      console.warn(`[PasswordReset] Skipped user ${user.id}: no valid email address on record.`);
      return res.json({ success: true, message: genericSuccessMessage });
    }

    const rawResetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawResetToken).digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const fp = getTokenFingerprint(rawResetToken);

    await createPasswordResetTokenAtomic({
      userId: user.id,
      email: recipientEmail,
      tokenHash,
      expiresAt,
      requestedIp: reqIp,
    });

    const emailLog = await addEmailLog({
      employeeId: user.id,
      recipientEmail,
      subject: 'Password Reset Request – AIMV Tech Portal',
      provider: emailService.getProvider(),
      status: 'Pending',
    });

    const sendResult = await emailService.sendPasswordResetEmail({
      userName: user.name,
      recipientEmail,
      officialEmail: user.email,
      resetToken: rawResetToken,
      req,
    });

    if (emailLog?.logId) {
      await updateEmailLogStatus(emailLog.logId, {
        status: sendResult.success ? 'Accepted' : 'Failed',
        providerMessageId: sendResult.messageId || '',
        failureReason: sendResult.success ? '' : (sendResult.error || 'Delivery failed'),
      });
    }

    if (!sendResult.success) {
      console.error(`[PasswordReset] Email delivery failed for user ${user.id} (fp=${fp}): ${sendResult.error}`);
      // Return generic non-enumerating response to prevent distinguishing registered emails
      return res.json({ success: true, message: genericSuccessMessage });
    }

    recentPasswordResetRequests.set(cooldownKey, Date.now());
    console.log(`[PasswordReset] Reset email dispatched to user ${user.id} (fp=${fp}, expiresAt=${expiresAt})`);

    await addDocumentAuditLog({
      employeeId: user.id,
      action: 'PASSWORD_RESET_REQUESTED',
      performedBy: user.name,
      performedRole: user.role || 'user',
      details: `Self-service password reset email requested (token fp=${fp}).`,
      ipAddress: reqIp,
    });

    res.json({ success: true, message: genericSuccessMessage });
  } catch (err) {
    console.error('[PasswordReset] Error requesting reset:', err.message);
    res.status(500).json({ error: 'Unable to process password reset request right now.' });
  }
});

async function handleVerifyResetToken(req, res) {
  try {
    const reqIp = getClientIp(req);
    const verifyLimit = checkAuthRateLimit('verify_reset_ip', reqIp, 30, 15 * 60 * 1000);
    if (!verifyLimit.allowed) {
      res.set('Retry-After', String(verifyLimit.retryAfterSec));
      return res.status(429).json({
        valid: false,
        error: 'Too many verification attempts. Please wait a few minutes and try again.',
      });
    }

    const rawParam = req.body?.token ?? req.query?.token;
    const rawToken = Array.isArray(rawParam) ? rawParam[0] : rawParam;
    const cleanToken = String(rawToken || '').trim();
    if (!cleanToken) {
      return res.status(400).json({ valid: false, error: 'Password reset token is required.' });
    }

    const result = await verifyPasswordResetToken(cleanToken);
    if (result.status === 'not_found') {
      return res.status(404).json({ valid: false, error: 'Invalid or unrecognized password reset link.' });
    }
    if (result.status === 'used') {
      return res.status(400).json({ valid: false, error: 'This password reset link has already been used or superseded. Please request a new reset link.' });
    }
    if (result.status === 'expired') {
      return res.status(400).json({ valid: false, error: 'This password reset link has expired. Please request a new reset link.' });
    }
    if (result.status === 'deactivated') {
      return res.status(403).json({ valid: false, error: 'This account has been deactivated. Please contact your administrator.' });
    }

    res.json({
      valid: true,
      account: {
        name: result.user.name,
        email: result.user.email,
        username: result.user.username,
        role: result.user.role,
      },
    });
  } catch (err) {
    console.error('[PasswordReset] Verify token error:', err.message);
    res.status(500).json({ valid: false, error: 'Failed to verify password reset token.' });
  }
}

// POST & GET /api/auth/verify-reset-token
app.post('/api/auth/verify-reset-token', handleVerifyResetToken);
app.get('/api/auth/verify-reset-token', handleVerifyResetToken);

// POST /api/auth/reset-password
app.post('/api/auth/reset-password', async (req, res) => {
  const reqIp = getClientIp(req);
  const resetLimit = checkAuthRateLimit('reset_pwd_ip', reqIp, 15, 15 * 60 * 1000);
  if (!resetLimit.allowed) {
    res.set('Retry-After', String(resetLimit.retryAfterSec));
    return res.status(429).json({
      error: 'Too many password reset attempts. Please wait a few minutes and try again.',
    });
  }

  const { token, newPassword, confirmPassword } = req.body || {};
  const cleanToken = String(token || '').trim();
  const fp = getTokenFingerprint(cleanToken);

  if (!cleanToken) {
    return res.status(400).json({ error: 'Password reset token is required.' });
  }
  const strengthError = validateResetPasswordStrength(newPassword);
  if (strengthError) {
    return res.status(400).json({ error: strengthError });
  }
  if (confirmPassword !== undefined && String(newPassword) !== String(confirmPassword)) {
    return res.status(400).json({ error: 'New password and confirm password do not match.' });
  }

  if (inFlightPasswordResets.has(fp)) {
    return res.status(409).json({ error: 'Password reset is already being processed. Please wait.' });
  }
  inFlightPasswordResets.add(fp);

  try {
    const newHash = await bcrypt.hash(String(newPassword), 10);
    const result = await consumePasswordResetTokenAndUpdatePassword({
      rawToken: cleanToken,
      passwordHash: newHash,
    });

    if (result.status === 'not_found') {
      return res.status(404).json({ error: 'Invalid password reset link.' });
    }
    if (result.status === 'used') {
      return res.status(400).json({ error: 'This password reset link has already been used or superseded. Please request a new reset link.' });
    }
    if (result.status === 'expired') {
      return res.status(400).json({ error: 'This password reset link has expired. Please request a new reset link.' });
    }
    if (result.status === 'deactivated') {
      return res.status(403).json({ error: 'Account has been deactivated. Please contact your administrator.' });
    }

    const updatedUser = result.user;
    clearCachedTokenVersion(updatedUser.id);
    console.log(`[PasswordReset] Password updated, token consumed & existing sessions invalidated: user ${updatedUser.id} (fp=${fp})`);

    await addDocumentAuditLog({
      employeeId: updatedUser.id,
      action: 'PASSWORD_RESET_COMPLETED',
      performedBy: updatedUser.name,
      performedRole: updatedUser.role || 'user',
      details: `Password reset completed successfully via single-use reset link (fp=${fp}); prior JWT sessions invalidated.`,
      ipAddress: reqIp,
    });

    res.json({
      success: true,
      message: 'Your password has been reset successfully. Please sign in with your new password.',
      role: updatedUser.role,
      email: updatedUser.email,
    });
  } catch (err) {
    console.error('[PasswordReset] Error completing reset:', err.message);
    res.status(500).json({ error: err.message || 'Failed to reset password.' });
  } finally {
    inFlightPasswordResets.delete(fp);
  }
});

app.patch('/api/admin/credentials', async (req, res) => {
  try {
    const { currentEmail, name, newEmail, currentPassword, newPassword } = req.body;
    if (!currentEmail || !currentPassword) {
      return res.status(400).json({ error: 'Current email and current password are required' });
    }

    const updatedUser = await updateAdminCredentials({
      currentEmail,
      name,
      newEmail,
      currentPassword,
      newPassword,
    });

    res.json(updatedUser);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to update admin credentials' });
  }
});

app.get('/api/users', async (req, res) => {
  try {
    const users = await getAllUsers();
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

app.get('/api/admin/user-modules', async (req, res) => {
  try {
    const modules = await getUserProgressModules();
    res.json(modules);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch user progress modules' });
  }
});

app.get('/api/admin/attendance', async (req, res) => {
  try {
    const logs = await getAttendanceLogs();
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch attendance logs' });
  }
});

// --- GPS + ROTATING QR ATTENDANCE & OFFICE LOCATION ROUTES ---

// GET /api/admin/office-location (Admin only - returns captured coordinates & accuracy)
app.get('/api/admin/office-location', requireAdmin, async (req, res) => {
  try {
    const activeOffice = await attendanceService.getActiveOffice();
    res.json({
      office: activeOffice,
      thresholds: attendanceService.getThresholds(),
    });
  } catch (err) {
    console.error('Error fetching active office location:', err);
    res.status(500).json({ error: 'Failed to fetch office location settings' });
  }
});

// POST /api/admin/office-location (Admin only - registers office via Browser Geolocation API)
app.post('/api/admin/office-location', requireAdmin, async (req, res) => {
  try {
    const { officeName, latitude, longitude, accuracyMeters, allowedRadiusMeters } = req.body;
    const saved = await attendanceService.registerOfficeLocation({
      officeName,
      latitude,
      longitude,
      accuracyMeters,
      allowedRadiusMeters,
      registeredBy: req.user.name || req.user.email || 'Admin',
    });

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: 'OFFICE_LOCATION_REGISTERED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Registered active office "${saved.officeName}" via device GPS (accuracy: ${saved.registrationAccuracyMeters}m, allowed radius: ${saved.allowedRadiusMeters}m).`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('office_location_updated', saved);
    io.emit('permanent_qr_updated', { officeConfigured: true });
    res.status(201).json({
      success: true,
      message: `Office location "${saved.officeName}" saved securely with ${saved.allowedRadiusMeters}m radius.`,
      office: saved,
    });
  } catch (err) {
    console.error('Office registration error:', err);
    res.status(400).json({ error: err.message || 'Failed to register office location' });
  }
});

// PATCH /api/admin/office-location/radius (Admin only)
app.patch('/api/admin/office-location/radius', requireAdmin, async (req, res) => {
  try {
    const { allowedRadiusMeters } = req.body;
    const updated = await attendanceService.updateOfficeRadius(allowedRadiusMeters);
    io.to('admins').emit('office_location_updated', updated);
    res.json({
      success: true,
      message: `Permitted attendance radius updated to ${updated.allowedRadiusMeters}m.`,
      office: updated,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to update radius' });
  }
});

// GET /api/admin/attendance/permanent-qr (Admin only - returns the single Permanent Office QR code)
app.get('/api/admin/attendance/permanent-qr', requireAdmin, async (req, res) => {
  try {
    const result = await attendanceService.getPermanentOfficeQr({
      requestedBy: req.user.name || req.user.email || 'Admin',
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load Permanent Office QR code' });
  }
});

// POST /api/admin/attendance/permanent-qr (Admin only - create or replace the single Permanent Office QR code)
app.post('/api/admin/attendance/permanent-qr', requireAdmin, async (req, res) => {
  try {
    const { qrLabel } = req.body || {};
    const qrCode = await attendanceService.createOrReplacePermanentOfficeQr({
      createdBy: req.user.name || req.user.email || 'Admin',
      qrLabel,
    });

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      documentId: qrCode.id,
      action: 'PERMANENT_OFFICE_QR_SET',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Created/replaced Permanent Office QR "${qrCode.id}" (${qrCode.qrLabel}) for ${qrCode.officeName}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('office_location_updated', { qrUpdated: true, qrCodeId: qrCode.id });
    io.emit('permanent_qr_updated', {
      qrConfigured: true,
      qrCodeId: qrCode.id,
      qrLabel: qrCode.qrLabel,
      isActive: true,
    });
    res.status(201).json({
      success: true,
      message: `Permanent Office QR code "${qrCode.id}" is now active.`,
      qrCode,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to create Permanent Office QR code' });
  }
});

// POST /api/admin/attendance/permanent-qr/deactivate (Admin only - deactivates the active Office QR code)
app.post('/api/admin/attendance/permanent-qr/deactivate', requireAdmin, async (req, res) => {
  try {
    const result = await attendanceService.deactivatePermanentOfficeQr();
    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: 'PERMANENT_OFFICE_QR_DEACTIVATED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: 'Deactivated the active Permanent Office QR code.',
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('office_location_updated', { qrDeactivated: true });
    io.emit('permanent_qr_updated', {
      qrConfigured: Boolean(result?.qrCode),
      qrCodeId: result?.qrCode?.id || null,
      isActive: false,
    });
    res.json({
      success: true,
      message: 'Permanent Office QR code deactivated.',
      ...result,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to deactivate Permanent Office QR code' });
  }
});

// GET /api/admin/attendance/verifications (Admin only - audit log without raw employee coordinates)
app.get('/api/admin/attendance/verifications', requireAdmin, async (req, res) => {
  try {
    const overview = await attendanceService.getAdminVerificationOverview();
    res.json(overview);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load attendance verification history' });
  }
});

// GET /api/admin/attendance/settings (Admin only - Office Timings & Grace Periods)
app.get('/api/admin/attendance/settings', requireAdmin, async (req, res) => {
  try {
    const settings = await attendanceService.getAttendanceSettings();
    res.json(settings);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load office timing settings' });
  }
});

// PUT /api/admin/attendance/settings (Admin only - Update Office Start/End Time, Timezone & Grace Periods)
app.put('/api/admin/attendance/settings', requireAdmin, async (req, res) => {
  try {
    const {
      officeStartTime,
      officeEndTime,
      timezone,
      lateGracePeriodMinutes,
      earlyDepartureGracePeriodMinutes,
    } = req.body;

    const updated = await attendanceService.updateAttendanceSettings({
      officeStartTime,
      officeEndTime,
      timezone,
      lateGracePeriodMinutes,
      earlyDepartureGracePeriodMinutes,
      updatedBy: req.user.name || req.user.email || 'Admin',
    });

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: 'ATTENDANCE_SETTINGS_UPDATED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Updated office schedule to ${updated.officeStartDisplay} – ${updated.officeEndDisplay} (${updated.timezone}), Late Grace: ${updated.lateGracePeriodMinutes}m, Early Grace: ${updated.earlyDepartureGracePeriodMinutes}m.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('attendance_updated', { settingsUpdated: true });
    io.emit('attendance_settings_updated', updated);
    res.json({
      success: true,
      message: `Office timings updated to ${updated.officeStartDisplay} – ${updated.officeEndDisplay} (${updated.timezone}).`,
      settings: updated,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to update office timing settings' });
  }
});

// GET /api/admin/attendance/dashboard (Admin only - KPIs, enriched daily records & filters)
app.get('/api/admin/attendance/dashboard', requireAdmin, async (req, res) => {
  try {
    const dashboard = await attendanceService.getAdminAttendanceDashboard({
      date: req.query.date,
      employeeId: req.query.employeeId,
      search: req.query.search,
      department: req.query.department,
      arrivalStatus: req.query.arrivalStatus,
      departureStatus: req.query.departureStatus,
      attendanceStatus: req.query.attendanceStatus,
    });
    res.json(dashboard);
  } catch (err) {
    console.error('Error building attendance dashboard:', err);
    res.status(500).json({ error: 'Failed to load attendance dashboard' });
  }
});

// PATCH /api/admin/attendance/records/:recordId (Admin timestamp correction + recalculation + audit log)
app.patch('/api/admin/attendance/records/:recordId', requireAdmin, async (req, res) => {
  try {
    const { checkInAt, checkOutAt, correctionReason } = req.body;
    const updated = await attendanceService.correctAttendanceTimestamp({
      recordId: req.params.recordId,
      checkInAt,
      checkOutAt,
      correctionReason,
      correctedBy: req.user.name || req.user.email || 'Admin',
    });

    await addDocumentAuditLog({
      employeeId: updated.employeeId,
      documentId: updated.id,
      action: 'ATTENDANCE_TIMESTAMP_CORRECTED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Corrected attendance for ${updated.employeeName} (${updated.attendanceDate}) -> Arrival: ${updated.arrivalStatus || 'Pending'}, Departure: ${updated.departureStatus || 'Pending'}, Duration: ${updated.workingDurationLabel || '—'}. Reason: ${updated.correctionReason}`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('attendance_updated', { corrected: true, recordId: updated.id });
    res.json({
      success: true,
      message: 'Attendance timestamp corrected and statuses recalculated.',
      record: updated,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to correct attendance timestamp' });
  }
});

// GET /api/attendance/policy (Employee-safe policy; omits raw office coordinates)
app.get('/api/attendance/policy', authenticateToken, async (req, res) => {
  try {
    const policy = await attendanceService.getEmployeePolicy();
    res.json(policy);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load attendance policy' });
  }
});

// GET /api/employee/attendance/office-qr (Employee-safe public office QR status; NO token/secret exposed)
app.get('/api/employee/attendance/office-qr', authenticateToken, async (req, res) => {
  try {
    const info = await attendanceService.getEmployeePublicQrInfo();
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load office QR status' });
  }
});

// GET /api/employee/attendance/status (Authenticated Employee own status, timings & audit trail)
app.get('/api/employee/attendance/status', authenticateToken, async (req, res) => {
  try {
    const empId = String(req.user.id);
    const settings = await attendanceService.getAttendanceSettings();
    const localNow = attendanceService.getLocalPartsInTimezone(new Date().toISOString(), settings.timezone || 'Asia/Kolkata');
    const todayStr = localNow ? localNow.dateStr : new Date().toISOString().split('T')[0];

    const [rawTodayRecord, verifications, policy, allRecords] = await Promise.all([
      getEmployeeAttendanceForDate(empId, todayStr),
      getAttendanceVerifications({ employeeId: empId, limit: 30 }),
      attendanceService.getEmployeePolicy(),
      getAllAttendanceRecords({ employeeId: empId }),
    ]);

    const todayRecord = rawTodayRecord
      ? attendanceService.enrichAttendanceRecord(rawTodayRecord, settings, null, verifications)
      : null;

    const history = allRecords
      .slice(0, 15)
      .map((r) => attendanceService.enrichAttendanceRecord(r, settings, null, verifications));

    res.json({
      date: todayStr,
      status: todayRecord?.status || 'Not Checked In',
      todayRecord,
      history,
      verifications,
      policy,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch employee attendance status' });
  }
});

// POST /api/employee/attendance/verify (Combined Permanent Office QR + GPS with explicit Check-In / Check-Out tracing)
app.post('/api/employee/attendance/verify', authenticateToken, async (req, res) => {
  try {
    const { latitude, longitude, accuracyMeters, qrToken, actionType, action, eventType } = req.body;
    const requestedAction = actionType || action || eventType || '';
    const result = await attendanceService.verifyAndRecordAttendance({
      user: req.user,
      latitude,
      longitude,
      accuracyMeters,
      qrToken,
      requestedAction,
    });

    const attPayload = {
      employeeId: req.user.id,
      eventType: result.eventType,
      verifiedAt: result.verification.verifiedAt,
    };
    io.to('admins').emit('attendance_updated', attPayload);
    if (req.user.email) io.to(String(req.user.email).trim().toLowerCase()).emit('attendance_updated', attPayload);
    if (req.user.username) io.to(String(req.user.username).trim().toLowerCase()).emit('attendance_updated', attPayload);
    if (req.user.name) io.to(String(req.user.name).trim().toLowerCase()).emit('attendance_updated', attPayload);

    res.json(result);
  } catch (err) {
    const statusCode = err.statusCode || 400;
    io.to('admins').emit('attendance_updated', {
      employeeId: req.user?.id,
      rejected: true,
    });
    res.status(statusCode).json({
      success: false,
      error: err.message || 'Attendance verification failed.',
      verification: err.verification || null,
    });
  }
});

// =============================================================================
// LEAVE MANAGEMENT, NOTIFICATIONS & MONTHLY PERFORMANCE TRACKING ROUTES
// =============================================================================

async function emitEmployeeRealtimeEvent(employeeId, eventName, payload) {
  try {
    io.to('admins').emit(eventName, payload);
    const emp = await findUserById(employeeId);
    if (emp) {
      if (emp.email) io.to(String(emp.email).trim().toLowerCase()).emit(eventName, payload);
      if (emp.username) io.to(String(emp.username).trim().toLowerCase()).emit(eventName, payload);
      if (emp.name) io.to(String(emp.name).trim().toLowerCase()).emit(eventName, payload);
    }
  } catch (_) {}
}

// GET /api/leaves/policy (Authenticated - returns configured policies & holidays)
app.get('/api/leaves/policy', authenticateToken, async (req, res) => {
  try {
    const leaveYear = String(req.query.year || getTodayIstDateString().slice(0, 4));
    const [policies, holidays, mySummary] = await Promise.all([
      getLeavePoliciesExcel(),
      getCompanyHolidaysExcel({ leaveYear }),
      req.user.role === 'admin'
        ? Promise.resolve(null)
        : getEmployeeLeaveSummaryAndRequests({ employeeId: req.user.id, leaveYear }),
    ]);
    res.json({
      leaveYear,
      todayIst: getTodayIstDateString(),
      policies,
      holidays,
      myPolicy: mySummary?.policy || null,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load leave policy settings' });
  }
});

// PUT /api/admin/leaves/policy (Admin only - configure leave entitlement, weights & thresholds)
app.put('/api/admin/leaves/policy', requireAdmin, async (req, res) => {
  try {
    const {
      employeeCategory,
      leaveYear,
      annualEntitlementDays,
      attendanceWeight,
      taskWeight,
      allowRetrospective,
      excellentThreshold,
      goodThreshold,
      averageThreshold,
    } = req.body;

    const updated = await upsertLeavePolicyExcel({
      employeeCategory,
      leaveYear,
      annualEntitlementDays,
      attendanceWeight,
      taskWeight,
      allowRetrospective,
      excellentThreshold,
      goodThreshold,
      averageThreshold,
      updatedBy: req.user.name || req.user.email || 'Admin',
    });

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: 'LEAVE_POLICY_UPDATED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Updated Leave/Performance Policy for ${updated.employeeCategory} (${updated.leaveYear}): Entitlement=${updated.annualEntitlementDays}d, Weights=${updated.attendanceWeight}/${updated.taskWeight}, Retrospective=${updated.allowRetrospective}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.emit('leave_policy_updated', updated);
    res.json({
      success: true,
      message: `Leave policy updated for ${updated.employeeCategory} (${updated.leaveYear}).`,
      policy: updated,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to update leave policy' });
  }
});

// POST /api/admin/leaves/holidays (Admin only - add configured holiday)
app.post('/api/admin/leaves/holidays', requireAdmin, async (req, res) => {
  try {
    const { holidayDate, holidayName } = req.body;
    const holiday = await addCompanyHolidayExcel({
      holidayDate,
      holidayName,
      createdBy: req.user.name || req.user.email || 'Admin',
    });
    res.status(201).json({ success: true, holiday });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to add company holiday' });
  }
});

// DELETE /api/admin/leaves/holidays/:id (Admin only)
app.delete('/api/admin/leaves/holidays/:id', requireAdmin, async (req, res) => {
  try {
    const removed = await deleteCompanyHolidayExcel(req.params.id);
    if (!removed) return res.status(404).json({ error: 'Holiday not found' });
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to delete holiday' });
  }
});

// GET /api/leaves/balance (Authenticated employee's own leave balance)
app.get('/api/leaves/balance', authenticateToken, async (req, res) => {
  try {
    if (req.query.employeeId && req.user.role !== 'admin' && String(req.query.employeeId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Access denied: You can only view your own leave balance.' });
    }
    const targetEmpId = req.user.role === 'admin' && req.query.employeeId ? String(req.query.employeeId) : String(req.user.id);
    const leaveYear = String(req.query.year || getTodayIstDateString().slice(0, 4));
    const summary = await getEmployeeLeaveSummaryAndRequests({ employeeId: targetEmpId, leaveYear });
    res.json(summary.balance);
  } catch (err) {
    res.status(500).json({ error: 'Failed to calculate leave balance' });
  }
});

// GET /api/leaves/my (Authenticated employee's own leave balance, requests, holidays & history)
app.get('/api/leaves/my', authenticateToken, async (req, res) => {
  try {
    if (req.query.employeeId && req.user.role !== 'admin' && String(req.query.employeeId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Access denied: Employees cannot view another employee leave records.' });
    }
    const empId = String(req.user.id);
    const leaveYear = String(req.query.year || getTodayIstDateString().slice(0, 4));
    const [summary, auditLogs, notifications] = await Promise.all([
      getEmployeeLeaveSummaryAndRequests({ employeeId: empId, leaveYear }),
      getLeaveAuditLogsExcel({ employeeId: empId, limit: 100 }),
      getNotificationsExcel({ role: 'user', employeeId: empId, limit: 25 }),
    ]);
    res.json({
      ...summary,
      todayIst: getTodayIstDateString(),
      auditLogs,
      notifications,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load your leave requests' });
  }
});

// POST /api/leaves (Authenticated employee submits leave request using session identity only)
app.post('/api/leaves', authenticateToken, async (req, res) => {
  try {
    const { leaveType, duration, startDate, endDate, reason } = req.body;
    const result = await submitLeaveRequestAtomic({
      employeeId: req.user.id,
      leaveType,
      duration,
      startDate,
      endDate,
      reason,
    });

    await addDocumentAuditLog({
      employeeId: req.user.id,
      documentId: result.request.id,
      action: 'LEAVE_SUBMITTED',
      performedBy: req.user.name || req.user.email || 'Employee',
      performedRole: req.user.role || 'user',
      details: `Submitted ${result.request.leaveType} (${result.request.duration}, ${result.request.totalDays}d) from ${result.request.startDate} to ${result.request.endDate}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    await emitEmployeeRealtimeEvent(req.user.id, 'leave_updated', {
      type: 'SUBMITTED',
      request: result.request,
      balance: result.balance,
    });

    res.status(201).json({
      success: true,
      message: `Leave request ${result.request.id} submitted (${result.request.totalDays} day(s)) and pending approval.`,
      ...result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to submit leave request' });
  }
});

// POST /api/leaves/:id/cancel (Authenticated employee cancels own Pending leave request)
app.post('/api/leaves/:id/cancel', authenticateToken, async (req, res) => {
  try {
    const result = await cancelLeaveRequestAtomic({
      requestId: req.params.id,
      employeeId: req.user.id,
      employeeName: req.user.name || req.user.email,
      comment: req.body?.comment || '',
    });

    await addDocumentAuditLog({
      employeeId: req.user.id,
      documentId: result.request.id,
      action: 'LEAVE_CANCELLED',
      performedBy: req.user.name || 'Employee',
      performedRole: req.user.role || 'user',
      details: `Cancelled Pending leave request ${result.request.id} (${result.request.startDate} to ${result.request.endDate}).`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    await emitEmployeeRealtimeEvent(req.user.id, 'leave_updated', {
      type: 'CANCELLED',
      request: result.request,
      balance: result.balance,
    });

    res.json({
      success: true,
      message: `Leave request ${result.request.id} cancelled and balance reservation released.`,
      ...result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to cancel leave request' });
  }
});

// GET /api/admin/leaves (Admin only - all requests, summary counts & currently on leave)
app.get('/api/admin/leaves', requireAdmin, async (req, res) => {
  try {
    const leaveYear = String(req.query.year || getTodayIstDateString().slice(0, 4));
    const todayIst = getTodayIstDateString();
    const [allRequests, filteredRequests, policies, holidays, auditLogs, users] = await Promise.all([
      getAllLeaveRequestsExcel({}),
      getAllLeaveRequestsExcel({
        status: req.query.status,
        employeeId: req.query.employeeId,
        leaveType: req.query.leaveType,
        startDate: req.query.startDate,
        endDate: req.query.endDate,
        search: req.query.search,
      }),
      getLeavePoliciesExcel(),
      getCompanyHolidaysExcel({ leaveYear }),
      getLeaveAuditLogsExcel({ limit: 150 }),
      getAllUsers(),
    ]);

    const onLeaveTodaySet = new Set(
      allRequests
        .filter((r) => r.status === 'Approved' && r.startDate <= todayIst && r.endDate >= todayIst)
        .map((r) => String(r.employeeId))
    );

    const summary = {
      totalRequests: allRequests.length,
      pendingRequests: allRequests.filter((r) => r.status === 'Pending').length,
      approvedRequests: allRequests.filter((r) => r.status === 'Approved').length,
      rejectedRequests: allRequests.filter((r) => r.status === 'Rejected').length,
      cancelledRequests: allRequests.filter((r) => r.status === 'Cancelled').length,
      employeesCurrentlyOnLeave: onLeaveTodaySet.size,
    };

    res.json({
      todayIst,
      leaveYear,
      summary,
      requests: filteredRequests,
      policies,
      holidays,
      auditLogs,
      employees: users.filter((u) => String(u.role || '').toLowerCase() !== 'admin').map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        department: u.department,
        position: u.position,
      })),
    });
  } catch (err) {
    console.error('Error loading admin leave dashboard:', err);
    res.status(500).json({ error: 'Failed to load admin leave dashboard' });
  }
});

// GET /api/leaves/:id (Admin or owning employee only - request detail + audit history)
app.get('/api/leaves/:id', authenticateToken, async (req, res) => {
  try {
    const details = await getLeaveRequestByIdExcel(req.params.id);
    if (!details) return res.status(404).json({ error: 'Leave request not found.' });

    if (req.user.role !== 'admin' && String(details.request.employeeId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Access denied: You can only view your own leave request details.' });
    }

    const auditLogs = await getLeaveAuditLogsExcel({ leaveRequestId: details.request.id });
    res.json({ ...details, auditLogs });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load leave request details' });
  }
});

// POST /api/admin/leaves/:id/approve (Admin only - atomic balance revalidation & portal notification)
app.post('/api/admin/leaves/:id/approve', requireAdmin, async (req, res) => {
  try {
    const adminComment = req.body?.adminComment || req.body?.comment || '';
    const reviewerName = req.user.name || req.user.email || 'Admin';
    const result = await reviewLeaveRequestAtomic({
      requestId: req.params.id,
      action: 'APPROVE',
      adminId: req.user.id,
      adminName: reviewerName,
      adminComment,
    });

    await addDocumentAuditLog({
      employeeId: result.request.employeeId,
      documentId: result.request.id,
      action: 'LEAVE_APPROVED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Approved leave ${result.request.id} (${result.request.totalDays}d: ${result.request.startDate} to ${result.request.endDate}). Comment: ${result.request.adminComment}`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    await emitEmployeeRealtimeEvent(result.request.employeeId, 'leave_updated', {
      type: 'APPROVED',
      request: result.request,
      balance: result.balance,
    });

    res.json({
      success: true,
      message: `Leave request ${result.request.id} approved (${result.request.totalDays} day(s) deducted).`,
      ...result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to approve leave request' });
  }
});

// POST /api/admin/leaves/:id/reject (Admin only - atomic rejection, balance release & portal notification)
app.post('/api/admin/leaves/:id/reject', requireAdmin, async (req, res) => {
  try {
    const adminComment = req.body?.adminComment || req.body?.comment || req.body?.reason || '';
    const reviewerName = req.user.name || req.user.email || 'Admin';
    const result = await reviewLeaveRequestAtomic({
      requestId: req.params.id,
      action: 'REJECT',
      adminId: req.user.id,
      adminName: reviewerName,
      adminComment,
    });

    await addDocumentAuditLog({
      employeeId: result.request.employeeId,
      documentId: result.request.id,
      action: 'LEAVE_REJECTED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Rejected leave ${result.request.id} (${result.request.totalDays}d). Reason: ${result.request.adminComment}`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    await emitEmployeeRealtimeEvent(result.request.employeeId, 'leave_updated', {
      type: 'REJECTED',
      request: result.request,
      balance: result.balance,
    });

    res.json({
      success: true,
      message: `Leave request ${result.request.id} rejected and reserved balance released.`,
      ...result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to reject leave request' });
  }
});

// GET /api/notifications (Authenticated notifications for current Admin or Employee)
app.get('/api/notifications', authenticateToken, async (req, res) => {
  try {
    const list = await getNotificationsExcel({
      role: req.user.role === 'admin' ? 'admin' : 'user',
      employeeId: req.user.id,
      limit: parseInt(req.query.limit || '40', 10) || 40,
    });
    res.json({
      notifications: list,
      unreadCount: list.filter((n) => !n.isRead).length,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load notifications' });
  }
});

// PATCH /api/notifications/read-all
app.patch('/api/notifications/read-all', authenticateToken, async (req, res) => {
  try {
    const count = await markAllNotificationsReadExcel({
      role: req.user.role === 'admin' ? 'admin' : 'user',
      employeeId: req.user.id,
    });
    res.json({ success: true, markedCount: count });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark notifications read' });
  }
});

// PATCH /api/notifications/:id/read
app.patch('/api/notifications/:id/read', authenticateToken, async (req, res) => {
  try {
    const updated = await markNotificationReadExcel({
      id: req.params.id,
      role: req.user.role === 'admin' ? 'admin' : 'user',
      employeeId: req.user.id,
    });
    if (!updated) return res.status(404).json({ error: 'Notification not found' });
    res.json({ success: true, notification: updated });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to update notification' });
  }
});

// GET /api/performance/my (Authenticated employee's own monthly report + trend; strictly blocks cross-employee queries)
app.get('/api/performance/my', authenticateToken, async (req, res) => {
  try {
    if (req.query.employeeId && req.user.role !== 'admin' && String(req.query.employeeId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Access denied: Employees can only view their own monthly performance report.' });
    }
    const targetId = req.user.role === 'admin' && req.query.employeeId ? String(req.query.employeeId) : String(req.user.id);
    const data = await performanceService.getEmployeeMonthlyPerformance({
      employeeId: targetId,
      month: req.query.month,
      year: req.query.year,
      historyMonths: req.query.historyMonths || 6,
    });
    res.json(data);
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to calculate employee monthly performance' });
  }
});

// GET /api/performance/my/history (Authenticated employee's historical monthly trend)
app.get('/api/performance/my/history', authenticateToken, async (req, res) => {
  try {
    if (req.query.employeeId && req.user.role !== 'admin' && String(req.query.employeeId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Access denied: Cannot access another employee performance history.' });
    }
    const targetId = req.user.role === 'admin' && req.query.employeeId ? String(req.query.employeeId) : String(req.user.id);
    const data = await performanceService.getEmployeeMonthlyPerformance({
      employeeId: targetId,
      month: req.query.month,
      year: req.query.year,
      historyMonths: req.query.months || 6,
    });
    res.json({ employeeId: targetId, trend: data.trend });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to load performance history' });
  }
});

// GET /api/admin/performance (Admin only - monthly summary + table for all employees with filters)
app.get('/api/admin/performance', requireAdmin, async (req, res) => {
  try {
    const data = await performanceService.getAdminMonthlyPerformance({
      month: req.query.month,
      year: req.query.year,
      department: req.query.department,
      employeeId: req.query.employeeId,
      category: req.query.category,
    });
    res.json(data);
  } catch (err) {
    console.error('Error computing admin monthly performance:', err);
    res.status(400).json({ error: err.message || 'Failed to calculate monthly performance dashboard' });
  }
});

// GET /api/admin/performance/employees/:employeeId (Admin only - detailed individual employee report + trend)
app.get('/api/admin/performance/employees/:employeeId', requireAdmin, async (req, res) => {
  try {
    const data = await performanceService.getEmployeeMonthlyPerformance({
      employeeId: req.params.employeeId,
      month: req.query.month,
      year: req.query.year,
      historyMonths: req.query.historyMonths || 6,
    });
    res.json(data);
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message || 'Failed to load employee performance report' });
  }
});

const inFlightEmployeeCreates = new Set();

app.post('/api/admin/employees', async (req, res) => {
  let createLockKey = '';
  try {
    const {
      name,
      username,
      email,
      personalEmail,
      department,
      position,
      joiningDate,
      contactNumber,
      resume,
      employeeCategory,
      personalDetails,
      internDetails,
      previousCompanies,
      professionalReferences,
    } = req.body;

    // 1. Validation of required employee details
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Employee full name is required.' });
    }
    if (!email || !email.trim()) {
      return res.status(400).json({ error: 'Official company email is required.' });
    }
    if (!personalEmail || !personalEmail.trim()) {
      return res.status(400).json({ error: 'Personal email address is required to receive the account activation email.' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const cleanOfficialEmail = email.trim().toLowerCase();
    const cleanPersonalEmail = personalEmail.trim().toLowerCase();

    if (!emailRegex.test(cleanOfficialEmail)) {
      return res.status(400).json({ error: 'Please enter a valid official email address.' });
    }
    if (!emailRegex.test(cleanPersonalEmail)) {
      return res.status(400).json({ error: 'Please enter a valid personal email address.' });
    }

    createLockKey = cleanOfficialEmail;
    if (inFlightEmployeeCreates.has(createLockKey)) {
      return res.status(409).json({
        error: `Account creation for ${cleanOfficialEmail} is already in progress. Please wait before submitting again.`,
      });
    }
    inFlightEmployeeCreates.add(createLockKey);

    const cleanUsername = (username || name.toLowerCase().replace(/[^a-zA-Z0-9]/g, '_')).trim().toLowerCase();

    // 2. Prevent duplicate employee accounts
    const allUsers = await getAllUsers();
    const existingOfficial = allUsers.find((u) => u.email.toLowerCase() === cleanOfficialEmail);
    if (existingOfficial) {
      return res.status(400).json({ error: `An employee account with official email ${cleanOfficialEmail} already exists.` });
    }
    const existingUsername = allUsers.find((u) => u.username.toLowerCase() === cleanUsername);
    if (existingUsername) {
      return res.status(400).json({ error: `The system username @${cleanUsername} is already taken. Please specify a different username.` });
    }

    // 2b. Validate HRD Category payload before creating employee user
    if (employeeCategory || internDetails || previousCompanies || professionalReferences) {
      try {
        hrdProfileService.validateCategoryPayload({
          employeeCategory: employeeCategory || 'EXPERIENCED',
          personalDetails: { ...(personalDetails || {}), contactNumber: contactNumber || personalDetails?.contactNumber },
          internDetails: internDetails || {},
          previousCompanies: previousCompanies || [],
          professionalReferences: professionalReferences || [],
          requireFullCategoryFields: false,
        });
      } catch (catErr) {
        return res.status(400).json({ error: catErr.message });
      }
    }

    // 3. Generate secure, single-use, expiring activation token & token hash
    const rawActivationToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawActivationToken).digest('hex');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(); // 72 hours expiry
    const randomInitialPassword = crypto.randomBytes(24).toString('hex');
    const tokenFp = getTokenFingerprint(tokenHash, { isHashed: true });

    // 4. Create employee record in database
    const createdUser = await registerUser({
      name: name.trim(),
      username: cleanUsername,
      email: cleanOfficialEmail,
      password: randomInitialPassword, // Random placeholder; cannot be used until activated
      role: 'user',
      department: department || 'IT',
      position: position || 'Team Specialist',
      joiningDate: joiningDate || new Date().toISOString().split('T')[0],
      contactNumber: contactNumber || '',
      resume: resume || '',
      personalEmail: cleanPersonalEmail,
      accountStatus: 'Pending Activation',
      mustChangePassword: true,
      tempPasswordExpiresAt: expiresAt,
      activationToken: tokenHash,
      onboardingEmailStatus: 'Processing',
      onboardingEmailSentAt: '',
      brevoMessageId: '',
    });

    console.log(
      `[Activation] Token generated & stored for new employee ${createdUser.id} (${cleanOfficialEmail} -> ${cleanPersonalEmail}), fp=${tokenFp}, expiresAt=${expiresAt}`
    );

    // 5. Initial Audit Log
    await addDocumentAuditLog({
      employeeId: createdUser.id,
      action: 'EMPLOYEE_CREATED',
      performedBy: 'Admin',
      performedRole: 'admin',
      details: `Employee ${name} (${String(employeeCategory || 'EXPERIENCED').toUpperCase()}) created in Pending Activation state. Activation link generated for personal email ${cleanPersonalEmail}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    // 5a. Persist HRD Employee Category Profile (INTERN vs EXPERIENCED)
    try {
      await hrdProfileService.saveEmployeeCategoryProfile({
        employeeId: createdUser.id,
        employeeCategory: employeeCategory || 'EXPERIENCED',
        personalDetails: personalDetails || {},
        internDetails: internDetails || {},
        previousCompanies: previousCompanies || [],
        professionalReferences: professionalReferences || [],
        performedBy: 'Admin',
        ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
        requireFullCategoryFields: false,
      });
    } catch (hrdErr) {
      console.warn('[Onboarding] Non-fatal HRD category persistence notice:', hrdErr.message);
    }

    // 5b. Sync onboarding resume (if uploaded) into HRD employee-documents/EMP-<id>/resume/
    if (resume && String(resume).startsWith('/uploads/')) {
      try {
        const resumeBasename = path.basename(String(resume));
        const resumeDiskPath = path.join(uploadsDir, resumeBasename);
        let resumeBuffer = null;
        if (fs.existsSync(resumeDiskPath)) {
          resumeBuffer = fs.readFileSync(resumeDiskPath);
        } else if (supabaseClientManager.isConfigured()) {
          const client = supabaseClientManager.getClient();
          const { data, error } = client
            ? await client.storage.from(supabaseStorageService.BUCKET_EMPLOYEE_DOCS).download(`_uploads/${resumeBasename}`)
            : { data: null, error: true };
          if (!error && data) {
            resumeBuffer = Buffer.from(await data.arrayBuffer());
          }
        }
        if (resumeBuffer) {
          const ext = path.extname(resumeBasename).toLowerCase();
          const mimeMap = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
          const mimeType = mimeMap[ext] || 'application/octet-stream';
          const originalName = resumeBasename.replace(/^\d+-/, '');
          const uploadRes = await supabaseStorageService.uploadEmployeeDocument({
            buffer: resumeBuffer,
            originalName,
            mimeType,
            employeeId: createdUser.id,
            category: 'Resume',
            documentType: 'Resume / CV',
            visibility: 'Shared_With_Employee',
            description: 'Uploaded during employee onboarding',
            uploadedBy: 'Admin',
          });
          await addEmployeeDocument({
            employeeId: createdUser.id,
            documentName: originalName,
            originalFileName: originalName,
            category: 'Resume',
            documentType: 'Resume / CV',
            description: 'Uploaded during employee onboarding',
            fileType: mimeType,
            fileSize: resumeBuffer.length,
            googleDriveFileId: uploadRes.storagePath || `supa_${Date.now()}`,
            googleDriveFolderId: 'employee-documents',
            cloudStoragePath: uploadRes.storageObjectKey || `employee-documents/${uploadRes.storagePath}`,
            uploadedBy: 'Admin',
            visibility: 'Shared_With_Employee',
            accessPermissions: 'view_download',
          });
        }
      } catch (resumeSyncErr) {
        console.warn('[Onboarding] Resume sync to HRD employee-documents skipped:', resumeSyncErr.message);
      }
    }

    // 6. Record Initial Email Log entry
    await addEmailLog({
      employeeId: createdUser.id,
      recipientEmail: cleanPersonalEmail,
      subject: 'Welcome to AIMV Tech – Activate Your Employee Account',
      provider: 'gmail_smtp',
      status: 'Processing',
    });

    // 7. Dispatch Activation Email via Gmail SMTP (Nodemailer)
    let emailResult = null;
    try {
      const resolvedPortalUrl = resolveFrontendUrl({ req });
      emailResult = await emailService.sendActivationEmailViaGmailSmtp({
        employeeName: createdUser.name,
        employeeId: createdUser.id || `EMP-${cleanUsername}`,
        personalEmail: cleanPersonalEmail,
        officialEmail: createdUser.email,
        username: cleanUsername,
        activationToken: rawActivationToken,
        portalUrl: resolvedPortalUrl,
        req,
      });
    } catch (sendErr) {
      emailResult = {
        success: false,
        status: 'Failed',
        error: emailService.sanitizeError(sendErr),
      };
    }

    // 8. Update database according to Gmail SMTP delivery response
    if (emailResult && emailResult.success) {
      await updateUser(createdUser.id, {
        onboardingEmailStatus: 'Accepted',
        onboardingEmailSentAt: new Date().toISOString(),
        brevoMessageId: emailResult.messageId || '',
      });

      await updateEmailLogStatus({
        recipientEmail: cleanPersonalEmail,
        providerMessageId: emailResult.messageId || '',
        status: 'Accepted',
      });

      await addDocumentAuditLog({
        employeeId: createdUser.id,
        action: 'EMAIL_SENT_GMAIL_SMTP',
        performedBy: 'Gmail SMTP',
        performedRole: 'system',
        details: `Activation email delivered via Gmail SMTP to ${cleanPersonalEmail}. Message ID: ${emailResult.messageId || 'N/A'}.`,
        ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
      });

      io.to('admins').emit('user_modules_updated');

      return res.status(201).json({
        id: createdUser.id,
        name: createdUser.name,
        username: createdUser.username,
        email: createdUser.email,
        personalEmail: createdUser.personalEmail,
        department: createdUser.department,
        position: createdUser.position,
        accountStatus: 'Pending Activation',
        emailStatus: 'Accepted',
        emailProvider: 'gmail_smtp',
        messageId: emailResult.messageId,
        recipientEmail: cleanPersonalEmail,
        message: `Employee ${createdUser.name} created successfully. Account activation email sent via Gmail SMTP to ${cleanPersonalEmail}.`,
      });
    } else {
      // Email delivery failed, but employee record is safely preserved for retry
      const failReason = emailResult?.error || 'Unknown Gmail SMTP delivery error';
      await updateUser(createdUser.id, {
        onboardingEmailStatus: 'Failed',
      });

      await updateEmailLogStatus({
        recipientEmail: cleanPersonalEmail,
        status: 'Failed',
        failureReason: failReason,
      });

      await addDocumentAuditLog({
        employeeId: createdUser.id,
        action: 'EMAIL_DELIVERY_FAILED',
        performedBy: 'Gmail SMTP',
        performedRole: 'system',
        details: `Failed to dispatch activation email via Gmail SMTP to ${cleanPersonalEmail}: ${failReason}`,
        ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
      });

      io.to('admins').emit('user_modules_updated');

      return res.status(201).json({
        id: createdUser.id,
        name: createdUser.name,
        username: createdUser.username,
        email: createdUser.email,
        personalEmail: createdUser.personalEmail,
        department: createdUser.department,
        position: createdUser.position,
        accountStatus: 'Pending Activation',
        emailStatus: 'Failed',
        emailError: failReason,
        recipientEmail: cleanPersonalEmail,
        warning: `Employee record created, but Gmail SMTP activation email could not be sent: ${failReason}. You can retry anytime via 'Resend Mail'.`,
      });
    }
  } catch (err) {
    console.error('Error in employee creation workflow:', err);
    res.status(400).json({ error: err.message || 'Failed to create employee profile' });
  } finally {
    if (createLockKey) {
      inFlightEmployeeCreates.delete(createLockKey);
    }
  }
});

// Prevent duplicate concurrent activation emails per employee when network/SMTP is slow
const inFlightActivationSends = new Set();

// Resend activation email handler

async function handleResendActivation(req, res) {
  const empKey = String(req.params.id || '').trim();

  if (!empKey) {
    return res.status(400).json({
      error: 'Employee ID is required.',
    });
  }

  if (inFlightActivationSends.has(empKey)) {
    return res.status(409).json({
      success: false,
      error: 'An activation email request for this employee is already in progress. Please wait for it to finish before retrying.',
    });
  }

  inFlightActivationSends.add(empKey);

  let user = null;
  let recipient = '';
  let previousToken = '';
  let previousExpiry = '';
  let tokenWasSaved = false;
  let smtpAttemptStarted = false;

  try {
    user = await findUserById(empKey);

    if (!user) {
      return res.status(404).json({
        error: 'Employee record not found.',
      });
    }

    if (user.accountStatus === 'Active') {
      return res.status(400).json({
        error: 'This employee account is already active.',
      });
    }

    if (user.accountStatus === 'Deactivated') {
      return res.status(403).json({
        error: 'This employee account is deactivated.',
      });
    }

    recipient = String(user.personalEmail || user.email || '')
      .trim()
      .toLowerCase();

    if (!recipient) {
      return res.status(400).json({
        error: 'No personal email address registered for this employee.',
      });
    }

    // Preserve the previous activation token and expiry.
    previousToken = user.activationToken || '';
    previousExpiry = user.tempPasswordExpiresAt || '';

    // Generate a new secure activation token.
    const rawActivationToken = crypto.randomBytes(32).toString('hex');

    const tokenHash = crypto
      .createHash('sha256')
      .update(rawActivationToken)
      .digest('hex');

    const tokenFp = getTokenFingerprint(tokenHash, {
      isHashed: true,
    });

    // Activation link expires after 7 days.
    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000
    ).toISOString();

    console.log(
      `[Activation] New token generated for employee ${user.id}, fp=${tokenFp}, expiresAt=${expiresAt}`
    );

    // IMPORTANT:
    // Save the new token BEFORE sending the activation email.
    // This prevents the invalid-token race condition.
    await updateUser(user.id, {
      activationToken: tokenHash,
      tempPasswordExpiresAt: expiresAt,
      onboardingEmailStatus: 'Processing',
    });

    tokenWasSaved = true;

    await addEmailLog({
      employeeId: user.id,
      recipientEmail: recipient,
      subject: 'Welcome to AIMV Tech – Activate Your Employee Account',
      provider: 'gmail_smtp',
      status: 'Processing',
    });

    // Resolve the correct frontend URL.
    const resolvedPortalUrl = resolveFrontendUrl({ req });

    // Send activation email through Gmail SMTP.
    smtpAttemptStarted = true;

    let emailResult;

    try {
      emailResult = await emailService.sendActivationEmailViaGmailSmtp({
        employeeName: user.name,
        employeeId: user.id || `EMP-${user.username}`,
        personalEmail: recipient,
        officialEmail: user.email,
        username: user.username,
        activationToken: rawActivationToken,
        portalUrl: resolvedPortalUrl,
        req,
      });
    } catch (sendErr) {
      emailResult = {
        success: false,
        status: 'Failed',
        error: emailService.sanitizeError(sendErr),
        isConnectionTimeout: false,
      };
    }

    // Handle SMTP failure.
    if (!emailResult || !emailResult.success) {
      const failReason =
        emailResult?.error ||
        'Failed to send activation email through Gmail SMTP.';

      // If SMTP timed out, Gmail may have accepted the email
      // even though our application did not receive confirmation.
      // Keep the new token valid to avoid sending an unusable link.
      if (emailResult?.isConnectionTimeout) {
        await updateUser(user.id, {
          onboardingEmailStatus: 'Failed - Delivery Unconfirmed',
        });
      } else {
        // For a confirmed failure, restore the previous token.
        await updateUser(user.id, {
          activationToken: previousToken,
          tempPasswordExpiresAt: previousExpiry,
          onboardingEmailStatus: 'Failed',
        });

        tokenWasSaved = false;
      }

      console.warn(
        `[Activation] Gmail SMTP failed for employee ${user.id}: ${failReason}`
      );

      await updateEmailLogStatus({
        recipientEmail: recipient,
        status: 'Failed',
        failureReason: failReason,
      });

      await addDocumentAuditLog({
        employeeId: user.id,
        action: 'EMAIL_DELIVERY_FAILED',
        performedBy: 'Gmail SMTP',
        performedRole: 'system',
        details: `Activation email failed or delivery could not be confirmed for ${recipient}: ${failReason}`,
        ipAddress:
          req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
      });

      io.to('admins').emit('user_modules_updated');

      return res.status(
        emailResult?.isConnectionTimeout ? 504 : 400
      ).json({
        success: false,
        emailStatus: 'Failed',
        error: failReason,
      });
    }

    // Email accepted by Gmail SMTP.
    // The activation token is already saved, so do not overwrite it.
    await updateUser(user.id, {
      onboardingEmailStatus: 'Accepted',
      onboardingEmailSentAt: new Date().toISOString(),
      brevoMessageId: emailResult.messageId || '',
    });

    console.log(
      `[Activation] Email accepted by Gmail SMTP for employee ${user.id}. Token fp=${tokenFp}`
    );

    await updateEmailLogStatus({
      recipientEmail: recipient,
      providerMessageId: emailResult.messageId || '',
      status: 'Accepted',
    });

    await addDocumentAuditLog({
      employeeId: user.id,
      action: 'EMAIL_RESENT_GMAIL_SMTP',
      performedBy: 'Admin',
      performedRole: 'admin',
      details: `Activation email accepted by Gmail SMTP for ${recipient}. Message ID: ${emailResult.messageId || 'N/A'}.`,
      ipAddress:
        req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('user_modules_updated');

    return res.json({
      success: true,
      emailStatus: 'Accepted',
      emailProvider: 'gmail_smtp',
      messageId: emailResult.messageId || null,
      recipientEmail: recipient,
      message: `Activation email accepted by Gmail SMTP for ${recipient}.`,
    });

  } catch (err) {
    const safeErr = emailService.sanitizeError(err);

    console.error(
      '[Activation] Error resending activation email:',
      safeErr
    );

    // Restore the old token only if SMTP was never attempted.
    // After SMTP starts, delivery may be ambiguous.
    if (user?.id && tokenWasSaved && !smtpAttemptStarted) {
      await updateUser(user.id, {
        activationToken: previousToken,
        tempPasswordExpiresAt: previousExpiry,
        onboardingEmailStatus: 'Failed',
      }).catch(() => null);
    } else if (user?.id && tokenWasSaved) {
      await updateUser(user.id, {
        onboardingEmailStatus: 'Failed - Delivery Unconfirmed',
      }).catch(() => null);
    } else if (user?.id) {
      await updateUser(user.id, {
        onboardingEmailStatus: 'Failed',
      }).catch(() => null);
    }

    if (recipient) {
      await updateEmailLogStatus({
        recipientEmail: recipient,
        status: 'Failed',
        failureReason: safeErr,
      }).catch(() => null);
    }

    if (user?.id) {
      io.to('admins').emit('user_modules_updated');
    }

    return res.status(500).json({
      success: false,
      error: safeErr || 'Failed to resend activation email.',
    });

  } finally {
    inFlightActivationSends.delete(empKey);
  }
}


app.post('/api/admin/employees/:id/resend-activation', handleResendActivation);
app.post('/api/admin/employees/:id/resend-credentials', handleResendActivation);

// GET /api/admin/employees/:id/email-logs
app.get('/api/admin/employees/:id/email-logs', async (req, res) => {
  try {
    const logs = await getEmailLogs({ employeeId: req.params.id });
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch email logs' });
  }
});

// GET /api/smtp/status (and legacy alias /api/brevo/status without exposing credentials)
app.get(['/api/smtp/status', '/api/email/status', '/api/brevo/status'], async (req, res) => {
  try {
    const diagnostics = await emailService.getDiagnostics();
    res.json(diagnostics);
  } catch (err) {
    res.status(500).json({ error: emailService.sanitizeError(err) });
  }
});

// POST /api/webhooks/brevo (legacy webhook endpoint kept passive after migration to Gmail SMTP)
app.post('/api/webhooks/brevo', async (req, res) => {
  try {
    const configuredSecret = (process.env.BREVO_WEBHOOK_SECRET || '').trim();
    const receivedToken = req.headers['x-brevo-token'] || req.headers['x-webhook-token'] || req.query?.token;
    if (configuredSecret && receivedToken !== configuredSecret) {
      return res.status(401).json({ error: 'Unauthorized webhook request.' });
    }

    const payload = req.body;
    if (!payload) {
      return res.status(400).json({ error: 'Empty webhook payload' });
    }

    // Brevo may send a single event object or an array of event objects
    const events = Array.isArray(payload) ? payload : [payload];
    console.log(`[Brevo Webhook] Received ${events.length} event(s)`);

    const allUsers = await getAllUsers();
    let processedCount = 0;

    for (const evt of events) {
      const eventType = (evt.event || '').toLowerCase();
      const recipientEmail = (evt.email || '').trim().toLowerCase();
      const messageId = evt['message-id'] || evt.messageId || null;

      if (!eventType || !recipientEmail) continue;

      // Map Brevo event types
      let mappedStatus = null;
      if (eventType === 'delivered') mappedStatus = 'Delivered';
      else if (eventType === 'soft_bounce' || eventType === 'hard_bounce') mappedStatus = 'Bounced';
      else if (eventType === 'blocked') mappedStatus = 'Blocked';
      else if (eventType === 'deferred') mappedStatus = 'Deferred';
      else if (eventType === 'spam' || eventType === 'complaint') mappedStatus = 'Complained';
      else if (eventType === 'request' || eventType === 'sent') mappedStatus = 'Accepted';

      if (!mappedStatus) {
        console.log(`[Brevo Webhook] Skipping unhandled event type: ${eventType}`);
        continue;
      }

      // Find corresponding employee
      const matchedUser = allUsers.find(
        (u) =>
          String(u.personalEmail || '').trim().toLowerCase() === recipientEmail ||
          String(u.email || '').trim().toLowerCase() === recipientEmail ||
          (messageId && u.brevoMessageId === messageId)
      );

      if (matchedUser) {
        await updateUser(matchedUser.id, {
          onboardingEmailStatus: mappedStatus,
          onboardingEmailSentAt: mappedStatus === 'Delivered' ? new Date().toISOString() : undefined,
        });

        await updateEmailLogStatus({
          recipientEmail,
          providerMessageId: messageId,
          status: mappedStatus,
          failureReason: evt.reason || '',
        });

        await addDocumentAuditLog({
          employeeId: matchedUser.id,
          action: `EMAIL_WEBHOOK_${mappedStatus.toUpperCase()}`,
          performedBy: 'Brevo Webhook',
          performedRole: 'system',
          details: `Brevo event "${eventType}" recorded for ${recipientEmail}. Status updated to: ${mappedStatus}. Message ID: ${messageId || 'N/A'}.`,
          ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
        });

        console.log(`[Brevo Webhook] Updated employee ${matchedUser.id} (${recipientEmail}) to status ${mappedStatus}`);
        processedCount++;
      } else {
        console.log(`[Brevo Webhook] No matching employee found for email ${recipientEmail}`);
      }
    }

    if (processedCount > 0) {
      io.to('admins').emit('user_modules_updated');
    }

    res.status(200).json({ received: true, processedEvents: processedCount });
  } catch (err) {
    console.error('[Brevo Webhook] Exception processing event:', err);
    res.status(500).json({ error: 'Failed to process webhook event: ' + err.message });
  }
});

// GET /api/resend/status
app.get('/api/resend/status', async (req, res) => {
  try {
    const diagnostics = await emailService.getDiagnostics();
    res.json(diagnostics);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/webhooks/resend
app.post('/api/webhooks/resend', async (req, res) => {
  try {
    const event = req.body;
    if (!event || !event.type) {
      return res.status(400).json({ error: 'Invalid webhook payload: missing event type' });
    }

    console.log(`[Resend Webhook] Received event: ${event.type}`, JSON.stringify(event.data || {}));

    const eventType = event.type;
    const eventData = event.data || {};
    const emailId = eventData.email_id;
    const recipients = Array.isArray(eventData.to) ? eventData.to : [eventData.to].filter(Boolean);

    let mappedStatus = null;
    if (eventType === 'email.delivered') mappedStatus = 'Delivered';
    else if (eventType === 'email.bounced') mappedStatus = 'Bounced';
    else if (eventType === 'email.failed') mappedStatus = 'Failed';
    else if (eventType === 'email.complained') mappedStatus = 'Complained';
    else if (eventType === 'email.sent') mappedStatus = 'Accepted';

    if (mappedStatus && recipients.length > 0) {
      const allUsers = await getAllUsers();
      for (const recipient of recipients) {
        const cleanRecipient = String(recipient).trim().toLowerCase();
        const matchedUser = allUsers.find(
          (u) =>
            String(u.personalEmail || '').trim().toLowerCase() === cleanRecipient ||
            String(u.email || '').trim().toLowerCase() === cleanRecipient
        );

        if (matchedUser) {
          await updateUser(matchedUser.id, {
            onboardingEmailStatus: mappedStatus,
            onboardingEmailSentAt: new Date().toISOString(),
          });

          await addDocumentAuditLog({
            employeeId: matchedUser.id,
            action: `EMAIL_WEBHOOK_${mappedStatus.toUpperCase()}`,
            performedBy: 'Resend Webhook',
            performedRole: 'system',
            details: `Resend event ${eventType} for ${cleanRecipient}. Email ID: ${emailId || 'N/A'}. Delivery status: ${mappedStatus}.`,
            ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
          });

          console.log(`[Resend Webhook] Updated user ${matchedUser.id} (${cleanRecipient}) to status ${mappedStatus}`);
        }
      }

      io.to('admins').emit('user_modules_updated');
    }

    res.status(200).json({ received: true, event: eventType, status: mappedStatus });
  } catch (err) {
    console.error('[Resend Webhook] Error processing event:', err);
    res.status(500).json({ error: 'Failed to process webhook event: ' + err.message });
  }
});

app.patch('/api/admin/employees/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (!['Active', 'Deactivated'].includes(status)) {
      return res.status(400).json({ error: 'Status must be either "Active" or "Deactivated".' });
    }

    const employee = await findUserById(id);
    if (!employee) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    await updateUser(id, { accountStatus: status });

    await addDocumentAuditLog({
      employeeId: id,
      action: 'STATUS_CHANGED',
      performedBy: 'Admin',
      performedRole: 'admin',
      details: `Account status updated from ${employee.accountStatus} to ${status}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('user_modules_updated');

    res.json({
      success: true,
      message: `Employee account status set to ${status}.`,
      accountStatus: status,
    });
  } catch (err) {
    console.error('Error updating status:', err);
    res.status(500).json({ error: err.message || 'Failed to update employee status' });
  }
});

// DELETE /api/admin/employees/:id (Admin only - permanently remove employee & linked records)
app.delete('/api/admin/employees/:id', requireAdmin, async (req, res) => {
  try {
    const cleanId = String(req.params.id || '').trim();
    if (!cleanId) {
      return res.status(400).json({ error: 'Employee ID is required.' });
    }
    if (String(req.user?.id || '') === cleanId) {
      return res.status(400).json({ error: 'You cannot delete your own active administrator account.' });
    }

    const removal = await deleteUserAndRelatedRecords(cleanId);
    if (!removal) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    const { deletedUser, deletedDocuments } = removal;

    // Best-effort cleanup of stored employee documents from Supabase / local fallback
    for (const doc of deletedDocuments) {
      await supabaseStorageService.deleteEmployeeDocument(doc).catch(() => null);
    }

    // Best-effort cleanup in Supabase PostgreSQL tables if configured
    const client = supabaseClientManager.getClient();
    if (client) {
      for (const [table, col] of [
        ['attendance_verifications', 'employee_id'],
        ['attendance_records', 'employee_id'],
        ['professional_references', 'employee_id'],
        ['previous_employment', 'employee_id'],
        ['intern_details', 'employee_id'],
        ['employee_profiles', 'employee_id'],
        ['employee_documents', 'employee_id'],
        ['users', 'id'],
      ]) {
        try {
          await client.from(table).delete().eq(col, cleanId);
        } catch (_) { }
      }
    }

    await addDocumentAuditLog({
      employeeId: cleanId,
      action: 'EMPLOYEE_DELETED',
      performedBy: req.user.name || req.user.email || 'Admin',
      performedRole: 'admin',
      details: `Permanently deleted employee "${deletedUser.name}" (${deletedUser.email || deletedUser.username || cleanId}) from ${deletedUser.department || 'Unassigned'} department along with ${deletedDocuments.length} linked document(s).`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('user_modules_updated');
    io.to('admins').emit('departments_updated');
    io.to('admins').emit('attendance_updated', { employeeDeleted: cleanId });

    res.json({
      success: true,
      message: `Employee "${deletedUser.name}" has been deleted.`,
      deletedEmployeeId: cleanId,
    });
  } catch (err) {
    console.error('Error deleting employee:', err);
    const statusCode = /cannot be deleted/i.test(err.message || '') ? 403 : 500;
    res.status(statusCode).json({ error: err.message || 'Failed to delete employee' });
  }
});

app.get('/api/admin/employees/:id/audit-logs', async (req, res) => {
  try {
    const { id } = req.params;
    const logs = await getDocumentAuditLogs({ employeeId: id, limit: 100 });
    res.json(logs);
  } catch (err) {
    console.error('Error fetching audit logs:', err);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// --- TASK ROUTES ---

app.get('/api/tasks', async (req, res) => {
  try {
    const { role, email } = req.query;
    const allTasks = await getAllTasks();

    if (role === 'admin') {
      return res.json(allTasks);
    }

    if (!email) {
      return res.status(400).json({ error: 'User email or identifier is required' });
    }

    const user = await findUserByNameOrEmail(email);
    const targetEmail = String(email).trim().toLowerCase();
    const targetName = user?.name ? user.name.trim().toLowerCase() : '';
    const targetUsername = user?.username ? user.username.trim().toLowerCase() : '';

    const userTasks = allTasks.filter((t) => {
      const assigned = (t.assignedTo || '').trim().toLowerCase();
      const assignedEmail = (t.assignedToEmail || '').trim().toLowerCase();
      return (
        assigned === targetEmail ||
        assignedEmail === targetEmail ||
        (targetName && assigned === targetName) ||
        (targetUsername && assigned === targetUsername)
      );
    });
    res.json(userTasks);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load tasks from Excel' });
  }
});

app.post('/api/tasks', async (req, res) => {
  try {
    const { assignedTo, title, description, deadline, adminAttachment, department } = req.body;
    if (!assignedTo || !title) {
      return res.status(400).json({ error: 'Assigned user and title are required' });
    }

    const newTask = await addTask({
      assignedTo,
      title,
      description,
      deadline,
      adminAttachment: adminAttachment || '',
      department: department && department !== 'All' ? department : '',
    });

    // Look up user to broadcast to their rooms
    const user = await findUserByNameOrEmail(assignedTo);
    if (user) {
      if (user.email) io.to(user.email).emit('task_assigned', newTask);
      if (user.username) io.to(user.username).emit('task_assigned', newTask);
      if (user.name) io.to(user.name.toLowerCase()).emit('task_assigned', newTask);
    }
    io.to(newTask.assignedTo.toLowerCase()).emit('task_assigned', newTask);
    io.to('admins').emit('task_assigned', newTask);
    io.to('admins').emit('user_modules_updated');

    res.status(201).json(newTask);
  } catch (err) {
    res.status(500).json({ error: 'Failed to save task to Excel' });
  }
});

// ===================================================================
// ATTACHMENT MANAGEMENT ENDPOINTS (GOOGLE DRIVE & EXCEL WORKBOOK)
// ===================================================================

// Resolves the canonical Department row for any task (or explicit code/name)
async function resolveDepartmentForTask(task, explicitDept = '') {
  const allDepts = await getAllDepartments({ includeArchived: true });
  let targetDeptStr = String(explicitDept || task?.department || '').trim();

  let assigneeUser = null;
  if (task) {
    const lookupKey = task.assignedToEmail || task.assignedTo;
    if (lookupKey) {
      assigneeUser = await findUserByNameOrEmail(lookupKey);
    }
    if (!targetDeptStr && assigneeUser?.department) {
      targetDeptStr = assigneeUser.department;
    }
  }
  if (!targetDeptStr) targetDeptStr = 'IT';

  const lower = targetDeptStr.toLowerCase();
  const matched =
    allDepts.find((d) => d.code.toLowerCase() === lower || d.name.toLowerCase() === lower || d.id.toLowerCase() === lower) ||
    allDepts.find((d) => d.code.toUpperCase() === 'IT') ||
    allDepts[0] ||
    { id: `dept-${lower}`, code: targetDeptStr, name: targetDeptStr };

  return { dept: matched, assigneeUser };
}

// Mirrors a task attachment cleanly under department-documents/<DEPT_CODE>/task-documents/
async function syncTaskAttachmentToDepartment({
  buffer,
  originalName,
  mimeType,
  task,
  explicitDept = '',
  uploadedBy = 'Admin',
  uploadedRole = 'admin',
  description = '',
}) {
  if (!task || !buffer) return null;
  try {
    const { dept, assigneeUser } = await resolveDepartmentForTask(task, explicitDept);
    const deptUpload = await supabaseStorageService.uploadDepartmentDocument({
      buffer,
      originalName,
      mimeType,
      departmentId: dept.id,
      departmentCode: dept.code,
      departmentName: dept.name,
      category: 'Task Document',
      documentScope: 'task-documents',
      taskId: task.id,
      taskTitle: task.title || '',
      employeeId: assigneeUser?.id ? String(assigneeUser.id) : '',
      uploadedRole,
      description: description || `Task deliverable / attachment for "${task.title || task.id}"`,
      uploadedBy,
    });

    const deptDocRecord = await addDepartmentDocument({
      departmentId: dept.id,
      departmentCode: dept.code,
      departmentName: dept.name,
      documentName: originalName,
      originalFileName: originalName,
      category: 'Task Document',
      documentScope: 'task-documents',
      taskId: task.id,
      taskTitle: task.title || '',
      employeeId: assigneeUser?.id ? String(assigneeUser.id) : '',
      uploadedRole,
      bucketName: deptUpload.bucket || 'department-documents',
      storagePath: deptUpload.storagePath,
      fileType: mimeType,
      fileSize: buffer.length,
      description: description || `Task attachment (${uploadedRole === 'admin' ? 'Admin Brief' : 'Employee Submission'})`,
      uploadedBy,
    });

    io.to('admins').emit('departments_updated');
    return deptDocRecord;
  } catch (err) {
    console.warn('[DepartmentTaskSync] Non-fatal warning syncing task attachment:', err.message);
    return null;
  }
}

app.post('/api/attachments/upload', (req, res) => {
  uploadAttachment.single('file')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File size exceeds maximum permitted limit of 10 MB.' });
      }
      return res.status(400).json({ error: err.message || 'File upload validation failed' });
    }

    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file was provided in the upload request' });
      }

      const { taskId, uploadDirection, uploadedBy, uploadedRole, description } = req.body;

      if (!taskId) {
        return res.status(400).json({ error: 'Task ID is required for attachment association' });
      }

      const direction = uploadDirection === 'Admin_to_User' ? 'Admin_to_User' : 'User_to_Admin';
      const role = uploadedRole === 'admin' ? 'admin' : 'user';

      // 1. Server-side Task Existence and Authorization Verification
      const allTasks = await getAllTasks();
      const task = allTasks.find((t) => String(t.id).trim() === String(taskId).trim());

      if (!task) {
        return res.status(404).json({ error: `Task with ID ${taskId} does not exist.` });
      }

      // 2. Role & Access Authorization Checks
      if (role === 'user') {
        const uEmail = String(uploadedBy || '').trim().toLowerCase();
        const assignedTarget = String(task.assignedTo || '').trim().toLowerCase();
        const assignedEmailTarget = String(task.assignedToEmail || '').trim().toLowerCase();

        // Verify that the task is assigned to this user
        if (uEmail !== assignedTarget && uEmail !== assignedEmailTarget) {
          const userObj = await findUserByNameOrEmail(uEmail);
          const userName = userObj?.name?.trim().toLowerCase();
          const userHandle = userObj?.username?.trim().toLowerCase();

          if (userName !== assignedTarget && userHandle !== assignedTarget) {
            return res.status(403).json({
              error: 'Access denied: You are only authorized to upload attachments for tasks assigned to you.',
            });
          }
        }
      }

      // 3. Upload File to Supabase Storage (Bucket: communication-attachments)
      let supaResult;
      try {
        supaResult = await supabaseStorageService.uploadCommunicationAttachment({
          buffer: req.file.buffer,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          taskId: String(taskId).trim(),
          employeeId: task.assignedTo || null,
          uploadDirection: direction,
          uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
          uploadedRole: role,
          description: description || '',
        });
      } catch (storageErr) {
        console.error('Supabase Attachment Upload Error:', storageErr);
        return res.status(502).json({
          error: 'Failed to upload document to cloud storage: ' + (storageErr.message || 'Storage error'),
        });
      }

      // 4. Secondary Mirror to Google Drive (if configured)
      let driveResult = null;
      if (googleDriveService.isConfigured()) {
        try {
          driveResult = await googleDriveService.uploadFile({
            buffer: req.file.buffer,
            originalName: req.file.originalname,
            mimeType: req.file.mimetype,
            uploadDirection: direction,
            taskId: String(taskId).trim(),
            description: description || '',
            uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
            uploadedRole: role,
          });
        } catch (_) { }
      }

      // 5. Record Metadata in Excel Attachments Worksheet
      let record;
      try {
        record = await addAttachmentRecord({
          taskId: String(taskId).trim(),
          fileName: supaResult.fileName,
          originalFileName: req.file.originalname,
          fileType: supaResult.fileType || req.file.mimetype,
          fileSize: supaResult.fileSize || req.file.size,
          uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
          uploadedRole: role,
          uploadDirection: direction,
          googleDriveFileId: driveResult?.googleDriveFileId || `supa_${Date.now()}`,
          googleDriveFolderId: driveResult?.googleDriveFolderId || 'communication-attachments',
          cloudStoragePath: supaResult.storageObjectKey,
          storagePath: supaResult.storagePath,
          bucketName: 'communication-attachments',
          description: description || '',
        });
      } catch (excelErr) {
        console.error('Excel metadata write error:', excelErr);
        return res.status(500).json({ error: 'Failed to record attachment metadata in Excel workbook' });
      }

      // 5b. Organize task attachment cleanly under respective department (`department-documents/<DEPT>/task-documents/`)
      const deptDocSync = await syncTaskAttachmentToDepartment({
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        task,
        explicitDept: req.body.department || '',
        uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
        uploadedRole: role,
        description: description || '',
      });

      // 6. Emit Real-Time Socket.io Updates
      io.to('admins').emit('attachment_uploaded', record);
      io.to('admins').emit('user_modules_updated');

      const assignedRoom = String(task.assignedTo).trim().toLowerCase();
      io.to(assignedRoom).emit('attachment_uploaded', record);
      if (task.assignedToEmail) {
        io.to(task.assignedToEmail.trim().toLowerCase()).emit('attachment_uploaded', record);
      }

      res.status(201).json({ ...record, departmentDocument: deptDocSync });
    } catch (err) {
      console.error('Attachment upload handler error:', err);
      res.status(500).json({ error: 'Server error processing file attachment: ' + err.message });
    }
  });
});

// POST /api/attachments/upload-multiple
app.post('/api/attachments/upload-multiple', (req, res) => {
  uploadAttachment.array('files', 10)(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'One or more files exceed the maximum permitted limit of 10 MB.' });
      }
      return res.status(400).json({ error: err.message || 'File upload validation failed' });
    }

    try {
      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ error: 'No files were provided in the upload request' });
      }

      const { taskId, uploadDirection, uploadedBy, uploadedRole, description, employeeId } = req.body;
      const direction = uploadDirection === 'Admin_to_User' ? 'Admin_to_User' : 'User_to_Admin';
      const role = uploadedRole === 'admin' ? 'admin' : 'user';

      let task = null;
      if (taskId && taskId !== 'general') {
        const allTasks = await getAllTasks();
        task = allTasks.find((t) => String(t.id).trim() === String(taskId).trim());
      }

      const uploadedRecords = [];

      for (const file of req.files) {
        let supaResult;
        try {
          supaResult = await supabaseStorageService.uploadCommunicationAttachment({
            buffer: file.buffer,
            originalName: file.originalname,
            mimeType: file.mimetype,
            taskId: taskId || 'general',
            employeeId: employeeId || (task ? task.assignedTo : null),
            uploadDirection: direction,
            uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
            uploadedRole: role,
            description: description || '',
          });
        } catch (storageErr) {
          console.error('Supabase multi-attachment upload error:', storageErr);
          continue;
        }

        try {
          const record = await addAttachmentRecord({
            taskId: String(taskId || 'general').trim(),
            fileName: supaResult.fileName,
            originalFileName: file.originalname,
            fileType: supaResult.fileType || file.mimetype,
            fileSize: supaResult.fileSize || file.size,
            uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
            uploadedRole: role,
            uploadDirection: direction,
            googleDriveFileId: `supa_${Date.now()}`,
            googleDriveFolderId: 'communication-attachments',
            cloudStoragePath: supaResult.storageObjectKey,
            storagePath: supaResult.storagePath,
            bucketName: 'communication-attachments',
            description: description || '',
          });

          uploadedRecords.push(record);

          if (task) {
            await syncTaskAttachmentToDepartment({
              buffer: file.buffer,
              originalName: file.originalname,
              mimeType: file.mimetype,
              task,
              explicitDept: req.body.department || '',
              uploadedBy: uploadedBy || (role === 'admin' ? 'Administrator' : 'Team Member'),
              uploadedRole: role,
              description: description || '',
            });
          }

          io.to('admins').emit('attachment_uploaded', record);
          if (task && task.assignedTo) {
            io.to(String(task.assignedTo).trim().toLowerCase()).emit('attachment_uploaded', record);
          }
        } catch (recErr) {
          console.error('Error adding attachment record:', recErr);
        }
      }

      // If attached to a task and proof was empty, set download link to the first uploaded file
      if (task && !task.proofAttachment && uploadedRecords.length > 0) {
        const firstAttId = uploadedRecords[0].id || uploadedRecords[0].attachmentId;
        const dlUrl = `/api/attachments/download/${firstAttId}`;
        await updateTask(task.id, { proofAttachment: dlUrl });
      }

      io.to('admins').emit('user_modules_updated');

      res.status(201).json({
        success: true,
        count: uploadedRecords.length,
        attachments: uploadedRecords,
        message: `Successfully uploaded ${uploadedRecords.length} attachment(s) to Admin.`,
      });
    } catch (err) {
      console.error('Multi-upload handler error:', err);
      res.status(500).json({ error: 'Server error processing file attachments: ' + err.message });
    }
  });
});

app.get('/api/attachments', async (req, res) => {
  try {
    const { role, email } = req.query;
    const allAttachments = await getAllAttachments();

    if (role === 'admin') {
      return res.json(
        allAttachments.map((att) => ({
          ...att,
          id: att.attachmentId || att.id,
          createdAt: att.uploadedDate || att.createdAt,
        }))
      );
    }

    if (!email) {
      return res.status(400).json({ error: 'User email is required' });
    }

    const allTasks = await getAllTasks();
    const user = await findUserByNameOrEmail(email);
    const targetEmail = String(email).trim().toLowerCase();
    const targetName = user?.name ? user.name.trim().toLowerCase() : '';
    const targetUsername = user?.username ? user.username.trim().toLowerCase() : '';

    const userTaskMap = new Map();
    allTasks.forEach((t) => {
      const assigned = (t.assignedTo || '').trim().toLowerCase();
      const assignedEmail = (t.assignedToEmail || '').trim().toLowerCase();
      if (
        assigned === targetEmail ||
        assignedEmail === targetEmail ||
        (targetName && assigned === targetName) ||
        (targetUsername && assigned === targetUsername)
      ) {
        userTaskMap.set(String(t.id).trim(), t);
      }
    });

    const userAttachments = allAttachments
      .filter((att) => {
        const attTaskId = String(att.taskId).trim();
        const attUploader = String(att.uploadedBy).trim().toLowerCase();
        return (
          userTaskMap.has(attTaskId) ||
          attUploader === targetEmail ||
          (targetName && attUploader === targetName) ||
          (targetUsername && attUploader === targetUsername)
        );
      })
      .map((att) => {
        const parentTask = userTaskMap.get(String(att.taskId).trim());
        return {
          ...att,
          id: att.attachmentId || att.id,
          createdAt: att.uploadedDate || att.createdAt,
          taskTitle: parentTask?.title || (att.taskId === 'general' ? 'General Communication' : ''),
        };
      });

    res.json(userAttachments);
  } catch (err) {
    console.error('Error fetching user attachments:', err);
    res.status(500).json({ error: 'Failed to retrieve attachments' });
  }
});

app.get('/api/attachments/:taskId', async (req, res) => {
  try {
    const { taskId } = req.params;
    const { role, email } = req.query;

    if (!taskId) {
      return res.status(400).json({ error: 'Task ID is required' });
    }

    const allTasks = await getAllTasks();
    const task = allTasks.find((t) => String(t.id).trim() === String(taskId).trim());

    if (!task) {
      return res.status(404).json({ error: `Task ${taskId} not found` });
    }

    // Role-based task access verification
    if (role === 'user' && email) {
      const uEmail = String(email).trim().toLowerCase();
      const assignedTarget = String(task.assignedTo || '').trim().toLowerCase();
      const assignedEmailTarget = String(task.assignedToEmail || '').trim().toLowerCase();

      if (uEmail !== assignedTarget && uEmail !== assignedEmailTarget) {
        const userObj = await findUserByNameOrEmail(uEmail);
        const userName = userObj?.name?.trim().toLowerCase();
        const userHandle = userObj?.username?.trim().toLowerCase();

        if (userName !== assignedTarget && userHandle !== assignedTarget) {
          return res.status(403).json({ error: 'Access denied: You are not authorized to view attachments for this task.' });
        }
      }
    }

    const attachments = await getAttachmentsByTaskId(taskId);
    res.json(attachments);
  } catch (err) {
    console.error('Error fetching attachments:', err);
    res.status(500).json({ error: 'Failed to retrieve attachments from Excel' });
  }
});

app.get('/api/attachments/download/:attachmentId', async (req, res) => {
  try {
    const { attachmentId } = req.params;
    const { role, email } = req.query;

    if (!attachmentId) {
      return res.status(400).json({ error: 'Attachment ID is required' });
    }

    const attachment = await getAttachmentById(attachmentId);
    if (!attachment) {
      return res.status(404).json({ error: 'Attachment record not found' });
    }

    // Authorization verification
    const allTasks = await getAllTasks();
    const task = allTasks.find((t) => String(t.id).trim() === String(attachment.taskId).trim());

    if (role === 'user' && email && task) {
      const uEmail = String(email).trim().toLowerCase();
      const assignedTarget = String(task.assignedTo || '').trim().toLowerCase();
      const assignedEmailTarget = String(task.assignedToEmail || '').trim().toLowerCase();

      if (uEmail !== assignedTarget && uEmail !== assignedEmailTarget) {
        const userObj = await findUserByNameOrEmail(uEmail);
        const userName = userObj?.name?.trim().toLowerCase();
        const userHandle = userObj?.username?.trim().toLowerCase();

        if (userName !== assignedTarget && userHandle !== assignedTarget) {
          return res.status(403).json({ error: 'Access denied: You do not have permission to download this file.' });
        }
      }
    }

    let streamObj = null;

    // 1. Try Supabase Storage (Bucket: communication-attachments)
    try {
      const storagePath = attachment.storagePath || attachment.cloudStoragePath || attachment.fileName;
      streamObj = await supabaseStorageService.getDocumentStream(
        'communication-attachments',
        storagePath,
        attachment.originalFileName || attachment.fileName
      );
    } catch (_) { }

    // 2. Fallback to Google Drive if not in Supabase Storage
    if (!streamObj && attachment.googleDriveFileId) {
      try {
        streamObj = await googleDriveService.getDownloadStream(attachment.googleDriveFileId);
      } catch (_) { }
    }

    if (!streamObj) {
      return res.status(404).json({ error: 'Attachment file not found in storage.' });
    }

    const { stream, fileName, fileType, fileSize } = streamObj;

    const dispositionType = req.query.disposition === 'inline' ? 'inline' : 'attachment';
    const safeFilename = encodeURIComponent(attachment.originalFileName || fileName || 'document');
    res.setHeader('Content-Type', fileType || attachment.fileType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
    );
    if (fileSize) {
      res.setHeader('Content-Length', fileSize);
    }

    stream.pipe(res);
    stream.on('error', (streamErr) => {
      console.error('Download stream error:', streamErr);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Storage stream interrupted: ' + streamErr.message });
      }
    });
  } catch (err) {
    console.error('Download handler error:', err);
    res.status(500).json({ error: 'Failed to download file: ' + err.message });
  }
});

// GET /api/attachments/:attachmentId/signed-url
app.get('/api/attachments/:attachmentId/signed-url', async (req, res) => {
  try {
    const { attachmentId } = req.params;
    const { role, email } = req.query;

    if (!attachmentId) {
      return res.status(400).json({ error: 'Attachment ID is required' });
    }

    const attachment = await getAttachmentById(attachmentId);
    if (!attachment) {
      return res.status(404).json({ error: 'Attachment record not found' });
    }

    const allTasks = await getAllTasks();
    const task = allTasks.find((t) => String(t.id).trim() === String(attachment.taskId).trim());

    if (role === 'user' && email && task) {
      const uEmail = String(email).trim().toLowerCase();
      const assignedTarget = String(task.assignedTo || '').trim().toLowerCase();
      const assignedEmailTarget = String(task.assignedToEmail || '').trim().toLowerCase();

      if (uEmail !== assignedTarget && uEmail !== assignedEmailTarget) {
        const userObj = await findUserByNameOrEmail(uEmail);
        const userName = userObj?.name?.trim().toLowerCase();
        const userHandle = userObj?.username?.trim().toLowerCase();

        if (userName !== assignedTarget && userHandle !== assignedTarget) {
          return res.status(403).json({ error: 'Access denied: You do not have permission to access this file.' });
        }
      }
    }

    const storagePath = attachment.storagePath || attachment.cloudStoragePath || attachment.fileName;
    const signedUrl = await supabaseStorageService.createSignedUrl('communication-attachments', storagePath, 900);

    if (signedUrl) {
      return res.json({ signedUrl, expiresIn: 900, provider: 'supabase' });
    }

    const host = `${req.protocol}://${req.get('host')}`;
    res.json({
      signedUrl: `${host}/api/attachments/download/${attachmentId}?role=${role || 'user'}&email=${encodeURIComponent(email || '')}`,
      expiresIn: 900,
      provider: 'proxy',
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate signed URL: ' + err.message });
  }
});

app.delete('/api/attachments/:attachmentId', async (req, res) => {
  try {
    const { attachmentId } = req.params;
    const role = (req.body && req.body.role) || req.query.role;
    const email = (req.body && req.body.email) || req.query.email;

    if (!attachmentId) {
      return res.status(400).json({ error: 'Attachment ID is required' });
    }

    const attachment = await getAttachmentById(attachmentId);
    if (!attachment) {
      return res.status(404).json({ error: 'Attachment record not found' });
    }

    const allTasks = await getAllTasks();
    const task = allTasks.find((t) => String(t.id).trim() === String(attachment.taskId).trim());

    // Security & Authorization Checks
    if (role === 'user') {
      if (!email) {
        return res.status(400).json({ error: 'User email is required to delete attachment' });
      }
      const uEmail = String(email).trim().toLowerCase();
      const uploader = String(attachment.uploadedBy || '').trim().toLowerCase();

      let isAuthorized = false;
      if (uEmail && uEmail === uploader) {
        isAuthorized = true;
      }

      const userObj = await findUserByNameOrEmail(uEmail);
      const userName = userObj?.name?.trim().toLowerCase();
      const userHandle = userObj?.username?.trim().toLowerCase();

      if (!isAuthorized && (userName === uploader || userHandle === uploader)) {
        isAuthorized = true;
      }

      // If not the uploader, check if this user is assigned to the task (allows deleting admin files for their task)
      if (!isAuthorized && task) {
        const assigned = String(task.assignedTo || '').trim().toLowerCase();
        const assignedEmail = String(task.assignedToEmail || '').trim().toLowerCase();

        if (
          assigned === uEmail ||
          assignedEmail === uEmail ||
          (userName && assigned === userName) ||
          (userHandle && assigned === userHandle)
        ) {
          isAuthorized = true;
        }
      }

      if (!isAuthorized) {
        return res.status(403).json({ error: 'Access denied: You can only delete attachments associated with your assigned tasks.' });
      }
    }

    // NOTE: Explicit user requirement: "and also these should store in drive even after deleting them in website"
    // We intentionally DO NOT delete the physical file from Google Drive, preserving it permanently in Drive storage!
    // We only remove the attachment record from the website (Excel Attachments worksheet).

    // Delete from Excel Attachments worksheet
    await deleteAttachmentRecord(attachmentId);

    // Emit real-time deletion notifications
    io.to('admins').emit('attachment_deleted', { attachmentId, taskId: attachment.taskId });
    if (task) {
      const assignedRoom = String(task.assignedTo).trim().toLowerCase();
      io.to(assignedRoom).emit('attachment_deleted', { attachmentId, taskId: attachment.taskId });
      if (task.assignedToEmail) {
        io.to(task.assignedToEmail.trim().toLowerCase()).emit('attachment_deleted', { attachmentId, taskId: attachment.taskId });
      }
    }

    res.json({
      success: true,
      message: 'Attachment removed from website successfully (retained in Google Drive)',
      attachmentId,
      storedInDrive: true
    });
  } catch (err) {
    console.error('Attachment deletion error:', err);
    res.status(500).json({ error: 'Failed to delete attachment: ' + err.message });
  }
});

// --- EMPLOYEE DOCUMENT MANAGEMENT ROUTES (RBAC + IDOR PROTECTED) ---

const VALID_EMPLOYEE_DOC_CATEGORIES = [
  'Government ID Proof',
  'PAN Card',
  'Offer Letter',
  'Resume',
  'Other Employee Documents',
  // Legacy compatible categories
  'Government ID Documents',
  'Employment Documents',
  'Other Documents',
];

function classifyEmployeeDocumentBucket(doc) {
  const combined = `${doc.category || ''} ${doc.documentType || ''}`.toLowerCase();
  if (combined.includes('pan card') || combined === 'pan' || /\bpan\b/.test(combined)) {
    return 'PAN Card';
  }
  if (
    combined.includes('offer letter') ||
    combined.includes('appointment') ||
    combined.includes('contract') ||
    combined.includes('joining') ||
    combined.includes('employment')
  ) {
    return 'Offer Letter';
  }
  if (combined.includes('resume') || combined.includes('cv') || combined.includes('curriculum')) {
    return 'Resume';
  }
  if (
    combined.includes('government') ||
    combined.includes('aadhaar') ||
    combined.includes('passport') ||
    combined.includes('driving') ||
    combined.includes('voter') ||
    combined.includes('id proof')
  ) {
    return 'Government ID Proof';
  }
  return 'Other Employee Documents';
}

// Helper to sync department to Supabase Postgres if table exists
async function syncDeptToSupabase(action, data) {
  const client = supabaseClientManager.getClient();
  if (!client) return;
  try {
    if (action === 'upsert') {
      await client.from('departments').upsert({
        id: data.id,
        name: data.name,
        code: data.code,
        description: data.description || '',
        head_name: data.headName || '',
        head_email: data.headEmail || '',
        contact_info: data.contactInfo || '',
        status: data.status || 'Active',
        created_at: data.createdAt,
        updated_at: data.updatedAt,
      });
    } else if (action === 'delete') {
      await client.from('departments').delete().eq('id', data.id);
    }
  } catch (_) { }
}

// --- DEPARTMENT MANAGEMENT & DOCUMENT ROUTES (ADMIN ONLY) ---

// GET /api/departments
app.get('/api/departments', requireAdmin, async (req, res) => {
  try {
    const includeArchived = req.query.includeArchived !== 'false';
    const departments = await getAllDepartments({ includeArchived });

    // Best-effort sync of core departments (including Finance) into Supabase if table exists
    const supaClient = supabaseClientManager.getClient();
    if (supaClient && departments.length > 0) {
      try {
        const financeDept = departments.find((d) => String(d.code || '').toUpperCase() === 'FINANCE');
        if (financeDept) {
          await supaClient.from('departments').upsert({
            id: financeDept.id,
            name: financeDept.name,
            code: financeDept.code,
            description: financeDept.description || '',
            head_name: financeDept.headName || '',
            contact_info: financeDept.contactInfo || '',
            status: financeDept.status || 'Active',
          }, { onConflict: 'id' });
        }
      } catch (_) { }
    }

    const [users, allDeptDocs] = await Promise.all([
      getAllUsers(),
      getDepartmentDocuments(null),
    ]);

    const members = users.filter((u) => u.role !== 'admin');

    const enriched = departments.map((dept) => {
      const codeLower = dept.code.toLowerCase();
      const nameLower = dept.name.toLowerCase();
      const deptEmployees = members.filter((m) => {
        const uDept = (m.department || 'IT').trim().toLowerCase();
        return uDept === codeLower || uDept === nameLower;
      });
      const deptDocs = allDeptDocs.filter((d) => d.departmentId === dept.id);

      return {
        ...dept,
        employeeCount: deptEmployees.length,
        documentCount: deptDocs.length,
        isHRD: dept.code.toUpperCase() === 'HRD',
        isFinance: dept.code.toUpperCase() === 'FINANCE',
      };
    });

    res.json(enriched);
  } catch (err) {
    console.error('Error fetching departments:', err);
    res.status(500).json({ error: 'Failed to load departments' });
  }
});

// GET /api/departments/:id
app.get('/api/departments/:id', requireAdmin, async (req, res) => {
  try {
    const dept = await getDepartmentById(req.params.id);
    if (!dept) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    const [users, deptDocs] = await Promise.all([
      getAllUsers(),
      getDepartmentDocuments(dept.id, {
        category: req.query.category,
        scope: req.query.scope,
        search: req.query.search,
        sort: req.query.sort || 'newest',
      }),
    ]);

    const codeLower = dept.code.toLowerCase();
    const nameLower = dept.name.toLowerCase();
    const employees = users
      .filter((u) => u.role !== 'admin')
      .filter((m) => {
        const uDept = (m.department || 'IT').trim().toLowerCase();
        return uDept === codeLower || uDept === nameLower;
      })
      .map((u) => ({
        userId: u.id,
        employeeCode: `EMP-${u.id}`,
        name: u.name,
        username: u.username,
        email: u.email,
        personalEmail: u.personalEmail || u.email,
        department: u.department,
        position: u.position,
        joiningDate: u.joiningDate,
        contactNumber: u.contactNumber,
        accountStatus: u.accountStatus || 'Active',
      }));

    res.json({
      ...dept,
      employeeCount: employees.length,
      documentCount: deptDocs.length,
      isHRD: dept.code.toUpperCase() === 'HRD',
      employees,
      documents: deptDocs,
    });
  } catch (err) {
    console.error('Error fetching department detail:', err);
    res.status(500).json({ error: 'Failed to fetch department detail' });
  }
});

// POST /api/departments
app.post('/api/departments', requireAdmin, async (req, res) => {
  try {
    const { name, code, description, headName, headEmail, contactInfo } = req.body;
    const created = await createDepartment({ name, code, description, headName, headEmail, contactInfo });

    await syncDeptToSupabase('upsert', created);
    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: 'DEPARTMENT_CREATED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Created department "${created.name}" (${created.code}).`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('departments_updated');
    res.status(201).json({ ...created, employeeCount: 0, documentCount: 0 });
  } catch (err) {
    console.error('Error creating department:', err);
    res.status(400).json({ error: err.message || 'Failed to create department' });
  }
});

// PATCH /api/departments/:id
app.patch('/api/departments/:id', requireAdmin, async (req, res) => {
  try {
    const { name, code, description, headName, headEmail, contactInfo, status } = req.body;
    const updated = await updateDepartment(req.params.id, {
      name,
      code,
      description,
      headName,
      headEmail,
      contactInfo,
      status,
    });

    await syncDeptToSupabase('upsert', updated);
    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: 'DEPARTMENT_UPDATED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Updated department "${updated.name}" (${updated.code}).`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('departments_updated');
    io.to('admins').emit('user_modules_updated');
    res.json(updated);
  } catch (err) {
    console.error('Error updating department:', err);
    res.status(400).json({ error: err.message || 'Failed to update department' });
  }
});

// DELETE /api/departments/:id
app.delete('/api/departments/:id', requireAdmin, async (req, res) => {
  try {
    const mode = req.query.mode === 'delete' ? 'delete' : 'archive';
    const result = await deleteOrArchiveDepartment(req.params.id, { mode });

    if (result.action === 'deleted') {
      await syncDeptToSupabase('delete', { id: req.params.id });
    } else if (result.department) {
      await syncDeptToSupabase('upsert', result.department);
    }

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      action: result.action === 'deleted' ? 'DEPARTMENT_DELETED' : 'DEPARTMENT_ARCHIVED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `${result.action === 'deleted' ? 'Deleted' : 'Archived'} department ID ${req.params.id}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('departments_updated');
    res.json({ success: true, ...result });
  } catch (err) {
    const code = err.statusCode || 400;
    res.status(code).json({
      error: err.message || 'Failed to remove department',
      dependencies: err.dependencies || null,
    });
  }
});

// GET /api/departments/:id/documents
app.get('/api/departments/:id/documents', requireAdmin, async (req, res) => {
  try {
    const dept = await getDepartmentById(req.params.id);
    if (!dept) {
      return res.status(404).json({ error: 'Department not found.' });
    }
    const docs = await getDepartmentDocuments(dept.id, {
      category: req.query.category,
      scope: req.query.scope,
      search: req.query.search,
      sort: req.query.sort || 'newest',
    });
    res.json(docs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load department documents' });
  }
});

// POST /api/departments/:id/documents
app.post('/api/departments/:id/documents', requireAdmin, uploadAttachment.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a document file to upload.' });
    }

    const dept = await getDepartmentById(req.params.id);
    if (!dept) {
      return res.status(404).json({ error: 'Department not found.' });
    }

    const { category, documentName, description, documentScope, taskId, taskTitle } = req.body;
    const chosenCategory = category || 'Department Policy';
    const resolvedScope =
      documentScope === 'task-documents' ||
        Boolean(taskId) ||
        String(chosenCategory).toLowerCase().includes('task')
        ? 'task-documents'
        : 'department-files';

    let linkedEmployeeId = '';
    if (taskId) {
      const allTasks = await getAllTasks();
      const matchedTask = allTasks.find((t) => String(t.id) === String(taskId));
      if (matchedTask) {
        const assignee = await findUserByNameOrEmail(matchedTask.assignedToEmail || matchedTask.assignedTo);
        if (assignee?.id) linkedEmployeeId = String(assignee.id);
      }
    }

    const uploadRes = await supabaseStorageService.uploadDepartmentDocument({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      departmentId: dept.id,
      departmentCode: dept.code,
      departmentName: dept.name,
      category: chosenCategory,
      documentScope: resolvedScope,
      taskId: taskId || '',
      taskTitle: taskTitle || '',
      employeeId: linkedEmployeeId,
      uploadedRole: 'admin',
      description: description || '',
      uploadedBy: req.user.name || 'Admin',
    });

    const docRecord = await addDepartmentDocument({
      departmentId: dept.id,
      departmentCode: dept.code,
      departmentName: dept.name,
      documentName: (documentName || req.file.originalname).trim(),
      originalFileName: req.file.originalname,
      category: chosenCategory,
      documentScope: uploadRes.documentScope || resolvedScope,
      taskId: taskId || '',
      taskTitle: taskTitle || '',
      employeeId: linkedEmployeeId,
      uploadedRole: 'admin',
      bucketName: uploadRes.bucket || 'department-documents',
      storagePath: uploadRes.storagePath,
      fileType: req.file.mimetype,
      fileSize: req.file.size,
      description: description || '',
      uploadedBy: req.user.name || 'Admin',
    });

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      documentId: docRecord.documentId,
      action: 'DEPT_DOC_UPLOAD',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Uploaded department document "${req.file.originalname}" (${chosenCategory}) to ${dept.name}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('departments_updated');
    res.status(201).json(docRecord);
  } catch (err) {
    console.error('Error uploading department document:', err);
    res.status(500).json({ error: err.message || 'Failed to upload department document' });
  }
});

// GET /api/departments/documents/:docId/signed-url
app.get('/api/departments/documents/:docId/signed-url', requireAdmin, async (req, res) => {
  try {
    const doc = await getDepartmentDocumentById(req.params.docId);
    if (!doc) {
      return res.status(404).json({ error: 'Department document not found.' });
    }

    const signedUrl = await supabaseStorageService.createSignedUrl(
      doc.bucketName || 'department-documents',
      doc.storagePath,
      900
    );

    if (signedUrl) {
      return res.json({ signedUrl, expiresIn: 900, provider: 'supabase' });
    }

    const { sig, expires } = generateDeptFileSignedToken(doc.id, 900);
    const host = `${req.protocol}://${req.get('host')}`;
    res.json({
      signedUrl: `${host}/api/departments/documents/file/${doc.id}?token=${sig}&expires=${expires}`,
      expiresIn: 900,
      provider: 'proxy',
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate signed URL: ' + err.message });
  }
});

// GET /api/departments/documents/file/:docId
app.get('/api/departments/documents/file/:docId', async (req, res) => {
  try {
    const { docId } = req.params;
    const { token, expires, download } = req.query;

    const doc = await getDepartmentDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Department document not found.' });
    }

    let authorized = false;
    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const decoded = jwt.verify(bearer, JWT_SECRET);
        if (decoded.role === 'admin') {
          authorized = true;
        } else if (doc.documentScope === 'task-documents') {
          // Employees may only download/preview task documents linked to their own tasks
          if (doc.employeeId && String(doc.employeeId) === String(decoded.id)) {
            authorized = true;
          } else if (doc.taskId) {
            const allTasks = await getAllTasks();
            const task = allTasks.find((t) => String(t.id) === String(doc.taskId));
            const uEmail = String(decoded.email || '').toLowerCase();
            const uName = String(decoded.name || '').toLowerCase();
            if (
              task &&
              ((uEmail && (task.assignedToEmail || '').toLowerCase() === uEmail) ||
                (uName && (task.assignedTo || '').toLowerCase() === uName))
            ) {
              authorized = true;
            }
          }
        }
      } catch (_) { }
    }
    if (!authorized && token && expires && verifyDeptFileSignedToken(docId, token, expires)) {
      authorized = true;
    }

    if (!authorized) {
      return res.status(403).json({ error: 'Access denied: Admin authorization or assigned task ownership is required.' });
    }

    const { stream, fileName, fileType, fileSize } = await supabaseStorageService.getDocumentStream(
      doc.bucketName || 'department-documents',
      doc.storagePath,
      doc.originalFileName || doc.documentName,
      doc.fileType
    );

    const isDownload = download === 'true';
    const safeFilename = encodeURIComponent(doc.originalFileName || fileName || 'document');
    res.setHeader('Content-Type', fileType || doc.fileType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
    );
    if (fileSize) res.setHeader('Content-Length', fileSize);

    stream.pipe(res);
    stream.on('error', (err) => {
      console.error('Department document stream error:', err);
      if (!res.headersSent) res.status(502).json({ error: 'Stream interrupted' });
    });
  } catch (err) {
    console.error('Error streaming department document:', err);
    res.status(500).json({ error: 'Failed to stream department document: ' + err.message });
  }
});

// DELETE /api/departments/documents/:docId
app.delete('/api/departments/documents/:docId', requireAdmin, async (req, res) => {
  try {
    const doc = await getDepartmentDocumentById(req.params.docId);
    if (!doc) {
      return res.status(404).json({ error: 'Department document not found.' });
    }

    await supabaseStorageService.deleteDepartmentDocument(doc);
    await deleteDepartmentDocument(req.params.docId);

    await addDocumentAuditLog({
      employeeId: req.user.id || '1',
      documentId: doc.documentId,
      action: 'DEPT_DOC_DELETE',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Deleted department document "${doc.originalFileName}" from ${doc.departmentName}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('departments_updated');
    res.json({ success: true, message: 'Department document deleted successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete department document' });
  }
});

// Helper to authorize employee access to a task document
async function isEmployeeAuthorizedForTaskDoc(user, doc) {
  if (!user || !doc) return false;
  if (user.role === 'admin') return true;
  if (doc.documentScope !== 'task-documents') return false;
  if (doc.employeeId && String(doc.employeeId) === String(user.id)) return true;
  if (doc.taskId) {
    const allTasks = await getAllTasks();
    const task = allTasks.find((t) => String(t.id) === String(doc.taskId));
    const uEmail = String(user.email || '').toLowerCase();
    const uName = String(user.name || '').toLowerCase();
    const uUsername = String(user.username || '').toLowerCase();
    if (
      task &&
      ((uEmail && (task.assignedToEmail || '').toLowerCase() === uEmail) ||
        (uName && (task.assignedTo || '').toLowerCase() === uName) ||
        (uUsername && (task.assignedTo || '').toLowerCase() === uUsername))
    ) {
      return true;
    }
  }
  return false;
}

// GET /api/employee/department-task-documents (Authenticated employee: own task documents only)
app.get('/api/employee/department-task-documents', authenticateToken, async (req, res) => {
  try {
    const [allDocs, allTasks] = await Promise.all([
      getDepartmentDocuments(null, { scope: 'task-documents' }),
      getAllTasks(),
    ]);

    const uId = String(req.user.id || '');
    const uEmail = String(req.user.email || '').toLowerCase();
    const uName = String(req.user.name || '').toLowerCase();
    const uUsername = String(req.user.username || '').toLowerCase();

    const myTaskIds = new Set(
      allTasks
        .filter((t) => {
          const assigned = String(t.assignedTo || '').toLowerCase();
          const assignedEmail = String(t.assignedToEmail || '').toLowerCase();
          return (
            (uEmail && (assigned === uEmail || assignedEmail === uEmail)) ||
            (uName && assigned === uName) ||
            (uUsername && assigned === uUsername)
          );
        })
        .map((t) => String(t.id))
    );

    const authorizedDocs = allDocs.filter(
      (doc) => (doc.employeeId && String(doc.employeeId) === uId) || (doc.taskId && myTaskIds.has(String(doc.taskId)))
    );
    res.json(authorizedDocs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load assigned task documents' });
  }
});

// GET /api/employee/department-task-documents/:docId/signed-url (Authorized owner or Admin)
app.get('/api/employee/department-task-documents/:docId/signed-url', authenticateToken, async (req, res) => {
  try {
    const doc = await getDepartmentDocumentById(req.params.docId);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });

    const allowed = await isEmployeeAuthorizedForTaskDoc(req.user, doc);
    if (!allowed) {
      return res.status(403).json({ error: 'Access denied: You are not authorized to access this document.' });
    }

    const signedUrl = await supabaseStorageService.createSignedUrl(
      doc.bucketName || 'department-documents',
      doc.storagePath,
      900
    );
    if (signedUrl) {
      return res.json({ signedUrl, expiresIn: 900, provider: 'supabase' });
    }

    const { sig, expires } = generateDeptFileSignedToken(doc.id, 900);
    const host = `${req.protocol}://${req.get('host')}`;
    res.json({
      signedUrl: `${host}/api/departments/documents/file/${doc.id}?token=${sig}&expires=${expires}`,
      expiresIn: 900,
      provider: 'proxy',
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate signed URL' });
  }
});

// POST /api/admin/departments/migrate-task-documents (Safe non-destructive sync of legacy task attachments into department-documents)
app.post('/api/admin/departments/migrate-task-documents', requireAdmin, async (req, res) => {
  try {
    const [allAttachments, allTasks, existingDeptDocs] = await Promise.all([
      getAllAttachments(),
      getAllTasks(),
      getDepartmentDocuments(null, { scope: 'task-documents' }),
    ]);

    const taskMap = new Map(allTasks.map((t) => [String(t.id), t]));
    const existingKeys = new Set(
      existingDeptDocs.map((d) => `${String(d.taskId || '')}::${String(d.originalFileName || d.documentName || '').toLowerCase()}`)
    );

    let migratedCount = 0;
    let skippedCount = 0;
    const associations = [];

    for (const att of allAttachments) {
      const task = taskMap.get(String(att.taskId || ''));
      if (!task) {
        skippedCount++;
        continue;
      }
      const dedupKey = `${String(task.id)}::${String(att.originalFileName || att.fileName || '').toLowerCase()}`;
      if (existingKeys.has(dedupKey)) {
        skippedCount++;
        continue;
      }

      try {
        const storagePath = att.storagePath || att.cloudStoragePath || att.fileName;
        const streamObj = await supabaseStorageService.getDocumentStream(
          att.bucketName || 'communication-attachments',
          storagePath,
          att.originalFileName || att.fileName,
          att.fileType
        );
        const chunks = [];
        for await (const chunk of streamObj.stream) {
          chunks.push(chunk);
        }
        const buffer = Buffer.concat(chunks);

        const synced = await syncTaskAttachmentToDepartment({
          buffer,
          originalName: att.originalFileName || att.fileName,
          mimeType: att.fileType || streamObj.fileType || 'application/octet-stream',
          task,
          uploadedBy: att.uploadedBy || 'System',
          uploadedRole: att.uploadedRole || 'admin',
          description: att.description || `Migrated from communication attachment ${att.attachmentId}`,
        });

        if (synced) {
          existingKeys.add(dedupKey);
          migratedCount++;
          associations.push({
            attachmentId: att.attachmentId,
            departmentDocId: synced.id,
            departmentCode: synced.departmentCode || synced.departmentName,
            taskId: synced.taskId,
            storagePath: synced.storagePath,
          });
        }
      } catch (attErr) {
        console.warn(`[Migration] Skipped attachment ${att.attachmentId}:`, attErr.message);
        skippedCount++;
      }
    }

    res.json({
      success: true,
      migratedCount,
      skippedCount,
      associations,
    });
  } catch (err) {
    console.error('Task document migration error:', err);
    res.status(500).json({ error: 'Failed to migrate task documents: ' + err.message });
  }
});

// GET /api/admin/employees/:id/profile-summary (Admin-only details for View Profile modal: Tasks, Attendance, Docs)
app.get('/api/admin/employees/:id/profile-summary', requireAdmin, async (req, res) => {
  try {
    const emp = await findUserById(req.params.id);
    if (!emp) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    const empId = String(emp.id);
    const empNameLower = String(emp.name || '').trim().toLowerCase();
    const empEmailLower = String(emp.email || '').trim().toLowerCase();
    const empUsernameLower = String(emp.username || '').trim().toLowerCase();

    const [allTasks, allAttachments, allRecords, verifications, settings, categoryProfile] = await Promise.all([
      getAllTasks(),
      getAllAttachments(),
      getAllAttendanceRecords(),
      getAttendanceVerifications({ employeeId: empId, limit: 100 }),
      attendanceService.getAttendanceSettings(),
      hrdProfileService.getEmployeeCategoryProfile(empId),
    ]);

    const employeeTasks = allTasks
      .filter((t) => {
        const assigned = String(t.assignedTo || '').trim().toLowerCase();
        const assignedEmail = String(t.assignedToEmail || '').trim().toLowerCase();
        return (
          (empNameLower && assigned === empNameLower) ||
          (empEmailLower && (assigned === empEmailLower || assignedEmail === empEmailLower)) ||
          (empUsernameLower && assigned === empUsernameLower)
        );
      })
      .map((t) => {
        const taskAtts = allAttachments.filter((a) => String(a.taskId).trim() === String(t.id).trim());
        return {
          ...t,
          attachments: taskAtts,
        };
      });

    const employeeAttendance = allRecords
      .filter((r) => String(r.employeeId) === empId)
      .map((r) => attendanceService.enrichAttendanceRecord(r, settings, null, verifications));

    res.json({
      employeeId: empId,
      employeeCode: `EMP-${empId}`,
      employeeCategory: categoryProfile?.employeeCategory || 'EXPERIENCED',
      categoryProfile,
      tasks: employeeTasks,
      attendanceRecords: employeeAttendance,
      verifications,
    });
  } catch (err) {
    console.error('Error fetching employee profile summary:', err);
    res.status(500).json({ error: 'Failed to fetch employee profile summary' });
  }
});

// --- HRD EMPLOYEE CATEGORIES (INTERN / EXPERIENCED) ROUTES (ADMIN/HR ONLY) ---

// GET /api/hrd/employees (Admin only - categorized employee list)
app.get('/api/hrd/employees', requireAdmin, async (req, res) => {
  try {
    const list = await hrdProfileService.getHrdCategorizedEmployees({
      category: req.query.category || 'All',
    });
    res.json(list);
  } catch (err) {
    console.error('Error fetching HRD categorized employees:', err);
    res.status(500).json({ error: 'Failed to load HRD employee categories' });
  }
});

// GET /api/hrd/employees/:id/category-profile (Admin only - confidential parent & reference details)
app.get('/api/hrd/employees/:id/category-profile', requireAdmin, async (req, res) => {
  try {
    const profile = await hrdProfileService.getEmployeeCategoryProfile(req.params.id);
    if (!profile) {
      return res.status(404).json({ error: 'Employee not found.' });
    }
    res.json(profile);
  } catch (err) {
    console.error('Error fetching HRD category profile:', err);
    res.status(500).json({ error: 'Failed to load HRD employee category profile' });
  }
});

// PUT /api/hrd/employees/:id/category-profile (Admin only - save Intern/Experienced details with validation & audit log)
app.put('/api/hrd/employees/:id/category-profile', requireAdmin, async (req, res) => {
  try {
    const {
      employeeCategory,
      employeeDetails,
      personalDetails,
      internDetails,
      previousCompanies,
      professionalReferences,
      requireFullCategoryFields,
    } = req.body;

    const updated = await hrdProfileService.saveEmployeeCategoryProfile({
      employeeId: req.params.id,
      employeeCategory,
      employeeDetails: employeeDetails || {},
      personalDetails: personalDetails || {},
      internDetails: internDetails || {},
      previousCompanies: previousCompanies || [],
      professionalReferences: professionalReferences || [],
      performedBy: req.user.name || req.user.email || 'HR Admin',
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
      requireFullCategoryFields: requireFullCategoryFields !== false,
    });

    io.to('admins').emit('user_modules_updated');
    io.to('admins').emit('departments_updated');

    res.json({
      success: true,
      message: `Saved ${updated.employeeCategory === 'INTERN' ? 'Intern' : 'Experienced'} employee HRD profile for ${updated.name}.`,
      profile: updated,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to save HRD category profile' });
  }
});

// GET /api/hrd/employee-documents-overview (ADMIN ONLY - HRD EMPLOYEE COMPLIANCE)
app.get('/api/hrd/employee-documents-overview', requireAdmin, async (req, res) => {
  try {
    const users = await getAllUsers();
    const employees = users.filter((u) => u.role !== 'admin');
    const allDocs = await getEmployeeDocuments(null);

    const requiredCategories = ['Government ID Proof', 'PAN Card', 'Offer Letter', 'Resume'];
    const allFiveCategories = [
      'Government ID Proof',
      'PAN Card',
      'Offer Letter',
      'Resume',
      'Other Employee Documents',
    ];

    const overview = employees.map((emp) => {
      const empDocs = allDocs.filter((d) => String(d.employeeId).trim() === String(emp.id).trim());
      const presentSet = new Set(empDocs.map((d) => classifyEmployeeDocumentBucket(d)));
      const availableCategories = allFiveCategories.filter((c) => presentSet.has(c));
      const missingCategories = requiredCategories.filter((c) => !presentSet.has(c));

      let completionStatus = 'Missing';
      if (missingCategories.length === 0) completionStatus = 'Complete';
      else if (availableCategories.length > 0) completionStatus = 'Partial';

      const sortedDates = empDocs
        .map((d) => d.uploadedDate)
        .filter(Boolean)
        .sort((a, b) => new Date(b).getTime() - new Date(a).getTime());

      return {
        userId: emp.id,
        employeeCode: `EMP-${emp.id}`,
        name: emp.name,
        username: emp.username,
        email: emp.email,
        personalEmail: emp.personalEmail || emp.email,
        department: emp.department || 'IT',
        position: emp.position || 'Team Specialist',
        accountStatus: emp.accountStatus || 'Active',
        totalDocuments: empDocs.length,
        availableDocuments: availableCategories,
        missingDocuments: missingCategories,
        completionStatus,
        lastUploadedDate: sortedDates[0] || null,
        documents: empDocs,
      };
    });

    res.json(overview);
  } catch (err) {
    console.error('Error building HRD employee documents overview:', err);
    res.status(500).json({ error: 'Failed to load HRD employee documents overview' });
  }
});

// PATCH /api/admin/employees/:id/department
app.patch('/api/admin/employees/:id/department', requireAdmin, async (req, res) => {
  try {
    const { department } = req.body;
    if (!department || !String(department).trim()) {
      return res.status(400).json({ error: 'Target department is required.' });
    }

    const employee = await findUserById(req.params.id);
    if (!employee) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    const deptRecord = await getDepartmentById(department);
    const finalDeptCode = deptRecord ? deptRecord.code : String(department).trim();

    const updated = await updateUser(employee.id, { department: finalDeptCode });

    await addDocumentAuditLog({
      employeeId: employee.id,
      action: 'DEPARTMENT_REASSIGNED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Reassigned employee department from "${employee.department}" to "${finalDeptCode}".`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('user_modules_updated');
    io.to('admins').emit('departments_updated');

    res.json({ success: true, employee: updated });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to update employee department' });
  }
});

// POST /api/admin/employee-documents
app.post('/api/admin/employee-documents', requireAdmin, uploadAttachment.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a document file to upload.' });
    }

    const { employeeId, category, documentType, description, visibility, uploadedBy } = req.body;
    if (!employeeId) {
      return res.status(400).json({ error: 'Employee ID is required.' });
    }

    const employee = await findUserById(employeeId);
    if (!employee) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    const chosenCategory = VALID_EMPLOYEE_DOC_CATEGORIES.includes(category) ? category : 'Other Employee Documents';
    const chosenVisibility = visibility === 'Admin_Only' ? 'Admin_Only' : 'Shared_With_Employee';

    // Upload to secure cloud storage (Bucket: employee-documents, folder: EMP-<id>/<category-slug>/)
    const uploadRes = await cloudStorageService.uploadDocument({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      employeeId: employee.id,
      category: chosenCategory,
      documentType: documentType || chosenCategory,
      description: description || '',
      uploadedBy: uploadedBy || req.user.name || 'Admin',
    });

    // Save in Excel EmployeeDocuments worksheet
    const docRecord = await addEmployeeDocument({
      employeeId: employee.id,
      documentName: req.file.originalname,
      originalFileName: req.file.originalname,
      category: chosenCategory,
      documentType: documentType || chosenCategory,
      description: description || '',
      fileType: req.file.mimetype,
      fileSize: req.file.size,
      googleDriveFileId: uploadRes.googleDriveFileId || '',
      googleDriveFolderId: uploadRes.googleDriveFolderId || '',
      cloudStoragePath: uploadRes.storageObjectKey || uploadRes.localMockPath || '',
      uploadedBy: uploadedBy || req.user.name || 'Admin',
      visibility: chosenVisibility,
      accessPermissions: 'view,download',
    });

    // Audit log
    await addDocumentAuditLog({
      employeeId: employee.id,
      documentId: docRecord.documentId,
      action: 'UPLOAD',
      performedBy: uploadedBy || req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Uploaded ${documentType || chosenCategory}: ${req.file.originalname} (${chosenCategory}, ${chosenVisibility}) into Supabase folder EMP-${employee.id}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('employee_documents_updated', { employeeId: employee.id });
    io.to('admins').emit('user_modules_updated');

    res.status(201).json(docRecord);
  } catch (err) {
    console.error('Error uploading employee document:', err);
    res.status(500).json({ error: err.message || 'Failed to upload document' });
  }
});

// POST /api/admin/employee-documents/:docId/replace
app.post('/api/admin/employee-documents/:docId/replace', requireAdmin, uploadAttachment.single('file'), async (req, res) => {
  try {
    const { docId } = req.params;
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a replacement file to upload.' });
    }

    const existingDoc = await getEmployeeDocumentById(docId);
    if (!existingDoc) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    const replaceRes = await cloudStorageService.replaceDocument(existingDoc, {
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      uploadedBy: req.user.name || 'Admin',
    });

    const updatedDoc = await updateEmployeeDocument(docId, {
      documentName: req.file.originalname,
      originalFileName: req.file.originalname,
      fileType: req.file.mimetype,
      fileSize: req.file.size,
      googleDriveFileId: replaceRes.googleDriveFileId || existingDoc.googleDriveFileId,
      cloudStoragePath: replaceRes.storageObjectKey || existingDoc.cloudStoragePath,
      uploadedDate: new Date().toISOString(),
    });

    await addDocumentAuditLog({
      employeeId: existingDoc.employeeId,
      documentId: docId,
      action: 'DOCUMENT_REPLACED',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Replaced document with ${req.file.originalname} (${req.file.size} bytes).`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('employee_documents_updated', { employeeId: existingDoc.employeeId });

    res.json(updatedDoc);
  } catch (err) {
    console.error('Error replacing document:', err);
    res.status(500).json({ error: err.message || 'Failed to replace document' });
  }
});

// GET /api/admin/employee-documents/:employeeId
app.get('/api/admin/employee-documents/:employeeId', requireAdmin, async (req, res) => {
  try {
    const { employeeId } = req.params;
    const { category } = req.query;
    const docs = await getEmployeeDocuments(employeeId, { category });
    res.json(docs);
  } catch (err) {
    console.error('Error fetching employee documents:', err);
    res.status(500).json({ error: 'Failed to fetch employee documents' });
  }
});

// GET /api/admin/employee-documents/file/:docId
app.get('/api/admin/employee-documents/file/:docId', async (req, res) => {
  try {
    const { docId } = req.params;
    const isDownload = req.query.download === 'true';

    // Verify Admin JWT or short-lived HMAC signed proxy token
    let authorized = false;
    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const decoded = jwt.verify(bearer, JWT_SECRET);
        if (decoded.role === 'admin') authorized = true;
      } catch (_) { }
    }
    if (!authorized && req.query.token && req.query.expires) {
      if (cloudStorageService.verifySignedUrl(docId, req.query.token, req.query.expires)) {
        authorized = true;
      }
    }
    if (!authorized) {
      return res.status(403).json({ error: 'Access denied: Admin credentials or valid signed URL required.' });
    }

    const doc = await getEmployeeDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const { stream, fileName, fileType, fileSize } =
      await cloudStorageService.getDocumentStream(doc);

    const safeFilename = encodeURIComponent(doc.originalFileName || fileName || 'document');
    res.setHeader('Content-Type', fileType || doc.fileType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
    );
    if (fileSize) {
      res.setHeader('Content-Length', fileSize);
    }

    // Audit log
    await addDocumentAuditLog({
      employeeId: doc.employeeId,
      documentId: doc.documentId,
      action: isDownload ? 'DOWNLOAD' : 'PREVIEW',
      performedBy: 'Admin',
      performedRole: 'admin',
      details: `${isDownload ? 'Downloaded' : 'Previewed'} document: ${doc.originalFileName}`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    stream.pipe(res);
    stream.on('error', (err) => {
      console.error('Stream error:', err);
      if (!res.headersSent) res.status(502).json({ error: 'Stream interrupted' });
    });
  } catch (err) {
    console.error('Error streaming employee document:', err);
    res.status(500).json({ error: 'Failed to stream document: ' + err.message });
  }
});

// PATCH /api/admin/employee-documents/:docId/visibility
app.patch('/api/admin/employee-documents/:docId/visibility', requireAdmin, async (req, res) => {
  try {
    const { docId } = req.params;
    const { visibility } = req.body;
    if (!['Admin_Only', 'Shared_With_Employee'].includes(visibility)) {
      return res.status(400).json({ error: 'Visibility must be either "Admin_Only" or "Shared_With_Employee".' });
    }

    const doc = await getEmployeeDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    const updated = await updateEmployeeDocument(docId, { visibility });

    await addDocumentAuditLog({
      employeeId: doc.employeeId,
      documentId: docId,
      action: 'PERMISSION_CHANGE',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Changed document visibility from ${doc.visibility} to ${visibility}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('employee_documents_updated', { employeeId: doc.employeeId });

    res.json(updated);
  } catch (err) {
    console.error('Error updating document visibility:', err);
    res.status(500).json({ error: 'Failed to update visibility' });
  }
});

// DELETE /api/admin/employee-documents/:docId
app.delete('/api/admin/employee-documents/:docId', requireAdmin, async (req, res) => {
  try {
    const { docId } = req.params;
    const doc = await getEmployeeDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    await cloudStorageService.deleteDocument(doc);
    await deleteEmployeeDocument(docId);

    await addDocumentAuditLog({
      employeeId: doc.employeeId,
      documentId: docId,
      action: 'DELETE',
      performedBy: req.user.name || 'Admin',
      performedRole: 'admin',
      details: `Deleted document ${doc.documentName} (${doc.category})`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    io.to('admins').emit('employee_documents_updated', { employeeId: doc.employeeId });
    io.to('admins').emit('user_modules_updated');

    res.json({ success: true, message: 'Document deleted successfully.' });
  } catch (err) {
    console.error('Error deleting document:', err);
    res.status(500).json({ error: 'Failed to delete document' });
  }
});

// GET /api/employee/profile
app.get('/api/employee/profile', async (req, res) => {
  try {
    const { email } = req.query;
    if (!email) {
      return res.status(400).json({ error: 'Email parameter is required.' });
    }

    const user = await findUserByNameOrEmail(String(email).trim().toLowerCase());
    if (!user) {
      return res.status(404).json({ error: 'Employee account not found.' });
    }

    // Return complete profile details without sensitive password hash
    res.json({
      id: user.id,
      employeeId: `EMP-${user.id}`,
      name: user.name,
      username: user.username,
      email: user.email,
      personalEmail: user.personalEmail || user.email,
      contactNumber: user.contactNumber || 'Not provided',
      department: user.department || 'IT',
      position: user.position || 'Team Specialist',
      designation: user.position || 'Team Specialist',
      joiningDate: user.joiningDate || '2024-01-01',
      reportingManager: 'Company Administrator / HR Management',
      accountStatus: user.accountStatus || 'Active',
      employmentStatus: user.accountStatus || 'Active',
      resume: user.resume || '',
    });
  } catch (err) {
    console.error('Error fetching employee profile:', err);
    res.status(500).json({ error: 'Failed to fetch employee profile' });
  }
});

// PATCH /api/tasks/:id/submit-proof
app.patch('/api/tasks/:id/submit-proof', async (req, res) => {
  try {
    const { id } = req.params;
    const { proofAttachment, userNote, markCompleted } = req.body;

    const allTasks = await getAllTasks();
    const task = allTasks.find((t) => String(t.id).trim() === String(id).trim());
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const updates = {};
    if (proofAttachment !== undefined) updates.proofAttachment = proofAttachment;
    if (userNote !== undefined) updates.userNote = userNote;
    if (markCompleted) {
      updates.status = 'Completed';
    }

    const updatedTask = await updateTask(id, updates);

    io.to('admins').emit('status_updated', updatedTask);
    io.to('admins').emit('user_modules_updated');
    if (updatedTask.assignedTo) {
      io.to(String(updatedTask.assignedTo).trim().toLowerCase()).emit('status_updated', updatedTask);
    }
    if (updatedTask.assignedToEmail) {
      io.to(String(updatedTask.assignedToEmail).trim().toLowerCase()).emit('status_updated', updatedTask);
    }

    res.json({
      success: true,
      task: updatedTask,
      message: 'Proof of work submitted successfully.',
    });
  } catch (err) {
    console.error('Submit proof error:', err);
    res.status(500).json({ error: 'Failed to submit proof: ' + err.message });
  }
});

// GET /api/employee/my-documents (STRICT AUTH + IDOR PROTECTED)
app.get('/api/employee/my-documents', authenticateToken, async (req, res) => {
  try {
    const authUser = await findUserById(req.user.id);
    if (!authUser) {
      return res.status(404).json({ error: 'Employee account not found.' });
    }

    // Reject forged email query parameters attempting to read another user's documents
    if (req.query.email && String(req.query.email).trim().toLowerCase() !== authUser.email.toLowerCase() && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied: Cannot query documents for another employee.' });
    }

    // STRICT IDOR RESTRICTION: only documents where employeeId === authUser.id AND visibility === 'Shared_With_Employee'
    const docs = await getEmployeeDocuments(authUser.id, { visibility: 'Shared_With_Employee' });
    res.json(docs);
  } catch (err) {
    console.error('Error fetching employee shared documents:', err);
    res.status(500).json({ error: 'Failed to fetch documents' });
  }
});

// GET /api/employee/my-documents/file/:docId (STRICT AUTH + IDOR PROTECTED)
app.get('/api/employee/my-documents/file/:docId', async (req, res) => {
  try {
    const { docId } = req.params;
    const { download, token, expires } = req.query;

    let user = null;
    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const decoded = jwt.verify(bearer, JWT_SECRET);
        user = await findUserById(decoded.id);
      } catch (_) { }
    }

    const doc = await getEmployeeDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    let signedAllowed = false;
    if (!user && token && expires && cloudStorageService.verifySignedUrl(docId, token, expires)) {
      signedAllowed = true;
      user = await findUserById(doc.employeeId);
    }

    if (!user && !signedAllowed) {
      return res.status(401).json({ error: 'Authentication required to access employee documents.' });
    }

    // STRICT IDOR SECURITY CHECK
    if (
      !signedAllowed &&
      user.role !== 'admin' &&
      (String(doc.employeeId).trim() !== String(user.id).trim() || doc.visibility !== 'Shared_With_Employee')
    ) {
      return res.status(403).json({ error: 'Access denied: You do not have permission to view or download this document.' });
    }

    const isDownload = download === 'true';
    const { stream, fileName, fileType, fileSize } =
      await cloudStorageService.getDocumentStream(doc);

    const safeFilename = encodeURIComponent(doc.originalFileName || fileName || 'document');
    res.setHeader('Content-Type', fileType || doc.fileType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${isDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
    );
    if (fileSize) {
      res.setHeader('Content-Length', fileSize);
    }

    await addDocumentAuditLog({
      employeeId: user ? user.id : doc.employeeId,
      documentId: doc.documentId,
      action: isDownload ? 'DOWNLOAD' : 'PREVIEW',
      performedBy: user ? user.name : 'SignedTokenUser',
      performedRole: user ? user.role : 'user',
      details: `Employee ${isDownload ? 'downloaded' : 'previewed'} shared document: ${doc.originalFileName}`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    stream.pipe(res);
    stream.on('error', (err) => {
      console.error('Employee stream error:', err);
      if (!res.headersSent) res.status(502).json({ error: 'Stream interrupted' });
    });
  } catch (err) {
    console.error('Error streaming shared document:', err);
    res.status(500).json({ error: 'Failed to access document: ' + err.message });
  }
});

// GET /api/admin/employee-documents/:docId/signed-url
app.get('/api/admin/employee-documents/:docId/signed-url', requireAdmin, async (req, res) => {
  try {
    const { docId } = req.params;
    const doc = await getEmployeeDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const storagePath = doc.cloudStoragePath || doc.storagePath;
    const signedUrl = await supabaseStorageService.createSignedUrl('employee-documents', storagePath, 900);

    if (signedUrl) {
      return res.json({ signedUrl, expiresIn: 900, provider: 'supabase' });
    }

    const proxyUrl = cloudStorageService.generateSignedUrl(doc, req, 900);
    res.json({ signedUrl: proxyUrl, expiresIn: 900, provider: 'proxy' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate signed URL: ' + err.message });
  }
});

// GET /api/employee/my-documents/:docId/signed-url
app.get('/api/employee/my-documents/:docId/signed-url', authenticateToken, async (req, res) => {
  try {
    const { docId } = req.params;
    const user = await findUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ error: 'Employee account not found.' });
    }

    const doc = await getEmployeeDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    // STRICT IDOR SECURITY CHECK
    if (String(doc.employeeId).trim() !== String(user.id).trim() || doc.visibility !== 'Shared_With_Employee') {
      return res.status(403).json({ error: 'Access denied: You do not have permission to access this document.' });
    }

    const storagePath = doc.cloudStoragePath || doc.storagePath;
    const signedUrl = await supabaseStorageService.createSignedUrl('employee-documents', storagePath, 900);

    if (signedUrl) {
      return res.json({ signedUrl, expiresIn: 900, provider: 'supabase' });
    }

    const host = `${req.protocol}://${req.get('host')}`;
    const proxySigned = cloudStorageService.generateSignedUrl(doc, req, 900);
    const tokenPart = proxySigned.split('?')[1] || '';
    res.json({
      signedUrl: `${host}/api/employee/my-documents/file/${docId}?${tokenPart}`,
      expiresIn: 900,
      provider: 'proxy',
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate signed URL: ' + err.message });
  }
});

// --- SUPABASE STORAGE DIAGNOSTIC ROUTES ---

app.get('/api/supabase/status', async (req, res) => {
  try {
    const result = await supabaseStorageService.testConnection();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/supabase/test', async (req, res) => {
  try {
    const result = await supabaseStorageService.testConnection();
    const statusCode = result.connected ? 200 : 400;
    res.status(statusCode).json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/supabase/migrate', async (req, res) => {
  try {
    const userRole = req.headers['x-user-role'] || req.body.role;
    if (userRole && userRole !== 'admin') {
      return res.status(403).json({ error: 'Access denied: Only administrators can trigger storage migration.' });
    }

    const { runMigration } = require('./migrateToSupabase');
    const report = await runMigration();
    res.json({
      success: true,
      message: 'Supabase storage migration completed successfully.',
      report,
    });
  } catch (err) {
    console.error('Migration endpoint error:', err);
    res.status(500).json({ error: 'Migration failed: ' + err.message });
  }
});

// --- GOOGLE OAUTH2 & DRIVE STORAGE ROUTES ---

function sendOAuthRedirect(req, res, { status, message, userEmail = null, liveTest = null, statusCode = null }) {
  const isJson = req.query.json === 'true' || req.headers.accept?.includes('application/json');
  let frontendBase = 'http://localhost:5173';
  try {
    frontendBase = resolveFrontendUrl({ req });
  } catch (_) { }

  let redirectUrl;
  try {
    redirectUrl = new URL(frontendBase);
  } catch (_) {
    redirectUrl = new URL('http://localhost:5173');
  }

  redirectUrl.searchParams.set('drive_status', status);
  if (message) redirectUrl.searchParams.set('drive_msg', message);
  if (userEmail) redirectUrl.searchParams.set('drive_user', userEmail);

  const code = statusCode || (status === 'success' ? 200 : 400);

  if (isJson) {
    return res.status(code).json({
      success: status === 'success',
      status,
      message,
      redirectUrl: redirectUrl.toString(),
      liveTest,
    });
  }

  const isSuccess = status === 'success';
  const titleColor = isSuccess ? '#15803D' : '#DC2626';
  const borderColor = isSuccess ? '#BBF7D0' : '#FECACA';
  const bgColor = isSuccess ? '#F0FDF4' : '#FEF2F2';

  res.status(code).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="2;url=${redirectUrl.toString()}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Workly &mdash; Google Drive Authorization</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #FAF8F6; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
    .card { max-width: 520px; width: 100%; background: #FFFFFF; border-radius: 14px; border: 1px solid #E2E8F0; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.08); padding: 32px; text-align: center; }
    .badge { display: inline-flex; align-items: center; justify-content: center; width: 56px; height: 56px; border-radius: 50%; background: ${bgColor}; border: 1px solid ${borderColor}; color: ${titleColor}; font-size: 26px; margin-bottom: 16px; }
    h2 { color: #242052; margin: 0 0 10px 0; font-size: 22px; font-weight: 700; }
    p { color: #475569; font-size: 14px; line-height: 1.6; margin: 0 0 24px 0; }
    .btn { display: inline-block; background: ${isSuccess ? '#242052' : '#F87524'}; color: #FFFFFF; text-decoration: none; font-size: 14px; font-weight: 600; padding: 11px 24px; border-radius: 8px; transition: opacity 0.15s; }
    .btn:hover { opacity: 0.92; }
    .countdown { font-size: 12px; color: #94A3B8; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${isSuccess ? '&#10004;' : '&#9888;'}</div>
    <h2>${isSuccess ? 'Google Drive Connected!' : 'Authorization Notice'}</h2>
    <p>${message}</p>
    <a class="btn" href="${redirectUrl.toString()}">Return to Workly Dashboard &rarr;</a>
    <div class="countdown">Redirecting back to your application in 2 seconds...</div>
  </div>
</body>
</html>`);
}

/**
 * GET /api/google-drive/auth
 * Generates OAuth authorization URL with offline access, drive.file scope, secure cookie and persistent state token.
 */
app.get('/api/google-drive/auth', (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    console.warn('[OAuth Diagnostic] /api/google-drive/auth blocked: GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET missing.');
    return sendOAuthRedirect(req, res, {
      status: 'error',
      message: 'Google Client ID and Client Secret are not configured. Please enter them in the Workly Admin settings.',
      statusCode: 400,
    });
  }

  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI ||
    `${req.protocol}://${req.get('host')}/api/google-drive/callback`;

  const { google } = require('googleapis');
  const oauth2 = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );

  const { state, stateId, expiresAt } = oauthStateManager.createState(req, res, {
    initiatedBy: 'auth_route',
  });

  const authUrl = oauth2.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: ['https://www.googleapis.com/auth/drive.file'],
    state,
  });

  const clientIdSuffix = process.env.GOOGLE_CLIENT_ID.slice(-25);
  const projNum = process.env.GOOGLE_CLIENT_ID.split('-')[0];
  console.log('[OAuth Diagnostic] /api/google-drive/auth generated:');
  console.log(`[OAuth Diagnostic] - Project Number: ${projNum}`);
  console.log(`[OAuth Diagnostic] - Client ID suffix: ...${clientIdSuffix}`);
  console.log(`[OAuth Diagnostic] - Client Secret loaded: true (length: ${process.env.GOOGLE_CLIENT_SECRET?.length || 0})`);
  console.log(`[OAuth Diagnostic] - Redirect URI in request: ${redirectUri}`);
  console.log(`[OAuth Diagnostic] - Scope: https://www.googleapis.com/auth/drive.file`);
  console.log(`[OAuth Diagnostic] - access_type: offline, prompt: consent, response_type: code`);
  console.log(`[OAuth Diagnostic] - State ID: ${stateId} (expires in 15m)`);

  if (req.query.json === 'true' || req.headers.accept?.includes('application/json')) {
    return res.json({ authUrl, redirectUri, state, stateId, expiresAt });
  }

  res.redirect(authUrl);
});

// Backward-compatible alias for auth URL
app.get('/api/drive/auth-url', (req, res) => {
  res.redirect('/api/google-drive/auth?json=true');
});

/**
 * GET /api/google-drive/debug
 * Provides a safe, sanitized diagnostic view of the OAuth configuration and live status.
 */
app.get('/api/google-drive/debug', (req, res) => {
  loadStoredCredentials();
  const hasClientId = Boolean(process.env.GOOGLE_CLIENT_ID);
  const hasClientSecret = Boolean(process.env.GOOGLE_CLIENT_SECRET);
  const hasRefreshToken = Boolean(process.env.GOOGLE_REFRESH_TOKEN);
  const projNum = hasClientId ? process.env.GOOGLE_CLIENT_ID.split('-')[0] : null;
  const clientIdSuffix = hasClientId ? process.env.GOOGLE_CLIENT_ID.slice(-25) : null;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || `${req.protocol}://${req.get('host')}/api/google-drive/callback`;
  const stateDiagnostics = oauthStateManager.getDiagnostics();

  res.json({
    timestamp: new Date().toISOString(),
    isFullyConfigured: Boolean(hasClientId && hasClientSecret && hasRefreshToken),
    oauth: {
      hasClientId,
      projectNumber: projNum,
      clientIdMasked: hasClientId ? `${projNum}-...${clientIdSuffix}` : null,
      hasClientSecret,
      clientSecretLength: process.env.GOOGLE_CLIENT_SECRET ? process.env.GOOGLE_CLIENT_SECRET.length : 0,
      hasRefreshToken,
      redirectUri,
      requiredScope: 'https://www.googleapis.com/auth/drive.file',
      stateManager: stateDiagnostics,
    },
    googleDriveService: {
      clientInitialized: Boolean(googleDriveService.driveClient),
      rootFolderId: process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '(Auto-resolve "Workly")',
    },
    quickChecks: {
      isGoogleDriveApiEnabled: 'Ensure Google Drive API is Enabled in Google Cloud Console under APIs & Services > Enabled APIs & services',
      isRedirectUriMatched: `Ensure "${redirectUri}" is added under Authorized redirect URIs in Google Cloud Console`,
      isTestUserAdded: 'If App Status is "Testing", ensure your Gmail account is added under OAuth consent screen > Test users',
    },
  });
});

/**
 * GET /api/google-drive/callback
 * Handles OAuth callback, validates state token, exchanges code for tokens, and persists refresh token.
 */
app.get('/api/google-drive/callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;

  console.log('[OAuth Diagnostic] /api/google-drive/callback hit:');
  console.log(`[OAuth Diagnostic] - Has code: ${Boolean(code)} ${code ? `(length: ${code.length})` : ''}`);
  console.log(`[OAuth Diagnostic] - Has state: ${Boolean(state)}`);
  console.log(`[OAuth Diagnostic] - Has error: ${Boolean(error)}`);
  console.log(`[OAuth Diagnostic] - Has session cookie: ${Boolean(req.cookies?.workly_oauth_state)}`);

  // Handle user cancellation / Google error response
  if (error) {
    console.error(`[OAuth Diagnostic] Google returned OAuth error: [${error}] - ${error_description || 'No description'}`);
    const userMsg = error === 'access_denied'
      ? 'Google Drive permission was denied or canceled by the user.'
      : `Google authorization failed: ${error} (${error_description || 'Access denied'}).`;
    return sendOAuthRedirect(req, res, {
      status: 'error',
      message: userMsg,
      statusCode: 400,
    });
  }

  // Validate state parameter
  if (!state) {
    console.warn('[OAuth Diagnostic] Missing OAuth state parameter.');
    return sendOAuthRedirect(req, res, {
      status: 'error',
      message: 'Missing OAuth state parameter. Please start authorization from the Connect Google Drive button in Workly.',
      statusCode: 400,
    });
  }

  const stateValidation = oauthStateManager.validateState(state, req, res);
  console.log(`[OAuth Diagnostic] - State token validation passed: ${stateValidation.valid}${stateValidation.code ? ` (${stateValidation.code})` : ''}`);

  if (!stateValidation.valid) {
    console.warn(`[OAuth Diagnostic] State validation failed: ${stateValidation.error}`);
    return sendOAuthRedirect(req, res, {
      status: 'error',
      message: stateValidation.error,
      statusCode: 400,
    });
  }

  if (!code) {
    console.warn('[OAuth Diagnostic] Authorization code missing from Google callback query.');
    return sendOAuthRedirect(req, res, {
      status: 'error',
      message: 'Missing authorization code parameter from Google.',
      statusCode: 400,
    });
  }

  try {
    const redirectUri =
      process.env.GOOGLE_REDIRECT_URI ||
      `${req.protocol}://${req.get('host')}/api/google-drive/callback`;

    console.log(`[OAuth Diagnostic] Exchanging code for tokens using redirectUri: ${redirectUri}`);

    const { google } = require('googleapis');
    const oauth2 = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      redirectUri
    );

    const { tokens } = await oauth2.getToken(code);
    console.log('[OAuth Diagnostic] Token exchange successfully completed:');
    console.log(`[OAuth Diagnostic] - Has access_token: ${Boolean(tokens.access_token)}`);
    console.log(`[OAuth Diagnostic] - Has refresh_token: ${Boolean(tokens.refresh_token)}`);
    console.log(`[OAuth Diagnostic] - Token scope: ${tokens.scope || 'none'}`);

    const effectiveRefreshToken = tokens.refresh_token || process.env.GOOGLE_REFRESH_TOKEN;

    if (tokens.refresh_token) {
      persistCredentials({ refreshToken: tokens.refresh_token });
      console.log('[OAuth Diagnostic] New refresh token securely stored in .credentials.json and environment.');
    } else if (process.env.GOOGLE_REFRESH_TOKEN) {
      console.log('[OAuth Diagnostic] Google did not return a new refresh token; successfully preserved existing valid GOOGLE_REFRESH_TOKEN.');
    } else {
      console.warn('[OAuth Diagnostic] Warning: Google did not return a refresh token and no prior refresh token was stored.');
    }

    if (!effectiveRefreshToken) {
      return sendOAuthRedirect(req, res, {
        status: 'error',
        message: 'No refresh token was returned by Google and none was previously stored. Please ensure you authorize with prompt=consent.',
        statusCode: 400,
      });
    }

    // Configure the Google OAuth client with the stored refresh token
    googleDriveService.initClient(effectiveRefreshToken);

    // Initialize Workly folder hierarchy asynchronously
    googleDriveService.ensureWorklyHierarchy().then((folders) => {
      console.log(`[OAuth Diagnostic] Google Drive Workly folder hierarchy ready: root=${folders?.rootFolderId}`);
    }).catch((hErr) => {
      console.warn('[server] Failed to auto-initialize Workly folder hierarchy:', hErr.message);
    });

    // Test connection
    let liveTest = null;
    try {
      liveTest = await googleDriveService.testConnection();
      console.log(`[OAuth Diagnostic] Live Google Drive API verification: connected=${liveTest.connected}, status=${liveTest.status}`);
    } catch (testErr) {
      console.error('[OAuth Diagnostic] Live Google Drive API test encountered error:', testErr.message);
    }

    return sendOAuthRedirect(req, res, {
      status: 'success',
      message: `Google Drive connected successfully! Connected as: ${liveTest?.authenticatedUser || 'Authorized User'}.`,
      userEmail: liveTest?.authenticatedUser,
      liveTest,
      statusCode: 200,
    });
  } catch (err) {
    console.error('[OAuth Diagnostic] Failed to exchange authorization code:', err);
    return sendOAuthRedirect(req, res, {
      status: 'error',
      message: `Failed to exchange authorization code: ${err.message}`,
      statusCode: 500,
    });
  }
});

// Backward-compatible alias for /oauth2callback
app.get('/oauth2callback', (req, res) => {
  const query = new URLSearchParams(req.query).toString();
  res.redirect(`/api/google-drive/callback?${query}`);
});

/**
 * GET /api/google-drive/test
 * Protected test endpoint verifying credentials, refresh token, API connectivity, and Workly folders.
 */
app.get('/api/google-drive/test', async (req, res) => {
  try {
    loadStoredCredentials();
    const result = await googleDriveService.testConnection();
    const statusCode = result.connected ? 200 : 400;
    res.status(statusCode).json(result);
  } catch (err) {
    res.status(500).json({
      connected: false,
      status: 'error',
      message: 'Unexpected error during Google Drive connectivity test: ' + err.message,
    });
  }
});

/**
 * GET /api/google-drive/status
 * Quick non-blocking status check for UI badges.
 */
app.get('/api/google-drive/status', (req, res) => {
  loadStoredCredentials();
  const hasClientId = Boolean(process.env.GOOGLE_CLIENT_ID);
  const hasClientSecret = Boolean(process.env.GOOGLE_CLIENT_SECRET);
  const hasRefreshToken = Boolean(process.env.GOOGLE_REFRESH_TOKEN);
  const isConfigured = hasClientId && hasClientSecret && hasRefreshToken;

  res.json({
    connected: isConfigured,
    hasCredentials: hasClientId && hasClientSecret,
    hasRefreshToken,
    rootFolderId: process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || null,
  });
});

/**
 * POST /api/google-drive/configure
 * Saves Client ID and Secret, updates Excel Settings & .env, and returns the Google Auth URL.
 */
app.post('/api/google-drive/configure', async (req, res) => {
  try {
    const userRole = req.headers['x-user-role'] || req.body.userRole || req.body.role;
    if (userRole && userRole !== 'admin') {
      return res.status(403).json({ error: 'Access denied: Only administrators can configure Google Drive integration.' });
    }

    const { clientId, clientSecret, rootFolderId } = req.body;
    if (!clientId || !clientSecret) {
      return res.status(400).json({ error: 'Client ID and Client Secret are required.' });
    }

    const cleanClientId = clientId.trim();
    const cleanClientSecret = clientSecret.trim();
    const cleanRootFolderId = (rootFolderId || '').trim();

    process.env.GOOGLE_CLIENT_ID = cleanClientId;
    process.env.GOOGLE_CLIENT_SECRET = cleanClientSecret;
    if (cleanRootFolderId) {
      process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = cleanRootFolderId;
    }

    // Persist credentials securely to process.env, .credentials.json, and .env (NO writes to tasks.xlsx)
    persistCredentials({
      clientId: cleanClientId,
      clientSecret: cleanClientSecret,
      rootFolderId: cleanRootFolderId,
    });

    googleDriveService.reloadCredentials();

    // Generate OAuth Authorization URL
    const redirectUri =
      process.env.GOOGLE_REDIRECT_URI ||
      `${req.protocol}://${req.get('host')}/api/google-drive/callback`;

    const { google } = require('googleapis');
    const oauth2 = new google.auth.OAuth2(
      cleanClientId,
      cleanClientSecret,
      redirectUri
    );

    const { state, stateId, expiresAt } = oauthStateManager.createState(req, res, {
      initiatedBy: 'configure_route',
    });

    const authUrl = oauth2.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: ['https://www.googleapis.com/auth/drive.file'],
      state,
    });

    res.json({
      success: true,
      message: 'Credentials configured. Please complete authorization in Google.',
      authUrl,
      stateId,
      expiresAt,
    });
  } catch (err) {
    console.error('Failed to configure Google Drive credentials:', err);
    res.status(500).json({ error: 'Failed to configure credentials: ' + err.message });
  }
});

// Production health check endpoint (reports runtime mode and cloud storage readiness without secrets)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'aimv-tech-portal-api',
    runtime: IS_SERVERLESS ? 'vercel-serverless' : 'node-express',
    nodeVersion: process.version,
    supabaseConfigured: supabaseClientManager.isConfigured(),
    timestamp: new Date().toISOString(),
  });
});

// Protect all API routes from falling through to the frontend SPA index.html
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
});

// Serve built React SPA assets + HTML5 History API fallback for standalone Node server (Vercel serves static dist via CDN)
const frontendDist = path.join(__dirname, '../frontend/vite-project/dist');
const frontendIndex = path.join(frontendDist, 'index.html');

if (!IS_SERVERLESS) {
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist, { index: 'index.html' }));
  }

  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/uploads') ||
      req.path.startsWith('/socket.io') ||
      req.path.startsWith('/assets/')
    ) {
      return res.status(404).json({ error: 'Resource not found' });
    }

    // Missing static file extensions (.js, .css, .png, etc.) should return 404, not index.html
    if (/\.[a-zA-Z0-9]{1,8}$/.test(req.path) && !req.path.endsWith('.html')) {
      return res.status(404).send('Asset not found');
    }

    if (fs.existsSync(frontendIndex)) {
      return res.sendFile(frontendIndex);
    }
    return res.status(503).send('Frontend build not found. Run "npm run build" first.');
  });
}

const PORT = process.env.PORT || 5000;
if (require.main === module && !IS_SERVERLESS) {
  ensureServerInitialized()
    .then(() => {
      server.listen(PORT, () => {
        console.log(`Backend server running on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('[server] Fatal initialization failure:', err);
      process.exit(1);
    });
}

module.exports = app;
module.exports.ensureServerInitialized = ensureServerInitialized;
