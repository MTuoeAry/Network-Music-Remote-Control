/**
 * 协议包统一入口。
 *
 * 类型与常量来自 types.ts，运行时校验来自 validate.ts。
 * 拆分为两个文件以避免 index ↔ validate 的循环导入：
 * validate.ts 依赖 types.ts 的类型，types.ts 不依赖 validate.ts。
 */

export * from './types.js';
export * from './validate.js';
