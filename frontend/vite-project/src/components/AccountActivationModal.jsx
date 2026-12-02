import { useState, useEffect } from 'react';
import axios from 'axios';
import { BACKEND_URL } from '../config';

export default function AccountActivationModal({ token, onClose, onSuccessLogin, onRedirectToLogin }) {
  const [loading, setLoading] = useState(true);
  const [verifyError, setVerifyError] = useState('');
  const [employee, setEmployee] = useState(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  useEffect(() => {
    if (!token) {
      setVerifyError('Activation token is missing. Please use the link provided in your onboarding email.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setVerifyError('');

    axios
      .get(`${BACKEND_URL}/api/auth/verify-activation-token?token=${encodeURIComponent(token)}`)
      .then((res) => {
        if (res.data && res.data.valid) {
          setEmployee(res.data.employee);
        } else {
          setVerifyError(res.data.error || 'This activation link is invalid or has expired.');
        }
      })
      .catch((err) => {
        const msg = err.response?.data?.error || 'Failed to verify activation link. Please contact AIMV Tech HR.';
        setVerifyError(msg);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [token]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitError('');

    if (!password || password.length < 6) {
      setSubmitError('Password must be at least 6 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setSubmitError('Passwords do not match. Please re-type your confirmation password.');
      return;
    }

    try {
      setSubmitting(true);
      const res = await axios.post(`${BACKEND_URL}/api/auth/activate-account`, {
        token,
        newPassword: password,
        confirmPassword,
      });

      setSuccessMsg('Account activated successfully! Redirecting you to the Employee Login page...');

      setTimeout(() => {
        if (onRedirectToLogin) {
          onRedirectToLogin(res.data?.user || null);
        } else if (res.data?.user && onSuccessLogin) {
          onSuccessLogin(res.data.user);
        } else {
          onClose();
        }
      }, 1500);
    } catch (err) {
      setSubmitError(err.response?.data?.error || 'Failed to activate account. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="auth-modal-card activate-modal-card" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="auth-modal-header">
          <div>
            <h2 className="auth-brand-title">AIMV Tech</h2>
            <p className="auth-modal-subtitle">Employee Account Activation</p>
          </div>
          <button type="button" className="auth-modal-close" onClick={onClose} title="Close">
            Close
          </button>
        </div>

        <div className="auth-modal-body">
          {loading && (
            <div style={{ textAlign: 'center', padding: '36px 16px' }}>
              <div className="emp-spinner" style={{ margin: '0 auto 16px auto' }} />
              <p style={{ color: '#64748B', fontSize: '14px' }}>Verifying your secure activation link...</p>
            </div>
          )}

          {!loading && verifyError && (
            <div className="activate-error-box" style={{ padding: '24px 16px', textAlign: 'center' }}>
              <div
                style={{
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FCA5A5',
                  borderRadius: '6px',
                  padding: '16px',
                  color: '#991B1B',
                  fontSize: '14px',
                  marginBottom: '20px',
                  lineHeight: '1.5',
                }}
              >
                {verifyError}
              </div>
              <p style={{ color: '#64748B', fontSize: '13px', marginBottom: '20px' }}>
                If you believe this is an error, please reach out to your HR administrator to issue a new activation email.
              </p>
              <button
                type="button"
                className="btn-primary"
                onClick={onClose}
                style={{ padding: '10px 24px', fontSize: '14px', width: 'auto' }}
              >
                Return to Login
              </button>
            </div>
          )}

          {!loading && !verifyError && employee && (
            <>
              {successMsg ? (
                <div style={{ textAlign: 'center', padding: '32px 16px' }}>
                  <div
                    style={{
                      backgroundColor: '#F0FDF4',
                      border: '1px solid #86EFAC',
                      borderRadius: '6px',
                      padding: '16px',
                      color: '#166534',
                      fontSize: '14px',
                      fontWeight: '600',
                      marginBottom: '16px',
                    }}
                  >
                    {successMsg}
                  </div>
                  <p style={{ color: '#64748B', fontSize: '13px' }}>Redirecting to the Employee Login page...</p>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="auth-form">
                  <div
                    style={{
                      backgroundColor: '#F8FAFC',
                      border: '1px solid #E2E8F0',
                      borderRadius: '6px',
                      padding: '14px 16px',
                      marginBottom: '20px',
                    }}
                  >
                    <p style={{ margin: '0 0 6px 0', fontSize: '14px', fontWeight: '700', color: '#0F172A' }}>
                      Welcome, {employee.name}!
                    </p>
                    <p style={{ margin: 0, fontSize: '13px', color: '#475569', lineHeight: '1.4' }}>
                      Official Email: <strong>{employee.email}</strong><br />
                      Username: <strong>@{employee.username}</strong>
                    </p>
                  </div>

                  <p style={{ fontSize: '13px', color: '#334155', marginBottom: '16px', lineHeight: '1.5' }}>
                    Please create your permanent secure password to complete account activation.
                  </p>

                  {submitError && (
                    <div
                      style={{
                        backgroundColor: '#FEF2F2',
                        border: '1px solid #FCA5A5',
                        borderRadius: '6px',
                        padding: '10px 14px',
                        color: '#991B1B',
                        fontSize: '13px',
                        marginBottom: '16px',
                      }}
                    >
                      {submitError}
                    </div>
                  )}

                  <div className="form-group" style={{ marginBottom: '16px' }}>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', color: '#334155', marginBottom: '6px' }}>
                      Create Permanent Password <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <div className="password-input-wrapper">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        className="password-input-with-toggle"
                        required
                        placeholder="Minimum 6 characters"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={submitting}
                        style={{ width: '100%', padding: '10px 42px 10px 12px', fontSize: '14px', borderRadius: '6px', border: '1px solid #CBD5E1' }}
                      />
                      <button
                        type="button"
                        className="password-toggle-btn"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        title={showPassword ? 'Hide password' : 'Show password'}
                        disabled={submitting}
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>

                  <div className="form-group" style={{ marginBottom: '22px' }}>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', color: '#334155', marginBottom: '6px' }}>
                      Confirm Password <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <div className="password-input-wrapper">
                      <input
                        type={showConfirmPassword ? 'text' : 'password'}
                        className="password-input-with-toggle"
                        required
                        placeholder="Re-type your password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        disabled={submitting}
                        style={{ width: '100%', padding: '10px 42px 10px 12px', fontSize: '14px', borderRadius: '6px', border: '1px solid #CBD5E1' }}
                      />
                      <button
                        type="button"
                        className="password-toggle-btn"
                        onClick={() => setShowConfirmPassword((prev) => !prev)}
                        aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                        title={showConfirmPassword ? 'Hide password' : 'Show password'}
                        disabled={submitting}
                      >
                        {showConfirmPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="btn-auth-submit"
                    disabled={submitting}
                    style={{
                      width: '100%',
                      padding: '12px',
                      fontSize: '14px',
                      fontWeight: '700',
                      backgroundColor: '#2563EB',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      cursor: submitting ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {submitting ? 'Activating Account...' : 'Activate Account & Access Portal'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
