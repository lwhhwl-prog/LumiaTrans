export interface ReadingPassage {
  id: string;
  tabLabel: string;
  sourceMeta: string;
  title: string;
  paragraphs: string[];
  demoPhrase: string;
}

export const READING_PASSAGES: ReadingPassage[] = [
  {
    id: 'design',
    tabLabel: '设计随笔',
    sourceMeta: 'Industrial Design Journal · English',
    title: 'Optical Clarity and Restraint in Modern Interfaces',
    paragraphs: [
      'True minimalism is never the absence of craft; it is the deliberate removal of visual friction until only luminance, proportion, and immediate responsiveness remain.',
      'When translucent glass surfaces respond to ambient light rather than competing with the typography they carry, reading feels effortless. Every micro-interaction should settle within two hundred milliseconds, creating a quiet sense of physical precision.',
    ],
    demoPhrase:
      'True minimalism is never the absence of craft; it is the deliberate removal of visual friction until only luminance, proportion, and immediate responsiveness remain.',
  },
  {
    id: 'research',
    tabLabel: 'AI 论文',
    sourceMeta: 'Machine Learning Review · English',
    title: 'Low-Latency Contextual Translation via Sparse Routing',
    paragraphs: [
      'Cross-lingual comprehension during technical reading often breaks down not because of vocabulary gaps, but because conventional dictionaries strip away domain context and syntactic nuance.',
      'By combining low-latency neural routing with studio-grade speech synthesis, readers can verify pronunciation and idiomatic phrasing inline without leaving the paragraph.',
    ],
    demoPhrase:
      'Cross-lingual comprehension during technical reading often breaks down not because of vocabulary gaps, but because conventional dictionaries strip away domain context and syntactic nuance.',
  },
  {
    id: 'chinese',
    tabLabel: '中文随笔',
    sourceMeta: '工业设计手记 · 简体中文',
    title: '通透材质与克制交互的平衡之道',
    paragraphs: [
      '真正优雅的效率工具从不喧宾夺主，它只在你划选文字的瞬间如水晶般轻盈浮现，以克制的排版和自然的声音完成交付，随后安静隐去。',
      '通过一键切换中英互译与高保真神经语音朗读，无论是精读海外技术文档，还是推敲英文表达的地道语气，都只需一次流畅的选中动作。',
    ],
    demoPhrase:
      '真正优雅的效率工具从不喧宾夺主，它只在你划选文字的瞬间如水晶般轻盈浮现，以克制的排版和自然的声音完成交付，随后安静隐去。',
  },
];
