import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { API_BASE_URL, BACKEND_URL } from '../config';
import { formatFileSize, formatDate, getFileTypeBadge } from './AttachmentManager';
import HrdCategoryFormFields, {
  createEmptyInternDetails,
  createEmptyCompany,
  createDefaultReferences,
} from './HrdCategoryFormFields';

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
  const [assignedTasks, setAssignedTasks] = useState([]);
  const [attendanceRecords, setAttendanceRecords] = useState([]);
  const [attendanceVerifications, setAttendanceVerifications] = useState([]);
  const [categoryProfile, setCategoryProfile] = useState(null);
  const [loadingProfileSummary, setLoadingProfileSummary] = useState(false);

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

  // Admin Edit Profile State (unlocks full employee details after login approval)
  const [empOverride, setEmpOverride] = useState(null);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [mobileTabDrawerOpen, setMobileTabDrawerOpen] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [editCategory, setEditCategory] = useState('EXPERIENCED');
  const [editEmployeeDetails, setEditEmployeeDetails] = useState({});
  const [editPersonalDetails, setEditPersonalDetails] = useState({});
  const [editInternDetails, setEditInternDetails] = useState(createEmptyInternDetails('IT'));
  const [editPrevCompanies, setEditPrevCompanies] = useState([createEmptyCompany()]);
  const [editReferences, setEditReferences] = useState(createDefaultReferences());

  useEffect(() => {
    if (isOpen && employee) {
      setActiveTab(initialTab || 'personal');
      setSelectedDeptCode(employee.department || 'IT');
      setEmpOverride(null);
      setIsEditingProfile(false);
      setMobileTabDrawerOpen(false);
      setActionMsg({ type: '', text: '' });
      setUploadMsg({ type: '', text: '' });
      fetchDocuments();
      fetchAuditLogs();
      fetchProfileSummary();
    }
  }, [isOpen, employee, initialTab]);

  useEffect(() => {
    if (!isOpen || !mobileTabDrawerOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMobileTabDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, mobileTabDrawerOpen]);

  const fetchProfileSummary = async () => {
    const targetId = employee?.userId || employee?.id;
    if (!targetId) return;
    try {
      setLoadingProfileSummary(true);
      const res = await axios.get(`${API_BASE_URL}/admin/employees/${targetId}/profile-summary`);
      setAssignedTasks(Array.isArray(res.data?.tasks) ? res.data.tasks : []);
      setAttendanceRecords(Array.isArray(res.data?.attendanceRecords) ? res.data.attendanceRecords : []);
      setAttendanceVerifications(Array.isArray(res.data?.verifications) ? res.data.verifications : []);
      setCategoryProfile(res.data?.categoryProfile || null);
    } catch (err) {
      console.error('Failed to load employee tasks and attendance:', err);
    } finally {
      setLoadingProfileSummary(false);
    }
  };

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

  const empDisplay = { ...employee, ...(empOverride || {}) };
  const empId = empDisplay.userId || empDisplay.id;
  const empInitials = (empDisplay.name || 'EM').slice(0, 2).toUpperCase();
  const isApprovedEmployee = ['active', 'approved'].includes(
    String(empDisplay.accountStatus || 'Active').trim().toLowerCase()
  );

  const openEditProfileMode = () => {
    const activeCat = categoryProfile?.employeeCategory || empDisplay.employeeCategory || 'EXPERIENCED';
    const basePersonal = categoryProfile?.personalDetails || {};
    const baseIntern = categoryProfile?.internDetails || {};
    const baseCompanies = Array.isArray(categoryProfile?.previousCompanies) && categoryProfile.previousCompanies.length > 0
      ? categoryProfile.previousCompanies
      : [createEmptyCompany()];
    const existingRefs = Array.isArray(categoryProfile?.professionalReferences) ? categoryProfile.professionalReferences : [];
    const baseRefs =
      existingRefs.length >= 2
        ? existingRefs
        : [...existingRefs, ...createDefaultReferences()].slice(0, 2);

    setEditCategory(activeCat);
    setEditEmployeeDetails({
      name: empDisplay.name || '',
      department: empDisplay.department || 'IT',
      position: empDisplay.position || '',
      contactNumber: empDisplay.contactNumber || basePersonal.contactNumber || '',
      joiningDate: basePersonal.dateOfJoining || empDisplay.joiningDate || '',
    });
    setEditPersonalDetails({
      ...basePersonal,
      personalEmail: empDisplay.personalEmail || empDisplay.email || '',
      currentAddress: basePersonal.currentAddress || basePersonal.residentialAddress || '',
      permanentAddress: basePersonal.permanentAddress || basePersonal.residentialAddress || '',
      reportingManager: basePersonal.reportingManager || empDisplay.reportingManager || '',
    });
    setEditInternDetails({
      ...createEmptyInternDetails(empDisplay.department || 'IT'),
      ...baseIntern,
      assignedDepartment: baseIntern.assignedDepartment || empDisplay.department || 'IT',
      internshipStartDate: baseIntern.internshipStartDate || empDisplay.joiningDate || '',
    });
    setEditPrevCompanies(baseCompanies);
    setEditReferences(baseRefs);
    setActionMsg({ type: '', text: '' });
    setIsEditingProfile(true);
  };

  const handleSaveEmployeeProfile = async (e) => {
    e.preventDefault();
    if (!editEmployeeDetails.name || !editEmployeeDetails.name.trim()) {
      setActionMsg({ type: 'error', text: 'Employee name is required.' });
      return;
    }

    try {
      setSavingProfile(true);
      setActionMsg({ type: '', text: '' });
      const res = await axios.put(`${API_BASE_URL}/hrd/employees/${empId}/category-profile`, {
        employeeCategory: editCategory,
        employeeDetails: editEmployeeDetails,
        personalDetails: {
          ...editPersonalDetails,
          residentialAddress:
            editPersonalDetails.currentAddress ||
            editPersonalDetails.permanentAddress ||
            editPersonalDetails.residentialAddress ||
            '',
        },
        internDetails: editCategory === 'INTERN' ? editInternDetails : {},
        previousCompanies: editCategory === 'EXPERIENCED' ? editPrevCompanies : [],
        professionalReferences: editCategory === 'EXPERIENCED' ? editReferences : [],
        requireFullCategoryFields: false,
      });

      const saved = res.data?.profile || null;
      if (saved) {
        setCategoryProfile(saved);
        setEmpOverride({
          name: saved.name || editEmployeeDetails.name.trim(),
          department: saved.department || editEmployeeDetails.department,
          position: saved.position ?? editEmployeeDetails.position,
          contactNumber: saved.contactNumber ?? editEmployeeDetails.contactNumber,
          personalEmail: saved.personalEmail || editPersonalDetails.personalEmail || empDisplay.personalEmail,
          joiningDate: saved.joiningDate || editEmployeeDetails.joiningDate,
          employeeCategory: saved.employeeCategory || editCategory,
          reportingManager: saved.personalDetails?.reportingManager || editPersonalDetails.reportingManager || '',
        });
        setSelectedDeptCode(saved.department || editEmployeeDetails.department || 'IT');
      }

      setIsEditingProfile(false);
      setActionMsg({ type: 'success', text: 'Employee profile details updated successfully.' });
      fetchProfileSummary();
      fetchAuditLogs();
      if (onEmployeeUpdated) onEmployeeUpdated();
    } catch (err) {
      setActionMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to save employee profile details.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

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
    const currentStatus = String(employee.accountStatus || 'Active').toLowerCase();
    const isEnabled = currentStatus === 'active' || currentStatus === 'approved';
    const newStatus = isEnabled ? 'Deactivated' : 'Approved';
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

  const employeeCode = employee.employeeCode || 'Pending Login';

  const empCategory = categoryProfile?.employeeCategory || employee.employeeCategory || 'EXPERIENCED';
  const isIntern = empCategory === 'INTERN';
  const personalExtra = categoryProfile?.personalDetails || {};
  const internDetails = categoryProfile?.internDetails || {};
  const prevCompanies = categoryProfile?.previousCompanies || [];
  const profRefs = categoryProfile?.professionalReferences || [];
  const maskValue = (value, visible = 4) => value ? `${'•'.repeat(Math.max(4, String(value).length - visible))}${String(value).slice(-visible)}` : '— Not provided —';

  const profileTabs = isIntern
    ? [
        { id: 'personal', label: 'Personal Details' },
        { id: 'parents', label: 'Parent Contacts' },
        { id: 'college', label: 'College Info' },
        { id: 'employment', label: 'Internship Info' },
        { id: 'documents', label: 'Employee Documents', count: documents.length },
        { id: 'tasks', label: 'Assigned Tasks', count: assignedTasks.length },
        { id: 'attendance', label: 'Attendance', count: attendanceRecords.length },
        { id: 'audit', label: 'Activity History', count: auditLogs.length },
      ]
    : [
        { id: 'personal', label: 'Personal Details' },
        { id: 'employment', label: 'Employment Details' },
        { id: 'prevCompany', label: 'Previous Companies', count: prevCompanies.length },
        { id: 'references', label: 'Professional References', count: profRefs.length },
        { id: 'documents', label: 'Employee Documents', count: documents.length },
        { id: 'tasks', label: 'Assigned Tasks', count: assignedTasks.length },
        { id: 'attendance', label: 'Attendance', count: attendanceRecords.length },
        { id: 'audit', label: 'Activity History', count: auditLogs.length },
      ];

  const renderProfileTabIcon = (tabId) => {
    const common = {
      width: 17,
      height: 17,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.9',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    };
    switch (tabId) {
      case 'personal':
        return (
          <svg {...common}>
            <circle cx="12" cy="8" r="4" />
            <path d="M4 20c1.8-3.6 5-5 8-5s6.2 1.4 8 5" />
          </svg>
        );
      case 'parents':
        return (
          <svg {...common}>
            <circle cx="9" cy="8" r="3" />
            <circle cx="16.5" cy="9.5" r="2.5" />
            <path d="M3 19c1.2-3 3.6-4 6-4s4.8 1 6 4" />
            <path d="M15.5 15c2.2.3 4.2 1.4 5.5 4" />
          </svg>
        );
      case 'college':
        return (
          <svg {...common}>
            <path d="M2 10l10-5 10 5-10 5-10-5z" />
            <path d="M6 12v5c3 2 9 2 12 0v-5" />
          </svg>
        );
      case 'employment':
        return (
          <svg {...common}>
            <rect x="3" y="7" width="18" height="13" rx="2" />
            <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
        );
      case 'prevCompany':
        return (
          <svg {...common}>
            <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" />
            <path d="M16 11h4v10" />
            <path d="M8 7h4M8 11h4M8 15h4" />
          </svg>
        );
      case 'references':
        return (
          <svg {...common}>
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <polyline points="17 11 19 13 23 9" />
          </svg>
        );
      case 'documents':
        return (
          <svg {...common}>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </svg>
        );
      case 'tasks':
        return (
          <svg {...common}>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <polyline points="8 11 11 14 16 9" />
          </svg>
        );
      case 'attendance':
        return (
          <svg {...common}>
            <circle cx="12" cy="12" r="9" />
            <polyline points="12 7 12 12 15 14" />
          </svg>
        );
      case 'audit':
      default:
        return (
          <svg {...common}>
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <polyline points="3 3 3 8 8 8" />
            <polyline points="12 7 12 12 15 14" />
          </svg>
        );
    }
  };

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

        {/* 1. COMPACT & CLEAN HEADER (NO DECORATIVE ICONS ON DESKTOP) */}
        <div className="emp-profile-header">
          <div className="emp-header-left">
            <button
              type="button"
              className="emp-profile-mobile-menu-btn"
              onClick={() => setMobileTabDrawerOpen(true)}
              aria-label="Open section menu"
              aria-expanded={mobileTabDrawerOpen}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>
            <div className="emp-avatar-large">{empInitials}</div>
            <div className="emp-header-titles">
              <div className="emp-name-badge-row">
                <h2 className="emp-header-name">{empDisplay.name}</h2>
                <span className={`emp-category-badge ${isIntern ? 'intern' : 'experienced'}`}>
                  {isIntern ? 'Intern' : 'Experienced'}
                </span>
                <span className={`emp-status-badge ${(empDisplay.accountStatus || 'Active').toLowerCase().replace(/\s+/g, '-')}`}>
                  {empDisplay.accountStatus || 'Active'}
                </span>
                <span className={`dept-badge ${(empDisplay.department || 'IT').toLowerCase()}`}>
                  {empDisplay.department || 'IT'}
                </span>
              </div>
              <div className="emp-header-meta">
                <span className="emp-role-tag">{employeeCode}</span>
                <span className="meta-sep">•</span>
                <span className="emp-role-tag">{empDisplay.position || 'Team Specialist'}</span>
                <span className="meta-sep">•</span>
                <span className="emp-contact-item" title={empDisplay.email}>
                  <span className="contact-label">Official:</span>
                  <span className="contact-val">{empDisplay.email}</span>
                </span>
                <span className="meta-sep">•</span>
                <span className="emp-contact-item" title={empDisplay.personalEmail || empDisplay.email}>
                  <span className="contact-label">Personal:</span>
                  <span className="contact-val highlight-personal">{empDisplay.personalEmail || empDisplay.email}</span>
                </span>
              </div>
            </div>
          </div>
          <div className="emp-profile-header-actions">
            {isApprovedEmployee && (
              <button
                type="button"
                className={isEditingProfile ? 'btn-secondary-outline' : 'btn-primary'}
                style={{ width: 'auto', padding: '8px 14px', fontSize: '13px' }}
                onClick={() => (isEditingProfile ? setIsEditingProfile(false) : openEditProfileMode())}
              >
                {isEditingProfile ? 'Cancel Edit' : 'Edit Profile'}
              </button>
            )}
            <button type="button" className="btn-close-profile" onClick={onClose} title="Close Profile Modal" aria-label="Close">
              Close
            </button>
          </div>
        </div>

        {/* Mobile Slide-Out Navigation Drawer & Backdrop (Visible <= 768px only) */}
        <div
          className={`emp-profile-drawer-backdrop ${mobileTabDrawerOpen ? 'open' : ''}`}
          onClick={() => setMobileTabDrawerOpen(false)}
          aria-hidden={!mobileTabDrawerOpen}
        />
        <aside
          className={`emp-profile-mobile-drawer ${mobileTabDrawerOpen ? 'open' : ''}`}
          aria-label="Employee Details Navigation"
          aria-hidden={!mobileTabDrawerOpen}
        >
          <div className="emp-profile-drawer-header">
            <div>
              <span className="emp-profile-drawer-eyebrow">Employee Sections</span>
              <strong className="emp-profile-drawer-name">{empDisplay.name}</strong>
            </div>
            <button
              type="button"
              className="emp-profile-drawer-close"
              onClick={() => setMobileTabDrawerOpen(false)}
              aria-label="Close section menu"
            >
              ✕
            </button>
          </div>
          <nav className="emp-profile-drawer-nav">
            {profileTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`emp-profile-drawer-item ${isActive ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setIsEditingProfile(false);
                    setMobileTabDrawerOpen(false);
                  }}
                >
                  <span className="emp-profile-drawer-icon">{renderProfileTabIcon(tab.id)}</span>
                  <span className="emp-profile-drawer-label">{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span className={`emp-tab-count-pill ${isActive ? 'active' : ''}`}>
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* 2. STICKY TAB NAVIGATION (CATEGORY-AWARE, CLEAN TEXT) */}
        <div className="emp-profile-tabs">
          {profileTabs.map((tab) => (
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

        {/* 3. INDEPENDENTLY SCROLLABLE BODY */}
        <div className="emp-profile-body">
          {/* Action Alert Banner */}
          {actionMsg.text && (
            <div className={`emp-profile-alert settings-alert ${actionMsg.type}`}>
              {actionMsg.text}
            </div>
          )}

          {/* EDIT EMPLOYEE PROFILE FORM (UNIFIED HRD & CORE DETAILS) */}
          {isEditingProfile ? (
            <form onSubmit={handleSaveEmployeeProfile} className="settings-form">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                  padding: '12px 14px',
                  background: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  borderRadius: '8px',
                  marginBottom: '12px',
                }}
              >
                <div>
                  <strong style={{ display: 'block', fontSize: '14px', color: '#0F172A' }}>
                    Edit Employee Profile — {empDisplay.name} ({employeeCode})
                  </strong>
                  <span style={{ fontSize: '12px', color: '#64748B' }}>
                    Enter or update personal, employment, classification, and HRD onboarding details.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-secondary-outline"
                  style={{ padding: '6px 12px', fontSize: '12px' }}
                  onClick={() => setIsEditingProfile(false)}
                >
                  Back to View
                </button>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="edit-emp-personal-email">Personal Email Address</label>
                  <input
                    id="edit-emp-personal-email"
                    type="email"
                    value={editPersonalDetails.personalEmail || ''}
                    onChange={(e) => setEditPersonalDetails((p) => ({ ...p, personalEmail: e.target.value }))}
                    placeholder="e.g. employee.personal@gmail.com"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="edit-emp-reporting-manager">Reporting Manager</label>
                  <input
                    id="edit-emp-reporting-manager"
                    type="text"
                    value={editPersonalDetails.reportingManager || ''}
                    onChange={(e) => setEditPersonalDetails((p) => ({ ...p, reportingManager: e.target.value }))}
                    placeholder="e.g. Head of Engineering"
                  />
                </div>
              </div>

              <HrdCategoryFormFields
                employeeCategory={editCategory}
                onCategoryChange={(cat) => {
                  setEditCategory(cat);
                  if (cat === 'INTERN') {
                    setEditInternDetails((p) => ({
                      ...p,
                      assignedDepartment: p.assignedDepartment || editEmployeeDetails.department || 'IT',
                    }));
                  }
                }}
                personalDetails={editPersonalDetails}
                onPersonalChange={setEditPersonalDetails}
                employeeDetails={editEmployeeDetails}
                onEmployeeChange={setEditEmployeeDetails}
                internDetails={editInternDetails}
                onInternChange={setEditInternDetails}
                previousCompanies={editPrevCompanies}
                onPreviousCompaniesChange={setEditPrevCompanies}
                professionalReferences={editReferences}
                onReferencesChange={setEditReferences}
                departments={departments}
                requireFields={false}
              />

              <div className="modal-actions" style={{ marginTop: '16px' }}>
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => setIsEditingProfile(false)}
                  disabled={savingProfile}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-save"
                  disabled={savingProfile}
                >
                  {savingProfile ? 'Saving Profile...' : 'Save Profile Details'}
                </button>
              </div>
            </form>
          ) : (
            <>
          {/* TAB 1: PERSONAL DETAILS */}
          {activeTab === 'personal' && (
            <div className="emp-tab-pane">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                <span style={{ fontSize: '12.5px', color: '#64748B' }}>
                  {isApprovedEmployee
                    ? 'Account approved — you can complete or update employee details anytime.'
                    : 'Approve this employee login in Access Requests or Employment Details to unlock profile editing.'}
                </span>
                {isApprovedEmployee && (
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ width: 'auto', padding: '7px 14px', fontSize: '12.5px' }}
                    onClick={openEditProfileMode}
                  >
                    Edit Profile
                  </button>
                )}
              </div>
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Full Legal Name</span>
                  <div className="emp-info-card-value">{empDisplay.name}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Employee Category</span>
                  <div className="emp-info-card-value">
                    <span className={`emp-category-badge ${isIntern ? 'intern' : 'experienced'}`}>
                      {isIntern ? 'Intern Employee' : 'Experienced Employee'}
                    </span>
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Personal Email Address</span>
                  <div className="emp-info-card-value text-accent-bold">
                    {empDisplay.personalEmail || empDisplay.email}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Phone / Contact Number</span>
                  <div className="emp-info-card-value">
                    {empDisplay.contactNumber || '— Not provided —'}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Date of Birth</span>
                  <div className="emp-info-card-value">
                    {personalExtra.dateOfBirth ? formatDate(personalExtra.dateOfBirth) : '— Not provided —'}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">College / University</span>
                  <div className="emp-info-card-value">{personalExtra.collegeName || personalExtra.universityName || internDetails.collegeName || internDetails.universityName || '— Not provided —'}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">College ID</span>
                  <div className="emp-info-card-value">{personalExtra.collegeId || '— Not provided —'}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">PAN Number</span>
                  <div className="emp-info-card-value">{maskValue(personalExtra.panNumber, 2)}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Aadhaar Number</span>
                  <div className="emp-info-card-value">{maskValue(personalExtra.aadhaarNumber, 4)}</div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Gender</span>
                  <div className="emp-info-card-value">
                    {personalExtra.gender || '— Not provided —'}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Date of Joining</span>
                  <div className="emp-info-card-value">
                    {formatDate(personalExtra.dateOfJoining || employee.joiningDate) || '—'}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Current Address</span>
                  <div className="emp-info-card-value">
                    {personalExtra.currentAddress || personalExtra.residentialAddress || '— Not provided —'}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Permanent Address</span>
                  <div className="emp-info-card-value">{personalExtra.permanentAddress || personalExtra.residentialAddress || '— Not provided —'}</div>
                </div>

                {isIntern ? <div className="emp-info-card"><span className="emp-info-card-label">Stipend</span><div className="emp-info-card-value">{internDetails.stipend !== '' && internDetails.stipend != null ? `₹${internDetails.stipend}` : '— Not provided —'}</div></div> : <>
                  <div className="emp-info-card"><span className="emp-info-card-label">Salary</span><div className="emp-info-card-value">{personalExtra.salary !== '' && personalExtra.salary != null ? `₹${personalExtra.salary}` : '— Not provided —'}</div></div>
                  <div className="emp-info-card"><span className="emp-info-card-label">Employment Type</span><div className="emp-info-card-value">{personalExtra.employmentType || '— Not provided —'}</div></div>
                </>}

                <div className="emp-info-card">
                  <span className="emp-info-card-label">System Username</span>
                  <div className="emp-info-card-value font-mono">
                    @{employee.username || (employee.name || '').toLowerCase().replace(/\s+/g, '')}
                  </div>
                </div>

                <div className="emp-info-card">
                  <span className="emp-info-card-label">Account Status</span>
                  <div className="emp-info-card-value">
                    <span className={`emp-status-badge ${(employee.accountStatus || 'Active').toLowerCase().replace(/\s+/g, '-')}`}>
                      {employee.accountStatus || 'Active'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* INTERN ONLY TAB: PARENT CONTACT DETAILS */}
          {isIntern && activeTab === 'parents' && (
            <div className="emp-tab-pane">
              <div className="hrd-confidential-notice">
                Restricted HRD Record: Parent emergency contacts are visible strictly to authorized Admin / HR staff.
              </div>
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Father's Name</span>
                  <div className="emp-info-card-value">{internDetails.fatherName || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Father's Contact Number</span>
                  <div className="emp-info-card-value font-mono">{internDetails.fatherContact || '— Not provided —'}</div>
                </div>
                {internDetails.fatherEmail && (
                  <div className="emp-info-card">
                    <span className="emp-info-card-label">Father's Email Address</span>
                    <div className="emp-info-card-value">{internDetails.fatherEmail}</div>
                  </div>
                )}
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Mother's Name</span>
                  <div className="emp-info-card-value">{internDetails.motherName || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Mother's Contact Number</span>
                  <div className="emp-info-card-value font-mono">{internDetails.motherContact || '— Not provided —'}</div>
                </div>
                {internDetails.motherEmail && (
                  <div className="emp-info-card">
                    <span className="emp-info-card-label">Mother's Email Address</span>
                    <div className="emp-info-card-value">{internDetails.motherEmail}</div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* INTERN ONLY TAB: COLLEGE INFORMATION */}
          {isIntern && activeTab === 'college' && (
            <div className="emp-tab-pane">
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">College Name</span>
                  <div className="emp-info-card-value">{internDetails.collegeName || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">University Name</span>
                  <div className="emp-info-card-value">{internDetails.universityName || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Degree / Course</span>
                  <div className="emp-info-card-value">{internDetails.course || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Specialization / Department</span>
                  <div className="emp-info-card-value">{internDetails.specialization || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Current Academic Year</span>
                  <div className="emp-info-card-value">{internDetails.academicYear || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Graduation Year</span>
                  <div className="emp-info-card-value">{internDetails.graduationYear || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">College Address</span>
                  <div className="emp-info-card-value">{internDetails.collegeAddress || '— Not provided —'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">College Contact Information</span>
                  <div className="emp-info-card-value">{internDetails.collegeContact || '— Not provided —'}</div>
                </div>
              </div>
            </div>
          )}

          {/* EXPERIENCED ONLY TAB: PREVIOUS COMPANIES */}
          {!isIntern && activeTab === 'prevCompany' && (
            <div className="emp-tab-pane">
              {prevCompanies.length === 0 ? (
                <div className="docs-empty-state">
                  <h4>No Previous Company Records on File</h4>
                  <p>Admin / HR can add one or more prior employment records under Departments → HRD → Experienced Employees.</p>
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="formal-table">
                    <thead>
                      <tr>
                        <th>Company Name</th>
                        <th>Location</th>
                        <th>Designation</th>
                        <th>Department</th>
                        <th>Employment Period</th>
                        <th>Reason for Leaving</th>
                      </tr>
                    </thead>
                    <tbody>
                      {prevCompanies.map((c) => (
                        <tr key={c.id}>
                          <td><strong>{c.companyName}</strong></td>
                          <td>{c.companyLocation || '—'}</td>
                          <td>{c.designation}</td>
                          <td>{c.department || '—'}</td>
                          <td>
                            {c.employmentStartDate || '—'} to {c.employmentEndDate || 'Present'}
                          </td>
                          <td>{c.reasonForLeaving || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* EXPERIENCED ONLY TAB: CONFIDENTIAL PROFESSIONAL REFERENCES */}
          {!isIntern && activeTab === 'references' && (
            <div className="emp-tab-pane">
              <div className="hrd-confidential-notice">
                Confidential Reference Records: Contact details below are restricted solely to HR / Admin and may only be contacted in accordance with company reference-checking policy and employee consent.
              </div>
              {profRefs.length === 0 ? (
                <div className="docs-empty-state">
                  <h4>No Professional References Recorded Yet</h4>
                  <p>Add two previous colleague references under Departments → HRD → Experienced Employees.</p>
                </div>
              ) : (
                <div className="emp-info-grid">
                  {profRefs.map((r, idx) => (
                    <div key={r.id || idx} className="emp-info-card">
                      <span className="emp-info-card-label">Professional Reference #{r.referenceIndex || idx + 1}</span>
                      <div className="emp-info-card-value" style={{ marginBottom: '6px' }}>
                        <strong>{r.referenceName}</strong> — {r.designation}
                      </div>
                      <div style={{ fontSize: '13px', color: '#334155', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <div>Company: <strong>{r.companyName}</strong></div>
                        <div>Relationship: {r.relationship || 'Colleague'}</div>
                        <div>Contact: <strong style={{ fontFamily: 'monospace' }}>{r.contactNumber}</strong></div>
                        <div>Official Email: <strong>{r.officialEmail}</strong></div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2 (OR INTERNSHIP INFO FOR INTERNS): EMPLOYMENT DETAILS & ACCOUNT CREDENTIALS */}
          {activeTab === 'employment' && isIntern && (
            <div className="emp-tab-pane">
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Internship Start Date</span>
                  <div className="emp-info-card-value">{internDetails.internshipStartDate ? formatDate(internDetails.internshipStartDate) : '—'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Internship End Date</span>
                  <div className="emp-info-card-value">{internDetails.internshipEndDate ? formatDate(internDetails.internshipEndDate) : 'Ongoing'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Internship Role</span>
                  <div className="emp-info-card-value">{internDetails.internshipRole || employee.position || 'Intern'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Internship Status</span>
                  <div className="emp-info-card-value">
                    <span className="emp-status-badge active">{internDetails.internshipStatus || 'Active'}</span>
                  </div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Assigned Department</span>
                  <div className="emp-info-card-value">{internDetails.assignedDepartment || employee.department || 'IT'}</div>
                </div>
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Reporting Manager</span>
                  <div className="emp-info-card-value">{internDetails.reportingManager || personalExtra.reportingManager || '— Not assigned —'}</div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'employment' && !isIntern && (
            <div className="emp-tab-pane">
              <div className="emp-info-grid">
                <div className="emp-info-card">
                  <span className="emp-info-card-label">Employee ID</span>
                  <div className="emp-info-card-value" style={{ fontFamily: 'monospace', fontWeight: '700' }}>{employeeCode}</div>
                  <span className="emp-info-card-helper">HRD Document Folder: employee-documents/{employeeCode}/</span>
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
                            { code: 'Finance', name: 'Finance & Accounts' },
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

          {/* Account Approval & Access Management preserved for both Intern and Experienced on Employment/Internship tab */}
          {activeTab === 'employment' && (
            <div className="emp-tab-pane" style={{ marginTop: '14px' }}>
              <div className="account-actions-card">
                <div className="account-actions-header">
                  <div>
                    <h4>Account Approval & Access Management</h4>
                    <p>Manage employee portal login approval and access status.</p>
                  </div>
                </div>

                <div style={{ padding: '14px 18px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '6px', margin: '12px 0' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', fontSize: '13px' }}>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Account Status:</span>
                      <span style={{ color: '#0F172A', fontWeight: '700' }}>{employee.accountStatus || 'Approved'}</span>
                    </div>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Registered Email:</span>
                      <span style={{ color: '#0F172A', fontWeight: '600' }}>{employee.email}</span>
                    </div>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>Registration Date:</span>
                      <span style={{ color: '#0F172A' }}>
                        {employee.registrationDate
                          ? new Date(employee.registrationDate).toLocaleString()
                          : employee.joiningDate || '—'}
                      </span>
                    </div>
                    <div>
                      <span style={{ color: '#64748B', fontWeight: '600', display: 'block' }}>
                        {employee.rejectedAt ? 'Rejected By / At:' : 'Approved By / At:'}
                      </span>
                      <span style={{ color: '#0F172A' }}>
                        {employee.rejectedAt
                          ? `${employee.rejectedBy || 'Admin'} (${new Date(employee.rejectedAt).toLocaleDateString()})`
                          : employee.approvedAt
                          ? `${employee.approvedBy || 'Admin'} (${new Date(employee.approvedAt).toLocaleDateString()})`
                          : 'Legacy Active Account'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="account-actions-buttons" style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn-toggle-account ${['Deactivated', 'Rejected', 'Pending Approval', 'Pending Activation'].includes(employee.accountStatus) ? 'btn-activate' : 'btn-deactivate'}`}
                    onClick={handleToggleStatus}
                    disabled={statusUpdating}
                  >
                    {statusUpdating
                      ? 'Updating...'
                      : ['Deactivated', 'Rejected', 'Pending Approval', 'Pending Activation'].includes(employee.accountStatus)
                      ? 'Approve / Activate Account'
                      : 'Deactivate Account'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: EMPLOYEE DOCUMENTS (SINGLE SOURCE OF TRUTH FROM HRD FOLDER) */}
          {activeTab === 'documents' && (
            <div className="emp-tab-pane">
              <div className="emp-hrd-source-note">
                Showing confidential records stored in HRD Employee Documents (`employee-documents/{employeeCode}/`) without creating duplicate files.
              </div>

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
                  + Upload to HRD Folder
                </button>
              </div>

              {loadingDocs ? (
                <div className="docs-loading-state">
                  <div className="loader-sm" />
                  <span>Loading HRD employee documents...</span>
                </div>
              ) : filteredDocs.length === 0 ? (
                <div className="docs-empty-state">
                  <h4>No documents uploaded in this category</h4>
                  <p>Documents uploaded here are stored once in the employee&apos;s HRD repository (`employee-documents/{employeeCode}/`) and shared with HRD Compliance.</p>
                  <button
                    type="button"
                    className="btn-upload-doc-modal"
                    onClick={() => setShowUploadModal(true)}
                  >
                    + Upload Document to HRD
                  </button>
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="formal-table emp-profile-docs-table">
                    <thead>
                      <tr>
                        <th>Document Name</th>
                        <th>Document Category</th>
                        <th>File Type</th>
                        <th>Upload Date</th>
                        <th>Uploaded By</th>
                        <th>Visibility</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDocs.map((doc) => {
                        const badge = getFileTypeBadge(doc.fileType, doc.originalFileName);
                        const isShared = doc.visibility === 'Shared_With_Employee';
                        const fileId = doc.id || doc.documentId;

                        return (
                          <tr key={fileId}>
                            <td>
                              <div style={{ fontWeight: '600', color: '#0F172A' }} title={doc.originalFileName || doc.documentName}>
                                {doc.originalFileName || doc.documentName}
                              </div>
                              <div style={{ fontSize: '11.5px', color: '#64748B' }}>
                                {doc.documentType || 'Document'} • {formatFileSize(doc.fileSize)}
                              </div>
                            </td>
                            <td>
                              <span className="dept-doc-cat-badge">{doc.category}</span>
                            </td>
                            <td>
                              <span
                                className="doc-type-icon-pill"
                                style={{
                                  backgroundColor: badge.color ? `${badge.color}15` : '#F1F5F9',
                                  color: badge.color || '#475569',
                                }}
                              >
                                {badge.text}
                              </span>
                            </td>
                            <td>{formatDate(doc.uploadedDate)}</td>
                            <td>{doc.uploadedBy || 'Admin'}</td>
                            <td>
                              <span className={`doc-visibility-tag ${isShared ? 'shared' : 'private'}`}>
                                {isShared ? 'Shared' : 'Admin Only'}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  onClick={() => handlePreviewDocument(doc)}
                                  className="btn-tbl-sm primary"
                                  title="Preview Document via Signed URL"
                                >
                                  Preview
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDownloadDocument(doc)}
                                  className="btn-tbl-sm"
                                  title="Download Document via Signed URL"
                                >
                                  Download
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleTriggerReplace(doc)}
                                  className="btn-tbl-sm"
                                  disabled={isReplacing}
                                >
                                  Replace
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleVisibility(doc)}
                                  className="btn-tbl-sm"
                                >
                                  {isShared ? 'Make Private' : 'Share'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteDocument(doc)}
                                  className="btn-tbl-sm danger"
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: ASSIGNED TASKS */}
          {activeTab === 'tasks' && (
            <div className="emp-tab-pane">
              {loadingProfileSummary ? (
                <div className="docs-loading-state">
                  <div className="loader-sm" />
                  <span>Loading assigned tasks...</span>
                </div>
              ) : assignedTasks.length === 0 ? (
                <div className="docs-empty-state">
                  <h4>No tasks assigned to {employee.name}</h4>
                  <p>Tasks assigned from the Task Allocation Center will appear here with deliverables and status.</p>
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="formal-table">
                    <thead>
                      <tr>
                        <th>Task & Instructions</th>
                        <th>Department</th>
                        <th>Status</th>
                        <th>Assigned Time</th>
                        <th>Deadline</th>
                        <th>Submitted Time</th>
                        <th>Attachments / Work</th>
                      </tr>
                    </thead>
                    <tbody>
                      {assignedTasks.map((t) => (
                        <tr key={t.id}>
                          <td style={{ maxWidth: '300px' }}>
                            <div style={{ fontWeight: '600', color: '#0F172A' }}>{t.title}</div>
                            {t.description && (
                              <div style={{ fontSize: '12px', color: '#64748B', marginTop: '3px' }}>{t.description}</div>
                            )}
                          </td>
                          <td>
                            <span className={`dept-badge ${(t.department || employee.department || 'IT').toLowerCase()}`}>
                              {t.department || employee.department || 'IT'}
                            </span>
                          </td>
                          <td>
                            <span className={`emp-status-badge ${(t.status || 'Pending').toLowerCase().replace(/\s+/g, '-')}`}>
                              {t.status || 'Pending'}
                            </span>
                          </td>
                          <td>{t.createdAt ? formatDate(t.createdAt) : '—'}</td>
                          <td>{t.deadline ? formatDate(t.deadline) : 'No deadline'}</td>
                          <td>{t.completedAt ? formatDate(t.completedAt) : 'Pending'}</td>
                          <td>
                            {Array.isArray(t.attachments) && t.attachments.length > 0 ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                {t.attachments.map((att) => (
                                  <a
                                    key={att.attachmentId || att.id}
                                    href={`${API_BASE_URL}/attachments/download/${att.attachmentId || att.id}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="emp-resume-link"
                                    style={{ fontSize: '12px' }}
                                  >
                                    {att.originalFileName || att.fileName}
                                  </a>
                                ))}
                              </div>
                            ) : (
                              <span style={{ fontSize: '12px', color: '#94A3B8' }}>None</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 5: ATTENDANCE (GPS + QR RECORDS & VERIFICATION AUDIT) */}
          {activeTab === 'attendance' && (
            <div className="emp-tab-pane">
              {loadingProfileSummary ? (
                <div className="docs-loading-state">
                  <div className="loader-sm" />
                  <span>Loading attendance logs...</span>
                </div>
              ) : attendanceRecords.length === 0 && attendanceVerifications.length === 0 ? (
                <div className="docs-empty-state">
                  <h4>No attendance records yet</h4>
                  <p>GPS + Rotating QR Check-In and Check-Out logs for {employee.name} will appear here.</p>
                </div>
              ) : (
                <>
                  <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#0F172A' }}>
                    Daily Attendance Records ({attendanceRecords.length})
                  </h4>
                  <div className="table-responsive" style={{ marginBottom: '20px' }}>
                    <table className="formal-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Status</th>
                          <th>Check-In Time</th>
                          <th>Check-In Distance</th>
                          <th>Check-Out Time</th>
                          <th>Check-Out Distance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {attendanceRecords.map((rec) => (
                          <tr key={rec.id}>
                            <td style={{ fontWeight: '600' }}>{rec.attendanceDate}</td>
                            <td>
                              <span className={`emp-status-badge ${(rec.status || '').toLowerCase().replace(/\s+/g, '-')}`}>
                                {rec.status}
                              </span>
                            </td>
                            <td>{rec.checkInAt ? new Date(rec.checkInAt).toLocaleString() : '—'}</td>
                            <td>{rec.checkInDistanceMeters !== null && rec.checkInDistanceMeters !== '' ? `${rec.checkInDistanceMeters} m` : '—'}</td>
                            <td>{rec.checkOutAt ? new Date(rec.checkOutAt).toLocaleString() : '—'}</td>
                            <td>{rec.checkOutDistanceMeters !== null && rec.checkOutDistanceMeters !== '' ? `${rec.checkOutDistanceMeters} m` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {attendanceVerifications.length > 0 && (
                    <>
                      <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#0F172A' }}>
                        Verification Attempts ({attendanceVerifications.length})
                      </h4>
                      <div className="table-responsive">
                        <table className="formal-table">
                          <thead>
                            <tr>
                              <th>Timestamp</th>
                              <th>Event</th>
                              <th>Status</th>
                              <th>Distance</th>
                              <th>GPS Accuracy</th>
                              <th>QR Check</th>
                              <th>Notes</th>
                            </tr>
                          </thead>
                          <tbody>
                            {attendanceVerifications.map((v) => (
                              <tr key={v.id}>
                                <td>{v.verifiedAt ? new Date(v.verifiedAt).toLocaleString() : '—'}</td>
                                <td>{v.eventType}</td>
                                <td>
                                  <span className={`emp-status-badge ${v.verificationStatus === 'VERIFIED' ? 'active' : 'deactivated'}`}>
                                    {v.verificationStatus}
                                  </span>
                                </td>
                                <td>{v.distanceFromOfficeMeters !== null ? `${v.distanceFromOfficeMeters} m` : '—'}</td>
                                <td>{v.gpsAccuracyMeters} m</td>
                                <td>{v.qrVerified ? 'Valid' : 'Invalid'}</td>
                                <td style={{ fontSize: '12px', color: '#64748B' }}>{v.failureReason || 'Verified'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB 6: ACTIVITY & AUDIT HISTORY */}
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
            </>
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
