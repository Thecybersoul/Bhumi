'use client'

import { useEffect, useRef, useState } from 'react'

/* Shared aerial footage used behind every hero — the corridors we
   source, the land we grade, the identity we build on top of it.
   A slightly slowed playback rate reads as deliberate rather than
   drone-footage-raw. Hidden on small screens and reduced-motion to
   keep the poster frame (already painted behind it) as the fallback. */

export default function HeroVideo({
  className,
  src = '/video/hero.mp4',
  poster = '/img/hero-poster.jpg',
}: {
  className: string
  src?: string
  poster?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)
  /* The source is attached only after mount, and never for reduced
     motion: CSS hiding the element does not stop the browser fetching
     the whole file, and the poster carries the hero until then. */
  const [play, setPlay] = useState(false)

  useEffect(() => {
    setPlay(!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  }, [])

  useEffect(() => {
    if (play && ref.current) ref.current.playbackRate = 0.65
  }, [play])

  return (
    <video
      ref={ref}
      className={className}
      autoPlay
      muted
      loop
      playsInline
      preload={play ? 'auto' : 'none'}
      poster={poster}
      aria-hidden="true"
    >
      {play && <source src={src} type={src.endsWith('.webm') ? 'video/webm' : 'video/mp4'} />}
    </video>
  )
}
