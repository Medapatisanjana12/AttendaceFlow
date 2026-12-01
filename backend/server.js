const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const googleDriveService = require('./googleDriveService');
const cloudStorageService = require('./cloudStorageService');
const emailService = require('./emailService');
const brevoService = require('./brevoService');
const oauthStateManager = require('./oauthStateManager');
const supabaseStorageService = require('./supabaseStorageService');
const supabaseClientManager = require('./supabaseClient');
const {
  initExcel,
  findUserByEmail,
  findUserByNameOrEmail,
  findUserById,
  findUserByActivationToken,
  updateUser,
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
} = require('./excelservice');

// Automatically load local .env if it exists
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach((line) => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const idx = trimmed.indexOf('=');
        if (idx !== -1) {
          const key = trimmed.slice(0, idx).trim();
          const val = trimmed.slice(idx + 1).trim().replace(/(^['"]|['"]$)/g, '');
          if (!process.env[key]) {
            process.env[key] = val;
          }
        }
      }
    });
  } catch (e) {
    console.warn('[server] Error reading .env file:', e.message);
  }
}

// Secure credential storage (isolated from tasks.xlsx to prevent workbook locking)
const CREDENTIALS_FILE = path.join(__dirname, '.credentials.json');

function loadStoredCredentials() {
  if (fs.existsSync(CREDENTIALS_FILE)) {
    try {
      const raw = fs.readFileSync(CREDENTIALS_FILE, 'utf8');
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
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:5000/api/google-drive/callback';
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
      } catch (_) {}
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

const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL.replace(/\/$/, '')] : []),
  ...(process.env.FRONTEND_BASE_URL ? [process.env.FRONTEND_BASE_URL.replace(/\/$/, '')] : []),
];

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
        return callback(null, true);
      }
      if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return callback(null, true);
      }
      return callback(null, true);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH'],
  },
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
        return callback(null, true);
      }
      if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return callback(null, true);
      }
      return callback(null, true);
    },
    credentials: true,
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

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads', express.static(uploadsDir));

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

function authenticateToken(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please log in to continue.' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired session token. Please log in again.' });
  }
}

function requireAdmin(req, res, next) {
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

app.post('/api/upload', (req, res) => {
  try {
    const { fileName, fileData } = req.body;
    if (!fileName || !fileData) {
      return res.status(400).json({ error: 'File name and file data are required' });
    }

    const base64Data = fileData.replace(/^data:[^;]+;base64,/, '');
    const cleanFileName = `${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const filePath = path.join(uploadsDir, cleanFileName);

    fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));

    const fileUrl = `/uploads/${cleanFileName}`;
    res.json({ url: fileUrl, fileName: cleanFileName });
  } catch (err) {
    console.error('File upload error:', err);
    res.status(500).json({ error: 'Failed to upload document' });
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

    // Check if account has been deactivated
    if (user.accountStatus && user.accountStatus === 'Deactivated') {
      return res.status(403).json({
        error: 'Your account has been deactivated. Please contact your company administrator.',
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

// GET /api/auth/verify-activation-token
app.get('/api/auth/verify-activation-token', async (req, res) => {
  try {
    const token = req.query.token || req.query.activationToken;
    if (!token) {
      return res.status(400).json({ valid: false, error: 'Activation token is required.' });
    }

    const user = await findUserByActivationToken(String(token).trim());
    if (!user) {
      return res.status(404).json({ valid: false, error: 'Invalid or expired activation link.' });
    }

    if (user.accountStatus === 'Deactivated') {
      return res.status(403).json({ valid: false, error: 'This employee account has been deactivated.' });
    }

    if (user.accountStatus === 'Active' && !user.activationToken) {
      return res.status(400).json({ valid: false, error: 'This account has already been activated. You may proceed to login.' });
    }

    if (user.tempPasswordExpiresAt) {
      const expiresAt = new Date(user.tempPasswordExpiresAt).getTime();
      if (Date.now() > expiresAt) {
        return res.status(400).json({
          valid: false,
          error: 'This activation link has expired. Please contact your company administrator to resend your onboarding email.',
        });
      }
    }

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
    console.error('Error verifying activation token:', err);
    res.status(500).json({ valid: false, error: 'Failed to verify activation token' });
  }
});

// POST /api/auth/activate-account
app.post('/api/auth/activate-account', async (req, res) => {
  try {
    const { token, newPassword, confirmPassword } = req.body;
    if (!token) {
      return res.status(400).json({ error: 'Activation token is required.' });
    }
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }
    if (confirmPassword && newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match.' });
    }

    const user = await findUserByActivationToken(String(token).trim());
    if (!user) {
      return res.status(404).json({ error: 'Invalid or expired activation link.' });
    }

    if (user.accountStatus === 'Deactivated') {
      return res.status(403).json({ error: 'Account has been deactivated. Please contact administrator.' });
    }

    if (user.tempPasswordExpiresAt) {
      const expiresAt = new Date(user.tempPasswordExpiresAt).getTime();
      if (Date.now() > expiresAt) {
        return res.status(400).json({
          error: 'This activation link has expired. Please contact your administrator to resend your onboarding email.',
        });
      }
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    const updatedUser = await updateUser(user.id, {
      passwordHash: newHash,
      accountStatus: 'Active',
      onboardingEmailStatus: 'Activated',
      activationToken: '',
      mustChangePassword: false,
      tempPasswordExpiresAt: '',
    });

    await addDocumentAuditLog({
      employeeId: user.id,
      action: 'ACCOUNT_ACTIVATED',
      performedBy: user.name,
      performedRole: user.role || 'user',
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
    console.error('Account activation error:', err);
    res.status(500).json({ error: err.message || 'Failed to activate account' });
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

app.post('/api/admin/employees', async (req, res) => {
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

    // 3. Generate secure, single-use, expiring activation token & token hash
    const rawActivationToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawActivationToken).digest('hex');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(); // 72 hours expiry
    const randomInitialPassword = crypto.randomBytes(24).toString('hex');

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

    // 5. Initial Audit Log
    await addDocumentAuditLog({
      employeeId: createdUser.id,
      action: 'EMPLOYEE_CREATED',
      performedBy: 'Admin',
      performedRole: 'admin',
      details: `Employee ${name} created in Pending Activation state. Activation link generated for personal email ${cleanPersonalEmail}.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
    });

    // 6. Record Initial Email Log entry
    await addEmailLog({
      employeeId: createdUser.id,
      recipientEmail: cleanPersonalEmail,
      subject: 'Welcome to AIMV Tech – Activate Your Employee Account',
      provider: 'brevo',
      status: 'Processing',
    });

    // 7. Dispatch Activation Email via Brevo API
    let emailResult = null;
    try {
      emailResult = await brevoService.sendActivationEmail({
        employeeName: createdUser.name,
        employeeId: createdUser.id || `EMP-${cleanUsername}`,
        personalEmail: cleanPersonalEmail,
        officialEmail: createdUser.email,
        username: cleanUsername,
        activationToken: rawActivationToken,
      });
    } catch (sendErr) {
      emailResult = {
        success: false,
        status: 'Failed',
        error: sendErr.message,
      };
    }

    // 8. Update database according to Brevo response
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
        action: 'EMAIL_ACCEPTED_BREVO',
        performedBy: 'Brevo API',
        performedRole: 'system',
        details: `Activation email accepted by Brevo for delivery to ${cleanPersonalEmail}. Message ID: ${emailResult.messageId || 'N/A'}.`,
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
        emailProvider: 'brevo',
        messageId: emailResult.messageId,
        recipientEmail: cleanPersonalEmail,
        message: `Employee ${createdUser.name} created successfully. Account activation email accepted by Brevo and dispatched to ${cleanPersonalEmail}.`,
      });
    } else {
      // Brevo send failed, but employee record is safely preserved for retry
      const failReason = emailResult?.error || 'Unknown email delivery error';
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
        performedBy: 'Brevo API',
        performedRole: 'system',
        details: `Failed to dispatch activation email to ${cleanPersonalEmail}: ${failReason}`,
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
        warning: `Employee record created, but Brevo activation email could not be sent: ${failReason}. You can retry anytime via 'Resend Activation Email'.`,
      });
    }
  } catch (err) {
    console.error('Error in employee creation workflow:', err);
    res.status(400).json({ error: err.message || 'Failed to create employee profile' });
  }
});

// Resend activation email handler
async function handleResendActivation(req, res) {
  try {
    const { id } = req.params;
    const user = await findUserById(id);
    if (!user) {
      return res.status(404).json({ error: 'Employee record not found.' });
    }

    const recipient = (user.personalEmail || user.email || '').trim().toLowerCase();
    if (!recipient) {
      return res.status(400).json({ error: 'No personal email address registered for this employee.' });
    }

    // Generate fresh single-use activation token & token hash
    const rawActivationToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawActivationToken).digest('hex');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();

    await updateUser(user.id, {
      activationToken: tokenHash,
      tempPasswordExpiresAt: expiresAt,
      onboardingEmailStatus: 'Processing',
    });

    await addEmailLog({
      employeeId: user.id,
      recipientEmail: recipient,
      subject: 'Welcome to AIMV Tech – Activate Your Employee Account',
      provider: 'brevo',
      status: 'Processing',
    });

    console.log(`[Admin] Resending activation email for employee ${user.name} (${recipient})`);

    const emailResult = await brevoService.sendActivationEmail({
      employeeName: user.name,
      employeeId: user.id || `EMP-${user.username}`,
      personalEmail: recipient,
      officialEmail: user.email,
      username: user.username,
      activationToken: rawActivationToken,
    });

    if (emailResult.success) {
      await updateUser(user.id, {
        onboardingEmailStatus: 'Accepted',
        onboardingEmailSentAt: new Date().toISOString(),
        brevoMessageId: emailResult.messageId || '',
      });

      await updateEmailLogStatus({
        recipientEmail: recipient,
        providerMessageId: emailResult.messageId || '',
        status: 'Accepted',
      });

      await addDocumentAuditLog({
        employeeId: user.id,
        action: 'EMAIL_RESENT_BREVO',
        performedBy: 'Admin',
        performedRole: 'admin',
        details: `Activation email re-sent via Brevo to ${recipient}. Message ID: ${emailResult.messageId || 'N/A'}.`,
        ipAddress: req.ip || req.headers['x-forwarded-for'] || '127.0.0.1',
      });

      io.to('admins').emit('user_modules_updated');

      return res.json({
        success: true,
        emailStatus: 'Accepted',
        messageId: emailResult.messageId,
        recipientEmail: recipient,
        message: `Activation email successfully re-sent to ${recipient} via Brevo.`,
      });
    } else {
      const failReason = emailResult.error || 'Failed to dispatch email via Brevo';
      await updateUser(user.id, {
        onboardingEmailStatus: 'Failed',
      });

      await updateEmailLogStatus({
        recipientEmail: recipient,
        status: 'Failed',
        failureReason: failReason,
      });

      return res.status(400).json({
        success: false,
        emailStatus: 'Failed',
        error: failReason,
      });
    }
  } catch (err) {
    console.error('Error resending activation email:', err);
    res.status(500).json({ error: err.message || 'Failed to resend activation email' });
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

// GET /api/brevo/status
app.get('/api/brevo/status', async (req, res) => {
  try {
    const diagnostics = await brevoService.getDiagnostics();
    res.json(diagnostics);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/webhooks/brevo
app.post('/api/webhooks/brevo', async (req, res) => {
  try {
    // 1. Verify webhook authenticity
    const verification = brevoService.verifyWebhook(req);
    if (!verification.verified) {
      console.warn('[Brevo Webhook] Authenticity check failed:', verification.error);
      return res.status(401).json({ error: verification.error });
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
    const { assignedTo, title, description, deadline, adminAttachment } = req.body;
    if (!assignedTo || !title) {
      return res.status(400).json({ error: 'Assigned user and title are required' });
    }

    const newTask = await addTask({
      assignedTo,
      title,
      description,
      deadline,
      adminAttachment: adminAttachment || '',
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
        } catch (_) {}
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

      // 6. Emit Real-Time Socket.io Updates
      io.to('admins').emit('attachment_uploaded', record);
      io.to('admins').emit('user_modules_updated');

      const assignedRoom = String(task.assignedTo).trim().toLowerCase();
      io.to(assignedRoom).emit('attachment_uploaded', record);
      if (task.assignedToEmail) {
        io.to(task.assignedToEmail.trim().toLowerCase()).emit('attachment_uploaded', record);
      }

      res.status(201).json(record);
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
    } catch (_) {}

    // 2. Fallback to Google Drive if not in Supabase Storage
    if (!streamObj && attachment.googleDriveFileId) {
      try {
        streamObj = await googleDriveService.getDownloadStream(attachment.googleDriveFileId);
      } catch (_) {}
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
  } catch (_) {}
}

// --- DEPARTMENT MANAGEMENT & DOCUMENT ROUTES (ADMIN ONLY) ---

// GET /api/departments
app.get('/api/departments', requireAdmin, async (req, res) => {
  try {
    const includeArchived = req.query.includeArchived !== 'false';
    const [departments, users, allDeptDocs] = await Promise.all([
      getAllDepartments({ includeArchived }),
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

    const { category, documentName, description } = req.body;
    const chosenCategory = category || 'Department Policy';

    const uploadRes = await supabaseStorageService.uploadDepartmentDocument({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      departmentId: dept.id,
      departmentName: dept.name,
      category: chosenCategory,
      description: description || '',
      uploadedBy: req.user.name || 'Admin',
    });

    const docRecord = await addDepartmentDocument({
      departmentId: dept.id,
      departmentName: dept.name,
      documentName: (documentName || req.file.originalname).trim(),
      originalFileName: req.file.originalname,
      category: chosenCategory,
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

    let authorized = false;
    const bearer = extractBearerToken(req);
    if (bearer) {
      try {
        const decoded = jwt.verify(bearer, JWT_SECRET);
        if (decoded.role === 'admin') authorized = true;
      } catch (_) {}
    }
    if (!authorized && token && expires && verifyDeptFileSignedToken(docId, token, expires)) {
      authorized = true;
    }

    if (!authorized) {
      return res.status(403).json({ error: 'Access denied: Admin authorization or valid signed token is required.' });
    }

    const doc = await getDepartmentDocumentById(docId);
    if (!doc) {
      return res.status(404).json({ error: 'Department document not found.' });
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
      } catch (_) {}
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
      } catch (_) {}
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
  const frontendBase =
    process.env.FRONTEND_BASE_URL ||
    process.env.FRONTEND_URL ||
    'http://localhost:5173';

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

const frontendDist = path.join(__dirname, '../frontend/vite-project/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      return res.sendFile(path.join(frontendDist, 'index.html'));
    }
    next();
  });
}

const PORT = process.env.PORT || 5000;
initExcel().then(async () => {
  // 1. Load Google Drive credentials from secure storage (.credentials.json / .env)
  loadStoredCredentials();

  // 2. Backward-compatible fallback: check Settings sheet only if still missing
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
      console.log('[server] Google Drive client initialized from stored credentials.');
    }
  } catch (err) {
    console.warn('[server] Error checking stored Google settings:', err.message);
  }

  server.listen(PORT, () => {
    console.log(`Backend server running on http://localhost:${PORT}`);
  });
});
