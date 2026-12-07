import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { AnimatePresence } from 'motion/react';
import socket from '../socket';
import { API_BASE_URL } from '../config';
import { AnimatedStatusBanner, CountUp } from './MotionPrimitives';

function getLeaveStatusClass(status = '') {
  switch (String(status).toLowerCase()) {
    case 'approved':
      return 'lv-status-approved';
    case 'rejected':
      return 'lv-status-rejected';
    case 'cancelled':
      return 'lv-status-cancelled';
    default:
      return 'lv-status-pending';
  }
}

export default function AdminLeaveManagementPanel({ onLeavesChanged }) {
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState({
    totalRequests: 0,
    pendingRequests: 0,
    approvedRequests: 0,
    rejectedRequests: 0,
    employeesCurrentlyOnLeave: 0,
  });
  const [requests, setRequests] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);

  // Filters
  const [filterStatus, setFilterStatus] = useState('All');
  const [filterEmployee, setFilterEmployee] = useState('All');
  const [filterLeaveType, setFilterLeaveType] = useState('All');
  const [filterStartDate, setFilterStartDate] = useState('');
  const [filterEndDate, setFilterEndDate] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Toast Feedback
  const [toast, setToast] = useState(null);

  // Policy & Holidays Settings Drawer
  const [showPolicyPanel, setShowPolicyPanel] = useState(false);
  const [policyCategory, setPolicyCategory] = useState('EXPERIENCED');
  const [policyYear, setPolicyYear] = useState(String(new Date().getFullYear()));
  const [entitlementInput, setEntitlementInput] = useState('14.5');
  const [attWeightInput, setAttWeightInput] = useState('50');
  const [taskWeightInput, setTaskWeightInput] = useState('50');
  const [allowRetroInput, setAllowRetroInput] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [newHolidayName, setNewHolidayName] = useState('');
  const [savingHoliday, setSavingHoliday] = useState(false);

  // Approve / Reject / Detail Modals
  const [reviewModal, setReviewModal] = useState(null); // { mode: 'APPROVE'|'REJECT', item }
  const [reviewComment, setReviewComment] = useState('');
  const [reviewError, setReviewError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [detailModal, setDetailModal] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const showToast = (type, text) => {
    setToast({ type, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  };

  const fetchAdminLeaves = async () => {
    try {
      setLoading(true);
      const res = await axios.get(`${API_BASE_URL}/admin/leaves`, {
        params: {
          status: filterStatus,
          employeeId: filterEmployee,
          leaveType: filterLeaveType,
          startDate: filterStartDate || undefined,
          endDate: filterEndDate || undefined,
          search: searchQuery || undefined,
        },
      });
      if (res.data) {
        if (res.data.summary) setSummary(res.data.summary);
        setRequests(Array.isArray(res.data.requests) ? res.data.requests : []);
        setEmployees(Array.isArray(res.data.employees) ? res.data.employees : []);
        setPolicies(Array.isArray(res.data.policies) ? res.data.policies : []);
        setHolidays(Array.isArray(res.data.holidays) ? res.data.holidays : []);
        setAuditLogs(Array.isArray(res.data.auditLogs) ? res.data.auditLogs : []);
      }
      if (onLeavesChanged) onLeavesChanged(res.data?.summary || null);
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to load leave management dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAdminLeaves();
  }, [filterStatus, filterEmployee, filterLeaveType, filterStartDate, filterEndDate]);

  useEffect(() => {
    const onLiveLeave = () => fetchAdminLeaves();
    socket.on('leave_updated', onLiveLeave);
    return () => socket.off('leave_updated', onLiveLeave);
  }, []);

  // Load selected category policy values into form when toggling
  useEffect(() => {
    const match = policies.find((p) => p.employeeCategory === policyCategory && String(p.leaveYear) === String(policyYear))
      || policies.find((p) => p.employeeCategory === policyCategory);
    if (match) {
      setEntitlementInput(String(match.annualEntitlementDays));
      setAttWeightInput(String(match.attendanceWeight));
      setTaskWeightInput(String(match.taskWeight));
      setAllowRetroInput(Boolean(match.allowRetrospective));
    }
  }, [policyCategory, policyYear, policies]);

  const handleSavePolicy = async (e) => {
    e.preventDefault();
    try {
      setSavingPolicy(true);
      const res = await axios.put(`${API_BASE_URL}/admin/leaves/policy`, {
        employeeCategory: policyCategory,
        leaveYear: policyYear,
        annualEntitlementDays: Number(entitlementInput),
        attendanceWeight: Number(attWeightInput),
        taskWeight: Number(taskWeightInput),
        allowRetrospective: allowRetroInput,
      });
      showToast('success', res.data?.message || 'Leave & performance policy updated.');
      await fetchAdminLeaves();
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to save leave policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleAddHoliday = async (e) => {
    e.preventDefault();
    if (!newHolidayDate || !newHolidayName.trim()) return;
    try {
      setSavingHoliday(true);
      await axios.post(`${API_BASE_URL}/admin/leaves/holidays`, {
        holidayDate: newHolidayDate,
        holidayName: newHolidayName.trim(),
      });
      setNewHolidayDate('');
      setNewHolidayName('');
      showToast('success', 'Company holiday added cleanly.');
      await fetchAdminLeaves();
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to add holiday.');
    } finally {
      setSavingHoliday(false);
    }
  };

  const handleDeleteHoliday = async (id) => {
    try {
      await axios.delete(`${API_BASE_URL}/admin/leaves/holidays/${id}`);
      showToast('success', 'Company holiday removed.');
      await fetchAdminLeaves();
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to delete holiday.');
    }
  };

  const handleOpenDetails = async (reqItem) => {
    try {
      setLoadingDetail(true);
      const res = await axios.get(`${API_BASE_URL}/leaves/${reqItem.id}`);
      setDetailModal(res.data);
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to load leave request details.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleOpenReview = (mode, item) => {
    setReviewModal({ mode, item });
    setReviewComment('');
    setReviewError('');
  };

  const handleSubmitReview = async (e) => {
    e.preventDefault();
    if (!reviewModal || reviewing) return;
    setReviewError('');
    const { mode, item } = reviewModal;
    if (mode === 'REJECT' && !reviewComment.trim()) {
      setReviewError('Please enter a rejection reason.');
      return;
    }

    try {
      setReviewing(true);
      const endpoint = mode === 'APPROVE' ? 'approve' : 'reject';
      const res = await axios.post(`${API_BASE_URL}/admin/leaves/${item.id}/${endpoint}`, {
        adminComment: reviewComment.trim(),
      });
      setReviewModal(null);
      setReviewComment('');
      setReviewError('');
      showToast('success', res.data?.message || `Request ${mode === 'APPROVE' ? 'approved' : 'rejected'} successfully.`);
      await fetchAdminLeaves();
    } catch (err) {
      const msg = err.response?.data?.error || `Failed to ${mode.toLowerCase()} leave request.`;
      setReviewError(msg);
      showToast('error', msg);
    } finally {
      setReviewing(false);
    }
  };

  const displayedRequests = requests.filter((r) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return `${r.id} ${r.employeeName} ${r.employeeId} ${r.department} ${r.leaveType} ${r.reason}`.toLowerCase().includes(q);
  });

  return (
    <div className="formal-view-container">
      <div className="lv-admin-header-row">
        <div>
          <h2>Leave Management &amp; Policy Console</h2>
          <p>Review pending leave requests, validate leave balances atomically, manage annual entitlements, and inspect audit logs.</p>
        </div>
        <div className="lv-admin-header-btns">
          <button
            type="button"
            className="btn-lv-policy-toggle"
            onClick={() => setShowPolicyPanel((p) => !p)}
          >
            {showPolicyPanel ? 'Hide Policy & Holidays' : 'Policy & Holidays Settings'}
          </button>
          <button type="button" className="btn-refresh-sub" onClick={fetchAdminLeaves} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <AnimatedStatusBanner
            key={toast.text}
            type={toast.type === 'error' ? 'error' : 'success'}
            onDismiss={() => setToast(null)}
            style={{ marginBottom: 14 }}
          >
            {toast.text}
          </AnimatedStatusBanner>
        )}
      </AnimatePresence>

      {/* Admin Summary Cards */}
      <div className="lv-summary-cards-5">
        <div className="lv-balance-card">
          <span className="lv-bal-label">Total Leave Requests</span>
          <strong className="lv-bal-val navy"><CountUp to={summary.totalRequests} /></strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Pending Requests</span>
          <strong className="lv-bal-val amber"><CountUp to={summary.pendingRequests} /></strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Approved Requests</span>
          <strong className="lv-bal-val green"><CountUp to={summary.approvedRequests} /></strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Rejected Requests</span>
          <strong className="lv-bal-val red"><CountUp to={summary.rejectedRequests} /></strong>
        </div>
        <div className="lv-balance-card highlight">
          <span className="lv-bal-label">Employees on Leave Today</span>
          <strong className="lv-bal-val orange"><CountUp to={summary.employeesCurrentlyOnLeave} /></strong>
        </div>
      </div>

      {/* Collapsible Policy & Holidays Settings */}
      {showPolicyPanel && (
        <div className="lv-policy-config-grid">
          <form className="lv-form-card" onSubmit={handleSavePolicy}>
            <h3>Configure Leave Entitlement &amp; Performance Weights</h3>
            <div className="lv-form-row">
              <div className="lv-field">
                <label>Employee Category</label>
                <select value={policyCategory} onChange={(e) => setPolicyCategory(e.target.value)}>
                  <option value="EXPERIENCED">Experienced Employee</option>
                  <option value="INTERN">Intern</option>
                </select>
              </div>
              <div className="lv-field">
                <label>Leave Year</label>
                <input type="number" min="2024" max="2035" value={policyYear} onChange={(e) => setPolicyYear(e.target.value)} />
              </div>
            </div>
            <div className="lv-form-row">
              <div className="lv-field">
                <label>Annual Leave Entitlement (Days)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="365"
                  value={entitlementInput}
                  onChange={(e) => setEntitlementInput(e.target.value)}
                  required
                />
              </div>
              <div className="lv-field">
                <label>Retrospective Leave Requests</label>
                <select
                  value={allowRetroInput ? 'true' : 'false'}
                  onChange={(e) => setAllowRetroInput(e.target.value === 'true')}
                >
                  <option value="false">Disallow past start dates</option>
                  <option value="true">Allow retrospective requests</option>
                </select>
              </div>
            </div>
            <div className="lv-form-row">
              <div className="lv-field">
                <label>Attendance Performance Weight (%)</label>
                <input type="number" min="0" max="100" value={attWeightInput} onChange={(e) => setAttWeightInput(e.target.value)} required />
              </div>
              <div className="lv-field">
                <label>Task Completion Weight (%)</label>
                <input type="number" min="0" max="100" value={taskWeightInput} onChange={(e) => setTaskWeightInput(e.target.value)} required />
              </div>
            </div>
            <div className="lv-form-footer">
              <span className="lv-policy-hint">Applies to both Leave Entitlement &amp; Monthly Performance Scoring.</span>
              <button type="submit" className="btn-lv-submit" disabled={savingPolicy}>
                {savingPolicy ? 'Saving...' : 'Save Policy'}
              </button>
            </div>
          </form>

          <div className="lv-form-card">
            <h3>Company Holidays ({policyYear})</h3>
            <form className="lv-holiday-add-row" onSubmit={handleAddHoliday}>
              <input type="date" value={newHolidayDate} onChange={(e) => setNewHolidayDate(e.target.value)} required />
              <input type="text" placeholder="Holiday name (e.g. Diwali)" value={newHolidayName} onChange={(e) => setNewHolidayName(e.target.value)} required />
              <button type="submit" className="btn-lv-submit" disabled={savingHoliday}>
                {savingHoliday ? 'Adding...' : 'Add'}
              </button>
            </form>
            {holidays.length === 0 ? (
              <p className="lv-empty-sub">No holidays configured yet. Weekends (Sat/Sun) are excluded automatically.</p>
            ) : (
              <ul className="lv-holidays-manage-list">
                {holidays.map((h) => (
                  <li key={h.id}>
                    <span><strong>{h.holidayDate}</strong> — {h.holidayName}</span>
                    <button type="button" className="btn-lv-sm danger" onClick={() => handleDeleteHoliday(h.id)}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Filters Toolbar */}
      <div className="lv-filter-bar">
        <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} aria-label="Filter by status">
          <option value="All">All Statuses</option>
          <option value="Pending">Pending</option>
          <option value="Approved">Approved</option>
          <option value="Rejected">Rejected</option>
          <option value="Cancelled">Cancelled</option>
        </select>

        <select value={filterEmployee} onChange={(e) => setFilterEmployee(e.target.value)} aria-label="Filter by employee">
          <option value="All">All Employees</option>
          {employees.map((emp) => (
            <option key={emp.id} value={emp.id}>{emp.name} (EMP-{emp.id})</option>
          ))}
        </select>

        <select value={filterLeaveType} onChange={(e) => setFilterLeaveType(e.target.value)} aria-label="Filter by leave category">
          <option value="All">All Categories</option>
          <option value="Planned Vacation">Planned Vacation</option>
          <option value="Sick Leave">Sick Leave</option>
          <option value="Other / Personal Leave">Other / Personal Leave</option>
        </select>

        <input type="date" value={filterStartDate} onChange={(e) => setFilterStartDate(e.target.value)} title="Filter from date" />
        <input type="date" value={filterEndDate} onChange={(e) => setFilterEndDate(e.target.value)} title="Filter to date" />

        <input
          type="text"
          className="formal-search-input"
          placeholder="Search name, ID, reason..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      {/* Leave Requests Table */}
      <div className="lv-table-card">
        {loading && displayedRequests.length === 0 ? (
          <div className="emp-loading-card">
            <div className="emp-spinner" />
            <p>Loading leave requests...</p>
          </div>
        ) : displayedRequests.length === 0 ? (
          <div className="emp-empty-box">
            <h3>No leave requests found</h3>
            <p>No leave applications match the active filter selection.</p>
          </div>
        ) : (
          <div className="lv-table-responsive">
            <table className="lv-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Dept / Role</th>
                  <th>Leave Category</th>
                  <th>Duration</th>
                  <th>Start &ndash; End</th>
                  <th>Days</th>
                  <th>Reason</th>
                  <th>Applied</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {displayedRequests.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="lv-emp-cell">
                        <strong>{r.employeeName}</strong>
                        <small>{r.employeeCode} • {r.employeeCategory}</small>
                      </div>
                    </td>
                    <td>
                      <div className="lv-emp-cell">
                        <span>{r.department || '—'}</span>
                        <small>{r.position || '—'}</small>
                      </div>
                    </td>
                    <td>{r.leaveType}</td>
                    <td>{r.duration}</td>
                    <td className="mono">{r.startDate} &rarr; {r.endDate}</td>
                    <td><strong>{r.totalDays}</strong></td>
                    <td className="lv-comment-cell" title={r.reason}>{r.reason}</td>
                    <td>{r.appliedAt ? new Date(r.appliedAt).toLocaleDateString('en-IN') : '—'}</td>
                    <td>
                      <span className={`lv-status-badge ${getLeaveStatusClass(r.status)}`}>
                        {r.status}
                      </span>
                    </td>
                    <td>
                      <div className="lv-action-btns">
                        <button type="button" className="btn-lv-sm" onClick={() => handleOpenDetails(r)}>
                          View Details
                        </button>
                        {r.status === 'Pending' && (
                          <>
                            <button type="button" className="btn-lv-sm approve" onClick={() => handleOpenReview('APPROVE', r)}>
                              Approve
                            </button>
                            <button type="button" className="btn-lv-sm danger" onClick={() => handleOpenReview('REJECT', r)}>
                              Reject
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

      {/* Recent Audit Log Summary */}
      {auditLogs.length > 0 && (
        <div className="lv-audit-card">
          <h4>Recent Leave Audit Log ({auditLogs.length})</h4>
          <div className="lv-audit-list">
            {auditLogs.slice(0, 8).map((log) => (
              <div key={log.id} className="lv-audit-item">
                <div>
                  <strong>{log.action}</strong> <span className="mono">({log.leaveRequestId})</span> • {log.previousStatus} &rarr; {log.newStatus} • <span>{log.balanceImpact}</span>
                </div>
                <small>{log.actionBy} • {new Date(log.actionAt).toLocaleString('en-IN')} {log.comments ? `• "${log.comments}"` : ''}</small>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Approve / Reject Confirmation Modal */}
      {reviewModal && (
        <div className="modal-overlay" onClick={() => !reviewing && setReviewModal(null)}>
          <div className="lv-modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>{reviewModal.mode === 'APPROVE' ? 'Approve Leave Request' : 'Reject Leave Request'}</h3>
            <p>
              <strong>{reviewModal.item.employeeName}</strong> ({reviewModal.item.employeeCode}) — {reviewModal.item.leaveType} ({reviewModal.item.duration}, <strong>{reviewModal.item.totalDays} day(s)</strong> from {reviewModal.item.startDate} to {reviewModal.item.endDate}).
            </p>
            {reviewError && <div className="lv-form-alert error" style={{ marginBottom: 12 }}>{reviewError}</div>}
            <form onSubmit={handleSubmitReview}>
              <div className="lv-field">
                <label>
                  {reviewModal.mode === 'REJECT' ? 'Rejection Reason / Admin Comment *' : 'Approval Comment (Optional)'}
                </label>
                <textarea
                  rows={3}
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  required={reviewModal.mode === 'REJECT'}
                  placeholder={reviewModal.mode === 'REJECT' ? 'State the reason for rejecting this request...' : 'Optional approval note...'}
                />
              </div>
              <div className="lv-modal-actions">
                <button type="button" className="btn-cancel" disabled={reviewing} onClick={() => setReviewModal(null)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className={reviewModal.mode === 'APPROVE' ? 'btn-lv-approve-confirm' : 'btn-lv-danger'}
                  disabled={reviewing}
                >
                  {reviewing ? 'Processing...' : reviewModal.mode === 'APPROVE' ? 'Confirm Approve' : 'Confirm Reject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Details + Employee Balance Snapshot + Request Audit Trail Modal */}
      {(loadingDetail || detailModal) && (
        <div className="modal-overlay" onClick={() => setDetailModal(null)}>
          <div className="lv-modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="lv-modal-head">
              <h3>Leave Request Details &amp; Balance Check</h3>
              <button type="button" className="btn-modal-close" onClick={() => setDetailModal(null)}>Close</button>
            </div>
            {loadingDetail ? (
              <p>Loading details...</p>
            ) : detailModal?.request ? (
              <div>
                <div className="lv-detail-kv">
                  <div><span>Request ID</span><strong className="mono">{detailModal.request.id}</strong></div>
                  <div><span>Status</span><span className={`lv-status-badge ${getLeaveStatusClass(detailModal.request.status)}`}>{detailModal.request.status}</span></div>
                  <div><span>Employee</span><strong>{detailModal.request.employeeName} (EMP-{detailModal.request.employeeId})</strong></div>
                  <div><span>Leave Type &amp; Duration</span><strong>{detailModal.request.leaveType} • {detailModal.request.duration} ({detailModal.request.totalDays}d)</strong></div>
                  <div><span>Dates</span><strong>{detailModal.request.startDate} to {detailModal.request.endDate}</strong></div>
                  <div><span>Current Available Balance</span><strong>{detailModal.balance?.availableLeaveBalance} / {detailModal.balance?.annualEntitlementDays} days</strong></div>
                  <div className="full"><span>Reason</span><strong>{detailModal.request.reason}</strong></div>
                  <div className="full"><span>Admin Comment</span><strong>{detailModal.request.adminComment || '—'}</strong></div>
                </div>
                <h4 style={{ marginTop: 16, marginBottom: 8 }}>Request History</h4>
                <div className="lv-audit-list">
                  {(detailModal.auditLogs || []).map((log) => (
                    <div key={log.id} className="lv-audit-item">
                      <div>
                        <strong>{log.action}</strong> ({log.previousStatus} &rarr; {log.newStatus}) • <span>{log.balanceImpact}</span>
                      </div>
                      <small>{log.actionBy} • {new Date(log.actionAt).toLocaleString('en-IN')}</small>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
