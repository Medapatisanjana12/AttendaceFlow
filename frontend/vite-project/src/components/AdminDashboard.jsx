import { useState, useEffect } from 'react';
import axios from 'axios';
import { AnimatePresence, motion } from 'motion/react';
import socket from '../socket';
import { API_BASE_URL, BACKEND_URL } from '../config';
import { getTaskDeadlineInfo, getDeadlineMetStatus } from '../utils/timerUtils';
import AttachmentManager from './AttachmentManager';
import EmployeeProfileModal from './EmployeeProfileModal';
import DepartmentsView from './DepartmentsView';
import AdminAttendanceLocationPanel from './AdminAttendanceLocationPanel';
import AdminLeaveManagementPanel from './AdminLeaveManagementPanel';
import AdminPerformancePanel from './AdminPerformancePanel';
import AdminAccessRequestsPanel from './AdminAccessRequestsPanel';
import PasswordInputField from './PasswordInputField';
import {
  AnimatedStatusBanner,
  CountUp,
  EmptyStateIllustration,
  WORKLY_EASE,
} from './MotionPrimitives';
import BrandLogo from './BrandLogo';
import HrdCategoryFormFields, {
  createEmptyInternDetails,
  createEmptyCompany,
  createDefaultReferences,
} from './HrdCategoryFormFields';

function AdminNavIcon({ id }) {
  const props = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: 'nav-icon',
    'aria-hidden': true,
  };

  switch (id) {
    case 'dashboard':
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case 'accessRequests':
      return (
        <svg {...props}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="8.5" cy="7" r="4" />
          <polyline points="17 11 19 13 23 9" />
        </svg>
      );
    case 'attendance':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15.5 14" />
        </svg>
      );
    case 'leaves':
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      );
    case 'performance':
      return (
        <svg {...props}>
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    case 'departments':
      return (
        <svg {...props}>
          <path d="M3 21h18" />
          <path d="M5 21V7l7-4 7 4v14" />
          <path d="M9 21v-6h6v6" />
        </svg>
      );
    case 'directory':
      return (
        <svg {...props}>
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case 'documents':
      return (
        <svg {...props}>
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      );
    case 'allocation':
      return (
        <svg {...props}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
      );
    default:
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <polyline points="9 15 11 17 15 13" />
        </svg>
      );
  }
}

export default function AdminDashboard({ adminUser, onUpdateAdmin, onLogout, routeTab, onNavigateTab }) {
  // Navigation State synced with URL route
  const [activeTab, setActiveTabState] = useState(routeTab || 'dashboard'); // 'dashboard' | 'attendance' | 'departments' | 'directory' | 'documents' | 'allocation' | 'submissions'
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    if (routeTab && routeTab !== activeTab) {
      setActiveTabState(routeTab);
    }
    setMobileNavOpen(false);
  }, [routeTab]);

  useEffect(() => {
    if (!mobileNavOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileNavOpen]);

  const setActiveTab = (nextTab) => {
    setActiveTabState(nextTab);
    setMobileNavOpen(false);
    if (onNavigateTab) onNavigateTab(nextTab);
  };
  const [departments, setDepartments] = useState([]);
  const [addDeptTrigger, setAddDeptTrigger] = useState(0);

  // Task & Dashboard State
  const [tasks, setTasks] = useState([]);
  const [allAttachments, setAllAttachments] = useState([]);
  const [assignedTo, setAssignedTo] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [deadline, setDeadline] = useState('');
  const [adminDocAttachment, setAdminDocAttachment] = useState('');
  const [adminDocFileName, setAdminDocFileName] = useState('');
  const [adminDocFile, setAdminDocFile] = useState(null);
  const [attachmentModalTask, setAttachmentModalTask] = useState(null);
  const [isUploadingAdminDoc, setIsUploadingAdminDoc] = useState(false);
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [filterStatus, setFilterStatus] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');

  // User Modules & Employee Directory State
  const [userModules, setUserModules] = useState([]);
  const [selectedUserFilter, setSelectedUserFilter] = useState('All');
  const [memberSearchQuery, setMemberSearchQuery] = useState('');
  const [selectedDept, setSelectedDept] = useState('All'); // 'All' | 'IT' | 'HRD' | 'Finance' | 'Marketing' | custom code
  const [allocationDept, setAllocationDept] = useState('All');
  const [deletingEmpId, setDeletingEmpId] = useState(null);

  // Employee Profile & Document Modal State
  const [selectedEmpForProfile, setSelectedEmpForProfile] = useState(null);
  const [profileModalInitialTab, setProfileModalInitialTab] = useState('personal');
  const [documentsViewSelectedEmpId, setDocumentsViewSelectedEmpId] = useState('');

  // Add Employee Modal State
  const [showAddEmpModal, setShowAddEmpModal] = useState(false);
  const [newEmpName, setNewEmpName] = useState('');
  const [newEmpPosition, setNewEmpPosition] = useState('');
  const [newEmpJoiningDate, setNewEmpJoiningDate] = useState(new Date().toISOString().split('T')[0]);
  const [newEmpContact, setNewEmpContact] = useState('');
  const [newEmpResume, setNewEmpResume] = useState('');
  const [resumeFileName, setResumeFileName] = useState('');
  const [isUploadingResume, setIsUploadingResume] = useState(false);
  const [newEmpUsername, setNewEmpUsername] = useState('');
  const [newEmpEmail, setNewEmpEmail] = useState('');
  const [newEmpPersonalEmail, setNewEmpPersonalEmail] = useState('');
  const [newEmpPassword, setNewEmpPassword] = useState('');
  const [newEmpDept, setNewEmpDept] = useState('IT');
  const [newEmpCategory, setNewEmpCategory] = useState('EXPERIENCED');
  const [newEmpPersonalDetails, setNewEmpPersonalDetails] = useState({ dateOfBirth: '', gender: '', residentialAddress: '' });
  const [newEmpInternDetails, setNewEmpInternDetails] = useState(createEmptyInternDetails('IT'));
  const [newEmpPrevCompanies, setNewEmpPrevCompanies] = useState([createEmptyCompany()]);
  const [newEmpReferences, setNewEmpReferences] = useState(createDefaultReferences());
  const [isAddingEmp, setIsAddingEmp] = useState(false);
  const [empModalMsg, setEmpModalMsg] = useState({ type: '', text: '' });

  // Attendance Logs State
  const [attendanceLogs, setAttendanceLogs] = useState([]);
  const [attendanceSearch, setAttendanceSearch] = useState('');
  const [attendanceDeptFilter, setAttendanceDeptFilter] = useState('All');

  // Work Submissions State
  const [submissionFilter, setSubmissionFilter] = useState('All');
  const [submissionSearch, setSubmissionSearch] = useState('');

  // Admin Credentials & Pending Counters
  const [pendingLeavesCount, setPendingLeavesCount] = useState(0);
  const [pendingAccessCount, setPendingAccessCount] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState('password'); // 'password' | 'profile'
  const [adminName, setAdminName] = useState(adminUser?.name || 'System Admin');
  const [adminEmail, setAdminEmail] = useState(adminUser?.email || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [profileAuthPassword, setProfileAuthPassword] = useState('');
  const [settingsMsg, setSettingsMsg] = useState({ type: '', text: '' });
  const [isUpdatingCredentials, setIsUpdatingCredentials] = useState(false);

  // Google Drive Integration State
  const [driveStatus, setDriveStatus] = useState({ connected: false, hasCredentials: false, hasRefreshToken: false });
  const [showDriveModal, setShowDriveModal] = useState(false);
  const [driveClientId, setDriveClientId] = useState('');
  const [driveClientSecret, setDriveClientSecret] = useState('');
  const [driveRootFolderId, setDriveRootFolderId] = useState('');
  const [driveSaving, setDriveSaving] = useState(false);
  const [driveError, setDriveError] = useState('');

  const fetchDriveStatus = () => {
    axios
      .get(`${API_BASE_URL}/google-drive/status`)
      .then((res) => {
        if (res.data) setDriveStatus(res.data);
      })
      .catch(() => { });
  };

  // Detect and handle redirect from Google OAuth callback
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const driveStatusParam = params.get('drive_status');
    const driveMsg = params.get('drive_msg');
    const driveUser = params.get('drive_user');

    if (driveStatusParam === 'success') {
      fetchDriveStatus();
      alert(`Google Drive connected successfully! ${driveUser ? `Authenticated as: ${driveUser}` : ''}`);
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (driveStatusParam === 'error') {
      fetchDriveStatus();
      setDriveError(driveMsg || 'Google Drive authorization was not completed. Please try again.');
      setShowDriveModal(true);
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  const handleSaveDriveConfig = async (e) => {
    e.preventDefault();
    if (!driveClientId || !driveClientSecret) {
      setDriveError('Please enter both Client ID and Client Secret from your Google Cloud Console.');
      return;
    }
    try {
      setDriveSaving(true);
      setDriveError('');
      await axios.post(`${API_BASE_URL}/google-drive/configure`, {
        clientId: driveClientId,
        clientSecret: driveClientSecret,
        rootFolderId: driveRootFolderId,
      });

      // Navigate directly to backend auth endpoint to guarantee top-level browser cookie establishment
      window.location.href = `${BACKEND_URL}/api/google-drive/auth`;
    } catch (err) {
      setDriveError(err.response?.data?.error || 'Failed to save Google Drive configuration.');
      setDriveSaving(false);
    }
  };

  // Feedback State
  const [feedbackEditingTaskId, setFeedbackEditingTaskId] = useState(null);
  const [feedbackText, setFeedbackText] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);

  const handleOpenFeedback = (task) => {
    setFeedbackEditingTaskId(task.id);
    setFeedbackText(task.adminFeedback || '');
  };

  const handleSaveFeedback = async (taskId) => {
    try {
      setSubmittingFeedback(true);
      await axios.patch(`${API_BASE_URL}/tasks/${taskId}`, {
        adminFeedback: feedbackText,
      });

      setTasks((prev) =>
        prev.map((t) => (t.id === taskId ? { ...t, adminFeedback: feedbackText } : t))
      );
      setFeedbackEditingTaskId(null);
      setFeedbackText('');
      fetchUserModules();
      fetchAttendanceLogs();
    } catch (err) {
      console.error('Failed to save feedback:', err);
      alert('Failed to save feedback.');
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const handleToggleCheckTask = async (taskId, checked) => {
    try {
      await axios.patch(`${API_BASE_URL}/tasks/${taskId}`, {
        adminChecked: checked,
      });
      setTasks((prev) =>
        prev.map((t) => (t.id === taskId ? { ...t, adminChecked: checked } : t))
      );
    } catch (err) {
      console.error('Failed to update checked status:', err);
      alert('Failed to update checked status.');
    }
  };

  useEffect(() => {
    if (adminUser) {
      setAdminName(adminUser.name || 'System Admin');
      setAdminEmail(adminUser.email || '');
    }
  }, [adminUser]);

  const fetchUserModules = () => {
    axios
      .get(`${API_BASE_URL}/admin/user-modules`)
      .then((res) => {
        if (Array.isArray(res.data)) {
          setUserModules(res.data);
        }
      })
      .catch((err) => console.error('Error fetching user modules:', err));
  };

  const fetchAttendanceLogs = () => {
    axios
      .get(`${API_BASE_URL}/admin/attendance`)
      .then((res) => {
        if (Array.isArray(res.data)) {
          setAttendanceLogs(res.data);
        }
      })
      .catch((err) => console.error('Error fetching attendance logs:', err));
  };

  const fetchDepartments = () => {
    axios
      .get(`${API_BASE_URL}/departments`)
      .then((res) => {
        if (Array.isArray(res.data)) {
          setDepartments(res.data);
        }
      })
      .catch((err) => console.error('Error fetching departments:', err));
  };

  const formatDateTime = (dateStr) => {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      return d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch (_) {
      return dateStr;
    }
  };

  const fetchTasks = async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/tasks?role=admin`);
      if (Array.isArray(res.data)) {
        setTasks(res.data);
      }
    } catch (err) {
      console.error('Fetch error:', err);
    }
  };

  const fetchAttachments = async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/attachments?role=admin`);
      if (Array.isArray(res.data)) {
        setAllAttachments(res.data);
      }
    } catch (err) {
      console.warn('Error fetching attachments:', err);
    }
  };

  const fetchPendingLeavesCount = () => {
    axios
      .get(`${API_BASE_URL}/admin/leaves?status=Pending`)
      .then((res) => {
        if (res.data?.summary) {
          setPendingLeavesCount(res.data.summary.pendingRequests || 0);
        }
      })
      .catch(() => { });
  };

  const fetchPendingAccessCount = () => {
    axios
      .get(`${API_BASE_URL}/admin/access-requests/pending`)
      .then((res) => {
        if (res.data?.summary) {
          setPendingAccessCount(res.data.summary.pendingRequests || 0);
        }
      })
      .catch(() => { });
  };

  useEffect(() => {
    fetchTasks();
    fetchAttachments();
    fetchUserModules();
    fetchAttendanceLogs();
    fetchDepartments();
    fetchDriveStatus();
    fetchPendingLeavesCount();
    fetchPendingAccessCount();

    socket.connect();
    socket.emit('join_room', { role: 'admin' });

    socket.on('task_assigned', (newTask) => {
      if (!newTask) return;
      setTasks((prev) => (prev.some((t) => t.id === newTask.id) ? prev : [...prev, newTask]));
      fetchUserModules();
      fetchAttendanceLogs();
      fetchAttachments();
    });

    socket.on('status_updated', (updatedTask) => {
      if (!updatedTask) return;
      setTasks((prev) =>
        prev.map((t) => (t.id === updatedTask.id ? updatedTask : t))
      );
      fetchUserModules();
      fetchAttendanceLogs();
      fetchAttachments();
    });

    socket.on('attachment_uploaded', () => {
      fetchAttachments();
      fetchTasks();
    });

    socket.on('user_modules_updated', () => {
      fetchUserModules();
      fetchAttendanceLogs();
      fetchDepartments();
      fetchPendingAccessCount();
    });

    socket.on('access_requests_updated', () => {
      fetchPendingAccessCount();
      fetchUserModules();
    });

    socket.on('departments_updated', () => {
      fetchDepartments();
      fetchUserModules();
    });

    socket.on('leave_updated', () => {
      fetchPendingLeavesCount();
    });

    return () => {
      socket.off('task_assigned');
      socket.off('status_updated');
      socket.off('user_modules_updated');
      socket.off('access_requests_updated');
      socket.off('departments_updated');
      socket.off('leave_updated');
      socket.disconnect();
    };
  }, []);

  // Live timer tick every second for real-time countdowns
  useEffect(() => {
    const timerInterval = setInterval(() => {
      setCurrentTime(Date.now());
    }, 1000);
    return () => clearInterval(timerInterval);
  }, []);

  const setQuickDeadline = (minutes) => {
    const target = new Date(Date.now() + minutes * 60 * 1000);
    const offset = target.getTimezoneOffset() * 60000;
    const localIso = new Date(target.getTime() - offset).toISOString().slice(0, 16);
    setDeadline(localIso);
  };

  const handleAdminDocUpload = (file) => {
    if (!file) return;
    setAdminDocFile(file);
    setAdminDocFileName(file.name);
    setAdminDocAttachment(file.name);
  };

  const handleAssignTask = async (e) => {
    e.preventDefault();
    if (!assignedTo || !title) return;

    try {
      const assignedMember = userModules.find(
        (m) =>
          (m.name || '').toLowerCase() === assignedTo.trim().toLowerCase() ||
          (m.email || '').toLowerCase() === assignedTo.trim().toLowerCase()
      );
      const resolvedTaskDept =
        (allocationDept && allocationDept !== 'All' ? allocationDept : '') ||
        assignedMember?.department ||
        '';

      const res = await axios.post(`${API_BASE_URL}/tasks`, {
        assignedTo,
        title,
        description,
        deadline: deadline ? new Date(deadline).toISOString() : '',
        adminAttachment: adminDocAttachment.trim(),
        department: resolvedTaskDept,
      });

      // If a document was attached by admin, upload securely to Supabase (task + department storage)
      if (adminDocFile && res.data?.id) {
        try {
          const formData = new FormData();
          formData.append('file', adminDocFile);
          formData.append('taskId', res.data.id);
          formData.append('department', resolvedTaskDept);
          formData.append('uploadDirection', 'Admin_to_User');
          formData.append('uploadedBy', adminUser?.name || 'Administrator');
          formData.append('uploadedRole', 'admin');
          formData.append('description', 'Initial project brief and reference document');

          const uploadRes = await axios.post(`${API_BASE_URL}/attachments/upload`, formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
          });

          if (uploadRes.data?.attachmentId || uploadRes.data?.id) {
            const attId = uploadRes.data.attachmentId || uploadRes.data.id;
            const downloadUrl = `${API_BASE_URL}/attachments/download/${attId}?role=user`;
            await axios.patch(`${API_BASE_URL}/tasks/${res.data.id}`, {
              adminAttachment: downloadUrl,
            });
          }
        } catch (uploadErr) {
          console.error('Failed to upload task attachment to Google Drive:', uploadErr);
        }
      }

      setAssignedTo('');
      setTitle('');
      setDescription('');
      setDeadline('');
      setAdminDocAttachment('');
      setAdminDocFileName('');
      setAdminDocFile(null);
      alert('Task successfully allocated to team member with attached brief.');
    } catch (err) {
      alert('Failed to assign task. Make sure tasks.xlsx is closed.');
    }
  };

  const handleResumeUpload = (file) => {
    if (!file) return;
    setIsUploadingResume(true);
    setEmpModalMsg({ type: '', text: '' });
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const fileData = reader.result;
        const res = await axios.post(`${API_BASE_URL}/upload`, {
          fileName: file.name,
          fileData,
        });
        setNewEmpResume(res.data.url);
        setResumeFileName(file.name);
        setEmpModalMsg({ type: 'success', text: `Resume document uploaded: ${file.name}` });
      } catch (err) {
        console.error('Resume upload error:', err);
        setEmpModalMsg({ type: 'error', text: 'Failed to upload resume document.' });
      } finally {
        setIsUploadingResume(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAddEmployee = async (e) => {
    e.preventDefault();
    setEmpModalMsg({ type: '', text: '' });
    if (!newEmpName || !newEmpEmail) {
      setEmpModalMsg({ type: 'error', text: 'Please fill out employee name and official email.' });
      return;
    }
    if (!newEmpPassword || newEmpPassword.length < 6) {
      setEmpModalMsg({ type: 'error', text: 'Please set an initial login password (at least 6 characters).' });
      return;
    }

    try {
      setIsAddingEmp(true);
      const res = await axios.post(`${API_BASE_URL}/admin/employees`, {
        name: newEmpName.trim(),
        username: newEmpUsername.trim() || newEmpName.trim().toLowerCase().replace(/\s+/g, '_'),
        email: newEmpEmail.trim().toLowerCase(),
        personalEmail: (newEmpPersonalEmail || newEmpEmail).trim().toLowerCase(),
        password: newEmpPassword,
        department: newEmpDept,
        position: newEmpPosition.trim() || (newEmpCategory === 'INTERN' ? 'Intern' : newEmpDept === 'IT' ? 'Software Engineer' : newEmpDept === 'HRD' ? 'HR Specialist' : newEmpDept === 'Finance' ? 'Finance Analyst' : 'Marketing Associate'),
        joiningDate: newEmpJoiningDate || new Date().toISOString().split('T')[0],
        contactNumber: newEmpContact.trim(),
        resume: newEmpResume.trim(),
        employeeCategory: newEmpCategory,
        personalDetails: newEmpPersonalDetails,
        internDetails: newEmpCategory === 'INTERN' ? { ...newEmpInternDetails, assignedDepartment: newEmpInternDetails.assignedDepartment || newEmpDept } : {},
        previousCompanies: newEmpCategory === 'EXPERIENCED' ? newEmpPrevCompanies : [],
        professionalReferences: newEmpCategory === 'EXPERIENCED' ? newEmpReferences : [],
      });

      setEmpModalMsg({
        type: 'success',
        text: res.data?.message || `Employee ${newEmpName} created and approved for portal login.`,
      });

      setTimeout(() => {
        setShowAddEmpModal(false);
        setNewEmpName('');
        setNewEmpPosition('');
        setNewEmpJoiningDate(new Date().toISOString().split('T')[0]);
        setNewEmpContact('');
        setNewEmpResume('');
        setResumeFileName('');
        setNewEmpUsername('');
        setNewEmpEmail('');
        setNewEmpPersonalEmail('');
        setNewEmpPassword('');
        setNewEmpCategory('EXPERIENCED');
        setNewEmpPersonalDetails({ dateOfBirth: '', gender: '', residentialAddress: '' });
        setNewEmpInternDetails(createEmptyInternDetails('IT'));
        setNewEmpPrevCompanies([createEmptyCompany()]);
        setNewEmpReferences(createDefaultReferences());
        setEmpModalMsg({ type: '', text: '' });
        fetchUserModules();
        fetchAttendanceLogs();
        fetchPendingAccessCount();
      }, 1200);
    } catch (err) {
      setEmpModalMsg({ type: 'error', text: err.response?.data?.error || 'Failed to add employee.' });
    } finally {
      setIsAddingEmp(false);
    }
  };

  const handleQuickToggleStatus = async (emp) => {
    const empId = emp.userId || emp.id;
    const currentStatus = String(emp.accountStatus || 'Active').toLowerCase();
    const isCurrentlyEnabled = currentStatus === 'active' || currentStatus === 'approved';
    const newStatus = isCurrentlyEnabled ? 'Deactivated' : 'Approved';
    if (!window.confirm(`Are you sure you want to change account status for ${emp.name} to ${newStatus}?`)) return;

    try {
      await axios.patch(`${API_BASE_URL}/admin/employees/${empId}/status`, { status: newStatus });
      fetchUserModules();
      fetchPendingAccessCount();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to update employee status.');
    }
  };

  const handleDeleteEmployee = async (emp) => {
    const empId = emp.userId || emp.id;
    const empCode = emp.employeeCode || 'Pending Login';
    const confirmed = window.confirm(
      `Permanently delete employee "${emp.name}" (${empCode})?\n\nThis will remove their account, HRD profile, attendance records, and uploaded documents. This action cannot be undone.`
    );
    if (!confirmed) return;

    try {
      setDeletingEmpId(empId);
      const res = await axios.delete(`${API_BASE_URL}/admin/employees/${empId}`);
      if (selectedEmpForProfile && String(selectedEmpForProfile.userId || selectedEmpForProfile.id) === String(empId)) {
        setSelectedEmpForProfile(null);
      }
      if (String(documentsViewSelectedEmpId) === String(empId)) {
        setDocumentsViewSelectedEmpId('');
      }
      await fetchUserModules();
      fetchDepartments();
      fetchAttendanceLogs();
      if (res.data?.message) {
        alert(res.data.message);
      }
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete employee.');
    } finally {
      setDeletingEmpId(null);
    }
  };

  const openAccountSettingsModal = (section = 'password') => {
    setSettingsMsg({ type: '', text: '' });
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setProfileAuthPassword('');
    setSettingsSection(section);
    setShowSettings(true);
  };

  const handleChangeAdminPassword = async (e) => {
    e.preventDefault();
    setSettingsMsg({ type: '', text: '' });

    if (!currentPassword) {
      setSettingsMsg({ type: 'error', text: 'Please enter your current password.' });
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      setSettingsMsg({ type: 'error', text: 'New password must be at least 6 characters long.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setSettingsMsg({ type: 'error', text: 'New password and confirmation do not match.' });
      return;
    }
    if (newPassword === currentPassword) {
      setSettingsMsg({ type: 'error', text: 'New password must be different from your current password.' });
      return;
    }

    setIsUpdatingCredentials(true);
    try {
      const res = await axios.post(`${API_BASE_URL}/admin/change-password`, {
        currentPassword,
        newPassword,
        confirmPassword,
      });

      setSettingsMsg({
        type: 'success',
        text: res.data?.message || 'Admin password changed successfully. Your new password is active immediately.',
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      if (onUpdateAdmin && res.data) {
        onUpdateAdmin(res.data);
      }
    } catch (err) {
      setSettingsMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to change admin password.',
      });
    } finally {
      setIsUpdatingCredentials(false);
    }
  };

  const handleUpdateCredentials = async (e) => {
    e.preventDefault();
    setSettingsMsg({ type: '', text: '' });

    if (!profileAuthPassword) {
      setSettingsMsg({ type: 'error', text: 'Please enter your current password to authorize profile changes.' });
      return;
    }

    setIsUpdatingCredentials(true);
    try {
      const res = await axios.patch(`${API_BASE_URL}/admin/credentials`, {
        currentEmail: adminUser?.email || '',
        name: adminName,
        newEmail: adminEmail,
        currentPassword: profileAuthPassword,
      });

      setSettingsMsg({ type: 'success', text: 'Administrator profile details updated successfully.' });
      setProfileAuthPassword('');
      if (onUpdateAdmin) {
        onUpdateAdmin(res.data);
      }
    } catch (err) {
      setSettingsMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to update admin profile.',
      });
    } finally {
      setIsUpdatingCredentials(false);
    }
  };

  // Status Metrics
  const completedCount = tasks.filter((t) => t?.status === 'Completed').length;
  const inProgressCount = tasks.filter((t) => t?.status === 'In Progress').length;
  const pendingCount = tasks.filter((t) => (t?.status || 'Pending') === 'Pending').length;
  const completionRate = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0;

  // Submissions count (tasks with proofs or notes)
  const submissionsList = tasks.filter((t) => (t.proofAttachment && t.proofAttachment.trim()) || (t.userNote && t.userNote.trim()));

  // Visible Tasks filter for Dashboard table
  const visibleTasks = tasks.filter((t) => {
    if (!t) return false;
    const status = t.status || 'Pending';
    const user = (t.assignedTo || '').toLowerCase();
    const taskTitle = (t.title || '').toLowerCase();
    const query = searchQuery.toLowerCase();

    const matchesStatus = filterStatus === 'All' || status === filterStatus;
    const filterLower = selectedUserFilter.toLowerCase();
    const assignedLower = user;
    const assignedEmailLower = (t.assignedToEmail || '').toLowerCase();
    const matchesUser =
      selectedUserFilter === 'All' ||
      assignedLower === filterLower ||
      assignedEmailLower === filterLower;

    const matchesSearch =
      user.includes(query) ||
      taskTitle.includes(query) ||
      assignedEmailLower.includes(query);
    return matchesStatus && matchesUser && matchesSearch;
  });

  const adminNavItems = [
    { id: 'dashboard', label: 'Dashboard', badge: tasks.length, badgeClass: '' },
    {
      id: 'accessRequests',
      label: 'Employee Access Requests',
      badge: pendingAccessCount > 0 ? pendingAccessCount : null,
      badgeClass: 'orange',
      badgeTitle: `${pendingAccessCount} pending employee registration request(s)`,
    },
    { id: 'attendance', label: 'Attendance Logs', badge: 'Live', badgeClass: 'live' },
    {
      id: 'leaves',
      label: 'Leave Management',
      badge: pendingLeavesCount > 0 ? pendingLeavesCount : null,
      badgeClass: 'orange',
      badgeTitle: `${pendingLeavesCount} pending leave request(s)`,
    },
    { id: 'performance', label: 'Employee Performance' },
    {
      id: 'departments',
      label: 'Departments',
      badge: departments.filter((d) => d.status !== 'Archived').length,
      badgeClass: '',
    },
    { id: 'directory', label: 'Employee Directory', badge: userModules.length, badgeClass: '' },
    {
      id: 'documents',
      label: 'Employee Documents',
      badge: userModules.reduce((acc, m) => acc + (m.documentsCount || 0), 0),
      badgeClass: 'blue',
    },
    { id: 'allocation', label: 'Task Allocation' },
    {
      id: 'submissions',
      label: 'Work Submissions',
      badge: submissionsList.length > 0 ? submissionsList.length : null,
      badgeClass: 'orange',
    },
  ];

  return (
    <div className="admin-formal-layout">
      {/* Mobile Sidebar Backdrop Overlay */}
      <div
        className={`admin-drawer-backdrop ${mobileNavOpen ? 'open' : ''}`}
        onClick={() => setMobileNavOpen(false)}
        aria-hidden="true"
      />

      {/* =====================================================
          1. LEFT NAVIGATION SIDEBAR (Desktop Fixed / Mobile Drawer)
      ===================================================== */}
      <aside
        className={`admin-sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}
        aria-label="Administrator navigation"
      >
        <div className="admin-sidebar-top">
          {/* Brand Logo Header */}
          <div className="admin-sidebar-brand">
            <BrandLogo
              variant="sidebar"
              theme="dark"
              title="AIMV"
              badge="Enterprise Admin"
              onClick={() => setActiveTab('dashboard')}
            />
            <button
              type="button"
              className="admin-drawer-close-btn"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              title="Close menu"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {/* Navigation Menu */}
          <nav className="admin-sidebar-nav">
            {adminNavItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`sidebar-nav-item ${isActive ? 'active' : ''}`}
                  onClick={() => setActiveTab(item.id)}
                >
                  {isActive && (
                    <motion.span
                      layoutId="adminSidebarActiveIndicator"
                      className="admin-nav-active-bar"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                      aria-hidden="true"
                    />
                  )}
                  <AdminNavIcon id={item.id} />
                  <span className="nav-label">{item.label}</span>
                  {item.badge !== undefined && item.badge !== null && (
                    <span
                      className={`nav-badge ${item.badgeClass || ''}`.trim()}
                      title={item.badgeTitle}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer User & Controls */}
        <div className="admin-sidebar-footer">
          <div className="sidebar-admin-user">
            <div className="admin-avatar-chip">
              {adminName.slice(0, 2).toUpperCase() || 'AD'}
            </div>
            <div className="admin-user-details">
              <span className="admin-user-name">{adminName}</span>
              <span className="admin-user-email">{adminEmail}</span>
            </div>
          </div>

          <div className="sidebar-footer-buttons">
            <button
              type="button"
              className="btn-sidebar-gear"
              onClick={() => {
                setMobileNavOpen(false);
                openAccountSettingsModal('password');
              }}
              title="Account Settings & Change Password"
            >
              Account Settings
            </button>
            <button
              type="button"
              className="btn-sidebar-signout"
              onClick={() => {
                setMobileNavOpen(false);
                onLogout();
              }}
              title="Logout from Workspace"
            >
              Logout
            </button>
          </div>
        </div>
      </aside>

      {/* =====================================================
          2. MAIN CONTENT VIEWPORT
      ===================================================== */}
      <main className="admin-main-viewport">
        {/* Top Navbar */}
        <header className="formal-topbar">
          <div className="topbar-left">
            <div className="topbar-title-row">
              <button
                type="button"
                className="admin-hamburger-btn"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open navigation menu"
                aria-expanded={mobileNavOpen}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              </button>
              <BrandLogo
                variant="mobile-topbar"
                theme="light"
                title="AIMV"
                showText={false}
                className="admin-topbar-mobile-logo"
                onClick={() => setActiveTab('dashboard')}
              />
              <div className="topbar-title-text">
                <h1 className="topbar-page-title">
                  {activeTab === 'dashboard' && 'Operations Dashboard'}
                  {activeTab === 'accessRequests' && 'Employee Access Requests'}
                  {activeTab === 'attendance' && 'Employee Attendance & Activity Logs'}
                  {activeTab === 'leaves' && 'Leave Management & Approvals'}
                  {activeTab === 'performance' && 'Employee Monthly Performance Tracking'}
                  {activeTab === 'departments' && 'Departments & Organizational Documents'}
                  {activeTab === 'directory' && 'Enterprise Employee Directory'}
                  {activeTab === 'documents' && 'Secure Employee Documents & Cloud Storage'}
                  {activeTab === 'allocation' && 'Task Allocation & Assignment'}
                  {activeTab === 'submissions' && 'Employee Work Submissions'}
                </h1>
                <span className="topbar-breadcrumb">
                  AIMV Tech / {activeTab.charAt(0).toUpperCase() + activeTab.slice(1)}
                </span>
              </div>
            </div>
          </div>

          <div className="topbar-right">
            <span className="live-pill-tag">Live Sync Active</span>
            <button
              type="button"
              className="btn-secondary-outline topbar-settings-btn"
              style={{ padding: '8px 14px', fontSize: '13px' }}
              onClick={() => openAccountSettingsModal('password')}
              title="Open Admin Account Settings & Password Management"
            >
              Account Settings
            </button>
            <button
              type="button"
              className="btn-topbar-action"
              onClick={() => {
                if (activeTab === 'directory') setShowAddEmpModal(true);
                else if (activeTab === 'departments') setAddDeptTrigger((c) => c + 1);
                else setActiveTab('allocation');
              }}
            >
              {activeTab === 'directory'
                ? '+ Add Employee'
                : activeTab === 'departments'
                  ? '+ Add Department'
                  : '+ Allocate Task'}
            </button>
          </div>
        </header>

        {/* ---------------------------------------------------
            ANIMATED TAB VIEWPORT
        ---------------------------------------------------- */}
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: WORKLY_EASE }}
          >
            {/* ---------------------------------------------------
            VIEW A: DASHBOARD VIEW
        ---------------------------------------------------- */}
            {activeTab === 'dashboard' && (
              <div className="formal-view-container">
                {pendingAccessCount > 0 && (
                  <div className="ar-notification-banner">
                    <div>
                      <strong>{pendingAccessCount} Pending Employee Access Request{pendingAccessCount > 1 ? 's' : ''}</strong>
                      <span>New employee registration{pendingAccessCount > 1 ? 's are' : ' is'} awaiting your approval to access the Employee Portal.</span>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ width: 'auto', padding: '8px 16px', fontSize: '13px' }}
                      onClick={() => setActiveTab('accessRequests')}
                    >
                      Review Access Requests
                    </button>
                  </div>
                )}

                {/* Bento Banner */}
                <div className="bento-banner">
                  <div>
                    <span className="banner-tag">Operations Overview</span>
                    <h2>Executive Command Center</h2>
                    <p>
                      Real-time status tracking, employee task allocations, countdown timer monitoring, and instant deliverable evaluations.
                    </p>
                    <div className="admin-profile-pill">
                      Logged in as: <strong>{adminName}</strong> ({adminEmail})
                    </div>
                  </div>

                  <svg width="180" height="110" viewBox="0 0 180 110" fill="none">
                    <rect x="10" y="10" width="160" height="90" rx="14" fill="#FFFFFF" />
                    <rect x="24" y="24" width="60" height="10" rx="5" fill="#242158" />
                    <rect x="24" y="42" width="132" height="12" rx="6" fill="#FFF2EB" />
                    <rect x="24" y="42" width="95" height="12" rx="6" fill="#F16F28" />
                    <rect x="24" y="64" width="132" height="12" rx="6" fill="#FFF2EB" />
                    <rect x="24" y="64" width="118" height="12" rx="6" fill="#242158" />
                    <circle cx="144" cy="28" r="10" fill="#F16F28" />
                    <path d="M140 28L143 31L149 25" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                </div>

                {/* Bento KPI Overall Status Cards */}
                <div className="admin-overall-stats-grid">
                  <motion.div
                    className="admin-stat-card card-total"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28, delay: 0, ease: WORKLY_EASE }}
                  >
                    <div className="stat-card-header">
                      <span className="stat-card-label">Total Assigned</span>
                    </div>
                    <strong className="stat-card-value">
                      <CountUp to={tasks.length} />
                    </strong>
                    <span className="stat-card-hint">All tasks created</span>
                  </motion.div>

                  <motion.div
                    className="admin-stat-card card-pending"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28, delay: 0.05, ease: WORKLY_EASE }}
                  >
                    <div className="stat-card-header">
                      <span className="stat-card-label">Pending</span>
                    </div>
                    <strong className="stat-card-value">
                      <CountUp to={pendingCount} />
                    </strong>
                    <span className="stat-card-hint">Awaiting start</span>
                  </motion.div>

                  <motion.div
                    className="admin-stat-card card-in-progress"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28, delay: 0.1, ease: WORKLY_EASE }}
                  >
                    <div className="stat-card-header">
                      <span className="stat-card-label">In Progress</span>
                    </div>
                    <strong className="stat-card-value">
                      <CountUp to={inProgressCount} />
                    </strong>
                    <span className="stat-card-hint">Actively working</span>
                  </motion.div>

                  <motion.div
                    className="admin-stat-card card-completed"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28, delay: 0.15, ease: WORKLY_EASE }}
                  >
                    <div className="stat-card-header">
                      <span className="stat-card-label">Completed</span>
                    </div>
                    <strong className="stat-card-value">
                      <CountUp to={completedCount} />
                    </strong>
                    <span className="stat-card-hint">Finished tasks</span>
                  </motion.div>
                </div>

                {/* Overall Tasks Master Table */}
                <div className="card" id="tasks-master-table">
                  <div className="table-header-flex">
                    <div>
                      <h3 className="section-card-title">Overall Task Details & Deadlines</h3>
                      <p className="section-card-subtitle">
                        Live tracking of deliverables, timer limits, submitted proofs, and supervisor feedback.
                      </p>
                    </div>

                    <div className="filter-controls-row">
                      <div className="filter-pills">
                        {['All', 'Pending', 'In Progress', 'Completed'].map((status) => (
                          <button
                            key={status}
                            type="button"
                            className={filterStatus === status ? 'pill active' : 'pill'}
                            onClick={() => setFilterStatus(status)}
                          >
                            {status}
                          </button>
                        ))}
                      </div>

                      <input
                        type="text"
                        placeholder="Search user or task..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="formal-search-input"
                      />
                    </div>
                  </div>

                  <div className="table-wrapper">
                    <table className="admin-master-table">
                      <thead>
                        <tr>
                          <th className="th-assigned">Assigned To</th>
                          <th className="th-task">Task & Instructions</th>
                          <th className="th-status">Status</th>
                          <th className="th-proof">Work Submissions</th>
                          <th className="th-assigned-time">Assigned Time</th>
                          <th className="th-submitted-time">Submitted Time</th>
                          <th className="th-deadline-met">Deadline Met?</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleTasks.length === 0 ? (
                          <tr>
                            <td colSpan="7" style={{ textAlign: 'center', padding: '32px 16px', color: '#555282' }}>
                              <div className="workly-empty-inline">
                                <EmptyStateIllustration variant="tasks" size={96} />
                                <strong>No assigned tasks yet</strong>
                                <span>No tasks match your current filter or no tasks have been allocated yet.</span>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          visibleTasks.map((task) => {
                            const statusText = task.status || 'Pending';
                            const statusKey = statusText.toLowerCase().replace(/\s+/g, '-');
                            const deadlineMet = getDeadlineMetStatus(task);

                            // Attachments submitted by user for this task
                            const taskProofAttachments = allAttachments.filter(
                              (att) =>
                                String(att.taskId).trim() === String(task.id).trim() &&
                                (att.uploadDirection === 'User_to_Admin' || !att.uploadDirection)
                            );

                            const legacyProofLink = task.proofAttachment;
                            const hasLegacyProof =
                              legacyProofLink &&
                              !taskProofAttachments.some(
                                (att) =>
                                  (att.storagePath && legacyProofLink.includes(att.storagePath)) ||
                                  (att.id && legacyProofLink.includes(att.id))
                              );

                            const hasProof = taskProofAttachments.length > 0 || hasLegacyProof;

                            return (
                              <tr key={task.id} className={`admin-task-row row-${statusKey}`}>
                                {/* 1. Assigned To */}
                                <td className="td-assigned">
                                  <div className="assigned-user-name">
                                    <strong>{task.assignedTo}</strong>
                                  </div>
                                  {task.assignedToEmail && (
                                    <div className="assigned-user-email">{task.assignedToEmail}</div>
                                  )}
                                </td>

                                {/* 2. Task & Instructions */}
                                <td className="td-task">
                                  <div className="task-title-text" style={{ fontWeight: 700, color: '#242158' }}>
                                    {task.title}
                                  </div>
                                  {task.description && !task.description.toLowerCase().includes('review formal guidelines') && (
                                    <div style={{ fontSize: '13px', color: '#555282', marginTop: '4px', lineHeight: '1.4' }}>
                                      {task.description}
                                    </div>
                                  )}
                                  {task.adminAttachment && (
                                    <div style={{ marginTop: '6px' }}>
                                      <a
                                        href={task.adminAttachment.startsWith('/') ? `${BACKEND_URL}${task.adminAttachment}` : task.adminAttachment}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="admin-shared-doc-link"
                                        title="View document shared with employee"
                                      >
                                        Shared Document
                                      </a>
                                    </div>
                                  )}
                                  {/* Inline Admin Feedback */}
                                  <div className="task-inline-feedback-wrap" style={{ marginTop: '8px' }}>
                                    {feedbackEditingTaskId === task.id ? (
                                      <div className="feedback-edit-cell">
                                        <textarea
                                          className="feedback-inline-textarea"
                                          placeholder="Write guidance or review notes for user..."
                                          value={feedbackText}
                                          onChange={(e) => setFeedbackText(e.target.value)}
                                          rows={2}
                                          autoFocus
                                        />
                                        <div className="feedback-edit-actions">
                                          <button
                                            type="button"
                                            className="btn-feedback-save"
                                            disabled={submittingFeedback}
                                            onClick={() => handleSaveFeedback(task.id)}
                                          >
                                            Save Feedback
                                          </button>
                                          <button
                                            type="button"
                                            className="btn-feedback-cancel"
                                            onClick={() => setFeedbackEditingTaskId(null)}
                                          >
                                            Cancel
                                          </button>
                                        </div>
                                      </div>
                                    ) : task.adminFeedback ? (
                                      <div className="admin-feedback-display">
                                        <span className="feedback-quote-text" title={task.adminFeedback}>
                                          "{task.adminFeedback}"
                                        </span>
                                        <button
                                          type="button"
                                          className="btn-feedback-edit"
                                          title="Edit feedback"
                                          onClick={() => handleOpenFeedback(task)}
                                        >
                                          Edit
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        className="btn-give-feedback-sm"
                                        onClick={() => handleOpenFeedback(task)}
                                        title="Add admin guidance for this task"
                                      >
                                        + Add Feedback
                                      </button>
                                    )}
                                  </div>
                                </td>

                                {/* 3. Status */}
                                <td className="td-status status-cell">
                                  <span className={`badge ${statusKey}`}>
                                    {statusText}
                                  </span>
                                  {(task.adminChecked === true || task.adminChecked === 'true') && (
                                    <div style={{ marginTop: '6px' }}>
                                      <span className="badge-admin-checked-pill-sm">
                                        Checked
                                      </span>
                                    </div>
                                  )}
                                  <div style={{ marginTop: '6px' }}>
                                    <button
                                      type="button"
                                      className={`btn-check-toggle-sm ${task.adminChecked ? 'is-checked' : ''}`}
                                      onClick={() => handleToggleCheckTask(task.id, !task.adminChecked)}
                                      title={task.adminChecked ? 'Mark deliverables as unchecked' : 'Mark deliverables as checked by Admin'}
                                    >
                                      {task.adminChecked ? 'Uncheck' : 'Mark Checked'}
                                    </button>
                                  </div>
                                </td>

                                {/* 4. Work Submissions */}
                                <td className="td-proof">
                                  {!hasProof ? (
                                    <div className="empty-proof-box">
                                      <span className="empty-proof-text">— No submissions —</span>
                                    </div>
                                  ) : (
                                    <div className="proof-attachments-container">
                                      {taskProofAttachments.map((att) => {
                                        const attId = att.id || att.attachmentId;
                                        const previewUrl = `${BACKEND_URL}/api/attachments/download/${attId}?role=admin&disposition=inline`;
                                        const downloadUrl = `${BACKEND_URL}/api/attachments/download/${attId}?role=admin`;
                                        const ext = (att.originalFileName || att.fileName || '').split('.').pop().toUpperCase();

                                        return (
                                          <div key={attId} className="proof-attachment-card">
                                            <div className="proof-card-header">
                                              <span className="proof-file-type-badge">{ext || 'FILE'}</span>
                                              <span className="proof-file-name" title={att.originalFileName || att.fileName}>
                                                {att.originalFileName || att.fileName}
                                              </span>
                                            </div>

                                            <div className="proof-card-meta">
                                              <span className="proof-timestamp">
                                                {formatDateTime(att.createdAt || att.uploadedDate)}
                                              </span>
                                              {att.description && (
                                                <span className="proof-user-note" title={att.description}>
                                                  "{att.description}"
                                                </span>
                                              )}
                                            </div>

                                            <div className="proof-card-actions">
                                              <a
                                                href={previewUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="btn-proof-preview"
                                                title="Preview document in browser"
                                              >
                                                Preview
                                              </a>
                                              <a
                                                href={downloadUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="btn-proof-download"
                                                title="Download document"
                                              >
                                                Download
                                              </a>
                                            </div>
                                          </div>
                                        );
                                      })}

                                      {/* Legacy single proof link/file if present */}
                                      {hasLegacyProof && (
                                        <div className="proof-attachment-card legacy-proof-card">
                                          <div className="proof-card-header">
                                            <span className="proof-file-type-badge">LINK</span>
                                            <span className="proof-file-name" title={legacyProofLink}>
                                              {legacyProofLink.startsWith('/uploads/')
                                                ? legacyProofLink.split('/').pop()
                                                : 'External Link'}
                                            </span>
                                          </div>
                                          <div className="proof-card-actions">
                                            <a
                                              href={legacyProofLink.startsWith('/') ? `${BACKEND_URL}${legacyProofLink}` : legacyProofLink}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="btn-proof-preview"
                                            >
                                              {legacyProofLink.startsWith('/uploads/') ? 'View Document' : 'Open Link'}
                                            </a>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </td>

                                {/* 5. Assigned Time */}
                                <td className="td-assigned-time">
                                  <span className="time-display-text">
                                    {formatDateTime(task.createdAt || task.assignedDate || task.updatedAt)}
                                  </span>
                                </td>

                                {/* 6. Submitted Time */}
                                <td className="td-submitted-time">
                                  {task.completedAt || task.submittedAt ? (
                                    <span className="time-display-text submitted-highlight">
                                      {formatDateTime(task.completedAt || task.submittedAt)}
                                    </span>
                                  ) : (
                                    <span className="empty-time-text">— Not Submitted —</span>
                                  )}
                                </td>

                                {/* 7. Deadline Met? */}
                                <td className="td-deadline-met">
                                  <div className="deadline-met-cell">
                                    <span className={`deadline-met-pill ${deadlineMet.badgeClass}`}>
                                      {deadlineMet.status === 'Yes' && 'Yes'}
                                      {deadlineMet.status === 'No' && 'No'}
                                      {deadlineMet.status === 'Pending' && 'Pending'}
                                    </span>
                                    {task.deadline && (
                                      <div className="deadline-sub-info" title={`Deadline: ${task.deadline}`}>
                                        Due: {new Date(task.deadline).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ---------------------------------------------------
            VIEW A2: EMPLOYEE ACCESS REQUESTS VIEW
        ---------------------------------------------------- */}
            {activeTab === 'accessRequests' && (
              <AdminAccessRequestsPanel
                onRequestsChanged={(sum) => {
                  if (sum && typeof sum.pendingRequests === 'number') {
                    setPendingAccessCount(sum.pendingRequests);
                  }
                }}
              />
            )}

            {/* ---------------------------------------------------
            VIEW B: ATTENDANCE LOGS VIEW
        ---------------------------------------------------- */}
            {activeTab === 'attendance' && (
              <div className="formal-view-container">
                {/* Real GPS + Rotating QR, Office Timings, KPIs, Daily Classification Dashboard & Audit Log */}
                <AdminAttendanceLocationPanel />
              </div>
            )}

            {/* ---------------------------------------------------
            VIEW B1: LEAVE MANAGEMENT VIEW
        ---------------------------------------------------- */}
            {activeTab === 'leaves' && (
              <AdminLeaveManagementPanel
                onLeavesChanged={(sum) => {
                  if (sum && typeof sum.pendingRequests === 'number') {
                    setPendingLeavesCount(sum.pendingRequests);
                  }
                }}
              />
            )}

            {/* ---------------------------------------------------
            VIEW B1B: EMPLOYEE PERFORMANCE TRACKING VIEW
        ---------------------------------------------------- */}
            {activeTab === 'performance' && (
              <AdminPerformancePanel departments={departments} />
            )}

            {/* ---------------------------------------------------
            VIEW B2: DEPARTMENTS & COMPANY DOCUMENTS HUB
        ---------------------------------------------------- */}
            {activeTab === 'departments' && (
              <DepartmentsView
                departments={departments}
                onRefreshDepartments={() => {
                  fetchDepartments();
                  fetchUserModules();
                }}
                openAddModalTrigger={addDeptTrigger}
                onOpenEmployeeProfile={(emp, tab = 'personal') => {
                  const matched = userModules.find((u) => String(u.userId) === String(emp.userId || emp.id)) || emp;
                  setSelectedEmpForProfile(matched);
                  setProfileModalInitialTab(tab);
                }}
              />
            )}

            {/* ---------------------------------------------------
            VIEW C: EMPLOYEE DIRECTORY VIEW
        ---------------------------------------------------- */}
            {activeTab === 'directory' && (
              <div className="formal-view-container">
                {(() => {
                  const activeDepts = departments.filter((d) => d.status !== 'Archived');
                  const deptList = activeDepts.length > 0
                    ? activeDepts
                    : [
                      { code: 'IT', name: 'Information Technology' },
                      { code: 'HRD', name: 'Human Resource Development' },
                      { code: 'Finance', name: 'Finance & Accounts' },
                      { code: 'Marketing', name: 'Marketing & Growth' },
                    ];

                  const activeDeptFilter = selectedDept || 'All';
                  const q = memberSearchQuery.trim().toLowerCase();

                  const filteredEmployees = userModules.filter((m) => {
                    const mDept = (m.department || 'IT').trim();
                    const empCode = (m.employeeCode || 'Pending Login').toLowerCase();
                    const deptObj = deptList.find(
                      (d) => d.code.toLowerCase() === mDept.toLowerCase() || d.name.toLowerCase() === mDept.toLowerCase()
                    );

                    const matchesDept =
                      activeDeptFilter === 'All' ||
                      mDept.toLowerCase() === activeDeptFilter.toLowerCase() ||
                      (deptObj && deptObj.code.toLowerCase() === activeDeptFilter.toLowerCase()) ||
                      (deptObj && deptObj.name.toLowerCase() === activeDeptFilter.toLowerCase());

                    const matchesQuery =
                      !q ||
                      (m.name || '').toLowerCase().includes(q) ||
                      empCode.includes(q) ||
                      String(m.userId || m.id || '').toLowerCase().includes(q) ||
                      (m.email || '').toLowerCase().includes(q) ||
                      (m.personalEmail || '').toLowerCase().includes(q) ||
                      mDept.toLowerCase().includes(q) ||
                      (deptObj?.name || '').toLowerCase().includes(q) ||
                      (m.position || '').toLowerCase().includes(q);

                    return matchesDept && matchesQuery;
                  });

                  return (
                    <div className="card directory-table-card">
                      {/* Search, Department Filter & Add Employee Controls */}
                      <div className="directory-controls-bar">
                        <div className="directory-controls-left">
                          <div className="directory-heading-wrap">
                            <h3 className="section-card-title">Employee Directory</h3>
                            <span className="directory-count-pill">
                              {filteredEmployees.length} of {userModules.length} Employees
                            </span>
                          </div>
                          <div className="directory-filter-pills">
                            <button
                              type="button"
                              className={activeDeptFilter === 'All' ? 'pill active' : 'pill'}
                              onClick={() => setSelectedDept('All')}
                            >
                              All Departments ({userModules.length})
                            </button>
                            {deptList.map((d) => {
                              const count = userModules.filter(
                                (m) =>
                                  (m.department || 'IT').toLowerCase() === d.code.toLowerCase() ||
                                  (m.department || '').toLowerCase() === d.name.toLowerCase()
                              ).length;
                              return (
                                <button
                                  key={d.id || d.code}
                                  type="button"
                                  className={activeDeptFilter.toLowerCase() === d.code.toLowerCase() ? 'pill active' : 'pill'}
                                  onClick={() => setSelectedDept(d.code)}
                                >
                                  {d.code} ({count})
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="directory-controls-right">
                          <select
                            className="formal-select directory-dept-select"
                            value={activeDeptFilter}
                            onChange={(e) => setSelectedDept(e.target.value)}
                            aria-label="Filter by Department"
                          >
                            <option value="All">All Departments</option>
                            {deptList.map((d) => (
                              <option key={d.id || d.code} value={d.code}>
                                {d.name} ({d.code})
                              </option>
                            ))}
                          </select>

                          <input
                            type="text"
                            placeholder="Search by Name, ID, Email, or Department..."
                            value={memberSearchQuery}
                            onChange={(e) => setMemberSearchQuery(e.target.value)}
                            className="formal-search-input directory-search-input"
                            aria-label="Search Employees"
                          />

                          <button
                            type="button"
                            className="btn-primary directory-add-btn"
                            onClick={() => setShowAddEmpModal(true)}
                          >
                            + Add New Employee
                          </button>
                        </div>
                      </div>

                      {/* Structured Row-Wise Employee Directory Table */}
                      {filteredEmployees.length === 0 ? (
                        <div className="dept-empty-panel" style={{ marginTop: '12px' }}>
                          <EmptyStateIllustration variant="directory" size={96} />
                          <h4>No matching employees found</h4>
                          <p>
                            {q || activeDeptFilter !== 'All'
                              ? 'Try clearing the search query or selecting All Departments.'
                              : 'Use "+ Add New Employee" to register your first employee account.'}
                          </p>
                        </div>
                      ) : (
                        <div className="table-responsive directory-table-scroll">
                          <table className="formal-table directory-table">
                            <thead>
                              <tr>
                                <th>Employee ID</th>
                                <th>Employee Name</th>
                                <th>Email Address</th>
                                <th>Department</th>
                                <th>Designation</th>
                                <th>Joining Date</th>
                                <th>Employment Status</th>
                                <th>Actions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredEmployees.map((m) => {
                                const dept = m.department || 'IT';
                                const empCode = m.employeeCode || 'Pending Login';
                                const statusLabel = m.accountStatus || 'Active';
                                const statusSlug = statusLabel.toLowerCase().replace(/\s+/g, '-');
                                const designation =
                                  m.position ||
                                  (dept === 'IT'
                                    ? 'Software Engineer'
                                    : dept === 'HRD'
                                      ? 'HR Specialist'
                                      : dept === 'Finance'
                                        ? 'Finance Analyst'
                                        : 'Marketing Associate');

                                return (
                                  <tr key={m.userId || m.id || m.email}>
                                    <td className="dir-col-id">
                                      <span className="dir-emp-id-badge">{empCode}</span>
                                    </td>
                                    <td className="dir-col-name">
                                      <div className="dir-name-primary" title={m.name}>{m.name}</div>
                                      <div className="dir-username-sub">@{m.username}</div>
                                    </td>
                                    <td className="dir-col-email">
                                      <div className="dir-email-primary" title={m.email}>{m.email}</div>
                                      {m.personalEmail && m.personalEmail.toLowerCase() !== (m.email || '').toLowerCase() && (
                                        <div className="dir-email-secondary" title={`Personal: ${m.personalEmail}`}>
                                          Personal: {m.personalEmail}
                                        </div>
                                      )}
                                    </td>
                                    <td className="dir-col-dept">
                                      <span className={`dept-badge ${dept.toLowerCase()}`}>{dept}</span>
                                    </td>
                                    <td className="dir-col-designation">
                                      <span className="dir-designation-text" title={designation}>{designation}</span>
                                      <div>
                                        <span className={`emp-category-badge ${(m.employeeCategory || 'EXPERIENCED').toLowerCase()}`}>
                                          {m.employeeCategory === 'INTERN' ? 'Intern' : 'Experienced'}
                                        </span>
                                      </div>
                                    </td>
                                    <td className="dir-col-date">
                                      {m.joiningDate || '—'}
                                    </td>
                                    <td className="dir-col-status">
                                      <span className={`emp-status-badge ${statusSlug}`}>
                                        {statusLabel}
                                      </span>
                                    </td>
                                    <td className="dir-col-actions">
                                      <div className="dir-actions-row">
                                        <button
                                          type="button"
                                          className="btn-tbl-sm primary"
                                          onClick={() => {
                                            setSelectedEmpForProfile(m);
                                            setProfileModalInitialTab('personal');
                                          }}
                                        >
                                          View Profile
                                        </button>
                                        <button
                                          type="button"
                                          className={`btn-tbl-sm ${['Deactivated', 'Rejected', 'Pending Approval', 'Pending Activation'].includes(statusLabel) ? 'activate' : 'danger'}`}
                                          onClick={() => handleQuickToggleStatus(m)}
                                          title={['Deactivated', 'Rejected', 'Pending Approval', 'Pending Activation'].includes(statusLabel) ? 'Approve & activate account' : 'Deactivate account'}
                                        >
                                          {['Deactivated', 'Rejected', 'Pending Approval', 'Pending Activation'].includes(statusLabel) ? 'Approve / Activate' : 'Deactivate'}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn-tbl-sm delete"
                                          onClick={() => handleDeleteEmployee(m)}
                                          disabled={deletingEmpId === (m.userId || m.id)}
                                          title={`Permanently delete ${m.name}`}
                                        >
                                          {deletingEmpId === (m.userId || m.id) ? 'Deleting...' : 'Delete'}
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
                  );
                })()}
              </div>
            )}

            {/* ---------------------------------------------------
            VIEW: EMPLOYEE DOCUMENTS & CLOUD RECORDS
        ---------------------------------------------------- */}
            {activeTab === 'documents' && (
              <div className="formal-view-container">
                <div className="card documents-hub-card">
                  <div className="docs-hub-banner">
                    <div>
                      <h3 className="section-card-title">Employee Document Management & Cloud Storage</h3>
                      <p className="docs-hub-subtitle">
                        Organize government IDs, employment contracts, and educational certificates securely in cloud storage.
                      </p>
                    </div>
                    <div className="docs-hub-stats-pills">
                      <span className="pill-stat">
                        <strong>{userModules.length}</strong> Employees
                      </span>
                      <span className="pill-stat">
                        <strong>{userModules.reduce((acc, m) => acc + (m.documentsCount || 0), 0)}</strong> Cloud Files
                      </span>
                    </div>
                  </div>

                  {/* Quick Employee Selector Grid */}
                  <div className="docs-emp-selector-section">
                    <h4>Select an Employee to Manage Documents</h4>
                    <div className="docs-emp-cards-grid">
                      {userModules.map((emp, idx) => {
                        const initials = (emp.name || 'EM').slice(0, 2).toUpperCase();
                        return (
                          <motion.div
                            key={emp.userId || emp.email}
                            className="docs-emp-selection-card"
                            initial={{ opacity: 0, y: 12 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.26, delay: Math.min(idx * 0.04, 0.28), ease: WORKLY_EASE }}
                            whileHover={{ y: -3 }}
                            onClick={() => {
                              setSelectedEmpForProfile(emp);
                              setProfileModalInitialTab('documents');
                            }}
                          >
                            <div className="docs-emp-card-avatar">{initials}</div>
                            <div className="docs-emp-card-info">
                              <h5>{emp.name}</h5>
                              <span className="docs-emp-card-email">{emp.email}</span>
                              <div className="docs-emp-card-pills">
                                <span className={`dept-badge ${(emp.department || 'IT').toLowerCase()}`}>
                                  {emp.department || 'IT'}
                                </span>
                                <span className="docs-count-tag">
                                  {emp.documentsCount || 0} Documents
                                </span>
                              </div>
                            </div>
                            <button type="button" className="btn-open-emp-docs">
                              Open Docs &rarr;
                            </button>
                          </motion.div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ---------------------------------------------------
            VIEW D: TASK ALLOCATION VIEW
        ---------------------------------------------------- */}
            {activeTab === 'allocation' && (
              <div className="formal-view-container">
                <div className="card allocation-card">
                  <div className="form-title-row">
                    <div>
                      <h3 className="section-card-title">Task Allocation Center</h3>
                    </div>
                    <span className="assign-timer-hint">Timer activates on assignment</span>
                  </div>

                  <form onSubmit={handleAssignTask} className="allocation-form-grid">
                    <div className="form-row-duo">
                      <div className="input-group">
                        <label>Filter By Department (Optional)</label>
                        <select
                          value={allocationDept}
                          onChange={(e) => setAllocationDept(e.target.value)}
                          className="formal-select"
                        >
                          <option value="All">All Departments</option>
                          {(departments.filter((d) => d.status !== 'Archived').length > 0
                            ? departments.filter((d) => d.status !== 'Archived')
                            : [
                              { code: 'IT', name: 'IT Department' },
                              { code: 'HRD', name: 'HRD Department' },
                              { code: 'Marketing', name: 'Marketing Department' },
                            ]
                          ).map((d) => (
                            <option key={d.id || d.code} value={d.code}>
                              {d.name} ({d.code})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="input-group">
                        <label>Team Member Name <span style={{ color: '#EF4444' }}>*</span></label>
                        <input
                          type="text"
                          list="allocation-team-names"
                          placeholder="Type or select member (e.g. Alex Rivera)"
                          value={assignedTo}
                          onChange={(e) => setAssignedTo(e.target.value)}
                          required
                          className="formal-input"
                        />
                        <datalist id="allocation-team-names">
                          {userModules
                            .filter((m) => allocationDept === 'All' || (m.department || 'IT') === allocationDept)
                            .map((m) => (
                              <option key={m.userId || m.email} value={m.name}>
                                {m.name} (@{m.username}) — {m.department || 'IT'}
                              </option>
                            ))}
                        </datalist>
                      </div>
                    </div>

                    <div className="input-group">
                      <label>Deliverable Title <span style={{ color: '#EF4444' }}>*</span></label>
                      <input
                        type="text"
                        placeholder="e.g. Build Payment Gateway Integration"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        required
                        className="formal-input"
                      />
                    </div>

                    <div className="input-group">
                      <label>Work Instructions & Acceptance Criteria (Optional)</label>
                      <textarea
                        placeholder="Provide detailed instructions, requirements, deliverables, and expectations..."
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        rows={3}
                        className="formal-textarea"
                      />
                    </div>

                    {/* Share Document / Attachment */}
                    <div className="input-group">
                      <label>Share Project Brief / Attachment Document (Optional)</label>
                      <div className="resume-inputs-flex">
                        <label className="btn-resume-file-picker">
                          {isUploadingAdminDoc ? 'Uploading...' : adminDocFileName ? 'Change Document' : 'Upload Document'}
                          <input
                            type="file"
                            accept=".pdf,.doc,.docx,.xls,.xlsx,.zip,.png,.jpg,.jpeg,application/pdf"
                            onChange={(e) => handleAdminDocUpload(e.target.files[0])}
                            style={{ display: 'none' }}
                            disabled={isUploadingAdminDoc}
                          />
                        </label>
                        <span className="resume-or-divider">or URL:</span>
                        <input
                          type="text"
                          value={adminDocAttachment}
                          onChange={(e) => {
                            setAdminDocAttachment(e.target.value);
                            setAdminDocFileName('');
                          }}
                          placeholder="https://... or uploaded file path"
                          className="resume-url-input"
                        />
                      </div>
                      {adminDocAttachment && (
                        <div className="resume-attached-preview">
                          <span>Attached Document: <strong>{adminDocFileName || adminDocAttachment}</strong></span>
                          <button
                            type="button"
                            className="btn-clear-resume"
                            onClick={() => {
                              setAdminDocAttachment('');
                              setAdminDocFileName('');
                              setAdminDocFile(null);
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Deadline & Timer */}
                    <div className="deadline-form-group">
                      <div className="deadline-input-header">
                        <label className="deadline-input-label">
                          Deadline & Time Limit:
                        </label>
                        <div className="deadline-preset-buttons">
                          <span className="deadline-presets-label">Quick Set:</span>
                          <button type="button" className="btn-preset-chip" onClick={() => setQuickDeadline(30)}>+30m</button>
                          <button type="button" className="btn-preset-chip" onClick={() => setQuickDeadline(60)}>+1h</button>
                          <button type="button" className="btn-preset-chip" onClick={() => setQuickDeadline(240)}>+4h</button>
                          <button type="button" className="btn-preset-chip" onClick={() => setQuickDeadline(1440)}>+1d</button>
                          <button type="button" className="btn-preset-chip" onClick={() => setQuickDeadline(2880)}>+2d</button>
                          {deadline && (
                            <button type="button" className="btn-preset-clear" onClick={() => setDeadline('')}>Clear</button>
                          )}
                        </div>
                      </div>
                      <input
                        type="datetime-local"
                        value={deadline}
                        onChange={(e) => setDeadline(e.target.value)}
                        className="deadline-datetime-input"
                      />
                      {deadline && (
                        <small className="deadline-target-note">
                          Time limit set: <strong>{new Date(deadline).toLocaleString()}</strong>. Real-time timer starts upon allocation.
                        </small>
                      )}
                    </div>

                    <div className="allocation-submit-row">
                      <button type="submit" className="btn-primary allocate-submit-btn">
                        + Allocate Deliverable Now
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* ---------------------------------------------------
            VIEW E: WORK SUBMISSIONS REVIEW VIEW
        ---------------------------------------------------- */}
            {activeTab === 'submissions' && (
              <div className="formal-view-container">
                <div className="card">
                  <div className="table-header-flex">
                    <div>
                      <h3 className="section-card-title">Employee Work Submissions</h3>
                      <p className="section-card-subtitle">
                        Review submitted deliverables, inspect uploaded documents or project links, and send feedback.
                      </p>
                    </div>

                    <div className="filter-controls-row">
                      <div className="filter-pills">
                        {['All', 'With Documents', 'With Links', 'Feedback Given'].map((type) => (
                          <button
                            key={type}
                            type="button"
                            className={submissionFilter === type ? 'pill active' : 'pill'}
                            onClick={() => setSubmissionFilter(type)}
                          >
                            {type}
                          </button>
                        ))}
                      </div>

                      <input
                        type="text"
                        placeholder="Search submissions..."
                        value={submissionSearch}
                        onChange={(e) => setSubmissionSearch(e.target.value)}
                        className="formal-search-input"
                      />
                    </div>
                  </div>

                  <div className="table-wrapper">
                    <table className="admin-master-table">
                      <thead>
                        <tr>
                          <th>Deliverable & Member</th>
                          <th>Work Submissions</th>
                          <th>Submission Status</th>
                          <th>Deadline Compliance</th>
                          <th>Admin Feedback</th>
                          <th style={{ textAlign: 'center' }}>Admin Review Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {submissionsList
                          .filter((t) => {
                            if (submissionFilter === 'With Documents') {
                              return t.proofAttachment && t.proofAttachment.startsWith('/uploads/');
                            }
                            if (submissionFilter === 'With Links') {
                              return t.proofAttachment && !t.proofAttachment.startsWith('/uploads/');
                            }
                            if (submissionFilter === 'Feedback Given') {
                              return t.adminFeedback && t.adminFeedback.trim().length > 0;
                            }
                            return true;
                          })
                          .filter((t) => {
                            if (!submissionSearch) return true;
                            const q = submissionSearch.toLowerCase();
                            return (
                              t.title.toLowerCase().includes(q) ||
                              t.assignedTo.toLowerCase().includes(q)
                            );
                          })
                          .map((task) => {
                            const timerInfo = getTaskDeadlineInfo(task, currentTime);
                            return (
                              <tr key={task.id} className={`admin-task-row ${timerInfo.rowClass}`}>
                                <td>
                                  <strong className="sub-task-title">{task.title}</strong>
                                  <span className="sub-task-assignee">Assigned to: <strong>{task.assignedTo}</strong></span>
                                  {task.description && (
                                    <p className="sub-task-desc">{task.description}</p>
                                  )}
                                  {task.adminAttachment && (
                                    <div style={{ marginTop: '5px' }}>
                                      <a
                                        href={task.adminAttachment.startsWith('/') ? `${BACKEND_URL}${task.adminAttachment}` : task.adminAttachment}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="admin-shared-doc-link"
                                      >
                                        View Assigned Document
                                      </a>
                                    </div>
                                  )}
                                </td>
                                <td>
                                  {task.proofAttachment ? (
                                    <a
                                      href={task.proofAttachment.startsWith('/') ? `${BACKEND_URL}${task.proofAttachment}` : task.proofAttachment}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="admin-proof-badge"
                                    >
                                      {task.proofAttachment.startsWith('/uploads/') ? 'View Document' : 'Open Link'}
                                    </a>
                                  ) : (
                                    <span style={{ color: '#94a3b8' }}>— No attachment —</span>
                                  )}
                                </td>
                                <td>
                                  <span className={`badge ${(task.status || 'Pending').toLowerCase().replace(' ', '-')}`}>
                                    {task.status || 'Pending'}
                                  </span>
                                </td>
                                <td>
                                  <div className={`deadline-timer-badge ${timerInfo.badgeClass}`}>
                                    <div className="timer-main-badge">{timerInfo.primaryText}</div>
                                    {timerInfo.secondaryText && (
                                      <div className="timer-sub-text">{timerInfo.secondaryText}</div>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  {feedbackEditingTaskId === task.id ? (
                                    <div className="feedback-edit-cell">
                                      <textarea
                                        className="feedback-inline-textarea"
                                        placeholder="Write guidance or review notes for user..."
                                        value={feedbackText}
                                        onChange={(e) => setFeedbackText(e.target.value)}
                                        rows={2}
                                        autoFocus
                                      />
                                      <div className="feedback-edit-actions">
                                        <button
                                          type="button"
                                          className="btn-feedback-save"
                                          disabled={submittingFeedback}
                                          onClick={() => handleSaveFeedback(task.id)}
                                        >
                                          {submittingFeedback ? 'Saving...' : 'Save Feedback'}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn-feedback-cancel"
                                          onClick={() => setFeedbackEditingTaskId(null)}
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    </div>
                                  ) : task.adminFeedback ? (
                                    <div className="admin-feedback-display">
                                      <span className="feedback-quote-text" title={task.adminFeedback}>
                                        "{task.adminFeedback}"
                                      </span>
                                      <button
                                        type="button"
                                        className="btn-feedback-edit"
                                        title="Edit feedback"
                                        onClick={() => handleOpenFeedback(task)}
                                      >
                                        Edit
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn-give-feedback"
                                      onClick={() => handleOpenFeedback(task)}
                                    >
                                      + Give Feedback
                                    </button>
                                  )}
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  {(task.adminChecked === true || task.adminChecked === 'true') ? (
                                    <div className="checked-status-action-cell">
                                      <span className="badge-admin-checked-pill">
                                        Checked
                                      </span>
                                      <button
                                        type="button"
                                        className="btn-undo-check-action"
                                        onClick={() => handleToggleCheckTask(task.id, false)}
                                        title="Click to mark as unreviewed"
                                      >
                                        Undo
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn-mark-checked-action"
                                      onClick={() => handleToggleCheckTask(task.id, true)}
                                      title="Mark this project deliverables as checked & reviewed"
                                    >
                                      Mark as Checked
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* =====================================================
          3. ADD NEW EMPLOYEE MODAL (DEPARTMENT WISE)
      ===================================================== */}
      <AnimatePresence>
        {showAddEmpModal && (
          <motion.div
            className="modal-overlay"
            onClick={() => setShowAddEmpModal(false)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <motion.div
              className="admin-settings-card admin-add-emp-card hrd-large-form-modal"
              onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, scale: 0.96, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={{ duration: 0.22, ease: WORKLY_EASE }}
            >
              <div className="modal-header">
                <div>
                  <h3>Add New Employee</h3>
                  <p>Register new staff member into enterprise department modules</p>
                </div>
                <button className="btn-close" onClick={() => setShowAddEmpModal(false)}>Cancel</button>
              </div>

              {empModalMsg.text && (
                <div className={`settings-alert ${empModalMsg.type}`}>
                  {empModalMsg.text}
                </div>
              )}

              <form onSubmit={handleAddEmployee} className="settings-form">
                <HrdCategoryFormFields
                  employeeCategory={newEmpCategory}
                  onCategoryChange={(cat) => {
                    setNewEmpCategory(cat);
                    if (cat === 'INTERN') {
                      setNewEmpInternDetails((p) => ({ ...p, assignedDepartment: p.assignedDepartment || newEmpDept }));
                    }
                  }}
                  personalDetails={newEmpPersonalDetails}
                  onPersonalChange={setNewEmpPersonalDetails}
                  employeeDetails={{ department: newEmpDept, name: newEmpName, contactNumber: newEmpContact, position: newEmpPosition, joiningDate: newEmpJoiningDate }}
                  onEmployeeChange={(v) => {
                    setNewEmpDept(v.department || newEmpDept);
                    setNewEmpName(v.name ?? newEmpName);
                    setNewEmpContact(v.contactNumber ?? newEmpContact);
                    setNewEmpPosition(v.position ?? newEmpPosition);
                    setNewEmpJoiningDate(v.joiningDate ?? newEmpJoiningDate);
                  }}
                  internDetails={newEmpInternDetails}
                  onInternChange={setNewEmpInternDetails}
                  previousCompanies={newEmpPrevCompanies}
                  onPreviousCompaniesChange={setNewEmpPrevCompanies}
                  professionalReferences={newEmpReferences}
                  onReferencesChange={setNewEmpReferences}
                  departments={departments}
                  requireFields={true}
                />
                <div className="form-row">
                  <div className="form-group">
                    <label>Official Email <span className="required-star">*</span></label>
                    <input
                      type="email"
                      required
                      value={newEmpEmail}
                      onChange={(e) => setNewEmpEmail(e.target.value)}
                      placeholder="e.g. alex@company.com"
                    />
                  </div>

                  <div className="form-group">
                    <label>Username (Login ID)</label>
                    <input
                      type="text"
                      value={newEmpUsername}
                      onChange={(e) => setNewEmpUsername(e.target.value)}
                      placeholder="e.g. alex.rivera"
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label>Initial Login Password <span className="required-star">*</span></label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={newEmpPassword}
                      onChange={(e) => setNewEmpPassword(e.target.value)}
                      placeholder="Minimum 6 characters"
                    />
                  </div>

                  <div className="form-group">
                    <label>Personal Email Address (Optional)</label>
                    <input
                      type="email"
                      value={newEmpPersonalEmail}
                      onChange={(e) => setNewEmpPersonalEmail(e.target.value)}
                      placeholder="e.g. employee.personal@gmail.com"
                    />
                  </div>
                </div>

                <div style={{ backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: '6px', padding: '12px 14px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '12px', fontWeight: '700', color: '#166534', display: 'block', marginBottom: '4px' }}>Direct Admin Approval</span>
                  <span style={{ fontSize: '12px', color: '#15803D', lineHeight: '1.4', display: 'block' }}>
                    Employees created by an Administrator are immediately marked as Approved and can sign in right away using their email/username and initial password.
                  </span>
                </div>

                {/* Resume Document Upload & URL */}
                <div className="form-group resume-upload-group">
                  <label>Resume (PDF / DOC / Document Link)</label>
                  <div className="resume-inputs-flex">
                    <label className="btn-resume-file-picker">
                      {isUploadingResume ? 'Uploading...' : resumeFileName ? 'Change Resume' : 'Upload Resume File'}
                      <input
                        type="file"
                        accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                        onChange={(e) => handleResumeUpload(e.target.files[0])}
                        style={{ display: 'none' }}
                        disabled={isUploadingResume}
                      />
                    </label>
                    <span className="resume-or-divider">or URL:</span>
                    <input
                      type="text"
                      value={newEmpResume}
                      onChange={(e) => {
                        setNewEmpResume(e.target.value);
                        setResumeFileName('');
                      }}
                      placeholder="https://... or uploaded file path"
                      className="resume-url-input"
                    />
                  </div>
                  {newEmpResume && (
                    <div className="resume-attached-preview">
                      <span>Attached Resume: <strong>{resumeFileName || newEmpResume}</strong></span>
                      <button
                        type="button"
                        className="btn-clear-resume"
                        onClick={() => {
                          setNewEmpResume('');
                          setResumeFileName('');
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>


                <div className="modal-actions">
                  <button
                    type="button"
                    className="btn-cancel"
                    onClick={() => setShowAddEmpModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn-save"
                    disabled={isAddingEmp || isUploadingResume}
                  >
                    {isAddingEmp ? 'Adding Member...' : 'Add New Member'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* =====================================================
          4. ADMIN ACCOUNT SETTINGS & CHANGE PASSWORD MODAL
      ===================================================== */}
      <AnimatePresence>
        {showSettings && (
          <motion.div
            className="modal-overlay"
            onClick={() => setShowSettings(false)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <motion.div
              className="admin-settings-card"
              onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, scale: 0.96, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={{ duration: 0.22, ease: WORKLY_EASE }}
            >
              <div className="modal-header">
                <div>
                  <h3>Account Settings</h3>
                  <p>Manage administrator profile details and change your portal password</p>
                </div>
                <button type="button" className="btn-close" onClick={() => setShowSettings(false)}>
                  Close
                </button>
              </div>

              <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', borderBottom: '1px solid #E2E8F0', paddingBottom: '10px' }}>
                <button
                  type="button"
                  className={settingsSection === 'password' ? 'btn-primary' : 'btn-secondary-outline'}
                  style={{ width: 'auto', padding: '7px 14px', fontSize: '13px' }}
                  onClick={() => {
                    setSettingsSection('password');
                    setSettingsMsg({ type: '', text: '' });
                  }}
                >
                  Change Password
                </button>
                <button
                  type="button"
                  className={settingsSection === 'profile' ? 'btn-primary' : 'btn-secondary-outline'}
                  style={{ width: 'auto', padding: '7px 14px', fontSize: '13px' }}
                  onClick={() => {
                    setSettingsSection('profile');
                    setSettingsMsg({ type: '', text: '' });
                  }}
                >
                  Profile Information
                </button>
              </div>

              <AnimatePresence>
                {settingsMsg.text && (
                  <AnimatedStatusBanner
                    key={settingsMsg.text}
                    type={settingsMsg.type === 'error' ? 'error' : 'success'}
                    style={{ marginBottom: 14 }}
                  >
                    {settingsMsg.text}
                  </AnimatedStatusBanner>
                )}
              </AnimatePresence>

              {settingsSection === 'password' ? (
                <form onSubmit={handleChangeAdminPassword} className="settings-form">
                  <PasswordInputField
                    id="admin-current-password"
                    groupClassName="form-group"
                    label="Current Password"
                    placeholder="Enter your current password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    autoComplete="current-password"
                    disabled={isUpdatingCredentials}
                    required
                  />

                  <PasswordInputField
                    id="admin-new-password"
                    groupClassName="form-group"
                    label="New Password"
                    placeholder="Minimum 6 characters"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={6}
                    disabled={isUpdatingCredentials}
                    required
                  />

                  <PasswordInputField
                    id="admin-confirm-password"
                    groupClassName="form-group"
                    label="Confirm New Password"
                    placeholder="Re-enter new password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={6}
                    disabled={isUpdatingCredentials}
                    required
                  />

                  <div className="modal-actions">
                    <button
                      type="button"
                      className="btn-cancel"
                      onClick={() => setShowSettings(false)}
                      disabled={isUpdatingCredentials}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn-save"
                      disabled={isUpdatingCredentials}
                    >
                      {isUpdatingCredentials ? 'Updating Password...' : 'Change Password'}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleUpdateCredentials} className="settings-form">
                  <div className="form-group">
                    <label htmlFor="admin-display-name">Admin Display Name</label>
                    <input
                      id="admin-display-name"
                      type="text"
                      required
                      value={adminName}
                      onChange={(e) => setAdminName(e.target.value)}
                      placeholder="e.g. System Administrator"
                      disabled={isUpdatingCredentials}
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="admin-login-email">Admin Email (Login ID)</label>
                    <input
                      id="admin-login-email"
                      type="email"
                      required
                      value={adminEmail}
                      onChange={(e) => setAdminEmail(e.target.value)}
                      placeholder="e.g. admin@aimv.com"
                      disabled={isUpdatingCredentials}
                    />
                  </div>

                  <PasswordInputField
                    id="admin-profile-auth-password"
                    groupClassName="form-group"
                    label="Current Password (Required to Confirm)"
                    placeholder="Enter current password to save profile"
                    value={profileAuthPassword}
                    onChange={(e) => setProfileAuthPassword(e.target.value)}
                    autoComplete="current-password"
                    disabled={isUpdatingCredentials}
                    required
                  />

                  <div className="modal-actions">
                    <button
                      type="button"
                      className="btn-cancel"
                      onClick={() => setShowSettings(false)}
                      disabled={isUpdatingCredentials}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="btn-save"
                      disabled={isUpdatingCredentials}
                    >
                      {isUpdatingCredentials ? 'Saving Profile...' : 'Save Profile'}
                    </button>
                  </div>
                </form>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* WORK SUBMISSIONS & ATTACHMENTS MODAL */}
      <AnimatePresence>
        {attachmentModalTask && (
          <motion.div
            className="modal-overlay"
            onClick={() => setAttachmentModalTask(null)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <motion.div
              className="admin-attachment-modal-card"
              onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, scale: 0.96, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              transition={{ duration: 0.22, ease: WORKLY_EASE }}
            >
              <div className="modal-header">
                <div>
                  <h3>Task Deliverables & Files</h3>
                  <p>
                    Deliverable: <strong>{attachmentModalTask.title}</strong> — Assigned to: <strong>{attachmentModalTask.assignedTo}</strong> (Task #{attachmentModalTask.id})
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-modal-close"
                  onClick={() => setAttachmentModalTask(null)}
                  aria-label="Close"
                >
                  Close
                </button>
              </div>
              <div className="modal-body-attachments">
                <AttachmentManager
                  taskId={attachmentModalTask.id}
                  currentUser={{
                    role: 'admin',
                    email: adminUser?.email || 'admin@aimv.com',
                    name: adminUser?.name || 'Administrator',
                  }}
                  uploadDirection="Admin_to_User"
                  title="Task Files & Deliverables"
                  canUpload={false}
                />
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>



      {/* =====================================================
          6. EMPLOYEE PROFILE & DOCUMENT MANAGEMENT MODAL
      ===================================================== */}
      <EmployeeProfileModal
        isOpen={Boolean(selectedEmpForProfile)}
        onClose={() => setSelectedEmpForProfile(null)}
        employee={selectedEmpForProfile}
        initialTab={profileModalInitialTab}
        departments={departments.filter((d) => d.status !== 'Archived')}
        onEmployeeUpdated={() => {
          fetchUserModules();
          fetchAttendanceLogs();
          fetchDepartments();
        }}
      />
    </div>
  );
}
