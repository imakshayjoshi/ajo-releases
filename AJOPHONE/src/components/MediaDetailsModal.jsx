import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Play, Star, X, Server, Tv, RotateCcw, Bookmark, Check, Download, Share2, ChevronDown, ChevronUp } from 'lucide-react';
import { getSeriesEpisodes } from '../api/pikashow';
import { getTmdbEpisodes } from '../api/tmdb';
import { generateUniversalServers } from '../utils/streamingEngines';
import { hasNativePlayer } from '../utils/nativePlayer';
import { deleteHistoryItem, getWatchProgress, isFavorite, toggleFavorite } from '../api/history';
import { mediaTitle, mediaArtwork, mediaYear, mediaRating, mediaRuntime, genreNames, knownSeasons, resumeEpisode } from '../utils/mediaPresentation';

function formatTime(seconds) {
  const total=Math.max(0,Math.floor(Number(seconds)||0));
  if(!Number.isFinite(total))return '0:00';
  const h=Math.floor(total/3600),m=Math.floor(total/60)%60,s=String(total%60).padStart(2,'0');
  return h?`${h}:${String(m).padStart(2,'0')}:${s}`:`${m}:${s}`;
}
export function MediaDetailsModal(props) {
  if(!props.item)return null;
  return <MediaDetailsModalInner {...props}/>;
}
function MediaDetailsModalInner({item,onClose,onStartPlayback,onDownload}) {
  const title=mediaTitle(item),poster=mediaArtwork(item),year=mediaYear(item),rating=mediaRating(item),genres=genreNames(item);
  const backdrop=[item.backdrop_url,item.backdrop].find(v=>typeof v==='string'&&v&&v!==poster)||'';
  const isSeries=['series','serial','tv'].includes(item.type)||['serials','series'].includes(item.category)||item.media_type==='tv';
  const isLive=Boolean(item.is_live||item.type==='live'||item.year==='LIVE');
  const progress=useMemo(()=>getWatchProgress(item),[item]);
  const initialSeason=Number(progress?.season_number||progress?.season||item.season_number||item.season||1);
  const [selectedSeason,setSelectedSeason]=useState(initialSeason);
  const [episodes,setEpisodes]=useState([]),[loadingEpisodes,setLoadingEpisodes]=useState(isSeries),[episodeError,setEpisodeError]=useState('');
  const [selectedServer,setSelectedServer]=useState(0),[language,setLanguage]=useState('all'),[showServerMenu,setShowServerMenu]=useState(false);
  const [inWatchlist,setInWatchlist]=useState(()=>isFavorite(item)),[expanded,setExpanded]=useState(false),[status,setStatus]=useState(''),[downloading,setDownloading]=useState(false);
  const [artFailed,setArtFailed]=useState(false),[backdropFailed,setBackdropFailed]=useState(false);
  const watchBtnRef=useRef(null),dialogRef=useRef(null);
  const seasons=knownSeasons(item,progress);
  const canResume=Boolean(progress&&(!isSeries||Number(progress.season_number||progress.season||1)===selectedSeason));
  const servers=useMemo(()=>generateUniversalServers(item),[item]);
  const languageOf=s=>`${s.name||''} ${s.language||''} ${s.url||''}`;
  const hindi=servers.filter(s=>/hindi|lang=hi\b|audio=hi\b/i.test(languageOf(s)));
  const english=servers.filter(s=>/english|lang=en\b|audio=en\b/i.test(languageOf(s)));
  const filteredServers=language==='hi'?hindi:language==='en'?english:servers;
  const description=typeof item.description==='string'&&item.description.trim()?item.description.trim():typeof item.overview==='string'?item.overview.trim():'';
  const duration=mediaRuntime(item);

  useEffect(()=>{
    setSelectedSeason(Number(progress?.season_number||progress?.season||item.season_number||item.season||1));
    setSelectedServer(0);setLanguage('all');setShowServerMenu(false);setInWatchlist(isFavorite(item));setStatus('');setExpanded(false);setArtFailed(false);setBackdropFailed(false);
  },[item,progress]);
  useEffect(()=>{
    const previous=document.activeElement;
    const timer=setTimeout(()=>watchBtnRef.current?.focus({preventScroll:true}),50);
    return()=>{clearTimeout(timer);if(previous?.isConnected)previous.focus?.({preventScroll:true});};
  },[]);
  useEffect(()=>{
    if(!isSeries){setEpisodes([]);setLoadingEpisodes(false);return;}
    let cancelled=false;
    setEpisodes([]);setEpisodeError('');setLoadingEpisodes(true);
    let tmdbId=item.tmdb_id;
    if(!tmdbId&&typeof item.id==='string'&&item.id.startsWith('tmdb-'))tmdbId=item.id.match(/(\d+)$/)?.[1];
    const finish=rows=>{
      if(cancelled)return;
      const clean=(Array.isArray(rows)?rows:[]).filter(ep=>Number(ep.season_number||ep.season_num||ep.season||selectedSeason)===selectedSeason);
      setEpisodes(clean);setLoadingEpisodes(false);
      if(!clean.length)setEpisodeError('No episodes were returned for this season. Try another source or season.');
    };
    const fallback=()=>getSeriesEpisodes(item.id).then(finish).catch(()=>{if(!cancelled){setEpisodeError('Episodes could not load. Try again or choose another season.');setLoadingEpisodes(false);}});
    if(tmdbId)getTmdbEpisodes(tmdbId,selectedSeason).then(rows=>rows?.length?finish(rows):fallback()).catch(fallback);else fallback();
    return()=>{cancelled=true;};
  },[item,isSeries,selectedSeason]);

  function handlePlay(episodeItem=null,episodeIndex=0,specificServer=null) {
    const chosen=episodeItem?{episode:episodeItem,index:episodeIndex}:resumeEpisode(episodes,canResume?progress:null,selectedSeason);
    const ep=isSeries?chosen.episode:null;
    let targetItem=item;
    if(ep){
      const season=Number(ep.season_number||ep.season_num||ep.season||selectedSeason),number=Number(ep.episode_number||ep.episode_num||ep.episode||chosen.index+1);
      // Episode sources must not inherit another episode's direct stream.
      const base={...item};for(const key of ['player','players','url','file','stream_url','streamUrl','hls','mp4','m3u8'])delete base[key];
      targetItem={...base,...ep,series_id:item.series_id||item.id,series_title:item.series_title||title,
        title:`${item.series_title||title} - S${season}E${number}${ep.name&&!/^Episode\b/i.test(ep.name)?`: ${ep.name}`:''}`,
        title_en:'',season,season_number:season,episode:number,episode_number:number,type:'series',category:item.category||'serials',tmdb_id:item.tmdb_id||ep.tmdb_id,imdb_id:item.imdb_id||ep.imdb_id};
    }
    let server=specificServer;
    if(!server&&ep){const available=generateUniversalServers(targetItem,ep);server=available[selectedServer]||available[0]||null;}
    if(!server&&!ep)server=filteredServers[selectedServer]||filteredServers[0]||null;
    onStartPlayback?.(targetItem,server,episodes,ep?chosen.index:0);
  }
  function toggleWatchlist(){setInWatchlist(toggleFavorite(item));}
  async function shareTitle(){
    try{
      const text=[title,year].filter(Boolean).join(' · ');
      if(navigator.share)await navigator.share({title,text});else if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);setStatus('Title copied.');}
      else setStatus('Sharing is unavailable on this device.');
    }catch(error){if(error?.name!=='AbortError')setStatus('The title could not be shared.');}
  }
  async function downloadTitle(){
    if(isLive){setStatus('Live channels cannot be saved for offline viewing.');return;}
    if(!onDownload){setStatus('Downloads are not available for this source.');return;}
    setDownloading(true);setStatus('');
    try{const result=await onDownload(item,filteredServers[selectedServer]||null);setStatus(typeof result==='string'?result:result?.message||'Download started. Check Downloads for progress.');}
    catch(error){setStatus(error?.message||'This source could not be downloaded.');}finally{setDownloading(false);}
  }
  function trapTab(event){
    if(event.key!=='Tab')return;
    const targets=[...dialogRef.current.querySelectorAll('button:not([disabled]),a[href],input,select')].filter(el=>el.offsetParent!==null);
    const first=targets[0],last=targets[targets.length-1];
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  }
  return <div className="mobile-detail-overlay" onClick={onClose} role="presentation">
    <section ref={dialogRef} className="mobile-detail-card" role="dialog" aria-modal="true" aria-labelledby="media-detail-title" onClick={e=>e.stopPropagation()} onKeyDown={trapTab}>
      <div className="mobile-detail-top"><span>{isSeries?'Series':isLive?'Live channel':'Movie'}</span><button className="mobile-detail-close" onClick={onClose} aria-label="Close details"><X size={23}/></button></div>
      {backdrop&&!backdropFailed&&<img className="mobile-detail-backdrop" src={backdrop} alt="" onError={()=>setBackdropFailed(true)}/>}
      <div className="mobile-detail-body">
        <div className="mobile-detail-heading">
          {poster&&!artFailed&&(!backdrop||backdropFailed)&&<img className="mobile-detail-poster" src={poster} alt="" onError={()=>setArtFailed(true)}/>}
          <div style={{minWidth:0,flex:1}}><h1 id="media-detail-title" className="mobile-detail-title">{title}</h1><div className="mobile-detail-meta">
            {year&&<span>{year}</span>}{rating&&<span><Star size={12}/>{rating}</span>}{duration&&<span>{duration}</span>}{genres.slice(0,2).map(g=><span key={g}>{g}</span>)}
          </div></div>
        </div>
        <div className="mobile-detail-actions">
          <button ref={watchBtnRef} id="modal-primary-watch-btn" className="mobile-primary-action tv-btn-primary" disabled={isSeries&&loadingEpisodes&&!canResume} onClick={()=>handlePlay()}>
            <Play size={18} fill="currentColor"/>{canResume?`Resume at ${formatTime(progress.currentTime)}`:loadingEpisodes?'Loading episodes…':isLive?'Watch live':'Watch now'}
          </button>
          <button className="mobile-secondary-action" onClick={downloadTitle} disabled={downloading}><Download size={17}/>{downloading?'Starting…':'Download'}</button>
        </div>
        {canResume&&<div className="mobile-detail-progress" aria-label={`${Math.round(progress.percentage||0)}% watched`}><span style={{width:`${Math.max(0,Math.min(100,progress.percentage||0))}%`}}/></div>}
        <div className="mobile-detail-utilities">
          <button onClick={toggleWatchlist} aria-pressed={inWatchlist}>{inWatchlist?<Check size={21}/>:<Bookmark size={21}/>}<span>{inWatchlist?'In my list':'My list'}</span></button>
          <button onClick={shareTitle}><Share2 size={21}/><span>Share</span></button>
          <button onClick={()=>{setStatus(hasNativePlayer()?'Playback uses AJO’s hardware player.':'Playback uses AJO’s built-in player.');}}><Tv size={21}/><span>Player</span></button>
          {canResume&&<button onClick={()=>{deleteHistoryItem(item);handlePlay();}}><RotateCcw size={21}/><span>Restart</span></button>}
        </div>
        {status&&<p className="mobile-detail-status" role="status">{status}</p>}
        {description&&<div className="mobile-detail-synopsis"><p>{expanded||description.length<=240?description:`${description.slice(0,240).trim()}…`}</p>{description.length>240&&<button className="mobile-detail-text-action" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>{expanded?'Show less':'Read more'}</button>}</div>}
        {isSeries&&<div className="mobile-detail-section"><h2>Episodes</h2>
          <div className="mobile-detail-pills" aria-label="Seasons">{seasons.map(n=><button key={n} aria-pressed={selectedSeason===n} onClick={()=>setSelectedSeason(n)}>Season {n}</button>)}</div>
          {loadingEpisodes?<p className="mobile-detail-hint" role="status">Loading Season {selectedSeason} episodes…</p>:episodeError?<p className="mobile-detail-hint" role="status">{episodeError}</p>:
            <div className="mobile-detail-episodes">{episodes.map((ep,i)=>{const number=Number(ep.episode_number||ep.episode||i+1),saved=canResume&&Number(progress.episode_number||progress.episode)===number;
              return <button key={ep.id||i} className="mobile-detail-episode" aria-current={saved?'true':undefined} onClick={()=>handlePlay(ep,i)}><Play size={13}/><span>Episode {number}{ep.name&&!/^Episode\b/i.test(ep.name)?` · ${ep.name}`:''}</span></button>;})}</div>}
        </div>}
        {servers.length>0&&<div className="mobile-detail-section">
          <button className="mobile-detail-source-toggle" aria-expanded={showServerMenu} onClick={()=>setShowServerMenu(v=>!v)}><span><Server size={15} style={{verticalAlign:'middle',marginRight:7}}/>Source: {filteredServers[selectedServer]?.name||'Automatic'}</span>{showServerMenu?<ChevronUp size={17}/>:<ChevronDown size={17}/>}</button>
          {showServerMenu&&<><div className="mobile-detail-pills" style={{marginTop:10}} aria-label="Source language">
            <button aria-pressed={language==='all'} onClick={()=>{setLanguage('all');setSelectedServer(0);}}>All</button>
            <button disabled={!hindi.length} aria-pressed={language==='hi'} onClick={()=>{setLanguage('hi');setSelectedServer(0);}}>Hindi</button>
            <button disabled={!english.length} aria-pressed={language==='en'} onClick={()=>{setLanguage('en');setSelectedServer(0);}}>English</button>
          </div><p className="mobile-detail-hint">These filter sources, not audio tracks. Audio and subtitle choices appear in the player when the stream provides them.</p>
          <div className="mobile-detail-source-list">{filteredServers.map((s,i)=><button key={s.id||s.url||i} aria-pressed={i===selectedServer} onClick={()=>setSelectedServer(i)}><span>{s.name||`Source ${i+1}`}</span>{i===selectedServer&&<Check size={16}/>}</button>)}</div></>}
        </div>}
      </div>
    </section>
  </div>;
}
