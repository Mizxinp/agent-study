import { Suspense, type ReactNode } from 'react';
import { LabProvider } from '../client';

export default async function Layout({ children, params }: {
  children: ReactNode;
  params: Promise<{ scenario: string }>;
}) {
  const { scenario } = await params;
  return <Suspense><LabProvider scenario={decodeURIComponent(scenario)}>{children}</LabProvider></Suspense>;
}
