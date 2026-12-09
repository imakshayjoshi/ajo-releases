import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaTitle, mediaYear, mediaRating, mediaRuntime, genreNames, knownSeasons, resumeEpisode, mediaArtwork } from '../src/utils/mediaPresentation.js';

test('missing metadata stays missing, not a fabricated year or rating', () => {
  assert.equal(mediaYear({}), ''); assert.equal(mediaRating({}), '');
  assert.equal(mediaYear({year:'LIVE'}), ''); assert.equal(mediaRating({rating:NaN}), '');
  assert.equal(mediaRating({rating:'[object Object]'}), '');
  assert.equal(mediaRating({ratings:{imdb:8.2}}), '8.2');
  assert.equal(mediaYear({release_date:'2020-04-01'}), '2020');
});
test('runtime never labels an unknown-unit provider duration as minutes', () => {
  assert.equal(mediaRuntime({ duration: '7952' }), '');
  assert.equal(mediaRuntime({ duration: 7952, duration_unit: 'seconds' }), '132 min');
  assert.equal(mediaRuntime({ runtime: 132 }), '132 min');
  assert.equal(mediaRuntime({ duration: '132 min' }), '132 min');
  assert.equal(mediaRuntime({}), '');
});
test('titles and genres never stringify objects', () => {
  assert.equal(mediaTitle({title:{bad:1},name:'Actual title'}),'Actual title');
  assert.deepEqual(genreNames({genres:['Drama',{name:'Comedy'},null,{}]}),['Drama','Comedy']);
});
test('seasons are derived from real declarations or saved season, never six invented choices', () => {
  assert.deepEqual(knownSeasons({}),[1]);
  assert.deepEqual(knownSeasons({number_of_seasons:3}),[1,2,3]);
  assert.deepEqual(knownSeasons({seasons:[{season_number:2},{season_number:4}]}),[2,4]);
  assert.deepEqual(knownSeasons({}, {season_number:5}),[5]);
  assert.deepEqual(knownSeasons({number_of_seasons:-1}),[1]);
});
test('resume and restart select the saved episode identity, not always episode one', () => {
  const eps=[{episode_number:1,season_number:2},{episode_number:2,season_number:2}];
  assert.deepEqual(resumeEpisode(eps,{season_number:2,episode_number:2},2),{episode:eps[1],index:1});
  assert.equal(resumeEpisode(eps,null,2).episode,eps[0]);
  const saved={season_number:2,episode_number:7,serverUrl:'https://example.test/e7.m3u8'};
  assert.equal(resumeEpisode(eps,saved,2).episode,saved);
  assert.equal(resumeEpisode(eps,saved,1).episode,eps[0]);
});
test('artwork selection prefers actual strings and never invents a poster URL', () => {
  assert.equal(mediaArtwork({poster:{url:'bad'},backdrop_url:'https://example.test/real.jpg'}),'https://example.test/real.jpg');
  assert.equal(mediaArtwork({}),'');
});
