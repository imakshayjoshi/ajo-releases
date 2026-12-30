import React from 'react';
import { Home, Film, Tv, Radio, Search, Cast, Download, Globe } from 'lucide-react';
const tabs = [
  { id:'home',label:'Home',icon:Home }, { id:'movies',label:'Movies',icon:Film },
  { id:'shows',label:'Shows',icon:Tv }, { id:'downloads',label:'Downloads',icon:Download },
  { id:'epg',label:'Live TV',icon:Radio }, { id:'regional',label:'Regional',icon:Globe },
  { id:'remote',label:'TV Cast',icon:Cast },
  { id:'search',label:'Search',icon:Search },
];
export function MobileBottomNav({ activeTab, onTabChange }) {
  return <nav className="mobile-bottom-nav" aria-label="Main navigation"><div className="mobile-bottom-nav-inner">
    {tabs.map(({id,label,icon:Icon}) => <button key={id} type="button" className={`mobile-nav-item${activeTab===id ? ' mobile-nav-active':''}`}
      onClick={() => onTabChange(id)} aria-label={label} aria-current={activeTab===id ? 'page' : undefined}>
      <span className="mobile-nav-icon-box"><Icon size={21} strokeWidth={activeTab===id ? 2.5:1.8}/></span>
      <span className="mobile-nav-label">{label}</span>
    </button>)}
  </div></nav>;
}
