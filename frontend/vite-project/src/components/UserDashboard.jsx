import React, { useEffect, useState, useMemo } from 'react';
import axios from 'axios';
import { AnimatePresence, motion } from 'motion/react';
import socket from '../socket';
import { API_BASE_URL, BACKEND_URL } from '../config';
import { getTaskDeadlineInfo, getDeadlineMetStatus } from '../utils/timerUtils';
import { formatFileSize, formatDate, getFileTypeBadge } from './AttachmentManager';
import EmployeeAttendanceSection from './EmployeeAttendanceSection';
import EmployeeLeavesSection from './EmployeeLeavesSection';
import EmployeePerformanceSection from './EmployeePerformanceSection';
import {
  AnimatedStatusBanner,
  CountUp,
  EmptyStateIllustration,
  SkeletonCards,
  WORKLY_EASE,
} from './MotionPrimitives';
import BrandLogo from './BrandLogo';

const API_URL = API_BASE_URL;

function getTaskId(task) {
  return task.id ?? task._id;
}

function StatusBadge({ status }) {
  const value = status || 'Pending';
  return (
    <span className={`badge ${value.toLowerCase().replace(/\s+/g, '-')}`}>
      <span className="status-dot" />
      {value}
    </span>
  );
}

export default function UserDashboard({ userEmail, currentUser, onLogout, routeTab, onNavigateSection }) {
  // Navigation synced with URL route: 'personal' | 'tasks' | 'documents' | 'attendance'
  const [activeSection, setActiveSectionState] = useState(routeTab || 'tasks');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (routeTab && routeTab !== activeSection) {
      setActiveSectionState(routeTab);
    }
    setMobileMenuOpen(false);
  }, [routeTab]);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const setActiveSection = (nextSec) => {
    setActiveSectionState(nextSec);
    if (onNavigateSection) onNavigateSection(nextSec);
  };

  // Profile State
  const [profile, setProfile] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [profileError, setProfileError] = useState('');

  // Tasks State
  const [tasks, setTasks] = useState([]);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [tasksError, setTasksError] = useState('');
  const [taskFilterStatus, setTaskFilterStatus] = useState('All');
  const [savingTaskId, setSavingTaskId] = useState(null);

  // Multi-file Attachment State (per task)
  // Map of taskId -> Array of File objects
  const [selectedFilesByTask, setSelectedFilesByTask] = useState({});
  // Map of taskId -> message string
  const [messagesByTask, setMessagesByTask] = useState({});
  // Map of taskId -> boolean
  const [uploadingByTask, setUploadingByTask] = useState({});
  // Map of taskId -> { type: 'success' | 'error', text: string }
  const [feedbackByTask, setFeedbackByTask] = useState({});

  // Documents State
  const [officialDocs, setOfficialDocs] = useState([]);
  const [loadingOfficialDocs, setLoadingOfficialDocs] = useState(false);
  const [taskAttachments, setTaskAttachments] = useState([]);
  const [loadingAttachments, setLoadingAttachments] = useState(false);
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [docFilterCategory, setDocFilterCategory] = useState('All'); // 'All' | 'Official' | 'Task'
  const [docSortOrder, setDocSortOrder] = useState('newest'); // 'newest' | 'oldest'

  // Timer Tick & Notifications
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [unreadLeaveCount, setUnreadLeaveCount] = useState(0);

  const userName =
    profile?.name || currentUser?.name || (userEmail ? userEmail.split('@')[0] : 'Employee');

  // Live countdown timer interval
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Fetch Employee Profile
  const fetchProfile = async () => {
    if (!userEmail) return;
    try {
      setLoadingProfile(true);
      setProfileError('');
      const res = await axios.get(`${API_BASE_URL}/employee/profile`, {
        params: { email: userEmail },
      });
      if (res.data) {
        setProfile(res.data);
      }
    } catch (err) {
      console.warn('Failed to load employee profile:', err);
      setProfileError('Unable to load employee profile details.');
    } finally {
      setLoadingProfile(false);
    }
  };

  // Fetch Assigned Tasks
  const fetchTasks = async () => {
    if (!userEmail) return;
    try {
      setLoadingTasks(true);
      setTasksError('');
      const res = await axios.get(`${API_URL}/tasks`, {
        params: { role: 'user', email: userEmail },
      });
      if (Array.isArray(res.data)) {
        setTasks(res.data);
      }
    } catch (err) {
      console.error('Failed to load tasks:', err);
      setTasksError('Unable to load assigned tasks.');
    } finally {
      setLoadingTasks(false);
    }
  };

  // Fetch Official Documents
  const fetchOfficialDocuments = async () => {
    if (!userEmail) return;
    try {
      setLoadingOfficialDocs(true);
      const res = await axios.get(`${API_BASE_URL}/employee/my-documents`, {
        params: { email: userEmail },
      });
      if (Array.isArray(res.data)) {
        setOfficialDocs(res.data);
      }
    } catch (err) {
      console.warn('Failed to load official documents:', err);
    } finally {
      setLoadingOfficialDocs(false);
    }
  };

  // Fetch Attachments (Task deliverables & reference files)
  const fetchAttachments = async () => {
    if (!userEmail) return;
    try {
      setLoadingAttachments(true);
      const res = await axios.get(`${API_BASE_URL}/attachments`, {
        params: { role: 'user', email: userEmail },
      });
      if (Array.isArray(res.data)) {
        setTaskAttachments(res.data);
      }
    } catch (err) {
      console.warn('Failed to load attachments:', err);
    } finally {
      setLoadingAttachments(false);
    }
  };

  // Initial Load and Realtime WebSocket listeners
  useEffect(() => {
    if (!userEmail) return;

    const fetchUnreadLeaveNotifications = () => {
      axios
        .get(`${API_BASE_URL}/notifications`)
        .then((res) => {
          if (typeof res.data?.unreadCount === 'number') {
            setUnreadLeaveCount(res.data.unreadCount);
          }
        })
        .catch(() => {});
    };

    fetchProfile();
    fetchTasks();
    fetchOfficialDocuments();
    fetchAttachments();
    fetchUnreadLeaveNotifications();

    socket.connect();
    socket.emit('join_room', { role: 'user', email: userEmail });

    const handleTaskAssigned = (newTask) => {
      if (!newTask) return;
      setTasks((prev) => {
        const id = getTaskId(newTask);
        const exists = prev.some((t) => String(getTaskId(t)) === String(id));
        return exists
          ? prev.map((t) => (String(getTaskId(t)) === String(id) ? { ...t, ...newTask } : t))
          : [newTask, ...prev];
      });
    };

    const handleStatusUpdated = (updatedTask) => {
      if (!updatedTask) return;
      setTasks((prev) =>
        prev.map((t) =>
          String(getTaskId(t)) === String(getTaskId(updatedTask)) ? { ...t, ...updatedTask } : t
        )
      );
    };

    const handleAttachmentEvent = () => {
      fetchAttachments();
      fetchTasks();
    };

    socket.on('task_assigned', handleTaskAssigned);
    socket.on('status_updated', handleStatusUpdated);
    socket.on('attachment_uploaded', handleAttachmentEvent);
    socket.on('attachment_deleted', handleAttachmentEvent);
    socket.on('leave_updated', fetchUnreadLeaveNotifications);

    return () => {
      socket.off('task_assigned', handleTaskAssigned);
      socket.off('status_updated', handleStatusUpdated);
      socket.off('attachment_uploaded', handleAttachmentEvent);
      socket.off('attachment_deleted', handleAttachmentEvent);
      socket.off('leave_updated', fetchUnreadLeaveNotifications);
      socket.disconnect();
    };
  }, [userEmail]);

  // Handle Status Update
  const handleStatusChange = async (taskId, newStatus) => {
    try {
      setSavingTaskId(taskId);
      const res = await axios.patch(`${API_URL}/tasks/${taskId}`, { status: newStatus });
      setTasks((prev) =>
        prev.map((t) =>
          String(getTaskId(t)) === String(taskId)
            ? { ...t, ...(res.data || {}), status: newStatus }
            : t
        )
      );
    } catch (err) {
      console.error('Status change error:', err);
      alert('Failed to update task status.');
    } finally {
      setSavingTaskId(null);
    }
  };

  // File Picker Handler (Multiple Files)
  const handleFileSelect = (taskId, e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    // Validate size (max 10MB each)
    const validFiles = [];
    let oversized = false;

    for (const f of files) {
      if (f.size > 10 * 1024 * 1024) {
        oversized = true;
      } else {
        validFiles.push(f);
      }
    }

    if (oversized) {
      setFeedbackByTask((prev) => ({
        ...prev,
        [taskId]: {
          type: 'error',
          text: 'One or more files exceeded the 10 MB limit and were excluded.',
        },
      }));
    }

    setSelectedFilesByTask((prev) => ({
      ...prev,
      [taskId]: [...(prev[taskId] || []), ...validFiles],
    }));

    // Reset input value so same file can be re-selected if removed
    e.target.value = '';
  };

  // Remove a selected file before submission
  const handleRemoveSelectedFile = (taskId, indexToRemove) => {
    setSelectedFilesByTask((prev) => ({
      ...prev,
      [taskId]: (prev[taskId] || []).filter((_, idx) => idx !== indexToRemove),
    }));
  };

  // Submit multi-file attachments to Admin
  const handleSendToAdmin = async (taskId, markCompleted = false) => {
    const filesToUpload = selectedFilesByTask[taskId] || [];
    const message = (messagesByTask[taskId] || '').trim();

    if (filesToUpload.length === 0 && !markCompleted) {
      setFeedbackByTask((prev) => ({
        ...prev,
        [taskId]: { type: 'error', text: 'Please select at least one file to submit to Admin.' },
      }));
      return;
    }

    try {
      setUploadingByTask((prev) => ({ ...prev, [taskId]: true }));
      setFeedbackByTask((prev) => ({ ...prev, [taskId]: null }));

      if (filesToUpload.length > 0) {
        const formData = new FormData();
        filesToUpload.forEach((file) => {
          formData.append('files', file);
        });

        formData.append('taskId', taskId);
        formData.append('uploadDirection', 'User_to_Admin');
        formData.append('uploadedBy', profile?.name || currentUser?.name || userEmail || 'Employee');
        formData.append('uploadedRole', 'user');
        formData.append('description', message || 'Work submission');
        formData.append('employeeId', profile?.employeeId || `EMP-${currentUser?.id || ''}`);

        await axios.post(`${API_BASE_URL}/attachments/upload-multiple`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
        });
      }

      if (markCompleted) {
        await axios.patch(`${API_URL}/tasks/${taskId}`, { status: 'Completed' });
      }

      // Reset state for this task
      setSelectedFilesByTask((prev) => ({ ...prev, [taskId]: [] }));
      setMessagesByTask((prev) => ({ ...prev, [taskId]: '' }));

      setFeedbackByTask((prev) => ({
        ...prev,
        [taskId]: {
          type: 'success',
          text: markCompleted
            ? 'Files uploaded and task marked as Completed!'
            : `Successfully submitted ${filesToUpload.length} file(s) to Admin!`,
        },
      }));

      // Refresh tasks and attachments
      fetchTasks();
      fetchAttachments();

      setTimeout(() => {
        setFeedbackByTask((prev) => ({ ...prev, [taskId]: null }));
      }, 5000);
    } catch (err) {
      console.error('Upload to Admin failed:', err);
      setFeedbackByTask((prev) => ({
        ...prev,
        [taskId]: {
          type: 'error',
          text: err.response?.data?.error || 'Failed to submit files to Admin. Please try again.',
        },
      }));
    } finally {
      setUploadingByTask((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  // Filter Tasks by status
  const filteredTasks = useMemo(() => {
    if (taskFilterStatus === 'All') return tasks;
    return tasks.filter((t) => (t.status || 'Pending') === taskFilterStatus);
  }, [tasks, taskFilterStatus]);

  // Statistics
  const stats = useMemo(() => {
    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === 'Completed').length;
    const inProgress = tasks.filter((t) => t.status === 'In Progress').length;
    const pending = tasks.filter((t) => (t.status || 'Pending') === 'Pending').length;
    const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, inProgress, pending, percent };
  }, [tasks]);

  // Unified Assigned Task Documents list
  const combinedDocuments = useMemo(() => {
    const list = [];

    // 1. Official Documents from /api/employee/my-documents
    officialDocs.forEach((doc) => {
      const fileId = doc.id || doc.documentId;
      const authParam = currentUser?.token ? `&authToken=${encodeURIComponent(currentUser.token)}` : '';
      list.push({
        id: `official-${fileId}`,
        rawFileId: fileId,
        name: doc.originalFileName || doc.documentName || 'Official Document',
        category: doc.category || doc.documentType || 'Official Record',
        type: 'Official',
        taskTitle: 'Company Personnel File',
        uploadedBy: doc.uploadedBy || 'Company Administration',
        uploadedDate: doc.uploadedDate || doc.createdAt,
        fileType: doc.fileType || 'Document',
        fileSize: doc.fileSize || 0,
        previewUrl: `${API_BASE_URL}/employee/my-documents/file/${fileId}?email=${encodeURIComponent(userEmail)}${authParam}`,
        downloadUrl: `${API_BASE_URL}/employee/my-documents/file/${fileId}?email=${encodeURIComponent(userEmail)}&download=true${authParam}`,
        description: doc.description || '',
      });
    });

    // 2. Admin task reference documents from /api/attachments (uploadDirection: 'Admin_to_User')
    taskAttachments
      .filter((att) => att.uploadDirection === 'Admin_to_User')
      .forEach((att) => {
        const attId = att.id || att.attachmentId;
        const taskObj = tasks.find((t) => String(t.id).trim() === String(att.taskId).trim());
        list.push({
          id: `task-ref-${attId}`,
          name: att.originalFileName || att.fileName || 'Task Brief Document',
          category: 'Task Reference',
          type: 'Task Reference',
          taskTitle: taskObj ? taskObj.title : att.taskId ? `Task #${att.taskId}` : 'General Reference',
          uploadedBy: att.uploadedBy || 'Task Administrator',
          uploadedDate: att.createdAt || att.uploadedDate,
          fileType: att.fileType || 'Document',
          fileSize: att.fileSize || 0,
          previewUrl: `${BACKEND_URL}/api/attachments/download/${attId}?role=user&email=${encodeURIComponent(userEmail)}&disposition=inline`,
          downloadUrl: `${BACKEND_URL}/api/attachments/download/${attId}?role=user&email=${encodeURIComponent(userEmail)}`,
          description: att.description || '',
        });
      });

    // Filter by search query
    let filtered = list;
    if (docSearchQuery.trim()) {
      const q = docSearchQuery.toLowerCase();
      filtered = filtered.filter(
        (d) =>
          d.name.toLowerCase().includes(q) ||
          d.category.toLowerCase().includes(q) ||
          d.taskTitle.toLowerCase().includes(q) ||
          d.description.toLowerCase().includes(q)
      );
    }

    // Filter by category
    if (docFilterCategory === 'Official') {
      filtered = filtered.filter((d) => d.type === 'Official');
    } else if (docFilterCategory === 'Task') {
      filtered = filtered.filter((d) => d.type === 'Task Reference');
    }

    // Sort by date
    filtered.sort((a, b) => {
      const dateA = new Date(a.uploadedDate || 0).getTime();
      const dateB = new Date(b.uploadedDate || 0).getTime();
      return docSortOrder === 'newest' ? dateB - dateA : dateA - dateB;
    });

    return filtered;
  }, [officialDocs, taskAttachments, tasks, userEmail, docSearchQuery, docFilterCategory, docSortOrder]);

  return (
    <div className="emp-portal-wrapper">
      {/* ========================================================
          MOBILE TOP NAVBAR & DRAWER TOGGLE
          ======================================================== */}
      <header className="emp-mobile-topbar">
        <div className="emp-mobile-left">
          <button
            type="button"
            className="emp-mobile-toggle-btn"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            )}
          </button>
          <BrandLogo
            variant="mobile-header"
            theme="dark"
            title="Workly"
            badge="Employee Workspace"
            className="emp-mobile-brand"
            onClick={() => setActiveSection('tasks')}
          />
        </div>
      </header>

      {/* Mobile Drawer Backdrop */}
      {mobileMenuOpen && (
        <div className="emp-drawer-backdrop" onClick={() => setMobileMenuOpen(false)} />
      )}

      {/* ========================================================
          LEFT SIDEBAR NAVIGATION (Desktop Fixed / Mobile Drawer)
          ======================================================== */}
      <aside className={`emp-sidebar ${mobileMenuOpen ? 'mobile-open' : ''}`}>
        {/* Brand Banner */}
        <div className="emp-sidebar-header">
          <BrandLogo
            variant="sidebar"
            theme="dark"
            title="Workly"
            badge="AI Markvent"
            className="emp-brand-row"
            onClick={() => {
              setActiveSection('tasks');
              setMobileMenuOpen(false);
            }}
          />
          <p className="emp-sidebar-caption">Employee Management Portal</p>
        </div>

        {/* User Mini Profile Badge */}
        <div className="emp-sidebar-user-card">
          <div className="emp-user-avatar">
            {userName.charAt(0).toUpperCase()}
          </div>
          <div className="emp-user-meta">
            <strong className="emp-user-name" title={userName}>
              {userName}
            </strong>
            <span className="emp-user-role">
              {profile?.designation || profile?.position || 'Team Member'}
            </span>
            <span className="emp-user-dept">
              {profile?.department || 'IT Department'}
            </span>
          </div>
        </div>

        {/* Navigation Menu: Exactly 3 Views */}
        <nav className="emp-sidebar-nav">
          <div className="emp-nav-group-label">WORKSPACE VIEWS</div>

          {/* 1. Personal Details */}
          <motion.button
            type="button"
            className={`emp-nav-item ${activeSection === 'personal' ? 'active' : ''}`}
            whileHover={{ x: 2 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => {
              setActiveSection('personal');
              setMobileMenuOpen(false);
            }}
          >
            {activeSection === 'personal' && (
              <motion.span
                layoutId="empSidebarActiveIndicator"
                className="emp-nav-active-bar"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span className="emp-nav-label">Personal Details</span>
          </motion.button>

          {/* 2. Assigned Tasks */}
          <motion.button
            type="button"
            className={`emp-nav-item ${activeSection === 'tasks' ? 'active' : ''}`}
            whileHover={{ x: 2 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => {
              setActiveSection('tasks');
              setMobileMenuOpen(false);
            }}
          >
            {activeSection === 'tasks' && (
              <motion.span
                layoutId="empSidebarActiveIndicator"
                className="emp-nav-active-bar"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span className="emp-nav-label">Assigned Tasks</span>
            {stats.pending > 0 && (
              <span className="emp-nav-count-badge" title={`${stats.pending} pending tasks`}>
                {stats.pending}
              </span>
            )}
          </motion.button>

          {/* 3. Assigned Task Documents */}
          <motion.button
            type="button"
            className={`emp-nav-item ${activeSection === 'documents' ? 'active' : ''}`}
            whileHover={{ x: 2 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => {
              setActiveSection('documents');
              setMobileMenuOpen(false);
            }}
          >
            {activeSection === 'documents' && (
              <motion.span
                layoutId="empSidebarActiveIndicator"
                className="emp-nav-active-bar"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span className="emp-nav-label">Assigned Task Documents</span>
            {combinedDocuments.length > 0 && (
              <span className="emp-nav-count-badge neutral">
                {combinedDocuments.length}
              </span>
            )}
          </motion.button>

          {/* 4. Attendance (GPS + QR Verification) */}
          <motion.button
            type="button"
            className={`emp-nav-item ${activeSection === 'attendance' ? 'active' : ''}`}
            whileHover={{ x: 2 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => {
              setActiveSection('attendance');
              setMobileMenuOpen(false);
            }}
          >
            {activeSection === 'attendance' && (
              <motion.span
                layoutId="empSidebarActiveIndicator"
                className="emp-nav-active-bar"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span className="emp-nav-label">Attendance (GPS + QR)</span>
          </motion.button>

          {/* 5. My Leaves */}
          <motion.button
            type="button"
            className={`emp-nav-item ${activeSection === 'leaves' ? 'active' : ''}`}
            whileHover={{ x: 2 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => {
              setActiveSection('leaves');
              setMobileMenuOpen(false);
            }}
          >
            {activeSection === 'leaves' && (
              <motion.span
                layoutId="empSidebarActiveIndicator"
                className="emp-nav-active-bar"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span className="emp-nav-label">My Leaves</span>
            {unreadLeaveCount > 0 && (
              <span className="emp-nav-count-badge" title={`${unreadLeaveCount} unread leave notification(s)`}>
                {unreadLeaveCount}
              </span>
            )}
          </motion.button>

          {/* 6. My Performance */}
          <motion.button
            type="button"
            className={`emp-nav-item ${activeSection === 'performance' ? 'active' : ''}`}
            whileHover={{ x: 2 }}
            whileTap={{ scale: 0.99 }}
            onClick={() => {
              setActiveSection('performance');
              setMobileMenuOpen(false);
            }}
          >
            {activeSection === 'performance' && (
              <motion.span
                layoutId="empSidebarActiveIndicator"
                className="emp-nav-active-bar"
                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span className="emp-nav-label">My Performance</span>
          </motion.button>
        </nav>

        {/* Sidebar Footer with Logout */}
        <div className="emp-sidebar-footer">
          <div className="emp-sidebar-id-pill">
            <span className="id-label">Employee ID:</span>
            <span className="id-val">{profile?.employeeCode || profile?.employeeId || currentUser?.employeeCode || 'Pending Login'}</span>
          </div>
          <button
            type="button"
            className="emp-btn-sidebar-logout"
            onClick={onLogout}
            title="Log out of employee workspace"
          >
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* ========================================================
          MAIN CONTENT AREA (Switches Views Cleanly)
          ======================================================== */}
      <main className="emp-main-viewport">
        {/* Top Header Bar */}
        <header className="emp-viewport-header">
          <div className="emp-header-breadcrumb">
            <span className="breadcrumb-root">Portal</span>
            <span className="breadcrumb-sep">/</span>
            <strong className="breadcrumb-current">
              {activeSection === 'personal' && 'Personal Details'}
              {activeSection === 'tasks' && 'Assigned Tasks'}
              {activeSection === 'documents' && 'Assigned Task Documents'}
              {activeSection === 'attendance' && 'Attendance Verification'}
              {activeSection === 'leaves' && 'My Leaves & Balance'}
              {activeSection === 'performance' && 'My Monthly Performance'}
            </strong>
          </div>

          <div className="emp-header-actions">
            <div className="emp-header-user-chip">
              <div className="chip-avatar">{userName.charAt(0).toUpperCase()}</div>
              <div className="chip-text">
                <span className="chip-name">{userName}</span>
                <span className="chip-status-dot online" title="Status: Active">Active</span>
              </div>
            </div>
            <button
              type="button"
              className="emp-btn-header-logout"
              onClick={onLogout}
              title="Logout"
            >
              Sign Out
            </button>
          </div>
        </header>

        {/* View Content */}
        <div className="emp-viewport-content">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeSection}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: WORKLY_EASE }}
            >
          {/* ====================================================
              VIEW 1: PERSONAL DETAILS VIEW
              ==================================================== */}
          {activeSection === 'personal' && (
            <div className="emp-section-view animate-fade-in">
              <div className="emp-view-title-bar">
                <div>
                  <h1 className="emp-view-title">Personal Details</h1>
                  <p className="emp-view-subtitle">
                    Complete official employee profile and organizational records registered in AIMV Tech.
                  </p>
                </div>
                <button
                  type="button"
                  className="emp-btn-refresh"
                  onClick={fetchProfile}
                  disabled={loadingProfile}
                >
                  {loadingProfile ? 'Refreshing...' : 'Refresh Details'}
                </button>
              </div>

              {profileError && (
                <div className="emp-alert emp-alert-error">
                  <span>{profileError}</span>
                </div>
              )}

              {/* Profile Card & Grid */}
              <div className="emp-profile-layout">
                {/* Profile Overview Card */}
                <div className="emp-profile-hero-card">
                  <div className="hero-avatar-large">
                    {userName.charAt(0).toUpperCase()}
                  </div>
                  <h2 className="hero-name">{userName}</h2>
                  <p className="hero-designation">
                    {profile?.designation || profile?.position || 'Team Specialist'}
                  </p>
                  <div className="hero-badge-row">
                    <span className="hero-dept-badge">{profile?.department || 'IT'}</span>
                    <span className="hero-status-badge active">
                      {profile?.accountStatus || 'Active Member'}
                    </span>
                  </div>
                  <div className="hero-id-tag">
                    {profile?.employeeCode || profile?.employeeId || currentUser?.employeeCode || 'Pending Login'}
                  </div>
                </div>

                {/* Structured Profile Fields Grid */}
                <div className="emp-profile-details-grid">
                  {/* Field 1: Employee ID */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Employee ID</label>
                      <strong className="tile-value">
                        {profile?.employeeCode || profile?.employeeId || currentUser?.employeeCode || 'Pending Login'}
                      </strong>
                    </div>
                  </div>

                  {/* Field 2: Full Name */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Full Name</label>
                      <strong className="tile-value">{profile?.name || userName}</strong>
                    </div>
                  </div>

                  {/* Field 3: Official Email */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Official Work Email</label>
                      <strong className="tile-value email-link">{profile?.email || userEmail}</strong>
                    </div>
                  </div>

                  {/* Field 4: Personal Email */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Personal Email</label>
                      <strong className="tile-value">
                        {profile?.personalEmail || '— Not provided —'}
                      </strong>
                    </div>
                  </div>

                  {/* Field 5: Phone Number */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Phone Number</label>
                      <strong className="tile-value">
                        {profile?.contactNumber || '— Not provided —'}
                      </strong>
                    </div>
                  </div>

                  {/* Field 6: Department */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Department</label>
                      <strong className="tile-value">{profile?.department || 'IT'}</strong>
                    </div>
                  </div>

                  {/* Field 7: Designation / Position */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Designation / Position</label>
                      <strong className="tile-value">
                        {profile?.designation || profile?.position || 'Team Specialist'}
                      </strong>
                    </div>
                  </div>

                  {/* Field 8: Joining Date */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Joining Date</label>
                      <strong className="tile-value">
                        {profile?.joiningDate
                          ? new Date(profile.joiningDate).toLocaleDateString(undefined, {
                              year: 'numeric',
                              month: 'long',
                              day: 'numeric',
                            })
                          : '—'}
                      </strong>
                    </div>
                  </div>

                  {/* Field 9: Reporting Manager */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Reporting Manager</label>
                      <strong className="tile-value">
                        {profile?.reportingManager || 'AIMV Tech HR / Admin'}
                      </strong>
                    </div>
                  </div>

                  {/* Field 10: Employment Status */}
                  <div className="emp-profile-tile">
                    <div className="tile-content">
                      <label className="tile-label">Employment Status</label>
                      <span className="tile-badge-status">
                        {profile?.accountStatus || 'Active'}
                      </span>
                    </div>
                  </div>

                  {/* Field 11: Resume / Curriculum Vitae */}
                  <div className="emp-profile-tile tile-span-2">
                    <div className="tile-content">
                      <label className="tile-label">Uploaded Resume / CV</label>
                      {profile?.resume ? (
                        <div className="tile-resume-link-row">
                          <a
                            href={
                              profile.resume.startsWith('/')
                                ? `${BACKEND_URL}${profile.resume}`
                                : profile.resume
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-tile-download"
                          >
                            View Uploaded Resume
                          </a>
                        </div>
                      ) : (
                        <span className="tile-muted-text">No resume document uploaded yet.</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ====================================================
              VIEW 2: ASSIGNED TASKS VIEW
              ==================================================== */}
          {activeSection === 'tasks' && (
            <div className="emp-section-view animate-fade-in">
              {/* Header & Stats Banner */}
              <div className="emp-view-title-bar">
                <div>
                  <h1 className="emp-view-title">Assigned Tasks</h1>
                  <p className="emp-view-subtitle">
                    Review assigned assignments, monitor deadlines, and submit deliverables to Admin.
                  </p>
                </div>
                <button
                  type="button"
                  className="emp-btn-refresh"
                  onClick={fetchTasks}
                  disabled={loadingTasks}
                >
                  {loadingTasks ? 'Refreshing...' : 'Refresh Tasks'}
                </button>
              </div>

              {/* Task Metric KPI Cards */}
              <div className="emp-stats-grid">
                <div className="emp-stat-tile">
                  <span className="stat-label">Total Assigned</span>
                  <strong className="stat-number"><CountUp to={stats.total} /></strong>
                </div>
                <div className="emp-stat-tile">
                  <span className="stat-label">To Do (Pending)</span>
                  <strong className="stat-number stat-pending"><CountUp to={stats.pending} /></strong>
                </div>
                <div className="emp-stat-tile">
                  <span className="stat-label">In Progress</span>
                  <strong className="stat-number stat-inprogress"><CountUp to={stats.inProgress} /></strong>
                </div>
                <div className="emp-stat-tile">
                  <span className="stat-label">Completed</span>
                  <strong className="stat-number stat-completed"><CountUp to={stats.completed} /></strong>
                </div>
                <div className="emp-stat-tile stat-tile-progress">
                  <span className="stat-label">Completion Rate</span>
                  <strong className="stat-number"><CountUp to={stats.percent} suffix="%" /></strong>
                  <div className="stat-progress-bar">
                    <motion.div
                      className="stat-progress-fill"
                      initial={{ width: 0 }}
                      animate={{ width: `${stats.percent}%` }}
                      transition={{ duration: 0.7, ease: WORKLY_EASE }}
                    />
                  </div>
                </div>
              </div>

              {/* Filter Pills */}
              <div className="emp-task-filter-bar">
                <div className="filter-pill-label">Filter Status:</div>
                <div className="filter-pills-list">
                  {['All', 'Pending', 'In Progress', 'Completed'].map((st) => (
                    <button
                      key={st}
                      type="button"
                      className={`emp-filter-pill ${taskFilterStatus === st ? 'active' : ''}`}
                      onClick={() => setTaskFilterStatus(st)}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>

              {/* Task Cards List */}
              {loadingTasks && tasks.length === 0 ? (
                <SkeletonCards count={3} />
              ) : filteredTasks.length === 0 ? (
                <div className="emp-empty-box">
                  <EmptyStateIllustration variant="tasks" size={104} />
                  <h3>No tasks match your filter</h3>
                  <p>
                    {tasks.length === 0
                      ? 'No tasks have been assigned to your account yet.'
                      : `You have no tasks marked as "${taskFilterStatus}".`}
                  </p>
                </div>
              ) : (
                <div className="emp-task-cards-stack">
                  {filteredTasks.map((task, idx) => {
                    const taskId = getTaskId(task);
                    const status = task.status || 'Pending';
                    const timerInfo = getTaskDeadlineInfo(task, currentTime);
                    const deadlineMet = getDeadlineMetStatus(task);

                    // Proof attachments submitted by user for this task
                    const userSubmissions = taskAttachments.filter(
                      (att) =>
                        String(att.taskId).trim() === String(taskId).trim() &&
                        (att.uploadDirection === 'User_to_Admin' || !att.uploadDirection)
                    );

                    // Admin brief files shared for this task
                    const adminBriefFiles = taskAttachments.filter(
                      (att) =>
                        String(att.taskId).trim() === String(taskId).trim() &&
                        att.uploadDirection === 'Admin_to_User'
                    );

                    const selectedFiles = selectedFilesByTask[taskId] || [];
                    const taskMsg = messagesByTask[taskId] || '';
                    const isUploading = uploadingByTask[taskId] || false;
                    const feedback = feedbackByTask[taskId];

                    return (
                      <article key={taskId} className={`emp-task-card row-${status.toLowerCase().replace(/\s+/g, '-')}`}>
                        {/* Task Card Header */}
                        <div className="task-card-header">
                          <div className="task-card-identity">
                            <span className="task-order-pill">TASK #{idx + 1}</span>
                            <StatusBadge status={status} />
                            {/* Deadline Met Pill */}
                            <span className={`deadline-met-pill ${deadlineMet.badgeClass}`}>
                              Deadline Met: {deadlineMet.status === 'Yes' && 'Yes'}
                              {deadlineMet.status === 'No' && 'No'}
                              {deadlineMet.status === 'Pending' && 'Pending'}
                            </span>
                          </div>

                          {/* Quick Status Buttons */}
                          <div className="task-card-status-actions">
                            <span className="status-label-sm">Change Status:</span>
                            {['Pending', 'In Progress', 'Completed'].map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                disabled={savingTaskId === taskId}
                                className={`btn-status-toggle ${status === opt ? 'active' : ''} ${opt.toLowerCase().replace(/\s+/g, '-')}`}
                                onClick={() => handleStatusChange(taskId, opt)}
                              >
                                {savingTaskId === taskId && status === opt ? '...' : opt}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Task Title & Description */}
                        <div className="task-main-details">
                          <h3 className="task-headline">{task.title}</h3>
                          <div className="task-body-desc">
                            {task.description || 'No detailed instructions provided.'}
                          </div>
                        </div>

                        {/* Task Timing Info Strip */}
                        <div className="task-timing-strip">
                          <div className="timing-tile">
                            <span className="timing-label">Assigned Time:</span>
                            <span className="timing-val">
                              {task.createdAt
                                ? new Date(task.createdAt).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })
                                : task.assignedDate || '—'}
                            </span>
                          </div>

                          <div className="timing-tile">
                            <span className="timing-label">Deadline:</span>
                            <span className="timing-val">
                              {task.deadline
                                ? new Date(task.deadline).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })
                                : 'No deadline'}
                            </span>
                          </div>

                          <div className="timing-tile">
                            <span className="timing-label">Submitted Time:</span>
                            <span className="timing-val">
                              {task.completedAt || task.submittedAt
                                ? new Date(task.completedAt || task.submittedAt).toLocaleString([], {
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })
                                : '— Not Submitted —'}
                            </span>
                          </div>
                        </div>

                        {/* Live Timer Countdown Banner */}
                        <div className={`emp-timer-banner ${timerInfo.badgeClass}`}>
                          <div className="timer-headline">
                            <span className="timer-badge-title">
                              {timerInfo.isCompleted
                                ? timerInfo.isOnTime
                                  ? 'Completed On Time'
                                  : 'Completed Late'
                                : timerInfo.isOverdue
                                ? 'Deadline Passed (Overdue)'
                                : 'Deadline Countdown'}
                            </span>
                            <strong className="timer-clock-text">{timerInfo.primaryText}</strong>
                          </div>
                          {timerInfo.secondaryText && (
                            <span className="timer-footnote">{timerInfo.secondaryText}</span>
                          )}
                        </div>

                        {/* Admin Feedback (if given) */}
                        {task.adminFeedback && (
                          <div className="emp-admin-feedback-box">
                            <div className="feedback-hdr">Admin Review Feedback:</div>
                            <p className="feedback-body">"{task.adminFeedback}"</p>
                          </div>
                        )}

                        {/* Admin Shared Documents for this task */}
                        {(adminBriefFiles.length > 0 || task.adminAttachment) && (
                          <div className="emp-admin-attachments-panel">
                            <span className="panel-title">Reference Documents from Admin:</span>
                            <div className="panel-files-row">
                              {adminBriefFiles.map((att) => {
                                const attId = att.id || att.attachmentId;
                                const previewUrl = `${BACKEND_URL}/api/attachments/download/${attId}?role=user&email=${encodeURIComponent(userEmail)}&disposition=inline`;
                                const downloadUrl = `${BACKEND_URL}/api/attachments/download/${attId}?role=user&email=${encodeURIComponent(userEmail)}`;
                                return (
                                  <div key={attId} className="admin-doc-chip">
                                    <span className="chip-file-name" title={att.originalFileName}>
                                      {att.originalFileName}
                                    </span>
                                    <div className="chip-actions">
                                      <a
                                        href={previewUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="btn-chip-action"
                                      >
                                        Preview
                                      </a>
                                      <a
                                        href={downloadUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="btn-chip-action"
                                      >
                                        Download
                                      </a>
                                    </div>
                                  </div>
                                );
                              })}
                              {task.adminAttachment && (
                                <a
                                  href={
                                    task.adminAttachment.startsWith('/')
                                      ? `${BACKEND_URL}${task.adminAttachment}`
                                      : task.adminAttachment
                                  }
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn-legacy-doc"
                                >
                                  View Shared Document
                                </a>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Already Submitted Deliverables for this task */}
                        {userSubmissions.length > 0 && (
                          <div className="emp-submitted-proof-panel">
                            <span className="panel-title">Work Submissions:</span>
                            <div className="proof-files-grid">
                              {userSubmissions.map((att) => {
                                const attId = att.id || att.attachmentId;
                                const previewUrl = `${BACKEND_URL}/api/attachments/download/${attId}?role=user&email=${encodeURIComponent(userEmail)}&disposition=inline`;
                                const downloadUrl = `${BACKEND_URL}/api/attachments/download/${attId}?role=user&email=${encodeURIComponent(userEmail)}`;
                                const ext = (att.originalFileName || att.fileName || '').split('.').pop().toUpperCase();
                                return (
                                  <div key={attId} className="proof-pill-card">
                                    <div className="proof-pill-top">
                                      <span className="proof-ext-badge">{ext || 'DOC'}</span>
                                      <span className="proof-name" title={att.originalFileName}>
                                        {att.originalFileName || att.fileName}
                                      </span>
                                    </div>
                                    <div className="proof-pill-meta">
                                      <span>Submitted: {formatDate(att.createdAt || att.uploadedDate)}</span>
                                      {att.description && <span>Note: "{att.description}"</span>}
                                    </div>
                                    <div className="proof-pill-btns">
                                      <a
                                        href={previewUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="btn-proof-sm"
                                      >
                                        Preview
                                      </a>
                                      <a
                                        href={downloadUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="btn-proof-sm"
                                      >
                                        Download
                                      </a>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* ========================================================
                            MULTI-FILE ATTACHMENT & SEND TO ADMIN SECTION
                            ======================================================== */}
                        <div className="emp-upload-section">
                          <div className="upload-header">
                            <span className="upload-title">Add Attachments to Admin:</span>
                            <span className="upload-help">
                              PDF, DOCX, XLSX, JPG, PNG (Max 10 MB per file)
                            </span>
                          </div>

                          {/* Feedback Banner */}
                          <AnimatePresence>
                            {feedback && (
                              <AnimatedStatusBanner
                                key={feedback.text}
                                type={feedback.type === 'error' ? 'error' : 'success'}
                                style={{ marginBottom: 10 }}
                              >
                                {feedback.text}
                              </AnimatedStatusBanner>
                            )}
                          </AnimatePresence>

                          {/* File Selection Controls */}
                          <div className="upload-controls-row">
                            <label className="btn-browse-files">
                              <input
                                type="file"
                                multiple
                                accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.zip"
                                onChange={(e) => handleFileSelect(taskId, e)}
                                disabled={isUploading}
                                style={{ display: 'none' }}
                              />
                              <span>Select Files</span>
                            </label>

                            <input
                              type="text"
                              className="upload-msg-input"
                              placeholder="Optional message describing attachments..."
                              value={taskMsg}
                              onChange={(e) =>
                                setMessagesByTask((prev) => ({ ...prev, [taskId]: e.target.value }))
                              }
                              disabled={isUploading}
                            />
                          </div>

                          {/* Selected Files Preview Chips (with Remove option) */}
                          {selectedFiles.length > 0 && (
                            <div className="selected-files-preview-box">
                              <span className="selected-files-count">
                                Selected ({selectedFiles.length} file{selectedFiles.length > 1 ? 's' : ''}):
                              </span>
                              <div className="selected-chips-wrap">
                                {selectedFiles.map((file, fIdx) => (
                                  <div key={`${file.name}-${fIdx}`} className="selected-file-chip">
                                    <span className="chip-name" title={file.name}>
                                      {file.name} ({formatFileSize(file.size)})
                                    </span>
                                    <button
                                      type="button"
                                      className="chip-remove-btn"
                                      onClick={() => handleRemoveSelectedFile(taskId, fIdx)}
                                      title="Remove this file"
                                      disabled={isUploading}
                                    >
                                      Remove
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Submission Buttons */}
                          <div className="upload-action-buttons">
                            <button
                              type="button"
                              className="btn-send-and-complete"
                              onClick={() => handleSendToAdmin(taskId, true)}
                              disabled={isUploading}
                              title="Submit files and mark task status as Completed"
                            >
                              {isUploading ? 'Submitting...' : 'Submit & Mark Completed'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ====================================================
              VIEW 3: ASSIGNED TASK DOCUMENTS VIEW
              ==================================================== */}
          {activeSection === 'documents' && (
            <div className="emp-section-view animate-fade-in">
              {/* Header */}
              <div className="emp-view-title-bar">
                <div>
                  <h1 className="emp-view-title">Assigned Task Documents</h1>
                  <p className="emp-view-subtitle">
                    Official employment documents and task reference materials shared with you by Administration.
                  </p>
                </div>
                <div className="emp-view-actions-group">
                  <button
                    type="button"
                    className="emp-btn-refresh"
                    onClick={() => {
                      fetchOfficialDocuments();
                      fetchAttachments();
                    }}
                    disabled={loadingOfficialDocs || loadingAttachments}
                  >
                    {loadingOfficialDocs || loadingAttachments ? 'Refreshing...' : 'Refresh Documents'}
                  </button>
                </div>
              </div>

              {/* Search, Filter Pills & Sort Bar */}
              <div className="emp-doc-filter-toolbar">
                {/* Search Input */}
                <div className="doc-search-box">
                  <input
                    type="text"
                    className="doc-search-input"
                    placeholder="Search documents by name, category, or task..."
                    value={docSearchQuery}
                    onChange={(e) => setDocSearchQuery(e.target.value)}
                  />
                  {docSearchQuery && (
                    <button
                      type="button"
                      className="search-clear-btn"
                      onClick={() => setDocSearchQuery('')}
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Category Filter Pills */}
                <div className="doc-category-pills">
                  {[
                    { key: 'All', label: 'All Documents' },
                    { key: 'Official', label: 'Official Personnel Docs' },
                    { key: 'Task', label: 'Task Reference Files' },
                  ].map((cat) => (
                    <button
                      key={cat.key}
                      type="button"
                      className={`doc-cat-pill ${docFilterCategory === cat.key ? 'active' : ''}`}
                      onClick={() => setDocFilterCategory(cat.key)}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>

                {/* Sort Option */}
                <div className="doc-sort-box">
                  <label htmlFor="docSortSelect" className="sort-label">Sort Date:</label>
                  <select
                    id="docSortSelect"
                    className="doc-sort-select"
                    value={docSortOrder}
                    onChange={(e) => setDocSortOrder(e.target.value)}
                  >
                    <option value="newest">Newest First</option>
                    <option value="oldest">Oldest First</option>
                  </select>
                </div>
              </div>

              {/* Documents List */}
              {loadingOfficialDocs && combinedDocuments.length === 0 ? (
                <SkeletonCards count={3} />
              ) : combinedDocuments.length === 0 ? (
                <div className="emp-empty-box">
                  <EmptyStateIllustration variant="documents" size={104} />
                  <h3>No documents found</h3>
                  <p>
                    {docSearchQuery || docFilterCategory !== 'All'
                      ? 'No documents matched your search query or filter.'
                      : 'No documents have been shared by Administration yet.'}
                  </p>
                </div>
              ) : (
                <div className="emp-documents-grid">
                  {combinedDocuments.map((doc, docIdx) => {
                    const badge = getFileTypeBadge(doc.fileType, doc.name);
                    return (
                      <motion.div
                        key={doc.id}
                        className="emp-doc-card"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ duration: 0.25, delay: Math.min(docIdx * 0.04, 0.24), ease: WORKLY_EASE }}
                      >
                        <div className="doc-card-top">
                          <span
                            className="doc-type-icon-pill"
                            style={{
                              backgroundColor: badge.color ? `${badge.color}15` : '#F1F5F9',
                              color: badge.color || '#475569',
                              borderColor: badge.color ? `${badge.color}40` : '#CBD5E1',
                            }}
                          >
                            {badge.text}
                          </span>
                          <span className={`doc-source-tag ${doc.type === 'Official' ? 'official' : 'task'}`}>
                            {doc.type}
                          </span>
                        </div>

                        <div className="doc-card-body">
                          <h4 className="doc-card-title" title={doc.name}>
                            {doc.name}
                          </h4>
                          <div className="doc-card-meta-line">
                            <span className="doc-category-badge">{doc.category}</span>
                            {doc.taskTitle && (
                              <span className="doc-task-ref" title={doc.taskTitle}>
                                {doc.taskTitle}
                              </span>
                            )}
                          </div>
                          {doc.description && (
                            <p className="doc-card-desc" title={doc.description}>
                              "{doc.description}"
                            </p>
                          )}
                          <div className="doc-card-extra-info">
                            <span>Uploaded by: <strong>{doc.uploadedBy}</strong></span>
                            <span>•</span>
                            <span>{formatDate(doc.uploadedDate)}</span>
                            {doc.fileSize > 0 && (
                              <>
                                <span>•</span>
                                <span>{formatFileSize(doc.fileSize)}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="doc-card-footer">
                          <a
                            href={doc.previewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-doc-preview"
                            title="Preview document in browser"
                          >
                            Preview
                          </a>
                          <a
                            href={doc.downloadUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-doc-download"
                            title="Download document securely"
                          >
                            Download
                          </a>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* VIEW 4: EMPLOYEE GPS + QR ATTENDANCE VERIFICATION */}
          {activeSection === 'attendance' && (
            <EmployeeAttendanceSection currentUser={currentUser} />
          )}

          {/* VIEW 5: MY LEAVES */}
          {activeSection === 'leaves' && (
            <EmployeeLeavesSection
              currentUser={currentUser}
              onNotificationsUpdated={(list) => {
                if (Array.isArray(list)) {
                  setUnreadLeaveCount(list.filter((n) => !n.isRead).length);
                }
              }}
            />
          )}

          {/* VIEW 6: MY PERFORMANCE */}
          {activeSection === 'performance' && (
            <EmployeePerformanceSection currentUser={currentUser} />
          )}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </div>
  );
}
