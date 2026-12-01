import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { API_BASE_URL, BACKEND_URL } from '../config';
import { formatFileSize, formatDate, getFileTypeBadge } from './AttachmentManager';

export default function EmployeeProfileModal({
  isOpen,
  onClose,
  employee,
  initialTab = 'personal',
  departments = [],
  onEmployeeUpdated,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [documents, setDocuments] = useState([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Department reassignment state
  const [selectedDeptCode, setSelectedDeptCode] = useState('');
  const [savingDept, setSavingDept] = useState(false);

  // Document Upload State
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [docCategory, setDocCategory] = useState('Government ID Proof');
  const [docType, setDocType] = useState('Aadhaar Card');
  const [docDescription, setDocDescription] = useState('');
  const [docVisibility, setDocVisibility] = useState('Shared_With_Employee');
  const [selectedFile, setSelectedFile] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadMsg, setUploadMsg] = useState({ type: '', text: '' });

  // Document Replacement State
  const [replacingDoc, setReplacingDoc] = useState(null);
  const [replacementFile, setReplacementFile] = useState(null);
  const [isReplacing, setIsReplacing] = useState(false);
  const replaceFileInputRef = useRef(null);

  // Document Category Filter inside the tab
  const [docFilterCategory, setDocFilterCategory] = useState('All');

  // Credential & Status Actions
  const [actionMsg, setActionMsg] = useState({ type: '', text: '' });
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [resendingEmail, setResendingEmail] = useState(false);

  const handleResendActivationEmail = async () => {
    if (!employee?.userId && !employee?.id) return;
    const empId = employee.userId || employee.id;
    try {
      setResendingEmail(true);
      setActionMsg({ type: '', text: '' });
      const res = await axios.post(`${API_BASE_URL}/admin/employees/${empId}/resend-activation`);
      setActionMsg({
        type: 'success',
        text: res.data?.message || 'Activation email successfully re-sent via Brevo!',
      });
      if (onEmployeeUpdated) onEmployeeUpdated();
    } catch (err) {
      setActionMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to resend activation email.',
      });
    } finally {
      setResendingEmail(false);
    }
  };

  useEffect(() => {
    if (isOpen && employee) {
      setActiveTab(initialTab || 'personal');
      setSelectedDeptCode(employee.department || 'IT');
      setActionMsg({ type: '', text: '' });
      setUploadMsg({ type: '', text: '' });
      fetchDocuments();
      fetchAuditLogs();
    }
  }, [isOpen, employee, initialTab]);

  const handleUpdateDepartment = async () => {
    if (!selectedDeptCode || (!employee?.userId && !employee?.id)) return;
    const targetEmpId = employee.userId || employee.id;
    try {
      setSavingDept(true);
      setActionMsg({ type: '', text: '' });
      await axios.patch(`${API_BASE_URL}/admin/employees/${targetEmpId}/department`, {
        department: selectedDeptCode,
      });
      setActionMsg({ type: 'success', text: `Employee department updated to ${selectedDeptCode}.` });
      fetchAuditLogs();
      if (onEmployeeUpdated) onEmployeeUpdated();
    } catch (err) {
      setActionMsg({ type: 'error', text: err.response?.data?.error || 'Failed to update department.' });
    } finally {
      setSavingDept(false);
    }
  };

  const fetchDocuments = async () => {
    if (!employee?.userId && !employee?.id) return;
    const empId = employee.userId || employee.id;
    try {
      setLoadingDocs(true);
      const res = await axios.get(`${API_BASE_URL}/admin/employee-documents/${empId}`);
      setDocuments(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Failed to load employee documents:', err);
    } finally {
      setLoadingDocs(false);
    }
  };

  const fetchAuditLogs = async () => {
    if (!employee?.userId && !employee?.id) return;
    const empId = employee.userId || employee.id;
    try {
      setLoadingLogs(true);
      const res = await axios.get(`${API_BASE_URL}/admin/employees/${empId}/audit-logs`);
      setAuditLogs(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Failed to load audit logs:', err);
    } finally {
      setLoadingLogs(false);
    }
  };

  if (!isOpen || !employee) return null;

  const empId = employee.userId || employee.id;
  const empInitials = (employee.name || 'EM').slice(0, 2).toUpperCase();

  // Document type options based on the 5 HRD categories
  const getDocumentTypeOptions = (category) => {
    switch (category) {
      case 'Government ID Proof':
      case 'Government ID Documents':
        return ['Aadhaar Card', 'Passport', 'Driving License', 'Voter ID', 'Other Government ID'];
      case 'PAN Card':
        return ['PAN Card'];
      case 'Offer Letter':
      case 'Employment Documents':
        return [
          'Offer Letter',
          'Appointment Letter',
          'Employment Agreement',
          'Joining Letter',
        ];
      case 'Resume':
        return ['Resume / CV'];
      case 'Other Employee Documents':
      case 'Other Documents':
      default:
        return [
          'Educational Certificates',
          'Experience Letter',
          'Relieving Letter',
          'Address Proof',
          'Other Supporting Documents',
        ];
    }
  };

  const classifyDocBucket = (doc) => {
    const combined = `${doc.category || ''} ${doc.documentType || ''}`.toLowerCase();
    if (combined.includes('pan card') || combined === 'pan' || /\bpan\b/.test(combined)) return 'PAN Card';
    if (combined.includes('offer letter') || combined.includes('appointment') || combined.includes('contract') || combined.includes('joining') || combined.includes('employment')) return 'Offer Letter';
    if (combined.includes('resume') || combined.includes('cv') || combined.includes('curriculum')) return 'Resume';
    if (combined.includes('government') || combined.includes('aadhaar') || combined.includes('passport') || combined.includes('driving') || combined.includes('voter') || combined.includes('id proof')) return 'Government ID Proof';
    return 'Other Employee Documents';
  };

  // Handle Document Upload
  const handleUploadDocument = async (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadMsg({ type: 'error', text: 'Please select a document file to upload.' });
      return;
    }

    try {
      setIsUploading(true);
      setUploadProgress(10);
      setUploadMsg({ type: '', text: '' });

      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('employeeId', empId);
      formData.append('category', docCategory);
      formData.append('documentType', docType);
      formData.append('description', docDescription);
      formData.append('visibility', docVisibility);
      formData.append('uploadedBy', 'Admin');

      await axios.post(`${API_BASE_URL}/admin/employee-documents`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) {
            const pct = Math.round((progressEvent.loaded * 95) / progressEvent.total);
            setUploadProgress(pct);
          }
        },
      });

      setUploadProgress(100);
      setUploadMsg({ type: 'success', text: `Document "${selectedFile.name}" uploaded successfully to Supabase Storage.` });
      setSelectedFile(null);
      setDocDescription('');
      setTimeout(() => {
        setShowUploadModal(false);
        setUploadMsg({ type: '', text: '' });
        setUploadProgress(0);
      }, 1000);

      fetchDocuments();
      fetchAuditLogs();
      if (onEmployeeUpdated) onEmployeeUpdated();
    } catch (err) {
      console.error('Document upload error:', err);
      setUploadMsg({ type: 'error', text: err.response?.data?.error || 'Failed to upload document.' });
      setUploadProgress(0);
    } finally {
      setIsUploading(false);
    }
  };

  const handlePreviewDocument = async (doc) => {
    const fileId = doc.id || doc.documentId;
    try {
      const res = await axios.get(`${API_BASE_URL}/admin/employee-documents/${fileId}/signed-url`);
      if (res.data?.signedUrl) {
        window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
        return;
      }
    } catch (_) {}
    window.open(`${API_BASE_URL}/admin/employee-documents/file/${fileId}`, '_blank');
  };

  const handleDownloadDocument = async (doc) => {
    const fileId = doc.id || doc.documentId;
    try {
      const res = await axios.get(`${API_BASE_URL}/admin/employee-documents/${fileId}/signed-url`);
      if (res.data?.signedUrl) {
        const link = document.createElement('a');
        link.href = res.data.signedUrl;
        link.download = doc.originalFileName || doc.documentName || 'document';
        link.target = '_blank';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        return;
      }
    } catch (_) {}
    window.open(`${API_BASE_URL}/admin/employee-documents/file/${fileId}?download=true`, '_blank');
  };

  // Handle Document Replacement
  const handleTriggerReplace = (doc) => {
    setReplacingDoc(doc);
    setReplacementFile(null);
    if (replaceFileInputRef.current) {
      replaceFileInputRef.current.value = '';
      replaceFileInputRef.current.click();
    }
  };

  const handleReplacementFileSelected = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || !replacingDoc) return;

    if (!window.confirm(`Replace existing document "${replacingDoc.originalFileName || replacingDoc.documentName}" with new file "${file.name}"?`)) {
      setReplacingDoc(null);
      return;
    }

    try {
      setIsReplacing(true);
      setActionMsg({ type: '', text: '' });

      const formData = new FormData();
      formData.append('file', file);

      const docId = replacingDoc.id || replacingDoc.documentId;
      await axios.post(`${API_BASE_URL}/admin/employee-documents/${docId}/replace`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      setActionMsg({ type: 'success', text: `Document replaced with "${file.name}".` });
      setReplacingDoc(null);
      fetchDocuments();
      fetchAuditLogs();
      if (onEmployeeUpdated) onEmployeeUpdated();
    } catch (err) {
      console.error('Failed to replace document:', err);
      setActionMsg({ type: 'error', text: err.response?.data?.error || 'Failed to replace document.' });
    } finally {
      setIsReplacing(false);
    }
  };

  // Toggle Visibility
  const handleToggleVisibility = async (doc) => {
    const newVisibility = doc.visibility === 'Admin_Only' ? 'Shared_With_Employee' : 'Admin_Only';
    try {
      await axios.patch(`${API_BASE_URL}/admin/employee-documents/${doc.id || doc.documentId}/visibility`, {
        visibility: newVisibility,
      });
      fetchDocuments();
      fetchAuditLogs();
    } catch (err) {
      console.error('Failed to change document visibility:', err);
      alert('Failed to update document visibility.');
    }
  };

  // Delete Document
  const handleDeleteDocument = async (doc) => {
    if (!window.confirm(`Are you sure you want to delete "${doc.originalFileName || doc.documentName}"?`)) {
      return;
    }
    try {
      await axios.delete(`${API_BASE_URL}/admin/employee-documents/${doc.id || doc.documentId}`);
      fetchDocuments();
      fetchAuditLogs();
      if (onEmployeeUpdated) onEmployeeUpdated();
    } catch (err) {
      console.error('Failed to delete document:', err);
      alert('Failed to delete document.');
    }
  };

  // Toggle Account Status
  const handleToggleStatus = async () => {
    const currentStatus = employee.accountStatus || 'Active';
    const newStatus = currentStatus === 'Active' ? 'Deactivated' : 'Active';
    if (!window.confirm(`Are you sure you want to change account status to ${newStatus}?`)) return;

    try {
      setStatusUpdating(true);
      setActionMsg({ type: '', text: '' });
      await axios.patch(`${API_BASE_URL}/admin/employees/${empId}/status`, { status: newStatus });
      setActionMsg({ type: 'success', text: `Account status updated to ${newStatus}.` });
      if (onEmployeeUpdated) onEmployeeUpdated();
      fetchAuditLogs();
    } catch (err) {
      console.error('Failed to toggle status:', err);
      setActionMsg({ type: 'error', text: err.response?.data?.error || 'Failed to update account status.' });
    } finally {
      setStatusUpdating(false);
    }
  };

  const filteredDocs = documents.filter((doc) => {
    if (docFilterCategory === 'All') return true;
    return classifyDocBucket(doc) === docFilterCategory || doc.category === docFilterCategory;
  });

  const categoryCounts = {
    All: documents.length,
    'Government ID Proof': documents.filter((d) => classifyDocBucket(d) === 'Government ID Proof').length,
    'PAN Card': documents.filter((d) => classifyDocBucket(d) === 'PAN Card').length,
    'Offer Letter': documents.filter((d) => classifyDocBucket(d) === 'Offer Letter').length,
    'Resume': documents.filter((d) => classifyDocBucket(d) === 'Resume').length,
    'Other Employee Documents': documents.filter((d) => classifyDocBucket(d) === 'Other Employee Documents').length,
  };

  const employeeCode = employee.employeeCode || `EMP-${empId}`;

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div className="emp-profile-modal-card" onClick={(e) => e.stopPropagation()}>
        {/* Hidden File Input for Document Replacement */}
        <input
          type="file"
          ref={replaceFileInputRef}
          style={{ display: 'none' }}
          accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx"
          onChange={handleReplacementFileSelected}
        />

        {/* 1. COMPACT & CLEAN HEADER (NO DECORATIVE ICONS) */}
        <div className="emp-profile-header">
          <div className="emp-header-left">
            <div className="emp-avatar-large">{empInitials}</div>
            <div className="emp-header-titles">
              <div className="emp-name-badge-row">
                <h2 className="emp-header-name">{employee.name}</h2>
                <span className={`emp-status-badge ${(employee.accountStatus || 'Active').toLowerCase()}`}>
                  {employee.accountStatus || 'Active'}
                </span>
                <span className={`dept-badge ${(employee.department || 'IT').toLowerCase()}`}>
                  {employee.department || 'IT'}
                </span>
              </div>
              <div className="emp-header-meta">
                <span className="emp-role-tag">{employeeCode}</span>
                <span className="meta-sep">•</span>
                <span className="emp-role-tag">{employee.position || 'Team Specialist'}</span>
                <span className="meta-sep">•</span>
                <span className="emp-contact-item" title={employee.email}>
                  <span className="contact-label">Official:</span>
                  <span className="contact-val">{employee.email}</span>
                </span>
                <span className="meta-sep">•</span>
                <span className="emp-contact-item" title={employee.personalEmail || employee.email}>
                  <span className="contact-label">Personal:</span>
                  <span className="contact-val highlight-personal">{employee.personalEmail || employee.email}</span>
                </span>
              </div>
            </div>
          </div>
          <button className="btn-close-profile" onClick={onClose} title="Close Profile Modal" aria-label="Close">
            Close
          </button>
        </div>

        {/* 2. TAB NAVIGATION (CLEAN TEXT-ONLY LABELS) */}
        <div className="emp-profile-tabs">
          {[
            { id: 'personal', label: 'Personal Information' },
            { id: 'employment', label: 'Employment Details' },
            { id: 'account', label: 'Account & Credentials' },
            { id: 'documents', label: 'Documents', count: documents.length },
            { id: 'audit', label: 'Activity History', count: auditLogs.length },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`emp-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span className="emp-tab-label">{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span className={`emp-tab-count-pill ${activeTab === tab.id ? 'active' : ''}`}>
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* 3. CONTENT CONTAINER (CONTENT-AWARE COMPACT HEIGHT) */}
        <div className="emp-profile-body">
          {/* Action Alert Banner */}
          {actionMsg.text && (
            <div className={`emp-profile-alert settings-alert ${actionMsg.type}`}>
              {actionMsg.text}
            </div>
          )}

          {/* TAB 1: PERSONAL INFORMATION */}
          {activeTab === 'personal' && (
            <div className="emp-tab-pane">
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Full Legal Name</span>
                  <div className="emp-info-card-value">{employee.name}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Personal Email Address</span>
                  <div className="emp-info-card-value text-accent-bold">
                    {employee.personalEmail || employee.email}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Phone / Contact Number</span>
                  <div className="emp-info-card-value">
                    {employee.contactNumber || '— Not provided —'}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Date of Joining</span>
                  <div className="emp-info-card-value">
                    {formatDate(employee.joiningDate) || '—'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: EMPLOYMENT INFORMATION */}
          {activeTab === 'employment' && (
            <div className="emp-tab-pane">
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Employee ID</span>
                  <div className="emp-info-card-value" style={{ fontFamily: 'monospace', fontWeight: '700' }}>{employeeCode}</div>
                  <span className="emp-info-card-helper">Supabase Storage Folder: {employeeCode}/</span>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Enterprise Official Email</span>
                  <div className="emp-info-card-value">{employee.email}</div>
                  <span className="emp-info-card-helper">Primary organization identity</span>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Assigned Department</span>
                  <div className="emp-info-card-value" style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <select
                      className="formal-select"
                      value={selectedDeptCode}
                      onChange={(e) => setSelectedDeptCode(e.target.value)}
                      style={{ minWidth: '150px', padding: '6px 10px', fontSize: '13px' }}
                    >
                      {(departments.length > 0
                        ? departments
                        : [
                            { code: 'IT', name: 'Information Technology' },
                            { code: 'HRD', name: 'Human Resource Development' },
                            { code: 'Marketing', name: 'Marketing & Growth' },
                          ]
                      ).map((d) => (
                        <option key={d.id || d.code} value={d.code}>
                          {d.name} ({d.code})
                        </option>
                      ))}
                    </select>
                    {selectedDeptCode !== (employee.department || 'IT') && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={handleUpdateDepartment}
                        disabled={savingDept}
                        style={{ padding: '6px 12px', fontSize: '12px', width: 'auto' }}
                      >
                        {savingDept ? 'Saving...' : 'Save Dept'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Designation / Role</span>
                  <div className="emp-info-card-value">{employee.position || 'Team Specialist'}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Date of Joining</span>
                  <div className="emp-info-card-value">{formatDate(employee.joiningDate) || '—'}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Task Allocation & Progress</span>
                  <div className="emp-info-card-value">
                    {employee.totalAssigned > 0 ? (
                      <div className="emp-task-progress-wrap">
                        <span>{employee.completedCount} / {employee.totalAssigned} Tasks ({employee.progressPercent}%)</span>
                        <div className="mini-progress-bar">
                          <div className="mini-progress-fill" style={{ width: `${employee.progressPercent || 0}%` }} />
                        </div>
                      </div>
                    ) : (
                      <span className="text-muted">Ready for Assignment (0 tasks assigned)</span>
                    )}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Resume / Curriculum Vitae</span>
                  <div className="emp-info-card-value">
                    {employee.resume ? (
                      <a
                        href={employee.resume.startsWith('/') ? `${BACKEND_URL}${employee.resume}` : employee.resume}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="emp-resume-link-btn"
                      >
                        View Uploaded Resume
                      </a>
                    ) : (
                      <span className="text-muted">No resume uploaded</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: ACCOUNT & CREDENTIALS */}
          {activeTab === 'account' && (
            <div className="emp-tab-pane">
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">System Username / ID</span>
                  <div className="emp-info-card-value font-mono">@{employee.username || (employee.name || '').toLowerCase().replace(/\s+/g, '')}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Account Status</span>
                  <div className="emp-info-card-value">
                    <span className={`emp-status-badge ${(employee.accountStatus || 'Active').toLowerCase()}`}>
                      {employee.accountStatus || 'Active'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Account Activation & Brevo Email Status Card */}
              <div className="account-actions-card" style={{ marginBottom: '20px' }}>
                <div className="account-actions-header">
                  <div>
                    <h4>Account Activation & Brevo Email Delivery</h4>
                    <p>Track transactional onboarding email status and send updated activation links.</p>
                  </div>
                </div>

                <div style={{ padding: '16px 20px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '6px', margin: '14px 0' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', fontSize: '13px' }}>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Recipient Personal Email:</span>
                      <span style={{ color: '#0F172A', fontWeight: '600' }}>{employee.personalEmail || employee.email}</span>
                    </div>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Email Delivery Status:</span>
                      <span className={`email-delivery-badge ${(employee.onboardingEmailStatus || 'Not Sent').toLowerCase()}`}>
                        {employee.onboardingEmailStatus || 'Not Sent'}
                      </span>
                    </div>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Delivery Provider:</span>
                      <span style={{ color: '#0F172A' }}>Brevo Transactional Email</span>
                    </div>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Last Dispatched:</span>
                      <span style={{ color: '#0F172A' }}>
                        {employee.onboardingEmailSentAt
                          ? new Date(employee.onboardingEmailSentAt).toLocaleString()
                          : 'Pending send'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="account-actions-buttons">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={handleResendActivationEmail}
                    disabled={resendingEmail}
                    style={{ padding: '8px 18px', fontSize: '13px', width: 'auto' }}
                  >
                    {resendingEmail ? 'Sending Activation Mail...' : 'Resend Activation Email'}
                  </button>
                </div>
              </div>

              {/* Action Controls Card (Clean Minimal Layout) */}
              <div className="account-actions-card">
                <div className="account-actions-header">
                  <div>
                    <h4>Account Access Management</h4>
                    <p>Modify employee system login access.</p>
                  </div>
                </div>
                
                <div className="account-actions-buttons">
                  <button
                    type="button"
                    className={`btn-toggle-account ${employee.accountStatus === 'Deactivated' ? 'btn-activate' : 'btn-deactivate'}`}
                    onClick={handleToggleStatus}
                    disabled={statusUpdating}
                  >
                    {statusUpdating
                      ? 'Updating...'
                      : employee.accountStatus === 'Deactivated'
                      ? 'Reactivate Account'
                      : 'Deactivate Account'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: EMPLOYEE DOCUMENTS */}
          {activeTab === 'documents' && (
            <div className="emp-tab-pane">
              <div className="docs-tab-header">
                <div className="docs-category-filter-pills">
                  {[
                    'All',
                    'Government ID Proof',
                    'PAN Card',
                    'Offer Letter',
                    'Resume',
                    'Other Employee Documents',
                  ].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`doc-cat-pill ${docFilterCategory === cat ? 'active' : ''}`}
                      onClick={() => setDocFilterCategory(cat)}
                    >
                      <span>{cat === 'All' ? 'All Documents' : cat}</span>
                      <span className="pill-count">({categoryCounts[cat] || 0})</span>
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  className="btn-upload-doc-modal"
                  onClick={() => setShowUploadModal(true)}
                >
                  + Upload Document
                </button>
              </div>

              {/* Documents View */}
              {loadingDocs ? (
                <div className="docs-loading-state">
                  <div className="loader-sm" />
                  <span>Loading cloud documents...</span>
                </div>
              ) : filteredDocs.length === 0 ? (
                <div className="docs-empty-state">
                  <h4>No documents uploaded in this category</h4>
                  <p>Store encrypted identification, employment contracts, and credentials in secure cloud storage.</p>
                  <button
                    type="button"
                    className="btn-upload-doc-modal"
                    onClick={() => setShowUploadModal(true)}
                  >
                    + Upload First Document
                  </button>
                </div>
              ) : (
                <div className="docs-list-grid">
                  {filteredDocs.map((doc) => {
                    const badge = getFileTypeBadge(doc.fileType, doc.originalFileName);
                    const isShared = doc.visibility === 'Shared_With_Employee';
                    const fileId = doc.id || doc.documentId;
                    const previewUrl = `${API_BASE_URL}/admin/employee-documents/file/${fileId}`;
                    const downloadUrl = `${API_BASE_URL}/admin/employee-documents/file/${fileId}?download=true`;

                    return (
                      <div key={fileId} className="employee-doc-card">
                        <div>
                          <div className="doc-card-top">
                            <span
                              className="doc-type-icon-pill"
                              style={{
                                backgroundColor: badge.color ? `${badge.color}15` : '#F1F5F9',
                                color: badge.color || '#475569',
                              }}
                            >
                              {badge.text}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontSize: '11px', color: '#059669', background: '#ECFDF5', padding: '2px 6px', borderRadius: '4px', fontWeight: '600' }}>
                                Supabase
                              </span>
                              <span className={`doc-visibility-tag ${isShared ? 'shared' : 'private'}`}>
                                {isShared ? 'Shared' : 'Admin Only'}
                              </span>
                            </div>
                          </div>

                          <div className="doc-card-body">
                            <h4 className="doc-name" title={doc.originalFileName || doc.documentName}>
                              {doc.originalFileName || doc.documentName}
                            </h4>
                            <div className="doc-tags-row">
                              <span className="doc-subtype-tag">{doc.documentType || 'Document'}</span>
                              <span className="doc-category-tag">{doc.category}</span>
                            </div>
                            {doc.description && <p className="doc-desc">{doc.description}</p>}

                            <div className="doc-meta-row">
                              <span>{formatFileSize(doc.fileSize)}</span>
                              <span>•</span>
                              <span>{formatDate(doc.uploadedDate)}</span>
                            </div>
                          </div>
                        </div>

                        <div className="doc-card-actions">
                          <button
                            type="button"
                            onClick={() => handlePreviewDocument(doc)}
                            className="btn-doc-preview"
                            title="Preview Document with Signed URL"
                          >
                            Preview
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDownloadDocument(doc)}
                            className="btn-doc-download"
                            title="Download Document with Signed URL"
                          >
                            Download
                          </button>

                          <button
                            type="button"
                            className="btn-doc-replace"
                            onClick={() => handleTriggerReplace(doc)}
                            disabled={isReplacing}
                            title="Replace with updated file"
                          >
                            Replace
                          </button>

                          <button
                            type="button"
                            className="btn-doc-toggle-vis"
                            onClick={() => handleToggleVisibility(doc)}
                            title={isShared ? 'Make private to Admin only' : 'Share with Employee'}
                          >
                            {isShared ? 'Make Private' : 'Share'}
                          </button>

                          <button
                            type="button"
                            className="btn-doc-delete"
                            onClick={() => handleDeleteDocument(doc)}
                            title="Delete Document"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 5: ACTIVITY & AUDIT HISTORY */}
          {activeTab === 'audit' && (
            <div className="emp-tab-pane">
              <div className="audit-timeline-container">
                {loadingLogs ? (
                  <div className="docs-loading-state">
                    <div className="loader-sm" />
                    <span>Loading audit records...</span>
                  </div>
                ) : auditLogs.length === 0 ? (
                  <div className="docs-empty-state">
                    <h4>No activity logs recorded</h4>
                    <p>Security and audit actions will appear here in chronological order.</p>
                  </div>
                ) : (
                  <div className="audit-timeline">
                    {auditLogs.map((log) => (
                      <div key={log.id || log.logId} className="audit-item">
                        <div className="audit-marker" />
                        <div className="audit-content">
                          <div className="audit-title-row">
                            <span className={`audit-action-badge ${String(log.action).toLowerCase()}`}>
                              {log.action}
                            </span>
                            <span className="audit-time">
                              {new Date(log.timestamp).toLocaleString()}
                            </span>
                          </div>
                          <p className="audit-details">{log.details}</p>
                          <div className="audit-performer">
                            By: <strong>{log.performedBy}</strong> ({log.performedRole}) • IP: {log.ipAddress}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* UPLOAD DOCUMENT SUB-MODAL */}
        {showUploadModal && (
          <div className="submodal-overlay" onClick={() => setShowUploadModal(false)}>
            <div className="submodal-card" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <h3>Upload Employee Document</h3>
                  <p>Store encrypted document in cloud storage for {employee.name}</p>
                </div>
                <button className="btn-close" onClick={() => setShowUploadModal(false)}>✕</button>
              </div>

              {uploadMsg.text && (
                <div className={`settings-alert ${uploadMsg.type}`}>
                  {uploadMsg.text}
                </div>
              )}

              <form onSubmit={handleUploadDocument} className="settings-form">
                <div className="form-group">
                  <label>Document Category <span className="required-star">*</span></label>
                  <select
                    value={docCategory}
                    onChange={(e) => {
                      const newCat = e.target.value;
                      setDocCategory(newCat);
                      setDocType(getDocumentTypeOptions(newCat)[0]);
                    }}
                    className="formal-select"
                    required
                  >
                    <option value="Government ID Proof">Government ID Proof</option>
                    <option value="PAN Card">PAN Card</option>
                    <option value="Offer Letter">Offer Letter</option>
                    <option value="Resume">Resume</option>
                    <option value="Other Employee Documents">Other Employee Documents</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Document Type <span className="required-star">*</span></label>
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value)}
                    className="formal-select"
                    required
                  >
                    {getDocumentTypeOptions(docCategory).map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label>Access Visibility <span className="required-star">*</span></label>
                  <select
                    value={docVisibility}
                    onChange={(e) => setDocVisibility(e.target.value)}
                    className="formal-select"
                    required
                  >
                    <option value="Shared_With_Employee">Shared with Employee (Visible & Downloadable in User Dashboard)</option>
                    <option value="Admin_Only">Admin Only (Private / Confidential to HR & Management)</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Description / Notes (Optional)</label>
                  <input
                    type="text"
                    value={docDescription}
                    onChange={(e) => setDocDescription(e.target.value)}
                    placeholder="e.g. Verified Aadhaar card copy, valid through 2030"
                  />
                </div>

                <div className="form-group">
                  <label>Select Document File <span className="required-star">*</span></label>
                  <input
                    type="file"
                    required
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx"
                    onChange={(e) => setSelectedFile(e.target.files[0])}
                    className="doc-file-input"
                  />
                  <small style={{ color: '#64748B', display: 'block', marginTop: '4px' }}>
                    Supported formats: PDF, JPG, JPEG, PNG, DOC, DOCX, XLS, XLSX (Max 10MB)
                  </small>
                </div>

                {isUploading && uploadProgress > 0 && (
                  <div style={{ marginTop: '12px', marginBottom: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#64748B', marginBottom: '4px' }}>
                      <span>Uploading to Supabase Storage...</span>
                      <span style={{ fontWeight: '600', color: '#F87524' }}>{uploadProgress}%</span>
                    </div>
                    <div style={{ width: '100%', height: '6px', background: '#E2E8F0', borderRadius: '3px', overflow: 'hidden' }}>
                      <div style={{ width: `${uploadProgress}%`, height: '100%', background: '#F87524', transition: 'width 0.2s ease' }} />
                    </div>
                  </div>
                )}

                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn-cancel"
                    onClick={() => setShowUploadModal(false)}
                    disabled={isUploading}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn-save"
                    disabled={isUploading || !selectedFile}
                  >
                    {isUploading ? 'Uploading to Cloud...' : 'Upload & Save Document'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
