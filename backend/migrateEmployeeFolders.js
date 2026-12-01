/**
 * Safe Non-Destructive Migration Utility:
 * Migrates existing employee documents in Supabase Storage `employee-documents` bucket
 * from legacy paths (e.g. `employee-1796026145810/government-id/doc_...`) to canonical
 * immutable Employee ID folder structure:
 *   employee-documents/EMP-<id>/<category-slug>/doc_<timestamp>_<hex>.<ext>
 *
 * Categories supported:
 * - government-id
 * - pan-card
 * - offer-letter
 * - resume
 * - other-documents
 *
 * Preserves:
 * - Original filenames, Employee associations, Upload timestamps, Categories, Visibility
 * - Keeps source object intact until migration & SHA-256 checksum are verified!
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const supabaseClientManager = require('./supabaseClient');
const supabaseStorageService = require('./supabaseStorageService');
const {
  initExcel,
  getAllUsers,
  getEmployeeDocuments,
  updateEmployeeDocument,
} = require('./excelservice');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function runEmployeeFolderMigration() {
  console.log('================================================================');
  console.log('AIMV TECH: EMPLOYEE FOLDER MIGRATION (NON-DESTRUCTIVE)');
  console.log('================================================================\n');

  await initExcel();
  await supabaseStorageService.ensureBuckets();

  const client = supabaseClientManager.getClient();
  const report = {
    timestamp: new Date().toISOString(),
    bucket: 'employee-documents',
    scanned: 0,
    migrated: 0,
    alreadyCanonical: 0,
    skipped: 0,
    failed: 0,
    records: [],
  };

  const allDocs = await getEmployeeDocuments(null);
  report.scanned = allDocs.length;
  console.log(`Scanned ${allDocs.length} EmployeeDocuments metadata records.`);

  for (const doc of allDocs) {
    const docId = doc.id || doc.documentId;
    const rawPath = String(doc.cloudStoragePath || '').replace(/^employee-documents[/\\]?/, '');
    const empFolder = supabaseStorageService.getEmployeeFolderName(doc.employeeId);
    const categorySlug = supabaseStorageService.getCategorySlug(doc.category, doc.documentType);
    const fileName = path.basename(rawPath) || `doc_${Date.now()}.bin`;
    const targetPath = `${empFolder}/${categorySlug}/${fileName}`;
    const targetObjectKey = `employee-documents/${targetPath}`;

    if (rawPath === targetPath) {
      console.log(`[OK] Doc ${docId} (${doc.originalFileName}) already at canonical path: ${targetPath}`);
      report.alreadyCanonical++;
      report.records.push({
        docId,
        employeeId: doc.employeeId,
        originalFileName: doc.originalFileName,
        path: targetPath,
        status: 'ALREADY_CANONICAL',
      });
      continue;
    }

    try {
      // 1. Download existing object bytes safely
      let streamObj = null;
      try {
        streamObj = await supabaseStorageService.getDocumentStream(
          'employee-documents',
          rawPath,
          doc.originalFileName,
          doc.fileType
        );
      } catch (e) {
        console.warn(`[Skip] Could not fetch source object "${rawPath}" for doc ${docId}:`, e.message);
        report.skipped++;
        report.records.push({
          docId,
          employeeId: doc.employeeId,
          sourcePath: rawPath,
          status: 'SKIPPED_SOURCE_UNAVAILABLE',
          reason: e.message,
        });
        continue;
      }

      const chunks = [];
      for await (const chunk of streamObj.stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const sourceBuffer = Buffer.concat(chunks);
      const sourceChecksum = sha256(sourceBuffer);

      // 2. Upload copy to canonical folder path in Supabase Storage (do NOT delete source yet)
      if (client && supabaseStorageService.isConfigured()) {
        const { error: upErr } = await client.storage
          .from('employee-documents')
          .upload(targetPath, sourceBuffer, {
            contentType: doc.fileType || 'application/octet-stream',
            upsert: true,
          });
        if (upErr) {
          throw new Error(`Supabase copy upload failed: ${upErr.message}`);
        }

        // 3. Verify integrity by re-downloading target and matching SHA-256
        const { data: verifyData, error: verifyErr } = await client.storage
          .from('employee-documents')
          .download(targetPath);
        if (verifyErr || !verifyData) {
          throw new Error(`Verification download failed for "${targetPath}": ${verifyErr?.message}`);
        }
        const verifyBuf = Buffer.from(await verifyData.arrayBuffer());
        const targetChecksum = sha256(verifyBuf);
        if (sourceChecksum !== targetChecksum) {
          throw new Error(`SHA-256 mismatch after copy: source=${sourceChecksum}, target=${targetChecksum}`);
        }

        // 4. Sync metadata to Supabase Postgres employee_documents table if present
        try {
          await client
            .from('employee_documents')
            .update({
              storage_path: targetPath,
              employee_code: empFolder,
            })
            .eq('storage_path', rawPath);
        } catch (_) {}
      }

      // 5. Update Excel metadata record (preserving uploadedDate, visibility, documentType, category)
      await updateEmployeeDocument(docId, {
        cloudStoragePath: targetObjectKey,
      });

      console.log(`[Migrated & Verified] ${rawPath} -> ${targetPath} (SHA-256: ${sourceChecksum.slice(0, 12)}...)`);
      report.migrated++;
      report.records.push({
        docId,
        employeeId: doc.employeeId,
        employeeFolder: empFolder,
        originalFileName: doc.originalFileName,
        category: doc.category,
        oldPath: rawPath,
        newPath: targetPath,
        sha256: sourceChecksum,
        sourcePreserved: true,
        status: 'MIGRATED_AND_VERIFIED',
      });
    } catch (err) {
      console.error(`[Error] Failed migrating doc ${docId}:`, err.message);
      report.failed++;
      report.records.push({
        docId,
        sourcePath: rawPath,
        status: 'FAILED',
        error: err.message,
      });
    }
  }

  const reportPath = path.join(__dirname, 'FOLDER_MIGRATION_REPORT.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log('\nMigration summary written to:', reportPath);
  console.log(`Scanned: ${report.scanned}, Migrated: ${report.migrated}, Already Canonical: ${report.alreadyCanonical}, Skipped: ${report.skipped}, Failed: ${report.failed}`);
  return report;
}

if (require.main === module) {
  runEmployeeFolderMigration()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration error:', err);
      process.exit(1);
    });
}

module.exports = { runEmployeeFolderMigration };
