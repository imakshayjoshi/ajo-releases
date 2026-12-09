import React from 'react';
import { Settings, Search, ArrowLeft } from 'lucide-react';

export function MobileHeader({ activeTab, onTabChange }) {
  const isSettings = activeTab === 'settings';
  return <header className="mobile-top-header">
    <div className="mobile-header-inner">
      {isSettings ? <button className="mobile-header-btn" onClick={() => onTabChange('home')} aria-label="Back to home"><ArrowLeft size={22}/></button>
        : <button className="mobile-brand-container" onClick={() => onTabChange('home')} aria-label="AJO home"><img src="/ajo-logo.png" alt="AJO TV" width="62" height="48" /></button>}
      {isSettings ? <h1 className="mobile-header-title">Settings</h1>
        : <button className="mobile-search-entry" onClick={() => onTabChange('search')} aria-label="Search movies and shows"><Search size={19}/><span>Search movies, shows…</span></button>}
      <button className="mobile-header-btn" onClick={() => onTabChange(isSettings ? 'home' : 'settings')} aria-label={isSettings ? 'Close settings' : 'Settings'} aria-pressed={isSettings}>
        {isSettings ? <ArrowLeft size={21}/> : <Settings size={21}/>}</button>
    </div>
  </header>;
}
