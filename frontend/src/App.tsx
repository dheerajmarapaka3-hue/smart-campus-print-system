import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppShell } from './components/AppShell';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { StudentDashboard } from './pages/student/StudentDashboard';
import { NewOrderPage } from './pages/student/NewOrderPage';
import { OrderDetailPage } from './pages/student/OrderDetailPage';
import { ShopkeeperDashboard } from './pages/shopkeeper/ShopkeeperDashboard';
import { AdminDashboard } from './pages/admin/AdminDashboard';
import type { UserRole } from './types';

function RoleGate({ allowed, children }: { allowed: UserRole[]; children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return <div style={{ padding: 40, textAlign: 'center', color: '#475569' }}>Loading session...</div>;
  }
  if (!user) return <Navigate to="/login" replace />;
  if (!allowed.includes(user.role)) {
    const dest = user.role === 'shopkeeper' ? '/shopkeeper' : user.role === 'admin' ? '/admin' : '/student';
    return <Navigate to={dest} replace />;
  }
  return <AppShell>{children}</AppShell>;
}

function HomeRedirect() {
  const { user, loading } = useAuth();
  if (loading) return <div style={{ padding: 40, textAlign: 'center' }}>Loading...</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'shopkeeper') return <Navigate to="/shopkeeper" replace />;
  if (user.role === 'admin') return <Navigate to="/admin" replace />;
  return <Navigate to="/student" replace />;
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />

          <Route
            path="/student"
            element={
              <RoleGate allowed={['student']}>
                <StudentDashboard />
              </RoleGate>
            }
          />
          <Route
            path="/student/new-order"
            element={
              <RoleGate allowed={['student']}>
                <NewOrderPage />
              </RoleGate>
            }
          />
          <Route
            path="/student/orders/:orderId"
            element={
              <RoleGate allowed={['student']}>
                <OrderDetailPage />
              </RoleGate>
            }
          />

          <Route
            path="/shopkeeper"
            element={
              <RoleGate allowed={['shopkeeper']}>
                <ShopkeeperDashboard />
              </RoleGate>
            }
          />

          <Route
            path="/admin"
            element={
              <RoleGate allowed={['admin']}>
                <AdminDashboard />
              </RoleGate>
            }
          />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
