import React from 'react';
import { ChevronRight } from 'lucide-react';
import { MobileMediaCard, MobileLandscapeCard } from './MobileMediaCard';
export function MobileMediaRail({title,items=[],isLive=false,onSelectItem,onSeeAll,variant='poster'}) {
  if(!items?.length)return null;
  const Card=variant==='landscape'?MobileLandscapeCard:MobileMediaCard;
  return <section className="mobile-media-rail"><div className="mobile-section-heading"><h2>{title}</h2>
    {onSeeAll&&<button onClick={onSeeAll} aria-label={`See all ${title}`}>See all<ChevronRight size={16}/></button>}</div>
    <ul className="mobile-media-track" aria-label={title}>{items.slice(0,20).map((item,i)=><li key={item.id||i}><Card item={item} isLive={isLive} onClick={onSelectItem}/></li>)}</ul>
  </section>;
}
