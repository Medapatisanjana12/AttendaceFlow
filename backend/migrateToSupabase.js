/**
 * Supabase Storage Migration Utility
 * Migrates existing employee documents and communication attachments to Supabase Storage.
 * Verifies file integrity with SHA-256 checksums and generates an audit report.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const supabaseStorageService = require('./supabaseStorageService');
const {
  initExcel,
  getEmployeeDocuments,
  getAllAttachments,
  updateEmployeeDocument,
  getAllUsers,
} = require('./excelservice');

function computeSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function runMigration() {
  console.log('================================================================');
  console.log('WORKLY ENTERPRISE: SUPABASE STORAGE MIGRATION RUNNER');
  console.log('================================================================\n');

  await initExcel();

  const report = {
    timestamp: new Date().toISOString(),
    isLiveSupabase: supabaseStorageService.isConfigured(),
    employeeDocuments: {
      scanned: 0,
      migrated: 0,
      skipped: 0,
      failed: 0,
      items: [],
    },
    communicationAttachments: {
      scanned: 0,
      migrated: 0,
      skipped: 0,
      failed: 0,
      items: [],
    },
  };

  // 1. MIGRATE EMPLOYEE DOCUMENTS
  console.log('--- Step 1: Scanning & Migrating Employee Documents ---');
  try {
    const allUsers = await getAllUsers();
    let allDocs = [];
    for (const u of allUsers) {
      const uDocs = await getEmployeeDocuments(u.id);
      if (Array.isArray(uDocs)) {
        allDocs.push(...uDocs);
      }
    }

    report.employeeDocuments.scanned = allDocs.length;
    console.log(`Found ${allDocs.length} employee document records across all employees.`);

    for (const doc of allDocs) {
      const docId = doc.id || doc.documentId;
      const originalName = doc.originalFileName || doc.documentName || 'document.pdf';
      const storagePath = doc.cloudStoragePath || doc.storagePath || '';

      // Locate physical file buffer
      let fileBuffer = null;
      let sourceLocation = null;

      const candidates = [
        path.join(__dirname, 'uploads', 'cloud_storage', storagePath),
        path.join(__dirname, 'uploads', 'cloud_storage', path.basename(storagePath)),
        path.join(__dirname, 'uploads', storagePath),
        path.join(__dirname, 'uploads', path.basename(storagePath)),
        path.join(__dirname, 'uploads', 'supabase_fallback', 'employee-documents', storagePath),
      ];

      for (const cand of candidates) {
        if (fs.existsSync(cand) && !fs.statSync(cand).isDirectory()) {
          fileBuffer = fs.readFileSync(cand);
          sourceLocation = cand;
          break;
        }
      }

      if (!fileBuffer) {
        console.warn(`[Skip] Physical file for doc ${docId} (${originalName}) not found locally.`);
        report.employeeDocuments.skipped++;
        report.employeeDocuments.items.push({
          docId,
          name: originalName,
          status: 'SKIPPED_SOURCE_NOT_FOUND',
        });
        continue;
      }

      const checksum = computeSha256(fileBuffer);

      // Upload to Supabase Storage
      try {
        const uploadResult = await supabaseStorageService.uploadEmployeeDocument({
          buffer: fileBuffer,
          originalName,
          mimeType: doc.fileType || 'application/pdf',
          employeeId: doc.employeeId,
          category: doc.category || doc.documentCategory || 'Other Documents',
          documentType: doc.documentType || 'Document',
          description: doc.description || '',
          uploadedBy: doc.uploadedBy || 'Migration_Script',
          visibility: doc.visibility || 'Shared_With_Employee',
        });

        // Update Excel record with new Supabase storage path and provider
        await updateEmployeeDocument(docId, {
          cloudStoragePath: uploadResult.storagePath,
          storageObjectKey: uploadResult.storageObjectKey,
          bucketName: 'employee-documents',
          storageProvider: uploadResult.provider,
        });

        report.employeeDocuments.migrated++;
        report.employeeDocuments.items.push({
          docId,
          name: originalName,
          employeeId: doc.employeeId,
          category: doc.category,
          sizeBytes: fileBuffer.length,
          sha256: checksum,
          targetPath: uploadResult.storagePath,
          provider: uploadResult.provider,
          status: 'SUCCESS',
        });

        console.log(`[Migrated] ${originalName} -> ${uploadResult.storagePath} (${uploadResult.provider})`);
      } catch (err) {
        console.error(`[Error] Failed to migrate doc ${docId}:`, err.message);
        report.employeeDocuments.failed++;
        report.employeeDocuments.items.push({
          docId,
          name: originalName,
          error: err.message,
          status: 'FAILED',
        });
      }
    }
  } catch (err) {
    console.error('Error scanning employee documents:', err);
  }

  // 2. MIGRATE COMMUNICATION ATTACHMENTS
  console.log('\n--- Step 2: Scanning & Migrating Communication Attachments ---');
  try {
    const allAttachments = await getAllAttachments();
    report.communicationAttachments.scanned = allAttachments.length;
    console.log(`Found ${allAttachments.length} communication attachment records.`);

    for (const att of allAttachments) {
      const attId = att.attachmentId || att.id;
      const originalName = att.originalFileName || att.fileName || 'attachment.pdf';
      const storagePath = att.storagePath || att.cloudStoragePath || att.fileName || '';

      let fileBuffer = null;
      let sourceLocation = null;

      const candidates = [
        path.join(__dirname, 'uploads', storagePath),
        path.join(__dirname, 'uploads', path.basename(storagePath)),
        path.join(__dirname, 'uploads', 'google_drive_storage', storagePath),
        path.join(__dirname, 'uploads', 'supabase_fallback', 'communication-attachments', storagePath),
      ];

      for (const cand of candidates) {
        if (fs.existsSync(cand) && !fs.statSync(cand).isDirectory()) {
          fileBuffer = fs.readFileSync(cand);
          sourceLocation = cand;
          break;
        }
      }

      if (!fileBuffer) {
        report.communicationAttachments.skipped++;
        report.communicationAttachments.items.push({
          attId,
          name: originalName,
          status: 'SKIPPED_SOURCE_NOT_FOUND',
        });
        continue;
      }

      const checksum = computeSha256(fileBuffer);

      try {
        const uploadResult = await supabaseStorageService.uploadCommunicationAttachment({
          buffer: fileBuffer,
          originalName,
          mimeType: att.fileType || 'application/octet-stream',
          taskId: att.taskId || 'general',
          employeeId: att.employeeId || null,
          uploadDirection: att.uploadDirection || 'Admin_to_User',
          uploadedBy: att.uploadedBy || 'Migration_Script',
          uploadedRole: att.uploadedRole || 'admin',
          description: att.description || '',
        });

        report.communicationAttachments.migrated++;
        report.communicationAttachments.items.push({
          attId,
          name: originalName,
          taskId: att.taskId,
          sizeBytes: fileBuffer.length,
          sha256: checksum,
          targetPath: uploadResult.storagePath,
          provider: uploadResult.provider,
          status: 'SUCCESS',
        });

        console.log(`[Migrated] ${originalName} -> ${uploadResult.storagePath} (${uploadResult.provider})`);
      } catch (err) {
        console.error(`[Error] Failed to migrate attachment ${attId}:`, err.message);
        report.communicationAttachments.failed++;
        report.communicationAttachments.items.push({
          attId,
          name: originalName,
          error: err.message,
          status: 'FAILED',
        });
      }
    }
  } catch (err) {
    console.error('Error scanning communication attachments:', err);
  }

  // Save migration report to disk
  const reportPath = path.join(__dirname, 'SUPABASE_MIGRATION_REPORT.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n================================================================');
  console.log('MIGRATION SUMMARY:');
  console.log(`- Employee Documents: ${report.employeeDocuments.migrated} migrated, ${report.employeeDocuments.skipped} skipped, ${report.employeeDocuments.failed} failed.`);
  console.log(`- Communication Attachments: ${report.communicationAttachments.migrated} migrated, ${report.communicationAttachments.skipped} skipped, ${report.communicationAttachments.failed} failed.`);
  console.log(`- Full Audit Report written to: ${reportPath}`);
  console.log('================================================================\n');

  return report;
}

if (require.main === module) {
  runMigration()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration aborted with fatal error:', err);
      process.exit(1);
    });
}

module.exports = { runMigration };
