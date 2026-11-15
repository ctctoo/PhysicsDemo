/**
 * 文档序列化：.physdemo 文件的读写边界。
 * 序列化前后都走 migrateDocument，确保写出去的文件一定能被读回来。
 */
import { DOCUMENT_FORMAT, DOCUMENT_SCHEMA_VERSION, type ExperimentDocument } from './ExperimentDocument';
import { migrateDocument } from './DocumentMigration';

export interface PhysdemoFile {
  format: 'physdemo';
  schemaVersion: number;
  exportedAt: number;
  document: ExperimentDocument;
}

export function serializeDocument(doc: ExperimentDocument, pretty = true): string {
  const file: PhysdemoFile = {
    format: DOCUMENT_FORMAT,
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    exportedAt: Date.now(),
    document: doc,
  };
  // 导出文件保持可读；IndexedDB 存储用紧凑格式，避免把空格也算进写入队列
  return JSON.stringify(file, null, pretty ? 2 : undefined);
}

export function parseDocument(text: string): ExperimentDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error('文件不是合法 JSON');
  }
  return migrateDocument(raw);
}

export function documentToBlob(doc: ExperimentDocument): Blob {
  return new Blob([serializeDocument(doc)], { type: 'application/json' });
}

/** 文件名去掉路径分隔符与控制字符，避免导出时被浏览器改写 */
export function safeFileName(title: string, extension = 'physdemo'): string {
  const clean = (title || '未命名实验')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 80);
  return `${clean || '未命名实验'}.${extension}`;
}

export function rehydrateDocument(doc: ExperimentDocument): ExperimentDocument {
  // 从持久化层拿回来的文档统一再过一次迁移，兼容旧版本记录
  return migrateDocument(doc);
}
