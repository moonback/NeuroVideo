import { activeClipsAt, clipEnd, type Clip, type ClipEffect, type Track } from '@neurovideo/editor-core';
import { memo, useEffect, useRef, type CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { MediaItem } from '@/lib/api';
import { useEditor, usePlayhead } from './store';

/** Opacité effective d'un clip à l'instant t (opacité × fondus d'entrée/sortie et transitions). */
export function clipAlpha(clip: Clip, t: number) {
  const local = t - clip.start;
  const remaining = clipEnd(clip) - t;
  const fadeIn = Math.max(clip.fadeIn, ...clip.transitions.filter((x) => x.position === 'in').map((x) => x.duration), 0);
  const fadeOut = Math.max(clip.fadeOut, ...clip.transitions.filter((x) => x.position === 'out').map((x) => x.duration), 0);
  let a = clip.opacity;
  if (fadeIn > 0 && local < fadeIn) a *= Math.max(0, local / fadeIn);
  if (fadeOut > 0 && remaining < fadeOut) a *= Math.max(0, remaining / fadeOut);
  return a;
}

const filterCss = (effects: ClipEffect[], scale: number) =>
  effects
    .map((e) => {
      switch (e.type) {
        case 'brightness': return `brightness(${1 + e.value})`;
        case 'contrast': return `contrast(${e.value})`;
        case 'saturation': return `saturate(${e.value})`;
        case 'blur': return `blur(${e.value * scale}px)`;
        case 'grayscale': return 'grayscale(1)';
        case 'sepia': return 'sepia(1)';
      }
    })
    .join(' ');

function layerStyle(clip: Clip, frameScale: number): CSSProperties {
  const p = clip.properties;
  const crop = p.crop;
  return {
    position: 'absolute',
    left: `${(p.x ?? 0.5) * 100}%`,
    top: `${(p.y ?? 0.5) * 100}%`,
    width: '100%',
    height: '100%',
    objectFit: p.fit ?? 'contain',
    transform: `translate(-50%, -50%) scale(${p.scale ?? 1}) rotate(${p.rotation ?? 0}deg)`,
    clipPath: crop ? `inset(${crop.y * 100}% ${(1 - crop.x - crop.width) * 100}% ${(1 - crop.y - crop.height) * 100}% ${crop.x * 100}%)` : undefined,
    filter: filterCss(clip.effects, frameScale) || undefined,
  };
}

/**
 * Couche média : synchronise impérativement l'élément <video>/<audio> sur la tête de lecture
 * (position source, lecture, volume, opacité), sans re-rendu React à chaque image.
 */
const MediaLayer = memo(function MediaLayer({ clip, track, media, frameScale }: { clip: Clip; track: Track; media: MediaItem; frameScale: number }) {
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = ({ time, playing }: { time: number; playing: boolean }) => {
      const target = clip.sourceStart + (time - clip.start) * clip.speed;
      el.playbackRate = clip.speed;
      el.volume = Math.min(1, Math.max(0, clip.volume * track.volume * clipAlphaAudio(clip, time)));
      el.muted = track.muted;
      if (clip.type !== 'AUDIO') el.style.opacity = String(clipAlpha(clip, time));
      if (!playing || Math.abs(el.currentTime - target) > 0.25) el.currentTime = Math.max(0, target);
      if (playing && el.paused) void el.play().catch(() => undefined);
      if (!playing && !el.paused) el.pause();
    };
    apply(usePlayhead.getState());
    const unsubscribe = usePlayhead.subscribe(apply);
    return () => {
      unsubscribe();
      el.pause();
    };
  }, [clip, track]);
  if (clip.type === 'AUDIO') return <audio ref={ref} src={media.url} preload="auto" />;
  return <video ref={ref} src={media.url} preload="auto" playsInline style={layerStyle(clip, frameScale)} />;
});

/** Fondus appliqués au volume (comme le rendu FFmpeg). */
function clipAlphaAudio(clip: Clip, t: number) {
  return clip.opacity > 0 ? clipAlpha(clip, t) / clip.opacity : 0;
}

const StaticLayer = memo(function StaticLayer({ clip, media, frameScale, height }: { clip: Clip; media?: MediaItem; frameScale: number; height: number }) {
  const ref = useRef<HTMLDivElement & HTMLImageElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = ({ time }: { time: number }) => void (el.style.opacity = String(clipAlpha(clip, time)));
    apply(usePlayhead.getState());
    return usePlayhead.subscribe(apply);
  }, [clip]);
  if (clip.type === 'TEXT') {
    const p = clip.properties;
    const fontPx = ((p.fontSize ?? 64) / height) * 100;
    return (
      <div
        ref={ref}
        style={{
          position: 'absolute',
          left: `${(p.x ?? 0.5) * 100}%`,
          top: `${(p.y ?? (p.subtitle ? 0.88 : 0.5)) * 100}%`,
          transform: `translate(-50%, -50%) scale(${p.scale ?? 1}) rotate(${p.rotation ?? 0}deg)`,
          fontSize: `${fontPx}cqh`,
          color: p.color ?? '#ffffff',
          background: p.backgroundColor ?? (p.subtitle ? 'rgba(0,0,0,0.55)' : undefined),
          padding: p.backgroundColor || p.subtitle ? '0.15em 0.45em' : undefined,
          borderRadius: '0.15em',
          maxWidth: '90%',
          textAlign: 'center',
          lineHeight: 1.2,
          fontWeight: p.subtitle ? 500 : 700,
          whiteSpace: 'pre-wrap',
          filter: filterCss(clip.effects, frameScale) || undefined,
        }}
      >
        {p.text}
      </div>
    );
  }
  if (!media) return null;
  return <img ref={ref} src={media.url} alt="" draggable={false} style={layerStyle(clip, frameScale)} />;
});

/** Aperçu composité (DOM) : seules les couches actives sont montées ; il ne se re-rend qu'aux changements de couches. */
export function Preview({ media }: { media: Map<string, MediaItem> }) {
  const project = useEditor((s) => s.project)!;
  const activeKey = usePlayhead(useShallow((s) => activeClipsAt(project, s.time).map(({ clip }) => clip.id)));
  const active = activeClipsAt(project, usePlayhead.getState().time).filter(({ clip }) => activeKey.includes(clip.id));
  const { width, height, backgroundColor } = project.settings;
  const frameRef = useRef<HTMLDivElement>(null);
  const frameScale = (frameRef.current?.clientHeight ?? 360) / height;
  // Les pistes audio cachées ne sont pas jouées ; les pistes visuelles sont composées du bas vers le haut.
  return (
    <div className="grid size-full place-items-center overflow-hidden bg-[#050507] p-4">
      <div ref={frameRef} className="relative max-h-full max-w-full overflow-hidden shadow-2xl" style={{ aspectRatio: `${width} / ${height}`, height: '100%', backgroundColor, containerType: 'size' }} data-testid="preview-frame">
        {active.map(({ clip, track }) => {
          const m = clip.mediaId ? media.get(clip.mediaId) : undefined;
          if (clip.type === 'VIDEO' || clip.type === 'AUDIO' || clip.type === 'OVERLAY') {
            if (!m || m.type === 'IMAGE') return m ? <StaticLayer key={clip.id} clip={clip} media={m} frameScale={frameScale} height={height} /> : null;
            return <MediaLayer key={clip.id} clip={clip} track={track} media={m} frameScale={frameScale} />;
          }
          return <StaticLayer key={clip.id} clip={clip} media={m} frameScale={frameScale} height={height} />;
        })}
        {!project.tracks.some((t) => t.clips.length) && (
          <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-white/40">Glissez des médias sur la timeline pour commencer</p>
        )}
      </div>
    </div>
  );
}
