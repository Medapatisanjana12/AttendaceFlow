import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { API_BASE_URL } from '../config';
import PerformanceVisuals, { formatMonthLabel, getPerfBadgeStyle } from './PerformanceVisuals';
import { CountUp, SkeletonTable } from './MotionPrimitives';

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

export default function AdminPerformancePanel({ departments = [] }) {
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [filterDept, setFilterDept] = useState('All');
  const [filterEmployee, setFilterEmployee] = useState('All');
  const [filterCategory, setFilterCategory] = useState('All');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState({
    totalEmployees: 0,
    averageAttendancePercentage: null,
    averageTaskCompletionPercentage: null,
    averageOverallScore: null,
    excellentCount: 0,
    needsImprovementCount: 0,
  });
  const [rows, setRows] = useState([]);
  const [employeeOptions, setEmployeeOptions] = useState([]);

  // Individual Employee Report Modal
  const [selectedReportData, setSelectedReportData] = useState(null);
  const [loadingReport, setLoadingReport] = useState(false);

  const yearChoices = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1];

  const fetchPerformanceDashboard = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await axios.get(`${API_BASE_URL}/admin/performance`, {
        params: {
          month,
          year,
          department: filterDept,
          employeeId: filterEmployee,
          category: filterCategory,
        },
      });
      if (res.data) {
        if (res.data.summary) setSummary(res.data.summary);
        const emps = Array.isArray(res.data.employees) ? res.data.employees : [];
        setRows(emps);
        if (filterDept === 'All' && filterEmployee === 'All' && filterCategory === 'All') {
          setEmployeeOptions(emps.map((e) => ({ id: e.employeeId, name: e.employeeName, code: e.employeeCode })));
        }
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load monthly employee performance dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPerformanceDashboard();
  }, [month, year, filterDept, filterEmployee, filterCategory]);

  const handleOpenEmployeeReport = async (empRow) => {
    try {
      setLoadingReport(true);
      const res = await axios.get(`${API_BASE_URL}/admin/performance/employees/${empRow.employeeId}`, {
        params: { month, year, historyMonths: 6 },
      });
      setSelectedReportData(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load detailed employee performance report.');
    } finally {
      setLoadingReport(false);
    }
  };

  return (
    <div className="formal-view-container">
      <div className="lv-admin-header-row">
        <div>
          <h2>Employee Monthly Performance Tracking</h2>
          <p>
            Monthly evaluation for <strong>{formatMonthLabel(month, year)}</strong> based on verified Attendance &amp; Task Completion metrics.
          </p>
        </div>
        <button type="button" className="btn-refresh-sub" onClick={fetchPerformanceDashboard} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && <div className="lv-form-alert error">{error}</div>}

      {/* Summary KPI Cards */}
      <div className="perf-admin-kpi-grid">
        <div className="lv-balance-card">
          <span className="lv-bal-label">Total Employees</span>
          <strong className="lv-bal-val navy"><CountUp to={summary.totalEmployees} /></strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Average Attendance %</span>
          <strong className="lv-bal-val green">
            {summary.averageAttendancePercentage !== null ? (
              <CountUp to={Number(summary.averageAttendancePercentage)} decimals={1} suffix="%" />
            ) : 'N/A'}
          </strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Average Task Completion %</span>
          <strong className="lv-bal-val orange">
            {summary.averageTaskCompletionPercentage !== null ? (
              <CountUp to={Number(summary.averageTaskCompletionPercentage)} decimals={1} suffix="%" />
            ) : 'No Task Data'}
          </strong>
        </div>
        <div className="lv-balance-card highlight">
          <span className="lv-bal-label">Average Overall Score</span>
          <strong className="lv-bal-val navy">
            {summary.averageOverallScore !== null ? (
              <CountUp to={Number(summary.averageOverallScore)} decimals={1} suffix="%" />
            ) : 'No Data'}
          </strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Excellent Performers</span>
          <strong className="lv-bal-val green"><CountUp to={summary.excellentCount} /></strong>
        </div>
        <div className="lv-balance-card">
          <span className="lv-bal-label">Needs Improvement</span>
          <strong className="lv-bal-val red"><CountUp to={summary.needsImprovementCount} /></strong>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="lv-filter-bar">
        <select value={month} onChange={(e) => setMonth(Number(e.target.value))} aria-label="Month">
          {MONTH_OPTIONS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>

        <select value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
          {yearChoices.map((y) => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>

        <select value={filterDept} onChange={(e) => setFilterDept(e.target.value)} aria-label="Department">
          <option value="All">All Departments</option>
          {departments.filter((d) => d.status !== 'Archived').map((d) => (
            <option key={d.id} value={d.code}>{d.name} ({d.code})</option>
          ))}
        </select>

        <select value={filterEmployee} onChange={(e) => setFilterEmployee(e.target.value)} aria-label="Employee">
          <option value="All">All Employees</option>
          {employeeOptions.map((opt) => (
            <option key={opt.id} value={opt.id}>{opt.name} ({opt.code})</option>
          ))}
        </select>

        <select value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)} aria-label="Performance Category">
          <option value="All">All Performance Categories</option>
          <option value="Excellent">Excellent (90&ndash;100)</option>
          <option value="Good">Good (75&ndash;89)</option>
          <option value="Average">Average (60&ndash;74)</option>
          <option value="Needs Improvement">Needs Improvement (&lt;60)</option>
          <option value="No Data">No Data</option>
        </select>
      </div>

      {/* Employee Performance Table */}
      <div className="lv-table-card">
        {loading && rows.length === 0 ? (
          <SkeletonTable rows={4} columns={6} />
        ) : rows.length === 0 ? (
          <div className="emp-empty-box">
            <h3>No performance records match filters</h3>
            <p>Adjust the month, department, employee, or category filters above.</p>
          </div>
        ) : (
          <div className="lv-table-responsive">
            <table className="lv-table">
              <thead>
                <tr>
                  <th>Employee Name &amp; ID</th>
                  <th>Department / Designation</th>
                  <th>Attendance %</th>
                  <th>Task Completion %</th>
                  <th>Overall Score</th>
                  <th>Performance Category</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const catStyle = getPerfBadgeStyle(r.overall.performanceCategory);
                  return (
                    <tr key={r.employeeId}>
                      <td>
                        <div className="lv-emp-cell">
                          <strong>{r.employeeName}</strong>
                          <small>{r.employeeCode} • {r.employeeCategory}</small>
                        </div>
                      </td>
                      <td>
                        <div className="lv-emp-cell">
                          <span>{r.department}</span>
                          <small>{r.position}</small>
                        </div>
                      </td>
                      <td>
                        <strong>{r.attendance.attendanceDisplay}</strong>
                        <small style={{ display: 'block', color: '#64748B', fontSize: 11 }}>
                          {r.attendance.presentDays}d / {r.attendance.eligibleWorkingDays}d eligible
                        </small>
                      </td>
                      <td>
                        <strong>{r.tasks.taskDisplay}</strong>
                        <small style={{ display: 'block', color: '#64748B', fontSize: 11 }}>
                          {r.tasks.completedTasks}/{r.tasks.totalAssignedTasks} tasks
                        </small>
                      </td>
                      <td><strong>{r.overall.overallDisplay}</strong></td>
                      <td>
                        <span
                          className="perf-cat-badge"
                          style={{ backgroundColor: catStyle.bg, color: catStyle.color, border: `1px solid ${catStyle.border}` }}
                        >
                          {r.overall.performanceCategory}
                        </span>
                      </td>
                      <td>
                        <button type="button" className="btn-lv-sm approve" onClick={() => handleOpenEmployeeReport(r)}>
                          View Report
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Individual Employee Detailed Report Modal */}
      {(loadingReport || selectedReportData) && (
        <div className="modal-overlay" onClick={() => setSelectedReportData(null)}>
          <div className="lv-modal-card perf-report-modal" onClick={(e) => e.stopPropagation()}>
            <div className="lv-modal-head">
              <div>
                <h3>
                  {selectedReportData?.report?.employeeName || 'Employee'} — Performance Report ({formatMonthLabel(month, year)})
                </h3>
                {selectedReportData?.report && (
                  <small style={{ color: '#64607D' }}>
                    {selectedReportData.report.employeeCode} • {selectedReportData.report.department} • {selectedReportData.report.position}
                  </small>
                )}
              </div>
              <button type="button" className="btn-modal-close" onClick={() => setSelectedReportData(null)}>
                Close
              </button>
            </div>

            {loadingReport ? (
              <div className="emp-loading-card">
                <div className="emp-spinner" />
                <p>Generating detailed employee performance report...</p>
              </div>
            ) : selectedReportData?.report ? (
              <PerformanceVisuals report={selectedReportData.report} trend={selectedReportData.trend || []} />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
