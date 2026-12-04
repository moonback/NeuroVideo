import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockProviderAdapter } from './mock';
import { OpenRouterAdapter, mapImageModel, mapVideoModel } from './openrouter';
import { estimateVideoCostUsd, usdToCredits } from './pricing';
import { ProviderRegistry } from './registry';
import { assertSafeExternalUrl, isPrivateAddress } from './safe-url';
import { ProviderError, type ProviderCallLog } from './types';

const veo = {
  id: 'google/veo-3.1',
  name: 'Google: Veo 3.1',
  supported_durations: [4, 6, 8],
  supported_resolutions: ['720p', '1080p', '4K'],
  supported_aspect_ratios: ['16:9', '9:16'],
  supported_frame_images: ['first_frame', 'last_frame'],
  generate_audio: true,
  seed: true,
  pricing_skus: { duration_seconds_with_audio: '0.40', duration_seconds_without_audio: '0.20', duration_seconds_with_audio_4k: '0.60' },
  allowed_passthrough_parameters: ['negative_prompt'],
  input_modalities: [{ type: 'text' }, { type: 'image', supported_inputs: { role: { type: 'enum', values: ['first_frame', 'last_frame'] } } }],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => vi.unstubAllGlobals());

describe('mapping des capacités OpenRouter', () => {
  it('reprend fidèlement les métadonnées vidéo déclarées', () => {
    const m = mapVideoModel(veo);
    expect(m.category).toBe('VIDEO');
    expect(m.capabilities).toMatchObject({
      textToVideo: true,
      imageToVideo: true,
      videoToVideo: false,
      maxDuration: 8,
      supportedAspectRatios: ['16:9', '9:16'],
      seed: true,
      negativePrompt: true,
      audioGeneration: true,
      audioDefault: true,
    });
  });

  it("n'invente pas de capacité non déclarée", () => {
    const m = mapVideoModel({ id: 'x/y', name: 'Y', seed: null, generate_audio: null, input_modalities: [{ type: 'text' }] });
    expect(m.capabilities.seed).toBeUndefined();
    expect(m.capabilities.audioGeneration).toBe(false);
    expect(m.capabilities.imageToVideo).toBe(false);
    expect(m.capabilities.negativePrompt).toBeUndefined();
    expect(m.capabilities.supportedDurations).toBeUndefined();
  });

  it('mappe les paramètres des modèles image', () => {
    const m = mapImageModel({
      id: 'recraft/recraft-v2',
      name: 'Recraft',
      supported_parameters: { aspect_ratio: { type: 'enum', values: ['1:1', '16:9', 'auto'] }, n: { type: 'range', min: 1, max: 6 } },
    });
    expect(m.capabilities.supportedAspectRatios).toEqual(['1:1', '16:9']);
    expect(m.capabilities.maxOutputs).toBe(6);
    expect(m.capabilities.seed).toBeUndefined();
  });
});

describe('OpenRouterAdapter', () => {
  const adapter = new OpenRouterAdapter({ appUrl: 'http://localhost:5173' });

  it('soumet une vidéo, interroge le statut et télécharge le résultat', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init: RequestInit) => {
        const u = url.toString();
        calls.push({ url: u, init });
        if (u.endsWith('/api/v1/videos')) return jsonResponse({ id: 'job1', polling_url: 'https://openrouter.ai/api/v1/videos/job1', status: 'pending' });
        if (u.endsWith('/videos/job1'))
          return jsonResponse({ status: 'completed', unsigned_urls: ['https://openrouter.ai/api/v1/videos/job1/content?index=0'], usage: { cost: 1.6 } });
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } });
      }),
    );
    const logs: ProviderCallLog[] = [];
    const ctx = { apiKey: 'sk-or-test-key', onCall: (l: ProviderCallLog) => logs.push(l) };
    const job = await adapter.generateVideo(
      { modelId: 'google/veo-3.1', prompt: 'Une voiture', duration: 4, aspectRatio: '16:9', references: [{ url: 'data:image/png;base64,AA', kind: 'image', role: 'first_frame' }] },
      ctx,
    );
    expect(job.jobRef).toBe('https://openrouter.ai/api/v1/videos/job1');
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body).toMatchObject({ model: 'google/veo-3.1', duration: 4, aspect_ratio: '16:9' });
    expect(body.frame_images[0]).toMatchObject({ frame_type: 'first_frame' });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer sk-or-test-key');

    const status = await adapter.getGenerationStatus(job.jobRef, ctx);
    expect(status).toMatchObject({ state: 'completed', usage: { costUsd: 1.6 } });
    const dl = await adapter.downloadGeneration(status.outputs[0]!, ctx);
    expect(dl.contentType).toBe('video/mp4');
    expect(logs.map((l) => l.operation)).toEqual(['videos.submit', 'videos.poll', 'videos.download']);
    expect(JSON.stringify(logs)).not.toContain('sk-or-test-key');
  });

  it('refuse de suivre une URL vidéo hors domaine OpenRouter (pas de fuite de clé)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(adapter.getGenerationStatus('https://evil.example.com/api/v1/videos/x', { apiKey: 'k' })).rejects.toThrow(/hors du domaine/);
    await expect(adapter.downloadGeneration('https://openrouter.ai/other/path', { apiKey: 'k' })).rejects.toThrow(/hors du domaine/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('traduit les erreurs HTTP en erreurs typées', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'Rate limited' } }, 429)));
    const err = await adapter.generateText({ modelId: 'a/b', prompt: 'x' }, { apiKey: 'k' }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ code: 'RATE_LIMIT', retryable: true, httpStatus: 429 });
  });

  it('expose le résultat du test de clé sans renvoyer la clé', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ data: { label: 'sk-or-v1-abc...xyz', limit: 10, limit_remaining: 7, usage: 3 } })));
    const res = await adapter.testConnection({ apiKey: 'k' });
    expect(res.ok).toBe(true);
    expect(JSON.stringify(res)).not.toContain('sk-or');
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'No auth' } }, 401)));
    expect(await adapter.testConnection({ apiKey: 'bad' })).toMatchObject({ ok: false });
  });

  it('exige une clé pour générer', async () => {
    await expect(adapter.generateImage({ modelId: 'a/b', prompt: 'x' }, {})).rejects.toMatchObject({ code: 'AUTH' });
  });
});

describe('coûts', () => {
  it('estime le coût vidéo à partir des SKU publiés', () => {
    const m = mapVideoModel(veo);
    expect(estimateVideoCostUsd(m, { duration: 4, generateAudio: true })).toBeCloseTo(2.4); // SKU le plus cher parmi « with_audio »
    expect(estimateVideoCostUsd(m, { duration: 4, generateAudio: false })).toBeCloseTo(0.8);
    expect(estimateVideoCostUsd({ ...m, pricing: undefined }, { duration: 4 })).toBeUndefined();
    expect(usdToCredits(0.8, 100)).toBe(80);
    expect(usdToCredits(0.0001, 100)).toBe(1);
  });
});

describe('sécurité des URLs externes', () => {
  it('bloque les adresses internes et le http', async () => {
    expect(isPrivateAddress('10.0.0.1')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    await expect(assertSafeExternalUrl('http://example.com/a.png')).rejects.toThrow(/https/);
    await expect(assertSafeExternalUrl('https://127.0.0.1/a.png')).rejects.toThrow(/interne/);
  });
});

describe('registre', () => {
  it("n'expose le fournisseur simulé que sur demande et jamais en production", () => {
    expect(new ProviderRegistry().get('mock')).toBeUndefined();
    expect(new ProviderRegistry({ enableMock: true, nodeEnv: 'test' }).get('mock')).toBeInstanceOf(MockProviderAdapter);
    expect(() => new ProviderRegistry({ enableMock: true, nodeEnv: 'production' })).toThrow(/interdit/);
  });

  it('simule un cycle vidéo complet et un échec', async () => {
    const mock = new MockProviderAdapter({ videoDelayMs: 0, videoFactory: async () => new Uint8Array([0, 0, 0, 24]) });
    const job = await mock.generateVideo({ modelId: 'mock/video', prompt: 'ok', duration: 2 }, {});
    const status = await mock.getGenerationStatus(job.jobRef);
    expect(status.state).toBe('completed');
    const dl = await mock.downloadGeneration(status.outputs[0]!);
    expect(dl.contentLength).toBe(4);
    const failing = await mock.generateVideo({ modelId: 'mock/video', prompt: '[fail]' }, {});
    expect((await mock.getGenerationStatus(failing.jobRef)).state).toBe('failed');
  });
});
