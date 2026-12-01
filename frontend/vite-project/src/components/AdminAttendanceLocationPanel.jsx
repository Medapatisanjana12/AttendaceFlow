import { useState, useEffect } from 'react';
import axios from 'axios';
import socket from '../socket';
import { supabase, isSupabaseFrontendConfigured } from '../supabaseClient';
import { API_BASE_URL } from '../config';

export default function AdminAttendanceLocationPanel() {
  const [office, setOffice] = useState(null);
  const [thresholds, setThresholds] = useState({
    defaultAllowedRadiusMeters: 100,
    maxAdminRegistrationAccuracyMeters: 150,
    maxEmployeeGpsAccuracyMeters: 150,
    qrTokenTtlSeconds: 90,
  });
  const [loadingOffice, setLoadingOffice] = useState(true);

  // Capture workflow state (strictly triggered only by explicit click)
  const [officeName, setOfficeName] = useState('AIMV Tech HQ');
  const [radiusInput, setRadiusInput] = useState(100);
  const [capturingGps, setCapturingGps] = useState(false);
  const [capturedReading, setCapturedReading] = useState(null);
  const [captureError, setCaptureError] = useState('');
  const [savingLocation, setSavingLocation] = useState(false);
  const [saveMsg, setSaveMsg] = useState({ type: '', text: '' });

  // Permanent Office QR State (one permanent QR code reused across days)
  const [permanentQr, setPermanentQr] = useState(null);
  const [loadingQr, setLoadingQr] = useState(false);
  const [updatingQr, setUpdatingQr] = useState(false);
  const [qrError, setQrError] = useState('');
  const [qrSuccessMsg, setQrSuccessMsg] = useState('');

  // Verification Audit Logs & Attendance Dashboard State
  const [verifications, setVerifications] = useState([]);
  const [loadingVerifications, setLoadingVerifications] = useState(false);

  // Office Timings Settings State
  const [timings, setTimings] = useState({
    officeStartTime: '10:00',
    officeEndTime: '19:00',
    officeStartDisplay: '10:00 AM',
    officeEndDisplay: '7:00 PM',
    timezone: 'Asia/Kolkata',
    lateGracePeriodMinutes: 0,
    earlyDepartureGracePeriodMinutes: 0,
  });
  const [savingTimings, setSavingTimings] = useState(false);
  const [timingsMsg, setTimingsMsg] = useState({ type: '', text: '' });

  // Attendance Dashboard KPIs, Filters & Records
  const [dashboardRecords, setDashboardRecords] = useState([]);
  const [kpis, setKpis] = useState({
    totalPresent: 0,
    onTimeArrivals: 0,
    lateArrivals: 0,
    earlyDepartures: 0,
    completeAttendance: 0,
    missingCheckout: 0,
  });
  const [correctionLogs, setCorrectionLogs] = useState([]);
  const [filterDate, setFilterDate] = useState('');
  const [filterSearch, setFilterSearch] = useState('');
  const [filterDept, setFilterDept] = useState('All');
  const [filterArrival, setFilterArrival] = useState('All');
  const [filterDeparture, setFilterDeparture] = useState('All');
  const [filterAttStatus, setFilterAttStatus] = useState('All');

  // Admin Timestamp Correction Modal
  const [correctingRecord, setCorrectingRecord] = useState(null);
  const [corrCheckIn, setCorrCheckIn] = useState('');
  const [corrCheckOut, setCorrCheckOut] = useState('');
  const [corrReason, setCorrReason] = useState('');
  const [savingCorrection, setSavingCorrection] = useState(false);
  const [corrError, setCorrError] = useState('');

  const formatTimeInZone = (iso, tz = timings.timezone || 'Asia/Kolkata') => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleTimeString('en-IN', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return new Date(iso).toLocaleTimeString();
    }
  };

  const toIstDatetimeLocal = (iso) => {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      // Format YYYY-MM-DDTHH:mm in Asia/Kolkata
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timings.timezone || 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
      const p = {};
      for (const item of fmt.formatToParts(d)) {
        if (item.type !== 'literal') p[item.type] = item.value;
      }
      return `${p.year}-${p.month}-${p.day}T${String(parseInt(p.hour, 10) % 24).padStart(2, '0')}:${p.minute}`;
    } catch {
      return '';
    }
  };

  const fetchOfficeSettings = async () => {
    try {
      setLoadingOffice(true);
      const res = await axios.get(`${API_BASE_URL}/admin/office-location`);
      if (res.data) {
        setOffice(res.data.office || null);
        if (res.data.thresholds) setThresholds(res.data.thresholds);
        if (res.data.office) {
          setOfficeName(res.data.office.officeName || 'AIMV Tech HQ');
          setRadiusInput(res.data.office.allowedRadiusMeters || 100);
        }
      }
    } catch (err) {
      console.error('Failed to fetch office settings:', err);
    } finally {
      setLoadingOffice(false);
    }
  };

  const fetchTimingSettings = async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/admin/attendance/settings`);
      if (res.data) setTimings(res.data);
    } catch (err) {
      console.error('Failed to load office timing settings:', err);
    }
  };

  const fetchPermanentQr = async () => {
    try {
      setLoadingQr(true);
      const res = await axios.get(`${API_BASE_URL}/admin/attendance/permanent-qr`);
      if (res.data) {
        setPermanentQr(res.data.qrCode || null);
      }
    } catch (err) {
      console.error('Failed to fetch permanent office QR:', err);
    } finally {
      setLoadingQr(false);
    }
  };

  const fetchDashboardData = async () => {
    try {
      const res = await axios.get(`${API_BASE_URL}/admin/attendance/dashboard`, {
        params: {
          date: filterDate || undefined,
          search: filterSearch || undefined,
          department: filterDept !== 'All' ? filterDept : undefined,
          arrivalStatus: filterArrival !== 'All' ? filterArrival : undefined,
          departureStatus: filterDeparture !== 'All' ? filterDeparture : undefined,
          attendanceStatus: filterAttStatus !== 'All' ? filterAttStatus : undefined,
        },
      });
      if (res.data) {
        setDashboardRecords(Array.isArray(res.data.records) ? res.data.records : []);
        if (res.data.kpis) setKpis(res.data.kpis);
        if (res.data.settings) setTimings(res.data.settings);
        setCorrectionLogs(Array.isArray(res.data.correctionLogs) ? res.data.correctionLogs : []);
      }
    } catch (err) {
      console.error('Failed to load attendance dashboard:', err);
    }
  };

  const fetchVerificationLogs = async () => {
    try {
      setLoadingVerifications(true);
      const res = await axios.get(`${API_BASE_URL}/admin/attendance/verifications`);
      if (res.data) {
        setVerifications(Array.isArray(res.data.verifications) ? res.data.verifications : []);
      }
      await fetchDashboardData();
    } catch (err) {
      console.error('Failed to load attendance verification history:', err);
    } finally {
      setLoadingVerifications(false);
    }
  };

  useEffect(() => {
    fetchOfficeSettings();
    fetchPermanentQr();
    fetchTimingSettings();
    fetchVerificationLogs();

    const handleAttUpdate = () => fetchVerificationLogs();
    const handleOfficeUpdate = () => {
      fetchOfficeSettings();
      fetchPermanentQr();
    };
    const handleQrUpdate = () => fetchPermanentQr();

    socket.on('attendance_updated', handleAttUpdate);
    socket.on('office_location_updated', handleOfficeUpdate);
    socket.on('permanent_qr_updated', handleQrUpdate);

    let supaChannel = null;
    if (isSupabaseFrontendConfigured && supabase) {
      supaChannel = supabase
        .channel('admin-attendance-realtime')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_records' }, () => {
          fetchVerificationLogs();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'office_qr_codes' }, () => {
          fetchPermanentQr();
        })
        .subscribe();
    }

    return () => {
      socket.off('attendance_updated', handleAttUpdate);
      socket.off('office_location_updated', handleOfficeUpdate);
      socket.off('permanent_qr_updated', handleQrUpdate);
      if (supaChannel && supabase) {
        supabase.removeChannel(supaChannel);
      }
    };
  }, []);

  useEffect(() => {
    fetchDashboardData();
    const refreshTimer = setInterval(() => {
      fetchDashboardData();
    }, 30000);
    return () => clearInterval(refreshTimer);
  }, [filterDate, filterSearch, filterDept, filterArrival, filterDeparture, filterAttStatus]);

  const handleSaveTimings = async (e) => {
    e.preventDefault();
    try {
      setSavingTimings(true);
      setTimingsMsg({ type: '', text: '' });
      const res = await axios.put(`${API_BASE_URL}/admin/attendance/settings`, {
        officeStartTime: timings.officeStartTime,
        officeEndTime: timings.officeEndTime,
        timezone: timings.timezone,
        lateGracePeriodMinutes: parseInt(timings.lateGracePeriodMinutes, 10) || 0,
        earlyDepartureGracePeriodMinutes: parseInt(timings.earlyDepartureGracePeriodMinutes, 10) || 0,
      });
      if (res.data?.settings) setTimings(res.data.settings);
      setTimingsMsg({ type: 'success', text: res.data?.message || 'Office timings updated.' });
      fetchDashboardData();
    } catch (err) {
      setTimingsMsg({ type: 'error', text: err.response?.data?.error || 'Failed to save office timings.' });
    } finally {
      setSavingTimings(false);
    }
  };

  const openCorrectionModal = (rec) => {
    setCorrectingRecord(rec);
    setCorrCheckIn(toIstDatetimeLocal(rec.checkInAt));
    setCorrCheckOut(toIstDatetimeLocal(rec.checkOutAt));
    setCorrReason('');
    setCorrError('');
  };

  const handleSaveCorrection = async (e) => {
    e.preventDefault();
    if (!correctingRecord) return;
    if (!corrReason.trim()) {
      setCorrError('Please provide a reason for this attendance correction.');
      return;
    }

    try {
      setSavingCorrection(true);
      setCorrError('');
      // Convert IST datetime-local (+05:30 if Asia/Kolkata) safely to ISO
      const tzOffset = (timings.timezone || 'Asia/Kolkata') === 'Asia/Kolkata' ? '+05:30' : '';
      const buildIso = (localVal) => {
        if (!localVal) return null;
        return new Date(tzOffset ? `${localVal}:00${tzOffset}` : localVal).toISOString();
      };

      await axios.patch(`${API_BASE_URL}/admin/attendance/records/${correctingRecord.id}`, {
        checkInAt: corrCheckIn ? buildIso(corrCheckIn) : null,
        checkOutAt: corrCheckOut ? buildIso(corrCheckOut) : null,
        correctionReason: corrReason.trim(),
      });
      setCorrectingRecord(null);
      await fetchVerificationLogs();
    } catch (err) {
      setCorrError(err.response?.data?.error || 'Failed to save attendance correction.');
    } finally {
      setSavingCorrection(false);
    }
  };

  /**
   * Step 1: Explicit Browser Geolocation Capture
   */
  const handleEnableAndCaptureLocation = () => {
    setCaptureError('');
    setSaveMsg({ type: '', text: '' });

    if (!navigator.geolocation) {
      setCaptureError('Geolocation API is not supported by your browser. Please use a modern Chrome/Edge/Safari browser.');
      return;
    }

    setCapturingGps(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        setCapturedReading({
          latitude,
          longitude,
          accuracyMeters: Math.round(accuracy * 100) / 100,
          capturedAt: new Date().toISOString(),
        });
        setCapturingGps(false);
      },
      (err) => {
        setCapturingGps(false);
        if (err.code === err.PERMISSION_DENIED) {
          setCaptureError('Location permission denied. Click the location lock icon in your browser address bar to allow location access, then retry.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setCaptureError('Device location is unavailable. Ensure Wi-Fi or device GPS location services are enabled on this computer or phone.');
        } else if (err.code === err.TIMEOUT) {
          setCaptureError('Location capture timed out while waiting for high-accuracy GPS fix. Please retry.');
        } else {
          setCaptureError(err.message || 'Unable to capture device location.');
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );
  };

  /**
   * Step 2: Confirm & Save Office Location to Backend
   */
  const handleSaveOfficeLocation = async () => {
    if (!capturedReading) return;
    setSaveMsg({ type: '', text: '' });

    try {
      setSavingLocation(true);
      const res = await axios.post(`${API_BASE_URL}/admin/office-location`, {
        officeName: officeName.trim() || 'AIMV Tech HQ',
        latitude: capturedReading.latitude,
        longitude: capturedReading.longitude,
        accuracyMeters: capturedReading.accuracyMeters,
        allowedRadiusMeters: parseInt(radiusInput, 10) || 100,
      });

      setSaveMsg({
        type: 'success',
        text: res.data?.message || 'Active office location registered successfully.',
      });
      setCapturedReading(null);
      await fetchOfficeSettings();
      await fetchPermanentQr();
    } catch (err) {
      setSaveMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to save office location.',
      });
    } finally {
      setSavingLocation(false);
    }
  };

  const handleUpdateRadiusOnly = async () => {
    try {
      setSavingLocation(true);
      setSaveMsg({ type: '', text: '' });
      const res = await axios.patch(`${API_BASE_URL}/admin/office-location/radius`, {
        allowedRadiusMeters: parseInt(radiusInput, 10) || 100,
      });
      setSaveMsg({
        type: 'success',
        text: res.data?.message || 'Permitted attendance radius updated.',
      });
      await fetchOfficeSettings();
    } catch (err) {
      setSaveMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to update radius.',
      });
    } finally {
      setSavingLocation(false);
    }
  };

  const handleCreateOrReplaceQr = async () => {
    if (
      permanentQr?.isActive &&
      !window.confirm(
        'Replacing the Permanent Office QR Code will immediately deactivate any previously printed entrance QR code. Do you want to continue?'
      )
    ) {
      return;
    }

    try {
      setUpdatingQr(true);
      setQrError('');
      setQrSuccessMsg('');
      const res = await axios.post(`${API_BASE_URL}/admin/attendance/permanent-qr`, {
        qrLabel: `${office?.officeName || officeName || 'AIMV Tech HQ'} – Entrance QR`,
      });
      setPermanentQr(res.data?.qrCode || null);
      setQrSuccessMsg(res.data?.message || 'Permanent Office QR Code is active.');
    } catch (err) {
      setQrError(err.response?.data?.error || 'Failed to create/replace Permanent Office QR Code.');
    } finally {
      setUpdatingQr(false);
    }
  };

  const handleDeactivateQr = async () => {
    if (
      !window.confirm(
        'Deactivating the Permanent Office QR Code will block employee QR scans until a new Permanent Office QR Code is created. Continue?'
      )
    ) {
      return;
    }

    try {
      setUpdatingQr(true);
      setQrError('');
      setQrSuccessMsg('');
      const res = await axios.post(`${API_BASE_URL}/admin/attendance/permanent-qr/deactivate`);
      setQrSuccessMsg(res.data?.message || 'Permanent Office QR Code deactivated.');
      await fetchPermanentQr();
    } catch (err) {
      setQrError(err.response?.data?.error || 'Failed to deactivate Permanent Office QR Code.');
    } finally {
      setUpdatingQr(false);
    }
  };

  const handleDownloadQrPng = () => {
    if (!permanentQr?.qrImageDataUrl) return;
    const link = document.createElement('a');
    link.href = permanentQr.qrImageDataUrl;
    link.download = `AIMV-Permanent-Office-QR-${permanentQr.id}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handlePrintQrPoster = () => {
    if (!permanentQr?.qrImageDataUrl) return;
    const printWin = window.open('', '_blank', 'width=680,height=820');
    if (!printWin) return;
    const officeTitle = permanentQr.officeName || 'AIMV Tech Office';
    const createdStr = permanentQr.createdAt
      ? new Date(permanentQr.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })
      : '';
    printWin.document.write(`
      <!doctype html>
      <html>
        <head>
          <title>AIMV Tech – Permanent Office Attendance QR</title>
          <style>
            body { font-family: 'Segoe UI', Arial, sans-serif; text-align: center; padding: 42px; color: #0F172A; }
            .poster { border: 2px solid #0F172A; border-radius: 16px; padding: 36px 28px; max-width: 520px; margin: 0 auto; }
            h1 { margin: 0 0 8px 0; font-size: 24px; }
            .sub { color: #475569; margin: 0 0 22px 0; font-size: 14px; }
            img { width: 300px; height: 300px; border: 1px solid #CBD5E1; border-radius: 10px; padding: 8px; }
            .instructions { margin-top: 22px; text-align: left; background: #F8FAFC; padding: 14px 18px; border-radius: 10px; font-size: 13.5px; line-height: 1.6; }
            .meta { margin-top: 16px; font-size: 11.5px; color: #64748B; }
          </style>
        </head>
        <body>
          <div class="poster">
            <h1>AIMV Tech – Office Attendance</h1>
            <p class="sub">${officeTitle} • Permanent Entrance QR Code</p>
            <img src="${permanentQr.qrImageDataUrl}" alt="Permanent Office Attendance QR" />
            <div class="instructions">
              <strong>How to record attendance:</strong><br/>
              1. Open your AIMV Employee Portal &rarr; Attendance.<br/>
              2. Tap <strong>Scan Office QR Code</strong> and allow Camera & Location access.<br/>
              3. First scan checks you IN; second scan at end of day checks you OUT.
            </div>
            <div class="meta">QR ID: ${permanentQr.id}${createdStr ? ` • Issued: ${createdStr}` : ''}</div>
          </div>
          <script>window.onload = function(){ window.print(); };</script>
        </body>
      </html>
    `);
    printWin.document.close();
  };

  const isAccuracyAcceptable =
    capturedReading && capturedReading.accuracyMeters <= thresholds.maxAdminRegistrationAccuracyMeters;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* TOP GRID: OFFICE LOCATION SETTINGS + DYNAMIC QR KIOSK */}
      <div className="att-mgmt-top-grid">
        {/* CARD 1: OFFICE LOCATION SETTINGS */}
        <div className="card">
          <div className="form-title-row" style={{ marginBottom: '12px' }}>
            <div>
              <h3 className="section-card-title">Office Location Settings (Device GPS Capture)</h3>
              <p className="section-card-subtitle">
                Capture your office coordinates directly from this device browser. Manual latitude/longitude entry is disabled for accuracy and security.
              </p>
            </div>
            {office && (
              <span className="emp-status-badge active">Active Office Configured</span>
            )}
          </div>

          {saveMsg.text && (
            <div className={`settings-alert ${saveMsg.type}`} style={{ marginBottom: '14px' }}>
              {saveMsg.text}
            </div>
          )}

          {captureError && (
            <div className="settings-alert error" style={{ marginBottom: '14px' }}>
              {captureError}
            </div>
          )}

          {/* Currently Saved Active Office Summary */}
          {loadingOffice ? (
            <p style={{ fontSize: '13px', color: '#64748B' }}>Loading registered office configuration...</p>
          ) : office ? (
            <div className="office-saved-box">
              <div className="office-saved-grid">
                <div>
                  <span className="meta-lbl">Office Name</span>
                  <strong>{office.officeName}</strong>
                </div>
                <div>
                  <span className="meta-lbl">Permitted Radius</span>
                  <strong>{office.allowedRadiusMeters} metres</strong>
                </div>
                <div>
                  <span className="meta-lbl">Saved Coordinates (Admin View)</span>
                  <span style={{ fontFamily: 'monospace', fontSize: '12.5px' }}>
                    {office.latitude.toFixed(6)}, {office.longitude.toFixed(6)}
                  </span>
                </div>
                <div>
                  <span className="meta-lbl">Registration GPS Accuracy</span>
                  <strong>{office.registrationAccuracyMeters} metres</strong>
                </div>
                <div>
                  <span className="meta-lbl">Registered Date</span>
                  <span>{new Date(office.createdAt || office.updatedAt).toLocaleString()}</span>
                </div>
                <div>
                  <span className="meta-lbl">Registered By</span>
                  <span>{office.registeredBy}</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="dept-empty-panel" style={{ padding: '18px', marginBottom: '14px' }}>
              <h4>No Active Office Location Registered</h4>
              <p>Click "Enable Location & Capture" below while physically at your office to register attendance geofencing.</p>
            </div>
          )}

          {/* Config Inputs: Office Name & Radius */}
          <div className="form-row" style={{ marginTop: '14px', marginBottom: '14px' }}>
            <div className="form-group">
              <label>Office Name</label>
              <input
                type="text"
                value={officeName}
                onChange={(e) => setOfficeName(e.target.value)}
                placeholder="e.g. AIMV Tech HQ"
              />
            </div>
            <div className="form-group">
              <label>Permitted Attendance Radius (metres)</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="number"
                  min="10"
                  max="5000"
                  value={radiusInput}
                  onChange={(e) => setRadiusInput(e.target.value)}
                />
                {office && (
                  <button
                    type="button"
                    className="btn-secondary-outline"
                    onClick={handleUpdateRadiusOnly}
                    disabled={savingLocation}
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    Update Radius
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Capture Button */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn-primary"
              style={{ width: 'auto', padding: '10px 18px' }}
              onClick={handleEnableAndCaptureLocation}
              disabled={capturingGps}
            >
              {capturingGps
                ? 'Requesting Device GPS...'
                : capturedReading
                ? 'Retry Location Capture'
                : office
                ? 'Enable Location & Capture New Coordinates'
                : 'Enable Location & Capture'}
            </button>
            <span style={{ fontSize: '12px', color: '#64748B' }}>
              Max allowed registration inaccuracy: {thresholds.maxAdminRegistrationAccuracyMeters}m
            </span>
          </div>

          {/* Captured Preview & Confirmation Box */}
          {capturedReading && (
            <div className={`captured-gps-preview ${isAccuracyAcceptable ? 'good' : 'coarse'}`}>
              <div className="captured-header">
                <strong>Detected Device Location</strong>
                <span className={`gps-acc-pill ${isAccuracyAcceptable ? 'ok' : 'bad'}`}>
                  Accuracy: {capturedReading.accuracyMeters}m
                </span>
              </div>
              <div className="captured-coords">
                <span>Latitude: <code>{capturedReading.latitude.toFixed(6)}</code></span>
                <span>Longitude: <code>{capturedReading.longitude.toFixed(6)}</code></span>
              </div>

              {!isAccuracyAcceptable ? (
                <div className="coarse-warning">
                  GPS accuracy ({capturedReading.accuracyMeters}m) exceeds the {thresholds.maxAdminRegistrationAccuracyMeters}m reliability threshold. Desktops or laptops without dedicated GPS hardware often fall back to coarse Wi-Fi/IP location. Please retry near a window or register from a GPS-enabled mobile device at the office.
                </div>
              ) : (
                <div style={{ marginTop: '12px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn-save"
                    onClick={handleSaveOfficeLocation}
                    disabled={savingLocation}
                    style={{ width: 'auto', padding: '9px 18px' }}
                  >
                    {savingLocation ? 'Saving Office Location...' : 'Save Office Location'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary-outline"
                    onClick={() => setCapturedReading(null)}
                  >
                    Discard
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* CARD 2: PERMANENT OFFICE ATTENDANCE QR CODE */}
        <div className="card">
          <div className="form-title-row" style={{ marginBottom: '12px' }}>
            <div>
              <h3 className="section-card-title">Permanent Office Attendance QR Code</h3>
              <p className="section-card-subtitle">
                One permanent entrance QR code used every day for automatic Check-In and Check-Out across days. No daily generation required.
              </p>
            </div>
            {permanentQr && (
              <span className={`emp-status-badge ${permanentQr.isActive ? 'active' : 'deactivated'}`}>
                {permanentQr.isActive ? 'Active Permanent QR' : 'Deactivated'}
              </span>
            )}
          </div>

          {qrError && (
            <div className="settings-alert error" style={{ marginBottom: '12px' }}>
              {qrError}
            </div>
          )}
          {qrSuccessMsg && (
            <div className="settings-alert success" style={{ marginBottom: '12px' }}>
              {qrSuccessMsg}
            </div>
          )}

          {loadingQr ? (
            <div className="dept-empty-panel" style={{ padding: '26px 16px', marginBottom: '14px' }}>
              <p>Loading Permanent Office QR Code...</p>
            </div>
          ) : permanentQr ? (
            <div className="qr-kiosk-display">
              <img
                src={permanentQr.qrImageDataUrl}
                alt="AIMV Tech Permanent Office Attendance QR"
                className="qr-code-img"
                style={{ opacity: permanentQr.isActive ? 1 : 0.45 }}
              />
              <div className="qr-meta-info">
                <div className={`qr-expiry-pill ${permanentQr.isActive ? 'live' : 'expired'}`}>
                  {permanentQr.isActive ? 'Valid Daily Across Days (No Expiry)' : 'Inactive — Employees Cannot Scan'}
                </div>
                <div style={{ fontSize: '12.5px', color: '#475569', marginTop: '8px', lineHeight: '1.6' }}>
                  <div>Office: <strong>{permanentQr.officeName}</strong> (Radius: {permanentQr.allowedRadiusMeters}m)</div>
                  <div>QR ID: <code>{permanentQr.id}</code></div>
                  <div>
                    Created:{' '}
                    {permanentQr.createdAt
                      ? new Date(permanentQr.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                      : '—'}
                  </div>
                </div>
                <div className="qr-token-box" style={{ marginTop: '8px' }}>
                  <span style={{ fontSize: '11px', color: '#64748B', display: 'block' }}>
                    Permanent Office QR Token (contains office ID only — zero employee data):
                  </span>
                  <code style={{ fontSize: '11px', wordBreak: 'break-all' }}>{permanentQr.qrToken}</code>
                </div>
              </div>
            </div>
          ) : (
            <div className="dept-empty-panel" style={{ padding: '26px 16px', marginBottom: '14px' }}>
              <h4>No Permanent Office QR Created</h4>
              <p>
                {office
                  ? 'Click "Create Permanent QR" below to issue the permanent entrance QR code for this office.'
                  : 'Register the active office location first; your initial Permanent Office QR code will be created automatically.'}
              </p>
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginTop: '14px' }}>
            {permanentQr?.isActive && (
              <>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ width: 'auto', padding: '9px 16px' }}
                  onClick={handleDownloadQrPng}
                >
                  Download QR (PNG)
                </button>
                <button
                  type="button"
                  className="btn-secondary-outline"
                  style={{ padding: '9px 16px' }}
                  onClick={handlePrintQrPoster}
                >
                  Print Entrance Poster
                </button>
              </>
            )}
            <button
              type="button"
              className={permanentQr?.isActive ? 'btn-secondary-outline' : 'btn-primary'}
              style={{ width: 'auto', padding: '9px 16px' }}
              onClick={handleCreateOrReplaceQr}
              disabled={updatingQr || !office}
            >
              {updatingQr
                ? 'Updating...'
                : permanentQr?.isActive
                ? 'Replace QR Code'
                : 'Create Permanent QR'}
            </button>
            {permanentQr?.isActive && (
              <button
                type="button"
                className="btn-danger-outline"
                style={{ width: 'auto', padding: '9px 14px' }}
                onClick={handleDeactivateQr}
                disabled={updatingQr}
              >
                Deactivate QR
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ATTENDANCE TIMINGS CONFIGURATION (ADMIN SETTINGS) */}
      <div className="card">
        <div className="form-title-row" style={{ marginBottom: '12px' }}>
          <div>
            <h3 className="section-card-title">Attendance Settings – Office Timings & Grace Periods</h3>
            <p className="section-card-subtitle">
              Configure standard working hours ({timings.officeStartDisplay || '10:00 AM'} – {timings.officeEndDisplay || '7:00 PM'}) and grace periods in <strong>{timings.timezone || 'Asia/Kolkata'}</strong>. Used automatically for Late Arrival and Early Departure detection.
            </p>
          </div>
          <span className="dept-code-pill">{timings.timezone || 'Asia/Kolkata'}</span>
        </div>

        {timingsMsg.text && (
          <div className={`settings-alert ${timingsMsg.type}`} style={{ marginBottom: '12px' }}>
            {timingsMsg.text}
          </div>
        )}

        <form onSubmit={handleSaveTimings} className="timings-config-grid">
          <div className="form-group">
            <label>Office Start Time</label>
            <input
              type="time"
              required
              value={timings.officeStartTime}
              onChange={(e) => setTimings((p) => ({ ...p, officeStartTime: e.target.value }))}
            />
          </div>
          <div className="form-group">
            <label>Office End Time</label>
            <input
              type="time"
              required
              value={timings.officeEndTime}
              onChange={(e) => setTimings((p) => ({ ...p, officeEndTime: e.target.value }))}
            />
          </div>
          <div className="form-group">
            <label>Timezone</label>
            <select
              className="formal-select"
              value={timings.timezone}
              onChange={(e) => setTimings((p) => ({ ...p, timezone: e.target.value }))}
            >
              <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
              <option value="UTC">UTC</option>
              <option value="America/New_York">America/New_York</option>
              <option value="Europe/London">Europe/London</option>
            </select>
          </div>
          <div className="form-group">
            <label>Late Arrival Grace (mins)</label>
            <input
              type="number"
              min="0"
              max="240"
              value={timings.lateGracePeriodMinutes}
              onChange={(e) => setTimings((p) => ({ ...p, lateGracePeriodMinutes: e.target.value }))}
            />
          </div>
          <div className="form-group">
            <label>Early Departure Grace (mins)</label>
            <input
              type="number"
              min="0"
              max="240"
              value={timings.earlyDepartureGracePeriodMinutes}
              onChange={(e) => setTimings((p) => ({ ...p, earlyDepartureGracePeriodMinutes: e.target.value }))}
            />
          </div>
          <div className="form-group" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn-save" disabled={savingTimings} style={{ width: '100%' }}>
              {savingTimings ? 'Saving Timings...' : 'Save Office Timings'}
            </button>
          </div>
        </form>
      </div>

      {/* ADMIN ATTENDANCE DASHBOARD KPIs & RECORDS */}
      <div className="attendance-kpi-grid-6">
        <div className="att-kpi-card">
          <span className="att-kpi-label">Total Present</span>
          <strong className="att-kpi-value">{kpis.totalPresent}</strong>
          <span className="att-kpi-sub">Checked-in staff</span>
        </div>
        <div className="att-kpi-card green">
          <span className="att-kpi-label">On-Time Arrivals</span>
          <strong className="att-kpi-value">{kpis.onTimeArrivals}</strong>
          <span className="att-kpi-sub">&le; {timings.officeStartDisplay || '10:00 AM'}</span>
        </div>
        <div className="att-kpi-card orange">
          <span className="att-kpi-label">Late Arrivals</span>
          <strong className="att-kpi-value">{kpis.lateArrivals}</strong>
          <span className="att-kpi-sub">&gt; {timings.officeStartDisplay || '10:00 AM'}</span>
        </div>
        <div className="att-kpi-card red">
          <span className="att-kpi-label">Early Departures</span>
          <strong className="att-kpi-value">{kpis.earlyDepartures}</strong>
          <span className="att-kpi-sub">&lt; {timings.officeEndDisplay || '7:00 PM'}</span>
        </div>
        <div className="att-kpi-card green">
          <span className="att-kpi-label">Complete Attendance</span>
          <strong className="att-kpi-value">{kpis.completeAttendance}</strong>
          <span className="att-kpi-sub">Check-in & Check-out</span>
        </div>
        <div className="att-kpi-card">
          <span className="att-kpi-label">Missing Check-out</span>
          <strong className="att-kpi-value">{kpis.missingCheckout}</strong>
          <span className="att-kpi-sub">Awaiting checkout</span>
        </div>
      </div>

      <div className="card">
        <div className="table-header-flex">
          <div>
            <h3 className="section-card-title">Employee Attendance Records & Timing Classification</h3>
            <p className="section-card-subtitle">
              Evaluated in {timings.timezone || 'Asia/Kolkata'} against {timings.officeStartDisplay} – {timings.officeEndDisplay}. Admin corrections automatically recalculate statuses and record audit reasons.
            </p>
          </div>
          <div className="att-filters-toolbar">
            <input
              type="date"
              className="formal-input"
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              style={{ width: 'auto' }}
              title="Filter by Date"
            />
            {filterDate && (
              <button type="button" className="btn-tbl-sm" onClick={() => setFilterDate('')}>
                All Dates
              </button>
            )}
            <select
              className="formal-select"
              value={filterDept}
              onChange={(e) => setFilterDept(e.target.value)}
              style={{ width: 'auto' }}
            >
              <option value="All">All Departments</option>
              <option value="IT">IT</option>
              <option value="HRD">HRD</option>
              <option value="Finance">Finance</option>
              <option value="Marketing">Marketing</option>
            </select>
            <select
              className="formal-select"
              value={filterArrival}
              onChange={(e) => setFilterArrival(e.target.value)}
              style={{ width: 'auto' }}
            >
              <option value="All">Arrival: All</option>
              <option value="On Time">On Time Arrivals</option>
              <option value="Late">Late Arrivals</option>
            </select>
            <select
              className="formal-select"
              value={filterDeparture}
              onChange={(e) => setFilterDeparture(e.target.value)}
              style={{ width: 'auto' }}
            >
              <option value="All">Departure: All</option>
              <option value="On Time">On Time Departures</option>
              <option value="Early">Early Departures</option>
            </select>
            <select
              className="formal-select"
              value={filterAttStatus}
              onChange={(e) => setFilterAttStatus(e.target.value)}
              style={{ width: 'auto' }}
            >
              <option value="All">Attendance: All</option>
              <option value="Complete">Complete</option>
              <option value="Missing Check-out">Missing Check-out</option>
            </select>
            <input
              type="text"
              className="formal-search-input"
              placeholder="Search employee name or ID..."
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
            />
          </div>
        </div>

        {dashboardRecords.length === 0 ? (
          <div className="dept-empty-panel" style={{ padding: '24px' }}>
            <h4>No matching attendance records</h4>
            <p>Employee check-ins and check-outs verified via GPS + Permanent Office QR will appear here with automatic On Time / Late / Early evaluation.</p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="formal-table">
              <thead>
                <tr>
                  <th>Employee ID</th>
                  <th>Employee Name</th>
                  <th>Department</th>
                  <th>Check-in Time</th>
                  <th>Arrival Status</th>
                  <th>Check-out Time</th>
                  <th>Departure Status</th>
                  <th>Total Working Duration</th>
                  <th>Attendance Status</th>
                  <th>Verification Status</th>
                </tr>
              </thead>
              <tbody>
                {dashboardRecords.map((rec) => (
                  <tr key={rec.id}>
                    <td style={{ fontFamily: 'monospace', fontWeight: '700' }}>{rec.employeeCode}</td>
                    <td>
                      <strong>{rec.employeeName}</strong>
                      <div style={{ fontSize: '11.5px', color: '#64748B' }}>{rec.attendanceDate}</div>
                    </td>
                    <td><span className={`dept-badge ${(rec.department || 'IT').toLowerCase()}`}>{rec.department}</span></td>
                    <td>{formatTimeInZone(rec.checkInAt)}</td>
                    <td>
                      {rec.checkInAt ? (
                        <span className={`emp-status-badge ${rec.arrivalStatus === 'Late' ? 'deactivated' : 'active'}`}>
                          {rec.arrivalStatus}
                        </span>
                      ) : '—'}
                    </td>
                    <td>{formatTimeInZone(rec.checkOutAt)}</td>
                    <td>
                      {rec.checkOutAt ? (
                        <span className={`emp-status-badge ${rec.departureStatus === 'Early' ? 'pending-activation' : 'active'}`}>
                          {rec.departureStatus}
                        </span>
                      ) : (
                        <span style={{ fontSize: '12px', color: '#94A3B8' }}>Pending</span>
                      )}
                    </td>
                    <td><strong>{rec.workingDurationLabel || '—'}</strong></td>
                    <td>
                      <span className={`emp-status-badge ${rec.attendanceStatusLabel === 'Complete' ? 'active' : 'pending-activation'}`}>
                        {rec.attendanceStatusLabel}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span className={`emp-status-badge ${rec.gpsVerified && rec.qrVerified ? 'active' : 'pending-activation'}`}>
                          {rec.correctionReason
                            ? 'Admin Corrected'
                            : rec.gpsVerified && rec.qrVerified
                            ? 'GPS + QR Verified'
                            : 'Pending'}
                        </span>
                        <button
                          type="button"
                          className="btn-tbl-sm"
                          onClick={() => openCorrectionModal(rec)}
                          title="Correct attendance timestamps (audited)"
                        >
                          Correct
                        </button>
                      </div>
                      {rec.correctionReason && (
                        <div style={{ fontSize: '11px', color: '#64748B', marginTop: '3px' }} title={rec.correctionReason}>
                          Reason: {rec.correctionReason}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {correctionLogs.length > 0 && (
          <div style={{ marginTop: '20px', borderTop: '1px solid #E2E8F0', paddingTop: '14px' }}>
            <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#0F172A' }}>
              Timestamp Correction Audit History ({correctionLogs.length})
            </h4>
            <div className="table-responsive">
              <table className="formal-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Performed By</th>
                    <th>Details & Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {correctionLogs.map((l) => (
                    <tr key={l.id || l.logId}>
                      <td style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>{new Date(l.timestamp).toLocaleString()}</td>
                      <td style={{ fontSize: '12.5px', fontWeight: '600' }}>{l.performedBy}</td>
                      <td style={{ fontSize: '12.5px', color: '#334155' }}>{l.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* CARD 3: VERIFIED ATTENDANCE AUDIT HISTORY (NO RAW EMPLOYEE GPS) */}
      <div className="card">
        <div className="table-header-flex">
          <div>
            <h3 className="section-card-title">GPS + QR Attendance Verification Audit Log</h3>
            <p className="section-card-subtitle">
              Displays server-calculated distance from office, GPS accuracy, QR status, and verification outcome. Raw employee coordinates are never stored.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary-outline"
            onClick={fetchVerificationLogs}
            disabled={loadingVerifications}
          >
            {loadingVerifications ? 'Refreshing...' : 'Refresh Verifications'}
          </button>
        </div>

        {verifications.length === 0 ? (
          <div className="dept-empty-panel" style={{ padding: '24px' }}>
            <h4>No GPS + QR verifications recorded yet</h4>
            <p>Check-in and check-out attempts by employees will appear here with calculated distances and verification status.</p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="formal-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Event</th>
                  <th>Status</th>
                  <th>Distance From Office</th>
                  <th>GPS Accuracy</th>
                  <th>GPS / QR Checks</th>
                  <th>Failure Reason</th>
                  <th>Verified Time</th>
                </tr>
              </thead>
              <tbody>
                {verifications.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <strong>{v.employeeName}</strong>
                      <div style={{ fontSize: '11.5px', color: '#64748B', fontFamily: 'monospace' }}>
                        {v.employeeCode} • {v.department}
                      </div>
                    </td>
                    <td>
                      <span className="dept-doc-cat-badge">{v.eventType}</span>
                    </td>
                    <td>
                      <span className={`emp-status-badge ${v.verificationStatus === 'VERIFIED' ? 'active' : 'deactivated'}`}>
                        {v.verificationStatus}
                      </span>
                    </td>
                    <td style={{ fontWeight: '600' }}>
                      {v.distanceFromOfficeMeters !== null ? `${v.distanceFromOfficeMeters} m` : '—'}
                    </td>
                    <td>{v.gpsAccuracyMeters ? `${v.gpsAccuracyMeters} m` : '—'}</td>
                    <td style={{ fontSize: '12px' }}>
                      GPS: <strong>{v.gpsVerified ? 'Pass' : 'Fail'}</strong> • QR:{' '}
                      <strong>{v.qrVerified ? 'Pass' : 'Fail'}</strong>
                    </td>
                    <td style={{ fontSize: '12px', color: '#B91C1C', maxWidth: '240px' }}>
                      {v.failureReason || '—'}
                    </td>
                    <td style={{ fontSize: '12px' }}>{new Date(v.verifiedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL: ADMIN MANUAL TIMESTAMP CORRECTION */}
      {correctingRecord && (
        <div className="modal-overlay" onClick={() => setCorrectingRecord(null)}>
          <div className="admin-settings-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>Correct Attendance Timestamps</h3>
                <p>
                  {correctingRecord.employeeName} ({correctingRecord.employeeCode}) • {correctingRecord.attendanceDate} ({timings.timezone || 'Asia/Kolkata'})
                </p>
              </div>
              <button className="btn-close" onClick={() => setCorrectingRecord(null)}>Cancel</button>
            </div>
            {corrError && <div className="settings-alert error">{corrError}</div>}
            <form onSubmit={handleSaveCorrection} className="settings-form">
              <div className="form-row">
                <div className="form-group">
                  <label>Check-In Time ({timings.timezone || 'Asia/Kolkata'})</label>
                  <input
                    type="datetime-local"
                    value={corrCheckIn}
                    onChange={(e) => setCorrCheckIn(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>Check-Out Time ({timings.timezone || 'Asia/Kolkata'})</label>
                  <input
                    type="datetime-local"
                    value={corrCheckOut}
                    onChange={(e) => setCorrCheckOut(e.target.value)}
                  />
                </div>
              </div>
              <div className="form-group">
                <label>Correction Reason (Logged to Audit History) <span className="required-star">*</span></label>
                <input
                  type="text"
                  required
                  value={corrReason}
                  onChange={(e) => setCorrReason(e.target.value)}
                  placeholder="e.g. Verified biometric override or approved half-day checkout"
                />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-cancel" onClick={() => setCorrectingRecord(null)}>Cancel</button>
                <button type="submit" className="btn-save" disabled={savingCorrection}>
                  {savingCorrection ? 'Recalculating...' : 'Save & Recalculate Statuses'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
