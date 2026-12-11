import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';

/**
 * 使用指南正文用 Markdown 管理，新增章节只需在 src/content/guide 下加一个文件，
 * 并在 frontmatter 里给出 order，页面导航与锚点会自动生成。
 */
const guide = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/guide' }),
  schema: z.object({
    title: z.string(),
    /** 排序权重，越小越靠前 */
    order: z.number(),
    /** 导航里显示的短标题，缺省用 title */
    nav: z.string().optional(),
    summary: z.string().optional(),
  }),
});

export const collections = { guide };
