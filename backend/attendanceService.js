/**
 * AIMV Tech GPS + Rotating QR Attendance Verification Service
 *
 * Security & Privacy Rules:
 * 1. Office coordinates (`office_locations`) are restricted to Admin + server-side distance calculation.
 *    Employees never receive raw office latitude/longitude.
 * 2. Employee coordinates sent during Check In / Check Out are processed strictly in memory to compute
 *    the Haversine distance from the active office, and IMMEDIATELY discarded.
 * 3. `attendance_verifications` and `attendance-evidence` NEVER store raw employee latitude/longitude.
 * 4. QR tokens are cryptographic, short-lived (default 90s), and single-use (SHA-256 hash stored).
 */

const crypto = require('crypto');
const QRCode = require('qrcode');
const supabaseClientManager = require('./supabaseClient');
const supabaseStorageService = require('./supabaseStorageService');
const {
  getActiveOfficeLocation,
  saveActiveOfficeLocation,
  updateActiveOfficeRadius,
  getEmployeeAttendanceForDate,
  getAllAttendanceRecords,
  getAttendanceRecordById,
  upsertAttendanceRecord,
  correctAttendanceRecord,
  getAttendanceSettingsExcel,
  saveAttendanceSettingsExcel,
  addAttendanceVerification,
  getAttendanceVerifications,
  createQrTokenRecord,
  findQrTokenByHash,
  markQrTokenUsed,
  getActivePermanentOfficeQr,
  getLatestPermanentOfficeQr,
  deactivatePermanentOfficeQrs,
  createPermanentOfficeQrRecord,
  updatePermanentOfficeQrOfficeId,
  findPermanentOfficeQrByHash,
  getAllUsers,
  getDocumentAuditLogs,
  formatEmployeeDisplayCode,
} = require('./excelservice');

const DEFAULT_ALLOWED_RADIUS_METERS = parseInt(process.env.ATTENDANCE_DEFAULT_RADIUS_METERS || '100', 10);
const MAX_ADMIN_REGISTRATION_ACCURACY_METERS = parseInt(process.env.ATTENDANCE_ADMIN_MAX_ACCURACY_METERS || '150', 10);
const MAX_EMPLOYEE_GPS_ACCURACY_METERS = parseInt(process.env.ATTENDANCE_MAX_ACCURACY_METERS || '150', 10);

const inFlightEmployeeScans = new Set();

const DEFAULT_OFFICE_TIMINGS = {
  id: 'default',
  officeStartTime: '10:00',
  officeEndTime: '19:00',
  timezone: 'Asia/Kolkata',
  lateGracePeriodMinutes: 0,
  earlyDepartureGracePeriodMinutes: 0,
};

class AttendanceService {
  /**
   * Spherical Earth Haversine distance in metres (rounded to 2 decimals).
   */
  calculateDistanceMeters(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371000; // Earth mean radius in metres
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c * 100) / 100;
  }

  getThresholds() {
    return {
      defaultAllowedRadiusMeters: DEFAULT_ALLOWED_RADIUS_METERS,
      maxAdminRegistrationAccuracyMeters: MAX_ADMIN_REGISTRATION_ACCURACY_METERS,
      maxEmployeeGpsAccuracyMeters: MAX_EMPLOYEE_GPS_ACCURACY_METERS,
    };
  }

  formatTime12Hour(hhmm = '10:00') {
    const [hStr, mStr] = String(hhmm || '10:00').split(':');
    const h = parseInt(hStr, 10);
    const m = parseInt(mStr, 10) || 0;
    if (!Number.isFinite(h)) return hhmm;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
  }

  parseHHmmToMinutes(hhmm) {
    const match = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const hour = parseInt(match[1], 10);
    const minute = parseInt(match[2], 10);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return hour * 60 + minute;
  }

  getLocalPartsInTimezone(isoTimestamp, timeZone = 'Asia/Kolkata') {
    const dateObj = new Date(isoTimestamp);
    if (Number.isNaN(dateObj.getTime())) return null;
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = {};
    for (const p of fmt.formatToParts(dateObj)) {
      if (p.type !== 'literal') parts[p.type] = p.value;
    }
    const hour = parseInt(parts.hour, 10) % 24;
    const minute = parseInt(parts.minute, 10);
    const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
    return {
      dateStr,
      hour,
      minute,
      totalMinutes: hour * 60 + minute,
      formattedTime: this.formatTime12Hour(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`),
    };
  }

  isCheckoutTimeCrossed(attendanceDate, settings = DEFAULT_OFFICE_TIMINGS) {
    const tz = settings?.timezone || 'Asia/Kolkata';
    const localNow = this.getLocalPartsInTimezone(new Date().toISOString(), tz);
    const recDate = String(attendanceDate || '').trim();
    if (!recDate || !localNow) return false;
    if (localNow.dateStr > recDate) return true;
    if (localNow.dateStr < recDate) return false;
    const endMin = this.parseHHmmToMinutes(settings?.officeEndTime || '19:00');
    if (endMin === null) return false;
    return localNow.totalMinutes > endMin;
  }

  /**
   * Evaluates Arrival Status (On Time / Late), Departure Status (On Time / Early),
   * and total working duration against configured office timings & timezone.
   */
  evaluateTimingsForTimestamps({ checkInAt = null, checkOutAt = null, settings = DEFAULT_OFFICE_TIMINGS }) {
    const tz = settings?.timezone || 'Asia/Kolkata';
    const startMin = this.parseHHmmToMinutes(settings?.officeStartTime || '10:00') ?? 600;
    const endMin = this.parseHHmmToMinutes(settings?.officeEndTime || '19:00') ?? 1140;
    const lateGrace = Math.max(0, parseInt(settings?.lateGracePeriodMinutes, 10) || 0);
    const earlyGrace = Math.max(0, parseInt(settings?.earlyDepartureGracePeriodMinutes, 10) || 0);

    let arrivalStatus = '';
    if (checkInAt) {
      const inParts = this.getLocalPartsInTimezone(checkInAt, tz);
      if (inParts) {
        arrivalStatus = inParts.totalMinutes <= startMin + lateGrace ? 'On Time' : 'Late';
      }
    }

    let departureStatus = '';
    if (checkOutAt) {
      const outParts = this.getLocalPartsInTimezone(checkOutAt, tz);
      if (outParts) {
        departureStatus = outParts.totalMinutes >= endMin - earlyGrace ? 'On Time' : 'Early';
      }
    }

    let workingDurationMinutes = null;
    let workingDurationLabel = '';
    if (checkInAt && checkOutAt) {
      const inMs = new Date(checkInAt).getTime();
      const outMs = new Date(checkOutAt).getTime();
      if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs >= inMs) {
        workingDurationMinutes = Math.round((outMs - inMs) / 60000);
        const hrs = Math.floor(workingDurationMinutes / 60);
        const mins = workingDurationMinutes % 60;
        workingDurationLabel = `${hrs}h ${mins}m`;
      }
    }

    return {
      arrivalStatus,
      departureStatus,
      workingDurationMinutes,
      workingDurationLabel,
    };
  }

  async getAttendanceSettings() {
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        const { data, error } = await client
          .from('attendance_settings')
          .select('*')
          .eq('id', 'default')
          .limit(1);

        if (!error && Array.isArray(data) && data.length > 0) {
          const r = data[0];
          const s = {
            id: r.id,
            officeStartTime: r.office_start_time || '10:00',
            officeEndTime: r.office_end_time || '19:00',
            timezone: r.timezone || 'Asia/Kolkata',
            lateGracePeriodMinutes: parseInt(r.late_grace_period_minutes, 10) || 0,
            earlyDepartureGracePeriodMinutes: parseInt(r.early_departure_grace_period_minutes, 10) || 0,
            updatedBy: r.updated_by || 'Admin',
            updatedAt: r.updated_at || new Date().toISOString(),
          };
          return {
            ...s,
            officeStartDisplay: this.formatTime12Hour(s.officeStartTime),
            officeEndDisplay: this.formatTime12Hour(s.officeEndTime),
          };
        }
      } catch (_) {}
    }

    const excelSettings = await getAttendanceSettingsExcel();
    return {
      ...excelSettings,
      officeStartDisplay: this.formatTime12Hour(excelSettings.officeStartTime),
      officeEndDisplay: this.formatTime12Hour(excelSettings.officeEndTime),
    };
  }

  async updateAttendanceSettings({
    officeStartTime,
    officeEndTime,
    timezone = 'Asia/Kolkata',
    lateGracePeriodMinutes = 0,
    earlyDepartureGracePeriodMinutes = 0,
    updatedBy = 'Admin',
  }) {
    const startMin = this.parseHHmmToMinutes(officeStartTime);
    const endMin = this.parseHHmmToMinutes(officeEndTime);
    if (startMin === null) throw new Error('Office Start Time must be a valid 24h HH:mm value (e.g. 10:00).');
    if (endMin === null) throw new Error('Office End Time must be a valid 24h HH:mm value (e.g. 19:00).');
    if (endMin <= startMin) throw new Error('Office End Time must be later than Office Start Time.');

    const cleanTz = String(timezone || 'Asia/Kolkata').trim();
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: cleanTz });
    } catch {
      throw new Error(`Invalid timezone identifier: ${cleanTz}`);
    }

    const lateGrace = parseInt(lateGracePeriodMinutes, 10);
    const earlyGrace = parseInt(earlyDepartureGracePeriodMinutes, 10);
    if (!Number.isFinite(lateGrace) || lateGrace < 0 || lateGrace > 240) {
      throw new Error('Late Arrival Grace Period must be between 0 and 240 minutes.');
    }
    if (!Number.isFinite(earlyGrace) || earlyGrace < 0 || earlyGrace > 240) {
      throw new Error('Early Departure Grace Period must be between 0 and 240 minutes.');
    }

    const saved = await saveAttendanceSettingsExcel({
      officeStartTime: `${String(Math.floor(startMin / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`,
      officeEndTime: `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`,
      timezone: cleanTz,
      lateGracePeriodMinutes: lateGrace,
      earlyDepartureGracePeriodMinutes: earlyGrace,
      updatedBy: updatedBy || 'Admin',
    });

    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        await client.from('attendance_settings').upsert({
          id: 'default',
          office_start_time: saved.officeStartTime,
          office_end_time: saved.officeEndTime,
          timezone: saved.timezone,
          late_grace_period_minutes: saved.lateGracePeriodMinutes,
          early_departure_grace_period_minutes: saved.earlyDepartureGracePeriodMinutes,
          updated_by: saved.updatedBy,
          updated_at: saved.updatedAt,
        });
      } catch (_) {}
    }

    return {
      ...saved,
      officeStartDisplay: this.formatTime12Hour(saved.officeStartTime),
      officeEndDisplay: this.formatTime12Hour(saved.officeEndTime),
    };
  }

  /**
   * Retrieves active office location (Supabase primary if table exists, otherwise Excel fallback).
   */
  async getActiveOffice() {
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        const { data, error } = await client
          .from('office_locations')
          .select('*')
          .eq('is_active', true)
          .order('updated_at', { ascending: false })
          .limit(1);

        if (!error && Array.isArray(data) && data.length > 0) {
          const row = data[0];
          return {
            id: row.id,
            officeName: row.office_name,
            latitude: Number(row.latitude),
            longitude: Number(row.longitude),
            registrationAccuracyMeters: Number(row.registration_accuracy_meters || 0),
            allowedRadiusMeters: parseInt(row.allowed_radius_meters, 10) || 100,
            isActive: Boolean(row.is_active),
            registeredBy: row.registered_by,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          };
        }
      } catch (_) {}
    }

    return await getActiveOfficeLocation();
  }

  /**
   * Registers or replaces the single active office location captured from Admin device GPS.
   */
  async registerOfficeLocation({
    officeName = 'AIMV Tech HQ',
    latitude,
    longitude,
    accuracyMeters,
    allowedRadiusMeters = DEFAULT_ALLOWED_RADIUS_METERS,
    registeredBy = 'Admin',
  }) {
    const lat = Number(latitude);
    const lon = Number(longitude);
    const acc = Number(accuracyMeters);
    const radius = parseInt(allowedRadiusMeters, 10) || DEFAULT_ALLOWED_RADIUS_METERS;

    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new Error('Captured office latitude is invalid.');
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      throw new Error('Captured office longitude is invalid.');
    }
    if (!Number.isFinite(acc) || acc < 0) {
      throw new Error('GPS accuracy measurement in metres is required.');
    }
    if (acc > MAX_ADMIN_REGISTRATION_ACCURACY_METERS) {
      throw new Error(
        `Captured GPS accuracy (${Math.round(acc)}m) exceeds the maximum allowed registration threshold (${MAX_ADMIN_REGISTRATION_ACCURACY_METERS}m). Desktops/laptops without GPS hardware sometimes report coarse Wi-Fi/IP locations. Please retry or use a GPS-enabled mobile device at your office.`
      );
    }
    if (radius < 10 || radius > 5000) {
      throw new Error('Permitted attendance radius must be between 10 and 5000 metres.');
    }

    // Save locally in Excel
    const excelSaved = await saveActiveOfficeLocation({
      officeName,
      latitude: lat,
      longitude: lon,
      registrationAccuracyMeters: acc,
      allowedRadiusMeters: radius,
      registeredBy,
    });

    let activeOffice = excelSaved;

    // Sync to Supabase office_locations if available (deactivate previous rows first)
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        await client.from('office_locations').update({ is_active: false }).eq('is_active', true);
        const { data: inserted, error } = await client
          .from('office_locations')
          .insert({
            id: excelSaved.id,
            office_name: excelSaved.officeName,
            latitude: excelSaved.latitude,
            longitude: excelSaved.longitude,
            registration_accuracy_meters: excelSaved.registrationAccuracyMeters,
            allowed_radius_meters: excelSaved.allowedRadiusMeters,
            is_active: true,
            registered_by: excelSaved.registeredBy,
            created_at: excelSaved.createdAt,
            updated_at: excelSaved.updatedAt,
          })
          .select()
          .single();

        if (!error && inserted) {
          activeOffice = {
            id: inserted.id,
            officeName: inserted.office_name,
            latitude: Number(inserted.latitude),
            longitude: Number(inserted.longitude),
            registrationAccuracyMeters: Number(inserted.registration_accuracy_meters),
            allowedRadiusMeters: inserted.allowed_radius_meters,
            isActive: inserted.is_active,
            registeredBy: inserted.registered_by,
            createdAt: inserted.created_at,
            updatedAt: inserted.updated_at,
          };
        }
      } catch (_) {}
    }

    // Ensure initial Permanent Office QR exists once during initial setup
    const existingAnyQr = await getLatestPermanentOfficeQr();
    if (!existingAnyQr) {
      await this.createOrReplacePermanentOfficeQr({
        createdBy: registeredBy,
        qrLabel: `${activeOffice.officeName} – Entrance QR`,
        officeOverride: activeOffice,
      }).catch(() => null);
    } else if (existingAnyQr.isActive && String(existingAnyQr.officeId) !== String(activeOffice.id)) {
      // Keep the printed entrance permanent QR valid in-place when Admin updates office coordinates at same location
      await updatePermanentOfficeQrOfficeId(
        existingAnyQr.id,
        activeOffice.id,
        `${activeOffice.officeName} – Entrance QR`
      ).catch(() => null);
      if (client) {
        try {
          await client.from('office_qr_codes').update({ office_id: activeOffice.id }).eq('is_active', true);
        } catch (_) {}
      }
    }

    return activeOffice;
  }

  /**
   * Updates only the permitted attendance radius on the currently active office.
   */
  async updateOfficeRadius(allowedRadiusMeters) {
    const radius = parseInt(allowedRadiusMeters, 10);
    if (!Number.isFinite(radius) || radius < 10 || radius > 5000) {
      throw new Error('Permitted attendance radius must be between 10 and 5000 metres.');
    }

    const active = await this.getActiveOffice();
    if (!active) {
      throw new Error('No active office location is registered yet. Please capture an office location first.');
    }

    await updateActiveOfficeRadius(radius);

    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        await client
          .from('office_locations')
          .update({ allowed_radius_meters: radius, updated_at: new Date().toISOString() })
          .eq('id', active.id);
      } catch (_) {}
    }

    return await this.getActiveOffice();
  }

  /**
   * Backfills existing active Office Location & Permanent Office QR from local Excel
   * into Supabase (preserving the exact existing QR record — never creates a second QR).
   */
  async syncExistingOfficeAndQrToSupabase() {
    const client = supabaseClientManager.getClient();
    if (!client) return;

    try {
      const excelOffice = await getActiveOfficeLocation();
      if (excelOffice) {
        const { data: supaOffice, error: offErr } = await client
          .from('office_locations')
          .select('id')
          .eq('is_active', true)
          .limit(1);

        if (!offErr && (!Array.isArray(supaOffice) || supaOffice.length === 0)) {
          await client.from('office_locations').upsert({
            id: excelOffice.id,
            office_name: excelOffice.officeName,
            latitude: excelOffice.latitude,
            longitude: excelOffice.longitude,
            registration_accuracy_meters: excelOffice.registrationAccuracyMeters || 0,
            allowed_radius_meters: excelOffice.allowedRadiusMeters || 100,
            is_active: true,
            registered_by: excelOffice.registeredBy || 'Admin',
            created_at: excelOffice.createdAt || new Date().toISOString(),
            updated_at: excelOffice.updatedAt || new Date().toISOString(),
          }, { onConflict: 'id' });
        }
      }

      const excelQr = await getLatestPermanentOfficeQr();
      if (excelQr && excelOffice) {
        const { data: supaQr, error: qrErr } = await client
          .from('office_qr_codes')
          .select('id')
          .order('created_at', { ascending: false })
          .limit(1);

        if (!qrErr && (!Array.isArray(supaQr) || supaQr.length === 0)) {
          await client.from('office_qr_codes').upsert({
            id: excelQr.id,
            office_id: excelQr.officeId || excelOffice.id,
            qr_label: excelQr.qrLabel,
            token_hash: excelQr.tokenHash,
            qr_token: excelQr.qrToken,
            is_active: Boolean(excelQr.isActive),
            created_by: excelQr.createdBy || 'Admin',
            created_at: excelQr.createdAt || new Date().toISOString(),
            deactivated_at: excelQr.deactivatedAt || null,
          }, { onConflict: 'id' });
        }
      }
    } catch (_) {}
  }

  /**
   * Public non-secret Permanent Office QR metadata for Employee Portal.
   * NEVER exposes qrToken, tokenHash, or signing credentials to employees.
   */
  async getEmployeePublicQrInfo({ activeOffice = null } = {}) {
    await this.syncExistingOfficeAndQrToSupabase().catch(() => null);
    const office = activeOffice || (await this.getActiveOffice());
    if (!office) {
      return {
        qrConfigured: false,
        qrCodeId: null,
        qrLabel: null,
        isActive: false,
        officeId: null,
        officeName: null,
        createdAt: null,
      };
    }

    let qrRec = null;
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        const { data, error } = await client
          .from('office_qr_codes')
          .select('id, office_id, qr_label, is_active, created_at')
          .order('created_at', { ascending: false })
          .limit(1);
        if (!error && Array.isArray(data) && data.length > 0) {
          const r = data[0];
          qrRec = {
            id: r.id,
            officeId: r.office_id,
            qrLabel: r.qr_label,
            isActive: Boolean(r.is_active),
            createdAt: r.created_at,
          };
        }
      } catch (_) {}
    }

    if (!qrRec) {
      const localQr = await getLatestPermanentOfficeQr();
      if (localQr) {
        qrRec = {
          id: localQr.id,
          officeId: localQr.officeId,
          qrLabel: localQr.qrLabel,
          isActive: Boolean(localQr.isActive),
          createdAt: localQr.createdAt,
        };
      }
    }

    if (!qrRec) {
      return {
        qrConfigured: false,
        qrCodeId: null,
        qrLabel: null,
        isActive: false,
        officeId: office.id,
        officeName: office.officeName,
        createdAt: null,
      };
    }

    return {
      qrConfigured: true,
      qrCodeId: qrRec.id,
      qrLabel: qrRec.qrLabel,
      isActive: Boolean(qrRec.isActive),
      officeId: qrRec.officeId,
      officeName: office.officeName,
      createdAt: qrRec.createdAt,
    };
  }

  /**
   * Public policy for Employee UI (explicitly omits office latitude/longitude & QR secrets!).
   */
  async getEmployeePolicy() {
    await this.syncExistingOfficeAndQrToSupabase().catch(() => null);
    const [active, timings] = await Promise.all([
      this.getActiveOffice(),
      this.getAttendanceSettings(),
    ]);

    const officeQr = await this.getEmployeePublicQrInfo({ activeOffice: active });

    if (!active) {
      return {
        officeConfigured: false,
        officeName: null,
        allowedRadiusMeters: DEFAULT_ALLOWED_RADIUS_METERS,
        maxGpsAccuracyMeters: MAX_EMPLOYEE_GPS_ACCURACY_METERS,
        timings,
        officeQr,
      };
    }

    return {
      officeConfigured: true,
      officeName: active.officeName,
      allowedRadiusMeters: active.allowedRadiusMeters,
      maxGpsAccuracyMeters: MAX_EMPLOYEE_GPS_ACCURACY_METERS,
      timings,
      officeQr,
    };
  }

  /**
   * Builds a QR PNG data URL for the permanent office QR token (never includes employee credentials).
   */
  async _buildQrImageDataUrl(rawToken) {
    return QRCode.toDataURL(rawToken, {
      width: 320,
      margin: 2,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    });
  }

  /**
   * Retrieves the single Permanent Office QR code for Admin display/download/print.
   * Auto-creates once during initial setup if an active office exists and no permanent QR was ever created.
   */
  async getPermanentOfficeQr({ requestedBy = 'Admin' } = {}) {
    await this.syncExistingOfficeAndQrToSupabase().catch(() => null);
    const activeOffice = await this.getActiveOffice();
    if (!activeOffice) {
      return { officeConfigured: false, qrCode: null };
    }

    let qrRec = null;
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        const { data, error } = await client
          .from('office_qr_codes')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(1);
        if (!error && Array.isArray(data) && data.length > 0) {
          const r = data[0];
          qrRec = {
            id: r.id,
            officeId: r.office_id,
            qrLabel: r.qr_label,
            tokenHash: r.token_hash,
            qrToken: r.qr_token,
            isActive: Boolean(r.is_active),
            createdBy: r.created_by,
            createdAt: r.created_at,
            deactivatedAt: r.deactivated_at || null,
          };
        }
      } catch (_) {}
    }

    if (!qrRec) {
      qrRec = await getLatestPermanentOfficeQr();
    }

    // Generate once during initial setup if never created before
    if (!qrRec) {
      const created = await this.createOrReplacePermanentOfficeQr({
        createdBy: requestedBy,
        qrLabel: `${activeOffice.officeName} – Entrance QR`,
        officeOverride: activeOffice,
      });
      return { officeConfigured: true, qrCode: created };
    }

    const qrImageDataUrl = await this._buildQrImageDataUrl(qrRec.qrToken);
    return {
      officeConfigured: true,
      qrCode: {
        id: qrRec.id,
        officeId: qrRec.officeId,
        officeName: activeOffice.officeName,
        allowedRadiusMeters: activeOffice.allowedRadiusMeters,
        qrLabel: qrRec.qrLabel,
        qrToken: qrRec.qrToken,
        qrImageDataUrl,
        isActive: qrRec.isActive,
        createdBy: qrRec.createdBy,
        createdAt: qrRec.createdAt,
        deactivatedAt: qrRec.deactivatedAt,
      },
    };
  }

  /**
   * Authorized Admin creates or replaces the single Permanent Office QR Code.
   * Marks any previously active office QR as inactive immediately.
   */
  async createOrReplacePermanentOfficeQr({ createdBy = 'Admin', qrLabel = '', officeOverride = null } = {}) {
    const activeOffice = officeOverride || (await this.getActiveOffice());
    if (!activeOffice) {
      throw new Error('Please capture and save the Office Location before creating the Permanent Office QR Code.');
    }

    const qrId = `OFFQR-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const rawToken = `AIMV-OFFICE-${qrId}-${crypto.randomBytes(16).toString('hex')}`;
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const cleanLabel = String(qrLabel || `${activeOffice.officeName} – Entrance QR`).trim();

    const saved = await createPermanentOfficeQrRecord({
      id: qrId,
      officeId: activeOffice.id,
      qrLabel: cleanLabel,
      tokenHash,
      qrToken: rawToken,
      createdBy,
    });

    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        await client
          .from('office_qr_codes')
          .update({ is_active: false, deactivated_at: new Date().toISOString() })
          .eq('is_active', true);
        await client.from('office_qr_codes').insert({
          id: saved.id,
          office_id: saved.officeId,
          qr_label: saved.qrLabel,
          token_hash: saved.tokenHash,
          qr_token: saved.qrToken,
          is_active: true,
          created_by: saved.createdBy,
          created_at: saved.createdAt,
        });
      } catch (_) {}
    }

    const qrImageDataUrl = await this._buildQrImageDataUrl(saved.qrToken);
    return {
      id: saved.id,
      officeId: saved.officeId,
      officeName: activeOffice.officeName,
      allowedRadiusMeters: activeOffice.allowedRadiusMeters,
      qrLabel: saved.qrLabel,
      qrToken: saved.qrToken,
      qrImageDataUrl,
      isActive: true,
      createdBy: saved.createdBy,
      createdAt: saved.createdAt,
      deactivatedAt: null,
    };
  }

  /**
   * Deactivates the active Permanent Office QR Code (employees scanning it will be rejected).
   */
  async deactivatePermanentOfficeQr() {
    await deactivatePermanentOfficeQrs();
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        await client
          .from('office_qr_codes')
          .update({ is_active: false, deactivated_at: new Date().toISOString() })
          .eq('is_active', true);
      } catch (_) {}
    }
    return await this.getPermanentOfficeQr();
  }

  /**
   * Validates scanned Permanent Office QR token against active office_qr_codes (no expiration across days).
   */
  async _validatePermanentQrToken(rawQrToken, activeOfficeId) {
    if (!rawQrToken || !String(rawQrToken).trim()) {
      return { valid: false, reason: 'Please scan the official Office QR Code.' };
    }
    const cleanToken = String(rawQrToken).trim();
    const tokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');

    let qrRec = null;
    const client = supabaseClientManager.getClient();
    if (client) {
      try {
        const { data, error } = await client
          .from('office_qr_codes')
          .select('*')
          .eq('token_hash', tokenHash)
          .limit(1);
        if (!error && Array.isArray(data) && data.length > 0) {
          const r = data[0];
          qrRec = {
            id: r.id,
            officeId: r.office_id,
            isActive: Boolean(r.is_active),
          };
        }
      } catch (_) {}
    }

    if (!qrRec) {
      qrRec = await findPermanentOfficeQrByHash(tokenHash);
    }

    if (!qrRec) {
      return { valid: false, reason: 'Invalid or unrecognized QR code. Please scan the official AIMV Tech entrance QR code.' };
    }
    if (!qrRec.isActive) {
      return { valid: false, reason: 'This office QR code has been deactivated by Administrator.' };
    }
    if (activeOfficeId && String(qrRec.officeId) !== String(activeOfficeId)) {
      return { valid: false, reason: 'This QR code does not belong to the active registered office location.' };
    }

    return { valid: true, qrId: qrRec.id, tokenHash };
  }

  /**
   * Combined Permanent Office QR + GPS Attendance Verification.
   * Accepts an explicit employee requestedAction ('CHECK_IN' | 'CHECK_OUT') or determines it from workday state
   * under per-employee mutex. Processes raw employee coordinates ONLY in memory and discards immediately.
   */
  async verifyAndRecordAttendance({
    user,
    latitude,
    longitude,
    accuracyMeters,
    qrToken,
    requestedAction = '',
  }) {
    if (!user || !user.id) {
      const err = new Error('Employee authentication required.');
      err.statusCode = 401;
      throw err;
    }

    const empId = String(user.id);
    if (inFlightEmployeeScans.has(empId)) {
      const err = new Error('An attendance scan is already in progress. Please wait a moment.');
      err.statusCode = 409;
      throw err;
    }

    inFlightEmployeeScans.add(empId);
    try {
      const settings = await this.getAttendanceSettings();
      const nowIso = new Date().toISOString();
      const localNow = this.getLocalPartsInTimezone(nowIso, settings.timezone || 'Asia/Kolkata');
      const todayStr = localNow ? localNow.dateStr : nowIso.split('T')[0];

      // 1. Validate requested CHECK_IN vs CHECK_OUT against backend workday record
      const rawAction = String(requestedAction || '')
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, '_');
      if (rawAction && rawAction !== 'CHECK_IN' && rawAction !== 'CHECK_OUT') {
        const err = new Error('Invalid attendance action. Please select either Check In or Check Out.');
        err.statusCode = 400;
        throw err;
      }

      const todayRecord = await getEmployeeAttendanceForDate(empId, todayStr);
      let determinedEvent = 'CHECK_IN';

      if (rawAction === 'CHECK_IN') {
        if (todayRecord && todayRecord.checkInAt && !todayRecord.checkOutAt) {
          const err = new Error('You have already checked in today. Please choose Check Out instead.');
          err.statusCode = 409;
          throw err;
        }
        if (todayRecord && todayRecord.checkInAt && todayRecord.checkOutAt) {
          const err = new Error('Attendance already completed for today (Check-In and Check-Out already recorded).');
          err.statusCode = 409;
          throw err;
        }
        determinedEvent = 'CHECK_IN';
      } else if (rawAction === 'CHECK_OUT') {
        if (!todayRecord || !todayRecord.checkInAt) {
          const err = new Error('You must Check In first before recording a Check Out.');
          err.statusCode = 400;
          throw err;
        }
        if (todayRecord.checkOutAt) {
          const err = new Error('You have already checked out for today.');
          err.statusCode = 409;
          throw err;
        }
        determinedEvent = 'CHECK_OUT';
      } else {
        if (todayRecord && todayRecord.checkInAt && !todayRecord.checkOutAt) {
          determinedEvent = 'CHECK_OUT';
        } else if (todayRecord && todayRecord.checkInAt && todayRecord.checkOutAt) {
          const err = new Error('Attendance already completed for today (Check-In and Check-Out already recorded).');
          err.statusCode = 409;
          throw err;
        }
      }

      // 2. Retrieve Active Office Location
      const office = await this.getActiveOffice();
      if (!office) {
        const err = new Error('No active office location is registered yet. Please contact Admin.');
        err.statusCode = 400;
        throw err;
      }

      // 3. Validate GPS coordinates in memory + accuracy + Haversine distance
      const empLat = Number(latitude);
      const empLon = Number(longitude);
      const empAcc = Number(accuracyMeters);

      let gpsVerified = false;
      let distanceMeters = null;
      let gpsFailureReason = '';

      if (!Number.isFinite(empLat) || empLat < -90 || empLat > 90 || !Number.isFinite(empLon) || empLon < -180 || empLon > 180) {
        gpsFailureReason = 'Valid GPS coordinates are required from your device.';
      } else if (!Number.isFinite(empAcc) || empAcc < 0) {
        gpsFailureReason = 'GPS accuracy information is missing.';
      } else {
        // Calculate distance in memory, then NEVER reference empLat/empLon again
        distanceMeters = this.calculateDistanceMeters(empLat, empLon, office.latitude, office.longitude);

        if (empAcc > MAX_EMPLOYEE_GPS_ACCURACY_METERS) {
          gpsFailureReason = `GPS accuracy (${Math.round(empAcc)}m) is too coarse (limit: ${MAX_EMPLOYEE_GPS_ACCURACY_METERS}m). Move near a window or enable High Accuracy GPS.`;
        } else if (distanceMeters > office.allowedRadiusMeters) {
          gpsFailureReason = `Outside permitted office radius (${Math.round(distanceMeters)}m from ${office.officeName}; max allowed is ${office.allowedRadiusMeters}m).`;
        } else {
          gpsVerified = true;
        }
      }

      // 4. Validate Permanent Office QR Code (reusable daily, must be active)
      const qrCheck = await this._validatePermanentQrToken(qrToken, office.id);
      const qrVerified = qrCheck.valid;
      const qrFailureReason = qrVerified ? '' : qrCheck.reason;

      const allPassed = gpsVerified && qrVerified;
      const combinedFailureReason = [gpsFailureReason, qrFailureReason].filter(Boolean).join(' | ');

      let savedAttendance = null;
      let timingEval = null;
      if (allPassed) {
        // Compute Late Arrival / Early Departure & working duration in configured timezone (Asia/Kolkata)
        const effectiveCheckIn = determinedEvent === 'CHECK_IN' ? nowIso : todayRecord?.checkInAt || null;
        const effectiveCheckOut = determinedEvent === 'CHECK_OUT' ? nowIso : todayRecord?.checkOutAt || null;
        timingEval = this.evaluateTimingsForTimestamps({
          checkInAt: effectiveCheckIn,
          checkOutAt: effectiveCheckOut,
          settings,
        });

        // Record attendance timestamp, verified distance & automatic timing classification
        savedAttendance = await upsertAttendanceRecord({
          employeeId: empId,
          employeeName: user.name,
          employeeEmail: user.email,
          department: user.department || 'IT',
          attendanceDate: todayStr,
          eventType: determinedEvent,
          timestamp: nowIso,
          distanceMeters,
          arrivalStatus: timingEval.arrivalStatus || todayRecord?.arrivalStatus || '',
          departureStatus: timingEval.departureStatus || todayRecord?.departureStatus || '',
          workingDurationMinutes: timingEval.workingDurationMinutes,
          workingDurationLabel: timingEval.workingDurationLabel,
        });

        const client = supabaseClientManager.getClient();
        if (client) {
          try {
            await client.from('attendance_records').upsert({
              id: savedAttendance.id,
              employee_id: savedAttendance.employeeId,
              employee_name: savedAttendance.employeeName,
              employee_email: savedAttendance.employeeEmail,
              department: savedAttendance.department,
              attendance_date: savedAttendance.attendanceDate,
              check_in_at: savedAttendance.checkInAt,
              check_out_at: savedAttendance.checkOutAt,
              status: savedAttendance.status,
              check_in_distance_meters: savedAttendance.checkInDistanceMeters,
              check_out_distance_meters: savedAttendance.checkOutDistanceMeters,
              arrival_status: savedAttendance.arrivalStatus || '',
              departure_status: savedAttendance.departureStatus || '',
              working_duration_minutes: savedAttendance.workingDurationMinutes,
              working_duration_label: savedAttendance.workingDurationLabel || '',
              created_at: savedAttendance.createdAt,
              updated_at: savedAttendance.updatedAt,
            });
          } catch (_) {}
        }
      }

      // 5. Persist simplified verification audit row (NO raw employee coordinates!)
      const verificationRow = await addAttendanceVerification({
        attendanceId: savedAttendance ? savedAttendance.id : todayRecord?.id || null,
        employeeId: empId,
        eventType: determinedEvent,
        gpsVerified,
        gpsAccuracyMeters: Number.isFinite(empAcc) ? Math.round(empAcc * 100) / 100 : 0,
        distanceFromOfficeMeters: distanceMeters,
        qrVerified,
        verificationStatus: allPassed ? 'VERIFIED' : 'REJECTED',
        failureReason: combinedFailureReason,
        verifiedAt: nowIso,
      });

      const client = supabaseClientManager.getClient();
      if (client) {
        try {
          await client.from('attendance_verifications').insert({
            id: verificationRow.id,
            attendance_id: verificationRow.attendanceId,
            employee_id: verificationRow.employeeId,
            event_type: verificationRow.eventType,
            gps_verified: verificationRow.gpsVerified,
            gps_accuracy_meters: verificationRow.gpsAccuracyMeters,
            distance_from_office_meters: verificationRow.distanceFromOfficeMeters,
            qr_verified: verificationRow.qrVerified,
            verification_status: verificationRow.verificationStatus,
            failure_reason: verificationRow.failureReason,
            verified_at: verificationRow.verifiedAt,
          });
        } catch (_) {}
      }

      await supabaseStorageService.saveAttendanceVerificationEvidence(verificationRow).catch(() => null);

      if (!allPassed) {
        const err = new Error(combinedFailureReason || 'Attendance verification failed.');
        err.statusCode = 403;
        err.verification = verificationRow;
        throw err;
      }

      const displayTime = localNow ? localNow.formattedTime : '';
      return {
        success: true,
        eventType: determinedEvent,
        message:
          determinedEvent === 'CHECK_IN'
            ? `Check-In successful at ${displayTime} (${timingEval.arrivalStatus || 'Verified'}) • ${Math.round(distanceMeters)}m from ${office.officeName}.`
            : `Check-Out successful at ${displayTime} (${timingEval.departureStatus || 'Verified'}) • Working duration: ${timingEval.workingDurationLabel || 'Calculated'}.`,
        attendance: savedAttendance,
        verification: verificationRow,
      };
    } finally {
      inFlightEmployeeScans.delete(empId);
    }
  }

  /**
   * Returns enriched verification audit trail & daily attendance summary for Admin.
   */
  async getAdminVerificationOverview() {
    const [records, verifications, users] = await Promise.all([
      getAllAttendanceRecords(),
      getAttendanceVerifications({ limit: 150 }),
      getAllUsers(),
    ]);

    const userMap = new Map(users.map((u) => [String(u.id), u]));

    const enrichedVerifications = verifications.map((v) => {
      const emp = userMap.get(String(v.employeeId));
      return {
        ...v,
        employeeCode: formatEmployeeDisplayCode(emp || { id: v.employeeId, employeeCode: '' }),
        employeeName: emp?.name || `Employee #${v.employeeId}`,
        department: emp?.department || 'IT',
      };
    });

    return {
      records,
      verifications: enrichedVerifications,
    };
  }

  /**
   * Enriches an AttendanceRecord dynamically against active timings (ensures backfilled rows & updates always compute cleanly).
   */
  enrichAttendanceRecord(rec, settings, usersMap, verificationsList = []) {
    const emp = usersMap?.get(String(rec.employeeId));
    const computed = this.evaluateTimingsForTimestamps({
      checkInAt: rec.checkInAt,
      checkOutAt: rec.checkOutAt,
      settings,
    });

    const arrivalStatus = rec.arrivalStatus || computed.arrivalStatus || (rec.checkInAt ? 'On Time' : 'Pending');
    const departureStatus = rec.departureStatus || computed.departureStatus || (rec.checkOutAt ? 'On Time' : 'Pending');
    const workingDurationLabel =
      rec.workingDurationLabel ||
      computed.workingDurationLabel ||
      (rec.checkInAt && !rec.checkOutAt ? 'In Progress' : '—');
    const workingDurationMinutes =
      rec.workingDurationMinutes !== null && rec.workingDurationMinutes !== undefined
        ? rec.workingDurationMinutes
        : computed.workingDurationMinutes;

    const checkoutCrossed =
      rec.checkInAt && !rec.checkOutAt
        ? this.isCheckoutTimeCrossed(rec.attendanceDate, settings)
        : false;

    const attendanceStatusLabel = rec.checkOutAt
      ? 'Complete'
      : rec.checkInAt
        ? checkoutCrossed
          ? 'Missing Check-out'
          : 'Checked In'
        : 'Absent';

    const empVerifs = verificationsList.filter(
      (v) =>
        String(v.employeeId) === String(rec.employeeId) &&
        (!v.attendanceId || String(v.attendanceId) === String(rec.id))
    );
    const latestCheckInVerif = empVerifs.find((v) => v.eventType === 'CHECK_IN' && v.verificationStatus === 'VERIFIED');
    const latestCheckOutVerif = empVerifs.find((v) => v.eventType === 'CHECK_OUT' && v.verificationStatus === 'VERIFIED');

    return {
      ...rec,
      employeeCode: formatEmployeeDisplayCode(emp || { id: rec.employeeId, employeeCode: '' }),
      employeeName: rec.employeeName || emp?.name || `Employee #${rec.employeeId}`,
      department: rec.department || emp?.department || 'IT',
      arrivalStatus,
      departureStatus,
      workingDurationMinutes,
      workingDurationLabel,
      attendanceStatusLabel,
      gpsVerified: Boolean(latestCheckInVerif?.gpsVerified || latestCheckOutVerif?.gpsVerified || rec.checkInAt),
      qrVerified: Boolean(latestCheckInVerif?.qrVerified || latestCheckOutVerif?.qrVerified || rec.checkInAt),
    };
  }

  /**
   * Admin manual timestamp correction with automatic Late/Early recalculation.
   */
  async correctAttendanceTimestamp({ recordId, checkInAt, checkOutAt, correctionReason, correctedBy = 'Admin' }) {
    if (!correctionReason || !String(correctionReason).trim()) {
      throw new Error('A correction reason is required for audit compliance.');
    }

    const existing = await getAttendanceRecordById(recordId);
    if (!existing) {
      throw new Error('Attendance record not found.');
    }

    const nextCheckIn = checkInAt !== undefined ? (checkInAt ? new Date(checkInAt).toISOString() : null) : existing.checkInAt;
    const nextCheckOut = checkOutAt !== undefined ? (checkOutAt ? new Date(checkOutAt).toISOString() : null) : existing.checkOutAt;

    if (nextCheckIn && Number.isNaN(new Date(nextCheckIn).getTime())) {
      throw new Error('Invalid Check-In timestamp.');
    }
    if (nextCheckOut && Number.isNaN(new Date(nextCheckOut).getTime())) {
      throw new Error('Invalid Check-Out timestamp.');
    }
    if (nextCheckIn && nextCheckOut && new Date(nextCheckOut).getTime() < new Date(nextCheckIn).getTime()) {
      throw new Error('Check-Out timestamp cannot be earlier than Check-In timestamp.');
    }

    const settings = await this.getAttendanceSettings();
    const timingEval = this.evaluateTimingsForTimestamps({
      checkInAt: nextCheckIn,
      checkOutAt: nextCheckOut,
      settings,
    });

    const nextStatus = nextCheckOut ? 'Checked Out' : nextCheckIn ? 'Checked In' : 'Pending';
    const correctedAt = new Date().toISOString();

    const updated = await correctAttendanceRecord(recordId, {
      checkInAt: nextCheckIn,
      checkOutAt: nextCheckOut,
      arrivalStatus: timingEval.arrivalStatus,
      departureStatus: timingEval.departureStatus,
      workingDurationMinutes: timingEval.workingDurationMinutes,
      workingDurationLabel: timingEval.workingDurationLabel,
      status: nextStatus,
      correctionReason: String(correctionReason).trim(),
      correctedBy,
      correctedAt,
    });

    const client = supabaseClientManager.getClient();
    if (client && updated) {
      try {
        await client
          .from('attendance_records')
          .update({
            check_in_at: updated.checkInAt,
            check_out_at: updated.checkOutAt,
            status: updated.status,
            arrival_status: updated.arrivalStatus,
            departure_status: updated.departureStatus,
            working_duration_minutes: updated.workingDurationMinutes,
            working_duration_label: updated.workingDurationLabel,
            correction_reason: updated.correctionReason,
            corrected_by: updated.correctedBy,
            corrected_at: updated.correctedAt,
            updated_at: correctedAt,
          })
          .eq('id', updated.id);
      } catch (_) {}
    }

    return updated;
  }

  /**
   * Admin Attendance Management Dashboard data with KPIs, filters & timing evaluations.
   */
  async getAdminAttendanceDashboard({ date, employeeId, search, department, arrivalStatus, departureStatus, attendanceStatus } = {}) {
    const [records, users, settings, verifications, allAuditLogs] = await Promise.all([
      getAllAttendanceRecords(),
      getAllUsers(),
      this.getAttendanceSettings(),
      getAttendanceVerifications({ limit: 300 }),
      getDocumentAuditLogs({ limit: 200 }),
    ]);

    const usersMap = new Map(users.map((u) => [String(u.id), u]));
    const enrichedAll = records.map((r) => this.enrichAttendanceRecord(r, settings, usersMap, verifications));

    const filtered = enrichedAll.filter((r) => {
      if (date && r.attendanceDate !== date) return false;
      if (employeeId && String(r.employeeId) !== String(employeeId)) return false;
      if (department && department !== 'All' && (r.department || '').toLowerCase() !== department.toLowerCase()) return false;
      if (arrivalStatus && arrivalStatus !== 'All' && (r.arrivalStatus || '').toLowerCase() !== arrivalStatus.toLowerCase()) return false;
      if (departureStatus && departureStatus !== 'All' && (r.departureStatus || '').toLowerCase() !== departureStatus.toLowerCase()) return false;
      if (attendanceStatus && attendanceStatus !== 'All') {
        const wanted = attendanceStatus.toLowerCase();
        const label = (r.attendanceStatusLabel || '').toLowerCase();
        const status = (r.status || '').toLowerCase();
        if (wanted === 'checked in') {
          if (label !== 'checked in' && (status !== 'checked in' || label === 'missing check-out')) return false;
        } else if (label !== wanted && status !== wanted) {
          return false;
        }
      }
      if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        const match =
          (r.employeeName || '').toLowerCase().includes(q) ||
          (r.employeeCode || '').toLowerCase().includes(q) ||
          (r.department || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });

    const targetDateForKpi = date || this.getLocalPartsInTimezone(new Date().toISOString(), settings.timezone).dateStr;
    const kpiScope = date ? filtered : filtered.filter((r) => r.attendanceDate === targetDateForKpi);
    const activeKpiSet = kpiScope.length > 0 || date ? kpiScope : filtered;

    const kpis = {
      targetDate: targetDateForKpi,
      totalPresent: activeKpiSet.filter((r) => Boolean(r.checkInAt)).length,
      onTimeArrivals: activeKpiSet.filter((r) => r.arrivalStatus === 'On Time').length,
      lateArrivals: activeKpiSet.filter((r) => r.arrivalStatus === 'Late').length,
      earlyDepartures: activeKpiSet.filter((r) => r.departureStatus === 'Early').length,
      completeAttendance: activeKpiSet.filter((r) => r.checkInAt && r.checkOutAt).length,
      missingCheckout: activeKpiSet.filter((r) => r.attendanceStatusLabel === 'Missing Check-out').length,
    };

    const correctionLogs = allAuditLogs.filter((l) => l.action === 'ATTENDANCE_TIMESTAMP_CORRECTED').slice(0, 50);

    return {
      settings,
      kpis,
      records: filtered,
      correctionLogs,
    };
  }
}

const attendanceService = new AttendanceService();
module.exports = attendanceService;
