import { useState, useEffect } from 'react';
import axios from 'axios';
import { AnimatePresence, motion } from 'motion/react';
import AdminDashboard from './components/AdminDashboard';
import UserDashboard from './components/UserDashboard';
import LandingPage from './components/LandingPage';
import AuthModal from './components/AuthModal';
import { WORKLY_EASE } from './components/MotionPrimitives';
import { API_BASE_URL } from './config';
import {
  ADMIN_TAB_PATHS,
  EMPLOYEE_TAB_PATHS,
  matchRoute,
  navigateTo,
  normalizePathname,
} from './utils/spaRouter';
import './App.css';

const AUTH_TOKEN_KEY = 'aimv_auth_token';
const INTENDED_ROUTE_KEY = 'aimv_intended_route';

function NotFoundView({ currentPath, currentUser, onGoHome, onGoBack }) {
  const portalLabel =
    currentUser?.role === 'admin'
      ? 'Return to Admin Dashboard'
      : currentUser?.role === 'user'
        ? 'Return to Employee Portal'
        : 'Return to Home Page';

  return (
    <div className="modal-overlay" style={{ position: 'fixed', inset: 0, background: '#F8FAFC', zIndex: 10 }}>
      <div
        className="card"
        style={{
          maxWidth: '520px',
          width: '92%',
          padding: '36px 32px',
          textAlign: 'center',
          borderTop: '4px solid #242052',
        }}
      >
        <div
          style={{
            fontSize: '42px',
            fontWeight: '800',
            color: '#242052',
            letterSpacing: '-1px',
            marginBottom: '8px',
          }}
        >
          404
        </div>
        <h2 style={{ margin: '0 0 8px 0', fontSize: '20px', color: '#0F172A' }}>
          Page Not Found
        </h2>
        <p style={{ margin: '0 0 20px 0', fontSize: '14px', color: '#64748B', lineHeight: '1.5' }}>
          The requested route <code>{currentPath}</code> does not exist in the AIMV Tech Portal.
        </p>
        <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-primary"
            style={{ width: 'auto', padding: '10px 20px' }}
            onClick={onGoHome}
          >
            {portalLabel}
          </button>
          <button
            type="button"
            className="btn-secondary-outline"
            style={{ padding: '10px 18px' }}
            onClick={onGoBack}
          >
            Go Back
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [currentUser, setCurrentUser] = useState(null);
  const [restoringSession, setRestoringSession] = useState(() => Boolean(localStorage.getItem(AUTH_TOKEN_KEY)));
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname || '/');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalPortal, setAuthModalPortal] = useState('user');
  const [adminOnly, setAdminOnly] = useState(false);
  const [initialRegisterMode, setInitialRegisterMode] = useState(false);
  const [resetToken, setResetToken] = useState(() => {
    const path = normalizePathname(window.location.pathname);
    const params = new URLSearchParams(window.location.search);
    if (path === '/reset-password') return params.get('token') || '';
    return params.get('resetToken') || '';
  });

  // Sync browser Back / Forward navigation (popstate)
  useEffect(() => {
    const handlePopState = () => {
      const nextPath = window.location.pathname || '/';
      setCurrentPath(nextPath);
      const normalized = normalizePathname(nextPath);
      const params = new URLSearchParams(window.location.search);
      if (normalized === '/reset-password') {
        setResetToken(params.get('token') || '');
      } else {
        setResetToken(params.get('resetToken') || '');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Verify & restore authenticated session from localStorage token on initial mount / page refresh
  useEffect(() => {
    const savedToken = localStorage.getItem(AUTH_TOKEN_KEY);
    if (!savedToken) {
      setRestoringSession(false);
      return;
    }

    let cancelled = false;
    axios.defaults.headers.common['Authorization'] = `Bearer ${savedToken}`;
    axios
      .get(`${API_BASE_URL}/auth/me`)
      .then((res) => {
        if (cancelled) return;
        if (res.data && res.data.role) {
          setCurrentUser({ ...res.data, token: savedToken });
        } else {
          localStorage.removeItem(AUTH_TOKEN_KEY);
          delete axios.defaults.headers.common['Authorization'];
        }
      })
      .catch(() => {
        if (cancelled) return;
        localStorage.removeItem(AUTH_TOKEN_KEY);
        delete axios.defaults.headers.common['Authorization'];
        setCurrentUser(null);
      })
      .finally(() => {
        if (!cancelled) setRestoringSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const route = matchRoute(currentPath);

  // Enforce route guards, protected route redirects & login modal prompts
  // IMPORTANT: Public root `/` ALWAYS renders the Landing Page without automatic dashboard redirects.
  useEffect(() => {
    if (restoringSession || resetToken) return;

    if (route.kind === 'public') {
      setIsAuthModalOpen(false);
      return;
    }

    if (!currentUser) {
      if (route.kind === 'admin' || route.kind === 'employee') {
        sessionStorage.setItem(INTENDED_ROUTE_KEY, route.path);
        const needAdmin = route.kind === 'admin';
        setAuthModalPortal(needAdmin ? 'admin' : 'user');
        setAdminOnly(needAdmin);
        setInitialRegisterMode(false);
        setIsAuthModalOpen(true);
      } else if (route.kind === 'login') {
        setAuthModalPortal(route.portal);
        setAdminOnly(Boolean(route.adminOnly));
        setInitialRegisterMode(Boolean(route.registerMode));
        setIsAuthModalOpen(true);
      }
      return;
    }

    // Authenticated role-based route protection & dedicated portal login handling
    if (route.kind === 'login') {
      if (currentUser.role === 'admin' && route.portal === 'admin') {
        navigateTo('/admin/dashboard', { replace: true });
        return;
      }
      if (currentUser.role === 'user' && route.portal === 'user' && !route.registerMode) {
        navigateTo('/user/dashboard', { replace: true });
        return;
      }
      setAuthModalPortal(route.portal);
      setAdminOnly(Boolean(route.adminOnly));
      setInitialRegisterMode(Boolean(route.registerMode));
      setIsAuthModalOpen(true);
      return;
    }

    if (currentUser.role === 'admin' && route.kind === 'employee') {
      navigateTo('/admin/dashboard', { replace: true });
    } else if (currentUser.role === 'user' && route.kind === 'admin') {
      navigateTo('/user/dashboard', { replace: true });
    }
  }, [restoringSession, currentUser, route.kind, route.path, route.portal, route.adminOnly, route.registerMode, resetToken]);

  const handleCloseReset = () => {
    setResetToken('');
    setIsAuthModalOpen(false);
    navigateTo('/', { replace: true });
  };

  const handleResetSuccessNavigate = (resetResult) => {
    const targetRole = resetResult?.role === 'admin' ? 'admin' : 'user';
    setResetToken('');
    setAuthModalPortal(targetRole);
    setAdminOnly(targetRole === 'admin');
    setInitialRegisterMode(false);
    setIsAuthModalOpen(true);
    navigateTo(targetRole === 'admin' ? '/admin/login' : '/login', { replace: true });
  };

  const applyAuthenticatedUser = (user) => {
    if (user?.token) {
      localStorage.setItem(AUTH_TOKEN_KEY, user.token);
      axios.defaults.headers.common['Authorization'] = `Bearer ${user.token}`;
    }
    setCurrentUser(user);
    setIsAuthModalOpen(false);

    const intended = sessionStorage.getItem(INTENDED_ROUTE_KEY);
    sessionStorage.removeItem(INTENDED_ROUTE_KEY);

    if (intended) {
      const intendedMatch = matchRoute(intended);
      if (user?.role === 'admin' && intendedMatch.kind === 'admin') {
        navigateTo(intendedMatch.path, { replace: true });
        return;
      }
      if (user?.role === 'user' && intendedMatch.kind === 'employee') {
        navigateTo(intendedMatch.path, { replace: true });
        return;
      }
    }

    navigateTo(user?.role === 'admin' ? '/admin/dashboard' : '/user/dashboard', { replace: true });
  };

  const handleOpenAuth = (portal = 'user', isOnlyAdmin = false, isRegister = false) => {
    const isAdm = isOnlyAdmin || portal === 'admin';
    if (isAdm && currentUser?.role === 'admin') {
      navigateTo('/admin/dashboard');
      return;
    }
    if (!isAdm && !isRegister && currentUser?.role === 'user') {
      navigateTo('/user/dashboard');
      return;
    }

    const targetPath = isAdm ? '/admin/login' : isRegister ? '/register' : '/login';
    setAuthModalPortal(isAdm ? 'admin' : portal);
    setAdminOnly(isAdm);
    setInitialRegisterMode(Boolean(isRegister));
    setIsAuthModalOpen(true);
    navigateTo(targetPath);
  };

  const handleCloseAuth = () => {
    setIsAuthModalOpen(false);
    if (route.kind === 'login' || (!currentUser && (route.kind === 'admin' || route.kind === 'employee'))) {
      navigateTo('/', { replace: true });
    }
  };

  const handleLoginSuccess = (user) => {
    applyAuthenticatedUser(user);
  };

  const handleLogout = () => {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    sessionStorage.removeItem(INTENDED_ROUTE_KEY);
    delete axios.defaults.headers.common['Authorization'];
    setCurrentUser(null);
    navigateTo('/', { replace: true });
  };

  useEffect(() => {
    if (currentUser?.token) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${currentUser.token}`;
    } else if (!restoringSession) {
      delete axios.defaults.headers.common['Authorization'];
    }
  }, [currentUser, restoringSession]);

  if (restoringSession && (route.kind === 'admin' || route.kind === 'employee')) {
    return (
      <div className="workly-session-loader">
        <motion.div
          className="workly-session-card"
          initial={{ opacity: 0, scale: 0.96, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.25, ease: WORKLY_EASE }}
        >
          <div className="emp-spinner" />
          <span>Restoring secure session...</span>
        </motion.div>
      </div>
    );
  }

  if (resetToken) {
    return (
      <>
        <LandingPage onOpenAuth={handleOpenAuth} currentUser={currentUser} onLogout={handleLogout} />
        <AuthModal
          isOpen={true}
          onClose={handleCloseReset}
          initialPortal={authModalPortal}
          adminOnly={adminOnly}
          initialRegisterMode={false}
          initialResetToken={resetToken}
          onResetCompleted={handleResetSuccessNavigate}
          onLoginSuccess={handleLoginSuccess}
        />
      </>
    );
  }

  const pageTransitionProps = {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -6 },
    transition: { duration: 0.22, ease: WORKLY_EASE },
  };

  if (route.kind === 'not_found') {
    const fallbackHome =
      currentUser?.role === 'admin'
        ? '/admin/dashboard'
        : currentUser?.role === 'user'
          ? '/user/dashboard'
          : '/';
    return (
      <AnimatePresence mode="wait">
        <motion.div key="page-not-found" {...pageTransitionProps}>
          <NotFoundView
            currentPath={route.path}
            currentUser={currentUser}
            onGoHome={() => navigateTo(fallbackHome)}
            onGoBack={() => window.history.back()}
          />
        </motion.div>
      </AnimatePresence>
    );
  }

  const activeSurfaceKey =
    currentUser?.role === 'admin' && route.kind === 'admin'
      ? 'portal-admin'
      : currentUser?.role === 'user' && route.kind === 'employee'
        ? 'portal-user'
        : 'portal-landing';

  return (
    <AnimatePresence mode="wait">
      {activeSurfaceKey === 'portal-admin' ? (
        <motion.div key="portal-admin" {...pageTransitionProps}>
          <AdminDashboard
            adminUser={currentUser}
            onUpdateAdmin={(updated) => {
              if (updated?.token) {
                localStorage.setItem(AUTH_TOKEN_KEY, updated.token);
                axios.defaults.headers.common['Authorization'] = `Bearer ${updated.token}`;
              }
              setCurrentUser((prev) => ({
                ...prev,
                ...(updated?.user || updated),
                ...(updated?.token ? { token: updated.token } : {}),
              }));
            }}
            onLogout={handleLogout}
            routeTab={route.tab || 'dashboard'}
            onNavigateTab={(tab) => navigateTo(ADMIN_TAB_PATHS[tab] || '/admin/dashboard')}
          />
        </motion.div>
      ) : activeSurfaceKey === 'portal-user' ? (
        <motion.div key="portal-user" {...pageTransitionProps}>
          <UserDashboard
            userEmail={currentUser.email}
            currentUser={currentUser}
            onLogout={handleLogout}
            routeTab={route.tab || 'tasks'}
            onNavigateSection={(sec) => navigateTo(EMPLOYEE_TAB_PATHS[sec] || '/user/dashboard')}
          />
        </motion.div>
      ) : (
        <motion.div key="portal-landing" {...pageTransitionProps}>
          <LandingPage onOpenAuth={handleOpenAuth} currentUser={currentUser} onLogout={handleLogout} />
          <AuthModal
            isOpen={isAuthModalOpen}
            onClose={handleCloseAuth}
            initialPortal={authModalPortal}
            adminOnly={adminOnly}
            initialRegisterMode={initialRegisterMode}
            initialResetToken={resetToken}
            onResetCompleted={handleResetSuccessNavigate}
            onLoginSuccess={handleLoginSuccess}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
