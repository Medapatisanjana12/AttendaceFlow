const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const supabaseClientManager = require('./supabaseClient');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const BUNDLED_FILE_PATH = path.join(__dirname, 'tasks.xlsx');
const FILE_PATH = process.env.WORKLY_EXCEL_PATH || (IS_SERVERLESS ? path.join(os.tmpdir(), 'tasks.xlsx') : BUNDLED_FILE_PATH);
const CLOUD_STATE_BUCKET = 'employee-documents';
const CLOUD_STATE_OBJECT = '_system_state/tasks.xlsx';
let lastCloudSyncMs = 0;
let lastKnownCloudUpdatedAt = '';
let lastCloudMetaCheckMs = 0;
let lastCloudMetaCheckedLockToken = null;
let startupCloudRestoreDone = false;

/**
 * Re-entrant Async Mutex using Node's native AsyncLocalStorage.
 * Ensures that all read and write operations to tasks.xlsx are serialized in strict FIFO order,
 * while allowing re-entrant calls within the same asynchronous call hierarchy without deadlock.
 */
class ReentrantAsyncMutex {
  constructor() {
    this._queue = [];
    this._locked = false;
    this._storage = new AsyncLocalStorage();
    this._currentOwner = null;
  }

  async runExclusive(fn) {
    const currentStore = this._storage.getStore();
    if (currentStore && currentStore === this._currentOwner) {
      // Re-entrant call in same async execution context: proceed directly
      return await fn();
    }

    const release = await this._acquire();
    const token = Symbol('excel-lock-token');
    this._currentOwner = token;

    try {
      return await this._storage.run(token, async () => {
        return await fn();
      });
    } finally {
      this._currentOwner = null;
      release();
    }
  }

  _acquire() {
    return new Promise((resolve) => {
      if (!this._locked) {
        this._locked = true;
        resolve(() => this._release());
      } else {
        this._queue.push(resolve);
      }
    });
  }

  _release() {
    if (this._queue.length > 0) {
      const next = this._queue.shift();
      next(() => this._release());
    } else {
      this._locked = false;
    }
  }
}

const excelMutex = new ReentrantAsyncMutex();

/**
 * Wrap any Excel operation in the global mutex.
 */
function withExcelLock(fn) {
  return excelMutex.runExclusive(fn);
}

/**
 * Executes a file operation with exponential backoff retry.
 * Handles transient Windows/OneDrive file locks (EBUSY, EPERM, EACCES, ETXTBSY, EAGAIN).
 */
async function withFileRetry(fn, maxRetries = 8, baseDelayMs = 120) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const isTransientLock =
        err.code === 'EBUSY' ||
        err.code === 'EPERM' ||
        err.code === 'EACCES' ||
        err.code === 'ETXTBSY' ||
        err.code === 'EAGAIN' ||
        (err.message &&
          (err.message.includes('EBUSY') ||
            err.message.includes('locked') ||
            err.message.includes('resource busy') ||
            err.message.includes('operation not permitted')));

      if (!isTransientLock || attempt === maxRetries) {
        throw err;
      }

      const delay = Math.round(
        baseDelayMs * Math.pow(1.8, attempt - 1) + Math.random() * 80
      );
      console.warn(
        `[excelservice] File access locked (${err.code || err.message}). Retrying attempt ${attempt}/${maxRetries} after ${delay}ms...`
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}

/**
 * Safely reads the Excel workbook using retry logic.
 */
async function safeReadFile(workbook, filePath = FILE_PATH) {
  return withFileRetry(async () => {
    await workbook.xlsx.readFile(filePath);
    return workbook;
  });
}

function isCloudWorkbookSyncEnabled() {
  return (
    !process.env.WORKLY_EXCEL_PATH &&
    String(process.env.DISABLE_CLOUD_WORKBOOK_SYNC || '').toLowerCase() !== 'true' &&
    supabaseClientManager.isConfigured()
  );
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

async function writeBufferAtomically(buffer, targetPath = FILE_PATH) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.cloud_restore_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    fs.writeFileSync(tmpPath, buffer);
    await withFileRetry(async () => {
      try {
        fs.renameSync(tmpPath, targetPath);
      } catch (_) {
        fs.copyFileSync(tmpPath, targetPath);
        try { fs.unlinkSync(tmpPath); } catch (_) {}
      }
    });
  } finally {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
  }
}

async function getCloudWorkbookMetadata() {
  const client = supabaseClientManager.getClient();
  if (!client) return null;
  try {
    const { data, error } = await withTimeout(
      client.storage.from(CLOUD_STATE_BUCKET).list('_system_state', { search: 'tasks.xlsx', limit: 10 }),
      5000,
      'Cloud workbook metadata check'
    );
    if (error || !Array.isArray(data)) return null;
    const entry = data.find((f) => f.name === 'tasks.xlsx');
    if (!entry) return null;
    const updatedAtStr = String(entry.updated_at || entry.created_at || '');
    const ts = Date.parse(updatedAtStr);
    return {
      updatedAt: updatedAtStr,
      updatedMs: Number.isFinite(ts) ? ts : 1,
    };
  } catch {
    return null;
  }
}

async function getCloudWorkbookUpdatedMs() {
  const meta = await getCloudWorkbookMetadata();
  return meta ? meta.updatedMs : 0;
}

async function restoreWorkbookFromCloud({ onlyIfNewer = false } = {}) {
  if (!isCloudWorkbookSyncEnabled()) return false;
  const client = supabaseClientManager.getClient();
  if (!client) return false;

  try {
    const meta = await getCloudWorkbookMetadata();
    if (onlyIfNewer) {
      if (!meta) return false;
      if (lastKnownCloudUpdatedAt && meta.updatedAt === lastKnownCloudUpdatedAt) {
        return false;
      }
      if (!lastKnownCloudUpdatedAt && meta.updatedMs <= lastCloudSyncMs) {
        return false;
      }
    }

    const { data, error } = await withTimeout(
      client.storage.from(CLOUD_STATE_BUCKET).download(CLOUD_STATE_OBJECT),
      8000,
      'Cloud workbook download'
    );
    if (error || !data) {
      return false;
    }

    const arrayBuf = await data.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length < 1024) return false;

    const verifyWb = new ExcelJS.Workbook();
    await verifyWb.xlsx.load(buf);
    if (!verifyWb.getWorksheet('Users')) {
      console.warn('[excelservice] Ignoring cloud workbook snapshot without Users sheet.');
      return false;
    }

    await writeBufferAtomically(buf, FILE_PATH);
    lastCloudSyncMs = Date.now();
    if (meta?.updatedAt) {
      lastKnownCloudUpdatedAt = meta.updatedAt;
    }
    console.log(`[excelservice] Restored tasks.xlsx from Supabase Storage (${buf.length} bytes).`);
    return true;
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (!msg.toLowerCase().includes('not found') && !msg.includes('404')) {
      console.warn('[excelservice] Cloud workbook restore skipped:', msg);
    }
    return false;
  }
}

async function syncWorkbookToCloud(filePath = FILE_PATH) {
  if (!isCloudWorkbookSyncEnabled() || filePath !== FILE_PATH || !fs.existsSync(filePath)) {
    return false;
  }
  const client = supabaseClientManager.getClient();
  if (!client) return false;

  try {
    const buf = fs.readFileSync(filePath);
    const { error } = await withTimeout(
      client.storage.from(CLOUD_STATE_BUCKET).upload(CLOUD_STATE_OBJECT, buf, {
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        cacheControl: '0',
        upsert: true,
      }),
      8000,
      'Cloud workbook upload'
    );
    if (error) {
      console.warn('[excelservice] Cloud workbook upload failed:', error.message || error);
      return false;
    }
    lastCloudSyncMs = Date.now();
    const meta = await getCloudWorkbookMetadata();
    if (meta?.updatedAt) {
      lastKnownCloudUpdatedAt = meta.updatedAt;
    }
    return true;
  } catch (err) {
    console.warn('[excelservice] Cloud workbook sync error:', err.message || err);
    return false;
  }
}

/**
 * Safely writes the Excel workbook using an atomic staging file pattern and retry logic.
 * This prevents data corruption and Windows/OneDrive sharing violations.
 */
async function safeWriteFile(workbook, filePath = FILE_PATH, { skipCloudSync = false } = {}) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(
    dir,
    `.tasks_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.tmp`
  );

  try {
    // 1. Write to temporary file with retry
    await withFileRetry(async () => {
      await workbook.xlsx.writeFile(tmpPath);
    });

    // 2. Atomically replace target file with retry for Windows/OneDrive locks
    await withFileRetry(async () => {
      try {
        fs.renameSync(tmpPath, filePath);
      } catch (renameErr) {
        // Fallback: Copy and unlink if rename hits Windows destination lock
        fs.copyFileSync(tmpPath, filePath);
        try {
          fs.unlinkSync(tmpPath);
        } catch (_) { }
      }
    });

    if (!skipCloudSync && filePath === FILE_PATH) {
      await syncWorkbookToCloud(filePath);
    }
  } catch (err) {
    // Always clean up temp file on failure
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (_) { }
    throw err;
  }
}

function getCellValueString(cell) {
  if (!cell || cell.value === null || cell.value === undefined) return '';
  const val = cell.value;
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number') return String(val);
  if (val instanceof Date) return Number.isFinite(val.getTime()) ? val.toISOString() : '';
  if (typeof val === 'object') {
    if (val.text) return String(val.text).trim();
    if (val.result) return String(val.result).trim();
    if (Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text).join('').trim();
    }
  }
  return String(val).trim();
}

let isInitialized = false;

function _ensureColumnHeaders(sheet, columns) {
  if (!sheet) return false;
  let changed = false;
  if (sheet.rowCount === 0) {
    sheet.columns = columns;
    return true;
  }
  const existing = new Set();
  sheet.getRow(1).eachCell((c) => existing.add(getCellValueString(c)));
  columns.forEach((col) => {
    if (!existing.has(col.header)) {
      const idx = sheet.columnCount + 1;
      sheet.getCell(1, idx).value = col.header;
      sheet.getColumn(idx).width = col.width;
      existing.add(col.header);
      changed = true;
    }
  });
  return changed;
}

function getTodayIstDateString() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function roundLeaveNum(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function ensureLeaveAndPerformanceSheets(workbook) {
  let changed = false;
  const currentYear = String(parseInt(getTodayIstDateString().slice(0, 4), 10) || new Date().getFullYear());
  const nowIso = new Date().toISOString();

  let leaveReqSheet = workbook.getWorksheet('LeaveRequests');
  if (!leaveReqSheet) {
    leaveReqSheet = workbook.addWorksheet('LeaveRequests');
    changed = true;
  }
  if (
    _ensureColumnHeaders(leaveReqSheet, [
      { header: 'id', key: 'id', width: 28 },
      { header: 'employeeId', key: 'employeeId', width: 22 },
      { header: 'employeeName', key: 'employeeName', width: 26 },
      { header: 'employeeCategory', key: 'employeeCategory', width: 18 },
      { header: 'leaveType', key: 'leaveType', width: 22 },
      { header: 'duration', key: 'duration', width: 14 },
      { header: 'startDate', key: 'startDate', width: 16 },
      { header: 'endDate', key: 'endDate', width: 16 },
      { header: 'totalDays', key: 'totalDays', width: 12 },
      { header: 'reason', key: 'reason', width: 42 },
      { header: 'status', key: 'status', width: 14 },
      { header: 'appliedAt', key: 'appliedAt', width: 26 },
      { header: 'reviewedBy', key: 'reviewedBy', width: 24 },
      { header: 'reviewedAt', key: 'reviewedAt', width: 26 },
      { header: 'adminComment', key: 'adminComment', width: 40 },
      { header: 'leaveYear', key: 'leaveYear', width: 12 },
    ])
  ) {
    changed = true;
  }

  let policySheet = workbook.getWorksheet('LeavePolicies');
  if (!policySheet) {
    policySheet = workbook.addWorksheet('LeavePolicies');
    changed = true;
  }
  if (
    _ensureColumnHeaders(policySheet, [
      { header: 'id', key: 'id', width: 26 },
      { header: 'employeeCategory', key: 'employeeCategory', width: 18 },
      { header: 'leaveYear', key: 'leaveYear', width: 12 },
      { header: 'annualEntitlementDays', key: 'annualEntitlementDays', width: 22 },
      { header: 'attendanceWeight', key: 'attendanceWeight', width: 18 },
      { header: 'taskWeight', key: 'taskWeight', width: 16 },
      { header: 'allowRetrospective', key: 'allowRetrospective', width: 18 },
      { header: 'excellentThreshold', key: 'excellentThreshold', width: 18 },
      { header: 'goodThreshold', key: 'goodThreshold', width: 16 },
      { header: 'averageThreshold', key: 'averageThreshold', width: 18 },
      { header: 'createdAt', key: 'createdAt', width: 26 },
      { header: 'updatedAt', key: 'updatedAt', width: 26 },
      { header: 'updatedBy', key: 'updatedBy', width: 22 },
    ])
  ) {
    changed = true;
  }
  if (policySheet.rowCount <= 1) {
    policySheet.addRow([
      `pol_exp_${currentYear}`,
      'EXPERIENCED',
      currentYear,
      '14.5',
      '50',
      '50',
      'false',
      '90',
      '75',
      '60',
      nowIso,
      nowIso,
      'System Default',
    ]);
    policySheet.addRow([
      `pol_int_${currentYear}`,
      'INTERN',
      currentYear,
      '14.5',
      '50',
      '50',
      'false',
      '90',
      '75',
      '60',
      nowIso,
      nowIso,
      'System Default',
    ]);
    changed = true;
  }

  let auditSheet = workbook.getWorksheet('LeaveAuditLogs');
  if (!auditSheet) {
    auditSheet = workbook.addWorksheet('LeaveAuditLogs');
    changed = true;
  }
  if (
    _ensureColumnHeaders(auditSheet, [
      { header: 'id', key: 'id', width: 28 },
      { header: 'leaveRequestId', key: 'leaveRequestId', width: 28 },
      { header: 'employeeId', key: 'employeeId', width: 22 },
      { header: 'previousStatus', key: 'previousStatus', width: 16 },
      { header: 'newStatus', key: 'newStatus', width: 16 },
      { header: 'action', key: 'action', width: 22 },
      { header: 'actionBy', key: 'actionBy', width: 24 },
      { header: 'actionAt', key: 'actionAt', width: 26 },
      { header: 'comments', key: 'comments', width: 42 },
      { header: 'balanceImpact', key: 'balanceImpact', width: 28 },
    ])
  ) {
    changed = true;
  }

  let holidaySheet = workbook.getWorksheet('CompanyHolidays');
  if (!holidaySheet) {
    holidaySheet = workbook.addWorksheet('CompanyHolidays');
    changed = true;
  }
  if (
    _ensureColumnHeaders(holidaySheet, [
      { header: 'id', key: 'id', width: 26 },
      { header: 'holidayDate', key: 'holidayDate', width: 16 },
      { header: 'holidayName', key: 'holidayName', width: 34 },
      { header: 'leaveYear', key: 'leaveYear', width: 12 },
      { header: 'createdAt', key: 'createdAt', width: 26 },
      { header: 'createdBy', key: 'createdBy', width: 24 },
    ])
  ) {
    changed = true;
  }

  let notifSheet = workbook.getWorksheet('Notifications');
  if (!notifSheet) {
    notifSheet = workbook.addWorksheet('Notifications');
    changed = true;
  }
  if (
    _ensureColumnHeaders(notifSheet, [
      { header: 'id', key: 'id', width: 28 },
      { header: 'recipientRole', key: 'recipientRole', width: 16 },
      { header: 'recipientEmployeeId', key: 'recipientEmployeeId', width: 22 },
      { header: 'type', key: 'type', width: 24 },
      { header: 'title', key: 'title', width: 34 },
      { header: 'message', key: 'message', width: 65 },
      { header: 'relatedId', key: 'relatedId', width: 28 },
      { header: 'isRead', key: 'isRead', width: 10 },
      { header: 'createdAt', key: 'createdAt', width: 26 },
    ])
  ) {
    changed = true;
  }

  // Sheet 24: PasswordResetTokens
  let resetSheet = workbook.getWorksheet('PasswordResetTokens');
  if (!resetSheet) {
    resetSheet = workbook.addWorksheet('PasswordResetTokens');
    changed = true;
  }
  if (
    _ensureColumnHeaders(resetSheet, [
      { header: 'id', key: 'id', width: 28 },
      { header: 'userId', key: 'userId', width: 22 },
      { header: 'email', key: 'email', width: 32 },
      { header: 'tokenHash', key: 'tokenHash', width: 66 },
      { header: 'expiresAt', key: 'expiresAt', width: 28 },
      { header: 'usedAt', key: 'usedAt', width: 28 },
      { header: 'createdAt', key: 'createdAt', width: 28 },
      { header: 'requestedIp', key: 'requestedIp', width: 24 },
    ])
  ) {
    changed = true;
  }

  return changed;
}

/**
 * Internal initialization function, executed inside mutex.
 */
async function ensureInitializedInternal() {
  if (isInitialized && fs.existsSync(FILE_PATH)) {
    if (IS_SERVERLESS) {
      const currentLockToken = excelMutex._currentOwner;
      if (!currentLockToken || currentLockToken !== lastCloudMetaCheckedLockToken) {
        lastCloudMetaCheckedLockToken = currentLockToken || Symbol('anon-check');
        await _refreshFromCloudOnRead({ forceCheck: true });
      }
    }
    return;
  }

  let restoredFromCloud = false;
  if (!startupCloudRestoreDone) {
    startupCloudRestoreDone = true;
    restoredFromCloud = await restoreWorkbookFromCloud({ onlyIfNewer: false });
  }

  // On serverless cold starts, seed writable /tmp/tasks.xlsx from read-only bundled tasks.xlsx ONLY if no persistent cloud workbook exists
  if (!restoredFromCloud && IS_SERVERLESS && !fs.existsSync(FILE_PATH) && fs.existsSync(BUNDLED_FILE_PATH)) {
    try {
      await writeBufferAtomically(fs.readFileSync(BUNDLED_FILE_PATH), FILE_PATH);
      console.log('[excelservice] Seeded temporary serverless workbook from bundled tasks.xlsx');
    } catch (seedErr) {
      console.warn('[excelservice] Could not copy bundled tasks.xlsx to temp directory:', seedErr.message);
    }
  }

  if (!fs.existsSync(FILE_PATH)) {
    const workbook = new ExcelJS.Workbook();
    // Sheet 1: Tasks
    const taskSheet = workbook.addWorksheet('Tasks');
    taskSheet.columns = [
      { header: 'id', key: 'id', width: 20 },
      { header: 'assignedTo', key: 'assignedTo', width: 25 },
      { header: 'title', key: 'title', width: 30 },
      { header: 'description', key: 'description', width: 40 },
      { header: 'status', key: 'status', width: 15 },
      { header: 'updatedAt', key: 'updatedAt', width: 25 },
      { header: 'userNote', key: 'userNote', width: 40 },
      { header: 'proofAttachment', key: 'proofAttachment', width: 45 },
      { header: 'assignedToEmail', key: 'assignedToEmail', width: 30 },
      { header: 'adminFeedback', key: 'adminFeedback', width: 45 },
      { header: 'deadline', key: 'deadline', width: 30 },
      { header: 'completedAt', key: 'completedAt', width: 30 },
      { header: 'createdAt', key: 'createdAt', width: 30 },
      { header: 'adminAttachment', key: 'adminAttachment', width: 45 },
      { header: 'adminChecked', key: 'adminChecked', width: 20 },
    ];

    // Sheet 2: Users
    const userSheet = workbook.addWorksheet('Users');
    userSheet.columns = [
      { header: 'id', key: 'id', width: 20 },
      { header: 'name', key: 'name', width: 25 },
      { header: 'email', key: 'email', width: 30 },
      { header: 'passwordHash', key: 'passwordHash', width: 65 },
      { header: 'role', key: 'role', width: 15 },
      { header: 'username', key: 'username', width: 25 },
      { header: 'department', key: 'department', width: 25 },
      { header: 'position', key: 'position', width: 28 },
      { header: 'joiningDate', key: 'joiningDate', width: 20 },
      { header: 'contactNumber', key: 'contactNumber', width: 22 },
      { header: 'resume', key: 'resume', width: 45 },
      { header: 'personalEmail', key: 'personalEmail', width: 30 },
      { header: 'accountStatus', key: 'accountStatus', width: 18 },
      { header: 'mustChangePassword', key: 'mustChangePassword', width: 20 },
      { header: 'tempPasswordExpiresAt', key: 'tempPasswordExpiresAt', width: 25 },
      { header: 'activationToken', key: 'activationToken', width: 40 },
      { header: 'onboardingEmailStatus', key: 'onboardingEmailStatus', width: 22 },
      { header: 'onboardingEmailSentAt', key: 'onboardingEmailSentAt', width: 25 },
      { header: 'brevoMessageId', key: 'brevoMessageId', width: 40 },
      { header: 'tokenVersion', key: 'tokenVersion', width: 16 },
      { header: 'registrationDate', key: 'registrationDate', width: 25 },
      { header: 'approvedAt', key: 'approvedAt', width: 25 },
      { header: 'approvedBy', key: 'approvedBy', width: 30 },
      { header: 'rejectedAt', key: 'rejectedAt', width: 25 },
      { header: 'rejectedBy', key: 'rejectedBy', width: 30 },
      { header: 'rejectionReason', key: 'rejectionReason', width: 40 },
      { header: 'employeeCode', key: 'employeeCode', width: 18 },
    ];

    // Seed default Admin account
    const defaultAdminHash = await bcrypt.hash('admin123', 10);
    userSheet.addRow(['1', 'Company Administrator', 'admin@company.com', defaultAdminHash, 'admin', 'admin', 'Management', 'System Administrator', '2023-01-15', '+1 555-0100', '', 'admin@company.com', 'Approved', 'false', '', '', 'Admin Approved', new Date().toISOString(), '', '1', '2023-01-15T00:00:00.000Z', '2023-01-15T00:00:00.000Z', 'System', '', '', '', 'ADMIN-01']);

    // Sheet 3: Attachments
    const attachmentSheet = workbook.addWorksheet('Attachments');
    attachmentSheet.columns = [
      { header: 'Attachment_ID', key: 'Attachment_ID', width: 25 },
      { header: 'Task_ID', key: 'Task_ID', width: 25 },
      { header: 'File_Name', key: 'File_Name', width: 35 },
      { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
      { header: 'File_Type', key: 'File_Type', width: 25 },
      { header: 'File_Size', key: 'File_Size', width: 18 },
      { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
      { header: 'Uploaded_Role', key: 'Uploaded_Role', width: 18 },
      { header: 'Upload_Direction', key: 'Upload_Direction', width: 22 },
      { header: 'Google_Drive_File_ID', key: 'Google_Drive_File_ID', width: 38 },
      { header: 'Google_Drive_Folder_ID', key: 'Google_Drive_Folder_ID', width: 38 },
      { header: 'Uploaded_Date', key: 'Uploaded_Date', width: 25 },
      { header: 'Description', key: 'Description', width: 45 },
    ];

    // Sheet 4: Settings
    const settingsSheet = workbook.addWorksheet('Settings');
    settingsSheet.columns = [
      { header: 'Key', key: 'Key', width: 30 },
      { header: 'Value', key: 'Value', width: 60 },
      { header: 'Updated_At', key: 'Updated_At', width: 25 },
    ];

    // Sheet 5: EmployeeDocuments
    const employeeDocsSheet = workbook.addWorksheet('EmployeeDocuments');
    employeeDocsSheet.columns = [
      { header: 'Document_ID', key: 'Document_ID', width: 25 },
      { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
      { header: 'Document_Name', key: 'Document_Name', width: 35 },
      { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
      { header: 'Category', key: 'Category', width: 25 },
      { header: 'Document_Type', key: 'Document_Type', width: 28 },
      { header: 'Description', key: 'Description', width: 45 },
      { header: 'File_Type', key: 'File_Type', width: 25 },
      { header: 'File_Size', key: 'File_Size', width: 18 },
      { header: 'Google_Drive_File_ID', key: 'Google_Drive_File_ID', width: 38 },
      { header: 'Google_Drive_Folder_ID', key: 'Google_Drive_Folder_ID', width: 38 },
      { header: 'Cloud_Storage_Path', key: 'Cloud_Storage_Path', width: 45 },
      { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
      { header: 'Uploaded_Date', key: 'Uploaded_Date', width: 25 },
      { header: 'Visibility', key: 'Visibility', width: 22 },
      { header: 'Access_Permissions', key: 'Access_Permissions', width: 22 },
    ];

    // Sheet 6: DocumentAuditLogs
    const auditLogsSheet = workbook.addWorksheet('DocumentAuditLogs');
    auditLogsSheet.columns = [
      { header: 'Log_ID', key: 'Log_ID', width: 25 },
      { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
      { header: 'Document_ID', key: 'Document_ID', width: 25 },
      { header: 'Action', key: 'Action', width: 25 },
      { header: 'Performed_By', key: 'Performed_By', width: 25 },
      { header: 'Performed_Role', key: 'Performed_Role', width: 18 },
      { header: 'Timestamp', key: 'Timestamp', width: 25 },
      { header: 'Details', key: 'Details', width: 50 },
      { header: 'IP_Address', key: 'IP_Address', width: 20 },
    ];

    // Sheet 7: Departments
    const deptSheet = workbook.addWorksheet('Departments');
    deptSheet.columns = [
      { header: 'Department_ID', key: 'Department_ID', width: 25 },
      { header: 'Name', key: 'Name', width: 32 },
      { header: 'Code', key: 'Code', width: 18 },
      { header: 'Description', key: 'Description', width: 50 },
      { header: 'Head_Name', key: 'Head_Name', width: 28 },
      { header: 'Head_Email', key: 'Head_Email', width: 32 },
      { header: 'Contact_Info', key: 'Contact_Info', width: 35 },
      { header: 'Status', key: 'Status', width: 15 },
      { header: 'Created_At', key: 'Created_At', width: 25 },
      { header: 'Updated_At', key: 'Updated_At', width: 25 },
    ];
    const seedNow = new Date().toISOString();
    deptSheet.addRow(['dept-it', 'Information Technology', 'IT', 'Software development, bug fixes, architecture & infrastructure', 'Engineering Lead', 'it-head@aimarkvent.com', 'it-dept@aimarkvent.com', 'Active', seedNow, seedNow]);
    deptSheet.addRow(['dept-hrd', 'Human Resource Development', 'HRD', 'Talent management, compliance, onboarding, employee records & team performance', 'HR Director', 'hr-director@aimarkvent.com', 'hrd@aimarkvent.com', 'Active', seedNow, seedNow]);
    deptSheet.addRow(['dept-marketing', 'Marketing & Growth', 'Marketing', 'Brand visibility, campaigns, digital outreach & client proposals', 'Marketing Lead', 'marketing-head@aimarkvent.com', 'marketing@aimarkvent.com', 'Active', seedNow, seedNow]);
    deptSheet.addRow(['dept-finance', 'Finance', 'Finance', 'Company financial statements, invoices, tax/GST filings, budgets, payroll & audit documents', 'Finance Head', 'finance-head@aimarkvent.com', 'finance@aimarkvent.com', 'Active', seedNow, seedNow]);

    // Sheet 8: DepartmentDocuments
    const deptDocsSheet = workbook.addWorksheet('DepartmentDocuments');
    deptDocsSheet.columns = [
      { header: 'Document_ID', key: 'Document_ID', width: 28 },
      { header: 'Department_ID', key: 'Department_ID', width: 25 },
      { header: 'Department_Name', key: 'Department_Name', width: 32 },
      { header: 'Document_Name', key: 'Document_Name', width: 35 },
      { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
      { header: 'Category', key: 'Category', width: 25 },
      { header: 'Bucket_Name', key: 'Bucket_Name', width: 25 },
      { header: 'Storage_Path', key: 'Storage_Path', width: 55 },
      { header: 'File_Type', key: 'File_Type', width: 25 },
      { header: 'File_Size', key: 'File_Size', width: 18 },
      { header: 'Description', key: 'Description', width: 45 },
      { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
      { header: 'Uploaded_At', key: 'Uploaded_At', width: 25 },
      { header: 'Updated_At', key: 'Updated_At', width: 25 },
    ];

    // Sheet 9: OfficeLocations
    const officeLocSheet = workbook.addWorksheet('OfficeLocations');
    officeLocSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'office_name', key: 'office_name', width: 32 },
      { header: 'latitude', key: 'latitude', width: 18 },
      { header: 'longitude', key: 'longitude', width: 18 },
      { header: 'registration_accuracy_meters', key: 'registration_accuracy_meters', width: 25 },
      { header: 'allowed_radius_meters', key: 'allowed_radius_meters', width: 22 },
      { header: 'is_active', key: 'is_active', width: 12 },
      { header: 'registered_by', key: 'registered_by', width: 25 },
      { header: 'created_at', key: 'created_at', width: 26 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
    ];

    // Sheet 10: AttendanceRecords
    const attRecordsSheet = workbook.addWorksheet('AttendanceRecords');
    attRecordsSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'employee_id', key: 'employee_id', width: 22 },
      { header: 'employee_name', key: 'employee_name', width: 28 },
      { header: 'employee_email', key: 'employee_email', width: 32 },
      { header: 'department', key: 'department', width: 18 },
      { header: 'attendance_date', key: 'attendance_date', width: 16 },
      { header: 'check_in_at', key: 'check_in_at', width: 26 },
      { header: 'check_out_at', key: 'check_out_at', width: 26 },
      { header: 'status', key: 'status', width: 18 },
      { header: 'check_in_distance_meters', key: 'check_in_distance_meters', width: 22 },
      { header: 'check_out_distance_meters', key: 'check_out_distance_meters', width: 22 },
      { header: 'created_at', key: 'created_at', width: 26 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
    ];

    // Sheet 11: AttendanceVerifications (NO RAW EMPLOYEE LAT/LNG)
    const attVerifSheet = workbook.addWorksheet('AttendanceVerifications');
    attVerifSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'attendance_id', key: 'attendance_id', width: 28 },
      { header: 'employee_id', key: 'employee_id', width: 22 },
      { header: 'event_type', key: 'event_type', width: 16 },
      { header: 'gps_verified', key: 'gps_verified', width: 14 },
      { header: 'gps_accuracy_meters', key: 'gps_accuracy_meters', width: 20 },
      { header: 'distance_from_office_meters', key: 'distance_from_office_meters', width: 24 },
      { header: 'qr_verified', key: 'qr_verified', width: 14 },
      { header: 'verification_status', key: 'verification_status', width: 18 },
      { header: 'failure_reason', key: 'failure_reason', width: 48 },
      { header: 'verified_at', key: 'verified_at', width: 26 },
    ];

    // Sheet 12: QrTokens
    const qrSheet = workbook.addWorksheet('QrTokens');
    qrSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'token_hash', key: 'token_hash', width: 66 },
      { header: 'office_id', key: 'office_id', width: 28 },
      { header: 'expires_at', key: 'expires_at', width: 26 },
      { header: 'is_used', key: 'is_used', width: 12 },
      { header: 'used_at', key: 'used_at', width: 26 },
      { header: 'used_by', key: 'used_by', width: 25 },
      { header: 'created_at', key: 'created_at', width: 26 },
    ];

    // Sheet 13: AttendanceSettings
    const attSettingsSheet = workbook.addWorksheet('AttendanceSettings');
    attSettingsSheet.columns = [
      { header: 'id', key: 'id', width: 16 },
      { header: 'office_start_time', key: 'office_start_time', width: 18 },
      { header: 'office_end_time', key: 'office_end_time', width: 18 },
      { header: 'timezone', key: 'timezone', width: 24 },
      { header: 'late_grace_period_minutes', key: 'late_grace_period_minutes', width: 26 },
      { header: 'early_departure_grace_period_minutes', key: 'early_departure_grace_period_minutes', width: 32 },
      { header: 'updated_by', key: 'updated_by', width: 24 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
    ];
    attSettingsSheet.addRow(['default', '10:00', '19:00', 'Asia/Kolkata', '0', '0', 'System Default', new Date().toISOString()]);

    // Sheet 14: EmployeeProfiles (HRD Category Classification)
    const empProfilesSheet = workbook.addWorksheet('EmployeeProfiles');
    empProfilesSheet.columns = [
      { header: 'employee_id', key: 'employee_id', width: 24 },
      { header: 'employee_category', key: 'employee_category', width: 20 },
      { header: 'date_of_birth', key: 'date_of_birth', width: 16 },
      { header: 'gender', key: 'gender', width: 14 },
      { header: 'residential_address', key: 'residential_address', width: 45 },
      { header: 'reporting_manager', key: 'reporting_manager', width: 26 },
      { header: 'updated_by', key: 'updated_by', width: 24 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
      { header: 'current_address', key: 'current_address', width: 45 },
      { header: 'permanent_address', key: 'permanent_address', width: 45 },
      { header: 'college_id', key: 'college_id', width: 24 },
      { header: 'pan_number', key: 'pan_number', width: 18 },
      { header: 'aadhaar_number', key: 'aadhaar_number', width: 18 },
      { header: 'salary', key: 'salary', width: 16 },
      { header: 'employment_type', key: 'employment_type', width: 22 },
      { header: 'college_name', key: 'college_name', width: 34 },
      { header: 'university_name', key: 'university_name', width: 32 },
    ];

    // Sheet 15: InternDetails
    const internSheet = workbook.addWorksheet('InternDetails');
    internSheet.columns = [
      { header: 'employee_id', key: 'employee_id', width: 24 },
      { header: 'father_name', key: 'father_name', width: 26 },
      { header: 'father_contact', key: 'father_contact', width: 20 },
      { header: 'father_email', key: 'father_email', width: 28 },
      { header: 'mother_name', key: 'mother_name', width: 26 },
      { header: 'mother_contact', key: 'mother_contact', width: 20 },
      { header: 'mother_email', key: 'mother_email', width: 28 },
      { header: 'college_name', key: 'college_name', width: 34 },
      { header: 'university_name', key: 'university_name', width: 32 },
      { header: 'course', key: 'course', width: 24 },
      { header: 'specialization', key: 'specialization', width: 26 },
      { header: 'academic_year', key: 'academic_year', width: 18 },
      { header: 'graduation_year', key: 'graduation_year', width: 18 },
      { header: 'college_address', key: 'college_address', width: 40 },
      { header: 'college_contact', key: 'college_contact', width: 24 },
      { header: 'internship_start_date', key: 'internship_start_date', width: 20 },
      { header: 'internship_end_date', key: 'internship_end_date', width: 20 },
      { header: 'assigned_department', key: 'assigned_department', width: 20 },
      { header: 'reporting_manager', key: 'reporting_manager', width: 24 },
      { header: 'internship_role', key: 'internship_role', width: 26 },
      { header: 'internship_status', key: 'internship_status', width: 18 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
      { header: 'stipend', key: 'stipend', width: 16 },
    ];

    // Sheet 16: PreviousEmployment
    const prevEmpSheet = workbook.addWorksheet('PreviousEmployment');
    prevEmpSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'employee_id', key: 'employee_id', width: 24 },
      { header: 'company_name', key: 'company_name', width: 32 },
      { header: 'company_location', key: 'company_location', width: 26 },
      { header: 'designation', key: 'designation', width: 28 },
      { header: 'department', key: 'department', width: 22 },
      { header: 'employment_start_date', key: 'employment_start_date', width: 20 },
      { header: 'employment_end_date', key: 'employment_end_date', width: 20 },
      { header: 'reason_for_leaving', key: 'reason_for_leaving', width: 38 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
    ];

    // Sheet 17: ProfessionalReferences
    const profRefSheet = workbook.addWorksheet('ProfessionalReferences');
    profRefSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'employee_id', key: 'employee_id', width: 24 },
      { header: 'reference_index', key: 'reference_index', width: 16 },
      { header: 'reference_name', key: 'reference_name', width: 28 },
      { header: 'designation', key: 'designation', width: 28 },
      { header: 'company_name', key: 'company_name', width: 28 },
      { header: 'relationship', key: 'relationship', width: 24 },
      { header: 'contact_number', key: 'contact_number', width: 22 },
      { header: 'official_email', key: 'official_email', width: 32 },
      { header: 'updated_at', key: 'updated_at', width: 26 },
    ];

    // Sheet 18: OfficeQrCodes (Permanent Office QR Codes)
    const officeQrSheet = workbook.addWorksheet('OfficeQrCodes');
    officeQrSheet.columns = [
      { header: 'id', key: 'id', width: 28 },
      { header: 'office_id', key: 'office_id', width: 28 },
      { header: 'qr_label', key: 'qr_label', width: 34 },
      { header: 'token_hash', key: 'token_hash', width: 66 },
      { header: 'qr_token', key: 'qr_token', width: 48 },
      { header: 'is_active', key: 'is_active', width: 12 },
      { header: 'created_by', key: 'created_by', width: 24 },
      { header: 'created_at', key: 'created_at', width: 26 },
      { header: 'deactivated_at', key: 'deactivated_at', width: 26 },
    ];

    ensureLeaveAndPerformanceSheets(workbook);

    await safeWriteFile(workbook);
    console.log('[excelservice] Created tasks.xlsx with Tasks, Users, Attachments, Settings, EmployeeDocuments, and DocumentAuditLogs sheets');
  } else {
    try {
      const workbook = new ExcelJS.Workbook(); 
      await safeReadFile(workbook);
      let needsSave = false;

      const taskSheet = workbook.getWorksheet('Tasks');
      if (taskSheet) {
        if (taskSheet.getCell(1, 7).value !== 'userNote') {
          taskSheet.getCell(1, 7).value = 'userNote';
          taskSheet.getColumn(7).width = 40;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 8).value !== 'proofAttachment') {
          taskSheet.getCell(1, 8).value = 'proofAttachment';
          taskSheet.getColumn(8).width = 45;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 9).value !== 'assignedToEmail') {
          taskSheet.getCell(1, 9).value = 'assignedToEmail';
          taskSheet.getColumn(9).width = 30;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 10).value !== 'adminFeedback') {
          taskSheet.getCell(1, 10).value = 'adminFeedback';
          taskSheet.getColumn(10).width = 45;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 11).value !== 'deadline') {
          taskSheet.getCell(1, 11).value = 'deadline';
          taskSheet.getColumn(11).width = 30;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 12).value !== 'completedAt') {
          taskSheet.getCell(1, 12).value = 'completedAt';
          taskSheet.getColumn(12).width = 30;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 13).value !== 'createdAt') {
          taskSheet.getCell(1, 13).value = 'createdAt';
          taskSheet.getColumn(13).width = 30;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 14).value !== 'adminAttachment') {
          taskSheet.getCell(1, 14).value = 'adminAttachment';
          taskSheet.getColumn(14).width = 45;
          needsSave = true;
        }
        if (taskSheet.getCell(1, 15).value !== 'adminChecked') {
          taskSheet.getCell(1, 15).value = 'adminChecked';
          taskSheet.getColumn(15).width = 20;
          needsSave = true;
        }
      }

      const userSheet = workbook.getWorksheet('Users');
      if (!userSheet) {
        const newUsersSheet = workbook.addWorksheet('Users');
        newUsersSheet.columns = [
          { header: 'id', key: 'id', width: 20 },
          { header: 'name', key: 'name', width: 25 },
          { header: 'email', key: 'email', width: 30 },
          { header: 'passwordHash', key: 'passwordHash', width: 65 },
          { header: 'role', key: 'role', width: 15 },
          { header: 'username', key: 'username', width: 25 },
          { header: 'department', key: 'department', width: 25 },
          { header: 'position', key: 'position', width: 28 },
          { header: 'joiningDate', key: 'joiningDate', width: 20 },
          { header: 'contactNumber', key: 'contactNumber', width: 22 },
          { header: 'resume', key: 'resume', width: 45 },
        ];
        const defaultAdminHash = await bcrypt.hash('admin123', 10);
        newUsersSheet.addRow(['1', 'Company Administrator', 'admin@company.com', defaultAdminHash, 'admin', 'admin', 'Management', 'System Administrator', '2023-01-15', '+1 555-0100', '']);
        needsSave = true;
      } else {
        if (userSheet.getCell(1, 6).value !== 'username') {
          userSheet.getCell(1, 6).value = 'username';
          userSheet.getColumn(6).width = 25;
          needsSave = true;
        }
        if (userSheet.getCell(1, 7).value !== 'department') {
          userSheet.getCell(1, 7).value = 'department';
          userSheet.getColumn(7).width = 25;
          userSheet.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            if (!row.getCell(7).value) {
              const uRole = getCellValueString(row.getCell(5));
              if (uRole === 'admin') {
                row.getCell(7).value = 'Management';
              } else {
                row.getCell(7).value = 'IT';
              }
            }
          });
          needsSave = true;
        }

        if (userSheet.getCell(1, 8).value !== 'position') {
          userSheet.getCell(1, 8).value = 'position';
          userSheet.getColumn(8).width = 28;
          needsSave = true;
        }
        if (userSheet.getCell(1, 9).value !== 'joiningDate') {
          userSheet.getCell(1, 9).value = 'joiningDate';
          userSheet.getColumn(9).width = 20;
          needsSave = true;
        }
        if (userSheet.getCell(1, 10).value !== 'contactNumber') {
          userSheet.getCell(1, 10).value = 'contactNumber';
          userSheet.getColumn(10).width = 22;
          needsSave = true;
        }
        if (userSheet.getCell(1, 11).value !== 'resume') {
          userSheet.getCell(1, 11).value = 'resume';
          userSheet.getColumn(11).width = 45;
          needsSave = true;
        }

        userSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          const uRole = getCellValueString(row.getCell(5));

          if (!row.getCell(8).value) {
            if (uRole === 'admin') row.getCell(8).value = 'System Administrator';
            else row.getCell(8).value = 'Team Specialist';
            needsSave = true;
          }

          if (!row.getCell(9).value) {
            if (uRole === 'admin') row.getCell(9).value = '2023-01-15';
            else row.getCell(9).value = '2024-04-01';
            needsSave = true;
          }

          if (!row.getCell(10).value) {
            if (uRole === 'admin') row.getCell(10).value = '+1 555-0100';
            else row.getCell(10).value = '+91 98000 12345';
            needsSave = true;
          }

          if (row.getCell(11).value === undefined || row.getCell(11).value === null) {
            row.getCell(11).value = '';
            needsSave = true;
          }
        });

        // Ensure columns 12 to 18 exist on Users sheet
        if (userSheet.getCell(1, 12).value !== 'personalEmail') {
          userSheet.getCell(1, 12).value = 'personalEmail';
          userSheet.getColumn(12).width = 30;
          needsSave = true;
        }
        if (userSheet.getCell(1, 13).value !== 'accountStatus') {
          userSheet.getCell(1, 13).value = 'accountStatus';
          userSheet.getColumn(13).width = 18;
          needsSave = true;
        }
        if (userSheet.getCell(1, 14).value !== 'mustChangePassword') {
          userSheet.getCell(1, 14).value = 'mustChangePassword';
          userSheet.getColumn(14).width = 20;
          needsSave = true;
        }
        if (userSheet.getCell(1, 15).value !== 'tempPasswordExpiresAt') {
          userSheet.getCell(1, 15).value = 'tempPasswordExpiresAt';
          userSheet.getColumn(15).width = 25;
          needsSave = true;
        }
        if (userSheet.getCell(1, 16).value !== 'activationToken') {
          userSheet.getCell(1, 16).value = 'activationToken';
          userSheet.getColumn(16).width = 40;
          needsSave = true;
        }
        if (userSheet.getCell(1, 17).value !== 'onboardingEmailStatus') {
          userSheet.getCell(1, 17).value = 'onboardingEmailStatus';
          userSheet.getColumn(17).width = 22;
          needsSave = true;
        }
        if (userSheet.getCell(1, 18).value !== 'onboardingEmailSentAt') {
          userSheet.getCell(1, 18).value = 'onboardingEmailSentAt';
          userSheet.getColumn(18).width = 25;
          needsSave = true;
        }
        if (userSheet.getCell(1, 19).value !== 'brevoMessageId') {
          userSheet.getCell(1, 19).value = 'brevoMessageId';
          userSheet.getColumn(19).width = 40;
          needsSave = true;
        }
        if (userSheet.getCell(1, 20).value !== 'tokenVersion') {
          userSheet.getCell(1, 20).value = 'tokenVersion';
          userSheet.getColumn(20).width = 16;
          needsSave = true;
        }
        const approvalCols = [
          [21, 'registrationDate', 25],
          [22, 'approvedAt', 25],
          [23, 'approvedBy', 30],
          [24, 'rejectedAt', 25],
          [25, 'rejectedBy', 30],
          [26, 'rejectionReason', 40],
          [27, 'employeeCode', 18],
        ];
        for (const [colIdx, headerName, width] of approvalCols) {
          if (userSheet.getCell(1, colIdx).value !== headerName) {
            userSheet.getCell(1, colIdx).value = headerName;
            userSheet.getColumn(colIdx).width = width;
            needsSave = true;
          }
        }

        userSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (!row.getCell(12).value) {
            row.getCell(12).value = getCellValueString(row.getCell(3)) || '';
            needsSave = true;
          }
          if (!row.getCell(13).value) {
            row.getCell(13).value = 'Approved';
            needsSave = true;
          }
          if (row.getCell(14).value === undefined || row.getCell(14).value === null || row.getCell(14).value === '') {
            row.getCell(14).value = 'false';
            needsSave = true;
          }
          if (row.getCell(15).value === undefined || row.getCell(15).value === null) {
            row.getCell(15).value = '';
          }
          if (row.getCell(16).value === undefined || row.getCell(16).value === null) {
            row.getCell(16).value = '';
          }
          if (!row.getCell(17).value) {
            row.getCell(17).value = 'Not Required';
            needsSave = true;
          }
          if (!row.getCell(18).value) {
            row.getCell(18).value = getCellValueString(row.getCell(9)) || new Date().toISOString();
            needsSave = true;
          }
          if (!row.getCell(21).value) {
            row.getCell(21).value = getCellValueString(row.getCell(18)) || getCellValueString(row.getCell(9)) || new Date().toISOString();
            needsSave = true;
          }
        });
      }

      let attachmentSheet = workbook.getWorksheet('Attachments');
      if (!attachmentSheet) {
        attachmentSheet = workbook.addWorksheet('Attachments');
        attachmentSheet.columns = [
          { header: 'Attachment_ID', key: 'Attachment_ID', width: 25 },
          { header: 'Task_ID', key: 'Task_ID', width: 25 },
          { header: 'File_Name', key: 'File_Name', width: 35 },
          { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
          { header: 'File_Type', key: 'File_Type', width: 25 },
          { header: 'File_Size', key: 'File_Size', width: 18 },
          { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
          { header: 'Uploaded_Role', key: 'Uploaded_Role', width: 18 },
          { header: 'Upload_Direction', key: 'Upload_Direction', width: 22 },
          { header: 'Google_Drive_File_ID', key: 'Google_Drive_File_ID', width: 38 },
          { header: 'Google_Drive_Folder_ID', key: 'Google_Drive_Folder_ID', width: 38 },
          { header: 'Uploaded_Date', key: 'Uploaded_Date', width: 25 },
          { header: 'Description', key: 'Description', width: 45 },
        ];
        needsSave = true;
      }

      let settingsSheet = workbook.getWorksheet('Settings');
      if (!settingsSheet) {
        settingsSheet = workbook.addWorksheet('Settings');
        settingsSheet.columns = [
          { header: 'Key', key: 'Key', width: 30 },
          { header: 'Value', key: 'Value', width: 60 },
          { header: 'Updated_At', key: 'Updated_At', width: 25 },
        ];
        needsSave = true;
      } else {
        // Load stored settings into process.env if not explicitly set
        settingsSheet.eachRow((row, rowNumber) => {
          if (rowNumber > 1) {
            const k = getCellValueString(row.getCell(1));
            const v = getCellValueString(row.getCell(2));
            if (k === 'GOOGLE_REFRESH_TOKEN' && v && !process.env.GOOGLE_REFRESH_TOKEN) {
              process.env.GOOGLE_REFRESH_TOKEN = v.trim();
              console.log('[excelservice] Restored GOOGLE_REFRESH_TOKEN from Excel Settings worksheet.');
            }
            if (k === 'GOOGLE_DRIVE_ROOT_FOLDER_ID' && v && !process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID) {
              process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = v.trim();
            }
          }
        });
      }

      let employeeDocsSheet = workbook.getWorksheet('EmployeeDocuments');
      if (!employeeDocsSheet) {
        employeeDocsSheet = workbook.addWorksheet('EmployeeDocuments');
        employeeDocsSheet.columns = [
          { header: 'Document_ID', key: 'Document_ID', width: 25 },
          { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
          { header: 'Document_Name', key: 'Document_Name', width: 35 },
          { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
          { header: 'Category', key: 'Category', width: 25 },
          { header: 'Document_Type', key: 'Document_Type', width: 28 },
          { header: 'Description', key: 'Description', width: 45 },
          { header: 'File_Type', key: 'File_Type', width: 25 },
          { header: 'File_Size', key: 'File_Size', width: 18 },
          { header: 'Google_Drive_File_ID', key: 'Google_Drive_File_ID', width: 38 },
          { header: 'Google_Drive_Folder_ID', key: 'Google_Drive_Folder_ID', width: 38 },
          { header: 'Cloud_Storage_Path', key: 'Cloud_Storage_Path', width: 45 },
          { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
          { header: 'Uploaded_Date', key: 'Uploaded_Date', width: 25 },
          { header: 'Visibility', key: 'Visibility', width: 22 },
          { header: 'Access_Permissions', key: 'Access_Permissions', width: 22 },
        ];
        needsSave = true;
      }

      let auditLogsSheet = workbook.getWorksheet('DocumentAuditLogs');
      if (!auditLogsSheet) {
        auditLogsSheet = workbook.addWorksheet('DocumentAuditLogs');
        auditLogsSheet.columns = [
          { header: 'Log_ID', key: 'Log_ID', width: 25 },
          { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
          { header: 'Document_ID', key: 'Document_ID', width: 25 },
          { header: 'Action', key: 'Action', width: 25 },
          { header: 'Performed_By', key: 'Performed_By', width: 25 },
          { header: 'Performed_Role', key: 'Performed_Role', width: 18 },
          { header: 'Timestamp', key: 'Timestamp', width: 25 },
          { header: 'Details', key: 'Details', width: 50 },
          { header: 'IP_Address', key: 'IP_Address', width: 20 },
        ];
        needsSave = true;
      }

      let emailLogsSheet = workbook.getWorksheet('EmailLogs');
      if (!emailLogsSheet) {
        emailLogsSheet = workbook.addWorksheet('EmailLogs');
        emailLogsSheet.columns = [
          { header: 'Log_ID', key: 'Log_ID', width: 25 },
          { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
          { header: 'Recipient_Email', key: 'Recipient_Email', width: 35 },
          { header: 'Subject', key: 'Subject', width: 40 },
          { header: 'Provider', key: 'Provider', width: 18 },
          { header: 'Provider_Message_ID', key: 'Provider_Message_ID', width: 45 },
          { header: 'Status', key: 'Status', width: 20 },
          { header: 'Created_At', key: 'Created_At', width: 25 },
          { header: 'Updated_At', key: 'Updated_At', width: 25 },
          { header: 'Failure_Reason', key: 'Failure_Reason', width: 45 },
        ];
        needsSave = true;
      }

      let deptSheet = workbook.getWorksheet('Departments');
      if (!deptSheet) {
        deptSheet = workbook.addWorksheet('Departments');
        deptSheet.columns = [
          { header: 'Department_ID', key: 'Department_ID', width: 25 },
          { header: 'Name', key: 'Name', width: 32 },
          { header: 'Code', key: 'Code', width: 18 },
          { header: 'Description', key: 'Description', width: 50 },
          { header: 'Head_Name', key: 'Head_Name', width: 28 },
          { header: 'Head_Email', key: 'Head_Email', width: 32 },
          { header: 'Contact_Info', key: 'Contact_Info', width: 35 },
          { header: 'Status', key: 'Status', width: 15 },
          { header: 'Created_At', key: 'Created_At', width: 25 },
          { header: 'Updated_At', key: 'Updated_At', width: 25 },
        ];
        const seedNow = new Date().toISOString();
        deptSheet.addRow(['dept-it', 'Information Technology', 'IT', 'Software development, bug fixes, architecture & infrastructure', 'Engineering Lead', 'it-head@aimarkvent.com', 'it-dept@aimarkvent.com', 'Active', seedNow, seedNow]);
        deptSheet.addRow(['dept-hrd', 'Human Resource Development', 'HRD', 'Talent management, compliance, onboarding, employee records & team performance', 'HR Director', 'hr-director@aimarkvent.com', 'hrd@aimarkvent.com', 'Active', seedNow, seedNow]);
        deptSheet.addRow(['dept-marketing', 'Marketing & Growth', 'Marketing', 'Brand visibility, campaigns, digital outreach & client proposals', 'Marketing Lead', 'marketing-head@aimarkvent.com', 'marketing@aimarkvent.com', 'Active', seedNow, seedNow]);
        deptSheet.addRow(['dept-finance', 'Finance', 'Finance', 'Company financial statements, invoices, tax/GST filings, budgets, payroll & audit documents', 'Finance Head', 'finance-head@aimarkvent.com', 'finance@aimarkvent.com', 'Active', seedNow, seedNow]);
        needsSave = true;
      } else {
        // Ensure core Finance department exists on already-initialized workbooks
        let hasFinanceDept = false;
        deptSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1 || hasFinanceDept) return;
          const dId = getCellValueString(row.getCell(1)).toLowerCase();
          const dCode = getCellValueString(row.getCell(3)).toLowerCase();
          if (dId === 'dept-finance' || dCode === 'finance') {
            hasFinanceDept = true;
          }
        });
        if (!hasFinanceDept) {
          const seedNow = new Date().toISOString();
          deptSheet.addRow(['dept-finance', 'Finance', 'Finance', 'Company financial statements, invoices, tax/GST filings, budgets, payroll & audit documents', 'Finance Head', 'finance-head@aimarkvent.com', 'finance@aimarkvent.com', 'Active', seedNow, seedNow]);
          needsSave = true;
        }
      }

      let deptDocsSheet = workbook.getWorksheet('DepartmentDocuments');
      if (!deptDocsSheet) {
        deptDocsSheet = workbook.addWorksheet('DepartmentDocuments');
        deptDocsSheet.columns = [
          { header: 'Document_ID', key: 'Document_ID', width: 28 },
          { header: 'Department_ID', key: 'Department_ID', width: 25 },
          { header: 'Department_Name', key: 'Department_Name', width: 32 },
          { header: 'Document_Name', key: 'Document_Name', width: 35 },
          { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
          { header: 'Category', key: 'Category', width: 25 },
          { header: 'Bucket_Name', key: 'Bucket_Name', width: 25 },
          { header: 'Storage_Path', key: 'Storage_Path', width: 55 },
          { header: 'File_Type', key: 'File_Type', width: 25 },
          { header: 'File_Size', key: 'File_Size', width: 18 },
          { header: 'Description', key: 'Description', width: 45 },
          { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
          { header: 'Uploaded_At', key: 'Uploaded_At', width: 25 },
          { header: 'Updated_At', key: 'Updated_At', width: 25 },
        ];
        needsSave = true;
      }

      let officeLocSheet = workbook.getWorksheet('OfficeLocations');
      if (!officeLocSheet) {
        officeLocSheet = workbook.addWorksheet('OfficeLocations');
        officeLocSheet.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'office_name', key: 'office_name', width: 32 },
          { header: 'latitude', key: 'latitude', width: 18 },
          { header: 'longitude', key: 'longitude', width: 18 },
          { header: 'registration_accuracy_meters', key: 'registration_accuracy_meters', width: 25 },
          { header: 'allowed_radius_meters', key: 'allowed_radius_meters', width: 22 },
          { header: 'is_active', key: 'is_active', width: 12 },
          { header: 'registered_by', key: 'registered_by', width: 25 },
          { header: 'created_at', key: 'created_at', width: 26 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        needsSave = true;
      }

      let attRecordsSheet = workbook.getWorksheet('AttendanceRecords');
      if (!attRecordsSheet) {
        attRecordsSheet = workbook.addWorksheet('AttendanceRecords');
        attRecordsSheet.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'employee_id', key: 'employee_id', width: 22 },
          { header: 'employee_name', key: 'employee_name', width: 28 },
          { header: 'employee_email', key: 'employee_email', width: 32 },
          { header: 'department', key: 'department', width: 18 },
          { header: 'attendance_date', key: 'attendance_date', width: 16 },
          { header: 'check_in_at', key: 'check_in_at', width: 26 },
          { header: 'check_out_at', key: 'check_out_at', width: 26 },
          { header: 'status', key: 'status', width: 18 },
          { header: 'check_in_distance_meters', key: 'check_in_distance_meters', width: 22 },
          { header: 'check_out_distance_meters', key: 'check_out_distance_meters', width: 22 },
          { header: 'created_at', key: 'created_at', width: 26 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        needsSave = true;
      }

      let attVerifSheet = workbook.getWorksheet('AttendanceVerifications');
      if (!attVerifSheet) {
        attVerifSheet = workbook.addWorksheet('AttendanceVerifications');
        attVerifSheet.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'attendance_id', key: 'attendance_id', width: 28 },
          { header: 'employee_id', key: 'employee_id', width: 22 },
          { header: 'event_type', key: 'event_type', width: 16 },
          { header: 'gps_verified', key: 'gps_verified', width: 14 },
          { header: 'gps_accuracy_meters', key: 'gps_accuracy_meters', width: 20 },
          { header: 'distance_from_office_meters', key: 'distance_from_office_meters', width: 24 },
          { header: 'qr_verified', key: 'qr_verified', width: 14 },
          { header: 'verification_status', key: 'verification_status', width: 18 },
          { header: 'failure_reason', key: 'failure_reason', width: 48 },
          { header: 'verified_at', key: 'verified_at', width: 26 },
        ];
        needsSave = true;
      }

      let qrSheet = workbook.getWorksheet('QrTokens');
      if (!qrSheet) {
        qrSheet = workbook.addWorksheet('QrTokens');
        qrSheet.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'token_hash', key: 'token_hash', width: 66 },
          { header: 'office_id', key: 'office_id', width: 28 },
          { header: 'expires_at', key: 'expires_at', width: 26 },
          { header: 'is_used', key: 'is_used', width: 12 },
          { header: 'used_at', key: 'used_at', width: 26 },
          { header: 'used_by', key: 'used_by', width: 25 },
          { header: 'created_at', key: 'created_at', width: 26 },
        ];
        needsSave = true;
      }

      if (!workbook.getWorksheet('AttendanceSettings')) {
        const s = workbook.addWorksheet('AttendanceSettings');
        s.columns = [
          { header: 'id', key: 'id', width: 16 },
          { header: 'office_start_time', key: 'office_start_time', width: 18 },
          { header: 'office_end_time', key: 'office_end_time', width: 18 },
          { header: 'timezone', key: 'timezone', width: 24 },
          { header: 'late_grace_period_minutes', key: 'late_grace_period_minutes', width: 26 },
          { header: 'early_departure_grace_period_minutes', key: 'early_departure_grace_period_minutes', width: 32 },
          { header: 'updated_by', key: 'updated_by', width: 24 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        s.addRow(['default', '10:00', '19:00', 'Asia/Kolkata', '0', '0', 'System Default', new Date().toISOString()]);
        needsSave = true;
      }

      if (!workbook.getWorksheet('EmployeeProfiles')) {
        const s = workbook.addWorksheet('EmployeeProfiles');
        s.columns = [
          { header: 'employee_id', key: 'employee_id', width: 24 },
          { header: 'employee_category', key: 'employee_category', width: 20 },
          { header: 'date_of_birth', key: 'date_of_birth', width: 16 },
          { header: 'gender', key: 'gender', width: 14 },
          { header: 'residential_address', key: 'residential_address', width: 45 },
          { header: 'reporting_manager', key: 'reporting_manager', width: 26 },
          { header: 'updated_by', key: 'updated_by', width: 24 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        needsSave = true;
      }

      if (!workbook.getWorksheet('InternDetails')) {
        const s = workbook.addWorksheet('InternDetails');
        s.columns = [
          { header: 'employee_id', key: 'employee_id', width: 24 },
          { header: 'father_name', key: 'father_name', width: 26 },
          { header: 'father_contact', key: 'father_contact', width: 20 },
          { header: 'father_email', key: 'father_email', width: 28 },
          { header: 'mother_name', key: 'mother_name', width: 26 },
          { header: 'mother_contact', key: 'mother_contact', width: 20 },
          { header: 'mother_email', key: 'mother_email', width: 28 },
          { header: 'college_name', key: 'college_name', width: 34 },
          { header: 'university_name', key: 'university_name', width: 32 },
          { header: 'course', key: 'course', width: 24 },
          { header: 'specialization', key: 'specialization', width: 26 },
          { header: 'academic_year', key: 'academic_year', width: 18 },
          { header: 'graduation_year', key: 'graduation_year', width: 18 },
          { header: 'college_address', key: 'college_address', width: 40 },
          { header: 'college_contact', key: 'college_contact', width: 24 },
          { header: 'internship_start_date', key: 'internship_start_date', width: 20 },
          { header: 'internship_end_date', key: 'internship_end_date', width: 20 },
          { header: 'assigned_department', key: 'assigned_department', width: 20 },
          { header: 'reporting_manager', key: 'reporting_manager', width: 24 },
          { header: 'internship_role', key: 'internship_role', width: 26 },
          { header: 'internship_status', key: 'internship_status', width: 18 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        needsSave = true;
      }

      if (!workbook.getWorksheet('PreviousEmployment')) {
        const s = workbook.addWorksheet('PreviousEmployment');
        s.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'employee_id', key: 'employee_id', width: 24 },
          { header: 'company_name', key: 'company_name', width: 32 },
          { header: 'company_location', key: 'company_location', width: 26 },
          { header: 'designation', key: 'designation', width: 28 },
          { header: 'department', key: 'department', width: 22 },
          { header: 'employment_start_date', key: 'employment_start_date', width: 20 },
          { header: 'employment_end_date', key: 'employment_end_date', width: 20 },
          { header: 'reason_for_leaving', key: 'reason_for_leaving', width: 38 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        needsSave = true;
      }

      if (!workbook.getWorksheet('ProfessionalReferences')) {
        const s = workbook.addWorksheet('ProfessionalReferences');
        s.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'employee_id', key: 'employee_id', width: 24 },
          { header: 'reference_index', key: 'reference_index', width: 16 },
          { header: 'reference_name', key: 'reference_name', width: 28 },
          { header: 'designation', key: 'designation', width: 28 },
          { header: 'company_name', key: 'company_name', width: 28 },
          { header: 'relationship', key: 'relationship', width: 24 },
          { header: 'contact_number', key: 'contact_number', width: 22 },
          { header: 'official_email', key: 'official_email', width: 32 },
          { header: 'updated_at', key: 'updated_at', width: 26 },
        ];
        needsSave = true;
      }

      if (!workbook.getWorksheet('OfficeQrCodes')) {
        const s = workbook.addWorksheet('OfficeQrCodes');
        s.columns = [
          { header: 'id', key: 'id', width: 28 },
          { header: 'office_id', key: 'office_id', width: 28 },
          { header: 'qr_label', key: 'qr_label', width: 34 },
          { header: 'token_hash', key: 'token_hash', width: 66 },
          { header: 'qr_token', key: 'qr_token', width: 48 },
          { header: 'is_active', key: 'is_active', width: 12 },
          { header: 'created_by', key: 'created_by', width: 24 },
          { header: 'created_at', key: 'created_at', width: 26 },
          { header: 'deactivated_at', key: 'deactivated_at', width: 26 },
        ];
        needsSave = true;
      }

      const addMissingColumns = (sheetName, columns) => {
        const sheet = workbook.getWorksheet(sheetName);
        if (!sheet) return;
        const existing = new Set();
        sheet.getRow(1).eachCell((cell) => existing.add(getCellValueString(cell)));
        columns.forEach((col) => {
          if (existing.has(col.header)) return;
          const idx = sheet.columnCount + 1;
          sheet.getCell(1, idx).value = col.header;
          sheet.getColumn(idx).width = col.width;
          existing.add(col.header);
          needsSave = true;
        });
      };
      addMissingColumns('EmployeeProfiles', [
        { header: 'current_address', width: 45 }, { header: 'permanent_address', width: 45 },
        { header: 'college_id', width: 24 }, { header: 'pan_number', width: 18 },
        { header: 'aadhaar_number', width: 18 }, { header: 'salary', width: 16 },
        { header: 'employment_type', width: 22 },
        { header: 'college_name', width: 34 }, { header: 'university_name', width: 32 },
      ]);
      addMissingColumns('InternDetails', [{ header: 'stipend', width: 16 }]);

      if (ensureLeaveAndPerformanceSheets(workbook)) {
        needsSave = true;
      }

      if (needsSave) {
        await syncUserProgressSheet(workbook);
        await safeWriteFile(workbook);
      } else if (!restoredFromCloud && isCloudWorkbookSyncEnabled()) {
        // Seed initial cloud snapshot only when none existed yet
        const cloudMs = await getCloudWorkbookUpdatedMs();
        if (!cloudMs) {
          await syncWorkbookToCloud(FILE_PATH);
        }
      }
    } catch (e) {
      console.error('[excelservice] Error verifying existing tasks.xlsx structure:', e);
    }
  }
  isInitialized = true;
}

/**
 * Public initialization function, safe against concurrent invocations.
 */
async function initExcel() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
  });
}

// --- USER AUTH FUNCTIONS ---

function normalizeAccountStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (!s || s === 'approved' || s === 'active') return 'approved';
  if (s === 'pending' || s === 'pending approval' || s === 'pending activation') return 'pending';
  if (s === 'rejected') return 'rejected';
  if (s === 'deactivated' || s === 'inactive' || s === 'disabled') return 'deactivated';
  return 'pending';
}

function formatEmployeeDisplayCode(user) {
  const explicit = String(user?.employeeCode || '').trim();
  if (explicit) return explicit;
  if (String(user?.role || '').toLowerCase() === 'admin') return 'ADMIN-01';
  return 'Pending Login';
}

function _mapUserRow(row) {
  const rowName = getCellValueString(row.getCell(2)) || 'User';
  const rowEmail = getCellValueString(row.getCell(3)).toLowerCase();
  const rowUsername = getCellValueString(row.getCell(6)) || rowName.toLowerCase().replace(/\s+/g, '_');
  const joiningDate = getCellValueString(row.getCell(9)) || '';
  const accountStatus = getCellValueString(row.getCell(13)) || 'Active';
  const explicitCode = getCellValueString(row.getCell(27)) || '';
  return {
    id: getCellValueString(row.getCell(1)),
    name: rowName,
    email: rowEmail,
    passwordHash: getCellValueString(row.getCell(4)),
    role: getCellValueString(row.getCell(5)) || 'user',
    username: rowUsername,
    department: getCellValueString(row.getCell(7)) || 'IT',
    position: getCellValueString(row.getCell(8)) || 'Team Specialist',
    joiningDate,
    contactNumber: getCellValueString(row.getCell(10)) || '',
    resume: getCellValueString(row.getCell(11)) || '',
    personalEmail: getCellValueString(row.getCell(12)) || rowEmail,
    accountStatus,
    normalizedStatus: normalizeAccountStatus(accountStatus),
    mustChangePassword: getCellValueString(row.getCell(14)) === 'true',
    tempPasswordExpiresAt: getCellValueString(row.getCell(15)) || '',
    activationToken: getCellValueString(row.getCell(16)) || '',
    onboardingEmailStatus: getCellValueString(row.getCell(17)) || 'Not Required',
    onboardingEmailSentAt: getCellValueString(row.getCell(18)) || '',
    brevoMessageId: getCellValueString(row.getCell(19)) || '',
    tokenVersion: parseInt(getCellValueString(row.getCell(20)) || '1', 10) || 1,
    registrationDate: getCellValueString(row.getCell(21)) || getCellValueString(row.getCell(18)) || joiningDate || '',
    approvedAt: getCellValueString(row.getCell(22)) || '',
    approvedBy: getCellValueString(row.getCell(23)) || '',
    rejectedAt: getCellValueString(row.getCell(24)) || '',
    rejectedBy: getCellValueString(row.getCell(25)) || '',
    rejectionReason: getCellValueString(row.getCell(26)) || '',
    employeeCode: explicitCode,
  };
}

function _scanUserByActivationToken(sheet, rawToken) {
  if (!sheet || !rawToken) return null;
  const target = String(rawToken).trim();
  const targetLower = target.toLowerCase();
  const targetHashLower = crypto.createHash('sha256').update(target).digest('hex').toLowerCase();
  let matchedRow = null;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || matchedRow) return;
    const storedLower = getCellValueString(row.getCell(16)).trim().toLowerCase();
    if (storedLower && (storedLower === targetLower || storedLower === targetHashLower)) {
      matchedRow = row;
    }
  });
  return matchedRow;
}

async function _refreshFromCloudOnRead({ forceCheck = false } = {}) {
  if (!isCloudWorkbookSyncEnabled()) return false;
  const now = Date.now();
  if (!forceCheck && now - lastCloudMetaCheckMs < 2500) {
    return false;
  }
  lastCloudMetaCheckMs = now;
  return restoreWorkbookFromCloud({ onlyIfNewer: true });
}

async function findUserByNameOrEmail(identifier) {
  if (!identifier || typeof identifier !== 'string') return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const scanWorkbook = async () => {
      const workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      const sheet = workbook.getWorksheet('Users');
      if (!sheet) return null;
      let foundUser = null;
      const target = identifier.trim().toLowerCase();
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || foundUser) return;
        const rowName = getCellValueString(row.getCell(2)).toLowerCase();
        const rowEmail = getCellValueString(row.getCell(3)).toLowerCase();
        const rowUsername = getCellValueString(row.getCell(6)).toLowerCase();
        const isMatch =
          rowEmail === target ||
          (rowUsername && rowUsername === target) ||
          rowName === target ||
          (rowName && target.length >= 3 && target.includes(rowName)) ||
          (rowName && rowName.length >= 3 && rowName.includes(target));
        if (isMatch) {
          foundUser = _mapUserRow(row);
        }
      });
      return foundUser;
    };

    let foundUser = await scanWorkbook();
    if ((!foundUser || foundUser.accountStatus === 'Pending Activation') && (await _refreshFromCloudOnRead({ forceCheck: !foundUser }))) {
      foundUser = await scanWorkbook();
    }
    return foundUser;
  });
}

async function findUserByEmail(email) {
  return findUserByNameOrEmail(email);
}

async function findUserById(userId) {
  if (!userId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Users');
    if (!sheet) return null;
    let foundUser = null;
    const target = String(userId).trim();

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || foundUser) return;
      if (getCellValueString(row.getCell(1)) === target) {
        foundUser = _mapUserRow(row);
      }
    });
    return foundUser;
  });
}

async function findUserByActivationToken(token) {
  if (!token) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const scanWorkbook = async () => {
      const workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      const sheet = workbook.getWorksheet('Users');
      const matchedRow = _scanUserByActivationToken(sheet, token);
      return matchedRow ? _mapUserRow(matchedRow) : null;
    };

    let foundUser = await scanWorkbook();
    if (!foundUser && (await _refreshFromCloudOnRead({ forceCheck: true }))) {
      foundUser = await scanWorkbook();
    }
    return foundUser;
  });
}

async function consumeActivationTokenAndActivate({ rawToken, passwordHash }) {
  if (!rawToken || !passwordHash) {
    return { status: 'not_found', user: null };
  }
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    let workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let sheet = workbook.getWorksheet('Users');
    let matchedRow = _scanUserByActivationToken(sheet, rawToken);

    if (!matchedRow && (await _refreshFromCloudOnRead({ forceCheck: true }))) {
      workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      sheet = workbook.getWorksheet('Users');
      matchedRow = _scanUserByActivationToken(sheet, rawToken);
    }

    if (!matchedRow) {
      return { status: 'not_found', user: null };
    }

    const user = _mapUserRow(matchedRow);
    if (user.accountStatus === 'Deactivated') {
      return { status: 'deactivated', user };
    }

    if (user.tempPasswordExpiresAt) {
      const expiresAt = Date.parse(user.tempPasswordExpiresAt);
      if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
        return { status: 'expired', user };
      }
    }

    matchedRow.getCell(4).value = passwordHash;
    matchedRow.getCell(13).value = 'Active';
    matchedRow.getCell(14).value = 'false';
    matchedRow.getCell(15).value = '';
    matchedRow.getCell(16).value = '';
    matchedRow.getCell(17).value = 'Activated';

    const updatedUser = _mapUserRow(matchedRow);
    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);

    return { status: 'activated', user: updatedUser };
  });
}

async function findUserByExactIdentifier(identifier) {
  if (!identifier || typeof identifier !== 'string') return null;
  const target = identifier.trim().toLowerCase();
  if (!target) return null;

  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const scan = async () => {
      const workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      const sheet = workbook.getWorksheet('Users');
      if (!sheet) return null;
      let found = null;
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || found) return;
        const email = getCellValueString(row.getCell(3)).trim().toLowerCase();
        const username = getCellValueString(row.getCell(6)).trim().toLowerCase();
        const personalEmail = getCellValueString(row.getCell(12)).trim().toLowerCase();
        if (email === target || (username && username === target) || (personalEmail && personalEmail === target)) {
          found = _mapUserRow(row);
        }
      });
      return found;
    };

    let user = await scan();
    if (!user && (await _refreshFromCloudOnRead({ forceCheck: true }))) {
      user = await scan();
    }
    return user;
  });
}

function _scanPasswordResetRow(sheet, tokenHashLower) {
  if (!sheet || !tokenHashLower) return null;
  let matchedRow = null;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || matchedRow) return;
    const stored = getCellValueString(row.getCell(4)).trim().toLowerCase();
    if (stored && stored === tokenHashLower) {
      matchedRow = row;
    }
  });
  return matchedRow;
}

function _mapPasswordResetRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    userId: getCellValueString(row.getCell(2)),
    email: getCellValueString(row.getCell(3)),
    tokenHash: getCellValueString(row.getCell(4)),
    expiresAt: getCellValueString(row.getCell(5)),
    usedAt: getCellValueString(row.getCell(6)),
    createdAt: getCellValueString(row.getCell(7)),
    requestedIp: getCellValueString(row.getCell(8)),
  };
}

async function createPasswordResetTokenAtomic({ userId, email, tokenHash, expiresAt, requestedIp = '127.0.0.1' }) {
  if (!userId || !tokenHash || !expiresAt) {
    throw new Error('userId, tokenHash, and expiresAt are required.');
  }
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    ensureLeaveAndPerformanceSheets(workbook);
    const resetSheet = workbook.getWorksheet('PasswordResetTokens');
    const cleanUserId = String(userId).trim();
    const nowIso = new Date().toISOString();

    // Invalidate any prior unused reset tokens for the same account
    resetSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(2)) === cleanUserId && !getCellValueString(row.getCell(6))) {
        row.getCell(6).value = `Superseded (${nowIso})`;
      }
    });

    const id = `PWR-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    resetSheet.addRow([
      id,
      cleanUserId,
      String(email || '').trim().toLowerCase(),
      String(tokenHash).trim().toLowerCase(),
      expiresAt,
      '',
      nowIso,
      String(requestedIp || '127.0.0.1'),
    ]);

    await safeWriteFile(workbook);
    return { id, userId: cleanUserId, expiresAt, createdAt: nowIso };
  });
}

async function verifyPasswordResetToken(rawToken) {
  const cleanToken = String(rawToken || '').trim();
  if (!cleanToken) return { status: 'not_found', user: null, tokenRecord: null };
  const tokenHashLower = crypto.createHash('sha256').update(cleanToken).digest('hex').toLowerCase();

  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const lookup = async () => {
      const workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      const resetSheet = workbook.getWorksheet('PasswordResetTokens');
      const userSheet = workbook.getWorksheet('Users');
      const matchedRow = _scanPasswordResetRow(resetSheet, tokenHashLower);
      if (!matchedRow || !userSheet) return null;
      const tokenRecord = _mapPasswordResetRow(matchedRow);
      let foundUser = null;
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || foundUser) return;
        if (getCellValueString(row.getCell(1)) === tokenRecord.userId) {
          foundUser = _mapUserRow(row);
        }
      });
      return { tokenRecord, user: foundUser };
    };

    let hit = await lookup();
    if (!hit && (await _refreshFromCloudOnRead({ forceCheck: true }))) {
      hit = await lookup();
    }

    if (!hit || !hit.user) {
      return { status: 'not_found', user: null, tokenRecord: null };
    }
    if (hit.user.accountStatus === 'Deactivated') {
      return { status: 'deactivated', user: hit.user, tokenRecord: hit.tokenRecord };
    }
    if (hit.tokenRecord.usedAt) {
      return { status: 'used', user: hit.user, tokenRecord: hit.tokenRecord };
    }
    const expMs = Date.parse(hit.tokenRecord.expiresAt);
    if (!Number.isFinite(expMs) || Date.now() > expMs) {
      return { status: 'expired', user: hit.user, tokenRecord: hit.tokenRecord };
    }

    return { status: 'valid', user: hit.user, tokenRecord: hit.tokenRecord };
  });
}

async function consumePasswordResetTokenAndUpdatePassword({ rawToken, passwordHash }) {
  const cleanToken = String(rawToken || '').trim();
  if (!cleanToken || !passwordHash) {
    return { status: 'not_found', user: null };
  }
  const tokenHashLower = crypto.createHash('sha256').update(cleanToken).digest('hex').toLowerCase();

  return withExcelLock(async () => {
    await ensureInitializedInternal();
    let workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let resetSheet = workbook.getWorksheet('PasswordResetTokens');
    let matchedResetRow = _scanPasswordResetRow(resetSheet, tokenHashLower);

    if (!matchedResetRow && (await _refreshFromCloudOnRead({ forceCheck: true }))) {
      workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      resetSheet = workbook.getWorksheet('PasswordResetTokens');
      matchedResetRow = _scanPasswordResetRow(resetSheet, tokenHashLower);
    }

    if (!matchedResetRow) {
      return { status: 'not_found', user: null };
    }

    const tokenRecord = _mapPasswordResetRow(matchedResetRow);
    const userSheet = workbook.getWorksheet('Users');
    let matchedUserRow = null;
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || matchedUserRow) return;
        if (getCellValueString(row.getCell(1)) === tokenRecord.userId) {
          matchedUserRow = row;
        }
      });
    }

    if (!matchedUserRow) {
      return { status: 'not_found', user: null };
    }

    const user = _mapUserRow(matchedUserRow);
    if (user.accountStatus === 'Deactivated') {
      return { status: 'deactivated', user };
    }
    if (tokenRecord.usedAt) {
      return { status: 'used', user };
    }
    const expMs = Date.parse(tokenRecord.expiresAt);
    if (!Number.isFinite(expMs) || Date.now() > expMs) {
      return { status: 'expired', user };
    }

    const nowIso = new Date().toISOString();
    const prevTv = parseInt(getCellValueString(matchedUserRow.getCell(20)) || '1', 10) || 1;
    matchedUserRow.getCell(4).value = passwordHash;
    matchedUserRow.getCell(14).value = 'false';
    matchedUserRow.getCell(20).value = String(prevTv + 1);
    matchedResetRow.getCell(6).value = nowIso;

    const updatedUser = _mapUserRow(matchedUserRow);
    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);

    return { status: 'reset', user: updatedUser };
  });
}

async function getUserAuthState(userId) {
  if (!userId) return null;
  const user = await findUserById(userId);
  if (!user) return null;
  const normalizedStatus = normalizeAccountStatus(user.accountStatus);
  return {
    id: user.id,
    role: user.role,
    accountStatus: user.accountStatus,
    normalizedStatus,
    tokenVersion: Number(user.tokenVersion) || 1,
  };
}

async function getUserTokenVersion(userId) {
  const state = await getUserAuthState(userId);
  if (!state) return null;
  if (state.normalizedStatus !== 'approved') return -1;
  return state.tokenVersion;
}

async function updateUser(userId, updates = {}) {
  if (!userId) throw new Error('User ID is required for update');
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const userSheet = workbook.getWorksheet('Users');
    if (!userSheet) throw new Error('Users sheet not found');

    let updatedRecord = null;
    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updatedRecord) return;
      if (getCellValueString(row.getCell(1)) === String(userId).trim()) {
        if (updates.name !== undefined) row.getCell(2).value = updates.name.trim();
        if (updates.email !== undefined) row.getCell(3).value = updates.email.trim().toLowerCase();
        if (updates.passwordHash !== undefined) row.getCell(4).value = updates.passwordHash;
        if (updates.role !== undefined) row.getCell(5).value = updates.role;
        if (updates.username !== undefined) row.getCell(6).value = updates.username.trim().toLowerCase();
        if (updates.department !== undefined) row.getCell(7).value = updates.department.trim();
        if (updates.position !== undefined) row.getCell(8).value = updates.position.trim();
        if (updates.joiningDate !== undefined) row.getCell(9).value = updates.joiningDate;
        if (updates.contactNumber !== undefined) row.getCell(10).value = updates.contactNumber;
        if (updates.resume !== undefined) row.getCell(11).value = updates.resume;
        if (updates.personalEmail !== undefined) row.getCell(12).value = updates.personalEmail.trim().toLowerCase();
        if (updates.accountStatus !== undefined) row.getCell(13).value = updates.accountStatus;
        if (updates.mustChangePassword !== undefined) row.getCell(14).value = String(updates.mustChangePassword);
        if (updates.tempPasswordExpiresAt !== undefined) row.getCell(15).value = updates.tempPasswordExpiresAt;
        if (updates.activationToken !== undefined) row.getCell(16).value = updates.activationToken;
        if (updates.onboardingEmailStatus !== undefined) row.getCell(17).value = updates.onboardingEmailStatus;
        if (updates.onboardingEmailSentAt !== undefined) row.getCell(18).value = updates.onboardingEmailSentAt;
        if (updates.brevoMessageId !== undefined) row.getCell(19).value = updates.brevoMessageId;
        if (updates.tokenVersion !== undefined) row.getCell(20).value = String(updates.tokenVersion);
        if (updates.registrationDate !== undefined) row.getCell(21).value = updates.registrationDate;
        if (updates.approvedAt !== undefined) row.getCell(22).value = updates.approvedAt;
        if (updates.approvedBy !== undefined) row.getCell(23).value = updates.approvedBy;
        if (updates.rejectedAt !== undefined) row.getCell(24).value = updates.rejectedAt;
        if (updates.rejectedBy !== undefined) row.getCell(25).value = updates.rejectedBy;
        if (updates.rejectionReason !== undefined) row.getCell(26).value = updates.rejectionReason;
        if (updates.employeeCode !== undefined) row.getCell(27).value = updates.employeeCode;

        const mapped = _mapUserRow(row);
        delete mapped.passwordHash;
        updatedRecord = mapped;
      }
    });

    if (!updatedRecord) throw new Error('User not found to update');
    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);
    return updatedRecord;
  });
}

/**
 * Permanently removes a non-admin employee and related HRD, document, and attendance records from Excel.
 */
async function deleteUserAndRelatedRecords(userId) {
  if (!userId) throw new Error('Employee ID is required.');
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const userSheet = workbook.getWorksheet('Users');
    if (!userSheet) throw new Error('Users sheet not found.');

    const cleanId = String(userId).trim();
    let userRowIdx = null;
    let deletedUser = null;

    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || userRowIdx) return;
      if (getCellValueString(row.getCell(1)) === cleanId) {
        userRowIdx = rowNumber;
        deletedUser = {
          id: cleanId,
          name: getCellValueString(row.getCell(2)),
          email: getCellValueString(row.getCell(3)),
          role: getCellValueString(row.getCell(5)),
          username: getCellValueString(row.getCell(6)),
          department: getCellValueString(row.getCell(7)),
        };
      }
    });

    if (!deletedUser && cleanId.toLowerCase().startsWith('unreg-')) {
      const unregTarget = cleanId.slice(6).trim().toLowerCase();
      const taskSheet = workbook.getWorksheet('Tasks');
      const attSheet = workbook.getWorksheet('Attachments');
      const deletedTaskIds = new Set();

      if (taskSheet && unregTarget) {
        const taskRowsToDelete = [];
        taskSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          const assignedTo = getCellValueString(row.getCell(2)).toLowerCase();
          const assignedEmail = getCellValueString(row.getCell(9)).toLowerCase();
          if (assignedTo === unregTarget || assignedEmail === unregTarget) {
            const tId = getCellValueString(row.getCell(1));
            if (tId) deletedTaskIds.add(tId);
            taskRowsToDelete.push(rowNumber);
          }
        });
        for (let i = taskRowsToDelete.length - 1; i >= 0; i--) {
          taskSheet.spliceRows(taskRowsToDelete[i], 1);
        }
      }

      if (attSheet && deletedTaskIds.size > 0) {
        const attRowsToDelete = [];
        attSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (deletedTaskIds.has(getCellValueString(row.getCell(2)))) {
            attRowsToDelete.push(rowNumber);
          }
        });
        for (let i = attRowsToDelete.length - 1; i >= 0; i--) {
          attSheet.spliceRows(attRowsToDelete[i], 1);
        }
      }

      if (deletedTaskIds.size === 0) return null;
      await syncUserProgressSheet(workbook);
      await safeWriteFile(workbook);
      return {
        deletedUser: { id: cleanId, name: unregTarget, email: '', role: 'user', username: unregTarget, department: 'IT' },
        deletedDocuments: [],
      };
    }

    if (!deletedUser) {
      return null;
    }
    if (String(deletedUser.role || '').toLowerCase() === 'admin') {
      throw new Error('Administrator accounts cannot be deleted.');
    }

    userSheet.spliceRows(userRowIdx, 1);

    // Clean orphaned tasks assigned to the deleted user so they do not reappear as unreg-*
    const taskSheet = workbook.getWorksheet('Tasks');
    const attSheet = workbook.getWorksheet('Attachments');
    const deletedTaskIds = new Set();
    const matchTargets = new Set(
      [deletedUser.name, deletedUser.email, deletedUser.username]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    if (taskSheet && matchTargets.size > 0) {
      const taskRowsToDelete = [];
      taskSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const assignedTo = getCellValueString(row.getCell(2)).toLowerCase();
        const assignedEmail = getCellValueString(row.getCell(9)).toLowerCase();
        if (matchTargets.has(assignedTo) || (assignedEmail && matchTargets.has(assignedEmail))) {
          const tId = getCellValueString(row.getCell(1));
          if (tId) deletedTaskIds.add(tId);
          taskRowsToDelete.push(rowNumber);
        }
      });
      for (let i = taskRowsToDelete.length - 1; i >= 0; i--) {
        taskSheet.spliceRows(taskRowsToDelete[i], 1);
      }
    }
    if (attSheet && deletedTaskIds.size > 0) {
      const attRowsToDelete = [];
      attSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        if (deletedTaskIds.has(getCellValueString(row.getCell(2)))) {
          attRowsToDelete.push(rowNumber);
        }
      });
      for (let i = attRowsToDelete.length - 1; i >= 0; i--) {
        attSheet.spliceRows(attRowsToDelete[i], 1);
      }
    }

    const deletedDocuments = [];
    const empDocsSheet = workbook.getWorksheet('EmployeeDocuments');
    if (empDocsSheet) {
      const docRowsToDelete = [];
      empDocsSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        if (getCellValueString(row.getCell(2)) === cleanId) {
          deletedDocuments.push({
            id: getCellValueString(row.getCell(1)),
            employeeId: cleanId,
            googleDriveFileId: getCellValueString(row.getCell(10)),
            cloudStoragePath: getCellValueString(row.getCell(12)),
          });
          docRowsToDelete.push(rowNumber);
        }
      });
      for (let i = docRowsToDelete.length - 1; i >= 0; i--) {
        empDocsSheet.spliceRows(docRowsToDelete[i], 1);
      }
    }

    const deleteMatchingRows = (sheetName, colIdx) => {
      const ws = workbook.getWorksheet(sheetName);
      if (!ws) return;
      const toDel = [];
      ws.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        if (getCellValueString(row.getCell(colIdx)) === cleanId) {
          toDel.push(rowNumber);
        }
      });
      for (let i = toDel.length - 1; i >= 0; i--) {
        ws.spliceRows(toDel[i], 1);
      }
    };

    deleteMatchingRows('EmployeeProfiles', 1);
    deleteMatchingRows('InternDetails', 1);
    deleteMatchingRows('PreviousEmployment', 2);
    deleteMatchingRows('ProfessionalReferences', 2);
    deleteMatchingRows('AttendanceRecords', 2);
    deleteMatchingRows('AttendanceVerifications', 3);
    deleteMatchingRows('LeaveRequests', 2);
    deleteMatchingRows('LeaveAuditLogs', 3);
    deleteMatchingRows('Notifications', 3);
    deleteMatchingRows('PasswordResetTokens', 2);

    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);

    return { deletedUser, deletedDocuments };
  });
}

async function registerUser({
  name,
  username,
  email,
  password,
  role = 'user',
  department = 'IT',
  position = '',
  joiningDate = '',
  contactNumber = '',
  resume = '',
  personalEmail = '',
  accountStatus = 'Pending Approval',
  mustChangePassword = false,
  tempPasswordExpiresAt = '',
  activationToken = '',
  onboardingEmailStatus = 'Not Required',
  onboardingEmailSentAt = '',
  brevoMessageId = '',
  registrationDate = '',
  approvedAt = '',
  approvedBy = '',
  rejectedAt = '',
  rejectedBy = '',
  rejectionReason = '',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();

    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPersonalEmail = (personalEmail || cleanEmail).trim().toLowerCase();
    const cleanUsername = (username || name || cleanEmail.split('@')[0])
      .trim()
      .toLowerCase()
      .replace(/[^a-zA-Z0-9._-]/g, '');

    if (!cleanEmail) throw new Error('Email is required');
    if (!cleanUsername) throw new Error('Username is required');

    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Users');
    if (!sheet) throw new Error('Users sheet not found');

    let emailConflict = false;
    let usernameConflict = false;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rowEmail = getCellValueString(row.getCell(3)).trim().toLowerCase();
      const rowPersonal = getCellValueString(row.getCell(12)).trim().toLowerCase();
      const rowUsername = getCellValueString(row.getCell(6)).trim().toLowerCase();
      if (rowEmail === cleanEmail || (rowPersonal && rowPersonal === cleanEmail)) {
        emailConflict = true;
      }
      if (rowUsername && rowUsername === cleanUsername) {
        usernameConflict = true;
      }
    });

    if (emailConflict) {
      throw new Error('Email is already registered');
    }
    if (usernameConflict) {
      throw new Error('Username is already taken, please choose another');
    }

    const nowIso = new Date().toISOString();
    const cleanDepartment = (department || 'IT').trim();
    const cleanPosition = (position || (role === 'admin' ? 'System Administrator' : 'Associate Specialist')).trim();
    const cleanJoiningDate = (joiningDate || nowIso.split('T')[0]).trim();
    const cleanContact = (contactNumber || '').trim();
    const cleanResume = (resume || '').trim();
    const cleanRegDate = (registrationDate || nowIso).trim();

    const passwordHash = await bcrypt.hash(password, 10);
    const newUser = {
      id: Date.now().toString(),
      name: name.trim(),
      username: cleanUsername,
      email: cleanEmail,
      role,
      department: cleanDepartment,
      position: cleanPosition,
      joiningDate: cleanJoiningDate,
      contactNumber: cleanContact,
      resume: cleanResume,
      personalEmail: cleanPersonalEmail,
      accountStatus,
      normalizedStatus: normalizeAccountStatus(accountStatus),
      mustChangePassword,
      tempPasswordExpiresAt,
      activationToken,
      onboardingEmailStatus,
      onboardingEmailSentAt,
      brevoMessageId,
      tokenVersion: 1,
      registrationDate: cleanRegDate,
      approvedAt,
      approvedBy,
      rejectedAt,
      rejectedBy,
      rejectionReason,
      employeeCode: '',
    };

    sheet.addRow([
      newUser.id,
      newUser.name,
      newUser.email,
      passwordHash,
      newUser.role,
      newUser.username,
      newUser.department,
      newUser.position,
      newUser.joiningDate,
      newUser.contactNumber,
      newUser.resume,
      newUser.personalEmail,
      newUser.accountStatus,
      String(newUser.mustChangePassword),
      newUser.tempPasswordExpiresAt,
      newUser.activationToken,
      newUser.onboardingEmailStatus,
      newUser.onboardingEmailSentAt,
      newUser.brevoMessageId,
      '1',
      newUser.registrationDate,
      newUser.approvedAt,
      newUser.approvedBy,
      newUser.rejectedAt,
      newUser.rejectedBy,
      newUser.rejectionReason,
      '',
    ]);

    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);
    return newUser;
  });
}

/**
 * Assigns a sequential Employee ID starting at "EMP - 01" on an approved non-admin employee's first login.
 * Existing codes matching "EMP - <n>" are preserved idempotently.
 */
async function assignEmployeeCodeOnLogin(userId) {
  if (!userId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    await _refreshFromCloudOnRead({ forceCheck: true });

    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const userSheet = workbook.getWorksheet('Users');
    if (!userSheet) return null;

    const cleanId = String(userId).trim();
    let targetRow = null;
    let maxSeq = 0;

    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(1)) === cleanId) {
        targetRow = row;
      }
      const code = getCellValueString(row.getCell(27)).trim();
      const match = /^EMP\s*-\s*(\d+)$/i.exec(code);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    });

    if (!targetRow) return null;
    const mapped = _mapUserRow(targetRow);
    if (String(mapped.role || '').toLowerCase() === 'admin') {
      if (!mapped.employeeCode) {
        targetRow.getCell(27).value = 'ADMIN-01';
        await safeWriteFile(workbook);
        mapped.employeeCode = 'ADMIN-01';
      }
      return mapped;
    }

    if (/^EMP\s*-\s*\d+$/i.test(String(mapped.employeeCode || '').trim())) {
      return mapped;
    }

    const nextSeq = maxSeq + 1;
    const assignedCode = `EMP - ${String(nextSeq).padStart(2, '0')}`;
    targetRow.getCell(27).value = assignedCode;
    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);

    return {
      ...mapped,
      employeeCode: assignedCode,
    };
  });
}

async function updateAdminCredentials({
  adminUserId = '',
  currentEmail = '',
  name,
  newEmail,
  currentPassword,
  newPassword,
  requireNewPassword = false,
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    await _refreshFromCloudOnRead({ forceCheck: true });

    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const userSheet = workbook.getWorksheet('Users');
    if (!userSheet) throw new Error('Users sheet not found');

    const cleanId = String(adminUserId || '').trim();
    const cleanCurrentEmail = String(currentEmail || '').trim().toLowerCase();
    let targetRow = null;

    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || targetRow) return;
      const rId = getCellValueString(row.getCell(1)).trim();
      const rEmail = getCellValueString(row.getCell(3)).trim().toLowerCase();
      const rRole = getCellValueString(row.getCell(5)).trim().toLowerCase();
      if (rRole !== 'admin') return;
      if ((cleanId && rId === cleanId) || (!cleanId && cleanCurrentEmail && rEmail === cleanCurrentEmail)) {
        targetRow = row;
      }
    });

    if (!targetRow) {
      throw new Error('Administrator account not found');
    }

    const user = _mapUserRow(targetRow);
    const isMatch = await bcrypt.compare(String(currentPassword || ''), user.passwordHash);
    if (!isMatch) {
      throw new Error('Current password is incorrect.');
    }

    const oldEmail = user.email.trim().toLowerCase();
    const targetEmail = (newEmail ? String(newEmail).trim().toLowerCase() : oldEmail);
    if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      throw new Error('Please provide a valid administrator email address.');
    }

    if (targetEmail !== oldEmail) {
      let emailConflict = false;
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || emailConflict) return;
        const rId = getCellValueString(row.getCell(1)).trim();
        const rEmail = getCellValueString(row.getCell(3)).trim().toLowerCase();
        if (rId !== user.id && rEmail === targetEmail) {
          emailConflict = true;
        }
      });
      if (emailConflict) {
        throw new Error('New email address is already in use');
      }
    }

    const trimmedNewPassword = typeof newPassword === 'string' ? newPassword : '';
    if (requireNewPassword && trimmedNewPassword.length < 6) {
      throw new Error('New password must be at least 6 characters long.');
    }

    let passwordHashToSave = user.passwordHash;
    let nextTokenVersion = user.tokenVersion || 1;
    let passwordUpdated = false;

    if (trimmedNewPassword) {
      if (trimmedNewPassword.length < 6) {
        throw new Error('New password must be at least 6 characters long.');
      }
      if (trimmedNewPassword === String(currentPassword || '')) {
        throw new Error('New password must be different from your current password.');
      }
      passwordHashToSave = await bcrypt.hash(trimmedNewPassword, 10);
      nextTokenVersion += 1;
      passwordUpdated = true;
    }

    const nameToSave = name && String(name).trim() ? String(name).trim() : user.name;

    targetRow.getCell(2).value = nameToSave;
    targetRow.getCell(3).value = targetEmail;
    targetRow.getCell(4).value = passwordHashToSave;
    if (!getCellValueString(targetRow.getCell(12)) || getCellValueString(targetRow.getCell(12)).toLowerCase() === oldEmail) {
      targetRow.getCell(12).value = targetEmail;
    }
    if (passwordUpdated) {
      targetRow.getCell(14).value = 'false';
      targetRow.getCell(20).value = String(nextTokenVersion);
    }

    if (targetEmail !== oldEmail) {
      const taskSheet = workbook.getWorksheet('Tasks');
      if (taskSheet) {
        taskSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (getCellValueString(row.getCell(2)).toLowerCase() === oldEmail) {
            row.getCell(2).value = targetEmail;
          }
          if (getCellValueString(row.getCell(9)).toLowerCase() === oldEmail) {
            row.getCell(9).value = targetEmail;
          }
        });
      }
      await syncUserProgressSheet(workbook);
    }

    await safeWriteFile(workbook);

    return {
      id: user.id,
      employeeCode: formatEmployeeDisplayCode(user),
      name: nameToSave,
      username: user.username,
      email: targetEmail,
      role: user.role,
      department: user.department || 'Management',
      tokenVersion: nextTokenVersion,
      passwordUpdated,
    };
  });
}

// --- TASK FUNCTIONS ---

async function getAllTasks() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const sheet = workbook.getWorksheet('Tasks');
    const tasks = [];
    if (!sheet) return tasks;

    // Build a lookup map of user email/name -> display name & department
    const userSheet = workbook.getWorksheet('Users');
    const emailToName = {};
    const nameOrEmailToDept = {};
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const uName = getCellValueString(row.getCell(2));
        const uEmail = getCellValueString(row.getCell(3)).toLowerCase();
        const uUsername = getCellValueString(row.getCell(6)).toLowerCase();
        const uDept = getCellValueString(row.getCell(7)) || 'IT';
        if (uEmail && uName) emailToName[uEmail] = uName;
        if (uEmail) nameOrEmailToDept[uEmail] = uDept;
        if (uName) nameOrEmailToDept[uName.toLowerCase()] = uDept;
        if (uUsername) nameOrEmailToDept[uUsername] = uDept;
      });
    }

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;

      const rawAssigned = getCellValueString(row.getCell(2));
      const assignedEmail = getCellValueString(row.getCell(9)) || (rawAssigned.includes('@') ? rawAssigned.toLowerCase() : '');
      const displayName = emailToName[rawAssigned.toLowerCase()] || rawAssigned;
      const cellDept = getCellValueString(row.getCell(16));
      const resolvedDept =
        cellDept ||
        nameOrEmailToDept[assignedEmail.toLowerCase()] ||
        nameOrEmailToDept[displayName.toLowerCase()] ||
        nameOrEmailToDept[rawAssigned.toLowerCase()] ||
        'IT';

      tasks.push({
        id: getCellValueString(row.getCell(1)),
        assignedTo: displayName,
        title: getCellValueString(row.getCell(3)),
        description: getCellValueString(row.getCell(4)),
        status: getCellValueString(row.getCell(5)) || 'Pending',
        updatedAt: getCellValueString(row.getCell(6)),
        userNote: getCellValueString(row.getCell(7)),
        proofAttachment: getCellValueString(row.getCell(8)),
        assignedToEmail: assignedEmail,
        adminFeedback: getCellValueString(row.getCell(10)),
        deadline: getCellValueString(row.getCell(11)),
        completedAt: getCellValueString(row.getCell(12)),
        createdAt: getCellValueString(row.getCell(13)),
        adminAttachment: getCellValueString(row.getCell(14)),
        adminChecked: getCellValueString(row.getCell(15)) === 'true' || getCellValueString(row.getCell(15)) === 'Checked',
        department: resolvedDept,
      });
    });

    return tasks;
  });
}

async function addTask(taskData) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Tasks');

    // Resolve user directly from Users sheet (avoid nested withExcelLock calls)
    const userSheet = workbook.getWorksheet('Users');
    const targetLower = String(taskData.assignedTo || '').trim().toLowerCase();
    let user = null;
    if (userSheet && targetLower) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || user) return;
        const uName = getCellValueString(row.getCell(2));
        const uEmail = getCellValueString(row.getCell(3)).toLowerCase();
        const uUsername = getCellValueString(row.getCell(6)).toLowerCase();
        if (
          uEmail === targetLower ||
          uName.toLowerCase() === targetLower ||
          uUsername === targetLower
        ) {
          user = {
            id: getCellValueString(row.getCell(1)),
            name: uName,
            email: uEmail,
            department: getCellValueString(row.getCell(7)) || 'IT',
          };
        }
      });
    }
    const assignedName = user ? user.name : taskData.assignedTo.trim();
    const assignedEmail = user ? user.email : (taskData.assignedTo.includes('@') ? taskData.assignedTo.trim().toLowerCase() : '');
    const taskDepartment = (taskData.department && taskData.department !== 'All' ? taskData.department : '') || user?.department || 'IT';

    const nowIso = new Date().toISOString();
    const newTask = {
      id: Date.now().toString(),
      assignedTo: assignedName,
      title: taskData.title,
      description: taskData.description || '',
      status: 'Pending',
      updatedAt: new Date().toLocaleString(),
      userNote: '',
      proofAttachment: taskData.proofAttachment || '',
      assignedToEmail: assignedEmail,
      adminFeedback: taskData.adminFeedback || '',
      deadline: taskData.deadline || '',
      completedAt: '',
      createdAt: nowIso,
      adminAttachment: taskData.adminAttachment || taskData.attachment || '',
      adminChecked: false,
      department: taskDepartment,
    };

    sheet.addRow([
      newTask.id,
      newTask.assignedTo,
      newTask.title,
      newTask.description,
      newTask.status,
      newTask.updatedAt,
      newTask.userNote,
      newTask.proofAttachment,
      newTask.assignedToEmail,
      newTask.adminFeedback,
      newTask.deadline,
      newTask.completedAt,
      newTask.createdAt,
      newTask.adminAttachment,
      'false',
      newTask.department,
    ]);

    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);
    return newTask;
  });
}

async function updateTask(taskId, { status, userNote, proofAttachment, adminFeedback, deadline, description, adminAttachment, adminChecked }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Tasks');
    let updatedTask = null;

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (row.getCell(1).value?.toString() === taskId.toString()) {
        let completedAtVal = getCellValueString(row.getCell(12));

        if (status !== undefined) {
          row.getCell(5).value = status;
          if (status === 'Completed') {
            if (!completedAtVal) {
              completedAtVal = new Date().toISOString();
              row.getCell(12).value = completedAtVal;
            }
          } else {
            completedAtVal = '';
            row.getCell(12).value = '';
          }
        }
        if (userNote !== undefined) row.getCell(7).value = userNote;
        if (proofAttachment !== undefined) row.getCell(8).value = proofAttachment;
        if (adminFeedback !== undefined) row.getCell(10).value = adminFeedback;
        if (deadline !== undefined) row.getCell(11).value = deadline;
        if (description !== undefined) row.getCell(4).value = description;
        if (adminAttachment !== undefined) row.getCell(14).value = adminAttachment;
        if (adminChecked !== undefined) row.getCell(15).value = adminChecked ? 'true' : 'false';
        row.getCell(6).value = new Date().toLocaleString();

        const rawAssigned = getCellValueString(row.getCell(2));
        const assignedEmail = getCellValueString(row.getCell(9));
        let createdAtVal = getCellValueString(row.getCell(13));
        if (!createdAtVal) {
          createdAtVal = new Date().toISOString();
          row.getCell(13).value = createdAtVal;
        }

        updatedTask = {
          id: row.getCell(1).value?.toString(),
          assignedTo: rawAssigned,
          title: row.getCell(3).value?.toString(),
          description: row.getCell(4).value?.toString() || '',
          status: row.getCell(5).value?.toString(),
          updatedAt: row.getCell(6).value?.toString(),
          userNote: getCellValueString(row.getCell(7)),
          proofAttachment: getCellValueString(row.getCell(8)),
          assignedToEmail: assignedEmail,
          adminFeedback: getCellValueString(row.getCell(10)),
          deadline: getCellValueString(row.getCell(11)),
          completedAt: getCellValueString(row.getCell(12)),
          createdAt: createdAtVal,
          adminAttachment: getCellValueString(row.getCell(14)),
          adminChecked: getCellValueString(row.getCell(15)) === 'true' || getCellValueString(row.getCell(15)) === 'Checked',
        };
      }
    });

    if (updatedTask) {
      await syncUserProgressSheet(workbook);
      await safeWriteFile(workbook);
    }
    return updatedTask;
  });
}

// --- USER PROGRESS MODULES & STATS ---

async function syncUserProgressSheet(workbook) {
  const userSheet = workbook.getWorksheet('Users');
  const taskSheet = workbook.getWorksheet('Tasks');
  if (!userSheet || !taskSheet) return;

  const tasks = [];
  taskSheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    tasks.push({
      id: row.getCell(1).value?.toString(),
      assignedTo: (row.getCell(2).value?.toString() || '').trim().toLowerCase(),
      title: row.getCell(3).value?.toString() || '',
      description: row.getCell(4).value?.toString() || '',
      status: row.getCell(5).value?.toString() || 'Pending',
      updatedAt: row.getCell(6).value?.toString() || '',
      userNote: row.getCell(7).value?.toString() || '',
      proofAttachment: row.getCell(8).value?.toString() || '',
    });
  });

  let progressSheet = workbook.getWorksheet('UserProgress');
  if (!progressSheet) {
    progressSheet = workbook.addWorksheet('UserProgress');
    progressSheet.columns = [
      { header: 'userId', key: 'userId', width: 20 },
      { header: 'name', key: 'name', width: 25 },
      { header: 'email', key: 'email', width: 35 },
      { header: 'totalAssigned', key: 'totalAssigned', width: 16 },
      { header: 'completed', key: 'completed', width: 16 },
      { header: 'inProgress', key: 'inProgress', width: 16 },
      { header: 'incomplete', key: 'incomplete', width: 16 },
      { header: 'progressPercent', key: 'progressPercent', width: 18 },
      { header: 'lastUpdated', key: 'lastUpdated', width: 25 },
    ];
  } else {
    const rowCount = progressSheet.rowCount;
    for (let i = rowCount; i > 1; i--) {
      progressSheet.spliceRows(i, 1);
    }
  }

  const users = [];
  userSheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    users.push({
      id: row.getCell(1).value?.toString(),
      name: row.getCell(2).value?.toString() || 'Team Member',
      email: (row.getCell(3).value?.toString() || '').trim().toLowerCase(),
      role: row.getCell(5).value?.toString(),
    });
  });

  const knownEmails = new Set(users.map((u) => u.email));
  tasks.forEach((t) => {
    if (t.assignedTo && !knownEmails.has(t.assignedTo)) {
      knownEmails.add(t.assignedTo);
      users.push({
        id: `unreg-${t.assignedTo}`,
        name: t.assignedTo.split('@')[0],
        email: t.assignedTo,
        role: 'user',
      });
    }
  });

  users.forEach((user) => {
    if (user.role === 'admin') return;

    const userTasks = tasks.filter((t) => t.assignedTo === user.email);
    const totalAssigned = userTasks.length;
    const completed = userTasks.filter((t) => t.status === 'Completed').length;
    const inProgress = userTasks.filter((t) => t.status === 'In Progress').length;
    const incomplete = userTasks.filter((t) => (t.status || 'Pending') === 'Pending').length;
    const progressPercent = totalAssigned > 0 ? `${Math.round((completed / totalAssigned) * 100)}%` : '0%';
    const lastUpdated = new Date().toLocaleString();

    progressSheet.addRow([
      user.id,
      user.name,
      user.email,
      totalAssigned,
      completed,
      inProgress,
      incomplete,
      progressPercent,
      lastUpdated,
    ]);
  });
}

async function getAllUsers() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const userSheet = workbook.getWorksheet('Users');
    const users = [];

    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const mapped = _mapUserRow(row);
        delete mapped.passwordHash;
        users.push(mapped);
      });
    }
    return users;
  });
}

async function getEmployeeAccessRequests({ status = 'All', search = '', sort = 'newest' } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const scanRequests = async () => {
      const workbook = new ExcelJS.Workbook();
      await safeReadFile(workbook);
      const userSheet = workbook.getWorksheet('Users');
      const items = [];
      if (userSheet) {
        userSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          const mapped = _mapUserRow(row);
          if (mapped.role === 'admin') return;
          delete mapped.passwordHash;
          delete mapped.activationToken;
          items.push({
            ...mapped,
            employeeCode: formatEmployeeDisplayCode(mapped),
            phoneNumber: mapped.contactNumber || '',
            registrationDate: mapped.registrationDate || mapped.joiningDate || '',
          });
        });
      }
      return items;
    };

    await _refreshFromCloudOnRead({ forceCheck: false });
    const allItems = await scanRequests();

    const summary = {
      totalRequests: allItems.length,
      pendingRequests: allItems.filter((u) => u.normalizedStatus === 'pending').length,
      approvedRequests: allItems.filter((u) => u.normalizedStatus === 'approved').length,
      rejectedRequests: allItems.filter((u) => u.normalizedStatus === 'rejected').length,
    };

    const filterNorm = String(status || 'All').trim().toLowerCase();
    const q = String(search || '').trim().toLowerCase();

    const filtered = allItems.filter((u) => {
      const statusOk =
        filterNorm === 'all' ||
        u.normalizedStatus === filterNorm ||
        String(u.accountStatus || '').toLowerCase() === filterNorm;
      if (!statusOk) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.personalEmail || '').toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q) ||
        (u.phoneNumber || '').toLowerCase().includes(q) ||
        (u.department || '').toLowerCase().includes(q) ||
        u.employeeCode.toLowerCase().includes(q)
      );
    });

    const sortDir = String(sort || 'newest').toLowerCase() === 'oldest' ? 1 : -1;
    filtered.sort((a, b) => {
      const tA = Date.parse(a.registrationDate || a.joiningDate || 0) || Number(a.id) || 0;
      const tB = Date.parse(b.registrationDate || b.joiningDate || 0) || Number(b.id) || 0;
      return (tA - tB) * sortDir;
    });

    return { summary, requests: filtered };
  });
}

async function _transitionEmployeeAccess({ userId, decision, adminIdentifier, reason = '' }) {
  if (!userId) throw new Error('Employee ID is required');
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const userSheet = workbook.getWorksheet('Users');
    if (!userSheet) throw new Error('Users sheet not found');

    let targetRow = null;
    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || targetRow) return;
      if (getCellValueString(row.getCell(1)) === String(userId).trim()) {
        targetRow = row;
      }
    });

    if (!targetRow) throw new Error('Employee request not found');
    const existing = _mapUserRow(targetRow);
    if (existing.role === 'admin') {
      throw new Error('Administrator accounts cannot be modified through employee access requests.');
    }

    const nowIso = new Date().toISOString();
    const actor = String(adminIdentifier || 'Admin').trim();
    const nextTokenVersion = (Number(existing.tokenVersion) || 1) + 1;

    if (decision === 'approve') {
      targetRow.getCell(13).value = 'Approved';
      targetRow.getCell(14).value = 'false';
      targetRow.getCell(15).value = '';
      targetRow.getCell(16).value = '';
      targetRow.getCell(17).value = 'Admin Approved';
      targetRow.getCell(22).value = nowIso;
      targetRow.getCell(23).value = actor;
      targetRow.getCell(24).value = '';
      targetRow.getCell(25).value = '';
      targetRow.getCell(26).value = '';
    } else if (decision === 'reject') {
      targetRow.getCell(13).value = 'Rejected';
      targetRow.getCell(16).value = '';
      targetRow.getCell(17).value = 'Admin Rejected';
      targetRow.getCell(20).value = String(nextTokenVersion);
      targetRow.getCell(22).value = '';
      targetRow.getCell(23).value = '';
      targetRow.getCell(24).value = nowIso;
      targetRow.getCell(25).value = actor;
      targetRow.getCell(26).value = String(reason || '').trim();
    } else {
      throw new Error('Invalid access decision');
    }

    const updated = _mapUserRow(targetRow);
    delete updated.passwordHash;
    delete updated.activationToken;

    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);
    return updated;
  });
}

async function approveEmployeeAccess({ userId, adminIdentifier }) {
  return _transitionEmployeeAccess({ userId, decision: 'approve', adminIdentifier });
}

async function rejectEmployeeAccess({ userId, adminIdentifier, reason = '' }) {
  return _transitionEmployeeAccess({ userId, decision: 'reject', adminIdentifier, reason });
}

async function getUserProgressModules() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const docCounts = {};
    const employeeDocsSheet = workbook.getWorksheet('EmployeeDocuments');
    if (employeeDocsSheet) {
      employeeDocsSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const empId = getCellValueString(row.getCell(2));
        if (empId) {
          docCounts[empId] = (docCounts[empId] || 0) + 1;
        }
      });
    }

    const empProfileMap = {};
    const empProfileSheet = workbook.getWorksheet('EmployeeProfiles');
    if (empProfileSheet) {
      empProfileSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const empId = getCellValueString(row.getCell(1));
        if (empId) {
          empProfileMap[empId] = {
            employeeCategory: getCellValueString(row.getCell(2)) || 'EXPERIENCED',
            dateOfBirth: getCellValueString(row.getCell(3)) || '',
            gender: getCellValueString(row.getCell(4)) || '',
            residentialAddress: getCellValueString(row.getCell(5)) || '',
            reportingManager: getCellValueString(row.getCell(6)) || '',
          };
        }
      });
    }

    const users = [];
    const userSheet = workbook.getWorksheet('Users');
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const mapped = _mapUserRow(row);
        delete mapped.passwordHash;
        users.push(mapped);
      });
    }

    const tasks = await getAllTasks();

    const knownIdentifiers = new Set(users.map((u) => u.email).concat(users.map((u) => u.name.toLowerCase())));
    tasks.forEach((t) => {
      const rawAssigned = (t.assignedTo || '').trim();
      if (rawAssigned && !knownIdentifiers.has(rawAssigned.toLowerCase())) {
        knownIdentifiers.add(rawAssigned.toLowerCase());
        const isEmail = rawAssigned.includes('@');
        const fallbackName = isEmail ? rawAssigned.split('@')[0] : rawAssigned;
        const fallbackEmail = t.assignedToEmail || (isEmail ? rawAssigned.toLowerCase() : `${rawAssigned.toLowerCase().replace(/\s+/g, '')}@company.com`);
        users.push({
          id: `unreg-${rawAssigned}`,
          name: fallbackName,
          username: fallbackName.toLowerCase().replace(/\s+/g, '_'),
          email: fallbackEmail,
          role: 'user',
          department: 'IT',
        });
      }
    });

    const memberUsers = users.filter((u) => u.role !== 'admin');

    return memberUsers.map((user) => {
      const uEmail = (user.email || '').toLowerCase();
      const uName = (user.name || '').toLowerCase();
      const uUsername = (user.username || '').toLowerCase();

      const userTasks = tasks.filter((t) => {
        const assigned = (t.assignedTo || '').toLowerCase();
        const assignedEmail = (t.assignedToEmail || '').toLowerCase();
        return (
          assigned === uName ||
          assigned === uEmail ||
          (uUsername && assigned === uUsername) ||
          (assignedEmail && assignedEmail === uEmail)
        );
      });

      const totalAssigned = userTasks.length;
      const completedTasks = userTasks.filter((t) => t.status === 'Completed');
      const inProgressTasks = userTasks.filter((t) => t.status === 'In Progress');
      const incompleteTasks = userTasks.filter((t) => (t.status || 'Pending') === 'Pending');
      const progressPercent = totalAssigned > 0 ? Math.round((completedTasks.length / totalAssigned) * 100) : 0;

      const tasksWithNotes = userTasks.filter((t) => t.userNote && t.userNote.trim());
      const latestNoteTask = tasksWithNotes.length > 0 ? tasksWithNotes[tasksWithNotes.length - 1] : null;
      const proofsCount = userTasks.filter((t) => t.proofAttachment && t.proofAttachment.trim()).length;
      const tasksWithFeedback = userTasks.filter((t) => t.adminFeedback && t.adminFeedback.trim());
      const latestFeedbackTask = tasksWithFeedback.length > 0 ? tasksWithFeedback[tasksWithFeedback.length - 1] : null;

      const hrdProf = empProfileMap[String(user.id)] || {};
      return {
        userId: user.id,
        employeeCode: formatEmployeeDisplayCode(user),
        employeeCategory: hrdProf.employeeCategory || 'EXPERIENCED',
        reportingManager: hrdProf.reportingManager || '',
        name: user.name,
        username: user.username,
        email: user.email,
        department: user.department || 'IT',
        position: user.position || 'Associate Specialist',
        joiningDate: user.joiningDate || '',
        contactNumber: user.contactNumber || '',
        resume: user.resume || '',
        personalEmail: user.personalEmail || user.email,
        accountStatus: user.accountStatus || 'Active',
        normalizedStatus: normalizeAccountStatus(user.accountStatus),
        mustChangePassword: Boolean(user.mustChangePassword),
        registrationDate: user.registrationDate || user.joiningDate || '',
        approvedAt: user.approvedAt || '',
        approvedBy: user.approvedBy || '',
        rejectedAt: user.rejectedAt || '',
        rejectedBy: user.rejectedBy || '',
        rejectionReason: user.rejectionReason || '',
        onboardingEmailStatus: user.onboardingEmailStatus || 'Not Required',
        onboardingEmailSentAt: user.onboardingEmailSentAt || '',
        documentsCount: docCounts[user.id] || 0,
        totalAssigned,
        completedCount: completedTasks.length,
        inProgressCount: inProgressTasks.length,
        incompleteCount: incompleteTasks.length,
        progressPercent,
        proofsCount,
        feedbacksCount: tasksWithFeedback.length,
        latestFeedback: latestFeedbackTask ? latestFeedbackTask.adminFeedback : '',
        latestFeedbackTaskTitle: latestFeedbackTask ? latestFeedbackTask.title : '',
        latestNote: latestNoteTask ? latestNoteTask.userNote : '',
        latestNoteTaskTitle: latestNoteTask ? latestNoteTask.title : '',
        latestNoteDate: latestNoteTask ? latestNoteTask.updatedAt : '',
        latestProof: latestNoteTask ? latestNoteTask.proofAttachment : '',
        tasks: userTasks,
      };
    });
  });
}

async function getAttendanceLogs() {
  return withExcelLock(async () => {
    const users = await getAllUsers();
    const tasks = await getAllTasks();
    const members = users.filter((u) => u.role !== 'admin');

    return members.map((u, idx) => {
      const userTasks = tasks.filter((t) => {
        const assigned = (t.assignedTo || '').toLowerCase();
        const assignedEmail = (t.assignedToEmail || '').toLowerCase();
        return (
          assigned === u.name.toLowerCase() ||
          assigned === u.email.toLowerCase() ||
          assigned === u.username.toLowerCase() ||
          assignedEmail === u.email.toLowerCase()
        );
      });

      const total = userTasks.length;
      const completed = userTasks.filter((t) => t.status === 'Completed').length;
      const inProgress = userTasks.filter((t) => t.status === 'In Progress').length;
      const onTime = userTasks.filter((t) => {
        if (t.status !== 'Completed') return false;
        if (!t.deadline) return true;
        const comp = t.completedAt ? new Date(t.completedAt).getTime() : new Date(t.updatedAt).getTime();
        return comp <= new Date(t.deadline).getTime();
      }).length;

      const rate = total > 0 ? Math.round((completed / total) * 100) : 100;
      const onTimePct = completed > 0 ? Math.round((onTime / completed) * 100) : 100;

      let performanceTier = 'Excellent';
      let stars = '⭐⭐⭐⭐⭐';
      if (rate >= 90 && onTimePct >= 85) {
        performanceTier = 'Outstanding';
        stars = '⭐⭐⭐⭐⭐';
      } else if (rate >= 70) {
        performanceTier = 'Good';
        stars = '⭐⭐⭐⭐';
      } else if (rate >= 50) {
        performanceTier = 'Average';
        stars = '⭐⭐⭐';
      } else {
        performanceTier = 'Needs Focus';
        stars = '⭐⭐';
      }

      let workStatus = 'Active on Task';
      if (inProgress > 0) workStatus = 'Working on Task';
      else if (completed === total && total > 0) workStatus = 'Day Completed';
      else if (total === 0) workStatus = 'Ready for Work';

      const checkInTimes = ['08:45 AM', '09:00 AM', '09:15 AM', '08:50 AM', '09:05 AM'];
      const checkIn = checkInTimes[idx % checkInTimes.length];

      return {
        userId: u.id,
        name: u.name,
        username: u.username,
        email: u.email,
        department: u.department || 'IT',
        position: u.position || 'Associate Specialist',
        joiningDate: u.joiningDate || '',
        contactNumber: u.contactNumber || '',
        resume: u.resume || '',
        attendanceStatus: 'Present',
        checkInTime: `${checkIn} Today`,
        workStatus,
        totalAssigned: total,
        completedCount: completed,
        inProgressCount: inProgress,
        completionRate: rate,
        onTimeRate: onTimePct,
        performanceTier,
        stars,
        lastActive: userTasks[userTasks.length - 1]?.updatedAt || 'Recently active',
      };
    });
  });
}

// --- ATTACHMENT RECORD MANAGEMENT ---

async function addAttachmentRecord({
  taskId,
  fileName,
  originalFileName,
  fileType,
  fileSize,
  uploadedBy,
  uploadedRole,
  uploadDirection,
  googleDriveFileId,
  googleDriveFolderId,
  bucketName = 'communication-attachments',
  storagePath = '',
  cloudStoragePath = '',
  description = '',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let attachmentSheet = workbook.getWorksheet('Attachments');
    if (!attachmentSheet) {
      attachmentSheet = workbook.addWorksheet('Attachments');
      attachmentSheet.columns = [
        { header: 'Attachment_ID', key: 'Attachment_ID', width: 25 },
        { header: 'Task_ID', key: 'Task_ID', width: 25 },
        { header: 'File_Name', key: 'File_Name', width: 35 },
        { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
        { header: 'File_Type', key: 'File_Type', width: 25 },
        { header: 'File_Size', key: 'File_Size', width: 18 },
        { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
        { header: 'Uploaded_Role', key: 'Uploaded_Role', width: 18 },
        { header: 'Upload_Direction', key: 'Upload_Direction', width: 22 },
        { header: 'Google_Drive_File_ID', key: 'Google_Drive_File_ID', width: 38 },
        { header: 'Google_Drive_Folder_ID', key: 'Google_Drive_Folder_ID', width: 38 },
        { header: 'Uploaded_Date', key: 'Uploaded_Date', width: 25 },
        { header: 'Description', key: 'Description', width: 45 },
      ];
    }

    const attachmentId = `att_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const uploadedDate = new Date().toISOString();

    const row = [
      attachmentId,
      String(taskId).trim(),
      fileName || originalFileName,
      originalFileName || fileName,
      fileType || 'application/octet-stream',
      typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0,
      uploadedBy || 'Unknown',
      uploadedRole || 'user',
      uploadDirection || 'User_to_Admin',
      googleDriveFileId || '',
      googleDriveFolderId || '',
      uploadedDate,
      description || '',
      storagePath || cloudStoragePath || '',
      bucketName || 'communication-attachments',
    ];

    attachmentSheet.addRow(row);
    await safeWriteFile(workbook);

    return {
      attachmentId,
      taskId: String(taskId).trim(),
      fileName: fileName || originalFileName,
      originalFileName: originalFileName || fileName,
      fileType: fileType || 'application/octet-stream',
      fileSize: typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0,
      uploadedBy: uploadedBy || 'Unknown',
      uploadedRole: uploadedRole || 'user',
      uploadDirection: uploadDirection || 'User_to_Admin',
      googleDriveFileId: googleDriveFileId || '',
      googleDriveFolderId: googleDriveFolderId || '',
      bucketName: bucketName || 'communication-attachments',
      storagePath: storagePath || cloudStoragePath || '',
      cloudStoragePath: cloudStoragePath || storagePath || '',
      uploadedDate,
      description: description || '',
    };
  });
}

async function getAttachmentsByTaskId(taskId) {
  if (!taskId) return [];
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const attachmentSheet = workbook.getWorksheet('Attachments');
    if (!attachmentSheet) return [];

    const attachments = [];
    const targetId = String(taskId).trim();

    attachmentSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rowTaskId = getCellValueString(row.getCell(2));
      if (rowTaskId === targetId) {
        attachments.push({
          id: getCellValueString(row.getCell(1)),
          attachmentId: getCellValueString(row.getCell(1)),
          taskId: rowTaskId,
          fileName: getCellValueString(row.getCell(3)),
          originalFileName: getCellValueString(row.getCell(4)),
          fileType: getCellValueString(row.getCell(5)),
          fileSize: parseInt(getCellValueString(row.getCell(6)), 10) || 0,
          uploadedBy: getCellValueString(row.getCell(7)),
          uploadedRole: getCellValueString(row.getCell(8)),
          uploadDirection: getCellValueString(row.getCell(9)),
          googleDriveFileId: getCellValueString(row.getCell(10)),
          googleDriveFolderId: getCellValueString(row.getCell(11)),
          createdAt: getCellValueString(row.getCell(12)),
          uploadedDate: getCellValueString(row.getCell(12)),
          description: getCellValueString(row.getCell(13)),
          storagePath: getCellValueString(row.getCell(14)),
          cloudStoragePath: getCellValueString(row.getCell(14)),
          bucketName: getCellValueString(row.getCell(15)) || 'communication-attachments',
        });
      }
    });

    return attachments;
  });
}

async function getAttachmentById(attachmentId) {
  if (!attachmentId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const attachmentSheet = workbook.getWorksheet('Attachments');
    if (!attachmentSheet) return null;

    const targetId = String(attachmentId).trim();
    let found = null;

    attachmentSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      const id = getCellValueString(row.getCell(1));
      if (id === targetId) {
        found = {
          attachmentId: id,
          taskId: getCellValueString(row.getCell(2)),
          fileName: getCellValueString(row.getCell(3)),
          originalFileName: getCellValueString(row.getCell(4)),
          fileType: getCellValueString(row.getCell(5)),
          fileSize: parseInt(getCellValueString(row.getCell(6)), 10) || 0,
          uploadedBy: getCellValueString(row.getCell(7)),
          uploadedRole: getCellValueString(row.getCell(8)),
          uploadDirection: getCellValueString(row.getCell(9)),
          googleDriveFileId: getCellValueString(row.getCell(10)),
          googleDriveFolderId: getCellValueString(row.getCell(11)),
          uploadedDate: getCellValueString(row.getCell(12)),
          description: getCellValueString(row.getCell(13)),
          storagePath: getCellValueString(row.getCell(14)),
          cloudStoragePath: getCellValueString(row.getCell(14)),
          bucketName: getCellValueString(row.getCell(15)) || 'communication-attachments',
        };
      }
    });

    return found;
  });
}

async function deleteAttachmentRecord(attachmentId) {
  if (!attachmentId) return false;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const attachmentSheet = workbook.getWorksheet('Attachments');
    if (!attachmentSheet) return false;

    const targetId = String(attachmentId).trim();
    let rowToDelete = null;

    attachmentSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || rowToDelete) return;
      const id = getCellValueString(row.getCell(1));
      if (id === targetId) {
        rowToDelete = rowNumber;
      }
    });

    if (!rowToDelete) return false;

    attachmentSheet.spliceRows(rowToDelete, 1);
    await safeWriteFile(workbook);
    return true;
  });
}

async function getAllAttachments() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const attachmentSheet = workbook.getWorksheet('Attachments');
    if (!attachmentSheet) return [];

    const attachments = [];
    attachmentSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      attachments.push({
        id: getCellValueString(row.getCell(1)),
        attachmentId: getCellValueString(row.getCell(1)),
        taskId: getCellValueString(row.getCell(2)),
        fileName: getCellValueString(row.getCell(3)),
        originalFileName: getCellValueString(row.getCell(4)),
        fileType: getCellValueString(row.getCell(5)),
        fileSize: parseInt(getCellValueString(row.getCell(6)), 10) || 0,
        uploadedBy: getCellValueString(row.getCell(7)),
        uploadedRole: getCellValueString(row.getCell(8)),
        uploadDirection: getCellValueString(row.getCell(9)),
        googleDriveFileId: getCellValueString(row.getCell(10)),
        googleDriveFolderId: getCellValueString(row.getCell(11)),
        createdAt: getCellValueString(row.getCell(12)),
        uploadedDate: getCellValueString(row.getCell(12)),
        description: getCellValueString(row.getCell(13)),
        storagePath: getCellValueString(row.getCell(14)),
        cloudStoragePath: getCellValueString(row.getCell(14)),
        bucketName: getCellValueString(row.getCell(15)) || 'communication-attachments',
      });
    });

    return attachments;
  });
}

async function getSetting(key) {
  if (!key) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Settings');
    if (!sheet) return null;

    let result = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1 && getCellValueString(row.getCell(1)) === key) {
        result = getCellValueString(row.getCell(2));
      }
    });
    return result;
  });
}

async function saveSetting(key, value) {
  if (!key) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let sheet = workbook.getWorksheet('Settings');
    if (!sheet) {
      sheet = workbook.addWorksheet('Settings');
      sheet.columns = [
        { header: 'Key', key: 'Key', width: 30 },
        { header: 'Value', key: 'Value', width: 60 },
        { header: 'Updated_At', key: 'Updated_At', width: 25 },
      ];
    }

    let foundRow = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1 && getCellValueString(row.getCell(1)) === key) {
        foundRow = row;
      }
    });

    const nowIso = new Date().toISOString();
    if (foundRow) {
      foundRow.getCell(2).value = String(value);
      foundRow.getCell(3).value = nowIso;
    } else {
      sheet.addRow([key, String(value), nowIso]);
    }

    await safeWriteFile(workbook);
    return { key, value };
  });
}

// --- EMPLOYEE DOCUMENT MANAGEMENT ---

async function addEmployeeDocument({
  employeeId,
  documentName,
  originalFileName,
  category = 'Government ID Documents',
  documentType = 'Other',
  description = '',
  fileType = 'application/octet-stream',
  fileSize = 0,
  googleDriveFileId = '',
  googleDriveFolderId = '',
  cloudStoragePath = '',
  uploadedBy = 'Admin',
  visibility = 'Shared_With_Employee',
  accessPermissions = 'view,download',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let docSheet = workbook.getWorksheet('EmployeeDocuments');
    if (!docSheet) {
      docSheet = workbook.addWorksheet('EmployeeDocuments');
      docSheet.columns = [
        { header: 'Document_ID', key: 'Document_ID', width: 25 },
        { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
        { header: 'Document_Name', key: 'Document_Name', width: 35 },
        { header: 'Original_File_Name', key: 'Original_File_Name', width: 35 },
        { header: 'Category', key: 'Category', width: 25 },
        { header: 'Document_Type', key: 'Document_Type', width: 28 },
        { header: 'Description', key: 'Description', width: 45 },
        { header: 'File_Type', key: 'File_Type', width: 25 },
        { header: 'File_Size', key: 'File_Size', width: 18 },
        { header: 'Google_Drive_File_ID', key: 'Google_Drive_File_ID', width: 38 },
        { header: 'Google_Drive_Folder_ID', key: 'Google_Drive_Folder_ID', width: 38 },
        { header: 'Cloud_Storage_Path', key: 'Cloud_Storage_Path', width: 45 },
        { header: 'Uploaded_By', key: 'Uploaded_By', width: 25 },
        { header: 'Uploaded_Date', key: 'Uploaded_Date', width: 25 },
        { header: 'Visibility', key: 'Visibility', width: 22 },
        { header: 'Access_Permissions', key: 'Access_Permissions', width: 22 },
      ];
    }

    const documentId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const uploadedDate = new Date().toISOString();

    const row = [
      documentId,
      String(employeeId).trim(),
      documentName || originalFileName,
      originalFileName || documentName,
      category,
      documentType,
      description || '',
      fileType,
      typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0,
      googleDriveFileId || '',
      googleDriveFolderId || '',
      cloudStoragePath || '',
      uploadedBy || 'Admin',
      uploadedDate,
      visibility || 'Shared_With_Employee',
      accessPermissions || 'view,download',
    ];

    docSheet.addRow(row);
    await safeWriteFile(workbook);

    return {
      documentId,
      employeeId: String(employeeId).trim(),
      documentName: documentName || originalFileName,
      originalFileName: originalFileName || documentName,
      category,
      documentType,
      description: description || '',
      fileType,
      fileSize: typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0,
      googleDriveFileId: googleDriveFileId || '',
      googleDriveFolderId: googleDriveFolderId || '',
      cloudStoragePath: cloudStoragePath || '',
      uploadedBy: uploadedBy || 'Admin',
      uploadedDate,
      visibility: visibility || 'Shared_With_Employee',
      accessPermissions: accessPermissions || 'view,download',
    };
  });
}

async function getEmployeeDocuments(employeeId, { category, visibility } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmployeeDocuments');
    const docs = [];
    if (!sheet) return docs;

    const targetEmpId = employeeId ? String(employeeId).trim() : null;

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const empId = getCellValueString(row.getCell(2));
      const cat = getCellValueString(row.getCell(5));
      const vis = getCellValueString(row.getCell(15)) || 'Shared_With_Employee';

      if (targetEmpId && empId !== targetEmpId) return;
      if (category && cat.toLowerCase() !== category.toLowerCase()) return;
      if (visibility && vis !== visibility) return;

      docs.push({
        id: getCellValueString(row.getCell(1)),
        documentId: getCellValueString(row.getCell(1)),
        employeeId: empId,
        documentName: getCellValueString(row.getCell(3)),
        originalFileName: getCellValueString(row.getCell(4)),
        category: cat,
        documentType: getCellValueString(row.getCell(6)),
        description: getCellValueString(row.getCell(7)),
        fileType: getCellValueString(row.getCell(8)),
        fileSize: parseInt(getCellValueString(row.getCell(9)), 10) || 0,
        googleDriveFileId: getCellValueString(row.getCell(10)),
        googleDriveFolderId: getCellValueString(row.getCell(11)),
        cloudStoragePath: getCellValueString(row.getCell(12)),
        uploadedBy: getCellValueString(row.getCell(13)),
        uploadedDate: getCellValueString(row.getCell(14)),
        visibility: vis,
        accessPermissions: getCellValueString(row.getCell(16)) || 'view,download',
      });
    });

    return docs;
  });
}

async function getEmployeeDocumentById(docId) {
  if (!docId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmployeeDocuments');
    if (!sheet) return null;

    let found = null;
    const target = String(docId).trim();
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      if (getCellValueString(row.getCell(1)) === target) {
        found = {
          id: getCellValueString(row.getCell(1)),
          documentId: getCellValueString(row.getCell(1)),
          employeeId: getCellValueString(row.getCell(2)),
          documentName: getCellValueString(row.getCell(3)),
          originalFileName: getCellValueString(row.getCell(4)),
          category: getCellValueString(row.getCell(5)),
          documentType: getCellValueString(row.getCell(6)),
          description: getCellValueString(row.getCell(7)),
          fileType: getCellValueString(row.getCell(8)),
          fileSize: parseInt(getCellValueString(row.getCell(9)), 10) || 0,
          googleDriveFileId: getCellValueString(row.getCell(10)),
          googleDriveFolderId: getCellValueString(row.getCell(11)),
          cloudStoragePath: getCellValueString(row.getCell(12)),
          uploadedBy: getCellValueString(row.getCell(13)),
          uploadedDate: getCellValueString(row.getCell(14)),
          visibility: getCellValueString(row.getCell(15)) || 'Shared_With_Employee',
          accessPermissions: getCellValueString(row.getCell(16)) || 'view,download',
        };
      }
    });
    return found;
  });
}

async function updateEmployeeDocument(docId, updates = {}) {
  if (!docId) throw new Error('Document ID is required');
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmployeeDocuments');
    if (!sheet) throw new Error('EmployeeDocuments sheet not found');

    let updated = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updated) return;
      if (getCellValueString(row.getCell(1)) === String(docId).trim()) {
        if (updates.documentName !== undefined) row.getCell(3).value = updates.documentName;
        if (updates.originalFileName !== undefined) row.getCell(4).value = updates.originalFileName;
        if (updates.category !== undefined) row.getCell(5).value = updates.category;
        if (updates.documentType !== undefined) row.getCell(6).value = updates.documentType;
        if (updates.description !== undefined) row.getCell(7).value = updates.description;
        if (updates.fileType !== undefined) row.getCell(8).value = updates.fileType;
        if (updates.fileSize !== undefined) row.getCell(9).value = updates.fileSize;
        if (updates.googleDriveFileId !== undefined) row.getCell(10).value = updates.googleDriveFileId;
        if (updates.googleDriveFolderId !== undefined) row.getCell(11).value = updates.googleDriveFolderId;
        if (updates.cloudStoragePath !== undefined) row.getCell(12).value = updates.cloudStoragePath;
        if (updates.visibility !== undefined) row.getCell(15).value = updates.visibility;
        if (updates.accessPermissions !== undefined) row.getCell(16).value = updates.accessPermissions;

        updated = {
          documentId: getCellValueString(row.getCell(1)),
          employeeId: getCellValueString(row.getCell(2)),
          documentName: getCellValueString(row.getCell(3)),
          originalFileName: getCellValueString(row.getCell(4)),
          category: getCellValueString(row.getCell(5)),
          documentType: getCellValueString(row.getCell(6)),
          description: getCellValueString(row.getCell(7)),
          fileType: getCellValueString(row.getCell(8)),
          fileSize: parseInt(getCellValueString(row.getCell(9)), 10) || 0,
          googleDriveFileId: getCellValueString(row.getCell(10)),
          googleDriveFolderId: getCellValueString(row.getCell(11)),
          cloudStoragePath: getCellValueString(row.getCell(12)),
          uploadedBy: getCellValueString(row.getCell(13)),
          uploadedDate: getCellValueString(row.getCell(14)),
          visibility: getCellValueString(row.getCell(15)),
          accessPermissions: getCellValueString(row.getCell(16)),
        };
      }
    });

    if (!updated) throw new Error('Document not found to update');
    await safeWriteFile(workbook);
    return updated;
  });
}

async function deleteEmployeeDocument(docId) {
  if (!docId) return false;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmployeeDocuments');
    if (!sheet) return false;

    let targetRowNumber = null;
    let foundDoc = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || targetRowNumber) return;
      if (getCellValueString(row.getCell(1)) === String(docId).trim()) {
        targetRowNumber = rowNumber;
        foundDoc = {
          documentId: getCellValueString(row.getCell(1)),
          employeeId: getCellValueString(row.getCell(2)),
          googleDriveFileId: getCellValueString(row.getCell(10)),
          cloudStoragePath: getCellValueString(row.getCell(12)),
        };
      }
    });

    if (targetRowNumber) {
      sheet.spliceRows(targetRowNumber, 1);
      await safeWriteFile(workbook);
      return foundDoc;
    }
    return false;
  });
}

// --- DOCUMENT AUDIT LOGS ---

async function addDocumentAuditLog({
  employeeId,
  documentId = '',
  action,
  performedBy = 'System',
  performedRole = 'admin',
  details = '',
  ipAddress = '',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let auditSheet = workbook.getWorksheet('DocumentAuditLogs');
    if (!auditSheet) {
      auditSheet = workbook.addWorksheet('DocumentAuditLogs');
      auditSheet.columns = [
        { header: 'Log_ID', key: 'Log_ID', width: 25 },
        { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
        { header: 'Document_ID', key: 'Document_ID', width: 25 },
        { header: 'Action', key: 'Action', width: 25 },
        { header: 'Performed_By', key: 'Performed_By', width: 25 },
        { header: 'Performed_Role', key: 'Performed_Role', width: 18 },
        { header: 'Timestamp', key: 'Timestamp', width: 25 },
        { header: 'Details', key: 'Details', width: 50 },
        { header: 'IP_Address', key: 'IP_Address', width: 20 },
      ];
    }

    const logId = `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const timestamp = new Date().toISOString();

    const row = [
      logId,
      employeeId ? String(employeeId).trim() : '',
      documentId ? String(documentId).trim() : '',
      action || 'UNKNOWN',
      performedBy || 'Admin',
      performedRole || 'admin',
      timestamp,
      details || '',
      ipAddress || '127.0.0.1',
    ];

    auditSheet.addRow(row);
    await safeWriteFile(workbook);

    return {
      logId,
      employeeId: employeeId ? String(employeeId).trim() : '',
      documentId: documentId ? String(documentId).trim() : '',
      action,
      performedBy,
      performedRole,
      timestamp,
      details,
      ipAddress,
    };
  });
}

async function getDocumentAuditLogs({ employeeId, documentId, limit = 50 } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('DocumentAuditLogs');
    const logs = [];
    if (!sheet) return logs;

    const targetEmpId = employeeId ? String(employeeId).trim() : null;
    const targetDocId = documentId ? String(documentId).trim() : null;

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const empId = getCellValueString(row.getCell(2));
      const docId = getCellValueString(row.getCell(3));

      if (targetEmpId && empId !== targetEmpId) return;
      if (targetDocId && docId !== targetDocId) return;

      logs.push({
        id: getCellValueString(row.getCell(1)),
        logId: getCellValueString(row.getCell(1)),
        employeeId: empId,
        documentId: docId,
        action: getCellValueString(row.getCell(4)),
        performedBy: getCellValueString(row.getCell(5)),
        performedRole: getCellValueString(row.getCell(6)),
        timestamp: getCellValueString(row.getCell(7)),
        details: getCellValueString(row.getCell(8)),
        ipAddress: getCellValueString(row.getCell(9)),
      });
    });

    logs.reverse();
    return limit ? logs.slice(0, limit) : logs;
  });
}

/**
 * Records an entry in the EmailLogs sheet
 */
async function addEmailLog({
  employeeId,
  recipientEmail,
  subject,
  provider = 'gmail_smtp',
  providerMessageId = '',
  status = 'Processing',
  failureReason = '',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    let sheet = workbook.getWorksheet('EmailLogs');
    if (!sheet) {
      sheet = workbook.addWorksheet('EmailLogs');
      sheet.columns = [
        { header: 'Log_ID', key: 'Log_ID', width: 25 },
        { header: 'Employee_ID', key: 'Employee_ID', width: 25 },
        { header: 'Recipient_Email', key: 'Recipient_Email', width: 35 },
        { header: 'Subject', key: 'Subject', width: 40 },
        { header: 'Provider', key: 'Provider', width: 18 },
        { header: 'Provider_Message_ID', key: 'Provider_Message_ID', width: 45 },
        { header: 'Status', key: 'Status', width: 20 },
        { header: 'Created_At', key: 'Created_At', width: 25 },
        { header: 'Updated_At', key: 'Updated_At', width: 25 },
        { header: 'Failure_Reason', key: 'Failure_Reason', width: 45 },
      ];
    }

    const logId = `elog_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();
    sheet.addRow([
      logId,
      employeeId || '',
      recipientEmail || '',
      subject || '',
      provider || 'gmail_smtp',
      providerMessageId || '',
      status || 'Processing',
      now,
      now,
      failureReason || '',
    ]);

    await safeWriteFile(workbook);
    return {
      id: logId,
      employeeId,
      recipientEmail,
      subject,
      provider,
      providerMessageId,
      status,
      createdAt: now,
      updatedAt: now,
      failureReason,
    };
  });
}

/**
 * Updates an email log's status by providerMessageId or recipientEmail
 */
async function updateEmailLogStatus({ providerMessageId, recipientEmail, status, failureReason = '' }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmailLogs');
    if (!sheet) return null;

    let updated = null;
    const now = new Date().toISOString();

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updated) return;
      const rowMsgId = getCellValueString(row.getCell(6));
      const rowEmail = getCellValueString(row.getCell(3)).toLowerCase();

      const matchMsgId = providerMessageId && rowMsgId === providerMessageId;
      const matchEmail = !providerMessageId && recipientEmail && rowEmail === recipientEmail.toLowerCase();

      if (matchMsgId || matchEmail) {
        if (status) row.getCell(7).value = status;
        row.getCell(9).value = now;
        if (failureReason) row.getCell(10).value = failureReason;

        updated = {
          id: getCellValueString(row.getCell(1)),
          employeeId: getCellValueString(row.getCell(2)),
          recipientEmail: rowEmail,
          status: getCellValueString(row.getCell(7)),
          updatedAt: now,
        };
      }
    });

    if (updated) {
      await safeWriteFile(workbook);
    }
    return updated;
  });
}

/**
 * Gets email logs for an employee or all recent logs
 */
async function getEmailLogs({ employeeId, limit = 50 } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmailLogs');
    if (!sheet) return [];

    const logs = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rowEmpId = getCellValueString(row.getCell(2));
      if (!employeeId || rowEmpId === String(employeeId)) {
        logs.push({
          id: getCellValueString(row.getCell(1)),
          employeeId: rowEmpId,
          recipientEmail: getCellValueString(row.getCell(3)),
          subject: getCellValueString(row.getCell(4)),
          provider: getCellValueString(row.getCell(5)),
          providerMessageId: getCellValueString(row.getCell(6)),
          status: getCellValueString(row.getCell(7)),
          createdAt: getCellValueString(row.getCell(8)),
          updatedAt: getCellValueString(row.getCell(9)),
          failureReason: getCellValueString(row.getCell(10)),
        });
      }
    });

    logs.reverse();
    return limit ? logs.slice(0, limit) : logs;
  });
}

// --- DEPARTMENT MANAGEMENT FUNCTIONS ---

function normalizeDeptRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    name: getCellValueString(row.getCell(2)),
    code: getCellValueString(row.getCell(3)),
    description: getCellValueString(row.getCell(4)),
    headName: getCellValueString(row.getCell(5)),
    headEmail: getCellValueString(row.getCell(6)),
    contactInfo: getCellValueString(row.getCell(7)),
    status: getCellValueString(row.getCell(8)) || 'Active',
    createdAt: getCellValueString(row.getCell(9)),
    updatedAt: getCellValueString(row.getCell(10)),
  };
}

function normalizeDeptDocRow(row) {
  const category = getCellValueString(row.getCell(6));
  const storagePath = getCellValueString(row.getCell(8));
  const rawScope = getCellValueString(row.getCell(16));
  const inferredScope =
    rawScope ||
    (category.toLowerCase().includes('task') || storagePath.includes('/task-documents/')
      ? 'task-documents'
      : 'department-files');

  return {
    id: getCellValueString(row.getCell(1)),
    documentId: getCellValueString(row.getCell(1)),
    departmentId: getCellValueString(row.getCell(2)),
    departmentName: getCellValueString(row.getCell(3)),
    documentName: getCellValueString(row.getCell(4)),
    originalFileName: getCellValueString(row.getCell(5)),
    category,
    bucketName: getCellValueString(row.getCell(7)) || 'department-documents',
    storagePath,
    fileType: getCellValueString(row.getCell(9)) || 'application/octet-stream',
    fileSize: parseInt(getCellValueString(row.getCell(10)), 10) || 0,
    description: getCellValueString(row.getCell(11)),
    uploadedBy: getCellValueString(row.getCell(12)) || 'Admin',
    uploadedAt: getCellValueString(row.getCell(13)),
    updatedAt: getCellValueString(row.getCell(14)),
    departmentCode: getCellValueString(row.getCell(15)),
    documentScope: inferredScope,
    taskId: getCellValueString(row.getCell(17)),
    taskTitle: getCellValueString(row.getCell(18)),
    employeeId: getCellValueString(row.getCell(19)),
    uploadedRole: getCellValueString(row.getCell(20)) || 'admin',
  };
}

async function getAllDepartments({ includeArchived = true } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const deptSheet = workbook.getWorksheet('Departments');
    if (!deptSheet) return [];

    const depts = [];
    deptSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const d = normalizeDeptRow(row);
      if (!includeArchived && d.status === 'Archived') return;
      depts.push(d);
    });
    return depts;
  });
}

async function getDepartmentById(deptId) {
  if (!deptId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const deptSheet = workbook.getWorksheet('Departments');
    if (!deptSheet) return null;

    const target = String(deptId).trim().toLowerCase();
    let found = null;
    deptSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      const d = normalizeDeptRow(row);
      if (
        d.id.toLowerCase() === target ||
        d.code.toLowerCase() === target ||
        d.name.toLowerCase() === target
      ) {
        found = d;
      }
    });
    return found;
  });
}

async function createDepartment({
  name,
  code = '',
  description = '',
  headName = '',
  headEmail = '',
  contactInfo = '',
}) {
  if (!name || !String(name).trim()) {
    throw new Error('Department name is required.');
  }

  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const deptSheet = workbook.getWorksheet('Departments');
    if (!deptSheet) throw new Error('Departments sheet not initialized.');

    const cleanName = String(name).trim();
    const cleanCode = (code ? String(code).trim() : cleanName).replace(/\s+/g, ' ');
    const slugId = `dept-${cleanCode.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || Date.now()}`;

    let duplicate = null;
    deptSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || duplicate) return;
      const existing = normalizeDeptRow(row);
      if (
        existing.name.toLowerCase() === cleanName.toLowerCase() ||
        existing.code.toLowerCase() === cleanCode.toLowerCase()
      ) {
        duplicate = existing;
      }
    });

    if (duplicate) {
      throw new Error(`Department "${duplicate.name}" (${duplicate.code}) already exists.`);
    }

    const now = new Date().toISOString();
    const finalId = await (async () => {
      let existsId = false;
      deptSheet.eachRow((row, rowNumber) => {
        if (rowNumber > 1 && getCellValueString(row.getCell(1)) === slugId) existsId = true;
      });
      return existsId ? `${slugId}-${Date.now()}` : slugId;
    })();

    const record = {
      id: finalId,
      name: cleanName,
      code: cleanCode,
      description: String(description || '').trim(),
      headName: String(headName || '').trim(),
      headEmail: String(headEmail || '').trim(),
      contactInfo: String(contactInfo || '').trim(),
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    };

    deptSheet.addRow([
      record.id,
      record.name,
      record.code,
      record.description,
      record.headName,
      record.headEmail,
      record.contactInfo,
      record.status,
      record.createdAt,
      record.updatedAt,
    ]);

    await safeWriteFile(workbook);
    return record;
  });
}

async function updateDepartment(deptId, updates = {}) {
  if (!deptId) throw new Error('Department ID is required.');
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const deptSheet = workbook.getWorksheet('Departments');
    if (!deptSheet) throw new Error('Departments sheet not found.');

    const target = String(deptId).trim();
    let targetRow = null;
    let currentDept = null;

    deptSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || targetRow) return;
      if (getCellValueString(row.getCell(1)) === target) {
        targetRow = row;
        currentDept = normalizeDeptRow(row);
      }
    });

    if (!targetRow || !currentDept) {
      throw new Error('Department not found.');
    }

    const newName = updates.name !== undefined ? String(updates.name).trim() : currentDept.name;
    const newCode = updates.code !== undefined ? String(updates.code).trim() : currentDept.code;
    if (!newName) throw new Error('Department name cannot be empty.');

    // Prevent duplicates on other departments
    let dup = null;
    deptSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || dup) return;
      const other = normalizeDeptRow(row);
      if (other.id === currentDept.id) return;
      if (
        other.name.toLowerCase() === newName.toLowerCase() ||
        other.code.toLowerCase() === newCode.toLowerCase()
      ) {
        dup = other;
      }
    });
    if (dup) {
      throw new Error(`Another department "${dup.name}" (${dup.code}) already uses that name or code.`);
    }

    const now = new Date().toISOString();
    targetRow.getCell(2).value = newName;
    targetRow.getCell(3).value = newCode;
    if (updates.description !== undefined) targetRow.getCell(4).value = String(updates.description).trim();
    if (updates.headName !== undefined) targetRow.getCell(5).value = String(updates.headName).trim();
    if (updates.headEmail !== undefined) targetRow.getCell(6).value = String(updates.headEmail).trim();
    if (updates.contactInfo !== undefined) targetRow.getCell(7).value = String(updates.contactInfo).trim();
    if (updates.status !== undefined) targetRow.getCell(8).value = updates.status;
    targetRow.getCell(10).value = now;

    // Sync department name on Users & DepartmentDocuments if code/name changed
    if (newCode !== currentDept.code || newName !== currentDept.name) {
      const userSheet = workbook.getWorksheet('Users');
      if (userSheet) {
        userSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          const uDept = getCellValueString(row.getCell(7));
          if (uDept.toLowerCase() === currentDept.code.toLowerCase() || uDept.toLowerCase() === currentDept.name.toLowerCase()) {
            row.getCell(7).value = newCode;
          }
        });
      }
      const docsSheet = workbook.getWorksheet('DepartmentDocuments');
      if (docsSheet) {
        docsSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (getCellValueString(row.getCell(2)) === currentDept.id) {
            row.getCell(3).value = newName;
            row.getCell(14).value = now;
          }
        });
      }
      await syncUserProgressSheet(workbook);
    }

    const updated = normalizeDeptRow(targetRow);
    await safeWriteFile(workbook);
    return updated;
  });
}

async function deleteOrArchiveDepartment(deptId, { mode = 'archive' } = {}) {
  if (!deptId) throw new Error('Department ID is required.');
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const deptSheet = workbook.getWorksheet('Departments');
    if (!deptSheet) throw new Error('Departments sheet not found.');

    let rowIndexToAct = null;
    let dept = null;
    deptSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || rowIndexToAct) return;
      if (getCellValueString(row.getCell(1)) === String(deptId).trim()) {
        rowIndexToAct = rowNumber;
        dept = normalizeDeptRow(row);
      }
    });

    if (!dept) throw new Error('Department not found.');

    if (dept.code.toUpperCase() === 'HRD') {
      throw new Error('The core HRD department cannot be deleted or archived because employee compliance records depend on it.');
    }

    // Check employee dependencies
    const userSheet = workbook.getWorksheet('Users');
    let empCount = 0;
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const role = getCellValueString(row.getCell(5));
        if (role === 'admin') return;
        const uDept = getCellValueString(row.getCell(7)).toLowerCase();
        if (uDept === dept.code.toLowerCase() || uDept === dept.name.toLowerCase()) {
          empCount++;
        }
      });
    }

    // Check document dependencies
    const deptDocsSheet = workbook.getWorksheet('DepartmentDocuments');
    let docCount = 0;
    if (deptDocsSheet) {
      deptDocsSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        if (getCellValueString(row.getCell(2)) === dept.id) {
          docCount++;
        }
      });
    }

    if (empCount > 0 || docCount > 0) {
      if (mode === 'delete') {
        const err = new Error(
          `Cannot delete department "${dept.name}": ${empCount} employee(s) and ${docCount} document(s) are still linked to it. Reassign employees and remove documents first, or archive the department instead.`
        );
        err.statusCode = 409;
        err.dependencies = { employees: empCount, documents: docCount };
        throw err;
      }
      // Archive if active
      const row = deptSheet.getRow(rowIndexToAct);
      row.getCell(8).value = 'Archived';
      row.getCell(10).value = new Date().toISOString();
      await safeWriteFile(workbook);
      return { action: 'archived', department: normalizeDeptRow(row), dependencies: { employees: empCount, documents: docCount } };
    }

    if (mode === 'delete') {
      deptSheet.spliceRows(rowIndexToAct, 1);
      await safeWriteFile(workbook);
      return { action: 'deleted', departmentId: dept.id };
    } else {
      const row = deptSheet.getRow(rowIndexToAct);
      row.getCell(8).value = 'Archived';
      row.getCell(10).value = new Date().toISOString();
      await safeWriteFile(workbook);
      return { action: 'archived', department: normalizeDeptRow(row) };
    }
  });
}

// --- DEPARTMENT DOCUMENT FUNCTIONS ---

async function addDepartmentDocument({
  departmentId,
  departmentCode = '',
  departmentName,
  documentName,
  originalFileName,
  category = 'Department Policy',
  documentScope = 'department-files',
  taskId = '',
  taskTitle = '',
  employeeId = '',
  uploadedRole = 'admin',
  bucketName = 'department-documents',
  storagePath = '',
  fileType = 'application/octet-stream',
  fileSize = 0,
  description = '',
  uploadedBy = 'Admin',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('DepartmentDocuments');
    if (!sheet) throw new Error('DepartmentDocuments sheet not found.');

    const docId = `deptdoc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();

    const row = [
      docId,
      String(departmentId).trim(),
      departmentName || String(departmentId).trim(),
      documentName || originalFileName,
      originalFileName || documentName,
      category || 'Other',
      bucketName || 'department-documents',
      storagePath || '',
      fileType || 'application/octet-stream',
      typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0,
      description || '',
      uploadedBy || 'Admin',
      now,
      now,
      departmentCode || '',
      documentScope || 'department-files',
      taskId ? String(taskId).trim() : '',
      taskTitle || '',
      employeeId ? String(employeeId).trim() : '',
      uploadedRole || 'admin',
    ];

    sheet.addRow(row);
    await safeWriteFile(workbook);

    return {
      id: docId,
      documentId: docId,
      departmentId: String(departmentId).trim(),
      departmentCode: departmentCode || '',
      departmentName: departmentName || String(departmentId).trim(),
      documentName: documentName || originalFileName,
      originalFileName: originalFileName || documentName,
      category: category || 'Other',
      documentScope: documentScope || 'department-files',
      taskId: taskId ? String(taskId).trim() : '',
      taskTitle: taskTitle || '',
      employeeId: employeeId ? String(employeeId).trim() : '',
      uploadedRole: uploadedRole || 'admin',
      bucketName: bucketName || 'department-documents',
      storagePath: storagePath || '',
      fileType: fileType || 'application/octet-stream',
      fileSize: typeof fileSize === 'number' ? fileSize : parseInt(fileSize, 10) || 0,
      description: description || '',
      uploadedBy: uploadedBy || 'Admin',
      uploadedAt: now,
      updatedAt: now,
    };
  });
}

async function getDepartmentDocuments(departmentId, { category, scope, search, sort = 'newest' } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('DepartmentDocuments');
    if (!sheet) return [];

    const docs = [];
    const targetId = departmentId ? String(departmentId).trim() : null;
    const targetCat = category && category !== 'All' ? String(category).trim().toLowerCase() : null;
    const targetScope = scope && scope !== 'All' ? String(scope).trim().toLowerCase() : null;
    const q = search ? String(search).trim().toLowerCase() : null;

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const d = normalizeDeptDocRow(row);
      if (targetId && d.departmentId !== targetId) return;
      if (targetCat && d.category.toLowerCase() !== targetCat) return;
      if (targetScope && (d.documentScope || '').toLowerCase() !== targetScope) return;
      if (
        q &&
        !d.documentName.toLowerCase().includes(q) &&
        !d.originalFileName.toLowerCase().includes(q) &&
        !d.description.toLowerCase().includes(q) &&
        !d.category.toLowerCase().includes(q) &&
        !(d.taskTitle || '').toLowerCase().includes(q) &&
        !(d.taskId || '').toLowerCase().includes(q)
      ) {
        return;
      }
      docs.push(d);
    });

    docs.sort((a, b) => {
      const ta = new Date(a.uploadedAt || 0).getTime();
      const tb = new Date(b.uploadedAt || 0).getTime();
      return sort === 'oldest' ? ta - tb : tb - ta;
    });

    return docs;
  });
}

async function getDepartmentDocumentById(docId) {
  if (!docId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('DepartmentDocuments');
    if (!sheet) return null;

    let found = null;
    const target = String(docId).trim();
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      if (getCellValueString(row.getCell(1)) === target) {
        found = normalizeDeptDocRow(row);
      }
    });
    return found;
  });
}

async function deleteDepartmentDocument(docId) {
  if (!docId) return false;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('DepartmentDocuments');
    if (!sheet) return false;

    let rowIdx = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || rowIdx) return;
      if (getCellValueString(row.getCell(1)) === String(docId).trim()) {
        rowIdx = rowNumber;
      }
    });
    if (!rowIdx) return false;
    sheet.spliceRows(rowIdx, 1);
    await safeWriteFile(workbook);
    return true;
  });
}

// --- OFFICE LOCATION & GPS + QR ATTENDANCE PERSISTENCE ---

function normalizeOfficeLocationRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    officeName: getCellValueString(row.getCell(2)) || 'AIMV Tech HQ',
    latitude: parseFloat(getCellValueString(row.getCell(3))),
    longitude: parseFloat(getCellValueString(row.getCell(4))),
    registrationAccuracyMeters: parseFloat(getCellValueString(row.getCell(5))) || 0,
    allowedRadiusMeters: parseInt(getCellValueString(row.getCell(6)), 10) || 100,
    isActive: getCellValueString(row.getCell(7)) === 'true',
    registeredBy: getCellValueString(row.getCell(8)) || 'Admin',
    createdAt: getCellValueString(row.getCell(9)),
    updatedAt: getCellValueString(row.getCell(10)),
  };
}

async function getActiveOfficeLocation() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeLocations');
    if (!sheet) return null;

    let active = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = normalizeOfficeLocationRow(row);
      if (rec.isActive) active = rec;
    });
    return active;
  });
}

async function saveActiveOfficeLocation({
  officeName = 'AIMV Tech HQ',
  latitude,
  longitude,
  registrationAccuracyMeters = 0,
  allowedRadiusMeters = 100,
  registeredBy = 'Admin',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeLocations');
    if (!sheet) throw new Error('OfficeLocations sheet not found');

    const now = new Date().toISOString();
    // Deactivate all prior rows to enforce single active office location
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      row.getCell(7).value = 'false';
      row.getCell(10).value = now;
    });

    const id = `office_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const record = {
      id,
      officeName: String(officeName || 'AIMV Tech HQ').trim(),
      latitude: Number(latitude),
      longitude: Number(longitude),
      registrationAccuracyMeters: Math.round(Number(registrationAccuracyMeters || 0) * 100) / 100,
      allowedRadiusMeters: parseInt(allowedRadiusMeters, 10) || 100,
      isActive: true,
      registeredBy: String(registeredBy || 'Admin'),
      createdAt: now,
      updatedAt: now,
    };

    sheet.addRow([
      record.id,
      record.officeName,
      String(record.latitude),
      String(record.longitude),
      String(record.registrationAccuracyMeters),
      String(record.allowedRadiusMeters),
      'true',
      record.registeredBy,
      record.createdAt,
      record.updatedAt,
    ]);

    await safeWriteFile(workbook);
    return record;
  });
}

async function updateActiveOfficeRadius(allowedRadiusMeters) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeLocations');
    if (!sheet) return null;

    let updated = null;
    const now = new Date().toISOString();
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(7)) === 'true') {
        row.getCell(6).value = String(parseInt(allowedRadiusMeters, 10) || 100);
        row.getCell(10).value = now;
        updated = normalizeOfficeLocationRow(row);
      }
    });
    if (updated) await safeWriteFile(workbook);
    return updated;
  });
}

function normalizeAttendanceRecordRow(row) {
  const inDist = getCellValueString(row.getCell(10));
  const outDist = getCellValueString(row.getCell(11));
  const durMin = getCellValueString(row.getCell(16));
  return {
    id: getCellValueString(row.getCell(1)),
    employeeId: getCellValueString(row.getCell(2)),
    employeeName: getCellValueString(row.getCell(3)),
    employeeEmail: getCellValueString(row.getCell(4)),
    department: getCellValueString(row.getCell(5)),
    attendanceDate: getCellValueString(row.getCell(6)),
    checkInAt: getCellValueString(row.getCell(7)) || null,
    checkOutAt: getCellValueString(row.getCell(8)) || null,
    status: getCellValueString(row.getCell(9)),
    checkInDistanceMeters: inDist !== '' ? parseFloat(inDist) : null,
    checkOutDistanceMeters: outDist !== '' ? parseFloat(outDist) : null,
    createdAt: getCellValueString(row.getCell(12)),
    updatedAt: getCellValueString(row.getCell(13)),
    arrivalStatus: getCellValueString(row.getCell(14)) || '',
    departureStatus: getCellValueString(row.getCell(15)) || '',
    workingDurationMinutes: durMin !== '' ? parseInt(durMin, 10) : null,
    workingDurationLabel: getCellValueString(row.getCell(17)) || '',
    correctionReason: getCellValueString(row.getCell(18)) || '',
    correctedBy: getCellValueString(row.getCell(19)) || '',
    correctedAt: getCellValueString(row.getCell(20)) || '',
  };
}

async function getEmployeeAttendanceForDate(employeeId, attendanceDate) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceRecords');
    if (!sheet) return null;

    let found = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = normalizeAttendanceRecordRow(row);
      if (String(rec.employeeId) === String(employeeId) && rec.attendanceDate === attendanceDate) {
        found = rec;
      }
    });
    return found;
  });
}

async function getAllAttendanceRecords({ employeeId, date } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceRecords');
    if (!sheet) return [];

    const records = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = normalizeAttendanceRecordRow(row);
      if (employeeId && String(rec.employeeId) !== String(employeeId)) return;
      if (date && rec.attendanceDate !== date) return;
      records.push(rec);
    });
    records.reverse();
    return records;
  });
}

async function upsertAttendanceRecord({
  employeeId,
  employeeName,
  employeeEmail,
  department,
  attendanceDate,
  eventType,
  timestamp,
  distanceMeters,
  arrivalStatus = '',
  departureStatus = '',
  workingDurationMinutes = null,
  workingDurationLabel = '',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceRecords');
    if (!sheet) throw new Error('AttendanceRecords sheet not found');

    let existingRow = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (
        getCellValueString(row.getCell(2)) === String(employeeId) &&
        getCellValueString(row.getCell(6)) === attendanceDate
      ) {
        existingRow = row;
      }
    });

    if (existingRow) {
      const existingCheckIn = getCellValueString(existingRow.getCell(7));
      const existingCheckOut = getCellValueString(existingRow.getCell(8));
      if (eventType === 'CHECK_OUT') {
        if (!existingCheckIn) {
          const err = new Error('Check-out is not permitted before checking in.');
          err.statusCode = 409;
          throw err;
        }
        if (existingCheckOut) {
          const err = new Error('Attendance already completed for today (Checked In and Checked Out).');
          err.statusCode = 409;
          throw err;
        }
        existingRow.getCell(8).value = timestamp;
        existingRow.getCell(9).value = 'Checked Out';
        existingRow.getCell(11).value = String(distanceMeters);
        if (departureStatus) existingRow.getCell(15).value = departureStatus;
        if (workingDurationMinutes !== null && workingDurationMinutes !== undefined) {
          existingRow.getCell(16).value = String(workingDurationMinutes);
        }
        if (workingDurationLabel) existingRow.getCell(17).value = workingDurationLabel;
      } else {
        if (existingCheckIn) {
          const err = new Error(
            existingCheckOut
              ? 'Attendance already completed for today.'
              : 'You are already checked in today.'
          );
          err.statusCode = 409;
          throw err;
        }
        existingRow.getCell(7).value = timestamp;
        existingRow.getCell(9).value = 'Checked In';
        existingRow.getCell(10).value = String(distanceMeters);
        if (arrivalStatus) existingRow.getCell(14).value = arrivalStatus;
      }
      existingRow.getCell(13).value = timestamp;
      const updated = normalizeAttendanceRecordRow(existingRow);
      await safeWriteFile(workbook);
      return updated;
    }

    const id = `attrec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const record = {
      id,
      employeeId: String(employeeId),
      employeeName: employeeName || 'Employee',
      employeeEmail: employeeEmail || '',
      department: department || 'IT',
      attendanceDate,
      checkInAt: eventType === 'CHECK_IN' ? timestamp : null,
      checkOutAt: eventType === 'CHECK_OUT' ? timestamp : null,
      status: eventType === 'CHECK_OUT' ? 'Checked Out' : 'Checked In',
      checkInDistanceMeters: eventType === 'CHECK_IN' ? distanceMeters : null,
      checkOutDistanceMeters: eventType === 'CHECK_OUT' ? distanceMeters : null,
      createdAt: timestamp,
      updatedAt: timestamp,
      arrivalStatus: eventType === 'CHECK_IN' ? arrivalStatus : '',
      departureStatus: eventType === 'CHECK_OUT' ? departureStatus : '',
      workingDurationMinutes,
      workingDurationLabel,
      correctionReason: '',
      correctedBy: '',
      correctedAt: '',
    };

    sheet.addRow([
      record.id,
      record.employeeId,
      record.employeeName,
      record.employeeEmail,
      record.department,
      record.attendanceDate,
      record.checkInAt || '',
      record.checkOutAt || '',
      record.status,
      record.checkInDistanceMeters !== null ? String(record.checkInDistanceMeters) : '',
      record.checkOutDistanceMeters !== null ? String(record.checkOutDistanceMeters) : '',
      record.createdAt,
      record.updatedAt,
      record.arrivalStatus || '',
      record.departureStatus || '',
      record.workingDurationMinutes !== null && record.workingDurationMinutes !== undefined
        ? String(record.workingDurationMinutes)
        : '',
      record.workingDurationLabel || '',
      '',
      '',
      '',
    ]);

    await safeWriteFile(workbook);
    return record;
  });
}

async function addAttendanceVerification({
  attendanceId = '',
  employeeId,
  eventType,
  gpsVerified,
  gpsAccuracyMeters,
  distanceFromOfficeMeters,
  qrVerified,
  verificationStatus,
  failureReason = '',
  verifiedAt,
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceVerifications');
    if (!sheet) throw new Error('AttendanceVerifications sheet not found');

    const id = `verif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const ts = verifiedAt || new Date().toISOString();
    const record = {
      id,
      attendanceId: attendanceId || null,
      employeeId: String(employeeId),
      eventType,
      gpsVerified: Boolean(gpsVerified),
      gpsAccuracyMeters: Number(gpsAccuracyMeters || 0),
      distanceFromOfficeMeters:
        distanceFromOfficeMeters !== null && distanceFromOfficeMeters !== undefined
          ? Number(distanceFromOfficeMeters)
          : null,
      qrVerified: Boolean(qrVerified),
      verificationStatus,
      failureReason: failureReason || '',
      verifiedAt: ts,
    };

    sheet.addRow([
      record.id,
      record.attendanceId || '',
      record.employeeId,
      record.eventType,
      String(record.gpsVerified),
      String(record.gpsAccuracyMeters),
      record.distanceFromOfficeMeters !== null ? String(record.distanceFromOfficeMeters) : '',
      String(record.qrVerified),
      record.verificationStatus,
      record.failureReason,
      record.verifiedAt,
    ]);

    await safeWriteFile(workbook);
    return record;
  });
}

async function getAttendanceVerifications({ employeeId, limit = 100 } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceVerifications');
    if (!sheet) return [];

    const list = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const empId = getCellValueString(row.getCell(3));
      if (employeeId && String(empId) !== String(employeeId)) return;
      const distStr = getCellValueString(row.getCell(7));
      list.push({
        id: getCellValueString(row.getCell(1)),
        attendanceId: getCellValueString(row.getCell(2)) || null,
        employeeId: empId,
        eventType: getCellValueString(row.getCell(4)),
        gpsVerified: getCellValueString(row.getCell(5)) === 'true',
        gpsAccuracyMeters: parseFloat(getCellValueString(row.getCell(6))) || 0,
        distanceFromOfficeMeters: distStr !== '' ? parseFloat(distStr) : null,
        qrVerified: getCellValueString(row.getCell(8)) === 'true',
        verificationStatus: getCellValueString(row.getCell(9)),
        failureReason: getCellValueString(row.getCell(10)),
        verifiedAt: getCellValueString(row.getCell(11)),
      });
    });

    list.reverse();
    return limit ? list.slice(0, limit) : list;
  });
}

async function createQrTokenRecord({ tokenHash, officeId, expiresAt }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('QrTokens');
    if (!sheet) throw new Error('QrTokens sheet not found');

    const id = `qr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const rec = {
      id,
      tokenHash,
      officeId: officeId || '',
      expiresAt,
      isUsed: false,
      usedAt: null,
      usedBy: null,
      createdAt,
    };

    sheet.addRow([
      rec.id,
      rec.tokenHash,
      rec.officeId,
      rec.expiresAt,
      'false',
      '',
      '',
      rec.createdAt,
    ]);

    await safeWriteFile(workbook);
    return rec;
  });
}

async function findQrTokenByHash(tokenHash) {
  if (!tokenHash) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('QrTokens');
    if (!sheet) return null;

    let found = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      if (getCellValueString(row.getCell(2)) === tokenHash) {
        found = {
          id: getCellValueString(row.getCell(1)),
          tokenHash: getCellValueString(row.getCell(2)),
          officeId: getCellValueString(row.getCell(3)),
          expiresAt: getCellValueString(row.getCell(4)),
          isUsed: getCellValueString(row.getCell(5)) === 'true',
          usedAt: getCellValueString(row.getCell(6)) || null,
          usedBy: getCellValueString(row.getCell(7)) || null,
          createdAt: getCellValueString(row.getCell(8)),
        };
      }
    });
    return found;
  });
}

async function markQrTokenUsed(tokenHash, usedBy) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('QrTokens');
    if (!sheet) return false;

    let updated = false;
    const now = new Date().toISOString();
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updated) return;
      if (getCellValueString(row.getCell(2)) === tokenHash) {
        row.getCell(5).value = 'true';
        row.getCell(6).value = now;
        row.getCell(7).value = String(usedBy || '');
        updated = true;
      }
    });
    if (updated) await safeWriteFile(workbook);
    return updated;
  });
}

async function getAttendanceRecordById(recordId) {
  if (!recordId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceRecords');
    if (!sheet) return null;

    let found = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      if (getCellValueString(row.getCell(1)) === String(recordId).trim()) {
        found = normalizeAttendanceRecordRow(row);
      }
    });
    return found;
  });
}

async function correctAttendanceRecord(
  recordId,
  {
    checkInAt,
    checkOutAt,
    arrivalStatus,
    departureStatus,
    workingDurationMinutes,
    workingDurationLabel,
    status,
    correctionReason,
    correctedBy,
    correctedAt,
  }
) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceRecords');
    if (!sheet) return null;

    let updated = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updated) return;
      if (getCellValueString(row.getCell(1)) === String(recordId).trim()) {
        if (checkInAt !== undefined) row.getCell(7).value = checkInAt || '';
        if (checkOutAt !== undefined) row.getCell(8).value = checkOutAt || '';
        if (status !== undefined) row.getCell(9).value = status;
        row.getCell(13).value = correctedAt || new Date().toISOString();
        row.getCell(14).value = arrivalStatus || '';
        row.getCell(15).value = departureStatus || '';
        row.getCell(16).value =
          workingDurationMinutes !== null && workingDurationMinutes !== undefined
            ? String(workingDurationMinutes)
            : '';
        row.getCell(17).value = workingDurationLabel || '';
        row.getCell(18).value = correctionReason || '';
        row.getCell(19).value = correctedBy || 'Admin';
        row.getCell(20).value = correctedAt || new Date().toISOString();
        updated = normalizeAttendanceRecordRow(row);
      }
    });

    if (updated) await safeWriteFile(workbook);
    return updated;
  });
}

// --- PERMANENT OFFICE QR CODE PERSISTENCE ---

function normalizeOfficeQrRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    officeId: getCellValueString(row.getCell(2)),
    qrLabel: getCellValueString(row.getCell(3)) || 'Office Entrance Permanent QR',
    tokenHash: getCellValueString(row.getCell(4)),
    qrToken: getCellValueString(row.getCell(5)),
    isActive: getCellValueString(row.getCell(6)) === 'true',
    createdBy: getCellValueString(row.getCell(7)) || 'Admin',
    createdAt: getCellValueString(row.getCell(8)),
    deactivatedAt: getCellValueString(row.getCell(9)) || null,
  };
}

async function getActivePermanentOfficeQr(officeId = null) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeQrCodes');
    if (!sheet) return null;

    let active = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = normalizeOfficeQrRow(row);
      if (rec.isActive && (!officeId || String(rec.officeId) === String(officeId))) {
        active = rec;
      }
    });
    return active;
  });
}

async function getLatestPermanentOfficeQr(officeId = null) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeQrCodes');
    if (!sheet) return null;

    let latest = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = normalizeOfficeQrRow(row);
      if (!officeId || String(rec.officeId) === String(officeId)) {
        latest = rec;
      }
    });
    return latest;
  });
}

async function deactivatePermanentOfficeQrs(officeId = null) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeQrCodes');
    if (!sheet) return 0;

    const now = new Date().toISOString();
    let count = 0;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const isAct = getCellValueString(row.getCell(6)) === 'true';
      const rowOffice = getCellValueString(row.getCell(2));
      if (isAct && (!officeId || String(rowOffice) === String(officeId))) {
        row.getCell(6).value = 'false';
        row.getCell(9).value = now;
        count++;
      }
    });
    if (count > 0) await safeWriteFile(workbook);
    return count;
  });
}

async function createPermanentOfficeQrRecord({
  id,
  officeId,
  qrLabel = 'Office Entrance Permanent QR',
  tokenHash,
  qrToken,
  createdBy = 'Admin',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeQrCodes');
    if (!sheet) throw new Error('OfficeQrCodes sheet not found');

    const now = new Date().toISOString();
    // Enforce ONE active QR code by deactivating prior active ones
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(6)) === 'true') {
        row.getCell(6).value = 'false';
        row.getCell(9).value = now;
      }
    });

    const rec = {
      id: id || `OFFQR-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      officeId: String(officeId || ''),
      qrLabel: String(qrLabel || 'Office Entrance Permanent QR').trim(),
      tokenHash,
      qrToken,
      isActive: true,
      createdBy: String(createdBy || 'Admin'),
      createdAt: now,
      deactivatedAt: null,
    };

    sheet.addRow([
      rec.id,
      rec.officeId,
      rec.qrLabel,
      rec.tokenHash,
      rec.qrToken,
      'true',
      rec.createdBy,
      rec.createdAt,
      '',
    ]);

    await safeWriteFile(workbook);
    return rec;
  });
}

async function updatePermanentOfficeQrOfficeId(qrId, newOfficeId, qrLabel = null) {
  if (!qrId || !newOfficeId) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeQrCodes');
    if (!sheet) return null;

    let updated = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(1)) === String(qrId) && getCellValueString(row.getCell(6)) === 'true') {
        row.getCell(2).value = String(newOfficeId);
        if (qrLabel) row.getCell(3).value = String(qrLabel).trim();
        updated = normalizeOfficeQrRow(row);
      }
    });
    if (updated) await safeWriteFile(workbook);
    return updated;
  });
}

async function findPermanentOfficeQrByHash(tokenHash) {
  if (!tokenHash) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('OfficeQrCodes');
    if (!sheet) return null;

    let activeMatch = null;
    let latestMatch = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(4)) === tokenHash) {
        const rec = normalizeOfficeQrRow(row);
        latestMatch = rec;
        if (rec.isActive) activeMatch = rec;
      }
    });
    return activeMatch || latestMatch;
  });
}

async function getAttendanceSettingsExcel() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceSettings');
    const defaults = {
      id: 'default',
      officeStartTime: '10:00',
      officeEndTime: '19:00',
      timezone: 'Asia/Kolkata',
      lateGracePeriodMinutes: 0,
      earlyDepartureGracePeriodMinutes: 0,
      updatedBy: 'System Default',
      updatedAt: new Date().toISOString(),
    };
    if (!sheet) return defaults;

    let settings = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(1)) === 'default' || !settings) {
        settings = {
          id: getCellValueString(row.getCell(1)) || 'default',
          officeStartTime: getCellValueString(row.getCell(2)) || '10:00',
          officeEndTime: getCellValueString(row.getCell(3)) || '19:00',
          timezone: getCellValueString(row.getCell(4)) || 'Asia/Kolkata',
          lateGracePeriodMinutes: parseInt(getCellValueString(row.getCell(5)), 10) || 0,
          earlyDepartureGracePeriodMinutes: parseInt(getCellValueString(row.getCell(6)), 10) || 0,
          updatedBy: getCellValueString(row.getCell(7)) || 'Admin',
          updatedAt: getCellValueString(row.getCell(8)) || new Date().toISOString(),
        };
      }
    });
    return settings || defaults;
  });
}

async function saveAttendanceSettingsExcel({
  officeStartTime,
  officeEndTime,
  timezone,
  lateGracePeriodMinutes,
  earlyDepartureGracePeriodMinutes,
  updatedBy = 'Admin',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('AttendanceSettings');
    if (!sheet) throw new Error('AttendanceSettings sheet not found');

    const now = new Date().toISOString();
    let updatedRow = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updatedRow) return;
      if (getCellValueString(row.getCell(1)) === 'default') {
        row.getCell(2).value = officeStartTime;
        row.getCell(3).value = officeEndTime;
        row.getCell(4).value = timezone;
        row.getCell(5).value = String(lateGracePeriodMinutes);
        row.getCell(6).value = String(earlyDepartureGracePeriodMinutes);
        row.getCell(7).value = updatedBy;
        row.getCell(8).value = now;
        updatedRow = row;
      }
    });

    if (!updatedRow) {
      sheet.addRow([
        'default',
        officeStartTime,
        officeEndTime,
        timezone,
        String(lateGracePeriodMinutes),
        String(earlyDepartureGracePeriodMinutes),
        updatedBy,
        now,
      ]);
    }

    await safeWriteFile(workbook);
    return {
      id: 'default',
      officeStartTime,
      officeEndTime,
      timezone,
      lateGracePeriodMinutes,
      earlyDepartureGracePeriodMinutes,
      updatedBy,
      updatedAt: now,
    };
  });
}

// --- HRD EMPLOYEE CATEGORIES (INTERN / EXPERIENCED) PERSISTENCE ---

async function getAllEmployeeProfileRecords() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmployeeProfiles');
    if (!sheet) return [];

    const profiles = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const empId = getCellValueString(row.getCell(1));
      if (!empId) return;
      profiles.push({
        employeeId: empId,
        employeeCategory: getCellValueString(row.getCell(2)) || 'EXPERIENCED',
        dateOfBirth: getCellValueString(row.getCell(3)) || '',
        gender: getCellValueString(row.getCell(4)) || '',
        residentialAddress: getCellValueString(row.getCell(5)) || '',
        reportingManager: getCellValueString(row.getCell(6)) || '',
        updatedBy: getCellValueString(row.getCell(7)) || '',
        updatedAt: getCellValueString(row.getCell(8)) || '',
        currentAddress: getCellValueString(row.getCell(9)) || getCellValueString(row.getCell(5)) || '',
        permanentAddress: getCellValueString(row.getCell(10)) || getCellValueString(row.getCell(5)) || '',
        collegeId: getCellValueString(row.getCell(11)) || '',
        panNumber: getCellValueString(row.getCell(12)) || '',
        aadhaarNumber: getCellValueString(row.getCell(13)) || '',
        salary: getCellValueString(row.getCell(14)) || '',
        employmentType: getCellValueString(row.getCell(15)) || '',
        collegeName: getCellValueString(row.getCell(16)) || '',
        universityName: getCellValueString(row.getCell(17)) || '',
      });
    });
    return profiles;
  });
}

async function getEmployeeProfileRecord(employeeId) {
  const all = await getAllEmployeeProfileRecords();
  return all.find((p) => String(p.employeeId) === String(employeeId)) || null;
}

async function saveEmployeeProfileRecord({
  employeeId,
  employeeCategory = 'EXPERIENCED',
  dateOfBirth = '',
  gender = '',
  residentialAddress = '',
  currentAddress = '',
  permanentAddress = '',
  collegeId = '',
  panNumber = '',
  aadhaarNumber = '',
  salary = '',
  employmentType = '',
  collegeName = '',
  universityName = '',
  reportingManager = '',
  updatedBy = 'Admin',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('EmployeeProfiles');
    if (!sheet) throw new Error('EmployeeProfiles sheet not found');

    const now = new Date().toISOString();
    const empId = String(employeeId).trim();
    const normCategory = String(employeeCategory).toUpperCase() === 'INTERN' ? 'INTERN' : 'EXPERIENCED';
    let foundRow = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || foundRow) return;
      if (getCellValueString(row.getCell(1)) === empId) {
        row.getCell(2).value = normCategory;
        row.getCell(3).value = dateOfBirth || '';
        row.getCell(4).value = gender || '';
        row.getCell(5).value = residentialAddress || '';
        row.getCell(6).value = reportingManager || '';
        row.getCell(7).value = updatedBy || 'Admin';
        row.getCell(8).value = now;
        row.getCell(9).value = currentAddress || residentialAddress || '';
        row.getCell(10).value = permanentAddress || residentialAddress || '';
        row.getCell(11).value = collegeId || '';
        row.getCell(12).value = panNumber || '';
        row.getCell(13).value = aadhaarNumber || '';
        row.getCell(14).value = salary ?? '';
        row.getCell(15).value = employmentType || '';
        row.getCell(16).value = collegeName || '';
        row.getCell(17).value = universityName || '';
        foundRow = row;
      }
    });

    if (!foundRow) {
      sheet.addRow([
        empId,
        normCategory,
        dateOfBirth || '',
        gender || '',
        residentialAddress || '',
        reportingManager || '',
        updatedBy || 'Admin',
        now,
        currentAddress || residentialAddress || '',
        permanentAddress || residentialAddress || '',
        collegeId || '',
        panNumber || '',
        aadhaarNumber || '',
        salary ?? '',
        employmentType || '',
        collegeName || '',
        universityName || '',
      ]);
    }

    await safeWriteFile(workbook);
    return {
      employeeId: empId,
      employeeCategory: normCategory,
      dateOfBirth: dateOfBirth || '',
      gender: gender || '',
      residentialAddress: residentialAddress || '',
      reportingManager: reportingManager || '',
      updatedBy: updatedBy || 'Admin',
      updatedAt: now,
      currentAddress: currentAddress || residentialAddress || '',
      permanentAddress: permanentAddress || residentialAddress || '',
      collegeId: collegeId || '',
      panNumber: panNumber || '',
      aadhaarNumber: aadhaarNumber || '',
      salary: salary ?? '',
      employmentType: employmentType || '',
      collegeName: collegeName || '',
      universityName: universityName || '',
    };
  });
}

async function getInternDetailsRecord(employeeId) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('InternDetails');
    if (!sheet) return null;

    const empId = String(employeeId).trim();
    let found = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      if (getCellValueString(row.getCell(1)) === empId) {
        found = {
          employeeId: empId,
          fatherName: getCellValueString(row.getCell(2)),
          fatherContact: getCellValueString(row.getCell(3)),
          fatherEmail: getCellValueString(row.getCell(4)),
          motherName: getCellValueString(row.getCell(5)),
          motherContact: getCellValueString(row.getCell(6)),
          motherEmail: getCellValueString(row.getCell(7)),
          collegeName: getCellValueString(row.getCell(8)),
          universityName: getCellValueString(row.getCell(9)),
          course: getCellValueString(row.getCell(10)),
          specialization: getCellValueString(row.getCell(11)),
          academicYear: getCellValueString(row.getCell(12)),
          graduationYear: getCellValueString(row.getCell(13)),
          collegeAddress: getCellValueString(row.getCell(14)),
          collegeContact: getCellValueString(row.getCell(15)),
          internshipStartDate: getCellValueString(row.getCell(16)),
          internshipEndDate: getCellValueString(row.getCell(17)),
          assignedDepartment: getCellValueString(row.getCell(18)),
          reportingManager: getCellValueString(row.getCell(19)),
          internshipRole: getCellValueString(row.getCell(20)),
          internshipStatus: getCellValueString(row.getCell(21)) || 'Active',
          updatedAt: getCellValueString(row.getCell(22)),
          stipend: getCellValueString(row.getCell(23)),
        };
      }
    });
    return found;
  });
}

async function saveInternDetailsRecord(employeeId, details = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('InternDetails');
    if (!sheet) throw new Error('InternDetails sheet not found');

    const empId = String(employeeId).trim();
    const now = new Date().toISOString();
    const vals = [
      empId,
      details.fatherName || '',
      details.fatherContact || '',
      details.fatherEmail || '',
      details.motherName || '',
      details.motherContact || '',
      details.motherEmail || '',
      details.collegeName || '',
      details.universityName || '',
      details.course || '',
      details.specialization || '',
      details.academicYear || '',
      details.graduationYear || '',
      details.collegeAddress || '',
      details.collegeContact || '',
      details.internshipStartDate || '',
      details.internshipEndDate || '',
      details.assignedDepartment || '',
      details.reportingManager || '',
      details.internshipRole || '',
      details.internshipStatus || 'Active',
      now,
      details.stipend ?? '',
    ];

    let foundRow = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || foundRow) return;
      if (getCellValueString(row.getCell(1)) === empId) {
        vals.forEach((v, idx) => {
          row.getCell(idx + 1).value = v;
        });
        foundRow = row;
      }
    });
    if (!foundRow) sheet.addRow(vals);

    await safeWriteFile(workbook);
    return {
      employeeId: empId,
      fatherName: vals[1],
      fatherContact: vals[2],
      fatherEmail: vals[3],
      motherName: vals[4],
      motherContact: vals[5],
      motherEmail: vals[6],
      collegeName: vals[7],
      universityName: vals[8],
      course: vals[9],
      specialization: vals[10],
      academicYear: vals[11],
      graduationYear: vals[12],
      collegeAddress: vals[13],
      collegeContact: vals[14],
      internshipStartDate: vals[15],
      internshipEndDate: vals[16],
      assignedDepartment: vals[17],
      reportingManager: vals[18],
      internshipRole: vals[19],
      internshipStatus: vals[20],
      updatedAt: now,
      stipend: vals[22],
    };
  });
}

async function getPreviousEmploymentRecords(employeeId) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('PreviousEmployment');
    if (!sheet) return [];

    const empId = String(employeeId).trim();
    const list = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(2)) === empId) {
        list.push({
          id: getCellValueString(row.getCell(1)),
          employeeId: empId,
          companyName: getCellValueString(row.getCell(3)),
          companyLocation: getCellValueString(row.getCell(4)),
          designation: getCellValueString(row.getCell(5)),
          department: getCellValueString(row.getCell(6)),
          employmentStartDate: getCellValueString(row.getCell(7)),
          employmentEndDate: getCellValueString(row.getCell(8)),
          reasonForLeaving: getCellValueString(row.getCell(9)),
          updatedAt: getCellValueString(row.getCell(10)),
        });
      }
    });
    return list;
  });
}

async function savePreviousEmploymentRecords(employeeId, companies = []) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('PreviousEmployment');
    if (!sheet) throw new Error('PreviousEmployment sheet not found');

    const empId = String(employeeId).trim();
    for (let r = sheet.rowCount; r >= 2; r--) {
      if (getCellValueString(sheet.getRow(r).getCell(2)) === empId) {
        sheet.spliceRows(r, 1);
      }
    }

    const now = new Date().toISOString();
    const saved = [];
    for (const c of companies) {
      if (!c || (!c.companyName && !c.designation)) continue;
      const rec = {
        id: c.id || `prev_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        employeeId: empId,
        companyName: String(c.companyName || '').trim(),
        companyLocation: String(c.companyLocation || '').trim(),
        designation: String(c.designation || '').trim(),
        department: String(c.department || '').trim(),
        employmentStartDate: String(c.employmentStartDate || '').trim(),
        employmentEndDate: String(c.employmentEndDate || '').trim(),
        reasonForLeaving: String(c.reasonForLeaving || '').trim(),
        updatedAt: now,
      };
      sheet.addRow([
        rec.id,
        rec.employeeId,
        rec.companyName,
        rec.companyLocation,
        rec.designation,
        rec.department,
        rec.employmentStartDate,
        rec.employmentEndDate,
        rec.reasonForLeaving,
        rec.updatedAt,
      ]);
      saved.push(rec);
    }

    await safeWriteFile(workbook);
    return saved;
  });
}

async function getProfessionalReferencesRecords(employeeId) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('ProfessionalReferences');
    if (!sheet) return [];

    const empId = String(employeeId).trim();
    const list = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(2)) === empId) {
        list.push({
          id: getCellValueString(row.getCell(1)),
          employeeId: empId,
          referenceIndex: parseInt(getCellValueString(row.getCell(3)), 10) || list.length + 1,
          referenceName: getCellValueString(row.getCell(4)),
          designation: getCellValueString(row.getCell(5)),
          companyName: getCellValueString(row.getCell(6)),
          relationship: getCellValueString(row.getCell(7)),
          contactNumber: getCellValueString(row.getCell(8)),
          officialEmail: getCellValueString(row.getCell(9)),
          updatedAt: getCellValueString(row.getCell(10)),
        });
      }
    });
    return list.sort((a, b) => a.referenceIndex - b.referenceIndex);
  });
}

async function saveProfessionalReferencesRecords(employeeId, references = []) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('ProfessionalReferences');
    if (!sheet) throw new Error('ProfessionalReferences sheet not found');

    const empId = String(employeeId).trim();
    for (let r = sheet.rowCount; r >= 2; r--) {
      if (getCellValueString(sheet.getRow(r).getCell(2)) === empId) {
        sheet.spliceRows(r, 1);
      }
    }

    const now = new Date().toISOString();
    const saved = [];
    references.forEach((ref, idx) => {
      if (!ref || (!ref.referenceName && !ref.contactNumber && !ref.officialEmail)) return;
      const rec = {
        id: ref.id || `pref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        employeeId: empId,
        referenceIndex: ref.referenceIndex || idx + 1,
        referenceName: String(ref.referenceName || '').trim(),
        designation: String(ref.designation || '').trim(),
        companyName: String(ref.companyName || '').trim(),
        relationship: String(ref.relationship || '').trim(),
        contactNumber: String(ref.contactNumber || '').trim(),
        officialEmail: String(ref.officialEmail || '').trim().toLowerCase(),
        updatedAt: now,
      };
      sheet.addRow([
        rec.id,
        rec.employeeId,
        String(rec.referenceIndex),
        rec.referenceName,
        rec.designation,
        rec.companyName,
        rec.relationship,
        rec.contactNumber,
        rec.officialEmail,
        rec.updatedAt,
      ]);
      saved.push(rec);
    });

    await safeWriteFile(workbook);
    return saved;
  });
}

// --- LEAVE MANAGEMENT & NOTIFICATIONS FUNCTIONS ---

const VALID_LEAVE_TYPES = ['Planned Vacation', 'Sick Leave', 'Other / Personal Leave'];
const VALID_LEAVE_DURATIONS = ['Full Day', 'Half Day'];

function _parseYmdUtc(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== mo ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function _formatUtcYmd(dt) {
  return dt.toISOString().slice(0, 10);
}

function computeEligibleLeaveDays({ startDate, endDate, duration, holidayDatesSet = new Set() }) {
  const sDt = _parseYmdUtc(startDate);
  const eDt = _parseYmdUtc(endDate);
  if (!sDt || !eDt) {
    const err = new Error('Start date and end date must be valid YYYY-MM-DD dates.');
    err.statusCode = 400;
    throw err;
  }
  if (eDt.getTime() < sDt.getTime()) {
    const err = new Error('End date cannot be earlier than start date.');
    err.statusCode = 400;
    throw err;
  }
  const spanDays = Math.round((eDt.getTime() - sDt.getTime()) / 86400000) + 1;
  if (spanDays > 366) {
    const err = new Error('Leave request span cannot exceed 366 calendar days.');
    err.statusCode = 400;
    throw err;
  }

  const cleanDuration = VALID_LEAVE_DURATIONS.find((x) => x.toLowerCase() === String(duration || '').trim().toLowerCase());
  if (!cleanDuration) {
    const err = new Error('Leave duration must be Full Day or Half Day.');
    err.statusCode = 400;
    throw err;
  }

  if (cleanDuration === 'Half Day') {
    if (_formatUtcYmd(sDt) !== _formatUtcYmd(eDt)) {
      const err = new Error('Half-day leave must apply to a single date (start date and end date must match).');
      err.statusCode = 400;
      throw err;
    }
    const dow = sDt.getUTCDay();
    const ymd = _formatUtcYmd(sDt);
    if (dow === 0 || dow === 6) {
      const err = new Error('Half-day leave cannot be applied on a weekend.');
      err.statusCode = 400;
      throw err;
    }
    if (holidayDatesSet.has(ymd)) {
      const err = new Error(`Selected date (${ymd}) is a configured company holiday.`);
      err.statusCode = 400;
      throw err;
    }
    return { duration: 'Half Day', totalDays: 0.5, eligibleDates: [ymd] };
  }

  const eligibleDates = [];
  for (let ms = sDt.getTime(); ms <= eDt.getTime(); ms += 86400000) {
    const cur = new Date(ms);
    const dow = cur.getUTCDay();
    const ymd = _formatUtcYmd(cur);
    if (dow === 0 || dow === 6) continue;
    if (holidayDatesSet.has(ymd)) continue;
    eligibleDates.push(ymd);
  }

  if (eligibleDates.length === 0) {
    const err = new Error('Selected date range only falls on weekends or configured holidays.');
    err.statusCode = 400;
    throw err;
  }

  return { duration: 'Full Day', totalDays: eligibleDates.length, eligibleDates };
}

function _normalizeLeavePolicyRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    employeeCategory: (getCellValueString(row.getCell(2)) || 'EXPERIENCED').toUpperCase(),
    leaveYear: getCellValueString(row.getCell(3)) || String(new Date().getFullYear()),
    annualEntitlementDays: roundLeaveNum(parseFloat(getCellValueString(row.getCell(4)) || '14.5')),
    attendanceWeight: roundLeaveNum(parseFloat(getCellValueString(row.getCell(5)) || '50')),
    taskWeight: roundLeaveNum(parseFloat(getCellValueString(row.getCell(6)) || '50')),
    allowRetrospective: getCellValueString(row.getCell(7)) === 'true',
    excellentThreshold: parseFloat(getCellValueString(row.getCell(8)) || '90') || 90,
    goodThreshold: parseFloat(getCellValueString(row.getCell(9)) || '75') || 75,
    averageThreshold: parseFloat(getCellValueString(row.getCell(10)) || '60') || 60,
    createdAt: getCellValueString(row.getCell(11)),
    updatedAt: getCellValueString(row.getCell(12)),
    updatedBy: getCellValueString(row.getCell(13)) || 'Admin',
  };
}

function _normalizeLeaveRequestRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    employeeId: getCellValueString(row.getCell(2)),
    employeeName: getCellValueString(row.getCell(3)),
    employeeCategory: (getCellValueString(row.getCell(4)) || 'EXPERIENCED').toUpperCase(),
    leaveType: getCellValueString(row.getCell(5)),
    duration: getCellValueString(row.getCell(6)),
    startDate: getCellValueString(row.getCell(7)),
    endDate: getCellValueString(row.getCell(8)),
    totalDays: roundLeaveNum(parseFloat(getCellValueString(row.getCell(9)) || '0')),
    reason: getCellValueString(row.getCell(10)),
    status: getCellValueString(row.getCell(11)) || 'Pending',
    appliedAt: getCellValueString(row.getCell(12)),
    reviewedBy: getCellValueString(row.getCell(13)) || '',
    reviewedAt: getCellValueString(row.getCell(14)) || '',
    adminComment: getCellValueString(row.getCell(15)) || '',
    leaveYear: getCellValueString(row.getCell(16)) || getCellValueString(row.getCell(7)).slice(0, 4),
  };
}

function _normalizeLeaveAuditRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    leaveRequestId: getCellValueString(row.getCell(2)),
    employeeId: getCellValueString(row.getCell(3)),
    previousStatus: getCellValueString(row.getCell(4)),
    newStatus: getCellValueString(row.getCell(5)),
    action: getCellValueString(row.getCell(6)),
    actionBy: getCellValueString(row.getCell(7)),
    actionAt: getCellValueString(row.getCell(8)),
    comments: getCellValueString(row.getCell(9)),
    balanceImpact: getCellValueString(row.getCell(10)),
  };
}

function _normalizeHolidayRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    holidayDate: getCellValueString(row.getCell(2)),
    holidayName: getCellValueString(row.getCell(3)),
    leaveYear: getCellValueString(row.getCell(4)),
    createdAt: getCellValueString(row.getCell(5)),
    createdBy: getCellValueString(row.getCell(6)),
  };
}

function _normalizeNotificationRow(row) {
  return {
    id: getCellValueString(row.getCell(1)),
    recipientRole: getCellValueString(row.getCell(2)),
    recipientEmployeeId: getCellValueString(row.getCell(3)),
    type: getCellValueString(row.getCell(4)),
    title: getCellValueString(row.getCell(5)),
    message: getCellValueString(row.getCell(6)),
    relatedId: getCellValueString(row.getCell(7)),
    isRead: getCellValueString(row.getCell(8)) === 'true',
    createdAt: getCellValueString(row.getCell(9)),
  };
}

function _readEmployeeCategoriesMap(workbook) {
  const map = new Map();
  const profSheet = workbook.getWorksheet('EmployeeProfiles');
  if (profSheet) {
    profSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const empId = getCellValueString(row.getCell(1));
      const cat = (getCellValueString(row.getCell(2)) || 'EXPERIENCED').toUpperCase();
      if (empId) map.set(empId, cat === 'INTERN' ? 'INTERN' : 'EXPERIENCED');
    });
  }
  const internSheet = workbook.getWorksheet('InternDetails');
  if (internSheet) {
    internSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const empId = getCellValueString(row.getCell(1));
      if (empId && !map.has(empId)) {
        map.set(empId, 'INTERN');
      }
    });
  }
  return map;
}

function _resolvePolicyInWorkbook(workbook, employeeCategory = 'EXPERIENCED', leaveYear = null) {
  const targetCat = String(employeeCategory || 'EXPERIENCED').toUpperCase() === 'INTERN' ? 'INTERN' : 'EXPERIENCED';
  const targetYear = String(leaveYear || getTodayIstDateString().slice(0, 4));
  const sheet = workbook.getWorksheet('LeavePolicies');
  const rows = [];
  if (sheet) {
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      rows.push(_normalizeLeavePolicyRow(row));
    });
  }
  const exact = rows.find((p) => p.employeeCategory === targetCat && p.leaveYear === targetYear);
  if (exact) return exact;
  const catLatest = rows.find((p) => p.employeeCategory === targetCat);
  if (catLatest) return { ...catLatest, leaveYear: targetYear };
  const allMatch = rows.find((p) => p.employeeCategory === 'ALL' && p.leaveYear === targetYear) || rows[0];
  if (allMatch) return { ...allMatch, employeeCategory: targetCat, leaveYear: targetYear };
  return {
    id: `default_${targetCat}_${targetYear}`,
    employeeCategory: targetCat,
    leaveYear: targetYear,
    annualEntitlementDays: 14.5,
    attendanceWeight: 50,
    taskWeight: 50,
    allowRetrospective: false,
    excellentThreshold: 90,
    goodThreshold: 75,
    averageThreshold: 60,
    createdAt: '',
    updatedAt: '',
    updatedBy: 'System Default',
  };
}

function _readHolidaySetInWorkbook(workbook, leaveYear = null) {
  const sheet = workbook.getWorksheet('CompanyHolidays');
  const holidays = [];
  const dateSet = new Set();
  if (sheet) {
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const h = _normalizeHolidayRow(row);
      if (leaveYear && h.leaveYear !== String(leaveYear)) return;
      holidays.push(h);
      if (h.holidayDate) dateSet.add(h.holidayDate);
    });
  }
  return { holidays, dateSet };
}

function _computeBalanceInWorkbook(workbook, employeeId, employeeCategory, leaveYear) {
  const policy = _resolvePolicyInWorkbook(workbook, employeeCategory, leaveYear);
  const sheet = workbook.getWorksheet('LeaveRequests');
  let approvedDays = 0;
  let pendingDays = 0;
  let rejectedDays = 0;
  let cancelledDays = 0;
  const requests = [];

  if (sheet) {
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = _normalizeLeaveRequestRow(row);
      if (String(rec.employeeId) === String(employeeId)) {
        requests.push(rec);
        if (String(rec.leaveYear) === String(leaveYear)) {
          if (rec.status === 'Approved') approvedDays += rec.totalDays;
          else if (rec.status === 'Pending') pendingDays += rec.totalDays;
          else if (rec.status === 'Rejected') rejectedDays += rec.totalDays;
          else if (rec.status === 'Cancelled') cancelledDays += rec.totalDays;
        }
      }
    });
  }

  approvedDays = roundLeaveNum(approvedDays);
  pendingDays = roundLeaveNum(pendingDays);
  rejectedDays = roundLeaveNum(rejectedDays);
  cancelledDays = roundLeaveNum(cancelledDays);
  const annualEntitlementDays = roundLeaveNum(policy.annualEntitlementDays);
  const availableBalance = roundLeaveNum(Math.max(0, annualEntitlementDays - approvedDays - pendingDays));

  return {
    balance: {
      employeeId: String(employeeId),
      employeeCategory: policy.employeeCategory,
      leaveYear: String(leaveYear),
      annualEntitlementDays,
      approvedLeaveDays: approvedDays,
      pendingLeaveDays: pendingDays,
      rejectedLeaveDays: rejectedDays,
      cancelledLeaveDays: cancelledDays,
      availableLeaveBalance: availableBalance,
      allowRetrospective: Boolean(policy.allowRetrospective),
    },
    policy,
    requests: requests.reverse(),
  };
}

function _appendLeaveAuditRow(workbook, { leaveRequestId, employeeId, previousStatus, newStatus, action, actionBy, comments, balanceImpact }) {
  const sheet = workbook.getWorksheet('LeaveAuditLogs');
  if (!sheet) return null;
  const entry = {
    id: `laud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    leaveRequestId: String(leaveRequestId),
    employeeId: String(employeeId),
    previousStatus: previousStatus || 'NONE',
    newStatus: newStatus || '',
    action,
    actionBy: actionBy || 'System',
    actionAt: new Date().toISOString(),
    comments: comments || '',
    balanceImpact: balanceImpact || '',
  };
  sheet.addRow([
    entry.id,
    entry.leaveRequestId,
    entry.employeeId,
    entry.previousStatus,
    entry.newStatus,
    entry.action,
    entry.actionBy,
    entry.actionAt,
    entry.comments,
    entry.balanceImpact,
  ]);
  return entry;
}

function _appendNotificationRow(workbook, { recipientRole, recipientEmployeeId = '', type, title, message, relatedId = '' }) {
  const sheet = workbook.getWorksheet('Notifications');
  if (!sheet) return null;
  const entry = {
    id: `notif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    recipientRole,
    recipientEmployeeId: String(recipientEmployeeId || ''),
    type,
    title,
    message,
    relatedId: String(relatedId || ''),
    isRead: false,
    createdAt: new Date().toISOString(),
  };
  sheet.addRow([
    entry.id,
    entry.recipientRole,
    entry.recipientEmployeeId,
    entry.type,
    entry.title,
    entry.message,
    entry.relatedId,
    'false',
    entry.createdAt,
  ]);
  return entry;
}

async function getLeavePoliciesExcel() {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('LeavePolicies');
    const policies = [];
    if (sheet) {
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        policies.push(_normalizeLeavePolicyRow(row));
      });
    }
    return policies;
  });
}

async function upsertLeavePolicyExcel({
  employeeCategory = 'EXPERIENCED',
  leaveYear,
  annualEntitlementDays,
  attendanceWeight = 50,
  taskWeight = 50,
  allowRetrospective = false,
  excellentThreshold = 90,
  goodThreshold = 75,
  averageThreshold = 60,
  updatedBy = 'Admin',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('LeavePolicies');
    if (!sheet) throw new Error('LeavePolicies sheet not found');

    const targetCat = String(employeeCategory || 'EXPERIENCED').trim().toUpperCase() === 'INTERN' ? 'INTERN' : 'EXPERIENCED';
    const targetYear = String(leaveYear || getTodayIstDateString().slice(0, 4)).trim();
    const entDays = parseFloat(annualEntitlementDays);
    if (!Number.isFinite(entDays) || entDays < 0 || entDays > 365) {
      throw new Error('Annual leave entitlement must be between 0 and 365 days.');
    }
    const attW = parseFloat(attendanceWeight);
    const taskW = parseFloat(taskWeight);
    if (!Number.isFinite(attW) || !Number.isFinite(taskW) || attW < 0 || taskW < 0 || attW + taskW <= 0) {
      throw new Error('Attendance weight and task weight must be non-negative numbers summing above 0.');
    }

    const exT = parseFloat(excellentThreshold);
    const goT = parseFloat(goodThreshold);
    const avT = parseFloat(averageThreshold);
    if (!(Number.isFinite(exT) && Number.isFinite(goT) && Number.isFinite(avT) && exT > goT && goT > avT && avT >= 0 && exT <= 100)) {
      throw new Error('Performance thresholds must satisfy 100 >= Excellent > Good > Average >= 0.');
    }

    const nowIso = new Date().toISOString();
    let existingRow = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || existingRow) return;
      if (
        getCellValueString(row.getCell(2)).toUpperCase() === targetCat &&
        getCellValueString(row.getCell(3)) === targetYear
      ) {
        existingRow = row;
      }
    });

    if (existingRow) {
      existingRow.getCell(4).value = String(roundLeaveNum(entDays));
      existingRow.getCell(5).value = String(roundLeaveNum(attW));
      existingRow.getCell(6).value = String(roundLeaveNum(taskW));
      existingRow.getCell(7).value = String(Boolean(allowRetrospective));
      existingRow.getCell(8).value = String(exT);
      existingRow.getCell(9).value = String(goT);
      existingRow.getCell(10).value = String(avT);
      existingRow.getCell(12).value = nowIso;
      existingRow.getCell(13).value = updatedBy;
      const saved = _normalizeLeavePolicyRow(existingRow);
      await safeWriteFile(workbook);
      return saved;
    }

    const id = `pol_${targetCat.toLowerCase()}_${targetYear}_${Date.now()}`;
    sheet.addRow([
      id,
      targetCat,
      targetYear,
      String(roundLeaveNum(entDays)),
      String(roundLeaveNum(attW)),
      String(roundLeaveNum(taskW)),
      String(Boolean(allowRetrospective)),
      String(exT),
      String(goT),
      String(avT),
      nowIso,
      nowIso,
      updatedBy,
    ]);
    await safeWriteFile(workbook);
    return {
      id,
      employeeCategory: targetCat,
      leaveYear: targetYear,
      annualEntitlementDays: roundLeaveNum(entDays),
      attendanceWeight: roundLeaveNum(attW),
      taskWeight: roundLeaveNum(taskW),
      allowRetrospective: Boolean(allowRetrospective),
      excellentThreshold: exT,
      goodThreshold: goT,
      averageThreshold: avT,
      createdAt: nowIso,
      updatedAt: nowIso,
      updatedBy,
    };
  });
}

async function getCompanyHolidaysExcel({ leaveYear } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const { holidays } = _readHolidaySetInWorkbook(workbook, leaveYear);
    return holidays.sort((a, b) => a.holidayDate.localeCompare(b.holidayDate));
  });
}

async function addCompanyHolidayExcel({ holidayDate, holidayName, createdBy = 'Admin' }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const dt = _parseYmdUtc(holidayDate);
    if (!dt) throw new Error('Holiday date must be in YYYY-MM-DD format.');
    if (!holidayName || !String(holidayName).trim()) throw new Error('Holiday name is required.');
    const ymd = _formatUtcYmd(dt);
    const leaveYear = ymd.slice(0, 4);

    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('CompanyHolidays');
    let duplicate = false;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (getCellValueString(row.getCell(2)) === ymd) duplicate = true;
    });
    if (duplicate) throw new Error(`A company holiday already exists on ${ymd}.`);

    const entry = {
      id: `hol_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      holidayDate: ymd,
      holidayName: String(holidayName).trim(),
      leaveYear,
      createdAt: new Date().toISOString(),
      createdBy,
    };
    sheet.addRow([entry.id, entry.holidayDate, entry.holidayName, entry.leaveYear, entry.createdAt, entry.createdBy]);
    await safeWriteFile(workbook);
    return entry;
  });
}

async function deleteCompanyHolidayExcel(holidayId) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('CompanyHolidays');
    if (!sheet) return false;
    let rowIdx = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || rowIdx) return;
      if (getCellValueString(row.getCell(1)) === String(holidayId).trim()) {
        rowIdx = rowNumber;
      }
    });
    if (!rowIdx) return false;
    sheet.spliceRows(rowIdx, 1);
    await safeWriteFile(workbook);
    return true;
  });
}

async function getEmployeeLeaveSummaryAndRequests({ employeeId, leaveYear } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const catMap = _readEmployeeCategoriesMap(workbook);
    const empCategory = catMap.get(String(employeeId)) || 'EXPERIENCED';
    const yearStr = String(leaveYear || getTodayIstDateString().slice(0, 4));
    const { holidays } = _readHolidaySetInWorkbook(workbook, yearStr);
    const data = _computeBalanceInWorkbook(workbook, employeeId, empCategory, yearStr);

    return {
      ...data,
      holidays,
    };
  });
}

async function getAllLeaveRequestsExcel({ status, employeeId, leaveType, startDate, endDate, search } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('LeaveRequests');
    const userSheet = workbook.getWorksheet('Users');
    const userMetaMap = new Map();
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const u = _mapUserRow(row);
        userMetaMap.set(String(u.id), u);
      });
    }

    const list = [];
    if (sheet) {
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const rec = _normalizeLeaveRequestRow(row);
        const u = userMetaMap.get(String(rec.employeeId));
        list.push({
          ...rec,
          employeeCode: formatEmployeeDisplayCode(u || { id: rec.employeeId, employeeCode: '' }),
          department: u?.department || '',
          position: u?.position || '',
          employeeEmail: u?.email || '',
        });
      });
    }
    list.reverse();

    const q = String(search || '').trim().toLowerCase();
    return list.filter((r) => {
      if (status && status !== 'All' && r.status.toLowerCase() !== String(status).toLowerCase()) return false;
      if (employeeId && employeeId !== 'All' && String(r.employeeId) !== String(employeeId)) return false;
      if (leaveType && leaveType !== 'All' && r.leaveType.toLowerCase() !== String(leaveType).toLowerCase()) return false;
      if (startDate && r.endDate < startDate) return false;
      if (endDate && r.startDate > endDate) return false;
      if (q) {
        const hay = `${r.id} ${r.employeeId} ${r.employeeName} ${r.department} ${r.leaveType} ${r.reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });
}

async function getLeaveRequestByIdExcel(requestId) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('LeaveRequests');
    if (!sheet) return null;
    let found = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || found) return;
      if (getCellValueString(row.getCell(1)) === String(requestId).trim()) {
        found = _normalizeLeaveRequestRow(row);
      }
    });
    if (!found) return null;
    const catMap = _readEmployeeCategoriesMap(workbook);
    const empCategory = catMap.get(String(found.employeeId)) || found.employeeCategory || 'EXPERIENCED';
    const balData = _computeBalanceInWorkbook(workbook, found.employeeId, empCategory, found.leaveYear);
    return {
      request: found,
      balance: balData.balance,
    };
  });
}

async function getLeaveAuditLogsExcel({ leaveRequestId, employeeId, limit = 200 } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('LeaveAuditLogs');
    if (!sheet) return [];
    const logs = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const entry = _normalizeLeaveAuditRow(row);
      if (leaveRequestId && String(entry.leaveRequestId) !== String(leaveRequestId)) return;
      if (employeeId && String(entry.employeeId) !== String(employeeId)) return;
      logs.push(entry);
    });
    logs.reverse();
    return limit ? logs.slice(0, limit) : logs;
  });
}

async function submitLeaveRequestAtomic({ employeeId, leaveType, duration, startDate, endDate, reason }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const userSheet = workbook.getWorksheet('Users');
    let empUser = null;
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || empUser) return;
        if (getCellValueString(row.getCell(1)) === String(employeeId).trim()) {
          empUser = _mapUserRow(row);
        }
      });
    }
    if (!empUser) {
      const err = new Error('Authenticated employee profile was not found.');
      err.statusCode = 404;
      throw err;
    }
    if (empUser.accountStatus === 'Deactivated') {
      const err = new Error('Deactivated accounts cannot submit leave requests.');
      err.statusCode = 403;
      throw err;
    }

    const cleanLeaveType = VALID_LEAVE_TYPES.find((t) => t.toLowerCase() === String(leaveType || '').trim().toLowerCase());
    if (!cleanLeaveType) {
      const err = new Error(`Leave category must be one of: ${VALID_LEAVE_TYPES.join(', ')}.`);
      err.statusCode = 400;
      throw err;
    }

    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 3) {
      const err = new Error('Please provide a valid reason for the leave request.');
      err.statusCode = 400;
      throw err;
    }

    const catMap = _readEmployeeCategoriesMap(workbook);
    const empCategory = catMap.get(String(empUser.id)) || 'EXPERIENCED';
    const leaveYear = String(startDate || '').trim().slice(0, 4) || getTodayIstDateString().slice(0, 4);
    const endYear = String(endDate || '').trim().slice(0, 4) || leaveYear;
    if (leaveYear !== endYear) {
      const err = new Error('Cross-year leave spans must be submitted as separate requests per leave year.');
      err.statusCode = 400;
      throw err;
    }

    const policy = _resolvePolicyInWorkbook(workbook, empCategory, leaveYear);
    const todayIst = getTodayIstDateString();
    if (!policy.allowRetrospective && String(startDate).trim() < todayIst) {
      const err = new Error(`Start date cannot be in the past (today in Asia/Kolkata is ${todayIst}).`);
      err.statusCode = 400;
      throw err;
    }

    const { dateSet: holidayDatesSet } = _readHolidaySetInWorkbook(workbook, leaveYear);
    const { duration: cleanDuration, totalDays } = computeEligibleLeaveDays({
      startDate,
      endDate,
      duration,
      holidayDatesSet,
    });

    const reqSheet = workbook.getWorksheet('LeaveRequests');
    let overlapReq = null;
    if (reqSheet) {
      reqSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || overlapReq) return;
        const r = _normalizeLeaveRequestRow(row);
        if (
          String(r.employeeId) === String(empUser.id) &&
          (r.status === 'Pending' || r.status === 'Approved') &&
          r.startDate <= endDate &&
          r.endDate >= startDate
        ) {
          overlapReq = r;
        }
      });
    }
    if (overlapReq) {
      const err = new Error(
        `You already have a ${overlapReq.status} leave request (${overlapReq.id}) overlapping dates ${overlapReq.startDate} to ${overlapReq.endDate}.`
      );
      err.statusCode = 409;
      throw err;
    }

    const balData = _computeBalanceInWorkbook(workbook, empUser.id, empCategory, leaveYear);
    if (totalDays > balData.balance.availableLeaveBalance) {
      const err = new Error(
        `Insufficient leave balance. Requested ${totalDays} day(s), but only ${balData.balance.availableLeaveBalance} day(s) available (Entitlement: ${balData.balance.annualEntitlementDays}, Approved: ${balData.balance.approvedLeaveDays}, Pending Reserved: ${balData.balance.pendingLeaveDays}).`
      );
      err.statusCode = 400;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const requestRecord = {
      id: `LV-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      employeeId: String(empUser.id),
      employeeName: empUser.name,
      employeeCategory: empCategory,
      leaveType: cleanLeaveType,
      duration: cleanDuration,
      startDate: String(startDate).trim(),
      endDate: String(endDate).trim(),
      totalDays,
      reason: cleanReason,
      status: 'Pending',
      appliedAt: nowIso,
      reviewedBy: '',
      reviewedAt: '',
      adminComment: '',
      leaveYear,
    };

    reqSheet.addRow([
      requestRecord.id,
      requestRecord.employeeId,
      requestRecord.employeeName,
      requestRecord.employeeCategory,
      requestRecord.leaveType,
      requestRecord.duration,
      requestRecord.startDate,
      requestRecord.endDate,
      String(requestRecord.totalDays),
      requestRecord.reason,
      requestRecord.status,
      requestRecord.appliedAt,
      '',
      '',
      '',
      requestRecord.leaveYear,
    ]);

    const auditLog = _appendLeaveAuditRow(workbook, {
      leaveRequestId: requestRecord.id,
      employeeId: requestRecord.employeeId,
      previousStatus: 'NONE',
      newStatus: 'Pending',
      action: 'SUBMITTED',
      actionBy: `${empUser.name} (${formatEmployeeDisplayCode(empUser)})`,
      comments: cleanReason,
      balanceImpact: `-${totalDays} day(s) reserved`,
    });

    const empNotif = _appendNotificationRow(workbook, {
      recipientRole: 'user',
      recipientEmployeeId: empUser.id,
      type: 'LEAVE_SUBMITTED',
      title: 'Leave Request Submitted',
      message: `Your ${cleanLeaveType} (${cleanDuration}, ${totalDays} day(s)) from ${requestRecord.startDate} to ${requestRecord.endDate} has been submitted with status Pending.`,
      relatedId: requestRecord.id,
    });

    const adminNotif = _appendNotificationRow(workbook, {
      recipientRole: 'admin',
      recipientEmployeeId: '',
      type: 'LEAVE_REQUEST_NEW',
      title: 'New Leave Request Pending Review',
      message: `${empUser.name} requested ${cleanLeaveType} (${totalDays} day(s)) for ${requestRecord.startDate} to ${requestRecord.endDate}. Status: Pending.`,
      relatedId: requestRecord.id,
    });

    const nextBal = _computeBalanceInWorkbook(workbook, empUser.id, empCategory, leaveYear);
    await safeWriteFile(workbook);

    return {
      request: requestRecord,
      balance: nextBal.balance,
      auditLog,
      notifications: [empNotif, adminNotif].filter(Boolean),
    };
  });
}

async function reviewLeaveRequestAtomic({ requestId, action, adminId, adminName, adminComment = '' }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const reqSheet = workbook.getWorksheet('LeaveRequests');
    if (!reqSheet) throw new Error('LeaveRequests sheet not found');

    let targetRow = null;
    let current = null;
    reqSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || targetRow) return;
      if (getCellValueString(row.getCell(1)) === String(requestId).trim()) {
        targetRow = row;
        current = _normalizeLeaveRequestRow(row);
      }
    });

    if (!targetRow || !current) {
      const err = new Error('Leave request not found.');
      err.statusCode = 404;
      throw err;
    }

    if (String(current.employeeId) === String(adminId)) {
      const err = new Error('Employees cannot approve or reject their own leave request.');
      err.statusCode = 403;
      throw err;
    }

    if (current.status !== 'Pending') {
      const err = new Error(`Leave request ${current.id} has already been ${current.status} and cannot be reviewed again.`);
      err.statusCode = 409;
      throw err;
    }

    const cleanAction = String(action || '').trim().toUpperCase();
    const cleanComment = String(adminComment || '').trim();
    const nowIso = new Date().toISOString();
    const reviewerLabel = `${adminName || 'Admin'} (ID:${adminId})`;

    if (cleanAction === 'REJECT') {
      if (!cleanComment) {
        const err = new Error('A rejection reason / admin comment is required.');
        err.statusCode = 400;
        throw err;
      }

      targetRow.getCell(11).value = 'Rejected';
      targetRow.getCell(13).value = reviewerLabel;
      targetRow.getCell(14).value = nowIso;
      targetRow.getCell(15).value = cleanComment;

      const updatedReq = _normalizeLeaveRequestRow(targetRow);
      const auditLog = _appendLeaveAuditRow(workbook, {
        leaveRequestId: current.id,
        employeeId: current.employeeId,
        previousStatus: 'Pending',
        newStatus: 'Rejected',
        action: 'REJECTED',
        actionBy: reviewerLabel,
        comments: cleanComment,
        balanceImpact: `+${current.totalDays} day(s) reservation released`,
      });

      const empNotif = _appendNotificationRow(workbook, {
        recipientRole: 'user',
        recipientEmployeeId: current.employeeId,
        type: 'LEAVE_REJECTED',
        title: 'Leave Request Rejected',
        message: `Your ${current.leaveType} request (${current.startDate} to ${current.endDate}, ${current.totalDays} day(s)) was Rejected. Reason: ${cleanComment}`,
        relatedId: current.id,
      });

      const catMap = _readEmployeeCategoriesMap(workbook);
      const empCategory = catMap.get(String(current.employeeId)) || current.employeeCategory || 'EXPERIENCED';
      const nextBal = _computeBalanceInWorkbook(workbook, current.employeeId, empCategory, current.leaveYear);

      await safeWriteFile(workbook);
      return { request: updatedReq, balance: nextBal.balance, auditLog, notifications: [empNotif].filter(Boolean) };
    }

    if (cleanAction === 'APPROVE') {
      // 1. Check overlapping already-approved leave
      let approvedOverlap = null;
      reqSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || approvedOverlap) return;
        const r = _normalizeLeaveRequestRow(row);
        if (
          r.id !== current.id &&
          String(r.employeeId) === String(current.employeeId) &&
          r.status === 'Approved' &&
          r.startDate <= current.endDate &&
          r.endDate >= current.startDate
        ) {
          approvedOverlap = r;
        }
      });
      if (approvedOverlap) {
        const err = new Error(
          `Cannot approve: overlaps with already Approved leave request ${approvedOverlap.id} (${approvedOverlap.startDate} to ${approvedOverlap.endDate}).`
        );
        err.statusCode = 409;
        throw err;
      }

      // 2. Revalidate available balance against entitlement inside lock
      const catMap = _readEmployeeCategoriesMap(workbook);
      const empCategory = catMap.get(String(current.employeeId)) || current.employeeCategory || 'EXPERIENCED';
      const preBal = _computeBalanceInWorkbook(workbook, current.employeeId, empCategory, current.leaveYear);
      const remainingBeforeThis = roundLeaveNum(preBal.balance.annualEntitlementDays - preBal.balance.approvedLeaveDays);

      if (current.totalDays > remainingBeforeThis) {
        const err = new Error(
          `Cannot approve: requested ${current.totalDays} day(s) exceeds remaining entitlement balance (${remainingBeforeThis} day(s) left after ${preBal.balance.approvedLeaveDays} approved days out of ${preBal.balance.annualEntitlementDays}).`
        );
        err.statusCode = 400;
        throw err;
      }

      targetRow.getCell(11).value = 'Approved';
      targetRow.getCell(13).value = reviewerLabel;
      targetRow.getCell(14).value = nowIso;
      targetRow.getCell(15).value = cleanComment || 'Approved by Administrator';

      const updatedReq = _normalizeLeaveRequestRow(targetRow);
      const auditLog = _appendLeaveAuditRow(workbook, {
        leaveRequestId: current.id,
        employeeId: current.employeeId,
        previousStatus: 'Pending',
        newStatus: 'Approved',
        action: 'APPROVED',
        actionBy: reviewerLabel,
        comments: cleanComment || 'Approved by Administrator',
        balanceImpact: `-${current.totalDays} day(s) deducted from entitlement`,
      });

      const empNotif = _appendNotificationRow(workbook, {
        recipientRole: 'user',
        recipientEmployeeId: current.employeeId,
        type: 'LEAVE_APPROVED',
        title: 'Leave Request Approved',
        message: `Your ${current.leaveType} (${current.startDate} to ${current.endDate}, ${current.totalDays} day(s)) was Approved.`,
        relatedId: current.id,
      });

      const nextBal = _computeBalanceInWorkbook(workbook, current.employeeId, empCategory, current.leaveYear);
      await safeWriteFile(workbook);
      return { request: updatedReq, balance: nextBal.balance, auditLog, notifications: [empNotif].filter(Boolean) };
    }

    const err = new Error('Review action must be APPROVE or REJECT.');
    err.statusCode = 400;
    throw err;
  });
}

async function cancelLeaveRequestAtomic({ requestId, employeeId, employeeName, comment = '' }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);

    const reqSheet = workbook.getWorksheet('LeaveRequests');
    if (!reqSheet) throw new Error('LeaveRequests sheet not found');

    let targetRow = null;
    let current = null;
    reqSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || targetRow) return;
      if (getCellValueString(row.getCell(1)) === String(requestId).trim()) {
        targetRow = row;
        current = _normalizeLeaveRequestRow(row);
      }
    });

    if (!targetRow || !current) {
      const err = new Error('Leave request not found.');
      err.statusCode = 404;
      throw err;
    }

    if (String(current.employeeId) !== String(employeeId)) {
      const err = new Error('Access denied: You can only cancel your own leave requests.');
      err.statusCode = 403;
      throw err;
    }

    if (current.status !== 'Pending') {
      const err = new Error(`Only Pending leave requests can be cancelled (current status: ${current.status}).`);
      err.statusCode = 400;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const cancelReason = String(comment || '').trim() || 'Cancelled by employee';

    targetRow.getCell(11).value = 'Cancelled';
    targetRow.getCell(14).value = nowIso;
    if (!getCellValueString(targetRow.getCell(15))) {
      targetRow.getCell(15).value = cancelReason;
    }

    const updatedReq = _normalizeLeaveRequestRow(targetRow);
    const auditLog = _appendLeaveAuditRow(workbook, {
      leaveRequestId: current.id,
      employeeId: current.employeeId,
      previousStatus: 'Pending',
      newStatus: 'Cancelled',
      action: 'CANCELLED',
      actionBy: `${employeeName || current.employeeName} (EMP-${employeeId})`,
      comments: cancelReason,
      balanceImpact: `+${current.totalDays} day(s) reservation released`,
    });

    const empNotif = _appendNotificationRow(workbook, {
      recipientRole: 'user',
      recipientEmployeeId: current.employeeId,
      type: 'LEAVE_CANCELLED',
      title: 'Leave Request Cancelled',
      message: `Your ${current.leaveType} request (${current.startDate} to ${current.endDate}, ${current.totalDays} day(s)) was Cancelled and balance reservation released.`,
      relatedId: current.id,
    });

    const adminNotif = _appendNotificationRow(workbook, {
      recipientRole: 'admin',
      recipientEmployeeId: '',
      type: 'LEAVE_CANCELLED_BY_EMP',
      title: 'Leave Request Cancelled by Employee',
      message: `${current.employeeName} cancelled ${current.leaveType} (${current.startDate} to ${current.endDate}).`,
      relatedId: current.id,
    });

    const catMap = _readEmployeeCategoriesMap(workbook);
    const empCategory = catMap.get(String(current.employeeId)) || current.employeeCategory || 'EXPERIENCED';
    const nextBal = _computeBalanceInWorkbook(workbook, current.employeeId, empCategory, current.leaveYear);
    await safeWriteFile(workbook);

    return {
      request: updatedReq,
      balance: nextBal.balance,
      auditLog,
      notifications: [empNotif, adminNotif].filter(Boolean),
    };
  });
}

async function getNotificationsExcel({ role, employeeId, limit = 50 } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Notifications');
    if (!sheet) return [];

    const items = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const n = _normalizeNotificationRow(row);
      if (role === 'admin') {
        if (n.recipientRole === 'admin') items.push(n);
      } else {
        if (n.recipientRole === 'user' && String(n.recipientEmployeeId) === String(employeeId)) {
          items.push(n);
        }
      }
    });
    items.reverse();
    return limit ? items.slice(0, limit) : items;
  });
}

async function markNotificationReadExcel({ id, role, employeeId }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Notifications');
    if (!sheet) return null;

    let updated = null;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || updated) return;
      if (getCellValueString(row.getCell(1)) === String(id).trim()) {
        const rec = _normalizeNotificationRow(row);
        const allowed =
          role === 'admin'
            ? rec.recipientRole === 'admin'
            : rec.recipientRole === 'user' && String(rec.recipientEmployeeId) === String(employeeId);
        if (!allowed) {
          const err = new Error('Access denied to this notification.');
          err.statusCode = 403;
          throw err;
        }
        row.getCell(8).value = 'true';
        updated = _normalizeNotificationRow(row);
      }
    });
    if (updated) await safeWriteFile(workbook);
    return updated;
  });
}

async function markAllNotificationsReadExcel({ role, employeeId }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Notifications');
    if (!sheet) return 0;

    let count = 0;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec = _normalizeNotificationRow(row);
      const matches =
        role === 'admin'
          ? rec.recipientRole === 'admin'
          : rec.recipientRole === 'user' && String(rec.recipientEmployeeId) === String(employeeId);
      if (matches && !rec.isRead) {
        row.getCell(8).value = 'true';
        count++;
      }
    });
    if (count > 0) await safeWriteFile(workbook);
    return count;
  });
}

module.exports = {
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
  normalizeAccountStatus,
  formatEmployeeDisplayCode,
  assignEmployeeCodeOnLogin,
  getUserAuthState,
  getUserTokenVersion,
  getEmployeeAccessRequests,
  approveEmployeeAccess,
  rejectEmployeeAccess,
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
  syncUserProgressSheet,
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
  getActiveOfficeLocation,
  saveActiveOfficeLocation,
  updateActiveOfficeRadius,
  getEmployeeAttendanceForDate,
  getAllAttendanceRecords,
  upsertAttendanceRecord,
  getAttendanceRecordById,
  correctAttendanceRecord,
  getAttendanceSettingsExcel,
  saveAttendanceSettingsExcel,
  getAllEmployeeProfileRecords,
  getEmployeeProfileRecord,
  saveEmployeeProfileRecord,
  getInternDetailsRecord,
  saveInternDetailsRecord,
  getPreviousEmploymentRecords,
  savePreviousEmploymentRecords,
  getProfessionalReferencesRecords,
  saveProfessionalReferencesRecords,
  addAttendanceVerification,
  getAttendanceVerifications,
  createQrTokenRecord,
  findQrTokenByHash,
  markQrTokenUsed,
  getActivePermanentOfficeQr,
  getLatestPermanentOfficeQr,
  deactivatePermanentOfficeQrs,
  createPermanentOfficeQrRecord,
  updatePermanentOfficeQrOfficeId,
  findPermanentOfficeQrByHash,
  getTodayIstDateString,
  computeEligibleLeaveDays,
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
};
