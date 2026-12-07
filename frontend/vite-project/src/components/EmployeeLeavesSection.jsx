import React, { useEffect, useMemo, useState } from 'react';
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

export default function EmployeeLeavesSection({ currentUser, onNotificationsUpdated }) {
  const [loading, setLoading] = useState(true);
  const [balance, setBalance] = useState({
    annualEntitlementDays: 14.5,
    approvedLeaveDays: 0,
    pendingLeaveDays: 0,
    availableLeaveBalance: 14.5,
    allowRetrospective: false,
    employeeCategory: 'EXPERIENCED',
    leaveYear: String(new Date().getFullYear()),
  });
  const [requests, setRequests] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [todayIst, setTodayIst] = useState('');
  const [notifications, setNotifications] = useState([]);

  // Application Form State
  const [leaveType, setLeaveType] = useState('Planned Vacation');
  const [duration, setDuration] = useState('Full Day');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [toast, setToast] = useState(null); // { type: 'success' | 'error', text: string }

  // Cancel & Detail Modals
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [detailData, setDetailData] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const showToast = (type, text) => {
    setToast({ type, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  };

  const fetchMyLeaves = async () => {
    try {
      setLoading(true);
      const res = await axios.get(`${API_BASE_URL}/leaves/my`);
      if (res.data) {
        if (res.data.balance) setBalance(res.data.balance);
        setRequests(Array.isArray(res.data.requests) ? res.data.requests : []);
        setHolidays(Array.isArray(res.data.holidays) ? res.data.holidays : []);
        setNotifications(Array.isArray(res.data.notifications) ? res.data.notifications : []);
        if (res.data.todayIst) {
          setTodayIst(res.data.todayIst);
          setStartDate((prev) => prev || res.data.todayIst);
          setEndDate((prev) => prev || res.data.todayIst);
        }
        if (onNotificationsUpdated) onNotificationsUpdated(res.data.notifications || []);
      }
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to load your leave records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMyLeaves();

    const handleRealtime = () => {
      fetchMyLeaves();
    };
    socket.on('leave_updated', handleRealtime);
    socket.on('leave_policy_updated', handleRealtime);
    return () => {
      socket.off('leave_updated', handleRealtime);
      socket.off('leave_policy_updated', handleRealtime);
    };
  }, [currentUser?.id]);

  // Keep End Date equal to Start Date when Half Day is selected
  useEffect(() => {
    if (duration === 'Half Day' && startDate && endDate !== startDate) {
      setEndDate(startDate);
    }
  }, [duration, startDate]);

  // Compute live working-days estimate matching server calculation (excludes weekends & company holidays)
  const estimate = useMemo(() => {
    if (!startDate || !endDate) return { valid: false, days: 0, note: 'Select dates' };
    if (endDate < startDate) return { valid: false, days: 0, note: 'End date cannot precede start date' };

    const holidaySet = new Set(holidays.map((h) => h.holidayDate));
    const s = new Date(`${startDate}T00:00:00Z`);
    const e = new Date(`${endDate}T00:00:00Z`);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return { valid: false, days: 0, note: 'Invalid date' };

    if (duration === 'Half Day') {
      if (startDate !== endDate) return { valid: false, days: 0, note: 'Half day applies to a single date' };
      const dow = s.getUTCDay();
      if (dow === 0 || dow === 6) return { valid: false, days: 0, note: 'Selected date is a weekend' };
      if (holidaySet.has(startDate)) return { valid: false, days: 0, note: 'Selected date is a holiday' };
      return { valid: true, days: 0.5, note: '0.5 day deducted' };
    }

    let count = 0;
    let totalCal = 0;
    for (let ms = s.getTime(); ms <= e.getTime() && totalCal < 366; ms += 86400000) {
      totalCal++;
      const cur = new Date(ms);
      const dow = cur.getUTCDay();
      const ymd = cur.toISOString().slice(0, 10);
      if (dow === 0 || dow === 6) continue;
      if (holidaySet.has(ymd)) continue;
      count++;
    }
    if (count === 0) return { valid: false, days: 0, note: 'Only weekends/holidays in range' };
    return { valid: true, days: count, note: `${count} working day(s)` };
  }, [startDate, endDate, duration, holidays]);

  const handleSubmitLeave = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');

    if (!startDate || !endDate) {
      setFormError('Please select both start date and end date.');
      return;
    }
    if (!balance.allowRetrospective && todayIst && startDate < todayIst) {
      setFormError(`Start date cannot be in the past (today in Asia/Kolkata is ${todayIst}).`);
      return;
    }
    if (endDate < startDate) {
      setFormError('End date cannot be earlier than start date.');
      return;
    }
    if (duration === 'Half Day' && startDate !== endDate) {
      setFormError('Half-day leave must apply to a single date.');
      return;
    }
    if (!estimate.valid) {
      setFormError(estimate.note || 'Selected date range has no eligible working days.');
      return;
    }
    if (estimate.days > balance.availableLeaveBalance) {
      setFormError(
        `Insufficient leave balance: requested ${estimate.days} day(s), available ${balance.availableLeaveBalance} day(s).`
      );
      return;
    }
    if (!reason || reason.trim().length < 3) {
      setFormError('Please enter a brief reason for your leave request.');
      return;
    }

    try {
      setSubmitting(true);
      const res = await axios.post(`${API_BASE_URL}/leaves`, {
        leaveType,
        duration,
        startDate,
        endDate: duration === 'Half Day' ? startDate : endDate,
        reason: reason.trim(),
      });
      setReason('');
      showToast('success', res.data?.message || 'Leave request submitted and pending administrator review.');
      await fetchMyLeaves();
    } catch (err) {
      const msg = err.response?.data?.error || 'Failed to submit leave request.';
      setFormError(msg);
      showToast('error', msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancel = async () => {
    if (!cancelTarget || cancelling) return;
    setCancelError('');
    try {
      setCancelling(true);
      const res = await axios.post(`${API_BASE_URL}/leaves/${cancelTarget.id}/cancel`, {});
      setCancelTarget(null);
      setCancelError('');
      showToast('success', res.data?.message || 'Leave request cancelled and balance released.');
      await fetchMyLeaves();
    } catch (err) {
      const msg = err.response?.data?.error || 'Failed to cancel leave request.';
      setCancelError(msg);
      showToast('error', msg);
    } finally {
      setCancelling(false);
    }
  };

  const handleViewDetails = async (reqItem) => {
    try {
      setLoadingDetail(true);
      const res = await axios.get(`${API_BASE_URL}/leaves/${reqItem.id}`);
      setDetailData(res.data);
    } catch (err) {
      showToast('error', err.response?.data?.error || 'Failed to load leave request details.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await axios.patch(`${API_BASE_URL}/notifications/read-all`, {});
      await fetchMyLeaves();
    } catch (_) {}
  };

  const unreadNotifications = notifications.filter((n) => !n.isRead);

  return (
    <div className="emp-section-card">
      <div className="emp-section-header">
        <div>
          <h2>My Leaves &amp; Balance ({balance.leaveYear})</h2>
          <p>
            Apply for full-day or half-day leave, track available leave balance ({balance.employeeCategory} policy), and monitor approvals in real time.
          </p>
        </div>
        <button type="button" className="btn-refresh-sub" onClick={fetchMyLeaves} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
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

      {/* Unread Notifications Banner */}
      {unreadNotifications.length > 0 && (
        <div className="lv-notif-banner">
          <div className="lv-notif-banner-head">
            <strong>{unreadNotifications.length} New Leave Update(s)</strong>
            <button type="button" className="btn-link-sm" onClick={handleMarkAllRead}>
              Mark all as read
            </button>
          </div>
          <ul className="lv-notif-list">
            {unreadNotifications.slice(0, 3).map((n) => (
              <li key={n.id}>
                <span className="lv-notif-dot" />
                <span><strong>{n.title}:</strong> {n.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Leave Balance Summary Cards */}
      <div className="lv-balance-grid">
        <div className="lv-balance-card">
          <span className="lv-bal-label">Annual Leave Entitlement</span>
          <strong className="lv-bal-val navy">
            <CountUp
              to={Number(balance.annualEntitlementDays || 0)}
              decimals={Number(balance.annualEntitlementDays || 0) % 1 === 0 ? 0 : 1}
              suffix=" days"
            />
          </strong>
          <span className="lv-bal-sub">{balance.employeeCategory} • {balance.leaveYear}</span>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Approved Leave</span>
          <strong className="lv-bal-val orange">
            <CountUp
              to={Number(balance.approvedLeaveDays || 0)}
              decimals={Number(balance.approvedLeaveDays || 0) % 1 === 0 ? 0 : 1}
              suffix=" days"
            />
          </strong>
          <span className="lv-bal-sub">Deducted from annual limit</span>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Pending Leave</span>
          <strong className="lv-bal-val amber">
            <CountUp
              to={Number(balance.pendingLeaveDays || 0)}
              decimals={Number(balance.pendingLeaveDays || 0) % 1 === 0 ? 0 : 1}
              suffix=" days"
            />
          </strong>
          <span className="lv-bal-sub">Reserved while pending review</span>
        </div>
        <div className="lv-balance-card highlight">
          <span className="lv-bal-label">Available Leave Balance</span>
          <strong className="lv-bal-val green">
            <CountUp
              to={Number(balance.availableLeaveBalance || 0)}
              decimals={Number(balance.availableLeaveBalance || 0) % 1 === 0 ? 0 : 1}
              suffix=" days"
            />
          </strong>
          <span className="lv-bal-sub">Entitlement &minus; Approved &minus; Pending</span>
        </div>
      </div>

      {/* Application Form + Policy Notes */}
      <div className="lv-apply-grid">
        <form className="lv-form-card" onSubmit={handleSubmitLeave}>
          <div className="lv-card-title-row">
            <h3>Apply for Leave</h3>
            <span className={`lv-est-pill ${estimate.valid ? 'ok' : 'warn'}`}>
              {estimate.note}
            </span>
          </div>

          {formError && <div className="lv-form-alert error">{formError}</div>}

          <div className="lv-form-row">
            <div className="lv-field">
              <label htmlFor="lvCategory">Leave Category *</label>
              <select
                id="lvCategory"
                value={leaveType}
                onChange={(e) => setLeaveType(e.target.value)}
                required
              >
                <option value="Planned Vacation">Planned Vacation</option>
                <option value="Sick Leave">Sick Leave</option>
                <option value="Other / Personal Leave">Other / Personal Leave</option>
              </select>
            </div>

            <div className="lv-field">
              <label htmlFor="lvDuration">Leave Duration *</label>
              <select
                id="lvDuration"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                required
              >
                <option value="Full Day">Full Day (1 day / working day)</option>
                <option value="Half Day">Half Day (0.5 days — single date)</option>
              </select>
            </div>
          </div>

          <div className="lv-form-row">
            <div className="lv-field">
              <label htmlFor="lvStartDate">Start Date *</label>
              <input
                id="lvStartDate"
                type="date"
                value={startDate}
                min={!balance.allowRetrospective && todayIst ? todayIst : undefined}
                onChange={(e) => {
                  const val = e.target.value;
                  setStartDate(val);
                  if (duration === 'Half Day' || !endDate || endDate < val) {
                    setEndDate(val);
                  }
                }}
                required
              />
            </div>

            <div className="lv-field">
              <label htmlFor="lvEndDate">End Date *</label>
              <input
                id="lvEndDate"
                type="date"
                value={duration === 'Half Day' ? startDate : endDate}
                min={startDate || (!balance.allowRetrospective && todayIst ? todayIst : undefined)}
                disabled={duration === 'Half Day'}
                onChange={(e) => setEndDate(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="lv-field">
            <label htmlFor="lvReason">Reason for Leave *</label>
            <textarea
              id="lvReason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Briefly describe the reason for your leave request..."
              required
            />
          </div>

          <div className="lv-form-footer">
            <span className="lv-policy-hint">
              Weekends &amp; configured holidays are excluded automatically. Rejected &amp; cancelled leaves do not consume balance.
            </span>
            <button type="submit" className="btn-lv-submit" disabled={submitting}>
              {submitting ? 'Submitting...' : 'Submit Leave Request'}
            </button>
          </div>
        </form>

        {/* Holidays & Policy Info Panel */}
        <div className="lv-side-info-card">
          <h4>Company Policy &amp; Holidays ({balance.leaveYear})</h4>
          <div className="lv-side-meta">
            <div><span>Category Policy</span><strong>{balance.employeeCategory}</strong></div>
            <div><span>Retrospective Requests</span><strong>{balance.allowRetrospective ? 'Allowed' : 'Not Allowed'}</strong></div>
            <div><span>Half-Day Deduction</span><strong>0.5 Days</strong></div>
            <div><span>Timezone</span><strong>Asia/Kolkata</strong></div>
          </div>

          <div className="lv-holidays-list-wrap">
            <h5>Configured Holidays ({holidays.length})</h5>
            {holidays.length === 0 ? (
              <p className="lv-empty-sub">No additional company holidays configured for {balance.leaveYear}.</p>
            ) : (
              <ul className="lv-holidays-list">
                {holidays.map((h) => (
                  <li key={h.id}>
                    <strong>{h.holidayDate}</strong>
                    <span>{h.holidayName}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {/* Leave Request History Table */}
      <div className="lv-history-section">
        <div className="lv-card-title-row">
          <h3>Leave Request History ({requests.length})</h3>
        </div>

        {loading && requests.length === 0 ? (
          <div className="emp-loading-card">
            <div className="emp-spinner" />
            <p>Loading leave history...</p>
          </div>
        ) : requests.length === 0 ? (
          <div className="emp-empty-box">
            <h3>No leave requests yet</h3>
            <p>Submit your first leave request using the form above.</p>
          </div>
        ) : (
          <div className="lv-table-responsive">
            <table className="lv-table">
              <thead>
                <tr>
                  <th>Request ID</th>
                  <th>Leave Type</th>
                  <th>Duration</th>
                  <th>Start Date</th>
                  <th>End Date</th>
                  <th>Days</th>
                  <th>Applied Date</th>
                  <th>Status</th>
                  <th>Admin Comments</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.id}</td>
                    <td><strong>{r.leaveType}</strong></td>
                    <td>{r.duration}</td>
                    <td>{r.startDate}</td>
                    <td>{r.endDate}</td>
                    <td><strong>{r.totalDays}</strong></td>
                    <td>{r.appliedAt ? new Date(r.appliedAt).toLocaleDateString('en-IN') : '—'}</td>
                    <td>
                      <span className={`lv-status-badge ${getLeaveStatusClass(r.status)}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="lv-comment-cell">{r.adminComment || '—'}</td>
                    <td>
                      <div className="lv-action-btns">
                        <button type="button" className="btn-lv-sm" onClick={() => handleViewDetails(r)}>
                          Details
                        </button>
                        {r.status === 'Pending' && (
                          <button type="button" className="btn-lv-sm danger" onClick={() => { setCancelError(''); setCancelTarget(r); }}>
                            Cancel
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
      </div>

      {/* Cancel Confirmation Modal */}
      {cancelTarget && (
        <div className="modal-overlay" onClick={() => !cancelling && setCancelTarget(null)}>
          <div className="lv-modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Cancel Pending Leave Request?</h3>
            <p>
              Are you sure you want to cancel leave request <strong>{cancelTarget.id}</strong> ({cancelTarget.leaveType}, {cancelTarget.startDate} to {cancelTarget.endDate}, {cancelTarget.totalDays} day(s))? Reserved balance will be immediately released.
            </p>
            {cancelError && <div className="lv-form-alert error" style={{ marginBottom: 12 }}>{cancelError}</div>}
            <div className="lv-modal-actions">
              <button type="button" className="btn-cancel" disabled={cancelling} onClick={() => setCancelTarget(null)}>
                Keep Request
              </button>
              <button type="button" className="btn-lv-danger" disabled={cancelling} onClick={handleConfirmCancel}>
                {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Request Details + Audit Modal */}
      {(loadingDetail || detailData) && (
        <div className="modal-overlay" onClick={() => setDetailData(null)}>
          <div className="lv-modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="lv-modal-head">
              <h3>Leave Request Details</h3>
              <button type="button" className="btn-modal-close" onClick={() => setDetailData(null)}>Close</button>
            </div>
            {loadingDetail ? (
              <p>Loading details...</p>
            ) : detailData?.request ? (
              <div>
                <div className="lv-detail-kv">
                  <div><span>Request ID</span><strong className="mono">{detailData.request.id}</strong></div>
                  <div><span>Status</span><span className={`lv-status-badge ${getLeaveStatusClass(detailData.request.status)}`}>{detailData.request.status}</span></div>
                  <div><span>Leave Type</span><strong>{detailData.request.leaveType}</strong></div>
                  <div><span>Duration</span><strong>{detailData.request.duration} ({detailData.request.totalDays} day(s))</strong></div>
                  <div><span>Dates</span><strong>{detailData.request.startDate} to {detailData.request.endDate}</strong></div>
                  <div><span>Reviewed By</span><strong>{detailData.request.reviewedBy || 'Pending Review'}</strong></div>
                  <div className="full"><span>Reason</span><strong>{detailData.request.reason}</strong></div>
                  <div className="full"><span>Admin Comments</span><strong>{detailData.request.adminComment || '—'}</strong></div>
                </div>
                <h4 style={{ marginTop: 16, marginBottom: 8 }}>Audit Trail</h4>
                <div className="lv-audit-list">
                  {(detailData.auditLogs || []).map((log) => (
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
