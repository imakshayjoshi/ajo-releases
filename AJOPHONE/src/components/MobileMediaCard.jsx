import React, { useEffect, useState } from 'react';
import { Film, Star, Play } from 'lucide-react';
import { mediaTitle, mediaArtwork, mediaRating, mediaYear } from '../utils/mediaPresentation';
export function MobileMediaCard({item,onClick,isLive=false,variant='poster'}) {
  const art=mediaArtwork(item||{},variant==='landscape'),[failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[art]);
  if(!item)return null;
  const title=mediaTitle(item),rating=mediaRating(item),year=mediaYear(item);
  const progress=Number.isFinite(item.percentage)&&item.percentage>0?Math.min(100,Math.max(0,Math.round(item.percentage))):0;
  return <button type="button" className={`mobile-media-card mobile-card-${variant}${isLive?' mobile-card-live':''}`}
    onClick={()=>onClick?.(item)} aria-label={`${progress?'Resume ':isLive?'Watch live: ':''}${title}`} data-media-id={item.id||undefined}>
    <span className="mobile-card-art">
      {art&&!failed?<img className="mobile-card-poster" src={art} alt="" loading="lazy" decoding="async" onError={()=>setFailed(true)}/>:<span className="mobile-card-placeholder"><Film size={28}/><span>Artwork unavailable</span></span>}
      {progress>0&&!isLive&&<><span className="mobile-card-resume-icon"><Play size={18} fill="currentColor"/></span><span className="mobile-card-progress" aria-hidden="true"><span style={{width:`${progress}%`}}/></span></>}
      {isLive&&<span className="mobile-card-live-badge">Live</span>}
    </span>
    <span className="mobile-card-info"><span className="mobile-card-title">{title}</span><span className="mobile-card-meta">
      {isLive?<span>Live channel</span>:progress>0?<span className="mobile-card-resume-label">Resume · {progress}%</span>:<>{year&&<span>{year}</span>}{rating&&<span className="mobile-card-rating"><Star size={10}/>{rating}</span>}</>}
    </span></span>
  </button>;
}
export function MobileLandscapeCard(props){return <MobileMediaCard {...props} variant="landscape"/>;}
