import React from 'react';
import { MobileMediaCard } from './MobileMediaCard';
export function MobileMediaGrid({title,items=[],onSelectItem,columns=3,showTitle=true}) {
  if(!items?.length)return null;
  return <section className="mobile-media-grid">{showTitle&&title&&<h2>{title}</h2>}<ul className="mobile-grid-track" style={{gridTemplateColumns:`repeat(${Math.max(1,Math.min(6,columns))},minmax(0,1fr))`}} aria-label={title}>
    {items.map((item,i)=><li key={item.id||i}><MobileMediaCard item={item} onClick={onSelectItem}/></li>)}
  </ul></section>;
}
export function MobileResponsiveGrid({title,items=[],onSelectItem,minCardWidth=108,maxColumns=4}) {
  if(!items?.length)return null;
  const width=Math.max(96,Math.min(180,minCardWidth));
  return <section className="mobile-media-grid mobile-responsive-grid">{title&&<h2>{title}</h2>}<ul className="mobile-grid-track" style={{gridTemplateColumns:`repeat(auto-fit,minmax(min(100%,${width}px),1fr))`,maxWidth:maxColumns*width+(maxColumns-1)*12}} aria-label={title||'Titles'}>
    {items.map((item,i)=><li key={item.id||i}><MobileMediaCard item={item} onClick={onSelectItem}/></li>)}
  </ul></section>;
}
