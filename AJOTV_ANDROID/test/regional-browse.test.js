import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getTmdbByLanguage, getTmdbByProvider, getTmdbProviders } from '../src/api/tmdb.js';

const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const browse = readFileSync(new URL('../src/components/RegionalBrowseView.jsx', import.meta.url), 'utf8');
const nav = readFileSync(new URL('../src/components/GoogleTVHeader.jsx', import.meta.url), 'utf8');

test('Regional tab includes language, India provider and Marathi live browse paths', async () => {
  assert.match(nav, /id:\s*'regional'/);
  assert.match(app, /activeTab === 'regional'/);
  assert.match(app, /RegionalBrowseView/);
  for (const code of ['en', 'hi', 'mr', 'ta', 'te', 'bn', 'kn', 'ml', 'pa', 'gu', 'ur', 'as', 'or']) {
    assert.match(browse, new RegExp(`\\['${code}',`));
  }
  assert.match(browse, /Marathi Live Channels/);
  assert.match(browse, /getTmdbProviders\(kind\)/);
  assert.match(browse, /getTmdbByLanguage/);
  assert.match(browse, /getTmdbByProvider/);

  const seen = [];
  const oldFetch = globalThis.fetch;
  const oldStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    seen.push(u);
    const results = u.pathname.includes('/watch/providers/')
      ? [{ provider_id: 8, provider_name: 'Netflix' }]
      : [{ id: 4242, title: 'Test Movie', original_language: 'mr', genre_ids: [] }];
    return { ok: true, status: 200, json: async () => ({ results }) };
  };
  try {
    const languages = await getTmdbByLanguage('mr', 'movie', 991);
    assert.equal(languages[0]?.id, 'tmdb-movie-4242');
    assert.equal(seen.at(-1).searchParams.get('with_original_language'), 'mr');
    await getTmdbByProvider(8, 'movie', 992);
    assert.equal(seen.at(-1).searchParams.get('with_watch_providers'), '8');
    assert.equal(seen.at(-1).searchParams.get('watch_region'), 'IN');
    assert.equal(seen.at(-1).searchParams.get('with_watch_monetization_types'), 'flatrate|free|ads');
    const providers = await getTmdbProviders('movie');
    assert.equal(providers[0].provider_name, 'Netflix');
    assert.equal(seen.at(-1).pathname, '/3/watch/providers/movie');
    assert.equal(seen.at(-1).searchParams.get('watch_region'), 'IN');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = oldStorage;
  }
});
