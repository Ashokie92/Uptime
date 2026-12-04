import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getUser, sessionCookie } from '../../src/auth';
import { Brand } from '../brand';
import { SignOutButton } from './sign-out';

export const metadata:Metadata={title:'Dashboard',robots:{index:false,follow:false}};
export const dynamic='force-dynamic';

export default async function DashboardLayout({children}:{children:React.ReactNode}) {
  const user=await getUser((await cookies()).get(sessionCookie)?.value);
  if (!user) redirect('/sign-in');
  return <><header className="topbar"><div className="shell topbar-inner"><Brand/><div className="account"><span>{user.email}</span><SignOutButton/></div></div></header>
    <main className="shell dashboard">{children}</main></>;
}
