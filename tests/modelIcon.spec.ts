import { describe, expect, it } from 'vitest';
import { modelIcon } from '../src/components/ModelIcon';

describe('modelIcon', () => {
  it('按模型族识别图标', () => {
    expect(modelIcon('deepseek-v4.1-flash').family).toBe('deepseek');
    expect(modelIcon('deepseek-v4-pro').family).toBe('deepseek');
    expect(modelIcon('glm-5.3').family).toBe('glm');
    expect(modelIcon('glm-5.3-flashx').family).toBe('glm');
    expect(modelIcon('claude-sonnet-4.5').family).toBe('claude');
    expect(modelIcon('gpt-5.1').family).toBe('gpt');
    expect(modelIcon('gemini-2.5-pro').family).toBe('gemini');
    expect(modelIcon('qwen3-coder-plus').family).toBe('qwen');
    expect(modelIcon('kimi-k2-thinking').family).toBe('kimi');
    expect(modelIcon('hy4-preview').family).toBe('hunyuan');
    expect(modelIcon('space-bunny').family).toBe('bunny');
  });

  it('未识别模型回退到首字母方块', () => {
    const spec = modelIcon('mystery-model');
    expect(spec.family).toBe('other');
    expect(spec.glyph).toBe('M');
    expect(modelIcon('  ab').glyph).toBe('A');
  });
});
