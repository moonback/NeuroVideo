import { describe, expect, it } from 'vitest';
import {
  AddClipCommand,
  BatchCommand,
  DuplicateClipCommand,
  EditorEngine,
  RemoveClipCommand,
  SplitClipCommand,
  UpdateTrackCommand,
  moveClipCommand,
  trimClipCommand,
} from './commands';
import { addClip, clipFromMedia, createTextClip, findClip, projectDuration, snapPoints, snapTime, splitClip, trimClip } from './operations';
import { buildRenderPlan, escapeFilterValue, outputSize } from './render-plan';
import { createEmptyProject, parseEditorProject } from './schema';
import { parseSubtitles } from './srt';
import { formatTimecode } from './time';
import type { Clip, EditorProject } from './types';

const video = (id: string, start: number, duration = 10): Clip => ({
  ...clipFromMedia({ id: `m-${id}`, type: 'VIDEO', duration }, start),
  id,
});

function projectWith(...clips: Clip[]): EditorProject {
  return clips.reduce((p, c) => addClip(p, 'track-video-1', c), createEmptyProject());
}

describe('opérations de timeline', () => {
  it('refuse les chevauchements sur une même piste', () => {
    const p = projectWith(video('a', 0, 5));
    expect(() => addClip(p, 'track-video-1', video('b', 4, 5))).toThrow(/chevauche/);
    expect(() => addClip(p, 'track-video-1', video('c', 5, 5))).not.toThrow();
  });

  it('refuse un type de clip incompatible avec la piste', () => {
    const audio = { ...clipFromMedia({ id: 'm', type: 'AUDIO', duration: 3 }, 0), id: 'au' };
    expect(() => addClip(createEmptyProject(), 'track-video-1', audio)).toThrow(/n'accepte pas/);
  });

  it('coupe un clip en conservant la continuité source', () => {
    const p = projectWith(video('a', 2, 10));
    const { project, rightId } = splitClip(p, 'a', 6, 'b');
    const left = findClip(project, 'a').clip;
    const right = findClip(project, rightId).clip;
    expect(left).toMatchObject({ start: 2, duration: 4, sourceStart: 0, sourceEnd: 4 });
    expect(right).toMatchObject({ start: 6, duration: 6, sourceStart: 4 });
    expect(projectDuration(project)).toBe(12);
  });

  it('rogne le bord gauche en décalant le point source', () => {
    const p = projectWith(video('a', 0, 10));
    const trimmed = trimClip(p, 'a', 'start', 3, 10);
    expect(findClip(trimmed, 'a').clip).toMatchObject({ start: 3, duration: 7, sourceStart: 3 });
  });

  it("n'étire pas un clip vidéo au-delà de la durée du média", () => {
    const p = projectWith(video('a', 0, 10));
    const trimmed = trimClip(p, 'a', 'end', 50, 10);
    expect(findClip(trimmed, 'a').clip.duration).toBe(10);
  });

  it('aimante sur les bords de clips et le playhead', () => {
    const p = projectWith(video('a', 0, 5), video('b', 8, 2));
    const points = snapPoints(p, ['b'], 6.5);
    expect(snapTime(5.1, points, 0.2)).toEqual({ time: 5, snapped: true });
    expect(snapTime(6.4, points, 0.2)).toEqual({ time: 6.5, snapped: true });
    expect(snapTime(7.2, points, 0.2).snapped).toBe(false);
  });

  it('respecte le verrouillage des pistes', () => {
    const engine = new EditorEngine(projectWith(video('a', 0, 5)));
    engine.dispatch(new UpdateTrackCommand('track-video-1', { locked: true }));
    expect(() => engine.dispatch(moveClipCommand('a', 10))).toThrow(/verrouillée/);
  });
});

describe('undo / redo', () => {
  it('annule et rétablit une séquence de commandes', () => {
    const engine = new EditorEngine(createEmptyProject());
    const initial = engine.project;
    engine.dispatch(new AddClipCommand('track-video-1', video('a', 0, 10)));
    engine.dispatch(moveClipCommand('a', 4));
    engine.dispatch(new SplitClipCommand('a', 8, 'a2'));
    engine.dispatch(trimClipCommand('a2', 'end', 12, 10));
    const final = engine.project;

    engine.undo();
    engine.undo();
    expect(findClip(engine.project, 'a').clip).toMatchObject({ start: 4, duration: 10 });
    engine.undo();
    engine.undo();
    expect(engine.project).toEqual(initial);

    for (let i = 0; i < 4; i++) engine.redo();
    expect(engine.project).toEqual(final);
  });

  it("déplace un clip vers une autre piste et revient à l'identique", () => {
    const empty = createEmptyProject();
    const base = addClip(
      { ...empty, tracks: [...empty.tracks, { id: 'v2', type: 'VIDEO', name: 'V2', muted: false, locked: false, hidden: false, volume: 1, clips: [] }] },
      'track-video-1',
      video('a', 0, 5),
    );
    const engine = new EditorEngine(base);
    engine.dispatch(moveClipCommand('a', 3, 'v2'));
    expect(findClip(engine.project, 'a').track.id).toBe('v2');
    engine.undo();
    expect(engine.project).toEqual(base);
  });

  it('applique une commande groupée de façon atomique', () => {
    const engine = new EditorEngine(projectWith(video('a', 0, 2), video('b', 5, 2)));
    const before = engine.project;
    // Le second déplacement chevauche : rien ne doit être appliqué.
    expect(() => engine.dispatch(new BatchCommand([moveClipCommand('a', 20), moveClipCommand('b', 19)]))).toThrow();
    expect(engine.project).toEqual(before);
    engine.dispatch(new BatchCommand([new RemoveClipCommand('a'), new DuplicateClipCommand('b', 'b2')]));
    expect(engine.project.tracks[1]!.clips.map((c) => c.id)).toEqual(['b', 'b2']);
    engine.undo();
    expect(engine.project).toEqual(before);
  });

  it('vide le redo après une nouvelle action', () => {
    const engine = new EditorEngine(createEmptyProject());
    engine.dispatch(new AddClipCommand('track-video-1', video('a', 0, 2)));
    engine.undo();
    engine.dispatch(new AddClipCommand('track-video-1', video('b', 0, 2)));
    expect(engine.history.canRedo).toBe(false);
  });
});

describe('schéma', () => {
  it('valide un projet et refuse une version future', () => {
    const p = projectWith(video('a', 0, 5));
    expect(parseEditorProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(() => parseEditorProject({ ...p, schemaVersion: 99 })).toThrow(/non prise en charge/);
  });
});

describe('plan de rendu', () => {
  const media = {
    'm-a': { path: 'C:\\media\\a.mp4', type: 'VIDEO' as const, hasAudio: true, duration: 10 },
    'm-img': { path: '/media/logo.png', type: 'IMAGE' as const, hasAudio: false, duration: null },
  };
  const options = {
    width: 1280,
    height: 720,
    fps: 30,
    outputPath: 'out.mp4',
    fontFile: 'C:/Windows/Fonts/arial.ttf',
    textFilePath: (id: string) => `/tmp/${id}.txt`,
  };

  it('compose vidéo, image, texte et audio', () => {
    let p = projectWith(video('a', 0, 10));
    p = addClip(p, 'track-text-1', { ...createTextClip("Titre l'été: 100%", 1, 3), id: 't1' });
    p = { ...p, tracks: [{ id: 'ov', type: 'OVERLAY', name: 'Overlay', muted: false, locked: false, hidden: false, volume: 1, clips: [] }, ...p.tracks] };
    p = addClip(p, 'ov', { ...clipFromMedia({ id: 'm-img', type: 'IMAGE', duration: null }, 2), id: 'img', properties: { x: 0.9, y: 0.1, scale: 0.2 } });
    const plan = buildRenderPlan(p, (id) => media[id as keyof typeof media], options);
    expect(plan.duration).toBe(10);
    expect(plan.inputCount).toBe(3);
    expect(plan.filterGraph).toContain('overlay=');
    expect(plan.filterGraph).toContain('drawtext=');
    expect(plan.filterGraph).toContain("fontfile='C\\:/Windows/Fonts/arial.ttf'");
    expect(plan.filterGraph).toContain('amix=inputs=1');
    expect(plan.textFiles).toEqual([{ path: '/tmp/t1.txt', content: "Titre l'été: 100%" }]);
    expect(plan.args).toContain('libx264');
    expect(plan.args.at(-1)).toBe('out.mp4');
  });

  it("ajoute une piste silencieuse quand aucun clip n'a d'audio", () => {
    const p = addClip(createEmptyProject(), 'track-text-1', createTextClip('Bonjour', 0, 2));
    const plan = buildRenderPlan(p, () => undefined, options);
    expect(plan.args.join(' ')).toContain('anullsrc=r=48000');
  });

  it('signale les médias manquants et la timeline vide', () => {
    expect(() => buildRenderPlan(createEmptyProject(), () => undefined, options)).toThrow(/vide/);
    expect(() => buildRenderPlan(projectWith(video('a', 0, 2)), () => undefined, options)).toThrow(/introuvables/);
  });

  it('échappe les chemins et calcule les tailles de sortie', () => {
    expect(escapeFilterValue("C:\\a b\\it's.ttf")).toBe("'C\\:/a b/it'\\''s.ttf'");
    expect(outputSize({ width: 1920, height: 1080 }, 720)).toEqual({ width: 1280, height: 720 });
    expect(outputSize({ width: 1080, height: 1920 }, 720)).toEqual({ width: 720, height: 1280 });
  });
});

describe('utilitaires', () => {
  it('formate les timecodes et analyse les SRT', () => {
    expect(formatTimecode(3661.5, 30)).toBe('01:01:01:15');
    const cues = parseSubtitles('1\n00:00:01,000 --> 00:00:02,500\nBonjour\n\n2\n00:00:03,000 --> 00:00:04,000\n<i>Monde</i>\n');
    expect(cues).toEqual([
      { start: 1, end: 2.5, text: 'Bonjour' },
      { start: 3, end: 4, text: 'Monde' },
    ]);
  });
});
