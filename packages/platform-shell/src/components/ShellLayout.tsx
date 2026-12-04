'use client';

import { type ReactNode } from 'react';
import { useShell } from '../context/provider';
import { GlobalNav } from './GlobalNav';

export interface ShellLayoutProps {
  children: ReactNode;
  /** Slot for a module-specific sidebar. */
  moduleSidebar?: ReactNode;
  /** Hide the global nav (e.g. for auth pages). */
  hideNav?: boolean;
  /** A module with its own main landmark supplies its content as a neutral container. */
  contentLandmark?: 'main' | 'none';
}

export function ShellLayout({ children, moduleSidebar, hideNav, contentLandmark = 'main' }: ShellLayoutProps) {
  const { user } = useShell();
  const Content = contentLandmark === 'none' ? 'div' : 'main';
  const showNav = !hideNav && !!user;

  return (
    <div className="flex h-screen overflow-hidden bg-gray-50">
      {showNav && <GlobalNav />}
      {showNav && moduleSidebar && (
        <aside className="hidden w-64 border-r border-gray-200 bg-white lg:block">
          {moduleSidebar}
        </aside>
      )}
      <Content className="flex-1 overflow-y-auto">{children}</Content>
    </div>
  );
}
