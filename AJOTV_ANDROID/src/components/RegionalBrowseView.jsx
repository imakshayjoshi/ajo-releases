import React, { useEffect, useState } from 'react';
import { getTmdbByLanguage, getTmdbByProvider, getTmdbProviders } from '../api/tmdb';
import { MediaGridView } from './MediaGridView';

const LANGUAGES = [
  ['en', 'English', 'English'], ['hi', 'हिन्दी', 'Hindi'], ['mr', 'मराठी', 'Marathi'], ['ta', 'தமிழ்', 'Tamil'],
  ['te', 'తెలుగు', 'Telugu'], ['bn', 'বাংলা', 'Bengali'], ['kn', 'ಕನ್ನಡ', 'Kannada'],
  ['ml', 'മലയാളം', 'Malayalam'], ['pa', 'ਪੰਜਾਬੀ', 'Punjabi'], ['gu', 'ગુજરાતી', 'Gujarati'],
  ['ur', 'اردو', 'Urdu'], ['as', 'অসমীয়া', 'Assamese'], ['or', 'ଓଡ଼ିଆ', 'Odia'],
];
const tileStyle = {
  minHeight: 82, padding: '16px 20px', borderRadius: 14,
  border: '1px solid rgba(255,255,255,.18)', background: '#18212d', color: '#fff',
  textAlign: 'left', cursor: 'pointer', fontSize: 20, fontWeight: 700,
};

export function RegionalBrowseView({ liveItems = [], onSelectItem }) {
  const [kind, setKind] = useState('movie');
  const [selected, setSelected] = useState(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [providers, setProviders] = useState([]);

  useEffect(() => {
    let cancelled = false;
    getTmdbProviders(kind).then(list => { if (!cancelled) setProviders(list); }).catch(() => {});
    return () => { cancelled = true; };
  }, [kind]);

  useEffect(() => {
    if (!selected || selected.type === 'live') {
      if (selected?.type === 'live') { setLoading(false); setError(''); }
      return undefined;
    }
    let cancelled = false;
    setLoading(true); setError(''); setItems([]);
    const fetchPage = selected.type === 'language' ? getTmdbByLanguage : getTmdbByProvider;
    Promise.all([1, 2, 3, 4, 5].map(page => fetchPage(selected.value, kind, page)))
      .then(pages => { if (!cancelled) setItems(pages.flat()); })
      .catch(() => { if (!cancelled) setError('Could not load this catalog. Check the connection and try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selected, kind]);

  return (
    <section aria-label="Regional and OTT catalogs" style={{ padding: '12px 28px 32px' }}>
      <h1 style={{ fontSize: 30, margin: '8px 0 14px' }}>Regional languages &amp; OTT</h1>
      <p style={{ color: '#b9c4d0', fontSize: 16, margin: '0 0 18px' }}>
        Browse films and series by language or by India streaming service.
      </p>
      <div role="group" aria-label="Content type" style={{ display: 'flex', gap: 12, marginBottom: 18 }}>
        {[['movie', 'Movies'], ['tv', 'Series']].map(([value, label]) => (
          <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)}
            style={{ ...tileStyle, minHeight: 52, padding: '10px 22px', fontSize: 17,
              background: kind === value ? '#176b54' : tileStyle.background }}>
            {label}
          </button>
        ))}
      </div>
      <h2 style={{ fontSize: 22 }}>Languages</h2>
      <button type="button" onClick={() => setSelected({ type: 'live', label: 'Marathi Live Channels' })}
        aria-pressed={selected?.type === 'live'} style={{ ...tileStyle, marginBottom: 12, background: '#174a68' }}>
        मराठी Live Channels<span style={{ display: 'block', fontSize: 14, color: '#d1dce6', marginTop: 4 }}>Marathi live TV</span>
      </button>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
        {LANGUAGES.map(([code, native, name]) => (
          <button key={code} type="button" onClick={() => setSelected({ type: 'language', value: code, label: name })}
            aria-pressed={selected?.type === 'language' && selected.value === code} style={tileStyle}>
            {native}<span style={{ display: 'block', fontSize: 14, color: '#b9c4d0', marginTop: 4 }}>{name}</span>
          </button>
        ))}
      </div>
      <h2 style={{ fontSize: 22, marginTop: 26 }}>India streaming availability</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
        {providers.map((provider) => (
          <button key={provider.provider_id} type="button" onClick={() => setSelected({ type: 'provider', value: provider.provider_id, label: provider.provider_name })}
            aria-pressed={selected?.type === 'provider' && selected.value === provider.provider_id} style={tileStyle}>
            {provider.provider_name}<span style={{ display: 'block', fontSize: 14, color: '#b9c4d0', marginTop: 4 }}>Available in India</span>
          </button>
        ))}
      </div>
      {selected && <div style={{ marginTop: 28 }}>
        <h2 style={{ fontSize: 24 }}>{selected.label}{selected.type === 'live' ? '' : ` ${kind === 'movie' ? 'Movies' : 'Series'}`}</h2>
        {loading && <p role="status">Loading titles…</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && <MediaGridView title={`${selected.label} ${selected.type === 'live' ? '' : kind === 'movie' ? 'Movies' : 'Series'}`} items={selected.type === 'live' ? liveItems : items} isLive={selected.type === 'live'} onSelectItem={onSelectItem} />}
        <p style={{ color: '#9ba8b5', fontSize: 13 }}>
          Catalog availability is supplied by TMDB/JustWatch for India and can miss titles or change by plan. It is not a complete account library.
        </p>
      </div>}
    </section>
  );
}
