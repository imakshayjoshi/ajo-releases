import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Play, Info, Star, ChevronLeft, ChevronRight } from 'lucide-react';
import { mediaTitle, mediaArtwork, mediaRating, mediaYear, genreNames } from '../utils/mediaPresentation';

export function MobileHeroBanner({items=[],onPlay,onSelectInfo}) {
  const slides=items.filter(Boolean).slice(0,5);
  const [index,setIndex]=useState(0),[paused,setPaused]=useState(false);
  const touch=useRef(null),swiped=useRef(false);
  const go=useCallback(n=>{if(slides.length)setIndex((n+slides.length)%slides.length);},[slides.length]);
  useEffect(()=>{setIndex(n=>Math.min(n,Math.max(0,slides.length-1)));},[slides.length]);
  useEffect(()=>{
    if(paused || slides.length<2 || (typeof window!=='undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))return;
    const timer=setInterval(()=>{if(document.visibilityState!=='hidden')setIndex(n=>(n+1)%slides.length);},7000);
    return()=>clearInterval(timer);
  },[paused,slides.length]);
  if(!slides.length)return null;
  return <section className="mobile-hero-carousel" aria-label="Featured titles" aria-roledescription="carousel"
    onMouseEnter={()=>setPaused(true)} onMouseLeave={()=>setPaused(false)} onFocusCapture={()=>setPaused(true)}
    onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget))setPaused(false);}}
    onTouchStart={e=>{swiped.current=false;touch.current=e.target.closest('button') ? null : {x:e.touches[0].clientX,y:e.touches[0].clientY};}}
    onTouchEnd={e=>{if(!touch.current)return;const dx=touch.current.x-e.changedTouches[0].clientX,dy=touch.current.y-e.changedTouches[0].clientY;
      if(Math.abs(dx)>45 && Math.abs(dx)>Math.abs(dy)*1.3){swiped.current=true;go(index+(dx>0?1:-1));}touch.current=null;}}>
    <div className="mobile-hero-track" style={{width:`${slides.length*100}%`,transform:`translateX(-${index*100/slides.length}%)`}}>
      {slides.map((item,i)=>{const title=mediaTitle(item),year=mediaYear(item),rating=mediaRating(item),genres=genreNames(item).slice(0,2),art=mediaArtwork(item,true);
        return <article key={item.id||i} className="mobile-hero-slide" style={{flex:`0 0 ${100/slides.length}%`}} aria-hidden={i!==index} inert={i!==index ? true:undefined}>
          {art && <img className="mobile-hero-art" src={art} alt="" loading={i===index?'eager':'lazy'} decoding="async"/>}
          <div className="mobile-hero-shade"/>
          <div className="mobile-hero-content">
            <h1>{title}</h1><div className="mobile-hero-meta">{year && <span>{year}</span>}{rating && <span><Star size={12}/>{rating}</span>}{genres.length>0 && <span>{genres.join(' · ')}</span>}</div>
            <div className="mobile-hero-actions">
              <button className="mobile-primary-action" tabIndex={i===index?0:-1} onClick={()=>{if(!swiped.current)onPlay?.(item);swiped.current=false;}}><Play size={17} fill="currentColor"/>Watch now</button>
              <button className="mobile-secondary-action" tabIndex={i===index?0:-1} onClick={()=>{if(!swiped.current)onSelectInfo?.(item);swiped.current=false;}}><Info size={17}/>Details</button>
            </div>
          </div>
        </article>;})}
    </div>
    {slides.length>1 && <div className="mobile-hero-footer">
      <button className="mobile-carousel-arrow" onClick={()=>go(index-1)} aria-label="Previous featured title"><ChevronLeft size={18}/></button>
      <div className="mobile-hero-dots">{slides.map((_,i)=><button key={i} onClick={()=>go(i)} aria-label={`Show featured title ${i+1}`} aria-current={i===index?'true':undefined}><span/></button>)}</div>
      <button className="mobile-carousel-arrow" onClick={()=>go(index+1)} aria-label="Next featured title"><ChevronRight size={18}/></button>
    </div>}
  </section>;
}
