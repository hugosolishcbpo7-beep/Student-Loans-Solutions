import { Plus, ArrowUpRight } from 'lucide-react';
import { faqs } from '@/data/clearpath';
export function Questions() {
 return <section id="questions" className="questions section-rail"><div><p className="eyebrow">04 / GOOD QUESTIONS</p><h2>A little more<br/><em>peace of mind.</em></h2><p>Clear answers. No fine-print surprises.</p><a href="https://studentaid.gov" target="_blank" rel="noreferrer">Explore Federal Student Aid <ArrowUpRight size={16}/></a></div><div className="faq-list">{faqs.map(item=><details key={item.q}><summary>{item.q}<Plus size={18}/></summary><p>{item.a}</p></details>)}</div></section>;
}
