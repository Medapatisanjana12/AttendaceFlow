import { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../config';
import { formatFileSize, formatDate, getFileTypeBadge } from './AttachmentManager';
import HrdCategoryFormFields, {
  createEmptyInternDetails,
  createEmptyCompany,
  createDefaultReferences,
} from './HrdCategoryFormFields';

const DEPT_DOC_CATEGORIES = [
  'All',
  'Task Document',
  'Department Policy',
  'SOP',
  'Training Material',
  'Department Guideline',
  'Internal Report',
  'Template',
  'Meeting Document',
  'Other',
];

const FINANCE_DOC_CATEGORIES = [
  'All',
  'Financial Statement',
  'Invoice & Billing',
  'Tax & GST Filing',
  'Budget & Forecast',
  'Audit Report',
  'Bank Statement',
  'Payroll & Compensation',
  'Vendor Agreement',
  'Expense Report',
  'Task Document',
  'Department Policy',
  'Internal Report',
  'Other',
];

function getCategoriesForDept(dept) {
  return String(dept?.code || '').toUpperCase() === 'FINANCE'
    ? FINANCE_DOC_CATEGORIES
    : DEPT_DOC_CATEGORIES;
}

function getDefaultUploadCategoryForDept(dept, scope = 'All') {
  if (scope === 'task-documents') return 'Task Document';
  return String(dept?.code || '').toUpperCase() === 'FINANCE'
    ? 'Financial Statement'
    : 'Department Policy';
}

const HRD_REQUIRED_CATEGORIES = [
  'Government ID Proof',
  'PAN Card',
  'Offer Letter',
  'Resume',
  'Other Employee Documents',
];

function classifyEmployeeDocBucket(doc) {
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

export default function DepartmentsView({
  departments = [],
  onRefreshDepartments,
  onOpenEmployeeProfile,
  openAddModalTrigger = 0,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [selectedDeptId, setSelectedDeptId] = useState(null);
  const [deptDetail, setDeptDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailTab, setDetailTab] = useState('overview'); // 'overview' | 'documents' | 'employees' | 'hrd-docs'

  // Department Documents filters
  const [docSearch, setDocSearch] = useState('');
  const [docCategory, setDocCategory] = useState('All');
  const [docScope, setDocScope] = useState('All'); // 'All' | 'department-files' | 'task-documents'
  const [docSort, setDocSort] = useState('newest');

  // Add / Edit Department Modal
  const [showDeptModal, setShowDeptModal] = useState(false);
  const [editingDept, setEditingDept] = useState(null);
  const [deptForm, setDeptForm] = useState({
    name: '',
    code: '',
    description: '',
    headName: '',
    headEmail: '',
    contactInfo: '',
  });
  const [deptModalMsg, setDeptModalMsg] = useState({ type: '', text: '' });
  const [savingDept, setSavingDept] = useState(false);

  // Upload Department Document Modal
  const [showUploadDocModal, setShowUploadDocModal] = useState(false);
  const [docForm, setDocForm] = useState({
    documentName: '',
    category: 'Department Policy',
    description: '',
  });
  const [selectedDeptFile, setSelectedDeptFile] = useState(null);
  const [uploadingDeptDoc, setUploadingDeptDoc] = useState(false);
  const [uploadDocMsg, setUploadDocMsg] = useState({ type: '', text: '' });

  // Action alert banner
  const [bannerMsg, setBannerMsg] = useState({ type: '', text: '' });

  // HRD Employee Documents Overview state
  const [hrdOverview, setHrdOverview] = useState([]);
  const [loadingHrd, setLoadingHrd] = useState(false);
  const [hrdStatusFilter, setHrdStatusFilter] = useState('All'); // 'All' | 'Complete' | 'Partial' | 'Missing'
  const [hrdSearch, setHrdSearch] = useState('');
  const [hrdDeptFilter, setHrdDeptFilter] = useState('All');
  const [selectedHrdEmp, setSelectedHrdEmp] = useState(null);
  const [hrdEmpDocs, setHrdEmpDocs] = useState([]);
  const [hrdEmpLogs, setHrdEmpLogs] = useState([]);
  const [loadingHrdEmpDocs, setLoadingHrdEmpDocs] = useState(false);
  const [hrdSubViewTab, setHrdSubViewTab] = useState('files'); // 'files' | 'history'

  // HRD Employee Document Upload & Replace
  const [showHrdUploadModal, setShowHrdUploadModal] = useState(false);
  const [hrdUploadForm, setHrdUploadForm] = useState({
    category: 'Government ID Proof',
    documentType: 'Aadhaar Card',
    visibility: 'Shared_With_Employee',
    description: '',
  });
  const [hrdSelectedFile, setHrdSelectedFile] = useState(null);
  const [hrdUploading, setHrdUploading] = useState(false);
  const [hrdUploadMsg, setHrdUploadMsg] = useState({ type: '', text: '' });

  const hrdReplaceInputRef = useRef(null);
  const [hrdReplacingDoc, setHrdReplacingDoc] = useState(null);
  const [hrdReplacing, setHrdReplacing] = useState(false);

  // HRD Employee Category State (Intern Employees vs Experienced Employees)
  const [hrdCatEmployees, setHrdCatEmployees] = useState([]);
  const [loadingHrdCats, setLoadingHrdCats] = useState(false);
  const [hrdCatSearch, setHrdCatSearch] = useState('');
  const [editingHrdCatEmp, setEditingHrdCatEmp] = useState(null);
  const [hrdCatFormCategory, setHrdCatFormCategory] = useState('INTERN');
  const [hrdCatEmployee, setHrdCatEmployee] = useState({});
  const [hrdCatPersonal, setHrdCatPersonal] = useState({ dateOfBirth: '', gender: '', residentialAddress: '' });
  const [hrdCatIntern, setHrdCatIntern] = useState(createEmptyInternDetails('IT'));
  const [hrdCatPrevCompanies, setHrdCatPrevCompanies] = useState([createEmptyCompany()]);
  const [hrdCatRefs, setHrdCatRefs] = useState(createDefaultReferences());
  const [hrdCatMsg, setHrdCatMsg] = useState({ type: '', text: '' });
  const [savingHrdCat, setSavingHrdCat] = useState(false);

  useEffect(() => {
    if (openAddModalTrigger > 0) {
      openCreateModal();
    }
  }, [openAddModalTrigger]);

  const fetchDepartmentDetail = async (id, opts = {}) => {
    if (!id) return;
    try {
      setLoadingDetail(true);
      const res = await axios.get(`${API_BASE_URL}/departments/${id}`, {
        params: {
          category: opts.category !== undefined ? opts.category : docCategory,
          scope: opts.scope !== undefined ? opts.scope : docScope,
          search: opts.search !== undefined ? opts.search : docSearch,
          sort: opts.sort !== undefined ? opts.sort : docSort,
        },
      });
      setDeptDetail(res.data);
    } catch (err) {
      console.error('Failed to fetch department detail:', err);
      setBannerMsg({ type: 'error', text: err.response?.data?.error || 'Failed to load department details.' });
    } finally {
      setLoadingDetail(false);
    }
  };

  const fetchHrdOverview = async () => {
    try {
      setLoadingHrd(true);
      const res = await axios.get(`${API_BASE_URL}/hrd/employee-documents-overview`);
      setHrdOverview(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Failed to load HRD employee documents overview:', err);
    } finally {
      setLoadingHrd(false);
    }
  };

  const fetchHrdCategorizedEmployees = async () => {
    try {
      setLoadingHrdCats(true);
      const res = await axios.get(`${API_BASE_URL}/hrd/employees`);
      setHrdCatEmployees(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Failed to load HRD categorized employees:', err);
    } finally {
      setLoadingHrdCats(false);
    }
  };

  const openEditHrdCategoryModal = async (emp) => {
    const empId = emp.userId || emp.id;
    setEditingHrdCatEmp(emp);
    setHrdCatMsg({ type: '', text: '' });
    try {
      const res = await axios.get(`${API_BASE_URL}/hrd/employees/${empId}/category-profile`);
      const p = res.data;
      setHrdCatFormCategory(p.employeeCategory || 'EXPERIENCED');
      setHrdCatEmployee({ department: p.department, name: p.name, contactNumber: p.contactNumber, position: p.position, joiningDate: p.joiningDate });
      setHrdCatPersonal(p.personalDetails || { dateOfBirth: '', gender: '', residentialAddress: '' });
      setHrdCatIntern(p.internDetails || createEmptyInternDetails(p.department || 'IT'));
      setHrdCatPrevCompanies(
        Array.isArray(p.previousCompanies) && p.previousCompanies.length > 0
          ? p.previousCompanies
          : [createEmptyCompany()]
      );
      if (Array.isArray(p.professionalReferences) && p.professionalReferences.length > 0) {
        const padded = [...p.professionalReferences];
        while (padded.length < 2) {
          padded.push(createDefaultReferences()[padded.length]);
        }
        setHrdCatRefs(padded.slice(0, 2));
      } else {
        setHrdCatRefs(createDefaultReferences());
      }
    } catch (err) {
      setHrdCatFormCategory(emp.employeeCategory || 'EXPERIENCED');
      setHrdCatEmployee({ department: emp.department, name: emp.name, contactNumber: emp.contactNumber, position: emp.position, joiningDate: emp.joiningDate });
      setHrdCatPersonal({ dateOfBirth: '', gender: '', residentialAddress: '' });
      setHrdCatIntern(createEmptyInternDetails(emp.department || 'IT'));
      setHrdCatPrevCompanies([createEmptyCompany()]);
      setHrdCatRefs(createDefaultReferences());
    }
  };

  const handleSaveHrdCategoryProfile = async (e) => {
    e.preventDefault();
    if (!editingHrdCatEmp) return;
    const empId = editingHrdCatEmp.userId || editingHrdCatEmp.id;
    try {
      setSavingHrdCat(true);
      setHrdCatMsg({ type: '', text: '' });
      const res = await axios.put(`${API_BASE_URL}/hrd/employees/${empId}/category-profile`, {
        employeeCategory: hrdCatFormCategory,
        employeeDetails: hrdCatEmployee,
        personalDetails: hrdCatPersonal,
        internDetails: hrdCatIntern,
        previousCompanies: hrdCatPrevCompanies,
        professionalReferences: hrdCatRefs,
        requireFullCategoryFields: true,
      });
      setHrdCatMsg({ type: 'success', text: res.data?.message || 'HRD category profile saved successfully.' });
      await fetchHrdCategorizedEmployees();
      if (onRefreshDepartments) onRefreshDepartments();
      setTimeout(() => {
        setEditingHrdCatEmp(null);
        setHrdCatMsg({ type: '', text: '' });
      }, 900);
    } catch (err) {
      setHrdCatMsg({ type: 'error', text: err.response?.data?.error || 'Failed to save HRD category profile.' });
    } finally {
      setSavingHrdCat(false);
    }
  };

  const fetchSingleHrdEmployeeDocs = async (emp) => {
    if (!emp) return;
    const empId = emp.userId || emp.id;
    try {
      setLoadingHrdEmpDocs(true);
      const [docsRes, logsRes] = await Promise.all([
        axios.get(`${API_BASE_URL}/admin/employee-documents/${empId}`),
        axios.get(`${API_BASE_URL}/admin/employees/${empId}/audit-logs`),
      ]);
      setHrdEmpDocs(Array.isArray(docsRes.data) ? docsRes.data : []);
      setHrdEmpLogs(Array.isArray(logsRes.data) ? logsRes.data : []);
    } catch (err) {
      console.error('Failed to load employee HRD docs:', err);
    } finally {
      setLoadingHrdEmpDocs(false);
    }
  };

  useEffect(() => {
    if (selectedDeptId) {
      fetchDepartmentDetail(selectedDeptId);
    }
  }, [selectedDeptId, docCategory, docScope, docSearch, docSort]);

  useEffect(() => {
    if (deptDetail?.isHRD && detailTab === 'hrd-docs') {
      fetchHrdOverview();
    }
    if (deptDetail?.isHRD && (detailTab === 'hrd-interns' || detailTab === 'hrd-experienced')) {
      fetchHrdCategorizedEmployees();
    }
  }, [deptDetail?.isHRD, detailTab]);

  // Open Create / Edit Department Modal
  const openCreateModal = () => {
    setEditingDept(null);
    setDeptForm({
      name: '',
      code: '',
      description: '',
      headName: '',
      headEmail: '',
      contactInfo: '',
    });
    setDeptModalMsg({ type: '', text: '' });
    setShowDeptModal(true);
  };

  const openEditModal = (dept) => {
    setEditingDept(dept);
    setDeptForm({
      name: dept.name || '',
      code: dept.code || '',
      description: dept.description || '',
      headName: dept.headName || '',
      headEmail: dept.headEmail || '',
      contactInfo: dept.contactInfo || '',
    });
    setDeptModalMsg({ type: '', text: '' });
    setShowDeptModal(true);
  };

  const handleSaveDepartment = async (e) => {
    e.preventDefault();
    setDeptModalMsg({ type: '', text: '' });
    if (!deptForm.name.trim()) {
      setDeptModalMsg({ type: 'error', text: 'Department name is required.' });
      return;
    }

    try {
      setSavingDept(true);
      if (editingDept) {
        await axios.patch(`${API_BASE_URL}/departments/${editingDept.id}`, deptForm);
        setBannerMsg({ type: 'success', text: `Department "${deptForm.name}" updated successfully.` });
      } else {
        await axios.post(`${API_BASE_URL}/departments`, deptForm);
        setBannerMsg({ type: 'success', text: `Department "${deptForm.name}" created successfully.` });
      }

      setShowDeptModal(false);
      if (onRefreshDepartments) onRefreshDepartments();
      if (selectedDeptId) fetchDepartmentDetail(selectedDeptId);
    } catch (err) {
      setDeptModalMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to save department.',
      });
    } finally {
      setSavingDept(false);
    }
  };

  const handleDeleteOrArchiveDept = async (dept, mode = 'archive') => {
    const confirmMsg =
      mode === 'delete'
        ? `Permanently delete department "${dept.name}"? This is only permitted if 0 employees and 0 documents remain attached.`
        : `Archive department "${dept.name}"? Existing history is preserved.`;

    if (!window.confirm(confirmMsg)) return;

    try {
      setBannerMsg({ type: '', text: '' });
      const res = await axios.delete(`${API_BASE_URL}/departments/${dept.id}?mode=${mode}`);
      setBannerMsg({
        type: 'success',
        text:
          res.data?.action === 'deleted'
            ? `Department "${dept.name}" permanently deleted.`
            : `Department "${dept.name}" archived.`,
      });
      if (selectedDeptId === dept.id && res.data?.action === 'deleted') {
        setSelectedDeptId(null);
        setDeptDetail(null);
      } else if (selectedDeptId === dept.id) {
        fetchDepartmentDetail(dept.id);
      }
      if (onRefreshDepartments) onRefreshDepartments();
    } catch (err) {
      setBannerMsg({
        type: 'error',
        text: err.response?.data?.error || 'Could not remove department.',
      });
    }
  };

  const handleRestoreDepartment = async (dept) => {
    try {
      await axios.patch(`${API_BASE_URL}/departments/${dept.id}`, { status: 'Active' });
      setBannerMsg({ type: 'success', text: `Department "${dept.name}" restored to Active status.` });
      if (onRefreshDepartments) onRefreshDepartments();
      if (selectedDeptId === dept.id) fetchDepartmentDetail(dept.id);
    } catch (err) {
      setBannerMsg({ type: 'error', text: err.response?.data?.error || 'Failed to restore department.' });
    }
  };

  // Department Document Upload, Preview, Download, Delete
  const handleUploadDeptDocument = async (e) => {
    e.preventDefault();
    if (!selectedDeptFile || !selectedDeptId) {
      setUploadDocMsg({ type: 'error', text: 'Please select a file to upload.' });
      return;
    }

    try {
      setUploadingDeptDoc(true);
      setUploadDocMsg({ type: '', text: '' });

      const formData = new FormData();
      formData.append('file', selectedDeptFile);
      formData.append('category', docForm.category);
      formData.append('documentName', docForm.documentName.trim() || selectedDeptFile.name);
      formData.append('description', docForm.description.trim());

      await axios.post(`${API_BASE_URL}/departments/${selectedDeptId}/documents`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      setUploadDocMsg({ type: 'success', text: `Uploaded "${selectedDeptFile.name}" securely to Supabase Storage.` });
      setSelectedDeptFile(null);
      setDocForm({ documentName: '', category: 'Department Policy', description: '' });

      setTimeout(() => {
        setShowUploadDocModal(false);
        setUploadDocMsg({ type: '', text: '' });
      }, 900);

      fetchDepartmentDetail(selectedDeptId);
      if (onRefreshDepartments) onRefreshDepartments();
    } catch (err) {
      setUploadDocMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to upload department document.',
      });
    } finally {
      setUploadingDeptDoc(false);
    }
  };

  const handlePreviewDeptDoc = async (doc) => {
    try {
      const res = await axios.get(`${API_BASE_URL}/departments/documents/${doc.id}/signed-url`);
      if (res.data?.signedUrl) {
        window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
        return;
      }
    } catch (_) {}
    alert('Unable to generate signed URL for document preview.');
  };

  const handleDownloadDeptDoc = async (doc) => {
    try {
      const res = await axios.get(`${API_BASE_URL}/departments/documents/${doc.id}/signed-url`);
      if (res.data?.signedUrl) {
        const a = document.createElement('a');
        a.href = res.data.signedUrl;
        a.download = doc.originalFileName || doc.documentName || 'document';
        a.target = '_blank';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }
    } catch (_) {}
    alert('Unable to generate signed URL for download.');
  };

  const handleDeleteDeptDoc = async (doc) => {
    if (!window.confirm(`Delete department document "${doc.originalFileName || doc.documentName}"?`)) return;
    try {
      await axios.delete(`${API_BASE_URL}/departments/documents/${doc.id}`);
      setBannerMsg({ type: 'success', text: `Deleted "${doc.originalFileName}".` });
      fetchDepartmentDetail(selectedDeptId);
      if (onRefreshDepartments) onRefreshDepartments();
    } catch (err) {
      setBannerMsg({ type: 'error', text: err.response?.data?.error || 'Failed to delete document.' });
    }
  };

  // HRD Employee Document Actions
  const getHrdTypeOptions = (category) => {
    switch (category) {
      case 'Government ID Proof':
        return ['Aadhaar Card', 'Passport', 'Driving License', 'Voter ID', 'Other Government ID'];
      case 'PAN Card':
        return ['PAN Card'];
      case 'Offer Letter':
        return ['Offer Letter', 'Appointment Letter', 'Employment Agreement', 'Joining Letter'];
      case 'Resume':
        return ['Resume / CV'];
      default:
        return ['Educational Certificates', 'Experience Letter', 'Relieving Letter', 'Address Proof', 'Other Supporting Documents'];
    }
  };

  const handleHrdUploadSubmit = async (e) => {
    e.preventDefault();
    if (!hrdSelectedFile || !selectedHrdEmp) {
      setHrdUploadMsg({ type: 'error', text: 'Please select a file.' });
      return;
    }

    try {
      setHrdUploading(true);
      setHrdUploadMsg({ type: '', text: '' });

      const formData = new FormData();
      formData.append('file', hrdSelectedFile);
      formData.append('employeeId', selectedHrdEmp.userId);
      formData.append('category', hrdUploadForm.category);
      formData.append('documentType', hrdUploadForm.documentType);
      formData.append('visibility', hrdUploadForm.visibility);
      formData.append('description', hrdUploadForm.description);
      formData.append('uploadedBy', 'HR Admin');

      await axios.post(`${API_BASE_URL}/admin/employee-documents`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      setHrdUploadMsg({ type: 'success', text: `Document uploaded to ${selectedHrdEmp.employeeCode} folder.` });
      setHrdSelectedFile(null);
      setHrdUploadForm((prev) => ({ ...prev, description: '' }));
      setTimeout(() => {
        setShowHrdUploadModal(false);
        setHrdUploadMsg({ type: '', text: '' });
      }, 900);

      await fetchSingleHrdEmployeeDocs(selectedHrdEmp);
      await fetchHrdOverview();
      if (onRefreshDepartments) onRefreshDepartments();
    } catch (err) {
      setHrdUploadMsg({ type: 'error', text: err.response?.data?.error || 'Failed to upload document.' });
    } finally {
      setHrdUploading(false);
    }
  };

  const handleHrdPreview = async (doc) => {
    const fileId = doc.id || doc.documentId;
    try {
      const res = await axios.get(`${API_BASE_URL}/admin/employee-documents/${fileId}/signed-url`);
      if (res.data?.signedUrl) {
        window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
        return;
      }
    } catch (_) {}
    alert('Failed to generate signed URL.');
  };

  const handleHrdDownload = async (doc) => {
    const fileId = doc.id || doc.documentId;
    try {
      const res = await axios.get(`${API_BASE_URL}/admin/employee-documents/${fileId}/signed-url`);
      if (res.data?.signedUrl) {
        const a = document.createElement('a');
        a.href = res.data.signedUrl;
        a.download = doc.originalFileName || doc.documentName || 'document';
        a.target = '_blank';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }
    } catch (_) {}
    alert('Failed to generate signed download link.');
  };

  const handleHrdReplaceTrigger = (doc) => {
    setHrdReplacingDoc(doc);
    if (hrdReplaceInputRef.current) {
      hrdReplaceInputRef.current.value = '';
      hrdReplaceInputRef.current.click();
    }
  };

  const handleHrdReplaceSelected = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !hrdReplacingDoc) return;
    if (!window.confirm(`Replace "${hrdReplacingDoc.originalFileName}" with "${file.name}"?`)) {
      setHrdReplacingDoc(null);
      return;
    }

    try {
      setHrdReplacing(true);
      const formData = new FormData();
      formData.append('file', file);
      await axios.post(
        `${API_BASE_URL}/admin/employee-documents/${hrdReplacingDoc.id || hrdReplacingDoc.documentId}/replace`,
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
      );
      setBannerMsg({ type: 'success', text: `Document replaced with "${file.name}".` });
      setHrdReplacingDoc(null);
      await fetchSingleHrdEmployeeDocs(selectedHrdEmp);
      await fetchHrdOverview();
    } catch (err) {
      setBannerMsg({ type: 'error', text: err.response?.data?.error || 'Failed to replace document.' });
    } finally {
      setHrdReplacing(false);
    }
  };

  const handleHrdToggleVisibility = async (doc) => {
    const newVis = doc.visibility === 'Admin_Only' ? 'Shared_With_Employee' : 'Admin_Only';
    try {
      await axios.patch(`${API_BASE_URL}/admin/employee-documents/${doc.id || doc.documentId}/visibility`, {
        visibility: newVis,
      });
      await fetchSingleHrdEmployeeDocs(selectedHrdEmp);
    } catch (err) {
      alert('Failed to update document visibility.');
    }
  };

  const handleHrdDeleteDoc = async (doc) => {
    if (!window.confirm(`Delete "${doc.originalFileName || doc.documentName}"?`)) return;
    try {
      await axios.delete(`${API_BASE_URL}/admin/employee-documents/${doc.id || doc.documentId}`);
      await fetchSingleHrdEmployeeDocs(selectedHrdEmp);
      await fetchHrdOverview();
      if (onRefreshDepartments) onRefreshDepartments();
    } catch (err) {
      alert('Failed to delete document.');
    }
  };

  // Filtered departments for landing page
  const filteredDepartments = departments.filter((dept) => {
    const matchesStatus = statusFilter === 'All' || (dept.status || 'Active') === statusFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesQuery =
      !q ||
      dept.name.toLowerCase().includes(q) ||
      dept.code.toLowerCase().includes(q) ||
      (dept.description || '').toLowerCase().includes(q) ||
      (dept.headName || '').toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  // Filtered HRD employee rows
  const filteredHrdEmployees = hrdOverview.filter((emp) => {
    const matchesStatus = hrdStatusFilter === 'All' || emp.completionStatus === hrdStatusFilter;
    const matchesDept = hrdDeptFilter === 'All' || (emp.department || 'IT') === hrdDeptFilter;
    const q = hrdSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      emp.name.toLowerCase().includes(q) ||
      emp.employeeCode.toLowerCase().includes(q) ||
      emp.email.toLowerCase().includes(q);
    return matchesStatus && matchesDept && matchesSearch;
  });

  // =========================================================================
  // RENDER: DETAIL VIEW WHEN A DEPARTMENT IS SELECTED
  // =========================================================================
  if (selectedDeptId && deptDetail) {
    return (
      <div className="formal-view-container">
        <input
          type="file"
          ref={hrdReplaceInputRef}
          style={{ display: 'none' }}
          accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.txt,.csv"
          onChange={handleHrdReplaceSelected}
        />

        {bannerMsg.text && (
          <div className={`settings-alert ${bannerMsg.type}`} style={{ marginBottom: '16px' }}>
            <span>{bannerMsg.text}</span>
            <button
              type="button"
              onClick={() => setBannerMsg({ type: '', text: '' })}
              style={{ marginLeft: '12px', background: 'transparent', border: 'none', cursor: 'pointer', fontWeight: '700' }}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Department Detail Header Card */}
        <div className="card dept-detail-header-card">
          <div className="dept-detail-breadcrumb-row">
            <button
              type="button"
              className="btn-back-depts"
              onClick={() => {
                setSelectedDeptId(null);
                setDeptDetail(null);
                setSelectedHrdEmp(null);
                setDetailTab('overview');
              }}
            >
              All Departments
            </button>
            <span className="crumb-sep">/</span>
            <span className="crumb-current">{deptDetail.name}</span>
          </div>

          <div className="dept-detail-hero-row">
            <div>
              <div className="dept-hero-title-wrap">
                <h2>{deptDetail.name}</h2>
                <span className="dept-code-pill">{deptDetail.code}</span>
                <span className={`emp-status-badge ${(deptDetail.status || 'Active').toLowerCase()}`}>
                  {deptDetail.status || 'Active'}
                </span>
              </div>
              <p className="dept-hero-desc">{deptDetail.description || 'No description provided.'}</p>
              <div className="dept-hero-meta-grid">
                <div>
                  <span className="meta-lbl">Department Head:</span>
                  <strong>{deptDetail.headName || 'Not assigned'}</strong>
                  {deptDetail.headEmail && <span className="meta-sub"> ({deptDetail.headEmail})</span>}
                </div>
                <div>
                  <span className="meta-lbl">Contact:</span>
                  <strong>{deptDetail.contactInfo || '—'}</strong>
                </div>
                <div>
                  <span className="meta-lbl">Employees:</span>
                  <strong>{deptDetail.employeeCount}</strong>
                </div>
                <div>
                  <span className="meta-lbl">Documents:</span>
                  <strong>{deptDetail.documentCount}</strong>
                </div>
                <div>
                  <span className="meta-lbl">Created:</span>
                  <span>{formatDate(deptDetail.createdAt) || '—'}</span>
                </div>
                <div>
                  <span className="meta-lbl">Updated:</span>
                  <span>{formatDate(deptDetail.updatedAt) || '—'}</span>
                </div>
              </div>
            </div>

            <div className="dept-hero-actions">
              <button type="button" className="btn-secondary-outline" onClick={() => openEditModal(deptDetail)}>
                Edit Department
              </button>
              <button
                type="button"
                className="btn-primary"
                style={{ width: 'auto', padding: '10px 18px' }}
                onClick={() => {
                  setDocForm({
                    documentName: '',
                    category: getDefaultUploadCategoryForDept(deptDetail),
                    description: '',
                  });
                  setSelectedDeptFile(null);
                  setUploadDocMsg({ type: '', text: '' });
                  setShowUploadDocModal(true);
                }}
              >
                + Upload Department Document
              </button>
            </div>
          </div>

          {/* Detail Section Tabs */}
          <div className="dept-detail-tabs">
            <button
              type="button"
              className={`dept-tab-btn ${detailTab === 'overview' ? 'active' : ''}`}
              onClick={() => {
                setDetailTab('overview');
                setSelectedHrdEmp(null);
              }}
            >
              Overview
            </button>
            <button
              type="button"
              className={`dept-tab-btn ${detailTab === 'documents' ? 'active' : ''}`}
              onClick={() => {
                setDetailTab('documents');
                setSelectedHrdEmp(null);
              }}
            >
              Department Documents ({deptDetail.documents?.length || 0})
            </button>
            <button
              type="button"
              className={`dept-tab-btn ${detailTab === 'employees' ? 'active' : ''}`}
              onClick={() => {
                setDetailTab('employees');
                setSelectedHrdEmp(null);
              }}
            >
              Department Employees ({deptDetail.employees?.length || 0})
            </button>
            {deptDetail.isHRD && (
              <>
                <button
                  type="button"
                  className={`dept-tab-btn hrd-tab ${detailTab === 'hrd-docs' ? 'active' : ''}`}
                  onClick={() => {
                    setDetailTab('hrd-docs');
                    setSelectedHrdEmp(null);
                    fetchHrdOverview();
                  }}
                >
                  Employee Documents (HRD)
                </button>
                <button
                  type="button"
                  className={`dept-tab-btn hrd-tab ${detailTab === 'hrd-interns' ? 'active' : ''}`}
                  onClick={() => {
                    setDetailTab('hrd-interns');
                    setSelectedHrdEmp(null);
                    fetchHrdCategorizedEmployees();
                  }}
                >
                  Intern Employees
                </button>
                <button
                  type="button"
                  className={`dept-tab-btn hrd-tab ${detailTab === 'hrd-experienced' ? 'active' : ''}`}
                  onClick={() => {
                    setDetailTab('hrd-experienced');
                    setSelectedHrdEmp(null);
                    fetchHrdCategorizedEmployees();
                  }}
                >
                  Experienced Employees
                </button>
              </>
            )}
          </div>
        </div>

        {/* DETAIL TAB 1: OVERVIEW */}
        {detailTab === 'overview' && (
          <div className="dept-overview-grid">
            <div className="card">
              <h3 className="section-card-title">Department Overview</h3>
              <div className="dept-kv-list">
                <div className="dept-kv-row">
                  <span>Department Name</span>
                  <strong>{deptDetail.name}</strong>
                </div>
                <div className="dept-kv-row">
                  <span>Department Code</span>
                  <strong>{deptDetail.code}</strong>
                </div>
                <div className="dept-kv-row">
                  <span>Department Head</span>
                  <strong>{deptDetail.headName || '—'}</strong>
                </div>
                <div className="dept-kv-row">
                  <span>Head Email</span>
                  <span>{deptDetail.headEmail || '—'}</span>
                </div>
                <div className="dept-kv-row">
                  <span>Department Contact</span>
                  <span>{deptDetail.contactInfo || '—'}</span>
                </div>
                <div className="dept-kv-row">
                  <span>Total Assigned Staff</span>
                  <strong>{deptDetail.employeeCount} Employees</strong>
                </div>
                <div className="dept-kv-row">
                  <span>Stored Documents</span>
                  <strong>{deptDetail.documentCount} Files (Private Storage)</strong>
                </div>
              </div>
            </div>

            <div className="card">
              <h3 className="section-card-title">Quick Management</h3>
              <p style={{ fontSize: '13px', color: '#64748B', marginBottom: '16px', lineHeight: '1.5' }}>
                Internal policies, standard operating procedures, and training files uploaded here are isolated exclusively to {deptDetail.name} inside private Supabase Storage.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setDetailTab('documents')}
                >
                  Open Department Document Repository
                </button>
                <button
                  type="button"
                  className="btn-secondary-outline"
                  onClick={() => setDetailTab('employees')}
                >
                  View Department Employees ({deptDetail.employeeCount})
                </button>
                {deptDetail.isHRD && (
                  <button
                    type="button"
                    className="btn-hrd-compliance"
                    onClick={() => {
                      setDetailTab('hrd-docs');
                      fetchHrdOverview();
                    }}
                  >
                    Open HRD Employee Documents & Compliance Hub
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* DETAIL TAB 2: DEPARTMENT & TASK DOCUMENTS */}
        {detailTab === 'documents' && (
          <div className="card">
            <div className="dept-scope-header">
              <div>
                <h4 style={{ margin: '0 0 4px 0', fontSize: '15px', color: '#0F172A' }}>
                  {deptDetail.name} Document Storage (`department-documents/{deptDetail.code}/`)
                </h4>
                <p style={{ margin: 0, fontSize: '12.5px', color: '#64748B' }}>
                  Separates internal department files (`department-files/`) from task deliverables and briefs (`task-documents/`). Employee personal IDs remain isolated in HRD.
                </p>
              </div>
              <div className="filter-pills">
                {[
                  { key: 'All', label: 'All Department Docs' },
                  { key: 'department-files', label: 'Department Files' },
                  { key: 'task-documents', label: 'Task Documents' },
                ].map((sc) => (
                  <button
                    key={sc.key}
                    type="button"
                    className={docScope === sc.key ? 'pill active' : 'pill'}
                    onClick={() => setDocScope(sc.key)}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="dept-docs-toolbar">
              <div className="dept-docs-filters">
                <input
                  type="text"
                  className="formal-search-input"
                  placeholder="Search department or task documents..."
                  value={docSearch}
                  onChange={(e) => setDocSearch(e.target.value)}
                />
                <select
                  className="formal-select"
                  value={docCategory}
                  onChange={(e) => setDocCategory(e.target.value)}
                  style={{ width: 'auto' }}
                >
                  {getCategoriesForDept(deptDetail).map((cat) => (
                    <option key={cat} value={cat}>
                      {cat === 'All' ? 'All Categories' : cat}
                    </option>
                  ))}
                </select>
                <select
                  className="formal-select"
                  value={docSort}
                  onChange={(e) => setDocSort(e.target.value)}
                  style={{ width: 'auto' }}
                >
                  <option value="newest">Newest First</option>
                  <option value="oldest">Oldest First</option>
                </select>
              </div>
              <button
                type="button"
                className="btn-primary"
                style={{ width: 'auto', padding: '10px 18px' }}
                onClick={() => {
                  setDocForm({
                    documentName: '',
                    category: getDefaultUploadCategoryForDept(deptDetail, docScope),
                    description: '',
                  });
                  setSelectedDeptFile(null);
                  setUploadDocMsg({ type: '', text: '' });
                  setShowUploadDocModal(true);
                }}
              >
                + Upload Document
              </button>
            </div>

            {loadingDetail ? (
              <p className="empty-state">Loading department documents...</p>
            ) : !deptDetail.documents || deptDetail.documents.length === 0 ? (
              <div className="dept-empty-panel">
                <h4>No documents uploaded for {deptDetail.name} in this view</h4>
                <p>Upload department files or assign tasks in {deptDetail.code} with attachments to populate `department-documents/{deptDetail.code}/`.</p>
              </div>
            ) : (
              <div className="table-responsive">
                <table className="formal-table">
                  <thead>
                    <tr>
                      <th>Document Name</th>
                      <th>Folder / Scope</th>
                      <th>Category / Task Link</th>
                      <th>Uploaded By</th>
                      <th>Upload Date</th>
                      <th>File Size / Type</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deptDetail.documents.map((doc) => {
                      const badge = getFileTypeBadge(doc.fileType, doc.originalFileName);
                      const scopeLabel = doc.documentScope === 'task-documents' ? 'task-documents/' : 'department-files/';
                      return (
                        <tr key={doc.id}>
                          <td>
                            <div style={{ fontWeight: '600', color: '#0F172A' }}>{doc.documentName}</div>
                            {doc.originalFileName !== doc.documentName && (
                              <div style={{ fontSize: '11.5px', color: '#64748B' }}>{doc.originalFileName}</div>
                            )}
                            {doc.description && (
                              <div style={{ fontSize: '12px', color: '#475569', marginTop: '2px' }}>{doc.description}</div>
                            )}
                          </td>
                          <td>
                            <span
                              className={`dept-scope-badge ${doc.documentScope === 'task-documents' ? 'task' : 'dept'}`}
                              title={doc.storagePath}
                            >
                              {deptDetail.code}/{scopeLabel}
                            </span>
                          </td>
                          <td>
                            <span className="dept-doc-cat-badge">{doc.category}</span>
                            {doc.taskId && (
                              <div style={{ fontSize: '11.5px', color: '#242052', marginTop: '4px', fontWeight: '600' }}>
                                Task: {doc.taskTitle || `#${doc.taskId}`}
                              </div>
                            )}
                          </td>
                          <td>
                            <div>{doc.uploadedBy}</div>
                            {doc.uploadedRole && (
                              <div style={{ fontSize: '11px', color: '#64748B', textTransform: 'capitalize' }}>
                                ({doc.uploadedRole})
                              </div>
                            )}
                          </td>
                          <td>{formatDate(doc.uploadedAt)}</td>
                          <td>
                            <span className="proof-ext-badge" style={{ marginRight: '6px' }}>{badge.text}</span>
                            <span style={{ fontSize: '12px', color: '#64748B' }}>{formatFileSize(doc.fileSize)}</span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="btn-tbl-sm"
                                onClick={() => handlePreviewDeptDoc(doc)}
                              >
                                Preview
                              </button>
                              <button
                                type="button"
                                className="btn-tbl-sm"
                                onClick={() => handleDownloadDeptDoc(doc)}
                              >
                                Download
                              </button>
                              <button
                                type="button"
                                className="btn-tbl-sm danger"
                                onClick={() => handleDeleteDeptDoc(doc)}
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

        {/* DETAIL TAB 3: DEPARTMENT EMPLOYEES */}
        {detailTab === 'employees' && (
          <div className="card">
            <h3 className="section-card-title" style={{ marginBottom: '16px' }}>
              Employees Assigned to {deptDetail.name} ({deptDetail.employees?.length || 0})
            </h3>
            {!deptDetail.employees || deptDetail.employees.length === 0 ? (
              <div className="dept-empty-panel">
                <h4>No employees currently assigned to {deptDetail.name}</h4>
                <p>Assign or reassign employees from the Employee Directory or Employee Profile Modal.</p>
              </div>
            ) : (
              <div className="table-responsive">
                <table className="formal-table">
                  <thead>
                    <tr>
                      <th>Employee ID</th>
                      <th>Name</th>
                      <th>Position</th>
                      <th>Official Email</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deptDetail.employees.map((emp) => (
                      <tr key={emp.userId}>
                        <td style={{ fontFamily: 'monospace', fontWeight: '600' }}>{emp.employeeCode}</td>
                        <td style={{ fontWeight: '600' }}>{emp.name}</td>
                        <td>{emp.position || 'Team Specialist'}</td>
                        <td>{emp.email}</td>
                        <td>
                          <span className={`emp-status-badge ${(emp.accountStatus || 'Active').toLowerCase().replace(/\s+/g, '-')}`}>
                            {emp.accountStatus || 'Active'}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '8px' }}>
                            {onOpenEmployeeProfile && (
                              <>
                                <button
                                  type="button"
                                  className="btn-tbl-sm"
                                  onClick={() => onOpenEmployeeProfile(emp, 'personal')}
                                >
                                  View Profile
                                </button>
                                <button
                                  type="button"
                                  className="btn-tbl-sm"
                                  onClick={() => onOpenEmployeeProfile(emp, 'documents')}
                                >
                                  Employee Docs
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* DETAIL TAB 4: HRD EMPLOYEE DOCUMENTS HUB (ONLY FOR HRD DEPARTMENT) */}
        {detailTab === 'hrd-docs' && deptDetail.isHRD && (
          <div className="card">
            {!selectedHrdEmp ? (
              <>
                <div className="hrd-hub-header">
                  <div>
                    <h3 className="section-card-title">HRD Employee Document Management</h3>
                    <p style={{ fontSize: '13px', color: '#64748B', margin: '4px 0 0 0' }}>
                      Confidential employee records organized under individual folders in Supabase Storage (`employee-documents/&lt;EMP-ID&gt;/`). Restricted strictly to Admin / authorized HR.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary-outline"
                    onClick={fetchHrdOverview}
                    disabled={loadingHrd}
                  >
                    {loadingHrd ? 'Refreshing...' : 'Refresh Records'}
                  </button>
                </div>

                {/* Compliance Filters */}
                <div className="hrd-filters-bar">
                  <div className="filter-pills">
                    {[
                      { key: 'All', label: 'All Employees' },
                      { key: 'Complete', label: 'Complete' },
                      { key: 'Partial', label: 'Partial' },
                      { key: 'Missing', label: 'Missing Docs' },
                    ].map((f) => (
                      <button
                        key={f.key}
                        type="button"
                        className={hrdStatusFilter === f.key ? 'pill active' : 'pill'}
                        onClick={() => setHrdStatusFilter(f.key)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="hrd-search-group">
                    <select
                      className="formal-select"
                      value={hrdDeptFilter}
                      onChange={(e) => setHrdDeptFilter(e.target.value)}
                      style={{ width: 'auto' }}
                    >
                      <option value="All">All Departments</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.code}>
                          {d.name} ({d.code})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      className="formal-search-input"
                      placeholder="Search by Employee Name or ID..."
                      value={hrdSearch}
                      onChange={(e) => setHrdSearch(e.target.value)}
                    />
                  </div>
                </div>

                {loadingHrd ? (
                  <p className="empty-state">Loading HRD document compliance status...</p>
                ) : filteredHrdEmployees.length === 0 ? (
                  <div className="dept-empty-panel">
                    <h4>No matching employees found</h4>
                    <p>Adjust your search or document completion status filter.</p>
                  </div>
                ) : (
                  <div className="table-responsive">
                    <table className="formal-table">
                      <thead>
                        <tr>
                          <th>Employee Name</th>
                          <th>Employee ID</th>
                          <th>Department</th>
                          <th>Available Documents</th>
                          <th>Missing Documents</th>
                          <th>Last Uploaded</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredHrdEmployees.map((emp) => (
                          <tr key={emp.userId}>
                            <td>
                              <div style={{ fontWeight: '700', color: '#0F172A' }}>{emp.name}</div>
                              <div style={{ fontSize: '12px', color: '#64748B' }}>{emp.email}</div>
                            </td>
                            <td style={{ fontFamily: 'monospace', fontWeight: '600' }}>{emp.employeeCode}</td>
                            <td>
                              <span className={`dept-badge ${(emp.department || 'IT').toLowerCase()}`}>
                                {emp.department || 'IT'}
                              </span>
                            </td>
                            <td>
                              {emp.availableDocuments.length > 0 ? (
                                <div className="hrd-doc-pill-list">
                                  {emp.availableDocuments.map((c) => (
                                    <span key={c} className="hrd-pill available">{c}</span>
                                  ))}
                                </div>
                              ) : (
                                <span style={{ fontSize: '12px', color: '#94A3B8' }}>None uploaded</span>
                              )}
                            </td>
                            <td>
                              {emp.missingDocuments.length > 0 ? (
                                <div className="hrd-doc-pill-list">
                                  {emp.missingDocuments.map((c) => (
                                    <span key={c} className="hrd-pill missing">{c}</span>
                                  ))}
                                </div>
                              ) : (
                                <span className="hrd-pill complete">All Required Complete</span>
                              )}
                            </td>
                            <td>{emp.lastUploadedDate ? formatDate(emp.lastUploadedDate) : '—'}</td>
                            <td>
                              <button
                                type="button"
                                className="btn-tbl-sm primary"
                                onClick={() => {
                                  setSelectedHrdEmp(emp);
                                  setHrdSubViewTab('files');
                                  fetchSingleHrdEmployeeDocs(emp);
                                }}
                              >
                                Manage Docs ({emp.totalDocuments})
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              /* DEDICATED HRD EMPLOYEE DOCUMENT COLLECTION VIEW */
              <div className="hrd-employee-doc-workspace">
                <div className="dept-detail-breadcrumb-row" style={{ marginBottom: '14px' }}>
                  <button
                    type="button"
                    className="btn-back-depts"
                    onClick={() => setSelectedHrdEmp(null)}
                  >
                    Back to Employee List
                  </button>
                  <span className="crumb-sep">/</span>
                  <span className="crumb-current">{selectedHrdEmp.name} ({selectedHrdEmp.employeeCode})</span>
                </div>

                <div className="hrd-emp-banner">
                  <div>
                    <h3 style={{ margin: '0 0 4px 0', color: '#0F172A' }}>
                      {selectedHrdEmp.name} — Confidential HRD Folder
                    </h3>
                    <div style={{ fontSize: '13px', color: '#475569' }}>
                      Employee ID: <strong style={{ fontFamily: 'monospace' }}>{selectedHrdEmp.employeeCode}</strong> • Department: <strong>{selectedHrdEmp.department}</strong> • Storage Path: <code style={{ background: '#E2E8F0', padding: '2px 6px', borderRadius: '4px' }}>employee-documents/{selectedHrdEmp.employeeCode}/</code>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ width: 'auto', padding: '9px 16px' }}
                      onClick={() => {
                        setHrdUploadForm({
                          category: 'Government ID Proof',
                          documentType: 'Aadhaar Card',
                          visibility: 'Shared_With_Employee',
                          description: '',
                        });
                        setHrdSelectedFile(null);
                        setHrdUploadMsg({ type: '', text: '' });
                        setShowHrdUploadModal(true);
                      }}
                    >
                      + Upload Employee Document
                    </button>
                  </div>
                </div>

                {/* 5 Required Document Category Checklist Cards */}
                <div className="hrd-checklist-grid">
                  {HRD_REQUIRED_CATEGORIES.map((cat) => {
                    const catDocs = hrdEmpDocs.filter((d) => classifyEmployeeDocBucket(d) === cat);
                    const hasDoc = catDocs.length > 0;
                    const isOptional = cat === 'Other Employee Documents';
                    return (
                      <div key={cat} className={`hrd-cat-status-card ${hasDoc ? 'present' : isOptional ? 'optional' : 'missing'}`}>
                        <div className="cat-status-top">
                          <span className="cat-name">{cat}</span>
                          <span className={`cat-badge ${hasDoc ? 'ok' : isOptional ? 'opt' : 'warn'}`}>
                            {hasDoc ? `${catDocs.length} Uploaded` : isOptional ? 'Optional' : 'Missing'}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn-cat-quick-upload"
                          onClick={() => {
                            const opts = getHrdTypeOptions(cat);
                            setHrdUploadForm({
                              category: cat,
                              documentType: opts[0],
                              visibility: 'Shared_With_Employee',
                              description: '',
                            });
                            setHrdSelectedFile(null);
                            setHrdUploadMsg({ type: '', text: '' });
                            setShowHrdUploadModal(true);
                          }}
                        >
                          + Upload {cat}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Files vs History Sub-tabs */}
                <div className="dept-detail-tabs" style={{ marginTop: '20px', marginBottom: '16px' }}>
                  <button
                    type="button"
                    className={`dept-tab-btn ${hrdSubViewTab === 'files' ? 'active' : ''}`}
                    onClick={() => setHrdSubViewTab('files')}
                  >
                    Employee Documents ({hrdEmpDocs.length})
                  </button>
                  <button
                    type="button"
                    className={`dept-tab-btn ${hrdSubViewTab === 'history' ? 'active' : ''}`}
                    onClick={() => setHrdSubViewTab('history')}
                  >
                    Upload & Access History ({hrdEmpLogs.length})
                  </button>
                </div>

                {hrdSubViewTab === 'files' ? (
                  loadingHrdEmpDocs ? (
                    <p className="empty-state">Loading employee documents...</p>
                  ) : hrdEmpDocs.length === 0 ? (
                    <div className="dept-empty-panel">
                      <h4>No documents stored yet for {selectedHrdEmp.name}</h4>
                      <p>Upload Government ID Proof, PAN Card, Offer Letter, Resume, or Other supporting documents above.</p>
                    </div>
                  ) : (
                    <div className="table-responsive">
                      <table className="formal-table">
                        <thead>
                          <tr>
                            <th>Document Name</th>
                            <th>Category / Type</th>
                            <th>Storage Path</th>
                            <th>Visibility</th>
                            <th>Uploaded</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {hrdEmpDocs.map((doc) => {
                            const docId = doc.id || doc.documentId;
                            const isShared = doc.visibility === 'Shared_With_Employee';
                            return (
                              <tr key={docId}>
                                <td>
                                  <div style={{ fontWeight: '600' }}>{doc.originalFileName || doc.documentName}</div>
                                  <div style={{ fontSize: '12px', color: '#64748B' }}>{formatFileSize(doc.fileSize)}</div>
                                  {doc.description && <div style={{ fontSize: '11.5px', color: '#475569' }}>{doc.description}</div>}
                                </td>
                                <td>
                                  <div style={{ fontWeight: '600', fontSize: '12.5px' }}>{classifyEmployeeDocBucket(doc)}</div>
                                  <div style={{ fontSize: '11.5px', color: '#64748B' }}>{doc.documentType}</div>
                                </td>
                                <td style={{ fontFamily: 'monospace', fontSize: '11px', color: '#475569', maxWidth: '220px', wordBreak: 'break-all' }}>
                                  {doc.cloudStoragePath || 'employee-documents'}
                                </td>
                                <td>
                                  <span className={`doc-visibility-tag ${isShared ? 'shared' : 'private'}`}>
                                    {isShared ? 'Shared with Employee' : 'Admin Only'}
                                  </span>
                                </td>
                                <td>{formatDate(doc.uploadedDate)}</td>
                                <td>
                                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                    <button type="button" className="btn-tbl-sm" onClick={() => handleHrdPreview(doc)}>
                                      Preview
                                    </button>
                                    <button type="button" className="btn-tbl-sm" onClick={() => handleHrdDownload(doc)}>
                                      Download
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-tbl-sm"
                                      disabled={hrdReplacing}
                                      onClick={() => handleHrdReplaceTrigger(doc)}
                                    >
                                      Replace
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-tbl-sm"
                                      onClick={() => handleHrdToggleVisibility(doc)}
                                    >
                                      {isShared ? 'Make Private' : 'Share'}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-tbl-sm danger"
                                      onClick={() => handleHrdDeleteDoc(doc)}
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
                  )
                ) : (
                  <div className="audit-timeline">
                    {hrdEmpLogs.length === 0 ? (
                      <p className="empty-state">No document history recorded yet.</p>
                    ) : (
                      hrdEmpLogs.map((log) => (
                        <div key={log.id || log.logId} className="audit-item">
                          <div className="audit-marker" />
                          <div className="audit-content">
                            <div className="audit-title-row">
                              <span className={`audit-action-badge ${String(log.action).toLowerCase()}`}>{log.action}</span>
                              <span className="audit-time">{new Date(log.timestamp).toLocaleString()}</span>
                            </div>
                            <p className="audit-details">{log.details}</p>
                            <div className="audit-performer">
                              By: <strong>{log.performedBy}</strong> ({log.performedRole})
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* MODAL: UPLOAD DEPARTMENT DOCUMENT */}
        {showUploadDocModal && (
          <div className="modal-overlay" onClick={() => setShowUploadDocModal(false)}>
            <div className="admin-settings-card" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <h3>Upload Department Document</h3>
                  <p>Store internal document under {deptDetail.name} in private Supabase Storage</p>
                </div>
                <button className="btn-close" onClick={() => setShowUploadDocModal(false)}>Cancel</button>
              </div>
              {uploadDocMsg.text && <div className={`settings-alert ${uploadDocMsg.type}`}>{uploadDocMsg.text}</div>}
              <form onSubmit={handleUploadDeptDocument} className="settings-form">
                <div className="form-group">
                  <label>Document Category <span className="required-star">*</span></label>
                  <select
                    className="formal-select"
                    value={docForm.category}
                    onChange={(e) => setDocForm((p) => ({ ...p, category: e.target.value }))}
                    required
                  >
                    {getCategoriesForDept(deptDetail).filter((c) => c !== 'All').map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>Document Display Name</label>
                  <input
                    type="text"
                    value={docForm.documentName}
                    onChange={(e) => setDocForm((p) => ({ ...p, documentName: e.target.value }))}
                    placeholder="Defaults to uploaded filename if left blank"
                  />
                </div>
                <div className="form-group">
                  <label>Description (Optional)</label>
                  <input
                    type="text"
                    value={docForm.description}
                    onChange={(e) => setDocForm((p) => ({ ...p, description: e.target.value }))}
                    placeholder="Summary of policy, SOP, or template contents"
                  />
                </div>
                <div className="form-group">
                  <label>Select File <span className="required-star">*</span></label>
                  <input
                    type="file"
                    required
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.txt,.csv"
                    onChange={(e) => setSelectedDeptFile(e.target.files?.[0] || null)}
                  />
                </div>
                <div className="modal-actions">
                  <button type="button" className="btn-cancel" onClick={() => setShowUploadDocModal(false)}>Cancel</button>
                  <button type="submit" className="btn-save" disabled={uploadingDeptDoc}>
                    {uploadingDeptDoc ? 'Uploading...' : 'Upload Document'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* DETAIL TAB 5 & 6: HRD INTERN EMPLOYEES & EXPERIENCED EMPLOYEES */}
        {(detailTab === 'hrd-interns' || detailTab === 'hrd-experienced') && deptDetail.isHRD && (
          <div className="card">
            {(() => {
              const targetCat = detailTab === 'hrd-interns' ? 'INTERN' : 'EXPERIENCED';
              const catLabel = targetCat === 'INTERN' ? 'Intern Employees' : 'Experienced Employees';
              const q = hrdCatSearch.trim().toLowerCase();
              const list = hrdCatEmployees
                .filter((e) => (e.employeeCategory || 'EXPERIENCED') === targetCat)
                .filter(
                  (e) =>
                    !q ||
                    (e.name || '').toLowerCase().includes(q) ||
                    (e.employeeCode || '').toLowerCase().includes(q) ||
                    (e.department || '').toLowerCase().includes(q)
                );

              return (
                <>
                  <div className="hrd-hub-header">
                    <div>
                      <h3 className="section-card-title">HRD – {catLabel}</h3>
                      <p style={{ fontSize: '13px', color: '#64748B', margin: '4px 0 0 0' }}>
                        {targetCat === 'INTERN'
                          ? 'Manage Intern personal records, confidential parent emergency contacts, college details, and internship timelines (HR/Admin restricted).'
                          : 'Manage Experienced employee previous company records and confidential colleague references (HR/Admin restricted).'}
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <input
                        type="text"
                        className="formal-search-input"
                        placeholder={`Search ${catLabel.toLowerCase()}...`}
                        value={hrdCatSearch}
                        onChange={(e) => setHrdCatSearch(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-secondary-outline"
                        onClick={fetchHrdCategorizedEmployees}
                        disabled={loadingHrdCats}
                      >
                        {loadingHrdCats ? 'Loading...' : 'Refresh'}
                      </button>
                    </div>
                  </div>

                  {loadingHrdCats ? (
                    <p className="empty-state">Loading {catLabel.toLowerCase()}...</p>
                  ) : list.length === 0 ? (
                    <div className="dept-empty-panel">
                      <h4>No {catLabel} found</h4>
                      <p>
                        {targetCat === 'INTERN'
                          ? 'Select "Intern Employee" when creating an employee or edit an existing employee below to classify them as an Intern.'
                          : 'Experienced employees and migrated staff appear here.'}
                      </p>
                    </div>
                  ) : (
                    <div className="table-responsive">
                      <table className="formal-table">
                        <thead>
                          <tr>
                            <th>Employee ID</th>
                            <th>Employee Name</th>
                            <th>Department</th>
                            {targetCat === 'INTERN' ? (
                              <>
                                <th>College / Course</th>
                                <th>Internship Role & Period</th>
                                <th>Parent Contacts</th>
                              </>
                            ) : (
                              <>
                                <th>Latest Previous Company</th>
                                <th>Previous Role</th>
                                <th>References</th>
                              </>
                            )}
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {list.map((emp) => (
                            <tr key={emp.userId}>
                              <td style={{ fontFamily: 'monospace', fontWeight: '700' }}>{emp.employeeCode}</td>
                              <td>
                                <div style={{ fontWeight: '700', color: '#0F172A' }}>{emp.name}</div>
                                <div style={{ fontSize: '12px', color: '#64748B' }}>{emp.email}</div>
                              </td>
                              <td>
                                <span className={`dept-badge ${(emp.department || 'IT').toLowerCase()}`}>
                                  {emp.department || 'IT'}
                                </span>
                              </td>
                              {targetCat === 'INTERN' ? (
                                <>
                                  <td>
                                    <div style={{ fontWeight: '600' }}>{emp.internSummary?.collegeName || '— Not entered —'}</div>
                                    <div style={{ fontSize: '12px', color: '#64748B' }}>{emp.internSummary?.course || ''}</div>
                                  </td>
                                  <td>
                                    <div>{emp.internSummary?.internshipRole || emp.position || 'Intern'}</div>
                                    <div style={{ fontSize: '12px', color: '#64748B' }}>
                                      {emp.internSummary?.internshipStartDate
                                        ? `${emp.internSummary.internshipStartDate} → ${emp.internSummary.internshipEndDate || 'Ongoing'}`
                                        : '—'}
                                    </div>
                                  </td>
                                  <td>
                                    <span className={`hrd-pill ${emp.internSummary?.hasParentContacts ? 'complete' : 'missing'}`}>
                                      {emp.internSummary?.hasParentContacts ? 'On File (Private)' : 'Missing'}
                                    </span>
                                  </td>
                                </>
                              ) : (
                                <>
                                  <td>{emp.experienceSummary?.latestCompany || '—'}</td>
                                  <td>{emp.experienceSummary?.latestDesignation || '—'}</td>
                                  <td>
                                    <span className={`hrd-pill ${(emp.experienceSummary?.referencesCount || 0) >= 2 ? 'complete' : 'missing'}`}>
                                      {emp.experienceSummary?.referencesCount || 0} / 2 Provided
                                    </span>
                                  </td>
                                </>
                              )}
                              <td>
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn-tbl-sm primary"
                                    onClick={() => openEditHrdCategoryModal(emp)}
                                  >
                                    Edit {targetCat === 'INTERN' ? 'Intern' : 'Experience'} Details
                                  </button>
                                  {onOpenEmployeeProfile && (
                                    <button
                                      type="button"
                                      className="btn-tbl-sm"
                                      onClick={() => onOpenEmployeeProfile(emp, 'personal')}
                                    >
                                      View Profile
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {/* MODAL: EDIT HRD CATEGORY PROFILE */}
        {editingHrdCatEmp && (
          <div className="modal-overlay" onClick={() => setEditingHrdCatEmp(null)}>
            <div className="admin-settings-card hrd-large-form-modal" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <h3>HRD Profile Details – {editingHrdCatEmp.name}</h3>
                  <p>Employee ID: {editingHrdCatEmp.employeeCode} • Restricted confidential HRD records</p>
                </div>
                <button className="btn-close" onClick={() => setEditingHrdCatEmp(null)}>Cancel</button>
              </div>
              {hrdCatMsg.text && <div className={`settings-alert ${hrdCatMsg.type}`}>{hrdCatMsg.text}</div>}
              <form onSubmit={handleSaveHrdCategoryProfile} className="settings-form">
                <HrdCategoryFormFields
                  employeeCategory={hrdCatFormCategory}
                  onCategoryChange={setHrdCatFormCategory}
                  personalDetails={hrdCatPersonal}
                  onPersonalChange={setHrdCatPersonal}
                  employeeDetails={hrdCatEmployee}
                  onEmployeeChange={setHrdCatEmployee}
                  internDetails={hrdCatIntern}
                  onInternChange={setHrdCatIntern}
                  previousCompanies={hrdCatPrevCompanies}
                  onPreviousCompaniesChange={setHrdCatPrevCompanies}
                  professionalReferences={hrdCatRefs}
                  onReferencesChange={setHrdCatRefs}
                  departments={departments}
                  requireFields={true}
                />
                <div className="modal-actions">
                  <button type="button" className="btn-cancel" onClick={() => setEditingHrdCatEmp(null)}>Cancel</button>
                  <button type="submit" className="btn-save" disabled={savingHrdCat}>
                    {savingHrdCat ? 'Saving HRD Details...' : 'Save HRD Category Details'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL: UPLOAD HRD EMPLOYEE DOCUMENT */}
        {showHrdUploadModal && selectedHrdEmp && (
          <div className="modal-overlay" onClick={() => setShowHrdUploadModal(false)}>
            <div className="admin-settings-card" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <h3>Upload HRD Employee Document</h3>
                  <p>Target Folder: employee-documents/{selectedHrdEmp.employeeCode}/</p>
                </div>
                <button className="btn-close" onClick={() => setShowHrdUploadModal(false)}>Cancel</button>
              </div>
              {hrdUploadMsg.text && <div className={`settings-alert ${hrdUploadMsg.type}`}>{hrdUploadMsg.text}</div>}
              <form onSubmit={handleHrdUploadSubmit} className="settings-form">
                <div className="form-group">
                  <label>Document Category <span className="required-star">*</span></label>
                  <select
                    className="formal-select"
                    value={hrdUploadForm.category}
                    onChange={(e) => {
                      const newCat = e.target.value;
                      setHrdUploadForm((p) => ({
                        ...p,
                        category: newCat,
                        documentType: getHrdTypeOptions(newCat)[0],
                      }));
                    }}
                  >
                    {HRD_REQUIRED_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>Document Type <span className="required-star">*</span></label>
                  <select
                    className="formal-select"
                    value={hrdUploadForm.documentType}
                    onChange={(e) => setHrdUploadForm((p) => ({ ...p, documentType: e.target.value }))}
                  >
                    {getHrdTypeOptions(hrdUploadForm.category).map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>Access Visibility <span className="required-star">*</span></label>
                  <select
                    className="formal-select"
                    value={hrdUploadForm.visibility}
                    onChange={(e) => setHrdUploadForm((p) => ({ ...p, visibility: e.target.value }))}
                  >
                    <option value="Shared_With_Employee">Shared with Employee (Employee Portal Access)</option>
                    <option value="Admin_Only">Admin Only (Restricted HR Confidential)</option>
                  </select>
                </div>
                <div className="form-group">
                  <label>Description / Notes</label>
                  <input
                    type="text"
                    value={hrdUploadForm.description}
                    onChange={(e) => setHrdUploadForm((p) => ({ ...p, description: e.target.value }))}
                    placeholder="e.g. Verified copy"
                  />
                </div>
                <div className="form-group">
                  <label>Select Document File <span className="required-star">*</span></label>
                  <input
                    type="file"
                    required
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx"
                    onChange={(e) => setHrdSelectedFile(e.target.files?.[0] || null)}
                  />
                </div>
                <div className="modal-actions">
                  <button type="button" className="btn-cancel" onClick={() => setShowHrdUploadModal(false)}>Cancel</button>
                  <button type="submit" className="btn-save" disabled={hrdUploading}>
                    {hrdUploading ? 'Uploading...' : 'Upload to Supabase'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* EDIT DEPARTMENT MODAL */}
        {showDeptModal && (
          <div className="modal-overlay" onClick={() => setShowDeptModal(false)}>
            <div className="admin-settings-card" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div>
                  <h3>{editingDept ? 'Edit Department Details' : 'Create New Department'}</h3>
                  <p>Manage department configuration and leadership contact details</p>
                </div>
                <button className="btn-close" onClick={() => setShowDeptModal(false)}>Cancel</button>
              </div>
              {deptModalMsg.text && <div className={`settings-alert ${deptModalMsg.type}`}>{deptModalMsg.text}</div>}
              <form onSubmit={handleSaveDepartment} className="settings-form">
                <div className="form-row">
                  <div className="form-group">
                    <label>Department Name <span className="required-star">*</span></label>
                    <input
                      type="text"
                      required
                      value={deptForm.name}
                      onChange={(e) => setDeptForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Finance & Operations"
                    />
                  </div>
                  <div className="form-group">
                    <label>Short Code</label>
                    <input
                      type="text"
                      value={deptForm.code}
                      onChange={(e) => setDeptForm((p) => ({ ...p, code: e.target.value }))}
                      placeholder="e.g. FIN"
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label>Description</label>
                  <input
                    type="text"
                    value={deptForm.description}
                    onChange={(e) => setDeptForm((p) => ({ ...p, description: e.target.value }))}
                    placeholder="Department responsibilities and focus"
                  />
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Department Head Name</label>
                    <input
                      type="text"
                      value={deptForm.headName}
                      onChange={(e) => setDeptForm((p) => ({ ...p, headName: e.target.value }))}
                      placeholder="e.g. Priya Sharma"
                    />
                  </div>
                  <div className="form-group">
                    <label>Department Head Email</label>
                    <input
                      type="email"
                      value={deptForm.headEmail}
                      onChange={(e) => setDeptForm((p) => ({ ...p, headEmail: e.target.value }))}
                      placeholder="e.g. head@aimarkvent.com"
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label>Department Contact Info</label>
                  <input
                    type="text"
                    value={deptForm.contactInfo}
                    onChange={(e) => setDeptForm((p) => ({ ...p, contactInfo: e.target.value }))}
                    placeholder="e.g. dept@aimarkvent.com or Ext. 402"
                  />
                </div>
                <div className="modal-actions">
                  <button type="button" className="btn-cancel" onClick={() => setShowDeptModal(false)}>Cancel</button>
                  <button type="submit" className="btn-save" disabled={savingDept}>
                    {savingDept ? 'Saving...' : editingDept ? 'Save Department' : 'Create Department'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // RENDER: DEPARTMENTS LANDING PAGE
  // =========================================================================
  return (
    <div className="formal-view-container">
      {bannerMsg.text && (
        <div className={`settings-alert ${bannerMsg.type}`} style={{ marginBottom: '16px' }}>
          <span>{bannerMsg.text}</span>
          <button
            type="button"
            onClick={() => setBannerMsg({ type: '', text: '' })}
            style={{ marginLeft: '12px', background: 'transparent', border: 'none', cursor: 'pointer', fontWeight: '700' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Header & Controls Bar */}
      <div className="card departments-top-toolbar">
        <div>
          <h3 className="section-card-title" style={{ margin: 0 }}>Company Departments & Document Organization</h3>
          <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#64748B' }}>
            Manage organizational departments, department-specific internal documents, and confidential HRD employee folders.
          </p>
        </div>
        <div className="departments-toolbar-controls">
          <div className="filter-pills">
            {['Active', 'Archived', 'All'].map((st) => (
              <button
                key={st}
                type="button"
                className={statusFilter === st ? 'pill active' : 'pill'}
                onClick={() => setStatusFilter(st)}
              >
                {st}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="formal-search-input"
            placeholder="Search departments..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <button
            type="button"
            className="btn-primary"
            style={{ width: 'auto', padding: '10px 18px' }}
            onClick={openCreateModal}
          >
            + Add Department
          </button>
        </div>
      </div>

      {/* Department Cards Grid */}
      {filteredDepartments.length === 0 ? (
        <div className="card dept-empty-panel">
          <h4>No departments matched your filters</h4>
          <p>Click "+ Add Department" to create a new organizational department.</p>
        </div>
      ) : (
        <div className="departments-cards-grid">
          {filteredDepartments.map((dept) => (
            <div key={dept.id} className={`department-hub-card ${dept.status === 'Archived' ? 'archived' : ''}`}>
              <div className="dept-hub-card-top">
                <div className="dept-code-title">
                  <span className="dept-code-pill">{dept.code}</span>
                  <span className={`emp-status-badge ${(dept.status || 'Active').toLowerCase()}`}>
                    {dept.status || 'Active'}
                  </span>
                </div>
                {dept.isHRD && <span className="hrd-special-badge">HR Compliance Hub</span>}
                {String(dept.code || '').toUpperCase() === 'FINANCE' && (
                  <span className="finance-special-badge">Company Financial Vault</span>
                )}
              </div>

              <h3 className="dept-hub-name">{dept.name}</h3>
              <p className="dept-hub-desc">{dept.description || 'No description provided.'}</p>

              <div className="dept-hub-meta-rows">
                <div>
                  <span>Head:</span>
                  <strong>{dept.headName || 'Not assigned'}</strong>
                </div>
                {dept.contactInfo && (
                  <div>
                    <span>Contact:</span>
                    <span>{dept.contactInfo}</span>
                  </div>
                )}
                <div>
                  <span>Created:</span>
                  <span>{formatDate(dept.createdAt) || '—'}</span>
                </div>
                <div>
                  <span>Updated:</span>
                  <span>{formatDate(dept.updatedAt) || '—'}</span>
                </div>
              </div>

              <div className="dept-hub-counts-bar">
                <div className="dept-count-chip">
                  <strong>{dept.employeeCount ?? 0}</strong>
                  <span>Employees</span>
                </div>
                <div className="dept-count-chip">
                  <strong>{dept.documentCount ?? 0}</strong>
                  <span>Documents</span>
                </div>
              </div>

              <div className="dept-hub-actions">
                <button
                  type="button"
                  className="btn-emp-action primary"
                  onClick={() => {
                    setSelectedDeptId(dept.id);
                    setDetailTab(dept.isHRD ? 'overview' : 'overview');
                  }}
                >
                  View Department
                </button>
                <button
                  type="button"
                  className="btn-emp-action secondary"
                  onClick={() => openEditModal(dept)}
                >
                  Edit
                </button>
                {dept.status === 'Archived' ? (
                  <button
                    type="button"
                    className="btn-emp-action activate"
                    onClick={() => handleRestoreDepartment(dept)}
                  >
                    Restore
                  </button>
                ) : (
                  !dept.isHRD && (
                    <button
                      type="button"
                      className="btn-emp-action deactivate"
                      onClick={() => handleDeleteOrArchiveDept(dept, dept.employeeCount === 0 && dept.documentCount === 0 ? 'delete' : 'archive')}
                      title={
                        dept.employeeCount > 0 || dept.documentCount > 0
                          ? 'Has assigned employees/documents: archive or clear dependencies first'
                          : 'Delete department'
                      }
                    >
                      {dept.employeeCount === 0 && dept.documentCount === 0 ? 'Delete' : 'Archive'}
                    </button>
                  )
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ADD / EDIT DEPARTMENT MODAL */}
      {showDeptModal && (
        <div className="modal-overlay" onClick={() => setShowDeptModal(false)}>
          <div className="admin-settings-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>{editingDept ? 'Edit Department Details' : 'Create New Department'}</h3>
                <p>Organize company teams, leadership contacts, and private document repositories</p>
              </div>
              <button className="btn-close" onClick={() => setShowDeptModal(false)}>Cancel</button>
            </div>
            {deptModalMsg.text && <div className={`settings-alert ${deptModalMsg.type}`}>{deptModalMsg.text}</div>}
            <form onSubmit={handleSaveDepartment} className="settings-form">
              <div className="form-row">
                <div className="form-group">
                  <label>Department Name <span className="required-star">*</span></label>
                  <input
                    type="text"
                    required
                    value={deptForm.name}
                    onChange={(e) => setDeptForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Finance & Accounting"
                  />
                </div>
                <div className="form-group">
                  <label>Short Code</label>
                  <input
                    type="text"
                    value={deptForm.code}
                    onChange={(e) => setDeptForm((p) => ({ ...p, code: e.target.value }))}
                    placeholder="e.g. FIN"
                  />
                </div>
              </div>
              <div className="form-group">
                <label>Description</label>
                <input
                  type="text"
                  value={deptForm.description}
                  onChange={(e) => setDeptForm((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Department mission and core responsibilities"
                />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Department Head Name</label>
                  <input
                    type="text"
                    value={deptForm.headName}
                    onChange={(e) => setDeptForm((p) => ({ ...p, headName: e.target.value }))}
                    placeholder="e.g. Rajesh Verma"
                  />
                </div>
                <div className="form-group">
                  <label>Department Head Email</label>
                  <input
                    type="email"
                    value={deptForm.headEmail}
                    onChange={(e) => setDeptForm((p) => ({ ...p, headEmail: e.target.value }))}
                    placeholder="e.g. finance-head@aimarkvent.com"
                  />
                </div>
              </div>
              <div className="form-group">
                <label>Department Contact Information</label>
                <input
                  type="text"
                  value={deptForm.contactInfo}
                  onChange={(e) => setDeptForm((p) => ({ ...p, contactInfo: e.target.value }))}
                  placeholder="e.g. finance@aimarkvent.com"
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-cancel" onClick={() => setShowDeptModal(false)}>Cancel</button>
                <button type="submit" className="btn-save" disabled={savingDept}>
                  {savingDept ? 'Saving...' : editingDept ? 'Save Changes' : 'Create Department'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
