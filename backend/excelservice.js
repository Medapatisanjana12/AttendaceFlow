const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

const FILE_PATH = path.join(__dirname, 'tasks.xlsx');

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

/**
 * Safely writes the Excel workbook using an atomic staging file pattern and retry logic.
 * This prevents data corruption and Windows/OneDrive sharing violations.
 */
async function safeWriteFile(workbook, filePath = FILE_PATH) {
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
        } catch (_) {}
      }
    });
  } catch (err) {
    // Always clean up temp file on failure
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (_) {}
    throw err;
  }
}

function getCellValueString(cell) {
  if (!cell || cell.value === null || cell.value === undefined) return '';
  const val = cell.value;
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number') return String(val);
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

/**
 * Internal initialization function, executed inside mutex.
 */
async function ensureInitializedInternal() {
  if (isInitialized && fs.existsSync(FILE_PATH)) {
    return;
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
    ];

    // Seed default Admin account and default user
    const defaultAdminHash = await bcrypt.hash('admin123', 10);
    const defaultUserHash = await bcrypt.hash('user123', 10);
    userSheet.addRow(['1', 'Company Administrator', 'admin@company.com', defaultAdminHash, 'admin', 'admin', 'Management', 'System Administrator', '2023-01-15', '+1 555-0100', '', 'admin@company.com', 'Active', 'false', '', '', 'Sent', new Date().toISOString()]);
    userSheet.addRow(['2', 'Jessica Taylor', 'jessica12@gmail.com', defaultUserHash, 'user', 'jessica', 'Marketing', 'Marketing Strategist', '2024-03-01', '+1 555-0199', '', 'jessica12@gmail.com', 'Active', 'false', '', '', 'Sent', new Date().toISOString()]);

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
              const uName = getCellValueString(row.getCell(2)).toLowerCase();
              if (uRole === 'admin') {
                row.getCell(7).value = 'Management';
              } else if (uName.includes('sanz')) {
                row.getCell(7).value = 'IT';
              } else if (uName.includes('jessica')) {
                row.getCell(7).value = 'Marketing';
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
          const uName = getCellValueString(row.getCell(2)).toLowerCase();

          if (!row.getCell(8).value) {
            if (uRole === 'admin') row.getCell(8).value = 'System Administrator';
            else if (uName.includes('sanz')) row.getCell(8).value = 'Lead Software Engineer';
            else if (uName.includes('jessica')) row.getCell(8).value = 'Marketing Strategist';
            else if (uName.includes('rohan')) row.getCell(8).value = 'HR Operations Lead';
            else row.getCell(8).value = 'Team Specialist';
            needsSave = true;
          }

          if (!row.getCell(9).value) {
            if (uRole === 'admin') row.getCell(9).value = '2023-01-15';
            else if (uName.includes('sanz')) row.getCell(9).value = '2024-01-10';
            else if (uName.includes('jessica')) row.getCell(9).value = '2024-03-01';
            else if (uName.includes('rohan')) row.getCell(9).value = '2024-02-01';
            else row.getCell(9).value = '2024-04-01';
            needsSave = true;
          }

          if (!row.getCell(10).value) {
            if (uRole === 'admin') row.getCell(10).value = '+1 555-0100';
            else if (uName.includes('sanz')) row.getCell(10).value = '+91 98765 43210';
            else if (uName.includes('jessica')) row.getCell(10).value = '+1 555-0199';
            else if (uName.includes('rohan')) row.getCell(10).value = '+91 91234 56789';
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

        userSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (!row.getCell(12).value) {
            row.getCell(12).value = getCellValueString(row.getCell(3)) || '';
            needsSave = true;
          }
          if (!row.getCell(13).value) {
            row.getCell(13).value = 'Active';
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
            row.getCell(17).value = 'Sent';
            needsSave = true;
          }
          if (!row.getCell(18).value) {
            row.getCell(18).value = getCellValueString(row.getCell(9)) || new Date().toISOString();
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
        needsSave = true;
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

      if (needsSave) {
        await syncUserProgressSheet(workbook);
        await safeWriteFile(workbook);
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

async function findUserByNameOrEmail(identifier) {
  if (!identifier || typeof identifier !== 'string') return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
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
        foundUser = {
          id: getCellValueString(row.getCell(1)),
          name: getCellValueString(row.getCell(2)) || 'User',
          email: rowEmail,
          passwordHash: getCellValueString(row.getCell(4)),
          role: getCellValueString(row.getCell(5)) || 'user',
          username: rowUsername || rowName.replace(/\s+/g, '_'),
          department: getCellValueString(row.getCell(7)) || 'IT',
          position: getCellValueString(row.getCell(8)) || 'Team Specialist',
          joiningDate: getCellValueString(row.getCell(9)) || '',
          contactNumber: getCellValueString(row.getCell(10)) || '',
          resume: getCellValueString(row.getCell(11)) || '',
          personalEmail: getCellValueString(row.getCell(12)) || rowEmail,
          accountStatus: getCellValueString(row.getCell(13)) || 'Active',
          mustChangePassword: getCellValueString(row.getCell(14)) === 'true',
          tempPasswordExpiresAt: getCellValueString(row.getCell(15)) || '',
          activationToken: getCellValueString(row.getCell(16)) || '',
          onboardingEmailStatus: getCellValueString(row.getCell(17)) || 'Sent',
          onboardingEmailSentAt: getCellValueString(row.getCell(18)) || '',
        };
      }
    });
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
        foundUser = {
          id: getCellValueString(row.getCell(1)),
          name: getCellValueString(row.getCell(2)) || 'User',
          email: getCellValueString(row.getCell(3)).toLowerCase(),
          passwordHash: getCellValueString(row.getCell(4)),
          role: getCellValueString(row.getCell(5)) || 'user',
          username: getCellValueString(row.getCell(6)),
          department: getCellValueString(row.getCell(7)) || 'IT',
          position: getCellValueString(row.getCell(8)) || 'Team Specialist',
          joiningDate: getCellValueString(row.getCell(9)) || '',
          contactNumber: getCellValueString(row.getCell(10)) || '',
          resume: getCellValueString(row.getCell(11)) || '',
          personalEmail: getCellValueString(row.getCell(12)) || getCellValueString(row.getCell(3)),
          accountStatus: getCellValueString(row.getCell(13)) || 'Active',
          mustChangePassword: getCellValueString(row.getCell(14)) === 'true',
          tempPasswordExpiresAt: getCellValueString(row.getCell(15)) || '',
          activationToken: getCellValueString(row.getCell(16)) || '',
          onboardingEmailStatus: getCellValueString(row.getCell(17)) || 'Sent',
          onboardingEmailSentAt: getCellValueString(row.getCell(18)) || '',
        };
      }
    });
    return foundUser;
  });
}

async function findUserByActivationToken(token) {
  if (!token) return null;
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Users');
    if (!sheet) return null;
    let foundUser = null;
    const target = String(token).trim();
    const targetHash = crypto.createHash('sha256').update(target).digest('hex');

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || foundUser) return;
      const storedToken = getCellValueString(row.getCell(16));
      if (storedToken && (storedToken === target || storedToken === targetHash)) {
        foundUser = {
          id: getCellValueString(row.getCell(1)),
          name: getCellValueString(row.getCell(2)) || 'User',
          email: getCellValueString(row.getCell(3)).toLowerCase(),
          passwordHash: getCellValueString(row.getCell(4)),
          role: getCellValueString(row.getCell(5)) || 'user',
          username: getCellValueString(row.getCell(6)),
          department: getCellValueString(row.getCell(7)) || 'IT',
          position: getCellValueString(row.getCell(8)) || 'Team Specialist',
          joiningDate: getCellValueString(row.getCell(9)) || '',
          contactNumber: getCellValueString(row.getCell(10)) || '',
          resume: getCellValueString(row.getCell(11)) || '',
          personalEmail: getCellValueString(row.getCell(12)) || getCellValueString(row.getCell(3)),
          accountStatus: getCellValueString(row.getCell(13)) || 'Active',
          mustChangePassword: getCellValueString(row.getCell(14)) === 'true',
          tempPasswordExpiresAt: getCellValueString(row.getCell(15)) || '',
          activationToken: storedToken,
          onboardingEmailStatus: getCellValueString(row.getCell(17)) || 'Sent',
          onboardingEmailSentAt: getCellValueString(row.getCell(18)) || '',
          brevoMessageId: getCellValueString(row.getCell(19)) || '',
        };
      }
    });
    return foundUser;
  });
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

        updatedRecord = {
          id: getCellValueString(row.getCell(1)),
          name: getCellValueString(row.getCell(2)),
          email: getCellValueString(row.getCell(3)),
          role: getCellValueString(row.getCell(5)),
          username: getCellValueString(row.getCell(6)),
          department: getCellValueString(row.getCell(7)),
          position: getCellValueString(row.getCell(8)),
          joiningDate: getCellValueString(row.getCell(9)),
          contactNumber: getCellValueString(row.getCell(10)),
          resume: getCellValueString(row.getCell(11)),
          personalEmail: getCellValueString(row.getCell(12)),
          accountStatus: getCellValueString(row.getCell(13)),
          mustChangePassword: getCellValueString(row.getCell(14)) === 'true',
          tempPasswordExpiresAt: getCellValueString(row.getCell(15)),
          activationToken: getCellValueString(row.getCell(16)),
          onboardingEmailStatus: getCellValueString(row.getCell(17)),
          onboardingEmailSentAt: getCellValueString(row.getCell(18)),
          brevoMessageId: getCellValueString(row.getCell(19)),
        };
      }
    });

    if (!updatedRecord) throw new Error('User not found to update');
    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);
    return updatedRecord;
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
  accountStatus = 'Active',
  mustChangePassword = false,
  tempPasswordExpiresAt = '',
  activationToken = '',
  onboardingEmailStatus = 'Not Sent',
  onboardingEmailSentAt = '',
  brevoMessageId = '',
}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const existingEmail = await findUserByNameOrEmail(email);
    if (existingEmail) {
      throw new Error('Email is already registered');
    }

    const cleanUsername = (username || name || email.split('@')[0])
      .trim()
      .toLowerCase()
      .replace(/[^a-zA-Z0-9_-]/g, '');

    const existingUsername = await findUserByNameOrEmail(cleanUsername);
    if (existingUsername) {
      throw new Error('Username is already taken, please choose another');
    }

    const cleanDepartment = (department || 'IT').trim();
    const cleanPosition = (position || (role === 'admin' ? 'System Administrator' : 'Associate Specialist')).trim();
    const cleanJoiningDate = (joiningDate || new Date().toISOString().split('T')[0]).trim();
    const cleanContact = (contactNumber || '').trim();
    const cleanResume = (resume || '').trim();
    const cleanPersonalEmail = (personalEmail || email).trim().toLowerCase();

    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('Users');

    const passwordHash = await bcrypt.hash(password, 10);
    const newUser = {
      id: Date.now().toString(),
      name: name.trim(),
      username: cleanUsername,
      email: email.trim().toLowerCase(),
      role,
      department: cleanDepartment,
      position: cleanPosition,
      joiningDate: cleanJoiningDate,
      contactNumber: cleanContact,
      resume: cleanResume,
      personalEmail: cleanPersonalEmail,
      accountStatus,
      mustChangePassword,
      tempPasswordExpiresAt,
      activationToken,
      onboardingEmailStatus,
      onboardingEmailSentAt,
      brevoMessageId,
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
    ]);

    await syncUserProgressSheet(workbook);
    await safeWriteFile(workbook);
    return newUser;
  });
}

async function updateAdminCredentials({ currentEmail, name, newEmail, currentPassword, newPassword }) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const user = await findUserByEmail(currentEmail);
    if (!user) {
      throw new Error('User not found');
    }

    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      throw new Error('Current password is incorrect');
    }

    const targetEmail = (newEmail || currentEmail).trim().toLowerCase();
    if (newEmail && targetEmail !== currentEmail.trim().toLowerCase()) {
      const existing = await findUserByEmail(targetEmail);
      if (existing && existing.id !== user.id) {
        throw new Error('New email address is already in use');
      }
    }

    let passwordHashToSave = user.passwordHash;
    if (newPassword && newPassword.trim()) {
      if (newPassword.length < 6) {
        throw new Error('New password must be at least 6 characters long');
      }
      passwordHashToSave = await bcrypt.hash(newPassword, 10);
    }

    const nameToSave = name && name.trim() ? name.trim() : user.name;

    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const userSheet = workbook.getWorksheet('Users');

    userSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      if (row.getCell(1).value?.toString() === user.id.toString()) {
        row.getCell(2).value = nameToSave;
        row.getCell(3).value = targetEmail;
        row.getCell(4).value = passwordHashToSave;
      }
    });

    if (targetEmail !== currentEmail.trim().toLowerCase()) {
      const taskSheet = workbook.getWorksheet('Tasks');
      if (taskSheet) {
        taskSheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          if (row.getCell(2).value?.toString().toLowerCase() === currentEmail.trim().toLowerCase()) {
            row.getCell(2).value = targetEmail;
          }
        });
      }
    }

    await safeWriteFile(workbook);

    return {
      id: user.id,
      name: nameToSave,
      email: targetEmail,
      role: user.role,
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

    // Build a lookup map of user email -> name so legacy tasks show the User's Name
    const userSheet = workbook.getWorksheet('Users');
    const emailToName = {};
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const uName = getCellValueString(row.getCell(2));
        const uEmail = getCellValueString(row.getCell(3)).toLowerCase();
        if (uEmail && uName) emailToName[uEmail] = uName;
      });
    }

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;

      const rawAssigned = getCellValueString(row.getCell(2));
      const assignedEmail = getCellValueString(row.getCell(9)) || (rawAssigned.includes('@') ? rawAssigned.toLowerCase() : '');
      const displayName = emailToName[rawAssigned.toLowerCase()] || rawAssigned;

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

    // Resolve user to store the User's Display Name in assignedTo
    const user = await findUserByNameOrEmail(taskData.assignedTo);
    const assignedName = user ? user.name : taskData.assignedTo.trim();
    const assignedEmail = user ? user.email : (taskData.assignedTo.includes('@') ? taskData.assignedTo.trim().toLowerCase() : '');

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
        const uName = getCellValueString(row.getCell(2)) || 'Team Member';
        const uEmail = getCellValueString(row.getCell(3)).toLowerCase();
        const uUsername = getCellValueString(row.getCell(6)) || uName.toLowerCase().replace(/\s+/g, '_');
        const uRole = getCellValueString(row.getCell(5)) || 'user';
        const uDept = getCellValueString(row.getCell(7)) || (uRole === 'admin' ? 'Management' : 'IT');
        const uPos = getCellValueString(row.getCell(8)) || (uRole === 'admin' ? 'System Administrator' : 'Associate Specialist');
        const uJoiningDate = getCellValueString(row.getCell(9)) || '';
        const uContact = getCellValueString(row.getCell(10)) || '';
        const uResume = getCellValueString(row.getCell(11)) || '';
        const uPersonalEmail = getCellValueString(row.getCell(12)) || uEmail;
        const uAccountStatus = getCellValueString(row.getCell(13)) || 'Active';
        const uMustChangePassword = getCellValueString(row.getCell(14)) === 'true';
        const uTempPasswordExpiresAt = getCellValueString(row.getCell(15)) || '';
        const uActivationToken = getCellValueString(row.getCell(16)) || '';
        const uOnboardingEmailStatus = getCellValueString(row.getCell(17)) || 'Sent';
        const uOnboardingEmailSentAt = getCellValueString(row.getCell(18)) || '';

        users.push({
          id: getCellValueString(row.getCell(1)),
          name: uName,
          username: uUsername,
          email: uEmail,
          role: uRole,
          department: uDept,
          position: uPos,
          joiningDate: uJoiningDate,
          contactNumber: uContact,
          resume: uResume,
          personalEmail: uPersonalEmail,
          accountStatus: uAccountStatus,
          mustChangePassword: uMustChangePassword,
          tempPasswordExpiresAt: uTempPasswordExpiresAt,
          activationToken: uActivationToken,
          onboardingEmailStatus: uOnboardingEmailStatus,
          onboardingEmailSentAt: uOnboardingEmailSentAt,
        });
      });
    }
    return users;
  });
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

    const users = [];
    const userSheet = workbook.getWorksheet('Users');
    if (userSheet) {
      userSheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const uName = getCellValueString(row.getCell(2)) || 'Team Member';
        const uEmail = getCellValueString(row.getCell(3)).toLowerCase();
        const uUsername = getCellValueString(row.getCell(6)) || uName.toLowerCase().replace(/\s+/g, '_');
        const uRole = getCellValueString(row.getCell(5)) || 'user';
        const uDept = getCellValueString(row.getCell(7)) || (uRole === 'admin' ? 'Management' : 'IT');
        const uPos = getCellValueString(row.getCell(8)) || (uRole === 'admin' ? 'System Administrator' : 'Associate Specialist');
        const uJoiningDate = getCellValueString(row.getCell(9)) || '';
        const uContact = getCellValueString(row.getCell(10)) || '';
        const uResume = getCellValueString(row.getCell(11)) || '';
        const uPersonalEmail = getCellValueString(row.getCell(12)) || uEmail;
        const uAccountStatus = getCellValueString(row.getCell(13)) || 'Active';
        const uMustChangePassword = getCellValueString(row.getCell(14)) === 'true';
        const uTempPasswordExpiresAt = getCellValueString(row.getCell(15)) || '';
        const uActivationToken = getCellValueString(row.getCell(16)) || '';
        const uOnboardingEmailStatus = getCellValueString(row.getCell(17)) || 'Sent';
        const uOnboardingEmailSentAt = getCellValueString(row.getCell(18)) || '';

        users.push({
          id: getCellValueString(row.getCell(1)),
          name: uName,
          username: uUsername,
          email: uEmail,
          role: uRole,
          department: uDept,
          position: uPos,
          joiningDate: uJoiningDate,
          contactNumber: uContact,
          resume: uResume,
          personalEmail: uPersonalEmail,
          accountStatus: uAccountStatus,
          mustChangePassword: uMustChangePassword,
          tempPasswordExpiresAt: uTempPasswordExpiresAt,
          activationToken: uActivationToken,
          onboardingEmailStatus: uOnboardingEmailStatus,
          onboardingEmailSentAt: uOnboardingEmailSentAt,
        });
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

      return {
        userId: user.id,
        employeeCode: `EMP-${user.id}`,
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
        mustChangePassword: Boolean(user.mustChangePassword),
        onboardingEmailStatus: user.onboardingEmailStatus || 'Sent',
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
  provider = 'brevo',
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
      provider || 'brevo',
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
  return {
    id: getCellValueString(row.getCell(1)),
    documentId: getCellValueString(row.getCell(1)),
    departmentId: getCellValueString(row.getCell(2)),
    departmentName: getCellValueString(row.getCell(3)),
    documentName: getCellValueString(row.getCell(4)),
    originalFileName: getCellValueString(row.getCell(5)),
    category: getCellValueString(row.getCell(6)),
    bucketName: getCellValueString(row.getCell(7)) || 'department-documents',
    storagePath: getCellValueString(row.getCell(8)),
    fileType: getCellValueString(row.getCell(9)) || 'application/octet-stream',
    fileSize: parseInt(getCellValueString(row.getCell(10)), 10) || 0,
    description: getCellValueString(row.getCell(11)),
    uploadedBy: getCellValueString(row.getCell(12)) || 'Admin',
    uploadedAt: getCellValueString(row.getCell(13)),
    updatedAt: getCellValueString(row.getCell(14)),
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
  departmentName,
  documentName,
  originalFileName,
  category = 'Department Policy',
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
    ];

    sheet.addRow(row);
    await safeWriteFile(workbook);

    return {
      id: docId,
      documentId: docId,
      departmentId: String(departmentId).trim(),
      departmentName: departmentName || String(departmentId).trim(),
      documentName: documentName || originalFileName,
      originalFileName: originalFileName || documentName,
      category: category || 'Other',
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

async function getDepartmentDocuments(departmentId, { category, search, sort = 'newest' } = {}) {
  return withExcelLock(async () => {
    await ensureInitializedInternal();
    const workbook = new ExcelJS.Workbook();
    await safeReadFile(workbook);
    const sheet = workbook.getWorksheet('DepartmentDocuments');
    if (!sheet) return [];

    const docs = [];
    const targetId = departmentId ? String(departmentId).trim() : null;
    const targetCat = category && category !== 'All' ? String(category).trim().toLowerCase() : null;
    const q = search ? String(search).trim().toLowerCase() : null;

    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const d = normalizeDeptDocRow(row);
      if (targetId && d.departmentId !== targetId) return;
      if (targetCat && d.category.toLowerCase() !== targetCat) return;
      if (
        q &&
        !d.documentName.toLowerCase().includes(q) &&
        !d.originalFileName.toLowerCase().includes(q) &&
        !d.description.toLowerCase().includes(q) &&
        !d.category.toLowerCase().includes(q)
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

module.exports = {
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
};
