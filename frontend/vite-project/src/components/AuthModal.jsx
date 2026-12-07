import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { AnimatePresence, motion } from 'motion/react';
import { API_BASE_URL } from '../config';
import PasswordInputField from './PasswordInputField';
import { AnimatedStatusBanner, WORKLY_EASE } from './MotionPrimitives';

export default function AuthModal({
  isOpen,
  onClose,
  initialPortal = 'user',
  adminOnly = false,
  initialRegisterMode = false,
  initialResetToken = '',
  onResetCompleted,
  onLoginSuccess,
}) {
  const [loginPortal, setLoginPortal] = useState(adminOnly ? 'admin' : initialPortal);
  const [isRegisterMode, setIsRegisterMode] = useState(initialRegisterMode);
  const [viewMode, setViewMode] = useState(initialResetToken ? 'reset' : 'auth'); // 'auth' | 'forgot' | 'reset'

  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [department, setDepartment] = useState('IT');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // First-Login Password Reset State
  const [mustResetPassword, setMustResetPassword] = useState(false);
  const [tempUser, setTempUser] = useState(null);
  const [currentTempPassword, setCurrentTempPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Self-Service Forgot / Reset Password State
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [resetVerifyLoading, setResetVerifyLoading] = useState(false);
  const [resetVerifyError, setResetVerifyError] = useState('');
  const [resetTargetAccount, setResetTargetAccount] = useState(null);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const preservePostResetRef = useRef(false);

  // Sync portal & reset token when modal opens or props change
  useEffect(() => {
    if (!isOpen) return;

    setLoginPortal(adminOnly ? 'admin' : initialPortal);
    setIsRegisterMode(adminOnly || initialResetToken ? false : Boolean(initialRegisterMode));

    if (initialResetToken) {
      setViewMode('reset');
      setMustResetPassword(false);
      setError('');
      setSuccessMsg('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setResetVerifyError('');
      setResetTargetAccount(null);
      return;
    }

    if (preservePostResetRef.current) {
      preservePostResetRef.current = false;
      setViewMode('auth');
      setMustResetPassword(false);
      return;
    }

    setViewMode('auth');
    setMustResetPassword(false);
    setError('');
    setSuccessMsg('');
    setName('');
    setUsername('');
    setEmail('');
    setPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setForgotIdentifier('');
  }, [isOpen, initialPortal, adminOnly, initialRegisterMode, initialResetToken]);

  // Verify email reset token whenever viewing 'reset' mode
  useEffect(() => {
    if (!isOpen || !initialResetToken || viewMode !== 'reset') return;

    let cancelled = false;
    setResetVerifyLoading(true);
    setResetVerifyError('');
    setResetTargetAccount(null);

    axios
      .post(`${API_BASE_URL}/auth/verify-reset-token`, { token: initialResetToken })
      .then((res) => {
        if (cancelled) return;
        if (res.data?.valid && res.data?.account) {
          setResetTargetAccount(res.data.account);
        } else {
          setResetVerifyError(res.data?.error || 'Invalid or expired password reset link.');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setResetVerifyError(err.response?.data?.error || 'Invalid or expired password reset link.');
      })
      .finally(() => {
        if (!cancelled) setResetVerifyLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, initialResetToken, viewMode]);

  // Keyboard escape listener to close modal
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Prevent background scroll when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  const openForgotPasswordView = () => {
    setError('');
    setSuccessMsg('');
    const currentEmail = email.trim();
    setForgotIdentifier(currentEmail.includes('@') ? currentEmail : '');
    setViewMode('forgot');
  };

  const returnToSignIn = () => {
    setError('');
    setSuccessMsg('');
    setViewMode('auth');
    setIsRegisterMode(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setIsSubmitting(true);

    try {
      if (!adminOnly && isRegisterMode && loginPortal === 'user') {
        const res = await axios.post(`${API_BASE_URL}/register`, {
          name,
          username,
          email,
          contactNumber: phoneNumber,
          department,
          password,
        });
        setSuccessMsg(
          res.data?.message ||
            'Your registration has been submitted successfully. Your account is awaiting admin approval. You will be able to access the portal once your account has been approved.'
        );
        setIsRegisterMode(false);
        setPassword('');
        setUsername('');
        setPhoneNumber('');
      } else {
        const targetPortal = adminOnly ? 'admin' : loginPortal;
        const res = await axios.post(`${API_BASE_URL}/login`, {
          email: email.trim(),
          password,
        });

        if (res.data.role !== targetPortal) {
          setError(
            targetPortal === 'admin'
              ? 'Access denied: This account is registered as a Team Member. Please use the Get Started portal.'
              : 'Access denied: This is an Admin account. Please use the Admin Portal.'
          );
          setIsSubmitting(false);
          return;
        }

        // If employee is logging in for the first time with temporary credentials
        if (res.data.mustChangePassword) {
          setTempUser(res.data);
          setCurrentTempPassword(password);
          setMustResetPassword(true);
          setError('');
          setSuccessMsg('Welcome to Workly! Because this is your first login, please set a new secure permanent password.');
          setIsSubmitting(false);
          return;
        }

        onLoginSuccess(res.data);
      }
    } catch (err) {
      console.error('Sign in error:', err);
      if (err.response?.data?.error) {
        setError(err.response.data.error);
      } else if (err.message === 'Network Error' || !err.response) {
        setError('Cannot connect to backend server. Please verify the backend service is running.');
      } else {
        setError(err.message || 'Something went wrong during sign in');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotPasswordSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');

    const cleanEmail = forgotIdentifier.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      setError('Please enter a valid registered email address.');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await axios.post(`${API_BASE_URL}/auth/forgot-password`, {
        email: cleanEmail,
        portal: adminOnly ? 'admin' : loginPortal,
      });
      setSuccessMsg(
        res.data?.message ||
          'If that email address is registered with an active account, password reset instructions have been sent.'
      );
    } catch (err) {
      setError(
        err.response?.data?.error ||
          'Unable to send password reset instructions right now. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetHasMinLen = resetNewPassword.length >= 8;
  const resetHasLetter = /[A-Za-z]/.test(resetNewPassword);
  const resetHasNumber = /\d/.test(resetNewPassword);
  const resetPasswordStrong = resetHasMinLen && resetHasLetter && resetHasNumber;

  const handleCompleteResetSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');

    if (!resetPasswordStrong) {
      setError('Password must be at least 8 characters long and include both letters and numbers.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError('New password and confirm password do not match.');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await axios.post(`${API_BASE_URL}/auth/reset-password`, {
        token: initialResetToken,
        newPassword: resetNewPassword,
        confirmPassword: resetConfirmPassword,
      });

      const updatedEmail = res.data?.email || resetTargetAccount?.email || '';
      setEmail(updatedEmail);
      setPassword('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setSuccessMsg(
        res.data?.message ||
          'Your password has been reset successfully. Please sign in with your new password.'
      );
      preservePostResetRef.current = true;

      if (onResetCompleted) {
        onResetCompleted(res.data);
      } else {
        setViewMode('auth');
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to reset password. Please request a new link.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetPasswordSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');

    if (newPassword.length < 6) {
      setError('New permanent password must be at least 6 characters long.');
      return;
    }

    if (newPassword !== confirmNewPassword) {
      setError('New password and confirm password do not match.');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await axios.post(`${API_BASE_URL}/auth/first-login-change-password`, {
        email: tempUser?.email || email.trim(),
        currentPassword: currentTempPassword || password,
        newPassword,
        confirmPassword: confirmNewPassword,
      });

      setSuccessMsg(res.data.message || 'Password updated successfully! Entering dashboard...');
      setTimeout(() => {
        onLoginSuccess(res.data.user || tempUser);
      }, 1000);
    } catch (err) {
      console.error('Password reset error:', err);
      setError(err.response?.data?.error || 'Failed to update password.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="auth-modal-overlay"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: WORKLY_EASE }}
        >
          <motion.div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, scale: 0.96, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ duration: 0.25, ease: WORKLY_EASE }}
          >
        {/* Close Button */}
        <button
          type="button"
          className="auth-modal-close"
          onClick={onClose}
          aria-label="Close dialog"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>

        {/* Modal Brand Header */}
        <div className="auth-modal-header">
          <div className="auth-modal-logo">
            <svg width="34" height="34" viewBox="0 0 40 40" fill="none">
              <rect width="40" height="40" rx="10" fill="#F87524" />
              <rect x="9" y="10" width="10" height="8" rx="2" fill="#FFFFFF" />
              <rect x="9" y="22" width="10" height="8" rx="2" fill="#242052" />
              <rect x="22" y="10" width="9" height="20" rx="2" fill="#FFFFFF" />
              <path d="M24.5 19.5L26.2 21.2L29.5 17.5" stroke="#F87524" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="auth-modal-brand-name">Workly</span>
          </div>
          <span className="auth-modal-badge">
            {viewMode === 'reset'
              ? 'Password Recovery'
              : adminOnly
                ? 'Administrator Portal'
                : 'Member Workspace'}
          </span>
        </div>

        {mustResetPassword ? (
          <div className="auth-first-reset-container">
            <div className="auth-modal-title-group">
              <span className="first-login-pill">First-Time Account Setup</span>
              <h2>Set Permanent Password</h2>
              <p className="subtitle">
                Welcome to Workly{tempUser?.name ? `, ${tempUser.name}` : ''}! For security, please replace your temporary password with a new permanent password to access your dashboard.
              </p>
            </div>

            {error && <div className="alert error">{error}</div>}
            {successMsg && <div className="alert success">{successMsg}</div>}

            <form onSubmit={handleResetPasswordSubmit} className="auth-form auth-modal-form">
              <PasswordInputField
                label="Current Temporary Password"
                placeholder="Enter temporary password"
                value={currentTempPassword}
                onChange={(e) => setCurrentTempPassword(e.target.value)}
                autoComplete="current-password"
              />

              <PasswordInputField
                label={
                  <>
                    New Permanent Password <span className="required-star">*</span>
                  </>
                }
                placeholder="Min 6 characters (e.g. MySecret#2026)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                minLength={6}
                autoComplete="new-password"
              />

              <PasswordInputField
                label={
                  <>
                    Confirm Permanent Password <span className="required-star">*</span>
                  </>
                }
                placeholder="Re-type new permanent password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                minLength={6}
                autoComplete="new-password"
              />

              <button
                type="submit"
                disabled={isSubmitting}
                className="btn-primary full-width auth-modal-submit"
              >
                {isSubmitting ? 'Securing Account...' : 'Set Password & Enter Dashboard ->'}
              </button>
            </form>
          </div>
        ) : viewMode === 'forgot' ? (
          <div className="auth-forgot-container">
            <div className="auth-modal-title-group">
              <h2>Reset Your Password</h2>
              <p className="subtitle">
                Enter your registered email address and we&apos;ll send a single-use password reset link valid for 30 minutes.
              </p>
            </div>

            {error && <div className="alert error">{error}</div>}
            {successMsg && <div className="alert success">{successMsg}</div>}

            <form onSubmit={handleForgotPasswordSubmit} className="auth-form auth-modal-form">
              <div className="input-group">
                <label>{adminOnly ? 'Registered Admin Email' : 'Registered Email Address'}</label>
                <input
                  type="email"
                  placeholder={adminOnly ? 'admin@company.com' : 'you@company.com'}
                  value={forgotIdentifier}
                  onChange={(e) => setForgotIdentifier(e.target.value)}
                  required
                  disabled={isSubmitting}
                  autoComplete="email"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className={
                  adminOnly
                    ? 'btn-admin full-width auth-modal-submit'
                    : 'btn-primary full-width auth-modal-submit'
                }
              >
                {isSubmitting ? 'Sending Reset Link...' : 'Send Password Reset Link'}
              </button>
            </form>

            <div className="auth-modal-back-row">
              <button type="button" className="auth-back-link" onClick={returnToSignIn}>
                &larr; Back to Sign In
              </button>
            </div>
          </div>
        ) : viewMode === 'reset' ? (
          <div className="auth-reset-token-container">
            <div className="auth-modal-title-group">
              <h2>Create New Password</h2>
              <p className="subtitle">
                Choose a strong new password (at least 8 characters with letters and numbers) for your AIMV Tech account.
              </p>
            </div>

            {resetVerifyLoading ? (
              <div style={{ textAlign: 'center', padding: '28px 12px', color: '#64748B', fontSize: '14px' }}>
                Verifying your password reset link...
              </div>
            ) : resetVerifyError ? (
              <>
                <div className="alert error">{resetVerifyError}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '14px' }}>
                  <button
                    type="button"
                    className="btn-primary full-width"
                    onClick={() => {
                      setResetVerifyError('');
                      setError('');
                      setViewMode('forgot');
                    }}
                  >
                    Request a New Reset Link
                  </button>
                  <button type="button" className="auth-back-link" onClick={returnToSignIn}>
                    &larr; Back to Sign In
                  </button>
                </div>
              </>
            ) : (
              <>
                {resetTargetAccount && (
                  <div className="auth-reset-account-pill">
                    Resetting password for <strong>{resetTargetAccount.name}</strong> ({resetTargetAccount.email})
                  </div>
                )}

                {error && <div className="alert error">{error}</div>}
                {successMsg && <div className="alert success">{successMsg}</div>}

                <form onSubmit={handleCompleteResetSubmit} className="auth-form auth-modal-form">
                  <PasswordInputField
                    label={
                      <>
                        New Password <span className="required-star">*</span>
                      </>
                    }
                    placeholder="At least 8 chars (letters & numbers)"
                    value={resetNewPassword}
                    onChange={(e) => setResetNewPassword(e.target.value)}
                    minLength={8}
                    disabled={isSubmitting}
                    autoComplete="new-password"
                  />

                  <div className="password-strength-checklist" aria-live="polite">
                    <span className={`password-strength-rule ${resetHasMinLen ? 'met' : ''}`}>
                      {resetHasMinLen ? '✓' : '○'} 8+ characters
                    </span>
                    <span className={`password-strength-rule ${resetHasLetter ? 'met' : ''}`}>
                      {resetHasLetter ? '✓' : '○'} At least 1 letter
                    </span>
                    <span className={`password-strength-rule ${resetHasNumber ? 'met' : ''}`}>
                      {resetHasNumber ? '✓' : '○'} At least 1 number
                    </span>
                  </div>

                  <PasswordInputField
                    label={
                      <>
                        Confirm New Password <span className="required-star">*</span>
                      </>
                    }
                    placeholder="Re-type your new password"
                    value={resetConfirmPassword}
                    onChange={(e) => setResetConfirmPassword(e.target.value)}
                    minLength={8}
                    disabled={isSubmitting}
                    autoComplete="new-password"
                  />

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="btn-primary full-width auth-modal-submit"
                  >
                    {isSubmitting ? 'Updating Password...' : 'Update Password & Return to Sign In'}
                  </button>
                </form>

                <div className="auth-modal-back-row">
                  <button type="button" className="auth-back-link" onClick={returnToSignIn}>
                    &larr; Back to Sign In
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            {/* User Sign In / Create Account Sub-tabs (Only in Member Mode) */}
            {!adminOnly && (
              <div className="auth-tabs auth-modal-subtabs">
                <button
                  type="button"
                  className={!isRegisterMode ? 'tab active' : 'tab'}
                  onClick={() => {
                    setIsRegisterMode(false);
                    setError('');
                  }}
                >
                  {!isRegisterMode && (
                    <motion.span
                      layoutId="authModalTabIndicator"
                      className="auth-tab-pill-bg"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    />
                  )}
                  <span style={{ position: 'relative', zIndex: 1 }}>Sign In</span>
                </button>
                <button
                  type="button"
                  className={isRegisterMode ? 'tab active' : 'tab'}
                  onClick={() => {
                    setIsRegisterMode(true);
                    setError('');
                  }}
                >
                  {isRegisterMode && (
                    <motion.span
                      layoutId="authModalTabIndicator"
                      className="auth-tab-pill-bg"
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    />
                  )}
                  <span style={{ position: 'relative', zIndex: 1 }}>Create Account</span>
                </button>
              </div>
            )}

            <AnimatePresence mode="wait">
              <motion.div
                key={adminOnly ? 'admin-form' : isRegisterMode ? 'register-form' : 'login-form'}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.2, ease: WORKLY_EASE }}
              >
                <div className="auth-modal-title-group">
                  <h2>
                    {adminOnly
                      ? 'Administrator Sign In'
                      : isRegisterMode
                      ? 'Create Member Account'
                      : 'Team Member Sign In'}
                  </h2>
                  <p className="subtitle">
                    {adminOnly
                      ? 'Sign in with administrative credentials to manage department operations'
                      : isRegisterMode
                      ? 'Register with your team handle to view and update assignments'
                      : 'Enter your credentials to access your assigned tasks'}
                  </p>
                </div>

                <AnimatePresence>
                  {error && (
                    <AnimatedStatusBanner key="auth-err" type="error" style={{ marginBottom: 14 }}>
                      {error}
                    </AnimatedStatusBanner>
                  )}
                  {successMsg && (
                    <AnimatedStatusBanner key="auth-ok" type="success" style={{ marginBottom: 14 }}>
                      {successMsg}
                    </AnimatedStatusBanner>
                  )}
                </AnimatePresence>

                <form onSubmit={handleSubmit} className="auth-form auth-modal-form">
              {!adminOnly && isRegisterMode && (
                <>
                  <div className="input-group">
                    <label>Full Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Alex Rivera"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>

                  <div className="input-group">
                    <label>Username</label>
                    <input
                      type="text"
                      placeholder="e.g. alex.rivera (unique handle)"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      required
                    />
                  </div>

                  <div className="input-group">
                    <label>Phone Number</label>
                    <input
                      type="tel"
                      placeholder="e.g. +91 98765 43210"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                    />
                  </div>

                  <div className="input-group">
                    <label>Department</label>
                    <select
                      className="formal-select"
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                    >
                      <option value="IT">IT (Information Technology)</option>
                      <option value="HRD">HRD (Human Resource Development)</option>
                      <option value="Finance">Finance</option>
                      <option value="Marketing">Marketing</option>
                    </select>
                  </div>
                </>
              )}

              <div className="input-group">
                <label>{adminOnly ? 'Admin Email' : isRegisterMode ? 'Email Address' : 'Work Email or Username'}</label>
                <input
                  type={adminOnly || isRegisterMode ? 'email' : 'text'}
                  placeholder={
                    adminOnly
                      ? 'admin@workly.com'
                      : isRegisterMode
                      ? 'alex@company.com'
                      : 'alex.rivera or alex@company.com'
                  }
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <PasswordInputField
                label="Password"
                labelRight={
                  !isRegisterMode ? (
                    <button
                      type="button"
                      className="auth-forgot-link"
                      onClick={openForgotPasswordView}
                    >
                      Forgot password?
                    </button>
                  ) : null
                }
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isRegisterMode ? 'new-password' : 'current-password'}
              />

              <button
                type="submit"
                disabled={isSubmitting}
                className={
                  adminOnly
                    ? 'btn-admin full-width auth-modal-submit'
                    : 'btn-primary full-width auth-modal-submit'
                }
              >
                {isSubmitting
                  ? 'Authenticating...'
                  : adminOnly
                  ? 'Sign In as Admin'
                  : isRegisterMode
                  ? 'Create Account'
                  : 'Sign In as User'}
              </button>
            </form>

            {adminOnly ? (
              <div className="demo-hint auth-modal-hint">
                <span>Administrator Access:</span> Sign in with your verified administrator email and password.
              </div>
            ) : !isRegisterMode ? (
              <div className="demo-hint auth-modal-hint">
                <span>Team Member Access:</span> Sign in using your registered email or username.
              </div>
            ) : null}
              </motion.div>
            </AnimatePresence>
          </>
        )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
