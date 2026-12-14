import { generateImages, ImageApiError } from './image-api.mjs';
import { saveImage } from './image-files.mjs';
import { createImageJob } from './image-results.mjs';

function imageError(error) {
  if (error.status === 402) return 'ZenMux 额度不足，请检查可用额度。';
  if (error.status === 429) return '该模型请求过多，请稍后再试。';
  const reasons = {
    AUTH_REQUIRED: '请重新连接 ZenMux。',
    INVALID_INPUT: '请检查提示词和张数。',
    UNSUPPORTED_OPTION: '请检查当前模型的参数和参考图支持情况。',
    INVALID_IMAGE: '请检查返回图片或参考图的格式和大小。',
    NO_IMAGE: '模型未返回可用图片，请检查提示词和模型。',
    TIMEOUT: '请求超时，请先核对用量再重试。',
    CANCELLED: '任务已停止，请先核对用量再重试。',
    NETWORK_ERROR: '无法连接绘图服务，请检查网络。',
  };
  return reasons[error.code] || (error.status ? `绘图请求失败（HTTP ${error.status}）。` : '绘图请求失败。');
}

async function runModel(model, input, signal, en) {
  const result = { model: model.id, images: [] };
  let saving = false;
  try {
    const images = await generateImages(process.env, model, input, { signal });
    saving = true;
    for (const image of images) {
      result.images.push({ localPath: await saveImage(process.env, image) });
    }
    if (images.length < input.count) {
      result.error = en ? 'The model returned fewer images than requested.' : '模型返回的图片少于请求数量。';
    }
  } catch (error) {
    if (saving) result.error = en ? 'Could not save the image. Check usage before retrying.' : '保存图片失败，请先核对用量再重试。';
    else if (error instanceof ImageApiError) result.error = en ? error.message : imageError(error);
    else result.error = en ? 'Image request failed. Check your connection.' : '图片请求失败，请检查网络连接。';
  }
  return result;
}

// One validated submission per worker. No automatic regeneration on failure.
process.once('message', async ({ models, input, en, requestKey }) => {
  const job = await createImageJob(process.env, requestKey);
  await new Promise((resolve, reject) => {
    process.send({ id: job.id }, error => error ? reject(error) : resolve());
  });
  if (process.connected) process.disconnect();
  if (job.reused) return;
  const results = await Promise.all(models.map(model => runModel(model, input, job.signal, en)));
  await job.finish(results);
});
