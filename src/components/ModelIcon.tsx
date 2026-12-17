/**
 * 模型图标：按模型族识别（deepseek / glm / claude / gpt / gemini / qwen / kimi / hunyuan / bunny），
 * 每族一个 24×24 的简洁字形 + 品牌色，用 16px 圆角底衬 + 同色系描边呈现。
 * 未识别的模型回退到首字母方块。
 */

export interface ModelIconSpec {
  /** 图标族 */
  family: string;
  /** 主色（图标描边/填充） */
  color: string;
  /** 浅底色（图标底衬） */
  tint: string;
  /** 回退显示的文字（other 族用） */
  glyph: string;
}

const FAMILIES: Array<{ key: string; test: RegExp; color: string; tint: string }> = [
  { key: 'deepseek', test: /deepseek/i, color: '#4d6bfe', tint: 'rgba(77, 107, 254, 0.13)' },
  { key: 'glm', test: /(^|[^a-z])glm|chatglm|zhipu/i, color: '#5b5bd6', tint: 'rgba(91, 91, 214, 0.13)' },
  { key: 'claude', test: /claude|anthropic/i, color: '#d97757', tint: 'rgba(217, 119, 87, 0.15)' },
  { key: 'gpt', test: /gpt|o[1-9](-|$)|openai/i, color: '#10a37f', tint: 'rgba(16, 163, 127, 0.13)' },
  { key: 'gemini', test: /gemini|google/i, color: '#4285f4', tint: 'rgba(66, 133, 244, 0.13)' },
  { key: 'qwen', test: /qwen|tongyi/i, color: '#7b61ff', tint: 'rgba(123, 97, 255, 0.13)' },
  { key: 'kimi', test: /kimi|moonshot/i, color: '#1f1f1f', tint: 'rgba(0, 0, 0, 0.07)' },
  { key: 'hunyuan', test: /(^|[^a-z])hy\d|hunyuan|tencent/i, color: '#2b6de5', tint: 'rgba(43, 109, 229, 0.13)' },
  { key: 'bunny', test: /bunny|space/i, color: '#c2410c', tint: 'rgba(194, 65, 12, 0.12)' },
];

/** 取模型图标描述（族 + 颜色 + 回退字） */
export function modelIcon(name: string): ModelIconSpec {
  const hit = FAMILIES.find((f) => f.test.test(name));
  if (hit) return { family: hit.key, color: hit.color, tint: hit.tint, glyph: '' };
  const glyph = (name.trim()[0] ?? '?').toUpperCase();
  return { family: 'other', color: '#7a7974', tint: 'rgba(0, 0, 0, 0.06)', glyph };
}

/** 各族的 24×24 字形（currentColor 跟随主色） */
export function ModelIcon({ name, size = 18 }: { name: string; size?: number }) {
  const spec = modelIcon(name);
  const box = {
    width: size,
    height: size,
    borderRadius: Math.max(4, Math.round(size * 0.32)),
    background: spec.tint,
    color: spec.color,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  } as const;
  return (
    <span className="model-icon" style={box} aria-hidden="true">
      {spec.family === 'other' ? (
        <span style={{ fontSize: size * 0.56, fontWeight: 700, lineHeight: 1 }}>{spec.glyph}</span>
      ) : (
        <svg width={size * 0.72} height={size * 0.72} viewBox="0 0 24 24" fill="none">
          {spec.family === 'deepseek' && (
            <>
              {/* 鲸鱼：圆润身体 + 尾鳍 + 眼睛 */}
              <path
                d="M3.4 12.4c0-3.3 3-5.9 6.7-5.9 2.2 0 4.1.9 5.4 2.3l2.9-1.6-.8 2.9c.5.7.8 1.5.8 2.3 0 3.3-3 5.9-6.7 5.9-1.5 0-2.9-.4-4-1.2l-3.5.9.9-2.4c-1.1-1-1.7-2-1.7-3.2Z"
                fill="currentColor"
                fillOpacity="0.16"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
              <circle cx="8.6" cy="11.6" r="1.1" fill="currentColor" />
              <path d="M15.3 13.6c.9.5 1.9.5 2.8 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </>
          )}
          {spec.family === 'glm' && (
            <>
              {/* 智谱：Z 字形折线 + 右上角星点 */}
              <path
                d="M6.5 7.4h10.8L7 16.6h10.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="17.6" cy="7.2" r="1.5" fill="currentColor" />
            </>
          )}
          {spec.family === 'claude' && (
            <>
              {/* Claude：放射星芒 */}
              <path
                d="M12 3.6v16.8M4.2 12h15.6M6.2 6.2l11.6 11.6M17.8 6.2 6.2 17.8"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </>
          )}
          {spec.family === 'gpt' && (
            <>
              {/* GPT：六边形结 */}
              <path
                d="M12 3.4 19.4 7.7v8.6L12 20.6 4.6 16.3V7.7L12 3.4Z"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
              <path
                d="M12 12 19.4 7.7M12 12v8.6M12 12 4.6 7.7"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinejoin="round"
                opacity="0.6"
              />
            </>
          )}
          {spec.family === 'gemini' && (
            <>
              {/* Gemini：四角星 */}
              <path
                d="M12 3.4c.9 4.7 4 7.8 8.7 8.6-4.7.9-7.8 4-8.7 8.6-.9-4.7-4-7.8-8.7-8.6 4.7-.8 7.8-3.9 8.7-8.6Z"
                fill="currentColor"
                fillOpacity="0.18"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </>
          )}
          {spec.family === 'qwen' && (
            <>
              {/* Qwen：圆环 + 缺口斜杠 */}
              <path
                d="M18.6 8.4A7 7 0 1 0 19 12"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
              <path d="M15.2 15.4 19.4 19.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
            </>
          )}
          {spec.family === 'kimi' && (
            <>
              {/* Kimi：月牙 + 星点 */}
              <path
                d="M19.6 13.6A7.8 7.8 0 0 1 10.4 4.4a7.8 7.8 0 1 0 9.2 9.2Z"
                fill="currentColor"
                fillOpacity="0.2"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <circle cx="17.4" cy="6.6" r="1.3" fill="currentColor" />
            </>
          )}
          {spec.family === 'hunyuan' && (
            <>
              {/* 混元：双环 */}
              <circle cx="12" cy="12" r="6.8" stroke="currentColor" strokeWidth="1.8" />
              <circle cx="12" cy="12" r="2.4" fill="currentColor" />
            </>
          )}
          {spec.family === 'bunny' && (
            <>
              {/* 兔子：长耳 + 圆脸 */}
              <path
                d="M8.6 10.2C7.2 8 6.8 5.6 7.8 4.4c1.1-.4 2.5 1.6 3.2 4.2M15.4 10.2c1.4-2.2 1.8-4.6.8-5.8-1.1-.4-2.5 1.6-3.2 4.2"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="14.4" r="4.6" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.7" />
              <circle cx="10.4" cy="14.2" r="0.9" fill="currentColor" />
              <circle cx="13.6" cy="14.2" r="0.9" fill="currentColor" />
            </>
          )}
        </svg>
      )}
    </span>
  );
}
