// @vitest-environment jsdom
/**
 * The sign-in, sign-up and password pages share AuthPageLayout. It used to show "SOC 2 Compliant", "PIPEDA Ready" and
 * "End-to-End Encrypted" badges to every visitor. No SOC 2 attestation, privacy compliance assessment or end-to-end
 * encryption exists (the server reads case data). An assurance claim on a public page must have evidence on file,
 * so the layout shows none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import AuthPageLayout from '../auth-page-layout';
import { LoginForm } from '../login-form';
import { OrganizationProvider } from '@/contexts/organization-context';

const identity = vi.hoisted(() => ({ userId: null as string | null, isSignedIn: false, isLoaded: true }));
vi.mock('@nzila/platform-auth/entra/client', () => ({ useAuth: () => identity, signInWithEntra: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/en-CA/sign-in' }));

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock('next/image', () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock('framer-motion', async () => {
  const React = await import('react');
  const tags = new Map<string, ReturnType<typeof React.forwardRef<HTMLElement, Record<string, unknown>>>>();
  const tag = (name: string) => {
    const cached = tags.get(name);
    if (cached) return cached;
    const Motion = React.forwardRef<HTMLElement, Record<string, unknown>>(({ children, initial: _i, animate: _a, transition: _t, ...rest }, ref) =>
      React.createElement(name, { ...rest, ref }, children as React.ReactNode),
    );
    Motion.displayName = `motion.${name}`;
    tags.set(name, Motion);
    return Motion;
  };
  return { motion: new Proxy({}, { get: (_target, name: string) => tag(name) }) };
});

beforeEach(() => { Object.assign(identity, { userId: null, isSignedIn: false, isLoaded: true }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('AuthPageLayout assurance claims', () => {
  it('shows no certification, compliance or encryption badge', () => {
    const { container } = render(
      <OrganizationProvider><AuthPageLayout appName="Union Eyes" tagline="A decision system for labour leadership">
        <form aria-label="sign in" />
      </AuthPageLayout></OrganizationProvider>,
    );
    const text = container.textContent ?? '';
    for (const claim of [/SOC\s*2/i, /PIPEDA/i, /end-to-end encrypt/i, /ISO\s*27001/i, /certified/i, /compliant/i]) {
      expect(text).not.toMatch(claim);
    }
  });
});


function signInPage() {
  return <OrganizationProvider>
    <AuthPageLayout appName="Union Eyes" tagline="A decision system for labour leadership">
      <LoginForm />
    </AuthPageLayout>
  </OrganizationProvider>;
}

describe('AuthPageLayout identity readiness', () => {
  it('withholds real login inputs through delayed auth resolution, then preserves accepted input and the real login request', async () => {
    identity.isLoaded = false;
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({ ok: false, status: 401, json: async () => ({ error: 'Invalid email or password' }) }));
    vi.stubGlobal('fetch', fetch);
    const view = render(signInPage());
    // Effects have run; local form hydration cannot authorize input before the keyed parent resolves.
    expect(await screen.findByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByLabelText('email')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('password')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'footerPrivacy' })).toBeVisible();
    identity.isLoaded = true;
    view.rerender(signInPage());
    const email = await screen.findByLabelText('email');
    const password = screen.getByLabelText('password');
    fireEvent.change(email, { target: { value: 'owned@example.invalid' } });
    view.rerender(signInPage());
    expect(email).toHaveValue('owned@example.invalid');
    fireEvent.change(password, { target: { value: 'Owned-fixture-password' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'signIn' })).toBeEnabled());
    fireEvent.submit(password.closest('form')!);
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => url === '/api/auth/login')).toBe(true));
    const login = fetch.mock.calls.find(([url]) => url === '/api/auth/login');
    expect(JSON.parse(login?.[1]?.body as string)).toEqual({ email: 'owned@example.invalid', password: 'Owned-fixture-password' });
    // The route's English refusal is shown through the page's own translation key (translations are key-identity here).
    expect(await screen.findByRole('alert')).toHaveTextContent('invalidCredentials');
  });

  it('retains identity invalidation: accepted drafts are discarded when the actual parent identity changes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, text: async () => 'Authentication required', json: async () => ({ error: 'Authentication required' }) })));
    const view = render(signInPage());
    const email = await screen.findByLabelText('email');
    fireEvent.change(email, { target: { value: 'previous@example.invalid' } });
    Object.assign(identity, { userId: 'new-subject', isSignedIn: true });
    view.rerender(signInPage());
    expect(await screen.findByLabelText('email')).toHaveValue('');
    expect(screen.getByLabelText('password')).toHaveValue('');
    // Sign-out also creates the existing fresh epoch; no stale draft or authorization is carried over.
    fireEvent.change(screen.getByLabelText('email'), { target: { value: 'new@example.invalid' } });
    Object.assign(identity, { userId: null, isSignedIn: false });
    view.rerender(signInPage());
    expect(await screen.findByLabelText('email')).toHaveValue('');
  });
});
