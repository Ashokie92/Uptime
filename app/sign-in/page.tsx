import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getUser, sessionCookie } from '../../src/auth';
import { Brand } from '../brand';
import AccessForm from '../access-form';

export const metadata:Metadata={title:'Sign in'};

export default async function SignIn() {
  const session=(await cookies()).get(sessionCookie)?.value;
  if (await getUser(session)) redirect('/dashboard');
  return <><header className="topbar"><div className="shell topbar-inner"><Brand/></div></header>
    <main className="shell centered"><AccessForm mode="sign-in"/></main></>;
}
