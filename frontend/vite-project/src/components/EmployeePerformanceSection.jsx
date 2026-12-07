import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../config';
import PerformanceVisuals, { formatMonthLabel, getPerfBadgeStyle } from './PerformanceVisuals';
import { CountUp, SkeletonStatsRow } from './MotionPrimitives';

const MONTH_OPTIONS = [
  { value: 1, label: 'January' },
  { value: 2, label: 'February' },
  { value: 3, label: 'March' },
  { value: 4, label: 'April' },
  { value: 5, label: 'May' },
  { value: 6, label: 'June' },
  { value: 7, label: 'July' },
  { value: 8, label: 'August' },
  { value: 9, label: 'September' },
  { value: 10, label: 'October' },
  { value: 11, label: 'November' },
  { value: 12, label: 'December' },
];

export default function EmployeePerformanceSection({ currentUser }) {
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [trend, setTrend] = useState([]);

  const yearChoices = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1];

  const fetchPerformance = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await axios.get(`${API_BASE_URL}/performance/my`, {
        params: { month, year, historyMonths: 6 },
      });
      setReport(res.data?.report || null);
      setTrend(Array.isArray(res.data?.trend) ? res.data.trend : []);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load monthly performance report.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPerformance();
  }, [month, year, currentUser?.id]);

  const catStyle = getPerfBadgeStyle(report?.overall?.performanceCategory);

  return (
    <div className="emp-section-card">
      <div className="emp-section-header">
        <div>
          <h2>My Monthly Performance</h2>
          <p>Transparent monthly report computed from your verified attendance records, approved leaves, and assigned tasks.</p>
        </div>

        <div className="perf-filter-controls">
          <select value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Select month">
            {MONTH_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
          <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Select year">
            {yearChoices.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
          <button type="button" className="btn-refresh-sub" onClick={fetchPerformance} disabled={loading}>
            {loading ? 'Loading...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && <div className="lv-form-alert error">{error}</div>}

      {loading && !report ? (
        <SkeletonStatsRow count={4} />
      ) : report ? (
        <>
          {/* Top KPI Summary Cards */}
          <div className="lv-balance-grid">
            <div className="lv-balance-card highlight">
              <span className="lv-bal-label">Overall Score ({formatMonthLabel(month, year)})</span>
              <strong className="lv-bal-val navy">
                {typeof report.overall.overallScore === 'number' ? (
                  <CountUp to={report.overall.overallScore} decimals={report.overall.overallScore % 1 === 0 ? 0 : 1} suffix="%" />
                ) : report.overall.overallDisplay}
              </strong>
              <span
                className="perf-cat-badge"
                style={{ backgroundColor: catStyle.bg, color: catStyle.color, border: `1px solid ${catStyle.border}`, width: 'fit-content', marginTop: 4 }}
              >
                {report.overall.performanceCategory}
              </span>
            </div>

            <div className="lv-balance-card">
              <span className="lv-bal-label">Attendance Percentage</span>
              <strong className="lv-bal-val green">
                {typeof report.attendance.attendancePercentage === 'number' ? (
                  <CountUp to={report.attendance.attendancePercentage} decimals={report.attendance.attendancePercentage % 1 === 0 ? 0 : 1} suffix="%" />
                ) : report.attendance.attendanceDisplay}
              </strong>
              <span className="lv-bal-sub">
                {report.attendance.presentDays} present / {report.attendance.eligibleWorkingDays} eligible days
              </span>
            </div>

            <div className="lv-balance-card">
              <span className="lv-bal-label">Task Completion Percentage</span>
              <strong className="lv-bal-val orange">
                {typeof report.tasks.taskCompletionPercentage === 'number' ? (
                  <CountUp to={report.tasks.taskCompletionPercentage} decimals={report.tasks.taskCompletionPercentage % 1 === 0 ? 0 : 1} suffix="%" />
                ) : report.tasks.taskDisplay}
              </strong>
              <span className="lv-bal-sub">
                {report.tasks.completedTasks} done • {report.tasks.pendingTasks + report.tasks.inProgressTasks} open ({report.tasks.overdueTasks} overdue)
              </span>
            </div>

            <div className="lv-balance-card">
              <span className="lv-bal-label">Working Hours Logged</span>
              <strong className="lv-bal-val navy">
                <CountUp to={Number(report.attendance.totalWorkingHours || 0)} decimals={1} suffix=" hrs" />
              </strong>
              <span className="lv-bal-sub">Avg {report.attendance.averageWorkingHoursPerDay} hrs / present day</span>
            </div>
          </div>

          <PerformanceVisuals report={report} trend={trend} />
        </>
      ) : (
        <div className="emp-empty-box">
          <h3>No performance report available</h3>
          <p>Select another month or year to inspect stored records.</p>
        </div>
      )}
    </div>
  );
}
