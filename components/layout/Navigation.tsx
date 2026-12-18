'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const workspaceLinks = [
  { name: 'Overview', href: '/dashboard' },
  { name: 'Journeys', href: '/journeys' },
  { name: 'Documents', href: '/documents' },
  { name: 'Profile', href: '/profile' },
];

export function Navigation({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  return (
    <header className="raasta-nav account-navigation">
      <Link href="/" className="raasta-logo"><span className="raasta-mark">R</span><span>RAASTA</span></Link>
      <nav className="raasta-navlinks" aria-label={signedIn ? 'Workspace' : 'Account'}>
        {signedIn ? workspaceLinks.map(link => (
          <Link key={link.href} href={link.href} aria-current={pathname.startsWith(link.href) ? 'page' : undefined}
            className={pathname.startsWith(link.href) ? 'active' : ''}>{link.name}</Link>
        )) : <Link href="/login">Log in</Link>}
      </nav>
      <Link href={signedIn ? '/journeys/new' : '/signup'} className="sketch-button">
        {signedIn ? 'Create journey →' : 'Sign up →'}
      </Link>
    </header>
  );
}
