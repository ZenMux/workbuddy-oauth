import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageCatalog, loadImageCatalog } from '../src/image-catalog.mjs';

const openai = [
  { id: 'openai/gpt-image-2', display_name: 'GPT Image', output_modalities: ['image'], input_modalities: ['text', 'image'], publish_time: '2026-04-22' },
  { id: 'demo/text', output_modalities: ['text'], input_modalities: ['text', 'image'] },
  { id: 'demo/../secret', output_modalities: ['image'] },
];
const vertex = [
  { name: 'openai/gpt-image-2', outputModalities: ['image'] },
  { name: 'google/banana', displayName: 'Banana', outputModalities: ['TEXT', 'IMAGE'], inputModalities: ['TEXT', 'IMAGE'] },
  { name: 'demo/glm-image', outputModalities: ['image'], inputModalities: ['text'] },
  { name: 'demo/unknown', outputModalities: ['image'] },
];
const metadata = [
  { slug: 'openai/gpt-image-2', suitable_api: 'imagen', api_info: '{"image":"generateImages,editImage","imageSizes":["auto","1024x1024"],"qualities":["low","high"]}' },
  { slug: 'google/banana', suitable_api: 'gemini,generate', publish_time: '2026-12-09', api_info: { image: 'generateContent', aspectRatios: ['1:1', '2:3'], imageSizes: ['1K', '2K'] } },
  { slug: 'demo/glm-image', suitable_api: 'imagen', publish_time: '2026-01-01', api_info: '{"image":"generateImage"}' },
  { slug: 'demo/not-available', suitable_api: 'images', output_modalities: ['image'] },
];

test('image catalogs only include available outputs, merge duplicates and parse protocol-specific options', () => {
  const models = imageCatalog(openai, vertex, metadata);
  assert.deepEqual(models.map(model => model.id), ['google/banana', 'openai/gpt-image-2', 'demo/glm-image']);
  assert.deepEqual(models.map(model => model.protocol), ['gemini', 'images', 'imagen']);
  assert.deepEqual(models.map(model => model.supportsEdit), [true, true, false]);
  assert.deepEqual(models[0].aspectRatios, ['1:1', '2:3']);
  assert.deepEqual(models[0].sizes, ['1K', '2K']);
  assert.deepEqual(models[1].qualities, ['low', 'high']);
  assert.deepEqual(models[1].sizes, ['auto', '1024x1024']);
});

test('image discovery uses the selected API host for both listings and sends no OAuth credentials to the Portal', async () => {
  const env = {
    ZENMUX_API_BASE_URL: 'https://models.example/api/v1/',
    ZENMUX_WORKBUDDY_IMAGE_CATALOG_URL: 'https://portal.example/metadata',
  };
  const options = {
    getAccessToken: async () => ({ accessToken: 'test-token' }),
    async fetch(url, { headers, redirect }) {
      assert.equal(redirect, 'error');
      if (url === env.ZENMUX_WORKBUDDY_IMAGE_CATALOG_URL) {
        assert.equal(headers.authorization, undefined);
        return Response.json({ data: metadata });
      }
      assert.equal(headers.authorization, 'Bearer test-token');
      assert.equal(headers['X-Title'], 'workbuddy');
      if (url === 'https://models.example/api/v1/models') return Response.json({ data: openai });
      assert.equal(url, 'https://models.example/api/vertex-ai/v1beta/models');
      return Response.json({ models: vertex });
    },
  };
  assert.equal((await loadImageCatalog(env, options)).length, 3);
  const onlyVertex = await loadImageCatalog(env, {
    ...options,
    fetch: (url, request) => url.endsWith('/v1/models') ? new Response(null, { status: 503 }) : options.fetch(url, request),
  });
  assert.ok(onlyVertex.every(row => row.protocol !== 'images'));
  await assert.rejects(loadImageCatalog(env, {
    ...options,
    fetch: async () => new Response('private details', { status: 401 }),
  }), { code: 'AUTH_REQUIRED' });
});
