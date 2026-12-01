import { useState, useEffect } from 'react';
import axios from 'axios';
import AdminDashboard from './components/AdminDashboard';
import UserDashboard from './components/UserDashboard';
import LandingPage from './components/LandingPage';
import AuthModal from './components/AuthModal';
import AccountActivationModal from './components/AccountActivationModal';
import './App.css';

export default function App() {
  const [currentUser, setCurrentUser] = useState(null);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalPortal, setAuthModalPortal] = useState('user');
  const [adminOnly, setAdminOnly] = useState(false);
  const [initialRegisterMode, setInitialRegisterMode] = useState(false);
  const [activationToken, setActivationToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('activate') || params.get('token') || '';
  });

  const handleCloseActivation = () => {
    setActivationToken('');
    window.history.replaceState({}, document.title, window.location.pathname);
  };

  const handleActivationLoginSuccess = (user) => {
    if (user?.token) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${user.token}`;
    }
    setCurrentUser(user);
    setActivationToken('');
    window.history.replaceState({}, document.title, window.location.pathname);
  };

  const handleOpenAuth = (portal = 'user', isOnlyAdmin = false, isRegister = false) => {
    const isAdm = isOnlyAdmin || portal === 'admin';
    setAuthModalPortal(isAdm ? 'admin' : portal);
    setAdminOnly(isAdm);
    setInitialRegisterMode(isRegister);
    setIsAuthModalOpen(true);
  };

  const handleCloseAuth = () => {
    setIsAuthModalOpen(false);
  };

  const handleLoginSuccess = (user) => {
    if (user?.token) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${user.token}`;
    }
    setCurrentUser(user);
    setIsAuthModalOpen(false);
  };

  const handleLogout = () => {
    delete axios.defaults.headers.common['Authorization'];
    setCurrentUser(null);
  };

  useEffect(() => {
    if (currentUser?.token) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${currentUser.token}`;
    } else {
      delete axios.defaults.headers.common['Authorization'];
    }
  }, [currentUser]);

  if (activationToken) {
    return (
      <>
        <LandingPage onOpenAuth={handleOpenAuth} />
        <AccountActivationModal
          token={activationToken}
          onClose={handleCloseActivation}
          onSuccessLogin={handleActivationLoginSuccess}
        />
      </>
    );
  }

  if (currentUser?.role === 'admin') {
    return (
      <AdminDashboard
        adminUser={currentUser}
        onUpdateAdmin={setCurrentUser}
        onLogout={handleLogout}
      />
    );
  }

  if (currentUser?.role === 'user') {
    return (
      <UserDashboard
        userEmail={currentUser.email}
        currentUser={currentUser}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <>
      <LandingPage onOpenAuth={handleOpenAuth} />
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={handleCloseAuth}
        initialPortal={authModalPortal}
        adminOnly={adminOnly}
        initialRegisterMode={initialRegisterMode}
        onLoginSuccess={handleLoginSuccess}
      />
    </>
  );
}
