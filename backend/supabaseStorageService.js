const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Readable } = require('stream');
const supabaseClientManager = require('./supabaseClient');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

const BUCKET_EMPLOYEE_DOCS = 'employee-documents';
const BUCKET_COMMUNICATION_ATT = 'communication-attachments';
const BUCKET_DEPARTMENT_DOCS = 'department-documents';
const BUCKET_ATTENDANCE_EVIDENCE = 'attendance-evidence';
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

class SupabaseStorageService {
  constructor() {
    this.BUCKET_EMPLOYEE_DOCS = BUCKET_EMPLOYEE_DOCS;
    this.BUCKET_COMMUNICATION_ATT = BUCKET_COMMUNICATION_ATT;
    this.BUCKET_DEPARTMENT_DOCS = BUCKET_DEPARTMENT_DOCS;
    this.BUCKET_ATTENDANCE_EVIDENCE = BUCKET_ATTENDANCE_EVIDENCE;
  }

  isConfigured() {
    return supabaseClientManager.isConfigured();
  }

  getClient() {
    return supabaseClientManager.getClient();
  }

  /**
   * Root directory for local private storage fallback when Supabase is not configured yet.
   */
  getPrivateFallbackDir() {
    const dir = IS_SERVERLESS
      ? path.join(os.tmpdir(), 'workly_uploads', 'supabase_fallback')
      : path.join(__dirname, 'uploads', 'supabase_fallback');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  /**
   * Maps category & documentType to the 5 standard HRD employee subfolders:
   * - government-id
   * - pan-card
   * - offer-letter
   * - resume
   * - other-documents
   */
  getCategorySlug(category = '', documentType = '') {
    const combined = `${category} ${documentType}`.toLowerCase();
    if (combined.includes('pan card') || combined === 'pan' || /\bpan\b/.test(combined)) {
      return 'pan-card';
    }
    if (combined.includes('offer letter') || combined.includes('appointment') || combined.includes('contract') || combined.includes('joining') || combined.includes('employment')) {
      return 'offer-letter';
    }
    if (combined.includes('resume') || combined.includes('cv') || combined.includes('curriculum')) {
      return 'resume';
    }
    if (combined.includes('government') || combined.includes('aadhaar') || combined.includes('passport') || combined.includes('driving') || combined.includes('voter') || combined.includes('id proof')) {
      return 'government-id';
    }
    return 'other-documents';
  }

  /**
   * Maps department document category to clean slug.
   */
  getDepartmentCategorySlug(category = '') {
    const slug = String(category || 'general')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    return slug || 'general';
  }

  /**
   * Normalizes an immutable employee folder name (EMP-<id>).
   */
  getEmployeeFolderName(employeeId) {
    const safeEmpId = String(employeeId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeEmpId) return 'EMP-unknown';
    return safeEmpId.toUpperCase().startsWith('EMP') ? safeEmpId : `EMP-${safeEmpId}`;
  }

  /**
   * Validates file size and format.
   */
  validateFile(fileBuffer, originalName, mimeType) {
    if (!fileBuffer || fileBuffer.length === 0) {
      throw new Error('Uploaded file is empty.');
    }
    if (fileBuffer.length > MAX_FILE_SIZE_BYTES) {
      throw new Error('File size exceeds the 10 MB maximum limit.');
    }

    const allowedExtensions = ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx', '.xls', '.xlsx', '.txt', '.csv'];
    const ext = path.extname(originalName).toLowerCase();
    if (!allowedExtensions.includes(ext)) {
      throw new Error(`Unsupported file extension (${ext}). Permitted types: PDF, JPG, PNG, WebP, DOC, DOCX, XLS, XLSX, TXT, CSV.`);
    }

    return true;
  }

  /**
   * Generates secure storage path for employee documents.
   * Canonical Path format: EMP-<employeeId>/<categorySlug>/doc_<timestamp>_<randomHex>.<ext>
   */
  generateEmployeeDocumentPath(employeeId, category, originalName, documentType = '') {
    const ext = path.extname(originalName).toLowerCase() || '.bin';
    const categorySlug = this.getCategorySlug(category, documentType);
    const empFolder = this.getEmployeeFolderName(employeeId);
    const randomHex = crypto.randomBytes(6).toString('hex');
    const timestamp = Date.now();
    const secureFileName = `doc_${timestamp}_${randomHex}${ext}`;
    const storagePath = `${empFolder}/${categorySlug}/${secureFileName}`;

    return {
      storagePath,
      secureFileName,
      categorySlug,
      safeEmpId: empFolder,
      fullObjectKey: `employee-documents/${storagePath}`,
    };
  }

  /**
   * Generates secure storage path for department documents.
   * Structured cleanly per department:
   *   Task docs: <DEPT_CODE>/task-documents/[task-<id>_]deptdoc_<ts>_<hex>.<ext>
   *   Dept files: <DEPT_CODE>/department-files/<categorySlug>/deptdoc_<ts>_<hex>.<ext>
   */
  generateDepartmentDocumentPath(departmentCodeOrId, category, originalName, options = {}) {
    const ext = path.extname(originalName).toLowerCase() || '.bin';
    const rawDept = String(options.departmentCode || departmentCodeOrId || 'dept').trim();
    const safeDeptFolder = rawDept.replace(/[^a-zA-Z0-9_-]/g, '') || 'dept';
    const catLower = String(category || '').toLowerCase();
    const isTaskDoc =
      options.documentScope === 'task-documents' ||
      catLower.includes('task document') ||
      catLower === 'task-documents' ||
      catLower.includes('task attachment') ||
      Boolean(options.taskId);

    const randomHex = crypto.randomBytes(6).toString('hex');
    const timestamp = Date.now();
    const safeTaskPrefix = options.taskId ? `task-${String(options.taskId).replace(/[^a-zA-Z0-9_-]/g, '')}_` : '';
    const secureFileName = `${safeTaskPrefix}deptdoc_${timestamp}_${randomHex}${ext}`;

    let storagePath;
    let scope;
    let categorySlug;
    if (isTaskDoc) {
      scope = 'task-documents';
      categorySlug = 'task-documents';
      storagePath = `${safeDeptFolder}/task-documents/${secureFileName}`;
    } else {
      scope = 'department-files';
      categorySlug = this.getDepartmentCategorySlug(category);
      storagePath = `${safeDeptFolder}/department-files/${categorySlug}/${secureFileName}`;
    }

    return {
      storagePath,
      secureFileName,
      categorySlug,
      scope,
      safeDeptId: safeDeptFolder,
      fullObjectKey: `department-documents/${storagePath}`,
    };
  }

  /**
   * Generates secure storage path for communication attachments.
   * Path format: task-<taskId>/<direction>/att_<timestamp>_<randomHex>.<ext>
   */
  generateCommunicationAttachmentPath(taskId, direction, originalName) {
    const ext = path.extname(originalName).toLowerCase() || '.bin';
    const safeTaskId = String(taskId).replace(/[^a-zA-Z0-9_-]/g, '');
    const safeDir = direction === 'Admin_to_User' ? 'Admin_to_User' : 'User_to_Admin';
    const randomHex = crypto.randomBytes(6).toString('hex');
    const timestamp = Date.now();
    const secureFileName = `att_${timestamp}_${randomHex}${ext}`;
    const storagePath = `task-${safeTaskId}/${safeDir}/${secureFileName}`;

    return {
      storagePath,
      secureFileName,
      safeTaskId,
      safeDir,
      fullObjectKey: `communication-attachments/${storagePath}`,
    };
  }

  /**
   * Ensures private storage buckets exist in Supabase Storage.
   */
  async ensureBuckets() {
    const client = this.getClient();
    if (!client) return false;

    try {
      const { data: buckets, error } = await client.storage.listBuckets();
      if (error) {
        console.warn('[SupabaseStorageService] Could not list buckets:', error.message);
        return false;
      }

      const existingNames = (buckets || []).map((b) => b.name);

      if (!existingNames.includes(BUCKET_EMPLOYEE_DOCS)) {
        await client.storage.createBucket(BUCKET_EMPLOYEE_DOCS, {
          public: false,
          fileSizeLimit: MAX_FILE_SIZE_BYTES,
        });
        console.log(`[SupabaseStorageService] Created private bucket: ${BUCKET_EMPLOYEE_DOCS}`);
      }

      if (!existingNames.includes(BUCKET_COMMUNICATION_ATT)) {
        await client.storage.createBucket(BUCKET_COMMUNICATION_ATT, {
          public: false,
          fileSizeLimit: MAX_FILE_SIZE_BYTES,
        });
        console.log(`[SupabaseStorageService] Created private bucket: ${BUCKET_COMMUNICATION_ATT}`);
      }

      if (!existingNames.includes(BUCKET_DEPARTMENT_DOCS)) {
        await client.storage.createBucket(BUCKET_DEPARTMENT_DOCS, {
          public: false,
          fileSizeLimit: MAX_FILE_SIZE_BYTES,
        });
        console.log(`[SupabaseStorageService] Created private bucket: ${BUCKET_DEPARTMENT_DOCS}`);
      }

      if (!existingNames.includes(BUCKET_ATTENDANCE_EVIDENCE)) {
        await client.storage.createBucket(BUCKET_ATTENDANCE_EVIDENCE, {
          public: false,
          fileSizeLimit: 5 * 1024 * 1024,
        });
        console.log(`[SupabaseStorageService] Created private bucket: ${BUCKET_ATTENDANCE_EVIDENCE}`);
      }

      return true;
    } catch (err) {
      console.warn('[SupabaseStorageService] Error ensuring buckets:', err.message);
      return false;
    }
  }

  /**
   * Uploads an employee document to Supabase Storage (Bucket: employee-documents).
   */
  async uploadEmployeeDocument({
    buffer,
    originalName,
    mimeType,
    employeeId,
    category,
    documentType,
    description = '',
    uploadedBy = 'Admin',
    visibility = 'Shared_With_Employee',
  }) {
    this.validateFile(buffer, originalName, mimeType);

    const { storagePath, secureFileName, fullObjectKey } = this.generateEmployeeDocumentPath(
      employeeId,
      category,
      originalName,
      documentType
    );

    const client = this.getClient();

    if (this.isConfigured() && client) {
      try {
        await this.ensureBuckets();

        const { data, error } = await client.storage
          .from(BUCKET_EMPLOYEE_DOCS)
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: false,
          });

        if (error) {
          throw new Error(`Supabase Storage upload error: ${error.message}`);
        }

        console.log(`[SupabaseStorageService] Uploaded document to Supabase [${BUCKET_EMPLOYEE_DOCS}]: ${storagePath}`);

        // Try creating signed URL (valid for 15 minutes)
        let signedUrl = null;
        try {
          const { data: signData } = await client.storage
            .from(BUCKET_EMPLOYEE_DOCS)
            .createSignedUrl(storagePath, 900);
          signedUrl = signData?.signedUrl || null;
        } catch (_) {}

        // Optional metadata sync to Supabase database table
        try {
          await client.from('employee_documents').insert({
            employee_id: String(employeeId),
            document_name: originalName,
            document_category: category,
            document_type: documentType,
            bucket_name: BUCKET_EMPLOYEE_DOCS,
            storage_path: storagePath,
            mime_type: mimeType,
            file_size: buffer.length,
            description,
            uploaded_by: uploadedBy,
            visibility,
          });
        } catch (_) {}

        return {
          provider: 'supabase',
          bucket: BUCKET_EMPLOYEE_DOCS,
          storagePath,
          storageObjectKey: fullObjectKey,
          fileName: secureFileName,
          fileSize: buffer.length,
          fileType: mimeType,
          signedUrl,
        };
      } catch (uploadErr) {
        console.warn('[SupabaseStorageService] Supabase upload failed, using secure fallback storage:', uploadErr.message);
      }
    }

    // Fallback: Secure Private Storage on disk
    const fallbackDir = this.getPrivateFallbackDir();
    const targetFile = path.join(fallbackDir, BUCKET_EMPLOYEE_DOCS, storagePath);
    const targetDir = path.dirname(targetFile);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    fs.writeFileSync(targetFile, buffer);

    console.log(`[SupabaseStorageService] Uploaded document to local private fallback: ${storagePath}`);

    return {
      provider: 'supabase_fallback',
      bucket: BUCKET_EMPLOYEE_DOCS,
      storagePath,
      storageObjectKey: fullObjectKey,
      fileName: secureFileName,
      fileSize: buffer.length,
      fileType: mimeType,
      localFallbackPath: targetFile,
    };
  }

  /**
   * Uploads a communication attachment to Supabase Storage (Bucket: communication-attachments).
   */
  async uploadCommunicationAttachment({
    buffer,
    originalName,
    mimeType,
    taskId,
    employeeId = null,
    uploadDirection = 'Admin_to_User',
    uploadedBy = 'Administrator',
    uploadedRole = 'admin',
    description = '',
  }) {
    this.validateFile(buffer, originalName, mimeType);

    const { storagePath, secureFileName, fullObjectKey } = this.generateCommunicationAttachmentPath(
      taskId,
      uploadDirection,
      originalName
    );

    const client = this.getClient();

    if (this.isConfigured() && client) {
      try {
        await this.ensureBuckets();

        const { data, error } = await client.storage
          .from(BUCKET_COMMUNICATION_ATT)
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: false,
          });

        if (error) {
          throw new Error(`Supabase Storage upload error: ${error.message}`);
        }

        console.log(`[SupabaseStorageService] Uploaded attachment to Supabase [${BUCKET_COMMUNICATION_ATT}]: ${storagePath}`);

        // Try creating signed URL (valid for 15 minutes)
        let signedUrl = null;
        try {
          const { data: signData } = await client.storage
            .from(BUCKET_COMMUNICATION_ATT)
            .createSignedUrl(storagePath, 900);
          signedUrl = signData?.signedUrl || null;
        } catch (_) {}

        // Optional metadata sync to Supabase database table
        try {
          await client.from('communication_attachments').insert({
            employee_id: employeeId ? String(employeeId) : null,
            task_id: String(taskId),
            original_file_name: originalName,
            bucket_name: BUCKET_COMMUNICATION_ATT,
            storage_path: storagePath,
            mime_type: mimeType,
            file_size: buffer.length,
            upload_direction: uploadDirection,
            uploaded_by: uploadedBy,
            uploaded_role: uploadedRole,
            description,
          });
        } catch (_) {}

        return {
          provider: 'supabase',
          bucket: BUCKET_COMMUNICATION_ATT,
          storagePath,
          storageObjectKey: fullObjectKey,
          fileName: secureFileName,
          fileSize: buffer.length,
          fileType: mimeType,
          signedUrl,
        };
      } catch (uploadErr) {
        console.warn('[SupabaseStorageService] Supabase upload failed, using secure fallback storage:', uploadErr.message);
      }
    }

    // Fallback: Secure Private Storage on disk
    const fallbackDir = this.getPrivateFallbackDir();
    const targetFile = path.join(fallbackDir, BUCKET_COMMUNICATION_ATT, storagePath);
    const targetDir = path.dirname(targetFile);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    fs.writeFileSync(targetFile, buffer);

    console.log(`[SupabaseStorageService] Uploaded attachment to local private fallback: ${storagePath}`);

    return {
      provider: 'supabase_fallback',
      bucket: BUCKET_COMMUNICATION_ATT,
      storagePath,
      storageObjectKey: fullObjectKey,
      fileName: secureFileName,
      fileSize: buffer.length,
      fileType: mimeType,
      localFallbackPath: targetFile,
    };
  }

  /**
   * Replaces an existing employee document with a new revision.
   */
  async replaceEmployeeDocument(oldDoc, { buffer, originalName, mimeType, uploadedBy = 'Admin' }) {
    if (!oldDoc) {
      throw new Error('Original document record is required for replacement.');
    }

    // 1. Upload new revision
    const uploadResult = await this.uploadEmployeeDocument({
      buffer,
      originalName,
      mimeType,
      employeeId: oldDoc.employeeId,
      category: oldDoc.category || oldDoc.documentCategory,
      documentType: oldDoc.documentType,
      description: oldDoc.description,
      uploadedBy,
      visibility: oldDoc.visibility,
    });

    // 2. Delete previous physical object from storage
    await this.deleteEmployeeDocument(oldDoc);

    return uploadResult;
  }

  /**
   * Generates a temporary signed URL for a file in Supabase Storage.
   */
  async createSignedUrl(bucket, storagePath, expiresInSeconds = 900) {
    const cleanPath = String(storagePath).replace(new RegExp(`^${bucket}[/\\\\]?`), '');
    const client = this.getClient();

    if (this.isConfigured() && client) {
      try {
        const { data, error } = await client.storage
          .from(bucket)
          .createSignedUrl(cleanPath, expiresInSeconds);
        if (!error && data?.signedUrl) {
          return data.signedUrl;
        }
      } catch (err) {
        console.warn('[SupabaseStorageService] Failed to create Supabase signed URL:', err.message);
      }
    }

    return null;
  }

  /**
   * Helper to map extensions to standard MIME types
   */
  getMimeType(fileName, fallback = 'application/octet-stream') {
    const ext = path.extname(fileName || '').toLowerCase();
    const map = {
      '.pdf': 'application/pdf',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xls': 'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.txt': 'text/plain',
      '.csv': 'text/csv',
      '.zip': 'application/zip',
    };
    return map[ext] || fallback;
  }

  /**
   * Downloads or streams a document from Supabase Storage or local fallback.
   */
  async getDocumentStream(bucket, storagePath, originalFileName = 'document', hintMimeType = null) {
    const cleanPath = String(storagePath).replace(new RegExp(`^${bucket}[/\\\\]?`), '');
    const client = this.getClient();

    // 1. Try fetching from live Supabase Storage
    if (this.isConfigured() && client) {
      try {
        const { data, error } = await client.storage.from(bucket).download(cleanPath);
        if (!error && data) {
          const arrayBuffer = await data.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);
          const stream = Readable.from(buffer);
          const mime = (data.type && data.type !== 'application/octet-stream')
            ? data.type
            : (hintMimeType || this.getMimeType(originalFileName));
          return {
            stream,
            fileName: originalFileName,
            fileType: mime,
            fileSize: buffer.length,
          };
        }
      } catch (err) {
        console.warn('[SupabaseStorageService] Live download failed, attempting fallback resolution:', err.message);
      }
    }

    // 2. Try local fallback storage
    const fallbackDir = this.getPrivateFallbackDir();
    let candidateFile = path.join(fallbackDir, bucket, cleanPath);
    if (!fs.existsSync(candidateFile) || fs.statSync(candidateFile).isDirectory()) {
      const baseSearchDir = path.join(fallbackDir, bucket);
      if (fs.existsSync(baseSearchDir)) {
        const targetBase = path.basename(cleanPath);
        const findRecursive = (dir) => {
          try {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const ent of entries) {
              const full = path.join(dir, ent.name);
              if (ent.isDirectory()) {
                const res = findRecursive(full);
                if (res) return res;
              } else if (ent.name === targetBase) {
                return full;
              }
            }
          } catch (_) {}
          return null;
        };
        const found = findRecursive(baseSearchDir);
        if (found) {
          candidateFile = found;
        }
      }
    }

    if (fs.existsSync(candidateFile) && !fs.statSync(candidateFile).isDirectory()) {
      const stat = fs.statSync(candidateFile);
      const mime = hintMimeType || this.getMimeType(originalFileName || candidateFile);
      return {
        stream: fs.createReadStream(candidateFile),
        fileName: originalFileName || path.basename(candidateFile),
        fileType: mime,
        fileSize: stat.size,
      };
    }

    // 3. Try legacy cloud storage path
    const legacyPath = path.join(__dirname, 'uploads', 'cloud_storage', cleanPath);
    if (fs.existsSync(legacyPath) && !fs.statSync(legacyPath).isDirectory()) {
      const stat = fs.statSync(legacyPath);
      const mime = hintMimeType || this.getMimeType(originalFileName || legacyPath);
      return {
        stream: fs.createReadStream(legacyPath),
        fileName: originalFileName || path.basename(legacyPath),
        fileType: mime,
        fileSize: stat.size,
      };
    }

    throw new Error(`Document file "${cleanPath}" is not accessible in storage.`);
  }

  /**
   * Deletes a file from Supabase Storage or fallback storage.
   */
  async deleteFile(bucket, storagePath) {
    if (!storagePath) return true;
    const cleanPath = String(storagePath).replace(new RegExp(`^${bucket}[/\\\\]?`), '');
    const client = this.getClient();

    if (this.isConfigured() && client) {
      try {
        await client.storage.from(bucket).remove([cleanPath]);
        console.log(`[SupabaseStorageService] Deleted object from Supabase [${bucket}]: ${cleanPath}`);
      } catch (err) {
        console.warn('[SupabaseStorageService] Failed to delete from Supabase:', err.message);
      }
    }

    // Also remove from local fallback if present
    const fallbackDir = this.getPrivateFallbackDir();
    const candidateFile = path.join(fallbackDir, bucket, cleanPath);
    if (fs.existsSync(candidateFile)) {
      try {
        fs.unlinkSync(candidateFile);
        console.log(`[SupabaseStorageService] Deleted local fallback file: ${candidateFile}`);
      } catch (_) {}
    }

    return true;
  }

  async deleteEmployeeDocument(doc) {
    if (!doc) return true;
    const storagePath = doc.cloudStoragePath || doc.storagePath;
    return this.deleteFile(BUCKET_EMPLOYEE_DOCS, storagePath);
  }

  async deleteDepartmentDocument(doc) {
    if (!doc) return true;
    const storagePath = doc.storagePath || doc.cloudStoragePath;
    return this.deleteFile(BUCKET_DEPARTMENT_DOCS, storagePath);
  }

  async deleteCommunicationAttachment(attachment) {
    if (!attachment) return true;
    const storagePath = attachment.cloudStoragePath || attachment.storagePath;
    return this.deleteFile(BUCKET_COMMUNICATION_ATT, storagePath);
  }

  /**
   * Uploads a department document to Supabase Storage (Bucket: department-documents).
   */
  async uploadDepartmentDocument({
    buffer,
    originalName,
    mimeType,
    departmentId,
    departmentCode = '',
    departmentName = '',
    category = 'Other',
    documentScope = 'department-files',
    taskId = '',
    taskTitle = '',
    employeeId = '',
    uploadedRole = 'admin',
    description = '',
    uploadedBy = 'Admin',
  }) {
    this.validateFile(buffer, originalName, mimeType);

    const { storagePath, secureFileName, fullObjectKey, scope } = this.generateDepartmentDocumentPath(
      departmentCode || departmentId,
      category,
      originalName,
      { departmentCode, documentScope, taskId }
    );

    const client = this.getClient();

    if (this.isConfigured() && client) {
      try {
        await this.ensureBuckets();

        const { error } = await client.storage
          .from(BUCKET_DEPARTMENT_DOCS)
          .upload(storagePath, buffer, {
            contentType: mimeType,
            upsert: false,
          });

        if (error) {
          throw new Error(`Supabase Storage upload error: ${error.message}`);
        }

        console.log(`[SupabaseStorageService] Uploaded department doc to Supabase [${BUCKET_DEPARTMENT_DOCS}]: ${storagePath}`);

        let signedUrl = null;
        try {
          const { data: signData } = await client.storage
            .from(BUCKET_DEPARTMENT_DOCS)
            .createSignedUrl(storagePath, 900);
          signedUrl = signData?.signedUrl || null;
        } catch (_) {}

        try {
          const { error: insertErr } = await client.from('department_documents').insert({
            department_id: String(departmentId),
            department_name: departmentName || String(departmentId),
            department_code: departmentCode || String(departmentId),
            document_scope: scope,
            task_id: taskId ? String(taskId) : '',
            task_title: taskTitle || '',
            employee_id: employeeId ? String(employeeId) : '',
            uploaded_role: uploadedRole || 'admin',
            document_name: originalName,
            original_file_name: originalName,
            category,
            bucket_name: BUCKET_DEPARTMENT_DOCS,
            storage_path: storagePath,
            mime_type: mimeType,
            file_size: buffer.length,
            description,
            uploaded_by: uploadedBy,
          });
          if (insertErr) {
            await client.from('department_documents').insert({
              department_id: String(departmentId),
              department_name: departmentName || String(departmentId),
              document_name: originalName,
              original_file_name: originalName,
              category,
              bucket_name: BUCKET_DEPARTMENT_DOCS,
              storage_path: storagePath,
              mime_type: mimeType,
              file_size: buffer.length,
              description,
              uploaded_by: uploadedBy,
            });
          }
        } catch (_) {}

        return {
          provider: 'supabase',
          bucket: BUCKET_DEPARTMENT_DOCS,
          storagePath,
          storageObjectKey: fullObjectKey,
          documentScope: scope,
          fileName: secureFileName,
          fileSize: buffer.length,
          fileType: mimeType,
          signedUrl,
        };
      } catch (uploadErr) {
        console.warn('[SupabaseStorageService] Supabase dept upload failed, using fallback storage:', uploadErr.message);
      }
    }

    const fallbackDir = this.getPrivateFallbackDir();
    const targetFile = path.join(fallbackDir, BUCKET_DEPARTMENT_DOCS, storagePath);
    const targetDir = path.dirname(targetFile);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    fs.writeFileSync(targetFile, buffer);

    return {
      provider: 'supabase_fallback',
      bucket: BUCKET_DEPARTMENT_DOCS,
      storagePath,
      storageObjectKey: fullObjectKey,
      documentScope: scope,
      fileName: secureFileName,
      fileSize: buffer.length,
      fileType: mimeType,
      localFallbackPath: targetFile,
    };
  }

  /**
   * Diagnostic connectivity test for Supabase Storage.
   */
  async testConnection() {
    const diagnostics = supabaseClientManager.getDiagnostics();
    if (!diagnostics.configured) {
      return {
        connected: false,
        status: 'not_configured',
        message: 'Supabase credentials are not configured or are set to placeholder values in environment variables.',
        diagnostics,
      };
    }

    const client = this.getClient();
    try {
      const { data: buckets, error } = await client.storage.listBuckets();
      if (error) {
        return {
          connected: false,
          status: 'connection_error',
          message: `Failed to connect to Supabase Storage: ${error.message}`,
          diagnostics,
        };
      }

      const bucketNames = (buckets || []).map((b) => b.name);
      const hasEmployeeDocs = bucketNames.includes(BUCKET_EMPLOYEE_DOCS);
      const hasCommunicationAtt = bucketNames.includes(BUCKET_COMMUNICATION_ATT);
      const hasDepartmentDocs = bucketNames.includes(BUCKET_DEPARTMENT_DOCS);
      const hasAttendanceEvidence = bucketNames.includes(BUCKET_ATTENDANCE_EVIDENCE);

      return {
        connected: true,
        status: 'active',
        message: 'Successfully connected to Supabase Storage.',
        buckets: bucketNames,
        requiredBuckets: {
          employeeDocuments: hasEmployeeDocs,
          communicationAttachments: hasCommunicationAtt,
          departmentDocuments: hasDepartmentDocs,
          attendanceEvidence: hasAttendanceEvidence,
        },
        diagnostics,
      };
    } catch (err) {
      return {
        connected: false,
        status: 'exception',
        message: `Exception testing Supabase Storage connection: ${err.message}`,
        diagnostics,
      };
    }
  }

  /**
   * Stores an anonymized verification audit receipt in the private `attendance-evidence` bucket.
   * STRICT PRIVACY: Explicitly omits any raw employee latitude or longitude!
   */
  async saveAttendanceVerificationEvidence(verificationRecord) {
    if (!verificationRecord) return null;

    // Strip any coordinate fields if somehow passed
    const sanitizedReceipt = {
      verificationId: verificationRecord.id,
      attendanceId: verificationRecord.attendanceId || null,
      employeeId: verificationRecord.employeeId,
      eventType: verificationRecord.eventType,
      gpsVerified: Boolean(verificationRecord.gpsVerified),
      gpsAccuracyMeters: verificationRecord.gpsAccuracyMeters,
      distanceFromOfficeMeters: verificationRecord.distanceFromOfficeMeters,
      qrVerified: Boolean(verificationRecord.qrVerified),
      verificationStatus: verificationRecord.verificationStatus,
      failureReason: verificationRecord.failureReason || '',
      verifiedAt: verificationRecord.verifiedAt,
    };

    const empFolder = this.getEmployeeFolderName(verificationRecord.employeeId);
    const storagePath = `${empFolder}/${sanitizedReceipt.eventType.toLowerCase()}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.json`;
    const buffer = Buffer.from(JSON.stringify(sanitizedReceipt, null, 2), 'utf8');

    const client = this.getClient();
    if (this.isConfigured() && client) {
      try {
        await this.ensureBuckets();
        const { error } = await client.storage
          .from(BUCKET_ATTENDANCE_EVIDENCE)
          .upload(storagePath, buffer, { contentType: 'application/json', upsert: false });
        if (!error) {
          return { provider: 'supabase', bucket: BUCKET_ATTENDANCE_EVIDENCE, storagePath };
        }
      } catch (_) {}
    }

    // Local private fallback
    const fallbackDir = path.join(this.getPrivateFallbackDir(), BUCKET_ATTENDANCE_EVIDENCE, empFolder);
    if (!fs.existsSync(fallbackDir)) fs.mkdirSync(fallbackDir, { recursive: true });
    fs.writeFileSync(path.join(this.getPrivateFallbackDir(), BUCKET_ATTENDANCE_EVIDENCE, storagePath), buffer);
    return { provider: 'supabase_fallback', bucket: BUCKET_ATTENDANCE_EVIDENCE, storagePath };
  }
}

const supabaseStorageService = new SupabaseStorageService();

module.exports = supabaseStorageService;
