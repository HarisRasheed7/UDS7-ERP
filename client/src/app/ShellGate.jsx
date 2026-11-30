'use client';

import { usePathname } from 'next/navigation';
import { isPublicAuthRoute } from '../config/routes.config';
import { AppShell } from '../layouts';

export function ShellGate({ children }) {
  const pathname = usePathname();
  if (isPublicAuthRoute(pathname)) {
    return children;
  }
  return <AppShell>{children}</AppShell>;
}
