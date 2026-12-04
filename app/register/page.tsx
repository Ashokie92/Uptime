import type { Metadata } from 'next';
import { Brand } from '../brand';
import AccessForm from '../access-form';

export const metadata:Metadata={title:'Register'};

export default function Register() {
  return <><header className="topbar"><div className="shell topbar-inner"><Brand/></div></header>
    <main className="shell centered"><AccessForm mode="register"/></main></>;
}
