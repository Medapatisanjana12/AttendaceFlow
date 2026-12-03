/**
 * AIMV Tech Monthly Employee Performance Calculation Service
 *
 * Calculates real monthly employee performance from:
 *   1. AttendanceRecords + CompanyHolidays + Approved LeaveRequests (default weight: 50%)
 *   2. Assigned Tasks + Completion Status + Deadlines (default weight: 50%)
 *
 * All date evaluations strictly respect the configured office timezone (Asia/Kolkata).
 */

const attendanceService = require('./attendanceService');
const {
  getAllUsers,
  getAllEmployeeProfileRecords,
  getAllAttendanceRecords,
  getAllTasks,
  getAllLeaveRequestsExcel,
  getLeavePoliciesExcel,
  getCompanyHolidaysExcel,
  getTodayIstDateString,
  formatEmployeeDisplayCode,
} = require('./excelservice');

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toYm(year, month) {
  return `${year}-${pad2(month)}`;
}

/**
 * Extracts YYYY-MM-DD in Asia/Kolkata from ISO strings, YYYY-MM-DD strings,
 * or legacy DD/MM/YYYY locale timestamps.
 */
function parseDateYmdInTimezone(rawVal, timeZone = 'Asia/Kolkata') {
  const s = String(rawVal || '').trim();
  if (!s) return null;

  const isoDateMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateMatch) return `${isoDateMatch[1]}-${isoDateMatch[2]}-${isoDateMatch[3]}`;

  const dmyMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmyMatch) {
    const day = pad2(parseInt(dmyMatch[1], 10));
    const mo = pad2(parseInt(dmyMatch[2], 10));
    return `${dmyMatch[3]}-${mo}-${day}`;
  }

  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = attendanceService.getLocalPartsInTimezone(parsed.toISOString(), timeZone);
  return parts ? parts.dateStr : null;
}

function resolvePolicyForCategory(policies, category = 'EXPERIENCED', yearStr = '') {
  const targetCat = String(category || 'EXPERIENCED').toUpperCase() === 'INTERN' ? 'INTERN' : 'EXPERIENCED';
  const y = String(yearStr || new Date().getFullYear());
  const exact = policies.find((p) => p.employeeCategory === targetCat && String(p.leaveYear) === y);
  const byCat = exact || policies.find((p) => p.employeeCategory === targetCat) || policies[0];
  if (byCat) return byCat;
  return {
    employeeCategory: targetCat,
    leaveYear: y,
    annualEntitlementDays: 14.5,
    attendanceWeight: 50,
    taskWeight: 50,
    allowRetrospective: false,
    excellentThreshold: 90,
    goodThreshold: 75,
    averageThreshold: 60,
  };
}

function classifyScore(score, policy) {
  if (score === null || score === undefined || !Number.isFinite(Number(score))) {
    return 'No Data';
  }
  const ex = Number(policy?.excellentThreshold ?? 90);
  const go = Number(policy?.goodThreshold ?? 75);
  const av = Number(policy?.averageThreshold ?? 60);
  if (score >= ex) return 'Excellent';
  if (score >= go) return 'Good';
  if (score >= av) return 'Average';
  return 'Needs Improvement';
}

function taskBelongsToEmployee(task, emp) {
  const empEmail = String(emp.email || '').trim().toLowerCase();
  const empName = String(emp.name || '').trim().toLowerCase();
  const empUsername = String(emp.username || '').trim().toLowerCase();

  const assignedEmail = String(task.assignedToEmail || '').trim().toLowerCase();
  const assignedTo = String(task.assignedTo || '').trim().toLowerCase();

  if (assignedEmail && empEmail && assignedEmail === empEmail) return true;
  if (assignedTo && empEmail && assignedTo === empEmail) return true;
  if (assignedTo && empName && assignedTo === empName) return true;
  if (assignedTo && empUsername && assignedTo === empUsername) return true;
  return false;
}

class PerformanceService {
  normalizeMonthYear(rawMonth, rawYear, tz = 'Asia/Kolkata') {
    const todayIst = attendanceService.getLocalPartsInTimezone(new Date().toISOString(), tz)?.dateStr || getTodayIstDateString();
    const curY = parseInt(todayIst.slice(0, 4), 10);
    const curM = parseInt(todayIst.slice(5, 7), 10);

    const month = rawMonth !== undefined && rawMonth !== '' ? parseInt(rawMonth, 10) : curM;
    const year = rawYear !== undefined && rawYear !== '' ? parseInt(rawYear, 10) : curY;

    if (!Number.isFinite(month) || month < 1 || month > 12) {
      throw new Error('Month must be an integer between 1 and 12.');
    }
    if (!Number.isFinite(year) || year < 2000 || year > 2100) {
      throw new Error('Year must be a valid 4-digit year.');
    }
    return { month, year, todayIst, currentYm: toYm(curY, curM) };
  }

  async _loadEvaluationContext(year, tz = 'Asia/Kolkata') {
    const [users, profiles, attendanceRecords, tasks, approvedLeaves, policies, holidays, attendanceSettings] = await Promise.all([
      getAllUsers(),
      getAllEmployeeProfileRecords(),
      getAllAttendanceRecords(),
      getAllTasks(),
      getAllLeaveRequestsExcel({ status: 'Approved' }),
      getLeavePoliciesExcel(),
      getCompanyHolidaysExcel({ leaveYear: String(year) }),
      attendanceService.getAttendanceSettings(),
    ]);

    const profileMap = new Map(profiles.map((p) => [String(p.employeeId), p]));
    const holidaySet = new Set(holidays.map((h) => h.holidayDate));

    return {
      users: users.filter((u) => String(u.role || '').toLowerCase() !== 'admin'),
      allUsers: users,
      profileMap,
      attendanceRecords,
      tasks,
      approvedLeaves,
      policies,
      holidays,
      holidaySet,
      attendanceSettings,
      tz: attendanceSettings?.timezone || tz || 'Asia/Kolkata',
    };
  }

  evaluateEmployeeForMonth({ emp, month, year, context, todayIst, currentYm }) {
    const ym = toYm(year, month);
    const totalCalDays = daysInMonth(year, month);
    const monthStart = `${ym}-01`;
    const monthEnd = `${ym}-${pad2(totalCalDays)}`;
    const tz = context.tz || 'Asia/Kolkata';

    let evalEnd = monthEnd;
    if (ym > currentYm) {
      evalEnd = ''; // Future month: no elapsed days yet
    } else if (ym === currentYm) {
      evalEnd = todayIst;
    }

    let evalStart = monthStart;
    const joinYmd = parseDateYmdInTimezone(emp.joiningDate, tz);
    if (joinYmd && joinYmd > evalStart && joinYmd <= monthEnd) {
      evalStart = joinYmd;
    } else if (joinYmd && joinYmd > monthEnd) {
      evalEnd = ''; // Employee had not joined yet in this month
    }

    // Count working days, weekends, holidays across full month and evaluation window
    const workingDatesInWindow = new Set();
    let fullMonthWorkingDays = 0;
    let holidaysCount = 0;
    let weekendsCount = 0;

    for (let d = 1; d <= totalCalDays; d++) {
      const ymd = `${ym}-${pad2(d)}`;
      const dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
      const isWeekend = dow === 0 || dow === 6;
      const isHoliday = context.holidaySet.has(ymd);
      if (isWeekend) weekendsCount++;
      else if (isHoliday) holidaysCount++;
      else {
        fullMonthWorkingDays++;
        if (evalEnd && ymd >= evalStart && ymd <= evalEnd) {
          workingDatesInWindow.add(ymd);
        }
      }
    }

    const totalWorkingDays = workingDatesInWindow.size;

    // Approved leave days deduplicated by working date within [evalStart, evalEnd]
    const approvedLeaveByDate = new Map();
    if (evalEnd) {
      for (const lv of context.approvedLeaves) {
        if (String(lv.employeeId) !== String(emp.id)) continue;
        if (lv.endDate < evalStart || lv.startDate > evalEnd) continue;

        const spanStart = lv.startDate > evalStart ? lv.startDate : evalStart;
        const spanEnd = lv.endDate < evalEnd ? lv.endDate : evalEnd;
        const sMs = Date.parse(`${spanStart}T00:00:00Z`);
        const eMs = Date.parse(`${spanEnd}T00:00:00Z`);
        if (!Number.isFinite(sMs) || !Number.isFinite(eMs)) continue;

        const credit = String(lv.duration || '').toLowerCase() === 'half day' ? 0.5 : 1.0;
        for (let ms = sMs; ms <= eMs; ms += 86400000) {
          const dStr = new Date(ms).toISOString().slice(0, 10);
          if (!workingDatesInWindow.has(dStr)) continue;
          const prev = approvedLeaveByDate.get(dStr) || 0;
          approvedLeaveByDate.set(dStr, Math.min(1.0, round2(prev + credit)));
        }
      }
    }

    let approvedLeaveDays = 0;
    for (const frac of approvedLeaveByDate.values()) {
      approvedLeaveDays += frac;
    }
    approvedLeaveDays = round2(approvedLeaveDays);

    const eligibleWorkingDays = round2(Math.max(0, totalWorkingDays - approvedLeaveDays));

    // Check if any company attendance existed in this month window (to handle pre-attendance historical months cleanly)
    const companyHasAttendanceInMonth = evalEnd
      ? context.attendanceRecords.some((r) => r.attendanceDate >= monthStart && r.attendanceDate <= evalEnd && r.checkInAt)
      : false;

    const empAttMap = new Map();
    if (evalEnd) {
      for (const rawRec of context.attendanceRecords) {
        if (String(rawRec.employeeId) !== String(emp.id)) continue;
        if (!rawRec.attendanceDate || rawRec.attendanceDate < evalStart || rawRec.attendanceDate > evalEnd) continue;
        if (!rawRec.checkInAt) continue;

        const timingEval = attendanceService.evaluateTimingsForTimestamps({
          checkInAt: rawRec.checkInAt,
          checkOutAt: rawRec.checkOutAt,
          settings: context.attendanceSettings,
        });
        const arrivalStatus = rawRec.arrivalStatus || timingEval.arrivalStatus || 'On Time';
        const departureStatus = rawRec.departureStatus || timingEval.departureStatus || '';
        const durationMin =
          rawRec.workingDurationMinutes !== null && rawRec.workingDurationMinutes !== undefined
            ? rawRec.workingDurationMinutes
            : timingEval.workingDurationMinutes || 0;

        empAttMap.set(rawRec.attendanceDate, {
          ...rawRec,
          arrivalStatus,
          departureStatus,
          workingDurationMinutes: durationMin || 0,
        });
      }
    }

    const presentDays = empAttMap.size;
    let creditedPresentDays = 0;
    let lateArrivals = 0;
    let earlyDepartures = 0;
    let totalWorkingMinutes = 0;

    for (const [dStr, rec] of empAttMap.entries()) {
      if (rec.arrivalStatus === 'Late') lateArrivals++;
      if (rec.departureStatus === 'Early') earlyDepartures++;
      totalWorkingMinutes += Number(rec.workingDurationMinutes || 0);

      if (workingDatesInWindow.has(dStr)) {
        const leaveFrac = approvedLeaveByDate.get(dStr) || 0;
        const maxWorkSlot = Math.max(0, 1 - leaveFrac);
        creditedPresentDays += maxWorkSlot > 0 ? maxWorkSlot : 0;
      } else {
        creditedPresentDays += 1;
      }
    }
    creditedPresentDays = round2(Math.min(eligibleWorkingDays, creditedPresentDays));

    const hasAttendanceData = eligibleWorkingDays > 0 && (companyHasAttendanceInMonth || presentDays > 0);
    const absentDays = hasAttendanceData ? round2(Math.max(0, eligibleWorkingDays - creditedPresentDays)) : 0;
    const totalWorkingHours = round2(totalWorkingMinutes / 60);
    const averageWorkingHoursPerDay = presentDays > 0 ? round2(totalWorkingHours / presentDays) : 0;

    let attendancePercentage = null;
    let attendanceDisplay = 'N/A';
    if (eligibleWorkingDays <= 0) {
      attendancePercentage = null;
      attendanceDisplay = 'N/A';
    } else if (!companyHasAttendanceInMonth && presentDays === 0) {
      attendancePercentage = null;
      attendanceDisplay = 'No Attendance Data';
    } else {
      attendancePercentage = round2(Math.min(100, (creditedPresentDays / eligibleWorkingDays) * 100));
      attendanceDisplay = `${attendancePercentage}%`;
    }

    // Task completion metrics attributed cleanly to this employee & month
    const monthTasks = [];
    const seenTaskIds = new Set();
    for (const t of context.tasks) {
      if (!taskBelongsToEmployee(t, emp)) continue;
      if (seenTaskIds.has(t.id)) continue;

      const createdYmd = parseDateYmdInTimezone(t.createdAt, tz);
      const deadlineYmd = parseDateYmdInTimezone(t.deadline, tz);
      const completedYmd = parseDateYmdInTimezone(t.completedAt, tz);
      const createdYm = createdYmd ? createdYmd.slice(0, 7) : null;
      const deadlineYm = deadlineYmd ? deadlineYmd.slice(0, 7) : null;
      const completedYm = completedYmd ? completedYmd.slice(0, 7) : null;

      if (createdYm === ym || deadlineYm === ym || completedYm === ym) {
        seenTaskIds.add(t.id);
        monthTasks.push(t);
      }
    }

    const cutoffMs = Math.min(Date.parse(`${monthEnd}T23:59:59+05:30`), Date.now());
    let completedTasks = 0;
    let pendingTasks = 0;
    let inProgressTasks = 0;
    let overdueTasks = 0;

    for (const t of monthTasks) {
      const st = String(t.status || 'Pending').trim();
      if (st === 'Completed') {
        completedTasks++;
      } else {
        if (st === 'In Progress') inProgressTasks++;
        else pendingTasks++;

        if (t.deadline) {
          const dlMs = Date.parse(t.deadline);
          if (Number.isFinite(dlMs) && dlMs < cutoffMs) {
            overdueTasks++;
          }
        }
      }
    }

    const totalAssignedTasks = monthTasks.length;
    const taskCompletionPercentage = totalAssignedTasks > 0 ? round2((completedTasks / totalAssignedTasks) * 100) : null;
    const taskDisplay = taskCompletionPercentage !== null ? `${taskCompletionPercentage}%` : 'No Task Data';

    // Overall weighted monthly score (with automatic normalization when one metric has no data)
    const prof = context.profileMap.get(String(emp.id));
    const employeeCategory = (prof?.employeeCategory || 'EXPERIENCED').toUpperCase() === 'INTERN' ? 'INTERN' : 'EXPERIENCED';
    const policy = resolvePolicyForCategory(context.policies, employeeCategory, String(year));

    const wAtt = Number(policy.attendanceWeight ?? 50);
    const wTask = Number(policy.taskWeight ?? 50);

    let overallScore = null;
    let weightingApplied = 'None';
    if (attendancePercentage !== null && taskCompletionPercentage !== null) {
      const denom = wAtt + wTask || 100;
      overallScore = round2((attendancePercentage * wAtt + taskCompletionPercentage * wTask) / denom);
      weightingApplied = `${wAtt}% Attendance + ${wTask}% Tasks`;
    } else if (attendancePercentage !== null) {
      overallScore = attendancePercentage;
      weightingApplied = '100% Attendance (No Task Data)';
    } else if (taskCompletionPercentage !== null) {
      overallScore = taskCompletionPercentage;
      weightingApplied = '100% Tasks (No Attendance Data)';
    }

    const performanceCategory = classifyScore(overallScore, policy);

    return {
      employeeId: String(emp.id),
      employeeCode: formatEmployeeDisplayCode(emp),
      employeeName: emp.name,
      employeeEmail: emp.email,
      department: emp.department || 'IT',
      position: emp.position || 'Associate Specialist',
      employeeCategory,
      month,
      year,
      periodKey: ym,
      attendance: {
        totalCalendarDays: totalCalDays,
        fullMonthWorkingDays,
        totalWorkingDays,
        weekendsExcluded: weekendsCount,
        holidays: holidaysCount,
        approvedLeaveDays,
        eligibleWorkingDays,
        presentDays,
        creditedPresentDays,
        absentDays,
        lateArrivals,
        earlyDepartures,
        totalWorkingHours,
        averageWorkingHoursPerDay,
        attendancePercentage,
        attendanceDisplay,
        hasAttendanceData,
      },
      tasks: {
        totalAssignedTasks,
        completedTasks,
        pendingTasks,
        inProgressTasks,
        overdueTasks,
        taskCompletionPercentage,
        taskDisplay,
        hasTaskData: totalAssignedTasks > 0,
      },
      overall: {
        overallScore,
        overallDisplay: overallScore !== null ? `${overallScore}%` : 'No Data',
        performanceCategory,
        attendanceWeight: wAtt,
        taskWeight: wTask,
        weightingApplied,
        thresholds: {
          excellent: Number(policy.excellentThreshold ?? 90),
          good: Number(policy.goodThreshold ?? 75),
          average: Number(policy.averageThreshold ?? 60),
        },
      },
    };
  }

  async getEmployeeMonthlyPerformance({ employeeId, month: rawMonth, year: rawYear, historyMonths = 6 }) {
    const tempDate = this.normalizeMonthYear(rawMonth, rawYear);
    const context = await this._loadEvaluationContext(tempDate.year);
    const { month, year, todayIst, currentYm } = this.normalizeMonthYear(rawMonth, rawYear, context.tz);

    const emp = context.allUsers.find((u) => String(u.id) === String(employeeId));
    if (!emp) {
      const err = new Error('Employee record not found.');
      err.statusCode = 404;
      throw err;
    }

    const report = this.evaluateEmployeeForMonth({ emp, month, year, context, todayIst, currentYm });

    // Compute real multi-month trend up to `historyMonths` backward (no fabricated historical values)
    const count = Math.min(12, Math.max(1, parseInt(historyMonths, 10) || 6));
    const trend = [];
    const contextByYear = new Map([[year, context]]);

    for (let offset = count - 1; offset >= 0; offset--) {
      let m = month - offset;
      let y = year;
      while (m <= 0) {
        m += 12;
        y -= 1;
      }
      if (!contextByYear.has(y)) {
        contextByYear.set(y, await this._loadEvaluationContext(y, context.tz));
      }
      const ctxY = contextByYear.get(y);
      const item = this.evaluateEmployeeForMonth({ emp, month: m, year: y, context: ctxY, todayIst, currentYm });
      trend.push({
        month: m,
        year: y,
        periodKey: item.periodKey,
        attendancePercentage: item.attendance.attendancePercentage,
        taskCompletionPercentage: item.tasks.taskCompletionPercentage,
        overallScore: item.overall.overallScore,
        performanceCategory: item.overall.performanceCategory,
      });
    }

    return { report, trend };
  }

  async getAdminMonthlyPerformance({ month: rawMonth, year: rawYear, department, employeeId, category } = {}) {
    const base = this.normalizeMonthYear(rawMonth, rawYear);
    const context = await this._loadEvaluationContext(base.year);
    const { month, year, todayIst, currentYm } = this.normalizeMonthYear(rawMonth, rawYear, context.tz);

    const allReports = context.users.map((emp) =>
      this.evaluateEmployeeForMonth({ emp, month, year, context, todayIst, currentYm })
    );

    const filtered = allReports.filter((r) => {
      if (department && department !== 'All' && (r.department || '').toLowerCase() !== String(department).toLowerCase()) {
        return false;
      }
      if (employeeId && employeeId !== 'All' && String(r.employeeId) !== String(employeeId)) {
        return false;
      }
      if (category && category !== 'All' && (r.overall.performanceCategory || '').toLowerCase() !== String(category).toLowerCase()) {
        return false;
      }
      return true;
    });

    const attVals = filtered.map((r) => r.attendance.attendancePercentage).filter((v) => v !== null);
    const taskVals = filtered.map((r) => r.tasks.taskCompletionPercentage).filter((v) => v !== null);
    const scoreVals = filtered.map((r) => r.overall.overallScore).filter((v) => v !== null);

    const avg = (arr) => (arr.length > 0 ? round2(arr.reduce((s, x) => s + x, 0) / arr.length) : null);

    return {
      month,
      year,
      periodKey: toYm(year, month),
      timezone: context.tz,
      holidays: context.holidays,
      summary: {
        totalEmployees: filtered.length,
        averageAttendancePercentage: avg(attVals),
        averageTaskCompletionPercentage: avg(taskVals),
        averageOverallScore: avg(scoreVals),
        excellentCount: filtered.filter((r) => r.overall.performanceCategory === 'Excellent').length,
        goodCount: filtered.filter((r) => r.overall.performanceCategory === 'Good').length,
        averageCount: filtered.filter((r) => r.overall.performanceCategory === 'Average').length,
        needsImprovementCount: filtered.filter((r) => r.overall.performanceCategory === 'Needs Improvement').length,
        noDataCount: filtered.filter((r) => r.overall.performanceCategory === 'No Data').length,
      },
      employees: filtered,
    };
  }
}

module.exports = new PerformanceService();
