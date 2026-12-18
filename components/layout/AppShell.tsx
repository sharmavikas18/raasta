// RAASTA App Shell Layout Component — PRD §6, §19, §21
'use client';

import React from 'react';
import { Navigation } from './Navigation';

interface AppShellProps {
  children: React.ReactNode;
  signedIn: boolean;
}

export const AppShell: React.FC<AppShellProps> = ({ children, signedIn }) => {
  return (
    <div className="notebook-shell">
      <Navigation signedIn={signedIn} />
      <main className="notebook-main">{children}</main>
    </div>
  );
};
