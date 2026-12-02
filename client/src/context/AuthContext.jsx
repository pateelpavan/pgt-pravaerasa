import React, { createContext, useContext, useState, useEffect } from 'react';
import { api } from '../services/api';

const AuthContext = createContext(null);

function readInitialSession() {
  try {
    // Clean up legacy shared token keys so role-isolated sessions stay clean
    const legacyToken = localStorage.getItem('ptg_token');
    const legacyUserRaw = localStorage.getItem('ptg_user');
    if (legacyToken && legacyUserRaw) {
      try {
        const parsedLegacy = JSON.parse(legacyUserRaw);
        if (parsedLegacy?.role === 'admin' && !localStorage.getItem('ptg_admin_token')) {
          localStorage.setItem('ptg_admin_token', legacyToken);
          localStorage.setItem('ptg_admin_user', legacyUserRaw);
        } else if (parsedLegacy?.role === 'client' && !localStorage.getItem('ptg_client_token')) {
          localStorage.setItem('ptg_client_token', legacyToken);
          localStorage.setItem('ptg_client_user', legacyUserRaw);
        }
      } catch {
        // Ignore malformed legacy storage
      }
      localStorage.removeItem('ptg_token');
      localStorage.removeItem('ptg_user');
    }

    const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
    const tabRole = sessionStorage.getItem('ptg_tab_role');

    // If this tab is on /admin or explicitly an admin tab, load admin session only
    if (pathname.startsWith('/admin') || tabRole === 'admin') {
      const adminToken = localStorage.getItem('ptg_admin_token');
      const adminUserRaw = localStorage.getItem('ptg_admin_user');
      if (adminToken && adminUserRaw) {
        sessionStorage.setItem('ptg_tab_role', 'admin');
        return { token: adminToken, user: JSON.parse(adminUserRaw) };
      }
      return { token: null, user: null };
    }

    // If this tab is on /dashboard or explicitly a client tab, load client session only
    if (pathname.startsWith('/dashboard') || tabRole === 'client') {
      const clientToken = localStorage.getItem('ptg_client_token');
      const clientUserRaw = localStorage.getItem('ptg_client_user');
      if (clientToken && clientUserRaw) {
        sessionStorage.setItem('ptg_tab_role', 'client');
        return { token: clientToken, user: JSON.parse(clientUserRaw) };
      }
      return { token: null, user: null };
    }

    // Default public routes: restore client session if present, else admin session
    const clientToken = localStorage.getItem('ptg_client_token');
    const clientUserRaw = localStorage.getItem('ptg_client_user');
    if (clientToken && clientUserRaw) {
      return { token: clientToken, user: JSON.parse(clientUserRaw) };
    }

    const adminToken = localStorage.getItem('ptg_admin_token');
    const adminUserRaw = localStorage.getItem('ptg_admin_user');
    if (adminToken && adminUserRaw) {
      return { token: adminToken, user: JSON.parse(adminUserRaw) };
    }
  } catch {
    // Ignore storage read errors
  }
  return { token: null, user: null };
}

function saveSessionForRole(token, user) {
  if (user.role === 'admin') {
    localStorage.setItem('ptg_admin_token', token);
    localStorage.setItem('ptg_admin_user', JSON.stringify(user));
    sessionStorage.setItem('ptg_tab_role', 'admin');
  } else {
    localStorage.setItem('ptg_client_token', token);
    localStorage.setItem('ptg_client_user', JSON.stringify(user));
    sessionStorage.setItem('ptg_tab_role', 'client');
  }
}

export function AuthProvider({ children }) {
  const initial = readInitialSession();
  const [user, setUser] = useState(initial.user);
  const [token, setToken] = useState(initial.token);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function verifySession() {
      if (!token) {
        setLoading(false);
        return;
      }

      try {
        const res = await api.getMe();
        if (res && res.user) {
          setUser(res.user);
          saveSessionForRole(token, res.user);
        }
      } catch (err) {
        console.warn('Session verification failed, logging out:', err.message);
        logout(user?.role);
      } finally {
        setLoading(false);
      }
    }

    verifySession();
  }, [token]);

  const login = async (email, password) => {
    const res = await api.login({ email, password });
    if (res.token && res.user) {
      saveSessionForRole(res.token, res.user);
      setToken(res.token);
      setUser(res.user);
      return res.user;
    }
    throw new Error('Invalid server response');
  };

  const register = async (formData) => {
    const res = await api.register(formData);
    if (res.token && res.user) {
      saveSessionForRole(res.token, res.user);
      setToken(res.token);
      setUser(res.user);
      return res.user;
    }
    throw new Error('Registration failed');
  };

  const logout = (roleOverride = null) => {
    const activeRole = roleOverride || user?.role || sessionStorage.getItem('ptg_tab_role');
    if (activeRole === 'admin') {
      localStorage.removeItem('ptg_admin_token');
      localStorage.removeItem('ptg_admin_user');
    } else if (activeRole === 'client') {
      localStorage.removeItem('ptg_client_token');
      localStorage.removeItem('ptg_client_user');
    } else {
      localStorage.removeItem('ptg_admin_token');
      localStorage.removeItem('ptg_admin_user');
      localStorage.removeItem('ptg_client_token');
      localStorage.removeItem('ptg_client_user');
    }
    sessionStorage.removeItem('ptg_tab_role');
    setToken(null);
    setUser(null);
  };

  const updateCurrentUser = (updatedFields) => {
    setUser((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, ...updatedFields };
      if (updated.role === 'admin') {
        localStorage.setItem('ptg_admin_user', JSON.stringify(updated));
      } else {
        localStorage.setItem('ptg_client_user', JSON.stringify(updated));
      }
      return updated;
    });
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        isAuthenticated: !!token && !!user,
        isAdmin: user?.role === 'admin',
        isClient: user?.role === 'client',
        login,
        register,
        logout,
        updateCurrentUser
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
