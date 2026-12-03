"use client"

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { NzilaAppShell } from '@nzila/platform-shell'

/** The dashboard's OperationalShell owns main-content; public pages use the platform shell's landmark. */
export function UnionEyesAppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const dashboardOwnsMain = /(?:^|\/)dashboard(?:\/|$)/.test(pathname ?? '')
  return <NzilaAppShell moduleId="union-eyes" contentLandmark={dashboardOwnsMain ? 'none' : 'main'}>{children}</NzilaAppShell>
}
