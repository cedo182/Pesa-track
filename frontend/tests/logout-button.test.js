// PesaTrack LogoutButton component tests
//
// Covers:
//   - Logout button visibility on authenticated pages
//   - Clicking Logout invokes the existing logout() from AuthProvider
//   - Successful logout redirects to /login
//   - Logout processing prevents repeated submissions
//   - Button is not rendered when unauthenticated
//
// Uses Vitest, @testing-library/react. Mocks ../app/lib/auth and next/navigation.
// Does not modify backend files, authentication logic, or financial data.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(),
}));

vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
}));

import { useAuth } from "../app/lib/auth";
import { useRouter } from "next/navigation";
import { LogoutButton } from "../app/components/LogoutButton";

const mockUseAuth = useAuth;
const mockUseRouter = useRouter;
const mockPush = vi.fn();
const mockLogout = vi.fn().mockResolvedValue(undefined);

const setupAuth = (overrides = {}) => {
  mockUseAuth.mockReturnValue({
    isAuthenticated: true,
    logout: mockLogout,
    ...overrides,
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPush.mockClear();
  mockLogout.mockClear();
  mockLogout.mockResolvedValue(undefined);
  mockUseRouter.mockReturnValue({ push: mockPush });
  setupAuth();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LogoutButton", () => {
  it("renders a clearly labelled Logout button when authenticated", () => {
    render(React.createElement(LogoutButton));
    expect(screen.getByRole("button", { name: /logout/i })).toBeInTheDocument();
  });

  it("has the logout-button CSS class (touch-friendly sizing)", () => {
    render(React.createElement(LogoutButton));
    const button = screen.getByRole("button", { name: /logout/i });
    expect(button.className).toContain("logout-button");
  });

  it("does not render when unauthenticated", () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false, logout: mockLogout });
    const { container } = render(React.createElement(LogoutButton));
    expect(container.querySelector("button")).toBeNull();
  });

  it("invokes the existing logout() from AuthProvider on click", async () => {
    render(React.createElement(LogoutButton));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /logout/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /logout/i }));
    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
    });
  });

  it("redirects to /login after logout completes", async () => {
    render(React.createElement(LogoutButton));
    fireEvent.click(screen.getByRole("button", { name: /logout/i }));
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/login");
    });
  });

  it("waits for logout() to complete before redirecting", async () => {
    let resolveLogout;
    mockLogout.mockImplementation(
      () =>
        new Promise((res) => {
          resolveLogout = res;
        })
    );

    render(React.createElement(LogoutButton));
    fireEvent.click(screen.getByRole("button", { name: /logout/i }));

    // Before logout resolves, router.push should NOT have been called
    expect(mockPush).not.toHaveBeenCalled();

    await resolveLogout();
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/login");
    });
  });

  it("prevents repeated clicks while logout is processing", async () => {
    let resolveLogout;
    mockLogout.mockImplementation(
      () =>
        new Promise((res) => {
          resolveLogout = res;
        })
    );

    render(React.createElement(LogoutButton));
    const button = screen.getByRole("button", { name: /logout/i });

    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);

    // logout() should only be called once
    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
    });

    await resolveLogout();
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledTimes(1);
    });
  });

  it("shows 'Signing out…' while logout is in progress", async () => {
    let resolveLogout;
    mockLogout.mockImplementation(
      () =>
        new Promise((res) => {
          resolveLogout = res;
        })
    );

    render(React.createElement(LogoutButton));
    fireEvent.click(screen.getByRole("button", { name: /logout/i }));

    expect(screen.getByRole("button", { name: /signing out/i })).toBeInTheDocument();

    await resolveLogout();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /signing out/i })).not.toBeInTheDocument();
    });
  });

  it("is disabled while logout is processing", async () => {
    let resolveLogout;
    mockLogout.mockImplementation(
      () =>
        new Promise((res) => {
          resolveLogout = res;
        })
    );

    render(React.createElement(LogoutButton));
    const button = screen.getByRole("button", { name: /logout/i });

    fireEvent.click(button);
    expect(button).toBeDisabled();

    await resolveLogout();
    await waitFor(() => {
      expect(button).not.toBeDisabled();
    });
  });
});
