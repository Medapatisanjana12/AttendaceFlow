import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { AnimatePresence } from 'motion/react';
import socket from '../socket';
import { API_BASE_URL } from '../config';
import {
  AnimatedStatusBanner,
  CountUp,
  EmptyStateIllustration,
  SkeletonTable,
} from './MotionPrimitives';

function getStatusBadgeInfo(accountStatus = '') {
  const s = String(accountStatus || '').trim().toLowerCase();
  if (s === 'approved' || s === 'active') {
    return { label: s === 'active' ? 'Active' : 'Approved', className: 'ar-status-approved' };
  }
  if (s === 'rejected') {
    return { label: 'Rejected', className: 'ar-status-rejected' };
  }
  if (s === 'deactivated' || s === 'inactive' || s === 'disabled') {
    return { label: 'Deactivated', className: 'ar-status-deactivated' };
  }
  return { label: 'Pending Approval', className: 'ar-status-pending' };
}

function formatDateDisplay(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AdminAccessRequestsPanel({ onRequestsChanged }) {
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState({
    totalRequests: 0,
    pendingRequests: 0,
    approvedRequests: 0,
    rejectedRequests: 0,
  });
  const [requests, setRequests] = useState([]);
  const [filterStatus, setFilterStatus] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState('newest');
  const [toast, setToast] = useState(null);

  // Confirm Approve / Reject Modal State
  const [confirmModal, setConfirmModal] = useState(null); // { mode: 'approve' | 'reject', request }
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionLoading, setActionLoading] = useState(false);

  // Details Modal State
  const [detailRequest, setDetailRequest] = useState(null);

  const showToast = (type, text) => {
    setToast({ type, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  };

  const fetchAccessRequests = async () => {
    try {
      setLoading(true);
      const res = await axios.get(`${API_BASE_URL}/admin/access-requests`, {
        params: {
          status: filterStatus,
          search: searchQuery.trim() || undefined,
          sort: sortOrder,
        },
      });
      if (res.data) {
        if (res.data.summary) {
          setSummary(res.data.summary);
          if (onRequestsChanged) onRequestsChanged(res.data.summary);
        }
        setRequests(Array.isArray(res.data.requests) ? res.data.requests : []);
      }
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to load employee access requests.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAccessRequests();
  }, [filterStatus, sortOrder]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchAccessRequests();
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const handleUpdate = () => {
      fetchAccessRequests();
    };
    socket.on('access_requests_updated', handleUpdate);
    socket.on('user_modules_updated', handleUpdate);
    return () => {
      socket.off('access_requests_updated', handleUpdate);
      socket.off('user_modules_updated', handleUpdate);
    };
  }, [filterStatus, searchQuery, sortOrder]);

  const openConfirmModal = (mode, requestItem) => {
    setConfirmModal({ mode, request: requestItem });
    setRejectionReason('');
  };

  const handleConfirmAction = async (e) => {
    e.preventDefault();
    if (!confirmModal || actionLoading) return;
    const { mode, request } = confirmModal;
    try {
      setActionLoading(true);
      const endpoint =
        mode === 'approve'
          ? `${API_BASE_URL}/admin/access-requests/${request.id}/approve`
          : `${API_BASE_URL}/admin/access-requests/${request.id}/reject`;
      const payload = mode === 'reject' ? { reason: rejectionReason.trim() } : {};
      const res = await axios.post(endpoint, payload);

      setConfirmModal(null);
      setRejectionReason('');
      if (detailRequest && String(detailRequest.id) === String(request.id)) {
        setDetailRequest(res.data?.request || null);
      }
      showToast('success', res.data?.message || `Request ${mode === 'approve' ? 'approved' : 'rejected'} successfully.`);
      await fetchAccessRequests();
    } catch (err) {
      showToast('error', err.response?.data?.error || `Failed to ${mode} employee request.`);
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="formal-view-container">
      <div className="lv-admin-header-row">
        <div>
          <h2>Employee Access Requests</h2>
          <p>
            Review self-registered employee accounts, inspect applicant details, and approve or reject Employee Portal access.
          </p>
        </div>
        <div className="lv-admin-header-btns">
          <button type="button" className="btn-refresh-sub" onClick={fetchAccessRequests} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh Requests'}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <AnimatedStatusBanner
            key={toast.text}
            type={toast.type === 'error' ? 'error' : 'success'}
            onDismiss={() => setToast(null)}
          >
            {toast.text}
          </AnimatedStatusBanner>
        )}
      </AnimatePresence>

      {/* 4 Summary KPI Cards */}
      <div className="ar-kpi-grid">
        <div className="att-kpi-card">
          <span className="att-kpi-label">Total Requests</span>
          <strong className="att-kpi-value">
            <CountUp to={summary.totalRequests} />
          </strong>
          <span className="att-kpi-sub" style={{ color: '#64748B' }}>All registered employees</span>
        </div>
        <div className="att-kpi-card orange">
          <span className="att-kpi-label">Pending Requests</span>
          <strong className="att-kpi-value">
            <CountUp to={summary.pendingRequests} />
          </strong>
          <span className="att-kpi-sub" style={{ color: '#C2410C' }}>Awaiting admin approval</span>
        </div>
        <div className="att-kpi-card green">
          <span className="att-kpi-label">Approved Requests</span>
          <strong className="att-kpi-value">
            <CountUp to={summary.approvedRequests} />
          </strong>
          <span className="att-kpi-sub">Active portal access</span>
        </div>
        <div className="att-kpi-card red">
          <span className="att-kpi-label">Rejected Requests</span>
          <strong className="att-kpi-value">
            <CountUp to={summary.rejectedRequests} />
          </strong>
          <span className="att-kpi-sub" style={{ color: '#DC2626' }}>Access denied</span>
        </div>
      </div>

      {/* Filters, Sort & Search */}
      <div className="card" style={{ marginBottom: 0 }}>
        <div className="ar-toolbar">
          <div className="directory-filter-pills">
            {['All', 'Pending', 'Approved', 'Rejected'].map((tab) => (
              <button
                key={tab}
                type="button"
                className={filterStatus === tab ? 'pill active' : 'pill'}
                onClick={() => setFilterStatus(tab)}
              >
                {tab === 'All'
                  ? `All (${summary.totalRequests})`
                  : tab === 'Pending'
                  ? `Pending (${summary.pendingRequests})`
                  : tab === 'Approved'
                  ? `Approved (${summary.approvedRequests})`
                  : `Rejected (${summary.rejectedRequests})`}
              </button>
            ))}
          </div>

          <div className="ar-toolbar-right">
            <select
              className="formal-select ar-sort-select"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
              aria-label="Sort by registration date"
            >
              <option value="newest">Sort: Newest First</option>
              <option value="oldest">Sort: Oldest First</option>
            </select>

            <input
              type="text"
              className="formal-search-input ar-search-input"
              placeholder="Search by name, email, phone, or department..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search employee access requests"
            />
          </div>
        </div>

        {loading && requests.length === 0 ? (
          <SkeletonTable rows={4} columns={6} />
        ) : requests.length === 0 ? (
          <div className="dept-empty-panel" style={{ padding: '26px' }}>
            <EmptyStateIllustration variant="requests" size={96} />
            <h4>No matching access requests</h4>
            <p>
              {filterStatus !== 'All' || searchQuery.trim()
                ? 'Try changing the status filter or clearing the search box.'
                : 'New self-registered employee requests will appear here automatically for approval.'}
            </p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="formal-table">
              <thead>
                <tr>
                  <th>Employee Name</th>
                  <th>Email Address</th>
                  <th>Phone Number</th>
                  <th>Department</th>
                  <th>Registration Date</th>
                  <th>Account Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((reqItem) => {
                  const badge = getStatusBadgeInfo(reqItem.accountStatus);
                  const norm = reqItem.normalizedStatus;
                  return (
                    <tr key={reqItem.id}>
                      <td>
                        <div style={{ fontWeight: '700', color: '#0F172A' }}>{reqItem.name}</div>
                        <div style={{ fontSize: '11.5px', color: '#64748B', fontFamily: 'monospace' }}>
                          {reqItem.employeeCode} • @{reqItem.username}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: '13px', color: '#1E293B' }}>{reqItem.email}</div>
                      </td>
                      <td style={{ fontSize: '13px', color: '#334155', whiteSpace: 'nowrap' }}>
                        {reqItem.phoneNumber || 'Not provided'}
                      </td>
                      <td>
                        <span className={`dept-badge ${(reqItem.department || 'IT').toLowerCase()}`}>
                          {reqItem.department || 'IT'}
                        </span>
                      </td>
                      <td style={{ fontSize: '12.5px', color: '#475569', whiteSpace: 'nowrap' }}>
                        {formatDateDisplay(reqItem.registrationDate || reqItem.joiningDate)}
                      </td>
                      <td>
                        <span className={`ar-status-badge ${badge.className}`}>{badge.label}</span>
                      </td>
                      <td>
                        <div className="dir-actions-row">
                          <button
                            type="button"
                            className="btn-tbl-sm"
                            onClick={() => setDetailRequest(reqItem)}
                          >
                            View Details
                          </button>
                          {norm !== 'approved' && (
                            <button
                              type="button"
                              className="btn-tbl-sm activate"
                              onClick={() => openConfirmModal('approve', reqItem)}
                            >
                              Approve
                            </button>
                          )}
                          {norm !== 'rejected' && (
                            <button
                              type="button"
                              className="btn-tbl-sm danger"
                              onClick={() => openConfirmModal('reject', reqItem)}
                            >
                              Reject
                            </button>
                          )}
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

      {/* Confirmation Dialog Modal */}
      {confirmModal && (
        <div className="modal-overlay" onClick={() => !actionLoading && setConfirmModal(null)}>
          <div className="admin-settings-card" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>
                  {confirmModal.mode === 'approve'
                    ? 'Confirm Employee Account Approval'
                    : 'Confirm Registration Rejection'}
                </h3>
                <p>
                  {confirmModal.request.name} ({confirmModal.request.email})
                </p>
              </div>
              <button
                type="button"
                className="btn-close"
                onClick={() => !actionLoading && setConfirmModal(null)}
                disabled={actionLoading}
              >
                Cancel
              </button>
            </div>

            <form onSubmit={handleConfirmAction} className="settings-form">
              <div
                style={{
                  background: confirmModal.mode === 'approve' ? '#ECFDF5' : '#FEF2F2',
                  border: `1px solid ${confirmModal.mode === 'approve' ? '#A7F3D0' : '#FECACA'}`,
                  color: confirmModal.mode === 'approve' ? '#065F46' : '#991B1B',
                  padding: '12px 14px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  lineHeight: '1.5',
                }}
              >
                {confirmModal.mode === 'approve'
                  ? `Are you sure you want to approve ${confirmModal.request.name}'s account? Once approved, they can sign in immediately using their registered email/username and password.`
                  : `Are you sure you want to reject ${confirmModal.request.name}'s registration request? They will be blocked from signing in to the Employee Portal.`}
              </div>

              {confirmModal.mode === 'reject' && (
                <div className="form-group">
                  <label>Rejection Note (Optional)</label>
                  <input
                    type="text"
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    placeholder="e.g. Unrecognized applicant or incomplete details"
                    disabled={actionLoading}
                  />
                </div>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-cancel"
                  onClick={() => setConfirmModal(null)}
                  disabled={actionLoading}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={confirmModal.mode === 'approve' ? 'btn-save' : 'btn-danger-solid'}
                  disabled={actionLoading}
                >
                  {actionLoading
                    ? 'Processing...'
                    : confirmModal.mode === 'approve'
                    ? 'Yes, Approve Account'
                    : 'Yes, Reject Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Employee Request Details Modal */}
      {detailRequest && (
        <div className="modal-overlay" onClick={() => setDetailRequest(null)}>
          <div className="admin-settings-card" style={{ maxWidth: '540px' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>Employee Access Request Details</h3>
                <p>
                  {detailRequest.employeeCode} • @{detailRequest.username}
                </p>
              </div>
              <button type="button" className="btn-close" onClick={() => setDetailRequest(null)}>
                Close
              </button>
            </div>

            <div className="settings-form">
              <div className="office-saved-box">
                <div className="office-saved-grid">
                  <div>
                    <span className="meta-lbl">Employee Name</span>
                    <strong>{detailRequest.name}</strong>
                  </div>
                  <div>
                    <span className="meta-lbl">Account Status</span>
                    <span className={`ar-status-badge ${getStatusBadgeInfo(detailRequest.accountStatus).className}`}>
                      {getStatusBadgeInfo(detailRequest.accountStatus).label}
                    </span>
                  </div>
                  <div>
                    <span className="meta-lbl">Email Address</span>
                    <span>{detailRequest.email}</span>
                  </div>
                  <div>
                    <span className="meta-lbl">Phone Number</span>
                    <span>{detailRequest.phoneNumber || 'Not provided'}</span>
                  </div>
                  <div>
                    <span className="meta-lbl">Department</span>
                    <span>{detailRequest.department || 'IT'}</span>
                  </div>
                  <div>
                    <span className="meta-lbl">Registration Date</span>
                    <span>{formatDateDisplay(detailRequest.registrationDate || detailRequest.joiningDate)}</span>
                  </div>
                  {detailRequest.approvedAt && (
                    <>
                      <div>
                        <span className="meta-lbl">Approved At</span>
                        <span>{formatDateDisplay(detailRequest.approvedAt)}</span>
                      </div>
                      <div>
                        <span className="meta-lbl">Approved By</span>
                        <span>{detailRequest.approvedBy || 'Admin'}</span>
                      </div>
                    </>
                  )}
                  {detailRequest.rejectedAt && (
                    <>
                      <div>
                        <span className="meta-lbl">Rejected At</span>
                        <span>{formatDateDisplay(detailRequest.rejectedAt)}</span>
                      </div>
                      <div>
                        <span className="meta-lbl">Rejected By</span>
                        <span>{detailRequest.rejectedBy || 'Admin'}</span>
                      </div>
                    </>
                  )}
                  {detailRequest.rejectionReason && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <span className="meta-lbl">Rejection Reason</span>
                      <span>{detailRequest.rejectionReason}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="modal-actions">
                <button type="button" className="btn-cancel" onClick={() => setDetailRequest(null)}>
                  Close
                </button>
                {detailRequest.normalizedStatus !== 'rejected' && (
                  <button
                    type="button"
                    className="btn-danger-solid"
                    onClick={() => openConfirmModal('reject', detailRequest)}
                  >
                    Reject
                  </button>
                )}
                {detailRequest.normalizedStatus !== 'approved' && (
                  <button
                    type="button"
                    className="btn-save"
                    onClick={() => openConfirmModal('approve', detailRequest)}
                  >
                    Approve Account
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
