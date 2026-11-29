import { Link, useLocation } from 'react-router';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { logoUrl } from '@/data/brand';
import { useDisclosure } from '@/hooks/use-disclosure';
export function SiteHeader() {
 const menu = useDisclosure();
 const { pathname } = useLocation();
 const internal = pathname === '/crm';
 return <><div className="notice">Independent guidance. Real possibilities. <span>Not a government agency.</span><a href="https://studentaid.gov" target="_blank" rel="noreferrer">Official resources <ArrowUpRight size={12}/></a></div><header className="site-header"><Link to="/" className="brand" aria-label="Student Loans Solutions home"><span className="brand-mark"><img src={logoUrl} alt="" width="48" height="48"/><span>Student Loans Solutions</span></span><span className="brand-slogan">Your path to financial freedom</span></Link><nav className="desktop-nav" aria-label="Main navigation"><a href="/#programs">Forgiveness programs</a><a href="/#how-it-works">How it works</a><a href="/#questions">Common questions</a></nav><div className="header-actions"><Link className="staff-link" to="/crm">{internal ? 'Workspace' : 'Advisor login'}<ArrowUpRight size={14}/></Link><a className="button small" href="/#get-started">Explore my options <ArrowUpRight size={15}/></a><button className="menu-button" {...menu.triggerProps} aria-label={menu.isOpen ? 'Close menu' : 'Open menu'}>{menu.isOpen ? <X/> : <Menu/>}</button></div>{menu.isOpen && <nav {...menu.panelProps} className="mobile-nav" aria-label="Mobile navigation">{[['Forgiveness programs','programs'],['How it works','how-it-works'],['Common questions','questions'],['Explore my options','get-started']].map(([label,id])=><a key={id} href={`/#${id}`} onClick={menu.close}>{label}</a>)}<Link onClick={menu.close} to="/crm">Advisor login</Link></nav>}</header></>;
}
