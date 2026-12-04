import type { Metadata } from 'next';
import { Brand } from '../brand';
import VerifyLink from './verify-link';

export const metadata:Metadata={title:'Verify email'};

export default function Verify() {
  return <><header className="topbar"><div className="shell topbar-inner"><Brand/></div></header><main className="shell centered"><VerifyLink/></main></>;
}
