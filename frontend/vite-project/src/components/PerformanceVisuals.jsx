import React from 'react';
import { motion } from 'motion/react';
import { CountUp, WORKLY_EASE } from './MotionPrimitives';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getPerfBadgeStyle(category) {
  switch (category) {
    case 'Excellent':
      return { bg: '#ECFDF5', color: '#047857', border: '#A7F3D0' };
    case 'Good':
      return { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' };
    case 'Average':
      return { bg: '#FFFBEB', color: '#B45309', border: '#FDE68A' };
    case 'Needs Improvement':
      return { bg: '#FEF2F2', color: '#B91C1C', border: '#FECACA' };
    default:
      return { bg: '#F1F5F9', color: '#475569', border: '#CBD5E1' };
  }
}

export function formatMonthLabel(month, year) {
  const mIdx = (parseInt(month, 10) || 1) - 1;
  return `${MONTH_SHORT[mIdx] || month} ${year}`;
}

/**
 * Reusable visual charts + detailed breakdown cards shared between
 * Admin Individual Employee Report Modal and Employee "My Performance".
 */
export default function PerformanceVisuals({ report, trend = [] }) {
  if (!report) return null;

  const { attendance: att, tasks: tsk, overall } = report;
  const eligible = Number(att.eligibleWorkingDays || 0);
  const creditedPresent = Number(att.creditedPresentDays || 0);
  const absent = Number(att.absentDays || 0);
  const leaveDays = Number(att.approvedLeaveDays || 0);
  const attTotalBar = Math.max(eligible + leaveDays, 1);

  const presentPctBar = Math.round((creditedPresent / attTotalBar) * 100);
  const absentPctBar = Math.round((absent / attTotalBar) * 100);
  const leavePctBar = Math.max(0, 100 - presentPctBar - absentPctBar);

  const totalTasks = Number(tsk.totalAssignedTasks || 0);
  const compPctBar = totalTasks > 0 ? Math.round((tsk.completedTasks / totalTasks) * 100) : 0;
  const progPctBar = totalTasks > 0 ? Math.round((tsk.inProgressTasks / totalTasks) * 100) : 0;
  const pendPctBar = totalTasks > 0 ? Math.max(0, 100 - compPctBar - progPctBar) : 0;

  const catStyle = getPerfBadgeStyle(overall.performanceCategory);

  // SVG chart dimensions for multi-month trend
  const svgW = 520;
  const svgH = 165;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const validTrend = Array.isArray(trend) ? trend : [];
  const stepX = validTrend.length > 1 ? plotW / (validTrend.length - 1) : plotW / 2;

  const buildPolyline = (field) => {
    const pts = [];
    validTrend.forEach((pt, idx) => {
      if (pt[field] === null || pt[field] === undefined) return;
      const x = validTrend.length === 1 ? padL + plotW / 2 : padL + idx * stepX;
      const y = padT + plotH - (Math.max(0, Math.min(100, pt[field])) / 100) * plotH;
      pts.push(`${x},${y}`);
    });
    return pts.join(' ');
  };

  return (
    <div className="perf-visuals-stack">
      {/* Detailed Breakdown 3-Column Grid */}
      <div className="perf-detail-grid">
        {/* Attendance Breakdown */}
        <div className="perf-section-card">
          <div className="perf-card-head">
            <h4>Attendance Metrics</h4>
            <span className="perf-metric-pill navy">{att.attendanceDisplay}</span>
          </div>
          <div className="perf-kv-list">
            <div><span>Calendar Days</span><strong>{att.totalCalendarDays}</strong></div>
            <div><span>Working Days (to date)</span><strong>{att.totalWorkingDays} / {att.fullMonthWorkingDays}</strong></div>
            <div><span>Holidays / Weekends Excl.</span><strong>{att.holidays} / {att.weekendsExcluded}</strong></div>
            <div><span>Approved Leave Days</span><strong>{att.approvedLeaveDays}</strong></div>
            <div><span>Eligible Working Days</span><strong>{att.eligibleWorkingDays}</strong></div>
            <div><span>Present Days</span><strong className="text-green">{att.presentDays}</strong></div>
            <div><span>Absent Days</span><strong className="text-red">{att.absentDays}</strong></div>
            <div><span>Late Arrivals / Early Dept.</span><strong>{att.lateArrivals} / {att.earlyDepartures}</strong></div>
            <div><span>Total Working Hours</span><strong>{att.totalWorkingHours} hrs</strong></div>
            <div><span>Avg Hours / Day</span><strong>{att.averageWorkingHoursPerDay} hrs</strong></div>
          </div>

          <div className="perf-stacked-wrap">
            <div className="perf-stacked-label">
              <span>Attendance vs Absence Distribution</span>
              <span>{att.hasAttendanceData ? `${creditedPresent}d / ${eligible}d` : att.attendanceDisplay}</span>
            </div>
            <div className="perf-stacked-bar">
              {att.hasAttendanceData ? (
                <>
                  {presentPctBar > 0 && (
                    <motion.div
                      className="bar-seg green"
                      style={{ width: `${presentPctBar}%`, transformOrigin: 'left' }}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.3 }}
                      transition={{ duration: 0.55, ease: WORKLY_EASE }}
                      title={`Present: ${creditedPresent}d`}
                    />
                  )}
                  {leavePctBar > 0 && (
                    <motion.div
                      className="bar-seg blue"
                      style={{ width: `${leavePctBar}%`, transformOrigin: 'left' }}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.3 }}
                      transition={{ duration: 0.55, delay: 0.08, ease: WORKLY_EASE }}
                      title={`Approved Leave: ${leaveDays}d`}
                    />
                  )}
                  {absentPctBar > 0 && (
                    <motion.div
                      className="bar-seg red"
                      style={{ width: `${absentPctBar}%`, transformOrigin: 'left' }}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.3 }}
                      transition={{ duration: 0.55, delay: 0.14, ease: WORKLY_EASE }}
                      title={`Absent: ${absent}d`}
                    />
                  )}
                </>
              ) : (
                <div className="bar-seg muted" style={{ width: '100%' }} />
              )}
            </div>
            <div className="perf-legend-row">
              <span><i className="dot green" />Present ({creditedPresent}d)</span>
              <span><i className="dot blue" />Approved Leave ({leaveDays}d)</span>
              <span><i className="dot red" />Absent ({absent}d)</span>
            </div>
          </div>
        </div>

        {/* Task Breakdown */}
        <div className="perf-section-card">
          <div className="perf-card-head">
            <h4>Task Completion Metrics</h4>
            <span className="perf-metric-pill orange">{tsk.taskDisplay}</span>
          </div>
          <div className="perf-kv-list">
            <div><span>Assigned Tasks</span><strong>{tsk.totalAssignedTasks}</strong></div>
            <div><span>Completed Tasks</span><strong className="text-green">{tsk.completedTasks}</strong></div>
            <div><span>In Progress Tasks</span><strong className="text-blue">{tsk.inProgressTasks}</strong></div>
            <div><span>Pending Tasks</span><strong className="text-amber">{tsk.pendingTasks}</strong></div>
            <div><span>Overdue Tasks</span><strong className="text-red">{tsk.overdueTasks}</strong></div>
            <div><span>Completion Score</span><strong>{tsk.taskDisplay}</strong></div>
          </div>

          <div className="perf-stacked-wrap">
            <div className="perf-stacked-label">
              <span>Task Completion vs Pending</span>
              <span>{totalTasks > 0 ? `${tsk.completedTasks} / ${totalTasks} done` : 'No Task Data'}</span>
            </div>
            <div className="perf-stacked-bar">
              {totalTasks > 0 ? (
                <>
                  {compPctBar > 0 && (
                    <motion.div
                      className="bar-seg green"
                      style={{ width: `${compPctBar}%`, transformOrigin: 'left' }}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.3 }}
                      transition={{ duration: 0.55, ease: WORKLY_EASE }}
                      title={`Completed: ${tsk.completedTasks}`}
                    />
                  )}
                  {progPctBar > 0 && (
                    <motion.div
                      className="bar-seg orange"
                      style={{ width: `${progPctBar}%`, transformOrigin: 'left' }}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.3 }}
                      transition={{ duration: 0.55, delay: 0.08, ease: WORKLY_EASE }}
                      title={`In Progress: ${tsk.inProgressTasks}`}
                    />
                  )}
                  {pendPctBar > 0 && (
                    <motion.div
                      className="bar-seg slate"
                      style={{ width: `${pendPctBar}%`, transformOrigin: 'left' }}
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.3 }}
                      transition={{ duration: 0.55, delay: 0.14, ease: WORKLY_EASE }}
                      title={`Pending: ${tsk.pendingTasks}`}
                    />
                  )}
                </>
              ) : (
                <div className="bar-seg muted" style={{ width: '100%' }} />
              )}
            </div>
            <div className="perf-legend-row">
              <span><i className="dot green" />Completed ({tsk.completedTasks})</span>
              <span><i className="dot orange" />In Progress ({tsk.inProgressTasks})</span>
              <span><i className="dot slate" />Pending ({tsk.pendingTasks})</span>
            </div>
          </div>
        </div>

        {/* Overall Performance Breakdown */}
        <div className="perf-section-card">
          <div className="perf-card-head">
            <h4>Overall Monthly Score</h4>
            <span
              className="perf-cat-badge"
              style={{ backgroundColor: catStyle.bg, color: catStyle.color, border: `1px solid ${catStyle.border}` }}
            >
              {overall.performanceCategory}
            </span>
          </div>

          <div className="perf-score-dial">
            <div className="perf-score-number">
              {typeof overall.overallScore === 'number' ? (
                <CountUp to={overall.overallScore} decimals={overall.overallScore % 1 === 0 ? 0 : 1} suffix="%" />
              ) : (
                overall.overallDisplay
              )}
            </div>
            <div className="perf-score-sub">Weighting: {overall.weightingApplied}</div>
          </div>

          <div className="perf-kv-list">
            <div><span>Attendance Contribution ({overall.attendanceWeight}%)</span><strong>{att.attendanceDisplay}</strong></div>
            <div><span>Task Contribution ({overall.taskWeight}%)</span><strong>{tsk.taskDisplay}</strong></div>
            <div><span>Category</span><strong>{report.employeeCategory}</strong></div>
            <div><span>Excellent Threshold</span><strong>&ge; {overall.thresholds?.excellent ?? 90}%</strong></div>
            <div><span>Good Threshold</span><strong>{overall.thresholds?.good ?? 75}–{(overall.thresholds?.excellent ?? 90) - 1}%</strong></div>
            <div><span>Average Threshold</span><strong>{overall.thresholds?.average ?? 60}–{(overall.thresholds?.good ?? 75) - 1}%</strong></div>
          </div>
        </div>
      </div>

      {/* Historical Multi-Month Trend SVG */}
      {validTrend.length > 0 && (
        <div className="perf-trend-card">
          <div className="perf-card-head">
            <div>
              <h4>Monthly Performance Trend (Last {validTrend.length} Months)</h4>
              <p className="perf-trend-sub">Calculated strictly from stored monthly Attendance &amp; Task records (no synthetic history)</p>
            </div>
            <div className="perf-legend-row">
              <span><i className="dot navy" />Overall Score</span>
              <span><i className="dot green" />Attendance %</span>
              <span><i className="dot orange" />Task %</span>
            </div>
          </div>

          <div className="perf-svg-scroll">
            <svg viewBox={`0 0 ${svgW} ${svgH}`} className="perf-trend-svg" role="img" aria-label="Monthly performance trend chart">
              {[0, 25, 50, 75, 100].map((tick) => {
                const y = padT + plotH - (tick / 100) * plotH;
                return (
                  <g key={tick}>
                    <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke="#E8E4DF" strokeDasharray="3 3" />
                    <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="10" fill="#64607D">{tick}</text>
                  </g>
                );
              })}

              {buildPolyline('attendancePercentage') && (
                <motion.polyline
                  fill="none"
                  stroke="#10B981"
                  strokeWidth="2"
                  strokeDasharray="4 3"
                  points={buildPolyline('attendancePercentage')}
                  initial={{ pathLength: 0, opacity: 0 }}
                  whileInView={{ pathLength: 1, opacity: 1 }}
                  viewport={{ once: true, amount: 0.25 }}
                  transition={{ duration: 0.8, ease: WORKLY_EASE }}
                />
              )}
              {buildPolyline('taskCompletionPercentage') && (
                <motion.polyline
                  fill="none"
                  stroke="#F87524"
                  strokeWidth="2"
                  strokeDasharray="2 2"
                  points={buildPolyline('taskCompletionPercentage')}
                  initial={{ pathLength: 0, opacity: 0 }}
                  whileInView={{ pathLength: 1, opacity: 1 }}
                  viewport={{ once: true, amount: 0.25 }}
                  transition={{ duration: 0.8, delay: 0.1, ease: WORKLY_EASE }}
                />
              )}
              {buildPolyline('overallScore') && (
                <motion.polyline
                  fill="none"
                  stroke="#242052"
                  strokeWidth="2.8"
                  points={buildPolyline('overallScore')}
                  initial={{ pathLength: 0, opacity: 0 }}
                  whileInView={{ pathLength: 1, opacity: 1 }}
                  viewport={{ once: true, amount: 0.25 }}
                  transition={{ duration: 0.9, delay: 0.16, ease: WORKLY_EASE }}
                />
              )}

              {validTrend.map((pt, idx) => {
                const x = validTrend.length === 1 ? padL + plotW / 2 : padL + idx * stepX;
                const val = pt.overallScore;
                const y = val !== null && val !== undefined ? padT + plotH - (Math.max(0, Math.min(100, val)) / 100) * plotH : null;
                return (
                  <g key={pt.periodKey}>
                    <text x={x} y={svgH - 8} textAnchor="middle" fontSize="10" fill="#475569">
                      {formatMonthLabel(pt.month, pt.year)}
                    </text>
                    {y !== null ? (
                      <>
                        <circle cx={x} cy={y} r="4.5" fill="#242052" stroke="#FFFFFF" strokeWidth="1.5" />
                        <text x={x} y={Math.max(12, y - 8)} textAnchor="middle" fontSize="10" fontWeight="700" fill="#242052">
                          {val}%
                        </text>
                      </>
                    ) : (
                      <text x={x} y={padT + plotH - 8} textAnchor="middle" fontSize="9" fill="#94A3B8">
                        No Data
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      )}
    </div>
  );
}
