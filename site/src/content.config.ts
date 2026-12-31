import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';

/** 每篇 Markdown 对应一个常见问题，文件名去掉编号后作为原有链接的锚点。 */
const guide = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/guide' }),
  schema: z.object({
    title: z.string(),
    /** 排序权重，越小越靠前 */
    order: z.number(),
  }),
});

export const collections = { guide };
