const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const googleDriveService = require('./googleDriveService');
const supabaseStorageService = require('./supabaseStorageService');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

class CloudStorageService {
  constructor() {
    this.signingSecret = process.env.JWT_SECRET || process.env.STORAGE_SIGNING_SECRET || 'workly_cloud_secure_signing_secret_2026';
    this.initStorage();
  }

  initStorage() {
    const provider = this.getProviderName();
    console.log(`[CloudStorageService] Initialized with primary provider: ${provider}`);
  }

  getProviderName() {
    if (process.env.CLOUD_STORAGE_PROVIDER === 'supabase' || supabaseStorageService.isConfigured()) {
      return 'supabase';
    }
    if (process.env.CLOUD_STORAGE_PROVIDER === 'gcs' || process.env.GCS_BUCKET_NAME) {
      return 'gcs';
    }
    if (process.env.CLOUD_STORAGE_PROVIDER === 'google_drive' && googleDriveService.isConfigured()) {
      return 'google_drive';
    }
    return 'supabase';
  }

  getCategorySlug(category = '', documentType = '') {
    return supabaseStorageService.getCategorySlug(category, documentType);
  }

  /**
   * Root directory for private cloud storage fallback (excluded from public static files).
   */
  getPrivateStorageDir() {
    const dir = IS_SERVERLESS
      ? path.join(os.tmpdir(), 'workly_uploads', 'cloud_storage')
      : path.join(__dirname, 'uploads', 'cloud_storage');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  /**
   * Generates a secure, non-sensitive object key:
   * employee-documents/EMP-<employeeId>/<categoryFolder>/<timestamp>_<randomHex>.<ext>
   */
  generateObjectKey(employeeId, category, originalName, documentType = '') {
    const res = supabaseStorageService.generateEmployeeDocumentPath(employeeId, category, originalName, documentType);
    return {
      objectKey: res.fullObjectKey,
      secureFileName: res.secureFileName,
      categorySlug: res.categorySlug,
      safeEmpId: res.safeEmpId,
    };
  }

  /**
   * Validates file size and MIME type.
   */
  validateFile(fileBuffer, originalName, mimeType) {
    return supabaseStorageService.validateFile(fileBuffer, originalName, mimeType);
  }

  /**
   * Uploads an employee document to secure cloud storage.
   */
  async uploadDocument({
    buffer,
    originalName,
    mimeType,
    employeeId,
    category,
    documentType,
    description = '',
    uploadedBy = 'Admin',
  }) {
    this.validateFile(buffer, originalName, mimeType);

    const { objectKey, secureFileName, categorySlug, safeEmpId } = this.generateObjectKey(
      employeeId,
      category,
      originalName,
      documentType
    );

    // 1. Primary: Supabase Storage Bucket (employee-documents)
    if (this.getProviderName() === 'supabase') {
      try {
        const supaResult = await supabaseStorageService.uploadEmployeeDocument({
          buffer,
          originalName,
          mimeType,
          employeeId,
          category,
          documentType,
          description,
          uploadedBy,
        });

        return {
          storageObjectKey: supaResult.storageObjectKey,
          cloudStoragePath: supaResult.storagePath,
          googleDriveFileId: `supa_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          googleDriveFolderId: `supa_folder_${supaResult.bucket}`,
          fileName: supaResult.fileName || secureFileName,
          fileSize: buffer.length,
          fileType: mimeType,
          provider: supaResult.provider,
          bucket: supaResult.bucket,
          signedUrl: supaResult.signedUrl || null,
          localMockPath: supaResult.localFallbackPath || null,
        };
      } catch (err) {
        console.warn('[CloudStorageService] Supabase upload error, attempting fallback:', err.message);
      }
    }

    // 2. If Google Drive is authorized and preferred
    if (this.getProviderName() === 'google_drive') {
      try {
        const driveResult = await googleDriveService.uploadEmployeeDocument({
          buffer,
          originalName,
          mimeType,
          employeeId,
          category,
          documentType,
          description,
          uploadedBy,
        });

        return {
          storageObjectKey: driveResult.cloudStoragePath || objectKey,
          googleDriveFileId: driveResult.googleDriveFileId,
          googleDriveFolderId: driveResult.googleDriveFolderId,
          fileName: driveResult.fileName || secureFileName,
          fileSize: buffer.length,
          fileType: mimeType,
          provider: 'google_drive',
          localMockPath: driveResult.localMockPath || null,
        };
      } catch (err) {
        console.warn('[CloudStorageService] Google Drive upload failed, using secure private bucket:', err.message);
      }
    }

    // 2. Private Cloud Storage Bucket (Isolated Disk Partition)
    const baseDir = this.getPrivateStorageDir();
    const targetFolder = path.join(baseDir, 'employee-documents', safeEmpId, categorySlug);
    if (!fs.existsSync(targetFolder)) {
      fs.mkdirSync(targetFolder, { recursive: true });
    }

    const targetFilePath = path.join(targetFolder, secureFileName);
    fs.writeFileSync(targetFilePath, buffer);

    console.log(`[CloudStorageService] Uploaded document to object key: ${objectKey}`);

    return {
      storageObjectKey: objectKey,
      googleDriveFileId: `cloud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      googleDriveFolderId: `cloud_folder_${categorySlug}`,
      fileName: secureFileName,
      fileSize: buffer.length,
      fileType: mimeType,
      provider: 'private_bucket',
      localMockPath: targetFilePath,
    };
  }

  /**
   * Replaces an existing document with a new file revision.
   */
  async replaceDocument(oldDoc, { buffer, originalName, mimeType, uploadedBy = 'Admin' }) {
    if (!oldDoc) {
      throw new Error('Original document record is required for replacement.');
    }

    // 1. Upload the replacement file
    const uploadResult = await this.uploadDocument({
      buffer,
      originalName,
      mimeType,
      employeeId: oldDoc.employeeId,
      category: oldDoc.category,
      documentType: oldDoc.documentType,
      description: oldDoc.description,
      uploadedBy,
    });

    // 2. Clean up previous physical cloud object
    await this.deleteDocument(oldDoc);

    return uploadResult;
  }

  /**
   * Resolves the readable stream for an authorized preview or download request.
   */
  async getDocumentStream(doc) {
    if (!doc) {
      throw new Error('Document not found');
    }

    const objectKey = doc.cloudStoragePath || doc.storagePath || '';

    // 1. Try Supabase Storage
    try {
      const supaStream = await supabaseStorageService.getDocumentStream(
        doc.bucket_name || doc.bucketName || 'employee-documents',
        objectKey,
        doc.originalFileName || doc.documentName,
        doc.fileType
      );
      if (supaStream) {
        return supaStream;
      }
    } catch (_) {}

    // Check private cloud storage path
    const baseDir = this.getPrivateStorageDir();

    // Check direct relative object key inside private cloud storage
    const candidatePath1 = path.join(baseDir, objectKey);
    if (fs.existsSync(candidatePath1) && !fs.statSync(candidatePath1).isDirectory()) {
      const stat = fs.statSync(candidatePath1);
      return {
        stream: fs.createReadStream(candidatePath1),
        fileName: doc.originalFileName || doc.documentName || path.basename(candidatePath1),
        fileType: doc.fileType || 'application/octet-stream',
        fileSize: stat.size,
      };
    }

    // Check Google Drive Service local fallback or live drive stream
    try {
      const gStream = await googleDriveService.getEmployeeDocumentStream(
        doc.googleDriveFileId,
        doc.cloudStoragePath,
        doc.originalFileName || doc.documentName
      );
      if (gStream) {
        return gStream;
      }
    } catch (_) {}

    // Check uploads/google_drive_storage fallback
    const candidatePath2 = path.join(
      googleDriveService.getMockStorageDir(),
      String(objectKey).replace(/^[/\\]?Workly[/\\]?/, '')
    );
    if (fs.existsSync(candidatePath2) && !fs.statSync(candidatePath2).isDirectory()) {
      const stat = fs.statSync(candidatePath2);
      return {
        stream: fs.createReadStream(candidatePath2),
        fileName: doc.originalFileName || doc.documentName || path.basename(candidatePath2),
        fileType: doc.fileType || 'application/octet-stream',
        fileSize: stat.size,
      };
    }

    throw new Error('Document file is not accessible in cloud storage.');
  }

  /**
   * Generates a temporary cryptographically signed access URL (valid for 15 minutes).
   */
  generateSignedUrl(doc, req, expiresInSeconds = 900) {
    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const docId = doc.id || doc.documentId;
    const signature = crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${docId}:${expiresAt}`)
      .digest('hex');

    const host = req ? `${req.protocol}://${req.get('host')}` : '';
    return `${host}/api/admin/employee-documents/file/${docId}?token=${signature}&expires=${expiresAt}`;
  }

  /**
   * Verifies a temporary signed access URL token.
   */
  verifySignedUrl(docId, token, expires) {
    if (!docId || !token || !expires) return false;
    const now = Math.floor(Date.now() / 1000);
    if (now > parseInt(expires, 10)) {
      return false; // Expired
    }
    const expected = crypto
      .createHmac('sha256', this.signingSecret)
      .update(`${docId}:${expires}`)
      .digest('hex');

    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  }

  /**
   * Permanently deletes a document object from cloud storage.
   */
  async deleteDocument(doc) {
    if (!doc) return true;

    // 1. Remove from Supabase Storage
    try {
      await supabaseStorageService.deleteEmployeeDocument(doc);
    } catch (_) {}

    // 2. Remove from private cloud storage
    const baseDir = this.getPrivateStorageDir();
    if (doc.cloudStoragePath) {
      const fullPath = path.join(baseDir, doc.cloudStoragePath);
      if (fs.existsSync(fullPath)) {
        try {
          fs.unlinkSync(fullPath);
          console.log(`[CloudStorageService] Deleted private cloud object: ${doc.cloudStoragePath}`);
        } catch (_) {}
      }
    }

    // Remove from Google Drive if present
    if (doc.googleDriveFileId) {
      try {
        await googleDriveService.deleteEmployeeDocument(doc.googleDriveFileId, doc.cloudStoragePath);
      } catch (_) {}
    }

    return true;
  }
}

const cloudStorageService = new CloudStorageService();
module.exports = cloudStorageService;
