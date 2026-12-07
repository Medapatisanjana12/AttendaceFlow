import { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { Html5Qrcode } from 'html5-qrcode';
import socket from '../socket';
import { supabase, isSupabaseFrontendConfigured } from '../supabaseClient';
import { API_BASE_URL } from '../config';

export default function EmployeeAttendanceSection({ currentUser }) {
  const [statusData, setStatusData] = useState(null);
  const [loading, setLoading] = useState(true);

  // Unified Permanent Office QR Scan Flow
  const [scanPanelOpen, setScanPanelOpen] = useState(false);
  const [capturingGps, setCapturingGps] = useState(false);
  const [gpsCoords, setGpsCoords] = useState(null); // Kept transiently in memory ONLY during active verification, cleared immediately after!
  const gpsCoordsRef = useRef(null);
  const [gpsError, setGpsError] = useState('');

  // QR Scanner / Token Input State
  const [qrToken, setQrToken] = useState('');
  const qrTokenRef = useRef('');
  const scanHandledRef = useRef(false);
  const submittingRef = useRef(false);
  const [autoStatusNote, setAutoStatusNote] = useState('');
  const [scannerActive, setScannerActive] = useState(false);
  const [scannerError, setScannerError] = useState('');
  const html5QrRef = useRef(null);

  // Submission & Explicit Check-In / Check-Out Choice State
  const [selectedAction, setSelectedAction] = useState('CHECK_IN');
  const selectedActionRef = useRef('CHECK_IN');
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState({ type: '', text: '' });

  const chooseAttendanceAction = (nextAct) => {
    const clean = nextAct === 'CHECK_OUT' ? 'CHECK_OUT' : 'CHECK_IN';
    setSelectedAction(clean);
    selectedActionRef.current = clean;
  };

  const fetchAttendanceStatus = async () => {
    try {
      setLoading(true);
      const res = await axios.get(`${API_BASE_URL}/employee/attendance/status`);
      setStatusData(res.data);
      const nextStatus = res.data?.status || 'Not Checked In';
      if (nextStatus === 'Checked In') {
        chooseAttendanceAction('CHECK_OUT');
      } else if (nextStatus === 'Not Checked In') {
        chooseAttendanceAction('CHECK_IN');
      }
    } catch (err) {
      console.error('Failed to fetch attendance status:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAttendanceStatus();

    const handleRealtimeRefresh = () => fetchAttendanceStatus();
    socket.on('attendance_updated', handleRealtimeRefresh);
    socket.on('permanent_qr_updated', handleRealtimeRefresh);

    let supaChannel = null;
    if (isSupabaseFrontendConfigured && supabase) {
      supaChannel = supabase
        .channel(`emp-attendance-sync-${currentUser?.id || 'emp'}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_records' }, () => {
          fetchAttendanceStatus();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'office_qr_codes' }, () => {
          fetchAttendanceStatus();
        })
        .subscribe();
    }

    return () => {
      stopQrScanner();
      socket.off('attendance_updated', handleRealtimeRefresh);
      socket.off('permanent_qr_updated', handleRealtimeRefresh);
      if (supaChannel && supabase) {
        supabase.removeChannel(supaChannel);
      }
    };
  }, [currentUser?.id]);

  const stopQrScanner = async () => {
    if (html5QrRef.current) {
      try {
        await html5QrRef.current.stop();
        html5QrRef.current.clear();
      } catch (_) {}
      html5QrRef.current = null;
    }
    setScannerActive(false);
  };

  const handleDecodedQr = async (decodedText) => {
    const scanned = String(decodedText || '').trim();
    if (!scanned || scanHandledRef.current || submittingRef.current) return;

    scanHandledRef.current = true;
    qrTokenRef.current = scanned;
    setQrToken(scanned);
    await stopQrScanner();

    if (gpsCoordsRef.current) {
      setAutoStatusNote('Office QR scanned — automatically verifying GPS and recording attendance...');
      await performVerification(scanned, gpsCoordsRef.current);
    } else {
      setAutoStatusNote('Office QR scanned! Finalizing device GPS fix to record attendance automatically...');
    }
  };

  const startQrScanner = async () => {
    setScannerError('');
    if (html5QrRef.current) return;
    scanHandledRef.current = false;
    try {
      setScannerActive(true);
      await new Promise((r) => setTimeout(r, 60));
      const scanner = new Html5Qrcode('emp-qr-reader-region');
      html5QrRef.current = scanner;

      let cameraConfig = { facingMode: 'environment' };
      try {
        const cameras = await Html5Qrcode.getCameras();
        if (Array.isArray(cameras) && cameras.length > 0) {
          const backCam = cameras.find((c) => /back|rear|environment/i.test(c.label || ''));
          cameraConfig = (backCam || cameras[0]).id;
        }
      } catch (_) {}

      await scanner.start(
        cameraConfig,
        { fps: 10, qrbox: { width: 220, height: 220 } },
        (decodedText) => {
          handleDecodedQr(decodedText);
        },
        () => {}
      );
    } catch (err) {
      html5QrRef.current = null;
      setScannerActive(false);
      setScannerError('Camera permission unavailable or no camera detected. Use "Scan QR Image" or enter the QR value below.');
    }
  };

  const handleScanQrImageFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScannerError('');
    scanHandledRef.current = false;
    try {
      await stopQrScanner();
      const fileScanner = new Html5Qrcode('emp-qr-file-decoder');
      const decodedText = await fileScanner.scanFile(file, false);
      try {
        fileScanner.clear();
      } catch (_) {}
      await handleDecodedQr(decodedText);
    } catch (err) {
      scanHandledRef.current = false;
      setScannerError('Could not read a valid Office QR code from the selected image.');
    } finally {
      e.target.value = '';
    }
  };

  /**
   * Explicit user click starts unified Scan Office QR workflow (GPS + Camera QR Scanner)
   */
  const handleOpenScanOfficeQr = (explicitAction = null) => {
    if (explicitAction === 'CHECK_IN' || explicitAction === 'CHECK_OUT') {
      chooseAttendanceAction(explicitAction);
    }
    setScanPanelOpen(true);
    setGpsCoords(null);
    gpsCoordsRef.current = null;
    qrTokenRef.current = '';
    scanHandledRef.current = false;
    setAutoStatusNote('');
    setGpsError('');
    setQrToken('');
    setScannerError('');
    setSubmitResult({ type: '', text: '' });
    captureEmployeeLocation();
    setTimeout(() => {
      startQrScanner();
    }, 120);
  };

  const captureEmployeeLocation = () => {
    setGpsError('');
    if (!navigator.geolocation) {
      setGpsError('Browser Geolocation API is not supported on this device.');
      return;
    }

    setCapturingGps(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const coords = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: Math.round(pos.coords.accuracy * 100) / 100,
        };
        gpsCoordsRef.current = coords;
        setGpsCoords(coords);
        setCapturingGps(false);

        // If QR was already scanned while GPS was loading, auto-submit immediately without extra click!
        if (qrTokenRef.current && !submittingRef.current) {
          setAutoStatusNote('GPS fix acquired — automatically recording attendance now...');
          await performVerification(qrTokenRef.current, coords);
        }
      },
      (err) => {
        setCapturingGps(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('Location permission denied. Please grant browser location access and click "Retry GPS Capture".');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGpsError('Location unavailable. Ensure GPS/Wi-Fi location services are turned on.');
        } else if (err.code === err.TIMEOUT) {
          setGpsError('GPS capture timed out. Please retry in an area with better signal.');
        } else {
          setGpsError(err.message || 'Unable to read GPS location.');
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 10000,
      }
    );
  };

  const performVerification = async (tokenValue, coordsObj) => {
    const cleanToken = String(tokenValue || '').trim();
    if (submittingRef.current) return;
    if (!coordsObj) {
      setSubmitResult({ type: 'error', text: 'GPS location must be captured first. Please allow location access and retry.' });
      return;
    }
    if (!cleanToken) {
      setSubmitResult({ type: 'error', text: 'Please scan the Permanent Office QR code.' });
      return;
    }

    try {
      submittingRef.current = true;
      setSubmitting(true);
      setSubmitResult({ type: '', text: '' });

      // Pass explicit user choice ('CHECK_IN' | 'CHECK_OUT') and validate server-side against workday state
      const actionToSend = selectedActionRef.current || selectedAction || 'CHECK_IN';
      const res = await axios.post(`${API_BASE_URL}/employee/attendance/verify`, {
        latitude: coordsObj.latitude,
        longitude: coordsObj.longitude,
        accuracyMeters: coordsObj.accuracyMeters,
        qrToken: cleanToken,
        actionType: actionToSend,
      });

      // Immediately clear raw coordinates from client memory after backend verification
      gpsCoordsRef.current = null;
      qrTokenRef.current = '';
      scanHandledRef.current = false;
      setAutoStatusNote('');
      setGpsCoords(null);
      setQrToken('');
      setScanPanelOpen(false);
      await stopQrScanner();

      const actionLabel = res.data?.eventType === 'CHECK_OUT' ? 'CHECK-OUT RECORDED' : 'CHECK-IN RECORDED';
      setSubmitResult({
        type: 'success',
        text: `${actionLabel}: ${res.data?.message || 'Attendance verified and recorded successfully!'}`,
      });
      await fetchAttendanceStatus();
    } catch (err) {
      scanHandledRef.current = false;
      qrTokenRef.current = '';
      setAutoStatusNote('');
      setQrToken('');
      setSubmitResult({
        type: 'error',
        text: err.response?.data?.error || 'Attendance verification failed.',
      });
      await fetchAttendanceStatus();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmitVerification = async (e) => {
    e.preventDefault();
    if (!scanPanelOpen) return;
    await performVerification(qrToken, gpsCoords);
  };

  const policy = statusData?.policy || {
    officeConfigured: false,
    officeName: 'Office',
    allowedRadiusMeters: 100,
    maxGpsAccuracyMeters: 150,
    timings: {
      officeStartDisplay: '10:00 AM',
      officeEndDisplay: '7:00 PM',
      timezone: 'Asia/Kolkata',
    },
  };
  const timings = policy.timings || {
    officeStartDisplay: '10:00 AM',
    officeEndDisplay: '7:00 PM',
    timezone: 'Asia/Kolkata',
  };
  const officeQr = policy.officeQr || { qrConfigured: false, isActive: false };
  const currentStatus = statusData?.status || 'Not Checked In';
  const todayRec = statusData?.todayRecord;
  const historyList = statusData?.history || [];
  const verifications = statusData?.verifications || [];

  const formatTimeIst = (iso) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleTimeString('en-IN', {
        timeZone: timings.timezone || 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return new Date(iso).toLocaleTimeString();
    }
  };

  const isAccuracyValid =
    gpsCoords && gpsCoords.accuracyMeters <= (policy.maxGpsAccuracyMeters || 150);

  return (
    <div className="emp-section-view animate-fade-in">
      <div className="emp-view-title-bar">
        <div>
          <h1 className="emp-view-title">Attendance Verification (GPS + QR)</h1>
          <p className="emp-view-subtitle">
            Office Working Hours: <strong>{timings.officeStartDisplay || '10:00 AM'} – {timings.officeEndDisplay || '7:00 PM'}</strong> ({timings.timezone || 'Asia/Kolkata'}). Arrival & departure classifications are evaluated automatically by the server.
          </p>
        </div>
        <button
          type="button"
          className="emp-btn-refresh"
          onClick={fetchAttendanceStatus}
          disabled={loading}
        >
          {loading ? 'Refreshing...' : 'Refresh Status'}
        </button>
      </div>

      {submitResult.text && (
        <div
          className={`emp-alert ${submitResult.type === 'success' ? 'emp-alert-success' : 'emp-alert-error'}`}
          style={{ marginBottom: '18px' }}
        >
          <span>{submitResult.text}</span>
        </div>
      )}

      {/* Status Summary & Action Card */}
      <div className="emp-attendance-summary-grid">
        <div className="card">
          <h3 style={{ margin: '0 0 12px 0', color: '#0F172A' }}>Today's Attendance Status</h3>
          <div className="dept-kv-list">
            <div className="dept-kv-row">
              <span>Attendance Date ({timings.timezone || 'Asia/Kolkata'})</span>
              <strong>{statusData?.date || new Date().toISOString().split('T')[0]}</strong>
            </div>
            <div className="dept-kv-row">
              <span>Office Working Hours</span>
              <strong>{timings.officeStartDisplay || '10:00 AM'} – {timings.officeEndDisplay || '7:00 PM'}</strong>
            </div>
            <div className="dept-kv-row">
              <span>Attendance Status</span>
              <span
                className={`emp-status-badge ${
                  todayRec?.attendanceStatusLabel === 'Missing Check-out'
                    ? 'pending-activation'
                    : currentStatus === 'Not Checked In'
                      ? 'not-sent'
                      : 'active'
                }`}
              >
                {todayRec?.attendanceStatusLabel === 'Missing Check-out' ? 'Missing Check-out' : currentStatus}
              </span>
            </div>
            <div className="dept-kv-row">
              <span>Check-In Time</span>
              <span>
                <strong>{formatTimeIst(todayRec?.checkInAt)}</strong>
                {todayRec?.arrivalStatus && (
                  <span
                    className={`emp-status-badge ${todayRec.arrivalStatus === 'Late' ? 'deactivated' : 'active'}`}
                    style={{ marginLeft: '8px' }}
                  >
                    {todayRec.arrivalStatus}
                  </span>
                )}
              </span>
            </div>
            <div className="dept-kv-row">
              <span>Check-Out Time</span>
              <span>
                <strong>{formatTimeIst(todayRec?.checkOutAt)}</strong>
                {todayRec?.departureStatus && (
                  <span
                    className={`emp-status-badge ${todayRec.departureStatus === 'Early' ? 'pending-activation' : 'active'}`}
                    style={{ marginLeft: '8px' }}
                  >
                    {todayRec.departureStatus}
                  </span>
                )}
              </span>
            </div>
            <div className="dept-kv-row">
              <span>Total Working Duration</span>
              <strong>{todayRec?.workingDurationLabel || (todayRec?.checkInAt ? 'In Progress' : '—')}</strong>
            </div>
            <div className="dept-kv-row">
              <span>GPS / QR Verification</span>
              <span>
                GPS: <span className={`emp-status-badge ${todayRec?.gpsVerified ? 'active' : 'not-sent'}`}>{todayRec?.gpsVerified ? 'Verified' : 'Pending'}</span>{' '}
                QR: <span className={`emp-status-badge ${todayRec?.qrVerified ? 'active' : 'not-sent'}`}>{todayRec?.qrVerified ? 'Verified' : 'Pending'}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="card">
          <h3 style={{ margin: '0 0 12px 0', color: '#0F172A' }}>Daily Attendance Scan</h3>
          {!policy.officeConfigured ? (
            <div className="dept-empty-panel" style={{ padding: '18px' }}>
              <h4>Office Location Not Registered</h4>
              <p>An administrator must register the active office location and Permanent Office QR code before attendance is enabled.</p>
            </div>
          ) : (
            <>
              <p style={{ fontSize: '13px', color: '#475569', marginBottom: '10px', lineHeight: '1.5' }}>
                Target Office: <strong>{policy.officeName}</strong> • Permitted Radius: <strong>{policy.allowedRadiusMeters}m</strong> • Required GPS Accuracy: <strong>&le; {policy.maxGpsAccuracyMeters}m</strong>
              </p>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <span style={{ fontSize: '12.5px', color: '#475569' }}>Registered Office QR:</span>
                {officeQr.qrConfigured && officeQr.isActive ? (
                  <span className="emp-status-badge active" title={officeQr.qrLabel || 'Active Office Entrance QR'}>
                    Active ({officeQr.qrCodeId})
                  </span>
                ) : officeQr.qrConfigured && !officeQr.isActive ? (
                  <span className="emp-status-badge deactivated">
                    Deactivated by Admin ({officeQr.qrCodeId})
                  </span>
                ) : (
                  <span className="emp-status-badge pending-activation">
                    Not Issued Yet
                  </span>
                )}
              </div>

              <p style={{ fontSize: '13px', color: '#334155', marginBottom: '16px', lineHeight: '1.5' }}>
                {!officeQr.qrConfigured || !officeQr.isActive ? (
                  <span style={{ color: '#B91C1C', fontWeight: '500' }}>
                    {officeQr.qrConfigured
                      ? 'The Permanent Office QR code is currently deactivated by Admin. Scanning is temporarily disabled.'
                      : 'Admin has not issued the Permanent Office QR code yet.'}
                  </span>
                ) : currentStatus === 'Not Checked In' ? (
                  <>Choose <strong>Check In</strong> and scan the Permanent Office QR Code at the entrance to record today&apos;s arrival.</>
                ) : currentStatus === 'Checked In' ? (
                  <>You are currently <strong>Checked In</strong>. Choose <strong>Check Out</strong> and scan the Permanent Office QR Code when leaving.</>
                ) : (
                  <span style={{ color: '#15803D', fontWeight: '600' }}>
                    Today's attendance is completed (Checked In and Checked Out).
                  </span>
                )}
              </p>

              {/* Explicit Employee Choice: Check In vs Check Out */}
              <div className="emp-att-action-selector" role="radiogroup" aria-label="Select Attendance Action">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedAction === 'CHECK_IN'}
                  className={`emp-att-action-option ${selectedAction === 'CHECK_IN' ? 'active checkin' : ''}`}
                  onClick={() => chooseAttendanceAction('CHECK_IN')}
                  disabled={currentStatus !== 'Not Checked In' || submitting}
                >
                  <span className="emp-att-opt-title">Check In</span>
                  <small className="emp-att-opt-sub">
                    {todayRec?.checkInAt
                      ? `Recorded at ${formatTimeIst(todayRec.checkInAt)}`
                      : 'Start workday'}
                  </small>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedAction === 'CHECK_OUT'}
                  className={`emp-att-action-option ${selectedAction === 'CHECK_OUT' ? 'active checkout' : ''}`}
                  onClick={() => chooseAttendanceAction('CHECK_OUT')}
                  disabled={currentStatus !== 'Checked In' || submitting}
                >
                  <span className="emp-att-opt-title">Check Out</span>
                  <small className="emp-att-opt-sub">
                    {todayRec?.checkOutAt
                      ? `Recorded at ${formatTimeIst(todayRec.checkOutAt)}`
                      : currentStatus === 'Checked In'
                        ? 'End workday'
                        : 'Check In required first'}
                  </small>
                </button>
              </div>

              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '12px' }}>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ width: 'auto', padding: '11px 22px' }}
                  onClick={() => handleOpenScanOfficeQr(selectedAction)}
                  disabled={!officeQr.qrConfigured || !officeQr.isActive || currentStatus === 'Checked Out' || submitting}
                >
                  {currentStatus === 'Checked Out'
                    ? 'Attendance Completed Today'
                    : selectedAction === 'CHECK_OUT'
                      ? 'Scan Office QR to Check Out'
                      : 'Scan Office QR to Check In'}
                </button>
              </div>
              <p style={{ fontSize: '11.5px', color: '#64748B', marginTop: '12px', marginBottom: 0 }}>
                Signed in as <strong>{currentUser?.name || currentUser?.username || 'Employee'}</strong> — your account is identified securely from your session; raw GPS coordinates are verified server-side and never stored.
              </p>
            </>
          )}
        </div>
      </div>

      {/* Unified Permanent Office QR Scan Panel */}
      {scanPanelOpen && (
        <div className="card" style={{ marginTop: '20px', borderTop: '4px solid #2563EB' }}>
          <div className="form-title-row" style={{ marginBottom: '14px' }}>
            <div>
              <h3 style={{ margin: 0, color: '#0F172A' }}>
                Scan Permanent Office QR Code ({selectedAction === 'CHECK_OUT' ? 'Check Out' : 'Check In'})
              </h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#64748B' }}>
                {selectedAction === 'CHECK_OUT'
                  ? 'Selected Action: CHECK OUT — Step 1: Verify office GPS location • Step 2: Scan office QR code'
                  : 'Selected Action: CHECK IN — Step 1: Verify office GPS location • Step 2: Scan office QR code'}
              </p>
            </div>
            <button
              type="button"
              className="btn-close"
              onClick={() => {
                setScanPanelOpen(false);
                gpsCoordsRef.current = null;
                qrTokenRef.current = '';
                scanHandledRef.current = false;
                setAutoStatusNote('');
                setGpsCoords(null);
                setQrToken('');
                stopQrScanner();
              }}
            >
              Cancel
            </button>
          </div>

          {autoStatusNote && (
            <div className="emp-alert emp-alert-success" style={{ marginBottom: '12px' }}>
              <span>{autoStatusNote}</span>
            </div>
          )}

          <form onSubmit={handleSubmitVerification}>
            {/* Step 1: GPS Status */}
            <div className="emp-gps-step-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <strong>1. Device GPS Status:</strong>{' '}
                  {capturingGps && <span style={{ color: '#2563EB' }}>Requesting device GPS fix...</span>}
                  {!capturingGps && gpsCoords && (
                    <span style={{ color: isAccuracyValid ? '#15803D' : '#B91C1C', fontWeight: '600' }}>
                      Location acquired (Reported accuracy: {gpsCoords.accuracyMeters}m)
                    </span>
                  )}
                  {!capturingGps && !gpsCoords && !gpsError && <span>Waiting for location fix</span>}
                </div>
                <button
                  type="button"
                  className="btn-secondary-outline"
                  onClick={captureEmployeeLocation}
                  disabled={capturingGps}
                  style={{ padding: '6px 12px', fontSize: '12px' }}
                >
                  {capturingGps ? 'Capturing...' : 'Retry GPS Capture'}
                </button>
              </div>

              {gpsError && (
                <div className="settings-alert error" style={{ marginTop: '10px', marginBottom: 0 }}>
                  {gpsError}
                </div>
              )}

              {gpsCoords && !isAccuracyValid && (
                <div className="settings-alert error" style={{ marginTop: '10px', marginBottom: 0 }}>
                  Reported GPS accuracy ({gpsCoords.accuracyMeters}m) exceeds the {policy.maxGpsAccuracyMeters}m maximum limit. Move outdoors/near a window or retry with High Accuracy GPS enabled.
                </div>
              )}
            </div>

            {/* Step 2: QR Scan */}
            <div className="emp-qr-step-box" style={{ marginTop: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
                <strong>2. Permanent Office QR Scanner:</strong>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {!scannerActive ? (
                    <button
                      type="button"
                      className="btn-secondary-outline"
                      onClick={startQrScanner}
                      style={{ padding: '6px 12px', fontSize: '12px' }}
                    >
                      Open Camera Scanner
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary-outline"
                      onClick={stopQrScanner}
                      style={{ padding: '6px 12px', fontSize: '12px' }}
                    >
                      Stop Camera
                    </button>
                  )}
                  <label
                    className="btn-secondary-outline"
                    style={{ padding: '6px 12px', fontSize: '12px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                  >
                    Scan QR Image
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleScanQrImageFile}
                      style={{ display: 'none' }}
                    />
                  </label>
                </div>
              </div>

              {scannerError && (
                <div className="settings-alert error" style={{ marginBottom: '10px' }}>
                  {scannerError}
                </div>
              )}

              <div
                id="emp-qr-reader-region"
                style={{
                  width: '100%',
                  maxWidth: '320px',
                  minHeight: scannerActive ? '240px' : '0px',
                  margin: scannerActive ? '0 auto 14px auto' : '0 auto',
                  overflow: 'hidden',
                  borderRadius: '10px',
                }}
              />
              <div id="emp-qr-file-decoder" style={{ display: 'none' }} />

              <div className="form-group">
                <label>Scanned Office QR Code Value (Manual Fallback Only)</label>
                <input
                  type="text"
                  required
                  value={qrToken}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQrToken(val);
                    qrTokenRef.current = val;
                  }}
                  placeholder="Camera & QR Image scans auto-submit automatically; paste here only as manual fallback..."
                />
              </div>
            </div>

            <div style={{ marginTop: '14px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="submit"
                className="btn-secondary-outline"
                style={{ width: 'auto', padding: '9px 18px' }}
                disabled={submitting || capturingGps || !gpsCoords || !qrToken.trim()}
              >
                {submitting
                  ? 'Recording Attendance...'
                  : 'Submit Manual QR Fallback'}
              </button>
              <span style={{ fontSize: '12px', color: '#64748B' }}>
                No extra click needed after camera or QR image scan — attendance submits automatically once scanned and GPS is ready.
              </span>
            </div>
          </form>
        </div>
      )}

      {/* Employee's Own Attendance History (Read-Only) */}
      {historyList.length > 0 && (
        <div className="card" style={{ marginTop: '20px' }}>
          <h3 style={{ margin: '0 0 12px 0', color: '#0F172A' }}>Recent Attendance Summary</h3>
          <div className="table-responsive">
            <table className="formal-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Check-In Time</th>
                  <th>Arrival Status</th>
                  <th>Check-Out Time</th>
                  <th>Departure Status</th>
                  <th>Working Duration</th>
                </tr>
              </thead>
              <tbody>
                {historyList.map((h) => (
                  <tr key={h.id}>
                    <td style={{ fontWeight: '600' }}>{h.attendanceDate}</td>
                    <td>{formatTimeIst(h.checkInAt)}</td>
                    <td>
                      {h.checkInAt ? (
                        <span className={`emp-status-badge ${h.arrivalStatus === 'Late' ? 'deactivated' : 'active'}`}>
                          {h.arrivalStatus}
                        </span>
                      ) : '—'}
                    </td>
                    <td>{formatTimeIst(h.checkOutAt)}</td>
                    <td>
                      {h.checkOutAt ? (
                        <span className={`emp-status-badge ${h.departureStatus === 'Early' ? 'pending-activation' : 'active'}`}>
                          {h.departureStatus}
                        </span>
                      ) : 'Pending'}
                    </td>
                    <td><strong>{h.workingDurationLabel || '—'}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Employee's Own Verification History */}
      <div className="card" style={{ marginTop: '20px' }}>
        <h3 style={{ margin: '0 0 12px 0', color: '#0F172A' }}>Your Attendance Verification History</h3>
        {verifications.length === 0 ? (
          <p style={{ fontSize: '13px', color: '#64748B' }}>No verification attempts recorded yet.</p>
        ) : (
          <div className="table-responsive">
            <table className="formal-table">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Outcome</th>
                  <th>Distance From Office</th>
                  <th>GPS Accuracy</th>
                  <th>Failure Reason</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {verifications.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <span className={`emp-status-badge ${v.eventType === 'CHECK_OUT' ? 'pending-activation' : 'active'}`}>
                        {v.eventType === 'CHECK_OUT' ? 'Check Out (CHECK_OUT)' : 'Check In (CHECK_IN)'}
                      </span>
                    </td>
                    <td>
                      <span className={`emp-status-badge ${v.verificationStatus === 'VERIFIED' ? 'active' : 'deactivated'}`}>
                        {v.verificationStatus}
                      </span>
                    </td>
                    <td>{v.distanceFromOfficeMeters !== null ? `${v.distanceFromOfficeMeters} m` : '—'}</td>
                    <td>{v.gpsAccuracyMeters ? `${v.gpsAccuracyMeters} m` : '—'}</td>
                    <td style={{ fontSize: '12px', color: '#B91C1C' }}>{v.failureReason || '—'}</td>
                    <td style={{ fontSize: '12px' }}>{new Date(v.verifiedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
