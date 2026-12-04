import EmailSettings from './email-settings';

export default async function EmailPage({searchParams}:{searchParams:Promise<{domain?:string}>}) {
  const {domain}=await searchParams;
  return <EmailSettings initialDomain={typeof domain==='string'?domain:undefined}/>;
}
