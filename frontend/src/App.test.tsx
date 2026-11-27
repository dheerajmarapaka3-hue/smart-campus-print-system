import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { LoginPage } from './pages/auth/LoginPage';
import { ShopStatusBadge, StatusBadge } from './components/StatusBadge';

describe('HITAM Smart Campus Print Frontend UI', () => {
  it('renders login page with student registration link and clear value proposition', () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </AuthProvider>
    );

    expect(screen.getByText(/HITAM Smart Campus Print/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Email Address/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Create Student Account/i })).toBeInTheDocument();
  });

  it('renders clear semantic order and shop status badges', () => {
    render(
      <div>
        <StatusBadge status="awaiting_payment" />
        <StatusBadge status="ready_for_pickup" />
        <ShopStatusBadge status="paused" />
      </div>
    );

    expect(screen.getByText(/Accepted — Pay Now/i)).toBeInTheDocument();
    expect(screen.getByText(/Ready for Pickup/i)).toBeInTheDocument();
    expect(screen.getByText(/Orders Temporarily Paused/i)).toBeInTheDocument();
  });
});
