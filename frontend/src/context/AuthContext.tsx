import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, createSseConnection, getStoredToken, setStoredToken } from '../api/client';
import type { NotificationItem, UserProfile } from '../types';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  notifications: NotificationItem[];
  unreadCount: number;
  liveVersion: number;
  lastEventType: string | null;
  refreshUser: () => Promise<void>;
  refreshNotifications: () => Promise<void>;
  markNotificationRead: (id: number) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  loginWithToken: (token: string, profile: UserProfile) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [liveVersion, setLiveVersion] = useState(0);
  const [lastEventType, setLastEventType] = useState<string | null>(null);

  const refreshNotifications = useCallback(async () => {
    if (!getStoredToken()) return;
    try {
      const data = await apiFetch<{ notifications: NotificationItem[]; unreadCount: number }>('/notifications');
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshUser = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch<{ user: UserProfile }>('/auth/me');
      setUser(data.user);
      await refreshNotifications();
    } catch {
      setStoredToken(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [refreshNotifications]);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  // Connect real-time SSE + fallback polling + focus sync
  useEffect(() => {
    if (!user) return;

    const closeSse = createSseConnection((eventName) => {
      setLastEventType(eventName);
      setLiveVersion((v) => v + 1);
      void refreshNotifications();
    });

    const onFocus = () => {
      setLiveVersion((v) => v + 1);
      void refreshNotifications();
    };
    window.addEventListener('focus', onFocus);

    const fallbackPoll = setInterval(() => {
      setLiveVersion((v) => v + 1);
      void refreshNotifications();
    }, 30000);

    return () => {
      closeSse();
      window.removeEventListener('focus', onFocus);
      clearInterval(fallbackPoll);
    };
  }, [user, refreshNotifications]);

  const loginWithToken = (token: string, profile: UserProfile) => {
    setStoredToken(token);
    setUser(profile);
    void refreshNotifications();
  };

  const logout = () => {
    setStoredToken(null);
    setUser(null);
    setNotifications([]);
    setUnreadCount(0);
  };

  const markNotificationRead = async (id: number) => {
    await apiFetch(`/notifications/${id}/read`, { method: 'POST' });
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
  };

  const markAllNotificationsRead = async () => {
    await apiFetch('/notifications/read-all', { method: 'POST' });
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
    setUnreadCount(0);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        notifications,
        unreadCount,
        liveVersion,
        lastEventType,
        refreshUser,
        refreshNotifications,
        markNotificationRead,
        markAllNotificationsRead,
        loginWithToken,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
