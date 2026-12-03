// Lightweight native History API router for AIMV Tech Employee Management Portal
// Maps valid Admin, Employee, and Public routes cleanly and flags invalid URLs for 404.

export const ADMIN_TAB_PATHS = {
  dashboard: '/admin/dashboard',
  accessRequests: '/admin/access-requests',
  attendance: '/admin/attendance',
  leaves: '/admin/leave-management',
  performance: '/admin/employee-performance',
  departments: '/admin/departments',
  directory: '/admin/employee-directory',
  documents: '/admin/employee-documents',
  allocation: '/admin/task-allocation',
  submissions: '/admin/work-submissions',
};

export const EMPLOYEE_TAB_PATHS = {
  personal: '/employee/profile',
  tasks: '/user/dashboard',
  documents: '/employee/documents',
  attendance: '/employee/attendance',
  leaves: '/employee/my-leaves',
  performance: '/employee/my-performance',
};

const PATH_TO_ADMIN_TAB = {
  '/admin': 'dashboard',
  '/admin/': 'dashboard',
  '/admin/dashboard': 'dashboard',
  '/admin/access-requests': 'accessRequests',
  '/admin/requests': 'accessRequests',
  '/admin/attendance': 'attendance',
  '/admin/attendance-logs': 'attendance',
  '/admin/leave-management': 'leaves',
  '/admin/leaves': 'leaves',
  '/admin/employee-performance': 'performance',
  '/admin/performance': 'performance',
  '/admin/departments': 'departments',
  '/admin/employee-directory': 'directory',
  '/admin/employees': 'directory',
  '/admin/employee-documents': 'documents',
  '/admin/documents': 'documents',
  '/admin/task-allocation': 'allocation',
  '/admin/work-submissions': 'submissions',
};

const PATH_TO_EMPLOYEE_TAB = {
  '/user': 'tasks',
  '/user/dashboard': 'tasks',
  '/employee': 'personal',
  '/employee/': 'personal',
  '/employee/profile': 'personal',
  '/employee/personal': 'personal',
  '/employee/assigned-tasks': 'tasks',
  '/employee/tasks': 'tasks',
  '/employee/documents': 'documents',
  '/employee/task-documents': 'documents',
  '/employee/attendance': 'attendance',
  '/employee/my-leaves': 'leaves',
  '/employee/leaves': 'leaves',
  '/employee/my-performance': 'performance',
  '/employee/performance': 'performance',
};

export function normalizePathname(rawPath = '/') {
  if (!rawPath) return '/';
  const cleaned = rawPath.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  return cleaned.toLowerCase();
}

export function matchRoute(rawPath = window.location.pathname) {
  const path = normalizePathname(rawPath);

  if (path === '/') {
    return { kind: 'public', page: 'landing', path };
  }
  if (path === '/reset-password') {
    return { kind: 'public', page: 'reset-password', path };
  }
  if (path === '/login') {
    return { kind: 'login', portal: 'user', adminOnly: false, registerMode: false, path };
  }
  if (path === '/register') {
    return { kind: 'login', portal: 'user', adminOnly: false, registerMode: true, path };
  }
  if (path === '/admin/login') {
    return { kind: 'login', portal: 'admin', adminOnly: true, registerMode: false, path };
  }
  if (PATH_TO_ADMIN_TAB[path]) {
    return { kind: 'admin', tab: PATH_TO_ADMIN_TAB[path], path };
  }
  if (PATH_TO_EMPLOYEE_TAB[path]) {
    return { kind: 'employee', tab: PATH_TO_EMPLOYEE_TAB[path], path };
  }

  return { kind: 'not_found', path };
}

export function navigateTo(targetPath, { replace = false } = {}) {
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === targetPath) return;
  if (replace) {
    window.history.replaceState({}, '', targetPath);
  } else {
    window.history.pushState({}, '', targetPath);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
}
