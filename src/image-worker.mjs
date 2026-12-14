import { generateImages, ImageApiError } from './image-api.mjs';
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

async function runModel(model, choice, args, job, en) {
  const result = { model: model.id, images: [] };
  try {
    const images = await generateImages(process.env, model, {
      prompt: args.prompt.trim(), reference: args.reference, count: choice.count,
      size: choice.size, quality: choice.quality, aspectRatio: choice.aspectRatio,
    }, { signal: job.signal });
    result.images = images;
    if (images.length < choice.count) {
      result.error = en ? 'The model returned fewer images than requested.' : '模型返回的图片少于请求数量。';
    }
  } catch (error) {
    if (error instanceof ImageApiError) result.error = en ? error.message : imageError(error);
    else result.error = en ? 'Image request failed. Check your connection.' : '图片请求失败，请检查网络连接。';
  }
  return result;
}

// WorkBuddy can retire its stdio server as soon as the tool returns. Accept
// exactly one validated request over IPC. Never put the prompt or reference
// into command-line arguments or a persistent queue.
process.once('message', async ({ models, args, en }) => {
  const job = await createImageJob(process.env);
  try {
    await new Promise((resolve, reject) => {
      process.send({ uri: job.uri }, error => error ? reject(error) : resolve());
    });
    if (process.connected) process.disconnect();
    const results = await Promise.all(models.map((model, i) => runModel(model, args.models[i], args, job, en)));
    await job.finish(results);
  } catch {
    await job.discard();
    process.exitCode = 1;
  }
});
